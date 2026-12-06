/* Xerife Deck - compatibilidade com WebView antigo (tablets Android 7/8). Criado por Xerife Tech
   O CSS usa unidades de container (cqw/cqh/@container, Chrome 105+) e color-mix() (Chrome 111+).
   Em navegador novo este arquivo não faz nada. Em WebView antigo:
   1) color-mix() vira uma variável (--cm-N) calculada aqui em JS, por elemento;
   2) o polyfill de container queries (cq-polyfill.js, MIT/Google) é carregado depois. */
(function () {
  'use strict';
  var okCq = false, okMix = false;
  try { okCq = CSS.supports('width', '1cqw'); okMix = CSS.supports('color', 'color-mix(in srgb, red, blue)'); } catch (_) { /* */ }
  if (okCq && okMix) return;

  var specs = [];   // { n, a, b, pa, pb, sel }  a/b = {v:'--c'} ou {c:'#fff'}
  var cache = {};

  // ---- leitura de cor (qualquer sintaxe que o navegador entenda) ----
  var probe = document.createElement('i');
  function toRgba(str) {
    if (cache[str]) return cache[str];
    probe.style.color = ''; probe.style.color = str;
    var m = probe.style.color && /rgba?\(([^)]+)\)/.exec(probe.style.color);
    var r = null;
    if (m) { var p = m[1].split(/[ ,\/]+/).map(parseFloat); r = [p[0], p[1], p[2], p.length > 3 && !isNaN(p[3]) ? p[3] : 1]; }
    else if (/^transparent$/i.test(str.trim())) r = [0, 0, 0, 0];
    return (cache[str] = r);
  }
  function mix(A, B, pa, pb) {
    var sum = pa + pb; if (sum <= 0) return null;
    var k = sum > 100 ? 1 : sum / 100, na = pa / sum, nb = pb / sum;
    var al = A[3] * na + B[3] * nb;
    if (al <= 0) return 'rgba(0,0,0,0)';
    var c = [0, 1, 2].map(function (i) { return Math.round((A[i] * A[3] * na + B[i] * B[3] * nb) / al); });
    return 'rgba(' + c.join(',') + ',' + +(al * k).toFixed(3) + ')';
  }

  // ---- reescreve color-mix(in srgb, X [p%], Y [q%]) ----
  function splitArgs(s) {
    var out = [], d = 0, cur = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '(') d++; else if (ch === ')') d--;
      if (ch === ',' && d === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur); return out;
  }
  function operand(t) {
    t = t.trim(); var pct = null;
    var m = /^(.*?)\s+([\d.]+)%$/.exec(t);
    if (m) { t = m[1].trim(); pct = parseFloat(m[2]); }
    var v = /^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/.exec(t);
    return { o: v ? { v: v[1] } : { c: t }, p: pct };
  }
  function rewriteMix(css, selector) {
    var out = '', i = 0, key = 'color-mix(';
    for (;;) {
      var j = css.indexOf(key, i);
      if (j < 0) { out += css.slice(i); break; }
      out += css.slice(i, j);
      var d = 1, k = j + key.length;
      while (k < css.length && d > 0) { if (css[k] === '(') d++; else if (css[k] === ')') d--; k++; }
      var args = splitArgs(css.slice(j + key.length, k - 1));
      var A = operand(args[1] || ''), B = operand(args[2] || '');
      var pa = A.p, pb = B.p;
      if (pa == null && pb == null) { pa = 50; pb = 50; } else if (pa == null) pa = 100 - pb; else if (pb == null) pb = 100 - pa;
      var fallback = (A.o.c || B.o.c || '#808080');
      if (A.o.c && B.o.c) {   // as duas cores são fixas: resolve agora
        var x = toRgba(A.o.c), y = toRgba(B.o.c);
        out += (x && y && mix(x, y, pa, pb)) || fallback;
      } else {
        var n = specs.length; specs.push({ n: n, a: A.o, b: B.o, pa: pa, pb: pb, sel: selector });
        out += 'var(--cm' + n + ',' + fallback + ')';
      }
      i = k;
    }
    return out;
  }
  // ---- reescreve o CSS: color-mix, unidades cq* e @container (proporção) ----
  var containerSels = {}, arTokens = {};
  function topSplit(s) {
    var out = [], d = 0, cur = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === '(' || ch === '[') d++; else if (ch === ')' || ch === ']') d--;
      if (ch === ',' && d === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur); return out;
  }
  function rewriteBody(body, head) {
    var own = /(^|;|\s)container(-type)?\s*:/.test(body);
    if (!okCq) {
      if (/container(-type)?\s*:\s*(?!normal)[a-z]/.test(body) || /(^|[;\s])container\s*:/.test(body)) {
        topSplit(head).forEach(function (h) { containerSels[h.trim()] = 1; });
      }
      var pre = own ? '--pcq' : '--cq';
      body = body.replace(/(-?[\d.]+)cq(w|h|min|max)\b/g, function (_, n, u) { return 'calc(' + n + ' * var(' + pre + u + '))'; });
    }
    if (!okMix) body = rewriteMix(body, head);
    return body;
  }
  function walk(text, prefix) {
    var res = '', i = 0;
    while (i < text.length) {
      var o = text.indexOf('{', i);
      if (o < 0) { res += text.slice(i); break; }
      var head = text.slice(i, o).replace(/\/\*[\s\S]*?\*\//g, ''), d = 1, k = o + 1;
      while (k < text.length && d > 0) { if (text[k] === '{') d++; else if (text[k] === '}') d--; k++; }
      var body = text.slice(o + 1, k - 1), hs = head.trim();
      var cq = /^@container\s+\S+\s*\(\s*aspect-ratio\s*([<>])\s*([\d.]+)\s*\)$/.exec(hs);
      if (cq && !okCq) {
        var tok = (cq[1] === '<' ? 'lt' : 'gt') + cq[2]; arTokens[tok] = { lt: cq[1] === '<', v: parseFloat(cq[2]) };
        res += walk(body, '.pgc[data-ar~="' + tok + '"] ');
      } else if (/^@(media|supports|layer)/.test(hs)) res += hs + '{' + walk(body, prefix) + '}';
      else if (hs.charAt(0) === '@') res += hs + '{' + body + '}';
      else {
        var nb = rewriteBody(body, hs);
        var nh = prefix ? topSplit(hs).map(function (x) { return prefix + x.trim(); }).join(',') : hs;
        res += nh + '{' + nb + '}';
      }
      i = k;
    }
    return res;
  }
  function rewriteCss(text) { return walk(text, ''); }

  // ---- aplica: troca <link> por <style> reescrito ----
  function loadText(url) {
    try { var x = new XMLHttpRequest(); x.open('GET', url, false); x.send(); return x.status === 200 ? x.responseText : null; } catch (_) { return null; }
  }
  Array.prototype.slice.call(document.querySelectorAll('link[rel="stylesheet"]')).forEach(function (l) {
    var t = loadText(l.href); if (t == null) return;
    var s = document.createElement('style'); s.textContent = rewriteCss(t);
    l.parentNode.replaceChild(s, l);
  });

  // ---- tamanhos de container (substitui cqw/cqh/cqmin/cqmax) ----
  var cqObs = null, cqSeen = null;
  function contentBox(el) {
    var cs = getComputedStyle(el);
    var w = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    var h = el.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    return [Math.max(w, 0), Math.max(h, 0)];
  }
  function setCq(el, pre, w, h) {
    var key = w + ',' + h; if (el['__' + pre] === key) return; el['__' + pre] = key;
    var st = el.style;
    st.setProperty(pre + 'cqw', (w / 100) + 'px'); st.setProperty(pre + 'cqh', (h / 100) + 'px');
    st.setProperty(pre + 'cqmin', (Math.min(w, h) / 100) + 'px'); st.setProperty(pre + 'cqmax', (Math.max(w, h) / 100) + 'px');
  }
  var cqSel = '';
  function refreshCq() {
    if (!cqSel) return;
    var list = document.querySelectorAll(cqSel);
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!cqSeen.has(el)) { cqSeen.add(el); cqObs.observe(el); }
      var b = contentBox(el); setCq(el, '--', b[0], b[1]);
      var pc = el.parentElement && el.parentElement.closest(cqSel), pb = pc ? contentBox(pc) : [innerWidth, innerHeight];
      setCq(el, '--p', pb[0], pb[1]);
      if (el.matches('.pgc')) {
        var r = b[1] ? b[0] / b[1] : 1, t = [];
        for (var k in arTokens) if (arTokens[k].lt ? r < arTokens[k].v : r > arTokens[k].v) t.push(k);
        var v = t.join(' '); if (el.getAttribute('data-ar') !== v) el.setAttribute('data-ar', v);
      }
    }
  }
  var cqQueued = false;
  function queueCq() { if (!cqQueued) { cqQueued = true; requestAnimationFrame(function () { cqQueued = false; refreshCq(); }); } }
  function startCq() {
    if (okCq) return;
    cqSel = Object.keys(containerSels).join(',');
    cqSeen = new WeakSet();
    cqObs = new ResizeObserver(queueCq);
    window.addEventListener('resize', queueCq);
    new MutationObserver(function () { refreshCq(); }).observe(document.documentElement, { subtree: true, childList: true });
    refreshCq();
  }

  // ---- calcula as variáveis --cmN em cada elemento ----
  var MAXN = 0, queued = false, obs = null;
  function targetsOf(sel) {
    // tira pseudo-elementos/estados: o valor é herdado pelo ::before/::after e pelos filhos
    var parts = sel.split(','), els = [];
    parts.forEach(function (p) {
      var q = p.replace(/::?(before|after|first-line|first-letter|hover|active|focus)\b/g, '').trim();
      if (!q) return;
      try { els = els.concat(Array.prototype.slice.call(document.querySelectorAll(q))); } catch (_) { /* */ }
    });
    return els;
  }
  function update() {
    queued = false;
    if (obs) obs.disconnect();
    specs.forEach(function (sp) {
      targetsOf(sp.sel).forEach(function (el) {
        var cs = getComputedStyle(el);
        var A = sp.a.v ? toRgba(cs.getPropertyValue(sp.a.v).trim()) : toRgba(sp.a.c);
        var B = sp.b.v ? toRgba(cs.getPropertyValue(sp.b.v).trim()) : toRgba(sp.b.c);
        if (!A || !B) return;
        var val = mix(A, B, sp.pa, sp.pb);
        if (val && el.style.getPropertyValue('--cm' + sp.n) !== val) el.style.setProperty('--cm' + sp.n, val);
      });
    });
    watch();
  }
  function queue() { if (!queued) { queued = true; requestAnimationFrame(update); } }
  function watch() { if (obs) obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'data-style'] }); }
  function startMix() {
    if (!specs.length) return;
    obs = new MutationObserver(queue); queue(); watch();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { startCq(); startMix(); }); else { startCq(); startMix(); }
})();
