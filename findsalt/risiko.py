"""Risiko for glatføre pr. målestation (prototype, vises ikke i appen endnu).

Bygger kun på målinger fra vejbanen (datasæt 1104): vejtemperatur, vejbanens tilstand,
målt salt og – hvis Vejdirektoratet sender dem – dugpunkt og frysepunkt for saltopløsningen.
Det er et øjebliksbillede af vejen NU, ikke en prognose, og det er en risiko – aldrig en garanti.
"""

# Vejbane-tilstande (weatherRelatedRoadConditionType), der betyder vand eller is på vejen
WET = {"moist", "wet", "streamingWater", "surfaceWater", "dew", "chemicallyWet"}
FROZEN = {"ice", "iceOnRoad", "blackIce", "frost", "frostOnRoad", "snow", "snowOnRoad", "looseSnow",
          "packedSnow", "slush", "slushOnRoad", "freezingOfWetRoads", "icyPatches", "freezingRain"}

# Grænser – kalibreres efter testnætterne (se claude/FindSalt-risiko-glatfore.md)
FROST_C = 0.0        # vejen under frysepunktet
NEAR_C = 1.0         # tæt på frysepunktet
SALT_OK_G_M2 = 5.0   # målt salt herover regnes som virksomt (foreløbigt gæt – spørg Vejdirektoratet)
DEW_MARGIN_C = 0.5   # dugpunkt over vejtemperatur minus denne margin → rim kan dannes

LEVELS = ("hoej", "mulig", "lav")


def station_risk(st):
    """st = én station fra stationer.json. Returnerer (niveau, grund)."""
    t = st.get("vejtemperatur_c")
    if t is None or st.get("status") == "ukendt":
        return "ukendt", "ingen frisk vejtemperatur"
    surf = set(st.get("vejbane") or [])
    salt = st.get("salt_g_m2")
    dew = st.get("dugpunkt_c")
    freeze = st.get("frysepunkt_c")
    salted = salt is not None and salt >= SALT_OK_G_M2
    # Frysepunktet for saltopløsningen er det bedste mål, når det findes: er vejen varmere end det, fryser vandet ikke
    if freeze is not None and t > freeze + 0.5 and not (surf & FROZEN):
        return ("mulig" if t <= NEAR_C else "lav"), "salt holder vejen fri (frysepunkt {:.1f} °C)".format(freeze)
    if surf & FROZEN and t <= NEAR_C:
        return "hoej", "is, sne eller sjap målt på vejen"
    wet = bool(surf & WET)
    frost_forming = dew is not None and t <= FROST_C and dew >= t - DEW_MARGIN_C
    if t <= FROST_C and (wet or frost_forming) and not salted:
        return "hoej", "rim kan dannes" if frost_forming and not wet else "våd vej under frysepunktet"
    if t <= FROST_C and (wet or frost_forming):
        return "mulig", "våd vej under frysepunktet, men salt målt"
    if t <= NEAR_C and wet:
        return "mulig", "våd vej tæt på frysepunktet"
    if t <= FROST_C:
        return "mulig", "tør vej under frysepunktet"
    return "lav", ""
