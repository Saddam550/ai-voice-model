<?php
/**
 * Shared helpers for AURA 2.0 endpoints: config, origin check, JSON IO, rate limiting, safe logging.
 */
declare(strict_types=1);

function aura_config(): array {
    static $cfg = null;
    if ($cfg === null) $cfg = require __DIR__ . '/../config.php';
    return $cfg;
}

function aura_json(int $status, array $body): void {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

/** Same-origin by default; cross-origin only for origins listed in AURA_ALLOWED_ORIGINS. */
function aura_cors_and_method(string $method = 'POST'): void {
    $cfg = aura_config();
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin !== '') {
        $host = $_SERVER['HTTP_HOST'] ?? '';
        $sameOrigin = (parse_url($origin, PHP_URL_HOST) . (parse_url($origin, PHP_URL_PORT) ? ':' . parse_url($origin, PHP_URL_PORT) : '')) === $host;
        $allowed = $sameOrigin || in_array($origin, $cfg['allowed_origins'], true);
        if (!$allowed) aura_json(403, ['ok' => false, 'error' => 'origin_not_allowed']);
        if (!$sameOrigin) {
            header('Access-Control-Allow-Origin: ' . $origin);
            header('Vary: Origin');
            header('Access-Control-Allow-Methods: ' . $method . ', OPTIONS');
            header('Access-Control-Allow-Headers: Content-Type');
            header('Access-Control-Max-Age: 600');
        }
    }
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== $method) aura_json(405, ['ok' => false, 'error' => 'method_not_allowed']);
}

/** Reads a small JSON body (max $maxBytes). */
function aura_body(int $maxBytes = 16384): array {
    $raw = file_get_contents('php://input', false, null, 0, $maxBytes + 1);
    if ($raw === false || $raw === '') return [];
    if (strlen($raw) > $maxBytes) aura_json(413, ['ok' => false, 'error' => 'body_too_large']);
    $data = json_decode($raw, true);
    if (!is_array($data)) aura_json(400, ['ok' => false, 'error' => 'invalid_json']);
    return $data;
}

function aura_client_ip(): string {
    // Only REMOTE_ADDR is trusted. If you run behind a reverse proxy you control, adapt this.
    return (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
}

/**
 * Fixed-window rate limit stored in the system temp dir (works on XAMPP and shared hosting).
 * Returns true if allowed.
 */
function aura_rate_limit(string $bucket, int $max, int $windowSeconds): bool {
    $dir = rtrim(sys_get_temp_dir(), '/\\') . DIRECTORY_SEPARATOR . 'aura_rl';
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    $key = hash('sha256', $bucket . '|' . aura_client_ip());
    $file = $dir . DIRECTORY_SEPARATOR . $key . '.json';
    $now = time();
    $fh = @fopen($file, 'c+');
    if (!$fh) return true; // fail open on storage problems, but the session cap still applies
    flock($fh, LOCK_EX);
    $data = json_decode((string)stream_get_contents($fh), true) ?: ['start' => $now, 'n' => 0];
    if ($now - (int)$data['start'] >= $windowSeconds) $data = ['start' => $now, 'n' => 0];
    $data['n']++;
    ftruncate($fh, 0); rewind($fh);
    fwrite($fh, json_encode($data));
    flock($fh, LOCK_UN); fclose($fh);
    return $data['n'] <= $max;
}

/** Metadata-only logging. Never pass keys, tokens, audio or customer details here. */
function aura_log(string $event, array $meta = []): void {
    if (!aura_config()['debug_log']) return;
    $dir = __DIR__ . '/../logs';
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    $line = json_encode(['t' => gmdate('c'), 'event' => $event, 'ip_hash' => substr(hash('sha256', aura_client_ip()), 0, 12)] + $meta);
    @file_put_contents($dir . '/aura.log', $line . "\n", FILE_APPEND | LOCK_EX);
}

/** Server-side catalog (single source for prices). */
function aura_catalog(): array {
    static $c = null;
    if ($c === null) $c = require __DIR__ . '/catalog.php';
    return $c;
}

/** Same pricing rules as calculateTotals() in index.html, recomputed on the server. */
function aura_quote(array $items, string $promo, string $delivery): array {
    $cfg = aura_config();
    $byId = [];
    foreach (aura_catalog() as $p) $byId[(int)$p['id']] = $p;
    $lines = []; $subtotal = 0.0; $rejected = [];
    foreach (array_slice($items, 0, 50) as $it) {
        $id = (int)($it['id'] ?? 0);
        $qty = (int)($it['qty'] ?? 0);
        if (!isset($byId[$id]) || $qty < 1 || $qty > 99) { $rejected[] = $id; continue; }
        $price = (float)$byId[$id]['price'];
        $subtotal += $price * $qty;
        $lines[] = ['id' => $id, 'name' => $byId[$id]['name'], 'qty' => $qty, 'unit_price' => $price, 'line_total' => (float)sprintf('%.2f', $price * $qty)];
    }
    $promo = strtoupper(trim($promo));
    $rate = $cfg['promo_codes'][$promo] ?? 0.0;
    $discount = $subtotal * $rate;
    $after = max(0.0, $subtotal - $discount);
    $shipping = 0.0;
    if ($after > 0) $shipping = $delivery === 'express' ? 15.0 : ($after >= 150 ? 0.0 : 12.0);
    $tax = $after * 0.05;
    $total = $after + $shipping + $tax;
    // Match the page's JavaScript toFixed(2) exactly (binary rounding), so spoken totals equal displayed totals.
    $r2 = fn(float $v): float => (float)sprintf('%.2f', $v);
    return [
        'lines' => $lines, 'rejected_ids' => $rejected,
        'promo' => $rate > 0 ? $promo : '', 'promo_valid' => $promo === '' ? null : $rate > 0,
        'subtotal' => $r2($subtotal), 'discount' => $r2($discount), 'discount_rate' => $rate,
        'shipping' => $r2($shipping), 'tax' => $r2($tax), 'total' => $r2($total),
        'delivery' => $delivery === 'express' ? 'express' : 'standard', 'currency' => $cfg['currency'],
    ];
}
