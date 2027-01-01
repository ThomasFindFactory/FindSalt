"""Ældre glatmeldinger: vises i feltet "aeldre" og må aldrig få status "glat" (så udløser de varsler)."""
import unittest
from datetime import datetime, timedelta, timezone

from findsalt import status

NU = datetime(2027, 1, 1, 10, tzinfo=timezone.utc)


def m(timer, kl="roadClass1", cond="winterCondition", vejr="icyPatches", kom="Kolding Kommune"):
    return {"municipality": kom, "road_class": kl, "condition": cond, "weather": vejr, "comment": "",
            "time": NU - timedelta(hours=timer), "salting_time": None, "lat": 55.5, "lon": 9.5}


def f(*it, del_="veje"):
    return status.summarize_conditions(list(it), NU, 36, 60)["Kolding Kommune"][del_]


class Foere(unittest.TestCase):
    def test_aeldre_vises_men_er_ikke_glat(self):
        x = f(m(343))
        self.assertEqual(x["status"], "ukendt")
        self.assertEqual(x["aeldre"]["tekst"], "Glat på udsatte steder")
        self.assertEqual(x["aeldre"]["tidspunkt"], (NU - timedelta(hours=343)).isoformat())

    def test_graensen_paa_36_timer(self):
        self.assertEqual(f(m(36))["status"], "glat")
        self.assertNotIn("aeldre", f(m(36)))
        self.assertEqual(f(m(36.1))["status"], "ukendt")
        self.assertIn("aeldre", f(m(36.1)))

    def test_outdated_vises_aldrig(self):
        self.assertNotIn("aeldre", f(m(343, cond="outdated")))

    def test_frisk_glat_gaar_forud(self):
        x = f(m(343), m(2, "roadClass2"))
        self.assertEqual((x["status"], "aeldre" in x), ("glat", False))

    def test_nyere_normal_i_samme_klasse_ophaever(self):
        self.assertNotIn("aeldre", f(m(343), m(100, cond="normal", vejr="other")))

    def test_nyere_normal_i_anden_klasse_ophaever_ikke(self):
        x = f(m(343, "roadClass3"), m(2, cond="normal", vejr="other"))
        self.assertEqual((x["status"], x["aeldre"]["klasser"]), ("normal", ["roadClass3"]))

    def test_over_60_dage_vises_ikke(self):
        self.assertNotIn("aeldre", f(m(61 * 24)))

    def test_cykelstier_for_sig(self):
        self.assertIn("aeldre", f(m(343, "cyclepathClass1"), del_="cykelstier"))
        self.assertNotIn("aeldre", f(m(343, "cyclepathClass1")))


if __name__ == "__main__":
    unittest.main()
