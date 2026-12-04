"""Logger hver ny saltning første gang, vi ser den.

Forskellen mellem 'første gang set' og selve saltningstidspunktet er den forsinkelse, Vejdirektoratet
ikke kunne oplyse. Med hentning hvert 30. minut er målingen præcis inden for ca. 30 minutter.
"""
import csv
import json
import os

from .timeutil import hours_between

FIELDS = ["route_id", "kilde", "kommune", "saltning", "foerst_set", "filens_tidspunkt",
          "forsinkelse_min_mod_fil", "forsinkelse_min_mod_hentning"]


def _load_seen(path):
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def record_new_events(routes, pub, fetched_at, state_path, csv_path):
    """Skriver nye (rute, saltningstidspunkt)-par til CSV. Returnerer antal nye."""
    seen = _load_seen(state_path)
    new_rows = []
    for r in routes:
        st = r["salting_time"]
        if st is None:
            continue
        key = r["route_id"]
        stamp = st.isoformat()
        if seen.get(key) == stamp:
            continue
        first_run = key not in seen
        seen[key] = stamp
        if first_run:
            continue  # første kørsel: kendte saltninger er ikke "nye"
        new_rows.append({
            "route_id": key,
            "kilde": r["source"],
            "kommune": r["municipality"],
            "saltning": stamp,
            "foerst_set": fetched_at.isoformat(),
            "filens_tidspunkt": pub.isoformat() if pub else "",
            "forsinkelse_min_mod_fil": round(hours_between(pub, st) * 60, 1) if pub else "",
            "forsinkelse_min_mod_hentning": round(hours_between(fetched_at, st) * 60, 1),
        })
    os.makedirs(os.path.dirname(state_path), exist_ok=True)
    tmp = state_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(seen, f)
    os.replace(tmp, state_path)
    if new_rows:
        exists = os.path.exists(csv_path)
        with open(csv_path, "a", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=FIELDS)
            if not exists:
                w.writeheader()
            w.writerows(new_rows)
    return len(new_rows)
