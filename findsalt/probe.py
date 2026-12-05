"""Undersøger nye datasæt: henter dem én gang og skriver et kort overblik (ingen hemmeligheder) til data/probe/.

Bruges fra workflowet "FindSalt probe" (manuelt). Eksempel: python -m findsalt.probe 59 727
"""
import collections
import json
import os
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

from . import config
from .fetch import _auth_header

FORMATS = ("DatexII", "Xml", "Json", "GeoJson")
OUT = os.path.join(config.DATA_DIR, "probe")


def local(tag):
    return tag.split("}", 1)[-1]


def summarize_xml(path):
    counts = collections.Counter()
    values = collections.defaultdict(collections.Counter)
    for _, el in ET.iterparse(path, events=("end",)):
        name = local(el.tag)
        counts[name] += 1
        txt = (el.text or "").strip()
        if txt and len(txt) < 120 and not el.findall("*"):
            if len(values[name]) < 40:
                values[name][txt] += 1
            elif txt in values[name]:
                values[name][txt] += 1
    return {"elementer": counts.most_common(150),
            "vaerdier": {k: v.most_common(40) for k, v in values.items()}}


def probe(ds_id):
    os.makedirs(OUT, exist_ok=True)
    res = {"id": ds_id, "forsoeg": []}
    for fmt in FORMATS:
        url = config.URL_TEMPLATE.format(id=ds_id, fmt=fmt)
        req = urllib.request.Request(url, headers={"Authorization": _auth_header(),
                                                   "User-Agent": "FindSalt-probe/0.1"})
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                body = r.read()
                ctype = r.headers.get("Content-Type")
        except urllib.error.HTTPError as e:
            res["forsoeg"].append({"fmt": fmt, "http": e.code})
            continue
        except Exception as e:  # noqa: BLE001
            res["forsoeg"].append({"fmt": fmt, "fejl": str(e)[:200]})
            continue
        res["forsoeg"].append({"fmt": fmt, "http": 200, "bytes": len(body), "type": ctype})
        raw = os.path.join(OUT, f"{ds_id}_{fmt}.raw")
        with open(raw, "wb") as f:
            f.write(body)
        with open(os.path.join(OUT, f"{ds_id}_{fmt}.head.txt"), "wb") as f:
            f.write(body[:60000])
        try:
            res["overblik"] = summarize_xml(raw)
        except ET.ParseError:
            res["overblik"] = "ikke XML"
        os.remove(raw)
        break
    with open(os.path.join(OUT, f"{ds_id}.json"), "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    print(ds_id, [a for a in res["forsoeg"]])


def main():
    for a in sys.argv[1:] or ["59", "727"]:
        probe(int(a))


if __name__ == "__main__":
    main()
