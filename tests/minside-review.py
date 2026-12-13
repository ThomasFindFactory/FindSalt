#!/usr/bin/env python3
"""
Dybdetjek af "Min side" (#/min-side) – intuitivitet, flow, rækkefølge, forklaringer.
Bruger netværks-mocking (Playwright page.route) til at simulere login og hentede
varsler, så vi kan se den FULDE logget-ind-oplevelse uden at røre den rigtige server.

Kør: cd tests && python3 minside-review.py   (kræver ./fetch-vendor.sh kørt én gang)
"""
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
DOCS = ROOT.parent / "docs"
VENDOR = ROOT / "vendor"
SITE = ROOT / "_minside-site"
OUT = ROOT / "out-minside"
PORT = 8932
VIEWPORT = {"width": 360, "height": 740}
ALERT_URL = "https://findstel.dk/findsalt/varsler.php"

results = []


def log(m):
    print(m)
    results.append(m)


def build_site():
    if SITE.exists():
        shutil.rmtree(SITE)
    shutil.copytree(DOCS, SITE)
    shutil.copytree(VENDOR, SITE / "vendor")
    idx = SITE / "index.html"
    html = idx.read_text(encoding="utf-8")
    for s, d in [
        ("https://unpkg.com/leaflet@1.9.4/dist/leaflet.css", "vendor/leaflet.css"),
        ("https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css", "vendor/maplibre-gl.css"),
        ("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", "vendor/leaflet.js"),
        ("https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js", "vendor/maplibre-gl.js"),
        ("https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.3/leaflet-maplibre-gl.js", "vendor/leaflet-maplibre-gl.js"),
    ]:
        html = html.replace(s, d)
    idx.write_text(html, encoding="utf-8")


def shot(page, name, full=True):
    page.screenshot(path=str(OUT / name), full_page=full)
    log(f"[screenshot] {name}")


def run():
    OUT.mkdir(parents=True, exist_ok=True)
    build_site()
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=str(SITE),
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    base = f"http://127.0.0.1:{PORT}"

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = browser.new_context(viewport=VIEWPORT, device_scale_factor=2, is_mobile=True,
                                       has_touch=True, locale="da-DK", permissions=["notifications"])
            # Sættes FØR hver sidelæsning (goto med nyt hash er ikke en fuld reload, så et
            # evaluate() efter goto() ville komme for sent til at undgå "Hvordan kommer du rundt?"-dialogen).
            ctx.add_init_script("localStorage.setItem('fs.typeAsked','1')")
            # Headless Chromium rapporterer altid Notification.permission som "denied" (ingen rigtig UI til at vise beskeder).
            # Til denne visuelle gennemgang af SIDENS OPBYGNING overskriver vi den til "granted", så vi kan se den rigtige
            # push-sektion (med områdeliste) i stedet for blokerings-beskeden. Tester IKKE rigtig push-levering.
            ctx.add_init_script("Object.defineProperty(Notification, 'permission', { get: () => 'granted' });")
            page = ctx.new_page()

            log("== A) Min side, ALDRIG tilmeldt (ingen fs.vtok, ingen areas, ingen type) ==")
            page.goto(base + "/#/min-side", wait_until="networkidle")
            page.wait_for_timeout(600)
            shot(page, "A-min-side-ny-bruger.png")
            log("Tekst (uddrag):\n" + page.locator("#view").inner_text()[:600] + "\n---")

            log("== B) Login-formular: indsend e-mail (mock 200 OK fra serveren) ==")
            page.route(ALERT_URL, lambda route: route.fulfill(
                status=200, content_type="application/json", body=json.dumps({"ok": True})))
            page.fill("#mineEmail", "thomas@findfactory.dk")
            page.click("#mineLogin button[type=submit]")
            page.wait_for_timeout(500)
            shot(page, "B-login-sendt.png", full=False)
            log("Besked: " + page.locator("#mineMsg").inner_text())
            page.unroute(ALERT_URL)

            log("== C) Logget ind MED aktive varsler + flere end 2 områder (typisk aktiv bruger) ==")
            mock_hent = {
                "ok": True, "email": "thomas@findfactory.dk",
                "omr": ["Hørsholm", "Allerød", "Kolding"],
                "saltes": True, "glat": True, "dage": 3, "nyt": True,
            }
            page.route(lambda u: u.startswith(ALERT_URL), lambda route: route.fulfill(
                status=200, content_type="application/json", body=json.dumps(mock_hent)))
            page.evaluate("localStorage.setItem('fs.vtok', JSON.stringify('a'.repeat(32)))")
            page.evaluate("localStorage.setItem('fs.areas', JSON.stringify(['Hørsholm','Allerød','Kolding']))")
            page.reload(wait_until="networkidle")   # goto til samme hash er et no-op i browseren – skal være en rigtig reload
            page.wait_for_timeout(900)
            shot(page, "C-min-side-logget-ind.png")
            log("Tekst (uddrag):\n" + page.locator("#view").inner_text()[:1500] + "\n---")

            log("== D) Samme logget-ind-side, men med push OGSÅ slået til på enheden (ser man dobbelt op?) ==")
            page.evaluate("""
              localStorage.setItem('fs.push', JSON.stringify({omr:['Hørsholm','Allerød'], email:'thomas@findfactory.dk', opt:{}, id:'x'}));
            """)
            page.reload(wait_until="networkidle")
            page.wait_for_timeout(900)
            shot(page, "D-min-side-logget-ind-plus-push.png")

            # Mål hvor lang siden faktisk er, og tæl hvor mange gange "Hørsholm" nævnes (dubletter i områdelister)
            full_text = page.locator("#view").inner_text()
            page_height = page.evaluate("document.querySelector('#view').scrollHeight")
            hoersholm_count = full_text.count("Hørsholm")
            log(f"#view scrollHeight: {page_height}px (viewporthøjde er kun {VIEWPORT['height']}px)")
            log(f"'Hørsholm' nævnt {hoersholm_count} gange på siden (områdeafkrydsning optræder hvor mange steder?)")
            headings = page.eval_on_selector_all("#view h1, #view h2", "els => els.map(e => e.textContent.trim())")
            log("Overskrifter i rækkefølge: " + " | ".join(headings))

            browser.close()
    finally:
        srv.terminate()
        srv.wait(timeout=5)
        if SITE.exists():
            shutil.rmtree(SITE)

    (OUT / "resultat.txt").write_text("\n".join(results), encoding="utf-8")
    log(f"\nFÆRDIG. Se {OUT}")


if __name__ == "__main__":
    run()
