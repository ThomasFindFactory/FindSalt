# Flytning af push-motoren fra one.com til Cloudflare Workers

Rækkefølge – spring ingen trin over, især ikke VAPID-nøglen (ellers mister alle abonnenter deres push).

## 1. Opret Cloudflare-ressourcerne
```
cd workers/push-motor
npx wrangler login                          # kun første gang på en ny maskine
npx wrangler d1 create findsalt-push        # giver en database_id – sæt den ind i wrangler.toml
npx wrangler d1 execute findsalt-push --remote --file=schema.sql
```

## 2. Hent de to datafiler fra one.com
Via File Manager (findstel.dk/findsalt/data/):
- `push-vapid.json` – VAPID-nøglen (PEM). **Må ikke gemmes i git eller deles i chat.**
- `push.json` – de nuværende abonnenter (indeholder e-mails – persondata, behandl varsomt).

Gem dem lokalt, fx i `/tmp/`.

## 3. Konvertér og importér
```
node migrate/pem-to-jwk.mjs /tmp/push-vapid.json
# → sæt de to secrets den beder om:
npx wrangler secret put PUSH_VAPID_PRIVATE_JWK
npx wrangler secret put PUSH_VAPID_PUBLIC_B64U

node migrate/subs-to-sql.mjs /tmp/push.json > /tmp/seed.sql
npx wrangler d1 execute findsalt-push --remote --file=/tmp/seed.sql
npx wrangler d1 execute findsalt-push --remote --command="SELECT COUNT(*) FROM subs"
# ^ skal matche antal nøgler i push.json
```

## 4. Deploy og test – UDEN at røre produktionen endnu
```
npx wrangler deploy
```
Testerne nedenfor peger IKKE docs/app.js eller docs/sw.js om endnu – det sker først i trin 6.
- `GET  https://findsalt-push.<konto>.workers.dev/?a=key` → skal give samme offentlige nøgle som i push-vapid.json
- `POST .../?a=test` med et EGET testabonnement (opret ét i browserens devtools eller en lille testside) → tjek at du modtager push
- `GET  .../?a=tjek` → skal svare `{"ok":true,...}`-agtigt uden fejl (init:true første gang, da state er tom)

**Vigtigt i testfasen:** rør IKKE push.json/push-state.json på one.com, og lad `server/push.php` blive ved med at køre som i dag – de to systemer må ikke sende til de SAMME rigtige abonnenter samtidig, så længe begge er aktive, ellers får brugerne dobbelt besked.

## 5. Automatisk udgivelse (GitHub Actions)
`.github/workflows/cloudflare-push-deploy.yml` deployer automatisk ved push til `main`, hvis filer under `workers/push-motor/` ændres. Kræver et `CLOUDFLARE_API_TOKEN` med ret til **Workers Scripts: Edit** og **D1: Edit** (det eksisterende token er kun scoped til Pages – enten udvid det, eller opret et nyt og brug samme secret-navn).

## 6. Cutover (når trin 4 er grundigt testet)
1. Ret `docs/config.json`'s `"push":{"url":...}` til Workerens adresse (eller det custom domain, hvis du sætter et op).
2. Ret `PUSH_URL` i `docs/sw.js` til samme adresse, bump cache-version som altid.
3. Hæv `?v=` og push som en normal udgivelse.
4. Fjern `server/push.php`'s kald fra `varsler.php` (linjen med `require_once __DIR__ . '/push.php'`), så push ikke længere også sendes fra one.com – ellers får alle dobbelt besked.
5. Test grundigt på rigtig telefon (abonnér, test-push, "slå fra") før du stoler på det 100%.
6. Behold `push.json`/`push-vapid.json` på one.com som backup i mindst en måned, rør dem ikke.
