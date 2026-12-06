#!/usr/bin/env node
'use strict';
// Inicia o Electron no Linux. Em distros com user namespaces restritos (Ubuntu 24.04 / Mint 22) o sandbox do
// Chromium falha com app não empacotado ("GPU process isn't usable"); nesse caso reabre uma vez com --no-sandbox.
const path = require('path');
const { spawn } = require('child_process');

let electron;
try { electron = require('electron'); } catch (_) { console.error('Instale as dependências: npm install'); process.exit(1); }
const appDir = path.join(__dirname, '..');
const extra = process.argv.slice(2);

function start(flags, allowFallback) {
  const began = Date.now();
  const p = spawn(electron, [appDir].concat(extra, flags), { stdio: ['inherit', 'inherit', 'pipe'], windowsHide: false });
  let seen = '';
  let relaunched = false;
  p.stderr.on('data', (d) => {
    process.stderr.write(d);
    seen = (seen + d).slice(-6000);
  });
  p.on('exit', (code, sig) => {
    if (relaunched) return;
    const early = Date.now() - began < 30000;
    const sandboxProblem = /GPU process isn't usable|SUID sandbox helper|Failed to move to new namespace|No usable sandbox/i.test(seen);
    if (allowFallback && early && code !== 0 && sandboxProblem) {
      relaunched = true;
      console.error('\n[sem sandbox] o Chromium não conseguiu usar o sandbox neste sistema; abrindo com --no-sandbox…\n');
      setTimeout(() => start(['--no-sandbox'], false), 300);
      return;
    }
    process.exit(code == null ? (sig ? 1 : 0) : code);
  });
  p.on('error', (e) => { console.error('Não consegui abrir o Electron: ' + (e && e.message || e)); process.exit(1); });
}

start([], true);
