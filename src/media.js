'use strict';
// "Tocando agora": lê a mídia do PC (YouTube no navegador, Spotify do PC, etc.) e junta com o Spotify oficial.
// Windows: SMTC (PowerShell) · Linux: MPRIS (playerctl). Criado por Xerife Tech
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { spawn, execFile } = require('child_process');

// PowerShell fixo e persistente (SMTC = controles de mídia do Windows). Imprime uma linha JSON por segundo.
const WORKER_PS1 = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Out-Json($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 6)); [Console]::Out.Flush() }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type -AssemblyName System.Drawing
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); [void]$t.Wait(4000); $t.Result }
  [void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  [void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
  [void][Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
  [void][Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  if (-not $mgr) { Out-Json @{ error = 'Controles de mídia do Windows indisponíveis' }; exit 0 }
} catch { Out-Json @{ error = ('Falha ao iniciar: ' + $_.Exception.Message) }; exit 0 }

function Get-Cover($p) {
  $st = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  if (-not $st -or $st.Size -eq 0) { return $null }
  $bytes = $null
  try {
    $net = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($st)
    $mem = New-Object System.IO.MemoryStream; $net.CopyTo($mem); $bytes = $mem.ToArray()
  } catch { $bytes = $null }
  if (-not $bytes -or $bytes.Length -eq 0) {
    $n = [uint32]$st.Size; $rd = New-Object Windows.Storage.Streams.DataReader($st)
    [void](Await ($rd.LoadAsync($n)) ([uint32])); $bytes = New-Object byte[] $n; $rd.ReadBytes($bytes)
  }
  if (-not $bytes -or $bytes.Length -eq 0) { return $null }
  try {
    $img = [System.Drawing.Image]::FromStream((New-Object System.IO.MemoryStream (,$bytes)))
    $bmp = New-Object System.Drawing.Bitmap 256, 256
    $g = [System.Drawing.Graphics]::FromImage($bmp); $g.InterpolationMode = 'HighQualityBicubic'
    $side = [math]::Min($img.Width, $img.Height); $sx = ($img.Width - $side) / 2; $sy = ($img.Height - $side) / 2
    $g.DrawImage($img, (New-Object System.Drawing.Rectangle 0, 0, 256, 256), $sx, $sy, $side, $side, 'Pixel')
    $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    $out = [Convert]::ToBase64String($ms.ToArray()); $g.Dispose(); $bmp.Dispose(); $img.Dispose(); return $out
  } catch { if ($bytes.Length -lt 250000) { return [Convert]::ToBase64String($bytes) } else { return $null } }
}

$sent = @{}
$tries = @{}
$i = 0
$titles = @()
while ($true) {
  try {
    if ($i % 2 -eq 0) { $titles = @(Get-Process chrome, msedge, firefox, brave, opera, vivaldi -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle }) }
    $cur = $mgr.GetCurrentSession()
    $curId = if ($cur) { $cur.SourceAppUserModelId } else { '' }
    $list = @()
    foreach ($s in $mgr.GetSessions()) {
      $id = $s.SourceAppUserModelId
      $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      if (-not $p) { continue }
      $pb = $s.GetPlaybackInfo(); $tl = $s.GetTimelineProperties()
      $e = @{ app = $id; title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle; status = [string]$pb.PlaybackStatus; pos = [math]::Round($tl.Position.TotalSeconds, 1); dur = [math]::Round(($tl.EndTime - $tl.StartTime).TotalSeconds, 1); cur = ($id -eq $curId) }
      $key = $id + '|' + $e.title + '|' + $e.artist
      if ($p.Thumbnail -and $sent[$id] -ne $key) {
        $b64 = $null
        try { $b64 = Get-Cover $p } catch { $e.coverErr = [string]$_.Exception.Message }
        if ($b64) { $e.cover = $b64; $sent[$id] = $key; $tries[$key] = 0 }
        else { $tries[$key] = 1 + [int]$tries[$key]; if ($tries[$key] -ge 8) { $sent[$id] = $key } }
      }
      $list += $e
    }
    Out-Json @{ t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); sessions = $list; win = $titles }
  } catch { Out-Json @{ error = $_.Exception.Message } }
  $i++
  Start-Sleep -Milliseconds 1000
}
`;

const BROWSER_RE = /(chrome|chromium|msedge|edge|firefox|brave|opera|vivaldi)/i;
const SPOTIFY_RE = /spotify/i;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n || 200);

// Linux: playerctl devolve uma linha por player (campos separados por TAB). playerName pode vir com ".instance123".
const LINUX_FMT = '{{playerName}}\t{{status}}\t{{xesam:title}}\t{{xesam:artist}}\t{{xesam:album}}\t{{mpris:length}}\t{{position}}\t{{mpris:artUrl}}';
// posição/duração: MPRIS usa microssegundos; alguns players devolvem segundos. Valores grandes são µs.
const secs = (v) => { const n = Number(String(v || '').replace(',', '.')) || 0; return Math.max(0, n > 1e5 ? n / 1e6 : n); };
function sniffMime(buf, url) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF') return 'image/webp';
  if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif';
  if (/\.png(\?|$)/i.test(url || '')) return 'image/png';
  return 'image/jpeg';
}

// Decide de onde vem a mídia: YouTube (janela do navegador com o mesmo título), Spotify do PC, outro navegador ou player.
function classify(sess, windowTitles) {
  const app = String(sess.app || '');
  const base = app.split('.')[0];                     // "chromium.instance123" -> "chromium"
  if (SPOTIFY_RE.test(app)) return 'spotify';
  if (BROWSER_RE.test(base)) {
    const t = clean(sess.title, 300).toLowerCase();
    const yt = (windowTitles || []).some((w) => /youtube/i.test(w) && t && String(w).toLowerCase().includes(t));
    return yt ? 'youtube' : 'browser';
  }
  return 'player';
}
const normStatus = (s) => (/play/i.test(s) ? 'playing' : /paus/i.test(s) ? 'paused' : /stop|clos|clos/i.test(s) ? 'stopped' : 'none');

function fromLine(line, covers) {
  let j; try { j = JSON.parse(line); } catch (_) { return null; }
  if (!j || typeof j !== 'object') return null;
  if (j.error) return { error: clean(j.error, 200) };
  const src = j.src === 'linux' ? 'linux' : 'windows';
  const sessions = Array.isArray(j.sessions) ? j.sessions : [];
  const wins = Array.isArray(j.win) ? j.win : (typeof j.win === 'string' ? [j.win] : []);
  const list = sessions.filter((s) => s && (s.title || s.artist)).map((s) => {
    const kind = classify(s, wins);
    const key = clean(s.app, 80) + '|' + clean(s.title, 200) + '|' + clean(s.artist, 120);
    if (s.coverData && typeof s.coverData === 'string' && s.coverData.length < 400000) covers.set(key, s.coverData);
    else if (s.cover && typeof s.cover === 'string' && s.cover.length < 400000) covers.set(key, 'data:image/jpeg;base64,' + s.cover);
    if (covers.size > 24) covers.delete(covers.keys().next().value);
    return { source: src, kind, app: clean(s.app, 80), title: clean(s.title, 200), artist: clean(s.artist, 120), album: clean(s.album, 120), status: normStatus(s.status), pos: Math.max(0, Number(s.pos) || 0), dur: Math.max(0, Number(s.dur) || 0), cur: !!s.cur, coverKey: key };
  });
  return { list };
}

// escolhe a sessão mais relevante: tocando e "atual" > tocando > atual > primeira
function pickSession(list) {
  if (!list.length) return null;
  const score = (s) => (s.status === 'playing' ? 4 : 0) + (s.cur ? 2 : 0) + (s.kind === 'youtube' ? 0.5 : 0);
  return list.slice().sort((a, b) => score(b) - score(a))[0];
}

// Reserva para o YouTube: acha o vídeo pelo título e usa a miniatura dele (só aceita se o título conferir)
const normT = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
function parseYoutubeSearch(html, title) {
  const want = normT(title); if (!want) return null;
  const re = /"videoRenderer":\{"videoId":"([\w-]{11})"/g; let m;
  while ((m = re.exec(String(html || '')))) {
    const seg = html.slice(m.index, m.index + 3000);
    const t = seg.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/);
    if (!t) continue;
    let text = t[1]; try { text = JSON.parse('"' + t[1] + '"'); } catch (_) { /* */ }
    const got = normT(text);
    if (got && (got === want || got.includes(want) || want.includes(got))) return m[1];
  }
  return null;
}

class MediaService extends EventEmitter {
  constructor({ dir, spawnFn, execFileFn, getSettings, platform, spotify, sendCmd, fetchFn, ytDelayMs }) {
    super();
    this.ytDelay = ytDelayMs == null ? 2500 : ytDelayMs;
    this.fetchFn = fetchFn || null; this.ytBusy = new Set(); this.ytFail = new Map(); this.ytIds = new Map(); this.ytSeen = new Map(); this.ytFinding = new Map(); this.wantVideoId = false;
    this.dir = dir || require('os').tmpdir(); this.spawnFn = spawnFn || spawn; this.execFileFn = execFileFn || execFile; this.getSettings = getSettings || (() => ({}));
    this.platform = platform || process.platform; this.spotify = spotify || null; this.sendCmd = sendCmd || (async () => ({ ok: false }));
    this.child = null; this.buf = ''; this.covers = new Map();
    this.win = null; this.winError = ''; this.touched = 0; this.last = ''; this.restartAt = 0;
    // Linux (playerctl/MPRIS)
    this.lnxTimer = null; this.lnxBusy = false; this.lnxTick = 0; this.lnxWins = [];
    this.lnxCovers = new Map(); this.lnxPending = new Set(); this.lnxArtFail = new Map();
    this.state = { status: 'none', source: 'none', kind: 'none', title: '', artist: '', album: '', pos: 0, dur: 0, at: 0, coverKey: '', cover: '', error: '' };
  }
  touch() { this.touched = Date.now() + 15000; }
  active(clients, wantPage) { return (clients > 0 && wantPage) || Date.now() < this.touched; }

  update(on) { if (on) this._start(); else this._stop(); if (this.spotify) this.spotify.setActive(on); }

  _start() {
    if (this.platform === 'linux') { this._startLinux(); return; }
    if (this.child || this.platform !== 'win32') return;
    if (Date.now() < this.restartAt) return;
    let file = '';
    try { fs.mkdirSync(this.dir, { recursive: true }); file = path.join(this.dir, 'xd-media.ps1'); fs.writeFileSync(file, '\ufeff' + WORKER_PS1, 'utf8'); } catch (e) { this.winError = 'Não consegui preparar o leitor de mídia'; return; }
    let c;
    try { c = this.spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch (e) { this.winError = 'PowerShell indisponível'; return; }
    this.child = c; this.buf = '';
    c.stdout.on('data', (d) => this._data(String(d)));
    c.on('error', () => { this.winError = 'PowerShell indisponível'; this.child = null; });
    c.on('exit', () => { if (this.child === c) { this.child = null; this.restartAt = Date.now() + 5000; } });
  }
  _stop() {
    const c = this.child; this.child = null;
    if (c) { try { c.kill(); } catch (_) { /* */ } }
    this._stopLinux();
  }
  stop() { this._stop(); if (this.spotify) this.spotify.setActive(false); }

  // ---------- Linux: MPRIS (playerctl) ----------
  _startLinux() {
    if (this.lnxTimer || this.platform !== 'linux') return;
    if (Date.now() < this.restartAt) return;
    this.lnxTimer = setInterval(() => this._linuxTick(), 1000);
    if (this.lnxTimer.unref) this.lnxTimer.unref();
    this._linuxTick();
  }
  _stopLinux() { clearInterval(this.lnxTimer); this.lnxTimer = null; }

  _exec(file, args, timeout) {
    return new Promise((resolve) => {
      try {
        this.execFileFn(file, args, { timeout: timeout || 4000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
          resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout || ''), err });
        });
      } catch (e) { resolve({ code: 1, out: '', err: e }); }
    });
  }

  // títulos das janelas: servem para saber se o navegador está no YouTube (o MPRIS só dá o nome do player)
  async _linuxTitles() {
    const w = await this._exec('wmctrl', ['-l'], 2000);
    if (w.code === 0) return w.out.split(/\r?\n/).map((l) => (l.match(/^\S+\s+\S+\s+\S+\s+(.*)$/) || [])[1] || '').filter(Boolean);
    const x = await this._exec('xdotool', ['search', '--onlyvisible', '--name', '.', 'getwindowname', '%@'], 2000);
    return x.code === 0 ? x.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  }

  async _linuxTick() {
    if (this.lnxBusy || this.platform !== 'linux') return;
    this.lnxBusy = true;
    try {
      const wantWins = this.lnxTick++ % 2 === 0;
      const [meta, wins] = await Promise.all([
        this._exec('playerctl', ['--all-players', 'metadata', '--format', LINUX_FMT], 3000),
        wantWins ? this._linuxTitles() : Promise.resolve(this.lnxWins)
      ]);
      if (wantWins) this.lnxWins = wins;
      if (meta.code !== 0 && !meta.out.trim()) {
        // playerctl ausente é outro caso: mostra o aviso em vez de "nada tocando"
        if (meta.err && meta.err.code === 'ENOENT') { this.ingestLine(JSON.stringify({ src: 'linux', error: 'Instale o playerctl (sudo apt install playerctl)' })); return; }
        this.ingestLine(JSON.stringify({ src: 'linux', sessions: [], win: wins }));
        return;
      }
      const sessions = [];
      for (const line of meta.out.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const p = line.split('\t');
        const title = clean(p[2], 200); const artist = clean(p[3], 120);
        if (!title && !artist) continue;
        const art = clean(p[7], 600);
        const s = { app: clean(p[0], 80), title, artist, album: clean(p[4], 120), status: p[1] || '', pos: secs(p[6]), dur: secs(p[5]), cur: sessions.length === 0 };
        if (art) { const cached = this.lnxCovers.get(art); if (cached) s.coverData = cached; else this._linuxArt(art); }
        sessions.push(s);
      }
      this.winError = '';
      this.ingestLine(JSON.stringify({ src: 'linux', sessions, win: wins }));
    } finally { this.lnxBusy = false; }
  }

  // capa do álbum: file:// local ou http(s) (a imagem chega no ciclo seguinte, 1 s depois)
  _linuxArt(url) {
    if (!url || this.lnxPending.has(url) || (this.lnxArtFail.get(url) || 0) > Date.now()) return;
    this.lnxPending.add(url);
    (async () => {
      try {
        let buf = null; let mime = '';
        if (/^https?:/i.test(url)) {
          if (!this.fetchFn) throw new Error('sem rede');
          const r = await this.fetchFn(url);
          if (!r || !r.ok) throw new Error('HTTP ' + (r && r.status));
          buf = Buffer.from(await r.arrayBuffer());
          mime = String((r.headers && r.headers.get && r.headers.get('content-type')) || '').split(';')[0];
        } else if (/^file:/i.test(url)) {
          buf = fs.readFileSync(decodeURIComponent(new URL(url).pathname));
        } else if (url.startsWith('/')) {
          buf = fs.readFileSync(url);
        }
        if (!buf || !buf.length || buf.length > 400 * 1024) throw new Error('capa inválida');
        const m = /^image\//i.test(mime) ? mime : sniffMime(buf, url);
        this.lnxCovers.set(url, 'data:' + m + ';base64,' + buf.toString('base64'));
        if (this.lnxCovers.size > 24) this.lnxCovers.delete(this.lnxCovers.keys().next().value);
      } catch (_) { this.lnxArtFail.set(url, Date.now() + 60000); }
      finally { this.lnxPending.delete(url); }
    })();
  }


  _data(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (line) this.ingestLine(line);
    }
    if (this.buf.length > 2e6) this.buf = '';
  }
  ingestLine(line) {
    const r = fromLine(line, this.covers);
    if (!r) return;
    if (r.error) { this.winError = r.error; this.win = null; return this.recompute(); }
    // o título da janela só mostra a guia ativa: ao trocar de guia ou minimizar, o vídeo do YouTube continua sendo YouTube
    for (const it of r.list) {
      if (it.kind === 'youtube') { this.ytSeen.set(it.coverKey, 1); if (this.ytSeen.size > 48) this.ytSeen.delete(this.ytSeen.keys().next().value); }
      else if (it.kind === 'browser' && this.ytSeen.has(it.coverKey)) it.kind = 'youtube';
    }
    this.winError = ''; this.win = pickSession(r.list); this.recompute();
  }
  // chamado pelo Spotify oficial quando muda
  setSpotify(s) { this.spo = s; this.recompute(); }

  choose() {
    const mode = (this.getSettings().mediaSource) || 'auto';
    const w = this.win; const sp = this.spo && this.spo.title ? this.spo : null;
    if (mode === 'windows') return w;
    if (mode === 'spotify') return sp;
    if (sp && sp.status === 'playing') return sp;
    if (w && w.status === 'playing') return w;
    if (w && sp) return (this.state && this.state.source === 'spotify') ? sp : w;
    return w || sp;
  }
  recompute() {
    const c = this.choose();
    const prev = this.state;
    let next;
    if (!c) next = { status: 'none', source: 'none', kind: 'none', title: '', artist: '', album: '', pos: 0, dur: 0, at: Date.now(), coverKey: '', cover: '', error: this.winError };
    else next = { status: c.status, source: c.source, kind: c.kind, app: c.app || '', title: c.title, artist: c.artist, album: c.album || '', pos: c.pos, dur: c.dur, at: Date.now(), coverKey: c.coverKey, cover: c.source === 'spotify' ? (c.cover || '') : (this.covers.get(c.coverKey) || ''), videoId: c.kind === 'youtube' ? (this.ytIds.get(c.coverKey) || '') : '', error: this.winError };
    const sig = [next.status, next.source, next.kind, next.title, next.artist, Math.round(next.pos / 5), next.cover ? 1 : 0, next.videoId || '', next.error].join('|');
    this.state = next;
    if (next.kind === 'youtube' && next.title && this.wantVideoId && !next.videoId) this._ytFind(next);
    if (next.kind === 'youtube' && !next.cover && next.title) this._ytCover(next);
    if (sig !== this.last) {
      this.last = sig;
      const light = Object.assign({}, next); if (prev.coverKey === next.coverKey && prev.cover && next.cover) light.cover = '';   // capa só quando muda (ou quando acabou de chegar)
      this.emit('update', light);
    }
  }
  async _ytCover(st) {
    const key = st.coverKey;
    if (!this.fetchFn || this.ytBusy.has(key) || (this.ytFail.get(key) || 0) > Date.now()) return;
    if (!this.ytSince) this.ytSince = new Map();
    const first = this.ytSince.get(key) || Date.now(); this.ytSince.set(key, first);
    if (Date.now() - first < this.ytDelay) { setTimeout(() => { if (this.state.coverKey === key && !this.state.cover) this.recompute(); }, this.ytDelay + 100); return; }   // dá tempo da capa do Windows chegar
    this.ytBusy.add(key);
    try {
      const id = await this._ytFind(st);
      let data = '';
      if (id) { const ir = await this.fetchFn('https://i.ytimg.com/vi/' + id + '/mqdefault.jpg'); if (ir.ok) { const buf = Buffer.from(await ir.arrayBuffer()); if (buf.length > 500 && buf.length < 300000) data = 'data:image/jpeg;base64,' + buf.toString('base64'); } }
      if (data) { this.covers.set(key, data); if (this.covers.size > 24) this.covers.delete(this.covers.keys().next().value); }
      else this.ytFail.set(key, Date.now() + 60000);
    } catch (_) { this.ytFail.set(key, Date.now() + 60000); }
    finally { this.ytBusy.delete(key); if (this.state.coverKey === key) this.recompute(); }
  }
  // acha o id do vídeo que está tocando no navegador (pelo título) e guarda; serve para a miniatura e para a página de vídeo do celular
  _ytFind(st) {
    const key = st.coverKey;
    if (this.ytIds.has(key)) return Promise.resolve(this.ytIds.get(key));
    if (this.ytFinding.has(key)) return this.ytFinding.get(key);
    if (!this.fetchFn || (this.ytIdFail && (this.ytIdFail.get(key) || 0) > Date.now())) return Promise.resolve('');
    if (!this.ytIdFail) this.ytIdFail = new Map();
    const pr = (async () => {
      try {
        const q = encodeURIComponent((st.title + ' ' + (st.artist || '')).trim());
        const r = await this.fetchFn('https://www.youtube.com/results?search_query=' + q, { headers: { 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8', Cookie: 'CONSENT=YES+1' } });
        const id = r && r.ok ? parseYoutubeSearch(await r.text(), st.title) : null;
        if (id) { this.ytIds.set(key, id); if (this.ytIds.size > 48) this.ytIds.delete(this.ytIds.keys().next().value); return id; }
      } catch (_) { /* */ }
      this.ytIdFail.set(key, Date.now() + 60000); return '';
    })().finally(() => { this.ytFinding.delete(key); if (this.state.coverKey === key) this.recompute(); });
    this.ytFinding.set(key, pr); return pr;
  }
  get() { return this.state; }

  // play/pause, próxima, anterior
  async command(cmd) {
    if (!['playpause', 'next', 'prev'].includes(cmd)) return { ok: false, error: 'Comando inválido' };
    const mode = (this.getSettings().mediaSource) || 'auto';
    if (this.spotify && this.spotify.ready() && this.state.source === 'spotify' && mode !== 'windows') {
      const r = await this.spotify.command(cmd);
      if (r.ok || !r.fallback) return r;
    }
    // Linux: manda direto para o player (MPRIS) em vez de simular a tecla de mídia
    if (this.platform !== 'win32') {
      const act = { playpause: 'play-pause', next: 'next', prev: 'previous' }[cmd];
      const args = this.state.app ? ['-p', this.state.app, act] : ['--all-players', act];
      const r = await this._exec('playerctl', args, 3000);
      if (r.code === 0) return { ok: true };
    }
    return this.sendCmd(cmd);
  }
}

module.exports = { parseYoutubeSearch, MediaService, WORKER_PS1, classify, pickSession, fromLine, normStatus };
