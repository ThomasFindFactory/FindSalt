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


# ---------- trin 2: kortfliser ----------
TILE_LON, TILE_LAT = 0.2, 0.1           # ca. 13 × 11 km
SIMPLIFY = 0.00006                      # ca. 4-7 m – usynligt på kortet, men halverer filstørrelsen
SKIP_TYPES = ("bicycle", "cycle", "foot", "pedestrian", "sidewalk", "path")


def _dp(pts, eps):
    """Douglas-Peucker uden rekursion. pts = [(lon, lat), ...]"""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (x1, y1), (x2, y2) = pts[i], pts[j]
        dx, dy = x2 - x1, y2 - y1
        n2 = dx * dx + dy * dy
        best, idx = 0.0, -1
        for k in range(i + 1, j):
            x, y = pts[k]
            if n2 == 0:
                d = (x - x1) ** 2 + (y - y1) ** 2
            else:
                t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / n2))
                d = (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2
            if d > best:
                best, idx = d, k
        if best > eps * eps and idx > 0:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [p for p, k in zip(pts, keep) if k]


def build_tiles(paths, outdir):
    """Læser rutenet-filer og skriver docs/data/ruter/<x>_<y>.json + index.json."""
    tiles = collections.defaultdict(lambda: collections.defaultdict(list))
    stats = collections.Counter()
    for path in paths:
        for ev, el in ET.iterparse(path, events=("end",)):
            if _ln(el.tag) != "predefinedLocationContainer":
                continue
            rid = el.get("id")
            rtype = ""
            lines = []
            for e in el.iter():
                ln = _ln(e.tag)
                if ln == "DRDRoadType":
                    rtype = (e.text or "").strip()
                elif ln == "coordinates" and e.text:
                    pts = []
                    for pair in e.text.split():
                        try:
                            lon, lat = pair.split(",")[:2]
                            pts.append((float(lon), float(lat)))
                        except ValueError:
                            continue
                    if len(pts) >= 2:
                        lines.append(pts)
            el.clear()
            if not rid or not lines:
                stats["uden_geometri"] += 1
                continue
            if any(k in rtype.lower() for k in SKIP_TYPES):
                stats["cykel_gang"] += 1
                continue
            stats["ruter"] += 1
            for pts in lines:
                s = _dp(pts, SIMPLIFY)
                stats["punkter_foer"] += len(pts)
                stats["punkter_efter"] += len(s)
                tx, ty = int(s[0][0] // TILE_LON), int(s[0][1] // TILE_LAT)
                flat = []
                for lon, lat in s:
                    flat += [round(lon, 5), round(lat, 5)]
                tiles[f"{tx}_{ty}"][rid].append(flat)
    os.makedirs(outdir, exist_ok=True)
    for f in os.listdir(outdir):
        if f.endswith(".json"):
            os.remove(os.path.join(outdir, f))
    total = 0
    for key, routes in tiles.items():
        p = os.path.join(outdir, key + ".json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(routes, f, separators=(",", ":"))
        total += os.path.getsize(p)
    index = {"tile_lon": TILE_LON, "tile_lat": TILE_LAT, "fliser": sorted(tiles), "stats": dict(stats), "bytes": total}
    with open(os.path.join(outdir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, separators=(",", ":"))
    return index


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--build", help="mappe til kortfliser, fx docs/data/ruter")
    ap.add_argument("--out", default="data")
    a = ap.parse_args(argv)
    config.DATASETS.update(RUTENET)
    raw = os.path.join(a.out, "raw_rutenet")
    outdir = os.path.join(a.out, "rutenet")
    os.makedirs(outdir, exist_ok=True)
    ok = True
    got = []
    for key in RUTENET:
        try:
            rec = fetch.fetch(key, raw, timeout=600)
            got.append(rec["fil"])
            print(key, rec["bytes"], "bytes")
            if a.probe:
                s = probe(rec["fil"], os.path.join(outdir, key))
                print(key, "top:", s["elementer"][:10])
        except Exception as e:  # noqa: BLE001
            ok = False
            print(key, "FEJL:", e, file=sys.stderr)
            with open(os.path.join(outdir, key + "_fejl.txt"), "w") as f:
                f.write(str(e))
    if a.build and ok and got:   # byg kun, hvis begge filer kom hjem – ellers forsvinder halvdelen af vejene
        idx = build_tiles(got, a.build)
        print("fliser:", len(idx["fliser"]), "bytes:", idx["bytes"], idx["stats"])
    if a.build:   # serviceniveau (860 + 1003) ændrer sig sjældent – hentes sammen med rutenettet
        try:
            from . import serviceniveau
            serviceniveau.main([os.path.join(a.build, "serviceniveau.json")])
        except Exception as e:  # noqa: BLE001
            print("serviceniveau FEJL:", e, file=sys.stderr)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
