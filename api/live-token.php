<?php
/**
 * POST api/live-token.php
 * Mints a short-lived Gemini Live ephemeral token whose session config (model, voice, persona,
 * tools) is locked on the server. The permanent GEMINI_API_KEY never leaves this server.
 *
 * Response: { ok, token, ws_url, model, voice, expires_at, setup }
 */
declare(strict_types=1);
require __DIR__ . '/lib/common.php';
require __DIR__ . '/lib/live-setup.php';

aura_cors_and_method('POST');
$cfg = aura_config();
$body = aura_body(2048);

// Basic request validation: the page sends {"client":"aura-2.0"}; anything else is rejected.
if (($body['client'] ?? '') !== 'aura-2.0') aura_json(400, ['ok' => false, 'error' => 'bad_request']);

if ($cfg['gemini_api_key'] === '' || strpos((string)$cfg['gemini_api_key'], 'PASTE_') === 0) {
    aura_json(503, ['ok' => false, 'error' => 'live_not_configured', 'message' => 'GEMINI_API_KEY is not set on the server.']);
}
if (!function_exists('curl_init')) aura_json(500, ['ok' => false, 'error' => 'curl_missing']);

if (!aura_rate_limit('live-token', (int)$cfg['max_tokens_per_hour_per_ip'], 3600)) {
    aura_log('token_rate_limited');
    aura_json(429, ['ok' => false, 'error' => 'rate_limited', 'message' => 'Too many voice sessions. Please try again later.']);
}

$setup = aura_live_setup();
$now = time();
$expire = gmdate('Y-m-d\TH:i:s\Z', $now + 60 * (int)$cfg['token_ttl_minutes']);
$newSession = gmdate('Y-m-d\TH:i:s\Z', $now + 60 * (int)$cfg['token_new_session_minutes']);

$tokenReq = [
    'uses' => 1,                       // one new session per token (resumption of that session is still allowed)
    'expireTime' => $expire,
    'newSessionExpireTime' => $newSession,
    'bidiGenerateContentSetup' => $setup, // locks model, voice, instructions and tools to this config
];

$ch = curl_init($cfg['token_url']);
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 15,
    CURLOPT_CONNECTTIMEOUT => 8,
    CURLOPT_HTTPHEADER => [
        'Content-Type: application/json',
        'x-goog-api-key: ' . $cfg['gemini_api_key'],
    ],
    CURLOPT_POSTFIELDS => json_encode($tokenReq, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
]);
$resp = curl_exec($ch);
$code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
$err = curl_error($ch);
curl_close($ch);

if ($resp === false) {
    aura_log('token_network_error', ['curl' => substr($err, 0, 120)]);
    aura_json(502, ['ok' => false, 'error' => 'upstream_unreachable']);
}
$data = json_decode((string)$resp, true);
if ($code < 200 || $code >= 300 || !is_array($data) || empty($data['name'])) {
    // Log Google's error message (it never contains our key) but do not forward details to the browser.
    aura_log('token_upstream_error', ['status' => $code, 'msg' => substr((string)($data['error']['message'] ?? ''), 0, 200)]);
    aura_json(502, ['ok' => false, 'error' => 'token_failed', 'status' => $code]);
}

aura_log('token_ok', ['model' => $cfg['live_model']]);
aura_json(200, [
    'ok' => true,
    'token' => $data['name'],
    'ws_url' => $cfg['live_ws_url'],
    'model' => $cfg['live_model'],
    'voice' => $cfg['live_voice'],
    'expires_at' => $expire,
    'setup' => $setup, // identical to the locked config; the browser sends it as the first message
]);
