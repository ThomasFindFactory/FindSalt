<?php
// FindSalt – push-beskeder (Web Push med VAPID, uden payload).
// Ligger på webhotellet: findstel.dk/findsalt/push.php. Data i ./data (lukket med .htaccess).
//
//   GET  ?a=key          offentlig VAPID-nøgle (laves automatisk første gang; den private nøgle forlader aldrig serveren)
//   POST ?a=abonner      {sub:{endpoint,keys}, omr[], email, glat, saltes, morgen, tider[], daglig}
//   POST ?a=stop         {endpoint}
//   GET  ?a=besked&ep=   seneste besked til denne telefon (service worker henter den, når der kommer et push)
//   POST ?a=test         {endpoint} – send et test-push (højst 3 pr. time pr. telefon)
//   GET  ?a=tjek         LUKKET 22. dec. 2026 – flyttet til Cloudflare Worker (findsalt-push), svarer 410
//
// Beskeden sendes uden indhold: telefonen får et "prik" og henter selv teksten her. Så skal vi ikke kryptere indhold.

if (!defined('FS_PUSH_LIB')) define('FS_PUSH_LIB', 0);

const P_APP_URL   = 'https://findsalt.dk/';
const P_DATA_URLS = ['https://findsalt.dk/data/kommuner.json', 'https://thomasfindfactory.github.io/FindSalt/data/kommuner.json'];
const P_CONTACT   = 'mailto:info@findfactory.dk';
const P_STALE_H   = 3;
const P_SALT_PAUSE_H = 12;
const P_MORGEN    = '05:30';
const P_MAX       = 500;      // push pr. kørsel

$P_DIR = __DIR__ . '/data';
if (!is_dir($P_DIR)) mkdir($P_DIR, 0750, true);
if (!file_exists("$P_DIR/.htaccess")) file_put_contents("$P_DIR/.htaccess", "Require all denied\n");
$P_SUBS  = "$P_DIR/push.json";
$P_STATE = "$P_DIR/push-state.json";
$P_KEYS  = "$P_DIR/push-vapid.json";

function p_jload($f) { return file_exists($f) ? (json_decode(file_get_contents($f), true) ?: []) : []; }
function p_jsave($f, $d) { file_put_contents($f, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), LOCK_EX); }
function p_b64u($s) { return rtrim(strtr(base64_encode($s), '+/', '-_'), '='); }
function p_navn($k) { return trim(preg_replace('/\s+Kommune$/u', '', (string)$k)); }
function p_id($endpoint) { return substr(hash('sha256', (string)$endpoint), 0, 32); }
function p_laas($f, $fn) {
    $fp = fopen($f, 'c+'); flock($fp, LOCK_EX);
    $d = json_decode(stream_get_contents($fp), true) ?: [];
    $res = $fn($d);
    ftruncate($fp, 0); rewind($fp); fwrite($fp, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
    flock($fp, LOCK_UN); fclose($fp);
    return $res;
}

// ---------- VAPID ----------
function p_keys($file) {
    $k = p_jload($file);
    if (!empty($k['pem']) && !empty($k['pub'])) return $k;
    $res = openssl_pkey_new(['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]);
    openssl_pkey_export($res, $pem);
    $d = openssl_pkey_get_details($res);
    $pub = "\x04" . str_pad($d['ec']['x'], 32, "\0", STR_PAD_LEFT) . str_pad($d['ec']['y'], 32, "\0", STR_PAD_LEFT);
    $k = ['pem' => $pem, 'pub' => p_b64u($pub), 'lavet' => date('c')];
    p_jsave($file, $k);
    @chmod($file, 0600);
    return $k;
}
function p_der2raw($der) {   // ECDSA-signatur fra DER til 64 byte r||s
    $o = 3; $lr = ord($der[$o]); $r = substr($der, $o + 1, $lr); $o += 1 + $lr + 1; $ls = ord($der[$o]); $s = substr($der, $o + 1, $ls);
    $r = str_pad(ltrim($r, "\0"), 32, "\0", STR_PAD_LEFT); $s = str_pad(ltrim($s, "\0"), 32, "\0", STR_PAD_LEFT);
    return $r . $s;
}
function p_jwt($aud, $keys) {
    $h = p_b64u(json_encode(['typ' => 'JWT', 'alg' => 'ES256']));
    $c = p_b64u(json_encode(['aud' => $aud, 'exp' => time() + 12 * 3600, 'sub' => P_CONTACT], JSON_UNESCAPED_SLASHES));
    openssl_sign("$h.$c", $sig, $keys['pem'], OPENSSL_ALGO_SHA256);
    return "$h.$c." . p_b64u(p_der2raw($sig));
}
// Send et tomt push. Returnerer HTTP-status (201 = ok, 404/410 = abonnementet findes ikke mere).
function p_send($endpoint, $keys, $urgency = 'normal') {
    $u = parse_url($endpoint);
    if (!$u || ($u['scheme'] ?? '') !== 'https') return 0;
    $aud = $u['scheme'] . '://' . $u['host'];
    $hdr = ['TTL: 21600', 'Urgency: ' . $urgency, 'Content-Length: 0',
            'Authorization: vapid t=' . p_jwt($aud, $keys) . ', k=' . $keys['pub']];
    if (getenv('FS_PUSH_FAKE')) { file_put_contents(getenv('FS_PUSH_FAKE'), $endpoint . "\n", FILE_APPEND); return 201; }
    $ch = curl_init($endpoint);
    curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => '', CURLOPT_HTTPHEADER => $hdr,
        CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
    curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if (($code < 200 || $code >= 300) && $code !== 404 && $code !== 410) @file_put_contents(__DIR__ . '/data/fejl.jsonl', json_encode(['t' => date('c'), 'type' => 'push', 'd' => 'HTTP ' . $code . ' ' . ($u['host'] ?? '')], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
    return $code;
}

// ---------- tjek: kaldes fra varsler.php ----------
function p_foere($K, $navn) {
    foreach ([$K['kommuner'] ?? [], $K['foere_kommuner'] ?? []] as $src)
        foreach ($src as $k => $v) {
            $f = isset($v['kommune']) ? ($v['foere'] ?? null) : $v;
            if (p_navn($k) === $navn && $f) return $f;
        }
    return null;
}
function push_tjek($P_SUBS, $P_STATE, $P_KEYS, $K = null) {
    $st = p_jload($P_STATE);
    if (!empty($st['sidst']) && time() - $st['sidst'] < 110) return ['sprunget' => 'for tidligt'];
    $st['sidst'] = time();
    if (!$K) {
        foreach (getenv('FS_DATA_URL') ? [getenv('FS_DATA_URL')] : P_DATA_URLS as $u) {
            $raw = @file_get_contents($u . '?t=' . time(), false, stream_context_create(['http' => ['timeout' => 15]]));
            if ($raw && ($j = json_decode($raw, true)) && !empty($j['kommuner'])) { $K = $j; break; }
        }
    }
    if (!$K) { p_jsave($P_STATE, $st); return ['fejl' => 'ingen data']; }
    if ((time() - strtotime($K['genereret'])) / 3600 > P_STALE_H) { p_jsave($P_STATE, $st); return ['fejl' => 'data for gamle']; }

    $nu = []; foreach ($K['kommuner'] as $m) $nu[p_navn($m['kommune'])] = $m;
    $forrige = $st['status'] ?? null;
    $st['status'] = array_map(fn($m) => $m['status'], $nu);
    // "Der saltes nu" skal udløses af VD's eget live-signal (mindst én rute er salter_nu lige nu) – ikke af
    // kommunens samlede status (sedlen), som nu kræver en bredere andel af ruterne for at vise "Saltes nu"
    // (19. dec. 2026). Ellers ville en reel, aktiv saltning i fx 1 ud af 31 ruter aldrig udløse et varsel.
    $forrige_salt = $st['salter_nu_ruter'] ?? null;
    $st['salter_nu_ruter'] = array_map(fn($m) => !empty($m['fordeling']['salter_nu']), $nu);
    if ($forrige === null) { p_jsave($P_STATE, $st); return ['init' => true]; }

    $tz = new DateTimeZone('Europe/Copenhagen');
    $lokal = new DateTime('now', $tz);
    $idag = $lokal->format('Y-m-d');
    $nu_min = (int)$lokal->format('H') * 60 + (int)$lokal->format('i');
    $keys = p_keys($P_KEYS);
    $sendt = 0; $fjernet = 0;

    p_laas($P_SUBS, function (&$d) use ($K, $nu, $forrige, $forrige_salt, $keys, $idag, $nu_min, &$sendt, &$fjernet) {
        foreach ($d as $id => &$s) {
            if ($sendt >= P_MAX) break;
            $linjer = []; $titel = null; $haster = false;
            foreach ($s['omr'] ?? [] as $o) {
                $label = $o === 'Statsveje' ? 'statsvejene' : $o;
                $m = $nu[$o] ?? null;
                // 1) glat – ny melding fra kommunen
                if (!empty($s['glat'])) {
                    $f = $o === 'Statsveje' ? ($m['foere'] ?? null) : p_foere($K, $o);
                    $g = $f['veje'] ?? null; $c = $f['cykelstier'] ?? null;
                    foreach ([$g, $c] as $x) {
                        if (($x['status'] ?? '') !== 'glat') continue;
                        $k = "$o|glat|" . ($x['tidspunkt'] ?? '');
                        if (!empty($s['sendt'][$k])) continue;
                        $s['sendt'][$k] = time();
                        $linjer[] = "Glatføre i $label: " . ($x['tekst'] ?? 'vinterføre');
                        $titel = $titel ?? "⚠ Glatføre i $label"; $haster = true;
                        break;
                    }
                }
                // 2) der saltes nu – ved skift til mindst én rute salter_nu, højst hver 12. time
                if (!empty($s['saltes']) && $m && !empty($m['fordeling']['salter_nu']) && empty($forrige_salt[$o])) {
                    $k = "$o|salt";
                    if (time() - ($s['sendt'][$k] ?? 0) > P_SALT_PAUSE_H * 3600) {
                        $s['sendt'][$k] = time();
                        $linjer[] = "Der saltes nu i $label.";
                        $titel = $titel ?? "Der saltes nu i $label";
                    }
                }
            }
            // 3) morgenvarsel 05.30 – kun hvis der er glat eller er saltet i nat
            // tider: 05.30 (gratis, fast) + op til 3 valgfrie (Pro, gratis i beta). Vindue 90 min pr. tidspunkt.
            $tider = !empty($s['morgen']) ? [P_MORGEN] : [];
            foreach ((array)($s['tider'] ?? []) as $tt) if (preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', (string)$tt) && !in_array($tt, $tider, true)) $tider[] = $tt;
            $tider = array_slice($tider, 0, 4);
            $aktuel = null;
            foreach ($tider as $tt) {
                $tm = (int)substr($tt, 0, 2) * 60 + (int)substr($tt, 3, 2);
                if ($nu_min >= $tm && $nu_min < $tm + 90 && (($s['tider_sendt'][$tt] ?? '') !== $idag) && !(($tt === P_MORGEN) && ($s['morgen_sendt'] ?? '') === $idag)) { $aktuel = $tt; break; }
            }
            if ($aktuel !== null) {
                // Hilsen efter det valgte tidspunkt (ikke "God morgen" kl. 12): før 10 morgen, 10–17 hej, derefter aften
                $timeA = (int)substr($aktuel, 0, 2);
                $hils = $timeA < 10 ? 'God morgen' : ($timeA < 17 ? 'Hej' : 'God aften');
                $nat = $timeA < 10 ? 'i nat' : 'i dag';
                $m_l = [];
                foreach ($s['omr'] ?? [] as $o) {
                    $label = $o === 'Statsveje' ? 'statsvejene' : $o;
                    $f = $o === 'Statsveje' ? ($nu[$o]['foere'] ?? null) : p_foere($K, $o);
                    if (($f['veje']['status'] ?? '') === 'glat' || ($f['cykelstier']['status'] ?? '') === 'glat') { $m_l[] = "Glatføre i $label"; continue; }
                    $t = $nu[$o]['seneste_saltning'] ?? null;
                    if ($t && time() - strtotime($t) < 12 * 3600 && time() - ($s['sendt']["$o|salt"] ?? 0) > 3 * 3600) $m_l[] = "Saltet $nat i $label";   // ikke dublet af "Der saltes nu" sendt inden for 3 timer
                }
                $s['tider_sendt'][$aktuel] = $idag; if ($aktuel === P_MORGEN) $s['morgen_sendt'] = $idag;
                if ($m_l) { array_unshift($linjer, implode(' · ', $m_l)); $titel = $hils . ' – tjek vejen, før du kører'; }
                elseif (!$linjer && !empty($s['daglig']) && !empty($s['omr'])) {   // Pro (gratis i beta): daglig status, også når der intet er sket
                    $navne = array_map(fn($o) => $o === 'Statsveje' ? 'statsvejene' : $o, array_values($s['omr']));
                    $sidste = array_pop($navne); $liste = $navne ? implode(', ', $navne) . ' og ' . $sidste : $sidste;
                    array_unshift($linjer, 'Intet nyt – ingen glatføre og ingen saltning i ' . $liste);
                    $titel = $hils . ' – tjek vejen, før du kører';
                }
            }
            if (!$linjer) continue;
            $s['sendt'] = array_filter($s['sendt'] ?? [], fn($v) => time() - $v < 30 * 86400);
            $s['besked'] = ['titel' => $titel, 'tekst' => implode("\n", $linjer), 'tid' => date('c'), 'url' => P_APP_URL];
            $code = p_send($s['endpoint'], $keys, $haster ? 'high' : 'normal');
            if ($code === 404 || $code === 410) { unset($d[$id]); $fjernet++; continue; }
            if ($code >= 200 && $code < 300) $sendt++;
        }
        unset($s);
    });
    p_jsave($P_STATE, $st);
    return ['sendt' => $sendt, 'fjernet' => $fjernet];
}

if (FS_PUSH_LIB) return;   // indlæst som bibliotek fra varsler.php

// ---------- HTTP ----------
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$a = $_GET['a'] ?? '';
$allowed = ['https://findsalt.dk', 'https://www.findsalt.dk', 'https://thomasfindfactory.github.io'];
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowed, true) || getenv('FS_DATA_URL')) {
    header('Access-Control-Allow-Origin: ' . ($origin ?: '*'));
    header('Vary: Origin');
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
}
if ($method === 'OPTIONS') { http_response_code(204); exit; }
function p_svar($code, $data) { header('Content-Type: application/json; charset=utf-8'); header('Cache-Control: no-store'); http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES); exit; }
function p_body() { return json_decode(file_get_contents('php://input') ?: '', true) ?: []; }
function p_ep_ok($ep) { return is_string($ep) && strlen($ep) < 1000 && preg_match('#^https://[a-z0-9.\-]+(:\d+)?/#i', $ep); }
function p_email_ok($e) { return is_string($e) && strlen($e) < 190 && preg_match('/^[^@\s]+@[^@\s]+\.[^@\s]+$/', $e); }

if ($a === 'key') p_svar(200, ['key' => p_keys($P_KEYS)['pub']]);

// Lukket 22. dec. 2026 (teknisk audit): push-afsendelse er flyttet til Cloudflare Workeren
// (findsalt-push), og varsler.php kalder bevidst ikke længere denne rute (se varsler.php).
// Ruten stod åben uden hemmelighed, selvom intet legitimt længere kaldte den – lukket helt
// i stedet for at tilføje en hemmelighed, da den er overflødig. push_tjek()-funktionen og
// push.json/push-state.json/push-vapid.json rører vi ikke (se note ved varsler.php?a=tjek).
if ($a === 'tjek') p_svar(410, ['ok' => false, 'fejl' => 'flyttet til Cloudflare Worker']);

if ($method === 'POST' && $a === 'abonner') {
    $b = p_body(); $ep = $b['sub']['endpoint'] ?? '';
    if (!p_ep_ok($ep)) p_svar(400, ['ok' => false, 'fejl' => 'ugyldigt abonnement']);
    $email = trim((string)($b['email'] ?? ''));
    if (!p_email_ok($email)) p_svar(400, ['ok' => false, 'fejl' => 'ugyldig e-mail']);
    $omr = array_values(array_unique(array_filter(array_map(fn($o) => mb_substr(preg_replace('/[^\p{L}\p{N} \-\.]/u', '', (string)$o), 0, 40), (array)($b['omr'] ?? [])))));
    $omr = array_slice($omr, 0, 30);
    if (!$omr) p_svar(400, ['ok' => false, 'fejl' => 'vælg mindst ét område']);
    $id = p_id($ep);
    p_laas($P_SUBS, function (&$d) use ($id, $ep, $omr, $email, $b) {
        $old = $d[$id] ?? [];
        $d[$id] = ['endpoint' => $ep, 'omr' => $omr, 'email' => $email, 'glat' => !empty($b['glat']), 'saltes' => !empty($b['saltes']), 'morgen' => !empty($b['morgen']), 'daglig' => !empty($b['daglig']),
                   'tider' => array_slice(array_values(array_unique(array_filter((array)($b['tider'] ?? []), fn($t) => preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', (string)$t)))), 0, 3),
                   'tider_sendt' => $old['tider_sendt'] ?? [],
                   'oprettet' => $old['oprettet'] ?? date('c'), 'opdateret' => date('c'), 'sendt' => $old['sendt'] ?? [], 'morgen_sendt' => $old['morgen_sendt'] ?? ''];
    });
    p_svar(200, ['ok' => true, 'id' => $id]);
}

if ($method === 'POST' && $a === 'stop') {
    $ep = p_body()['endpoint'] ?? '';
    $id = p_id($ep);
    p_laas($P_SUBS, function (&$d) use ($id) { unset($d[$id]); });
    p_svar(200, ['ok' => true]);
}

if ($a === 'besked') {
    $id = p_id($_GET['ep'] ?? '');
    $s = p_jload($P_SUBS)[$id] ?? null;
    $b = $s['besked'] ?? null;
    p_svar(200, $b ? ['titel' => $b['titel'], 'tekst' => $b['tekst'], 'url' => $b['url']] : ['titel' => 'FindSalt.dk', 'tekst' => 'Tjek vejen, før du kører.', 'url' => P_APP_URL]);
}

if ($method === 'POST' && $a === 'test') {
    $ep = p_body()['endpoint'] ?? '';
    $id = p_id($ep);
    $res = p_laas($P_SUBS, function (&$d) use ($id) {
        if (empty($d[$id])) return 'ukendt';
        $t = array_filter($d[$id]['test'] ?? [], fn($v) => time() - $v < 3600);
        if (count($t) >= 3) return 'for mange';
        $t[] = time(); $d[$id]['test'] = array_values($t);
        $d[$id]['besked'] = ['titel' => 'Push virker 👍', 'tekst' => 'Sådan ser en besked fra FindSalt.dk ud. Tjek vejen, før du kører.', 'tid' => date('c'), 'url' => P_APP_URL];
        return 'ok';
    });
    if ($res !== 'ok') p_svar($res === 'ukendt' ? 404 : 429, ['ok' => false, 'fejl' => $res]);
    $code = p_send($ep, p_keys($P_KEYS), 'high');
    if ($code === 404 || $code === 410) { p_laas($P_SUBS, function (&$d) use ($id) { unset($d[$id]); }); p_svar(410, ['ok' => false, 'fejl' => 'abonnement udløbet']); }
    p_svar($code >= 200 && $code < 300 ? 200 : 502, ['ok' => $code >= 200 && $code < 300, 'http' => $code]);
}

p_svar(404, ['ok' => false]);
