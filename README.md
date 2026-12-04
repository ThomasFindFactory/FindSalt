# FindSalt – datapipeline (fase 1)

Henter Vejdirektoratets saltdata hver halve time, laver en enkel status pr. kommune og
måler, hvor hurtigt nye saltninger dukker op. Det er grundlaget for at beslutte, om FindSalt-appen skal bygges.

Kræver kun Python 3.10+ (ingen ekstra pakker).

## Hvad den henter

| Datasæt | Indhold | Licens |
|---|---|---|
| 859 VintermanRuteInfo | Seneste saltning pr. rute (statsveje + 23 kommuner) | CC BY 4.0 |
| 1002 Skyhost rute info | Seneste saltning pr. rute (31 kommuner) | CC BY 4.0 |
| 1104 VejVejr målinger | Målestationer: saltmængde (kg/m², omregnes til g/m²), vejtemperatur, vejbane | CC BY 4.0 |
| 1105 VejVejr placering | Stationernes navn og position | CC BY 4.0 |

Kreditering i appen: "Data: Vejdirektoratet (Dataudveksleren), CC BY 4.0". Vejdirektoratet har bekræftet (30. nov. 2026),
at data må bruges i en app, også med betalte funktioner, og at automatisk hentning via servicekonto er i orden.

## Regler for status

- **Der saltes nu**: "salter nu" er sat, og seneste saltning er højst 48 timer gammel (Vejdirektoratets egen grænse).
- **Saltet inden for 12 / 48 timer**: ud fra seneste saltningstidspunkt.
- **Ingen saltning registreret**: der er ingen saltning i data. Vi skriver aldrig "saltfrit".
- **Ukendt – data ikke opdateret**: Vejdirektoratets fil er ældre end 3 timer (stationer: 1 time).
- Kommuner i Skyhost, hvis data ikke er opdateret i 14 dage, får en advarsel.
- "Data sidst opdateret" i appen er Vejdirektoratets eget filtidspunkt, ikke vores hentetidspunkt.

## Output (mappen `data/`)

- `app/kommuner.json` – status pr. kommune til appen
- `app/stationer.json` – status pr. målestation
- `log/koersler.csv` – én linje pr. kørsel (tidspunkter, antal, fejl)
- `log/nye_saltninger.csv` – hver ny saltning første gang den ses, med forsinkelse i minutter
- `state/` – hvad vi har set før (bruges til at finde nye saltninger)

Hvis en hentning fejler, bliver den gamle app-fil liggende og vises som "ukendt", når den bliver for gammel.

## Kør lokalt

Med filer hentet manuelt fra Dataudveksleren:

    python3 -m findsalt.run --offline <mappe> \
      --map vinterman_ruter_info=VintermanRuteInfoDatexII.xml \
      --map skyhost_ruter_info=Skyhost_vintertjeneste_rute_info.xml \
      --map vejvejr_maalinger="Measurement,+Road+Weather+Information+Stations+(VejVejr).xml" \
      --map vejvejr_placering="Placements,+Road+Weather+Information+Stations+(VejVejr).xml"

Med servicekonto:

    export FINDSALT_CLIENT_SECRET=...   # servicekontoens adgangskode
    python3 -m findsalt.run

Test: `python3 -m unittest -v tests.test_pipeline`

## Automatisk kørsel (GitHub Actions, gratis)

Filen `.github/workflows/findsalt.yml` kører pipelinen hver halve time og gemmer resultatet i repoet.
Servicekontoens adgangskode lægges som secret `FINDSALT_CLIENT_SECRET` i GitHub – aldrig i koden.

## Login (bekræftet 4. dec 2026)

VD's vejledning "Tilgå datasæt via HTTP/URL": OAuth2 client credentials mod Azure.
1. POST til `https://login.microsoftonline.com/f1044067-8c60-4022-98d8-69306c5f7238/oauth2/v2.0/token`
   med `client_id=<servicekonto-id>`, `scope=<servicekonto-id>/.default`, `client_secret=<adgangskode>`,
   `grant_type=client_credentials`.
2. GET `https://distribution.dataudveksler.app.vd.dk/api/dataset/{id}/latest/{fmt}` med `Authorization: Bearer <token>`.

Servicekonto "FindFactory" (id 9db7c6a2-487c-451e-8056-acc1b4203a2f) er tilknyttet 859, 1002, 1104 og 1105.
Adgangskoden kan ikke hentes igen; mistes den, oprettes en ny servicekonto og id'et ændres i `FINDSALT_CLIENT_ID`.
