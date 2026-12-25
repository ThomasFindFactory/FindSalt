import csv
import os
import tempfile
import unittest

from findsalt import eventlog, parse, status
from findsalt.timeutil import parse_ts

ROUTE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<d2LogicalModel xmlns="http://datex2.eu/schema/2/2_0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
 <payloadPublication><publicationTime>{pub}</publicationTime>
 {items}
 </payloadPublication></d2LogicalModel>"""

ITEM = """<elaboratedData><basicData xsi:type="RoadSurfaceConditionInformation">
 <measurementOrCalculationTime>{meas}</measurementOrCalculationTime>
 <pertinentLocation><predefinedLocationReference version="1" id="{rid}" targetClass="PredefinedLocation"/></pertinentLocation>
 <roadSurfaceConditionInformationExtension><extendedRoadSurfaceConditionInformation>
  <municipality>{mun}</municipality><DRDSaltingTime>{salt}</DRDSaltingTime>
  <DRDSaltingNow>{now}</DRDSaltingNow><DRDConditionType>normal</DRDConditionType>
 </extendedRoadSurfaceConditionInformation></roadSurfaceConditionInformationExtension>
</basicData></elaboratedData>"""


def write_routes(d, pub, rows):
    items = "".join(ITEM.format(**r) for r in rows)
    p = os.path.join(d, "r.xml")
    with open(p, "w", encoding="utf-8") as f:
        f.write(ROUTE_XML.format(pub=pub, items=items))
    return p


class Tests(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.now = parse_ts("2026-12-02T07:00:00Z")

    def routes(self, rows, pub="2026-12-02T06:50:00Z"):
        pubt, rs = parse.parse_route_info(write_routes(self.d, pub, rows), "skyhost")
        fresh = status.feed_is_fresh("skyhost_ruter_info", pubt, self.now)
        for r in rs:
            r["status"] = status.route_status(r, self.now, fresh)
        return pubt, rs

    def test_statuses(self):
        base = dict(meas="2026-12-02T06:50:00Z", mun="Testkommune")
        _, rs = self.routes([
            dict(base, rid=1, salt="2026-12-02T05:30:00.123456Z", now="true"),   # i gang
            dict(base, rid=2, salt="2026-12-01T22:00:00Z", now="false"),         # 9 t
            dict(base, rid=3, salt="2026-11-30T20:00:00Z", now="false"),         # 35 t
            dict(base, rid=4, salt="2026-11-25T20:00:00Z", now="true"),          # hængende "salter nu" > 48 t
            dict(base, rid=5, salt="", now="false"),
        ])
        got = {r["route_id"]: r["status"] for r in rs}
        self.assertEqual(got["skyhost:1"], "salter_nu")
        self.assertEqual(got["skyhost:2"], "saltet_12t")
        self.assertEqual(got["skyhost:3"], "saltet_48t")
        self.assertEqual(got["skyhost:4"], "ikke_for_nylig")   # 48-timers grænse
        self.assertEqual(got["skyhost:5"], "ingen_registrering")

    def test_stale_feed_is_unknown(self):
        _, rs = self.routes([dict(rid=1, meas="2026-12-01T01:00:00Z", mun="X",
                                  salt="2026-12-01T00:30:00Z", now="false")], pub="2026-12-01T01:00:00Z")
        self.assertEqual(rs[0]["status"], "ukendt")
        summ = status.summarize_municipalities(rs, self.now)
        self.assertEqual(summ["X"]["status"], "ukendt")

    def test_new_salting_logged_with_delay(self):
        state = os.path.join(self.d, "state", "seen.json")
        log = os.path.join(self.d, "log.csv")
        os.makedirs(os.path.dirname(state))
        row = dict(rid=7, meas="2026-12-02T06:00:00Z", mun="Y", now="false")
        pub, rs = self.routes([dict(row, salt="2026-12-01T10:00:00Z")])
        self.assertEqual(eventlog.record_new_events(rs, pub, self.now, state, log), 0)  # første kørsel
        pub, rs = self.routes([dict(row, salt="2026-12-02T06:20:00Z")])
        self.assertEqual(eventlog.record_new_events(rs, pub, self.now, state, log), 1)
        with open(log, encoding="utf-8") as f:
            r = list(csv.DictReader(f))[0]
        self.assertEqual(float(r["forsinkelse_min_mod_hentning"]), 40.0)
        self.assertEqual(float(r["forsinkelse_min_mod_fil"]), 30.0)
        pub, rs = self.routes([dict(row, salt="2026-12-02T06:20:00Z")])
        self.assertEqual(eventlog.record_new_events(rs, pub, self.now, state, log), 0)  # ingen dubletter


# Beslutning 25. dec. 2026 (lanceringstjekliste, pkt. 5): ansvarsfraskrivelsen må aldrig forsvinde ved en kommende
# kodeændring, uden at nogen bemærker det. Disse sætninger skal findes ordret i docs/app.js. Hvis en fremtidig
# tekstændring med vilje omformulerer en af dem, SKAL denne test opdateres i samme ombæring – det er meningen,
# at det kræver et bevidst valg, ikke at man ved et uheld sletter en linje og aldrig opdager det.
APP_JS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "app.js")

REQUIRED_DISCLAIMER_PHRASES = [
    "Vejledende – tjek altid selv vejen.",
    "FindSalt.dk er vejledende – tjek altid selv vejen.",
    "\"Ingen saltning\" betyder ikke, at vejen er fri for salt",
    "\"Ingen glatføre meldt\" betyder ikke, at vejen er sikker",
]


class DisclaimerTests(unittest.TestCase):
    def test_safety_disclaimer_present_in_app_js(self):
        with open(APP_JS, encoding="utf-8") as f:
            js = f.read()
        for phrase in REQUIRED_DISCLAIMER_PHRASES:
            self.assertIn(
                phrase, js,
                "Ansvarsfraskrivelsen mangler eller er ændret i docs/app.js: '%s' blev ikke fundet. "
                "Hvis teksten er ændret med vilje, så opdatér REQUIRED_DISCLAIMER_PHRASES i denne test." % phrase,
            )


if __name__ == "__main__":
    unittest.main()
