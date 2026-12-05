"""Serviceniveau for vintertjenesten pr. kommune og vejklasse (860 Vinterman, 1003 Skyhost).

Ændrer sig sjældent (typisk én gang pr. sæson), så det hentes ugentligt sammen med rutenettet.
Skriver en lille JSON-fil til appen: {kommune: {"link": url, "klasser": {"vej1": tekst, ...}}}.
"""
import json
import os
import sys
import xml.etree.ElementTree as ET

from . import config, fetch

SERVICE = {
    "serviceniveau_vd": {"id": 860, "fmt": "Xml", "every_min": 10080},
    "serviceniveau_skyhost": {"id": 1003, "fmt": "Xml", "every_min": 10080},
}


def _ln(tag):
    return tag.rsplit("}", 1)[-1]


def _child_text(el, name):
    for c in el.iter():
        if _ln(c.tag) == name:
            return " ".join((c.text or "").split())
    return ""


def parse(path):
    root = ET.parse(path).getroot()
    out = {}
    for ed in root.iter():
        if _ln(ed.tag) != "elaboratedData":
            continue
        mun = _child_text(ed, "municipality")
        lvl = _child_text(ed, "DRDWinterServiceLevel")
        if not mun or not lvl:
            continue
        txt = _child_text(ed, "DRDWinterServiceLevelText")
        link = _child_text(ed, "DRDInfoLink")
        m = out.setdefault(mun, {"link": "", "klasser": {}})
        if link and not m["link"]:
            m["link"] = link
        if txt and lvl not in m["klasser"]:
            m["klasser"][lvl] = txt[:600]
    return out


def main(argv=None):
    argv = argv if argv is not None else sys.argv[1:]
    dest = argv[0] if argv else os.path.join("docs", "data", "serviceniveau.json")
    config.DATASETS.update(SERVICE)
    raw = os.path.join("data", "raw_service")
    merged, ok = {}, False
    for key in SERVICE:
        try:
            rec = fetch.fetch(key, raw, timeout=300)
            part = parse(rec["fil"])
            for mun, v in part.items():
                if not v["klasser"] and not v["link"]:
                    continue
                if mun not in merged or len(v["klasser"]) > len(merged[mun]["klasser"]):
                    merged[mun] = v
            ok = True
            print(key, len(part), "kommuner")
        except Exception as e:  # noqa: BLE001
            print(key, "FEJL:", e, file=sys.stderr)
    if ok and merged:   # overskriv aldrig en god fil med en tom
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "w", encoding="utf-8") as f:
            json.dump(merged, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        print("skrev", dest, len(merged), "kommuner")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
