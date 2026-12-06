'use strict';
// Ícone do programa em alta resolução. Windows: .exe/.dll/.ico (user32 via PowerShell) · Linux: .desktop + tema de ícones. Criado por Xerife Tech
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const PS = `
param([string]$Path, [int]$Size = 256)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.Drawing.Imaging; using System.IO; using System.Runtime.InteropServices;
public static class IX {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern uint PrivateExtractIcons(string f, int i, int cx, int cy, IntPtr[] h, int[] id, uint n, uint fl);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
  public static string Get(string f, int size) {
    IntPtr[] h = new IntPtr[1]; int[] id = new int[1];
    uint n = PrivateExtractIcons(f, 0, size, size, h, id, 1, 0);
    if (n == 0 || n == 0xFFFFFFFF || h[0] == IntPtr.Zero) return "";
    try {
      using (Icon ic = Icon.FromHandle(h[0]))
      using (Bitmap b = ic.ToBitmap())
      using (MemoryStream ms = new MemoryStream()) { b.Save(ms, ImageFormat.Png); return Convert.ToBase64String(ms.ToArray()); }
    } finally { DestroyIcon(h[0]); }
  }
}
"@
[Console]::Out.Write([IX]::Get($Path, $Size))
`;

function extractIconPng(filePath, dir, size) {
  if (process.platform !== 'win32') return extractIconLinux(filePath);
  return new Promise((resolve) => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const script = path.join(dir, 'icon-extract.ps1');
      fs.writeFileSync(script, '\ufeff' + PS);
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', filePath, '-Size', String(size || 256)],
        { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
          const b64 = String(stdout || '').trim();
          resolve(!err && /^[A-Za-z0-9+/=]{200,}$/.test(b64) ? 'data:image/png;base64,' + b64 : '');
        });
    } catch (_) { resolve(''); }
  });
}

// ---------- Linux: lê o .desktop e procura o ícone no tema ----------
const ICON_ROOTS = [
  '/usr/share/icons/hicolor', '/usr/share/icons/Mint-Y', '/usr/share/icons/Adwaita', '/usr/share/icons/gnome',
  '/usr/share/pixmaps', '/usr/local/share/icons', '/usr/share/icons'
];

function readDesktop(filePath) {
  const out = { name: '', icon: '', exec: '' };
  try {
    const txt = fs.readFileSync(filePath, 'utf8');
    const get = (k) => (txt.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1] || '';
    out.name = get('Name'); out.icon = get('Icon'); out.exec = get('Exec');
  } catch (_) { /* */ }
  return out;
}

// acha o .desktop de um programa (pelo caminho executado dentro do Exec)
function desktopForApp(filePath) {
  const base = path.basename(filePath).toLowerCase();
  const dirs = [path.join(os.homedir(), '.local/share/applications'), '/usr/local/share/applications', '/usr/share/applications', '/var/lib/flatpak/exports/share/applications'];
  for (const dir of dirs) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop')); } catch (_) { continue; }
    for (const f of files) {
      const full = path.join(dir, f);
      const d = readDesktop(full);
      if (d.exec && d.exec.toLowerCase().includes(base)) return full;
    }
  }
  return '';
}

const iconCache = new Map();

function scoreIcon(p) {
  if (/scalable/i.test(p)) return 6;
  if (/256x256|@2x/i.test(p)) return 5;
  if (/128x128/.test(p)) return 4;
  if (/96x96|64x64/.test(p)) return 3;
  if (/48x48/.test(p)) return 2;
  return 1;
}

function findIconFile(name) {
  return new Promise((resolve) => {
    if (!name) return resolve('');
    if (name.startsWith('/')) return resolve(fs.existsSync(name) ? name : '');
    const roots = ICON_ROOTS.filter((r) => { try { return fs.existsSync(r); } catch (_) { return false; } });
    if (!roots.length) return resolve('');
    const args = roots.concat(['-type', 'f', '(', '-name', name + '.png', '-o', '-name', name + '.svg', ')', '-print']);
    try {
      execFile('find', args, { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        const list = String(stdout || '').split(/\r?\n/).filter(Boolean);
        if (!list.length) return resolve('');
        list.sort((a, b) => scoreIcon(b) - scoreIcon(a));
        resolve(list[0]);
      });
    } catch (_) { resolve(''); }
  });
}

async function extractIconLinux(filePath) {
  try {
    let icon = '';
    if (/\.desktop$/i.test(filePath)) icon = readDesktop(filePath).icon;
    else {
      const desk = desktopForApp(filePath);
      if (desk) icon = readDesktop(desk).icon;
    }
    if (!icon && /\.(png|svg|jpg|jpeg)$/i.test(filePath)) icon = filePath;
    if (!icon) return '';
    if (iconCache.has(icon)) return iconCache.get(icon);
    const file = await findIconFile(icon);
    if (!file) return '';
    const buf = fs.readFileSync(file);
    if (!buf.length || buf.length > 512 * 1024) return '';
    const mime = /\.svg$/i.test(file) ? 'image/svg+xml' : /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png';
    const data = 'data:' + mime + ';base64,' + buf.toString('base64');
    if (iconCache.size > 64) iconCache.clear();
    iconCache.set(icon, data);
    return data;
  } catch (_) { return ''; }
}

module.exports = { extractIconPng, extractIconLinux, readDesktop, desktopForApp, findIconFile };
