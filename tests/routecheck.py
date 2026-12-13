#!/usr/bin/env python3
"""Hurtigt bredt tjek: besøger alle hovedsider på 360px mobilbredde og tjekker for
vandret scroll (overflow) og konsolfejl. Ikke en fuld UX-bedømmelse, bare en bred net."""
import shutil
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
DOCS = ROOT.parent / "docs"
VENDOR = ROOT / "vendor"
SITE = ROOT / "_route-site"
PORT = 8933
VIEWPORT = {"width": 360, "height": 740}

ROUTES = ["/", "/#/omraader", "/#/om", "/#/faq", "/#/privatliv", "/#/pro", "/#/min-side",
          "/#/vaelg", "/#/omraade/Kolding", "/#/feedback", "/#/installer"]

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

srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT)], cwd=str(SITE),
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
base = f"http://127.0.0.1:{PORT}"
ignorable = ("ERR_TUNNEL_CONNECTION_FAILED", "ERR_NAME_NOT_RESOLVED", "ERR_CONNECTION_REFUSED", "ERR_INTERNET_DISCONNECTED")

try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport=VIEWPORT, device_scale_factor=2, is_mobile=True, has_touch=True, locale="da-DK")
        ctx.add_init_script("localStorage.setItem('fs.typeAsked','1')")
        page = ctx.new_page()
        errs = []
        page.on("console", lambda m: errs.append((page.url, m.text)) if m.type == "error" and not any(x in m.text for x in ignorable) else None)
        page.on("pageerror", lambda e: errs.append((page.url, f"pageerror: {e}")))

        OUT = ROOT / "out-routes"
        OUT.mkdir(exist_ok=True)
        for route in ROUTES:
            page.goto(base + route, wait_until="networkidle")
            page.wait_for_timeout(600)
            sw = page.evaluate("document.documentElement.scrollWidth")
            cw = page.evaluate("document.documentElement.clientWidth")
            h = page.evaluate("document.querySelector('#view') ? document.querySelector('#view').scrollHeight : document.body.scrollHeight")
            overflow = sw > cw + 4
            name = route.replace("/", "_").replace("#", "") or "home"
            page.screenshot(path=str(OUT / f"{name}.png"), full_page=True)
            print(f"{route:30s} scrollWidth={sw} clientWidth={cw} {'VANDRET SCROLL!' if overflow else 'ok'}  sidehøjde={h}px")

        print(f"\nKonsolfejl i alt (ekskl. blokerede eksterne kald): {len(errs)}")
        for url, e in errs[:40]:
            print(f"  [{url}] {e}")
        browser.close()
finally:
    srv.terminate()
    srv.wait(timeout=5)
    shutil.rmtree(SITE, ignore_errors=True)
