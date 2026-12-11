<?php
/**
 * POST api/quote.php  { items:[{id,qty}], promo, delivery }
 * Re-prices a cart from the server-side catalog. The assistant reads totals from here,
 * so a tampered browser cart cannot make it announce fake prices.
 */
declare(strict_types=1);
require __DIR__ . '/lib/common.php';

aura_cors_and_method('POST');
$cfg = aura_config();
if (!aura_rate_limit('quote', (int)$cfg['max_quotes_per_minute'], 60)) aura_json(429, ['ok' => false, 'error' => 'rate_limited']);

$b = aura_body(8192);
$items = is_array($b['items'] ?? null) ? $b['items'] : [];
$promo = is_string($b['promo'] ?? null) ? substr($b['promo'], 0, 20) : '';
$delivery = ($b['delivery'] ?? '') === 'express' ? 'express' : 'standard';

aura_json(200, ['ok' => true] + aura_quote($items, $promo, $delivery));
