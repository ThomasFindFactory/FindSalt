// FindSalt – push-motor på Cloudflare Workers (afløser server/push.php på one.com, fase 2 trin 2).
// Samme HTTP-kontrakt som push.php, så docs/app.js og docs/sw.js kun skal ændre URL (config.json "push.url"),
// ikke selve koden. Web Push med VAPID, uden payload – nøjagtig samme model som før.
//
//   GET  ?a=key          offentlig VAPID-nøgle
//   POST ?a=abonner      {sub:{endpoint,keys}, omr[], email, glat, saltes, morgen, tider[], daglig} – trigger
//                        også (i baggrunden, fejler stille) et server-til-server-kald til varsler.php, der
//                        tilbyder brugeren mail-dobbelt-opt-in med samme områder (se VARSLER_URL/syncTilMail,
//                        kræver PUSH_TILMELD_SECRET som wrangler secret – 28. dec. 2026)
//   POST ?a=stop         {endpoint}
//   GET  ?a=besked&ep=   seneste besked til denne telefon
//   POST ?a=test         {endpoint} – send et test-push (højst 3 pr. time pr. telefon)
//   GET  ?a=tjek&n=...   manuelt tjek (normalt kører det på cron-triggeren nedenfor, ikke denne rute) –
//                        kræver hemmeligheden i TJEK_SECRET (wrangler secret put), ellers 403. Tilføjet
//                        22. dec. 2026 efter teknisk audit: uden dette kunne hvem som helst udefra kalde
//                        ruten (dog uden effekt oftere end hvert 110. sekund pga. køletiden i pushTjek).
//   POST ?a=admin-slet&n=... {email} – sletter ALLE push-abonnementer for en e-mail (en person kan i
//                        princippet have flere enheder/endpoints under samme e-mail). Kaldes server-til-
//                        server fra varsler-admin.inc.php's "Slet"-knap (29. dec. 2026, Top 10 #8 – admin
//                        "Slet" slettede før kun mail-abonnenten i varsler.json og lod evt. push-tilmelding
//                        for samme e-mail stå tilbage, uden nogen vej til at fjerne den igen fra admin).
//                        Samme hemmelighed som admin-liste (ADMIN_LIST_SECRET).
//
// VIGTIGT ved migrering: VAPID-nøglerne skal være DE SAMME som på one.com (PUSH_VAPID_PRIVATE_JWK/
// PUSH_VAPID_PUBLIC_B64U, sat som secrets) – ellers mister alle eksisterende abonnenter deres push og skal
// tilmelde sig igen (se migrate/README.md).

const APP_URL = "https://findsalt.dk/";
// 28. dec. 2026 ("00 Overblik"): ?a=abonner skrev kun til D1 – e-mailen blev aldrig en rigtig mail-abonnent
// på one.com (kun vist i admin). Efter en push-tilmelding kaldes varsler.php server-til-server herfra, så
// brugeren også får tilbudt mail-dobbelt-opt-in med sine allerede valgte områder forudfyldt (se syncTilMail).
const VARSLER_URL = "https://findstel.dk/findsalt/varsler.php";
const DATA_URLS = ["https://findsalt.dk/data/kommuner.json", "https://thomasfindfactory.github.io/FindSalt/data/kommuner.json"];
const CONTACT = "mailto:info@findfactory.dk";
const STALE_H = 3;
const SALT_PAUSE_H = 12;
const MORGEN = "05:30";
const MAX_PR_KOERSEL = 2000;  // forsøg pr. kørsel – resten venter i kolonnen "venter" til næste kørsel (10 min.), intet går tabt
const SAMTIDIGE = 6;          // Cloudflare tillader 6 samtidige udgående kald pr. kørsel
const VENTER_MAX_H = 3;       // en ventende besked, der er ældre end dette, er ikke længere aktuel
const MAX_FORSOEG = 3;        // ved midlertidige fejl hos Apple/Google m.fl.
const ALLOWED_ORIGINS = ["https://findsalt.dk", "https://www.findsalt.dk", "https://thomasfindfactory.github.io", "https://findsalt.pages.dev"];

// ---------- hjælpefunktioner ----------
function b64u(buf) {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64uToBytes(s) {
  const p = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + p);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function subId(endpoint) { return (await sha256Hex(String(endpoint))).slice(0, 32); }
function navn(k) { return String(k ?? "").replace(/\s+Kommune$/u, "").trim(); }
function epOk(ep) { return typeof ep === "string" && ep.length < 1000 && /^https:\/\/[a-z0-9.\-]+(:\d+)?\//i.test(ep); }
function emailOk(e) { return typeof e === "string" && e.length < 190 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e); }
const TID_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// De valg, en bruger kan træffe – samme liste som varsel_fra() i server/varsler.php. Felter, der ikke er sendt med
// (ældre app-udgaver, eller når kun områderne ændres), beholder deres gamle værdi.
function valgFra(b, old) {
  const flag = (k) => (k in b ? (b[k] ? 1 : 0) : old ? old[k] || 0 : 0);
  const dage = "dage" in b ? parseInt(b.dage, 10) || 0 : old ? old.dage || 0 : 0;
  const tider = "tider" in b ? (Array.isArray(b.tider) ? b.tider : []) : old ? j(old.tider, []) : [];
  return { glat: flag("glat"), saltes: flag("saltes"), morgen: flag("morgen"), daglig: flag("daglig"), nyt: flag("nyt"),
    dage: [3, 7, 14].includes(dage) ? dage : 0, tider: [...new Set(tider.filter((t) => TID_RE.test(String(t))))].sort().slice(0, 3) };
}
function omrFra(b) { return [...new Set((Array.isArray(b.omr) ? b.omr : []).map((o) => String(o).replace(/[^\p{L}\p{N} \-.]/gu, "").slice(0, 40)).filter(Boolean))].slice(0, 30); }
function j(v, fallback) { try { return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } }

function corsHeaders(req) {
  const origin = req.headers.get("Origin") || "";
  const h = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  if (ALLOWED_ORIGINS.includes(origin)) { h.set("Access-Control-Allow-Origin", origin); h.set("Vary", "Origin"); h.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS"); h.set("Access-Control-Allow-Headers", "Content-Type"); }
  return h;
}
function svar(req, code, data) { return new Response(JSON.stringify(data), { status: code, headers: corsHeaders(req) }); }

// ---------- VAPID (nøglerne importeres fra secrets, genereres IKKE her – se migrate/README.md) ----------
async function vapidPrivateKey(env) {
  return crypto.subtle.importKey("jwk", JSON.parse(env.PUSH_VAPID_PRIVATE_JWK), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}
// WebCrypto's ECDSA-signatur for P-256 er allerede rå r||s (64 byte, IEEE P1363) – ingen DER-konvertering nødvendig,
// modsat PHP's openssl (deraf p_der2raw() i push.php, som vi IKKE skal bruge her).
async function vapidJwt(aud, privateKey) {
  const h = b64u(new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const c = b64u(new TextEncoder().encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(`${h}.${c}`));
  return `${h}.${c}.${b64u(sig)}`;
}
// Send et tomt push. Returnerer HTTP-status (201 = ok, 404/410 = abonnementet findes ikke mere).
// jwtCache (Map): samme signatur genbruges til alle modtagere hos samme push-tjeneste i én kørsel.
async function sendPush(endpoint, env, urgency = "normal", jwtCache = new Map()) {
  let u; try { u = new URL(endpoint); } catch (e) { return 0; }
  if (u.protocol !== "https:") return 0;
  const aud = `${u.protocol}//${u.host}`;
  if (!jwtCache.has(aud)) jwtCache.set(aud, vapidPrivateKey(env).then((k) => vapidJwt(aud, k)));
  const jwt = await jwtCache.get(aud);
  try {
    const r = await fetch(endpoint, { method: "POST", headers: { TTL: "21600", Urgency: urgency, "Content-Length": "0", Authorization: `vapid t=${jwt}, k=${env.PUSH_VAPID_PUBLIC_B64U}` } });
    if (!r.ok && r.status !== 404 && r.status !== 410) console.error(`push HTTP ${r.status} ${u.host}`);
    return r.status;
  } catch (e) { console.error(`push fejl ${u.host}: ${e.message}`); return 0; }
}
// Kaldes i baggrunden (ctx.waitUntil) lige efter en push-tilmelding – må aldrig forsinke eller vælte selve
// push-svaret til brugeren. Fejler stille (fx varsler.php nede, manglende secret): push-tilmeldingen virker
// uanset, og de 10-min.-kørsler vil stadig vise brugeren korrekt i D1 – kun mail-tilbuddet udebliver den gang.
async function syncTilMail(env, email, omr, v) {   // v: alle valg, så mail og push starter ens
  if (!env.PUSH_TILMELD_SECRET) { console.error("syncTilMail: PUSH_TILMELD_SECRET mangler"); return; }
  try {
    const r = await fetch(VARSLER_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handling: "push_sync", n: env.PUSH_TILMELD_SECRET, email, omraader: omr, glat: !!v.glat, saltes: !!v.saltes, morgen: !!v.morgen, daglig: !!v.daglig, nyt: !!v.nyt, dage: v.dage, tider: v.tider }),
    });
    if (!r.ok) console.error(`syncTilMail HTTP ${r.status}`);
  } catch (e) { console.error(`syncTilMail fejl: ${e.message}`); }
}

// ---------- tjek: kommuner.json → beskeder → afsendelse (svarer til push_tjek() i push.php) ----------
function foereFor(K, omrNavn) {
  for (const src of [K.kommuner || {}, K.foere_kommuner || {}]) {
    for (const [k, v] of Object.entries(src)) {
      const f = v && typeof v === "object" && "kommune" in v ? v.foere ?? null : v;
      if (navn(k) === omrNavn && f) return f;
    }
  }
  return null;
}
// ---------- beskedens tekst (Thomas, 30. dec. 2026) – samme regler og ord som status_besked() i server/varsler.php ----------
function ogListe(l) { return l.length > 1 ? l.slice(0, -1).join(", ") + " og " + l[l.length - 1] : l[0] || ""; }
function iOmr(l) {   // "i Assens og Ballerup", "på statsvejene", "i Assens og på statsvejene"
  const a = l.filter((o) => o !== "Statsveje"), d = [];
  if (a.length) d.push("i " + ogListe(a));
  if (l.length > a.length) d.push("på statsvejene");
  return d.join(" og ");
}
function fraOmr(l, ord) {   // højst 5 navne, ellers et antal
  return `${ord} fra ${l.length > 5 ? `dine ${l.length} andre områder` : ogListe(l.map((o) => (o === "Statsveje" ? "statsvejene" : o)))}`;
}
// info: [{o, glat, salterNu, saltet, data}]. Første gruppe med indhold bliver titlen. Vi skriver "Ingen meldinger" og ikke
// "intet nyt" om de øvrige områder: vi ved kun, at der ikke er meldt noget – ikke at vejen er fin.
function statusBesked(info, nat) {
  const navne = (f) => info.filter(f).map((x) => x.o);
  const gr = [["Glatføre", navne((x) => x.glat)], ["Der saltes nu", navne((x) => x.salterNu)], [`Saltet ${nat}`, navne((x) => x.saltet)]].filter((g) => g[1].length);
  const ingen = navne((x) => x.data && !x.glat && !x.salterNu && !x.saltet), uden = navne((x) => !x.data && !x.glat && !x.salterNu && !x.saltet);
  const rest = uden.length ? [fraOmr(uden, "Ingen data")] : [];
  if (!gr.length) {
    if (!ingen.length) return { grupper: 0, titel: "Dagens status: ingen data lige nu", linjer: rest };
    return { grupper: 0, titel: "Dagens status: intet nyt", linjer: [`Intet nyt – ingen glatføre meldt og ingen saltning registreret ${iOmr(ingen)}`, ...rest] };
  }
  const [ord, omr] = gr[0], linjer = gr.slice(1).map((g) => `${g[0]} ${iOmr(g[1])}`);
  if (omr.length > 2) linjer.unshift(`${ord} ${iOmr(omr)}`);
  if (ingen.length) linjer.push(fraOmr(ingen, "Ingen meldinger"));
  linjer.push(...rest);
  return { grupper: gr.length, titel: (ord === "Glatføre" ? "⚠ " : "") + `${ord} ${omr.length > 2 ? `i ${omr.length} områder` : iOmr(omr)}`, linjer };
}
async function getState(db) {
  const row = await db.prepare("SELECT value FROM kv_state WHERE key = 'push'").first();
  return row ? j(row.value, {}) : {};
}
async function saveState(db, st) {
  await db.prepare("INSERT INTO kv_state (key, value) VALUES ('push', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1").bind(JSON.stringify(st)).run();
}
async function fetchKommuner(env) {
  for (const url of [env.FS_DATA_URL || null, ...DATA_URLS].filter(Boolean)) {
    try {
      const r = await fetch(`${url}?t=${Date.now()}`, { cf: { cacheTtl: 0 } });
      if (!r.ok) continue;
      const data = await r.json();
      if (data && data.kommuner) return data;
    } catch (e) { /* prøv næste kilde */ }
  }
  return null;
}
async function pushTjek(env, { force } = {}) {
  const db = env.DB;
  const st = await getState(db);
  if (!force && st.sidst && Date.now() / 1000 - st.sidst < 110) return { sprunget: "for tidligt" };
  st.sidst = Date.now() / 1000;

  const K = await fetchKommuner(env);
  if (!K) { await saveState(db, st); return { fejl: "ingen data" }; }
  if ((Date.now() - new Date(K.genereret).getTime()) / 3600000 > STALE_H) { await saveState(db, st); return { fejl: "data for gamle" }; }

  // RETTET 22. dec. 2026: K.kommuner er et JSON-objekt (navn → data), ikke et array (modsat hvad et array-literal
  // ellers kunne antyde) – "for...of" på et almindeligt objekt kaster i JS (modsat PHP's foreach, som push.php brugte).
  // Denne linje fejlede derfor med "K.kommuner is not iterable" ved HVER kørsel siden fase 2 trin 2 gik live –
  // fundet under forberedelse af belastningstesten (ingen push er sendt via denne Worker før nu).
  const nu = {}; for (const m of Object.values(K.kommuner)) nu[navn(m.kommune)] = m;
  const forrige = st.status || null;
  st.status = Object.fromEntries(Object.entries(nu).map(([o, m]) => [o, m.status]));
  // "Der saltes nu" skal udløses af VD's eget live-signal (mindst én rute er salter_nu lige nu) – ikke af
  // kommunens samlede status (sedlen), som kræver en bredere andel af ruterne for at vise "Saltes nu"
  // (samme regel som push.php fik 19. dec. 2026 – se claude/FindSalt-push-morgen.md).
  const forrigeSalt = st.salter_nu_ruter || null;
  st.salter_nu_ruter = Object.fromEntries(Object.entries(nu).map(([o, m]) => [o, !!(m.fordeling && m.fordeling.salter_nu)]));
  if (forrige === null) { await saveState(db, st); return { init: true }; }

  // Lokal tid (Europe/Copenhagen) bygges manuelt af Date-komponenter, ikke en UTC ISO-streng,
  // så "idag"/"nuMin" matcher dansk tid uanset Workerens egen UTC-klokke.
  const lokal = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Copenhagen" }));
  const pad = (n) => String(n).padStart(2, "0");
  const idagStr = `${lokal.getFullYear()}-${pad(lokal.getMonth() + 1)}-${pad(lokal.getDate())}`;
  const nuMin = lokal.getHours() * 60 + lokal.getMinutes();

  const { results: subs } = await db.prepare("SELECT * FROM subs").all();
  const opdateringer = [], koe = [];
  const nuMs = Date.now(), frisk = (v) => v && nuMs - new Date(v.tid).getTime() < VENTER_MAX_H * 3600000;

  for (const row of subs) {
    const s = { ...row, omr: j(row.omr, []), tider: j(row.tider, []), tider_sendt: j(row.tider_sendt, {}), sendtMap: j(row.sendt, {}) };
    let linjer = [], titel = null, haster = false;
    const saltLinjer = new Set();
    const glatNu = new Set();   // områder med ny glatføre-melding i netop denne kørsel – gentages ikke i morgenvarslet

    for (const o of s.omr) {
      const iO = iOmr([o]);
      const m = nu[o] || null;
      // 1) glat – ny melding fra kommunen
      if (s.glat) {
        const f = o === "Statsveje" ? (m && m.foere) || null : foereFor(K, o);
        for (const x of [f && f.veje, f && f.cykelstier]) {
          if (!x || x.status !== "glat") continue;
          const key = `${o}|glat|${x.tidspunkt || ""}`;
          if (s.sendtMap[key]) continue;
          s.sendtMap[key] = Date.now() / 1000;
          linjer.push(`Glatføre ${iO}: ${x.tekst || "vinterføre"}`); glatNu.add(o);
          titel = titel || `⚠ Glatføre ${iO}`; haster = true;
          break;
        }
      }
      // 2) der saltes nu – ved skift til mindst én rute salter_nu, højst hver 12. time
      if (s.saltes && m && m.fordeling && m.fordeling.salter_nu && !(forrigeSalt && forrigeSalt[o])) {
        const key = `${o}|salt`;
        if (Date.now() / 1000 - (s.sendtMap[key] || 0) > SALT_PAUSE_H * 3600) {
          s.sendtMap[key] = Date.now() / 1000;
          saltLinjer.add(linjer.push(`Der saltes nu ${iO}.`) - 1);
          titel = titel || `Der saltes nu ${iO}`;
        }
      }
      // 2b) ikke saltet i X dage – én gang pr. saltning (samme regel som mail)
      if (s.dage > 0 && m && m.status !== "salter_nu" && m.seneste_saltning) {
        const timer = (Date.now() - new Date(m.seneste_saltning).getTime()) / 3600000;
        const key = `${o}|dage|${m.seneste_saltning}`;
        if (timer >= s.dage * 24 && timer < (s.dage + 2) * 24 && !s.sendtMap[key]) {
          s.sendtMap[key] = Date.now() / 1000;
          linjer.push(`Ikke saltet i ${s.dage} dage ${iO} (ingen registreret saltning)`);
          titel = titel || `Ikke saltet i ${s.dage} dage ${iO}`;
        }
      }
    }
    // 3) morgenvarsel/egne tidspunkter – vindue 90 min pr. tidspunkt
    let tider = s.morgen ? [MORGEN] : [];
    for (const tt of s.tider) if (/^([01]\d|2[0-3]):[0-5]\d$/.test(tt) && !tider.includes(tt)) tider.push(tt);
    tider = tider.slice(0, 4);
    const aabne = [];   // tidspunkter, hvis vindue er åbent nu, og som ikke er sendt i dag
    for (const tt of tider) {
      const tm = parseInt(tt.slice(0, 2), 10) * 60 + parseInt(tt.slice(3, 5), 10);
      if (nuMin >= tm && nuMin < tm + 90 && (s.tider_sendt[tt] || "") !== idagStr && !(tt === MORGEN && s.morgen_sendt === idagStr)) aabne.push(tt);
    }
    const aktuel = aabne.length ? aabne[aabne.length - 1] : null;
    if (aktuel !== null) {
      const timeA = parseInt(aktuel.slice(0, 2), 10);
      let nyt = false;   // er der noget, brugeren ikke lige har fået besked om?
      const info = s.omr.map((o) => {
        const m = nu[o] || null, f = o === "Statsveje" ? (m && m.foere) || null : foereFor(K, o);
        const st1 = f && f.veje && f.veje.status, st2 = f && f.cykelstier && f.cykelstier.status;
        const glat = st1 === "glat" || st2 === "glat", salterNu = !!(m && m.fordeling && m.fordeling.salter_nu);
        const t = [m && m.seneste_saltning, f && f.veje && f.veje.saltet].filter(Boolean).sort((x, y) => new Date(y) - new Date(x))[0];   // nogle kommuner har kun saltetid i føredata
        const saltet = !salterNu && !!t && nuMs - new Date(t).getTime() < 12 * 3600000;
        if (glat && !glatNu.has(o)) nyt = true;
        if ((salterNu || saltet) && nuMs / 1000 - (s.sendtMap[`${o}|salt`] || 0) > 3 * 3600) nyt = true;
        return { o, glat, salterNu, saltet, data: !!t || [st1, st2].some((x) => x && x !== "ukendt") };
      });
      // Alle åbne tidspunkter markeres, så to tidspunkter tæt på hinanden ikke giver samme besked to gange.
      for (const tt of aabne) { s.tider_sendt[tt] = idagStr; if (tt === MORGEN) s.morgen_sendt = idagStr; }
      if (nyt || linjer.length || (s.daglig && s.daglig_sendt !== idagStr && s.omr.length)) {   // dagens status: højst én gang om dagen
        const b = statusBesked(info, timeA < 10 ? "i nat" : "i dag");
        if (b.grupper || !linjer.length) {   // ellers er der kun "Ikke saltet i X dage", som står fint alene
          linjer = [...linjer.filter((_, i) => !saltLinjer.has(i)), ...b.linjer]; titel = b.titel;
          if (!linjer.length) linjer.push("Tjek vejen, før du kører.");
        }
      }
      if (linjer.length) s.daglig_sendt = idagStr;   // en besked med nyt tæller også som dagens status
    }
    const gl = j(row.venter, null);   // besked fra en tidligere kørsel, som endnu ikke er sendt
    if (!linjer.length) {
      if (frisk(gl)) koe.push({ id: s.id, endpoint: s.endpoint, venter: gl });
      else if (gl) { console.error("push: ventende besked udløbet"); opdateringer.push(db.prepare("UPDATE subs SET venter=NULL WHERE id=?1").bind(s.id)); }
      continue;
    }
    s.sendtMap = Object.fromEntries(Object.entries(s.sendtMap).filter(([, v]) => nuMs / 1000 - v < 30 * 86400));
    const tid = new Date().toISOString();
    let tekst = linjer.join("\n");
    if (frisk(gl)) { const g = j(row.besked, null); if (g && g.tekst) tekst += "\n" + g.tekst; }   // den ventende tekst kommer med
    const venter = { tid, haster: haster || !!(frisk(gl) && gl.haster), n: 0 };
    opdateringer.push(db.prepare("UPDATE subs SET tider_sendt=?1, morgen_sendt=?2, sendt=?3, besked=?4, opdateret=?5, daglig_sendt=?7, venter=?8 WHERE id=?6")
      .bind(JSON.stringify(s.tider_sendt), s.morgen_sendt, JSON.stringify(s.sendtMap), JSON.stringify({ titel, tekst, tid, url: APP_URL }), tid, s.id, s.daglig_sendt || "", JSON.stringify(venter)));
    koe.push({ id: s.id, endpoint: s.endpoint, venter });
  }

  // Alt gemmes FØR afsendelsen: telefonen henter selv teksten (?a=besked) i det øjeblik, den får sit push, så teksten
  // skal ligge klar – og bliver kørslen afbrudt, ligger resten stadig i "venter".
  const gem = async (l) => { for (let i = 0; i < l.length; i += 100) await db.batch(l.slice(i, i + 100)); };
  await gem(opdateringer);
  await saveState(db, st);

  // Glatføre først, derefter dem, der har ventet længst
  koe.sort((x, y) => (y.venter.haster ? 1 : 0) - (x.venter.haster ? 1 : 0) || (x.venter.tid < y.venter.tid ? -1 : 1));
  const nu_sendes = koe.slice(0, MAX_PR_KOERSEL), jwtCache = new Map();
  let sendt = 0, fjernet = 0, faerdige = 0;
  for (let i = 0; i < nu_sendes.length; i += 60) {   // i hold, så en afbrudt kørsel højst gentager ét hold
    const hold = nu_sendes.slice(i, i + 60), stmts = []; let naeste = 0;
    await Promise.all(Array.from({ length: SAMTIDIGE }, async () => {
      while (naeste < hold.length) {
        const k = hold[naeste++], code = await sendPush(k.endpoint, env, k.venter.haster ? "high" : "normal", jwtCache);
        const ok = code >= 200 && code < 300, midlertidig = code === 0 || code === 429 || code >= 500, n = (k.venter.n || 0) + 1;
        if (code === 404 || code === 410) { fjernet++; faerdige++; stmts.push(db.prepare("DELETE FROM subs WHERE id=?1").bind(k.id)); }
        else if (!ok && midlertidig && n < MAX_FORSOEG) stmts.push(db.prepare("UPDATE subs SET venter=?1 WHERE id=?2").bind(JSON.stringify({ ...k.venter, n }), k.id));
        else { if (ok) sendt++; faerdige++; stmts.push(db.prepare("UPDATE subs SET venter=NULL WHERE id=?1").bind(k.id)); }
      }
    }));
    await gem(stmts);
  }
  st.koe = koe.length - faerdige; st.abonnenter = subs.length;
  await saveState(db, st);
  return { sendt, fjernet, koe: st.koe };
}

// ---------- Testside (isoleret – rører ikke rigtige abonnenter, bruger sit eget "Testområde") ----------
let TEST_PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>FindSalt push-test</title>\n<meta name="viewport" content="width=device-width, initial-scale=1"></head>\n';
TEST_PAGE += '<body style="font-family:system-ui;max-width:420px;margin:40px auto;padding:0 16px">\n<h1>FindSalt push-test</h1>\n';
TEST_PAGE += '<p>Isoleret testside til den nye Cloudflare push-motor. Paavirker ikke jeres rigtige abonnenter.</p>\n';
TEST_PAGE += '<p><input id="email" type="email" placeholder="din@mail.dk" style="width:100%;padding:8px;margin-bottom:8px;box-sizing:border-box"></p>\n';
TEST_PAGE += '<button id="sub" style="padding:10px 16px">1. Opret testabonnement</button>\n<button id="send" style="padding:10px 16px" disabled>2. Send testbesked</button>\n<p id="msg" style="color:#555"></p>\n<script>\n';
TEST_PAGE += 'function b64uToBytes(s){var p="=".repeat((4-(s.length%4))%4);var bin=atob(s.replace(/-/g,"+").replace(/_/g,"/")+p);return Uint8Array.from(bin,function(c){return c.charCodeAt(0);});}\n';
TEST_PAGE += 'var msg=document.getElementById("msg");\nvar theSub=null;\ndocument.getElementById("sub").onclick=function(){\n';
TEST_PAGE += '  var email=document.getElementById("email").value.trim();\n  if(!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)){msg.textContent="Skriv en gyldig e-mailadresse.";return;}\n';
TEST_PAGE += '  msg.textContent="Beder om lov til beskeder...";\n  Notification.requestPermission().then(function(perm){\n';
TEST_PAGE += '    if(perm!=="granted"){msg.textContent="Du sagde nej til beskeder i browseren.";return;}\n    return navigator.serviceWorker.register("/test-sw.js").then(function(){return navigator.serviceWorker.ready;})\n';
TEST_PAGE += '      .then(function(reg){return fetch("/?a=key").then(function(r){return r.json();}).then(function(k){\n        return reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64uToBytes(k.key)});\n      });})\n';
TEST_PAGE += '      .then(function(sub){\n        theSub=sub;\n';
TEST_PAGE += '        return fetch("/?a=abonner",{method:"POST",headers:{"Content-Type":"application/json"},\n          body:JSON.stringify({sub:sub.toJSON(),omr:["Testomraade"],email:email,glat:false,saltes:false,morgen:false,tider:[],daglig:false})}).then(function(r){return r.json();});\n      })\n';
TEST_PAGE += '      .then(function(r){\n        if(!r.ok) throw new Error(r.fejl||"fejl");\n';
TEST_PAGE += '        msg.textContent="Testabonnement oprettet - tryk nu Send testbesked.";\n        document.getElementById("send").disabled=false;\n      });\n';
TEST_PAGE += '  }).catch(function(e){msg.textContent="Fejl: "+e.message;});\n};\n';
TEST_PAGE += 'document.getElementById("send").onclick=function(){\n  msg.textContent="Sender...";\n';
TEST_PAGE += '  navigator.serviceWorker.ready.then(function(reg){return theSub?Promise.resolve(theSub):reg.pushManager.getSubscription();})\n';
TEST_PAGE += '    .then(function(s){return fetch("/?a=test",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({endpoint:s.endpoint})}).then(function(r){return r.json();});})\n';
TEST_PAGE += '    .then(function(r){msg.textContent=r.ok?"Sendt! Du burde se en notifikation nu.":"Fejl: "+(r.fejl||r.http);})\n    .catch(function(e){msg.textContent="Fejl: "+e.message;});\n};\n';
TEST_PAGE += '</script></body></html>';

let TEST_SW = 'self.addEventListener("install",function(e){self.skipWaiting();});\nself.addEventListener("activate",function(e){self.clients.claim();});\n';
TEST_SW += 'self.addEventListener("push",function(e){\n  e.waitUntil(\n    self.registration.pushManager.getSubscription()\n';
TEST_SW += '      .then(function(sub){return fetch("/?a=besked&ep="+encodeURIComponent(sub?sub.endpoint:""),{cache:"no-store"}).then(function(r){return r.json();});})\n';
TEST_SW += '      .catch(function(){return {};})\n      .then(function(b){return self.registration.showNotification(b.titel||"FindSalt.dk",{body:b.tekst||"Tjek vejen, foer du koerer.",tag:"findsalt-test"});})\n';
TEST_SW += '  );\n});';

// ---------- HTTP ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const a = url.searchParams.get("a") || "";
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });

    if (url.pathname === "/test") return new Response(TEST_PAGE, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (url.pathname === "/test-sw.js") return new Response(TEST_SW, { status: 200, headers: { "Content-Type": "application/javascript; charset=utf-8" } });

    if (a === "key") return svar(req, 200, { key: env.PUSH_VAPID_PUBLIC_B64U });

    if (a === "tjek") {
      if (!env.TJEK_SECRET || url.searchParams.get("n") !== env.TJEK_SECRET) return svar(req, 403, { ok: false });
      return svar(req, 200, await pushTjek(env));
    }

    // Tilføjet 28. dec. 2026: admin-sidens "Push-tilmeldinger"-tabel på one.com læste stadig den
    // gamle push.json, som ikke er opdateret siden abonnenterne blev migreret hertil (fase 2 trin 2,
    // ca. 20. dec.) – nye push-tilmeldinger var derfor usynlige i admin, selvom de rent faktisk
    // fungerede. Denne rute lader admin-siden hente de rigtige, aktuelle abonnenter fra D1.
    if (a === "admin-liste") {
      if (!env.ADMIN_LIST_SECRET || url.searchParams.get("n") !== env.ADMIN_LIST_SECRET) return svar(req, 403, { ok: false });
      const { results } = await env.DB.prepare("SELECT email, omr, glat, saltes, morgen, daglig, tider, dage, nyt, oprettet FROM subs ORDER BY oprettet DESC").all();
      const liste = results.map((r) => ({ email: r.email, omr: j(r.omr, []), glat: !!r.glat, saltes: !!r.saltes, morgen: !!r.morgen, daglig: !!r.daglig, tider: j(r.tider, []), dage: r.dage || 0, nyt: !!r.nyt, oprettet: r.oprettet }));
      return svar(req, 200, { ok: true, abonnenter: liste });
    }

    // 30. dec. 2026: tal til kapacitets-alarmen i varsler.php (kapacitet_tjek)
    if (a === "status") {
      if (!env.ADMIN_LIST_SECRET || url.searchParams.get("n") !== env.ADMIN_LIST_SECRET) return svar(req, 403, { ok: false });
      const st = await getState(env.DB), ant = await env.DB.prepare("SELECT COUNT(*) AS n FROM subs").first();
      return svar(req, 200, { ok: true, koe: st.koe || 0, abonnenter: ant ? ant.n : 0, sidst: st.sidst || 0 });
    }

    // 29. dec. 2026 (Top 10 #8): se kommentaren øverst i filen ved "admin-slet". Sletter på e-mail, ikke id/endpoint,
    // så det matcher det admin rent faktisk kender (abonnentens e-mail) og rammer alle den persons enheder.
    if (req.method === "POST" && a === "admin-slet") {
      if (!env.ADMIN_LIST_SECRET || url.searchParams.get("n") !== env.ADMIN_LIST_SECRET) return svar(req, 403, { ok: false });
      const b = await req.json().catch(() => ({}));
      const email = String(b.email || "").trim();
      if (!emailOk(email)) return svar(req, 400, { ok: false, fejl: "ugyldig e-mail" });
      const r = await env.DB.prepare("DELETE FROM subs WHERE lower(email)=lower(?1)").bind(email).run();
      return svar(req, 200, { ok: true, antal: (r.meta && r.meta.changes) || 0 });
    }

    // 30. dec. 2026: Min side hentede og gemte push-valg i den gamle push.json på one.com, som ikke er brugt siden
    // flytningen hertil – ændringer havde derfor ingen virkning. varsler.php kalder nu disse to ruter i stedet
    // (server-til-server; brugerens login er allerede tjekket dér). Samme hemmelighed som admin-liste.
    if (req.method === "POST" && (a === "mine-push" || a === "mine-push-gem")) {
      if (!env.ADMIN_LIST_SECRET || url.searchParams.get("n") !== env.ADMIN_LIST_SECRET) return svar(req, 403, { ok: false });
      const b = await req.json().catch(() => ({}));
      const email = String(b.email || "").trim();
      if (!emailOk(email)) return svar(req, 400, { ok: false, fejl: "ugyldig e-mail" });
      const { results } = await env.DB.prepare("SELECT * FROM subs WHERE lower(email)=lower(?1) ORDER BY opdateret DESC").bind(email).all();
      if (a === "mine-push") {
        return svar(req, 200, { ok: true, push: results.map((r) => { const v = valgFra({}, r); return { omr: j(r.omr, []), glat: !!v.glat, saltes: !!v.saltes, dage: v.dage, morgen: !!v.morgen, daglig: !!v.daglig, tider: v.tider, nyt: !!v.nyt }; }) });
      }
      const omr = omrFra(b);
      if (!omr.length) return svar(req, 400, { ok: false, fejl: "omraader" });
      if (!results.length) return svar(req, 404, { ok: false, fejl: "ukendt" });
      const now = new Date().toISOString();
      await env.DB.batch(results.map((r) => { const v = valgFra(b, r);
        return env.DB.prepare("UPDATE subs SET omr=?1, glat=?2, saltes=?3, morgen=?4, daglig=?5, tider=?6, dage=?7, nyt=?8, opdateret=?9 WHERE id=?10")
          .bind(JSON.stringify(omr), v.glat, v.saltes, v.morgen, v.daglig, JSON.stringify(v.tider), v.dage, v.nyt, now, r.id); }));
      return svar(req, 200, { ok: true, opdateret: results.length });
    }

    if (req.method === "POST" && a === "abonner") {
      const b = await req.json().catch(() => ({}));
      const ep = (b.sub && b.sub.endpoint) || "";
      if (!epOk(ep)) return svar(req, 400, { ok: false, fejl: "ugyldigt abonnement" });
      const email = String(b.email || "").trim().toLowerCase();
      if (!emailOk(email)) return svar(req, 400, { ok: false, fejl: "ugyldig e-mail" });
      const omr = omrFra(b);
      if (!omr.length) return svar(req, 400, { ok: false, fejl: "vælg mindst ét område" });
      const id = await subId(ep);
      const old = await env.DB.prepare("SELECT * FROM subs WHERE id=?1").bind(id).first();
      const v = valgFra(b, old);
      const now = new Date().toISOString();
      await env.DB.prepare(`INSERT INTO subs (id, endpoint, omr, email, glat, saltes, morgen, daglig, tider, tider_sendt, morgen_sendt, sendt, oprettet, opdateret, dage, nyt)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13,?14,?15)
        ON CONFLICT(id) DO UPDATE SET endpoint=?2, omr=?3, email=?4, glat=?5, saltes=?6, morgen=?7, daglig=?8, tider=?9, opdateret=?13, dage=?14, nyt=?15`)
        .bind(id, ep, JSON.stringify(omr), email, v.glat, v.saltes, v.morgen, v.daglig, JSON.stringify(v.tider),
          old ? old.tider_sendt : "{}", old ? old.morgen_sendt : "", old ? old.sendt : "{}", now, v.dage, v.nyt).run();
      ctx.waitUntil(syncTilMail(env, email, omr, v));
      return svar(req, 200, { ok: true, id });
    }

    if (req.method === "POST" && a === "stop") {
      const b = await req.json().catch(() => ({}));
      await env.DB.prepare("DELETE FROM subs WHERE id=?1").bind(await subId(b.endpoint || "")).run();
      return svar(req, 200, { ok: true });
    }

    if (a === "besked") {
      const id = await subId(url.searchParams.get("ep") || "");
      const row = await env.DB.prepare("SELECT besked FROM subs WHERE id=?1").bind(id).first();
      const bsk = row && j(row.besked, null);
      return svar(req, 200, bsk ? { titel: bsk.titel, tekst: bsk.tekst, url: bsk.url } : { titel: "FindSalt.dk", tekst: "Tjek vejen, før du kører.", url: APP_URL });
    }

    if (req.method === "POST" && a === "test") {
      const b = await req.json().catch(() => ({}));
      const id = await subId(b.endpoint || "");
      const row = await env.DB.prepare("SELECT test_sendt FROM subs WHERE id=?1").bind(id).first();
      if (!row) return svar(req, 404, { ok: false, fejl: "ukendt" });
      const t = j(row.test_sendt, []).filter((v) => Date.now() / 1000 - v < 3600);
      if (t.length >= 3) return svar(req, 429, { ok: false, fejl: "for mange" });
      t.push(Date.now() / 1000);
      const besked = { titel: "Push virker 👍", tekst: "Sådan ser en besked fra FindSalt.dk ud. Tjek vejen, før du kører.", tid: new Date().toISOString(), url: APP_URL };
      await env.DB.prepare("UPDATE subs SET test_sendt=?1, besked=?2 WHERE id=?3").bind(JSON.stringify(t), JSON.stringify(besked), id).run();
      const code = await sendPush(b.endpoint || "", env, "high");
      if (code === 404 || code === 410) { await env.DB.prepare("DELETE FROM subs WHERE id=?1").bind(id).run(); return svar(req, 410, { ok: false, fejl: "abonnement udløbet" }); }
      return svar(req, code >= 200 && code < 300 ? 200 : 502, { ok: code >= 200 && code < 300, http: code });
    }

    return svar(req, 404, { ok: false });
  },
  // Kører hvert 10. minut i stedet for cron-job.org → varsler.php?a=tjek (push-delen). Mail (varsler.php) kører
  // videre på one.com, uafhængigt af denne Worker, indtil fase 2 trin 3 (Brevo) er på plads.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(pushTjek(env, { force: true }));
  },
};
