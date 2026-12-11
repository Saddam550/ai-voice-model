# AURA 2.0 — Stage 1 Audit

Date: 11 Dec 2026 · Auditor: Claude (for Saddam Hossen / Saddam.dev)

## 1. What was inspected

| Item | Result |
|---|---|
| `aura_store_modern_e_commerce.html` (original store) | Inspected in full. Kept byte-identical: the first 2,760 lines of AURA 2.0 `index.html` match the original exactly (checked with `diff`). |
| v1 add-on (`aura-store-voice-assistant.html`) | Rule-based assistant using the browser's SpeechRecognition + speechSynthesis. |
| v2 package (`aura-ai-voice-store.zip`) | Browser speech + PHP proxy to a text LLM (`api/chat.php`), memory, chat history, desktop chat list and phone voice sheet. |
| Live site `saddam550.github.io/ai-ecommarce-part-one/` | **Not inspected.** The sandbox could not open that URL. The audit is based on the uploaded files. |
| Gadget Garden reference (`gadgetgarden.com.bd`, "Nipa") | **Not accessible.** A stored copy of the page showed only a WhatsApp chat link. Direct access from the sandbox was blocked (HTTP 403). The assistant is probably loaded by JavaScript after the page opens. **I did not test it.** It was used only as a description of the goal ("warm, natural female voice assistant"). Nothing was copied from it. |

## 2. How the existing store works (reused, not duplicated)

- One global `state` and one `PRODUCTS` array (10 products). There is no stock field.
- Store functions reused by AURA 2.0: `navigateTo`, `openProductView`, `selectPvVariant`, `addToCart`, `updateCartItemQty`, `removeCartItem`, `calculateTotals`, `renderCartPage`, `renderCheckoutPage`, `setDeliverySpeed`, `setPaymentMethod`, `toggleWishlist`, `toggleWishlistFilter`, `scrollToCatalog`, `saveState`.
- Ordering is a front-end demo: `handlePlaceOrder` shows a modal with a generated order ID. **No real order backend exists.** AURA 2.0 does not invent one.
- Promo codes: `SAVE10` (10%), `AURA15` (15%). Shipping: express $15; standard is free at $150 or more, otherwise $12. Tax is 5%.

## 3. Findings: what v1/v2 really were

| # | Finding | Severity |
|---|---|---|
| A1 | v1 and v2 voice was **not real-time speech-to-speech**. It used browser SpeechRecognition (turn-based; Chrome/Edge only; most browser speech recognition sends audio to the browser vendor) and robotic or OS-dependent speechSynthesis voices. You could not interrupt naturally: the mic button had to be pressed. | High (spec) |
| A2 | **v2 "Smart AI" was tested only against a MOCK LLM server, never against the real Anthropic API.** Browser speech was never tested with real audio because the test browser was headless. It must not be treated as production-ready. | High |
| A3 | v2 **silently saved delivery details** (name, email, phone, city, address) in `localStorage` after an order and pre-filled them later. That breaks "do not silently store sensitive information". | Medium (privacy) |
| A4 | v2's `chat.php` rate limit uses a PHP session, so a client can avoid it by dropping cookies. There was no per-IP limit. | Medium |
| A5 | v2 spoke totals from the browser's `calculateTotals()`. A tampered page could make it announce wrong prices. | Low/Medium |
| A6 | v2 placed orders after one spoken "yes" in the router. There was no on-screen confirmation. | Low |
| A7 | The API key in `config.php` was a placeholder with no guidance on environment variables. There was no `.gitignore`. | Medium (deployment) |
| A8 | Hosting on GitHub Pages: PHP cannot run there, so v2's Smart AI could never work on the current live URL. | High (deployment) |

## 4. Technology decision (researched Dec 2026)

- **Model:** `gemini-3.8-live` is Google's current, generally available Live API model (released 15 Sep 2026). It replaced `gemini-3.1-flash-live-preview`. Several Live preview models, including 3.1 Flash Live Preview and 2.5 Flash Native Audio preview, were shut down in the Gemini Developer API on 17 Nov 2026. That is why the older examples found online are not used.
- **Transport:** a WebSocket to the `BidiGenerateContentConstrained` endpoint, using an **ephemeral token** (`access_token` query parameter). The token is minted by PHP through `POST /v1beta/auth_tokens` with the `x-goog-api-key` header. The real key never reaches the browser.
- **Audio:** input is 16-bit PCM, 16 kHz mono. Output is 16-bit PCM at 24 kHz. Both run through AudioWorklets.
- **Language:** Bengali (Bangladesh, `bn-BD`) is on the Live API's supported-language list. Native-audio models switch language on their own.
- **Voices:** 30 prebuilt voices. The default is **Sulafat** (Google: "Warm"). Other female-sounding voices to audition include Achernar (Soft), Vindemiatrix (Gentle, listed as female), Leda (Youthful, female) and Zephyr (Bright, listed as female). These are Google's stock voices. They are not a clone of Nipa or of anyone else.
- **Pricing (paid tier, check before launch):** audio input about $3 per 1M tokens (≈ $0.005/min), audio output about $12 per 1M tokens (≈ $0.018/min). Accumulated session audio is billed again on each turn, so long calls cost more per minute.
- **Backend:** plain PHP (XAMPP-compatible). **Node is not needed**, because the browser connects to Google directly with the short-lived token. PHP only mints tokens and checks prices.
