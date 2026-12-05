<?php
// FindSalt – admin-side for varsler. Åbnes via varsler.php?a=admin. Adgangskoden vælger Thomas selv første gang;
// kun et hash gemmes (data/admin.json). Filen kan ikke køres direkte.
if (!defined('FS_VARSLER')) { http_response_code(404); exit; }

session_set_cookie_params(['lifetime' => 0, 'path' => '/findsalt/', 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
session_name('fsadmin');
session_start();
header('Content-Type: text/html; charset=utf-8');
header('X-Frame-Options: DENY');
header('Cache-Control: no-store');

$ADM = "$DIR/admin.json";
$adm = jload($ADM);
$h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES);
if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(16));
$csrf = $_SESSION['csrf'];
$csrf_ok = fn() => hash_equals($csrf, (string)($_POST['csrf'] ?? ''));
$msg = '';

function admin_side($titel, $body) {
    echo "<!doctype html><html lang=da><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><meta name=robots content=noindex><title>$titel · FindSalt.dk admin</title>
<style>body{font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f3ef;color:#16181b;margin:0;padding:24px 16px}main{max-width:1000px;margin:auto}
h1{font-size:24px}h2{font-size:15px;text-transform:uppercase;letter-spacing:.05em;color:#5d636b;margin-top:28px}
.k{display:flex;gap:12px;flex-wrap:wrap}.k div{background:#fff;border:1px solid #e2e0da;border-radius:12px;padding:12px 16px;min-width:140px}.k b{display:block;font-size:26px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e2e0da;border-radius:12px;overflow:hidden;font-size:14px}th,td{text-align:left;padding:8px 10px;border-top:1px solid #e2e0da;vertical-align:top}th{background:#faf9f6;border-top:0}
input{font:inherit;padding:10px 12px;border:1px solid #ccc;border-radius:10px;width:100%;max-width:320px;box-sizing:border-box}button{font:inherit;padding:9px 14px;border-radius:10px;border:1px solid #16181b;background:#16181b;color:#fff;cursor:pointer}
button.s{background:#fff;color:#b3261e;border-color:#e2b4b0;padding:5px 10px}.n{background:#fff;border-left:4px solid #d9a520;padding:10px 14px;border-radius:8px;margin:12px 0}form.i{display:inline}</style>
<main><p><b>Find</b>Salt · admin</p>$body</main></html>";
    exit;
}

// 1) første gang: vælg adgangskode
if (empty($adm['hash'])) {
    if ($method === 'POST' && $csrf_ok()) {
        $p1 = (string)($_POST['p1'] ?? ''); $p2 = (string)($_POST['p2'] ?? '');
        if (strlen($p1) < 12) $msg = 'Adgangskoden skal være mindst 12 tegn.';
        elseif ($p1 !== $p2) $msg = 'De to adgangskoder er ikke ens.';
        else { jsave($ADM, ['hash' => password_hash($p1, PASSWORD_DEFAULT), 'oprettet' => date('c')]); session_regenerate_id(true); $_SESSION['ok'] = 1; header('Location: ?a=admin'); exit; }
    }
    admin_side('Opret adgangskode', "<h1>Opret adgangskode til admin</h1><p>Vælg en adgangskode på mindst 12 tegn. Den gemmes kun som et hash på webhotellet.</p>"
        . ($msg ? "<div class=n>{$h($msg)}</div>" : '')
        . "<form method=post><input type=hidden name=csrf value='$csrf'><p><input type=password name=p1 autocomplete=new-password placeholder='Adgangskode' required></p>
        <p><input type=password name=p2 autocomplete=new-password placeholder='Gentag adgangskode' required></p><button>Gem og log ind</button></form>");
}

// 2) login / log ud
if (($_GET['ud'] ?? '') === '1') { $_SESSION = []; session_destroy(); header('Location: ?a=admin'); exit; }
if (empty($_SESSION['ok'])) {
    if ($method === 'POST' && $csrf_ok()) {
        if (!rate_ok($DIR, 10)) $msg = 'For mange forsøg. Prøv igen om en time.';
        elseif (password_verify((string)($_POST['p'] ?? ''), $adm['hash'])) { session_regenerate_id(true); $_SESSION['ok'] = 1; header('Location: ?a=admin'); exit; }
        else $msg = 'Forkert adgangskode.';
    }
    admin_side('Log ind', "<h1>Log ind</h1>" . ($msg ? "<div class=n>{$h($msg)}</div>" : '')
        . "<form method=post><input type=hidden name=csrf value='$csrf'><p><input type=password name=p autocomplete=current-password placeholder='Adgangskode' required autofocus></p><button>Log ind</button></form>");
}

// 3) handlinger
if ($method === 'POST' && $csrf_ok() && ($t = tok($_POST['slet'] ?? ''))) {
    laes_med_laas($SUBS, function (&$d) use ($t) { unset($d[$t]); });
    $msg = 'Abonnenten er slettet.';
}

// 4) overblik
$subs = jload($SUBS);
$bek = array_filter($subs, fn($s) => !empty($s['bekraeftet']));
$omrCount = [];
foreach ($bek as $s) foreach ($s['omr'] as $o) $omrCount[$o] = ($omrCount[$o] ?? 0) + 1;
arsort($omrCount);
$logRows = [];
if (file_exists("$DIR/varsler-log.csv")) { $lines = file("$DIR/varsler-log.csv"); $logRows = array_slice($lines, -15); }
$proN = file_exists("$DIR/pro-tilmeldinger.csv") ? max(0, count(file("$DIR/pro-tilmeldinger.csv")) - 1) : 0;
$st = jload($STATE);

$rows = '';
uasort($subs, fn($a, $b) => strcmp($b['oprettet'] ?? '', $a['oprettet'] ?? ''));
foreach ($subs as $t => $s) {
    $rows .= '<tr><td>' . $h($s['email']) . '</td><td>' . $h(implode(', ', $s['omr'])) . '</td><td>' . (!empty($s['glat']) ? 'glat ' : '') . (!empty($s['saltes']) ? 'saltes nu' : '') . (!empty($s['dage']) ? ($s['saltes'] ? ' + ' : '') . $h($s['dage']) . ' dage' : '')
        . '</td><td>' . (!empty($s['bekraeftet']) ? 'ja' : '<i>nej</i>') . '</td><td>' . $h(substr($s['oprettet'] ?? '', 0, 10)) . '</td>'
        . "<td><form method=post class=i onsubmit=\"return confirm('Slet " . $h($s['email']) . "?')\"><input type=hidden name=csrf value='$csrf'><input type=hidden name=slet value='$t'><button class=s>Slet</button></form></td></tr>";
}
$omrHtml = $omrCount ? implode(', ', array_map(fn($k, $v) => $h($k) . " ($v)", array_keys($omrCount), $omrCount)) : '–';
$logHtml = $logRows ? '<pre style="white-space:pre-wrap;font-size:13px">' . $h(implode('', $logRows)) . '</pre>' : '<p>Ingen varsler sendt endnu.</p>';
admin_side('Overblik', "<h1>Varsler – overblik</h1>" . ($msg ? "<div class=n>{$h($msg)}</div>" : '') . "
<div class=k><div><b>" . count($bek) . "</b>bekræftede</div><div><b>" . (count($subs) - count($bek)) . "</b>ikke bekræftet</div><div><b>$proN</b>gamle Pro-tilmeldinger</div><div><b>" . ($st['sidst'] ?? 0 ? date('H:i', $st['sidst']) : '–') . "</b>sidste tjek</div></div>
<h2>Områder (bekræftede)</h2><p>$omrHtml</p>
<h2>Abonnenter</h2><table><tr><th>E-mail</th><th>Områder</th><th>Varsler</th><th>Bekræftet</th><th>Oprettet</th><th></th></tr>$rows</table>
<h2>Seneste sendte varsler</h2>$logHtml
<p><a href='?a=admin&ud=1'>Log ud</a></p>");
