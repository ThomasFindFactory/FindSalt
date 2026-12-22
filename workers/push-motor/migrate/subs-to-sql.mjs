// Konverterer den eksisterende abonnentfil (server/data/push.json fra one.com) til en SQL-fil, der kan
// importeres i D1 med: npx wrangler d1 execute findsalt-push --remote --file=seed.sql
//
// Brug:
//   1. Hent server/data/push.json fra one.com (File Manager) – INDEHOLDER PERSONDATA (e-mails), behandl varsomt.
//   2. node migrate/subs-to-sql.mjs /tmp/push.json > seed.sql
//   3. npx wrangler d1 execute findsalt-push --remote --file=seed.sql
//   4. Tjek antal rækker bagefter: npx wrangler d1 execute findsalt-push --remote --command="SELECT COUNT(*) FROM subs"
//      Skal matche antallet af nøgler i push.json.

import { readFileSync } from "node:fs";

const path = process.argv[2];
if (!path) { console.error("Brug: node subs-to-sql.mjs <sti til push.json>"); process.exit(1); }
const subs = JSON.parse(readFileSync(path, "utf8"));

function esc(s) { return String(s ?? "").replace(/'/g, "''"); }
const rows = [];
for (const [id, s] of Object.entries(subs)) {
  rows.push(`('${esc(id)}', '${esc(s.endpoint)}', '${esc(JSON.stringify(s.omr || []))}', '${esc(s.email || "")}', ` +
    `${s.glat ? 1 : 0}, ${s.saltes ? 1 : 0}, ${s.morgen ? 1 : 0}, ${s.daglig ? 1 : 0}, ` +
    `'${esc(JSON.stringify(s.tider || []))}', '${esc(JSON.stringify(s.tider_sendt || {}))}', '${esc(s.morgen_sendt || "")}', ` +
    `'${esc(JSON.stringify(s.sendt || {}))}', ${s.besked ? `'${esc(JSON.stringify(s.besked))}'` : "NULL"}, ` +
    `'${esc(JSON.stringify(s.test || []))}', '${esc(s.oprettet || new Date().toISOString())}', '${esc(s.opdateret || new Date().toISOString())}')`);
}
console.error(`${rows.length} abonnenter fundet.`);
if (!rows.length) process.exit(0);

// Indsættes i bidder af 200 (D1 har en grænse for statement-størrelse)
const CHUNK = 200;
for (let i = 0; i < rows.length; i += CHUNK) {
  console.log(`INSERT INTO subs (id, endpoint, omr, email, glat, saltes, morgen, daglig, tider, tider_sendt, morgen_sendt, sendt, besked, test_sendt, oprettet, opdateret) VALUES`);
  console.log(rows.slice(i, i + CHUNK).join(",\n") + ";");
}
