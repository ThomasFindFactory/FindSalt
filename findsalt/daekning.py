"""Hvor mange kommuner får vi data fra? Maks. og min. i en periode, regnet ud fra robottens egne gemte filer i git.

Kør:  python3 -m findsalt.daekning 2026-12-10 2026-12-31     (fra-dato, til-dato, begge inkl.)
Kræver fuld git-historik for perioden (git clone uden --depth og uden --filter). Samme regel som "Ingen data lige nu" i appen (udenData i
docs/app.js): en kommune tæller med, når vi har et saltningstidspunkt eller et kendt føre. Statsveje tæller ikke med.
Et gammelt saltningstidspunkt bliver stående, også hvis kommunen holder op med at sende. Derfor viser "sendt_nyt" og
"tavse", hvem der faktisk har saltet eller meldt føre i perioden. Tavs kan også betyde, at der ikke var brug for salt.
"""
import json, subprocess, sys
from collections import Counter

FIL = "docs/data/kommuner.json"


def navn(k):
    n = k.replace(" Regionskommune", "").replace(" Kommune", "").strip()
    return {"Københavns": "København", "Bornholms": "Bornholm", "Nordfyn": "Nordfyns"}.get(n, n)


def med_data(d):
    """{kommune: seneste saltning (ISO) – eller "nu", hvis føret er kendt}"""
    ud = {}
    for kilde in (d.get("kommuner") or {}, d.get("foere_kommuner") or {}):
        for k, v in kilde.items():
            if k == "Statsveje" or not isinstance(v, dict):
                continue
            f = (v.get("foere") if "kommune" in v else v) or {}
            kendt = any(((f.get(x) or {}).get("status") or "ukendt") != "ukendt" for x in ("veje", "cykelstier"))
            tid = "nu" if kendt else max(v.get("seneste_saltning") or "", (f.get("veje") or {}).get("saltet") or "")
            if tid:
                ud[navn(k)] = max(tid, ud.get(navn(k), ""))      # "nu" sorterer efter alle datoer
    return ud


def git(*a, **k):
    return subprocess.run(["git", *a], capture_output=True, check=True, **k).stdout


def main(fra, til):
    log = git("log", f"--since={fra}T00:00:00", f"--until={til}T23:59:59", "--date=format-local:%Y-%m-%d %H:%M", "--format=%H|%cd", "--", FIL, text=True)
    commits = [l.split("|") for l in log.splitlines()]
    maal, set_, sidst = [], Counter(), {}
    commits.reverse()
    # Alle filer læses i ét kald (git cat-file --batch) – langt hurtigere end ét kald pr. måling
    ud = git("cat-file", "--batch", input="".join(f"{sha}:{FIL}\n" for sha, _ in commits).encode())
    i = 0
    for _, tid in commits:
        j = ud.index(b"\n", i); hoved = ud[i:j].split(); i = j + 1
        if hoved[-1] == b"missing":
            continue
        n = int(hoved[2]); raa = ud[i:i + n]; i += n + 1
        try:
            k = med_data(json.loads(raa))
        except ValueError:
            continue
        maal.append((len(k), tid, k)); set_.update(k.keys())
        for n_, t in k.items():
            sidst[n_] = max(t, sidst.get(n_, ""))
    if not maal:
        print(json.dumps({"fejl": "ingen målinger i perioden", "fra": fra, "til": til}, ensure_ascii=False)); return
    tavse = {n: t[:10] for n, t in sorted(sidst.items()) if t < fra}
    hoej, lav = max(maal, key=lambda x: x[0]), min(maal, key=lambda x: x[0])
    print(json.dumps({
        "fra": fra, "til": til, "maalinger": len(maal),
        "maks": hoej[0], "maks_tid": hoej[1], "min": lav[0], "min_tid": lav[1], "nu": maal[-1][0], "nu_tid": maal[-1][1],
        "mindst_en_gang": len(set_),
        "sendt_nyt": len(sidst) - len(tavse), "tavse": tavse,
        "ustabile": {k: f"{100 * n / len(maal):.0f} %" for k, n in sorted(set_.items()) if n < len(maal)},
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
