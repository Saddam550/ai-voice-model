/* AURA 2.0 — AudioWorklet processors (run on the audio thread).
 * aura-mic:    microphone (any device rate) -> 16 kHz mono Int16 PCM chunks (~40 ms) + input level
 * aura-player: queue of 24 kHz Float32 chunks -> speakers, instant flush on barge-in, output level
 */

class AuraMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000; // e.g. 48000 -> 3
    this.pos = 0;                   // fractional read position across blocks
    this.out = new Int16Array(640); // 40 ms @ 16 kHz
    this.n = 0;
    this.sumSq = 0;
    this.cnt = 0;
    this.prevLast = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) { this.sumSq += ch[i] * ch[i]; this.cnt++; }
    // linear-interpolation resampler with a light averaging (anti-alias) step
    while (this.pos < ch.length) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      const a = i === 0 ? (ch[0] + this.prevLast) / 2 : ch[i];
      const b = i + 1 < ch.length ? ch[i + 1] : ch[i];
      let s = a + (b - a) * f;
      s = Math.max(-1, Math.min(1, s));
      this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.out.length) {
        const rms = Math.sqrt(this.sumSq / Math.max(1, this.cnt));
        this.port.postMessage({ pcm: this.out.buffer, level: rms }, [this.out.buffer]);
        this.out = new Int16Array(640);
        this.n = 0; this.sumSq = 0; this.cnt = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    this.prevLast = ch[ch.length - 1];
    return true;
  }
}

class AuraPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.cur = null;
    this.idx = 0;
    this.active = false;
    this.frames = 0;
    this.sumSq = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "push") { this.queue.push(m.data); }
      else if (m.type === "flush") { this.queue = []; this.cur = null; this.idx = 0; }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    let wrote = 0;
    for (let i = 0; i < out.length; i++) {
      if (!this.cur || this.idx >= this.cur.length) {
        this.cur = this.queue.shift() || null;
        this.idx = 0;
      }
      if (this.cur) { out[i] = this.cur[this.idx++]; wrote++; this.sumSq += out[i] * out[i]; }
      else out[i] = 0;
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    const playing = wrote > 0;
    this.frames += out.length;
    if (this.frames >= 1200) { // ~50 ms at 24 kHz
      this.port.postMessage({ type: "level", level: Math.sqrt(this.sumSq / this.frames) });
      this.frames = 0; this.sumSq = 0;
    }
    if (playing !== this.active) {
      this.active = playing;
      this.port.postMessage({ type: playing ? "start" : "idle" });
    }
    return true;
  }
}

registerProcessor("aura-mic", AuraMic);
registerProcessor("aura-player", AuraPlayer);
