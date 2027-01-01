"""Gør rå data til enkle, ærlige statusser.

Rutestatus:
  salter_nu        – "salter nu" og seneste saltning højst 48 t gammel (VD's egen grænse)
  saltet_12t       – saltet inden for 12 timer
  saltet_48t       – saltet inden for 48 timer
  ikke_for_nylig   – seneste saltning er ældre end 48 timer
  ingen_registrering – ruten findes, men der er aldrig registreret en saltning
  ukendt           – data er for gamle til at stole på

Vi siger aldrig "saltfri". Fravær af data er ikke det samme som en saltfri vej.
"""
from datetime import timedelta

from . import config
from .timeutil import hours_between

ORDER = ["salter_nu", "saltet_12t", "saltet_48t", "ikke_for_nylig", "ingen_registrering", "ukendt"]

LABELS = {
    "salter_nu": "Der saltes nu",
    "saltet_12t": "Saltet inden for 12 timer",
    "saltet_48t": "Saltet inden for 48 timer",
    "ikke_for_nylig": "Ingen saltning registreret de seneste 48 timer",
    "ingen_registrering": "Ingen saltning registreret",
    "ukendt": "Ukendt – data ikke opdateret",
}


def route_status(route, now, feed_fresh):
    if not feed_fresh:
        return "ukendt"
    st = route["salting_time"]
    if st is None:
        return "ingen_registrering"
    age = hours_between(now, st)
    if age < 0:  # tidsstempel i fremtiden: behandl som lige nu
        age = 0.0
    if route["salting_now"] and age <= config.SALTING_NOW_MAX_H:
        return "salter_nu"
    if age <= config.RECENT_H:
        return "saltet_12t"
    if age <= config.WITHIN_H:
        return "saltet_48t"
    return "ikke_for_nylig"


def feed_is_fresh(feed_key, pub, now):
    if pub is None:
        return False
    return hours_between(now, pub) <= config.FEED_STALE_H.get(feed_key, 3)


def summarize_municipalities(routes, now):
    """Én opsummering pr. kommune til appen."""
    by_mun = {}
    for r in routes:
        by_mun.setdefault(r["municipality"], []).append(r)
    out = {}
    for mun, rs in sorted(by_mun.items()):
        counts = {k: 0 for k in ORDER}
        for r in rs:
            counts[r["status"]] += 1
        salted = [r["salting_time"] for r in rs if r["salting_time"] is not None]
        newest = max(salted) if salted else None
        # Skyhost har tidspunkt pr. rute; brug det til at se, om kommunens data er gået i stå.
        meas = [r["measured_at"] for r in rs if r["measured_at"] is not None]
        last_update = max(meas) if meas else None
        n = len(rs)
        if counts["ukendt"] == n:
            overall = "ukendt"
        else:
            # Den mest akutte status "vinder" kun, hvis den dækker en meningsfuld andel af kommunens ruter –
            # én enkelt rute ud af mange må ikke give hele kommunen fx "Saltes nu", når resten er ældre (fund 19. dec.).
            threshold = min(n, max(config.MUN_STATUS_MIN_COUNT, round(n * config.MUN_STATUS_MIN_SHARE)))
            overall = next((k for k in ORDER if counts[k] >= threshold), None)
            if overall is None:   # ingen status når tærsklen (fx meget få ruter, jævnt fordelt) – brug den hyppigste
                overall = max((k for k in ORDER if counts[k] > 0), key=lambda k: counts[k])
        out[mun] = {
            "kommune": mun,
            "kilder": sorted({r["source"] for r in rs}),
            "ruter": n,
            "status": overall,
            "tekst": LABELS[overall],
            "fordeling": {k: v for k, v in counts.items() if v},
            "seneste_saltning": newest.isoformat() if newest else None,
            "timer_siden_saltning": round(hours_between(now, newest), 1) if newest else None,
            "kildedata_opdateret": last_update.isoformat() if last_update else None,
            "advarsel": _warning(rs, last_update, newest, now),
        }
    return out


def _warning(rs, last_update, newest, now):
    if all(r["salting_time"] is None for r in rs):
        return "Kommunen har ingen registrerede saltninger i data."
    src = {r["source"] for r in rs}
    if "skyhost" in src and last_update is not None and hours_between(now, last_update) > 24 * 14:
        return "Kommunens data er ikke opdateret i over 14 dage – kan være gået i stå."
    return None


def station_status(meas, place, now):
    fresh = meas["measured_at"] is not None and hours_between(now, meas["measured_at"]) * 60 <= config.STATION_STALE_MIN
    salt = max(meas["salt_g_m2"]) if meas["salt_g_m2"] else None
    if not fresh:
        state = "ukendt"
    elif salt is None:
        state = "maaler_ikke_salt"
    elif salt >= config.SALT_PRESENT_G_M2:
        state = "salt_paa_vejen"
    else:
        state = "intet_salt_maalt"
    return {
        "station_id": meas["station_id"],
        "navn": (place or {}).get("name"),
        "lat": (place or {}).get("lat"),
        "lon": (place or {}).get("lon"),
        "status": state,
        "salt_g_m2": salt,
        "vejtemperatur_c": min(meas["road_temp_c"]) if meas["road_temp_c"] else None,
        "vejbane": sorted(set(meas["surface"])) or None,
        "maalt": meas["measured_at"].isoformat() if meas["measured_at"] else None,
        "dugpunkt_c": min(meas["dew_c"]) if meas.get("dew_c") else None,
        "frysepunkt_c": min(meas["freeze_c"]) if meas.get("freeze_c") else None,
    }


# ---------- føre (sne og isglat), datasæt 59 + 727 ----------
GLAT_TEXT = {
    "icyPatches": "Glat på udsatte steder",
    "icy": "Glat føre",
    "blackIce": "Isslag",
    "freezingRain": "Isslag",
    "snowOnTheRoad": "Sne på vejen",
    "looseSnow": "Sne på vejen",
    "packedSnow": "Sammenkørt sne",
    "slush": "Slud/sjap på vejen",
    "frost": "Rim – glat",
    "freezingOfWetRoads": "Våde veje fryser",
}


def _foere_group(items, now, max_h):
    active = [i for i in items if i["condition"] != "outdated" and i["time"]
              and hours_between(now, i["time"]) <= max_h]
    if not active:
        return {"status": "ukendt"}
    glat = [i for i in active if i["weather"] not in ("", "other") or i["condition"] == "winterCondition"]
    newest = max(i["time"] for i in active)
    if not glat:
        return {"status": "normal", "tekst": "Normalt føre efter årstiden", "tidspunkt": newest.isoformat()}
    # tekst: kildens egen kommentar hvis den nævner glat/sne, ellers vores oversættelse
    txt = None
    for i in glat:
        for part in (i["comment"] or "").split("."):
            p = part.strip()
            if any(w in p.lower() for w in ("glat", "sne", "is", "rim", "sjap", "slud")):
                txt = p
                break
        if txt:
            break
    if not txt:
        txt = GLAT_TEXT.get(glat[0]["weather"], "Vinterføre – kør forsigtigt")
    return {"status": "glat", "tekst": txt, "klasser": sorted({i["road_class"] for i in glat}),
            "tidspunkt": max(i["time"] for i in glat).isoformat()}


def _foere_aeldre(items, now, max_h, max_d):
    """Glatmelding ældre end max_h, som kilden stadig står ved. Kun den nyeste melding pr. vejklasse tæller (datasæt 59
    og 727 kan have hver sin). Gemmes i sit eget felt og ALDRIG i "status": varslerne (server/varsler.php og
    workers/push-motor) læser kun status == "glat", så en ældre melding kan ikke udløse mail eller push."""
    nyeste = {}
    for i in items:
        if i["condition"] == "outdated" or not i["time"]:
            continue
        if i["road_class"] not in nyeste or i["time"] > nyeste[i["road_class"]]["time"]:
            nyeste[i["road_class"]] = i
    g = _foere_group([i for i in nyeste.values() if max_h < hours_between(now, i["time"]) <= max_d * 24], now, max_d * 24)
    return {k: g[k] for k in ("tekst", "klasser", "tidspunkt")} if g["status"] == "glat" else None


def summarize_conditions(items, now, max_h, aeldre_max_d=0):
    """Føre pr. kommune: veje og cykelstier hver for sig."""
    by_mun = {}
    for i in items:
        by_mun.setdefault(i["municipality"], []).append(i)
    out = {}
    for mun, its in by_mun.items():
        roads = [i for i in its if not i["road_class"].startswith("cyclepath")]
        cyc = [i for i in its if i["road_class"].startswith("cyclepath")]
        out[mun] = {"veje": _foere_group(roads, now, max_h), "cykelstier": _foere_group(cyc, now, max_h)}
        for key, grp in (("veje", roads), ("cykelstier", cyc)):
            g = _foere_aeldre(grp, now, max_h, aeldre_max_d) if out[mun][key]["status"] != "glat" else None
            if g:
                out[mun][key]["aeldre"] = g
        # Seneste saltning pr. vejklasse (fra samme datasæt). Bruges, når kommunen ikke har saltning pr. rute.
        for key, grp in (("veje", roads), ("cykelstier", cyc)):
            st = [i["salting_time"] for i in grp if i.get("salting_time") and i["salting_time"] <= now + timedelta(minutes=10)]
            if st:
                out[mun][key]["saltet"] = max(st).isoformat()
                out[mun][key]["saltet_klasser"] = {i["road_class"]: i["salting_time"].isoformat()
                                                   for i in sorted(grp, key=lambda x: x.get("salting_time") or now)
                                                   if i.get("salting_time") and i["salting_time"] <= now + timedelta(minutes=10)}
        pts = [(i["lat"], i["lon"]) for i in its if i.get("lat") and i.get("lon")]
        if pts:  # kommunens meldepunkt (bruges til markøren "Is og sneglat" på kortet)
            out[mun]["pos"] = [round(sum(p[0] for p in pts) / len(pts), 4), round(sum(p[1] for p in pts) / len(pts), 4)]
    return out


def state_road_points(items, now, max_h):
    """Statsvejenes føre som punkter (statsvejene går gennem det meste af landet).
    Bruges i appen til 'statsvejene i nærheden' for alle kommuner. Kompakt: [lat, lon, status, tekst, tidspunkt]."""
    out = []
    for i in items:
        if i["road_class"] != "stateRoads" or not i.get("lat") or not i.get("lon"):
            continue
        g = _foere_group([i], now, max_h)
        if g["status"] == "ukendt":
            continue
        out.append([round(i["lat"], 4), round(i["lon"], 4), g["status"], g.get("tekst", ""), g.get("tidspunkt")])
    return out
