"""Henter datasæt fra Dataudveksleren med servicekontoen. Kun standardbiblioteket."""
import base64
import http.client
import json
import os
import shutil
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

from . import config
from .timeutil import now_utc


class FetchError(Exception):
    pass


_token_cache = {"token": None, "expires": 0.0}


def _oauth_token():
    """Henter en midlertidig token fra Microsoft (client credentials). Genbruges, til den næsten er udløbet."""
    if _token_cache["token"] and time.time() < _token_cache["expires"] - 60:
        return _token_cache["token"]
    if not config.CLIENT_SECRET:
        raise FetchError("FINDSALT_CLIENT_SECRET mangler (servicekontoens adgangskode)")
    body = urllib.parse.urlencode({
        "client_id": config.CLIENT_ID,
        "scope": f"{config.CLIENT_ID}/.default",
        "client_secret": config.CLIENT_SECRET,
        "grant_type": "client_credentials",
    }).encode()
    req = urllib.request.Request(config.TOKEN_URL, data=body, method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.load(resp)
    except urllib.error.HTTPError as e:
        # Microsoft returnerer en fejlkode (fx invalid_client) – vis den, men aldrig hemmeligheden
        try:
            err = json.load(e).get("error", "")
        except Exception:
            err = ""
        raise FetchError(f"Token kunne ikke hentes: HTTP {e.code} {err}".strip()) from e
    except (urllib.error.URLError, http.client.HTTPException, OSError) as e:
        raise FetchError(f"Token kunne ikke hentes: {e.__class__.__name__}") from e
    tok = data.get("access_token")
    if not tok:
        raise FetchError("Token-svar uden access_token")
    _token_cache["token"] = tok
    _token_cache["expires"] = time.time() + float(data.get("expires_in", 3000))
    return tok


def _auth_header():
    if config.AUTH_MODE == "oauth":
        return "Bearer " + _oauth_token()
    if config.AUTH_MODE == "bearer":
        if not config.BEARER_TOKEN:
            raise FetchError("FINDSALT_TOKEN mangler")
        return "Bearer " + config.BEARER_TOKEN
    if not (config.SERVICE_USER and config.SERVICE_PASSWORD):
        raise FetchError("FINDSALT_USER og FINDSALT_PASSWORD mangler")
    raw = f"{config.SERVICE_USER}:{config.SERVICE_PASSWORD}".encode()
    return "Basic " + base64.b64encode(raw).decode()


def fetch(key, dest_dir, timeout=120, validators=None):
    """Henter ét datasæt til dest_dir/<key>.xml. Returnerer en logpost (dict). Skriver atomisk.

    validators = {"etag": ..., "last_modified": ...} fra sidste hentning. Findes den gamle fil, spørger vi
    serveren "er den ændret?" – svarer den 304, genbruges den gamle fil, og der hentes ingen data.
    """
    ds = config.DATASETS[key]
    url = config.URL_TEMPLATE.format(id=ds["id"], fmt=ds["fmt"])
    started = now_utc()
    os.makedirs(dest_dir, exist_ok=True)
    final = os.path.join(dest_dir, f"{key}.xml")
    headers = {
        "Authorization": _auth_header(),
        "User-Agent": "FindSalt-datapipeline/0.2",
        "Accept": "application/xml, */*",
    }
    v = validators or {}
    if os.path.exists(final):
        if v.get("etag"):
            headers["If-None-Match"] = v["etag"]
        if v.get("last_modified"):
            headers["If-Modified-Since"] = v["last_modified"]
    req = urllib.request.Request(url, headers=headers)
    etag = lm = None
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            fd, tmp = tempfile.mkstemp(dir=dest_dir, suffix=".part")
            with os.fdopen(fd, "wb") as f:
                shutil.copyfileobj(resp, f)
            size = os.path.getsize(tmp)
            if size == 0:
                os.remove(tmp)
                raise FetchError("tom fil")
            try:  # en afbrudt download må aldrig erstatte den sidste gode fil
                ET.parse(tmp)
            except ET.ParseError as pe:
                os.remove(tmp)
                raise FetchError(f"ufuldstændig XML ({pe})")
            os.replace(tmp, final)
            status = resp.status
            etag, lm = resp.headers.get("ETag"), resp.headers.get("Last-Modified")
    except urllib.error.HTTPError as e:
        if e.code == 304 and os.path.exists(final):   # uændret siden sidst – brug den gemte fil
            return {"datasaet": ds["id"], "key": key, "url": url, "http": 304, "bytes": 0,
                    "hentet": started.isoformat(), "fil": final, "uaendret": True,
                    "etag": v.get("etag"), "last_modified": v.get("last_modified")}
        raise FetchError(f"HTTP {e.code} for datasæt {ds['id']}") from e
    except urllib.error.URLError as e:
        raise FetchError(f"Netværksfejl for datasæt {ds['id']}: {e.reason}") from e
    except (http.client.HTTPException, OSError) as e:  # afbrudt forbindelse, timeout o.l.
        raise FetchError(f"Forbindelsesfejl for datasæt {ds['id']}: {e.__class__.__name__}: {e}") from e
    return {
        "datasaet": ds["id"], "key": key, "url": url, "http": status,
        "bytes": size, "hentet": started.isoformat(), "fil": final,
        "etag": etag, "last_modified": lm,
    }
