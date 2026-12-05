<?php
// FindSalt – e-mail-varsler (gratis beta).
// Ligger på webhotellet: findstel.dk/findsalt/varsler.php. Data i ./data (lukket med .htaccess).
//
//   POST (JSON)        tilmeld: {email, omraader[], saltes, glat, dage, samtykke, website}
//   GET ?a=bekraeft&t=  bekræft tilmelding (link i mail)
//   GET ?a=stop&t=      afmeld og slet (link i hver mail)
//   GET ?a=tjek         kaldes af cron-job.org hvert 10. min.: sammenlign data og send varsler
//
// Ingen hemmeligheder her: "tjek" er ufarlig at kalde og må højst køre hvert 2. minut.

const APP_URL   = 'https://thomasfindfactory.github.io/FindSalt/';   // skift til https://findsalt.dk/ når domænet virker
const DATA_URLS = ['https://thomasfindfactory.github.io/FindSalt/data/kommuner.json', 'https://findsalt.dk/data/kommuner.json'];
const SELF_URL  = 'https://findstel.dk/findsalt/varsler.php';
const FROM      = 'FindSalt.dk <info@findstel.dk>';
const ADMIN     = 'thomas@findfactory.dk';
const BETA_SLUT = '2027-04-01';
const STALE_H   = 3;      // data ældre end dette: send intet
const SALT_PAUSE_H = 12;  // højst ét "der saltes nu" pr. område pr. abonnent pr. 12 t
const MAX_MAILS = 300;    // pr. kørsel

$DIR = __DIR__ . '/data';
if (!is_dir($DIR)) mkdir($DIR, 0750, true);
if (!file_exists("$DIR/.htaccess")) file_put_contents("$DIR/.htaccess", "Require all denied\n");
$SUBS  = "$DIR/varsler.json";
$STATE = "$DIR/varsler-state.json";

function jload($f) { return file_exists($f) ? (json_decode(file_get_contents($f), true) ?: []) : []; }
function jsave($f, $d) { file_put_contents($f, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX); }
function navn($k) { return trim(preg_replace('/\s+Kommune$/u', '', (string)$k)); }
function rens($o) { return mb_substr(preg_replace('/[^\p{L}\p{N} \-\.\(\)]/u', '', (string)$o), 0, 40); }
function send($to, $subj, $body) {
    $h = "From: " . FROM . "\r\nReply-To: " . ADMIN . "\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n";
    return @mail($to, mb_encode_mimeheader($subj, 'UTF-8'), $body, $h);
}
function side($titel, $tekst, $link = APP_URL, $linktekst = 'Til FindSalt.dk') {
    header('Content-Type: text/html; charset=utf-8');
    $t = htmlspecialchars($titel); $x = $tekst; $l = htmlspecialchars($link); $lt = htmlspecialchars($linktekst);
    echo "<!doctype html><html lang=da><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>$t · FindSalt.dk</title>
<style>body{font:17px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f3ef;color:#16181b;margin:0;padding:40px 20px}main{max-width:520px;margin:auto}
a.b{display:inline-block;margin-top:16px;background:#16181b;color:#f4f3ef;padding:12px 18px;border-radius:12px;text-decoration:none;font-weight:600}</style>
<main><p><b>Find</b>Salt.dk</p><h1>$t</h1><p>$x</p><a class=b href='$l'>$lt</a><p style='margin-top:32px;font-size:13px;color:#5d636b'>FindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk</p></main></html>";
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
function rate_ok($DIR, $max = 5) {
    $rlFile = "$DIR/rl.json"; $hour = date('YmdH');
    $ipKey = hash('sha256', ($_SERVER['REMOTE_ADDR'] ?? '') . $hour);
    $rl = array_filter(jload($rlFile), fn($v) => ($v['h'] ?? '') === $hour);
    $cnt = ($rl[$ipKey]['n'] ?? 0) + 1;
    $rl[$ipKey] = ['h' => $hour, 'n' => $cnt]; jsave($rlFile, $rl);
    return $cnt <= $max;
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
    if ($r[2]) send(ADMIN, 'FindSalt.dk varsler: ny bekræftet tilmelding', $r[1]['email'] . "\nOmråder: " . implode(', ', $r[1]['omr']) . "\nDer saltes nu: " . ($r[1]['saltes'] ? 'ja' : 'nej') . "\nGlatføre: " . (!empty($r[1]['glat']) ? 'ja' : 'nej') . "\nDage uden saltning: " . ($r[1]['dage'] ?: 'fra') . "\n");
    side('Du er tilmeldt', 'Du får nu en mail, når der sker noget i ' . htmlspecialchars(implode(', ', $r[1]['omr'])) . '. Varslerne er gratis i testperioden til 1. april 2027. Hver mail har et link til at afmelde.', minside($t), 'Se og ret dine varsler');
}

// ---------- tjek og send ----------
if ($method === 'GET' && $a === 'tjek') {
    // Push-beskeder (push.php) tjekkes i samme kørsel – fejl her må aldrig stoppe mailene
    if (file_exists(__DIR__ . '/push.php')) { try { if (!defined('FS_PUSH_LIB')) define('FS_PUSH_LIB', 1); require_once __DIR__ . '/push.php'; $GLOBALS['push_res'] = push_tjek($P_SUBS, $P_STATE, $P_KEYS); } catch (Throwable $e) { error_log('push: ' . $e->getMessage()); } }
    header('Content-Type: application/json; charset=utf-8');
    $st = jload($STATE);
    if (!empty($st['sidst']) && time() - $st['sidst'] < 110) { echo json_encode(['ok' => true, 'sprunget' => 'for tidligt']); exit; }
    $st['sidst'] = time();

    $K = null;
    foreach (getenv('FS_DATA_URL') ? [getenv('FS_DATA_URL')] : DATA_URLS as $u) {   // FS_DATA_URL kun til lokal test
        $ctx = stream_context_create(['http' => ['timeout' => 15, 'header' => "Cache-Control: no-cache\r\n"]]);
        $raw = @file_get_contents($u . '?t=' . time(), false, $ctx);
        if ($raw && ($j = json_decode($raw, true)) && !empty($j['kommuner'])) { $K = $j; break; }
    }
    if (!$K) { jsave($STATE, $st); echo json_encode(['ok' => false, 'fejl' => 'ingen data']); exit; }
    $alder = (time() - strtotime($K['genereret'])) / 3600;
    if ($alder > STALE_H) { jsave($STATE, $st); echo json_encode(['ok' => false, 'fejl' => 'data for gamle', 'timer' => round($alder, 1)]); exit; }

    $nu = [];
    foreach ($K['kommuner'] as $m) $nu[navn($m['kommune'])] = $m;
    $forrige = $st['status'] ?? null;               // status ved sidste tjek
    $st['status'] = array_map(fn($m) => $m['status'], $nu);
    if ($forrige === null) { jsave($STATE, $st); echo json_encode(['ok' => true, 'init' => true]); exit; }  // første kørsel: send intet

    $sendt = 0; $log = [];
    $fk = []; foreach (($K['foere_kommuner'] ?? []) as $k => $f) $fk[navn($k)] = $f;   // kommuner, der kun melder glat
    laes_med_laas($SUBS, function (&$d) use ($nu, $fk, $forrige, &$sendt, &$log) {
        foreach ($d as $tok => &$s) {
            if (empty($s['bekraeftet']) || $sendt >= MAX_MAILS) continue;
            $linjer = []; $emne = [];
            foreach ($s['omr'] as $o) {
                if (!isset($nu[$o]) && !isset($fk[$o])) continue;
                $m = $nu[$o] ?? ['status' => '', 'kommune' => $o]; $label = $o === 'Statsveje' ? 'statsvejene' : $o;
                // 1) der saltes nu – kun ved skift til "salter_nu"
                if (!empty($s['saltes']) && $m['status'] === 'salter_nu' && ($forrige[$o] ?? '') !== 'salter_nu') {
                    $k = "$o|salt";
                    if (time() - ($s['sendt'][$k] ?? 0) > SALT_PAUSE_H * 3600) {
                        $linjer[] = "• Der saltes nu i $label.";
                        $emne[] = "Der saltes nu i $label";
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
                        $linjer[] = "• Kommunen melder glatføre i $label: " . ($x['tekst'] ?? 'vinterføre') . ($del === 'cykelstier' ? ' (cykelstier)' : '') . '.';
                        $emne[] = "Glatføre i $label";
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
                        $linjer[] = "• Der er ikke registreret saltning i $label i $dage dage.";
                        $emne[] = "$dage dage uden saltning i $label";
                        $s['sendt'][$k] = time();
                    }
                }
            }
            if (!$linjer) continue;
            // ryd gamle markeringer (> 30 dage)
            $s['sendt'] = array_filter($s['sendt'] ?? [], fn($v) => time() - $v < 30 * 86400);
            $subj = count($emne) === 1 ? $emne[0] : $emne[0] . ' m.fl.';
            $body = "Hej\n\n" . implode("\n", $linjer) . "\n\nSe status: " . APP_URL . "\n\n" .
                "Husk: \"ingen saltning\" betyder, at der ikke er registreret en saltning – ikke at vejen er fri for salt.\n" .
                "Data: Vejdirektoratet. Varslerne er gratis i testperioden til 1. april 2027.\n\n" .
                "Ret dine varsler: " . minside($tok) . "\nAfmeld: " . SELF_URL . "?a=stop&t=$tok\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n";
            if (send($s['email'], $subj, $body) || getenv('FS_DATA_URL')) { $sendt++; $log[] = [date('c'), substr(hash('sha256', $s['email']), 0, 10), $subj]; }
        }
        unset($s);
    });
    if ($log) { $fp = fopen(__DIR__ . '/data/varsler-log.csv', 'a'); foreach ($log as $r) fputcsv($fp, $r); fclose($fp); }
    jsave($STATE, $st);
    echo json_encode(['ok' => true, 'sendt' => $sendt]);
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
    svar(200, ['ok' => true, 'email' => $s['email'], 'omr' => $s['omr'], 'saltes' => !empty($s['saltes']), 'glat' => !empty($s['glat']), 'dage' => (int)($s['dage'] ?? 0), 'bekraeftet' => !empty($s['bekraeftet'])]);
}
if ($method !== 'POST') svar(405, ['ok' => false]);

$in = json_decode(file_get_contents('php://input'), true);
if (!is_array($in)) $in = $_POST;
$handling = $in['handling'] ?? 'tilmeld';

// ---------- Min side: gem / slet (nøglen fra mailen er beviset) ----------
if ($handling === 'gem' || $handling === 'slet') {
    $t = tok($in['t'] ?? '');
    if (!$t) svar(400, ['ok' => false, 'fejl' => 'noegle']);
    $omr = [];
    foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) { $o = rens($o); if ($o !== '' && !in_array($o, $omr, true)) $omr[] = $o; }
    $saltes = !empty($in['saltes']); $glat = !empty($in['glat']);
    $dage = (int)($in['dage'] ?? 0); if (!in_array($dage, [0, 3, 7, 14], true)) $dage = 0;
    if ($handling === 'gem' && (!$omr || (!$saltes && !$dage && !$glat))) svar(400, ['ok' => false, 'fejl' => 'valg']);
    $r = laes_med_laas($SUBS, function (&$d) use ($t, $handling, $omr, $saltes, $glat, $dage) {
        if (!isset($d[$t])) return false;
        if ($handling === 'slet') { unset($d[$t]); return true; }
        $d[$t]['omr'] = $omr; $d[$t]['saltes'] = $saltes; $d[$t]['glat'] = $glat; $d[$t]['dage'] = $dage; $d[$t]['opdateret'] = date('c');
        $d[$t]['bekraeftet'] = $d[$t]['bekraeftet'] ?? date('c');   // klik på link i mail = bekræftet
        unset($d[$t]['ny']);
        return true;
    });
    svar($r ? 200 : 404, ['ok' => $r]);
}

// ---------- Min side: send login-link ----------
if ($handling === 'link') {
    if (!rate_ok($DIR)) svar(429, ['ok' => false, 'fejl' => 'for mange']);
    $email = strtolower(trim((string)($in['email'] ?? '')));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
    foreach (jload($SUBS) as $t => $s) if ($s['email'] === $email) {
        send($email, 'Dit link til FindSalt.dk – Min side', "Hej\n\nHer er dit link til at se og ændre dine varsler:\n\n" . minside($t) . "\n\nLinket er personligt – del det ikke.\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n");
        break;
    }
    svar(200, ['ok' => true]);   // samme svar, uanset om e-mailen findes
}
if (date('Y-m-d') >= BETA_SLUT) svar(410, ['ok' => false, 'fejl' => 'beta slut']);

if (!empty($in['website'])) svar(200, ['ok' => true]);              // honeypot
$email = strtolower(trim((string)($in['email'] ?? '')));
if (strlen($email) > 200 || !filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
if (empty($in['samtykke'])) svar(400, ['ok' => false, 'fejl' => 'samtykke']);
$omr = [];
foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) { $o = rens($o); if ($o !== '' && !in_array($o, $omr, true)) $omr[] = $o; }
if (!$omr) svar(400, ['ok' => false, 'fejl' => 'omraader']);
$saltes = !empty($in['saltes']); $glat = !empty($in['glat']);
$dage = (int)($in['dage'] ?? 0); if (!in_array($dage, [0, 3, 7, 14], true)) $dage = 0;
if (!$saltes && !$dage && !$glat) svar(400, ['ok' => false, 'fejl' => 'ingen varsler valgt']);

if (!rate_ok($DIR)) svar(429, ['ok' => false, 'fejl' => 'for mange']);   // højst 5 pr. IP pr. time

[$tok, $bekraeftet] = laes_med_laas($SUBS, function (&$d) use ($email, $omr, $saltes, $glat, $dage) {
    foreach ($d as $t => &$s) if ($s['email'] === $email) {          // findes: ændringer gælder først efter klik i mail
        if (empty($s['bekraeftet'])) { $s['omr'] = $omr; $s['saltes'] = $saltes; $s['glat'] = $glat; $s['dage'] = $dage; }
        else $s['ny'] = ['omr' => $omr, 'saltes' => $saltes, 'glat' => $glat, 'dage' => $dage];
        return [$t, !empty($s['bekraeftet'])];
    }
    $t = bin2hex(random_bytes(16));
    $d[$t] = ['email' => $email, 'omr' => $omr, 'saltes' => $saltes, 'glat' => $glat, 'dage' => $dage, 'oprettet' => date('c'), 'sendt' => []];
    return [$t, false];
});

$valg = []; if ($glat) $valg[] = 'når kommunen melder glatføre'; if ($saltes) $valg[] = 'når der saltes'; if ($dage) $valg[] = "når der ikke er saltet i $dage dage";
send($email, $bekraeftet ? 'Bekræft ændring af dine FindSalt.dk-varsler' : 'Bekræft dine FindSalt.dk-varsler',
    "Hej\n\nKlik her for at få besked " . implode(' og ', $valg) . " i " . implode(', ', $omr) . ":\n\n" .
    SELF_URL . "?a=bekraeft&t=$tok\n\nVarslerne er gratis i testperioden til 1. april 2027.\n" .
    "Har du ikke bedt om dette, så gør ingenting – så sker der ikke mere.\n\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n");
svar(200, ['ok' => true, 'bekraeft' => true]);
