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
// Dansk tid overalt i admin (filerne gemmer UTC)
$dk = function ($iso, $f = 'd.m.Y H:i') { try { return $iso ? (new DateTime((string)$iso))->setTimezone(new DateTimeZone('Europe/Copenhagen'))->format($f) : ''; } catch (Throwable $e) { return (string)$iso; } };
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
button.s{background:#fff;color:#b3261e;border-color:#e2b4b0;padding:5px 10px}button.i2{background:#fff;color:#16181b;border-color:#ccc;padding:5px 10px}.n{background:#fff;border-left:4px solid #d9a520;padding:10px 14px;border-radius:8px;margin:12px 0}form.i{display:inline}
.acts{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.acts form{margin:0}table.subs td:last-child{min-width:235px}.tw{overflow-x:auto;border-radius:12px}.tw table{border-radius:0}.gi{font-size:12px;color:#888;margin-top:3px}</style>
<main><p>Find<b>Salt</b><span style='color:#8a8f96'>.dk</span> · admin</p>$body</main></html>";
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
        if (!rate_ok($DIR, 10, 'admin')) $msg = 'For mange forsøg. Prøv igen om en time.';
        elseif (password_verify((string)($_POST['p'] ?? ''), $adm['hash'])) { session_regenerate_id(true); $_SESSION['ok'] = 1; header('Location: ?a=admin'); exit; }
        else $msg = 'Forkert adgangskode.';
    }
    admin_side('Log ind', "<h1>Log ind</h1>" . ($msg ? "<div class=n>{$h($msg)}</div>" : '')
        . "<form method=post><input type=hidden name=csrf value='$csrf'><p><input type=password name=p autocomplete=current-password placeholder='Adgangskode' required autofocus></p><button>Log ind</button></form>");
}

// 3) handlinger
if ($method === 'POST' && $csrf_ok() && ($t = tok($_POST['slet'] ?? ''))) {
    $slettetEmail = null;
    laes_med_laas($SUBS, function (&$d) use ($t, &$slettetEmail) { if (isset($d[$t])) $slettetEmail = $d[$t]['email'] ?? null; unset($d[$t]); });
    $msg = 'Abonnenten er slettet.';
    // 29. dec. 2026 (Top 10 #8, POP): "Slet" ramte før kun mail-abonnenten (varsler.json) – en evt. push-tilmelding
    // for samme e-mail (Cloudflare D1) stod tilbage uden nogen vej til at fjerne den igen herfra. Rydder nu begge
    // dele i samme klik. Fejler helt stille, hvis Cloudflare ikke kan nås – mail-sletningen er allerede gennemført
    // og skal ikke fortrydes/afbrydes af det; Thomas kan altid se i "Push-tilmeldinger" nedenfor, om den stadig er der.
    if ($slettetEmail && PUSH_ADMIN_SECRET !== '') {
        $ctx = stream_context_create(['http' => ['method' => 'POST', 'header' => "Content-Type: application/json\r\n",
            'content' => json_encode(['email' => $slettetEmail]), 'timeout' => 8, 'ignore_errors' => true]]);
        $raw = @file_get_contents(PUSH_URL . '?a=admin-slet&n=' . urlencode(PUSH_ADMIN_SECRET), false, $ctx);
        $j = $raw !== false ? json_decode($raw, true) : null;
        if (is_array($j) && !empty($j['ok']) && !empty($j['antal'])) $msg .= ' Fjernet fra ' . (int)$j['antal'] . ' push-tilmelding(er) samme sted.';
    }
}
// Brevo-plan: styrer, hvornår kapacitets-alarmen går i gang
if ($method === 'POST' && $csrf_ok() && isset(BREVO_PLANER[$_POST['brevoplan'] ?? ''])) {
    $pl = $_POST['brevoplan']; laes_med_laas("$DIR/kapacitet.json", function (&$d) use ($pl) { $d['plan'] = $pl; unset($d['sendt']); });
    $msg = 'Brevo-plan sat til: ' . BREVO_PLANER[$pl] . '.';
}
// Gensend bekræftelse: kun relevant for en ubekræftet abonnent – bruger samme mail som ved tilmelding.
if ($method === 'POST' && $csrf_ok() && ($t = tok($_POST['gensend'] ?? ''))) {
    $d = jload($SUBS);
    if (isset($d[$t]) && empty($d[$t]['bekraeftet'])) {
        send_bekraeft_mail($d[$t]['email'], $t, $d[$t]['omr'] ?? [], varsel_fra($d[$t]), false);
        laes_med_laas($SUBS, function (&$dd) use ($t) { if (isset($dd[$t])) $dd[$t]['gensendt'] = date('c'); });
        $msg = 'Bekræftelsesmailen er sendt igen til ' . $d[$t]['email'] . '.';
    } else $msg = 'Kunne ikke gensende – abonnenten findes ikke eller er allerede bekræftet.';
}
// Send testvarsel: en rigtig mail til support-brug, så man kan tjekke at opsætningen virker – rører ikke "sendt"-tjek.
if ($method === 'POST' && $csrf_ok() && ($t = tok($_POST['testvarsel'] ?? ''))) {
    $d = jload($SUBS);
    if (isset($d[$t])) {
        $s = $d[$t];
        $pk = varsel_liste($s); $valg = array_column($pk, 0);
        $omrTxt = implode(', ', $s['omr'] ?? []);
        send($s['email'], 'Test: sådan ser dine FindSalt.dk-varsler ud',
            "Hej\n\nDette er en testbesked fra FindSalt.dk-admin (ikke en rigtig saltnings- eller glatføremelding) – sendt for at tjekke, at din opsætning virker.\n\n" .
            "Din opsætning lige nu:\nOmråder: $omrTxt\nFår besked " . ($valg ? implode(' og ', $valg) : '(ingen valgt)') . "\n\nSe status: " . APP_URL . "\nFindSalt.dk drives af FindFactory · CVR 46911741 · thomas@findfactory.dk\n",
            mail_html('Test af dine varsler', 'Dette er en testbesked (ikke en rigtig melding) – sendt for at tjekke din opsætning.', $pk,
                ['Se status på kortet', APP_URL], ["Områder: $omrTxt", 'Sendt manuelt fra admin til ' . $s['email'] . '.']));
        $msg = 'Testvarsel sendt til ' . $s['email'] . '.';
    } else $msg = 'Kunne ikke sende testvarsel – abonnenten findes ikke.';
}

// 4) feedback fra testbrugere: ?a=admin&fane=feedback (+ &csv=1 for download)
$FB = "$DIR/feedback.jsonl";
$nav = fn($akt) => "<p style='display:flex;gap:8px'>" . ($akt === 'v' ? "<b>Varsler</b>" : "<a href='?a=admin'>Varsler</a>") . " · " . ($akt === 'f' ? "<b>Feedback</b>" : "<a href='?a=admin&fane=feedback'>Feedback</a>") . " · " . ($akt === 'e' ? "<b>Fejl</b>" : "<a href='?a=admin&fane=fejl'>Fejl</a>") . "</p>";
if (($_GET['fane'] ?? '') === 'fejl') {
    $r7 = function_exists('flog_laes') ? flog_laes(7 * 86400) : [];
    $g = []; foreach ($r7 as $x) { $k = $x['type'] . ($x['d'] !== '' ? ': ' . $x['d'] : ''); $g[$k] = ($g[$k] ?? 0) + 1; } arsort($g);
    $rows = ''; foreach ($g as $k => $n) $rows .= '<tr><td>' . $h($k) . '</td><td>' . $n . '</td></tr>';
    $sidste = ''; foreach (array_slice(array_reverse($r7), 0, 30) as $x) $sidste .= '<tr><td>' . $h($dk($x['t'])) . '</td><td>' . $h($x['type']) . '</td><td>' . $h($x['d']) . '</td></tr>';
    $sp = function_exists('selvtest') ? selvtest() : [];
    // Drift-overblik (25. dec., opgave 13): robottens seneste kørsel + VD-data-alder, samme tal som ?a=helbred
    // bruger til UptimeRobot-alarmen – her vist læsbart til Thomas i stedet for som rå JSON.
    $st = function_exists('jload') && isset($STATE) ? jload($STATE) : [];
    date_default_timezone_set('Europe/Copenhagen');
    $robotTxt = empty($st['sidst']) ? 'har aldrig kørt' : $dk('@' . (int)$st['sidst'], 'H:i') . ' (' . round((time() - $st['sidst']) / 60) . ' min. siden)';
    $robotFejl = empty($st['sidst']) || time() - $st['sidst'] > 20 * 60;
    $dataAlderTxt = empty($st['data_genereret']) ? 'ukendt' : round((time() - strtotime($st['data_genereret'])) / 3600, 1) . ' t';
    $dataFejl = !empty($st['data_genereret']) && (time() - strtotime($st['data_genereret'])) / 3600 > STALE_H;
    admin_side('Fejl', $nav('e') . "<h1>Fejl og drift</h1><div class=k><div><b>" . count($r7) . "</b>fejl seneste 7 dage</div><div><b>" . ($sp ? 'FEJL' : 'OK') . "</b>selvtest nu</div>"
      . "<div><b>" . $h($robotTxt) . "</b>robot sidst kørt</div><div><b>" . $h($dataAlderTxt) . "</b>vejdata-alder</div></div>"
      . ($sp ? "<div class=n>" . $h(implode('; ', $sp)) . "</div>" : '')
      . (($robotFejl || $dataFejl) ? "<div class=n>" . ($robotFejl ? 'Robotten har ikke kørt de seneste 20 minutter. ' : '') . ($dataFejl ? 'Vejdata er over ' . STALE_H . ' timer gamle.' : '') . "</div>" : '')
      . "<h2>Pr. type (7 dage)</h2>" . ($rows ? "<table><tr><th>Type</th><th>Antal</th></tr>$rows</table>" : '<p>Ingen fejl.</p>')
      . "<h2>Seneste 30</h2>" . ($sidste ? "<table><tr><th>Tid</th><th>Type</th><th>Detalje</th></tr>$sidste</table>" : '<p>Ingen fejl.</p>')
      . "<p><small><b>Typer</b> (tiderne er dansk tid)<br>grænse = ét netværk eller én person ramte sit timeloft. Det er værn mod misbrug, ikke et nedbrud<br>fælles grænse = loftet for alle brugere tilsammen blev ramt. Nye brugere afvises resten af timen<br>mail_brevo = Brevo afviste en mail, og den blev forsøgt sendt som almindelig mail<br>mail_koe = varsler ventede over 3 timer i køen og blev ikke sendt<br>mail = mailen kunne slet ikke sendes<br>push = push-motoren svarede med fejl<br>selvtest = selvtesten fandt noget (healthchecks.io giver alarm)</small></p>");
}
if (($_GET['fane'] ?? '') === 'feedback') {
    // slet ét feedback-svar (id = fingeraftryk af linjen i filen)
    $msg = $msg ?? '';
    if ($method === 'POST' && $csrf_ok() && !empty($_POST['fbslet']) && file_exists($FB)) {
        $mål = (string)$_POST['fbslet']; $beh = []; $fundet = 0;
        foreach (file($FB, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $l) { if (!$fundet && substr(sha1($l), 0, 12) === $mål) { $fundet = 1; continue; } $beh[] = $l; }
        if ($fundet) { file_put_contents($FB, $beh ? implode("\n", $beh) . "\n" : '', LOCK_EX); $msg = 'Svaret er slettet.'; }
    }
    $fb = []; $fbid = [];
    if (file_exists($FB)) foreach (file($FB, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $l) { $r = json_decode($l, true); if (is_array($r)) { $fb[] = $r; $fbid[] = substr(sha1($l), 0, 12); } }
    $sp = ['samlet' => 'Samlet vurdering', 'varsler' => 'Værdi af varsler', 'fast_tjek' => 'Fast tjek før turen', 'anbefale' => 'Anbefale til en ven', 'betale' => 'Betale 49 kr./år for Pro'];
    if (($_GET['csv'] ?? '') === '1') {
        header('Content-Type: text/csv; charset=utf-8'); header('Content-Disposition: attachment; filename="findsalt-feedback-' . date('Y-m-d') . '.csv"');
        $o = fopen('php://output', 'w'); fwrite($o, "\xEF\xBB\xBF");
        $kol = ['tid', 'kilde', 'typer', 'samlet', 'varsler', 'fast_tjek', 'anbefale', 'betale', 'bedst', 'bedre', 'tilfoej', 'email', 'maa_skrive', 'omr', 'enhed', 'version', 'opg1', 'opg2', 'opg3', 'opg4', 'opg5', 'svaer', 'savnet', 'vinter'];
        fputcsv($o, $kol, ';');
        foreach ($fb as $r) { foreach ([1,2,3,4,5] as $n) { $x = $r['opg'][$n-1] ?? null; $r['opg'.$n] = $x ? trim($x['s'] . ' ' . $x['k']) : ''; } fputcsv($o, array_map(fn($k) => is_array($r[$k] ?? null) ? implode(', ', $r[$k]) : (is_bool($r[$k] ?? null) ? ($r[$k] ? 'ja' : 'nej') : (string)($r[$k] ?? '')), $kol), ';'); }
        exit;
    }
    // månedlig lodtrækning (til og med 1. maj 2027): feedback med e-mail + varsel-tilmeldte med hak. Tidligere vindere trækkes ikke igen.
    $LOD = "$DIR/lodtraekning.json"; $lod = jload($LOD);
    if (!isset($lod['vindere'])) $lod = ['vindere' => !empty($lod['vinder']) ? [['email' => $lod['vinder'], 'tid' => $lod['tid'] ?? '', 'deltagere' => $lod['deltagere'] ?? 0]] : []];
    $tidl = array_map(fn($v) => strtolower($v['email']), $lod['vindere']);
    $alleMails = array_map(fn($r) => strtolower(trim($r['email'] ?? '')), $fb);
    foreach (jload($SUBS) as $sb) if (!empty($sb['lod']) && !empty($sb['bekraeftet'])) $alleMails[] = strtolower(trim($sb['email'] ?? ''));
    $emails = array_values(array_diff(array_unique(array_filter($alleMails)), $tidl));
    if ($method === 'POST' && $csrf_ok() && !empty($_POST['traek']) && $emails) {
        $lod['vindere'][] = ['email' => $emails[random_int(0, count($emails) - 1)], 'tid' => date('c'), 'deltagere' => count($emails)]; jsave($LOD, $lod);
        $emails = array_values(array_diff($emails, [strtolower($lod['vindere'][count($lod['vindere']) - 1]['email'])]));
        $msg = 'Der er trukket en vinder.';
    }
    $vl = '';
    foreach (array_reverse($lod['vindere']) as $v) $vl .= '<tr><td>' . $h(substr($v['tid'], 0, 10)) . '</td><td><b>' . $h($v['email']) . '</b></td><td>' . $h($v['deltagere']) . ' deltagere</td></tr>';
    // svar pr. opgave i testudgaven (kilde test-mc / test-bil / test-cykel)
    $opgT = '';
    foreach (['test-mc' => 'Motorcyklister', 'test-bil' => 'Bilister', 'test-cykel' => 'Cyklister'] as $kk => $lbl) {
        $rs = array_values(array_filter($fb, fn($r) => ($r['kilde'] ?? '') === $kk && !empty($r['opg'])));
        if (!$rs) continue;
        $opgT .= '<h3>' . $h($lbl) . ' – ' . count($rs) . ' svar</h3><table><tr><th>Opgave</th><th>Ja</th><th>Delvist</th><th>Nej</th><th>Kommentarer</th></tr>';
        for ($i = 0; $i < 6; $i++) {
            $c = ['ja' => 0, 'delvist' => 0, 'nej' => 0]; $k = []; $har = false;
            foreach ($rs as $r) { $o = $r['opg'][$i] ?? null; if (!$o) continue; $har = true; if (isset($c[$o['s']])) $c[$o['s']]++; if (($o['k'] ?? '') !== '') $k[] = $o['k'] . ($o['s'] ? ' (' . $o['s'] . ')' : ''); }
            if (!$har) continue;
            $opgT .= '<tr><td>' . ($i + 1) . '</td><td>' . $c['ja'] . '</td><td>' . $c['delvist'] . '</td><td>' . $c['nej'] . '</td><td><small>' . implode('<br>', array_map($h, $k)) . '</small></td></tr>';
        }
        $vn = ['ja' => 0, 'maaske' => 0, 'nej' => 0]; $sv = []; $sa = [];
        foreach ($rs as $r) { if (isset($vn[$r['vinter'] ?? ''])) $vn[$r['vinter']]++; if (!empty($r['svaer'])) $sv[] = $r['svaer']; if (!empty($r['savnet'])) $sa[] = $r['savnet']; }
        $opgT .= '</table><p><small>Ville bruge siden i vinter: ja ' . $vn['ja'] . ' · måske ' . $vn['maaske'] . ' · nej ' . $vn['nej'] . '</small></p>'
            . ($sv ? '<p><b>Svært/uklart:</b><br>' . implode('<br>', array_map(fn($x) => nl2br($h($x)), $sv)) . '</p>' : '')
            . ($sa ? '<p><b>Savnet:</b><br>' . implode('<br>', array_map(fn($x) => nl2br($h($x)), $sa)) . '</p>' : '');
    }
    $stat = function ($rows) use ($sp) {
        $out = [];
        foreach ($sp as $k => $lbl) {
            $v = array_values(array_filter(array_map(fn($r) => $r[$k] ?? null, $rows), 'is_int'));
            $out[$k] = $v ? [round(array_sum($v) / count($v), 1), count($v), round(100 * count(array_filter($v, fn($x) => $x >= 4)) / count($v))] : null;
        }
        return $out;
    };
    $tot = $stat($fb);
    $kort = '';
    foreach ($sp as $k => $lbl) $kort .= '<div><b>' . ($tot[$k] ? str_replace('.', ',', (string)$tot[$k][0]) : '–') . '</b>' . $h($lbl) . '<br><small>' . ($tot[$k] ? $tot[$k][2] . ' % svarer 4–5 · ' . $tot[$k][1] . ' svar' : 'ingen svar') . '</small></div>';
    $grp = function ($key, $vals) use ($fb, $stat, $sp, $h) {
        $t = '<table><tr><th></th><th>Svar</th>' . implode('', array_map(fn($l) => '<th>' . $h($l) . '</th>', $sp)) . '</tr>';
        foreach ($vals as $val => $lbl) {
            $rows = array_values(array_filter($fb, fn($r) => $key === 'typer' ? in_array($val, $r['typer'] ?? [], true) : (($r['kilde'] ?? '') ?: 'appen') === $val));
            if (!$rows) continue;
            $s = $stat($rows);
            $t .= '<tr><td>' . $h($lbl) . '</td><td>' . count($rows) . '</td>' . implode('', array_map(fn($k) => '<td>' . ($s[$k] ? str_replace('.', ',', (string)$s[$k][0]) : '–') . '</td>', array_keys($sp))) . '</tr>';
        }
        return $t . '</table>';
    };
    $kilder = []; foreach ($fb as $r) { $kk = ($r['kilde'] ?? '') ?: 'appen'; $kilder[$kk] = $kk; }
    $fri = '';
    foreach (array_reverse($fb) as $r) {
        $tx = array_filter(['Mest tilfreds' => $r['bedst'] ?? '', 'Laves bedre' => $r['bedre'] ?? '', 'Tilføjes' => $r['tilfoej'] ?? '']);
        if (!$tx) continue;
        $fri .= '<tr><td>' . $h($dk($r['tid'] ?? '', 'd.m.Y')) . '<br><small>' . $h((($r['kilde'] ?? '') ?: 'appen') . ' · ' . implode(', ', $r['typer'] ?? [])) . '</small></td><td>'
            . implode('<br>', array_map(fn($k, $v) => '<b>' . $h($k) . ':</b> ' . nl2br($h($v)), array_keys($tx), $tx)) . '</td></tr>';
    }
    $alle = '';
    $vis = fn($x) => $x === null || $x === '' ? '–' : (string)$x;
    foreach (array_reverse(array_keys($fb)) as $i) {
        $r = $fb[$i];
        $tx = trim(implode(' | ', array_filter([$r['bedst'] ?? '', $r['bedre'] ?? '', $r['tilfoej'] ?? ''])));
        $alle .= '<tr><td>' . $h($dk($r['tid'] ?? '')) . '<br><small>' . $h((($r['kilde'] ?? '') ?: 'appen') . ' · ' . implode(', ', $r['typer'] ?? [])) . '</small></td><td><small>Samlet ' . $h($vis($r['samlet'] ?? null)) . ' · Varsler ' . $h($vis($r['varsler'] ?? null)) . ' · Tjek ' . $h($vis($r['fast_tjek'] ?? null)) . ' · Anbefale ' . $h($vis($r['anbefale'] ?? null)) . ' · Pro ' . $h($vis($r['betale'] ?? null)) . '</small>'
            . ($tx !== '' ? '<br>' . $h(mb_substr($tx, 0, 160)) : '') . (!empty($r['email']) ? '<br><small>' . $h($r['email']) . '</small>' : '') . '</td>'
            . "<td><form method=post class=i onsubmit=\"return confirm('Slet dette svar? Det kan ikke fortrydes.')\"><input type=hidden name=csrf value='$csrf'><input type=hidden name=fbslet value='{$fbid[$i]}'><button class=s>Slet</button></form></td></tr>";
    }
    $konk = count($emails); $maa = count(array_filter($fb, fn($r) => !empty($r['maa_skrive'])));
    admin_side('Feedback', $nav('f') . "<h1>Feedback fra testbrugere</h1>" . ($msg ? "<div class=n>{$h($msg)}</div>" : '') . "
<div class=k><div><b>" . count($fb) . "</b>svar i alt</div><div><b>$konk</b>med i lodtrækningen</div><div><b>$maa</b>må vi skrive til</div></div>
<h2>Gennemsnit (1–5)</h2><div class=k>$kort</div>
<h2>Svar pr. opgave (testudgaven)</h2>" . ($opgT ?: '<p>Ingen testsvar endnu.</p>') . "
<h2>Pr. kilde</h2>" . $grp('kilde', $kilder) . "
<h2>Pr. type</h2>" . $grp('typer', ['mc' => 'Motorcyklister', 'bil' => 'Bilister', 'cykel' => 'Cyklister']) . "
<h2>Fritekst (nyeste først)</h2>" . ($fri ? "<table>$fri</table>" : '<p>Ingen fritekst endnu.</p>') . "
<h2>Alle svar (slet test-svar her)</h2>" . ($alle ? "<table>$alle</table>" : '<p>Ingen svar.</p>') . "
<h2>Download</h2><p><a href='?a=admin&fane=feedback&csv=1'>Hent alle svar som fil til Excel</a></p>
<h2>Lodtrækning (hver måned til og med 1. maj 2027)</h2>" . ($vl ? "<table>$vl</table>" : '<p>Der er ikke trukket en vinder endnu.</p>') . "
<p><small>Med i puljen nu: $konk (feedback med e-mail + varsel-tilmeldte med hak). Tidligere vindere er ikke med.</small></p>
<form method=post onsubmit=\"return confirm('Træk en vinder blandt $konk deltagere?')\"><input type=hidden name=csrf value='$csrf'><input type=hidden name=traek value=1><button" . ($konk ? '' : ' disabled') . ">Træk en vinder</button></form>
<p><a href='?a=admin&ud=1'>Log ud</a></p>");
}

// 5) overblik
$subs = jload($SUBS);
$bek = array_filter($subs, fn($s) => !empty($s['bekraeftet']));
$omrCount = [];
foreach ($bek as $s) foreach ($s['omr'] as $o) $omrCount[$o] = ($omrCount[$o] ?? 0) + 1;
arsort($omrCount);
$logRows = [];
if (file_exists("$DIR/varsler-log.csv")) { $lines = file("$DIR/varsler-log.csv"); $logRows = array_slice($lines, -15); }
$proN = file_exists("$DIR/pro-tilmeldinger.csv") ? max(0, count(file("$DIR/pro-tilmeldinger.csv")) - 1) : 0;
$st = jload($STATE);
// 28. dec. 2026: push-abonnenter flyttede til Cloudflare D1 i fase 2 trin 2 (ca. 20. dec.) – den gamle
// push.json på one.com er derfor forældet og ikke længere skrevet til. Hentes nu live fra Workeren
// (?a=admin-liste, se workers/push-motor/src/index.js) i stedet, så tabellen viser de rigtige tal.
$push = []; $pushFejl = null;
if (PUSH_ADMIN_SECRET === '') {
    $pushFejl = 'PUSH_ADMIN_SECRET mangler i server/secrets.local.php – kan ikke hente push-tilmeldinger fra Cloudflare.';
} else {
    $ctx = stream_context_create(['http' => ['timeout' => 8, 'ignore_errors' => true]]);
    $raw = @file_get_contents(PUSH_URL . '?a=admin-liste&n=' . urlencode(PUSH_ADMIN_SECRET), false, $ctx);
    $j = $raw !== false ? json_decode($raw, true) : null;
    if (is_array($j) && !empty($j['ok']) && isset($j['abonnenter'])) $push = $j['abonnenter'];
    else $pushFejl = 'Kunne ikke hente push-tilmeldinger fra Cloudflare lige nu (prøv at genindlæse siden).';
}
// Samme navne som i appen, for både mail og push
$varselTxt = fn($s) => $h(implode(' · ', array_merge(array_column(varsel_liste($s), 0), !empty($s['nyt']) ? ['Sæsonstart og nyt'] : [])));
$pushRows = '';
foreach ($push as $p) {
    $pushRows .= '<tr><td>' . $h($p['email'] ?? '<i>– (fra før e-mail blev påkrævet)</i>') . '</td><td>' . $h($dk($p['oprettet'] ?? '', 'd.m.Y')) . '</td><td>' . $h(implode(', ', (array)($p['omr'] ?? []))) . '</td><td>' . $varselTxt($p) . '</td></tr>';
}

$rows = '';
uasort($subs, fn($a, $b) => strcmp($b['oprettet'] ?? '', $a['oprettet'] ?? ''));
foreach ($subs as $t => $s) {
    $bekHtml = !empty($s['bekraeftet']) ? 'ja · ' . $h($dk($s['bekraeftet'])) : '<i>nej</i>';
    $gensendtTxt = !empty($s['gensendt']) ? '<div class=gi>Sidst gensendt: ' . $h($dk($s['gensendt'])) . '</div>' : '';
    $gensendBtn = empty($s['bekraeftet']) ? "<div><form method=post class=i><input type=hidden name=csrf value='$csrf'><input type=hidden name=gensend value='$t'><button class=i2>Gensend</button></form>$gensendtTxt</div>" : '';
    $rows .= '<tr><td>' . $h($s['email']) . '</td><td>' . $h(implode(', ', $s['omr'])) . '</td><td>' . $varselTxt($s)
        . '</td><td>' . $bekHtml . '</td><td>' . $h($dk($s['oprettet'] ?? '', 'd.m.Y')) . '</td>'
        . "<td><div class=acts>$gensendBtn<form method=post class=i><input type=hidden name=csrf value='$csrf'><input type=hidden name=testvarsel value='$t'><button class=i2>Testvarsel</button></form><form method=post class=i onsubmit=\"return confirm('Slet " . $h($s['email']) . "?')\"><input type=hidden name=csrf value='$csrf'><input type=hidden name=slet value='$t'><button class=s>Slet</button></form></div></td></tr>";
}
$kp = kapacitet(); $pst = push_motor('status', []); $opt = '';
foreach (BREVO_PLANER as $k => $navn) $opt .= "<option value='$k'" . ((string)$k === $kp['plan'] ? ' selected' : '') . '>' . $h($navn) . '</option>';
$kapHtml = "<div class=k><div><b>{$kp['pct']} %</b>Brevo: {$kp['brugt']} af {$kp['loft']} {$kp['periode']}</div><div><b>{$kp['dag']}</b>mails i dag</div><div><b>{$kp['koe']}</b>mails i kø</div><div><b>" . (isset($pst['koe']) ? (int)$pst['koe'] : '–') . "</b>push i kø</div></div>"
    . "<form method=post class=i><input type=hidden name=csrf value='$csrf'><p>Brevo-plan: <select name=brevoplan>$opt</select> <button class=i2>Gem plan</button></p></form><p>Alarm på mail ved 70 % og 90 %. Ret planen her, når du opgraderer hos Brevo. Tællingen startede 30. dec. 2026.</p>";
$omrHtml = $omrCount ? implode(', ', array_map(fn($k, $v) => $h($k) . " ($v)", array_keys($omrCount), $omrCount)) : '–';
$logHtml = $logRows ? '<pre style="white-space:pre-wrap;font-size:13px">' . $h(implode('', $logRows)) . '</pre>' : '<p>Ingen varsler sendt endnu.</p>';
admin_side('Overblik', $nav('v') . "<h1>Varsler – overblik</h1>" . ($msg ? "<div class=n>{$h($msg)}</div>" : '') . "
<div class=k><div><b>" . count($bek) . "</b>bekræftede</div><div><b>" . (count($subs) - count($bek)) . "</b>ikke bekræftet</div><div><b>" . count($push) . "</b>push-tilmeldte</div><div><b>$proN</b>gamle Pro-tilmeldinger</div><div><b>" . ($st['sidst'] ?? 0 ? $dk('@' . (int)$st['sidst'], 'H:i') : '–') . "</b>sidste tjek</div></div>
<h2>Kapacitet</h2>$kapHtml
<h2>Områder (bekræftede)</h2><p>$omrHtml</p>
<h2>Abonnenter</h2><div class=tw><table class=subs><tr><th>E-mail</th><th>Områder</th><th>Varsler</th><th>Bekræftet</th><th>Oprettet</th><th></th></tr>$rows</table></div>
<h2>Push-tilmeldinger</h2>" . ($pushFejl ? "<div class=n>" . $h($pushFejl) . "</div>" : '') . "<div class=tw><table><tr><th>E-mail</th><th>Oprettet</th><th>Områder</th><th>Varsler</th></tr>$pushRows</table></div>
<h2>Seneste sendte varsler</h2>$logHtml
<p><a href='?a=admin&ud=1'>Log ud</a></p>");
