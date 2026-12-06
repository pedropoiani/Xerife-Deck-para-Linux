'use strict';
// O que muda de um sistema para outro: enviar teclas, comandos do sistema e como rodar um comando do usuário. Criado por Xerife Tech
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// ---------- Windows: worker PowerShell persistente (baixa latência nas teclas) ----------
const WORKER_PS1 = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class XK { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }
"@
function Press([int[]]$codes) {
  foreach ($c in $codes) { $f = 0; if ($c -ge 256) { $f = 1 }; [XK]::keybd_event([byte]($c -band 255), 0, $f, [UIntPtr]::Zero) }
  [array]::Reverse($codes)
  foreach ($c in $codes) { $f = 2; if ($c -ge 256) { $f = 3 }; [XK]::keybd_event([byte]($c -band 255), 0, $f, [UIntPtr]::Zero) }
}
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $p = $line.Split(' ')
  if ($p[0] -eq 'K') { Press ($p[1].Split(',') | ForEach-Object { [int]$_ }) }
  elseif ($p[0] -eq 'Q') { break }
}
`;

class KeyWorker {
  constructor({ dir, spawnFn }) { this.dir = dir; this.spawnFn = spawnFn || spawn; this.proc = null; }
  _ensure() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return this.proc;
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, 'key-worker.ps1');
    fs.writeFileSync(file, '\ufeff' + WORKER_PS1);
    this.proc = this.spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    this.proc.on('error', () => { this.proc = null; });
    this.proc.on('exit', () => { this.proc = null; });
    if (this.proc.stdin) this.proc.stdin.on('error', () => { /* worker morreu */ });
    return this.proc;
  }
  press(codes) {
    const p = this._ensure();
    p.stdin.write('K ' + codes.join(',') + '\n');
  }
  stop() { try { if (this.proc && this.proc.stdin) this.proc.stdin.write('Q\n'); } catch (_) { /* */ } try { this.proc && this.proc.kill(); } catch (_) { /* */ } this.proc = null; }
}

// ---------- Linux (X11): xdotool ----------
// Códigos de tecla do Windows -> nomes de tecla do X11 (keysym). A tabela de códigos é a mesma nos dois sistemas.
const XKEYSYM = {
  8: 'BackSpace', 9: 'Tab', 13: 'Return', 16: 'Shift_L', 17: 'Control_L', 18: 'Alt_L', 19: 'Pause', 20: 'Caps_Lock',
  27: 'Escape', 32: 'space', 33: 'Prior', 34: 'Next', 35: 'End', 36: 'Home', 37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down',
  44: 'Print', 45: 'Insert', 46: 'Delete', 91: 'Super_L',
  186: 'semicolon', 187: 'equal', 188: 'comma', 189: 'minus', 190: 'period', 191: 'slash', 192: 'grave',
  219: 'bracketleft', 220: 'backslash', 221: 'bracketright', 222: 'apostrophe',
  173: 'XF86AudioMute', 174: 'XF86AudioLowerVolume', 175: 'XF86AudioRaiseVolume',
  176: 'XF86AudioNext', 177: 'XF86AudioPrev', 178: 'XF86AudioStop', 179: 'XF86AudioPlay'
};

function vkToKeysym(code) {
  const v = Number(code) & 255;
  if (XKEYSYM[v]) return XKEYSYM[v];
  if (v >= 65 && v <= 90) return String.fromCharCode(v + 32);        // A-Z -> a-z
  if (v >= 48 && v <= 57) return String.fromCharCode(v);             // 0-9
  if (v >= 112 && v <= 135) return 'F' + (v - 111);                  // F1-F24
  return '';
}

class LinuxKeys {
  constructor({ spawnFn }) {
    this.spawnFn = spawnFn || spawn; this.error = ''; this.ok = false;
    // confere uma vez se o xdotool existe (aviso claro em vez de "nada acontece")
    try {
      const p = this.spawnFn('xdotool', ['version'], { stdio: 'ignore' });
      if (p && p.on) {
        p.on('error', () => { this.error = 'Instale o xdotool (sudo apt install xdotool) para usar teclas e atalhos'; });
        p.on('exit', (code) => { if (code === 0) this.ok = true; });
      }
    } catch (_) { this.error = 'xdotool indisponível: não consegui enviar teclas'; }
  }
  press(codes) {
    const combo = (codes || []).map(vkToKeysym).filter(Boolean).join('+');
    if (!combo) return false;
    let p;
    try { p = this.spawnFn('xdotool', ['key', '--clearmodifiers', combo], { stdio: 'ignore' }); }
    catch (e) { this.error = 'xdotool indisponível: ' + (e && e.message || e); return false; }
    if (p && p.on) p.on('error', () => { this.error = 'Instale o xdotool (sudo apt install xdotool) para usar teclas e atalhos'; });
    return true;
  }
  stop() { /* cada tecla é um processo curto */ }
}

// ---------- comandos do sistema ----------
// shape: { exe, args } abre um programa · { keys } atalho de teclado · { hook } recurso do próprio app
const SYSTEM_WIN32 = {
  lock: { exe: 'rundll32.exe', args: ['user32.dll,LockWorkStation'] },
  sleep: { exe: 'rundll32.exe', args: ['powrprof.dll,SetSuspendState', '0,1,0'] },
  taskmgr: { exe: 'cmd.exe', args: ['/c', 'start', '', 'taskmgr.exe'] },
  explorer: { exe: 'cmd.exe', args: ['/c', 'start', '', 'explorer.exe'] },
  calc: { exe: 'cmd.exe', args: ['/c', 'start', '', 'calc.exe'] },
  notepad: { exe: 'cmd.exe', args: ['/c', 'start', '', 'notepad.exe'] },
  settings: { exe: 'cmd.exe', args: ['/c', 'start', '', 'ms-settings:'] },
  terminal: { exe: 'cmd.exe', args: ['/c', 'start', '', 'wt.exe'] },
  shutdown: { exe: 'shutdown.exe', args: ['/s', '/t', '10'] },
  restart: { exe: 'shutdown.exe', args: ['/r', '/t', '10'] },
  logoff: { exe: 'shutdown.exe', args: ['/l'] },
  cancelshutdown: { exe: 'shutdown.exe', args: ['/a'] },
  screenshot: { keys: 'win+shift+s' },
  desktop: { keys: 'win+d' },
  runbox: { keys: 'win+r' },
  taskview: { keys: 'win+tab' },
  emoji: { keys: 'win+.' },
  clipboardhist: { keys: 'win+v' },
  deckoff: { hook: 'deckOff' },
  discordmute: { hook: 'discordMute', sync: true }, discorddeafen: { hook: 'discordDeafen', sync: true }, mediatoggle: { hook: 'mediaToggle', sync: true }
};

// No Linux os mesmos botões usam os programas e atalhos do Cinnamon/X11 (Linux Mint).
const SYSTEM_LINUX = {
  lock: { exe: 'loginctl', args: ['lock-session'] },
  sleep: { exe: 'systemctl', args: ['suspend'] },
  taskmgr: { exe: 'gnome-system-monitor', args: [] },
  explorer: { exe: 'nemo', args: [] },
  calc: { exe: 'gnome-calculator', args: [] },
  notepad: { exe: 'xed', args: [] },
  settings: { exe: 'cinnamon-settings', args: [] },
  terminal: { exe: 'x-terminal-emulator', args: [] },
  shutdown: { exe: 'systemctl', args: ['poweroff'] },
  restart: { exe: 'systemctl', args: ['reboot'] },
  logoff: { exe: 'cinnamon-session-quit', args: ['--logout', '--no-prompt'] },
  screenshot: { exe: 'gnome-screenshot', args: ['-i'] },
  desktop: { keys: 'super+d' },
  runbox: { keys: 'alt+f2' },
  taskview: { keys: 'ctrl+alt+up' },
  deckoff: { hook: 'deckOff' },
  discordmute: { hook: 'discordMute', sync: true }, discorddeafen: { hook: 'discordDeafen', sync: true }, mediatoggle: { hook: 'mediaToggle', sync: true }
};

const LABELS_WIN32 = {
  deckoff: 'Desligar o painel do celular',
  discordmute: 'Discord: mudo / ativar microfone', discorddeafen: 'Discord: surdo / ativar áudio', mediatoggle: 'Tocando agora: play / pausa',
  lock: 'Bloquear o PC', sleep: 'Suspender', taskmgr: 'Gerenciador de Tarefas', explorer: 'Explorador de Arquivos', calc: 'Calculadora',
  notepad: 'Bloco de Notas', settings: 'Configurações do Windows', terminal: 'Terminal', shutdown: 'Desligar (10 s)', restart: 'Reiniciar (10 s)',
  logoff: 'Sair da conta', cancelshutdown: 'Cancelar desligamento', screenshot: 'Captura de tela', desktop: 'Mostrar área de trabalho',
  runbox: 'Executar (Win+R)', taskview: 'Visão de tarefas', emoji: 'Painel de emojis', clipboardhist: 'Histórico da área de transferência'
};
const LABELS_LINUX = {
  lock: 'Bloquear o PC', sleep: 'Suspender', taskmgr: 'Monitor do Sistema', explorer: 'Arquivos', calc: 'Calculadora',
  notepad: 'Editor de texto', settings: 'Configurações do sistema', terminal: 'Terminal', shutdown: 'Desligar', restart: 'Reiniciar',
  logoff: 'Sair da conta', screenshot: 'Captura de tela', desktop: 'Mostrar área de trabalho', runbox: 'Executar (Alt+F2)', taskview: 'Visão de tarefas'
};

// Devolve a tabela de comandos e os rótulos do sistema pedido (dá para testar injetando outro sistema).
function systemTable(platform) {
  const linux = platform !== 'win32';
  return { SYSTEM: linux ? SYSTEM_LINUX : SYSTEM_WIN32, SYSTEM_LABELS: linux ? LABELS_LINUX : LABELS_WIN32 };
}

// como rodar um comando digitado pelo usuário
function shellFor(platform, command) {
  return platform !== 'win32' ? { exe: 'sh', args: ['-c', command] } : { exe: 'cmd.exe', args: ['/c', command] };
}

function createKeySender({ platform, dir, spawnFn }) {
  return platform !== 'win32' ? new LinuxKeys({ spawnFn }) : new KeyWorker({ dir, spawnFn });
}

// Abrir um atalho .desktop do Linux: lê o Exec e roda o programa de verdade (xdg-open só mostraria o arquivo)
function desktopExec(filePath) {
  try {
    const txt = fs.readFileSync(filePath, 'utf8');
    const line = (txt.match(/^Exec=(.*)$/m) || [])[1] || '';
    return line.replace(/%[fFuUdDnNickvm]/g, ' ').trim();
  } catch (_) { return ''; }
}

module.exports = { WORKER_PS1, KeyWorker, LinuxKeys, vkToKeysym, XKEYSYM, createKeySender, systemTable, shellFor, desktopExec, SYSTEM_WIN32, SYSTEM_LINUX };
