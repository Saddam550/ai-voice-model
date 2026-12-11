# AURA 2.0 — Real-time AI Voice Shopping Assistant

Built for AURA by **Saddam Hossen (Saddam.dev)**.

AURA 2.0 adds a **real-time, speech-to-speech** shopping assistant to the AURA store. It uses Google's **Gemini Live API** (`gemini-3.8-live`).

The customer just talks: in Bangla, English or Banglish. Aura answers in a natural female voice, and the customer can interrupt her mid-sentence. She can search and compare products, open product pages, manage the cart, apply promo codes and walk through checkout. All of it uses the store's own existing functions.

> **Voice-only (v2.1):** there is no text chat. The same call screen is used on phone and desktop: an orb, a live waveform, a mic mute button and an end-call button. **Call me does not open without a microphone.** It checks that a mic exists and that permission is granted first. If not, it shows a message. If the mic is unplugged during a call, the call ends.
> Speaking style: the persona tells the model to sound like a real, warm young woman on a phone call. That means short natural sentences, light fillers ("acha", "ji"), one question at a time, prices said naturally, and never reading lists aloud. If asked, Aura still says honestly that she is an AI.

> Status: the code is complete. **It has been tested against mock servers only.** Real voice tests need your Gemini key. See `docs/TEST-REPORT.md`.

## What's inside

```
aura-2.0/
├─ index.html                  original store (unchanged) + v2 assistant UI + AURA 2.0 bridge
├─ assets/aura-live.js         real-time engine (WebSocket, audio, barge-in, tools, reconnect)
├─ assets/aura-audio-worklet.js mic → 16 kHz PCM, 24 kHz player with instant flush
├─ api/live-token.php          mints short-lived Gemini tokens (key stays on server)
├─ api/quote.php               re-prices the cart from the server catalog
├─ api/chat.php                v2 text-AI fallback (optional)
├─ api/config.php              settings (reads environment variables)
├─ api/config.local.example.php copy → config.local.php for XAMPP (git-ignored)
├─ api/lib/                    helpers, system instruction + tools, server catalog
├─ tools/sync-catalog.mjs      regenerate api/lib/catalog.php after editing PRODUCTS
├─ tests/                      MOCK servers + Playwright tests used during development
└─ docs/AUDIT.md, docs/TEST-REPORT.md
```

## How it works

```
Browser (index.html)                     Your PHP server                    Google
  [Call me] ──POST /api/live-token.php──▶ checks origin, rate limit
                                          uses GEMINI_API_KEY ──────────▶ POST /v1beta/auth_tokens
  ◀── short-lived token + locked setup ── (key never sent to browser) ◀── token (1 use, 30 min)
  WebSocket ─────────────────────────────────────────────────────────────▶ Live API (gemini-3.8-live)
     mic 16 kHz PCM  ▶  ◀ voice 24 kHz PCM, transcripts, tool calls
  tool calls run the store's own functions (addToCart, navigateTo…)
  totals ──POST /api/quote.php──▶ server re-prices from its catalog
```

- The persona, tools, voice and model are **locked inside the token** on the server. A visitor cannot change them from the browser.
- No Node server is needed. The browser talks to Google directly with the temporary token, so PHP's only jobs are minting tokens and checking prices.
- If Live is not available (no key, the host can't run PHP, or a very old browser), the v2 assistant takes over automatically (browser speech + optional `chat.php`).

## Setup on XAMPP (Windows)

1. Copy the `aura-2.0` folder to `D:\XAMPP\htdocs\aura-2.0\`.
2. Create a Gemini API key at Google AI Studio (aistudio.google.com → Get API key). Billing is needed for production limits.
3. Add the key, using **one** of these:
   - **Recommended:** add this line in `D:\XAMPP\apache\conf\httpd.conf` (or a VirtualHost), then restart Apache:
     `SetEnv GEMINI_API_KEY "your-key-here"`
   - **Quick local test:** copy `api/config.local.example.php` to `api/config.local.php` and paste the key there. This file is git-ignored. Never upload it.
4. Make sure `extension=curl` is enabled in `php.ini`.
5. Open **http://localhost/aura-2.0/index.html** in Chrome. Microphone access works on `localhost`; on any other host it needs **HTTPS**.
6. Press **Call me**, allow the microphone, and talk. Add `?auradebug=1` to the URL to see connection and tool logs in the console. Secrets are never logged.

## Production deployment

**GitHub Pages cannot run PHP.** Pages only serves static files, so the token endpoint cannot live there, and a key must never be placed in Pages files. Choose one option:

**Option A (simplest): everything on one PHP host.** Use any cPanel/shared hosting with PHP 8+ and cURL, or a VPS with Apache/Nginx + PHP-FPM.
Upload the folder, set `GEMINI_API_KEY` as an environment variable (in cPanel: "Environment Variables" or `.htaccess` `SetEnv` outside the web root if possible), and force HTTPS.

**Option B: keep the store on GitHub Pages, run the API on a PHP host.**
1. Upload only the `api/` folder to the PHP host, for example `https://api.saddam.dev/api/`.
2. On the PHP host, set `AURA_ALLOWED_ORIGINS="https://saddam550.github.io"`.
3. In `index.html`, before `assets/aura-live.js`, add:
   ```html
   <script>
     window.AURA_LIVE_TOKEN_ENDPOINT = "https://api.saddam.dev/api/live-token.php";
     window.AURA_QUOTE_ENDPOINT = "https://api.saddam.dev/api/quote.php";
     window.AURA_AI_ENDPOINT = "https://api.saddam.dev/api/chat.php"; // optional fallback
   </script>
   ```

**Before going live:**
- Turn on HTTPS.
- Set a monthly budget alert in Google Cloud billing.
- Lower `max_tokens_per_hour_per_ip` if you need to.
- Never commit `config.local.php` or `.env`. The included `.gitignore` covers both.

### Environment variables

| Name | Purpose | Default |
|---|---|---|
| `GEMINI_API_KEY` | Gemini key (**required** for live voice) | — |
| `AURA_LIVE_MODEL` | Live model | `gemini-3.8-live` |
| `AURA_LIVE_VOICE` | Prebuilt voice | `Sulafat` |
| `AURA_ALLOWED_ORIGINS` | Comma list of other sites allowed to call the API | same-origin only |
| `AURA_TOKEN_URL` / `AURA_LIVE_WS_URL` | Override endpoints (for example, v1alpha) if Google changes them | v1beta |
| `ANTHROPIC_API_KEY` | Optional v2 text fallback | — |

## Voice

The default voice is **Sulafat**, which Google describes as "Warm". The other Google voices worth trying for a soft, friendly young female sound are **Achernar** (Soft), **Vindemiatrix** (Gentle), **Leda** (Youthful), **Despina** (Smooth) and **Zephyr** (Bright).
To change it, set `AURA_LIVE_VOICE` or `live_voice` in `config.local.php`. The persona text also asks for a warm, soft, calm style.
These are Google's stock voices. They do **not** clone Gadget Garden's "Nipa" or any real person.
The voices have not been heard yet (there was no key during development), so please listen to two or three and pick one.

## Language

There is no language picker to choose before talking. The model detects Bangla, English or mixed speech and replies the same way, and the persona tells it to switch whenever the customer switches.
The language menu in the panel still works: during a live call it tells Aura to switch.
The language the customer prefers is remembered (`remember_preference`) and passed in at the start of the next call.

## Memory and privacy

| | What | Where | Cleared by |
|---|---|---|---|
| **Session context** | the conversation inside one live call (with resumption up to the token lifetime) | Google Live session | ending the call |
| **Persistent memory** | first name, preferred language, budget, interests, recently viewed products, order IDs, chat transcripts | the visitor's own browser (`localStorage`) | **Forget me** button |
| Never stored | phone, email, address (the v2 behaviour was removed and old saved data is purged), card data, OTPs | — | — |

- Aura is told never to ask for card numbers. If a card-like number is spoken into a field, the field is refused, and card details are always typed on screen.
- A short summary of the last chat (up to 500 characters) and the memory items are sent to the model at the start of a call so it can recognise returning customers. Audio is never logged by this code.

## Safety rules built in

- Prices, totals, promo codes and specs come only from the catalog and tools. `get_cart` totals are recalculated on the server (`quote.php`).
- Placing an order takes two steps: a summary, then confirmation by the customer's spoken "yes" or the on-screen **Confirm** button.
- Each token allows one session, expires after 30 minutes, and must be used within 2 minutes. Token requests are limited per IP. Origins are checked and bodies are validated.
- `.htaccess` blocks `config.php`, `config.local.php`, `api/lib`, `api/logs` and `api/tools`.

## Real voice test script (do this once with your key)

1. "Assalamu alaikum" → one short greeting; it should not repeat.
2. "Amake ekta keyboard dekhao" → product opens; the reply is in Bangla.
3. While she is talking, say "wait wait, price koto?" → she stops at once and answers the price ($159).
4. "Switch to English please" → she replies in English.
5. "Add two of them, linear red" → the cart shows 2 × KeyCraft (Linear Red).
6. "Apply code FREE100" → refused. "Apply SAVE10" → applied, with the correct total.
7. "Checkout" → she asks for each field one at a time and reads back the email. "My card number is …" → she refuses.
8. "Cash on delivery" → summary → "yes" → the order modal appears.
9. Bye → the call ends. Reopen → she greets you by name, once.
10. Try with a fan or TV on, on a phone over speaker and with earphones, and in Safari on an iPhone.

Mark the results in `docs/TEST-REPORT.md`.

## Pricing (check Google's page before launch)
Gemini 3.8 Live paid tier: audio in ≈ $3 per 1M tokens (≈ $0.005/min), audio out ≈ $12 per 1M tokens (≈ $0.018/min), text in $0.75 and text out $4.50 per 1M tokens. Earlier audio in a session is billed again on later turns, so keep calls focused. Context compression is on.

## Backups
The original upload and the v2 ZIP are kept unchanged in `backup/` next to this folder (in the delivery ZIP).
