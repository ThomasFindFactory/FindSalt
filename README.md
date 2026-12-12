# FindSalt

Webapp, der viser, hvornår vejene sidst er saltet, og hvor der måles salt på vejen. Primær målgruppe: motorcyklister.
Lavet af FindFactory (CVR 46911741). Testversion – åbner på **https://findsalt.dk**.

## Sådan hænger det sammen

```
Vejdirektoratet (Dataudveksleren)
   │  servicekonto "FindSaltServer" (OAuth), datasæt 859, 1002, 1104, 1105
   ▼
GitHub Actions (.github/workflows/findsalt.yml) – startes hvert 10. min. af cron-job.org (+ GitHubs egen cron som reserve)
   │  python -m findsalt.run  → data/app/*.json + logs
   ▼
docs/  (GitHub Pages → findsalt.dk)
   index.html, app.js, app.css   webappen (PWA)
   data/kommuner.json            status pr. kommune
   data/stationer.json           status pr. målestation
   ads.json                      annoncer (tom = "Din annonce her?")
   config.json                   Matomo + adresse til Pro-tilmelding
   ▼
one.com-webhotellet (findstel.dk)
   /stats/                 Matomo (FindSalt = site 1), cookiefri, IP anonymiseret
   /findsalt/tilmeld.php   Pro-tilmelding (kopi i server/tilmeld.php)
```

## Data og licens

| Datasæt | Indhold |
|---|---|
| 859 | Seneste saltning pr. rute – statsveje + kommuner på Vinterman |
| 1002 | Seneste saltning pr. rute – kommuner på Skyhost |
| 1104 | Målestationer: saltmængde (kg/m² → g/m²), vejtemperatur, vejbane |
| 1105 | Stationernes navn og position |

Alle er CC BY 4.0. Kreditering i appen: "Data: Vejdirektoratet, CC BY 4.0". Vejdirektoratet har bekræftet
(30. nov. 2026), at data må bruges i en app med betalte funktioner og hentes automatisk via servicekonto.

## Regler for status

- **Der saltes nu**: "salter nu" + seneste saltning højst 48 t gammel (Vejdirektoratets egen grænse).
- **Saltet inden for 12 / 48 timer**, **ingen saltning de seneste 48 timer**, **ingen saltning registreret**.
- Vi skriver aldrig "saltfrit".
- **Ukendt**: rutefilen er > 6 t gammel (kilden udgiver kun ved hændelser; set huller på 4,6 t), stationer > 1 t, vores egen fil > 3 t. Appen viser selv "ukendt", hvis kørslerne går i stå.
- "Data opdateret" = Vejdirektoratets egne filtidspunkter.

## Login til Vejdirektoratet

OAuth2 client credentials (vejledningen "Tilgå datasæt via HTTP/URL"):
1. POST `https://login.microsoftonline.com/f1044067-8c60-4022-98d8-69306c5f7238/oauth2/v2.0/token`
   med `client_id`, `scope=<client_id>/.default`, `client_secret`, `grant_type=client_credentials`.
2. GET `https://distribution.dataudveksler.app.vd.dk/api/dataset/{id}/latest/Xml` med Bearer-token.

Servicekonto: **FindSaltServer**, id `a00587b6-8df6-4d8e-8faf-f69f2399f397` (i `findsalt/config.py`).
Adgangskoden ligger kun som GitHub secret `FINDSALT_CLIENT_SECRET` og hos Thomas. Den kan ikke hentes igen –
mistes den, oprettes en ny servicekonto, tilknyttes de fire datasæt, og id'et rettes i `config.py`.

## Vækkeur (cron-job.org)

GitHubs egen tidsplan springer ofte kørsler over. Derfor starter cron-job.org (Thomas' konto) workflowet hvert 10. minut:

- Job "FindSalt datahentning": `POST https://api.github.com/repos/ThomasFindFactory/FindSalt/actions/workflows/findsalt.yml/dispatches`, body `{"ref":"main"}`.
- Headers: `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `Content-Type: application/json`, `Authorization: Bearer <token>`.
- Token: fine-grained "findsalt-vaekkeur", kun dette repo, Actions = Read and write, udløber 30. nov. 2027. Fornyes på GitHub > Settings > Developer settings og indsættes i jobbet.
- Svar 204 = OK. 401 = token mangler/udløbet.

## Robusthed

- Afbrudte/ugyldige XML-filer afvises før de gemmes; ét nyt forsøg efter 10 s.
- En ødelagt kilde stopper ikke resten.
- `kommuner.json` overskrives ikke, hvis en rutekilde mangler (ellers ville kommuner forsvinde og ligne "ingen data").

## Annoncer

Rediger `docs/ads.json`: tilføj `{ "id", "billede" (960×300 px), "alt", "link", "placering": ["home","omraade","kort"], "fra", "til" }`
i `annoncer`. Annoncer mærkes altid "Annonce". Ingen sporing ud over et Matomo-klik.

## Pro (kommer snart)

Forside-kort og klokkeknap på kommunesider → `#/pro` med e-mail-tilmelding. Gemmes i
`findstel.dk/findsalt/data/pro-tilmeldinger.csv` (lukket mappe, hentes via one.com File Manager).
Thomas får mail ved hver tilmelding; brugeren får kvittering. Matomo-events: Pro/klik, Pro/vist, Pro/tilmeldt.

## Kør lokalt

    python3 -m findsalt.run --offline <mappe med xml-filer> --map ...   # se findsalt/run.py
    python3 -m unittest -v tests.test_pipeline
    cd docs && python3 -m http.server     # appen (kopiér data/app/*.json til docs/data/)
