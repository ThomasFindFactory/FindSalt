"""Dags- og ugerapport: henter anonyme tal fra Matomo og sender dem til varsler.php, som mailer Thomas.
Kører fra GitHub (rapport.yml). Matomo-nøglen ligger kun som GitHub-secret MATOMO_TOKEN.
Uden RAPPORT_TYPE: dagsrapport hver dag kl. 7-10 (dansk tid), ugerapport om mandagen, til og med 1. maj 2027.
RAPPORT_TYPE=dag|uge|begge: testkørsel uden tidsspærre."""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

MATOMO = "https://findstel.dk/stats/index.php"
SERVER = "https://findstel.dk/findsalt/varsler.php?a=rapport"
SITE = "1"
SLUT = "2027-05-01"
KILDER = {"Direct Entry": "Direkte", "Search Engines": "Søgning", "Websites": "Andre sites",
          "Social Networks": "Sociale medier", "Campaigns": "Kampagner"}


def api(method, token, **p):
    data = {"module": "API", "method": method, "idSite": SITE, "format": "JSON", "token_auth": token, **p}
    req = urllib.request.Request(MATOMO, urllib.parse.urlencode(data).encode(), headers={"User-Agent": "FindSalt-rapport"})
    with urllib.request.urlopen(req, timeout=180) as r:
        j = json.load(r)
    if isinstance(j, dict) and j.get("result") == "error":
        raise RuntimeError(j.get("message", "Matomo-fejl"))
    return j


def kommuner(token, dato):
    """Antal enheder pr. kommune i ugen: eventet 'Kommune i brug' sendes højst én gang pr. enhed, kommune og uge.
    OBS (18. dec.): segment=eventCategory==... på Events.getName er kendt upålideligt i Matomo - den
    matcher nogle dage forkert/slet ikke og falder tilbage til navne fra ALLE eventkategorier (fx
    "1. besøg", "bil", "lyrRoads til", "Event Name not defined" - "de sjove kommuner", både 15. og 18.
    dec., selvom dobbelt-encoding blev rettet 15. dec. i 7646457). I stedet slår vi kategorien "Kommune
    i brug" op med Events.getCategory og henter navnene via dens idsubdatatable (Events.getNameFromCategoryId)
    - det er et strukturelt opslag, ikke en segment-strengmatch, og rammer derfor altid rigtigt."""
    cats = api("Events.getCategory", token, period="week", date=dato, filter_limit="-1")
    cat = next((c for c in cats if c.get("label") == "Kommune i brug"), None)
    if not cat:
        return {}
    sub_id = cat.get("idsubdatatable") or cat.get("idSubtable")
    if not sub_id:
        return {}
    rows = api("Events.getNameFromCategoryId", token, period="week", date=dato, idSubtable=sub_id, filter_limit="-1")
    return {r["label"]: int(r.get("nb_events", 0)) for r in rows}


def matomo_tal(token, typ, i_gaar):
    per = "day" if typ == "dag" else "week"
    d = i_gaar.isoformat()
    v = api("VisitsSummary.get", token, period=per, date=d)
    out = {"besoeg": int(v.get("nb_visits", 0))}
    try:
        forrige = i_gaar - timedelta(days=1 if typ == "dag" else 7)
        out["besoeg_forrige"] = int(api("VisitsSummary.get", token, period=per, date=forrige.isoformat()).get("nb_visits", 0))
    except Exception:
        pass
    if "nb_uniq_visitors" in v:
        out["unikke"] = int(v["nb_uniq_visitors"])
    if "avg_time_on_site" in v:
        out["tid_sek"] = int(v["avg_time_on_site"])
    kilder = {}
    for r in api("Referrers.getReferrerType", token, period=per, date=d):
        kilder[KILDER.get(r["label"], r["label"])] = int(r.get("nb_visits", 0))
    try:
        fb = sum(int(r.get("nb_visits", 0)) for r in api("Referrers.getSocials", token, period=per, date=d)
                 if "facebook" in str(r.get("label", "")).lower())
        if fb:
            kilder["Facebook"] = fb
            rest = kilder.get("Sociale medier", 0) - fb
            if rest > 0:
                kilder["Sociale medier"] = rest
            else:
                kilder.pop("Sociale medier", None)
    except Exception:
        pass
    out["kilder"] = {k: n for k, n in kilder.items() if n}
    out["kommuner"] = kommuner(token, d)
    if typ == "uge":
        out["kommuner_forrige"] = kommuner(token, (i_gaar - timedelta(days=7)).isoformat())
    return out


def main():
    token = os.environ.get("MATOMO_TOKEN", "")
    test = os.environ.get("RAPPORT_TYPE", "").strip().lower()
    nu = datetime.now(ZoneInfo("Europe/Copenhagen"))
    if nu.date().isoformat() > SLUT:
        print("Rapporter er slut (efter 1. maj 2027)")
        return 0
    if not token:
        print("MATOMO_TOKEN mangler")
        return 1
    if test:
        typer = ["dag", "uge"] if test == "begge" else [test]
    else:
        if not 7 <= nu.hour <= 10:
            print("Uden for tidsrummet kl. 7-10")
            return 0
        typer = ["dag"] + (["uge"] if nu.weekday() == 0 else [])
    i_gaar = nu.date() - timedelta(days=1)
    kode = 0
    for typ in typer:
        try:
            m = matomo_tal(token, typ, i_gaar)
        except Exception as e:  # noqa: BLE001 – rapporten sendes alligevel, med besked om hvad der mangler
            m = {"fejl": str(e)[:200]}
        body = json.dumps({"handling": "rapport", "type": typ, "test": bool(test), "matomo": m}, ensure_ascii=False).encode()
        req = urllib.request.Request(SERVER, body, {"Content-Type": "application/json", "User-Agent": "FindSalt-rapport"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                print(typ, r.status, r.read().decode()[:200])
        except urllib.error.HTTPError as e:
            print(typ, e.code, e.read().decode()[:200])
            if e.code != 429:
                kode = 1
    return kode


if __name__ == "__main__":
    sys.exit(main())
