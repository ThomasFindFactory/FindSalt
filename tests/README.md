# Mobil-UX-tjek (uden Thomas' telefon)

Automatisk tjek af mobilvisningen, så Claude selv kan verificere UX-rettelser uden at
Thomas skal bruge tid på det. Kører Chromium med en rigtig mobil-viewport (360×740,
touch) mod en lokal kopi af `docs/`.

## Kør det

```
cd tests
./fetch-vendor.sh   # én gang (eller når Leaflet/MapLibre-versionen i index.html ændres)
python3 mobiltest.py
```

Resultat og skærmbilleder lander i `tests/out/`.

## Hvad det IKKE erstatter

- **Rigtig GPS**, et rigtigt mobilnets svingende forhold, og push-levering til en låst
  telefon – det kræver en rigtig telefon (Fase 2 punkt 13).
- **Ægte iOS Safari/WebKit** – dette er Chromium. De fleste layout/CSS-ting er ens, men
  Apple-specifikke ting (PWA "Føj til hjemmeskærm", push-godkendelse) bør stadig tjekkes
  på en rigtig iPhone før lancering.
- **Rigtige kortfliser** – findsalt.dk's sandkasse-netværk kan ikke nå
  tiles.openfreemap.org, så kortets baggrund er gråt/tomt her. Markører, streger og
  pop-up-bokse ovenpå virker og kan testes.

`tests/vendor/` og `tests/_site-copy/` er ikke en del af git (se `.gitignore`) – de
genskabes/nedhentes, når scriptet køres.
