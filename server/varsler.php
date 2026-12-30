<?php
// FindSalt – e-mail-varsler (gratis beta).
// Ligger på webhotellet: findstel.dk/findsalt/varsler.php. Data i ./data (lukket med .htaccess).
//
//   POST (JSON)        tilmeld: {email, omraader[], glat, saltes, dage, morgen, tider[], daglig, nyt, samtykke, website}
//   GET ?a=bekraeft&t=  bekræft tilmelding (link i mail)
//   GET ?a=stop&t=      afmeld og slet (link i hver mail)
//   GET ?a=tjek         kaldes af cron-job.org hvert 10. min.: sammenlign data og send varsler
//
// Ingen hemmeligheder her: "tjek" er ufarlig at kalde og må højst køre hvert 2. minut.

const APP_URL   = 'https://findsalt.dk/';   // skiftet 8. dec. 2026 (findsalt.dk live med HTTPS)
const DATA_URLS = ['https://findsalt.dk/data/kommuner.json', 'https://thomasfindfactory.github.io/FindSalt/data/kommuner.json'];
const SELF_URL  = 'https://findstel.dk/findsalt/varsler.php';
const FROM      = 'FindSalt.dk <info@findstel.dk>';
const ADMIN     = 'thomas@findfactory.dk';
const BETA_SLUT = '2027-04-01';
const STALE_H   = 3;      // data ældre end dette: send intet
const SALT_PAUSE_H = 12;  // højst ét "der saltes nu" pr. område pr. abonnent pr. 12 t
const MAX_MAILS = 1000;   // varselsmails pr. kørsel – resten bliver i køen (data/mail-koe.json) til næste kørsel
const SEND_SEK  = 200;    // højst så længe sendes der pr. kørsel (webhotellet stopper et kald efter 300 sek.)
const KOE_MAX_H = 3;      // et varsel, der har ventet længere end dette, er ikke længere aktuelt og sendes ikke
// Fælles lofter pr. time for ALLE brugere tilsammen (misbrugsværn; loftet pr. person står ved hvert rate_ok-kald).
// Hævet 30. dec. 2026: de gamle (120 login, 200 tilmeldinger) kunne rammes af ét stort Facebook-opslag.
// Pr. netværk (IP) pr. time. Hævet 30. dec. 2026: mobilselskaber lader mange kunder dele samme IP, så de gamle lofter
// (10 tilmeldinger, 6 koder) kunne afvise rigtige brugere efter et stort opslag. Højst 6 koder pr. e-mail gælder stadig.
const NET_TILMELD = 40; const NET_KODE = 30; const NET_BEKRAEFT = 100;
const ALLE_KODE = 1000; const ALLE_BEKRAEFT = 3000; const ALLE_TILMELD = 1000;
const MAX_PAAMINDELSER = 50;         // "husk at bekræfte"-mails pr. tjek-kørsel
const OPSAET_FRIST = 24;             // timer efter oprettelse, før "vælg dine områder"-mail sendes (Thomas, 26. dec.)
const MAX_OPSAET = 50;               // "vælg dine områder"-mails pr. tjek-kørsel
const PAAMIND_TRIN = [6, 24, 48];    // send påmindelse ved disse alderstrin (timer siden tilmelding), én gang pr. trin
const HC_VARSLER = 'https://hc-ping.com/9f06484c-4774-426e-a282-df798a250c23';   // overvågning (healthchecks.io): "jeg kører" efter hver tjek-kørsel
const MATOMO_URL  = 'https://findstel.dk/stats/matomo.php';   // samme Matomo som docs/config.json (cookiefri, offentlig)
const MATOMO_SITE = '1';                                      // FindSalt i Matomo (FindCykel er site 2)
// 26. dec. 2026 (Thomas, efter VAPID-nøgle-hændelsen): push-worker'en (Cloudflare) var i praksis helt nede uden at
// nogen overvågning opdagede det – selvtest() tjekkede kun mail/vejdata, aldrig om push rent faktisk virkede.
// PUSH_URL + push_tjek() lukker det specifikke hul: samme ?a=key-kald som appen selv bruger, kørt som del af
// selvtest() hver gang ?a=tjek eller ?a=helbred kaldes (cron hvert 10. min. hhv. UptimeRobot) – ikke en ny,
// selvstændig overvågningsmekanisme, men en udvidelse af den der allerede findes og allerede udløser alarm.
const PUSH_URL = 'https://findsalt-push.thomas-ff0.workers.dev';

// Brevo API-nøgle m.m. – ligger IKKE i git (se server/secrets.example.php), uploades direkte til webhotellet
// som server/secrets.local.php. Uden den falder send() automatisk tilbage til PHP's mail() som i dag.
@include __DIR__ . '/secrets.local.php';
if (!defined('BREVO_API_KEY')) define('BREVO_API_KEY', '');
if (!defined('PUSH_ADMIN_SECRET')) define('PUSH_ADMIN_SECRET', '');
if (!defined('PUSH_TILMELD_SECRET')) define('PUSH_TILMELD_SECRET', '');

$DIR = __DIR__ . '/data';
if (!is_dir($DIR)) mkdir($DIR, 0750, true);
if (!file_exists("$DIR/.htaccess")) file_put_contents("$DIR/.htaccess", "Require all denied\n");
$SUBS  = "$DIR/varsler.json";
$STATE = "$DIR/varsler-state.json";

// ---------- fejllog (data/fejl.jsonl: én JSON-linje pr. fejl; ingen persondata – kun type og kort detalje) ----------
function flog($type, $detalje = '') { global $DIR; @file_put_contents("$DIR/fejl.jsonl", json_encode(['t' => date('c'), 'type' => $type, 'd' => mb_substr((string)$detalje, 0, 80)], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX); }
function flog_laes($sekunder) {
    global $DIR; $f = "$DIR/fejl.jsonl"; $ud = [];
    if (!file_exists($f)) return $ud;
    foreach (file($f, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $l) { $r = json_decode($l, true); if (is_array($r) && !empty($r['t']) && time() - strtotime($r['t']) <= $sekunder) $ud[] = $r; }
    return $ud;
}
// Tjekker at push-worker'en (Cloudflare) rent faktisk kan udlevere en gyldig VAPID-nøgle – samme kald som appens
// egen "Slå push til"-knap bruger. Et tomt eller manglende svar betyder, at push-tilmelding er i stykker for ALLE
// brugere, på alle enheder (set 26. dec. 2026: PUSH_VAPID_PUBLIC_B64U manglede som secret på selve Worker'en).
// Kort timeout (5 s) og "false ved netværksfejl" tæller også som fejl – en worker, der slet ikke svarer, er lige så
// ude af drift som én, der svarer forkert.
function push_tjek() {
    $ctx = stream_context_create(['http' => ['timeout' => 5, 'ignore_errors' => true]]);
    $raw = @file_get_contents(PUSH_URL . '?a=key', false, $ctx);
    if ($raw === false) return 'push-worker svarer slet ikke (kunne ikke tjekke VAPID-nøgle)';
    $j = json_decode($raw, true);
    if (!is_array($j) || empty($j['key']) || strlen($j['key']) < 40) return 'push-worker mangler/fejler VAPID-nøgle (?a=key tomt eller ugyldigt)';
    return null;
}
// Selvtest (lag 4): køres i hver tjek-kørsel (hvert 10. min.). Finder noget galt, får healthchecks.io '/fail' i stedet for 'jeg kører' → alarm.
function selvtest() {
    global $DIR, $SUBS;
    $p = [];
    if (!is_writable($DIR)) $p[] = 'datamappen kan ikke skrives';
    foreach ([$SUBS, "$DIR/push.json"] as $f) if (file_exists($f) && filesize($f) > 2 && json_decode((string)file_get_contents($f), true) === null) $p[] = 'abonnentfil ødelagt: ' . basename($f);
    foreach (['mail', 'curl_init', 'openssl_sign'] as $fn) if (!function_exists($fn)) $p[] = "mangler PHP-funktion $fn";
    $sidste = flog_laes(3600);
    $nm = count(array_filter($sidste, fn($r) => $r['type'] === 'mail')); if ($nm >= 1) $p[] = "$nm mail(s) kunne ikke sendes den seneste time";
    $np = count(array_filter($sidste, fn($r) => $r['type'] === 'push')); if ($np >= 5) $p[] = "$np push fejlede den seneste time";
    $pf = push_tjek(); if ($pf) $p[] = $pf;
    if ($p) { $GLOBALS['selvtest_fejl'] = true; if ((int)date('i') < 10) flog('selvtest', implode('; ', $p)); }
    return $p;
}
// Daglig opsummering (lag 3): én mail til Thomas ca. kl. 7, kun hvis der var fejl det seneste døgn. Gamle linjer (>30 dage) ryddes.
function fejl_opsummering() {
    global $DIR; $sf = "$DIR/fejl-state.json"; $stt = jload($sf);
    if ((int)date('H') < 7 || ($stt['opsummering'] ?? '') === date('Y-m-d')) return;
    $stt['opsummering'] = date('Y-m-d'); jsave($sf, $stt);
    $r = flog_laes(86400);
    if ($r) {
        $g = []; foreach ($r as $x) { $k = $x['type'] . ($x['d'] !== '' ? ': ' . $x['d'] : ''); $g[$k] = ($g[$k] ?? 0) + 1; }
        arsort($g); $tx = ''; foreach ($g as $k => $n) $tx .= "$n × $k\n";
        send(ADMIN, 'FindSalt.dk: ' . count($r) . ' fejl det seneste døgn', "Fejl det seneste døgn:\n\n$tx\nSe detaljer i admin: " . SELF_URL . "?a=admin&fane=fejl\n");
    }
    $f = "$DIR/fejl.jsonl";
    if (file_exists($f) && filesize($f) > 100000) { $nye = array_filter(file($f), function ($l) { $x = json_decode($l, true); return is_array($x) && time() - strtotime($x['t'] ?? '') <= 30 * 86400; }); @file_put_contents($f, implode('', $nye), LOCK_EX); }
}
function hc($suffix = '') { if ($suffix === '' && !empty($GLOBALS['selvtest_fejl'])) $suffix = '/fail'; if (getenv('FS_DATA_URL') || strpos(HC_VARSLER, 'https://') !== 0) return; @file_get_contents(HC_VARSLER . $suffix, false, stream_context_create(['http' => ['timeout' => 5]])); }
function jload($f) { return file_exists($f) ? (json_decode(file_get_contents($f), true) ?: []) : []; }
function jsave($f, $d) { file_put_contents($f, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX); }
// Matomo-event sendt FRA SERVEREN (26. dec. 2026): det gamle klient-event "Varsel → tilmeldt" (docs/app.js) blev
// sendt ved selve formular-afsendelsen, før e-mailen var bekræftet, og blev ofte blokeret af ad-blockere
// (matomo.js er noget af det mest almindelige de filtrerer) – rigtige, bekræftede tilmeldinger manglede derfor
// i Matomo og dermed i FindFactory-widgetten. Kaldes nu herfra, netop når linket i mailen bekræftes (upåvirket
// af klientens ad-blockere). Må aldrig forsinke eller vælte bekræftelsessiden – fejler helt stille.
function matomo_track($cat, $action, $navn = '') {
    if (!function_exists('curl_init')) return;
    $q = http_build_query(['idsite' => MATOMO_SITE, 'rec' => 1, 'apiv' => 1, 'url' => APP_URL,
        'action_name' => 'Server: ' . $action, 'e_c' => $cat, 'e_a' => $action, 'e_n' => $navn,
        '_id' => bin2hex(random_bytes(8)), 'rand' => mt_rand()]);
    $ch = curl_init(MATOMO_URL . '?' . $q);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 3, CURLOPT_CONNECTTIMEOUT => 2,
        CURLOPT_USERAGENT => 'FindSalt.dk-server/1.0']);
    @curl_exec($ch); curl_close($ch);
}
function navn($k) { return trim(preg_replace('/\s+Kommune$/u', '', (string)$k)); }
function rens($o) { return mb_substr(preg_replace('/[^\p{L}\p{N} \-\.\(\)]/u', '', (string)$o), 0, 40); }
function fra_dele() { preg_match('/^(.*)<(.+)>$/', FROM, $m); return [trim($m[1] ?? ''), trim($m[2] ?? FROM)]; }
// Afsendelse via Brevo's transactional-email-API (findstel.dk er domæneautentificeret dér, 22. dec. 2026).
// Returnerer true/false – fejler stille, så send() kan falde tilbage til PHP's mail().
function send_brevo($to, $subj, $body, $html = null) {
    if (!function_exists('curl_init')) return false;
    [$fra_navn, $fra_mail] = fra_dele();
    $data = ['sender' => ['name' => $fra_navn, 'email' => $fra_mail], 'to' => [['email' => $to]],
             'replyTo' => ['email' => ADMIN], 'subject' => $subj, 'textContent' => $body];
    if ($html !== null) $data['htmlContent'] = $html;
    $ch = curl_init('https://api.brevo.com/v3/smtp/email');
    curl_setopt_array($ch, [
        CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10,
        CURLOPT_HTTPHEADER => ['accept: application/json', 'content-type: application/json', 'api-key: ' . BREVO_API_KEY],
        CURLOPT_POSTFIELDS => json_encode($data, JSON_UNESCAPED_UNICODE),
    ]);
    $res = curl_exec($ch); $kode = curl_getinfo($ch, CURLINFO_HTTP_CODE); curl_close($ch);
    $GLOBALS['brevo_kode'] = $res === false ? 0 : $kode;
    return $res !== false && $kode >= 200 && $kode < 300;
}
function send($to, $subj, $body, $html = null) {
    $dom = substr(strrchr((string)$to, '@') ?: '@?', 1);   // kun domænet logges, aldrig hele adressen
    if (BREVO_API_KEY !== '') {
        if (send_brevo($to, $subj, $body, $html)) { mail_taeller(1); return true; }
        flog('mail_brevo', 'HTTP ' . ($GLOBALS['brevo_kode'] ?? 0) . ' ' . $dom);   // Brevo-kaldet fejlede – prøv PHP's mail() som sikkerhedsnet herunder
    }
    $h = "From: " . FROM . "\r\nReply-To: " . ADMIN . "\r\nMIME-Version: 1.0\r\n";
    if ($html === null) { $ok = @mail($to, mb_encode_mimeheader($subj, 'UTF-8'), $body, $h . "Content-Type: text/plain; charset=utf-8\r\n"); if (!$ok) flog('mail', $dom); return $ok; }
    // Både ren tekst og HTML – mail-appen viser den pæne udgave, ældre klienter teksten
    $b = 'fs' . bin2hex(random_bytes(8));
    $msg = "--$b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . chunk_split(base64_encode($body)) .
           "--$b\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . chunk_split(base64_encode($html)) . "--$b--\r\n";
    $ok = @mail($to, mb_encode_mimeheader($subj, 'UTF-8'), $msg, $h . "Content-Type: multipart/alternative; boundary=\"$b\"\r\n");
    if (!$ok) flog('mail', $dom);
    return $ok;
}
// ---------- kapacitet: tæl mails, hold øje med lofterne, giv alarm i god tid (Thomas, 30. dec. 2026) ----------
// Planen vælges i admin og SKAL følge abonnementet hos Brevo. Månedsplaner måles over de seneste 30 dage.
const BREVO_PLANER = ['dag300' => 'Gratis – 300 om dagen', '5000' => 'Starter – 5.000 om måneden', '10000' => 'Starter – 10.000 om måneden', '20000' => 'Starter – 20.000 om måneden', '40000' => 'Starter – 40.000 om måneden'];
function dk_dato($t = 'now') { return (new DateTime($t, new DateTimeZone('Europe/Copenhagen')))->format('Y-m-d'); }
function mail_taeller($n = 0) {   // mails sendt via Brevo pr. dag; returnerer [i dag, seneste 30 dage]
    global $DIR; $f = "$DIR/mail-taeller.json";
    $d = $n ? laes_med_laas($f, function (&$d) use ($n) { $i = dk_dato(); $d[$i] = ($d[$i] ?? 0) + $n; ksort($d); $d = array_slice($d, -62, null, true); return $d; }) : jload($f);
    $fra = dk_dato('-29 days');
    return [$d[dk_dato()] ?? 0, array_sum(array_filter($d, fn($k) => $k >= $fra, ARRAY_FILTER_USE_KEY))];
}
function kapacitet() {
    global $DIR; $c = jload("$DIR/kapacitet.json"); $plan = isset(BREVO_PLANER[$c['plan'] ?? '']) ? (string)$c['plan'] : 'dag300';
    [$dag, $md] = mail_taeller(); $gratis = $plan === 'dag300'; $brugt = $gratis ? $dag : $md; $loft = $gratis ? 300 : (int)$plan;
    return ['plan' => $plan, 'brugt' => $brugt, 'loft' => $loft, 'pct' => (int)floor($brugt * 100 / $loft), 'periode' => $gratis ? 'i dag' : 'seneste 30 dage', 'dag' => $dag, 'md' => $md, 'koe' => count(jload("$DIR/mail-koe.json"))];
}
function php_mail($to, $subj, $body) { return @mail($to, mb_encode_mimeheader($subj, 'UTF-8'), $body, "From: " . FROM . "\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n"); }
// Køres i hver tjek-kørsel. Højst én mail pr. alarm pr. dag. Kritiske alarmer sendes også uden om Brevo, for er Brevo
// fyldt op, ville alarmen ellers selv ligge i køen dér.
function kapacitet_tjek() {
    global $DIR; $k = kapacitet(); $al = [];   // [nøgle, kritisk, tekst]
    $brug = "{$k['brugt']} af {$k['loft']} mails brugt ({$k['periode']}, {$k['pct']} %)";
    if ($k['pct'] >= 90) $al[] = ['brevo90', true, "Brevo er næsten brugt op: $brug. Opgrader nu under My plan i Brevo, og ret planen i FindSalt-admin."];
    elseif ($k['pct'] >= 70) $al[] = ['brevo70', false, "Brevo nærmer sig loftet: $brug."];
    $f = flog_laes(3600); $antal = fn($t) => count(array_filter($f, fn($r) => $r['type'] === $t));
    $n = $antal('mail_brevo');   // én afvist adresse er normalt; adgang/betaling/loft (401-403, 429) er altid alvorligt
    if ($n >= 3 || array_filter($f, fn($r) => $r['type'] === 'mail_brevo' && preg_match('/^HTTP (401|402|403|429)/', $r['d']))) $al[] = ['brevofejl', true, "Brevo afviste $n mail(s) den seneste time. De er i stedet forsøgt sendt som almindelig PHP-mail."];
    foreach ($f as $r) if ($r['type'] === 'fælles grænse') $al[] = ['graense-' . $r['d'], true, "Vores eget fælles timeloft er ramt ({$r['d']}). Nye brugere bliver afvist resten af timen."];
    if ($k['koe'] > 0) $al[] = ['mailkoe', false, "{$k['koe']} mail-varsler venter til næste kørsel (loftet er " . MAX_MAILS . " pr. kørsel). De sendes, men forsinket."];
    if (PUSH_ADMIN_SECRET !== '') {
        $p = push_motor('status', []);
        if (empty($p['ok'])) $al[] = ['pushstatus', true, 'Push-motoren hos Cloudflare svarer ikke på statuskald.'];
        else {
            if (!empty($p['sidst']) && time() - $p['sidst'] > 1800) $al[] = ['pushstop', true, 'Push-motoren har ikke kørt i ' . round((time() - $p['sidst']) / 60) . ' minutter.'];
            if (($p['koe'] ?? 0) > 0) $al[] = ['pushkoe', false, "{$p['koe']} push-beskeder venter til næste kørsel. De sendes, men forsinket."];
        }
    }
    $i = dk_dato();
    $nye = $al ? laes_med_laas("$DIR/kapacitet.json", function (&$c) use ($al, $i) {
        $c['sendt'] = array_filter($c['sendt'] ?? [], fn($d) => $d === $i); $ud = [];
        foreach ($al as $x) if (!isset($c['sendt'][$x[0]])) { $c['sendt'][$x[0]] = $i; $ud[] = $x; }
        return $ud;
    }) : [];
    foreach ($nye as [$key, $kritisk, $tekst]) {
        $emne = ($kritisk ? 'ALARM' : 'Advarsel') . ' FindSalt.dk: kapacitet'; $txt = $tekst . "\n\nSe tallene i admin: " . SELF_URL . "?a=admin\n";
        if (getenv('FS_DATA_URL')) { file_put_contents("$DIR/test-alarm.txt", "$key\n", FILE_APPEND); continue; }
        send(ADMIN, $emne, $txt); if ($kritisk) php_mail(ADMIN, $emne . ' (reserve)', $txt);
    }
    return array_column($al, 0);
}
// ---------- beskedens tekst (Thomas, 30. dec. 2026) – samme regler og ord som statusBesked() i workers/push-motor ----------
function og_liste($l) { $l = array_values($l); $s = array_pop($l); return $l ? implode(', ', $l) . ' og ' . $s : (string)$s; }
function i_omr($l) {   // "i Assens og Ballerup", "på statsvejene", "i Assens og på statsvejene"
    $a = array_filter($l, fn($o) => $o !== 'Statsveje'); $d = [];
    if ($a) $d[] = 'i ' . og_liste($a);
    if (count($l) > count($a)) $d[] = 'på statsvejene';
    return implode(' og ', $d);
}
function fra_omr($l, $ord) { return "$ord fra " . (count($l) > 5 ? 'dine ' . count($l) . ' andre områder' : og_liste(array_map(fn($o) => $o === 'Statsveje' ? 'statsvejene' : $o, $l))); }
// $info: [[o, glat, salterNu, saltet, data], ...]. Returnerer [antal grupper, titel, [[tekst, farve], ...]]. "Ingen meldinger" og ikke
// "intet nyt" om de øvrige områder: vi ved kun, at der ikke er meldt noget – ikke at vejen er fin.
function status_besked($info, $nat) {
    $navne = fn($f) => array_values(array_map(fn($x) => $x[0], array_filter($info, $f)));
    $gr = array_values(array_filter([['Glatføre', $navne(fn($x) => $x[1]), 'glat'], ['Der saltes nu', $navne(fn($x) => $x[2]), 'salt'], ["Saltet $nat", $navne(fn($x) => $x[3]), 'salt']], fn($g) => $g[1]));
    $ingen = $navne(fn($x) => $x[4] && !$x[1] && !$x[2] && !$x[3]); $uden = $navne(fn($x) => !$x[4] && !$x[1] && !$x[2] && !$x[3]);
    $rest = $uden ? [[fra_omr($uden, 'Ingen data'), 'info']] : [];
    if (!$gr) return $ingen ? [0, 'Dagens status: intet nyt', array_merge([['Intet nyt – ingen glatføre meldt og ingen saltning registreret ' . i_omr($ingen), 'info']], $rest)] : [0, 'Dagens status: ingen data lige nu', $rest];
    [$ord, $omr] = $gr[0]; $l = [];
    foreach ($gr as $n => $g) if ($n > 0 || count($omr) > 2) $l[] = [$g[0] . ' ' . i_omr($g[1]), $g[2]];
    if ($ingen) $l[] = [fra_omr($ingen, 'Ingen meldinger'), 'info'];
    return [count($gr), "$ord " . (count($omr) > 2 ? 'i ' . count($omr) . ' områder' : i_omr($omr)), array_merge($l, $rest)];
}
function varsel_mail($m) {   // [emne, tekst, html] ud fra en post i køen
    $body = "Hej\n\n" . implode("\n", $m['linjer']) . "\n\nSe status: " . APP_URL . "\n\n" .
        "Husk: \"ingen saltning\" betyder, at der ikke er registreret en saltning – ikke at vejen er fri for salt. \"Ingen glatføre meldt\" betyder ikke, at vejen er sikker.\n" .
        "Vejledende – tjek altid selv vejen. Data: Vejdirektoratet (www.vd.dk). Varslerne er gratis i testperioden til 1. april 2027.\n\n" .
        "Ret dine varsler: " . minside($m['tok']) . "\nAfmeld: " . SELF_URL . "?a=stop&t={$m['tok']}\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n";
    $html = mail_html($m['rubrik'], '', $m['pkt'], ['Se status på kortet', APP_URL],
        ['"Ingen saltning" betyder, at der ikke er registreret en saltning – ikke at vejen er fri for salt. "Ingen glatføre meldt" betyder ikke, at vejen er sikker. Kør efter forholdene. Vejledende – tjek altid selv vejen.',
         'Vejdata fra 85 kommuner og samtlige statsveje i Danmark – kilde: Vejdirektoratet (www.vd.dk). Gratis i testperioden til 1. april 2027.'],
        [['Ret dine varsler', minside($m['tok'])], ['Afmeld', SELF_URL . "?a=stop&t={$m['tok']}"]]);
    return [$m['subj'], $body, $html];
}
// Send fra køen: et lille hold tages ud ad gangen under lås, så to kørsler aldrig sender det samme, og en afbrudt kørsel
// højst rammer ét hold. Glatføre først, så "Der saltes nu", så resten. Fejler en mail, prøves den igen op til 3 gange.
function send_mail_koe() {
    global $DIR, $SUBS; $f = "$DIR/mail-koe.json"; if (!jload($f)) return 0;
    $test = (bool)getenv('FS_DATA_URL'); $start = time(); $sendt = $forsoeg = 0; $subs = jload($SUBS); $log = []; $igen = [];
    while ($forsoeg < MAX_MAILS && time() - $start < SEND_SEK) {
        [$hold, $udloebet] = laes_med_laas($f, function (&$d) {
            $n = count($d); $d = array_values(array_filter($d, fn($m) => time() - $m['tid'] < KOE_MAX_H * 3600)); $ud = $n - count($d);
            usort($d, fn($x, $y) => [$x['pri'], $x['tid']] <=> [$y['pri'], $y['tid']]);
            return [array_splice($d, 0, 20), $ud];
        });
        if ($udloebet) flog('mail_koe', "$udloebet varsler nåede ikke frem i tide");
        if (!$hold) break;
        foreach ($hold as $m) {
            $forsoeg++; $til = $subs[$m['tok']]['email'] ?? null; if (!$til) continue;   // afmeldt i mellemtiden
            [$subj, $body, $html] = varsel_mail($m);
            if ($test) $ok = (bool)file_put_contents("$DIR/test-mails.jsonl", json_encode([$til, $subj, $body], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND);
            else $ok = send($til, $subj, $body, $html);
            if ($ok) { $sendt++; $log[] = [date('c'), substr(hash('sha256', $til), 0, 10), $subj]; }
            elseif (++$m['n'] < 3) $igen[] = $m;
        }
    }
    if ($igen) laes_med_laas($f, function (&$d) use ($igen) { $d = array_merge($d, $igen); });
    if ($log) { $fp = fopen("$DIR/varsler-log.csv", 'a'); foreach ($log as $r) fputcsv($fp, $r); fclose($fp); }
    return $sendt;
}
// Fælles mail-skabelon med logo + slogan (samme lås som i appen). $punkter: [[tekst, 'salt'|'glat'|'info'], ...]
function mail_html($rubrik, $intro, $punkter, $knap, $smaa, $fod = []) {
    $e = fn($x) => htmlspecialchars((string)$x, ENT_QUOTES, 'UTF-8');
    $farve = ['salt' => ['#fdeee5', '#8a3b12'], 'glat' => ['#e3f2fc', '#0f4c75'], 'info' => ['#eef0f1', '#3d434a']];
    $li = '';
    foreach ($punkter as $p) { [$bg, $fg] = $farve[$p[1] ?? 'info'] ?? $farve['info'];
        $li .= "<tr><td style='padding:0 0 8px'><div style='background:$bg;color:$fg;border-radius:10px;padding:10px 14px;font-weight:600;font-size:15px'>" . $e($p[0]) . "</div></td></tr>"; }
    $sm = ''; foreach ($smaa as $x) $sm .= "<p style='margin:0 0 6px;font-size:13px;color:#5d636b'>" . $e($x) . "</p>";
    $fd = []; foreach ($fod as $f) $fd[] = "<a href='" . $e($f[1]) . "' style='color:#5d636b'>" . $e($f[0]) . "</a>";
    $icon = APP_URL . 'icon-192.png';
    return "<!doctype html><html lang=da><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><meta name=format-detection content='telephone=no,date=no,address=no'><style>a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}</style></head>
<body style='margin:0;background:#f4f3ef;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#16181b'>
<table role=presentation width='100%' cellpadding=0 cellspacing=0 style='background:#f4f3ef'><tr><td align=center style='padding:24px 12px'>
<table role=presentation width='100%' cellpadding=0 cellspacing=0 style='max-width:520px;background:#ffffff;border-radius:16px'><tr><td style='padding:22px 22px 8px'>
<table role=presentation cellpadding=0 cellspacing=0><tr><td style='padding-right:10px'><img src='$icon' width=40 height=40 alt='' style='display:block;border-radius:9px'></td>
<td><div style='font-size:20px;line-height:1.1'>Find<b>Salt</b><span style='color:#8a8f96;font-weight:500'>.dk</span></div><div style='font-size:13px;color:#5d636b;margin-top:2px'>Tjek vejen, før du kører</div></td></tr></table>
</td></tr><tr><td style='padding:14px 22px 0'><h1 style='font-size:22px;line-height:1.25;margin:0 0 8px'>" . $e($rubrik) . "</h1>" .
    ($intro ? "<p style='margin:0 0 14px;font-size:15px;line-height:1.5'>" . $e($intro) . "</p>" : "") .
    ($li ? "<table role=presentation width='100%' cellpadding=0 cellspacing=0>$li</table>" : "") .
    ($knap ? "<p style='margin:14px 0 18px'><a href='" . $e($knap[1]) . "' style='display:inline-block;background:#16181b;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:12px'>" . $e($knap[0]) . "</a></p>" : "") .
    $sm . "</td></tr><tr><td style='padding:14px 22px 20px;border-top:1px solid #ecebe6;font-size:12px;color:#8a8f96'>" .
    ($fd ? implode(' · ', $fd) . "<br>" : "") . "FindSalt.dk drives af FindFactory · CVR 4691&#8203;1741 · <a href='mailto:thomas@findfactory.dk' style='color:#8a8f96'>thomas@findfactory.dk</a></td></tr></table>
</td></tr></table></body></html>";
}
// ---------- brugerens varselsvalg: samme liste, navne og rækkefølge for mail og push (Thomas, 30. dec. 2026) ----------
// Bruges af tilmelding, Min side, bekræftelsesmail og admin. Tilsvarer valgFra() i workers/push-motor/src/index.js.
// Felter, der ikke er sendt med (ældre app-udgaver, eller når kun områderne ændres), beholder deres gamle værdi.
const MORGEN = '05:30';
function varsel_fra($in, $old = []) {
    $x = fn($k) => array_key_exists($k, $in) ? $in[$k] : ($old[$k] ?? null);
    $dage = (int)$x('dage'); if (!in_array($dage, [3, 7, 14], true)) $dage = 0;
    $tider = array_values(array_unique(array_filter((array)($x('tider') ?? []), fn($t) => is_string($t) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $t))));
    sort($tider);
    return ['glat' => !empty($x('glat')), 'saltes' => !empty($x('saltes')), 'dage' => $dage, 'morgen' => !empty($x('morgen')), 'daglig' => !empty($x('daglig')), 'tider' => array_slice($tider, 0, 3)];
}
function varsel_valgt($v) { return !empty($v['glat']) || !empty($v['saltes']) || !empty($v['dage']) || !empty($v['morgen']) || !empty($v['tider']); }
function varsel_liste($v) {   // [[tekst, farve], ...]
    $l = [];
    if (!empty($v['glat'])) $l[] = ['Glatføre', 'glat'];
    if (!empty($v['saltes'])) $l[] = ['Der saltes nu', 'salt'];
    if (!empty($v['dage'])) $l[] = ['Ikke saltet i ' . (int)$v['dage'] . ' dage', 'info'];
    if (!empty($v['morgen'])) $l[] = ['Morgenvarsel kl. 05.30', 'info'];
    if (!empty($v['tider'])) $l[] = ['Dine egne tidspunkter: kl. ' . str_replace(':', '.', implode(', ', $v['tider'])), 'info'];
    if (!empty($v['daglig'])) $l[] = ['Dagens status', 'info'];
    return $l;
}
// Kald til push-motoren (Cloudflare) på brugerens vegne. Returnerer svaret eller null ved fejl.
function push_motor($rute, $data) {
    if (PUSH_ADMIN_SECRET === '') return null;
    $base = getenv('FS_PUSH_URL') ?: PUSH_URL;   // FS_PUSH_URL kun til lokal test
    $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 8, 'ignore_errors' => true, 'header' => "Content-Type: application/json\r\n", 'content' => json_encode($data, JSON_UNESCAPED_UNICODE)]]);
    $raw = @file_get_contents($base . '?a=' . $rute . '&n=' . urlencode(PUSH_ADMIN_SECRET), false, $ctx);
    $j = $raw !== false ? json_decode($raw, true) : null;
    return is_array($j) ? $j : null;
}
// Send (eller gensend) bekræftelsesmail til en abonnent – bruges ved tilmelding, ved ændring og af admin ("Gensend").
function send_bekraeft_mail($email, $tok, $omr, $v, $bekraeftet) {
    $pk = varsel_liste($v);
    return send($email, $bekraeftet ? 'Bekræft ændring af dine FindSalt.dk-varsler' : 'Bekræft dine FindSalt.dk-varsler',
        "Hej\n\nKlik her for at slå dine varsler til i " . implode(', ', $omr) . " (" . implode(', ', array_column($pk, 0)) . "):\n\n" .
        SELF_URL . "?a=bekraeft&t=$tok\n\nVarslerne er gratis i testperioden til 1. april 2027.\n" .
        "Har du ikke bedt om dette, så gør ingenting – så sker der ikke mere.\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n",
        mail_html($bekraeftet ? 'Bekræft ændringen af dine varsler' : 'Bekræft dine varsler', 'Du får besked i ' . implode(', ', $omr) . ':', $pk,
            ['Ja, bekræft', SELF_URL . "?a=bekraeft&t=$tok"],
            ['Varslerne er gratis i testperioden til 1. april 2027.', 'Har du ikke bedt om dette, så gør ingenting – så sker der ikke mere.']));
}
// "Husk at bekræfte"-mail: kaldes ved hver rigtig tjek-kørsel. Sender bekræftelsesmailen igen til ubekræftede
// tilmeldinger ved hvert alderstrin i PAAMIND_TRIN (6, 24 og 48 timer efter tilmelding) – højst én mail pr. trin
// pr. abonnent, talt i $s['paamindet']. To trin, så selve mail-afsendelsen ikke sker mens abonnentfilen er låst
// (undgår at blokere nye tilmeldinger i mellemtiden).
function send_bekraeft_paamindelser($SUBS) {
    $trin = PAAMIND_TRIN;
    $kandidater = laes_med_laas($SUBS, function (&$d) use ($trin) {
        $ud = [];
        foreach ($d as $t => &$s) {
            if (!empty($s['bekraeftet']) || empty($s['omr']) || count($ud) >= MAX_PAAMINDELSER) continue;   // uden områder er der intet at bekræfte (kun login)
            $sendte = (int)($s['paamindet'] ?? 0);
            if ($sendte >= count($trin)) continue;
            $alder = (time() - strtotime($s['oprettet'] ?? 'now')) / 3600;
            if ($alder < $trin[$sendte]) continue;   // næste trin endnu ikke nået
            $s['paamindet'] = $sendte + 1;
            $ud[] = [$t, $s['email'], $s['omr'], varsel_fra($s)];
        }
        unset($s);
        return $ud;
    });
    foreach ($kandidater as [$t, $email, $omr, $v]) send_bekraeft_mail($email, $t, $omr, $v, false);
    return count($kandidater);
}
// "Vælg dine områder"-mail: sendes én gang til konti oprettet via login-kode (Min side), der efter OPSAET_FRIST
// timer stadig ikke har valgt områder/varsler (tomt 'omr' og ingen af saltes/glat/dage) – Thomas, 26. dec., KLAR.
function send_opsaet_mail($email, $tok) {
    $pk = [
        ['Få besked med det samme der saltes i dit område', 'salt'],
        ['Få besked når kommunen melder glatføre', 'glat'],
        ['Giv feedback og vær med i lodtrækningen om et års gratis Pro', 'info'],
    ];
    return send($email, 'Få det fulde udbytte af FindSalt.dk',
        "Hej\n\nTak for din interesse for FindSalt.dk! Vi kan se du har oprettet en konto, men du mangler lige at vælge dine områder og varsler – så du får desværre ikke nogen beskeder fra os endnu.\n\n" .
        "Vælg dine områder her:\n" . minside($tok) . "\n\nDet tager 30 sekunder. Varslerne er gratis i testperioden til 1. april 2027.\n" .
        "Vi hører også meget gerne om din oplevelse med FindSalt.dk via feedback-formularen.\n\nHar du ikke bedt om dette, så gør ingenting – så sker der ikke mere.\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n",
        mail_html('Få det fulde udbytte af FindSalt.dk',
            'Tak for din interesse for FindSalt.dk! Vi kan se du har oprettet en konto, men du mangler lige at vælge dine områder og varsler – så du får desværre ikke nogen beskeder fra os endnu.',
            $pk, ['Vælg mine områder', minside($tok)],
            ['Det tager 30 sekunder. Varslerne er gratis i testperioden til 1. april 2027.', 'Vi hører også meget gerne om din oplevelse med FindSalt.dk via feedback-formularen.', 'Har du ikke bedt om dette, så gør ingenting – så sker der ikke mere.']));
}
// Finder konti oprettet via login-kode uden valgte områder/varsler, ældre end OPSAET_FRIST timer, og sender
// "vælg dine områder"-mailen – højst én gang pr. konto (talt i $s['opsaet_sendt']).
function send_opsaet_paamindelser($SUBS) {
    $kandidater = laes_med_laas($SUBS, function (&$d) {
        $ud = [];
        foreach ($d as $t => &$s) {
            if (!empty($s['opsaet_sendt']) || count($ud) >= MAX_OPSAET) continue;
            if (!empty($s['omr']) || varsel_valgt($s)) continue;
            $alder = (time() - strtotime($s['oprettet'] ?? 'now')) / 3600;
            if ($alder < OPSAET_FRIST) continue;
            $s['opsaet_sendt'] = date('c');
            $ud[] = [$t, $s['email']];
        }
        unset($s);
        return $ud;
    });
    foreach ($kandidater as [$t, $email]) send_opsaet_mail($email, $t);
    return count($kandidater);
}
// Rapport-mail til Thomas: overskuelig tabel-layout (nøgletal, kilder, abonnenter, feedback, kommuner)
function rapport_html($type, $titel, $d) {
    $e = fn($x) => htmlspecialchars((string)$x, ENT_QUOTES, 'UTF-8');
    $icon = APP_URL . 'icon-192.png';
    $sek = fn($s) => sprintf('%d:%02d', intdiv((int)$s, 60), (int)$s % 60);
    $dl = function ($nu, $for) { if ($for === null) return ''; $x = (int)$nu - (int)$for; return ($x >= 0 ? '+' : '−') . abs($x); };
    $vs = $type === 'dag' ? 'dagen før' : 'ugen før';
    $h2 = fn($t) => "<tr><td style='padding:20px 22px 6px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#8a8f96;font-weight:700'>" . $e($t) . "</td></tr>";
    $tile = fn($lbl, $val, $sub) => "<td width='33%' valign=top style='padding:0 4px'><div style='background:#f4f3ef;border-radius:12px;padding:12px 10px;text-align:center'><div style='font-size:12px;color:#5d636b'>" . $e($lbl) . "</div><div style='font-size:26px;font-weight:700;line-height:1.2;margin:2px 0'>" . $e($val) . "</div><div style='font-size:12px;color:#5d636b'>" . $e($sub) . "</div></div></td>";
    $o = '';
    if (!empty($d['fejl'])) $o .= "<tr><td style='padding:14px 22px 0'><div style='background:#e3f2fc;color:#0f4c75;border-radius:10px;padding:10px 14px;font-weight:600;font-size:14px'>Matomo-tal mangler: " . $e($d['fejl']) . "</div></td></tr>";
    else {
        $b = $d['besoeg'] ?? null;
        $o .= "<tr><td style='padding:14px 18px 0'><table role=presentation width='100%' cellpadding=0 cellspacing=0><tr>" .
            $tile('Besøg', $b ?? '–', isset($d['besoeg_forrige'], $b) ? $dl($b, $d['besoeg_forrige']) . " vs. $vs" : (isset($d['unikke']) ? 'ca. ' . $d['unikke'] . ' unikke' : '')) .
            $tile('Gns. tid', isset($d['tid_sek']) ? $sek($d['tid_sek']) : '–', 'minutter') .
            $tile('Nye abonnenter', $d['nye_p'] + $d['nye_m'], 'push ' . $d['nye_p'] . ' · mail ' . $d['nye_m']) .
            "</tr></table></td></tr>";
        if (!empty($d['kilder'])) {
            arsort($d['kilder']); $mx = max($d['kilder']) ?: 1; $r = '';
            foreach ($d['kilder'] as $k => $v) { $w = max(4, (int)round($v / $mx * 100));
                $r .= "<tr><td width='28%' style='padding:3px 0;font-size:14px'>" . $e($k) . "</td><td style='padding:3px 8px'><div style='background:#ecebe6;border-radius:6px'><div style='width:$w%;background:#16181b;border-radius:6px;height:12px;line-height:12px;font-size:1px'>&nbsp;</div></div></td><td width='12%' align=right style='padding:3px 0;font-size:14px;font-weight:600'>" . (int)$v . "</td></tr>"; }
            $o .= $h2('Hvor kommer de fra') . "<tr><td style='padding:0 22px'><table role=presentation width='100%' cellpadding=0 cellspacing=0>$r</table></td></tr>";
        }
    }
    $o .= $h2('Abonnenter i alt') . "<tr><td style='padding:0 22px;font-size:15px'><b>" . (int)$d['tot_p'] . "</b> push &nbsp;·&nbsp; <b>" . (int)$d['tot_m'] . "</b> mail</td></tr>" .
        "<tr><td style='padding:4px 22px 0;font-size:13px;color:#5d636b'><b>" . (int)($d['ubek'] ?? 0) . "</b> mail-konti ikke bekræftet &nbsp;·&nbsp; <b>" . (int)($d['mangler'] ?? 0) . "</b> mangler områder/varsler" . (!empty($d['kapacitet']) ? '<br>' . $e($d['kapacitet']) : '') . "</td></tr>";
    $fbn = count($d['fb']);
    $o .= $h2('Nyt feedback') . "<tr><td style='padding:0 22px;font-size:15px'>" . ($fbn ? "<b>$fbn</b> nye" . ($d['snit'] !== null ? ' · gns. ' . $e($d['snit']) . '/5' : '') : "<span style='color:#5d636b'>Ingen nye</span>") . "</td></tr>";
    foreach (array_slice($d['fb'], 0, 3) as $f) {
        $q = trim($f['bedst'] ?: ($f['bedre'] ?: ($f['tilfoej'] ?: ''))); if ($q === '') continue;
        $o .= "<tr><td style='padding:8px 22px 0'><div style='border-left:3px solid #16181b;padding:2px 0 2px 10px;font-size:14px;line-height:1.45;color:#3d434a'>&ldquo;" . $e(mb_strimwidth($q, 0, 220, '…')) . "&rdquo;<div style='font-size:12px;color:#8a8f96;margin-top:2px'>" . $e(($f['samlet'] ? $f['samlet'] . '/5' : '') . (!empty($f['typer']) ? ' · ' . implode(', ', $f['typer']) : '')) . "</div></div></td></tr>";
    }
    $km = $d['km']; $kf = $d['kf']; $abo = $d['abo'];
    $navne = array_keys($km); foreach ($abo as $k => $v) if (!isset($km[$k])) $navne[] = $k;
    $navne = array_slice($navne, 0, 200);   // Thomas (15. dec.): vil se ALLE kommuner, ikke kun top 10 - 200 er rigeligt (DK har ca. 98 kommuner)
    if ($navne) {
        $tr = ''; $th = "padding:6px 4px;font-size:12px;color:#8a8f96;font-weight:600;border-bottom:1px solid #ecebe6";
        foreach ($navne as $k) { $v = (int)($km[$k] ?? 0); $c = $type === 'uge' ? $dl($v, (int)($kf[$k] ?? 0)) : '';
            $cf = $c === '' || $c === '+0' ? '#8a8f96' : (($c[0] === '+') ? '#1c7a3e' : '#b3261e');
            $tr .= "<tr><td style='padding:7px 4px;font-size:14px;border-bottom:1px solid #f1f0ec'>" . $e($k) . "</td><td align=right style='padding:7px 4px;font-size:14px;font-weight:600;border-bottom:1px solid #f1f0ec'>$v</td>" .
                ($type === 'uge' ? "<td align=right style='padding:7px 4px;font-size:13px;color:$cf;border-bottom:1px solid #f1f0ec'>" . $e($c) . "</td>" : '') .
                "<td align=right style='padding:7px 4px;font-size:14px;border-bottom:1px solid #f1f0ec'>" . (int)($abo[$k] ?? 0) . "</td></tr>"; }
        $o .= $h2('Kommuner') . "<tr><td style='padding:0 22px'><table role=presentation width='100%' cellpadding=0 cellspacing=0><tr><td style='$th'>Kommune</td><td align=right style='$th'>Enheder</td>" .
            ($type === 'uge' ? "<td align=right style='$th'>Ændring</td>" : '') . "<td align=right style='$th'>Abonn.</td></tr>$tr</table></td></tr>";
    }
    $o .= "<tr><td style='padding:18px 22px 0'><a href='" . $e(SELF_URL . '?a=admin') . "' style='display:inline-block;background:#16181b;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:12px'>Åbn admin</a></td></tr>" .
        "<tr><td style='padding:14px 22px 0;font-size:12px;line-height:1.5;color:#8a8f96'>Enheder = browsere/telefoner med kommunen i Mine områder (højst én pr. uge pr. enhed), derfor kan tallet ligge under abonnenter. Anonymt, uden ID. Facebook-trafik kan stå som Direkte, hvis Facebook ikke sender afsender.</td></tr>";
    return "<!doctype html><html lang=da><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><meta name=format-detection content='telephone=no,date=no,address=no'></head>
<body style='margin:0;background:#f4f3ef;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#16181b'>
<table role=presentation width='100%' cellpadding=0 cellspacing=0 style='background:#f4f3ef'><tr><td align=center style='padding:24px 12px'>
<table role=presentation width='100%' cellpadding=0 cellspacing=0 style='max-width:560px;background:#ffffff;border-radius:16px'><tr><td style='padding:22px 22px 4px'>
<table role=presentation cellpadding=0 cellspacing=0><tr><td style='padding-right:10px'><img src='$icon' width=40 height=40 alt='' style='display:block;border-radius:9px'></td>
<td><div style='font-size:20px;line-height:1.1'>Find<b>Salt</b><span style='color:#8a8f96;font-weight:500'>.dk</span></div><div style='font-size:13px;color:#5d636b;margin-top:2px'>" . $e($titel) . "</div></td></tr></table></td></tr>$o
<tr><td style='padding:18px 22px 20px;border-top:0;font-size:12px;color:#8a8f96'>FindSalt.dk drives af FindFactory</td></tr></table></td></tr></table></body></html>";
}
// $link/$linktekst: primær knap (defaulter til forsiden). $link2/$link2tekst: valgfrit sekundært, mindre
// fremtrædende link ved siden af – fx når $link peger på en undermappe (Min side) i stedet for forsiden, så
// brugeren altid også har en tydelig vej "tilbage til FindSalt.dk" (Anders Kjeldgaard, feedback 28. dec. 2026:
// bekræftelsessiden manglede et link tilbage til forsiden, når den primære knap gik til Min side i stedet).
function side($titel, $tekst, $link = APP_URL, $linktekst = 'Til FindSalt.dk', $link2 = null, $link2tekst = 'Til FindSalt.dk') {
    header('Content-Type: text/html; charset=utf-8');
    $t = htmlspecialchars($titel); $x = $tekst; $l = htmlspecialchars($link); $lt = htmlspecialchars($linktekst);
    $sek = '';
    if ($link2 !== null) { $l2 = htmlspecialchars($link2); $l2t = htmlspecialchars($link2tekst); $sek = " <a class=b2 href='$l2'>$l2t</a>"; }
    echo "<!doctype html><html lang=da><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>$t · FindSalt.dk</title>
<style>body{font:17px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f3ef;color:#16181b;margin:0;padding:40px 20px}main{max-width:520px;margin:auto}
a.b{display:inline-block;margin-top:16px;background:#16181b;color:#f4f3ef;padding:12px 18px;border-radius:12px;text-decoration:none;font-weight:600}
a.b2{display:inline-block;margin-top:16px;margin-left:10px;color:#16181b;padding:12px 6px;text-decoration:underline;font-weight:600}</style>
<main><p style='display:flex;align-items:center;gap:10px;margin:0 0 8px'><img src='" . APP_URL . "icon-192.png' width=40 height=40 alt='' style='border-radius:9px'><span style='line-height:1.1'><span style='font-size:20px'>Find<b>Salt</b><span style='color:#8a8f96'>.dk</span></span><br><span style='font-size:13px;color:#5d636b'>Tjek vejen, før du kører</span></span></p><h1>$t</h1><p>$x</p><a class=b href='$l'>$lt</a>$sek<p style='margin-top:32px;font-size:13px;color:#5d636b'>FindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk</p></main></html>";
    exit;
}
function minside($tok) { return APP_URL . '#/min-side/' . $tok; }
function laes_med_laas($f, $fn) {   // læs-ret-skriv under én fillås
    $fp = fopen($f, 'c+'); flock($fp, LOCK_EX);
    $d = json_decode(stream_get_contents($fp), true) ?: [];
    $res = $fn($d);
    ftruncate($fp, 0); rewind($fp); fwrite($fp, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
    flock($fp, LOCK_UN); fclose($fp);
    return $res;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$a = $_GET['a'] ?? '';

$allowed = ['https://findsalt.dk', 'https://www.findsalt.dk', 'https://thomasfindfactory.github.io'];
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowed, true)) {
    header("Access-Control-Allow-Origin: $origin");
    header('Vary: Origin');
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
}
if ($method === 'OPTIONS') { http_response_code(204); exit; }
function svar($code, $data) { header('Content-Type: application/json; charset=utf-8'); http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function tok($v) { $t = preg_replace('/[^a-f0-9]/', '', (string)$v); return strlen($t) === 32 ? $t : null; }
function rate_ok($DIR, $max = 5, $spand = 'x', $alle = 0) { $alle = $alle ?: $max * 20;   // egen tæller pr. handling ($spand). Pr. bruger (IP) + en fælles øvre grænse mod misbrug
    $rlFile = "$DIR/rl.json"; $hour = date('YmdH');
    // Bag en proxy ser alle brugere ens ud i REMOTE_ADDR – brug da første adresse i X-Forwarded-For
    $ip = $_SERVER['REMOTE_ADDR'] ?? '';
    foreach (['HTTP_X_FORWARDED_FOR', 'HTTP_X_REAL_IP'] as $k) {
        $v = trim(explode(',', (string)($_SERVER[$k] ?? ''))[0]);
        if ($v !== '' && filter_var($v, FILTER_VALIDATE_IP)) { $ip = $v; break; }
    }
    $ipKey = hash('sha256', $ip . '|' . $spand . '|' . $hour);
    $globKey = hash('sha256', 'ALLE|' . $spand . '|' . $hour);
    // 29. dec. (Top 10 #6): læs og skriv samlet under én fillås (laes_med_laas) i stedet for separate
    // jload()/jsave() – to samtidige requests kunne før begge læse den samme gamle tæller og overskrive
    // hinandens increment (lav risiko, men en reel race condition mod rate-limitet).
    return laes_med_laas($rlFile, function (&$rl) use ($hour, $ipKey, $globKey, $max, $spand, $alle) {
        $rl = array_filter($rl, fn($v) => ($v['h'] ?? '') === $hour);
        $cnt = ($rl[$ipKey]['n'] ?? 0) + 1; $glob = ($rl[$globKey]['n'] ?? 0) + 1;
        $rl[$ipKey] = ['h' => $hour, 'n' => $cnt]; $rl[$globKey] = ['h' => $hour, 'n' => $glob];
        $ok = $cnt <= $max && $glob <= $alle;
        if ($glob == $alle + 1) flog('fælles grænse', $spand);   // udløser kapacitets-alarm
        $GLOBALS['rate_fejl'] = $cnt > $max ? 'for mange' : 'travlt';   // 'travlt': brugeren har ikke selv gjort noget forkert
        if (!$ok && $cnt == $max + 1) flog('grænse', $spand);   // logges første gang pr. bruger pr. time
        return $ok;
    });
}

// ---------- bekræft / afmeld ----------
if ($method === 'GET' && ($a === 'bekraeft' || $a === 'stop')) {
    $t = preg_replace('/[^a-f0-9]/', '', (string)($_GET['t'] ?? ''));
    if (strlen($t) !== 32) side('Linket virker ikke', 'Linket er ufuldstændigt. Prøv at kopiere hele linket fra mailen.');
    $r = laes_med_laas($SUBS, function (&$d) use ($t, $a) {
        if (!isset($d[$t])) return null;
        if ($a === 'stop') { $e = $d[$t]['email']; unset($d[$t]); return ['stop', $e]; }
        $ny = empty($d[$t]['bekraeftet']);
        $d[$t]['bekraeftet'] = $d[$t]['bekraeftet'] ?? date('c');
        if (!empty($d[$t]['ny'])) { $d[$t] = array_merge($d[$t], $d[$t]['ny']); unset($d[$t]['ny']); $d[$t]['opdateret'] = date('c'); }
        return ['ok', $d[$t], $ny];
    });
    if ($r === null) side($a === 'stop' ? 'Du er afmeldt' : 'Linket er udløbet', $a === 'stop' ? 'Vi har ikke din e-mail længere.' : 'Tilmeld dig igen i FindSalt.');
    if ($r[0] === 'stop') side('Du er afmeldt', 'Vi har slettet din e-mail og dine områder. Du får ikke flere varsler.');
    if ($r[2]) { $u = $r[1]; $vl = [];
        matomo_track('Varsel', 'tilmeldt', implode(', ', $u['omr']));
        $vl = varsel_liste($u);
        $intro = $u['email'] . ' har tilmeldt sig varsler for ' . implode(', ', $u['omr']) . '.';
        send(ADMIN, 'FindSalt.dk varsler: ny bekræftet tilmelding', $intro . "\nVarsler: " . implode(', ', array_column($vl, 0)) . "\n",
            mail_html('Ny bekræftet tilmelding', $intro, $vl, null, ['Kun til dig som admin.'])); }
    side('Du er tilmeldt', 'Du får nu en mail, når der sker noget i ' . htmlspecialchars(implode(', ', $r[1]['omr'])) . '. Varslerne er gratis i testperioden til 1. april 2027. Hver mail har et link til at afmelde.', minside($t), 'Se og ret dine varsler', APP_URL, 'Til FindSalt.dk');
}

// ---------- tjek og send ----------
if ($method === 'GET' && $a === 'tjek') {
    // Push-beskeder sendes IKKE længere herfra – flyttet til Cloudflare Worker (findsalt-push) i fase 2 trin 2,
    // 22. dec. 2026. push.json/push-state.json/push-vapid.json ligger stadig i ./data som backup (rør dem ikke),
    // men push.php kaldes bevidst ikke mere, så der ikke sendes dobbelt. Se workers/push-motor/migrate/README.md.
    header('Content-Type: application/json; charset=utf-8');
    try { selvtest(); fejl_opsummering(); } catch (Throwable $e) { error_log('selvtest: ' . $e->getMessage()); }
    $st = jload($STATE);
    if (!empty($st['sidst']) && time() - $st['sidst'] < 110) { echo json_encode(['ok' => true, 'sprunget' => 'for tidligt']); exit; }
    $st['sidst'] = time();

    $K = null;
    foreach (getenv('FS_DATA_URL') ? [getenv('FS_DATA_URL')] : DATA_URLS as $u) {   // FS_DATA_URL kun til lokal test
        $ctx = stream_context_create(['http' => ['timeout' => 15, 'header' => "Cache-Control: no-cache\r\n"]]);
        $raw = @file_get_contents($u . '?t=' . time(), false, $ctx);
        if ($raw && ($j = json_decode($raw, true)) && !empty($j['kommuner'])) { $K = $j; break; }
    }
    if (!$K) { jsave($STATE, $st); hc('/fail'); echo json_encode(['ok' => false, 'fejl' => 'ingen data']); exit; }
    $alder = (time() - strtotime($K['genereret'])) / 3600;
    $st['data_genereret'] = $K['genereret'];   // gemmes så ?a=helbred kan se data-alder uden selv at hente VD-data igen
    if ($alder > STALE_H) { jsave($STATE, $st); hc('/log'); echo json_encode(['ok' => false, 'fejl' => 'data for gamle', 'timer' => round($alder, 1)]); exit; }

    $nu = [];
    foreach ($K['kommuner'] as $m) $nu[navn($m['kommune'])] = $m;
    $forrige = $st['status'] ?? null;               // status ved sidste tjek
    $st['status'] = array_map(fn($m) => $m['status'], $nu);
    // "Der saltes nu" skal udløses af VD's eget live-signal (mindst én rute er salter_nu lige nu) – ikke af
    // kommunens samlede status (sedlen), som nu kræver en bredere andel af ruterne for at vise "Saltes nu"
    // (19. dec. 2026). Ellers ville en reel, aktiv saltning i fx 1 ud af 31 ruter aldrig udløse et varsel.
    $forrige_salt = $st['salter_nu_ruter'] ?? null;
    $st['salter_nu_ruter'] = array_map(fn($m) => !empty($m['fordeling']['salter_nu']), $nu);
    if ($forrige === null) { jsave($STATE, $st); hc(); echo json_encode(['ok' => true, 'init' => true]); exit; }  // første kørsel: send intet

    $log = [];
    $lokal = new DateTime('now', new DateTimeZone('Europe/Copenhagen'));
    if (getenv('FS_NU')) $lokal = new DateTime(getenv('FS_NU'), new DateTimeZone('Europe/Copenhagen'));   // kun til lokal test
    $idag = $lokal->format('Y-m-d'); $nuMin = (int)$lokal->format('G') * 60 + (int)$lokal->format('i');
    $fk = []; foreach (($K['foere_kommuner'] ?? []) as $k => $f) $fk[navn($k)] = $f;   // kommuner, der kun melder glat
    // To trin (30. dec. 2026): find og markér beskederne, mens abonnentfilen er låst – og send dem bagefter. Morgenvarslet
    // rammer alle kl. 05.30, og før lå selve afsendelsen inde i låsen: en afbrudt kørsel ville miste markeringerne og
    // sende de samme mails igen 10 minutter senere, og login/tilmelding ville vente imens.
    $koe = laes_med_laas($SUBS, function (&$d) use ($nu, $fk, $forrige_salt, $idag, $nuMin) {
        $koe = [];
        foreach ($d as $tok => &$s) {
            if (empty($s['bekraeftet']) || empty($s['omr'])) continue;   // intet loft her: alt lægges i kø
            $linjer = []; $emne = []; $pkt = []; $glatNu = [];
            foreach ($s['omr'] as $o) {
                if (!isset($nu[$o]) && !isset($fk[$o])) continue;
                $m = $nu[$o] ?? ['status' => '', 'kommune' => $o]; $iO = i_omr([$o]);
                // 1) der saltes nu – kun ved skift til mindst én rute salter_nu
                if (!empty($s['saltes']) && !empty($m['fordeling']['salter_nu']) && empty($forrige_salt[$o])) {
                    $k = "$o|salt";
                    if (time() - ($s['sendt'][$k] ?? 0) > SALT_PAUSE_H * 3600) {
                        $linjer[] = "• Der saltes nu $iO."; $pkt[] = ["Der saltes nu $iO", 'salt'];
                        $emne[] = "Der saltes nu $iO";
                        $s['sendt'][$k] = time();
                    }
                }
                // 1b) glat – ny melding fra kommunen (veje eller cykelstier)
                if (!empty($s['glat'])) {
                    $f = $m['foere'] ?? ($fk[$o] ?? null);
                    foreach (['veje', 'cykelstier'] as $del) {
                        $x = $f[$del] ?? null;
                        if (($x['status'] ?? '') !== 'glat') continue;
                        $k = "$o|glat|" . ($x['tidspunkt'] ?? '');
                        if (!empty($s['sendt'][$k])) break;
                        $linjer[] = "• Glatføre $iO: " . ($x['tekst'] ?? 'vinterføre') . ($del === 'cykelstier' ? ' (cykelstier)' : '') . '.';
                        $pkt[] = ["Glatføre $iO: " . ($x['tekst'] ?? 'vinterføre') . ($del === 'cykelstier' ? ' (cykelstier)' : ''), 'glat'];
                        $emne[] = "Glatføre $iO"; $glatNu[$o] = true;
                        $s['sendt'][$k] = time();
                        break;
                    }
                }
                // 2) X dage uden saltning – én gang pr. saltning
                $dage = (int)($s['dage'] ?? 0);
                if ($dage > 0 && $m['status'] !== 'salter_nu' && !empty($m['seneste_saltning'])) {
                    $t = (time() - strtotime($m['seneste_saltning'])) / 3600;
                    $k = "$o|dage|" . $m['seneste_saltning'];
                    if ($t >= $dage * 24 && $t < ($dage + 2) * 24 && empty($s['sendt'][$k])) {
                        $linjer[] = "• Ikke saltet i $dage dage $iO (ingen registreret saltning)."; $pkt[] = ["Ikke saltet i $dage dage $iO", 'info'];
                        $emne[] = "Ikke saltet i $dage dage $iO";
                        $s['sendt'][$k] = time();
                    }
                }
            }
            // 3) morgenvarsel, egne tidspunkter og dagens status – vindue 90 min. pr. tidspunkt (samme regler som push-motoren)
            $rubrik = null; $pri = null; $aabne = [];
            foreach (array_unique(array_merge(!empty($s['morgen']) ? [MORGEN] : [], $s['tider'] ?? [])) as $tt) {
                $tm = (int)substr($tt, 0, 2) * 60 + (int)substr($tt, 3, 2);
                if ($nuMin >= $tm && $nuMin < $tm + 90 && ($s['tider_sendt'][$tt] ?? '') !== $idag) $aabne[] = $tt;
            }
            if ($aabne) {
                $time = (int)substr(max($aabne), 0, 2);
                $nyt = false; $info = [];   // $nyt: er der noget, brugeren ikke lige har fået besked om?
                foreach ($s['omr'] as $o) {
                    $m = $nu[$o] ?? []; $f = $m['foere'] ?? ($fk[$o] ?? null); $st = [$f['veje']['status'] ?? '', $f['cykelstier']['status'] ?? ''];
                    $glat = in_array('glat', $st, true); $salterNu = !empty($m['fordeling']['salter_nu']);
                    $sal = null; foreach ([$m['seneste_saltning'] ?? null, $f['veje']['saltet'] ?? null] as $x) if ($x && (!$sal || strtotime($x) > strtotime($sal))) $sal = $x;   // nogle kommuner har kun saltetid i føredata
                    $saltet = !$salterNu && $sal && time() - strtotime($sal) < 12 * 3600;
                    if ($glat && empty($glatNu[$o])) $nyt = true;
                    if (($salterNu || $saltet) && time() - ($s['sendt']["$o|salt"] ?? 0) > 3 * 3600) $nyt = true;
                    $info[] = [$o, $glat, $salterNu, $saltet, $sal || array_diff($st, ['', 'ukendt'])];
                }
                if ($nyt || $linjer || (!empty($s['daglig']) && ($s['daglig_sendt'] ?? '') !== $idag)) {   // dagens status: højst én gang om dagen
                    [$gr, $titel, $sl] = status_besked($info, $time < 10 ? 'i nat' : 'i dag');
                    if ($gr || !$linjer) {   // ellers er der kun "Ikke saltet i X dage", som står fint alene
                        $pkt = array_values(array_merge(array_filter($pkt, fn($x) => $x[1] !== 'salt'), $sl));
                        $linjer = array_merge(["$titel."], array_map(fn($x) => '• ' . $x[0] . '.', $pkt)); $emne = [$titel]; $rubrik = $titel;
                        $pri = strpos($titel, 'Glatføre') === 0 ? 0 : ($gr ? 1 : 2);
                    }
                }
                foreach ($aabne as $tt) $s['tider_sendt'][$tt] = $idag;   // også uden nyt, ligesom push
                if ($linjer) {
                    $s['daglig_sendt'] = $idag;   // en besked med nyt tæller også som dagens status
                }
            }
            if (!$linjer) continue;
            // ryd gamle markeringer (> 30 dage)
            $s['sendt'] = array_filter($s['sendt'] ?? [], fn($v) => time() - $v < 30 * 86400);
            $subj = count($emne) === 1 ? $emne[0] : $emne[0] . ' m.fl.';
            $farver = array_column($pkt, 1);
            $koe[] = ['tok' => (string)$tok, 'tid' => time(), 'n' => 0, 'pri' => $pri ?? (in_array('glat', $farver, true) ? 0 : (in_array('salt', $farver, true) ? 1 : 2)), 'subj' => $subj, 'rubrik' => $rubrik ?? $subj, 'linjer' => $linjer, 'pkt' => $pkt];
        }
        unset($s);
        return $koe;
    });
    if ($koe) laes_med_laas("$DIR/mail-koe.json", function (&$d) use ($koe) { $d = array_merge($d, $koe); });
    jsave($STATE, $st);   // gemmes før afsendelsen, så en afbrudt kørsel ikke starter forfra
    // Svar til cron-job.org med det samme (det lægger på efter 30 sek.), og send bagefter.
    ignore_user_abort(true); @set_time_limit(300);
    $svar = json_encode(['ok' => true, 'nye' => count($koe), 'koe' => count(jload("$DIR/mail-koe.json"))]);
    if (function_exists('fastcgi_finish_request')) { echo $svar; fastcgi_finish_request(); }
    else { header('Content-Length: ' . strlen($svar)); header('Connection: close'); echo $svar; while (ob_get_level()) ob_end_flush(); flush(); }
    send_mail_koe();
    send_bekraeft_paamindelser($SUBS);
    send_opsaet_paamindelser($SUBS);
    try { kapacitet_tjek(); } catch (Throwable $e) { error_log('kapacitet: ' . $e->getMessage()); }
    hc();
    exit;
}

// ---------- helbredstjek (til UptimeRobot keyword-overvågning + driftsstatus-siden) ----------
// Ufarlig at kalde så ofte man vil – laver intet, henter ikke data udefra, kun læser gemte filer.
if ($method === 'GET' && $a === 'helbred') {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    $st = jload($STATE);
    $p = [];
    if (empty($st['sidst']) || time() - $st['sidst'] > 20 * 60) $p[] = 'Robotten (datahentning) har ikke kørt de seneste 20 minutter';
    $data_alder = !empty($st['data_genereret']) ? round((time() - strtotime($st['data_genereret'])) / 3600, 1) : null;
    if ($data_alder !== null && $data_alder > STALE_H) $p[] = "Vejdata er $data_alder timer gamle (grænsen er " . STALE_H . ")";
    try { $p = array_merge($p, selvtest()); } catch (Throwable $e) { $p[] = 'Selvtest fejlede: ' . $e->getMessage(); }
    $graense = count(array_filter(flog_laes(3600), fn($r) => ($r['type'] ?? '') === 'grænse'));
    echo json_encode(['status' => $p ? 'FEJL' : 'OK', 'problemer' => $p, 'data_alder_timer' => $data_alder,
        'rate_graense_seneste_time' => $graense, 'tid' => date('c')], JSON_UNESCAPED_UNICODE);
    exit;
}

// ---------- admin ----------
if ($a === 'admin') { define('FS_VARSLER', 1); require __DIR__ . '/varsler-admin.inc.php'; exit; }

// ---------- Min side: hent ----------
if ($method === 'GET' && $a === 'hent') {
    $t = tok($_GET['t'] ?? '');
    $d = jload($SUBS);
    if (!$t || !isset($d[$t])) svar(404, ['ok' => false, 'fejl' => 'ukendt']);
    $s = $d[$t];
    // 30. dec. 2026: hentes fra push-motoren (Cloudflare), hvor de bruges – ikke længere fra den gamle push.json.
    $pm = push_motor('mine-push', ['email' => $s['email']]);
    $push = !empty($pm['ok']) && is_array($pm['push'] ?? null) ? $pm['push'] : [];
    svar(200, ['ok' => true, 'email' => $s['email'], 'omr' => array_values($s['omr'] ?? []), 'mine_omr' => array_values($s['mine_omr'] ?? []), 'nyt' => !empty($s['nyt']), 'bekraeftet' => !empty($s['bekraeftet']), 'push' => $push, 'push_fejl' => empty($pm['ok'])] + varsel_fra($s));
}
if ($method !== 'POST') svar(405, ['ok' => false]);

$in = json_decode(file_get_contents('php://input'), true);
if (!is_array($in)) $in = $_POST;
$handling = $in['handling'] ?? 'tilmeld';

// ---------- Rapport til Thomas (dag/uge): Matomo-tal kommer fra GitHub-robotten (rapport.yml), resten tæller vi her ----------
// Uden nøgle (valgt af Thomas 11. dec.): sender kun til ADMIN, højst én pr. type pr. time og én pr. dag/uge (testkørsel springer dagsspærren over).
if ($handling === 'rapport') {
    if (date('Y-m-d') > '2027-05-01') svar(410, ['ok' => false, 'fejl' => 'rapport slut']);
    date_default_timezone_set('Europe/Copenhagen');
    $type = ($in['type'] ?? '') === 'uge' ? 'uge' : 'dag';
    $m = is_array($in['matomo'] ?? null) ? $in['matomo'] : [];
    $RS = "$DIR/rapport-state.json"; $rs = jload($RS);
    $nk = $type === 'dag' ? date('Y-m-d') : date('o-\WW');
    if (time() - ($rs['sidst_' . $type] ?? 0) < 3600) svar(429, ['ok' => false, 'fejl' => 'højst én pr. time']);
    if (empty($in['test']) && ($rs['sendt_' . $type] ?? '') === $nk) svar(200, ['ok' => true, 'sprunget' => 'allerede sendt']);
    $fra = time() - ($type === 'dag' ? 1 : 7) * 86400;
    $pl = push_motor('admin-liste', []); $ps = is_array($pl['abonnenter'] ?? null) ? $pl['abonnenter'] : [];   // fra Cloudflare (push.json er forældet siden 22. dec.)
    $alleM = jload($SUBS); $ms = array_filter($alleM, fn($s) => !empty($s['bekraeftet']));
    $ubek = count($alleM) - count($ms);
    $mangler = count(array_filter($alleM, fn($s) => empty($s['omr']) && empty($s['saltes']) && empty($s['glat']) && empty($s['dage'])));
    $nyP = count(array_filter($ps, fn($p) => strtotime($p['oprettet'] ?? '') >= $fra));
    $nyM = count(array_filter($ms, fn($s) => strtotime($s['bekraeftet']) >= $fra));
    $fb = []; $ff = __DIR__ . '/data/feedback.jsonl';
    if (file_exists($ff)) foreach (file($ff, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $l) { $j = json_decode($l, true); if ($j && strtotime($j['tid'] ?? '') >= $fra) $fb[] = $j; }
    $sm = array_values(array_filter(array_map(fn($j) => (int)($j['samlet'] ?? 0), $fb)));
    $snit = $sm ? round(array_sum($sm) / count($sm), 1) : null;
    $abo = [];   // abonnenter pr. kommune (push + mail)
    foreach ($ps as $p) foreach (($p['omr'] ?? []) as $o) $abo[$o] = ($abo[$o] ?? 0) + 1;
    foreach ($ms as $s) foreach (($s['omr'] ?? []) as $o) $abo[$o] = ($abo[$o] ?? 0) + 1;
    $km = is_array($m['kommuner'] ?? null) ? $m['kommuner'] : []; $kf = is_array($m['kommuner_forrige'] ?? null) ? $m['kommuner_forrige'] : [];
    arsort($km);
    $min = fn($sek) => sprintf('%d:%02d', intdiv((int)$sek, 60), (int)$sek % 60);
    $pk = [];
    if (!empty($m['fejl'])) $pk[] = ['Matomo-tal mangler: ' . $m['fejl'], 'glat'];
    else {
        $pk[] = [($type === 'dag' ? 'Besøg i går: ' : 'Besøg sidste uge: ') . ($m['besoeg'] ?? '–') . (isset($m['unikke']) ? ' (ca. ' . $m['unikke'] . ' unikke)' : '') . (isset($m['tid_sek']) ? ' · gns. tid ' . $min($m['tid_sek']) . ' min.' : ''), 'info'];
        if (!empty($m['kilder'])) { $t = []; foreach ($m['kilder'] as $k => $v) $t[] = "$k $v"; $pk[] = ['Kilder: ' . implode(' · ', $t), 'info']; }
    }
    $pk[] = ["Push: $nyP nye (i alt " . count($ps) . ") · Mail: $nyM nye (i alt " . count($ms) . ")", 'info'];
    $pk[] = ["Mail-konti: $ubek ikke bekræftet · $mangler mangler områder/varsler", 'info'];
    $kp = kapacitet(); $kpTxt = "Mails sendt via Brevo: {$kp['brugt']} af {$kp['loft']} ({$kp['periode']}, {$kp['pct']} %)";
    $pk[] = [$kpTxt, $kp['pct'] >= 70 ? 'glat' : 'info'];
    $pk[] = ['Feedback: ' . count($fb) . ' nye' . ($snit !== null ? " (gns. $snit/5)" : ''), 'info'];
    if ($type === 'dag') {
        $t = []; foreach ($km as $k => $v) $t[] = "$k $v";
        if ($t) $pk[] = ['Kommuner (enheder med kommunen i Mine områder, denne uge): ' . implode(' · ', $t), 'info'];
    } else {
        foreach ($km as $k => $v) { $d = $v - (int)($kf[$k] ?? 0); $pk[] = ["$k: $v enheder (" . ($d >= 0 ? '+' : '') . $d . " siden sidste uge) · abonnenter " . ($abo[$k] ?? 0), 'info']; }
        foreach ($abo as $k => $v) if (!isset($km[$k])) $pk[] = ["$k: 0 enheder · abonnenter $v", 'info'];
    }
    $subj = $type === 'dag' ? 'FindSalt.dk dagsrapport ' . date('j/n') : 'FindSalt.dk ugerapport uge ' . date('W', time() - 86400);
    $txt = $subj . "\n\n" . implode("\n", array_map(fn($x) => '• ' . $x[0], $pk)) . "\n\nAdmin: " . SELF_URL . "?a=admin\n";
    $dato = $type === 'dag' ? date('j/n', time() - 86400) : 'uge ' . date('W', time() - 86400);
    $html = rapport_html($type, ($type === 'dag' ? 'Dagsrapport · ' : 'Ugerapport · ') . $dato,
        $m + ['nye_p' => $nyP, 'nye_m' => $nyM, 'tot_p' => count($ps), 'tot_m' => count($ms), 'ubek' => $ubek, 'mangler' => $mangler, 'fb' => $fb, 'snit' => $snit, 'km' => $km, 'kf' => $kf, 'abo' => $abo, 'kapacitet' => $kpTxt]);
    send(ADMIN, $subj, $txt, $html);
    $rs['sidst_' . $type] = time(); if (empty($in['test'])) $rs['sendt_' . $type] = $nk; jsave($RS, $rs);
    svar(200, ['ok' => true, 'sendt' => $type]);
}

// ---------- Feedback fra testbrugere (formularen #/feedback i appen) ----------
if ($handling === 'feedback') {
    if (!empty($in['website'])) svar(200, ['ok' => true]);              // robot-fælde
    if (!rate_ok($DIR, 30, 'feedback')) svar(429, ['ok' => false, 'fejl' => 'for mange']);
    $tal = fn($k) => in_array((int)($in[$k] ?? 0), [1, 2, 3, 4, 5], true) ? (int)$in[$k] : null;
    $tekst = fn($k) => mb_substr(trim(strip_tags((string)($in[$k] ?? ''))), 0, 1500);
    $typer = array_values(array_intersect((array)($in['typer'] ?? []), ['mc', 'bil', 'cykel']));
    $email = trim((string)($in['email'] ?? ''));
    if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
    $f = ['tid' => date('c'), 'typer' => $typer, 'samlet' => $tal('samlet'),
          'varsler' => ($in['varsler'] ?? '') === 'ikke' ? 'ikke prøvet' : $tal('varsler'),
          'fast_tjek' => $tal('fast_tjek'), 'anbefale' => $tal('anbefale'), 'betale' => $tal('betale'),
          'bedst' => $tekst('bedst'), 'bedre' => $tekst('bedre'), 'tilfoej' => $tekst('tilfoej'),
          'konkurrence' => $email !== '', 'email' => $email, 'maa_skrive' => $email !== '' && !empty($in['maa_skrive']),
          'kilde' => mb_substr(preg_replace('/[^a-z0-9\-]/', '', strtolower((string)($in['kilde'] ?? ''))), 0, 40),
          'omr' => array_slice(array_map('rens', (array)($in['omr'] ?? [])), 0, 20),
          'enhed' => mb_substr(preg_replace('/[^\p{L}\p{N} \-\.\/]/u', '', (string)($in['enhed'] ?? '')), 0, 60),
          'version' => mb_substr(preg_replace('/[^0-9a-z\.]/', '', (string)($in['version'] ?? '')), 0, 12)];
    // testudgave (kilde test-mc / test-bil / test-cykel): svar pr. opgave + 3 afsluttende spørgsmål
    $opg = [];
    foreach (array_slice((array)($in['opg'] ?? []), 0, 6) as $o) {
        if (!is_array($o)) continue;
        $st = in_array(($o['s'] ?? ''), ['ja', 'delvist', 'nej'], true) ? $o['s'] : '';
        $kk = mb_substr(trim(strip_tags((string)($o['k'] ?? ''))), 0, 500);
        $opg[] = ['s' => $st, 'k' => $kk];
    }
    if (array_filter($opg, fn($o) => $o['s'] !== '' || $o['k'] !== '')) {
        $f['opg'] = $opg;
        $f['svaer'] = $tekst('svaer'); $f['savnet'] = $tekst('savnet');
        $f['vinter'] = in_array(($in['vinter'] ?? ''), ['ja', 'maaske', 'nej'], true) ? $in['vinter'] : '';
    }
    if (!$f['samlet'] && !$f['fast_tjek'] && !$f['anbefale'] && !$f['betale'] && !$f['bedst'] && !$f['bedre'] && !$f['tilfoej'] && empty($f['opg']) && empty($f['svaer']) && empty($f['savnet'])) svar(400, ['ok' => false, 'fejl' => 'tom']);
    file_put_contents("$DIR/feedback.jsonl", json_encode($f, JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
    $v = fn($x) => $x === null ? '–' : (is_int($x) ? "$x/5" : $x);
    $opgtxt = '';
    foreach (($f['opg'] ?? []) as $i => $o) $opgtxt .= "\nOpgave " . ($i + 1) . ": " . ($o['s'] ?: '–') . ($o['k'] !== '' ? ' – ' . $o['k'] : '');
    if (!empty($f['opg'])) $opgtxt .= "\nSvært/uklart: " . ($f['svaer'] ?: '–') . "\nSavnet: " . ($f['savnet'] ?: '–') . "\nBruge i vinter: " . ($f['vinter'] ?: '–') . "\n";
    $txt = "Ny feedback (" . ($f['kilde'] ?: 'appen') . ")\n\nType: " . (implode(', ', $f['typer']) ?: '–') . "\nSamlet: " . $v($f['samlet']) .
        "\nVærdi af varsler: " . $v($f['varsler']) . "\nFast tjek før turen: " . $v($f['fast_tjek']) . "\nAnbefale: " . $v($f['anbefale']) .
        "\nBetale for Pro: " . $v($f['betale']) . "\n" . $opgtxt . "\nMest tilfreds: " . ($f['bedst'] ?: '–') . "\nLaves bedre: " . ($f['bedre'] ?: '–') .
        "\nTilføjes: " . ($f['tilfoej'] ?: '–') . "\n\nKonkurrence: " . ($f['email'] ?: 'nej') . ($f['maa_skrive'] ? ' (må skrive)' : '') .
        "\nOmråder: " . (implode(', ', $f['omr']) ?: '–') . "\nEnhed: " . $f['enhed'] . " · v" . $f['version'] . "\n";
    $TOPG = [
        'test-mc' => ['MC', ['Find dit område, og se om der er saltet i dag', 'Tryk på en vej: hvornår sidst saltet', 'Er der meldt glatføre i dit område', 'Sted uden oplysninger: kan du stole på kortet', 'Ville du tage motorcyklen ud nu']],
        'test-bil' => ['Bil', ['Vejforholdene omkring din bopæl', 'Tilføj et område, og se status', 'Er der meldt glatføre i dit område', 'Er de større veje saltet', 'Sted med manglende oplysninger: hvad betyder det']],
        'test-cykel' => ['Cykel', ['Er der saltet i dit område', 'Er der meldt glatføre i dit område', 'Tjek et andet område', 'Sted uden oplysninger: hvad betyder det', 'Ville du cykle nu']],
    ];
    $kontakt = ['Konkurrence: ' . ($f['email'] ?: 'nej') . ($f['maa_skrive'] ? ' (må skrive)' : ''), 'Områder: ' . (implode(', ', $f['omr']) ?: '–') . ' · ' . $f['enhed'] . ' · v' . $f['version']];
    if (!empty($f['opg']) && isset($TOPG[$f['kilde'] ?? ''])) {
        // Testudgave: tydelig mail med svar pr. opgave (✅ Ja · 🟡 Delvist · ❌ Nej) og testerens egne ord
        [$navn, $titler] = $TOPG[$f['kilde']];
        $ikon = ['ja' => '✅ Ja', 'delvist' => '🟡 Delvist', 'nej' => '❌ Nej'];
        $pk = []; $streg = '';
        foreach ($f['opg'] as $i => $o) {
            $streg .= ['ja' => '✅', 'delvist' => '🟡', 'nej' => '❌'][$o['s']] ?? '▫️';
            $pk[] = [($i + 1) . '. ' . ($titler[$i] ?? 'Opgave') . ' – ' . ($ikon[$o['s']] ?? 'ikke besvaret') . ($o['k'] !== '' ? ' · „' . $o['k'] . '“' : ''), $o['s'] === 'nej' ? 'salt' : ($o['s'] === 'delvist' ? 'glat' : 'info')];
        }
        $vint = ['ja' => 'Ja', 'maaske' => 'Måske', 'nej' => 'Nej'][$f['vinter'] ?? ''] ?? '–';
        $pk[] = ['Samlet: ' . $v($f['samlet']) . ' · Vil bruge i vinter: ' . $vint, 'info'];
        if (!empty($f['svaer'])) $pk[] = ['Svært/uklart: ' . $f['svaer'], 'salt'];
        if (!empty($f['savnet'])) $pk[] = ['Savnet: ' . $f['savnet'], 'glat'];
        $emne = "Testsvar $navn: " . $v($f['samlet']) . " $streg";
        send(ADMIN, $emne, $txt, mail_html("Testsvar – $navn", $streg . ' · Samlet ' . $v($f['samlet']), $pk, ['Åbn i admin', SELF_URL . '?a=admin&fane=feedback'], $kontakt));
        svar(200, ['ok' => true]);
    }
    // Én score pr. linje (ikke flere tal klemt sammen med "·") - nemmere at læse i mailen (Thomas, 19. dec.)
    $pk = [
        ['Samlet: ' . $v($f['samlet']), 'info'],
        ['Fast tjek før turen: ' . $v($f['fast_tjek']), 'info'],
        ['Anbefale: ' . $v($f['anbefale']), 'info'],
        ['Betale for Pro: ' . $v($f['betale']), 'info'],
        ['Værdi af varsler: ' . $v($f['varsler']), 'info'],
    ];
    foreach (['bedst' => 'Mest tilfreds', 'bedre' => 'Laves bedre', 'tilfoej' => 'Tilføjes'] as $k => $lbl) if ($f[$k]) $pk[] = ["$lbl: " . $f[$k], $k === 'bedst' ? 'salt' : 'glat'];
    send(ADMIN, 'FindSalt.dk feedback: ' . $v($f['samlet']) . ($f['kilde'] ? ' · ' . $f['kilde'] : ''), $txt,
        mail_html('Ny feedback', (implode(', ', $f['typer']) ?: 'Ingen type') . ' · ' . ($f['kilde'] ?: 'appen'), $pk, null, $kontakt));
    svar(200, ['ok' => true]);
}

// ---------- Server-til-server: kobl en push-tilmelding til mail-dobbelt-opt-in ----------
// Thomas, 28. dec. 2026 ("00 Overblik"): push-motoren (workers/push-motor, ?a=abonner) skrev kun til Cloudflare
// D1 – e-mailen blev aldrig oprettet som en rigtig mail-abonnent her, kun vist i admin. Bekræftet: 6 af 13
// push-tilmeldte manglede helt en abonnent-post. Denne rute kaldes server-til-server fra push-motoren, lige
// efter en push-tilmelding, og sender PRÆCIS den samme bekræftelsesmail som den almindelige tilmelding
// (dobbelt opt-in – intet bliver en rigtig, aktiv mail-tilmelding, før brugeren selv klikker linket), med
// brugerens allerede valgte områder forudfyldt. Egen hemmelighed (ikke den offentlige tilmeldings IP-grænse,
// som giver mening for en formular, men ikke for Cloudflares skiftende IP'er) – samme mønster som
// PUSH_ADMIN_SECRET. Sender kun mail ved en helt NY e-mail her (findes den allerede, mail eller ej, rører vi
// intet og sender ikke igen – ellers ville hver eneste opdatering af push-indstillinger sende en ny mail).
if ($handling === 'push_sync') {
    if (!PUSH_TILMELD_SECRET || !hash_equals(PUSH_TILMELD_SECRET, (string)($in['n'] ?? ''))) svar(403, ['ok' => false]);
    $email = strtolower(trim((string)($in['email'] ?? '')));
    if (strlen($email) > 200 || !filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
    $omr = [];
    foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) { $o = rens($o); if ($o !== '' && !in_array($o, $omr, true)) $omr[] = $o; }
    if (!$omr) svar(400, ['ok' => false, 'fejl' => 'omraader']);
    $v = varsel_fra($in);   // alle valg fra push (30. dec. 2026), så mail og push starter ens
    if (!varsel_valgt($v)) svar(200, ['ok' => true, 'sprunget' => 'intet at tilbyde på mail']);
    $nyt = !empty($in['nyt']);
    [$ny, $tok2] = laes_med_laas($SUBS, function (&$d) use ($email, $omr, $v, $nyt) {
        foreach ($d as $s) if ($s['email'] === $email) return [false, null];
        $t = bin2hex(random_bytes(16));
        $d[$t] = ['email' => $email, 'omr' => $omr] + $v + ['oprettet' => date('c'), 'sendt' => [], 'kilde' => 'push'] + ($nyt ? ['nyt' => true] : []);
        return [true, $t];
    });
    if ($ny) send_bekraeft_mail($email, $tok2, $omr, $v, false);
    svar(200, ['ok' => true, 'ny' => $ny]);
}

// ---------- Min side: gem / slet (nøglen fra mailen er beviset) ----------
if ($handling === 'gem' || $handling === 'slet') {
    $t = tok($in['t'] ?? '');
    if (!$t) svar(400, ['ok' => false, 'fejl' => 'noegle']);
    $omr = [];
    foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) { $o = rens($o); if ($o !== '' && !in_array($o, $omr, true)) $omr[] = $o; }
    // 'uden_mail': brugeren har kun push og vælger bevidst ingen mail-varsler (ellers kræves mindst ét område og ét valg)
    $uden = !empty($in['uden_mail']);
    if ($handling === 'gem' && !$omr && !$uden) svar(400, ['ok' => false, 'fejl' => 'valg']);
    $nytSat = array_key_exists('nyt', $in); $nyt = !empty($in['nyt']);
    $r = laes_med_laas($SUBS, function (&$d) use ($t, $handling, $omr, $uden, $in, $nytSat, $nyt) {
        if (!isset($d[$t])) return false;
        if ($handling === 'slet') { unset($d[$t]); return true; }
        $v = varsel_fra($in, $d[$t]);
        if (!$uden && !varsel_valgt($v) && !$nyt) return null;
        $d[$t] = array_merge($d[$t], $v); $d[$t]['omr'] = $omr; $d[$t]['opdateret'] = date('c');
        if ($uden) $d[$t]['opsaet_sendt'] = $d[$t]['opsaet_sendt'] ?? date('c');   // et bevidst fravalg – send ikke "vælg dine områder"
        if ($nytSat) { if ($nyt) $d[$t]['nyt'] = true; else unset($d[$t]['nyt']); }
        $d[$t]['bekraeftet'] = $d[$t]['bekraeftet'] ?? date('c');   // klik på link i mail = bekræftet
        unset($d[$t]['ny']);
        return true;
    });
    if ($r === null) svar(400, ['ok' => false, 'fejl' => 'valg']);
    svar($r ? 200 : 404, ['ok' => $r]);
}

// ---------- Mine områder: gem/synk den fulde områdeliste på kontoen – uafhængigt af mail/push-varsler ----------
// Thomas (15. dec., KLAR): "mine_omr" er kontoens egen liste til "Mine områder" på tværs af enheder.
// Den rører hverken "omr" (mail-varsler), "bekraeftet" eller push - rent synkroniseringsfelt, ingen mail sendes.
if ($handling === 'omr_gem') {
    $t = tok($in['t'] ?? '');
    if (!$t) svar(400, ['ok' => false, 'fejl' => 'noegle']);
    $omr = [];
    foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) { $o = rens($o); if ($o !== '' && !in_array($o, $omr, true)) $omr[] = $o; }
    $r = laes_med_laas($SUBS, function (&$d) use ($t, $omr) {
        if (!isset($d[$t])) return false;
        $d[$t]['mine_omr'] = $omr; $d[$t]['mine_omr_opdateret'] = date('c');
        return true;
    });
    svar($r ? 200 : 404, ['ok' => $r]);
}

// ---------- Min side: gem push-indstillinger (for push sat op med samme e-mail, evt. på en anden enhed) ----------
if ($handling === 'gem_push') {
    $t = tok($in['t'] ?? '');
    if (!$t) svar(400, ['ok' => false, 'fejl' => 'noegle']);
    $md = jload($SUBS);
    if (!isset($md[$t])) svar(404, ['ok' => false, 'fejl' => 'ukendt']);
    $email = $md[$t]['email'];
    $omr = [];
    foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) { $o = rens($o); if ($o !== '' && !in_array($o, $omr, true)) $omr[] = $o; }
    if (!$omr) svar(400, ['ok' => false, 'fejl' => 'omraader']);
    $data = ['email' => $email, 'omr' => $omr];
    foreach (['glat', 'saltes', 'dage', 'morgen', 'daglig', 'tider', 'nyt'] as $k) if (array_key_exists($k, $in)) $data[$k] = $in[$k];
    $pm = push_motor('mine-push-gem', $data);   // gemmes i push-motoren (Cloudflare), hvor beskederne sendes fra
    if (empty($pm['ok'])) { flog('push', 'min side gem'); svar(502, ['ok' => false, 'fejl' => 'push']); }
    svar(200, ['ok' => true, 'opdateret' => (int)($pm['opdateret'] ?? 0)]);
}

// ---------- Min side: send login-link ----------
if ($handling === 'link') {
    if (!rate_ok($DIR, 8, 'link')) svar(429, ['ok' => false, 'fejl' => 'for mange']);
    $email = strtolower(trim((string)($in['email'] ?? '')));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
    foreach (jload($SUBS) as $t => $s) if ($s['email'] === $email) {
        send($email, 'Dit link til FindSalt.dk – Min side', "Hej\n\nHer er dit link til at se og ændre dine varsler:\n\n" . minside($t) . "\n\nLinket er personligt – del det ikke.\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n",
            mail_html('Dit link til Min side', 'Her kan du se og ændre dine varsler.', [], ['Åbn Min side', minside($t)], ['Linket er personligt – del det ikke.']));
        break;
    }
    svar(200, ['ok' => true]);   // samme svar, uanset om e-mailen findes
}

// ---------- Min side: login med 4-cifret kode (Thomas 14. dec., KLAR: login skal virke ens på pc/mobil/tablet – mail-linket åbner tit i "forkert" browser/app) ----------
// Koden ligger på selve abonnent-posten i varsler.json (login_kode/login_udloeber/login_forsoeg) – ingen ny datafil.
// Thomas (15. dec., KLAR): login er nu også selve indgangen til at OPRETTE en konto – ikke kun for "allerede tilmeldt".
// En ny e-mail opretter en tom konto (ingen områder, ingen varsler sat) og får koden som alle andre. Kontoen er klar til
// Min side med det samme; push/mail-varsler slås til bagefter, enten på Min side eller via #/pro. E-mailen er dermed
// fanget, uanset om personen nogensinde slår en varsel til – det er selve login-mekanikken, der er "betalingsmuren".
// Thomas (15. dec., KLAR – stramning): da enhver e-mail nu udløser en rigtig kode-mail (før blev ukendte stille
// ignoreret), er der lagt tre ekstra spærringer på, så funktionen ikke kan bruges til at chikanere andres indbakke:
// honeypot (samme trick som tilmeldingsformularen), IP-grænsen, og en grænse pr. e-mail – uafhængigt af IP, så man
// ikke kan omgå den ved at skifte netværk/VPN. Begge hævet fra 3 til 6/time 26. dec. (Thomas, under egen
// gentestning): 3 var for stramt til legitim brug (fejltastet mail, udløbet kode, flere test-mails), og 6 giver
// reel albuerum uden at åbne meget mere op for at spamme en andens indbakke.
if ($handling === 'kode') {
    if (!rate_ok($DIR, NET_KODE, 'kode', ALLE_KODE)) svar(429, ['ok' => false, 'fejl' => $GLOBALS['rate_fejl']]);
    if (!empty($in['website'])) svar(200, ['ok' => true]);   // honeypot – samme svar som normalt, afslører intet
    $email = strtolower(trim((string)($in['email'] ?? '')));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
    $r = laes_med_laas($SUBS, function (&$d) use ($email) {
        $t = null;
        foreach ($d as $tok => $s) { if (($s['email'] ?? '') === $email) { $t = $tok; break; } }
        if ($t === null) { $t = bin2hex(random_bytes(16)); $d[$t] = ['email' => $email, 'omr' => [], 'oprettet' => date('c'), 'sendt' => []]; }
        $nu = time();
        $d[$t]['kode_sendt'] = array_values(array_filter($d[$t]['kode_sendt'] ?? [], fn($x) => $nu - $x < 3600));
        if (count($d[$t]['kode_sendt']) >= 6) return ['fejl' => 'for mange'];
        $kode = (string)random_int(1000, 9999);
        $d[$t]['kode_sendt'][] = $nu;
        $d[$t]['login_kode'] = password_hash($kode, PASSWORD_DEFAULT);
        $d[$t]['login_udloeber'] = $nu + 600;   // 10 min.
        $d[$t]['login_forsoeg'] = 0;
        return ['kode' => $kode];
    });
    if (!empty($r['fejl'])) svar(429, ['ok' => false, 'fejl' => 'for mange']);
    $kode = $r['kode'];
    send($email, 'Din kode til FindSalt.dk – ' . $kode, "Hej\n\nDin kode til Min side er: $kode\n\nDen virker i 10 minutter, på den enhed du skriver den ind på lige nu.\n\nBad du ikke selv om koden, kan du roligt ignorere denne mail.\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n",
        mail_html("Din kode: $kode", 'Skriv koden i FindSalt.dk for at logge ind på Min side. Den virker i 10 minutter.', [], null, ['Bad du ikke selv om koden, kan du roligt ignorere denne mail.']));
    svar(200, ['ok' => true]);
}
if ($handling === 'bekraeft_kode') {
    if (!rate_ok($DIR, NET_BEKRAEFT, 'bekraeft_kode', ALLE_BEKRAEFT)) svar(429, ['ok' => false, 'fejl' => $GLOBALS['rate_fejl']]);   // bruttoforce-beskyttelse ud over de 5 fors. pr. kode
    $email = strtolower(trim((string)($in['email'] ?? '')));
    $kode = preg_replace('/\D/', '', (string)($in['kode'] ?? ''));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($kode) !== 4) svar(400, ['ok' => false, 'fejl' => 'kode']);
    $resultat = laes_med_laas($SUBS, function (&$d) use ($email, $kode) {
        foreach ($d as $t => &$s) {
            if (($s['email'] ?? '') !== $email) continue;
            if (empty($s['login_kode']) || empty($s['login_udloeber'])) return ['fejl' => 'udlobet'];
            if (time() > $s['login_udloeber']) { unset($s['login_kode'], $s['login_udloeber'], $s['login_forsoeg']); return ['fejl' => 'udlobet']; }
            if (($s['login_forsoeg'] ?? 0) >= 5) { unset($s['login_kode'], $s['login_udloeber'], $s['login_forsoeg']); return ['fejl' => 'for mange forsoeg']; }
            if (!password_verify($kode, $s['login_kode'])) { $s['login_forsoeg'] = ($s['login_forsoeg'] ?? 0) + 1; return ['fejl' => 'forkert']; }
            unset($s['login_kode'], $s['login_udloeber'], $s['login_forsoeg']);
            return ['t' => $t];
        }
        return ['fejl' => 'ukendt'];
    });
    if (!empty($resultat['t'])) svar(200, ['ok' => true, 't' => $resultat['t']]);
    svar(400, ['ok' => false, 'fejl' => $resultat['fejl'] ?? 'forkert']);
}
if (date('Y-m-d') >= BETA_SLUT) svar(410, ['ok' => false, 'fejl' => 'beta slut']);

if (!empty($in['website'])) svar(200, ['ok' => true]);              // honeypot
$email = strtolower(trim((string)($in['email'] ?? '')));
if (strlen($email) > 200 || !filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
if (empty($in['samtykke'])) svar(400, ['ok' => false, 'fejl' => 'samtykke']);
$omr = [];
foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) { $o = rens($o); if ($o !== '' && !in_array($o, $omr, true)) $omr[] = $o; }
if (!$omr) svar(400, ['ok' => false, 'fejl' => 'omraader']);
$v = varsel_fra($in); $lod = !empty($in['lod']); $nyt = !empty($in['nyt']);
if (!varsel_valgt($v) && !$nyt) svar(400, ['ok' => false, 'fejl' => 'ingen varsler valgt']);

if (!rate_ok($DIR, NET_TILMELD, 'tilmeld', ALLE_TILMELD)) svar(429, ['ok' => false, 'fejl' => $GLOBALS['rate_fejl']]);

[$tok, $bekraeftet] = laes_med_laas($SUBS, function (&$d) use ($email, $omr, $v, $lod, $nyt) {
    foreach ($d as $t => &$s) if ($s['email'] === $email) {          // findes: ændringer gælder først efter klik i mail
        if ($lod) $s['lod'] = true;
        if ($nyt) $s['nyt'] = true;
        if (empty($s['bekraeftet'])) $s = array_merge($s, $v, ['omr' => $omr]);
        else $s['ny'] = ['omr' => $omr] + $v;
        return [$t, !empty($s['bekraeftet'])];
    }
    $t = bin2hex(random_bytes(16));
    $d[$t] = ['email' => $email, 'omr' => $omr] + $v + ['oprettet' => date('c'), 'sendt' => []] + ($lod ? ['lod' => true] : []) + ($nyt ? ['nyt' => true] : []);
    return [$t, false];
});

send_bekraeft_mail($email, $tok, $omr, $v, $bekraeftet);
svar(200, ['ok' => true, 'bekraeft' => true]);
