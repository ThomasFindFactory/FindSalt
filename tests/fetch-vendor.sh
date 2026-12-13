#!/usr/bin/env bash
# Henter Leaflet/MapLibre lokalt via npm (unpkg.com er ofte blokeret i lukkede netværk,
# fx Claudes sandkasse), så mobiltest.py kan køre kortet offline uden eksterne CDN-kald.
# Kortfliser (OpenFreeMap/OpenStreetMap) kan IKKE hentes denne vej – de kræver rigtig
# internetadgang. Se README.md for hvad det betyder for testdækningen.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf vendor-build vendor
mkdir -p vendor-build vendor
cd vendor-build
npm init -y >/dev/null 2>&1
npm install --no-audit --no-fund \
  leaflet@1.9.4 \
  maplibre-gl@4.7.1 \
  @maplibre/maplibre-gl-leaflet@0.1.3
cp node_modules/leaflet/dist/leaflet.js ../vendor/
cp node_modules/leaflet/dist/leaflet.css ../vendor/
cp -r node_modules/leaflet/dist/images ../vendor/
cp node_modules/maplibre-gl/dist/maplibre-gl.js ../vendor/
cp node_modules/maplibre-gl/dist/maplibre-gl.css ../vendor/
cp node_modules/@maplibre/maplibre-gl-leaflet/leaflet-maplibre-gl.js ../vendor/
cd ..
rm -rf vendor-build
echo "Vendor-filer klar i tests/vendor/"
