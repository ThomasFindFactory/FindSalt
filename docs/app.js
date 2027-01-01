/* FindSalt webapp v1.1 – læser data/kommuner.json og data/stationer.json (genereres hver halve time). */
(function () {
  "use strict";

  const DATA = "data/";
  const FEED_STALE_H = 3;        // vores egen datafil (robotten) er for gammel
  const SOURCE_STALE_H = 6;
const FREE_AREAS = 2;   // gratis: så mange områder i push efter beta (Pro: ubegrænset)
const PRO_TIMES = 3;    // Pro: op til så mange valgfrie varslingstidspunkter      // Vejdirektoratets rutefil er for gammel (kilden udgiver kun ved hændelser)
  const STATION_STALE_MIN = 60;  // en stations måling er for gammel
  const REFRESH_MS = 5 * 60 * 1000;
  const TZ = "Europe/Copenhagen";

  const ALL_KOMMUNER = [
    "Albertslund","Allerød","Assens","Ballerup","Billund","Bornholm","Brøndby","Brønderslev","Dragør","Egedal",
    "Esbjerg","Fanø","Favrskov","Faxe","Fredensborg","Fredericia","Frederiksberg","Frederikshavn","Frederikssund","Furesø",
    "Faaborg-Midtfyn","Gentofte","Gladsaxe","Glostrup","Greve","Gribskov","Guldborgsund","Haderslev","Halsnæs","Hedensted",
    "Helsingør","Herlev","Herning","Hillerød","Hjørring","Holbæk","Holstebro","Horsens","Hvidovre","Høje-Taastrup",
    "Hørsholm","Ikast-Brande","Ishøj","Jammerbugt","Kalundborg","Kerteminde","Kolding","København","Køge","Langeland",
    "Lejre","Lemvig","Lolland","Lyngby-Taarbæk","Læsø","Mariagerfjord","Middelfart","Morsø","Norddjurs","Nordfyns",
    "Nyborg","Næstved","Odder","Odense","Odsherred","Randers","Rebild","Ringkøbing-Skjern","Ringsted","Roskilde",
    "Rudersdal","Rødovre","Samsø","Silkeborg","Skanderborg","Skive","Slagelse","Solrød","Sorø","Stevns",
    "Struer","Svendborg","Syddjurs","Sønderborg","Thisted","Tønder","Tårnby","Vallensbæk","Varde","Vejen",
    "Vejle","Vesthimmerland","Viborg","Vordingborg","Ærø","Aabenraa","Aalborg","Aarhus"
  ];
  const STATSVEJE = "Statsveje";

  const LABEL = {
    salter_nu: "Der saltes nu",
    saltet_12t: "Saltet inden for 12 timer",
    saltet_48t: "Saltet inden for 48 timer",
    ikke_for_nylig: "Ingen saltning de seneste 48 timer",
    ingen_registrering: "Ingen saltning registreret",
    ukendt: "Ukendt – data er ikke opdateret",
    nodata: "Ingen saltdata fra kommunen",
  };
  const ORDER = ["salter_nu", "saltet_12t", "saltet_48t", "ikke_for_nylig", "ingen_registrering", "ukendt"];

  const ST_COLOR = { salt_paa_vejen: "#b3141d", intet_salt_maalt: "#4f8a6b", maaler_ikke_salt: "#8a9098", ukendt: "#c4c8cd" };
  const ST_LABEL = { salt_paa_vejen: "Salt målt på vejen", intet_salt_maalt: "Intet salt målt", maaler_ikke_salt: "Måler ikke salt", ukendt: "Ingen ny måling" };
  const SURFACE = { dry: "tør", moist: "fugtig", wet: "våd", ice: "is", snow: "sne", frost: "rim", slush: "sjap", streamingWater: "vand på vejen", chemicallyWet: "kemisk våd", dew: "dug", rime: "rim", slushOnRoad: "sjap", surfaceWater: "vand på vejen" };

  let K = null, S = null, ADS = null, CFG = null, loadError = null, map = null, mapLayer = null, meMarker = null;
  const BOOT_T = Date.now();   // fund 23: bruges til at undgå en dobbelt datahentning lige ved opstart (se visibilitychange nedenfor)

  // ---------- trafikmåling (Matomo, cookiefri) ----------
  // Slås til i config.json: { "matomo": { "url": "https://.../", "siteId": "1" } }. Tomt = ingen måling.
  window._paq = window._paq || [];
  let trackingOn = false;
  async function initTracking() {
    try { CFG = await fetch("config.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})); } catch (e) { CFG = {}; }
    const m = CFG && CFG.matomo;
    if (!m || !m.url || !m.siteId) return;
    if (/ikke-mig/.test(location.hash)) store("fs.notrack", true);   // findsalt.dk/#/ikke-mig: tæl ikke denne enhed
    if (store("fs.notrack")) return;
    const u = m.url.replace(/\/?$/, "/");
    _paq.push(["disableCookies"]);           // ingen cookies -> intet cookie-banner
    _paq.push(["setTrackerUrl", u + "matomo.php"]);
    _paq.push(["setSiteId", String(m.siteId)]);
    _paq.push(["enableLinkTracking"]);
    _paq.push(["enableHeartBeatTimer", 15]);   // tid pr. besøg (anonymt)
    const s = document.createElement("script"); s.async = true; s.src = u + "matomo.js"; document.head.appendChild(s);
    trackingOn = true;
    trackPage();
    flushVisit();
    trackAreasWeekly();
    // Interesse for en rigtig app: åbnes FindSalt.dk fra hjemmeskærmen eller i browseren? (én gang pr. besøg)
    try {
      if (!sessionStorage.getItem("fs.opened")) {
        sessionStorage.setItem("fs.opened", "1");
        const dev = /iphone|ipad|ipod/i.test(navigator.userAgent) ? "iPhone" : /android/i.test(navigator.userAgent) ? "Android" : "Pc/andet";
        track("App", isStandalone() ? "Åbnet fra hjemmeskærm" : "Åbnet i browser", dev);
        // 29. dec. (tragt før lanceringen lørdag): "1 Forside" = trin 1 i tragten landede på forsiden/åbnede appen.
        // Fyres én gang pr. besøg (samme fs.opened-spærre som linjen ovenfor), så det matcher et unikt besøg i Matomo.
        track("Tragt", "1 Forside", dev);
      }
    } catch (e) { /* privat tilstand */ }
  }
  function trackPage() {
    if (!trackingOn) return;
    const r = location.hash.replace(/^#/, "") || "/";
    _paq.push(["setCustomUrl", location.pathname + "#" + r]);
    _paq.push(["setDocumentTitle", "FindSalt " + r]);
    _paq.push(["trackPageView"]);
  }
  // Fejl-sporing (lag 1): hændelsen "Fejl" i Matomo – kun type og sted, aldrig e-mail eller andet persondata.
  function fejl(type, sted) { track("Fejl", String(type), String(sted || "").slice(0, 60)); }
  const errType = (err) => (err && err.message === "for mange" ? "grænse" : err && /^(email|samtykke|beta slut)/.test(err.message || "") ? String(err.message) : "fejl");
  window.addEventListener("error", (e) => { try { fejl("kode", String(e.message || "").slice(0, 40) + " @" + String(e.lineno || "")); } catch (x) { /* */ } });
  window.addEventListener("unhandledrejection", (e) => { try { fejl("kode", "løfte: " + String((e.reason && e.reason.message) || e.reason || "").slice(0, 40)); } catch (x) { /* */ } });
  function track(cat, action, name) { if (trackingOn) _paq.push(["trackEvent", cat, action, name]); }
  // Kommune i brug: højst ét event pr. enhed, kommune og uge – så antal events = antal enheder med kommunen i Mine områder den uge.
  // Kun kommunenavn og ugenummer. Intet ID, ingen cookie, ingen placering.
  function trackAreasWeekly() {
    if (!trackingOn) return;
    try {
      const d = new Date(), u = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
      u.setUTCDate(u.getUTCDate() + 4 - (u.getUTCDay() || 7));
      const wk = Math.ceil(((u - Date.UTC(u.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
      const key = u.getUTCFullYear() + "-U" + String(wk).padStart(2, "0");
      const sent = store("fs.areaWeek") || {};
      if (sent.w !== key || !Array.isArray(sent.a)) { sent.w = key; sent.a = []; }
      myAreas().filter((n) => n !== STATSVEJE).slice(0, 10).forEach((n) => { if (!sent.a.includes(n)) { sent.a.push(n); track("Kommune i brug", key, n); } });
      store("fs.areaWeek", sent);
    } catch (e) { /* privat tilstand */ }
  }

  // ---------- Besøg: tælles kun på enheden (ingen ID, ingen cookie). Åbninger inden for samme time = ét besøg. ----------
  // Matomo får kun gruppen (1 / 2–4 / 5–9 / 10–24 / 25+), så vi kan se, om folk kommer igen.
  let PENDING_VISIT = null;
  function countVisit() {
    let v = null; try { v = JSON.parse(localStorage.getItem("fs.visits")); } catch (e) { /* */ }
    v = v && typeof v.n === "number" ? v : { n: 0, last: 0 };
    const now = Date.now();
    // "first" (28. dec.): tidspunkt for allerførste besøg – bruges af push-nudge'ens tidsbaserede sikkerhedsnet
    // (se maybeSafetyNudge). Gemmes også for eksisterende besøgende, selvom resten af linjen springes over nedenfor.
    let firstAdded = false;
    if (!v.first) { v.first = now; firstAdded = true; }
    if (now - v.last < 3600e3) { if (firstAdded) try { localStorage.setItem("fs.visits", JSON.stringify(v)); } catch (e) {} return v.n; }
    v.n += 1; v.last = now;
    try { localStorage.setItem("fs.visits", JSON.stringify(v)); } catch (e) { return 0; }
    const n = v.n;
    PENDING_VISIT = n === 1 ? "1. besøg" : n < 5 ? "2–4" : n < 10 ? "5–9" : n < 25 ? "10–24" : "25+";
    flushVisit();
    setTimeout(maybeAskFeedback, 4000);
    return n;
  }
  function flushVisit() { if (trackingOn && PENDING_VISIT) { track("App", "Besøg nr.", PENDING_VISIT); PENDING_VISIT = null; } }

  // ---------- Spørg om feedback efter 5 besøg (højst 2 gange, aldrig efter "Nej tak" eller sendt feedback) ----------
  const FB_ASK_AT = [5, 10, 50], FB_ASK_END = "2027-05-01";   // spørg ved besøg nr. 5, 10 og 50 – lodtrækning hver måned til og med april
  function maybeAskFeedback() {
    try {
      if (new Date() >= new Date(FB_ASK_END) || localStorage.getItem("fs.fbSent") || localStorage.getItem("fs.fbNo")) return;
      const v = JSON.parse(localStorage.getItem("fs.visits") || "{}");
      const a = JSON.parse(localStorage.getItem("fs.fbAsk") || "null") || { times: 0 };
      if (a.times >= FB_ASK_AT.length || (v.n || 0) < FB_ASK_AT[a.times]) return;
      if (location.hash.indexOf("feedback") >= 0 || document.querySelector(".ut-back, #askAlert, #fbAsk")) return;
      const el = document.createElement("div"); el.id = "fbAsk"; el.className = "ask-alert"; el.setAttribute("role", "dialog");
      el.innerHTML = `<p><b>💬 Giv feedback – vind et års gratis Pro</b><br>Svar på vores feedback-formular (10 hurtige spørgsmål, 2 min) og vær med i lodtrækningen – vi trækker lod hver måned til og med april. Din mening former appen.</p>
        <div class="row"><button class="btn primary" type="button" data-fb="ja">Ja, jeg vil være med</button><button class="btn" type="button" data-fb="senere">Ikke nu</button><button class="btn" type="button" data-fb="nej">Nej tak</button></div>`;
      document.body.appendChild(el);
      track("Feedback", "spurgt", String(a.times + 1));
      el.querySelectorAll("[data-fb]").forEach((b) => b.addEventListener("click", () => {
        const c = b.dataset.fb; el.remove();
        track("Feedback", "svar på spørgsmål", c);
        if (c === "nej") { localStorage.setItem("fs.fbNo", "1"); return; }
        localStorage.setItem("fs.fbAsk", JSON.stringify(c === "ja" ? { times: FB_ASK_AT.length } : { times: a.times + 1 }));
        if (c === "ja") location.hash = "#/feedback/prompt";
      }));
    } catch (e) { /* privat tilstand */ }
  }

  // ---------- hjælpere ----------
  // Logoet: ikon + FindSalt.dk + "Tjek vejen, før du kører" – samme lås overalt (Thomas, 5. dec.)
  const lockup = (size) => `<span class="lockup lk-${size || "md"}"><img src="icon.svg" alt=""><span class="lk-txt"><span class="lk-name">Find<b>Salt</b><span class="dk">.dk</span></span><small>Tjek vejen, før du kører</small></span></span>`;
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (n) => String(n).replace(/ Regionskommune$/, "").replace(/ Kommune$/, "").replace(/^Københavns$/, "København").replace(/^Bornholms$/, "Bornholm").replace(/^Nordfyn$/, "Nordfyns").trim();
  const slug = (n) => encodeURIComponent(n);

  function store(key, val) { try { if (val === undefined) return JSON.parse(localStorage.getItem(key)); localStorage.setItem(key, JSON.stringify(val)); } catch (e) { return null; } }
  function unstore(key) { try { localStorage.removeItem(key); } catch (e) { /* privat tilstand */ } }
  const VTOK_DAGE = 90;   // Thomas (14. dec., KLAR): "husk mig" – log ind med kode, husk denne enhed i 90 dage
  function vtok() {   // gyldigt login-token for DENNE enhed, eller null hvis der ingen er, eller det er over 90 dage gammelt
    const t = store("fs.vtok"), exp = store("fs.vtok_exp");
    if (t && exp && Date.now() > exp) { unstore("fs.vtok"); unstore("fs.vtok_exp"); return null; }
    return t || null;
  }
  function setVtok(t) { store("fs.vtok", t); store("fs.vtok_exp", Date.now() + VTOK_DAGE * 86400000); }
  function clearVtok() { unstore("fs.vtok"); unstore("fs.vtok_exp"); }
  // Thomas (14. dec. kl. 21.02, KLAR): "log alle brugere ud, så alle kan starte forfra inkl mig" – efter
  // skiftet til e-mail+kode-login var der forvirring om, hvem der var logget ind hvor (pc vs. telefon).
  // Kører ÉN gang pr. enhed/browser: glemmer login (vtok) og lokal push/mail-cache, og slår evt. aktiv
  // push-abonnement fra (både her og på serveren). Rører IKKE selve mail-tilmeldingen i varsler.json på
  // serveren – den afmeldes stadig kun via linket i mailen. "Mine områder" (anonymt, uden login) er heller
  // ikke rørt. Efter dette skal alle (inkl. Thomas) logge ind igen med e-mail+kode for at se Min side, og
  // slå push til igen på #/pro, hvis de vil have det.
  function tvungenLogUdEnGangSync() {   // kører synkront, så selve første visning allerede viser "ikke logget ind"
    if (store("fs.loginreset_v119")) return false;
    clearVtok(); unstore("fs.push"); unstore("fs.varsel");
    store("fs.loginreset_v119", true);
    return true;
  }
  async function tvungenLogUdPushAfmeld() {   // afmelder evt. aktivt push-abonnement (lokalt + server), kører i baggrunden
    try {
      if ("serviceWorker" in navigator && "PushManager" in window) {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg && (await reg.pushManager.getSubscription());
        if (sub) {
          await fetch(pushUrl() + "?a=stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
          await sub.unsubscribe().catch(() => {});
        }
      }
    } catch (e) { /* ignorer */ }
  }
  function myAreas() { const a = store("fs.areas"); return Array.isArray(a) ? a : []; }
  // Brugertype: motorcyklist (mc), bilist (bil), cyklist (cykel). Ingen valg = alle.
  const TYPES = [["mc", "Motorcyklist", "Er saltet væk?"], ["bil", "Bilist", "Er der glat?"], ["cykel", "Cyklist", "Er der glat?"]];
  function userTypes() { const t = store("fs.type"); return Array.isArray(t) && t.length ? t : ["mc", "bil", "cykel"]; }
  const mcOnly = () => { const t = userTypes(); return t.length === 1 && t[0] === "mc"; };
  const noMc = () => !userTypes().includes("mc");
  function alertLabel(name) {
    const where = name === STATSVEJE ? "statsvejene" : name;
    return "Få besked om saltning og glatføre i " + where;
  }
  function typeChoices(sel) {
    return TYPES.map(([k, n, q]) => `<button type="button" class="ut-opt" data-ut="${k}" aria-pressed="${sel.includes(k)}"><b>${n}</b><span>${q}</span></button>`).join("");
  }
  function saveTypes(list, setLayers) {
    store("fs.type", list.length ? list : ["mc", "bil", "cykel"]);
    if (setLayers) {   // første valg sætter startlag – senere klik på lagknapperne bestemmer selv
      const t = userTypes(), l = { lyrRoads: t.includes("mc") || t.length === 3, lyrIce: !(t.length === 1 && t[0] === "mc"), lyrSt: t.includes("mc") };
      if (!t.includes("mc")) { l.lyrRoads = false; l.lyrSt = false; }
      store("fs.layers", l);
      LAYERS.forEach((id) => { const b = $("#" + id); if (b) b.setAttribute("aria-pressed", String(l[id])); });
      const get = { lyrRoads: () => roadLayer, lyrIce: () => iceLayer, lyrSt: () => mapLayer };
      LAYERS.forEach((id) => { const layer = get[id](); if (layer && map) { if (l[id]) layer.addTo(map); else layer.remove(); } });
      renderLegend();
    }
    track("Brugertype", "valgt", userTypes().join("+"));
  }
  function bindTypeButtons(root) {
    root.querySelectorAll(".ut-opt").forEach((b) => b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))));
  }
  const pickedTypes = (root) => [...root.querySelectorAll('.ut-opt[aria-pressed="true"]')].map((b) => b.dataset.ut);
  function askTypeFirstVisit() {
    if (store("fs.type") || store("fs.typeAsked")) return;
    const d = document.createElement("div");
    d.className = "ut-back";
    d.innerHTML = `<div class="ut-sheet" role="dialog" aria-modal="true" aria-labelledby="utH" tabindex="-1">
      <button type="button" class="ut-close" id="utClose" aria-label="Luk">✕</button>
      <div class="ut-brand">${lockup("md")}</div>
      <h2 id="utH">Hvordan kommer du rundt?</h2>
      <p>Tryk på det, der passer bedst – så viser vi det, der betyder noget for dig.</p>
      <p class="small">${"Vejdata fra " + KOMMUNER_MED_DATA + " kommuner og samtlige statsveje i Danmark."}</p>
      <div class="ut-opts one">${typeChoices([])}</div>
      <button type="button" class="ut-skip" id="utAll">Jeg kører på flere måder – vis det hele</button>
      <!-- 26. dec.: nævner "Mine områder" og push/mail allerede her, i det allerførste møde med appen, så det ikke
           først opdages langt nede på forsiden (audit-fund #6, Thomas, 26. dec.). -->
      <p class="small">Bagefter: vælg dine områder, og slå automatisk besked til på push eller mail. Du kan altid ændre det på Min side.</p></div>`;
    document.body.appendChild(d);
    const close = (list, how) => { store("fs.typeAsked", true); if (list) saveTypes(list, true); else track("Brugertype", how || "sprunget over", ""); d.remove(); document.removeEventListener("keydown", onKey); render(); if (isMapRoute(route())) renderMapUI(); if (map && !DESK) locate(true); };
    // 29. dec. (Mimiq-test, syntetisk bruger kunne ikke lukke dialogen uden at vælge et transportmiddel): tilføjet
    // et egentligt luk-kryds samt Escape som en reel "spring over"-vej, ud over "vis det hele"-knappen.
    const onKey = (e) => { if (e.key === "Escape") close(null, "luk (esc)"); };
    document.addEventListener("keydown", onKey);
    $("#utClose").addEventListener("click", () => close(null, "luk (kryds)"));
    // Ét tryk: et valg lukker spørgsmålet med det samme
    d.querySelectorAll(".ut-opt").forEach((b) => b.addEventListener("click", () => close([b.dataset.ut])));
    $("#utAll").addEventListener("click", () => close(["mc", "bil", "cykel"]));
    // 25. dec.: fokus lå før på selve "Motorcyklist"-knappen, som så ud til at være forvalgt (sort kant), selvom intet
    // var valgt – forvirrende for nye brugere, der bare skimmer skærmen. Fokus går nu på selve dialogboksen (korrekt
    // tilgængelighedsmønster for en modal), ikke på det første svar, så ingen af de tre muligheder ser forvalgt ud (Thomas, 25. dec.).
    setTimeout(() => { d.querySelector(".ut-sheet").focus(); }, 50);
  }
  function typeBox() {
    const t = store("fs.type") || [];
    return `<details class="more ut-box"><summary>Hvordan kommer du rundt?</summary><p class="small">Bestemmer, hvad FindSalt.dk viser øverst, og hvilke lag der er tændt.</p>
      <div class="ut-opts">${typeChoices(t)}</div><button type="button" class="btn" id="utSave">Gem</button> <span class="small" id="utMsg" role="status"></span></details>`;
  }
  function bindTypeBox() {
    const box = $(".ut-box"); if (!box) return;
    bindTypeButtons(box);
    $("#utSave").addEventListener("click", () => { saveTypes(pickedTypes(box), true); store("fs.typeAsked", true); $("#utMsg").textContent = "Gemt."; });
  }
  // Mine områder er den eneste liste: varsler (push og mail) følger den.
  function setAreas(a) {
    const old = myAreas(); store("fs.areas", a); trackAreasWeekly();
    const removed = old.filter((n) => !a.includes(n)), added = a.filter((n) => !old.includes(n));
    // 29. dec. (tragt før lanceringen lørdag): "2 Omraade valgt" = trin 2 i tragten, fyret én gang pr. besøg,
    // første gang man tilføjer et område (uanset søgning/browse/placering - setAreas() er fælles for alle veje).
    if (added.length) { try { if (!sessionStorage.getItem("fs.funnel2")) { sessionStorage.setItem("fs.funnel2", "1"); track("Tragt", "2 Omraade valgt", added[0]); } } catch (e) { /* privat tilstand */ } }
    if (removed.length) syncAlerts([], removed);
    if (added.length && (store("fs.push") || vtok())) askAlert(added);
    if (vtok()) gemMineOmr(a);   // logget ind: Mine områder følger kontoen på tværs af enheder
  }
  // Thomas (15. dec., KLAR): "Mine områder" synkroniseres via login, uafhængigt af mail/push-varsler
  // (som har deres egen liste, "omr", styret via Min side). Kontoens felt hedder "mine_omr".
  async function gemMineOmr(list) {
    const t = vtok(); if (!t) return;
    try { await fetch(alertUrl(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t, handling: "omr_gem", omraader: list }) }); }
    catch (e) { /* ligger stadig lokalt - prøver igen ved næste ændring eller næste synk */ }
  }
  async function syncMineOmrFraKonto() {
    const t = vtok(); if (!t) return;
    try {
      const j = await fetch(alertUrl() + "?a=hent&t=" + t, { cache: "no-store" }).then((r) => r.json());
      if (!j || !j.ok) return;
      const server = Array.isArray(j.mine_omr) ? j.mine_omr : [];
      const lokal = myAreas();
      if (server.length) {
        if (server.join("|") !== lokal.join("|")) { store("fs.areas", server); trackAreasWeekly(); refreshView(); }
      } else if (lokal.length) {
        await gemMineOmr(lokal);   // første gang på kontoen: send denne enheds liste op, så den ikke går tabt
      }
    } catch (e) { /* prøver igen næste gang */ }
  }
  // Føj områder til Mine områder uden at spørge (fx når man tilmelder sig varsler for et område)
  function addAreasQuiet(list) { const a = myAreas(); const add = list.filter((n) => !a.includes(n)); if (add.length) { store("fs.areas", a.concat(add)); trackAreasWeekly(); } }
  // Opdaterer push (denne enhed) og mail-varsler på serveren. Tom liste rører vi ikke – så slår man ikke varsler fra ved et uheld.
  async function syncAlerts(add, remove) {
    const fix = (omr) => [...new Set(omr.filter((n) => !remove.includes(n)).concat(add))];
    const ps = store("fs.push");
    if (ps && "serviceWorker" in navigator) {
      const omr = fix(ps.omr || []);
      if (omr.length && omr.join("|") !== (ps.omr || []).join("|")) {
        try { await pushRegister({ omr, email: ps.email }, true); } catch (e) { /* prøver igen næste gang */ }
      }
    }
    const t = vtok();
    if (t) {
      try {
        const j = await fetch(alertUrl() + "?a=hent&t=" + t, { cache: "no-store" }).then((r) => r.json());
        if (j && j.ok) {
          const omr = fix(j.omr || []);
          // Sikkerhedsnet (24. dec.): samme slags hul som "Min side"-crashet – j.omr skal aldrig tilgås direkte uden fallback.
          if (omr.length && omr.join("|") !== (j.omr || []).join("|")) {
            const r = await fetch(alertUrl(), { method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ t, handling: "gem", omraader: omr }) }).then((x) => x.json());   // kun områder – serveren beholder valgene
            if (r.ok) { if (MINE) MINE.omr = omr; store("fs.varsel", Object.assign({ email: j.email, omr, ok: true }, valgAf(j))); }
          }
        }
      } catch (e) { /* */ }
    }
  }
  // Lille spørgsmål nederst: "Vil du også have besked om …?"
  let ASK = [];
  function askAlert(added) {
    ASK = [...new Set(ASK.concat(added))];
    let el = document.getElementById("askAlert");
    if (!el) { el = document.createElement("div"); el.id = "askAlert"; el.className = "ask-alert"; el.setAttribute("role", "dialog"); document.body.appendChild(el); }
    const names = ASK.map((n) => n === STATSVEJE ? "statsvejene" : n);
    const txt = names.length > 1 ? names.slice(0, -1).join(", ") + " og " + names[names.length - 1] : names[0];
    el.innerHTML = `<p>Vil du også have besked om <b>${esc(txt)}</b>?</p><div class="row"><button class="btn primary" type="button" data-ask="ja">Ja</button><button class="btn" type="button" data-ask="nej">Nej tak</button></div>`;
    el.querySelectorAll("[data-ask]").forEach((b) => b.addEventListener("click", () => {
      const ja = b.dataset.ask === "ja", list = ASK; ASK = []; el.remove();
      track("Varsel", ja ? "område tilføjet" : "område ikke tilføjet", list.join(", "));
      if (ja) syncAlerts(list, []).then(() => { const r = route(); if (r.name === "min-side") { MINE = null; render(); } });
    }));
  }

  const fmtTime = new Intl.DateTimeFormat("da-DK", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const fmtDay = new Intl.DateTimeFormat("da-DK", { timeZone: TZ, day: "numeric", month: "short" });
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

  function when(iso) {
    if (!iso) return "";
    const d = new Date(iso), now = new Date();
    const t = fmtTime.format(d);
    const today = dayKey.format(now), yest = dayKey.format(new Date(now - 864e5));
    const k = dayKey.format(d);
    if (k === today) return "i dag kl. " + t;
    if (k === yest) return "i går kl. " + t;
    const yr = d.getFullYear() !== now.getFullYear() ? " " + d.getFullYear() : "";
    return fmtDay.format(d) + yr + " kl. " + t;
  }
  // Dato uden klokkeslæt; årstal kun hvis datoen ikke er i år
  function dayTxt(iso) {
    const d = new Date(iso);
    return fmtDay.format(d) + (d.getFullYear() !== new Date().getFullYear() ? " " + d.getFullYear() : "");
  }
  function ago(iso) {
    if (!iso) return "";
    const min = (Date.now() - new Date(iso)) / 6e4;
    if (min < 1) return "lige nu";
    if (min < 60) return "for " + Math.round(min) + " min. siden";
    const h = min / 60;
    if (h < 48) return "for " + Math.round(h) + " t siden";
    return "for " + Math.round(h / 24) + " dage siden";
  }
  const hoursSince = (iso) => (Date.now() - new Date(iso)) / 36e5;

  // Gælder datafilen stadig? Hvis pipelinen er gået i stå, må vi ikke vise gamle statusser som aktuelle.
  function dataIsStale() {
    if (!K || !K.genereret) return true;
    return hoursSince(K.genereret) > FEED_STALE_H;
  }

  // Kommuner, vi hverken får saltning eller føre fra lige nu. Siges tydeligt, hvor man vælger, så ingen tror, de er dækket (30. dec. 2026).
  function udenData(name) {
    if (!K || name === STATSVEJE || dataIsStale()) return false;
    const a = areaInfo(name), kendt = (d) => !!(d && d.status && d.status !== "ukendt");
    if (a.data && a.data.seneste_saltning) return false;
    const f = a.foere || (a.data && a.data.foere) || {};
    return !(f.veje && f.veje.saltet) && !kendt(f.veje) && !kendt(f.cykelstier);
  }
  function udenDataNote() {
    const l = myAreas().filter(udenData); if (!l.length) return "";
    return `<p class="small pro-note">Vi får ingen data fra <b>${esc(ogListe(l))}</b> lige nu, så du får ingen varsler derfra, før kommunen deler dem.${myAreas().includes(STATSVEJE) ? "" : " Vælg også <b>Statsveje</b>, så er de store veje dækket."}</p>`;
  }
  function areaInfo(name) {
    if (!K) return null;
    const hit = Object.values(K.kommuner).find((m) => norm(m.kommune) === name);
    if (!hit) {   // kommunen deler ikke saltninger – men melder den måske glatføre?
      const fk = K.foere_kommuner && Object.keys(K.foere_kommuner).find((k) => norm(k) === name);
      const fo = fk ? K.foere_kommuner[fk] : null;
      // Seneste saltning pr. vejklasse (samme datasæt som glatføre – det Trafikinfo viser)
      const st = fo && fo.veje && fo.veje.saltet;
      if (st) {
        const h = hoursSince(st);
        const status = dataIsStale() ? "ukendt" : h <= 12 ? "saltet_12t" : h <= 48 ? "saltet_48t" : "ikke_for_nylig";
        return { name, status, vejklasse: true, foere: fo, data: { kommune: fk, seneste_saltning: st, vejklasse: true, foere: fo, ruter: 0 } };
      }
      return { name, status: "nodata", data: null, foere: fo };
    }
    const status = dataIsStale() ? "ukendt" : hit.status;
    // Gamle data må ikke ligne friske: alder regnes ud fra seneste saltning, ikke fra kildens metadata-felt
    // (ellers falsk alarm, når kilden kun opdaterer sit metadata-felt sjældent, fx Egedal og Holstebro).
    if (status === "ikke_for_nylig") {
      const last = hit.seneste_saltning, ko = hit.kildedata_opdateret;
      const oldDays = !last || hoursSince(last) / 24 > 14;
      if (oldDays) {
        if (last && ko && hoursSince(ko) / 24 > 14) {
          return { name, status: "ukendt", data: hit, msg: "Kommunen har ikke sendt data siden " + dayTxt(last), msg2: "Vi kan ikke sige, om vejene er saltet",
            note: "Kommunens system har ikke sendt nye saltninger siden " + dayTxt(last) + " – det kan være en fejl hos kommunen. Vi viser derfor ikke en saltningsstatus." };
        }
        // 25. dec.: brugte dayTxt (uden klokkeslæt) her, mens "Sidst saltet ..." alle andre steder i appen vises med
        // klokkeslæt (when()) – så "Sidst saltet 2. mar." stak ud og så anderledes ud end fx "Sidst saltet 17. dec.
        // kl. 22.15" på andre kort (Thomas, 25. dec.).
        return { name, status: "ukendt", data: hit, msg: "Ingen pålidelige data", msg2: last ? "Sidst saltet " + when(last) : "Kommunen registrerer næsten ingen saltninger",
          note: "Kommunen registrerer kun få saltninger i data" + (last ? " (den seneste er fra " + dayTxt(last) + ")" : "") + ". Vi viser derfor ikke en saltningsstatus. Se på vejen og skilte." };
      }
    }
    return { name, status, data: hit };
  }

  // Dækning: statsvejene i hele landet + kommunevejene i de kommuner, der deler saltning og/eller glatføre.
  // Vejdirektoratets eget tal for kommuner, der sender vinterdata (trafikinfo.dk, dec. 2026)
  const KOMMUNER_MED_DATA = 85;
  function coverage() {
    if (!K) return { salt: 55, glat: 89, alle: 91 };
    const vk = Object.values(K.foere_kommuner || {}).filter((f) => f.veje && f.veje.saltet).length;   // saltning pr. vejklasse
    const salt = Object.keys(K.kommuner).filter((k) => k !== STATSVEJE).length + vk;
    const fo = Object.keys(K.foere_kommuner || {}).length;
    const glat = Object.values(K.kommuner).filter((m) => m.kommune !== STATSVEJE && m.foere).length + fo;
    return { salt, glat, alle: salt - vk + fo };
  }
  // Statsvejenes føre nær et punkt (statsvejene går gennem det meste af landet)
  function stateRoadNear(pos, maxKm) {
    if (!K || !K.statsvej_foere || !pos || dataIsStale()) return null;
    let best = null;
    K.statsvej_foere.forEach((p) => {
      const d = km(pos[0], pos[1], p[0], p[1]);
      if (d <= (maxKm || 20) && (!best || (p[2] === "glat" && best.p[2] !== "glat") || (p[2] === best.p[2] && d < best.d))) best = { p, d };
    });
    return best ? { status: best.p[2], tekst: best.p[3], tidspunkt: best.p[4] } : null;
  }
  // ---------- data ----------
  async function load() {
    try {
      const [k, s] = await Promise.all([
        fetch(DATA + "kommuner.json", { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }),
        fetch(DATA + "stationer.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      K = k; S = s; loadError = null;
      if (!ADS) ADS = await fetch("ads.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    } catch (e) {
      loadError = e; fejl("fejl", "hent kortdata");
    }
    renderFresh();
  }

  function renderFresh() {
    const el = $("#fresh");
    if (!K) { el.innerHTML = loadError ? '<span class="dot"></span>Kunne ikke hente data' : ""; el.classList.toggle("stale", !!loadError); return; }
    // Fund 25. dec. (pkt. 12): en baggrundsopdatering, der fejler (fx datakilden midlertidigt nede), satte før ikke
    // noget synligt – appen viste bare de gamle data videre, som om alt var friskt, helt indtil den normale
    // "for gammel"-grænse (FEED_STALE_H) ramtes efter flere timer. loadError er sat, når seneste forsøg fejlede,
    // men ryddes igen, så snart et forsøg lykkes – vi smider aldrig de gamle, stadig brugbare data væk undervejs.
    const stale = dataIsStale() || Object.values(K.kilder || {}).some((f) => f && f.frisk === false) || !!loadError;
    el.classList.toggle("stale", stale);
    // "Tjekket" = vores seneste kørsel (hvert 10. min. i sæsonen). Vejdirektoratets eget tidspunkt står i værktøjstip og på kommunesiderne.
    el.title = loadError ? "Sidste forsøg på at hente nye data fejlede – viser seneste kendte data fra " + when(K.data_sidst_opdateret) : "Vejdirektoratets data fra " + when(K.data_sidst_opdateret);
    // Kort form på mobil ("Opdateret 16.27"), lang form på pc ("App opdateret i dag kl. 16.27").
    const kort = (iso) => (iso && dayKey.format(new Date(iso)) === dayKey.format(new Date()) ? clock(iso) : when(iso));
    const f1 = esc(kort(K.genereret)), f2 = esc(kort(K.data_sidst_opdateret));
    el.innerHTML = '<span class="dot"></span><span class="fr">' + (loadError ? "<b>Kunne ikke opdatere – viser seneste kendte data</b>" : stale ? "<b>Data ikke opdateret</b>"
        : '<b class="fr-label">Opdateret: </b><span class="fr-val">FindSalt ' + f1 + '</span><span class="sep"> · </span><small>Vejdirektoratet ' + f2 + "</small>") + "</span>";
    el.setAttribute("role", "button"); el.tabIndex = 0;
    if (!el._info) {
      el._info = 1;
      const show = showFreshInfo;
      el.addEventListener("click", show); el.addEventListener("keydown", (e) => { if (e.key === "Enter") show(); });
    }
  }

  // ---------- annoncer ----------
  // Annoncer styres i ads.json: { "annoncer": [ { "id", "billede", "alt", "link", "placering": ["home","omraade","kort"],
  //   "omraader": ["Hørsholm","Rudersdal"] (valgfri – kun vist for brugere i/med de kommuner), "fra", "til" } ], "egen": {...} }
  // Altid tydeligt mærket "Annonce" (markedsføringsloven). Ingen sporing eller cookies.
  function adAreas(area) {
    const s = new Set(myAreas());
    if (area) s.add(area);
    if (HERE && HERE.kommune) s.add(HERE.kommune);
    return s;
  }
  function adSlot(placement, area) {
    if (!ADS) return "";
    const today = new Date().toISOString().slice(0, 10);
    const mine = adAreas(area);
    const live = (ADS.annoncer || []).filter((a) => (!a.placering || a.placering.includes(placement)) && (!a.fra || a.fra <= today) && (!a.til || a.til >= today)
      && (!a.omraader || !a.omraader.length || a.omraader.some((o) => mine.has(norm(o)))));
    // målrettede annoncer går forud for landsdækkende
    const targeted = live.filter((a) => a.omraader && a.omraader.length);
    const pool = targeted.length ? targeted : live;
    if (pool.length) {
      const a = pool[Math.floor(Math.random() * pool.length)];
      return `<aside class="ad" aria-label="Annonce"><span class="adlabel">Annonce</span>
        <a href="${esc(a.link)}" target="_blank" rel="sponsored noopener" data-ad="${esc(a.id || a.alt || "annonce")}"><img src="${esc(a.billede)}" alt="${esc(a.alt || "Annonce")}" loading="lazy"></a></aside>`;
    }
    const h = ADS.egen;
    if (!h || !h.vis) return "";
    return `<aside class="ad house" aria-label="Annonceplads"><span class="adlabel">Annonceplads</span>
      <a href="#/annoncer" data-ad="egen"><b>${esc(h.titel)}</b><span>${esc(h.tekst)}</span></a></aside>`;
  }

  function viewAdvertise() {
    const n = K ? Object.keys(K.kommuner).length - 1 : 55;
    track("Annoncør", "vist", "side");
    return `<div class="prose"><h1>Annoncér på FindSalt.dk</h1>
      <p class="lead">Én annonceplads – tre målgrupper. Fra første frost til sidste saltning tjekker motorcyklister, bilister og cyklister vejen her – lokalt, og lige før de kører.</p>
      <h2>Hvem ser din annonce?</h2>
      <ul><li><b>Motorcyklister</b> – i sæsonens yderkanter: den sidste tur i efteråret, de milde vinterdage, og når de venter på, at saltet er væk i foråret.</li>
      <li><b>Bilister</b> – hver gang det fryser, før de kører på arbejde.</li>
      <li><b>Cyklister</b> – på kolde morgener, når de skal vælge mellem cyklen og bilen.</li>
      <li>Brugerne vælger selv deres kommuner – så en forhandler i Nordsjælland kun vises for folk i Nordsjælland. Vejdata fra ${KOMMUNER_MED_DATA} kommuner og samtlige statsveje i Danmark.</li></ul>
      <h2>Annonceformer</h2>
      <ul><li><b>Lokal annonce</b> – vises for brugere i de kommuner, du vælger. Til forhandlere, værksteder, dækcentre, køreskoler og caféer.</li>
      <li><b>Landsdækkende annonce</b> – vises for alle. Til dæk, udstyr, forsikring og mærker.</li>
      <li><b>Sæsonpakker</b> – fremhævet plads, når det fryser første gang (vinterdæk, udstyr) eller når saltningen slutter (motorcykelsæsonen starter).</li></ul>
      <p>Annoncer er altid tydeligt mærket "Annonce". Vi sporer ikke brugerne og bruger ingen cookies.</p>
      <h2>Pris</h2>
      <p>Vi er i opstart og laver aftaler direkte. Skriv, hvad du har i tankerne, så finder vi en pris, der passer.</p>
      </div>
      <a class="btn primary block" href="mailto:thomas@findfactory.dk?subject=Annonce%20p%C3%A5%20FindSalt" data-ad="kontakt">Skriv til thomas@findfactory.dk</a>
      <div class="row"><a class="btn" href="#/">Til forsiden</a></div>`;
  }

  // ---------- her er du (telefonens placering) ----------
  // Kommunen findes via OpenStreetMap (Nominatim) ud fra en afrundet position (~1 km). Svaret gemmes lokalt.
  let HERE = null, hereBusy = false;
  function km(a, b, c, d) {
    const R = 6371, t = Math.PI / 180, x = (c - a) * t, y = (d - b) * t;
    const h = Math.sin(x / 2) ** 2 + Math.cos(a * t) * Math.cos(c * t) * Math.sin(y / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function getPos() {
    return new Promise((res, rej) => {
      if (!navigator.geolocation) return rej(new Error("ingen"));
      // Se kommentar ved locate(): nogle indbyggede browsere (Messenger/Instagram) kalder aldrig
      // tilbage, heller ikke med fejl – vores eget vagt-tjek sikrer, at løftet altid afgøres.
      let done = false;
      const watchdog = setTimeout(() => { if (done) return; done = true; rej(new Error("timeout")); }, 14000);
      navigator.geolocation.getCurrentPosition((p) => {
        if (done) return; done = true; clearTimeout(watchdog);
        res({ lat: p.coords.latitude, lon: p.coords.longitude });
      }, (e) => { if (done) return; done = true; clearTimeout(watchdog); rej(e); },
        { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
    });
  }
  async function kommuneAt(lat, lon) {
    const key = lat.toFixed(2) + "," + lon.toFixed(2);
    const cache = store("fs.geo") || {};
    if (cache[key]) return cache[key];
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=da&lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}`);
    const j = await r.json();
    const a = j.address || {};
    const name = a.country_code === "dk" && a.municipality ? norm(a.municipality) : null;
    const keys = Object.keys(cache); if (keys.length > 30) delete cache[keys[0]];
    cache[key] = name; store("fs.geo", cache);
    return name;
  }
  async function locateHere(fromClick) {
    if (hereBusy) return; hereBusy = true;
    if (fromClick) { HERE = { pending: true }; render(); }
    try {
      const p = await getPos();
      store("fs.loc", true); store("fs.pos", p);
      let k = null; try { k = await kommuneAt(p.lat, p.lon); } catch (e) {}
      HERE = { lat: p.lat, lon: p.lon, kommune: k };
      track("Placering", fromClick ? "slået til" : "auto", k || "ukendt");
    } catch (e) {
      HERE = fromClick ? { denied: true, code: e && e.code } : null;
      if (fromClick) store("fs.loc", false);
    }
    hereBusy = false;
    if (route().name === "home") render();
  }
  async function autoLocate() {
    if (!store("fs.loc") || !navigator.geolocation) return;
    try { const s = await navigator.permissions.query({ name: "geolocation" }); if (s.state !== "granted") return; } catch (e) { /* Safari: prøv alligevel */ }
    locateHere(false);
  }
  function nearStations(lat, lon, n) {
    const list = (S && S.stationer) || [];
    return list.filter((s) => s.lat && s.lon && s.status !== "maaler_ikke_salt")
      .map((s) => ({ s, d: km(lat, lon, s.lat, s.lon), st: stationState(s) }))
      .filter((x) => x.d <= 25).sort((a, b) => a.d - b.d).slice(0, n);
  }
  function hereSection() {
    if (!HERE) {
      if (store("fs.loc")) return "";
      return `<button class="here-cta" id="useLoc"><span class="pin">📍</span><span><b>Brug min placering</b><small>Se saltning og glatføre der, hvor du er.</small></span></button>`;
    }
    if (HERE.pending) return `<h2>Her er du</h2><div class="notice">Finder din placering … Tillad placering, hvis browseren spørger.</div>`;
    if (HERE.denied) {
      const phone = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
      const msg = HERE.code === 3 ? "Vi kunne ikke finde din placering i tide. Prøv igen, eller vælg dine områder herunder."
        : HERE.code === 2 ? "Din enhed kunne ikke finde din placering. Vælg dine områder herunder."
        : phone ? "Vi fik ikke adgang til din placering. Du kan slå det til i telefonens indstillinger – eller vælge dine områder herunder."
        : "Vi fik ikke adgang til din placering. Du kan tillade den i browserens indstillinger (ikonet ved siden af adressen) – eller vælge dine områder herunder.";
      return `<div class="notice">${msg}</div>`;
    }
    let out = `<h2>Her er du${HERE.kommune ? " · " + esc(HERE.kommune) : ""}</h2>`;
    if (HERE.kommune) {
      const a = areaInfo(HERE.kommune);
      if (a) out += `<div class="cards">${card(a)}</div>`;
      if (!myAreas().includes(HERE.kommune)) out += `<button class="btn link-btn" id="addHere">+ Tilføj ${esc(HERE.kommune)} til mine områder</button>`;
    } else {
      out += `<p class="small">Vi kunne ikke finde kommunen for din placering.</p>`;
    }
    return out + `<div class="row"><a class="btn" href="#/kort">Se kortet omkring mig</a></div>`;
  }
  function bindHome() {
    const b = $("#useLoc"); if (b) b.addEventListener("click", () => locateHere(true));
    const a = $("#addHere"); if (a) a.addEventListener("click", () => { setAreas(myAreas().concat([HERE.kommune])); track("Område", "valgt", HERE.kommune + " (placering)"); render(); });
    bindShare();
  }

  // ---------- visninger ----------
  // Korte statustekster (forstås straks): "Saltes nu", "Saltet i dag kl. 04.01", "Ikke saltet i 2 døgn"
  function shortStatus(a) {
    const d = a.data, t = d && d.seneste_saltning;
    if (a.msg) return a.msg;
    if (a.status === "salter_nu") return "Saltes nu";   // følger VD's egen status i hele det 48-timers vindue, de selv sætter – ingen egen fortolkning oveni
    if ((a.status === "saltet_12t" || a.status === "saltet_48t") && t) return "Saltet " + when(t);
    if (a.status === "ikke_for_nylig") { const h = t ? hoursSince(t) : null; return h ? "Ikke saltet i " + Math.max(2, Math.floor(h / 24)) + " døgn" : "Ikke saltet i 2 døgn"; }
    if (a.status === "ingen_registrering") return "Ingen saltning registreret";
    if (a.status === "nodata" && a.foere) return "FindSalt.dk venter på saltningsdata";
    return LABEL[a.status];
  }
  // Nærmeste målestation som erstatning, når kommunen ikke deler saltningstider: "Målt salt i nærheden: Intet salt målt"
  function stationHint(a) {
    const pos = (a && a.foere && a.foere.pos) || (HERE && HERE.kommune === (a && a.name) && [HERE.lat, HERE.lon]);
    if (!pos || !S) return "";
    const n = nearStations(pos[0], pos[1], 1)[0];
    return n && n.st !== "ukendt" ? "Nærmeste målestation: " + ST_LABEL[n.st].toLowerCase() : "";
  }
  function shortSub(a) {
    const d = a.data, t = d && d.seneste_saltning;
    if (a.msg) return a.msg2 || "";
    if (a.status === "nodata") {
      if (a.name === STATSVEJE) return "";
      const st = stationHint(a);
      if (a.foere) return st || "Glatføre meldes stadig";
      return st || "Her dækker data motorveje og hovedveje";
    }
    if (a.status === "ingen_registrering") return "Kommunen registrerer ikke saltninger i data";
    if (!t) return "";
    // 25. dec.: "· pr. vejklasse" var indforstået fagsprog for en almindelig bruger. Nuancen (data gælder vejtype,
    // ikke den enkelte vej) står allerede forklaret i FAQ'en, så vi dropper tilføjelsen her (Thomas, 25. dec.).
    const vk = "";
    if (a.status === "ikke_for_nylig") return "Sidst saltet " + when(t) + vk;
    // "Saltes nu" (overskrift, nutid) må ikke efterfølges af "For X t siden" (datid) – det modsiger sig selv,
    // selvom tidspunktet er korrekt (status gælder op til 48 t efter seneste registrerede saltning, jf. VD).
    if (a.status === "salter_nu") return "Senest registreret saltning " + when(t) + vk;
    // Den relative "For X t siden"-formulering er kun præcis/nyttig inden for det første døgn;
    // over 24 t kan den give et vagt indtryk af "for nylig", selvom det nærmer sig to døgn – så vis intet i stedet (Thomas, 19. dec.).
    if (hoursSince(t) > 24) return "";
    return ago(t).replace(/^for /, "For ") + vk;
  }
  function subText(a) {
    const d = a.data;
    if (a.status === "nodata") return a.name === STATSVEJE ? "" : "Statsveje i området kan stadig være saltet";
    if (d && d.seneste_saltning) return "Seneste saltning " + when(d.seneste_saltning) + " · " + ago(d.seneste_saltning);
    if (a.status === "ingen_registrering") return "Kommunen registrerer ikke saltninger i data";
    return "";
  }
  // Føre (sne og isglat) fra kommunens/Vejdirektoratets vintertjeneste. Vises kun, når der er glat.
  // Kommunernes vejklasser (serviceniveau) i almindelige ord. Klasse 1 ryddes først, klasse 4 sidst.
  const KLASSE = { stateRoads: "statsveje", roadClass1: "hovedveje", roadClass2: "større veje", roadClass3: "villaveje", roadClass4: "mindre veje",
    cyclepathClass1: "vigtigste cykelstier", cyclepathClass2: "større cykelstier", cyclepathClass3: "lokale cykelstier", cyclepathClass4: "mindre stier" };
  const klasser = (f) => f && f.klasser && f.klasser.length ? f.klasser.map((k) => KLASSE[k] || k).join(", ") : "";
  function foere(a, kind) {
    const src = (a && a.data && a.data.foere) || (a && a.foere);
    const f = src && src[kind || "veje"];
    return f && f.status === "glat" && !dataIsStale() ? f : null;
  }
  // Ældre glatmelding (over 36 timer), som kommunen ikke har afmeldt – Trafikinfo viser den stadig. Vises svagt og med
  // dato, og tæller aldrig som "glat": ingen overskrift, ingen ⚠, ingen varsler (Thomas, 1. jan. 2027).
  function foereAeldre(a, kind) {
    const src = (a && a.data && a.data.foere) || (a && a.foere);
    const f = src && src[kind || "veje"];
    return f && f.status !== "glat" && f.aeldre && !dataIsStale() ? f.aeldre : null;
  }
  const dag = (iso) => fmtDay.format(new Date(iso));   // "18. dec."
  const aeldreDd = (f) => `${esc(f.tekst)}${klasser(f) ? ` (${esc(klasser(f))})` : ""}<br><small>Meldt ${esc(dag(f.tidspunkt))} og ikke opdateret siden</small>`;
  // Kommuner, der hverken har føre-data eller anden placering i data (midtpunkt, afrundet)
  const KPOS = { "Billund": [55.73, 9.11], "Ishøj": [55.62, 12.33] };
  // Alle 98 kommuners midtpunkt + zoom (Wikidata, dec. 2026). Erstatter opslag hos OpenStreetMap (Nominatim).
  const KCENTER = {"Albertslund":[55.65,12.35,12],"Allerød":[55.867,12.367,11],"Assens":[55.27,9.901,11],"Ballerup":[55.733,12.367,12],"Billund":[55.732,8.956,10],"Bornholm":[55.11,14.917,10],"Brøndby":[55.655,12.416,12],"Brønderslev":[57.268,9.946,10],"Dragør":[55.594,12.67,12],"Egedal":[55.769,12.213,11],"Esbjerg":[55.467,8.45,10],"Fanø":[55.417,8.417,11],"Favrskov":[56.329,10.046,10],"Faxe":[55.267,12.2,11],"Fredensborg":[55.967,12.4,11],"Fredericia":[55.583,9.767,11],"Frederiksberg":[55.678,12.533,12],"Frederikshavn":[57.437,10.393,10],"Frederikssund":[55.837,12.065,11],"Furesø":[55.796,12.374,12],"Faaborg-Midtfyn":[55.227,10.407,10],"Gentofte":[55.75,12.552,12],"Gladsaxe":[55.733,12.483,12],"Glostrup":[55.667,12.4,12],"Greve":[55.584,12.295,11],"Gribskov":[56.05,12.217,11],"Guldborgsund":[54.77,11.883,10],"Haderslev":[55.25,9.5,10],"Halsnæs":[56,12,11],"Hedensted":[55.771,9.699,11],"Helsingør":[56.035,12.611,11],"Herlev":[55.726,12.434,12],"Herning":[56.133,8.983,10],"Hillerød":[55.933,12.317,11],"Hjørring":[57.467,9.983,10],"Holbæk":[55.7,11.7,10],"Holstebro":[56.367,8.617,10],"Horsens":[55.86,9.84,10],"Hvidovre":[55.65,12.483,12],"Høje-Taastrup":[55.648,12.27,11],"Hørsholm":[55.883,12.5,12],"Ikast-Brande":[56.141,9.152,10],"Ishøj":[55.617,12.317,12],"Jammerbugt":[57.133,9.567,10],"Kalundborg":[55.681,11.098,10],"Kerteminde":[55.45,10.667,11],"Kolding":[55.49,9.47,10],"København":[55.683,12.55,11],"Køge":[55.45,12.183,11],"Langeland":[55,10.833,11],"Lejre":[55.604,11.975,11],"Lemvig":[56.533,8.3,10],"Lolland":[54.769,11.424,10],"Lyngby-Taarbæk":[55.783,12.5,12],"Læsø":[57.256,11,11],"Mariagerfjord":[56.683,9.933,10],"Middelfart":[55.5,9.75,11],"Morsø":[56.783,8.75,11],"Norddjurs":[56.5,10.8,10],"Nordfyns":[55.522,10.222,10],"Nyborg":[55.295,10.703,11],"Næstved":[55.25,11.667,10],"Odder":[55.976,10.15,11],"Odense":[55.396,10.389,11],"Odsherred":[55.931,11.662,11],"Randers":[56.46,10.036,10],"Rebild":[56.886,9.819,10],"Ringkøbing-Skjern":[56.01,8.397,10],"Ringsted":[55.445,11.789,11],"Roskilde":[55.65,12.1,11],"Rudersdal":[55.825,12.492,11],"Rødovre":[55.681,12.455,12],"Samsø":[55.87,10.62,11],"Silkeborg":[56.178,9.551,10],"Skanderborg":[56.04,9.91,10],"Skive":[56.564,9.031,11],"Slagelse":[55.402,11.354,10],"Solrød":[55.536,12.173,12],"Sorø":[55.433,11.567,11],"Stevns":[55.333,12.317,11],"Struer":[56.504,8.599,11],"Svendborg":[55.1,10.6,11],"Syddjurs":[56.313,10.521,10],"Sønderborg":[54.917,9.783,10],"Thisted":[56.953,8.603,10],"Tønder":[54.933,8.9,11],"Tårnby":[55.633,12.6,11],"Vallensbæk":[55.633,12.367,12],"Varde":[55.633,8.483,10],"Vejen":[55.483,9.15,10],"Vejle":[55.705,9.533,10],"Vesthimmerland":[56.802,9.523,10],"Viborg":[56.45,9.367,10],"Vordingborg":[55.008,11.91,10],"Ærø":[54.883,10.333,11],"Aabenraa":[55.033,9.417,10],"Aalborg":[57.046,9.919,10],"Aarhus":[56.167,10.25,10]};
  // Værste risiko blandt de (op til) 3 nærmeste målestationer inden for 12 km
  function riskNear(a, src) {
    const kp = store("fs.kpos") || {};
    const pos = (src && src.pos) || (a && HERE && HERE.kommune === a.name && [HERE.lat, HERE.lon]) || (a && (KPOS[a.name] || kp[a.name] || (KCENTER[a.name] && KCENTER[a.name].slice(0, 2))));
    if (!pos || !S || !S.stationer) return null;
    const ord = ["lav", "mulig", "hoej"];
    const near = S.stationer.filter((x) => x.lat && x.lon && ord.includes(x.risiko))
      .map((x) => ({ x, d: km(pos[0], pos[1], x.lat, x.lon) })).filter((o) => o.d <= 12).sort((p, q) => p.d - q.d).slice(0, 3);
    if (!near.length) return null;
    return near.reduce((w, o) => (ord.indexOf(o.x.risiko) > ord.indexOf(w) ? o.x.risiko : w), "lav");
  }
  // Glatføre vises altid på områdekortene: glat (isblå), ellers en neutral linje, så man kan se, at der er tjekket.
  function foereLine(a, cls) {
    const f = foere(a);
    if (f) return `<div class="${cls || "foere"}"><span aria-hidden="true">⚠</span> ${esc(f.tekst)}${klasser(f) ? " · " + esc(klasser(f)) : ""}${f.tidspunkt ? " · meldt " + esc(when(f.tidspunkt)) : ""}</div>`;
    // Bemærk (25. dec., Thomas bad om simulering af alle 98 kommuner): "a.msg" (kommunens egne saltningsdata er for
    // gamle/upålidelige, fx Egedal/Fredericia/Guldborgsund/Lejre) udelod tidligere badgen helt, i modstrid med reglen
    // "glatføre vises altid" ovenfor – de 4 kommuner var de eneste af 98 helt uden badge. a.msg fjernet herfra;
    // funktionen falder allerede korrekt tilbage til den neutrale isblå "Ingen oplysninger om glatføre"-badge, når der
    // ingen glatføre-data er, så ingen kommune springes nu over. Kun global dataIsStale() (FindSalts eget datasæt er
    // forsinket) skjuler stadig badgen helt.
    if (dataIsStale()) return "";
    const gl = foereAeldre(a);
    if (gl) return `<div class="${cls || "foere"} foere-aeldre"><span aria-hidden="true">❄</span> <span>${esc(gl.tekst)} · meldt ${esc(dag(gl.tidspunkt))}</span></div>`;
    const src = (a && a.data && a.data.foere) || (a && a.foere);
    const st = src && src.veje && src.veje.status;
    // Test: risiko for glatføre fra målestationerne i nærheden (?risiko=1). Kommunens egen glat-melding går altid forud.
    const r = RISK_TEST() ? riskNear(a, src) : null;
    if (r === "hoej") return `<div class="${cls || "foere"}"><span aria-hidden="true">⚠</span> Høj risiko for glat · målt i nærheden</div>`;
    if (r === "mulig") return `<div class="${cls || "foere"} foere-mid"><span aria-hidden="true">❄</span> Mulig risiko for glat · målt i nærheden</div>`;
    if (r === "lav") return `<div class="${cls || "foere"} foere-ok"><span aria-hidden="true">❄</span> Lav risiko for glat · målt i nærheden</div>`;
    // Kommunen melder slet ikke glatføre: det er ikke en status, bare et "vi ved ikke". Vises som badge i isblå
    // (ligesom selve glatføre-funktionen), så det er tydeligt, at FindSalt også dækker/tjekker denne information –
    // ikke grå/diskret, det kan se ud som om vi mangler noget (Thomas, 21. dec.).
    if (!st || st === "ukendt") return `<div class="${cls || "foere"} foere-nodata"><span aria-hidden="true">❄</span> Ingen oplysninger om glatføre</div>`;
    return `<div class="${cls || "foere"} foere-ok"><span aria-hidden="true">❄</span> Ingen glatføre meldt lige nu</div>`;
  }
  // 29. dec. (Mimiq-test): "Ingen oplysninger om glatføre" på statuskortet gav indtryk af, at der slet ikke ville
  // komme nogen besked for området. Ren forklarende tekst – samme betingelse som i foereLine ovenfor, der afgør
  // om badgen "Ingen oplysninger om glatføre" rent faktisk vises – ingen ændring af selve status-/varsel-logikken.
  function foereNote(a) {
    if (foere(a) || foereAeldre(a)) return "";
    if (dataIsStale()) return "";
    const src = (a && a.data && a.data.foere) || (a && a.foere);
    if (RISK_TEST() && riskNear(a, src)) return "";
    const st = src && src.veje && src.veje.status;
    if (st && st !== "ukendt") return "";
    return `<p class="small foere-note">Du får besked, så snart kommunen melder glatføre eller salter – lige nu er der ikke noget at melde.</p>`;
  }
  function card(a) {
    // 25. dec.: samme regel som kortet og kommune-siden – melder kommunen aktivt glat, er DET overskriften
    // og farven (isblå), ikke saltstatussens farve (fx grøn). Før beholdt "Mine områder"-listen altid
    // saltstatussens farve, selv med en aktiv glatføre-advarsel.
    const eff = foere(a);
    const sub = eff ? [klasser(eff) && "På " + klasser(eff), eff.tidspunkt && "Meldt " + when(eff.tidspunkt), shortStatus(a) + (shortSub(a) && a.status !== "ikke_for_nylig" ? " · " + shortSub(a).toLowerCase() : "")].filter(Boolean).join(" · ") : shortSub(a);
    const label = a.name === STATSVEJE ? "Statsveje (motorveje m.m.)" : a.name;
    // 26. dec.: "Få besked" fandtes kun på kortets statuskort (ét område ad gangen), ikke her på listen over
    // Mine områder – der var ingen genvej til at slå varsler til direkte fra et kommune-kort (audit-fund #7,
    // Thomas, 26. dec.). Forsvinder selv, når man allerede har push eller mail slået til (samme regel som alertBtn).
    const alert = alertOff() ? `<a class="card-alert" href="#/pro/${slug(a.name)}" data-pro="kort-liste" aria-label="Få besked om ${esc(label)}">🔔</a>` : "";
    return `<div class="card ${eff ? "st-glat" : "st-" + a.status}${!eff && a.status === "nodata" ? " nodata" : ""}">
      <a class="card-link" href="#/omraade/${slug(a.name)}">
        <span class="bar"></span>
        <span><div class="name">${esc(label)}</div><div class="status">${eff ? "⚠ " + esc(eff.tekst) : esc(shortStatus(a))}</div>${eff ? "" : foereLine(a)}${sub ? `<div class="when">${esc(sub)}</div>` : ""}</span>
        <span class="chev" aria-hidden="true">›</span></a>${alert}</div>`;
  }

  function viewHome() {
    const areas = myAreas();
    if (!K && !loadError) return `<div class="cards"><div class="skel"></div><div class="skel"></div></div>`;
    if (loadError && !K) return `<div class="notice bad">Vi kunne ikke hente saltdata lige nu. Prøv igen om lidt.</div><button class="btn" onclick="location.reload()">Prøv igen</button>`;
    if (!areas.length) {
      return `<h1>Tjek vejen, før du kører</h1>
        <p class="lead">Saltning og glatføre i dit område, samlet ét sted.</p>
        ${hereSection()}
        <h2>Mine områder</h2>
        <a class="btn ${HERE && HERE.kommune ? "" : "primary "}block" href="#/vaelg">Vælg de kommuner, du kører i</a>
        <ul class="why">
          <li><b>Seneste saltning</b> for din kommune og statsvejene</li>
          <li><b>Glatføre</b> meldt af kommunerne – så du kan se, om der er varslet is eller sne</li>
          <li><b>🔔 Automatisk besked</b> på push eller mail, når der sker noget i dine områder</li>
          <li><b>Målt salt på vejen</b> fra Vejdirektoratets målestationer</li>
          <li><b>Gratis</b> – ingen login, ingen app-butik</li>
        </ul>
        ${shareInstall()}
        <p class="small" style="margin-top:20px">Vejdata fra ${KOMMUNER_MED_DATA} kommuner og samtlige statsveje i Danmark.</p>`;
    }
    const items = areas.map(areaInfo).filter(Boolean);
    let warn = "";
    if (dataIsStale()) warn = `<div class="notice bad">Saltdata er ikke blevet opdateret i over ${FEED_STALE_H} timer. Statusserne nedenfor kan være forældede, og vi viser dem derfor som ukendte.</div>`;
    // Skjult H1 (fund 9): "Dine områder" er kun en h2, så forsiden manglede en rigtig overskrift for søgemaskiner
    // og skærmlæsere, når man allerede har valgt områder. Ændrer intet visuelt (Thomas har allerede godkendt
    // denne visning).
    return `<h1 class="sr-only">FindSalt.dk – Tjek vejen, før du kører</h1>${warn}${hereSection()}
      <h2>Mine områder</h2>
      <div class="cards">${items.map(card).join("")}</div>
      <div class="row"><a class="btn" href="#/vaelg">Rediger områder</a><a class="btn" href="#/kort">Kort</a></div>
      ${proTeaser()}
      ${seasonSection(items)}
      ${shareInstall()}
      ${adSlot("home")}
      ${legendStatus()}`;
  }

  // ---------- del + hjemmeskærm ----------
  const SHARE_URL = "https://findsalt.dk/";
  const SHARE_TEXT = "FindSalt.dk viser, hvornår der sidst er saltet i din kommune – og hvor der er målt salt på vejen. Gratis.";
  function isStandalone() { return (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true; }
  function shareInstall() {
    return `<div class="row share-row">
      <button class="btn" id="shareBtn" type="button">↗ Del med en makker</button>
      ${isStandalone() ? "" : `<a class="btn" href="#/installer">＋ Læg på hjemmeskærmen</a>`}
    </div><p class="small" id="shareMsg" aria-live="polite"></p>`;
  }
  function bindShare() {
    const b = $("#shareBtn"); if (!b) return;
    b.addEventListener("click", async () => {
      const msg = $("#shareMsg");
      try {
        if (navigator.share) { await navigator.share({ title: "FindSalt.dk", text: SHARE_TEXT, url: SHARE_URL }); track("Del", "delt", "native"); return; }
        await navigator.clipboard.writeText(SHARE_TEXT + " " + SHARE_URL);
        if (msg) msg.textContent = "Linket er kopieret – sæt det ind i en besked eller et opslag.";
        track("Del", "delt", "kopieret");
      } catch (e) { /* brugeren lukkede delingen */ }
    });
  }
  function viewInstall() {
    const ua = navigator.userAgent || "";
    const ios = /iphone|ipad|ipod/i.test(ua);
    // 28. dec. (brugerfeedback, Anders Kjeldgaard – "instruktion til Chrome og andre browsere" manglede):
    // på iPhone sidder Del-knappen NEDERST i Safari, men ØVERST TIL HØJRE i Chrome/Firefox/Edge – det er
    // præcis den forskel, folk farer vild i. Kend browseren og vis dens egne trin FØRST, i stedet for kun
    // Safari-trinene (som før blev vist uanset browser, fordi iPhone-browsere alle melder sig som "iPhone").
    const iosBrowser = !ios ? null : /CriOS/i.test(ua) ? "Chrome" : /FxiOS/i.test(ua) ? "Firefox" : /EdgiOS/i.test(ua) ? "Edge" : "Safari";
    const iosOther = ios && iosBrowser !== "Safari";
    const safariSteps = `<h2>iPhone og iPad – Safari</h2><ol class="steps">
        <li>Åbn <b>findsalt.dk</b> i Safari.</li>
        <li>Tryk på <b>Del-knappen</b> (firkanten med pilen op) <b>nederst</b> på skærmen.</li>
        <li>Rul ned og vælg <b>Føj til hjemmeskærm</b>.</li>
        <li>Tryk <b>Tilføj</b>. FindSalt.dk ligger nu som en app.</li></ol>`;
    const otherIosSteps = `<h2>iPhone og iPad – Chrome, Firefox eller Edge</h2><ol class="steps">
        <li>Åbn <b>findsalt.dk</b> i din browser.</li>
        <li>Tryk på <b>Del-knappen</b> – her sidder den <b>øverst til højre</b>, ikke nederst som i Safari.</li>
        <li>Rul ned og vælg <b>Føj til hjemmeskærm</b> (kan også hedde "Tilføj til hjemmeskærm").</li>
        <li>Tryk <b>Tilføj</b> eller <b>Gem</b>. FindSalt.dk ligger nu som en app – og push virker på samme måde som fra Safari.</li></ol>`;
    const andSteps = `<h2>Android – Chrome og de fleste andre browsere</h2><ol class="steps">
        <li>Åbn <b>findsalt.dk</b> i Chrome (eller din browser).</li>
        <li>Tryk på <b>de tre prikker</b> øverst til højre.</li>
        <li>Vælg <b>Føj til startskærm</b> eller <b>Installer app</b>.</li>
        <li>Tryk <b>Installer</b>.</li></ol>`;
    track("Installer", "vist", ios ? (iosOther ? "ios-" + iosBrowser.toLowerCase() : "ios-safari") : "andet");
    const hint = iosOther ? `<p class="small">Vi kan se, du bruger <b>${esc(iosBrowser)}</b> på iPhone/iPad – trinene for den står øverst.</p>` : "";
    const order = ios ? (iosOther ? [otherIosSteps, safariSteps, andSteps] : [safariSteps, otherIosSteps, andSteps]) : [andSteps, safariSteps, otherIosSteps];
    return `<h1>Læg FindSalt.dk på hjemmeskærmen</h1>
      <p class="lead">Så åbner FindSalt.dk som en app med ét tryk – uden App Store og uden login. Det skal også til, før push-beskeder kan virke på iPhone.</p>
      ${hint}
      ${order.join("")}
      <a class="btn" href="#/">Tilbage</a>`;
  }
  // 29. dec. (brugerfeedback, Anders Kjeldgaard – "lokationsfejl skal guide brugeren, ikke bare vise en kort
  // fejlbesked"): hvis "Brug min placering" bliver afvist, vidste brugeren ikke HVORDAN man slår det til igen.
  // Egen side, platform-/browserafhængig, samme mønster som #/installer – linket til herfra fra en banner i
  // locate()'s fejl-håndtering, kun ved en reel afvisning (geolocation-fejlkode 1 = PERMISSION_DENIED).
  function viewLocationHelp() {
    const ua = navigator.userAgent || "";
    const ios = /iphone|ipad|ipod/i.test(ua);
    const android = /android/i.test(ua);
    const iosBrowser = !ios ? null : /CriOS/i.test(ua) ? "Chrome" : /FxiOS/i.test(ua) ? "Firefox" : /EdgiOS/i.test(ua) ? "Edge" : "Safari";
    let steps;
    if (ios && iosBrowser === "Safari") {
      steps = `<h2>iPhone og iPad – Safari</h2><ol class="steps">
        <li>Åbn <b>Indstillinger</b> på telefonen.</li>
        <li>Rul ned til <b>Safari</b> og tryk ind.</li>
        <li>Tryk <b>Placering</b> og vælg <b>Tillad</b> (eller <b>Spørg næste gang</b>).</li>
        <li>Gå tilbage til FindSalt.dk og prøv "Brug min placering" igen.</li></ol>`;
    } else if (ios) {
      steps = `<h2>iPhone og iPad – ${esc(iosBrowser)}</h2><ol class="steps">
        <li>Åbn <b>Indstillinger</b> på telefonen.</li>
        <li>Find <b>${esc(iosBrowser)}</b> i listen over apps og tryk ind.</li>
        <li>Tryk <b>Placering</b> og vælg <b>Tillad</b> (eller <b>Spørg næste gang</b>).</li>
        <li>Gå tilbage til FindSalt.dk og prøv "Brug min placering" igen.</li></ol>`;
    } else if (android) {
      steps = `<h2>Android</h2><ol class="steps">
        <li>Tryk på <b>hængelås- eller info-ikonet</b> i adressefeltet, lige til venstre for findsalt.dk.</li>
        <li>Tryk <b>Tilladelser</b> (eller <b>Placering</b>) og vælg <b>Tillad</b>.</li>
        <li>Genindlæs siden og prøv "Brug min placering" igen.</li></ol>
      <p class="small">Virker det ikke: tjek også, at <b>placering er slået til for hele telefonen</b> under telefonens egne Indstillinger → Placering.</p>`;
    } else {
      steps = `<h2>Computer (Chrome, Edge, Firefox m.fl.)</h2><ol class="steps">
        <li>Tryk på <b>hængelås- eller info-ikonet</b> til venstre for findsalt.dk i adressefeltet.</li>
        <li>Find <b>Placering</b> i listen og vælg <b>Tillad</b>.</li>
        <li>Genindlæs siden og prøv "Brug min placering" igen.</li></ol>`;
    }
    track("Lokation-hjælp", "vist", ios ? "ios-" + iosBrowser.toLowerCase() : android ? "android" : "desktop");
    return `<h1>Slå lokation til igen</h1>
      <p class="lead">FindSalt.dk har tidligere ikke fået lov til at bruge din placering. Sådan slår du det til igen:</p>
      ${steps}
      <p class="small">Du kan altid vælge dit område manuelt i stedet, under <a href="#/vaelg">Mine områder</a>.</p>
      <a class="btn" href="#/">Tilbage</a>`;
  }
  // Vist som en banner, når "Brug min placering" bliver afvist – kun ved en reel afvisning, ikke ved
  // almindelig timeout/utilgængelighed (se locate()). Kun én gang pr. session.
  function showLocationDeniedBanner() {
    if ($(".loc-banner") || sessionStorage.getItem("fs.locDeniedSeen")) return;
    try { sessionStorage.setItem("fs.locDeniedSeen", "1"); } catch (e) {}
    const b = document.createElement("div");
    b.className = "iab-banner loc-banner";
    b.innerHTML = `<span>📍 FindSalt.dk har ikke lov til at bruge din placering. <a href="#/lokation-hjaelp">Se hvordan du slår det til</a>.</span><button type="button" aria-label="Luk">✕</button>`;
    b.querySelector("button").addEventListener("click", () => b.remove());
    document.body.prepend(b);
  }

  // ---------- sæson-tæller: dage uden saltning ----------
  // Bygger kun på registrerede saltninger. Vi lover aldrig saltfri vej.
  const SEASON_GOAL = 14; // dage – bjælken er fuld efter 14 dage uden saltning
  function daysWithout(a) {
    if (!a || !a.data || a.status === "ukendt" || a.status === "nodata") return null;
    // Bygger kun på den faktiske seneste_saltning, ikke VD's status "Saltes nu" (der kan gælde op til 48 t) –
    // ellers kan tælleren vise "0 dage/saltet i dag", selvom statuskortet viser en saltning fra i går.
    if (!a.data.seneste_saltning) return null;
    return Math.max(0, Math.floor(hoursSince(a.data.seneste_saltning) / 24));
  }
  function seasonSection(items) {
    const all = items.map((a) => ({ a, d: daysWithout(a) }));
    const rows = all.filter((x) => x.d != null);
    // Områder, vi ikke kan tælle for, vises nederst med grunden – de må ikke bare forsvinde
    const why = (a) => a.status === "nodata" ? "FindSalt.dk venter på saltningsdata" : a.status === "ukendt" ? "Ingen friske data lige nu" : "Ingen saltning registreret endnu";
    const missing = all.filter((x) => x.d == null).map(({ a }) => `<a class="season-row nocount" href="#/omraade/${slug(a.name)}"><span class="nm">${esc(a.name === STATSVEJE ? "Statsveje" : a.name)}</span>
          <span class="why">${esc(why(a))}</span></a>`).join("");
    if (!rows.length && !missing) return "";
    const best = rows.length ? Math.max(...rows.map((x) => x.d)) : 0;
    const head = best === 0 ? "Der er saltet i dag."
      : best < 3 ? "Der er saltet inden for de sidste par dage."
      : best < 7 ? "Saltbilerne har holdt pause i nogle dage. Hold øje med vejret."
      : "Over en uge uden saltning. Salt kan stadig ligge på vejen – især hvis det ikke har regnet.";
    return `<h2>Dage uden saltning</h2>
      ${rows.length ? `<p class="small" style="margin-top:-4px">${esc(head)}</p>` : ""}
      <div class="season">${rows.map(({ a, d }) => {
        const pct = Math.min(100, Math.round((d / SEASON_GOAL) * 100));
        const label = a.name === STATSVEJE ? "Statsveje" : a.name;
        return `<a class="season-row" href="#/omraade/${slug(a.name)}"><span class="nm">${esc(label)}</span>
          <span class="num"><b>${d}</b> ${d === 1 ? "dag" : "dage"}</span>
          <span class="track"><span class="fill" style="width:${pct}%"></span></span></a>`;
      }).join("")}${missing}</div>
      <p class="small">Tælleren starter forfra, hver gang der saltes. Fuld bjælke = ${SEASON_GOAL} dage. "Ingen saltning" betyder ikke, at vejen er fri for salt.</p>`;
  }

  function legendStatus() {
    return `<h2>Sådan læser du farverne</h2>
      <div class="legend">${["salter_nu", "saltet_12t", "saltet_48t", "ikke_for_nylig", "ingen_registrering"].map((s) => `<span class="pill st-${s}">${esc(LABEL[s])}</span>`).join("")}</div>
      <p class="small">"Ingen saltning" betyder, at der ikke er registreret en saltning – ikke at vejen er fri for salt. Salt kan ligge på vejen i flere dage. "Ingen glatføre meldt" betyder, at kommunen ikke har meldt glat – ikke at vejen er sikker.</p>`;
  }

  // 29. dec. (Mimiq-test + Thomas' egen manuelle test): "Mine områder"-overblikket (antal + ✕-chips øverst)
  // blev kun tegnet, da siden blev åbnet, og opdaterede sig ALDRIG, når man krydsede af – hverken i browse eller
  // søgning. I browse mærkede man det ikke, fordi man stadig kunne se sine afkrydsede kommuner i den lange liste
  // man scroller i; men filtrerer søgningen ned til ét enkelt resultat, er der intet andet på skærmen, der
  // bekræfter valget, og "Gem og vis status" i bunden blev dermed den eneste måde at "se" det virkede – som om
  // man var tvunget til at gemme, før man kunne søge videre. Overblikket (pickTop) gentegnes nu live ved hvert
  // afkrydsning, uanset søgning eller browse, uden at forstyrre selve søgefeltet eller listens filtrering.
  function pickTopHTML() {
    const sel = new Set(myAreas());
    const chosen = myAreas().map((n) => `<button type="button" class="sel-chip" data-rm="${esc(n)}" aria-label="Fjern ${esc(n)}">${esc(n === STATSVEJE ? "Statsveje" : n)} <span aria-hidden="true">✕</span></button>`).join("");
    return `<h1>${sel.size ? "Rediger områder" : "Vælg områder"}</h1>
      ${sel.size ? `<h2 class="sel-h">Mine områder (${sel.size})</h2><div class="sel-chips">${chosen}</div>${udenDataNote()}
      <h2 class="sel-h">Tilføj flere</h2>` : `<p class="lead">Vælg de kommuner, du kører i. Statsvejene er motorveje og større landeveje, som Vejdirektoratet selv salter.</p>`}`;
  }
  function viewPick() {
    if (!K) return `<div class="skel"></div>`;
    const sel = new Set(myAreas());
    const have = new Set(Object.values(K.kommuner).map((m) => norm(m.kommune)));
    const names = [STATSVEJE].concat(ALL_KOMMUNER.slice().sort((a, b) => a.localeCompare(b, "da")));
    const li = names.map((n) => {
      const tag = n === STATSVEJE ? "motorveje m.m." : udenData(n) ? "ingen data lige nu" : "";
      return `<li data-n="${esc(n.toLowerCase())}"><label><input type="checkbox" value="${esc(n)}"${sel.has(n) ? " checked" : ""}><span class="nm">${esc(n)}</span>${tag ? `<span class="tag">${esc(tag)}</span>` : ""}</label></li>`;
    }).join("");
    return `<div id="pickTop">${pickTopHTML()}</div>
      <input class="search" id="q" type="search" placeholder="Søg kommune" autocomplete="off" aria-label="Søg kommune">
      <p class="small" id="noMatch" hidden>Ingen kommune matcher. Prøv kommunens navn.</p>
      <div id="pickReset">${sel.size > 1 ? `<div class="row" style="margin-top:10px"><button class="btn" id="resetAreas" type="button">Nulstil – fjern alle ${sel.size} valgte</button></div>` : ""}</div>
      <ul class="list" id="pick">${li}</ul>
      <div class="sticky-foot"><a class="btn primary block" id="pickGo" href="#/">Gem og vis status</a></div>`;
  }
  let PICK_OLD = new Set(), PICK_KEEP = false, GO_FLY = null;   // GO_FLY: område, kortet skal zoome ind på efter "Gem og vis status"
  function bindPick() {
    const q = $("#q"), list = $("#pick");
    if (!list) return;
    if (!PICK_KEEP) { PICK_OLD = new Set(myAreas()); PICK_KEEP = true; }   // huskes, så længe man er på siden
    const go = $("#pickGo");
    if (go) go.addEventListener("click", () => {
      // Zoom ind på det område, man netop har tilføjet (ellers det første); statuskortet viser så det område
      const as = myAreas(), real = as.filter((n) => n !== STATSVEJE);
      const target = real.filter((n) => !PICK_OLD.has(n)).pop() || real[0] || as[0];
      if (target) { FOCUS = { name: target, manual: true }; GO_FLY = target; track("Område", "gem og vis", target); }
    });
    const bindRm = () => document.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => {
      const n = b.dataset.rm;
      setAreas(myAreas().filter((x) => x !== n)); track("Område", "fjernet", n);
      list.querySelectorAll("input:checked").forEach((i) => { if (i.value === n) i.checked = false; });
      refreshPickTop();
    }));
    bindRm();
    const bindReset = () => { const rs = $("#resetAreas"); if (rs) rs.addEventListener("click", () => { setAreas([]); track("Område", "nulstillet", String(list.querySelectorAll("input:checked").length)); list.querySelectorAll("input:checked").forEach((i) => { i.checked = false; }); refreshPickTop(); }); };
    bindReset();
    // Gentegner kun overbliks- og nulstil-blokkene (ikke søgefeltet eller listens filtrering) og binder deres knapper igen.
    function refreshPickTop() {
      const top = $("#pickTop"); if (top) top.innerHTML = pickTopHTML();
      const resetWrap = $("#pickReset"); const sel2 = myAreas().length;
      if (resetWrap) resetWrap.innerHTML = sel2 > 1 ? `<div class="row" style="margin-top:10px"><button class="btn" id="resetAreas" type="button">Nulstil – fjern alle ${sel2} valgte</button></div>` : "";
      bindRm(); bindReset();
    }
    const nm = $("#noMatch");
    q.addEventListener("input", () => {
      const v = q.value.trim().toLowerCase();
      let shown = 0;
      list.querySelectorAll("li").forEach((li) => { const on = !v || li.dataset.n.includes(v); li.style.display = on ? "" : "none"; if (on) shown++; });
      if (nm) nm.hidden = !v || shown > 0;
    });
    list.addEventListener("change", () => {
      const vals = [...list.querySelectorAll("input:checked")].map((i) => i.value);
      // behold brugerens rækkefølge: eksisterende først, nye bagerst
      const old = myAreas().filter((n) => vals.includes(n));
      const added = vals.filter((n) => !old.includes(n));
      added.forEach((n) => track("Område", "valgt", n));
      setAreas(old.concat(added));
      refreshPickTop();
    });
  }

  function viewArea(name) {
    if (!K) return `<div class="skel"></div>`;
    // Ukendt område (forkert/gammelt link): vis det tydeligt i stedet for at behandle det som en kommune uden data (fund 7).
    if (name !== STATSVEJE && !ALL_KOMMUNER.some((k) => k.toLowerCase() === name.toLowerCase())) {
      return `<h1>Området findes ikke</h1>
        <p class="lead">Vi kender ikke "${esc(name)}". Det kan være et forkert eller gammelt link.</p>
        <a class="btn primary block" href="#/vaelg">Vælg en kommune</a>`;
    }
    const a = areaInfo(name);
    const mine = myAreas().includes(name);
    const toggle = mine ? `<a class="btn" href="#/vaelg">Rediger mine områder</a>` : `<button class="btn" id="toggleArea">Tilføj til mine områder</button>`;
    const title = name === STATSVEJE ? "Statsveje" : name + " Kommune";
    const glatTxt = (f) => !f || f.status === "ukendt" ? "Ingen oplysninger om glatføre" : (f.status === "glat" ? "⚠ " : "") + f.tekst + (klasser(f) ? " · " + klasser(f) : "");
    const statsvejDd = (pos) => { const sv = stateRoadNear(pos); return sv && sv.status === "glat" ? `<dt>Statsveje i nærheden</dt><dd>${esc(glatTxt(sv))}${sv.tidspunkt ? `<br><small>Meldt ${esc(when(sv.tidspunkt))}</small>` : ""}</dd>` : ""; };
    if (a.status === "nodata") {
      const fo = a.foere;
      if (fo) {
        const g = foere(a);
        return `<h1>${esc(title)}</h1>
          <div class="big ${g ? "st-glat" : "st-nodata"}"><span class="sq"></span><div>
            <div class="status">${g ? "⚠ " + esc(g.tekst) : foereAeldre(a) ? esc(foereAeldre(a).tekst) + " · meldt " + esc(dag(foereAeldre(a).tidspunkt)) : (fo.veje && fo.veje.status && fo.veje.status !== "ukendt" ? "Ingen glatføre meldt lige nu" : "Ingen oplysninger om glatføre")}</div>
            <div class="when">Kommunen melder glatføre, men deler ikke sine saltninger.</div></div></div>
          <dl class="facts quick">
            <dt>Glatføre, veje</dt><dd>${foereAeldre(a) ? aeldreDd(foereAeldre(a)) : esc(glatTxt(fo.veje))}</dd>
            <dt>Glatføre, stier</dt><dd>${foereAeldre(a, "cykelstier") ? aeldreDd(foereAeldre(a, "cykelstier")) : esc(glatTxt(fo.cykelstier))}</dd>
            ${statsvejDd(fo.pos)}
            <dt>Saltning</dt><dd>Kommunen deler ikke saltninger. Statsvejene er dækket.</dd>
          </dl>
          <div class="row">${toggle}${DESK ? "" : `<a class="btn" href="#/kort/${slug(name)}">Se på kortet</a>`}<a class="btn" href="#/omraade/${slug(STATSVEJE)}">Se statsveje</a></div>
          <details class="more"><summary>Detaljer</summary>${svcSection(name)}</details>`;
      }
      return `<h1>${esc(title)}</h1>
        <div class="big st-nodata"><span class="sq"></span><div><div class="status">${esc(LABEL.nodata)}</div>
        <p class="small">Kommunen deler hverken saltninger eller glatføre digitalt. Statsvejene (motorveje og større landeveje) er dækket i hele landet.</p></div></div>
        <div class="row"><a class="btn" href="#/omraade/${slug(STATSVEJE)}">Se statsveje</a>${toggle}</div>`;
    }
    const d = a.data;
    const total = d.ruter || 0;
    const dist = ORDER.filter((s) => d.fordeling && d.fordeling[s]).map((s) => {
      const n = d.fordeling[s], pct = total ? Math.round((n / total) * 100) : 0;
      return `<div class="r st-${s}"><span>${esc(LABEL[s])}</span><span>${n} af ${total}</span><div class="track"><div class="fill" style="width:${pct}%"></div></div></div>`;
    }).join("");
    const stale = a.status === "ukendt" && !a.msg;
    // Slank side: svaret + 3 linjer. Resten ligger under "Detaljer", som man kan folde ud.
    const fo = d.foere || null;
    let maalt = "";
    if (fo && fo.pos) {
      const n = nearStations(fo.pos[0], fo.pos[1], 1)[0];
      if (n) maalt = `${esc(ST_LABEL[n.st])} på nærmeste station${n.s.salt_g_m2 != null && n.st !== "ukendt" ? " · " + String(n.s.salt_g_m2.toFixed(1)).replace(".", ",") + " g/m²" + (n.st === "intet_salt_maalt" ? " (under grænsen på 0,5)" : "") : ""}${n.s.vejtemperatur_c != null ? " · vejtemperatur " + n.s.vejtemperatur_c.toFixed(1).replace(".", ",") + " °C" : ""}`;
    }
    const row = (lbl, f) => f.aeldre && f.status !== "glat" && !dataIsStale() ? `<dt>${lbl}</dt><dd>${aeldreDd(f.aeldre)}</dd>` : `<dt>${lbl}</dt><dd>${f.status === "glat" ? "⚠ " : ""}${esc(f.status === "ukendt" ? "Ingen oplysninger om glatføre" : f.tekst)}${klasser(f) ? ` (${esc(klasser(f))})` : ""}${f.tidspunkt ? `<br><small>Meldt ${esc(when(f.tidspunkt))}</small>` : ""}</dd>`;
    // 25. dec. (Thomas bad om tjek for konsistens): kortets bundkort skifter farve/overskrift til den isblå glatføre-advarsel,
    // når kommunen aktuelt melder glat – men denne side beholdt altid saltstatussens farve (fx grøn), selv med en aktiv
    // glatføre-advarsel inde i boksen. Samme regel som på kortet (mapStatusHTML): melder kommunen glat, er DET overskriften
    // og farven – saltningen flyttes ned som undertekst.
    const eff = foere(a);
    const topSub = eff ? [klasser(eff) && "På " + klasser(eff), eff.tidspunkt && "Meldt " + when(eff.tidspunkt), shortStatus(a) + (shortSub(a) && a.status !== "ikke_for_nylig" ? " · " + shortSub(a).toLowerCase() : "")].filter(Boolean).join(" · ") : shortSub(a);
    return `<h1>${esc(title)}</h1>
      <div class="big ${eff ? "st-glat" : "st-" + a.status}"><span class="sq"></span><div>
        <div class="status">${eff ? "⚠ " + esc(eff.tekst) : esc(shortStatus(a))}</div>${eff ? "" : foereLine(a)}
        ${topSub ? `<div class="when">${esc(topSub)}</div>` : ""}
      </div></div>
      ${a.msg ? `<div class="notice bad">${esc(a.note)}</div>` : ""}
      ${stale ? `<div class="notice bad">Data er ikke opdateret i over ${FEED_STALE_H} timer, så vi kan ikke sige noget sikkert lige nu.</div>` : ""}
      <dl class="facts quick">
        <dt>Saltning</dt><dd>${esc(shortStatus(a))}${shortSub(a) && a.status !== "ikke_for_nylig" ? " · " + esc(shortSub(a).toLowerCase()) : ""}</dd>
        <dt>Glatføre</dt><dd>${esc(fo ? glatTxt(fo.veje) : "Ingen oplysninger om glatføre")}</dd>
        ${name !== STATSVEJE && fo ? statsvejDd(fo.pos) : ""}
        ${maalt ? `<dt>Målt salt</dt><dd>${maalt}</dd>` : ""}
      </dl>
      <div class="row">${toggle}${DESK ? "" : `<a class="btn" href="#/kort/${slug(name)}">Se på kortet</a>`}</div>
      <a class="btn pro-btn" href="#/pro/${slug(name)}" data-pro="${esc(name)}">🔔 ${esc(alertLabel(name))} <span class="pro-tag">Gratis</span></a>
      <details class="more">
        <summary>Detaljer</summary>
        ${svcSection(name)}
        ${d.advarsel && !/14 dage/.test(d.advarsel) ? `<div class="notice">${esc(d.advarsel)}</div>` : ""}
        ${d.vejklasse ? `<h2>Seneste saltning pr. vejklasse</h2><dl class="facts">${Object.entries((fo && fo.veje && fo.veje.saltet_klasser) || {}).concat(Object.entries((fo && fo.cykelstier && fo.cykelstier.saltet_klasser) || {})).map(([k, v]) => `<dt>${esc((KLASSE[k] || k).replace(/^./, (c) => c.toUpperCase()))}</dt><dd>${esc(when(v))}</dd>`).join("")}</dl>
        <p class="small">Kommunen sender saltninger pr. vejklasse, ikke pr. rute. Derfor vises de ikke som streger på kortet. Oplysninger om stier gælder kommunen som helhed – ikke din egen sti.</p>` : `<h2>Ruter i ${name === STATSVEJE ? "statsvejnettet" : "kommunen"}</h2>
        <div class="dist">${dist}</div>`}
        <dl class="facts">
          ${daysWithout(a) != null ? `<dt>Dage uden saltning</dt><dd>${daysWithout(a)}</dd>` : ""}
          ${d.vejklasse ? "" : `<dt>Ruter</dt><dd>${total}</dd>`}
          ${fo ? row("Føre, veje", fo.veje) + row("Føre, stier", fo.cykelstier) : ""}
          <dt>Kilde</dt><dd><a href="https://www.vd.dk" target="_blank" rel="noopener">Vejdirektoratet</a> (www.vd.dk)</dd>
          <dt>App opdateret</dt><dd>${esc(when(K.genereret))}</dd>
          <dt>Data fra Vejdirektoratet</dt><dd>${esc(when(K.data_sidst_opdateret))}</dd>
        </dl>
        <p class="small">"Saltes nu" vises højst 48 timer efter seneste saltning, ligesom på Vejdirektoratets Trafikkort.</p>
      </details>
      <p class="small">Vejledende – tjek altid selv vejen.</p>
      ${adSlot("omraade", name)}`;
  }
  // Serviceniveau: hvordan kommunen salter og rydder hver vejklasse (860 + 1003, hentes ugentligt)
  let SVC = null, SVC_LOADING = false;
  const SVC_KL = { vej1: "Hovedveje", vej2: "Større veje", vej3: "Villaveje", vej4: "Mindre veje", vej5: "Øvrige veje",
    sti1: "Vigtigste cykelstier", sti2: "Større cykelstier", sti3: "Lokale cykelstier", sti4: "Mindre stier" };
  function loadSvc(name) {
    if (SVC || SVC_LOADING) return;
    SVC_LOADING = true;
    fetch(DATA + "ruter/serviceniveau.json").then((r) => r.ok ? r.json() : {}).catch(() => ({})).then((j) => {
      SVC = j || {}; SVC_LOADING = false;
      const r = route(); if (r.name === "omraade" && r.arg === name) { const el = $("#svc"); if (el) el.outerHTML = svcSection(name); }
    });
  }
  function svcSection(name) {
    if (!SVC) { loadSvc(name); return `<div id="svc"></div>`; }
    const key = Object.keys(SVC).find((k) => (name === STATSVEJE ? k === STATSVEJE : norm(k) === name));
    const m = key && SVC[key];
    if (!m || (!Object.keys(m.klasser || {}).length && !m.link)) return `<div id="svc"></div>`;
    const first = (t) => { const mm = /[.!?]\s+(?=[A-ZÆØÅ])/g; let x, cut = -1; while ((x = mm.exec(t))) { if (x.index >= 30) { cut = x.index; break; } } return cut > 0 && cut < 240 ? t.slice(0, cut + 1) : t.length > 240 ? t.slice(0, 240) + " …" : t; };
    const rows = Object.keys(m.klasser).sort((x, y) => { const o = Object.keys(SVC_KL); return (o.indexOf(x) + 1 || 99) - (o.indexOf(y) + 1 || 99); }).map((k) => `<dt>${esc(SVC_KL[k] || k)}</dt><dd>${esc(first(m.klasser[k]))}</dd>`).join("");
    const link = /^https?:\/\//.test(m.link || "") ? `<p class="small"><a href="${esc(m.link)}" target="_blank" rel="noopener">Læs ${name === STATSVEJE ? "Vejdirektoratets" : "kommunens"} regler for vintertjenesten</a></p>` : "";
    return `<div id="svc"><h2>Sådan salter og rydder ${name === STATSVEJE ? "Vejdirektoratet" : "kommunen"}</h2>${rows ? `<dl class="facts">${rows}</dl>` : ""}${link}</div>`;
  }
  function bindArea(name) {
    const b = $("#toggleArea");
    if (!b) return;
    b.addEventListener("click", () => {
      const a = myAreas();
      setAreas(a.includes(name) ? a.filter((n) => n !== name) : a.concat([name]));
      render();
    });
  }

  function stationState(s) {
    if (!s.maalt || (Date.now() - new Date(s.maalt)) / 6e4 > STATION_STALE_MIN) return "ukendt";
    return s.status;
  }

  // Pc (bred skærm): kortet ligger fast til højre, og sidepanelet til venstre viser forside, kommuner osv.
  const DESK_MQ = window.matchMedia ? matchMedia("(min-width: 1100px)") : null;
  const DESK = !!(DESK_MQ && DESK_MQ.matches);
  if (DESK_MQ && DESK_MQ.addEventListener) DESK_MQ.addEventListener("change", () => location.reload());
  function mapNote(txt) { const n = $(DESK ? "#droadnote" : "#mnote"); if (n) n.textContent = txt; }

  // Messengers/Instagrams indbyggede browser (åbnet fra et link i FB-grupper) kan ikke altid finde
  // placering ordentligt, og "Find mig" kan virke som om den "låser" (admin-feedback 16. dec. 2026).
  // Vis en kort banner, der opfordrer til at åbne i Safari/Chrome i stedet. Kun én gang pr. session.
  function inAppBrowser() {
    const ua = navigator.userAgent || "";
    if (/FBAN|FBAV|FB_IAB|Instagram|Messenger/i.test(ua)) return true;
    if (/; wv\)/.test(ua)) return true;   // generisk Android "WebView"-markør
    return false;
  }
  function showInAppBanner() {
    if (!inAppBrowser() || sessionStorage.getItem("fs.iabSeen")) return;
    try { sessionStorage.setItem("fs.iabSeen", "1"); } catch (e) {}
    const b = document.createElement("div");
    b.className = "iab-banner";
    b.innerHTML = `<span>👉 Push-beskeder virker ikke her. Tryk på <b>⋯</b> eller <b>⋮</b> øverst og vælg "Åbn i browser" for den fulde oplevelse (Safari/Chrome).</span><button type="button" aria-label="Luk">✕</button>`;
    b.querySelector("button").addEventListener("click", () => b.remove());
    document.body.prepend(b);
  }
  // Mange lægger appen på hjemmeskærmen, men glemmer det sidste skridt: at slå push/mail-besked til (Thomas,
  // 28. dec. 2026, "STORT ønske før soft lancering" – gør det nemmere at slå push til). Vis ÉN gang, første
  // gang appen åbnes som installeret hjemmeskærms-app, en kort opfordring til at få besked med det samme –
  // kun hvis der ikke allerede er sat push/mail/varsel op.
  function showStandaloneNudge() {
    if (!isStandalone() || !alertOff() || store("fs.snudgeSeen")) return;
    try { store("fs.snudgeSeen", true); } catch (e) {}
    const b = document.createElement("div");
    b.className = "snudge-banner";
    b.innerHTML = `<span>🎉 FindSalt.dk er nu på din hjemmeskærm! <a href="#/pro" data-pro="hjemmeskaerm-nudge">Slå besked til</a> nu, så du ikke selv skal huske at tjekke.</span><button type="button" aria-label="Luk">✕</button>`;
    b.querySelector("button").addEventListener("click", () => { b.remove(); track("Push", "hjemmeskaerm-nudge", "lukket"); });
    b.querySelector("a").addEventListener("click", () => { b.remove(); track("Push", "hjemmeskaerm-nudge", "klik"); });
    document.body.prepend(b);
    track("Push", "hjemmeskaerm-nudge", "vist");
  }
  // ---------- Push-nudge: skub til at slå besked til, gentaget ved reelle "værdi-øjeblikke" ----------
  // Thomas, 28. dec. 2026: "jo flere brugere på push jo gladere brugere" – hellere lidt for meget end lidt for
  // lidt. Tre lag: 1) en blid snackbar, hver gang der faktisk ER noget at få besked om (saltes nu/glatføre),
  // højst 1x/dag; 2) en kraftigere "sidste indtryk"-modal, hvis snackbar'en er vist 4+ gange uden at virke;
  // 3) et tidsbaseret sikkerhedsnet for en mild vinter uden værdi-øjeblikke. "Nej tak" er permanent og respekteres altid.
  function isValueMoment() {
    const name = focusName(); if (!name) return false;
    const a = areaInfo(name); if (!a) return false;
    if (a.status === "salter_nu") return true;
    const glat = mcOnly() ? null : foere(a);
    const cykelOnly = userTypes().length === 1 && userTypes()[0] === "cykel";
    const glatSti = cykelOnly ? foere(a, "cykelstier") : null;
    return !!(glatSti || glat);
  }
  function pushNudgeOptOut(id) {
    const st = store("fs.pushNudge") || { n: 0, last: "", modal: false };
    st.out = true; store("fs.pushNudge", st);
    const el = $("#" + id); if (el) el.remove();
    track("Push", "nudge", "nej-tak");
  }
  function renderPushSnackbar() {
    const b = document.createElement("div");
    b.id = "pushNudge"; b.className = "pnudge-snack";
    b.innerHTML = `<div class="pnudge-row"><span class="pnudge-ico">🧂</span><div class="pnudge-txt"><b>Du ser det lige nu</b> — der er noget at vide om vejen.<br><span>Vil du have besked automatisk, næste gang det sker?</span></div><button type="button" class="pnudge-x" aria-label="Luk">✕</button></div>
      <div class="pnudge-acts"><a class="btn primary" href="#/pro" data-pro="push-nudge-snack">🔔 Ja tak, slå besked til</a><button type="button" class="pnudge-no">Nej, spørg ikke igen</button></div>`;
    document.body.appendChild(b);
    b.querySelector(".pnudge-x").addEventListener("click", () => { b.remove(); track("Push", "nudge-snackbar", "lukket"); });
    b.querySelector(".pnudge-no").addEventListener("click", () => pushNudgeOptOut("pushNudge"));
    b.querySelector("a").addEventListener("click", () => b.remove());
  }
  function renderPushModal() {
    const b = document.createElement("div");
    b.id = "pushNudge"; b.className = "ut-back";
    b.innerHTML = `<div class="ut-sheet" role="dialog" aria-modal="true" tabindex="-1">
      <div class="ut-brand">${lockup("md")}</div>
      <h2>🧂 Du går glip af det her</h2>
      <p>Du har set flere "saltes nu"/glatføre-meldinger, uden at få besked automatisk. Det tager 10 sekunder at slå til.</p>
      <div style="display:flex;flex-direction:column;gap:10px;margin-top:6px">
        <a class="btn primary" href="#/pro" data-pro="push-nudge-modal">🔔 Slå besked til nu</a>
        <button type="button" class="ut-skip">Nej tak</button>
      </div></div>`;
    document.body.appendChild(b);
    b.querySelector(".ut-skip").addEventListener("click", () => pushNudgeOptOut("pushNudge"));
    b.querySelector("a").addEventListener("click", () => b.remove());
    setTimeout(() => { b.querySelector(".ut-sheet").focus(); }, 50);
  }
  function maybeNudgePush(reason) {
    if (DESK || !alertOff()) return;
    const st = store("fs.pushNudge") || { n: 0, last: "", modal: false };
    if (st.out) return;
    if (document.querySelector(".ut-back, #pushNudge, #fbAsk")) return;
    const today = new Date().toISOString().slice(0, 10);
    if (st.last === today) return;
    if (reason === "safety" && st.n > 0) return;   // allerede fået mindst ét værdi-øjeblik – ingen grund til generisk påmindelse
    const useModal = st.n >= 4 && !st.modal;
    st.n += 1; st.last = today; if (useModal) st.modal = true;
    store("fs.pushNudge", st);
    if (useModal) renderPushModal(); else renderPushSnackbar();
    track("Push", "nudge-vist", (useModal ? "modal" : "snackbar") + "-" + reason);
  }
  // Mild vinter uden saltning/glatføre = aldrig et værdi-øjeblik. Sikkerhedsnet: har man besøgt 3+ gange over
  // mindst 5 dage uden push/mail og uden at have set et værdi-øjeblik, så spørg alligevel én gang generelt.
  function maybeSafetyNudge() {
    try {
      const v = JSON.parse(localStorage.getItem("fs.visits") || "{}");
      if (!v.first || !v.n || v.n < 3) return;
      if ((Date.now() - v.first) / 86400e3 < 5) return;
      maybeNudgePush("safety");
    } catch (e) { /* privat tilstand */ }
  }
  // Baggrundskort: OpenFreeMap (gratis, kommerciel brug ok, ingen nøgle) via MapLibre.
  // Reserve: OpenStreetMaps egne fliser, hvis MapLibre/WebGL ikke virker på telefonen. Skift kilde her ét sted.
  const BASEMAP_STYLE = "https://tiles.openfreemap.org/styles/positron";
  // Kortet tegnes i to lag: baggrund (under vejene) og bynavne (over vejene, så navnene altid kan læses).
  function addBaseLayers(m) {
    const osm = () => L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "&copy; OpenStreetMap" }).addTo(m);
    let ok = false;
    try { const c = document.createElement("canvas"); ok = !!(c.getContext("webgl2") || c.getContext("webgl")) && !!L.maplibreGL && !!window.maplibregl; } catch (e) {}
    if (!ok) { osm(); return; }
    fetch(BASEMAP_STYLE).then((r) => r.json()).then((st) => {
      if (m !== map) return;   // kortet er lavet om imens
      const base = Object.assign({}, st, { layers: st.layers.filter((l) => l.type !== "symbol") });
      // Landenavne på dansk ("Danmark", ikke "Denmark"): dansk navn fra kortdata, ellers en lille oversættelsesliste, ellers som før
      const daCountry = ["coalesce", ["get", "name:da"], ["match", ["to-string", ["get", "name_en"]], "Denmark", "Danmark", "Germany", "Tyskland", "Sweden", "Sverige", "Norway", "Norge",
        "Poland", "Polen", "Netherlands", "Holland", "United Kingdom", "Storbritannien", "Finland", "Finland", "Iceland", "Island", "Belgium", "Belgien", "France", "Frankrig",
        ["coalesce", ["get", "name_en"], ["get", "name"]]]];
      const labels = Object.assign({}, st, { layers: st.layers.filter((l) => l.type === "symbol").map((l) => /^label_country/.test(l.id || "") && l.layout
        ? Object.assign({}, l, { layout: Object.assign({}, l.layout, { "text-field": daCountry }) }) : l) });
      L.maplibreGL({ style: base, attributionControl: { customAttribution: '© <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' } }).addTo(m);
      L.maplibreGL({ style: labels, pane: "labels", attributionControl: false }).addTo(m);
    }).catch(() => { if (m === map) osm(); });
  }
  function initMap(el) {
    if (map) { map.remove(); map = null; meMarker = null; }
    // Fund 24 (crashtest 13. dec.): ingen nedre zoom-grænse betød man kunne zoome helt ud til hele Europa,
    // hvor Danmark bliver en klump af overlappende prikker/snefnug. minZoom 6 er lige under den zoom (7),
    // appen selv bruger til "vis hele Danmark" (se flyTo nedenfor), så brugeren aldrig kommer længere ud end det.
    map = L.map(el, { zoomControl: DESK, attributionControl: true, minZoom: 6 }).setView([56.1, 10.4], 7);
    map.attributionControl.setPrefix(false);   // ingen "Leaflet"-link – kun de påkrævede kilder
    if (DESK) map.zoomControl.setPosition("topright");
    // Mobil: statuskortet (#mstatus) ligger ovenpå kortet øverst og kan ellers skjule en nyåbnet boks (fund 5). Zoom/pan automatisk, så boksen altid åbner under det.
    if (!DESK && L.Popup) L.Popup.mergeOptions({ autoPanPaddingTopLeft: L.point(16, 190), autoPanPaddingBottomRight: L.point(16, 120) });
    const lp = map.createPane("labels"); lp.style.zIndex = 380; lp.style.pointerEvents = "none";   // bynavne over vejene
    addBaseLayers(map);
    map.createPane("roads").style.zIndex = 350;   // vejene under målestationerne
    roadCanvas = null;
    roadLayer = L.layerGroup(); if (layerOn("lyrRoads")) roadLayer.addTo(map);
    map.on("moveend", () => drawRoads());
    let wasSmall = map.getZoom() < ROAD_MIN_ZOOM;
    map.on("zoomend", () => { const sm = map.getZoom() < ROAD_MIN_ZOOM; if (sm !== wasSmall) { wasSmall = sm; drawStations(); } });
    let iceWide = map.getZoom() >= 10;
    map.on("zoomend", () => { const w = map.getZoom() >= 10; if (w !== iceWide) { iceWide = w; drawIce(); } });
    if (!DESK) map.on("zoomend", updateStatusMini);
    drawStations();
    drawRoads();
    const last = store("fs.pos");
    if (last && last.lat) map.setView([last.lat, last.lon], 12);
    mapAutoLocate();
  }
  // Browserens/telefonens spørgsmål om placering må ikke komme som det første, før man ved hvorfor.
  // Pc: spørg først, når brugeren selv trykker. Telefon: spørg først efter valget af brugertype. Er der allerede givet lov, finder vi stille og roligt.
  async function mapAutoLocate() {
    if (!navigator.geolocation) { locate(true); return; }
    let state;
    try { state = (await navigator.permissions.query({ name: "geolocation" })).state; } catch (e) { state = store("fs.pos") ? "granted" : "prompt"; }
    if (state === "granted") { locate(true); return; }
    if (DESK) return;
    if (state === "denied" || !(store("fs.type") || store("fs.typeAsked"))) { noPos(); return; }   // telefon: vent med at spørge, til brugertypen er valgt
    // Browseren siger ikke klart "granted" (fx iPhone med "Spørg hver gang" slået til under Indstillinger):
    // spørg så kun automatisk denne ene gang nogensinde, ellers popper telefonens tilladelsesboks op ved hvert
    // besøg (Thomas, 21. dec. – "den spørger ofte"). Herefter må brugeren selv trykke "Find mig".
    if (store("fs.autoLocTried")) { noPos(); return; }
    store("fs.autoLocTried", true);
    locate(true);
  }
  // ---------- mobil/app: kortet først ----------
  // Forsiden er et kort i fuld skærm: statuskort øverst for der, hvor man er (kun kommunen), og "Mine områder" i et ark nederst.
  let FOCUS = null, LOCATING = false;   // FOCUS = { name, manual } – et område brugeren har trykket på
  const isMapRoute = (r) => !DESK && (r.name === "home" || r.name === "kort");
  function clock(iso) { return iso ? fmtTime.format(new Date(iso)) : ""; }
  function focusName() {
    // Er det valgte område fjernet fra "Mine områder", slipper vi det – og viser placeringen eller det første område i stedet.
    const r0 = route();
    if (FOCUS && !myAreas().includes(FOCUS.name) && !(HERE && HERE.kommune === FOCUS.name) && !(r0.name === "kort" && r0.arg === FOCUS.name)) {
      FOCUS = null;
      if (!(HERE && HERE.kommune) && !LOCATING) {
        const a = myAreas().filter((n) => n !== STATSVEJE)[0] || myAreas()[0];
        if (a) { FOCUS = { name: a, manual: false }; flyToArea(a); }
      }
    }
    if (FOCUS && FOCUS.manual) return FOCUS.name;
    if (HERE && HERE.kommune) return HERE.kommune;
    return FOCUS ? FOCUS.name : null;
  }
  async function flyToArea(name) {
    if (!map) return;
    if (name === STATSVEJE) { map.flyTo([56.1, 10.4], 7, { duration: 0.6 }); return; }
    const c = store("fs.kpos") || {};
    // Først vores eget kommunepunkt (fra føre-data), så gemt punkt, til sidst den faste liste (KCENTER)
    const own = K && Object.values(K.kommuner).find((m) => norm(m.kommune) === name && m.foere && m.foere.pos);
    const fa = !own && areaInfo(name);
    const kc = KCENTER[name];
    let ll = own ? own.foere.pos : (fa && fa.foere && fa.foere.pos) || c[name] || (kc && [kc[0], kc[1]]);
    // Hele kommunen i billedet: tidligere gemt omrids bruges stadig; ellers fast zoom fra listen (10–12)
    const bx = store("fs.kbox2") || {};
    const box = bx[name];
    if (!box) { if (ll && map && (!FOCUS || FOCUS.name === name)) map.flyTo(ll, kc ? kc[2] : 11, { duration: 0.6 }); return; }
    if (ll && map) map.flyTo(ll, 11, { duration: 0.6 });
    if (box && map && (!FOCUS || FOCUS.name === name)) {
      // Zoom så kommunen fylder billedet – men aldrig længere ud end zoom 10 (ellers ser man halve landsdele)
      // og aldrig tættere på end 12. Et urimeligt stort omrids (forkert opslag) ignoreres.
      // Omridset skal indeholde kommunens eget punkt – ellers har opslaget ramt noget forkert (fx en vej i en anden by)
      const inside = !ll || (ll[0] >= box[0][0] - 0.02 && ll[0] <= box[1][0] + 0.02 && ll[1] >= box[0][1] - 0.02 && ll[1] <= box[1][1] + 0.02);
      if (!inside) { delete bx[name]; store("fs.kbox2", bx); if (ll) map.flyTo(ll, 10, { duration: 0.6 }); return; }
      const big = km(box[0][0], box[0][1], box[1][0], box[1][1]) > 90;
      const mob = window.innerWidth < 900;
      const pad = mob ? [L.point(10, 230), L.point(10, 230)] : [L.point(30, 30), L.point(30, 30)];
      const z = big ? 10 : Math.max(10, Math.min(12, map.getBoundsZoom(box, false, pad[0].add(pad[1]))));
      const c = big && ll ? L.latLng(ll) : L.latLngBounds(box).getCenter();
      map.flyTo(c, z, { duration: 0.6 });
    }
  }
  async function hereFrom(lat, lon) {
    let k = null; try { k = await kommuneAt(lat, lon); } catch (e) { /* offline */ }
    HERE = { lat, lon, kommune: k }; store("fs.loc", true);
    if (FOCUS && !FOCUS.manual) FOCUS = null;
    renderMapUI();
  }
  function noPos() {
    LOCATING = false;
    if (!(HERE && HERE.kommune) && !FOCUS) {
      const a = myAreas().filter((n) => n !== STATSVEJE)[0] || myAreas()[0];
      if (a) { FOCUS = { name: a, manual: false }; flyToArea(a); }
    }
    renderMapUI();
  }
  // "Få besked"-knap lige under statuskortet – kun hvis man ikke allerede har varsler
  const alertOff = () => !store("fs.push") && !vtok() && !store("fs.varsel");
  // 25. dec.: droppet kommunenavnet i selve knapteksten – det står allerede øverst på kortet ("m-top") – så
  // knappen fylder mindre og kan stå side om side med "Til min placering" i stedet for at stable kortet højt (Thomas, 25. dec.).
  const alertBtn = (name) => alertOff() ? `<a class="m-alert" href="#/pro/${slug(name)}" data-pro="statuskort">🔔 Få besked</a>` : "";
  function mapStatusHTML() {
    if (!K) return loadError ? `<div class="m-big"><b>Vi kunne ikke hente saltdata</b></div><div class="m-sub">Prøv igen om lidt.</div>`
      : `<div class="m-top">Henter saltdata …</div><div class="skel"></div>`;
    const stale = dataIsStale();
    // Rækkefølge/stil efter Thomas' illustration (15. dec. kl. 16.01, KLAR): logo+navn i venstre side, "Opdateret"-blokken
    // højrestillet i 3 linjer i højre side – samme opbygning som headeren på "Mine områder"/"Min side"/"Om data" (fr-label/fr-val/small).
    const times = `<div class="m-times m-lock">${lockup("md")}<span class="m-fresh" id="mFresh" role="button" tabindex="0">${stale ? "<b>Data ikke opdateret</b>" : '<b class="fr-label">Opdateret: </b><span class="fr-val">FindSalt ' + esc(clock(K.genereret)) + '</span><span class="sep"> · </span><small>Vejdirektoratet ' + esc(clock(K.data_sidst_opdateret)) + "</small>"}</span></div>`;
    const name = focusName();
    if (!name) {
      if (LOCATING) return `<div class="m-top">📍 Finder din placering …</div><div class="skel"></div>`;
      const outside = HERE && !HERE.kommune;
      // 26. dec.: "Vælg områder" her var en dublet af "Mine områder"-arkets egen knap lige nedenunder – to knapper
      // for samme handling på selve førsteskærmen, med hver sin ordlyd. Fjerner dublet-knappen herfra, og nævner nu
      // i stedet push/mail, som ellers ikke blev nævnt noget sted på forsiden (Thomas, 26. dec.).
      return `<div class="m-big"><b>Tjek vejen, før du kører</b></div>
        <div class="m-sub">${outside ? "Vi kunne ikke finde en dansk kommune for din placering. Vælg dine områder herunder." : "Saltning og glatføre der, hvor du er. Vælg dine områder herunder, og få automatisk besked på push eller mail."}</div>
        ${outside ? "" : `<div class="m-acts"><button class="btn primary" data-act="loc">Brug min placering</button></div>`}${times}`;
    }
    const a = areaInfo(name);
    const here = HERE && HERE.kommune === name && !(FOCUS && FOCUS.manual);
    const label = name === STATSVEJE ? "Statsveje (motorveje m.m.)" : name;
    const glat = mcOnly() ? null : foere(a);
    // Rene cyklister: vis kommunens glatføre-melding for cykelstier specifikt, men kun hvor vi faktisk har den
    // (beslutning 13. dec.: vi reklamerer ikke med cykelstidata, vi ikke har – appen viser det kun, hvor det findes).
    const cykelOnly = userTypes().length === 1 && userTypes()[0] === "cykel";
    const glatSti = cykelOnly ? foere(a, "cykelstier") : null;
    const eff = glatSti || glat;
    // Farver beskriver vejen, teksten svarer på spørgsmålet: melder kommunen glat, er det overskriften – saltningen står under.
    // Deler kommunen kun glatføre (ikke saltning), svarer vi på glatføre-spørgsmålet – undtagen for rene motorcyklister.
    const onlyFoere = !eff && a.status === "nodata" && a.foere && !mcOnly();
    // 25. dec.: de to knapper stod stablet ovenpå hinanden og fyldte meget af skærmen, så der var lidt plads tilbage
    // til selve kortet. Pakket i den eksisterende "m-acts"-række (samme klasse som "Vælg områder"-knapperne), så de
    // står side om side, når der er plads (Thomas, 25. dec.).
    const back = FOCUS && FOCUS.manual && navigator.geolocation ? `<button class="m-back" data-act="me">← Til min placering</button>` : "";
    const acts = (alertBtn(name) || back) ? `<div class="m-acts">${alertBtn(name)}${back}</div>` : "";
    if (onlyFoere) {
      // Saltdata (eller mangel på samme) skal altid stå øverst som overskrift, glatføre som linje/badge nedenunder –
      // samme rækkefølge som på de øvrige kommunekort. Før stod glatføre-teksten øverst her, hvilket gjorde
      // "ingen saltdata"-kommuner (fx Favrskov) til at fremstå som om siden kun handlede om glatføre (Thomas, 25. dec.).
      const sub2 = stationHint(a);
      return `<a class="m-card" href="#/omraade/${slug(name)}">
      <div class="m-top">${here ? "📍 Her er du · " : ""}${esc(label)}<span class="chev" aria-hidden="true">›</span></div>
      <div class="m-big st-nodata"><i></i><span class="m-nm">${esc(name)}</span><b>${esc(shortStatus(a))}</b></div>
      ${foereLine(a, "foere m-foere")}${foereNote(a)}
      ${sub2 ? `<div class="m-sub">${esc(sub2)}</div>` : ""}${times}</a>${acts}`;
    }
    const head = eff ? `<div class="m-big st-glat"><i></i><span class="m-nm">${esc(name === STATSVEJE ? "Statsveje" : name)}</span><b>⚠ ${glatSti ? "Cykelstier: " : ""}${esc(eff.tekst)}</b></div>`
      : `<div class="m-big st-${a.status}"><i></i><span class="m-nm">${esc(name === STATSVEJE ? "Statsveje" : name)}</span><b>${esc(shortStatus(a))}</b></div>`;
    const sub = eff ? [klasser(eff) && "På " + klasser(eff), eff.tidspunkt && "Meldt " + when(eff.tidspunkt), shortStatus(a) + (shortSub(a) && a.status !== "ikke_for_nylig" ? " · " + shortSub(a).toLowerCase() : "")].filter(Boolean).join(" · ") : shortSub(a);
    return `<a class="m-card" href="#/omraade/${slug(name)}">
      <div class="m-top">${here ? "📍 Her er du · " : ""}${esc(label)}<span class="chev" aria-hidden="true">›</span></div>
      ${head}
      ${eff ? "" : foereLine(a, "foere m-foere") + foereNote(a)}
      ${sub ? `<div class="m-sub">${esc(sub)}</div>` : ""}${times}</a>${acts}`;
  }
  function mapSheetHTML() {
    const areas = myAreas();
    let out = `<div class="m-handle" data-act="sheet" aria-hidden="true"></div>
      <div class="m-sh-head"><button class="m-sh-title" data-act="sheet" aria-expanded="${$("#msheet").classList.contains("open")}">Mine områder</button>${areas.length ? `<a href="#/vaelg">Rediger</a>` : ""}</div>`;
    // 26. dec.: nævner push/mail lige under knappen – det stod ellers slet ikke på forsiden, selvom det er appens
    // "sæt det op og glem det"-funktion (Thomas, 26. dec.).
    if (!areas.length) return out + `<a class="btn primary block" href="#/vaelg">Vælg de kommuner, du kører i</a>
      <p class="small" style="text-align:center;margin-top:8px">🔔 Få automatisk besked, når der saltes, eller der meldes glat føre.</p>`;
    const items = areas.map(areaInfo).filter(Boolean);
    out += `<div class="m-chips">${items.map((a) => `<button class="m-chip st-${a.status}${focusName() === a.name ? " on" : ""}" data-area="${esc(a.name)}"><i></i>${esc(a.name)}${foere(a) ? ' <b class="chip-ice" title="Glat føre">⚠</b>' : ""}</button>`).join("")}</div>`;
    return out + `<div class="m-full"><div class="cards">${items.map(card).join("")}</div>
      <div class="row"><a class="btn" href="#/vaelg">+ Tilføj område</a><a class="btn" href="#/omraader">Sæson, varsler og deling</a></div>
      <p class="m-slogan">Tjek vejen, før du kører</p>
      <p class="small" style="text-align:center"><a href="#/feedback">Giv feedback</a> · <a href="#/faq">Spørgsmål og svar</a> · <a href="#/om">Om data</a> · <a href="#/privatliv">Privatliv</a></p>
      <p class="small">FindSalt.dk drives af FindFactory · CVR 46911741 · <a href="mailto:thomas@findfactory.dk">thomas@findfactory.dk</a> · Data: <a href="https://www.vd.dk" target="_blank" rel="noopener">Vejdirektoratet</a></p></div>`;
  }
  function renderMapUI() {
    if (DESK || !isMapRoute(route())) return;
    const st = $("#mstatus"), sh = $("#msheet");
    if (st) st.innerHTML = mapStatusHTML();
    if (sh) sh.innerHTML = mapSheetHTML();
    updateStatusMini();
    applyStatusMin();
    if (isValueMoment()) maybeNudgePush("value");
  }
  // 28. dec. (Kristian/VD-bruger, høj prioritet før fuld lancering): statuskortet øverst kunne dække for meget af
  // kortet i brugerens eget område. Løsning: en knap, brugeren selv vælger at trykke på – IKKE minimeret som
  // standard (Thomas, 28. dec., eksplicit: "ikke som standard"). Holdt adskilt fra den automatiske "mini"
  // (zoom/plads, se fitsStatus/updateStatusMini ovenfor), så brugerens eget valg ikke bliver overskrevet af den.
  // Valget huskes på tværs af besøg (localStorage), så man ikke skal minimere igen, hver gang man åbner appen.
  let STATUS_MIN = store("fs.statusMin") === true;
  function applyStatusMin() {
    const st = $("#mstatus"), mb = $("#mStatusMin");
    if (!st || !mb) return;
    const hasCard = !!focusName();   // kun en "boks" at minimere, når der rent faktisk er et områdekort at vise
    mb.hidden = !hasCard;
    st.classList.toggle("user-min", hasCard && STATUS_MIN);
    mb.setAttribute("aria-expanded", String(!STATUS_MIN));
    mb.setAttribute("aria-label", STATUS_MIN ? "Vis boks" : "Minimer boks");
  }
  // 27. dec.: statuskortet øverst (#mstatus) brugte kun kortets zoomniveau til at skifte til sin smalle
  // "mini"-visning. På en telefon med stor skærm/skrifttype (fx Thomas' S26 Ultra) kan selve kortet blive
  // for højt af andre grunde (2+ områder, større skrifttype-indstilling på telefonen) uden at zoomniveauet
  // ændrer sig – og så var der intet, der reagerede, og den synlige kortstribe mellem statuskortet og
  // "Mine områder"-arket i bunden blev for smal. Mini-visningen findes allerede og fylder meget mindre –
  // den skal bare også slå til, når der reelt er for lidt plads, ikke kun ved indzoomning.
  function fitsStatus() {
    const st = $("#mstatus"), sh = $("#msheet");
    if (!st || !sh || DESK) return true;
    const wasMini = st.classList.contains("mini");
    if (wasMini) st.classList.remove("mini");   // mål i fuld størrelse, så vi kan skifte tilbage, når der igen er plads
    // Mål den faktiske afstand direkte mellem de to kort (ikke genudregnet fra window.innerHeight) – så
    // virker det uanset safe-area-indhak, bundlinjens højde osv., uden at vi selv skal kende til dem her.
    const avail = sh.getBoundingClientRect().top - st.getBoundingClientRect().bottom;
    if (wasMini) st.classList.add("mini");
    return avail >= 110;   // mindste synlige kortstribe, vi vil acceptere
  }
  function updateStatusMini() {
    if (DESK || !isMapRoute(route())) return;
    const st = $("#mstatus");
    if (!st) return;
    const zoomedIn = !!(map && map.getZoom() >= 13);
    st.classList.toggle("mini", zoomedIn || !fitsStatus());
  }
  if (typeof window !== "undefined") {
    window.addEventListener("resize", updateStatusMini);
    if (window.visualViewport) window.visualViewport.addEventListener("resize", updateStatusMini);
  }
  function ensureMobileMap() {
    if (typeof L === "undefined") { mapNote("Kortet kunne ikke indlæses."); return; }
    if (!map) initMap("dmap"); else setTimeout(() => map && map.invalidateSize(), 0);
  }
  function initMobile() {
    if (DESK) return;
    bindLayers();
    const sh = $("#msheet"), st = $("#mstatus");
    const setOpen = (on) => { sh.classList.toggle("open", on); const t = sh.querySelector(".m-sh-title"); if (t) t.setAttribute("aria-expanded", String(on)); if (!on) sh.scrollTop = 0; };
    $("#mLocate").addEventListener("click", () => { FOCUS = null; locate(); track("Kort", "find mig", "knap"); });
    const lg = $("#mLegBtn");
    if (lg) lg.addEventListener("click", () => { LEG_OPEN = !LEG_OPEN; renderLegend(); track("Kort", "forklaring", LEG_OPEN ? "vist" : "skjult"); });
    const mb = $("#mStatusMin");
    if (mb) mb.addEventListener("click", () => {
      STATUS_MIN = !STATUS_MIN;
      store("fs.statusMin", STATUS_MIN);
      applyStatusMin();
      track("Kort", "statusboks", STATUS_MIN ? "minimeret" : "vist");
    });
    // Hjælpeboblen på kortet vises kort, én gang pr. tekst, og forsvinder så af sig selv
    const nt = $("#mnote");
    if (nt && window.MutationObserver) {
      const seen = new Set(); let tm = null;
      new MutationObserver(() => {
        const txt = nt.textContent;
        clearTimeout(tm);
        if (!txt) { nt.classList.remove("gone"); return; }
        if (seen.has(txt)) { nt.classList.add("gone"); return; }
        seen.add(txt); nt.classList.remove("gone");
        tm = setTimeout(() => nt.classList.add("gone"), 6000);
      }).observe(nt, { childList: true, characterData: true, subtree: true });
    }
    $("#mZin").addEventListener("click", () => map && map.zoomIn());
    $("#mZout").addEventListener("click", () => map && map.zoomOut());
    sh.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-area]");
      if (chip) { FOCUS = { name: chip.dataset.area, manual: true }; flyToArea(FOCUS.name); setOpen(false); renderMapUI(); track("Kort", "område", FOCUS.name); return; }
      if (e.target.closest("[data-act=sheet]")) setOpen(!sh.classList.contains("open"));
    });
    let y0 = null;
    sh.addEventListener("touchstart", (e) => { y0 = e.touches[0].clientY; }, { passive: true });
    sh.addEventListener("touchend", (e) => {
      if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; y0 = null;
      if (dy < -30 && !sh.classList.contains("open")) setOpen(true);
      else if (dy > 30 && sh.classList.contains("open") && sh.scrollTop <= 0) setOpen(false);
    }, { passive: true });
    st.addEventListener("click", (e) => { if (e.target.closest("[data-act=loc],[data-act=me]")) { e.preventDefault(); FOCUS = null; renderMapUI(); locate(); track("Kort", "til min placering", "statuskort"); } });
    window.addEventListener("hashchange", () => { setOpen(false); if (map) map.closePopup(); });
  }
  // Lag på kortet: samme tre knapper på pc og mobil. Valget huskes på enheden.
  const LAYERS = ["lyrRoads", "lyrIce", "lyrSt"];
  function layerOn(id) { const b = $("#" + id); return !b || b.getAttribute("aria-pressed") !== "false"; }
  // POP 07.16: farvekoderne (vej- og stationsfarver) er svære at gennemskue uden forklaringen, hvis Glatføre (som ikke har farvekoder) er det eneste andet lag. Vis den så automatisk – kan stadig lukkes med "?".
  function needsColorLegend() { return (layerOn("lyrRoads") || layerOn("lyrSt")) && !layerOn("lyrIce"); }
  function autoShowLegend() {
    if (!needsColorLegend()) return;
    if (!LEG_OPEN) { LEG_OPEN = true; renderLegend(); }
    const lg = $(".dm-legend"), mn = $("#dmMin");
    if (lg && lg.classList.contains("min")) { lg.classList.remove("min"); if (mn) mn.setAttribute("aria-expanded", "true"); store("fs.legend", true); }
  }
  (function restoreLayers() { const s = store("fs.layers") || {}; LAYERS.forEach((id) => { const b = $("#" + id); if (b && s[id] === false) b.setAttribute("aria-pressed", "false"); }); })();
  let LEG_OPEN = false;   // mobil: forklaringen er skjult fra start
  function renderLegend() {
    const leg = $(".dm-legend"); if (leg) LAYERS.forEach((id) => leg.classList.toggle("off-" + id, !layerOn(id)));
    const m = $(".m-legend"); if (!m) return;
    let h = "";
    // 25. dec.: "t" var en forkortelse for "timer" uden forklaring – skriver det fuldt ud, der er plads i forklaringsboksen (Thomas, 25. dec.).
    if (layerOn("lyrRoads")) h += `<span class="g"><b>Saltet (veje)</b><span><i style="background:#b3141d"></i>nu</span><span><i style="background:#f07c12"></i>&lt; 12 timer</span><span><i style="background:#f2c230"></i>&lt; 48 timer</span><span><i style="background:#4f8a6b"></i>&gt; 48 timer</span><span><i style="background:#8a9098"></i>ingen tid</span></span>`;
    if (layerOn("lyrIce")) h += `<span class="g"><span><i class="ring"></i>Glatføre</span></span>`;
    if (layerOn("lyrSt")) h += `<span class="g"><b>Salt målt (stationer)</b><span><i class="dia on"></i>Salt målt</span><span><i class="dia off"></i>Intet salt målt</span><span><i class="dia no"></i>Måler ikke</span></span>`;
    m.innerHTML = h; m.hidden = !h || !LEG_OPEN;   // forklaringen ligger bag knappen "?" og vises kun, når man beder om den
    const lb = $("#mLegBtn"); if (lb) { lb.setAttribute("aria-expanded", String(!!LEG_OPEN)); lb.classList.toggle("on", !!LEG_OPEN); }
    // knapper og noter over forklaringen flytter sig efter dens højde (den kan fylde 1-2 linjer)
    // ResizeObserver måler igen, hver gang forklaringen faktisk skifter højde (fx når kortet først bliver synligt eller skriften er indlæst).
    const setH = () => document.documentElement.style.setProperty("--mleg", (m.hidden ? 0 : m.offsetHeight) + "px");
    requestAnimationFrame(setH);
    if (window.ResizeObserver && !m._ro) { m._ro = new ResizeObserver(setH); m._ro.observe(m); }
  }
  function bindLayers() {
    const get = { lyrRoads: () => roadLayer, lyrIce: () => iceLayer, lyrSt: () => mapLayer };
    LAYERS.forEach((id) => { const btn = $("#" + id); if (!btn) return; btn.addEventListener("click", () => {
      const on = btn.getAttribute("aria-pressed") !== "true";
      btn.setAttribute("aria-pressed", String(on));
      const s = store("fs.layers") || {}; s[id] = on; store("fs.layers", s);
      renderLegend();
      const layer = get[id](); if (layer && map) { if (on) layer.addTo(map); else layer.remove(); }
      iceOnlyZoom();
      autoShowLegend();
      track("Kort", "lag", id + (on ? " til" : " fra"));
    }); });
    renderLegend();
    const mn = $("#dmMin"), lg = $(".dm-legend");
    if (mn && lg && !mn.dataset.bound) {
      mn.dataset.bound = "1";
      const set = (open) => { lg.classList.toggle("min", !open); mn.setAttribute("aria-expanded", String(open)); };
      set(store("fs.legend") === true);   // pc: forklaringen er foldet sammen fra start
      mn.addEventListener("click", () => { const open = lg.classList.contains("min"); set(open); store("fs.legend", open); });
    }
    autoShowLegend();   // også ved opstart, hvis det gemte lagvalg allerede kun er farvelag
  }
  function initDesk() {
    if (!DESK || typeof L === "undefined") return;
    initMap("dmap");
    $("#dmLocate").addEventListener("click", () => locate());
    bindLayers();
  }
  // Laget "Glatføre": orange markør for kommuner, der melder glat føre (føre meldes pr. kommune, ikke pr. vej)
  let iceLayer = null;
  function drawIce() {
    if (!map) return;
    if (iceLayer) iceLayer.remove();
    iceLayer = L.layerGroup();
    const off = !layerOn("lyrIce");
    if (!off) iceLayer.addTo(map);
    if (!K || dataIsStale()) return;
    const fk = Object.entries(K.foere_kommuner || {}).map(([k, f]) => ({ kommune: k, foere: f }));
    const allPos = Object.values(K.kommuner).concat(fk).filter((m) => m.foere && m.foere.pos && m.kommune !== STATSVEJE).map((m) => m.foere.pos);
    Object.values(K.kommuner).concat(fk).forEach((m) => {
      const f = m.foere && m.foere.veje;
      if (!f || !m.foere.pos || m.kommune === STATSVEJE) return;
      if (f.status !== "glat" && f.aeldre) {   // ældre melding: lille, grå og uden ring, under de friske
        const g = f.aeldre, nm = norm(m.kommune), w = map.getZoom() >= 10;
        L.marker(m.foere.pos, { icon: L.divIcon({ className: "ice-pin" + (w ? "" : " sm"), html: `<span class="ice-pin-pill aeldre${w ? "" : " sm"}">❄${w ? " " + esc(dag(g.tidspunkt)) : ""}</span>`, iconSize: w ? [84, 44] : [44, 44], iconAnchor: w ? [42, 22] : [22, 22] }), title: nm + ": " + g.tekst + ", meldt " + dag(g.tidspunkt), zIndexOffset: 200 })
          .bindPopup(`<b>${esc(nm)}</b><br>${aeldreDd(g)}<br><a href="#/omraade/${slug(nm)}">Se ${esc(nm)}</a>`).addTo(iceLayer);
        return;
      }
      if (f.status !== "glat") return;
      // Ringen må ikke nå ind i nabokommunen (ellers ser det ud, som om naboen også har glat): højst halvdelen af afstanden til nærmeste anden kommune
      let near = 20000; allPos.forEach((q) => { if (q === m.foere.pos) return; const d = map.distance(m.foere.pos, q); if (d > 500 && d < near) near = d; });
      const rad = Math.max(4500, Math.min(10000, near * 0.5));
      const name = norm(m.kommune);
      const cyc = m.foere.cykelstier && m.foere.cykelstier.status === "glat" ? "<br>Kommunen har også meldt for stier: " + esc(m.foere.cykelstier.tekst) : "";
      // Isblå ring omkring kommunens midte (kun et skøn – glatføre meldes for hele kommunen, ikke pr. vej)
      // Stiplet ring + mærkat "Glat", så den ikke kan forveksles med "min position" (blå prik)
      L.circle(m.foere.pos, { radius: rad, color: "#3b9ee6", weight: 3, opacity: 0.95, dashArray: "10 7", fillColor: "#3b9ee6", fillOpacity: 0.07, interactive: false }).addTo(iceLayer);
      const wide = map.getZoom() >= 10;   // udzoomet: kun ❄, så mærkaterne ikke dækker hinanden
      // Fund 14: klikområdet (iconSize) er 44px, men selve badgen (.ice-pin-pill) ser ud som før.
      const pill = `<span class="ice-pin-pill${wide ? "" : " sm"}">${wide ? "❄ Glat" : "❄"}</span>`;
      L.marker(m.foere.pos, { icon: L.divIcon({ className: "ice-pin" + (wide ? "" : " sm"), html: pill, iconSize: wide ? [64, 44] : [44, 44], iconAnchor: wide ? [32, 22] : [22, 22] }), title: name + ": " + f.tekst, zIndexOffset: 500 })
        .bindPopup(`<b>${esc(name)}</b><br>⚠ ${esc(f.tekst)}${f.klasser ? `<br><span style="color:#777">${esc(f.klasser.map((k) => KLASSE[k] || k).join(", "))}</span>` : ""}${cyc}${f.tidspunkt ? `<br><span style="color:#777">Meldt ${esc(when(f.tidspunkt))}</span>` : ""}<br><a href="#/omraade/${slug(name)}">Se ${esc(name)}</a>`)
        .addTo(iceLayer);
    });
  }
  // Vises kun glatføre, zoomer vi ud, så alle steder med glat føre kan ses (eller hele landet, hvis der ingen er)
  function iceOnlyZoom() {
    if (!map || !layerOn("lyrIce") || layerOn("lyrRoads") || layerOn("lyrSt")) return;
    const pos = [];
    if (K && !dataIsStale()) Object.values(K.kommuner).concat(Object.values(K.foere_kommuner || {}).map((f) => ({ foere: f }))).forEach((m) => {
      const f = m.foere && m.foere.veje; if (f && (f.status === "glat" || f.aeldre) && m.foere.pos && m.kommune !== STATSVEJE) pos.push(m.foere.pos); });
    if (pos.length) map.fitBounds(L.latLngBounds(pos), { maxZoom: 9, paddingTopLeft: [30, DESK ? 30 : 230], paddingBottomRight: [30, DESK ? 30 : 260] }); else map.flyTo([56.1, 10.4], 7, { duration: 0.6 });
  }
  // Skjult testvisning af "risiko for glatføre": åbn appen med ?risiko=1 (slå fra med ?risiko=0). Kun for os.
  try { const q = location.search.match(/risiko=([01])/); if (q) store("fs.risiko", q[1] === "1"); } catch (e) { /* */ }
  const RISK_TEST = () => store("fs.risiko") === true;
  const RISK_COLOR = { hoej: "#1565c0", mulig: "#90caf9", lav: "#cfd5db", ukendt: "#eef0f1" };
  const RISK_LABEL = { hoej: "Høj", mulig: "Mulig", lav: "Lav", ukendt: "Ukendt" };
  const ST_CLASS = { salt_paa_vejen: "on", intet_salt_maalt: "off", maaler_ikke_salt: "no", ukendt: "no" };
  function stIcon(st, small) {
    const sz = small ? 11 : (st === "salt_paa_vejen" ? 19 : 14);
    return L.divIcon({ className: "st-pin", html: '<i class="st-dia ' + (ST_CLASS[st] || "no") + '"></i>', iconSize: [sz, sz], iconAnchor: [sz / 2, sz / 2] });
  }
  function drawStations() {
    if (!map) return;
    drawIce();
    if (mapLayer) mapLayer.remove();
    mapLayer = L.layerGroup();
    const stOff = !layerOn("lyrSt");
    if (!stOff) mapLayer.addTo(map);
    const list = (S && S.stationer) || [];
    const small = map.getZoom() < ROAD_MIN_ZOOM;   // udzoomet: små stationsprikker, så kommuneprikkerne træder frem
    let n = 0, salt = 0;
    // tegn ukendte først, så de vigtige ligger øverst
    const rank = { ukendt: 0, maaler_ikke_salt: 1, intet_salt_maalt: 2, salt_paa_vejen: 3 };
    list.filter((s) => s.lat && s.lon).map((s) => ({ s, st: stationState(s) }))
      .sort((a, b) => RISK_TEST() ? (["ukendt", "lav", "mulig", "hoej"].indexOf(a.s.risiko) - ["ukendt", "lav", "mulig", "hoej"].indexOf(b.s.risiko)) : rank[a.st] - rank[b.st])
      .forEach(({ s, st }) => {
        n++; if (st === "salt_paa_vejen") salt++;
        const rt = RISK_TEST() && s.risiko;
        if (!rt && small && st !== "salt_paa_vejen") return;   // udzoomet: kun stationer med salt målt, så kortet ikke drukner i prikker
        // Målestationer er firkanter på spidsen (ruder) i lilla – vejene er farvede streger. Så de kan ikke forveksles.
        const m = rt ? L.circleMarker([s.lat, s.lon], {
          radius: small ? (s.risiko === "hoej" ? 5 : 3) : (s.risiko === "hoej" ? 9 : 6), weight: small ? 1 : 2, color: "#fff",
          fillColor: RISK_COLOR[s.risiko] || RISK_COLOR.ukendt, fillOpacity: 0.95,
        }) : L.marker([s.lat, s.lon], { icon: stIcon(st, small), keyboard: false, zIndexOffset: st === "salt_paa_vejen" ? 200 : 0 });
        const saltTxt = s.salt_g_m2 == null ? "Måler ikke salt" : `Salt: <b>${String(s.salt_g_m2.toFixed(1)).replace(".", ",")} g/m²</b>${st === "intet_salt_maalt" ? " (under grænsen på 0,5)" : ""}`;
        const surf = (s.vejbane || []).map((v) => SURFACE[v]).filter(Boolean).join(", ");   // ukendte (engelske) ord vises ikke
        m.bindPopup(`<b>${esc(s.navn || "Station " + s.station_id)}</b><br>${esc(ST_LABEL[st])}<br>${saltTxt}` +
          (s.vejtemperatur_c != null ? `<br>Vejtemperatur: ${s.vejtemperatur_c.toFixed(1).replace(".", ",")} °C` : "") +
          (surf ? `<br>Vejbane: ${esc(surf)}` : "") +
          (rt ? `<br><b>Risiko for glatføre (test): ${esc(RISK_LABEL[s.risiko] || s.risiko)}</b>${s.risiko_grund ? " – " + esc(s.risiko_grund) : ""}` +
            (s.dugpunkt_c != null ? `<br>Dugpunkt: ${s.dugpunkt_c.toFixed(1).replace(".", ",")} °C` : "") : "") +
          `<br><span style="color:#777">Målt ${esc(when(s.maalt))}</span>`);
        m.addTo(mapLayer);
      });
    const note = null;
    if (note) note.textContent = n ? `${n} stationer · ${salt} måler salt på vejen lige nu. Grænse: 0,5 g/m² (foreløbig).` : "Ingen stationsdata lige nu.";
  }

  // ---------- saltede veje på kortet ----------
  // Vejnet fra Vejdirektoratet (forenklet, delt i fliser) + status pr. rute (rutestatus.json, opdateres hvert 10. min).
  const ROAD_MIN_ZOOM = 10;   // fra regionsniveau (fx Nordsjælland); tyndere streger under zoom 12
  const ROAD_COLOR = { n: "#b3141d", a: "#f07c12", b: "#f2c230", c: "#4f8a6b", d: "#8a9098", u: "#b3b7bd" };
  const ROAD_LABEL = { n: "Der saltes nu", a: "Saltet ≤ 12 t", b: "Saltet ≤ 48 t", c: "Ikke saltet i 48 t", d: "Ingen registrering" };
  let roadLayer = null, ROADIDX = null, RSTAT = null, RSTAT_AT = 0;
  const TILES = new Map();
  let roadCanvas = null;
  async function roadData() {
    if (!ROADIDX) ROADIDX = await fetch(DATA + "ruter/index.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { fliser: [] })).catch(() => ({ fliser: [] }));
    if (!RSTAT || Date.now() - RSTAT_AT > REFRESH_MS) {
      RSTAT = await fetch(DATA + "rutestatus.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      RSTAT_AT = Date.now();
    }
  }
  async function tile(key) {
    if (!TILES.has(key)) TILES.set(key, fetch(DATA + "ruter/" + key + ".json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
    return TILES.get(key);
  }
  let ROAD_SEQ = 0;   // kun den nyeste tegning må vinde (ellers kan en langsom, gammel visning overskrive den nye)
  let ROAD_LOAD_TO = null;   // viser "Indlæser kort …", men kun hvis det rent faktisk tager tid (undgår flimmer ved hurtige, allerede-cachede opdateringer)
  async function drawRoads() {
    if (!map || !roadLayer) return;
    const seq = ++ROAD_SEQ;
    const note = $(DESK ? "#droadnote" : "#mnote");
    clearTimeout(ROAD_LOAD_TO);
    ROAD_LOAD_TO = setTimeout(() => { if (note && seq === ROAD_SEQ) note.textContent = "Indlæser kort …"; }, 200);
    const faerdig = () => clearTimeout(ROAD_LOAD_TO);
    if (map.getZoom() < ROAD_MIN_ZOOM) { faerdig(); roadLayer.clearLayers(); drawAreaDots(); if (note) note.textContent = DESK ? "Prik = kommunens seneste saltning. Zoom ind for at se vejene." : "Prikkerne viser kommunens seneste saltning. Zoom ind for at se vejene."; return; }
    await roadData();
    if (seq !== ROAD_SEQ) { faerdig(); return; }
    if (!map || !ROADIDX || !ROADIDX.fliser || !ROADIDX.fliser.length) { faerdig(); if (note) note.textContent = "Vejkortet er ikke klar endnu."; return; }
    const stale = !RSTAT || hoursSince(RSTAT.g) > FEED_STALE_H;
    const b = map.getBounds(), tl = ROADIDX.tile_lon, ta = ROADIDX.tile_lat, have = new Set(ROADIDX.fliser);
    const keys = [];
    for (let x = Math.floor(b.getWest() / tl) - 1; x <= Math.floor(b.getEast() / tl); x++)
      for (let y = Math.floor(b.getSouth() / ta) - 1; y <= Math.floor(b.getNorth() / ta); y++)
        if (have.has(x + "_" + y)) keys.push(x + "_" + y);
    if (keys.length > 90) { faerdig(); if (note) note.textContent = "Zoom lidt mere ind for at se vejene."; return; }
    const data = await Promise.all(keys.map(tile));
    if (!map || seq !== ROAD_SEQ) { faerdig(); return; }
    faerdig();
    roadCanvas = roadCanvas || L.canvas({ padding: 0.3, pane: "roads" });
    roadLayer.clearLayers();
    let n = 0;
    const order = { u: 0, d: 1, c: 2, b: 3, a: 4, n: 5 };   // vigtigste øverst
    const items = [];
    data.forEach((t) => Object.entries(t).forEach(([id, lines]) => {
      const st = RSTAT && RSTAT.r[id];
      // Veje, hvor seneste saltning er over 14 dage gammel, vises grå: ellers ligner "ikke saltet" en frisk status (fx Hillerød, hvor kilden er stoppet)
      const gammel = st && st[0] === "c" && st[1] && Date.now() / 6e4 - st[1] > 14 * 1440;
      const code = stale || !st || gammel ? "u" : st[0];
      items.push({ id, lines, code, t: st && st[1] });
    }));
    items.sort((p, q) => order[p.code] - order[q.code]);
    items.forEach(({ id, lines, code, t }) => {
      const latlngs = lines.map((f) => { const out = []; for (let i = 0; i < f.length; i += 2) out.push([f[i + 1], f[i]]); return out; });
      const pl = L.polyline(latlngs, { renderer: roadCanvas, color: ROAD_COLOR[code], weight: map.getZoom() < 12 ? (code === "u" || code === "d" ? 2 : 3) : (code === "u" || code === "d" ? 3 : 4) + (map.getZoom() >= 14 ? 2 : 0), opacity: code === "u" ? 0.6 : 0.9 });
      const when = t ? new Date(t * 60000).toISOString() : null;
      pl.bindPopup(`<b>${esc(code === "u" ? "Ukendt" : ROAD_LABEL[code])}</b>${when ? `<br>Seneste saltning ${esc(when ? whenTxt(when) : "")}` : ""}<br><span style="color:#777">Rute ${esc(id)} · Vejdirektoratet</span>`);
      pl.addTo(roadLayer); n++;
    });
    // På gadeniveau ligner en vej, der slet ikke er med i vores data, en vej uden salt – det er den ikke nødvendigvis, så forklar det her (fund 26)
    const gade = map.getZoom() >= 12;
    const grund = DESK ? "Tryk på en vej eller prik for detaljer." : "";
    if (note) note.textContent = stale ? "Vejdata er for gamle lige nu – vejene vises som ukendte."
      : gade ? "Kun udvalgte veje er med. Ingen farve betyder ikke usaltet." + (grund ? " " + grund : "")
      : grund;
    if (meMarker) meMarker.bringToFront();
  }
  // Udzoomet: én prik pr. kommune i farven for kommunens seneste saltning (samme farver som vejene).
  const AREA_CODE = { salter_nu: "n", saltet_12t: "a", saltet_48t: "b", ikke_for_nylig: "c", ingen_registrering: "d" };
  function drawAreaDots() {
    if (!K || !roadLayer) return;
    const stale = dataIsStale();
    Object.values(K.kommuner).forEach((m) => {
      if (m.kommune === STATSVEJE || !m.foere || !m.foere.pos) return;
      const name = norm(m.kommune), a = areaInfo(name);
      const code = stale ? "u" : AREA_CODE[a.status] || "u";
      L.circleMarker(m.foere.pos, { radius: 7, weight: 2, color: "#16181b", fillColor: ROAD_COLOR[code], fillOpacity: code === "u" ? 0.6 : 0.9 })
        .bindPopup(`<b>${esc(name)}</b><br>${esc(shortStatus(a) || "Ukendt")}<br><a href="#/omraade/${slug(name)}">Se ${esc(name)}</a>`)
        .addTo(roadLayer);
    });
  }
  function whenTxt(iso) { return when(iso) + " · " + ago(iso); }

  function locate(auto) {
    if (!navigator.geolocation) { if (!DESK) noPos(); return; }
    if (!auto) mapNote("Finder din position …");
    if (!DESK && !(HERE && HERE.kommune)) { LOCATING = true; renderMapUI(); }
    // Nogle indbyggede browsere (fx Messenger/Instagram, admin-feedback 16. dec. 2026) kalder hverken
    // succes- eller fejl-funktionen, selv med "timeout" sat – appen ville ellers "låse" for evigt i
    // "Finder din placering …". Vores eget vagt-tjek sikrer, at vi altid kommer videre.
    let done = false;
    const giveUp = () => {
      if (done) return; done = true;
      if (!auto) mapNote("Det tog for lang tid at finde din position. Zoom selv ind på kortet.");
      if (!DESK) noPos();
    };
    const watchdog = setTimeout(giveUp, 14000);
    navigator.geolocation.getCurrentPosition((p) => {
      if (done) return; done = true; clearTimeout(watchdog);
      const ll = [p.coords.latitude, p.coords.longitude];
      store("fs.pos", { lat: ll[0], lon: ll[1] });
      track("Kort", "position", auto ? "auto" : "knap");
      if (!map) return;
      if (!(auto && FOCUS && FOCUS.manual)) map.flyTo(ll, 12, { duration: 0.6 });   // et område, man selv har valgt, må den automatiske placering ikke overstyre
      if (meMarker) meMarker.remove();
      meMarker = L.circleMarker(ll, { radius: 7, color: "#fff", weight: 3, fillColor: "#2b6fd6", fillOpacity: 1 }).addTo(map)
        .bindTooltip("Du er her", { permanent: true, direction: "right", offset: [8, 0], className: "me-tip" });
      drawStations();
      if (!auto) mapNote("");
      if (!DESK) { LOCATING = false; hereFrom(ll[0], ll[1]); }
    }, (err) => {
      if (done) return; done = true; clearTimeout(watchdog);
      // Anders Kjeldgaard-feedback, 28. dec.: en kort fejlbesked ("zoom selv ind") gav ingen vej videre ved en
      // reel AFVISNING (fejlkode 1 = PERMISSION_DENIED) – brugeren vidste ikke hvordan man slår det til igen.
      // Kun ved netop denne fejlkode vises i stedet en banner med link til konkret, platformsafhængig vejledning;
      // ved almindelig timeout/utilgængelighed (kode 2/3) er "zoom selv ind"-beskeden stadig det rigtige.
      if (!auto) { if (err && err.code === 1) showLocationDeniedBanner(); else mapNote("Vi fik ikke lov til at bruge din position. Zoom selv ind på kortet."); }
      if (!DESK) noPos();
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
  }

  const APP_VER = "v2.05";
  const buildNo = () => ((document.querySelector('script[src*="app.js"]') || {}).src || "").replace(/.*v=/, "") || "?";
  // Tjek om serveren har en nyere build; ryd gemte filer og genindlæs (push-tilmelding røres ikke).
  async function bindUpdate() {
    const b = $("#updNow"); if (!b) return;
    b.addEventListener("click", async () => {
      const m = $("#updMsg"); b.disabled = true; m.textContent = "Tjekker …";
      try {
        const html = await fetch("index.html?t=" + Date.now(), { cache: "no-store" }).then((r) => r.text());
        const live = (html.match(/app\.js\?v=(\d+)/) || [])[1];
        if (live && live === buildNo()) { m.textContent = "Du har den nyeste version."; b.disabled = false; return; }
        m.textContent = "Ny version fundet – opdaterer …";
        if ("caches" in window) { const ks = await caches.keys(); await Promise.all(ks.map((k) => caches.delete(k))); }
        if ("serviceWorker" in navigator) { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map((r) => r.update().catch(() => {}))); }
        setTimeout(() => location.reload(), 600);
      } catch (e) { m.textContent = "Kunne ikke tjekke lige nu. Prøv igen om lidt."; b.disabled = false; }
    });
  }
  function viewAbout() {
    const n = K ? Object.keys(K.kommuner).length - 1 : 55;
    const st = S && S.stationer ? S.stationer.length : "Ca. 740";
    return `<div class="prose"><h1>Om FindSalt.dk</h1>
      <p class="lead">FindSalt.dk holder øje med vejene, så du ikke behøver. Vi fortæller dig, hvor der saltes, og hvor der er glat – før du sætter dig på motorcyklen, cyklen eller bag rattet.</p>
      <p><a class="btn" href="#/faq">Spørgsmål og svar</a> <a class="btn" href="#/feedback">Giv feedback</a> <a class="btn" href="#/privatliv">Privatliv</a></p>
      <h2>Hvad dækker FindSalt.dk?</h2>
      <p>Data opdateres løbende og dækker:</p>
      <ul><li><b>Vejdata fra ${KOMMUNER_MED_DATA} kommuner og samtlige statsveje i Danmark.</b></li><li>Saltning og glatføre på statsvejene (motorveje og større landeveje) og kommunevejene – saltningstider fra ${coverage().salt} kommuner</li><li>${st} målestationer, der måler salt på vejen</li></ul>
      <p class="small">De to tal om kommuner kan afvige lidt: ${KOMMUNER_MED_DATA} er det samlede antal, vi har vejdata fra, mens tallet for saltningstider tælles løbende og kan svinge, hvis en kommune midlertidigt holder op med at dele data.</p>
      <p class="small">Vi viser cykelsti-data, hvor kommunen leverer det. De steder, det ikke findes, viser vi status for de almindelige veje i området, så du stadig har noget at gå efter, før du tager cyklen.</p>
      <p>De øvrige kommuner udveksler pt. ikke data. Der kan være saltet, uden at det vises i FindSalt.</p>
      <p><b>Vigtigt:</b> FindSalt.dk er vejledende – tjek altid selv vejen. "Ingen saltning" betyder ikke, at vejen er fri for salt, og "Ingen glatføre meldt" betyder ikke, at vejen er sikker.</p>
      <h2>Version</h2>
      <p>Du kører <b>FindSalt.dk ${APP_VER}</b> (build ${buildNo()}).</p>
      <p><button class="btn" id="updNow" type="button">Tjek efter opdatering</button></p>
      <p class="small" id="updMsg" role="status">Appen opdaterer sig selv, men her kan du tvinge et tjek – fx hvis du har lagt FindSalt.dk på hjemmeskærmen.</p>
      <details class="more" id="omMore"><summary>Læs mere</summary>
      <h2>Målestationerne på kortet</h2>
      <p>De lilla ruder er målestationer. De viser, om der er målt salt på selve vejen lige nu – ikke hvornår kommunen sidst har saltet. Fyldt rude = salt målt, hul rude = intet salt målt, grå = måler ikke. Vejene er de farvede streger. Læs mere under <a href="#/faq">Spørgsmål og svar</a>. Vejledende – tjek altid selv vejen.</p>
      <h2>Sådan læser du glatføre</h2>
      <ul><li><b>⚠ Glat …</b> (isblå) – kommunen eller Vejdirektoratet melder is, sne eller glat på udsatte steder.</li>
      <li><b>❄ Glat … · meldt 18. dec.</b> (grå) – en ældre melding, som kommunen ikke har opdateret. Føret kan have ændret sig. Du får kun besked om nye meldinger.</li>
      <li><b>Ingen glatføre meldt</b> – kommunen sender meldinger om føret, og der er ikke meldt glat lige nu.</li>
      <li><b>Ingen oplysninger om glatføre</b> – kommunen sender ikke meldinger om føret, så vi kan ikke sige, om der er glat. Det betyder ikke, at vejen er fri for is.</li></ul>
      ${RISK_TEST() ? `<h2>Risiko for glatføre – sådan regner vi (test)</h2>
      <p>Vejdirektoratets ca. 750 målestationer måler vejen hvert 10. minut. Vi bruger fire målinger fra selve vejbanen:</p>
      <ul><li><b>Vejtemperatur</b> – er vejen under eller tæt på 0 °C?</li>
      <li><b>Vejbanens tilstand</b> – er vejen tør, fugtig, våd, eller ligger der is, sne eller sjap?</li>
      <li><b>Dugpunkt</b> – kan der dannes rim på vejen?</li>
      <li><b>Salt på vejen</b> – målt salt og frysepunktet for saltvandet. Er vejen varmere end saltvandets frysepunkt, fryser den ikke.</li></ul>
      <p><b>Høj risiko:</b> is, sne eller sjap på vejen – eller en våd vej under frysepunktet uden nok salt, eller rim på vej. <b>Mulig risiko:</b> vejen er tæt på frysepunktet og fugtig, eller under frysepunktet, men saltet. <b>Lav:</b> ellers.</p>
      <p>Det er et øjebliksbillede fra den nærmeste målestation – ikke en prognose, og aldrig en garanti. Stationerne står mest ved de større veje. Kør efter forholdene.</p>` : ""}
      <h2>Hvornår er data opdateret?</h2>
      <p>Øverst i appen står to tidspunkter:</p>
      <ul><li><b>App opdateret</b> – sidste gang FindSalt.dk har hentet og tjekket data. Det sker hvert 10. minut i vintersæsonen (oktober–april) og hver time om sommeren.</li>
      <li><b>Vejdirektoratet</b> – sidste gang Vejdirektoratet selv har opdateret sine saltdata. Kommunerne og Vejdirektoratet melder saltninger ind løbende, så der kan gå lidt tid, før en saltning dukker op. Kommuner, der bruger systemet Vinterman, opdateres én gang i timen – så en saltning kan være op til en time om at vise sig.</li></ul>
      <p>Er "App opdateret" frisk, men Vejdirektoratets tidspunkt lidt ældre, betyder det bare, at vi har tjekket – og at der ikke er kommet noget nyt siden. Vejdirektoratet udgiver kun nye filer, når der sker noget, så der kan gå flere timer uden nyt – det er normalt og betyder ofte bare, at ingen har saltet. Er Vejdirektoratets seneste fil mere end ${SOURCE_STALE_H} timer gammel, eller har vi selv ikke kunnet hente data i over ${FEED_STALE_H} timer, viser vi status som "ukendt" i stedet for at gætte.</p>
      <h2>Vigtigt</h2>
      <ul><li>"Ingen saltning" betyder, at der ikke er registreret en saltning – ikke at vejen er fri for salt. Salt kan ligge på vejen i dagevis.</li>
      <li>Hvis Vejdirektoratets seneste fil er over ${SOURCE_STALE_H} timer gammel, eller vi selv ikke har kunnet hente data i over ${FEED_STALE_H} timer, viser vi status som ukendt.</li>
      <li>"Ingen glatføre meldt" betyder, at kommunen ikke har meldt glat – ikke at vejen er sikker. Kør efter forholdene.</li>
      <li>FindSalt.dk er vejledende – tjek altid selv vejen. Kør efter forholdene – ikke efter appen.</li></ul>

      <p>Vi måler anonymt og uden cookies, hvordan FindSalt.dk bruges: fx hvilke sider der besøges, hvor længe, og hvilke kommuner der er valgt i Mine områder. Det sker uden ID og uden din præcise placering, så det ikke kan føres tilbage til dig.</p>
      <label style="display:flex;gap:10px;align-items:flex-start"><input type="checkbox" id="noTrack" style="width:20px;height:20px;flex:none"${store("fs.notrack") ? " checked" : ""}> <span><b>Tæl ikke denne enhed</b> i statistikken</span></label>
      <p class="small" id="noTrackSt">${store("fs.notrack") ? "Status: denne enhed tælles ikke." : "Status: denne enhed tælles med."}</p>
      <p>Bruger du din placering, spørger appen OpenStreetMap, hvilken kommune du er i. Vi sender kun en afrundet position (ca. 1 km), og vi gemmer den ikke på vores server.</p>
      <h2>Hvem står bag?</h2>
      <p>FindSalt.dk drives af <b>FindFactory</b> v/ Thomas Bruun Haurum, CVR 46911741. Kontakt: <a href="mailto:thomas@findfactory.dk?subject=FindSalt.dk">thomas@findfactory.dk</a></p>
      <p>Tilmelder du dig varsler, gemmer vi din e-mail, dine områder og dine valg på vores egen server (webhotel i EU), kun for at sende varslerne. Linket "Afmeld" i hver mail sletter dig, og på <a href="#/min-side">Min side</a> kan du ændre eller slette dine varsler. Varslerne er gratis til ${BETA_END}.</p>
      <p>Vil du annoncere på FindSalt.dk? <a href="mailto:thomas@findfactory.dk?subject=Annonce%20p%C3%A5%20FindSalt">Skriv til os</a>.</p>
      </details>
      ${K ? `<p class="small">Data fra Vejdirektoratet ${esc(when(K.data_sidst_opdateret))}. App opdateret ${esc(when(K.genereret))} (FindSalts egen seneste beregning – se "Hvornår er data opdateret?" ovenfor).</p>` : ""}
      <p class="small">Kilde: Vejdirektoratet og kommunerne (CC BY 4.0). Kort og kommuneopslag: © OpenStreetMap.</p></div>`;
  }

  // ---------- Privatliv ----------
  function viewPrivatliv() {
    return `<div class="prose"><h1>Privatliv</h1>
      <p class="lead">Her kan du se, hvad FindSalt.dk gemmer om dig, og hvorfor.</p>
      <h2>Hvem står bag?</h2>
      <p>FindSalt.dk drives af <b>FindFactory</b> v/ Thomas Bruun Haurum, CVR 46911741. Kontakt: <a href="mailto:thomas@findfactory.dk?subject=FindSalt.dk">thomas@findfactory.dk</a></p>
      <h2>Hvad gemmer vi?</h2>
      <ul>
      <li><b>Besøgsstatistik:</b> anonymt og uden cookies (Matomo) – fx hvilke sider der besøges, hvor længe, og hvilke kommuner der vælges i Mine områder. Intet ID og ingen præcis placering, så det ikke kan føres tilbage til dig. Slå det fra under "Tæl ikke denne enhed" i <a href="#/om">Om data</a>.</li>
      <li><b>Push-beskeder:</b> telefonens push-adresse, din e-mail samt de områder og tidspunkter, du har valgt. Oplysningerne ligger hos Cloudflare (se "Hvor ligger dine data?" nedenfor). E-mailen bruger vi kun til at kontakte dig – fx hvis push stopper med at virke – og deler den ikke med andre.</li>
      <li><b>E-mail-varsler:</b> din e-mail, dine områder og dine indstillinger – kun for at sende varslerne. Selve afsendelsen sker via Brevo (en europæisk udbyder af transaktionsmails); lykkes det ikke, sendes mailen i stedet direkte fra vores eget webhotel. Ret eller slet på <a href="#/min-side">Min side</a>, eller brug "Afmeld" i hver mail.</li>
      <li><b>Feedback:</b> dine svar på feedback-skemaet. E-mail er frivillig og bruges kun til den månedlige lodtrækning, medmindre du selv sætter hak i, at vi må skrive til dig om FindSalt.dk.</li>
      <li><b>Kort og scripts:</b> kortet bruger kortfliser fra OpenFreeMap/OpenStreetMap og kortbibliotekerne Leaflet og MapLibre, som hentes fra unpkg.com. Når din browser henter dem, ser disse tjenester din IP-adresse og browsertype – det er sådan internettet virker. Vi sender ingen oplysninger om dig med.</li>
      <li><b>Placering:</b> bruger du "Brug min placering", sender vi kun en afrundet position (ca. 1 km) til OpenStreetMap for at finde din kommune. Vi gemmer den ikke.</li></ul>
      <p>Uanset om du har tilmeldt dig push eller mail-varsler, kan vi også bruge din e-mail til højst 2-3 mails om året – fx ved sæsonstart eller ved vigtige ændringer i FindSalt.dk. Ikke andet, og du kan altid afmelde dig.</p>
      <h2>Hvor ligger dine data?</h2>
      <p>FindSalt.dk er vokset ud af ét enkelt webhotel. I dag ligger data og drift fordelt på nogle få, udvalgte leverandører, som alle kun bruges til at drive tjenesten – ingen af dem bruger dine data til deres egne formål:</p>
      <ul>
      <li><b>Cloudflare</b> (hosting af selve siden samt push-beskeder og push-abonnenter).</li>
      <li><b>Brevo</b> (afsendelse af e-mail-varsler) – fransk/europæisk udbyder af transaktionsmails.</li>
      <li><b>Eget webhotel i EU</b> (mail-abonnenter, reserve for e-mail-afsendelse, feedback og statistik).</li></ul>
      <p>Alle tre er underlagt GDPR og har egne standard-databehandleraftaler, som er en del af deres almindelige vilkår.</p>
      <h2>Hvor længe gemmer vi det?</h2>
      <p>Push- og mailtilmeldinger gemmes, til du selv sletter dem. Feedback-svar gemmes til 1. april 2027, eller til du beder om sletning. Besøgsstatistikken er anonym og kan ikke føres tilbage til dig.</p>
      <h2>Deler vi dine data?</h2>
      <p>Vi sælger aldrig dine oplysninger og bruger ingen cookies til reklame eller sporing. Leverandørerne nævnt ovenfor behandler udelukkende data på vores vegne for at drive tjenesten – de er databehandlere, ikke selvstændige modtagere. Derudover bruger vi nogle få eksterne tjenester for at siden virker: kortfliser (OpenFreeMap/OpenStreetMap), kortbiblioteker (unpkg.com), og – hvis du slår push til – Apples eller Googles push-tjeneste, som leverer beskeden til din telefon. De kan se din IP-adresse, når din enhed kontakter dem.</p>
      <p>Hvorfor beder vi om e-mail, når du slår push til? Så vi kan nå dig, hvis push holder op med at virke på din telefon.</p>
      <h2>Dine rettigheder</h2>
      <p>Du kan altid bede om at se, rette eller slette dine oplysninger – skriv til <a href="mailto:thomas@findfactory.dk?subject=FindSalt.dk%20-%20mine%20oplysninger">thomas@findfactory.dk</a>. Du kan klage til <a href="https://www.datatilsynet.dk" target="_blank" rel="noopener">Datatilsynet</a>, hvis du mener, vi behandler dine oplysninger forkert.</p>
      <p class="small"><a href="#/om">Om data</a> · <a href="#/faq">Spørgsmål og svar</a></p>
      <p class="small">Sidst opdateret: 22. december 2026.</p></div>`;
  }


  // ---------- Spørgsmål og svar (FAQ) ----------
  const FAQ = [
    ["Om FindSalt.dk", [
      ["Hvad er FindSalt.dk?", "FindSalt.dk holder øje med vejene, så du ikke behøver. Vi fortæller dig, hvor der saltes, og hvor der er glat – før du sætter dig på motorcyklen, cyklen eller bag rattet. Vejdata fra 85 kommuner og samtlige statsveje i Danmark."],
      ["Kan jeg stole på FindSalt.dk?", "FindSalt.dk er vejledende – tjek altid selv vejen. Appen viser det, vi har fået fra Vejdirektoratet og kommunerne. Det er et øjebliksbillede – hverken en prognose eller en garanti. Kør efter forholdene."],
      ["Hvorfor spørger appen, om jeg er motorcyklist, bilist eller cyklist?", "Så viser vi det, der betyder noget for dig. Motorcyklister ser saltningen øverst, bilister og cyklister ser glatføre øverst. Du kan vælge flere – og ændre det når som helst på Min side."],
      ["Koster det noget?", "Nej. Kort og status er altid gratis – uden login. Push-beskeder og mail-varsler er gratis til 1. april 2027. Derefter kommer FindSalt.dk Pro til 49 kr. om året."],
      ["Hvem står bag?", "FindSalt.dk drives af FindFactory (CVR 46911741), en lille dansk virksomhed. Kontakt: thomas@findfactory.dk."],
    ]],
    ["Data", [
      ["Hvor kommer data fra?", "Fra den officielle vintertjeneste: kommunernes og Vejdirektoratets meldinger om saltning og føre og Vejdirektoratets målestationer (salt på vejen, vejtemperatur). FindSalt.dk samler det hele og giver dig ét svar for dit område."],
      ["Hvor friske er data?", "FindSalt.dk henter nye data hvert 10. minut. Øverst står to tidspunkter: hvornår vi sidst har hentet, og hvornår Vejdirektoratets data sidst blev opdateret. Kommuner, der bruger systemet Vinterman, opdateres én gang i timen, så en saltning kan være op til en time om at dukke op. Vejdirektoratet udgiver kun nye filer, når der sker noget, så der kan gå flere timer uden nyt – det er normalt. Er Vejdirektoratets seneste fil mere end 6 timer gammel, viser vi status som ukendt i stedet for at vise noget forkert."],
      ["Er min kommune med?", "FindSalt.dk har vejdata fra 85 kommuner og samtlige statsveje i Danmark. De fleste kommuner deler deres saltningstider – enten pr. rute (vises som streger på kortet) eller pr. vejklasse, fx hovedveje og villaveje. Statsvejene i din kommune er med under alle omstændigheder. Mangler vi saltningstider fra din kommune, skriver vi \"FindSalt.dk venter på saltningsdata\" – så du ved, at vi ikke ved det."],
      ["Viser FindSalt.dk min egen vej?", "Saltning vises pr. rute på kortet, når du zoomer ind. Føret (glat og sne) meldes pr. kommune og vejklasse, ikke pr. vej. Under \"Detaljer\" på kommunesiden kan du se, hvordan kommunen salter og rydder hver vejtype."],
    ]],
    ["Salt og glatføre", [
      ["Hvad er de lilla ruder på kortet – og hvorfor står der salt målt, når vejen ikke er saltet for nylig?", "De lilla ruder på kortet er målestationer. De måler, om der ligger salt på selve vejen lige nu, og det er noget andet end, hvornår kommunen sidst har saltet (det viser de farvede veje). En fyldt rude betyder, at der er målt salt på stedet, en hul rude at der ikke er målt salt, og en grå rude at stationen ikke måler salt. Salt kan blive liggende efter en saltning. Tiderne for 'Sidst saltet' og 'Saltes nu' kommer fra kommunens og Vejdirektoratets indmeldinger og kan være forsinkede. Oplysningerne er vejledende, så tjek altid selv vejen."],
      ["Der er saltet for 3 dage siden – er vejen så saltfri?", "Ikke nødvendigvis. Salt kan ligge på vejen i lang tid, især uden regn. Brug \"målt salt\" fra den nærmeste målestation og dit eget skøn. FindSalt.dk er et hjælpemiddel, ikke en garanti."],
      ["Er grøn = sikkert at køre på motorcykel?", "Grøn betyder kun, at der ikke er registreret saltning i 48 timer. Der kan stadig ligge salt, grus eller være glat. Tjek vejen – og kør efter forholdene."],
      ["Hvad betyder farverne?", "Rød: der saltes nu. Orange: saltet inden for 12 timer. Gul: saltet inden for 48 timer. Grøn: ikke saltet i over 48 timer. Grå: kommunen registrerer ikke tidspunkt. Blå betyder altid glatføre."],
      ["Hvorfor er nogle glatføre-meldinger grå med en dato?", "Det er meldinger, der er mere end 36 timer gamle, og som kommunen ikke har opdateret. Føret kan have ændret sig siden. Du får kun besked på mail og push om nye meldinger."],
      ["Hvad betyder \"Ingen glatføre meldt\" og \"Ingen oplysninger om glatføre\"?", "\"Ingen glatføre meldt\": kommunen sender meldinger om føret, og der er ikke meldt glat lige nu. \"Ingen oplysninger om glatføre\": kommunen sender ikke meldinger, så vi kan ikke sige, om der er glat – det betyder ikke, at vejen er fri for is. Ingen af delene betyder, at vejen er sikker – kør efter forholdene."],
      ["Hvorfor står der \"Glat på udsatte steder\"?", "Det er kommunens eller Vejdirektoratets egen melding om føret, fx på broer og i skygge. Kør forsigtigt, selv om der er saltet."],
    ]],
    ["Varsler, privatliv og app", [
      ["Hvordan får jeg besked på telefonen?", "Gå til \"Få besked\", vælg dine områder og tryk \"Slå push til\". Du kan få besked, når kommunen melder glatføre, når der saltes, og et morgenvarsel kl. 05.30, hvis der er glatføre eller saltet i nat. Virker på både iPhone og Android – på iPhone skal FindSalt.dk først ligge på hjemmeskærmen."],
      ["Hvorfor kan jeg kun vælge mine egne områder til varsler?", "Varslerne følger Mine områder, så du har ét sted at rette. Fjerner du et område, stopper beskederne derfra også. Tilføjer du et, spørger vi, om du også vil have besked om det."],
      ["Sælger I mine data?", "Nej. Der er ingen login, ingen cookies til reklame og kun anonym, cookiefri statistik. Din placering bruges kun til at finde din kommune. Slår du push til, gemmer vi telefonens push-adresse, din e-mail og dine valg – e-mailen bruges kun til at kontakte dig, hvis push stopper med at virke. Tilmelder du dig mail, gemmer vi din e-mail og dine områder. Du kan slette alt med ét klik."],
      ["Hvorfor får jeg ikke push-beskeder på min pc?", "Din browser eller computer blokerer sandsynligvis beskeder – det gælder mange. Tryk på låsen ved adressen i browseren og sæt Beskeder til Tillad. På Mac skal du også tillade din browser under Systemindstillinger → Notifikationer, og Fokus / Forstyr ikke må ikke være slået til. Vil du slet ikke have push, kan du få besked på mail i stedet: det virker uden tilladelser og er ofte mest praktisk på pc."],
      ["Hvad får jeg med Pro?", `Lige nu har du alle Pro-funktioner gratis til 1. april 2027. Bagefter får gratis-versionen ${FREE_AREAS} områder og ét fast morgenvarsel kl. 5.30. Pro (49 kr. om året) giver så mange områder du vil, op til ${PRO_TIMES} selvvalgte tidspunkter, dagens status også uden nyt at melde og ingen annoncer. Kort og status forbliver gratis for alle.`],
      ["Hvorfor er det ikke en rigtig app?", "Lige nu kører FindSalt.dk som webapp: du åbner findsalt.dk i browseren og kan lægge den på hjemmeskærmen, så den åbner som en app og hedder FindSalt.dk – uden App Store og uden at fylde. Push-beskeder virker også sådan. Samtidig udvikler vi en rigtig app, som kommer senere på året."],
      ["Hvem skal jeg kontakte ved fejl eller idéer?", "Brug \"Giv feedback\" på Min side – eller skriv til thomas@findfactory.dk."],
    ]],
  ];
  function viewFaq() {
    return `<div class="prose"><h1>Spørgsmål og svar</h1>
      <p class="lead">Tjek vejen, før du kører – her er svarene på det, folk oftest spørger om.</p>
      ${FAQ.map(([h, qs]) => `<h2>${esc(h)}</h2><div class="faq">${qs.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("")}</div>`).join("")}
      <p class="small"><a href="#/om">Om data</a> · <a href="#/privatliv">Privatliv</a> · <a href="mailto:thomas@findfactory.dk?subject=FindSalt.dk">Skriv til os</a></p></div>`;
  }

  // ---------- varsler (gratis e-mail-beta) + Pro (kommer senere) ----------
  const SIGNUP_URL_DEFAULT = "https://findstel.dk/findsalt/tilmeld.php";
  const ALERT_URL_DEFAULT = "https://findstel.dk/findsalt/varsler.php";
  const BETA_END = "1. april 2027";
  // 29. dec. (UX Polish – Thomas): ét fast, kort PRO-mærke overalt ("PRO", ingen variation) i stedet for de
  // mange tidligere formuleringer ("Beta-Pro", "Pro – gratis i beta", "gratis beta" m.fl.). "Gratis til DATO"
  // fortælles kun i den omkringliggende sætning, aldrig i selve mærket – det er dét, der tidligere knækkede om
  // på smalle rækker (se AREA_PRO_TAG længere nede). Ordet "beta" bruges ikke længere nogen steder i brugerflade.
  const PRO_TAG = ' <span class="pro-tag">PRO</span>';
  const proAreaNote = () => `<p class="small pro-note">ℹ️ Gratis-versionen omfatter ${FREE_AREAS} områder. Flere end ${FREE_AREAS} hører til Pro – men <b>alle områder er gratis for alle til ${BETA_END}</b>.</p>`;
  const timeOpts = (sel) => `<option value="">–</option>` + Array.from({ length: 36 }, (_, i) => { const m = 4 * 60 + i * 30; const t = String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + (m % 60 ? "30" : "00"); return `<option value="${t}"${t === sel ? " selected" : ""}>${t.replace(":", ".")}</option>`; }).join("");
  // ---------- varselsvalg: ÉT fælles sæt felter til både mail og push (Thomas, 30. dec. 2026) ----------
  // Samme valg, samme ord og samme rækkefølge, uanset om man bruger mail eller push – på Min side og ved tilmelding.
  // Ret aldrig teksterne i kun den ene kanal: alt står her. p = id-præfiks (al = mail, mp = push på Min side, p = push-boksen).
  const valgAf = (v) => ({ glat: !!(v && v.glat), saltes: !!(v && v.saltes), dage: (v && v.dage) || 0, morgen: !!(v && v.morgen), daglig: !!(v && v.daglig), tider: (v && Array.isArray(v.tider) && v.tider) || [], nyt: !!(v && v.nyt) });
  const KANAL = { al: "Mail", mp: "Push", p: "Push" };
  const kl = (t) => t.replace(":", ".");
  // Vises i den sammenklappede boks, så man kan se, om der er valgt noget, uden at åbne den (Thomas faldt selv i den fælde 30. dec.)
  const tiderTekst = (o) => (o.tider.length ? "Kl. " + o.tider.map(kl).join(" · ") : "Ingen tidspunkter valgt") + " · Dagens\u00a0status\u00a0" + (o.daglig ? "til" : "fra");
  // Dagens status har ikke sit eget tidspunkt: den kommer på det tidligste valgte (samme regel som i push-motoren og varsler.php)
  const dagTekst = (o) => { const t = (o.morgen ? ["05:30"] : []).concat(o.tider).sort()[0]; return t ? `<b>Kommer kl.\u00a0${kl(t)}</b>, dit tidligste tidspunkt.` : "Vælg først et tidspunkt ovenfor."; };
  // Kvittering efter Gem: hvad får man i denne kanal?
  function valgTekst(o) {
    const l = [];
    if (o.glat) l.push("Glatføre");
    if (o.saltes) l.push("Der saltes nu");
    if (o.dage) l.push(`Ikke saltet i ${o.dage} dage`);
    if (o.morgen) l.push("Morgenvarsel kl. 05.30");
    if (o.tider.length) l.push("Egne tider kl.\u00a0" + ogListe(o.tider.map(kl)));
    if (o.daglig) l.push("Dagens status");
    if (o.nyt) l.push("Sæsonstart og nyt");
    return l.join(" · ");
  }
  const ogListe = (l) => (l.length > 1 ? l.slice(0, -1).join(", ") + " og " + l[l.length - 1] : l[0] || "");
  // navn: kanalens navn i overskriften; "" når listen gælder både mail og push
  function varselFelter(p, v, navn = KANAL[p]) {
    const o = valgAf(v);
    const chk = (id, on, txt) => `<label class="chk"><input type="checkbox" id="${p}${id}"${on ? " checked" : ""}> <span>${txt}</span></label>`;
    return `<div class="varsel-valg" data-valg="${p}">
        ${chk("Glat", o.glat, "<b>Glatføre</b> – når kommunen melder is eller sne")}
        ${chk("Salt", o.saltes, "<b>Der saltes nu</b> – når saltningen går i gang")}
        <label class="chk dage" for="${p}Dage"><span><b>Ikke saltet i</b></span>
          <select id="${p}Dage" class="sel">${[[0, "slået fra"], [3, "3 dage"], [7, "7 dage"], [14, "14 dage"]].map(([d, x]) => `<option value="${d}"${d === o.dage ? " selected" : ""}>${x}</option>`).join("")}</select></label>
        ${chk("Morgen", o.morgen, "<b>Morgenvarsel kl. 05.30</b> – kun hvis der er glatføre eller saltet i nat")}
        ${chk("Nyt", o.nyt, "<b>Sæsonstart og nyt</b> – når sæsonen starter, og når der er nyt i FindSalt.dk. Kun få gange om året.")}
        <details class="more"${o.tider.length || o.daglig ? " open" : ""}><summary>${navn ? navn + ": egne" : "Egne"} tider og Dagens <span class="nb">status${PRO_TAG}</span><span class="valgt" data-valgt>${tiderTekst(o)}</span></summary>
          <p class="valg-h"><b>Dine egne tidspunkter</b></p>
          <p class="small">Vælg op til ${PRO_TIMES}. Du får besked på det tidspunkt, hvis der er glatføre eller saltet.</p>
          <div class="tider">${Array.from({ length: PRO_TIMES }, (_, i) => `<select class="ptid" aria-label="Tidspunkt ${i + 1}">${timeOpts(o.tider[i])}</select>`).join("")}</div>
          ${chk("Daglig", o.daglig, "<b>Dagens status</b> – én besked om dagen, også uden nyt at melde. <span data-dagkl>" + dagTekst(o) + "</span>")}
        </details>
      </div>`;
  }
  function varselLaes(p) {
    const el = document.querySelector(`[data-valg="${p}"]`), on = (id) => $("#" + p + id).checked;
    return { glat: on("Glat"), saltes: on("Salt"), dage: parseInt($("#" + p + "Dage").value, 10) || 0, morgen: on("Morgen"), daglig: on("Daglig"), nyt: on("Nyt"),
      tider: [...new Set([...el.querySelectorAll(".ptid")].map((i) => i.value).filter(Boolean))].sort().slice(0, PRO_TIMES) };
  }
  function varselVis(p) { const el = document.querySelector(`[data-valg="${p}"] [data-valgt]`); if (el) el.textContent = tiderTekst(varselLaes(p));
    const d = document.querySelector(`[data-valg="${p}"] [data-dagkl]`); if (d) d.innerHTML = dagTekst(varselLaes(p)); }
  // Ét sæt lyttere for alle varselsfelter, uanset hvilken side de vises på
  document.addEventListener("change", (e) => { const b = e.target.closest && e.target.closest("[data-valg]"); if (b) varselVis(b.dataset.valg);
    const f = e.target.closest && e.target.closest("#mineForm"), m = f && $("#mineMsg"); if (m) m.textContent = "";   // kvitteringen gælder ikke længere, når noget er ændret
  });
  // Min side: én fælles liste for mail og push. Har man (eller vælger man) forskellige valg, vises de to lister hver for sig.
  const ens = (a, b) => { const k = (v) => { const o = valgAf(v); return JSON.stringify([o.glat, o.saltes, o.dage, o.morgen, o.daglig, o.nyt, o.tider.slice().sort()]); }; return k(a) === k(b); };
  const harValg = (v) => { const o = valgAf(v); return o.glat || o.saltes || !!o.dage || o.morgen || o.daglig || o.nyt || o.tider.length > 0; };
  // Alt fra begge lister, så intet bliver væk, når de lægges sammen
  function saml(a, b) {
    const x = valgAf(a), y = valgAf(b);
    return { glat: x.glat || y.glat, saltes: x.saltes || y.saltes, dage: x.dage || y.dage, morgen: x.morgen || y.morgen, daglig: x.daglig || y.daglig, nyt: x.nyt || y.nyt, tider: [...new Set(x.tider.concat(y.tider))].sort().slice(0, PRO_TIMES) };
  }
  function valgBoks(mail, push, delt, note) {   // delt: to lister
    const forsk = `<label class="chk forsk"><input type="checkbox" id="mineForsk"${delt ? " checked" : ""}> <span>Jeg vil have forskellige valg for mail og push</span></label>`;
    if (!delt) return `<h2>🔔 Dine varsler</h2>
        <p class="small follow">Gælder både mail og push. Områderne ovenfor bestemmer, hvor beskeden kommer.</p>
        ${note ? `<p class="small pro-note" role="status">${esc(note)}</p>` : ""}
        ${varselFelter("al", mail, "")}
        ${forsk}`;
    return `${forsk}
        <h2>✉️ Mail-varsler</h2>
        ${varselFelter("al", mail)}
        <h2>📱 Push-varsler</h2>
        ${varselFelter("mp", push)}`;
  }
  document.addEventListener("change", (e) => {
    if (e.target.id !== "mineForsk") return;
    const w = $("#valgBoks"), delt = e.target.checked, m = varselLaes("al");
    if (delt) w.innerHTML = valgBoks(m, m, true);
    else { const p = varselLaes("mp"); w.innerHTML = valgBoks(saml(m, p), null, false, ens(m, p) ? "" : "Vi har samlet valgene fra mail og push. Tjek listen, og tryk Gem."); }
    track("Varsel", "valg pr. kanal", delt ? "forskellige" : "samme");
    const c = $("#mineForsk"); if (c) c.focus({ preventScroll: true });
  });
  // Tom tekst = alt i orden
  function varselMangler(o) {
    if (o.daglig && !o.morgen && !o.tider.length) return "Dagens status kræver et tidspunkt – vælg Morgenvarsel eller et af dine egne tidspunkter.";
    if (!o.glat && !o.saltes && !o.dage && !o.morgen && !o.tider.length && !o.nyt) return "Vælg mindst én slags varsel.";
    return "";
  }
  const proBetaList = () => `<div class="cmp" role="table" aria-label="Gratis eller Pro">
        <div class="cmp-h" role="row"><span></span><b>Gratis</b><b class="pro">⭐ Pro</b></div>
        <div class="cmp-r" role="row"><span class="k">Områder</span><span>${FREE_AREAS}</span><span class="pro">Så mange du vil</span></div>
        <div class="cmp-r" role="row"><span class="k">Tidspunkter for varsler</span><span>Ét fast kl. 5.30</span><span class="pro">Op til ${PRO_TIMES} du selv vælger</span></div>
        <div class="cmp-r" role="row"><span class="k">Dagens status</span><span>–</span><span class="pro">Én gang om dagen, også uden nyt</span></div>
        <div class="cmp-r" role="row"><span class="k">Annoncer</span><span>Kan forekomme</span><span class="pro">Ingen <i class="soon">kommer</i></span></div>
      </div>`;
  const betaProCard = () => `<details class="more beta-card"><summary><span class="pro-tag">PRO</span> Du har alle Pro-funktioner gratis til ${BETA_END}</summary><p class="small">Bagefter kan du vælge den gratis version eller Pro for 49 kr. om året. Kort og status er gratis for alle.</p>${proBetaList()}</details>`;
  function proTeaser() {
    const v = store("fs.varsel");
    if (vtok()) return `<a class="pro-card" href="#/min-side"><span class="pro-tag">Varsler · gratis til ${BETA_END}</span><b>🔔 Dine varsler er slået til</b><span>${esc(((v && v.omr) || []).join(", "))} · Tryk for at se og ændre.</span></a>`;
    if (v) return `<a class="pro-card" href="#/pro"><span class="pro-tag">Varsler · gratis til ${BETA_END}</span><b>🔔 Du får varsler på ${esc(v.email)}</b><span>${esc((v.omr || []).join(", "))} · Tryk for at ændre.</span></a>`;
    const ps = store("fs.push");
    if (ps) return `<a class="pro-card" href="#/pro"><span class="pro-tag">Push · gratis til ${BETA_END}</span><b>🔔 Push er slået til</b><span>${esc((ps.omr || []).join(", "))} · <u>Få beskederne på mail også</u> – virker selv hvis push stopper.</span></a>`;
    return `<a class="pro-card" href="#/pro" data-pro="forside"><span class="pro-tag">Nyt · gratis til ${BETA_END}</span>
      <b>🔔 Få besked om saltning og glatføre</b><span>Slip for at tjekke appen. Få besked som push eller mail (eller begge), når der saltes, når kommunen melder glatføre, og kl. 05.30, hvis vejen kræver ekstra opmærksomhed.</span></a>`;
  }
  function viewPro(pre) {
    if (vtok()) { setTimeout(() => { location.hash = "#/min-side"; }, 0); return `<div class="skel"></div>`; }
    const v = store("fs.varsel");
    const chosen = new Set(v ? v.omr : myAreas());
    if (pre) chosen.add(pre);
    const list = [...new Set([...(v ? v.omr : []), ...myAreas(), ...(pre ? [pre] : []), ...(HERE && HERE.kommune ? [HERE.kommune] : [])])];
    const opts = list.map((n, i) => `<label class="chk"><input type="checkbox" name="omr" value="${esc(n)}"${chosen.has(n) ? " checked" : ""}> <span>${esc(n === STATSVEJE ? "Statsveje (motorveje m.m.)" : n)}${i >= FREE_AREAS ? PRO_TAG : ""}</span></label>`).join("");
    return `<div class="prose"><span class="pro-tag">Gratis til ${BETA_END}</span><h1>Få besked om saltning og glatføre</h1>
      <p class="lead">Vi holder øje med vejene for dig og giver besked, når der saltes, og når kommunen melder glatføre i dine områder.</p></div>
      <div class="how-pick" aria-label="Vælg hvordan du vil have besked"><button type="button" data-go="push"><b>🔔 Push</b><span>Direkte på telefonen</span></button><button type="button" data-go="mail"><b>✉️ Mail</b><span>Virker på alle telefoner</span></button><button type="button" data-go="begge"><b>Begge dele</b><span>Mest sikkert</span></button></div>
      <p class="small how-note">Tryk på det, du vil have – eller begge. Du kan altid ændre det senere.</p>
      <!-- 26. dec.: siden her linkede ingen steder til FAQ'ens gode svar om varsler (fx push, der ikke virker på
           pc, og om vi sælger data) – man skulle selv finde dem under "Om data" (audit-fund #8, Thomas, 26. dec.). -->
      <p class="small">Spørgsmål undervejs? Se <a href="#/faq">Spørgsmål og svar om varsler, push og privatliv</a>.</p>
      ${pushBox(pre)}
      <section class="mail-sec" id="mailSec"><h2>✉️ Besked på mail</h2>
      <p class="small">Virker på alle telefoner og computere, også uden at installere noget. Mail er også dit sikkerhedsnet, hvis push bliver slået fra.</p>
      ${store("fs.push") && !v ? `<div class="notice">Du har allerede push. <b>Tilføj også din mail herunder</b>, så får du besked, uanset hvad der sker med din telefon.</div>` : ""}
      ${v && !v.ok ? `<div class="notice">Vi har sendt en mail til ${esc(v.email)}. <b>Klik på linket i mailen</b> for at slå varslerne til eller gemme dine ændringer (tjek evt. spam).</div>` : ""}
      ${v && v.ok ? `<div class="notice">Dine varsler er gemt for ${esc(v.email)}. Du kan ændre dem herunder.</div>` : ""}
      <form class="pro-form" id="proForm" novalidate>
        <label>Hvordan kommer du rundt?</label>
        <div class="ut-opts">${typeChoices(store("fs.type") || [])}</div>
        <label>Områder du vil have mail for</label>
        ${list.length ? `<div class="chks">${opts}</div>${list.length > FREE_AREAS ? proAreaNote() : ""}` : `<p class="small">Du har ikke valgt nogen områder endnu.</p>`}
        <a class="small" href="#/vaelg">+ Vælg flere områder</a>
        <label>Hvad vil du have besked om?</label>
        ${varselFelter("al", v || (store("fs.push") || {}).opt || { glat: true, saltes: true, dage: 7 })}
        <label for="proEmail">Din e-mail</label>
        <input class="search" id="proEmail" type="email" autocomplete="email" required placeholder="navn@eksempel.dk" value="${v ? esc(v.email) : ""}">
        <input type="text" name="website" id="proHp" tabindex="-1" autocomplete="off" class="hp" aria-hidden="true">
        <label class="chk"><input type="checkbox" id="proOk"${v ? " checked" : ""}> <span>Ja, send mig varsler fra FindSalt. Hver mail har et link til at afmelde.</span></label>
        <label class="chk"><input type="checkbox" id="proLod"> <span>🎁 Vær også med i lodtrækningen om et års gratis Pro (hver måned til og med april). Frivilligt – vi bruger kun din e-mail til lodtrækningen.</span></label>
        <!-- 26. dec.: at mailen kræver et klik på et bekræftelseslink stod før kun i teksten EFTER man havde
             trykket send – man opdagede det altså først, når man allerede ventede på en mail, der ikke virkede
             endnu (audit-fund #5, Thomas, 26. dec.). Sat ind her, så det er forventet, inden man trykker. -->
        <p class="small follow">Du får et bekræftelseslink på mail – varslerne starter først, når du klikker på det.</p>
        <button class="btn primary block" type="submit">${v ? "Gem ændringer" : "✉️ Send mig varsler på mail"}</button>
        <p class="small" id="proMsg" role="status"></p>
        <p class="small">Allerede tilmeldt? <a href="#/min-side">Gå til Min side</a>.</p>
        <p class="small">Vi gemmer kun din e-mail og dine valg på vores egen server for at sende varslerne, og vi deler dem ikke. "Ingen saltning" betyder, at der ikke er registreret en saltning – ikke at vejen er fri for salt. Læs mere under <a href="#/faq">Spørgsmål og svar</a>.</p>
      </form></section>
      <h2>FindSalt.dk Pro – gratis til ${BETA_END}</h2>
      ${proBetaList()}`;
  }
  // ---------- Push på telefonen (egen server, ingen tredjepart) ----------
  const PUSH_URL_DEFAULT = "https://findsalt-push.thomas-ff0.workers.dev";
  const pushUrl = () => (CFG && CFG.push && CFG.push.url) || PUSH_URL_DEFAULT;
  const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  function b64uToBytes(s) { const p = "=".repeat((4 - (s.length % 4)) % 4); const b = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(b, (c) => c.charCodeAt(0)); }
  function pushBox(pre) {
    const ps = store("fs.push");
    const head = `<section class="push-box" id="pushBox"><h2>🔔 Besked direkte på telefonen</h2>`;
    // 26. dec. (fejl fra 00 Overblik, Thomas' iPhone): sw/PushManager/Notification findes i Safari's DOM på
    // iPhone/iPad, også når siden IKKE er lagt på hjemmeskærmen – men Apple tillader først selve push-tilmeldingen,
    // når den kører som en hjemmeskærms-webapp (standalone). Uden det gate viste vi "Slå push til"-knappen, den så
    // ud til at virke, og fejlede først inde i selve tilmeldingen med en uforklaret "Det lykkedes ikke."
    if (!pushSupported() || (isIOS() && !isStandalone())) {
      return head + (isIOS() && !isStandalone()
        ? `<p>Få push-beskeder om saltning og glatføre direkte på din mobil – både på iPhone og Android. Læg FindSalt.dk på hjemmeskærmen, åbn den derfra, og slå push til.</p><a class="btn block" href="#/installer">Se her hvordan</a>`
        : `<p>Din browser kan ikke modtage push. Brug mail herunder i stedet – det virker på alle telefoner.</p>`) + `</section>`;
    }
    if (Notification.permission === "denied") { if (!window._pushDenTracked) { window._pushDenTracked = 1; track("Push", "blokeret", "browser"); } return head + `<p><b>Din browser blokerer beskeder fra FindSalt.dk.</b> Det er helt almindeligt, især på pc og Mac. Du kan i stedet få <a href="#/pro">besked på mail</a>, som virker uden tilladelser.</p>
      <details class="more"><summary>Vil du hellere have push? Sådan slår du det til</summary>
        <ol class="steps"><li>Tryk på låsen (eller ikonet) ved siden af adressen øverst i browseren.</li><li>Sæt <b>Beskeder</b> til <b>Tillad</b>, og genindlæs siden.</li><li>På Mac: åbn <b>Systemindstillinger → Notifikationer</b>, find din browser (fx Google Chrome), og tillad notifikationer. Tjek at Fokus (Forstyr ikke) ikke er slået til.</li></ol>
      </details></section>`; }
    // Thomas (15. dec., "friske øjne" – polish-runde): når man allerede er logget ind, og kontoen allerede har
    // push-indstillinger (valgt ovenfor under "Dine områder"/"Push-varsler"), skal denne boks IKKE spørge om
    // e-mail eller områder/indstillinger igen – det var ren duplikering af den samme information to steder.
    // Her er boksen kun selve til/fra/test-mekanikken for DENNE specifikke enhed.
    const loggedP0 = (vtok() && MINE && MINE.push && MINE.push[0]) || null;
    if (loggedP0) {
      if (!ps) return head + `<p class="small">Push er sat op på <b>${esc(MINE.email)}</b>${MINE.push.length > 1 ? " på " + MINE.push.length + " andre enheder" : " på en anden enhed"}. Slå det til her også – det bruger de samme områder og indstillinger, som du lige har valgt ovenfor.</p>
        <div class="row"><button class="btn primary block" id="pushOnSame" type="button">Slå push til på denne enhed</button></div>
        <p class="small" id="pushMsg" role="status"></p></section>`;
      return head + `<p class="small">Push er slået til på denne enhed. Områder og indstillinger styres ovenfor under "Push-varsler".</p>
        <div class="row"><button class="btn" id="pushTest" type="button">Send en test</button><button class="btn" id="pushOff" type="button">Slå push fra her</button></div>
        <p class="small" id="pushMsg" role="status"></p></section>`;
    }
    const t = userTypes();
    const o = ps ? ps.opt : harValg(store("fs.varsel")) ? store("fs.varsel") : { glat: !mcOnly(), saltes: t.includes("mc"), morgen: true };
    const omr = ps ? ps.omr.filter((n) => myAreas().includes(n)) : [...new Set([...myAreas(), ...(pre ? [pre] : []), ...(HERE && HERE.kommune ? [HERE.kommune] : [])])];
    const all = ps ? myAreas() : [...new Set([...myAreas(), ...(pre ? [pre] : []), ...(HERE && HERE.kommune ? [HERE.kommune] : [])])];
    const chk = (id, on, txt) => `<label class="chk"><input type="checkbox" id="${id}"${on ? " checked" : ""}> <span>${txt}</span></label>`;
    // Kender vi allerede e-mailen (logget ind), spørger vi ikke om den igen – kun den anonyme push-først-vej beder om den.
    const vMail = (vtok() && MINE) ? MINE.email : "";
    const pushEmail = vMail || (ps && ps.email) || (store("fs.varsel") && store("fs.varsel").email) || "";
    return head + `<p class="small">${ps ? "Push er slået til på denne enhed." : `Gratis til ${BETA_END}. Virker på Android, pc og iPhone (fra hjemmeskærmen).`}</p>
      <div class="pro-form">
        ${vMail ? `<input type="hidden" id="pushEmail" value="${esc(vMail)}">` : `
        <label for="pushEmail">Din e-mail</label>
        <p class="small follow">Så vi kan kontakte dig, hvis push holder op med at virke på din telefon.</p>
        <input class="search" id="pushEmail" type="email" autocomplete="email" required placeholder="navn@eksempel.dk" value="${esc(pushEmail)}">`}
        <label>${ps ? "Hvilke af dine områder får du <b>push</b> om?" : "Områder du vil have push for"}</label>
        <p class="small follow">${ps ? `Listen følger <a href="#/vaelg">Mine områder</a> – ret den dér.` : "Områderne bliver også føjet til Mine områder."}</p>
        ${all.length > FREE_AREAS ? proAreaNote() : ""}
        ${all.length ? `<div class="chks">${all.map((n) => chk("po_" + slug(n), omr.includes(n), esc(n === STATSVEJE ? "Statsveje (motorveje m.m.)" : n) + (all.indexOf(n) >= FREE_AREAS ? PRO_TAG : "")).replace('type="checkbox"', `type="checkbox" name="pomr" value="${esc(n)}"`)).join("")}</div>` : `<p class="small">Vælg først dine områder. <a href="#/vaelg">Vælg områder</a></p>`}
        <label>Hvad vil du have besked om?</label>
        ${varselFelter("p", o)}
        <div class="row">${ps ? `<button class="btn primary" id="pushSave" type="button">Gem</button><button class="btn" id="pushTest" type="button">Send en test</button><button class="btn" id="pushOff" type="button">Slå push fra</button>` : `<button class="btn primary block" id="pushOn" type="button">Slå push til</button>`}</div>
        <p class="small" id="pushMsg" role="status"></p>
        ${ps && !store("fs.varsel") && !vtok() ? `<div class="add-mail"><b>✉️ Få beskederne på mail også</b><span>Push virker kun på denne telefon. Mail er en ekstra kanal, der bliver ved med at virke, selv hvis push stopper, og vi kan skrive til dig, når sæsonen starter.</span><a class="btn primary block" href="#/pro" id="addMail">Tilføj mail-varsler</a></div>` : ""}
      </div></section>`;
  }
  // kunOmr: kun områderne ændres – push-motoren beholder brugerens øvrige valg (de kan være ændret på en anden enhed).
  async function pushRegister(opts, kunOmr) {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      if (kunOmr) { opts = Object.assign({}, (store("fs.push") || {}).opt, opts); kunOmr = false; }   // nyt abonnement: send alle valg med
      const k = await fetch(pushUrl() + "?a=key").then((r) => r.json());
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(k.key) });
    }
    const r = await fetch(pushUrl() + "?a=abonner", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ sub: sub.toJSON(), omr: opts.omr, email: opts.email }, kunOmr ? {} : valgAf(opts))) }).then((x) => x.json());
    if (!r.ok) throw new Error(r.fejl || "fejl");
    store("fs.push", { omr: opts.omr, email: opts.email, opt: kunOmr ? (store("fs.push") || {}).opt : valgAf(opts), id: r.id });
    return sub;
  }
  function bindPush() {
    const box = $("#pushBox"); if (!box) return;
    const ps0 = store("fs.push");
    if (ps0 && myAreas().length) { const gone = (ps0.omr || []).filter((n) => !myAreas().includes(n)); if (gone.length) syncAlerts([], gone); }
    const msg = (t) => { const m = $("#pushMsg"); if (m) m.textContent = t; };
    const read = () => Object.assign({ omr: [...box.querySelectorAll('input[name="pomr"]:checked')].map((i) => i.value), email: (($("#pushEmail") || {}).value || "").trim() }, varselLaes("p"));
    const go = async (btn, first) => {
      const o = read();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) return msg("Skriv en gyldig e-mailadresse.");
      if (!o.omr.length) return msg("Vælg mindst ét område.");
      const mangler = varselMangler(o); if (mangler) return msg(mangler);
      btn.disabled = true; msg(first ? "Spørger om lov til beskeder …" : "Gemmer …");
      try {
        if (first && (await Notification.requestPermission()) !== "granted") { btn.disabled = false; track("Push", "afvist", "browser"); return msg("Du sagde nej til beskeder. Du kan altid slå dem til igen, eller få besked på mail i stedet (se Besked på mail)."); }
        await pushRegister(o); addAreasQuiet(o.omr);
        track("Push", first ? "slået til" : "ændret", o.omr.join(", "));
        const v = $("#pushBox"); if (v) { v.outerHTML = pushBox(); bindPush(); }
        const m2 = $("#pushMsg"); if (m2) m2.textContent = first ? "Push er slået til. Tryk \"Send en test\" for at se, hvordan det ser ud." : "Gemt.";
      } catch (e) { fejl(errType(e), "push slå til/gem"); btn.disabled = false; msg("Det lykkedes ikke. Prøv igen om lidt."); }
    };
    const on = $("#pushOn"); if (on) on.addEventListener("click", () => go(on, true));
    const sv = $("#pushSave"); if (sv) sv.addEventListener("click", () => go(sv, false));
    // Logget ind, kontoen har allerede push-indstillinger (valgt ovenfor) – slå push til på DENNE enhed med ét klik,
    // uden at spørge om e-mail/områder/indstillinger igen (samme data som MINE.push[0]).
    const same = $("#pushOnSame"); if (same) same.addEventListener("click", async () => {
      const p0 = MINE && MINE.push && MINE.push[0]; if (!p0) return;
      same.disabled = true; msg("Spørger om lov til beskeder …");
      try {
        if ((await Notification.requestPermission()) !== "granted") { same.disabled = false; track("Push", "afvist", "browser"); return msg("Du sagde nej til beskeder. Du kan altid slå dem til igen."); }
        const o = Object.assign({ omr: p0.omr, email: MINE.email }, valgAf(p0));
        await pushRegister(o);
        track("Push", "slået til (samme konto)", o.omr.join(", "));
        const v = $("#pushBox"); if (v) { v.outerHTML = pushBox(); bindPush(); }
        const m2 = $("#pushMsg"); if (m2) m2.textContent = "Push er slået til på denne enhed.";
      } catch (e) { fejl(errType(e), "push slå til (samme)"); same.disabled = false; msg("Det lykkedes ikke. Prøv igen om lidt."); }
    });
    const ts = $("#pushTest"); if (ts) ts.addEventListener("click", async () => {
      ts.disabled = true; msg("Sender …");
      try {
        const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
        if (!sub) { store("fs.push", null); msg("Push er ikke slået til længere. Slå det til igen."); return; }
        const r = await fetch(pushUrl() + "?a=test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).then((x) => x.json());
        if (!r.ok) fejl(r.fejl === "for mange" ? "grænse" : "fejl", "push test");
        msg(r.ok ? "Sendt – beskeden kommer om få sekunder." : r.fejl === "for mange" ? "Højst 3 test i timen." : "Det lykkedes ikke at sende.");
      } catch (e) { fejl("fejl", "push test"); msg("Det lykkedes ikke at sende."); }
      ts.disabled = false;
    });
    const off = $("#pushOff"); if (off) off.addEventListener("click", async () => {
      try {
        const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
        if (sub) { await fetch(pushUrl() + "?a=stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe(); }
      } catch (e) { /* ignorer */ }
      store("fs.push", null); track("Push", "slået fra", "");
      const v = $("#pushBox"); if (v) { v.outerHTML = pushBox(); bindPush(); }
    });
  }
  // Thomas (15. dec.): "Avanceret" og "Nulstil indstillinger" var to separate, dobbelt-indlejrede "klap ud"-bokse
  // lige efter hinanden (ikke ligetil). resetRow() er selve knap-rækken, genbrugt to steder:
  // (1) standalone resetBox() til den anonyme/indlæsnings-visning (ingen konto at slette der), og
  // (2) samlet INDE i "Avanceret" (kun én klap ud-boks i alt) når man er logget ind, se viewMine() nedenfor.
  const resetRow = () => `<div class="row" id="resetRow"><button class="btn" id="resetAsk" type="button">Nulstil indstillinger</button></div>`;
  const resetBox = () => `<details class="more reset-box" id="resetBox"><summary>Nulstil indstillinger</summary><p class="small">Fjerner dine områder, brugertype og valg på denne enhed og slår push fra her. Mailtilmelding afmelder du med linket i mailen.</p>${resetRow()}</details>`;
  function showFreshInfo() { let n = $("#freshInfo"); if (n) { n.remove(); return; } n = document.createElement("div"); n.id = "freshInfo"; n.className = "fresh-info"; n.textContent = "FindSalt tjekker data hvert 10. minut i vintersæsonen. Vejdirektoratet udgiver kun ny data, når der sker noget, så deres tid kan være flere timer gammel uden at være en fejl. Efter " + SOURCE_STALE_H + " timer uden nyt viser vi status som ukendt."; document.body.appendChild(n); setTimeout(() => n.remove(), 9000); }
  document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest("#mFresh")) showFreshInfo(); });
  function bindReset() {
    const box = $("#resetRow"); if (!box) return;
    const ask = $("#resetAsk");
    ask.addEventListener("click", () => {
      box.innerHTML = '<span class="small">Er du sikker?</span><button class="btn primary" id="resetYes" type="button">Ja, nulstil</button><button class="btn" id="resetNo" type="button">Annuller</button>';
      $("#resetNo").addEventListener("click", () => { box.outerHTML = resetRow(); bindReset(); });
      $("#resetYes").addEventListener("click", async () => {
        try {
          if ("serviceWorker" in navigator && "PushManager" in window) {
            const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
            if (sub) { await fetch(pushUrl() + "?a=stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe(); }
          }
        } catch (e) { /* ignorer */ }
        track("Indstillinger", "nulstillet", "");
        try { Object.keys(localStorage).filter((k) => k.indexOf("fs.") === 0 && k !== "fs.notrack").forEach((k) => localStorage.removeItem(k)); sessionStorage.clear(); } catch (e) { /* privat tilstand */ }
        location.hash = "#/"; location.reload();
      });
    });
  }
  function bindPro() {
    track("Pro", "vist", route().arg || "side");
    // 29. dec. (tragt før lanceringen lørdag): "3 Formular aabnet" = trin 3 i tragten, fyret én gang pr. besøg,
    // første gang tilmeldingssiden (#/pro, push og/eller mail) åbnes.
    try { if (!sessionStorage.getItem("fs.funnel3")) { sessionStorage.setItem("fs.funnel3", "1"); track("Tragt", "3 Formular aabnet", route().arg || "side"); } } catch (e) { /* privat tilstand */ }
    bindPush();
    document.querySelectorAll(".how-pick button").forEach((b) => b.addEventListener("click", () => {
      const go = b.dataset.go, tgt = go === "mail" ? $("#mailSec") : $("#pushBox");
      if (tgt) tgt.scrollIntoView({ behavior: "smooth", block: "start" });
      if (go === "mail") setTimeout(() => { const e = $("#proEmail"); if (e) e.focus({ preventScroll: true }); }, 400);
      if (go === "begge") { const n = $(".how-note"); if (n) n.textContent = "Slå først push til her – og tilføj så din mail længere nede."; }
    }));
    const f = $("#proForm");
    if (!f) return;
    bindTypeButtons(f);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pt = pickedTypes(f); if (pt.length) { saveTypes(pt, !store("fs.typeAsked")); store("fs.typeAsked", true); }
      const msg = $("#proMsg");
      const email = $("#proEmail").value.trim(), ok = $("#proOk").checked;
      const omr = [...f.querySelectorAll('input[name="omr"]:checked')].map((i) => i.value);
      const valg = varselLaes("al"), mangler = varselMangler(valg);
      if (!omr.length) { msg.textContent = "Vælg mindst ét område."; return; }
      if (mangler) { msg.textContent = mangler; return; }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg.textContent = "Skriv en gyldig e-mailadresse."; return; }
      if (!ok) { msg.textContent = "Sæt hak, så vi må skrive til dig."; return; }
      const btn = f.querySelector("button[type=submit]"); btn.disabled = true; msg.textContent = "Sender …";
      try {
        const url = (CFG && CFG.varsler && CFG.varsler.url) || ALERT_URL_DEFAULT;
        const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.assign({ email, samtykke: true, omraader: omr, lod: !!($("#proLod") && $("#proLod").checked), website: $("#proHp").value }, valg)) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.fejl || r.status);
        const was = store("fs.varsel");
        store("fs.varsel", Object.assign({ email, omr, ok: false }, valg)); addAreasQuiet(omr);
        // "tilmeldt" sendes IKKE herfra længere (26. dec. 2026): denne hændelse skete ved selve
        // formular-afsendelsen, før e-mailen er bekræftet, og blev ofte slugt af ad-blockere (matomo.js er
        // en af de mest almindelige ting de blokerer) – nogle rigtige, bekræftede tilmeldinger manglede
        // derfor helt i Matomo/widgetten. "Varsel → tilmeldt" sendes nu i stedet fra serveren
        // (server/varsler.php, ?a=bekraeft), netop når linket i mailen rent faktisk bekræftes. Et rent
        // formular-tryk tælles her som "formular sendt", til funnel-indsigt, uden at blande sig med tallet.
        track("Varsel", was ? "ændret" : "formular sendt", omr.join(", "));
        render(); window.scrollTo(0, 0);
      } catch (err) {
        fejl(errType(err), "mail-tilmelding");
        btn.disabled = false;
        msg.textContent = err && err.message === "for mange" ? "For mange forsøg. Prøv igen om en time." : "Det lykkedes ikke at sende. Prøv igen om lidt.";
      }
    });
  }


  // ---------- Feedback (testperioden) – #/feedback eller #/feedback/<kilde>, fx #/feedback/bmw-nordsjaelland ----------
  function scale(name, lo, hi, extra) {
    return `<div class="fb-scale" role="radiogroup">${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="${name}" value="${n}"><span>${n}</span></label>`).join("")}</div>
      <div class="fb-ends"><span>1 = ${lo}</span><span>5 = ${hi}</span></div>${extra || ""}`;
  }
  // Testudgaven af feedback: #/feedback/test-mc, test-bil, test-cykel – svar pr. opgave (Ja / Delvist / Nej)
  const TESTOPG = {
    "test-mc": { type: "mc", navn: "motorcyklist", opg: [
      "Find dit område, og se om der er saltet i dag.",
      "Tryk på en vej, og find ud af, hvornår den sidst er saltet.",
      "Find ud af, om kommunen har meldt glatføre i dit område.",
      "Find et sted uden oplysninger om saltning – og vurdér, om du kan stole på kortet dér.",
      "Brug siden til at afgøre: Ville du tage motorcyklen ud nu?"] },
    "test-bil": { type: "bil", navn: "bilist", opg: [
      "Se vejforholdene omkring din bopæl.",
      "Tilføj et område, hvor du ofte kører, og se status dér.",
      "Find ud af, om der er meldt glatføre i dit område.",
      "Se, om de større veje (statsveje og motorveje) er saltet.",
      "Find et sted, hvor der mangler oplysninger – og vurdér, hvad det betyder."] },
    "test-cykel": { type: "cykel", navn: "cyklist", opg: [
      "Se, om der er saltet i dit område.",
      "Find ud af, om der er meldt glatføre i dit område.",
      "Tjek et andet område, hvor du cykler.",
      "Find et sted, hvor der ikke er oplysninger – og vurdér, hvad det betyder.",
      "Brug siden til at afgøre: Ville du cykle nu?"] },
  };
  function viewTestFeedback(kilde) {
    const T = TESTOPG[kilde];
    const lbl = (n) => ["Ja – det gik fint", "Delvist – det var lidt svært", "Nej – det lykkedes ikke"][n];
    const opg = T.opg.map((x, i) => `<fieldset class="tst-opg"><legend><b>Opgave ${i + 1}.</b> ${esc(x)}</legend>
        <div class="chks">${["ja", "delvist", "nej"].map((v, n) => `<label class="chk"><input type="radio" name="opg${i}" value="${v}"> <span>${lbl(n)}</span></label>`).join("")}</div>
        <input class="search" id="opgK${i}" type="text" maxlength="500" placeholder="Kort kommentar (frivillig)" aria-label="Kommentar til opgave ${i + 1}"></fieldset>`).join("");
    return `<div class="prose"><span class="pro-tag">Feedback</span><h1>Tak fordi du prøver FindSalt.dk</h1>
      <p class="lead">Du har fået fem små opgaver som ${esc(T.navn)}. Prøv dem på siden, og svar her bagefter. Det tager ca. 5 minutter. Der er ingen forkerte svar.</p></div>
      <form class="pro-form fb-form" id="fbForm" novalidate>
        <input type="hidden" id="fbTest" value="${esc(kilde)}">
        ${opg}
        <label for="fbSvaer">Hvad var svært eller uklart?</label><textarea class="search fb-txt" id="fbSvaer" rows="3" maxlength="1500"></textarea>
        <label for="fbSavnet">Hvad savnede du?</label><textarea class="search fb-txt" id="fbSavnet" rows="3" maxlength="1500"></textarea>
        <label>Ville du bruge siden i vinter?</label>
        <div class="chks">${[["ja", "Ja"], ["maaske", "Måske"], ["nej", "Nej"]].map(([v, x]) => `<label class="chk"><input type="radio" name="vinter" value="${v}"> <span>${x}</span></label>`).join("")}</div>
        <label>Din samlede vurdering af FindSalt.dk</label>${scale("samlet", "meget dårlig", "rigtig god")}
        <label>Vil du være med i lodtrækningen om et års gratis Pro?</label>
        <div class="chks"><label class="chk"><input type="radio" name="lod" value="ja"> <span>Ja tak</span></label><label class="chk"><input type="radio" name="lod" value="nej"> <span>Nej tak</span></label></div>
        <div id="fbLod" hidden>
          <label for="fbEmail">Din e-mail</label>
          <input class="search" id="fbEmail" type="email" autocomplete="email" placeholder="navn@eksempel.dk">
          <label class="chk"><input type="checkbox" id="fbMaa"> <span>Må vi også skrive til dig om FindSalt.dk? (frivilligt)</span></label>
          <p class="small">Vi trækker lod hver måned til og med april – første gang 1. februar 2027 og sidste gang 1. maj 2027. Du er med i alle lodtrækningerne, til du vinder. Din e-mail bruges kun til lodtrækningen, medmindre du sætter hak ovenfor.</p>
        </div>
        <input type="text" id="fbHp" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
        <input type="hidden" id="fbKilde" value="${esc(kilde)}">
        <button class="btn primary block" type="submit">Send mine svar</button>
        <p class="small" id="fbMsg" role="status"></p>
      </form>`;
  }
  function viewFeedback(kilde) {
    if (store("fs.fbSent")) {
      setTimeout(() => { const x = $("#fbAgain"); if (x) x.addEventListener("click", () => { unstore("fs.fbSent"); render(); }); }, 0);
      return `<div class="prose"><h1>Tak for din feedback</h1><p class="lead">Vi har fået dit svar. Har du mere på hjerte, er du velkommen til at sende igen.</p><p><button class="btn" id="fbAgain" type="button">Send ny feedback</button> <a class="btn" href="#/">Til forsiden</a></p></div>`;
    }
    if (TESTOPG[kilde]) return viewTestFeedback(kilde);
    const t = store("fs.type") || [];
    return `<div class="prose"><span class="pro-tag">Feedback</span><h1>Hjælp os med at gøre FindSalt.dk bedre</h1>
      <p class="lead">Det tager 1–2 minutter. Alle spørgsmål er frivillige – og du kan være med i lodtrækningen om et års gratis FindSalt.dk Pro.</p></div>
      <form class="pro-form fb-form" id="fbForm" novalidate>
        <label>1. Er du motorcyklist, bilist eller cyklist?</label><p class="small follow">Sæt gerne flere kryds.</p>
        <div class="ut-opts">${typeChoices(t)}</div>
        <label>2. Hvad er din samlede vurdering af FindSalt.dk?</label>${scale("samlet", "meget dårlig", "rigtig god")}
        <label>3. Hvor værdifuldt er det for dig at få besked, når der saltes eller er glatføre i dine områder?</label>${scale("varsler", "slet ikke værdifuldt", "meget værdifuldt")}
        <label>4. Hvor sandsynligt er det, at FindSalt.dk bliver dit faste tjek af vejen, før du kører?</label>${scale("fast_tjek", "meget usandsynligt", "meget sandsynligt")}
        <label>5. Hvor sandsynligt er det, at du vil anbefale FindSalt.dk til en ven?</label>${scale("anbefale", "meget usandsynligt", "meget sandsynligt")}
        <label>6. Hvor sandsynligt er det, at du vil betale 49 kr. om året for FindSalt.dk Pro?</label>
        <p class="small follow">Pro: push-beskeder om saltning og glatføre, så mange områder du vil, eget tidspunkt for morgenvarslet og ingen reklamer. Kort og status forbliver gratis.</p>
        ${scale("betale", "meget usandsynligt", "meget sandsynligt")}
        <label for="fbBedst">7. Hvad var du mest tilfreds med?</label><textarea class="search fb-txt" id="fbBedst" rows="3" maxlength="1500"></textarea>
        <label for="fbBedre">8. Hvad skal laves bedre?</label><textarea class="search fb-txt" id="fbBedre" rows="3" maxlength="1500"></textarea>
        <label for="fbTilfoej">9. Hvad skal tilføjes?</label><textarea class="search fb-txt" id="fbTilfoej" rows="3" maxlength="1500"></textarea>
        <label>10. Vil du være med i lodtrækningen om et års gratis Pro?</label>
        <div class="chks"><label class="chk"><input type="radio" name="lod" value="ja"> <span>Ja tak</span></label><label class="chk"><input type="radio" name="lod" value="nej"> <span>Nej tak</span></label></div>
        <div id="fbLod" hidden>
          <label for="fbEmail">Din e-mail</label>
          <input class="search" id="fbEmail" type="email" autocomplete="email" placeholder="navn@eksempel.dk">
          <label class="chk"><input type="checkbox" id="fbMaa"> <span>Må vi også skrive til dig om FindSalt.dk? (frivilligt)</span></label>
          <p class="small">Vi trækker lod hver måned til og med april – første gang 1. februar 2027 og sidste gang 1. maj 2027. Du er med i alle lodtrækningerne, til du vinder. Vinderen får besked på mail og et års gratis FindSalt.dk Pro. Din e-mail bruges kun til lodtrækningen, medmindre du sætter hak ovenfor.</p>
        </div>
        <input type="text" id="fbHp" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
        <input type="hidden" id="fbKilde" value="${esc(kilde || "")}">
        <button class="btn primary block" type="submit">Send feedback</button>
        <p class="small" id="fbMsg" role="status"></p>
      </form>`;
  }
  function bindFeedback() {
    const f = $("#fbForm"); if (!f) return;
    track("Feedback", "vist", $("#fbKilde").value || "app");
    const isTest = !!$("#fbTest");
    if (!isTest) bindTypeButtons(f);
    f.querySelectorAll('input[name="lod"]').forEach((i) => i.addEventListener("change", () => { $("#fbLod").hidden = i.value !== "ja" || !i.checked; }));
    const val = (n) => { const i = f.querySelector(`input[name="${n}"]:checked`); return i ? i.value : null; };
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("#fbMsg"), lod = val("lod") === "ja", email = $("#fbEmail").value.trim();
      if (lod && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg.textContent = "Skriv din e-mail for at være med i lodtrækningen – eller vælg \"Nej tak\"."; return; }
      const tk = isTest ? $("#fbTest").value : "";
      const body = { handling: "feedback", typer: isTest ? [TESTOPG[tk].type] : pickedTypes(f), samlet: val("samlet"), varsler: val("varsler"), fast_tjek: val("fast_tjek"),
        anbefale: val("anbefale"), betale: val("betale"), bedst: isTest ? "" : $("#fbBedst").value, bedre: isTest ? "" : $("#fbBedre").value, tilfoej: isTest ? "" : $("#fbTilfoej").value,
        email: lod ? email : "", maa_skrive: lod && $("#fbMaa").checked, kilde: $("#fbKilde").value, omr: myAreas(),
        enhed: (isIOS() ? "iPhone" : /Android/i.test(navigator.userAgent) ? "Android" : "pc") + (isStandalone() ? " app" : " browser"),
        version: ((document.querySelector('script[src*="app.js"]') || {}).src || "").replace(/.*v=/, ""), website: $("#fbHp").value };
      if (isTest) {
        body.opg = TESTOPG[tk].opg.map((_, i) => ({ s: val("opg" + i) || "", k: $("#opgK" + i).value }));
        body.svaer = $("#fbSvaer").value; body.savnet = $("#fbSavnet").value; body.vinter = val("vinter") || "";
        if (!body.opg.some((o) => o.s || o.k.trim()) && !body.svaer.trim() && !body.savnet.trim()) { msg.textContent = "Svar gerne på mindst én opgave."; return; }
      } else
      if (!body.samlet && !body.fast_tjek && !body.anbefale && !body.betale && !body.bedst.trim() && !body.bedre.trim() && !body.tilfoej.trim()) { msg.textContent = "Svar gerne på mindst ét spørgsmål."; return; }
      const btn = f.querySelector("button[type=submit]"); btn.disabled = true; msg.textContent = "Sender …";
      try {
        const r = await fetch(alertUrl(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.fejl || r.status);
        store("fs.fbSent", new Date().toISOString());
        track("Feedback", "sendt", body.kilde || "app");
        $("#view").innerHTML = `<div class="prose"><h1>Tak for din feedback!</h1><p class="lead">Den hjælper os med at gøre FindSalt.dk bedre.${lod ? ` Du er med i de månedlige lodtrækninger til og med 1. maj 2027.` : ""}</p><p><a class="btn" href="#/">Til forsiden</a></p></div>`;
        window.scrollTo(0, 0);
      } catch (err) {
        fejl(errType(err), "feedback");
        btn.disabled = false;
        msg.textContent = err && err.message === "for mange" ? "For mange forsøg. Prøv igen om en time." : "Det lykkedes ikke at sende. Prøv igen om lidt.";
      }
    });
  }
  const fbCard = () => `<section class="fb-card gift"><p><b>💬 Giv feedback – vind et års gratis Pro</b><br>Svar på vores feedback-formular (10 hurtige spørgsmål, 2 min) og vær med i lodtrækningen – vi trækker lod hver måned til og med april. Din mening former appen.</p><a class="btn primary block" href="#/feedback">Ja, jeg vil være med</a></section>`;

  // ---------- Min side (login via link i mail – ingen adgangskode) ----------
  let MINE = null; // {email, omr, saltes, dage} hentet fra serveren
  // 29. dec. (Mimiq-test): "Log ud" (mineOut2/logUd) afslutter kun login-sessionen – push skal fortsætte med at
  // virke, så fs.push/fs.varsel (og den e-mail de husker) rydes bevidst IKKE af et almindeligt log ud (det kræver
  // i stedet "Log ud på denne enhed"). Men det betød, at e-mailen straks dukkede op igen lige efter log ud, som
  // "Registreret på denne enhed med …" – forvirrende, da man lige har logget ud. Flaget skjuler den linje i det
  // ene render, der følger umiddelbart efter et log ud; dukker man siden op på Min side igen (ny indlæsning,
  // naturlig navigation), vises den korrekt igen, da push jo stadig er aktivt.
  let logUdNetop = false;
  // Crashtest 24. dec. (pkt. 5): skift fra desktop- til mobilbredde midt i login genindlæser siden (DESK_MQ-skiftet,
  // se ovenfor) og ryddede tidligere "venter på kode"-trinnet, selvom e-mailen allerede havde fået tilsendt en kode.
  // Gemmes nu i sessionStorage (ikke localStorage – koden er alligevel kun gyldig 10 min.), så et resize/genindlæsning
  // midt i flowet ikke tvinger brugeren til at starte forfra.
  let mineKodeTil = (() => { try { return sessionStorage.getItem("fs.mineKodeTil") || null; } catch (e) { return null; } })();
  function setMineKodeTil(v) { mineKodeTil = v; try { if (v) sessionStorage.setItem("fs.mineKodeTil", v); else sessionStorage.removeItem("fs.mineKodeTil"); } catch (e) {} }
  function alertUrl() { return (CFG && CFG.varsler && CFG.varsler.url) || ALERT_URL_DEFAULT; }
  // Thomas (15. dec., POP 22.02 "friske øjne" – KLAR): Min side er omstruktureret efter hans eget spørgeskema-svar:
  // (1) log ind/log ud: jeg vurderer selv placeringen (rolig linje, ikke en hel sektion) – de to tidligere log ud-knapper
  //     ("Log ud" øverst og "Log ud på denne enhed" i "Andet") gjorde faktisk det samme (samme logUd-funktion), så de er
  //     samlet til én. (2) mail- og push-områdelisten var to næsten ens lister – nu én fælles områdeliste med Mail/Push
  //     pr. område, som stadig gemmes med de to eksisterende serverkald (gem/gem_push) bag kulissen. (3) Brugertype og
  //     Pro-info (typeBox/betaProCard) er rykket op, lige efter login-linjen, så siden føles som en kort indstillingsside.
  function viewMine(arg) {
    if (arg && /^[a-f0-9]{32}$/.test(arg)) { setVtok(arg); MINE = null; setTimeout(() => history.replaceState(null, "", "#/min-side"), 0); }
    const t = vtok();
    if (!t) {
      const netop = logUdNetop; logUdNetop = false;   // vis kun ét render uden den, lige efter "Log ud"
      const regMail = netop ? "" : ((store("fs.push") || {}).email) || ((store("fs.varsel") || {}).email) || "";
      // 29. dec. (UX Polish – Thomas, "vi skal se godt ud"): "2. Log ind"/"2. Skriv koden..." manglede en
      // wrapper, så den globale, dæmpede store-bogstaver-h2-stil (brugt til sektion-labels som "MINE OMRÅDER")
      // blev brugt her i stedet for den markante step-stil som "1. Ny her?" har (.new-here). De to trin i samme
      // flow fremstod derfor visuelt ulige. Genbruger .new-here, så trin 1 og 2 ser ens og sammenhørende ud.
      const indtast = mineKodeTil ? `
        <section class="new-here">
        <h2>2. Skriv koden fra mailen</h2>
        <p class="small">Vi har sendt en 4-cifret kode til <b>${esc(mineKodeTil)}</b>. Den virker i 10 minutter. Når du har skrevet den rigtigt, husker denne enhed dig i ${VTOK_DAGE} dage.</p>
        <form class="pro-form" id="mineKode" novalidate>
          <label for="mineKodeInput">4-cifret kode</label>
          <input class="search" id="mineKodeInput" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" maxlength="4" placeholder="1234">
          <button class="btn primary block" type="submit">Log ind</button>
          <p class="small" id="mineMsg" role="status"></p>
          <p class="small"><button class="btn" id="mineKodeFortryd" type="button">Forkert e-mail? Start forfra</button></p>
        </form></section>` : `
        <section class="new-here">
        <h2>2. Log ind</h2>
        <p class="small">Skriv din e-mail, så sender vi en 4-cifret kode, du kan logge ind med – ingen adgangskode at huske. Har du ikke en konto her endnu, opretter vi en til dig med det samme – uden at slå nogen varsler til. Det vælger du bagefter på Min side.</p>
        <form class="pro-form" id="mineLogin" novalidate>
          <label for="mineEmail">Din e-mail</label>
          <input class="search" id="mineEmail" type="email" autocomplete="email" placeholder="navn@eksempel.dk" value="${esc((store("fs.varsel") || {}).email || "")}">
          <input type="text" id="mineHp" name="website" tabindex="-1" autocomplete="off" class="hp" aria-hidden="true">
          <button class="btn primary block" type="submit">Send mig en kode</button>
          <p class="small" id="mineMsg" role="status"></p>
        </form></section>`;
      return `<div class="prose"><h1>Min side</h1>${regMail && !mineKodeTil ? `<p class="lead">Registreret på denne enhed med <b>${esc(regMail)}</b>${store("fs.push") ? " · push er slået til" : ""} · <button class="btn-mini" id="mineOutLocal" type="button">Log ud på denne enhed</button></p><p class="small">Slår push fra og fjerner din e-mail fra denne enhed. Din tilmelding i mailen er ikke berørt – det klarer du med linket i mailen, eller nedenfor under "Log ind".</p>` : ""}</div>
        <section class="new-here"><h2>1. Ny her? Tilmeld dig først</h2>
          <p>Få besked som push eller mail (eller begge), når der saltes, eller når kommunen melder glatføre i dine områder. Gratis til ${BETA_END}.</p>
          <a class="btn primary block" href="#/pro" data-pro="min-side">🔔✉️ Tilmeld mig varsler</a></section>
        ${indtast}
        ${typeBox()}
        ${betaProCard()}
        ${pushBox()}
        ${resetBox()}
        ${fbCard()}`;
    }
    if (!MINE) return `<h1>Min side</h1><div class="skel"></div><p class="small" id="mineMsg"></p>${typeBox()}${betaProCard()}${pushBox()}${resetBox()}${fbCard()}`;
    const list = myAreas();
    const areaLabel = (n) => (n === STATSVEJE ? "Statsveje (motorveje m.m.)" : n);
    const p0raw = (MINE.push && MINE.push[0]) || null;
    const p0 = p0raw ? Object.assign({}, p0raw, { omr: Array.isArray(p0raw.omr) ? p0raw.omr : [] }) : null;
    // Bruges kun den ene kanal (ingen mail-områder eller ingen mail-valg endnu), er det push-valgene, der gælder for den fælles liste
    const mailBrugt = MINE.omr.length > 0 && harValg(MINE), delt = !!p0 && mailBrugt && harValg(p0) && !ens(MINE, p0), faelles = mailBrugt || !p0 ? MINE : p0;
    // Thomas (15. dec.): den lange "Pro – gratis i beta"-pille kunne ikke være på området med Mail/Push-kolonnerne
    // ved siden af og knækkede om i to linjer. Her, hvor "alle områder er gratis i beta" allerede er forklaret lige
    // ovenfor (proAreaNote), er et kort "PRO"-mærke nok - det fylder ikke og knækker ikke, uanset kolonnebredde.
    const AREA_PRO_TAG = ' <span class="pro-tag">PRO</span>';
    const areaRows = list.map((n, i) => `
        <div class="area-row"><span class="area-name">${esc(areaLabel(n))}${i >= FREE_AREAS ? AREA_PRO_TAG : ""}${udenData(n) ? `<small class="uden">Ingen data lige nu</small>` : ""}</span>
          <label class="chk mini"><input type="checkbox" name="omr" value="${esc(n)}"${MINE.omr.includes(n) ? " checked" : ""}> <span>Mail</span></label>
          ${p0 ? `<label class="chk mini"><input type="checkbox" name="pomr2" value="${esc(n)}"${p0.omr.includes(n) ? " checked" : ""}> <span>Push</span></label>` : ""}
        </div>`).join("");
    return `<div class="prose"><span class="pro-tag">Gratis til ${BETA_END}</span><h1>Min side</h1>
      <p class="lead">Logget ind som <b>${esc(MINE.email)}</b> · <button class="btn-mini" id="mineOut2" type="button">Log ud</button></p></div>
      ${typeBox()}
      ${betaProCard()}
      <form class="pro-form msec" id="mineForm" novalidate>
        <h2>Mine områder</h2>
        <p class="small follow">${p0 ? "Vælg mail, push eller begge for hvert område." : "Vælg de områder, du vil have mail om."} <a href="#/vaelg">Tilføj eller fjern områder</a></p>
        ${list.length > FREE_AREAS ? proAreaNote() : ""}
        ${list.length ? `<div class="chks area-chks">${areaRows}</div>` : `<p class="small">Du har ikke valgt nogen områder endnu. <a href="#/vaelg">Vælg områder</a></p>`}
        ${p0 ? `<div id="valgBoks">${valgBoks(delt ? MINE : faelles, p0, delt)}</div>${MINE.push.length > 1 ? `<p class="small follow">Push gælder alle dine ${MINE.push.length} enheder.</p>` : ""}` : `<h2>✉️ Mail-varsler</h2>
        ${varselFelter("al", MINE)}`}
        ${MINE.push_fejl ? `<p class="small pro-note">Vi kunne ikke hente dine push-varsler lige nu. De virker stadig – genindlæs siden om lidt for at ændre dem.</p>` : ""}
        <button class="btn primary block" type="submit">Gem</button>
        <p class="small" id="mineMsg" role="status"></p>
      </form>
      ${pushBox()}
      <details class="more" id="mineAdvanced"><summary>Avanceret</summary>
        <p class="small">Nulstiller dine områder, brugertype og valg på denne enhed, og slår push fra her. Mailtilmelding afmelder du med linket i mailen.</p>
        ${resetRow()}
        <p class="small" style="margin-top:16px">Sletter din konto og alle dine varsler helt – kan ikke fortrydes.</p>
        <div class="row"><button class="btn" id="mineDel" type="button">Slet mig og mine varsler</button></div>
      </details>
      ${fbCard()}`;
  }
  async function bindMine() {
    const outLocal = $("#mineOutLocal");
    if (outLocal) outLocal.addEventListener("click", async () => {
      outLocal.disabled = true;
      try {
        if ("serviceWorker" in navigator && "PushManager" in window) {
          const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
          if (sub) { await fetch(pushUrl() + "?a=stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe(); }
        }
      } catch (e) { /* ignorer */ }
      unstore("fs.push"); unstore("fs.varsel");
      track("Min side", "logget ud lokalt", "");
      render();
    });
    const lf = $("#mineLogin");
    if (lf) {
      lf.addEventListener("submit", async (e) => {
        e.preventDefault();
        const email = $("#mineEmail").value.trim(), msg = $("#mineMsg");
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg.textContent = "Skriv en gyldig e-mailadresse."; return; }
        msg.textContent = "Sender …";
        try {
          const r = await fetch(alertUrl(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handling: "kode", email, website: $("#mineHp").value }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok && j.ok) { setMineKodeTil(email); track("Min side", "kode sendt", ""); render(); }
          else { fejl(j.fejl === "for mange" ? "grænse" : "fejl", "send kode"); msg.textContent = (j.fejl === "for mange" ? "Du har allerede bedt om en kode flere gange for nylig. Tjek din indbakke (og evt. spam) – kommer den ikke om lidt, så prøv igen om en time." : "Det lykkedes ikke. Prøv igen om lidt."); }
        } catch (err) { fejl("fejl", "send kode"); msg.textContent = "Det lykkedes ikke. Prøv igen om lidt."; }
      });
      return;
    }
    const kf = $("#mineKode");
    if (kf) {
      kf.addEventListener("submit", async (e) => {
        e.preventDefault();
        const kode = $("#mineKodeInput").value.trim(), msg = $("#mineMsg");
        if (!/^\d{4}$/.test(kode)) { msg.textContent = "Koden er 4 tal."; return; }
        msg.textContent = "Tjekker …";
        try {
          const r = await fetch(alertUrl(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handling: "bekraeft_kode", email: mineKodeTil, kode }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok && j.ok && j.t) { setVtok(j.t); setMineKodeTil(null); MINE = null; track("Min side", "logget ind", ""); render(); syncMineOmrFraKonto(); }
          else { const beskeder = { udlobet: "Koden er udløbet. Tryk \"Start forfra\" og prøv igen.", "for mange forsoeg": "For mange forkerte forsøg. Tryk \"Start forfra\" og prøv igen.", forkert: "Forkert kode. Tjek mailen og prøv igen.", ukendt: "Noget gik galt. Tryk \"Start forfra\" og prøv igen." }; msg.textContent = beskeder[j.fejl] || "Det lykkedes ikke. Prøv igen."; }
        } catch (err) { fejl("fejl", "bekraeft kode"); msg.textContent = "Det lykkedes ikke. Prøv igen om lidt."; }
      });
      const fortryd = $("#mineKodeFortryd");
      if (fortryd) fortryd.addEventListener("click", () => { setMineKodeTil(null); render(); });
      return;
    }
    const t = vtok(); if (!t) return;
    if (!MINE) {
      try {
        const r = await fetch(alertUrl() + "?a=hent&t=" + t, { cache: "no-store" });
        const j = await r.json();
        if (r.status === 404) { clearVtok(); render(); return; }
        if (!j.ok) throw new Error();
        // Sikkerhedsnet (24. dec.): et uventet svar uden "omr" som liste må aldrig vælte resten af siden.
        MINE = Object.assign({}, j, { omr: Array.isArray(j.omr) ? j.omr : [] });
        store("fs.varsel", Object.assign({ email: MINE.email, omr: MINE.omr, ok: true }, valgAf(MINE)));
        // Enhedens egen kopi af push-valgene følger kontoen, så den ikke viser gamle valg
        const lp = store("fs.push"); if (lp && MINE.push && MINE.push[0]) store("fs.push", Object.assign({}, lp, { omr: MINE.push[0].omr || lp.omr, opt: valgAf(MINE.push[0]) }));
        addAreasQuiet(MINE.omr);
        track("Min side", "vist", "");
        render();
      } catch (e) { fejl("fejl", "Min side hent"); const m = $("#mineMsg"); if (m) m.textContent = "Vi kunne ikke hente dine varsler lige nu. Prøv igen om lidt."; }
      return;
    }
    const post = (body) => fetch(alertUrl(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ t }, body)) }).then((r) => r.json().then((j) => ({ r, j })));
    // Thomas (15. dec., POP 22.02): mail- og push-formularen er lagt sammen til én fælles "Gem"-handling, der stadig
    // kalder de to uafhængige serverkald (gem/gem_push) bag kulissen – kun hvis push-felterne rent faktisk er på siden.
    $("#mineForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, msg = $("#mineMsg");
      const omr = [...f.querySelectorAll('input[name="omr"]:checked')].map((i) => i.value);
      const valg = varselLaes("al"), harPush = !!$("#valgBoks"), delt = !!$("#mpGlat");
      // Har man push, må mail gerne være helt slået fra (ingen områder valgt under mail)
      const udenMail = harPush && !omr.length;
      if (!omr.length && !udenMail) { msg.textContent = "Vælg mindst ét område under Mail."; return; }
      const m1 = udenMail && delt ? "" : varselMangler(valg);
      if (m1) { msg.textContent = (delt ? "Mail-varsler: " : "") + m1; return; }
      const pOmr = harPush ? [...f.querySelectorAll('input[name="pomr2"]:checked')].map((i) => i.value) : [], pValg = !harPush ? null : delt ? varselLaes("mp") : valg;
      if (harPush) {
        if (!pOmr.length) { msg.textContent = "Vælg mindst ét område under Push – eller slå push fra under \"Besked direkte på telefonen\"."; return; }
        const m2 = delt ? varselMangler(pValg) : "";
        if (m2) { msg.textContent = "Push-varsler: " + m2; return; }
      }
      const btn = f.querySelector("button[type=submit]"); btn.disabled = true;
      msg.textContent = "Gemmer …";
      try {
        const { r, j } = await post(Object.assign({ handling: "gem", omraader: omr }, valg, udenMail ? { uden_mail: true } : {}));
        if (!r.ok || !j.ok) throw new Error();
        MINE = Object.assign(MINE, { omr }, valg); store("fs.varsel", Object.assign({ email: MINE.email, omr, ok: true }, valg));
        track("Varsel", "ændret", omr.join(", "));
        if (harPush) {
          const { r: r2, j: j2 } = await post(Object.assign({ handling: "gem_push", omraader: pOmr }, pValg));
          if (!r2.ok || !j2.ok) throw new Error();
          MINE.push = MINE.push.map(() => Object.assign({ omr: pOmr }, pValg));
          const lp = store("fs.push"); if (lp) store("fs.push", Object.assign({}, lp, { omr: pOmr, opt: valgAf(pValg) }));
          track("Push", "ændret via min side", pOmr.join(", "));
        }
const samme = harPush && !udenMail && ens(valg, pValg);
        msg.innerHTML = `<span class="kvit"><b>Gemt ✓</b>${samme ? `<span><b>✉️ Mail og 📱 push:</b> ${esc(valgTekst(valg))}</span>`
          : `<span><b>✉️ Mail:</b> ${udenMail ? "ingen, du har ikke valgt områder til mail" : esc(valgTekst(valg))}</span>${harPush ? `<span><b>📱 Push:</b> ${esc(valgTekst(pValg))}</span>` : ""}`}</span>`;
      } catch (err) { fejl("fejl", "Min side gem"); msg.textContent = "Det lykkedes ikke at gemme. Prøv igen om lidt."; }
      btn.disabled = false;
    });
    const logUd = () => { clearVtok(); MINE = null; logUdNetop = true; render(); };
    const lu2 = $("#mineOut2"); if (lu2) lu2.addEventListener("click", logUd);
    $("#mineDel").addEventListener("click", async () => {
      const b = $("#mineDel");
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tryk igen for at slette"; return; }
      try {
        const { r, j } = await post({ handling: "slet" });
        if (!r.ok || !j.ok) throw new Error();
        clearVtok(); unstore("fs.varsel"); MINE = null;
        track("Varsel", "slettet", "");
        $("#view").innerHTML = `<h1>Du er slettet</h1><p class="lead">Vi har slettet din e-mail og dine varsler.</p><a class="btn" href="#/">Til forsiden</a>`;
      } catch (err) { fejl("fejl", "Min side slet"); $("#mineMsg").textContent = "Det lykkedes ikke. Prøv igen om lidt."; }
    });
  }

  // ---------- router ----------
  function route() {
    const h = location.hash.replace(/^#/, "") || "/";
    const parts = h.split("/").filter(Boolean);
    return { name: parts[0] || "home", arg: parts[1] ? decodeURIComponent(parts[1]) : null };
  }
  // Egen titel pr. side (fund 9): før hed browserfanen altid bare "FindSalt.dk", uanset hvilken side man var på.
  const TITLES = {
    vaelg: "Vælg områder", om: "Om data", faq: "Spørgsmål og svar", privatliv: "Privatliv",
    feedback: "Feedback", pro: "Få besked om saltning og glatføre", installer: "Læg på hjemmeskærmen",
    "lokation-hjaelp": "Slå lokation til igen",
    annoncer: "Annoncér", "min-side": "Min side", "ikke-mig": "Denne enhed tælles ikke",
  };
  function pageTitle(r) {
    if (r.name === "omraade" && r.arg) return (r.arg === STATSVEJE ? "Statsveje" : r.arg) + " – FindSalt.dk"; // document.title er ren tekst, ikke HTML – skal ikke esc()'es
    const t = TITLES[r.name];
    return t ? t + " – FindSalt.dk" : "FindSalt.dk – Tjek vejen, før du kører";
  }
  function render() {
    const r = route();
    document.title = pageTitle(r);
    const v = $("#view");
    // Fail-safe (25. dec.): total datanedbrud - vi har ALDRIG fået data, og seneste forsøg fejlede (loadError
    // sat, K stadig null). Adskilt fra den almindelige "viser gamle data"-besked i #fresh (den bruges når vi
    // HAR data at falde tilbage på); her har vi intet at vise, så vi viser en tydelig besked frem for en
    // blank/halvt indlæst side, uanset hvilken side man er på vej ind på (fund fra Thomas, 25. dec.).
    if (loadError && !K) {
      document.body.classList.remove("mapmode");
      v.innerHTML = `<div class="notice bad"><h1 style="margin-top:0">FindSalt opdateres</h1>
        <p>Vi kan ikke hente data lige nu. Det plejer at løse sig selv i løbet af kort tid.</p></div>
        <button class="btn primary block" onclick="location.reload()">Prøv igen</button>`;
      document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", false));
      return;
    }
    let html = "", bind = null, tab = "home";
    document.body.classList.toggle("mapmode", isMapRoute(r));
    if (r.name !== "vaelg") PICK_KEEP = false;
    if (isMapRoute(r)) {
      if (r.name === "kort" && r.arg) FOCUS = { name: r.arg, manual: true };
      ensureMobileMap(); renderMapUI();
      if (r.name === "kort" && r.arg) flyToArea(r.arg);
      if (GO_FLY) { const g = GO_FLY; GO_FLY = null; flyToArea(g); }   // efter "Gem og vis status": zoom ind på området
      document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === "home"));
      return;
    }
    // Thomas (15. dec., "Start" vs. "Mine områder"): fanen "Mine områder" pegede før på #/omraader, som viste
    // nøjagtig samme indhold som Start (viewHome()) - kun fanens markering var anderledes. Fanen peger nu på
    // #/vaelg, den rigtige tilføj/fjern-side, så navnet faktisk passer med det, man lander på. #/omraader-routen
    // beholdes uændret (viewHome(), samme som før) - den bruges stadig af "Sæson, varsler og deling"-linket i
    // kort-visningens bundark (m-sheet), som skal vise status/sæson/deling, ikke selve tilføj/fjern-siden.
    if (r.name === "vaelg") { html = viewPick(); bind = bindPick; tab = "omraader"; }
    else if (r.name === "omraade" && r.arg) { html = viewArea(r.arg); bind = () => { bindArea(r.arg); if (DESK) flyToArea(r.arg); }; }
    else if (r.name === "kort" && DESK) { html = viewHome(); bind = () => { bindHome(); if (r.arg) flyToArea(r.arg); else locate(); }; }
    else if (r.name === "omraader") { html = viewHome(); bind = bindHome; tab = "omraader"; }
    else if (r.name === "om") { html = viewAbout(); tab = "om"; bind = () => { bindUpdate(); const c = $("#noTrack"); if (c) c.addEventListener("change", () => { store("fs.notrack", c.checked); if (c.checked) window._paq.push(["optUserOut"]); $("#noTrackSt").textContent = c.checked ? "Status: denne enhed tælles ikke." : "Status: denne enhed tælles med (fra næste besøg)."; }); }; }
    else if (r.name === "faq") { html = viewFaq(); tab = "om"; }
    else if (r.name === "privatliv") { html = viewPrivatliv(); tab = "om"; }
    else if (r.name === "feedback") { html = viewFeedback(r.arg); bind = bindFeedback; tab = "min-side"; }
    else if (r.name === "pro") { html = viewPro(r.arg || null); bind = bindPro; }
    else if (r.name === "installer") { html = viewInstall(); }
    else if (r.name === "lokation-hjaelp") { html = viewLocationHelp(); }
    else if (r.name === "annoncer") { html = viewAdvertise(); }
    else if (r.name === "min-side") { html = viewMine(r.arg); bind = () => { bindMine(); bindPush(); bindTypeBox(); bindReset(); }; tab = "min-side"; }
    else if (r.name === "ikke-mig") { store("fs.notrack", true); html = `<h1>Denne enhed tælles ikke</h1><p class="lead">Dine besøg fra denne browser kommer ikke med i FindSalts statistik.</p><a class="btn" href="#/">Til forsiden</a>`; }
    else { html = viewHome(); bind = bindHome; }
    v.innerHTML = html;
    if (bind) bind();
    if (DESK && GO_FLY && r.name === "home") { const g = GO_FLY; GO_FLY = null; flyToArea(g); }   // pc: zoom ind efter "Gem og vis status"
    document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
    // "Mine områder" i desknav peger nu på #/vaelg (se ovenfor) - derfor skal både selve vaelg-siden og
    // enkelt-områdesiden (omraade) nu matche href="#/vaelg", ikke det gamle "#/omraader".
    document.querySelectorAll(".desknav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#/" + (r.name === "home" || r.name === "kort" ? "" : r.name === "omraade" ? "vaelg" : r.name)));
  }

  window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); trackPage(); });
  document.addEventListener("click", (e) => {
    const t = e.target.closest ? e.target : null; if (!t) return;
    const a = t.closest("[data-ad]"); if (a) track("Annonce", "klik", a.dataset.ad);
    const p = t.closest("[data-pro]"); if (p) track("Pro", "klik", p.dataset.pro);
    const i = t.closest('a[href="#/installer"]'); if (i) track("Installer", "klik på vejledning", route().name || "forside");
  });
  // Android/Chrome melder selv, når appen er lagt på hjemmeskærmen (iPhone gør ikke)
  window.addEventListener("appinstalled", () => track("App", "Lagt på hjemmeskærm", "Android"));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      // Fund 23: på nogle mobiler (bl.a. når appen åbnes fra hjemmeskærmen) affyrer browseren "visibilitychange"
      // allerede ved selve den første visning af siden - lige efter opstartskoden nedenfor allerede har kaldt
      // load() én gang. Det gav dobbelt-hentning af kommuner.json/stationer.json ved hver eneste åbning af appen.
      // Spring derfor denne håndtering over, hvis siden stadig er helt ny (under 2 sek. gammel).
      if (Date.now() - BOOT_T > 2000) { countVisit(); load().then(refreshView); }
      // Thomas (14. dec. kl. 21.14): Min side holdt fast i det, den sidst hentede, selv når man bare skiftede
      // væk fra og tilbage til fanen - fx hvis man havde ændret noget på en anden enhed i mellemtiden.
      // Hent friskt igen, når man vender tilbage - men kun hvis man rent faktisk er logget ind og allerede
      // ser den færdige side (ikke midt i login- eller kode-formularen, som det ville forstyrre).
      if (route().name === "min-side" && vtok() && MINE) { MINE = null; render(); }
      syncMineOmrFraKonto();   // Mine områder kan være ændret på en anden enhed, mens fanen var skjult
    }
  });
  function refreshView() {
    const r = route();
    if (map) { drawStations(); RSTAT_AT = 0; drawRoads(); }
    if (isMapRoute(r)) renderMapUI();
    else if (r.name !== "kort" && !["vaelg", "pro", "min-side", "annoncer", "installer", "lokation-hjaelp", "faq", "feedback"].includes(r.name)) render();
  }

  showInAppBanner();
  showStandaloneNudge();
  const _loginReset = tvungenLogUdEnGangSync();
  render();
  initDesk();
  initMobile();
  countVisit();
  initTracking();
  syncMineOmrFraKonto();
  if (_loginReset) tvungenLogUdPushAfmeld();
  load().then(() => { render(); autoLocate(); if (map) { drawStations(); drawRoads(); } });
  askTypeFirstVisit();
  maybeSafetyNudge();
  setInterval(() => load().then(refreshView), REFRESH_MS);

  if ("serviceWorker" in navigator) {
    // Nye versioner skal ses med det samme: tjek for opdatering ved start og når appen åbnes igen,
    // og genindlæs én gang, når den nye version har taget over.
    let hadController = !!navigator.serviceWorker.controller, reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) { hadController = true; return; }   // første installation: ingen genindlæsning
      if (!reloaded) { reloaded = true; location.reload(); }
    });
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
      reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {}));
  }
})();
