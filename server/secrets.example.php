<?php
// Skabelon. Kopiér denne fil til secrets.local.php (den fil er i .gitignore og havner ALDRIG i git)
// og indsæt den rigtige Brevo API-nøgle. secrets.local.php uploades manuelt til webhotellet
// ved siden af varsler.php – ikke via GitHub/Cloudflare-pipelinen.
define('BREVO_API_KEY', 'DIN_BREVO_API_NOEGLE_HER');
// 28. dec. 2026: delt hemmelighed med Cloudflare Workerens ?a=admin-liste (samme værdi som
// `wrangler secret put ADMIN_LIST_SECRET` i workers/push-motor) – lader admin-siden hente de
// rigtige, aktuelle push-tilmeldinger fra D1 i stedet for den forældede push.json på one.com.
define('PUSH_ADMIN_SECRET', 'SAMME_VAERDI_SOM_ADMIN_LIST_SECRET_PAA_WORKEREN');
// 28. dec. 2026: delt hemmelighed med Cloudflare Workerens ?a=abonner (samme værdi som
// `wrangler secret put PUSH_TILMELD_SECRET` i workers/push-motor) – lader push-motoren kalde varsler.php
// server-til-server lige efter en push-tilmelding, så brugeren også får tilbudt mail-dobbelt-opt-in med sine
// allerede valgte områder forudfyldt (se handling=push_sync i varsler.php).
define('PUSH_TILMELD_SECRET', 'SAMME_VAERDI_SOM_PUSH_TILMELD_SECRET_PAA_WORKEREN');
