<?php
// FindSalt Pro – tilmelding til "giv mig besked, når Pro er klar".
// Ligger på webhotellet: findstel.dk/findsalt/tilmeld.php. Data i ./data (lukket med .htaccess).
$allowed = ['https://findsalt.dk', 'https://www.findsalt.dk', 'https://thomasfindfactory.github.io'];
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowed, true)) {
    header("Access-Control-Allow-Origin: $origin");
    header('Vary: Origin');
    header('Access-Control-Allow-Methods: POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
}
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }
header('Content-Type: application/json; charset=utf-8');
function svar($code, $data) { http_response_code($code); echo json_encode($data); exit; }
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') svar(405, ['ok' => false]);

$in = json_decode(file_get_contents('php://input'), true);
if (!is_array($in)) $in = $_POST;
if (!empty($in['website'])) svar(200, ['ok' => true]);            // honeypot: robotter udfylder skjult felt

$email = trim((string)($in['email'] ?? ''));
if (strlen($email) > 200 || !filter_var($email, FILTER_VALIDATE_EMAIL)) svar(400, ['ok' => false, 'fejl' => 'email']);
if (empty($in['samtykke'])) svar(400, ['ok' => false, 'fejl' => 'samtykke']);
$omr = [];
foreach (array_slice((array)($in['omraader'] ?? []), 0, 20) as $o) {
    $o = mb_substr(preg_replace('/[^\p{L}\p{N} \-]/u', '', (string)$o), 0, 40);
    if ($o !== '') $omr[] = $o;
}

$dir = __DIR__ . '/data';
if (!is_dir($dir)) mkdir($dir, 0750, true);
if (!file_exists("$dir/.htaccess")) file_put_contents("$dir/.htaccess", "Require all denied\n");

// Beskyttelse mod misbrug: højst 20 tilmeldinger pr. IP pr. time + en fælles øvre grænse (400 pr. time)
// Bag en proxy ser alle brugere ens ud i REMOTE_ADDR – brug da første adresse i X-Forwarded-For (samme princip som varsler.php)
$ip = $_SERVER['REMOTE_ADDR'] ?? '';
foreach (['HTTP_X_FORWARDED_FOR', 'HTTP_X_REAL_IP'] as $k) {
    $v = trim(explode(',', (string)($_SERVER[$k] ?? ''))[0]);
    if ($v !== '' && filter_var($v, FILTER_VALIDATE_IP)) { $ip = $v; break; }
}
$hour = date('YmdH');
$ipKey = hash('sha256', $ip . '|tilmeld|' . $hour);
$globKey = hash('sha256', 'ALLE|tilmeld|' . $hour);
$rlFile = "$dir/rl.json";
$fh = fopen($rlFile, 'c+'); flock($fh, LOCK_EX);
$rl = json_decode((string)stream_get_contents($fh), true) ?: [];
$rl = array_filter($rl, fn($v) => ($v['h'] ?? '') === $hour);
$cnt = ($rl[$ipKey]['n'] ?? 0) + 1; $glob = ($rl[$globKey]['n'] ?? 0) + 1;
$rl[$ipKey] = ['h' => $hour, 'n' => $cnt]; $rl[$globKey] = ['h' => $hour, 'n' => $glob];
ftruncate($fh, 0); rewind($fh); fwrite($fh, json_encode($rl)); fflush($fh); flock($fh, LOCK_UN); fclose($fh);
if ($cnt > 20 || $glob > 400) {
    if ($cnt == 21 || $glob == 401) @file_put_contents("$dir/fejl.jsonl", json_encode(['t' => date('c'), 'type' => 'grænse', 'd' => 'tilmeld'], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
    svar(429, ['ok' => false, 'fejl' => 'for mange']);
}

$file = "$dir/pro-tilmeldinger.csv";
$new = !file_exists($file);
if (!$new && stripos(file_get_contents($file), ',' . $email . ',') !== false) svar(200, ['ok' => true, 'findes' => true]);
$safe = fn($s) => preg_match('/^[=+\-@]/', $s) ? "'" . $s : $s;  // undgå formler i Excel
$fp = fopen($file, 'a');
flock($fp, LOCK_EX);
if ($new) fputcsv($fp, ['tidspunkt', 'email', 'omraader', 'kilde']);
fputcsv($fp, [date('c'), $safe($email), $safe(implode('; ', $omr)), $origin]);
flock($fp, LOCK_UN);
fclose($fp);

$h = "From: FindSalt <info@findstel.dk>\r\nReply-To: thomas@findfactory.dk\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n";
$subj = fn($s) => mb_encode_mimeheader($s, 'UTF-8');
@mail('thomas@findfactory.dk', $subj('FindSalt Pro: ny tilmelding'), "$email\nOmråder: " . implode(', ', $omr) . "\n", $h);
@mail($email, $subj('Tak – du er skrevet op til FindSalt Pro'),
    "Hej\n\nTak for din interesse for FindSalt Pro. Vi giver dig besked, når du kan få besked om saltning i dine områder.\n\n" .
    "Vil du ikke længere høre fra os, så svar bare på denne mail – så sletter vi dig.\n\nVenlig hilsen\nThomas – FindSalt (FindFactory)\nhttps://findsalt.dk\n", $h);
svar(200, ['ok' => true]);
