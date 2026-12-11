<?php
/**
 * AURA 2.0 — server configuration.
 *
 * SECRETS: never put your real API key in this file if the project goes to GitHub.
 * Priority order for the Gemini key:
 *   1. Environment variable GEMINI_API_KEY   (recommended: hosting panel / Apache SetEnv / docker env)
 *   2. api/config.local.php  (git-ignored, for XAMPP on your own PC)  -> return ['gemini_api_key' => '...'];
 */

$local = [];
if (is_file(__DIR__ . '/config.local.php')) {
    $local = require __DIR__ . '/config.local.php';
    if (!is_array($local)) $local = [];
}

$env = function (string $name, $default = null) {
    $v = getenv($name);
    if ($v === false || $v === '') $v = $_SERVER[$name] ?? $_ENV[$name] ?? null;
    return ($v === null || $v === '') ? $default : $v;
};

return array_merge([
    // ---- Gemini Live (real-time speech-to-speech) ----
    'gemini_api_key'   => $env('GEMINI_API_KEY', ''),
    // Current official Live model (verified Dec 2026 in Google docs). Change here only, never in JS.
    'live_model'       => $env('AURA_LIVE_MODEL', 'gemini-3.8-live'),
    // Prebuilt Gemini voice. Default "Sulafat" (described by Google as "Warm"). Others to audition:
    // Achernar (Soft), Vindemiatrix (Gentle), Leda (Youthful), Aoede (Breezy), Despina (Smooth), Zephyr (Bright).
    'live_voice'       => $env('AURA_LIVE_VOICE', 'Sulafat'),
    // REST endpoint that mints ephemeral tokens, and the WebSocket endpoint the browser connects to with it.
    'token_url'        => $env('AURA_TOKEN_URL', 'https://generativelanguage.googleapis.com/v1beta/auth_tokens'),
    'live_ws_url'      => $env('AURA_LIVE_WS_URL', 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'),
    'token_ttl_minutes'        => 30,  // how long an opened session may live/resume with this token
    'token_new_session_minutes'=> 2,   // browser must open the WebSocket within this time

    // ---- Abuse protection ----
    'max_tokens_per_hour_per_ip' => 20,   // new voice sessions per visitor IP per hour
    'max_quotes_per_minute'      => 60,
    'allowed_origins'  => array_filter(array_map('trim', explode(',', (string)$env('AURA_ALLOWED_ORIGINS', '')))),
    // e.g. AURA_ALLOWED_ORIGINS="https://saddam.dev,https://www.saddam.dev". Empty = same-origin only.

    // ---- Store identity (used in the assistant's instructions) ----
    'store_name'       => 'AURA',
    'assistant_name'   => 'Aura',
    'creator'          => 'Saddam Hossen (Saddam.dev)',
    'currency'         => 'USD',
    'promo_codes'      => ['SAVE10' => 0.10, 'AURA15' => 0.15],

    // ---- Optional text fallback (v2 chat.php, Anthropic). Leave empty to disable. ----
    'api_key'          => $env('ANTHROPIC_API_KEY', ''),
    'model'            => $env('AURA_TEXT_MODEL', 'claude-haiku-5-5'),
    'max_tokens'       => 700,
    'max_requests_per_minute' => 20,
    'creator_name'     => 'Saddam Hossen (Saddam.dev)',

    'debug_log'        => false, // logs request metadata only (never keys, never audio) to api/logs/
], $local);
