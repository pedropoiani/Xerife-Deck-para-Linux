'use strict';
// Executa as ações dos botões (teclas, apps, sites, mídia, sistema). Windows usa PowerShell/xdotool conforme o sistema. Criado por Xerife Tech
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { obsCommand } = require('./obs');
const { createKeySender, systemTable, shellFor, desktopExec, KeyWorker, WORKER_PS1 } = require('./platform');

// ---------- teclas ----------
const EXT = 256; // marca de "tecla estendida" (setas, Home, End...)
const VK = {
  backspace: 8, tab: 9, enter: 13, return: 13, shift: 16, ctrl: 17, control: 17, alt: 18, pause: 19, capslock: 20,
  esc: 27, escape: 27, space: 32, pageup: 33 + EXT, pgup: 33 + EXT, pagedown: 34 + EXT, pgdn: 34 + EXT, end: 35 + EXT, home: 36 + EXT,
  left: 37 + EXT, up: 38 + EXT, right: 39 + EXT, down: 40 + EXT, printscreen: 44, prtsc: 44, insert: 45 + EXT, ins: 45 + EXT,
  delete: 46 + EXT, del: 46 + EXT, win: 91, windows: 91, cmd: 91, super: 91, meta: 91,
  ';': 186, '=': 187, ',': 188, '-': 189, '.': 190, '/': 191, '`': 192, '[': 219, '\\': 220, ']': 221, "'": 222,
  plus: 187, minus: 189, volumemute: 173, volumedown: 174, volumeup: 175, medianext: 176, mediaprev: 177, mediastop: 178, mediaplay: 179
};
const MODS = new Set([16, 17, 18, 91]);
const MEDIA = { playpause: 179, next: 176, prev: 177, stop: 178, volup: 175, voldown: 174, mute: 173 };

function parseKeys(spec) {
  const toks = String(spec || '').split('+').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!toks.length) return { error: 'Informe a combinação de teclas, ex.: ctrl+shift+m' };
  const codes = [];
  for (const t of toks) {
    let c;
    if (VK[t] != null) c = VK[t];
    else if (/^[a-z]$/.test(t)) c = t.toUpperCase().charCodeAt(0);
    else if (/^[0-9]$/.test(t)) c = t.charCodeAt(0);
    else if (/^f([1-9]|1\d|2[0-4])$/.test(t)) c = 111 + Number(t.slice(1));
    else return { error: 'Tecla desconhecida: "' + t + '"' };
    codes.push(c);
  }
  const mods = codes.filter((c) => MODS.has(c & 255));
  const rest = codes.filter((c) => !MODS.has(c & 255));
  return { codes: mods.concat(rest) };
}

// ---------- teclas e comandos do sistema vêm de ./platform (Windows: PowerShell/X11: xdotool) ----------
const { SYSTEM, SYSTEM_LABELS } = systemTable(process.platform);

function splitArgs(s) {
  const out = []; const re = /"([^"]*)"|(\S+)/g; let m;
  while ((m = re.exec(s || ''))) out.push(m[1] != null ? m[1] : m[2]);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Actions {
  constructor({ shell, clipboard, dir, spawnFn, platform, fetchFn, getObs, obsFn, hooks }) {
    this.hooks = hooks || {};
    this.shell = shell; this.clipboard = clipboard; this.fetchFn = fetchFn || (typeof fetch === 'function' ? fetch : null);
    this.getObs = getObs || (() => ({})); this.obsFn = obsFn || obsCommand;
    this.spawnFn = spawnFn || spawn;
    this.platform = platform || process.platform;
    this.isWin = this.platform === 'win32';
    this.system = systemTable(this.platform).SYSTEM;
    this.keys = createKeySender({ platform: this.platform, dir: dir || require('os').tmpdir(), spawnFn: this.spawnFn });
  }
  stop() { this.keys.stop(); }

  // Abre um processo solto. hide=false para programas com janela (com windowsHide a janela nasce escondida).
  // Devolve {ok} depois de ~250 ms: falha se o sistema recusar ou o processo sair com erro.
  _detached(exe, args, cwd, hide) {
    return new Promise((resolve) => {
      let done = false; const fin = (r) => { if (!done) { done = true; resolve(r); } };
      let p;
      try { p = this.spawnFn(exe, args, { detached: true, stdio: 'ignore', windowsHide: hide !== false, cwd }); }
      catch (e) { return fin({ ok: false, error: 'Não consegui abrir: ' + (e && e.message || e) }); }
      if (p && p.on) {
        p.on('error', (e) => fin({ ok: false, error: e && e.code === 'ENOENT' ? 'Programa não encontrado' : 'Não consegui abrir: ' + (e && e.message || e) }));
        p.on('exit', (code) => { if (code) fin({ ok: false, error: 'Não consegui abrir (código ' + code + ')' }); });
      }
      p && p.unref && p.unref();
      setTimeout(() => fin({ ok: true }), 250);
    });
  }

  // Linux: atalho .desktop, AppImage ou binário. O xdg-open só abriria o arquivo .desktop num editor, então lemos o Exec.
  _openLinuxApp(p, args) {
    let exe = p; let list = args || [];
    if (/\.desktop$/i.test(p)) {
      const line = desktopExec(p);
      if (!line) return { ok: false, error: 'Atalho sem o campo Exec' };
      const parts = splitArgs(line); exe = parts.shift(); list = parts.concat(list);
    } else if (!args || !args.length) {
      try { const st = fs.statSync(p); if (!(st.mode & 0o111)) fs.chmodSync(p, st.mode | 0o755); } catch (_) { /* */ }
    }
    return this._detached(exe, list, path.dirname(p), false);
  }

  async _webhook(a) {
    const u = String(a.url || '').trim();
    if (!/^https?:\/\//i.test(u)) return { ok: false, error: 'O webhook precisa começar com http:// ou https://' };
    if (!this.fetchFn) return { ok: false, error: 'Sem acesso à rede' };
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    try {
      const init = { method: a.method === 'POST' ? 'POST' : 'GET', signal: ctl.signal };
      if (init.method === 'POST') { init.body = a.body || ''; init.headers = { 'Content-Type': /^\s*[{[]/.test(a.body || '') ? 'application/json' : 'text/plain' }; }
      const r = await this.fetchFn(u, init);
      return r.ok ? { ok: true } : { ok: false, error: 'O servidor respondeu ' + r.status };
    } catch (e) { return { ok: false, error: 'Webhook falhou: ' + (e && e.name === 'AbortError' ? 'tempo esgotado' : (e && e.message || e)) }; }
    finally { clearTimeout(t); }
  }

  async _macro(a) {
    const steps = (a.steps || []).slice(0, 12);
    if (!steps.length) return { ok: false, error: 'A macro está vazia' };
    for (let i = 0; i < steps.length; i++) {
      const r = await this.run(steps[i].action);
      if (!r.ok) return { ok: false, error: 'Passo ' + (i + 1) + ': ' + r.error };
      if (steps[i].wait > 0 && i < steps.length - 1) await sleep(steps[i].wait);
    }
    return { ok: true };
  }

  async run(action) {
    try {
      if (!action || action.type === 'none') return { ok: false, error: 'Botão sem ação' };
      if (action.type === 'webhook') return this._webhook(action);
      if (action.type === 'obs') return this.obsFn(this.getObs(), action.cmd, action.arg);
      if (action.type === 'macro') return this._macro(action);
      switch (action.type) {
        case 'app': {
          const p = String(action.path || '').trim();
          if (!p) return { ok: false, error: 'Escolha um programa' };
          if (action.args && action.args.trim()) return this._detached(p, splitArgs(action.args), path.dirname(p), false);
          if (!this.isWin) return this._openLinuxApp(p, []);
          const err = await this.shell.openPath(p);
          return err ? { ok: false, error: err } : { ok: true };
        }
        case 'url': {
          const u = String(action.url || '').trim();
          if (!u) return { ok: false, error: 'Informe o endereço' };
          const full = /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : 'https://' + u;
          if (/^(file|javascript|data|vbscript):/i.test(full)) return { ok: false, error: 'Endereço não permitido' };
          await this.shell.openExternal(full);
          return { ok: true };
        }
        case 'hotkey': {
          const r = parseKeys(action.keys);
          if (r.error) return { ok: false, error: r.error };
          this.keys.press(r.codes);
          return this.keys.error ? { ok: false, error: this.keys.error } : { ok: true };
        }
        case 'media': {
          const c = MEDIA[action.key];
          if (!c) return { ok: false, error: 'Tecla de mídia inválida' };
          this.keys.press([c]);
          return this.keys.error ? { ok: false, error: this.keys.error } : { ok: true };
        }
        case 'text': {
          const t = String(action.text || '');
          if (!t) return { ok: false, error: 'Texto vazio' };
          this.clipboard.writeText(t);
          await sleep(60);
          this.keys.press([17, 86]);
          if (action.enter) { await sleep(120); this.keys.press([13]); }
          return this.keys.error ? { ok: false, error: this.keys.error } : { ok: true };
        }
        case 'system': {
          const s = this.system[action.cmd];
          if (!s) return { ok: false, error: 'Comando de sistema desconhecido' };
          if (s.hook) { const f = this.hooks[s.hook]; if (!f) return { ok: false, error: 'Recurso indisponível' }; if (!s.sync) { Promise.resolve(f()).catch(() => { /* */ }); return { ok: true }; } const x = await f(); return x && typeof x.ok === 'boolean' ? x : { ok: true }; }
          if (s.keys) { const k = parseKeys(s.keys); if (k.error) return { ok: false, error: k.error }; this.keys.press(k.codes); return this.keys.error ? { ok: false, error: this.keys.error } : { ok: true }; }
          return this._detached(s.exe, s.args, undefined, true);
        }
        case 'command': {
          const c = String(action.command || '').trim();
          if (!c) return { ok: false, error: 'Informe o comando' };
          const sh = shellFor(this.platform, c);
          return this._detached(sh.exe, sh.args);
        }
        case 'page': return { ok: true };
        default: return { ok: false, error: 'Ação desconhecida' };
      }
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }
}

module.exports = { Actions, parseKeys, splitArgs, KeyWorker, SYSTEM_LABELS, MEDIA, WORKER_PS1 };
