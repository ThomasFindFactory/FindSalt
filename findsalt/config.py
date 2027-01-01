"""Opsætning. Hemmeligheder (servicekonto) læses kun fra miljøvariabler, aldrig fra koden."""
import os

# Datasæt på Dataudveksleren (id, format, kort navn)
DATASETS = {
    "vinterman_ruter_info": {"id": 859, "fmt": "Xml", "every_min": 30},   # saltning pr. rute (Vinterman)
    "skyhost_ruter_info":   {"id": 1002, "fmt": "Xml", "every_min": 30},  # saltning pr. rute (Skyhost)
    "vejvejr_maalinger":    {"id": 1104, "fmt": "Xml", "every_min": 10},  # målestationer, inkl. saltmængde
    "vejvejr_placering":    {"id": 1105, "fmt": "Xml", "every_min": 1440},# stationernes navn og position
    "foere_vd":             {"id": 59, "fmt": "DatexII", "every_min": 10}, # føre (glat/sne) pr. kommune og vejklasse (Vinterman + statsveje)
    "foere_skyhost":        {"id": 727, "fmt": "Xml", "every_min": 10},    # føre pr. kommune og vejklasse (Skyhost-kommuner)
}

# Føre: en melding gælder højst så længe (timer); "outdated" fra kilden tæller aldrig
FOERE_MAX_H = 36
# Ældre glatmeldinger, som kilden stadig står ved (ikke "outdated"), vises svagt med dato i appen (feltet "aeldre"),
# ligesom på Trafikinfo – men udløser aldrig varsler. Efter så mange dage vises de slet ikke (1. jan. 2027).
FOERE_AELDRE_MAX_D = 60

# Download url fra popuppen "Service" på datasættets side (bekræftet 4. dec. 2026 for 859).
URL_TEMPLATE = os.environ.get(
    "FINDSALT_URL_TEMPLATE",
    "https://distribution.dataudveksler.app.vd.dk/api/dataset/{id}/latest/{fmt}",
)

# Login. Vejdirektoratets vejledning: systemer skal bruge OAuth 2.0 (client credentials mod Microsoft).
# Basic-login må kun bruges til lokale GIS-programmer.
AUTH_MODE = os.environ.get("FINDSALT_AUTH_MODE", "oauth")   # "oauth", "basic" eller "bearer"
# Ikke hemmelige (vises i popuppen "Service" på datasættets side):
TENANT_ID = os.environ.get("FINDSALT_TENANT_ID", "f1044067-8c60-4022-98d8-69306c5f7238")
CLIENT_ID = os.environ.get("FINDSALT_CLIENT_ID", "a00587b6-8df6-4d8e-8faf-f69f2399f397")  # servicekonto "FindSaltServer"
TOKEN_URL = os.environ.get("FINDSALT_TOKEN_URL", f"https://login.microsoftonline.com/{TENANT_ID}/oauth2/v2.0/token")
# Hemmelig: servicekontoens adgangskode. Kun som miljøvariabel / GitHub secret.
CLIENT_SECRET = os.environ.get("FINDSALT_CLIENT_SECRET", "")
# Til basic/bearer (bruges normalt ikke):
SERVICE_USER = os.environ.get("FINDSALT_USER", "")
SERVICE_PASSWORD = os.environ.get("FINDSALT_PASSWORD", "")
BEARER_TOKEN = os.environ.get("FINDSALT_TOKEN", "")

DATA_DIR = os.environ.get("FINDSALT_DATA_DIR", os.path.join(os.path.dirname(__file__), "..", "data"))

# Sæsonplan: uden for vintersæsonen hentes højst én gang i timen (cron-job.org kalder stadig hvert 10. min.)
SUMMER_MONTHS = (5, 6, 7, 8, 9)
SUMMER_MIN_INTERVAL_MIN = 55

# Regler for status (timer)
SALTING_NOW_MAX_H = 48      # Vejdirektoratet afslutter "aktiviteter" på Trafikkortet efter 48 timer
RECENT_H = 12               # "saltet inden for 12 timer"
WITHIN_H = 48               # "saltet inden for 48 timer"

# Kommunens samlede status (sedlen) skal afspejle en meningsfuld andel af dens ruter, ikke bare én enkelt
# rute ud af mange – ellers kan sedlen vise "Saltes nu" (rødt), mens næsten alle veje på kortet er gule.
# En status skal dække mindst denne andel (og mindst dette antal ruter) for at blive kommunens samlede status;
# ellers falder vi videre til næste, mindre akutte status i ORDER. 19. dec. 2026 (Thomas: sedlen og vejene skal stemme overens).
MUN_STATUS_MIN_SHARE = 0.10
MUN_STATUS_MIN_COUNT = 2
FEED_STALE_H = {            # hvor gammel en hel fil må være, før alt bliver "ukendt"
    # Rutefilerne udgives kun, når der sker noget (set huller på op til 4,6 t om aftenen og 3,3 t om natten, 11.-12. dec. 2026),
    # så en rolig kilde må ikke ligne en ødelagt. Robotten henter stadig hvert 10. min. og appen tjekker selv sin egen alder (3 t).
    "vinterman_ruter_info": 6,
    "skyhost_ruter_info": 6,
    "vejvejr_maalinger": 1,
}
STATION_STALE_MIN = 60      # en enkelt stations måling er for gammel efter 60 min
SALT_PRESENT_G_M2 = 0.5     # målt salt over dette (g/m²) tæller som "salt på vejen" – justeres efter test
