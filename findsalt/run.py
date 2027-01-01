"""Én kørsel af pipelinen.

Online (med servicekonto):   python -m findsalt.run
Offline (med hentede filer): python -m findsalt.run --offline <mappe> [--now 2026-11-12T17:00:00Z]

I offline-tilstand skal mappen indeholde filerne navngivet efter nøglerne i config.DATASETS
(fx vinterman_ruter_info.xml) – se --map for andre filnavne.
"""
import argparse
import csv
import json
import os
import xml.etree.ElementTree as ET
import sys
import time

from . import config, eventlog, fetch, parse, risiko, status
from .timeutil import now_utc, parse_ts


def write_json(path, obj, compact=False):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        if compact:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def append_run_log(path, row):
    exists = os.path.exists(path)
    with open(path, "a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(row.keys()))
        if not exists:
            w.writeheader()
        w.writerow(row)


RISK_FIELDS = ["tid", "station_id", "navn", "lat", "lon", "vejtemp_c", "vejbane", "salt_g_m2", "dugpunkt_c",
               "frysepunkt_c", "risiko", "grund"]


def log_risk(path, now, stations, municipalities, foere_only):
    """Én opsummeringslinje + én linje pr. station med høj risiko (testperioden)."""
    exists = os.path.exists(path)
    cnt = {k: 0 for k in ("hoej", "mulig", "lav", "ukendt")}
    for st in stations:
        cnt[st.get("risiko", "ukendt")] = cnt.get(st.get("risiko", "ukendt"), 0) + 1
    glat = [k for k, m in list(municipalities.items()) + list(foere_only.items())
            if any(((m.get("foere") if "foere" in m else m) or {}).get(d, {}).get("status") == "glat" for d in ("veje", "cykelstier"))]
    with open(path, "a", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=RISK_FIELDS)
        if not exists:
            w.writeheader()
        w.writerow({"tid": now.isoformat(), "station_id": "ALLE",
                    "navn": "hoej={hoej} mulig={mulig} lav={lav} ukendt={ukendt}".format(**cnt),
                    "risiko": "kommuner_glat=%d" % len(glat), "grund": ";".join(sorted(glat))[:500]})
        for st in stations:
            if st.get("risiko") != "hoej":
                continue
            w.writerow({"tid": now.isoformat(), "station_id": st["station_id"], "navn": st.get("navn"),
                        "lat": st.get("lat"), "lon": st.get("lon"), "vejtemp_c": st.get("vejtemperatur_c"),
                        "vejbane": "|".join(st.get("vejbane") or []), "salt_g_m2": st.get("salt_g_m2"),
                        "dugpunkt_c": st.get("dugpunkt_c"), "frysepunkt_c": st.get("frysepunkt_c"),
                        "risiko": st["risiko"], "grund": st.get("risiko_grund")})


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", help="mappe med allerede hentede filer")
    ap.add_argument("--map", action="append", default=[], help="key=filnavn i offline-mappen")
    ap.add_argument("--now", help="tidspunkt at vurdere ud fra (til test), ISO-format")
    ap.add_argument("--out", default=config.DATA_DIR)
    a = ap.parse_args(argv)

    out = os.path.abspath(a.out)
    raw_dir = os.path.join(out, "raw")
    os.makedirs(raw_dir, exist_ok=True)
    now = parse_ts(a.now) if a.now else now_utc()
    files, errors, fetch_log = {}, [], []

    # Hentningslog: hvornår hvert datasæt sidst blev hentet + serverens ETag/Last-Modified (til "er den ændret?")
    hstate_path = os.path.join(out, "state", "hentning.json")
    try:
        with open(hstate_path, encoding="utf-8") as f:
            hstate = json.load(f)
    except (OSError, ValueError):
        hstate = {}

    # Sæsonplan: uden for vintersæsonen (maj–september) højst én kørsel i timen
    if not a.offline and not a.now and now.month in config.SUMMER_MONTHS:
        last = parse_ts(hstate.get("_sidste_koersel")) if hstate.get("_sidste_koersel") else None
        if last and (now - last).total_seconds() < config.SUMMER_MIN_INTERVAL_MIN * 60:
            print(f"Sommerpause: sidste kørsel {last.isoformat()} – springer over")
            return 0

    if a.offline:
        mapping = dict(m.split("=", 1) for m in a.map)
        for key in config.DATASETS:
            p = os.path.join(a.offline, mapping.get(key, f"{key}.xml"))
            if os.path.exists(p):
                files[key] = p
            else:
                errors.append(f"{key}: fil mangler ({p})")
    else:
        for key in ["vinterman_ruter_info", "skyhost_ruter_info", "vejvejr_maalinger", "vejvejr_placering",
                    "foere_vd", "foere_skyhost"]:
            rec, err = None, None
            cached = os.path.join(raw_dir, f"{key}.xml")
            hs = hstate.get(key, {})
            # Datasæt, der sjældent ændres (fx stationernes placering): genbrug den gemte fil inden for every_min
            every = config.DATASETS[key].get("every_min", 0)
            last_ok = parse_ts(hs["hentet"]) if hs.get("hentet") else None
            if every >= 60 and os.path.exists(cached) and last_ok and (now - last_ok).total_seconds() < every * 60:
                files[key] = cached
                continue
            for attempt in range(2):  # ét nyt forsøg ved fejl (fx afbrudt fil)
                try:
                    rec = fetch.fetch(key, raw_dir, validators=hs)
                    hstate[key] = {"hentet": now.isoformat(), "etag": rec.get("etag"),
                                   "last_modified": rec.get("last_modified"), "http": rec.get("http")}
                    break
                except fetch.FetchError as e:
                    err = e
                    if attempt == 0:
                        time.sleep(10)
            if rec:
                files[key] = rec["fil"]
                fetch_log.append(rec)
            else:
                errors.append(f"{key}: {err}")
                cached = os.path.join(raw_dir, f"{key}.xml")
                if os.path.exists(cached):
                    files[key] = cached  # brug seneste fil; friskhedstjekket markerer den som ukendt, hvis den er for gammel

    # Ruter fra begge kilder
    routes, feeds = [], {}
    for key, source in (("vinterman_ruter_info", "vinterman"), ("skyhost_ruter_info", "skyhost")):
        if key not in files:
            feeds[key] = {"tidspunkt": None, "frisk": False}
            continue
        try:
            pub, rs = parse.parse_route_info(files[key], source)
        except Exception as e:  # en ødelagt fil må ikke stoppe resten
            errors.append(f"{key}: kunne ikke læses ({e})")
            feeds[key] = {"tidspunkt": None, "frisk": False}
            continue
        fresh = status.feed_is_fresh(key, pub, now)
        feeds[key] = {"tidspunkt": pub.isoformat() if pub else None, "frisk": fresh, "ruter": len(rs)}
        for r in rs:
            r["status"] = status.route_status(r, now, fresh)
        n_new = eventlog.record_new_events(
            rs, pub, now,
            os.path.join(out, "state", f"seen_{source}.json"),
            os.path.join(out, "log", "nye_saltninger.csv"),
        )
        feeds[key]["nye_saltninger"] = n_new
        routes.extend(rs)

    municipalities = status.summarize_municipalities(routes, now)

    # Føre (sne og isglat) pr. kommune – fejl her må aldrig stoppe saltdata
    cond_items = []
    for key in ("foere_vd", "foere_skyhost"):
        if key not in files:
            continue
        try:
            items = parse.parse_road_conditions(files[key])
            cond_items.extend(items)
            pub_c = parse.publication_time(ET.parse(files[key]).getroot())
            feeds[key] = {"tidspunkt": pub_c.isoformat() if pub_c else None, "meldinger": len(items)}
        except Exception as e:
            errors.append(f"{key}: kunne ikke læses ({e})")
    foere_only = {}       # kommuner, der melder føre, men ikke deler saltninger
    state_points = []
    if cond_items:
        for mun, f in status.summarize_conditions(cond_items, now, config.FOERE_MAX_H, config.FOERE_AELDRE_MAX_D).items():
            if mun in municipalities:
                municipalities[mun]["foere"] = f
            else:
                foere_only[mun] = f
        state_points = status.state_road_points(cond_items, now, config.FOERE_MAX_H)

    # Målestationer
    stations = []
    if "vejvejr_maalinger" in files:
        try:
            pub_m, meas = parse.parse_station_measurements(files["vejvejr_maalinger"])
        except Exception as e:
            errors.append(f"vejvejr_maalinger: kunne ikke læses ({e})")
            pub_m, meas = None, {}
        try:
            places = parse.parse_station_placements(files["vejvejr_placering"]) if "vejvejr_placering" in files else {}
        except Exception as e:
            errors.append(f"vejvejr_placering: kunne ikke læses ({e})")
            places = {}
        feeds["vejvejr_maalinger"] = {"tidspunkt": pub_m.isoformat() if pub_m else None,
                                      "frisk": status.feed_is_fresh("vejvejr_maalinger", pub_m, now),
                                      "stationer": len(meas)}
        stations = [status.station_status(m, places.get(sid), now) for sid, m in meas.items()]
        # Prototype: risiko for glatføre pr. station (gemmes i stationer.json, vises ikke i appen endnu)
        try:
            for st in stations:
                st["risiko"], st["risiko_grund"] = risiko.station_risk(st)
        except Exception as e:   # prototypen må aldrig stoppe den almindelige datahentning
            errors.append(f"risiko: {e}")

    # Til appen: "Data sidst opdateret" = Vejdirektoratets egne filtidspunkter, ikke vores hentetidspunkt
    pubs = [parse_ts(f["tidspunkt"]) for k, f in feeds.items() if f.get("tidspunkt") and not k.startswith("foere_")]
    app = {
        "genereret": now.isoformat(),
        "data_sidst_opdateret": min(pubs).isoformat() if pubs else None,
        "kilder": feeds,
        "kommuner": municipalities,
        "foere_kommuner": foere_only,
        "statsvej_foere": state_points,
        "kreditering": "Data: Vejdirektoratet (Dataudveksleren), CC BY 4.0",
    }
    os.makedirs(os.path.join(out, "app"), exist_ok=True)
    # Overskriv aldrig appens data med tomme filer, hvis hentningen fejlede helt.
    # Den gamle fil bliver liggende, og appen viser den som "ukendt", når tidspunktet er for gammelt.
    # Mangler én af rutekilderne, ville dens kommuner forsvinde fra appen og ligne "ingen data".
    # Så hellere beholde sidste hele fil – appen markerer den som ukendt, når den bliver for gammel.
    all_route_feeds = all(feeds.get(k, {}).get("tidspunkt") for k in ("vinterman_ruter_info", "skyhost_ruter_info"))
    if routes and all_route_feeds:
        write_json(os.path.join(out, "app", "kommuner.json"), app)
        # Status pr. rute til kortet (vejene farves efter seneste saltning). Kompakt: id -> [kode, minutter siden 1970]
        kode = {"salter_nu": "n", "saltet_12t": "a", "saltet_48t": "b", "ikke_for_nylig": "c", "ingen_registrering": "d"}
        rs_out = {}
        for r in routes:
            rid = r["route_id"].split(":", 1)[1]
            t = r.get("salting_time")
            rs_out[rid] = [kode.get(r["status"], "u"), int(t.timestamp() // 60) if t else None]
        write_json(os.path.join(out, "app", "rutestatus.json"), {"g": now.isoformat(), "r": rs_out}, compact=True)
    elif routes:
        errors.append("kommuner.json ikke opdateret: en rutekilde mangler")
    if stations:
        write_json(os.path.join(out, "app", "stationer.json"), {"genereret": now.isoformat(), "stationer": stations})

    # Testlog for risiko for glatføre: én gang i timen gemmes de stationer, der står til høj risiko,
    # så vi bagefter kan sammenligne med kommunernes egne glatføre-meldinger og saltninger.
    if stations and now.minute < 10:
        try:
            log_risk(os.path.join(out, "log", "risiko.csv"), now, stations, municipalities, foere_only)
        except Exception as e:
            errors.append(f"risiko-log: {e}")

    st_counts = {}
    for r in routes:
        st_counts[r["status"]] = st_counts.get(r["status"], 0) + 1
    os.makedirs(os.path.join(out, "log"), exist_ok=True)
    append_run_log(os.path.join(out, "log", "koersler.csv"), {
        "koersel": now.isoformat(),
        "vinterman_tid": feeds.get("vinterman_ruter_info", {}).get("tidspunkt"),
        "skyhost_tid": feeds.get("skyhost_ruter_info", {}).get("tidspunkt"),
        "vejvejr_tid": feeds.get("vejvejr_maalinger", {}).get("tidspunkt"),
        "ruter": len(routes),
        "salter_nu": st_counts.get("salter_nu", 0),
        "saltet_12t": st_counts.get("saltet_12t", 0),
        "stationer_med_salt": sum(1 for s in stations if s["status"] == "salt_paa_vejen"),
        "nye_saltninger": sum(f.get("nye_saltninger", 0) for f in feeds.values()),
        "fejl": " | ".join(errors),
    })

    if not a.offline:
        hstate["_sidste_koersel"] = now.isoformat()
        os.makedirs(os.path.dirname(hstate_path), exist_ok=True)
        write_json(hstate_path, hstate)
    uaendret = [r["key"] for r in fetch_log if r.get("uaendret")]
    if uaendret:
        print("Uændret siden sidst (ikke hentet igen):", ", ".join(uaendret))
    print(f"Ruter: {len(routes)}  Kommuner: {len(municipalities)}  Stationer: {len(stations)}")
    for e in errors:
        print("FEJL:", e, file=sys.stderr)
    return 0 if routes else 1


if __name__ == "__main__":
    sys.exit(main())
