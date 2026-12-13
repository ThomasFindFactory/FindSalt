#!/usr/bin/env python3
"""
FindSalt.dk – automatisk mobil-UX-tjek via Playwright (Chromium, mobil-viewport/touch).

Hvorfor: Claude kan ikke tvinge en rigtig mobilvisning frem gennem Chrome-udvidelsen
(den styrer Thomas' browser i fuld skærm), og findsalt.dk/unpkg.com/tiles.openfreemap.org
er ikke tilgængelige fra denne sandkasse. Derfor:
  1) testes mod en lokal kopi af docs/ (den samme kode, der lige er pushet til main),
     serveret med en simpel HTTP-server, i stedet for det rigtige findsalt.dk,
  2) hentes Leaflet/MapLibre lokalt via npm (kør fetch-vendor.sh én gang) i stedet for
     unpkg.com, så kortmotoren overhovedet kan starte offline.

KENDTE BEGRÆNSNINGER (vigtige – læs før du stoler blindt på et "✅" herfra):
  - Kortfliser (OpenFreeMap/OpenStreetMap) kan ikke hentes – kortet bliver gråt/tomt,
    men markører, streger og pop-up-bokse ovenpå virker stadig, så de kan testes.
  - Det er Chromium, ikke ægte iOS Safari/WebKit – de fleste ting er ens, men Apple-
    specifikke finurligheder (PWA "Føj til hjemmeskærm", push-godkendelse) fanges ikke.
  - Rigtig GPS, rigtig push-levering til en låst telefon, og et rigtigt mobilnets
    svingende forhold kan ikke testes her – kun at koden/UI'en opfører sig rigtigt.
  - "❄ Glat"-markører findes kun, hvis den aktuelle kommunedata i docs/data/kommuner.json
    faktisk har glatføre et sted – ellers springer testen det tjek over.

Brug:
  cd findsalt/tests
  ./fetch-vendor.sh          # én gang, eller når Leaflet/MapLibre-version ændres
  python3 mobiltest.py       # kører testen, skriver skærmbilleder + resultat.txt til out/
"""
import shutil
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
DOCS = REPO / "docs"
VENDOR = ROOT / "vendor"
SITE = ROOT / "_site-copy"   # engangs-arbejdskopi, ikke en del af git
OUT = ROOT / "out"
PORT = 8930
VIEWPORT = {"width": 360, "height": 740}   # samme bredde som crash-testens "360 px"-fund

results = []


def log(msg):
    print(msg)
    results.append(msg)


def build_site_copy():
    if SITE.exists():
        shutil.rmtree(SITE)
    shutil.copytree(DOCS, SITE)
    if VENDOR.exists():
        vendor_dst = SITE / "vendor"
        shutil.copytree(VENDOR, vendor_dst)
        idx = SITE / "index.html"
        html = idx.read_text(encoding="utf-8")
        for src, dst in [
            ("https://unpkg.com/leaflet@1.9.4/dist/leaflet.css", "vendor/leaflet.css"),
            ("https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css", "vendor/maplibre-gl.css"),
            ("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", "vendor/leaflet.js"),
            ("https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js", "vendor/maplibre-gl.js"),
            ("https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.3/leaflet-maplibre-gl.js", "vendor/leaflet-maplibre-gl.js"),
        ]:
            html = html.replace(src, dst)
        idx.write_text(html, encoding="utf-8")
        log("Kortbiblioteker hentet lokalt (tests/vendor/) – kortmotoren kan starte offline.")
    else:
        log("ADVARSEL: tests/vendor/ findes ikke (kør ./fetch-vendor.sh først) – kortet starter IKKE, da unpkg.com er blokeret her.")


def shot(page, name):
    p = OUT / name
    page.screenshot(path=str(p))
    log(f"[screenshot] {name}")


def run():
    OUT.mkdir(parents=True, exist_ok=True)
    build_site_copy()

    srv = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT)],
        cwd=str(SITE), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    time.sleep(1)
    base = f"http://127.0.0.1:{PORT}"

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = browser.new_context(
                viewport=VIEWPORT, device_scale_factor=2, is_mobile=True, has_touch=True,
                user_agent="Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
                locale="da-DK",
            )
            console_errors = []
            page = ctx.new_page()
            page.on("console", lambda m: console_errors.append(f"{m.type}: {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))

            log("\n== 1) Forside ==")
            page.goto(base, wait_until="networkidle")
            page.wait_for_timeout(1200)
            shot(page, "01-forside.png")

            log("== 2) Vælg brugertype (Motorcyklist) ==")
            try:
                btn = page.get_by_text("Motorcyklist", exact=False).first
                if btn.count() and btn.is_visible():
                    btn.click()
                    page.wait_for_timeout(500)
            except Exception as e:
                log(f"(ikke nødvendigt/fejlede: {e})")
            shot(page, "02-kort-mapmode.png")

            log("== 3) Forklaring skjult som standard (fund 6) ==")
            try:
                legend_visible = page.locator(".m-legend").is_visible()
                log(f".m-legend synlig ved start: {legend_visible} (forventet: False)")
            except Exception as e:
                log(f"Kunne ikke tjekke .m-legend: {e}")

            log("== 4) '?' åbner/lukker forklaringen ==")
            try:
                leg_btn = page.locator("#mLegBtn")
                if leg_btn.count():
                    leg_btn.evaluate("el => el.click()")
                    page.wait_for_timeout(300)
                    shot(page, "03-forklaring-aaben.png")
                    leg_btn.evaluate("el => el.click()")
            except Exception as e:
                log(f"Forklaringsknap-test fejlede: {e}")

            log("== 5) '❄ Glat'-markør: popup skjules ikke bag statuskortet (fund 5) ==")
            try:
                for _ in range(8):
                    if page.locator(".ice-pin").count():
                        break
                    page.locator("#mZout").evaluate("el => el.click()")
                    page.wait_for_timeout(400)
                ice = page.locator(".ice-pin").first
                if ice.count():
                    ice.evaluate("el => el.click()")
                    page.wait_for_timeout(600)
                    shot(page, "04-glat-popup.png")
                    popup_box = page.locator(".leaflet-popup").first.bounding_box()
                    mstatus_box = page.locator("#mstatus").bounding_box()
                    if popup_box and mstatus_box:
                        overlap = not (popup_box["y"] + popup_box["height"] < mstatus_box["y"] or popup_box["y"] > mstatus_box["y"] + mstatus_box["height"])
                        log(f"Popup overlapper statuskortet lodret: {overlap} (forventet: False)")
                    else:
                        log("Kunne ikke måle popup/statuskort-positioner.")
                else:
                    log("Ingen '❄ Glat'-markør i dagens data – spring over (ikke en fejl).")
            except Exception as e:
                log(f"Glat-popup-test fejlede: {e}")

            log("== 6) Popup lukker ved faneskift (fund 19) ==")
            try:
                tabs = page.locator(".tabs a")
                if tabs.count() >= 2:
                    tabs.nth(1).evaluate("el => el.click()")
                    page.wait_for_timeout(500)
                    left = page.locator(".leaflet-popup").count()
                    log(f"Åbne popups efter faneskift: {left} (forventet: 0)")
            except Exception as e:
                log(f"Faneskift-test fejlede: {e}")

            log("== 7) Ukendt område viser 'Området findes ikke' (fund 7) ==")
            page.goto(base + "/#/omraade/Findes-ikke", wait_until="networkidle")
            page.wait_for_timeout(400)
            shot(page, "05-ukendt-omraade.png")
            log(f"Tekst: {page.locator('#view').inner_text()[:150]!r}")

            log("== 8) Søgning uden match viser besked (fund 8) ==")
            page.goto(base + "/#/vaelg", wait_until="networkidle")
            page.wait_for_timeout(400)
            page.locator("#q").fill("2800")
            page.wait_for_timeout(300)
            shot(page, "06-soegning-ingen-match.png")
            log(f"#noMatch synlig: {not page.locator('#noMatch').is_hidden()} (forventet: True)")

            log("== 9) Tryk-mål (≥44×44 px) på kortknapper ==")
            page.goto(base, wait_until="networkidle")
            page.wait_for_timeout(1200)
            for sel in ["#mLocate", "#mZin", "#mZout", "#mLegBtn"]:
                box = page.locator(sel).bounding_box()
                ok = box and box["width"] >= 44 and box["height"] >= 44
                log(f"{sel}: {box} {'OK' if ok else 'FOR LILLE'}")

            log("== 10) Konsolfejl (ekskl. kendte blokerede CDN/tile-kald) ==")
            ignorable = ("ERR_TUNNEL_CONNECTION_FAILED", "ERR_NAME_NOT_RESOLVED", "ERR_CONNECTION_REFUSED")
            real_errors = [e for e in console_errors if not any(x in e for x in ignorable)]
            for e in real_errors[:30]:
                log("  " + e)
            log(f"Rigtige konsolfejl: {len(real_errors)} (ignoreret {len(console_errors) - len(real_errors)} blokerede eksterne kald)")

            browser.close()
    finally:
        srv.terminate()
        srv.wait(timeout=5)
        if SITE.exists():
            shutil.rmtree(SITE)

    (OUT / "resultat.txt").write_text("\n".join(results), encoding="utf-8")
    log(f"\nFÆRDIG. Skærmbilleder og resultat.txt i {OUT}")


if __name__ == "__main__":
    run()
