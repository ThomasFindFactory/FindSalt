"""Rutenet (vejenes forløb) fra 881 (Vinterman) og 1001 (Skyhost).

Trin 1 (--probe): hent filerne og gem en lille prøve + optælling af XML-elementer i data/rutenet/,
så formatet kan læses, før vi bygger kortlaget. Selve filerne (100+ MB) gemmes ikke i repoet.
"""
import argparse
import collections
import json
import os
import sys
import xml.etree.ElementTree as ET

from . import config, fetch

RUTENET = {
    "vinterman_rutenet": {"id": 881, "fmt": "Xml", "every_min": 10080},
    "skyhost_rutenet": {"id": 1001, "fmt": "Xml", "every_min": 10080},
}


def _ln(tag):
    return tag.rsplit("}", 1)[-1]


def probe(path, out_prefix):
    counts = collections.Counter()
    examples = []
    depth_paths = collections.Counter()
    stack = []
    for ev, el in ET.iterparse(path, events=("start", "end")):
        if ev == "start":
            stack.append(_ln(el.tag))
            counts[stack[-1]] += 1
            if len(stack) <= 6:
                depth_paths["/".join(stack)] += 1
        else:
            stack.pop()
            # gem de første 3 elementer med id og indhold (typisk én rute med geometri)
            if len(examples) < 3 and el.get("id") is not None and len(list(el)):
                s = ET.tostring(el, encoding="unicode")
                if len(s) > 150:
                    examples.append(s[:8000])
    with open(out_prefix + "_head.txt", "w", encoding="utf-8") as f:
        with open(path, "r", encoding="utf-8", errors="replace") as src:
            f.write(src.read(30000))
    summary = {
        "bytes": os.path.getsize(path),
        "elementer": counts.most_common(60),
        "stier": depth_paths.most_common(60),
        "eksempler": examples,
    }
    with open(out_prefix + "_probe.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=1)
    return summary


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--out", default="data")
    a = ap.parse_args(argv)
    config.DATASETS.update(RUTENET)
    raw = os.path.join(a.out, "raw_rutenet")
    outdir = os.path.join(a.out, "rutenet")
    os.makedirs(outdir, exist_ok=True)
    ok = True
    for key in RUTENET:
        try:
            rec = fetch.fetch(key, raw, timeout=600)
            print(key, rec["bytes"], "bytes")
            if a.probe:
                s = probe(rec["fil"], os.path.join(outdir, key))
                print(key, "top:", s["elementer"][:10])
        except Exception as e:  # noqa: BLE001
            ok = False
            print(key, "FEJL:", e, file=sys.stderr)
            with open(os.path.join(outdir, key + "_fejl.txt"), "w") as f:
                f.write(str(e))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
