/* =====================================================================
 * AURA 2.0 — Real-time voice engine (Gemini Live API, native audio)
 * Built for AURA by Saddam Hossen (Saddam.dev)
 *
 * - Gets a short-lived token from api/live-token.php (API key stays on the server)
 * - Streams the microphone continuously as 16 kHz PCM over a WebSocket
 * - Plays the model's native 24 kHz voice; flushes instantly on barge-in
 * - Shows live transcripts, executes store tools against the existing site functions
 * - Resumes / reconnects; falls back to the v2 browser-speech assistant if Live is unavailable
 * Depends on: the v2 add-on (window.__AuraCore) and the store's own functions/state.
 * ===================================================================== */
(function () {
  "use strict";

  const CFG = {
    tokenUrl: window.AURA_LIVE_TOKEN_ENDPOINT || "api/live-token.php",
    quoteUrl: window.AURA_QUOTE_ENDPOINT || "api/quote.php",
    workletUrl: window.AURA_WORKLET_URL || "assets/aura-audio-worklet.js",
    maxReconnects: 4,
    debug: /[?&]auradebug=1/.test(location.search)
  };
  const log = (...a) => { if (CFG.debug) console.log("[AURA Live]", ...a); };
  const $ = (id) => document.getElementById(id);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const C = () => window.__AuraCore;

  const L = {
    active: false,         // a Live call is in progress (panel open, engine running)
    available: null,       // null unknown | true | false (server not configured / unsupported)
    state: "idle",
    ws: null, token: null, wsUrl: null, setup: null, handle: null,
    ready: false, closingByUser: false, reconnects: 0, greeted: false,
    micStream: null, micCtx: null, micNode: null, micSrc: null, micMuted: false,
    playCtx: null, playNode: null, playing: false, spkMuted: false, gain: null,
    userBuf: "", botBuf: "", userCommitted: false, turnDone: true,
    levelIn: 0, levelOut: 0, raf: 0,
    pendingOrder: null,    // two-step order confirmation
    goAwayTimer: 0, interruptedTimer: 0
  };

  // ---------------------------------------------------------------- support
  function supported() {
    return !!(window.WebSocket && window.AudioContext && window.AudioWorkletNode &&
      navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext !== false);
  }
  function shouldUse() { return L.available !== false && supported() && !!C(); }

  // ---------------------------------------------------------------- UI state
  const STATES = {
    connecting:   ["Connecting…", "সংযোগ হচ্ছে…", "bg-sky-400"],
    listening:    ["Listening — just talk", "শুনছি — কথা বলুন", "bg-emerald-400"],
    thinking:     ["Thinking…", "ভাবছি…", "bg-amber-400"],
    speaking:     ["Speaking… (talk to interrupt)", "বলছি… (থামাতে কথা বলুন)", "bg-pink-400"],
    interrupted:  ["Interrupted — go ahead", "থেমেছি — বলুন", "bg-violet-400"],
    reconnecting: ["Reconnecting…", "আবার সংযোগ হচ্ছে…", "bg-orange-400"],
    error:        ["Connection problem", "সংযোগে সমস্যা", "bg-rose-500"],
    muted:        ["Mic muted — tap mic to talk", "মাইক বন্ধ — কথা বলতে মাইক চাপুন", "bg-slate-400"]
  };
  function setState(s) {
    if (s === "listening" && L.micMuted) s = "muted";
    L.state = s;
    const core = C();
    const T = core ? core.T : (en) => en;
    const [en, bn, dot] = STATES[s] || STATES.listening;
    $$(".av-status-text").forEach((el) => (el.textContent = T(en, bn)));
    $$(".av-status-dot").forEach((el) => (el.className = "av-status-dot w-1.5 h-1.5 rounded-full " + dot));
    const live = $("av-live");
    if (live) live.classList.toggle("hidden", !(s === "listening" || s === "interrupted"));
    $$(".av-mic-ring").forEach((el) => el.classList.toggle("hidden", s !== "listening"));
    $$(".av-orb-ring").forEach((el) => el.classList.toggle("hidden", s !== "speaking"));
    ["av-orb-wrap", "avm-orb-wrap"].forEach((id) => {
      const w = $(id); if (!w) return;
      w.classList.toggle("av-thinking", s === "thinking" || s === "connecting" || s === "reconnecting");
      w.classList.remove("av-speaking"); // live mode drives the orb from real audio levels instead
      w.dataset.liveState = s;
    });
    $$(".av-mic").forEach((b) => b.setAttribute("aria-pressed", String(!L.micMuted)));
    $$(".av-mode-badge").forEach((el) => (el.textContent = "Live voice"));
  }

  // Orb + meter react to real mic input and real assistant output.
  function levelLoop() {
    cancelAnimationFrame(L.raf);
    const step = () => {
      if (!L.active) return;
      const lvl = L.playing ? L.levelOut * 3.2 : (L.micMuted ? 0 : L.levelIn * 4.5);
      const v = Math.min(1, lvl);
      ["av-orb-wrap", "avm-orb-wrap"].forEach((id) => {
        const w = $(id); if (!w) return;
        const orb = w.querySelector(".av-orb");
        if (orb) {
          orb.style.transform = `scale(${(1 + v * 0.22).toFixed(3)})`;
          orb.style.boxShadow = `0 0 0 ${(3 + v * 10).toFixed(1)}px ${L.playing ? "rgba(236,72,153,.22)" : "rgba(16,185,129,.22)"}, 0 10px 28px rgba(139,92,246,.45)`;
        }
      });
      $$(".av-meter-bar").forEach((b, i) => { b.style.transform = `scaleY(${Math.max(0.15, Math.min(1, v * (0.6 + ((i * 37) % 10) / 10)))})`; });
      L.levelIn *= 0.85; L.levelOut *= 0.85;
      L.raf = requestAnimationFrame(step);
    };
    L.raf = requestAnimationFrame(step);
  }
  function resetOrb() {
    $$(".av-orb").forEach((o) => { o.style.transform = ""; o.style.boxShadow = ""; });
  }

  // ---------------------------------------------------------------- transcripts
  function showInterim(who, text) {
    const core = C(); if (!core) return;
    if (who === "user") {
      const el = $("av-interim"); if (el) el.textContent = text;
      const m = $("avm-user"); if (m) m.textContent = "“" + text + "”";
    } else {
      const m = $("avm-bot"); if (m) m.textContent = text;
    }
  }
  function commitUser() {
    if (L.userBuf.trim()) L.lastCardId = null;
    const t = L.userBuf.trim();
    L.userBuf = "";
    if (!t || L.userCommitted) return;
    L.userCommitted = true;
    C().addMsg("user", t);
  }
  function commitBot(suffix) {
    const t = (L.botBuf.trim() + (suffix || "")).trim();
    L.botBuf = "";
    if (!t) return;
    C().addMsg("bot", t);
    C().detectLang(t);
  }

  // ---------------------------------------------------------------- audio out
  async function initPlayback() {
    if (L.playCtx) return;
    let ctx;
    try { ctx = new AudioContext({ sampleRate: 24000, latencyHint: "interactive" }); }
    catch (e) { ctx = new AudioContext({ latencyHint: "interactive" }); }
    await ctx.audioWorklet.addModule(CFG.workletUrl);
    const node = new AudioWorkletNode(ctx, "aura-player", { numberOfInputs: 0, outputChannelCount: [1] });
    const gain = ctx.createGain();
    gain.gain.value = L.spkMuted ? 0 : 1;
    node.connect(gain).connect(ctx.destination);
    node.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "level") L.levelOut = Math.max(L.levelOut, m.level);
      else if (m.type === "start") { L.playing = true; if (L.state !== "speaking") setState("speaking"); }
      else if (m.type === "idle") {
        L.playing = false;
        if (L.turnDone && (L.state === "speaking" || L.state === "thinking")) setState("listening");
      }
    };
    L.playCtx = ctx; L.playNode = node; L.gain = gain;
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
  }
  function b64ToFloat32(b64, rate) {
    const bin = atob(b64);
    const n = bin.length >> 1;
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      if (v >= 0x8000) v -= 0x10000;
      f[i] = v / 0x8000;
    }
    const ctxRate = L.playCtx ? L.playCtx.sampleRate : 24000;
    if (!rate || rate === ctxRate) return f;
    // resample if the browser refused a 24 kHz context
    const ratio = rate / ctxRate, out = new Float32Array(Math.floor(n / ratio));
    for (let i = 0; i < out.length; i++) { const x = i * ratio, j = Math.floor(x), t = x - j; out[i] = f[j] + ((f[j + 1] || f[j]) - f[j]) * t; }
    return out;
  }
  function playChunk(b64, mime) {
    if (!L.playNode) return;
    const m = /rate=(\d+)/.exec(mime || "");
    const data = b64ToFloat32(b64, m ? Number(m[1]) : 24000);
    L.playNode.port.postMessage({ type: "push", data }, [data.buffer]);
  }
  function flushPlayback() {
    if (L.playNode) L.playNode.port.postMessage({ type: "flush" });
    L.playing = false;
    L.flushes = (L.flushes || 0) + 1;
  }

  // ---------------------------------------------------------------- audio in
  async function initMic() {
    if (L.micStream) return true;
    try {
      L.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
    } catch (e) {
      const core = C();
      const denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
      core.addMsg("note", denied
        ? core.T("Microphone permission was blocked. Allow the mic in your browser's address bar to talk, or type below — I'll still answer by voice.",
                 "মাইক্রোফোনের অনুমতি বন্ধ আছে। কথা বলতে ব্রাউজারের অ্যাড্রেস বারে মাইক Allow করুন, অথবা নিচে লিখুন — আমি ভয়েসেই উত্তর দেব।")
        : core.T("I couldn't find a working microphone. You can type below and I'll answer by voice.",
                 "কোনো মাইক্রোফোন পাওয়া যায়নি। নিচে লিখুন, আমি ভয়েসে উত্তর দেব।"));
      L.micMuted = true;
      setTimeout(() => { stop(true); if (typeof showToast === "function") showToast(core.T("Aura needs a microphone. Please allow or connect one and call again.", "Aura-র জন্য মাইক্রোফোন লাগবে। মাইক Allow/সংযোগ করে আবার কল করুন।")); }, 50);
      return false;
    }
    // microphone unplugged / revoked during the call -> end the call (voice-only)
    L.micStream.getAudioTracks().forEach((t) => (t.onended = () => {
      if (!L.active) return;
      stop(true);
      if (typeof showToast === "function") showToast(C().T("Microphone disconnected, so the call ended.", "মাইক্রোফোন বিচ্ছিন্ন হয়েছে, তাই কল শেষ হয়েছে।"));
    }));
    const ctx = new AudioContext({ latencyHint: "interactive" });
    await ctx.audioWorklet.addModule(CFG.workletUrl);
    const src = ctx.createMediaStreamSource(L.micStream);
    const node = new AudioWorkletNode(ctx, "aura-mic", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
    node.port.onmessage = (e) => {
      L.levelIn = Math.max(L.levelIn, e.data.level);
      if (L.micMuted || !L.ready || !L.ws || L.ws.readyState !== 1) return;
      sendJSON({ realtimeInput: { audio: { data: abToB64(e.data.pcm), mimeType: "audio/pcm;rate=16000" } } });
    };
    src.connect(node);
    L.micCtx = ctx; L.micNode = node; L.micSrc = src;
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    return true;
  }
  function abToB64(buf) {
    const bytes = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function stopMic() {
    try { L.micSrc && L.micSrc.disconnect(); } catch (e) {}
    try { L.micNode && L.micNode.disconnect(); } catch (e) {}
    if (L.micStream) L.micStream.getTracks().forEach((t) => t.stop());
    if (L.micCtx) L.micCtx.close().catch(() => {});
    L.micStream = L.micCtx = L.micNode = L.micSrc = null;
  }
  function stopPlayback() {
    flushPlayback();
    if (L.playCtx) L.playCtx.close().catch(() => {});
    L.playCtx = L.playNode = L.gain = null;
  }

  // ---------------------------------------------------------------- connection
  async function fetchToken() {
    const r = await fetch(CFG.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ client: "aura-2.0" })
    });
    let j = null;
    try { j = await r.json(); } catch (e) {}
    if (!r.ok || !j || !j.ok) {
      const err = new Error((j && j.error) || "token_http_" + r.status);
      err.status = r.status;
      err.permanent = r.status === 503 || r.status === 404 || r.status === 405 || r.status === 403 || (j && j.error === "live_not_configured");
      err.rateLimited = r.status === 429;
      throw err;
    }
    L.token = j.token; L.wsUrl = j.ws_url; L.setup = j.setup;
    return j;
  }

  function sendJSON(obj) {
    if (L.ws && L.ws.readyState === 1) L.ws.send(JSON.stringify(obj));
  }

  function openSocket(isResume) {
    return new Promise((resolve, reject) => {
      const sep = L.wsUrl.includes("?") ? "&" : "?";
      const ws = new WebSocket(L.wsUrl + sep + "access_token=" + encodeURIComponent(L.token));
      L.ws = ws;
      L.ready = false;
      let settled = false;
      const timer = setTimeout(() => { if (!settled) { settled = true; try { ws.close(); } catch (e) {} reject(new Error("setup_timeout")); } }, 12000);
      ws.onopen = () => {
        const setup = JSON.parse(JSON.stringify(L.setup));
        if (L.handle) setup.sessionResumption = { handle: L.handle };
        sendJSON({ setup });
        log("socket open, setup sent", isResume ? "(resume)" : "");
      };
      ws.onmessage = async (ev) => {
        let txt = ev.data;
        if (txt instanceof Blob) txt = await txt.text();
        else if (txt instanceof ArrayBuffer) txt = new TextDecoder().decode(txt);
        let msg;
        try { msg = JSON.parse(txt); } catch (e) { return; }
        if (msg.setupComplete !== undefined && !settled) {
          settled = true; clearTimeout(timer);
          L.ready = true; L.reconnects = 0;
          resolve();
        }
        handleServer(msg);
      };
      ws.onerror = () => log("socket error");
      ws.onclose = (ev) => {
        clearTimeout(timer);
        L.ready = false;
        log("socket closed", ev.code, ev.reason);
        if (!settled) { settled = true; reject(Object.assign(new Error("closed_" + ev.code), { code: ev.code, reason: ev.reason })); return; }
        if (L.ws === ws) onUnexpectedClose(ev);
      };
    });
  }

  async function connect(isResume) {
    if (!L.token || !isResume) await fetchToken();
    try {
      await openSocket(isResume);
    } catch (e) {
      if (!isResume) throw e;
      // the old token may be used up/expired: get a fresh one and resume with the saved handle
      await fetchToken();
      await openSocket(true);
    }
  }

  async function onUnexpectedClose(ev) {
    if (!L.active || L.closingByUser) return;
    if (L.endAfterTurn) { L.endAfterTurn = false; return waitDrainThen(() => stop(true)); } // call was ending anyway
    flushPlayback();
    if (L.botBuf) commitBot(" …");
    if (L.reconnects >= CFG.maxReconnects) return fail(ev && ev.reason);
    L.reconnects++;
    setState("reconnecting");
    await new Promise((r) => setTimeout(r, Math.min(4000, 400 * 2 ** (L.reconnects - 1))));
    if (!L.active) return;
    try { await connect(true); setState(L.playing ? "speaking" : "listening"); }
    catch (e) { log("reconnect failed", e); onUnexpectedClose(e); }
  }

  function fail(reason) {
    const core = C();
    setState("error");
    core.addMsg("note", core.T(
      "Connection lost. Tap the mic button to reconnect.",
      "সংযোগ বিচ্ছিন্ন হয়েছে। আবার যুক্ত হতে মাইক বাটনে চাপুন।"
    ));
    log("failed:", reason);
    L.failed = true;
  }

  // ---------------------------------------------------------------- server messages
  function handleServer(msg) {
    if (msg.setupComplete !== undefined) {
      setState("listening");
      if (!L.greeted) { L.greeted = true; sendContextAndGreet(); }
      return;
    }
    if (msg.sessionResumptionUpdate) {
      const u = msg.sessionResumptionUpdate;
      if (u.resumable !== false && u.newHandle) L.handle = u.newHandle;
    }
    if (msg.goAway) {
      // server will close soon: reconnect proactively with the resumption handle
      clearTimeout(L.goAwayTimer);
      L.goAwayTimer = setTimeout(() => { if (L.active && L.ws) { const old = L.ws; L.ws = null; try { old.close(); } catch (e) {} onUnexpectedClose(); } }, 300);
    }
    if (msg.toolCall) handleToolCall(msg.toolCall);
    if (msg.toolCallCancellation) log("tool call cancelled", msg.toolCallCancellation.ids);

    const sc = msg.serverContent;
    if (!sc) return;
    if (sc.inputTranscription && sc.inputTranscription.text) {
      if (L.turnDone) { L.userCommitted = false; }
      L.userBuf += sc.inputTranscription.text;
      showInterim("user", L.userBuf.trim());
      if (L.state === "listening" || L.state === "interrupted") setState("thinking");
    }
    if (sc.interrupted) {
      // barge-in: the customer started talking — stop speaking immediately
      flushPlayback();
      commitBot(" …");
      setState("interrupted");
      clearTimeout(L.interruptedTimer);
      L.interruptedTimer = setTimeout(() => { if (L.state === "interrupted") setState("listening"); }, 900);
    }
    if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
      L.turnDone = false;
      commitUser();
      sc.modelTurn.parts.forEach((p) => {
        if (p.inlineData && p.inlineData.data && /^audio\//.test(p.inlineData.mimeType || "")) playChunk(p.inlineData.data, p.inlineData.mimeType);
      });
    }
    if (sc.outputTranscription && sc.outputTranscription.text) {
      L.turnDone = false;
      commitUser();
      L.botBuf += sc.outputTranscription.text;
      showInterim("bot", L.botBuf.trim());
    }
    if (sc.turnComplete) {
      L.turnDone = true;
      commitUser();
      commitBot();
      L.userCommitted = false;
      if (!L.playing && L.state !== "interrupted") setState("listening");
      if (L.endAfterTurn) { L.endAfterTurn = false; waitDrainThen(() => stop(true)); }
    }
  }

  function waitDrainThen(fn) {
    let tries = 0;
    const t = setInterval(() => { if (!L.playing || ++tries > 60) { clearInterval(t); setTimeout(fn, 250); } }, 150);
  }

  function sendContextAndGreet() {
    const core = C();
    const mem = core.getMem().profile;
    const cartN = state.cart.reduce((s, i) => s + i.qty, 0);
    const recent = (mem.recent || []).map((id) => (core.findP(id) || {}).name).filter(Boolean).slice(0, 3);
    const lastChat = core.lastChatSummary();
    const ctx = [
      "[Session context from the website — not spoken by the customer]",
      `Returning customer: ${mem.visits > 1 ? "yes" : "no"}.`,
      mem.name ? `Customer first name: ${mem.name}.` : "Customer name: unknown.",
      `Preferred language: ${mem.liveLang || (core.V.lang === "bn" ? "bn" : "unknown — detect from speech")}.`,
      mem.budget ? `Budget mentioned before: ${mem.budget}.` : "",
      (mem.prefs || []).length ? `Interests: ${mem.prefs.slice(0, 5).join(", ")}.` : "",
      recent.length ? `Recently viewed: ${recent.join(", ")}.` : "",
      lastChat ? `Last conversation (short): ${lastChat}` : "",
      `Cart: ${cartN} item(s). Current page: ${state.view}${state.view === "product" ? " (" + ((core.findP(state.activeProductId) || {}).name || "") + ")" : ""}.`,
      "Now greet the customer once, briefly (Assalamu Alaikum / hello, by name if known), in their preferred language (Bangla if unknown and the browser is Bangla, else English), and ask what they are looking for."
    ].filter(Boolean).join("\n");
    sendJSON({ realtimeInput: { text: ctx } });
  }

  // ---------------------------------------------------------------- tools
  async function handleToolCall(tc) {
    const calls = tc.functionCalls || [];
    if (!calls.length) return;
    setState("thinking");
    commitUser();
    const responses = [];
    for (const fc of calls) {
      let result;
      try { result = await runTool(fc.name, fc.args || {}); }
      catch (e) { result = { ok: false, error: "tool_failed" }; log("tool error", fc.name, e); }
      log("tool", fc.name, fc.args, "->", result);
      responses.push({ id: fc.id, name: fc.name, response: { result } });
    }
    sendJSON({ toolResponse: { functionResponses: responses } });
  }

  const P = (id) => PRODUCTS.find((p) => p.id === Number(id));
  function card(p) { if (L.lastCardId === p.id) return; L.lastCardId = p.id; C().addCard(p); }
  const brief = (p) => ({ id: p.id, name: p.name, category: p.category, price: p.price, old_price: p.oldPrice || null, rating: p.rating, reviews: p.reviewCount, variants: p.variants || [] });
  const full = (p) => Object.assign(brief(p), { features: p.features, specs: p.specs, description: p.description, related: (p.relatedIds || []).map(P).filter(Boolean).map((r) => ({ id: r.id, name: r.name, price: r.price })), in_wishlist: state.wishlist.includes(p.id), stock: "not published by the store" });
  const cartIndex = (id, variant) => state.cart.findIndex((i) => i.id === Number(id) && (!variant || i.variant === variant));
  const variantOf = (p, v) => {
    if (!v || !p.variants) return "";
    const n = String(v).toLowerCase();
    return p.variants.find((x) => x.toLowerCase() === n) || p.variants.find((x) => x.toLowerCase().includes(n) || n.includes(x.toLowerCase())) || "";
  };

  async function serverQuote() {
    const body = { items: state.cart.map((i) => ({ id: i.id, qty: i.qty })), promo: state.promoCode || "", delivery: state.deliverySpeed };
    try {
      const r = await fetch(CFG.quoteUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (j && j.ok) return Object.assign({ verified_by: "server" }, j);
    } catch (e) {}
    const t = calculateTotals(); // server unreachable: use the page's own numbers and say so
    return { verified_by: "browser_only", subtotal: +t.subtotal.toFixed(2), discount: +t.discount.toFixed(2), shipping: +t.shipping.toFixed(2), tax: +t.tax.toFixed(2), total: +t.total.toFixed(2), promo: state.promoCode || "" };
  }
  function cartLines() {
    return state.cart.map((i) => { const p = P(i.id) || {}; return { product_id: i.id, name: p.name, variant: i.variant, qty: i.qty, unit_price: p.price }; });
  }

  async function runTool(name, a) {
    const core = C();
    switch (name) {
      case "search_products": {
        const q = String(a.query || "").toLowerCase().trim();
        const words = q.split(/\s+/).filter((w) => w.length > 2);
        let list = PRODUCTS.filter((p) => {
          if (a.category && p.category.toLowerCase() !== String(a.category).toLowerCase()) return false;
          if (a.max_price != null && p.price > Number(a.max_price)) return false;
          if (a.min_price != null && p.price < Number(a.min_price)) return false;
          return true;
        });
        if (words.length) {
          const scored = list.map((p) => {
            const hay = (p.name + " " + p.category + " " + p.description + " " + (p.features || []).join(" ")).toLowerCase();
            return { p, s: words.reduce((s, w) => s + (hay.includes(w) ? (p.name.toLowerCase().includes(w) ? 3 : 1) : 0), 0) };
          }).filter((x) => x.s > 0);
          if (scored.length) list = scored.sort((x, y) => y.s - x.s).map((x) => x.p);
          else if (core.matchProduct) { const m = core.matchProduct(q); if (m) list = [m]; }
        }
        if (a.sort === "price_low") list = list.slice().sort((x, y) => x.price - y.price);
        if (a.sort === "price_high") list = list.slice().sort((x, y) => y.price - x.price);
        if (a.sort === "rating") list = list.slice().sort((x, y) => y.rating - x.rating);
        list.slice(0, 3).forEach((p) => card(p));
        return { ok: true, count: list.length, products: list.slice(0, 6).map(brief) };
      }
      case "get_product": {
        const p = P(a.product_id); if (!p) return { ok: false, error: "unknown_product" };
        return { ok: true, product: full(p) };
      }
      case "compare_products": {
        const ps = (a.product_ids || []).map(P).filter(Boolean).slice(0, 4);
        if (ps.length < 2) return { ok: false, error: "need_two_known_products" };
        return { ok: true, products: ps.map(full) };
      }
      case "open_product": {
        const p = P(a.product_id); if (!p) return { ok: false, error: "unknown_product" };
        openProductView(p.id);
        const v = variantOf(p, a.variant);
        if (v && typeof selectPvVariant === "function") { try { selectPvVariant(v); } catch (e) {} }
        core.rememberViewed(p.id);
        card(p);
        return { ok: true, opened: p.name, variant: v || state.pvVariant || null };
      }
      case "navigate": {
        const page = String(a.page);
        if (page === "wishlist") { if (!state.wishlistOnly) toggleWishlistFilter(); else navigateTo("home"); setTimeout(() => typeof scrollToCatalog === "function" && scrollToCatalog(), 150); return { ok: true, page, wishlist_count: state.wishlist.length }; }
        if (page === "catalog") { if (state.wishlistOnly) toggleWishlistFilter(); navigateTo("home"); setTimeout(() => typeof scrollToCatalog === "function" && scrollToCatalog(), 150); return { ok: true, page }; }
        if (page === "checkout" && !state.cart.length) return { ok: false, error: "cart_empty" };
        if (!["home", "cart", "checkout"].includes(page)) return { ok: false, error: "unknown_page" };
        navigateTo(page);
        return { ok: true, page };
      }
      case "add_to_cart": {
        const p = P(a.product_id); if (!p) return { ok: false, error: "unknown_product" };
        const qty = Math.max(1, Math.min(10, parseInt(a.quantity, 10) || 1));
        const v = variantOf(p, a.variant);
        if (a.variant && !v) return { ok: false, error: "unknown_variant", available_variants: p.variants };
        addToCart(p.id, qty, v);
        if (state.view === "cart") renderCartPage();
        if (state.view === "checkout") renderCheckoutPage();
        return { ok: true, added: { name: p.name, qty, variant: v || (p.variants || [])[0] || "" }, cart: cartLines() };
      }
      case "update_cart_item": {
        const idx = cartIndex(a.product_id, a.variant); if (idx < 0) return { ok: false, error: "not_in_cart" };
        const want = Math.max(0, Math.min(10, parseInt(a.quantity, 10) || 0));
        updateCartItemQty(idx, want - state.cart[idx].qty);
        return { ok: true, cart: cartLines() };
      }
      case "remove_from_cart": {
        const idx = cartIndex(a.product_id, a.variant); if (idx < 0) return { ok: false, error: "not_in_cart" };
        removeCartItem(idx);
        return { ok: true, cart: cartLines() };
      }
      case "get_cart": {
        if (!state.cart.length) return { ok: true, empty: true, items: [] };
        return { ok: true, items: cartLines(), delivery: state.deliverySpeed, payment: state.paymentMethod, totals: await serverQuote() };
      }
      case "apply_promo_code": {
        const code = String(a.code || "").toUpperCase().replace(/\s+/g, "");
        if (!["SAVE10", "AURA15"].includes(code)) return { ok: false, error: "invalid_code" };
        state.promoCode = code; saveState();
        if (state.view === "cart") renderCartPage();
        if (state.view === "checkout") renderCheckoutPage();
        return { ok: true, code, totals: state.cart.length ? await serverQuote() : null };
      }
      case "start_checkout": {
        if (!state.cart.length) return { ok: false, error: "cart_empty" };
        navigateTo("checkout");
        const missing = core.FIELDS.filter((f) => { const el = $(f.id); return el && !el.value.trim(); }).map((f) => f.key);
        return { ok: true, missing_fields: missing, payment: state.paymentMethod, delivery: state.deliverySpeed };
      }
      case "fill_checkout_field": {
        const f = core.FIELDS.find((x) => x.key === a.field); if (!f) return { ok: false, error: "unknown_field" };
        if (state.view !== "checkout") { if (!state.cart.length) return { ok: false, error: "cart_empty" }; navigateTo("checkout"); }
        let v = String(a.value || "").trim().slice(0, 200);
        if (/\b(?:\d[ -]?){13,19}\b/.test(v)) return { ok: false, error: "looks_like_card_number_refused" };
        if (f.key === "email") v = v.replace(/\s+/g, "").toLowerCase();
        core.setInput(f.id, v);
        const el = $(f.id);
        const valid = el ? el.checkValidity() : true;
        return { ok: valid, field: f.key, value: v, valid };
      }
      case "set_delivery_speed": {
        const s = a.speed === "express" ? "express" : "standard";
        setDeliverySpeed(s);
        const radio = document.querySelector(`input[name="deliverySpeed"][value="${s}"]`); if (radio) radio.checked = true;
        return { ok: true, speed: s, totals: state.cart.length ? await serverQuote() : null };
      }
      case "set_payment_method": {
        const m = ["cod", "wallet", "card"].includes(a.method) ? a.method : "cod";
        if (state.view !== "checkout" && state.cart.length) navigateTo("checkout");
        setPaymentMethod(m);
        return { ok: true, method: m, note: m === "card" ? "Customer must type card details on screen. Never ask for them by voice." : undefined };
      }
      case "place_order": {
        if (!state.cart.length) return { ok: false, error: "cart_empty" };
        const quote = await serverQuote();
        if (!a.confirmed || !L.pendingOrder || Date.now() - L.pendingOrder.ts > 3 * 60 * 1000) {
          L.pendingOrder = { ts: Date.now(), total: quote.total };
          showConfirmCard(quote);
          return { ok: true, status: "needs_customer_confirmation", items: cartLines(), totals: quote, payment: state.paymentMethod, delivery: state.deliverySpeed, instruction: "Read the total and ask the customer to confirm. They can also tap Confirm on screen." };
        }
        return finishOrder();
      }
      case "toggle_wishlist": {
        const p = P(a.product_id); if (!p) return { ok: false, error: "unknown_product" };
        toggleWishlist(p.id);
        return { ok: true, name: p.name, in_wishlist: state.wishlist.includes(p.id) };
      }
      case "remember_preference": {
        const mem = core.getMem().profile;
        if (a.first_name && String(a.first_name).length < 30) mem.name = String(a.first_name).trim();
        if (a.preferred_language) mem.liveLang = a.preferred_language;
        if (a.budget) mem.budget = String(a.budget).slice(0, 40);
        if (Array.isArray(a.interests)) core.mergeMemory({ preferences: a.interests.slice(0, 5) });
        core.saveMem(); core.renderMemory();
        return { ok: true };
      }
      case "end_call": {
        L.endAfterTurn = true;
        // If the goodbye was already spoken, close after the audio drains; otherwise turnComplete closes it.
        setTimeout(() => { if (L.active && L.endAfterTurn && L.turnDone && !L.playing) { L.endAfterTurn = false; waitDrainThen(() => stop(true)); } }, 1500);
        setTimeout(() => { if (L.active && L.endAfterTurn) { L.endAfterTurn = false; waitDrainThen(() => stop(true)); } }, 8000);
        return { ok: true };
      }
      default:
        return { ok: false, error: "unknown_tool" };
    }
  }

  function finishOrder() {
    const core = C();
    L.pendingOrder = null;
    removeConfirmCard();
    const r = core.placeOrderCore();
    if (!r.ok) {
      return { ok: false, error: r.reason === "field" ? "missing_field" : r.reason === "card" ? "card_details_needed_on_screen" : "cart_empty", field: r.field ? r.field.key : undefined };
    }
    return { ok: true, order_id: r.orderId, total: r.total, email: r.email };
  }

  // On-screen confirmation for the irreversible step (works with voice "yes" too)
  function showConfirmCard(q) {
    removeConfirmCard();
    const core = C();
    const box = $("av-messages");
    const row = document.createElement("div");
    row.id = "av-confirm-order";
    row.className = "av-msg ml-9 p-3 rounded-2xl bg-white border-2 border-indigo-200 text-xs text-obsidian w-[min(320px,85%)]";
    row.innerHTML = `<div class="font-bold mb-1">${core.T("Confirm your order", "অর্ডার কনফার্ম করুন")}</div>
      <div class="text-slate-600">${core.T("Total", "মোট")}: <b>$${Number(q.total).toFixed(2)}</b> ${q.verified_by === "server" ? "✓" : ""}</div>
      <div class="flex gap-2 mt-2"><button type="button" class="av-ok flex-1 py-1.5 rounded-lg bg-obsidian text-white font-bold">${core.T("Confirm", "কনফার্ম")}</button>
      <button type="button" class="av-no flex-1 py-1.5 rounded-lg border border-slate-300 font-bold">${core.T("Not yet", "এখন না")}</button></div>`;
    row.querySelector(".av-ok").onclick = () => {
      const r = finishOrder();
      sendJSON({ realtimeInput: { text: `[Website event] The customer tapped Confirm on screen. Order result: ${JSON.stringify(r)}. Tell them the result briefly.` } });
    };
    row.querySelector(".av-no").onclick = () => {
      L.pendingOrder = null; removeConfirmCard();
      sendJSON({ realtimeInput: { text: "[Website event] The customer tapped Not yet. Do not place the order. Ask what they would like to change." } });
    };
    if (box) { box.appendChild(row); box.scrollTop = box.scrollHeight; }
    const mob = $("avm-note");
    if (mob) { mob.textContent = core.T(`Say "yes" to place the order — total $${Number(q.total).toFixed(2)}`, `অর্ডার করতে "হ্যাঁ" বলুন — মোট $${Number(q.total).toFixed(2)}`); mob.classList.remove("hidden"); }
  }
  function removeConfirmCard() { const el = $("av-confirm-order"); if (el) el.remove(); }

  // ---------------------------------------------------------------- public API
  async function start() {
    if (L.active) return;
    const core = C();
    L.active = true; L.closingByUser = false; L.failed = false;
    L.greeted = false; L.handle = null; L.token = null; L.reconnects = 0;
    L.userBuf = L.botBuf = ""; L.turnDone = true; L.micMuted = false; L.pendingOrder = null;
    L.spkMuted = !!core.V.muted;
    setState("connecting");
    levelLoop();
    try {
      await initPlayback();           // created inside the click gesture chain → autoplay allowed
      await fetchToken();
      await initMic();
      await connect(true);            // token already fetched
      L.available = true;
    } catch (e) {
      log("start failed", e);
      const keepUp = L.active;
      cleanup();
      L.active = false;
      if (!keepUp) return;
      if (e.permanent || e.message === "unsupported") {
        L.available = false;
        core.addMsg("note", core.T("Real-time voice isn't set up on this server yet, so I'm using basic voice mode.", "এই সার্ভারে রিয়েল-টাইম ভয়েস এখনো চালু হয়নি, তাই বেসিক ভয়েস মোড ব্যবহার করছি।"));
      } else {
        core.addMsg("note", core.T(
          e.rateLimited ? "Too many voice sessions right now. Using basic voice mode." : "I couldn't connect to live voice, so I'm using basic voice mode for now.",
          e.rateLimited ? "এখন অনেক ভয়েস সেশন চলছে। বেসিক ভয়েস মোড ব্যবহার করছি।" : "লাইভ ভয়েসে সংযোগ হয়নি, তাই আপাতত বেসিক ভয়েস মোড ব্যবহার করছি।"));
      }
      core.startFallback();
    }
  }

  function cleanup() {
    cancelAnimationFrame(L.raf);
    clearTimeout(L.goAwayTimer); clearTimeout(L.interruptedTimer);
    if (L.ws) { const ws = L.ws; L.ws = null; try { ws.close(1000, "bye"); } catch (e) {} }
    stopMic();
    stopPlayback();
    removeConfirmCard();
    resetOrb();
    L.ready = false; L.playing = false;
  }

  function stop(closePanelToo) {
    if (!L.active) return;
    L.closingByUser = true;
    if (L.userBuf) commitUser();
    if (L.botBuf) commitBot();
    L.active = false;
    cleanup();
    if (closePanelToo) C().closePanel();
  }

  async function toggleMic() {
    if (!L.active) return false;
    if (L.failed) { L.failed = false; L.reconnects = 0; setState("reconnecting"); try { await connect(true); setState("listening"); } catch (e) { fail(e.message); } return true; }
    if (!L.micStream) { const ok = await initMic(); if (!ok) return true; L.micMuted = false; setState("listening"); return true; }
    L.micMuted = !L.micMuted;
    if (L.micMuted) sendJSON({ realtimeInput: { audioStreamEnd: true } });
    setState(L.playing ? "speaking" : "listening");
    return true;
  }

  function sendText(text) {
    text = String(text || "").trim();
    if (!L.active || !text) return false;
    if (!L.ready) { C().addMsg("note", C().T("Still connecting… one moment.", "সংযোগ হচ্ছে… একটু অপেক্ষা করুন।")); return true; }
    flushPlayback();
    L.userBuf = ""; L.userCommitted = true;
    C().addMsg("user", text);
    C().detectLang(text);
    sendJSON({ realtimeInput: { text } });
    setState("thinking");
    return true;
  }

  // Website/system events: sent to the model but not shown or saved as customer speech.
  function sendEvent(text) {
    if (!L.active || !L.ready) return false;
    sendJSON({ realtimeInput: { text: String(text) } });
    return true;
  }

  function setSpeakerMuted(m) {
    L.spkMuted = !!m;
    if (L.gain) L.gain.gain.value = m ? 0 : 1;
  }

  window.AuraLive = {
    shouldUse, start, stop, toggleMic, sendText, sendEvent, setSpeakerMuted,
    isActive: () => L.active,
    _debug: () => ({ flushes: L.flushes || 0, micMuted: L.micMuted, state: L.state, ready: L.ready, handle: !!L.handle, reconnects: L.reconnects, available: L.available })
  };
})();
