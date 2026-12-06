'use strict';
// Captura do áudio do PC: barras de espectro e o som inteiro (caixa de som) para o celular. Criado por Xerife Tech
// Windows: janela oculta + getDisplayMedia (loopback) · Linux: monitor do PulseAudio/PipeWire via parec.
const { spawn, execFile } = require('child_process');
const EventEmitter = require('events');
const { bands } = require('../shared/audio-bands');

const RATE = 48000; const CH = 2; const FFT_N = 2048; const BANDS = 48; const FPS = 30;

// FFT radix-2 (só o que precisamos: magnitude de cada bin, normalizada como o AnalyserNode do Chrome)
function makeFft(n) {
  const levels = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let x = i; let r = 0; for (let j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
  const cos = new Float64Array(n / 2); const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  return function magnitudes(x) {
    const re = new Float64Array(n); const im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[rev[i]] = x[i];
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1; const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const t = j * step; const c = cos[t]; const s = -sin[t];
          const a = i + j; const b = a + half;
          const tr = re[b] * c - im[b] * s; const ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
    const out = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) out[k] = (4 * Math.hypot(re[k], im[k])) / n;   // janela de Hann + normalização
    return out;
  };
}

// Linux: lê o "monitor" da saída de áudio padrão (o que está tocando no PC) com o parec
class MonitorCapture extends EventEmitter {
  constructor({ spawnFn, execFileFn } = {}) {
    super();
    this.spawnFn = spawnFn || spawn; this.execFileFn = execFileFn || execFile;
    this.child = null; this.status = { ok: false, error: '', running: false };
    this.ring = new Float32Array(FFT_N); this.ri = 0; this.spec = new Uint8Array(FFT_N / 2);
    this.pcmBuf = Buffer.alloc(0); this.align = null; this.tail = 0; this.frameTimer = null; this.retryAt = 0;
    this.fft = makeFft(FFT_N);
  }

  _defaultMonitor() {
    return new Promise((resolve) => {
      try {
        this.execFileFn('pactl', ['get-default-sink'], { timeout: 3000 }, (err, stdout) => {
          const sink = String(stdout || '').trim().split('\n')[0];
          resolve(!err && sink ? sink + '.monitor' : '@DEFAULT_MONITOR@');
        });
      } catch (_) { resolve('@DEFAULT_MONITOR@'); }
    });
  }

  async start() {
    if (this.child || Date.now() < this.retryAt) return;
    this.status = { ok: false, error: '', running: true };
    this.emit('status', this.status);
    const device = await this._defaultMonitor();
    const args = ['--device=' + device, '--format=s16le', '--rate=' + RATE, '--channels=' + CH, '--latency-msec=30', '--raw'];
    let c; let errTxt = '';
    try { c = this.spawnFn('parec', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) {
      this.retryAt = Date.now() + 15000;
      this.status = { ok: false, error: 'parec indisponível: ' + (e && e.message || e), running: false };
      this.emit('status', this.status); return;
    }
    this.child = c;
    if (c.stderr) c.stderr.on('data', (d) => { if (errTxt.length < 300) errTxt += String(d); });
    let got = false;
    c.stdout.on('data', (d) => {
      if (!got) { got = true; this.status = { ok: true, error: '' }; this.emit('status', { ok: true, error: '', running: true }); }
      this._data(d);
    });
    c.on('error', (e) => {
      if (this.child === c) this.child = null;
      this.retryAt = Date.now() + 15000;
      this.status = { ok: false, error: e && e.code === 'ENOENT' ? 'Instale o pulseaudio-utils (parec) ou use o pipewire-pulse' : 'Falha ao capturar o áudio do PC', running: false };
      this.emit('status', this.status);
    });
    c.on('exit', (code) => {
      if (this.child !== c) return;
      this.child = null;
      this.retryAt = Date.now() + 15000;
      const msg = errTxt.trim().slice(0, 200) || (code ? 'parec parou (saída de áudio indisponível)' : '');
      this.status = { ok: false, error: msg, running: false };
      this.emit('status', this.status);
    });
    this.frameTimer = setInterval(() => this._frame(), Math.round(1000 / FPS));
    if (this.frameTimer.unref) this.frameTimer.unref();
  }


  _data(d) {
    // alinha em quadros de 4 bytes (2 canais × 16 bits), mesmo se o parec cortar no meio de um quadro
    const buf = this.align ? Buffer.concat([this.align, d]) : d;
    const frames = buf.length >> 2; const used = frames * 4;
    this.align = buf.length > used ? Buffer.from(buf.subarray(used)) : null;
    for (let i = 0; i < frames; i++) {
      const l = buf.readInt16LE(i * 4) / 32768; const r = buf.readInt16LE(i * 4 + 2) / 32768;
      this.ring[this.ri] = (l + r) / 2; this.ri = (this.ri + 1) % FFT_N;
    }
    if (!used) return;
    const audio = Buffer.from(buf.subarray(0, used));
    this.pcmBuf = this.pcmBuf.length ? Buffer.concat([this.pcmBuf, audio]) : audio;
    let off = 0;
    while (this.pcmBuf.length - off >= 4096) {
      const piece = this.pcmBuf.subarray(off, off + 4096); off += 4096;
      let peak = 0;
      for (let i = 0; i < piece.length; i += 2) { const v = Math.abs(piece.readInt16LE(i)); if (v > peak) peak = v; }
      if (peak > 26) this.tail = 12; else if (this.tail > 0) this.tail--;
      if (peak > 26 || this.tail > 0) this.emit('pcm', Buffer.from(piece));   // silêncio longo não é enviado
    }
    this.pcmBuf = this.pcmBuf.subarray(off);
  }

  _frame() {
    if (!this.child) return;
    const x = new Float64Array(FFT_N);
    for (let i = 0; i < FFT_N; i++) x[i] = this.ring[(this.ri + i) % FFT_N];
    for (let i = 0; i < FFT_N; i++) x[i] *= 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_N - 1));
    const mag = this.fft(x);
    const out = this.spec;
    for (let k = 0; k < out.length; k++) {
      const db = 20 * Math.log10((mag[k] || 0) + 1e-9);
      let v = Math.round((255 * (db + 85)) / 65);                              // mesma faixa do AnalyserNode: -85 a -20 dB
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      out[k] = Math.round(out[k] * 0.6 + v * 0.4);                             // suavização (0.6) como no navegador
    }
    this.emit('frame', bands(out, BANDS, RATE));
  }

  stop() {
    clearInterval(this.frameTimer); this.frameTimer = null;
    const c = this.child; this.child = null;
    if (c) { try { c.kill(); } catch (_) { /* */ } }
    this.pcmBuf = Buffer.alloc(0); this.align = null; this.tail = 0;
    if (this.status.running) { this.status = { ok: false, error: '', running: false }; this.emit('status', this.status); }
  }
}


class AudioCapture extends EventEmitter {
  // makeWindow(): cria a janela oculta (injetável nos testes) e devolve { destroy(), isDestroyed() }
  constructor({ makeWindow, want, platform, spawnFn, execFileFn }) {
    super();
    this.makeWindow = makeWindow; this.want = want || (() => false);
    this.platform = platform || process.platform;
    this.win = null; this.status = { ok: false, error: '', running: false };
    this.lastFrame = 0; this.cfg = { pcm: false };
    this.mon = this.platform === 'linux' ? new MonitorCapture({ spawnFn, execFileFn }) : null;
    if (this.mon) {
      this.mon.on('frame', (b) => this.emit('frame', b));
      this.mon.on('pcm', (b) => { if (this.cfg.pcm) this.emit('pcm', b); });
      this.mon.on('status', (s) => { this.status = s; this.emit('status', s); });
    }
  }
  get running() { return !!(this.win || (this.mon && this.mon.child)); }
  update() {
    const w = !!this.want();
    if (w && !this.running) this.start(); else if (!w && this.running) this.stop();
  }
  start() {
    if (this.running) return;
    if (this.mon) { this.mon.start(); return; }     // o monitor avisa o status (ok/erro) sozinho
    this.status = { ok: false, error: '', running: true };
    this.win = this.makeWindow();
    this.emit('status', this.status);
  }
  // recomeça a captura (ex.: trocou a saída de áudio padrão)
  restart() { if (!this.running) return; this.stop(); this.start(); }
  stop() {
    const w = this.win; this.win = null;
    if (this.mon) this.mon.stop();
    this.status = { ok: false, error: '', running: false };
    try { if (w && !(w.isDestroyed && w.isDestroyed())) w.destroy(); } catch (_) { /* */ }
    this.emit('status', this.status);
  }
  // chamado pelo IPC; só aceita quadros válidos e limita a ~30 por segundo
  onFrame(arr) {
    if (!this.win || !Array.isArray(arr)) return;
    const now = Date.now(); if (now - this.lastFrame < 28) return; this.lastFrame = now;
    const b = arr.slice(0, 128).map((v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0))));
    this.emit('frame', b);
  }
  // liga/desliga o envio do som inteiro (caixa de som); a janela de captura é avisada na hora
  setPcm(on) {
    on = !!on; if (this.cfg.pcm === on) return;
    this.cfg = { pcm: on };
    try { if (this.win && this.win.webContents && !(this.win.isDestroyed && this.win.isDestroyed())) this.win.webContents.send('audio:config', this.cfg); } catch (_) { /* */ }
  }
  // pedaço de áudio (PCM 16 bits estéreo); só aceita tamanho válido e só enquanto o envio está ligado
  onPcm(buf) {
    if (!this.win || !this.cfg.pcm) return;
    let b = null;
    if (Buffer.isBuffer(buf)) b = buf; else if (buf instanceof ArrayBuffer) b = Buffer.from(buf); else if (ArrayBuffer.isView(buf)) b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    if (!b || b.length < 64 || b.length > 65536 || b.length % 4) return;
    this.emit('pcm', b);
  }
  onStatus(s) { this.status = { ok: !!s.ok, error: s.error || '', running: !!this.win }; this.emit('status', this.status); }
}

module.exports = { AudioCapture, MonitorCapture, makeFft, RATE };

