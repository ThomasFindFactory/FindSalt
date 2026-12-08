"""Læser DATEX II-filer fra Vinterman (859), Skyhost (1002) og VejVejr (1104/1105).

Bruger kun standardbiblioteket. Navnerum ignoreres, så små ændringer i DATEX-versioner ikke knækker læsningen.
"""
import xml.etree.ElementTree as ET

from .timeutil import parse_ts


def _ln(el):
    return el.tag.rsplit("}", 1)[-1]


def _first(el, name):
    for e in el.iter():
        if _ln(e) == name:
            return e
    return None


def _text(el, name):
    """Tekst fra første element med navnet; samler også tekst fra underelementer (fx <measurementTimeDefault>)."""
    e = _first(el, name)
    if e is None:
        return ""
    return "".join(e.itertext()).strip()


def publication_time(root):
    return parse_ts(_text(root, "publicationTime"))


def parse_route_info(path, source):
    """Saltning pr. rute. source = 'vinterman' eller 'skyhost'.

    Returnerer (publication_time, [rute, ...]). Rute-id præfikses med kilden, fordi id-rummene kan overlappe.
    """
    root = ET.parse(path).getroot()
    pub = publication_time(root)
    routes = []
    for ed in root.iter():
        if _ln(ed) != "elaboratedData":
            continue
        ref = _first(ed, "predefinedLocationReference")
        if ref is None:
            continue
        salting_now = _text(ed, "DRDSaltingNow").lower() == "true"
        routes.append({
            "route_id": f"{source}:{ref.get('id')}",
            "source": source,
            "municipality": _text(ed, "municipality") or "Ukendt",
            "salting_time": parse_ts(_text(ed, "DRDSaltingTime")),
            "salting_now": salting_now,
            "condition": _text(ed, "DRDConditionType") or None,
            "road_class": _text(ed, "DRDRoadClass") or None,
            "service_level": _text(ed, "DRDWinterServiceLevel") or None,
            # Skyhost har et rigtigt tidspunkt pr. rute; i Vinterman er det filens tidspunkt.
            "measured_at": parse_ts(_text(ed, "measurementOrCalculationTime")),
        })
    return pub, routes


def parse_station_placements(path):
    """Stationernes navn og position (1105). Returnerer {station_id: {...}}."""
    root = ET.parse(path).getroot()
    out = {}
    for s in root.iter():
        if _ln(s) != "measurementSite":
            continue
        sid = s.get("id")
        lat = _text(s, "latitude")
        lon = _text(s, "longitude")
        out[sid] = {
            "station_id": sid,
            "name": _text(s, "value") or sid,
            "lat": float(lat) if lat else None,
            "lon": float(lon) if lon else None,
        }
    return out


# DATEX II-felter i 1104, som (hvis de findes) gør glatførerisikoen bedre
EXTRA_TEMPS = {
    "dewPointTemperature": "dew_c",
    "airTemperature": "air_c",
    "protectionTemperature": "freeze_c",
    "freezingPointTemperature": "freeze_c",
}


def parse_station_measurements(path):
    """Målinger (1104). Saltmængde i feltet kilogramsConcentration er kg/m² (bekræftet af VD) – omregnes til g/m²."""
    root = ET.parse(path).getroot()
    pub = publication_time(root)
    out = {}
    for s in root.iter():
        if _ln(s) != "siteMeasurements":
            continue
        ref = None
        for c in s:
            if _ln(c) == "measurementSiteReference":
                ref = c
                break
        if ref is None:
            continue
        sid = ref.get("id")
        salt = []
        road_t = []
        cond = []
        extra = {}   # dugpunkt, lufttemperatur, frysepunkt for saltopløsningen – bruges til "risiko for glatføre"
        for e in s.iter():
            n = _ln(e)
            if n in EXTRA_TEMPS:
                t = _first(e, "temperature")
                v = _float(t.text) if t is not None and t.text else _float(e.text)
                if v is not None:
                    extra.setdefault(EXTRA_TEMPS[n], []).append(v)
                continue
            if n == "kilogramsConcentration" and e.text:
                salt.append(round(float(e.text) * 1000.0, 3))  # kg/m² -> g/m²
            elif n == "roadSurfaceTemperature":
                t = _first(e, "temperature")
                if t is not None and t.text:
                    road_t.append(float(t.text))
            elif n == "weatherRelatedRoadConditionType" and e.text:
                cond.append(e.text.strip())
        out[sid] = {
            "station_id": sid,
            "measured_at": parse_ts(_text(s, "measurementTimeDefault")),
            "salt_g_m2": salt,
            "road_temp_c": road_t,
            "surface": cond,
            **{k: v for k, v in extra.items()},
        }
    return pub, out


def _float(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def _valid_salting(ts):
    """Vejdirektoratet bruger 1899-12-30 som 'ingen registrering'."""
    return ts if ts is not None and ts.year >= 2000 else None


def parse_road_conditions(path):
    """Føre pr. kommune og vejklasse (datasæt 59 og 727). Returnerer en liste af meldinger."""
    root = ET.parse(path).getroot()
    out = []
    for ed in root.iter():
        if _ln(ed) != "elaboratedData":
            continue
        mun = _text(ed, "municipality")
        if not mun:
            continue
        out.append({
            "municipality": mun,
            "road_class": _text(ed, "DRDRoadClass"),
            "condition": _text(ed, "DRDConditionType"),          # normal / winterCondition / outdated
            "weather": _text(ed, "weatherRelatedRoadConditionType"),  # other / icyPatches / ...
            "comment": _text(ed, "DRDComment"),
            "time": parse_ts(_text(ed, "measurementOrCalculationTime")),
            # Seneste saltning pr. vejklasse (det Trafikinfo viser). 1899-12-30 = ingen registrering.
            "salting_time": _valid_salting(parse_ts(_text(ed, "DRDSaltingTime"))),
            "lat": _float(_text(ed, "latitude")),
            "lon": _float(_text(ed, "longitude")),
        })
    return out
