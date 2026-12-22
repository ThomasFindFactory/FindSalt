// Konverterer den EKSISTERENDE VAPID-nøgle fra one.com (push-vapid.json, PEM-format) til JWK, så den kan
// importeres i Cloudflare Worker'en med crypto.subtle.importKey('jwk', ...). Vi genererer IKKE en ny nøgle –
// genbruger vi ikke den gamle, mister alle nuværende push-abonnenter deres push og skal tilmelde sig igen.
//
// Brug:
//   1. Hent server/data/push-vapid.json fra one.com (File Manager, findstel.dk/findsalt/data/).
//   2. Gem den lokalt, fx /tmp/push-vapid.json.
//   3. node migrate/pem-to-jwk.mjs /tmp/push-vapid.json
//   4. Outputtet giver dig to kommandoer til at sætte som Workers-secrets (wrangler secret put).
//   5. Tjek at "pub (uændret, skal matche push-vapid.json's 'pub')" rent faktisk matcher – ellers er noget galt.

import { readFileSync } from "node:fs";
import { createPrivateKey } from "node:crypto";

const path = process.argv[2];
if (!path) { console.error("Brug: node pem-to-jwk.mjs <sti til push-vapid.json>"); process.exit(1); }

const raw = JSON.parse(readFileSync(path, "utf8"));
if (!raw.pem || !raw.pub) { console.error("Filen mangler 'pem' eller 'pub' – er det den rigtige push-vapid.json?"); process.exit(1); }

const keyObj = createPrivateKey({ key: raw.pem, format: "pem" });
const jwk = keyObj.export({ format: "jwk" });

console.log("--- PUSH_VAPID_PRIVATE_JWK (hemmelig – vis aldrig i chat/skærmdeling) ---");
console.log(JSON.stringify(jwk));
console.log("\n--- PUSH_VAPID_PUBLIC_B64U (samme som push-vapid.json sin 'pub', skal være uændret) ---");
console.log(raw.pub);
console.log("\nSæt dem som secrets i workers/push-motor/:");
console.log("  npx wrangler secret put PUSH_VAPID_PRIVATE_JWK   (indsæt JSON-linjen ovenfor, Enter, Ctrl+D)");
console.log("  npx wrangler secret put PUSH_VAPID_PUBLIC_B64U   (indsæt 'pub'-værdien ovenfor)");
