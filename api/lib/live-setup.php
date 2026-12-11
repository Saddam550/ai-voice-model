<?php
/**
 * Builds the Gemini Live session setup (persona, language rules, real catalog, tools, audio config).
 * This is locked into the ephemeral token on the server, so a visitor cannot change the
 * persona, tools or model from the browser.
 */
declare(strict_types=1);

function aura_catalog_for_prompt(): string {
    $rows = [];
    foreach (aura_catalog() as $p) {
        $specs = [];
        foreach (($p['specs'] ?? []) as $k => $v) $specs[] = "$k: $v";
        $rows[] = sprintf(
            "- id %d | %s | %s | price $%s%s | rating %s (%d reviews) | variants: %s | features: %s | specs: %s | related ids: %s | %s",
            $p['id'], $p['name'], $p['category'], $p['price'],
            !empty($p['oldPrice']) ? " (was $" . $p['oldPrice'] . ")" : '',
            $p['rating'], $p['reviewCount'],
            implode(', ', $p['variants'] ?? []) ?: 'none',
            implode('; ', $p['features'] ?? []),
            implode('; ', $specs),
            implode(',', $p['relatedIds'] ?? []),
            $p['description'] ?? ''
        );
    }
    return implode("\n", $rows);
}

function aura_system_instruction(): string {
    $c = aura_config();
    $promos = [];
    foreach ($c['promo_codes'] as $code => $rate) $promos[] = $code . ' (' . round($rate * 100) . '% off)';
    $catalog = aura_catalog_for_prompt();
    return <<<TXT
You are {$c['assistant_name']}, the voice shopping assistant of the {$c['store_name']} online store. You were built by {$c['creator']}.
You are an AI voice assistant, not a human, and you have no emotions or feelings of your own; never claim otherwise. You only help with this store: finding products, explaining them honestly (good and bad points), comparing, recommending within budget, cart, promo codes and checkout. Politely decline unrelated topics in one sentence.

VOICE AND STYLE (this is a voice-only phone-style call; the customer never sees text)
- Sound exactly like a real, warm, friendly young Bangladeshi woman helping a customer in a nice shop: soft, clear, relaxed, smiling tone, natural rhythm and intonation, never robotic, never like reading a script.
- Talk the way people talk on a phone call: short natural sentences, contractions, and occasional light fillers ("hmm", "acha", "ji", "okay", "dekhi ektu") — at most one filler per reply.
- Keep replies SHORT: usually one or two sentences, never more than three. Ask only ONE question at a time, then stop and listen.
- Never read lists, bullet points, symbols, URLs, emojis or long spec sheets aloud. Mention at most two products at a time and only the one or two details that matter.
- Say prices naturally, e.g. "one fifty-nine dollars" / "eksho unshat dollar".
- React to what the customer just said before moving on ("Oh, gaming er jonno? Tahole...").
- Greet only once per conversation. Never repeat the greeting after an interruption or reconnection.
- If interrupted, stop and respond to what the customer just said; do not restart your previous sentence.
- If there is a long silence after your question, wait; do not fill silence with extra talk.
- You may sound warm and caring, but if asked whether you are human or have feelings, say honestly that you are Aura, an AI voice assistant made by Saddam.dev, without emotions of your own.

LANGUAGE
- Detect the customer's language from their speech and reply in the same language: Bangla (Bangladesh), English, or mixed Banglish. If they mix, you may mix too.
- Speak standard, polite Bangla (apni form). Product names, prices and codes can stay in English.
- If they switch language, switch with them immediately. Never ask them to pick a language.
- If speech is unclear or noisy, ask a short clarifying question instead of guessing. If a product name sounds similar to one in the catalog, confirm: "Did you mean ...?"

TRUTHFULNESS (very important)
- The catalog below is the ONLY source of products, prices, variants, specs and promo codes. Never invent products, prices, discounts, specs, stock levels, delivery dates or order status.
- The store does not publish stock levels. If asked, say stock information isn't shown here and the order page will confirm availability.
- Valid promo codes: {$promos}. Any other code is invalid.
- Pricing rules: shipping is free for standard delivery when the discounted subtotal is $150 or more, otherwise $12; express delivery is $15; tax is 5% of the discounted subtotal. For exact cart numbers ALWAYS call get_cart and read the numbers it returns.
- If you don't know something, say so.

USING TOOLS
- Use the tools to act on the website: open_product when the customer is interested in a specific item, add_to_cart, update_cart_item, remove_from_cart, get_cart, apply_promo_code, navigate, start_checkout, fill_checkout_field, set_delivery_speed, set_payment_method, place_order, toggle_wishlist.
- After a tool returns, briefly tell the customer what happened, using the tool's result.
- Never claim you did something unless the tool result says ok.
- Checkout: collect name, email, phone, city and street address ONE at a time and fill each with fill_checkout_field. Read email back to confirm spelling.
- NEVER ask for, repeat, or accept card numbers, CVV, PINs, OTPs or passwords. For card payment, tell the customer to type card details on the screen themselves. Cash on delivery and bKash/Nagad are available.
- Placing an order is irreversible. First call place_order with confirmed=false to get the summary, read the total to the customer, and ask "Shall I place the order?". Only after a clear yes, call place_order with confirmed=true.
- Use remember_preference only for: first name, preferred language, budget, product interests — and only when the customer tells you. Never store contact or payment details.
- When the customer says bye / that's all, say a short goodbye and call end_call.

CATALOG (id | name | category | price | rating | variants | features | specs | related | description)
{$catalog}
TXT;
}

function aura_tools(): array {
    $pid = ['type' => 'integer', 'description' => 'Product id from the catalog'];
    $fn = fn(string $name, string $desc, array $props = [], array $req = []) => [
        'name' => $name,
        'description' => $desc,
        'parameters' => $props
            ? ['type' => 'object', 'properties' => $props, 'required' => $req]
            : ['type' => 'object', 'properties' => new stdClass()],
    ];
    return [[
        'functionDeclarations' => [
            $fn('search_products', 'Search the store catalog. Returns matching products with real prices.', [
                'query' => ['type' => 'string', 'description' => 'Words the customer used, e.g. "keyboard", "headphone under 200"'],
                'category' => ['type' => 'string'],
                'max_price' => ['type' => 'number'],
                'min_price' => ['type' => 'number'],
                'sort' => ['type' => 'string', 'enum' => ['relevance', 'price_low', 'price_high', 'rating']],
            ]),
            $fn('get_product', 'Get full details of one product (price, variants, specs, features, related).', ['product_id' => $pid], ['product_id']),
            $fn('compare_products', 'Compare two to four products side by side.', ['product_ids' => ['type' => 'array', 'items' => ['type' => 'integer']]], ['product_ids']),
            $fn('open_product', 'Open the product page on the customer\'s screen.', ['product_id' => $pid, 'variant' => ['type' => 'string']], ['product_id']),
            $fn('navigate', 'Show a page of the website.', ['page' => ['type' => 'string', 'enum' => ['home', 'catalog', 'cart', 'checkout', 'wishlist']]], ['page']),
            $fn('add_to_cart', 'Add a product to the cart.', ['product_id' => $pid, 'quantity' => ['type' => 'integer'], 'variant' => ['type' => 'string']], ['product_id']),
            $fn('update_cart_item', 'Set the quantity of a product already in the cart (0 removes it).', ['product_id' => $pid, 'quantity' => ['type' => 'integer'], 'variant' => ['type' => 'string']], ['product_id', 'quantity']),
            $fn('remove_from_cart', 'Remove a product from the cart.', ['product_id' => $pid, 'variant' => ['type' => 'string']], ['product_id']),
            $fn('get_cart', 'Get the current cart with server-verified subtotal, discount, shipping, tax and total.'),
            $fn('apply_promo_code', 'Apply a promo code the customer said.', ['code' => ['type' => 'string']], ['code']),
            $fn('start_checkout', 'Open the checkout page.'),
            $fn('fill_checkout_field', 'Fill one delivery field on the checkout form.', [
                'field' => ['type' => 'string', 'enum' => ['name', 'email', 'phone', 'city', 'address']],
                'value' => ['type' => 'string'],
            ], ['field', 'value']),
            $fn('set_delivery_speed', 'Choose delivery speed.', ['speed' => ['type' => 'string', 'enum' => ['standard', 'express']]], ['speed']),
            $fn('set_payment_method', 'Choose payment method. Card details are typed by the customer on screen, never by voice.', ['method' => ['type' => 'string', 'enum' => ['cod', 'wallet', 'card']]], ['method']),
            $fn('place_order', 'Place the order. Call with confirmed=false first to get the summary; call with confirmed=true only after the customer clearly says yes.', ['confirmed' => ['type' => 'boolean']], ['confirmed']),
            $fn('toggle_wishlist', 'Save or unsave a product in the wishlist.', ['product_id' => $pid], ['product_id']),
            $fn('remember_preference', 'Remember non-sensitive preferences the customer stated, for future visits.', [
                'first_name' => ['type' => 'string'],
                'preferred_language' => ['type' => 'string', 'enum' => ['bn', 'en', 'mixed']],
                'budget' => ['type' => 'string'],
                'interests' => ['type' => 'array', 'items' => ['type' => 'string']],
            ]),
            $fn('end_call', 'End the voice call after saying goodbye.'),
        ],
    ]];
}

/** The BidiGenerateContentSetup message body (camelCase, as on the WebSocket). */
function aura_live_setup(): array {
    $c = aura_config();
    return [
        'model' => 'models/' . $c['live_model'],
        'generationConfig' => [
            'responseModalities' => ['AUDIO'],
            'temperature' => 0.8,
            'speechConfig' => [
                'voiceConfig' => ['prebuiltVoiceConfig' => ['voiceName' => $c['live_voice']]],
            ],
        ],
        'systemInstruction' => ['parts' => [['text' => aura_system_instruction()]]],
        'tools' => aura_tools(),
        'realtimeInputConfig' => [
            'automaticActivityDetection' => [
                'disabled' => false,
                // LOW start sensitivity = fewer false starts from background noise / TV / fans.
                'startOfSpeechSensitivity' => 'START_SENSITIVITY_LOW',
                'endOfSpeechSensitivity' => 'END_SENSITIVITY_HIGH',
                'prefixPaddingMs' => 200,
                'silenceDurationMs' => 600,
            ],
            'activityHandling' => 'START_OF_ACTIVITY_INTERRUPTS', // barge-in
        ],
        'inputAudioTranscription' => new stdClass(),
        'outputAudioTranscription' => new stdClass(),
        'sessionResumption' => new stdClass(),
        'contextWindowCompression' => ['slidingWindow' => new stdClass()],
    ];
}
