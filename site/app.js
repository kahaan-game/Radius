/* Radius: the daily near-places game. Plain JavaScript, no build step.
   Routes (plain hashes, so they survive any host):
            #                       home
            #play-india             today's sheet
            #play-india-2026-12-20  a past sheet (practice)
            #practice-india         list of past sheets                      */
(function () {
  'use strict';

  var C = window.RadiusConfig || {};
  var TX = window.RadiusText;
  var G = window.RadiusGeo;
  var MODES = ['india', 'world'];
  var DATA = 'data/';
  var DAY_MS = 86400000, IST_MS = 19800000;
  var app = document.getElementById('app');

  /* ------------------------------------------------------------ storage */
  var KEY = 'radius:v1';
  var store = (function () {
    try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.v === 1) return s; } catch (e) { /* ignore */ }
    return { v: 1, plays: {}, best: {} };
  })();
  if (!store.device) store.device = randomId();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { /* private mode */ } }
  save();

  function randomId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var a = new Uint8Array(16); (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach(function (_, i) { a[i] = Math.random() * 256; });
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  /* ------------------------------------------------------------ language and theme */
  var params = new URLSearchParams(location.search);
  var lang = params.get('lang') || store.lang || ((navigator.language || '').toLowerCase().indexOf('hi') === 0 ? 'hi' : 'en');
  if (lang !== 'hi') lang = 'en';
  var theme = params.get('theme') || C.theme || 'survey';
  if (theme !== 'chart') theme = 'survey';
  var FONTS = {
    survey: 'https://fonts.googleapis.com/css2?family=Spectral:ital,wght@0,400;0,600;1,400&family=Tiro+Devanagari+Hindi&family=Mukta:wght@400;500;600&display=swap',
    chart: 'https://fonts.googleapis.com/css2?family=Rozha+One&family=IBM+Plex+Sans+Devanagari:wght@400;500;600&family=Tiro+Devanagari+Hindi&display=swap'
  };
  function applyTheme() {
    document.documentElement.setAttribute('data-style', theme);
    document.documentElement.lang = lang;
    var link = document.getElementById('fonts');
    if (!link) { link = document.createElement('link'); link.id = 'fonts'; link.rel = 'stylesheet'; document.head.appendChild(link); }
    link.href = FONTS[theme];
    var mt = document.querySelector('meta[name=theme-color]');
    if (mt) mt.content = theme === 'chart' ? '#213a64' : '#f2e9d6';
  }
  applyTheme();
  if (C.demo) { var rb = document.createElement('div'); rb.className = 'ribbon'; rb.textContent = TX[lang].demo; document.body.appendChild(rb); }

  function t(k, vars) {
    var s = (TX[lang] && TX[lang][k]) || TX.en[k] || k;
    if (vars) for (var v in vars) s = s.split('{' + v + '}').join(vars[v]);
    return s;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(n) { return lang === 'hi' ? n.toLocaleString('hi-IN') : String(n); }

  /* ------------------------------------------------------------ dates (one sheet per IST day) */
  var meta = null;
  function epochDays() { var p = meta.epoch.split('-'); return Date.UTC(+p[0], p[1] - 1, +p[2]) / DAY_MS; }
  function todayIndex() { return Math.max(0, Math.floor((Date.now() + IST_MS) / DAY_MS) - epochDays()); }
  function dateOf(i) { return new Date((epochDays() + i) * DAY_MS).toISOString().slice(0, 10); }
  function indexOf(iso) { var p = iso.split('-'); return Date.UTC(+p[0], p[1] - 1, +p[2]) / DAY_MS - epochDays(); }
  function fmtDate(iso) {
    var p = iso.split('-');
    return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
      .format(new Date(Date.UTC(+p[0], p[1] - 1, +p[2])));
  }

  /* ------------------------------------------------------------ data */
  var cache = {};
  function getJSON(path) {
    if (!cache[path]) {
      cache[path] = fetch(DATA + path).then(function (r) {
        if (!r.ok) throw new Error(path + ' ' + r.status);
        return r.json();
      });
      cache[path].catch(function () { delete cache[path]; });
    }
    return cache[path];
  }
  function boot() { return Promise.all([getJSON('meta.json'), getJSON('regions.json')]).then(function (a) { meta = a[0]; return a; }); }
  function targetFor(mode, idx) {
    return getJSON('schedule-' + mode + '.json').then(function (s) { return getJSON('t/' + s[idx % s.length] + '.json'); });
  }

  function regionName(a1, cc, mode) {
    var R = cache.__regions || {};
    var st = R.a && R.a[a1], co = R.c && R.c[cc];
    var pick = function (x) { return x ? (lang === 'hi' && x[1] ? x[1] : x[0]) : ''; };
    var s = pick(st), c = pick(co);
    if (mode === 'india' && cc === 'IN') return s || c;
    return s && c ? s + ', ' + c : (s || c);
  }
  function placeName(p) { return lang === 'hi' && p.hi ? p.hi : p.name; }
  function otherName(p) { return lang === 'hi' ? (p.hi ? p.name : '') : (p.hi || ''); }

  /* ------------------------------------------------------------ autocomplete index */
  var manifestP = null;
  function shardKey(manifest, q) {
    for (var L = Math.min(q.length, 10); L >= 2; L--) { if (manifest[q.slice(0, L)]) return q.slice(0, L); }
    return null;
  }
  function search(raw) {
    var q = G.normName(raw);
    if (q.length < 2) return Promise.resolve({ q: q, items: [] });
    manifestP = manifestP || getJSON('names/manifest.json');
    return manifestP.then(function (m) {
      var k = shardKey(m, q);
      if (!k) return { q: q, items: [] };
      return getJSON('names/' + m[k]).then(function (sh) {
        var hits = [];
        for (var i = 0; i < sh.e.length; i++) {
          var e = sh.e[i];
          if (e[0].lastIndexOf(q, 0) === 0) hits.push(e);
        }
        hits.sort(function (a, b) {
          var ea = a[0] === q ? 0 : 1, eb = b[0] === q ? 0 : 1;
          if (ea !== eb) return ea - eb;
          return sh.p[b[2]][6] - sh.p[a[2]][6] || a[0].length - b[0].length;
        });
        var seen = {}, items = [];
        for (var j = 0; j < hits.length && items.length < 7; j++) {
          var p = sh.p[hits[j][2]];
          if (seen[p[0]]) continue;
          seen[p[0]] = 1;
          items.push({ id: p[0], name: p[1], hi: p[2], a1: p[3], cc: p[3].split('.')[0], lat: p[4], lon: p[5], via: hits[j][1] });
        }
        return { q: q, items: items };
      });
    });
  }

  /* ------------------------------------------------------------ scoring */
  function scorePicks(pack, picks) {
    var total = 0;
    var rows = picks.map(function (p) {
      var d = G.dist(pack.lat, pack.lon, p.lat, p.lon);
      var pts = G.points(d, pack.cutoff);
      total += pts;
      return { p: p, d: d, pts: pts };
    });
    return { rows: rows, total: total };
  }
  function fmtKm(d) { return d < 10 ? (Math.round(d * 10) / 10).toFixed(1) : String(Math.round(d)); }
  function band(pct) {
    if (pct == null) return null;
    for (var i = 0; i < TX.bands.length; i++) if (pct >= TX.bands[i].min) return TX.bands[i];
    return TX.bands[TX.bands.length - 1];
  }
  function dots(rows) {
    var s = '';
    for (var i = 0; i < 5; i++) {
      var r = rows[i];
      s += !r || r.pts === 0 ? '○' : r.pts >= 60 ? '●' : '◐';
    }
    return s;
  }

  /* ------------------------------------------------------------ score server */
  function api(path, body) {
    if (!C.apiBase) return Promise.reject(new Error('no api'));
    return fetch(C.apiBase + path, body ? {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    } : undefined).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
  }
  function submitScore(mode, iso, score) {
    return api('/api/submit', { mode: mode, day: iso, score: score, device: store.device });
  }
  function rankScore(mode, iso, score) {
    return api('/api/rank?mode=' + mode + '&day=' + iso + '&score=' + score);
  }

  /* ------------------------------------------------------------ streaks */
  function playKey(mode, iso) { return mode + ':' + iso; }
  function streak(mode) {
    var ti = todayIndex(), i = ti, n = 0;
    var rec = function (j) { var r = store.plays[playKey(mode, dateOf(j))]; return r && r.done && !r.practice; };
    if (!rec(i)) i--;
    while (i >= 0 && rec(i)) { n++; i--; }
    var best = Math.max(store.best[mode] || 0, n);
    if (best !== store.best[mode]) { store.best[mode] = best; save(); }
    return { now: n, best: best };
  }
  function daysText(n) { return n === 1 ? t('day') : t('days', { n: num(n) }); }

  /* ------------------------------------------------------------ map */
  var S = 360, HALF = 180, EDGE = 174;
  function pathAttr(d, cls, extra) { return d ? '<path class="' + cls + '" d="' + d + '"' + (extra || '') + '/>' : ''; }
  function drawMap(pack, picks, o) {
    var m = pack.map || { h: pack.cutoff * 1.18 };
    var h = m.h, sc = HALF / h;
    var NS = ' vector-effect="non-scaling-stroke"';
    var out = [];
    var label = o.results ? (lang === 'hi' ? 'मानचित्र: आपकी चुनी जगहें और सबसे पास की छूटी जगहें, ' : 'Chart: your picks and the closest places you missed, with contour rings to the ') + t('cutoff', { km: fmtKm(pack.cutoff) })
      : (lang === 'hi' ? 'मानचित्र: लक्ष्य और आपकी चुनी जगहें' : 'Chart: the target and your picks');
    out.push('<svg class="map' + (o.reveal ? ' reveal' : '') + '" role="img" aria-label="' + esc(label) + '" viewBox="0 0 ' + S + ' ' + S + '" width="' + S + '" height="' + S + '">');
    out.push('<rect width="' + S + '" height="' + S + '" fill="var(--water)"/>');
    out.push('<g transform="translate(' + HALF + ' ' + HALF + ') scale(' + sc.toFixed(5) + ')">');
    if (m.landEdge) {
      out.push(pathAttr(m.landEdge, 'ripple', NS + ' stroke-width="10" opacity=".10"'));
      out.push(pathAttr(m.landEdge, 'ripple', NS + ' stroke-width="5" opacity=".18"'));
      out.push(pathAttr(m.landEdge, 'ripple', NS + ' stroke-width="2.2" opacity=".28"'));
    }
    if (m.land) out.push(pathAttr(m.land, 'land', ' fill-rule="evenodd"'));
    else if (!m.landEdge) out.push('<rect class="land" x="' + -h + '" y="' + -h + '" width="' + 2 * h + '" height="' + 2 * h + '"/>');
    out.push(pathAttr(m.lakes, 'lake', ' fill-rule="evenodd"'));
    out.push(pathAttr(m.states, 'state', NS));
    out.push(pathAttr(m.rivers, 'river', NS));
    out.push(pathAttr(m.borders, 'border', NS));
    out.push('</g>');
    if (m.landEdge || m.lakesEdge) {
      out.push('<g filter="url(#rough)"><g transform="translate(' + HALF + ' ' + HALF + ') scale(' + sc.toFixed(5) + ')">');
      out.push(pathAttr(m.landEdge, 'coast', NS));
      out.push(pathAttr(m.lakesEdge, 'coast', NS + ' stroke-width=".8"'));
      out.push('</g></g>');
    }
    // grid
    out.push('<path class="grid" d="M0 90H360M0 180H360M0 270H360M90 0V360M180 0V360M270 0V360"/>');

    var boxes = [[HALF - 10, HALF - 12, HALF + 10, HALF + 8]];
    var labels = [];
    // Put a label beside its point where it overlaps least; a missed-place
    // label that cannot find clear space is left off (the list below names it).
    function place(x, y, text, cls, optional) {
      var w = text.length * 5.9 + 4;
      var spots = [
        [7, 4, 'start'], [-7, 4, 'end'], [0, -8, 'middle'], [0, 16, 'middle'],
        [6, -6, 'start'], [6, 14, 'start'], [-6, -6, 'end'], [-6, 14, 'end'],
        [9, -14, 'start'], [9, 22, 'start'], [-9, -14, 'end'], [-9, 22, 'end']
      ];
      var best = null, bestCost = Infinity;
      spots.forEach(function (sp) {
        var tx = x + sp[0], ty = y + sp[1];
        var x0 = sp[2] === 'start' ? tx - 1 : sp[2] === 'end' ? tx - w + 1 : tx - w / 2;
        var bx = [x0, ty - 11, x0 + w, ty + 1];
        var cost = 0;
        if (bx[0] < 2 || bx[2] > S - 2 || bx[1] < 2 || bx[3] > S - 2) cost += 1e6;
        boxes.forEach(function (b) {
          var ox = Math.min(bx[2], b[2]) - Math.max(bx[0], b[0]), oy = Math.min(bx[3], b[3]) - Math.max(bx[1], b[1]);
          if (ox > 0 && oy > 0) cost += ox * oy;
        });
        if (cost < bestCost) { bestCost = cost; best = [tx, ty, sp[2], bx]; }
      });
      if (optional && bestCost > 0) return;
      boxes.push(best[3]);
      labels.push('<text class="lbl ' + (cls || '') + '" x="' + best[0].toFixed(1) + '" y="' + best[1].toFixed(1) + '" text-anchor="' + best[2] + '">' + esc(text) + '</text>');
    }
    function px(lat, lon) {
      var p = G.project(pack.lat, pack.lon, lat, lon);
      var x = p[0] * sc, y = -p[1] * sc, off = false;
      var mx = Math.max(Math.abs(x), Math.abs(y));
      if (mx > EDGE) { x *= EDGE / mx; y *= EDGE / mx; off = true; }
      return [HALF + x, HALF + y, off];
    }

    if (o.results) {
      var cr = pack.cutoff * sc;
      out.push('<g class="ink">');
      for (var k = 1; k <= 4; k++) out.push('<circle class="ring' + (k === 4 ? ' cut' : '') + '" cx="180" cy="180" r="' + (cr * k / 4).toFixed(1) + '"/>');
      for (k = 1; k <= 4; k++) {
        var lbl = fmtKm(pack.cutoff * k / 4) + (k === 4 ? ' ' + t('km') : '');
        out.push('<text class="ringlabel" x="183" y="' + (HALF - cr * k / 4 + 10).toFixed(1) + '">' + esc(lbl) + '</text>');
      }
      out.push('</g>');
    }

    var missLabels = null;
    var pins = picks.map(function (r) { var q = px(r.p.lat, r.p.lon); return { r: r, x: q[0], y: q[1], off: q[2] }; });
    if (o.results) {
      out.push('<g class="ink late">');
      pins.forEach(function (q) { out.push('<path class="line" d="M180 180L' + q.x.toFixed(1) + ' ' + q.y.toFixed(1) + '"/>'); });
      out.push('</g>');
      var picked = {};
      picks.forEach(function (r) { picked[r.p.id] = 1; });
      var missed = pack.near.filter(function (n) { return !picked[n[0]]; }).slice(0, 5);
      missed.forEach(function (n) {
        var q = px(n[4], n[5]);
        out.push('<circle class="miss" cx="' + q[0].toFixed(1) + '" cy="' + q[1].toFixed(1) + '" r="3.5"/>');
        boxes.push([q[0] - 4, q[1] - 4, q[0] + 4, q[1] + 4]);
      });
      missLabels = missed.map(function (n) { var q = px(n[4], n[5]); return [q[0], q[1], placeName({ name: n[1], hi: n[2] }) + ' ' + fmtKm(n[6])]; });
    }
    pins.forEach(function (q) {
      var zero = o.results && q.r.pts === 0;
      out.push('<circle class="pick' + (zero ? ' zero' : '') + '" cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="4.2"/>');
      boxes.push([q.x - 5, q.y - 5, q.x + 5, q.y + 5]);
    });
    pins.forEach(function (q) {
      var txt = placeName(q.r.p) + (o.results ? ' ' + fmtKm(q.r.d) : '') + (q.off ? ' →' : '');
      place(q.x, q.y, txt);
    });
    if (missLabels) missLabels.forEach(function (m) { place(m[0], m[1], m[2], 'miss-l', true); });
    out.push(labels.join(''));
    // target: a triangulation point
    out.push('<path class="trig" d="M180 171L188 185L172 185Z"/><circle class="trigdot" cx="180" cy="180.6" r="1.8"/>');
    // north and scale
    out.push('<g class="north"><path d="M342 30V12M342 12l-4 7h8z" stroke="var(--ink)" fill="var(--ink)" stroke-width="1"/><text x="342" y="44" text-anchor="middle">N</text></g>');
    var nice = niceKm(h / 2.2);
    var bar = nice * sc;
    out.push('<g class="scale"><rect x="12" y="340" width="' + bar.toFixed(1) + '" height="4" fill="var(--paper)" stroke="var(--text)" stroke-width=".8"/>' +
      '<rect x="12" y="340" width="' + (bar / 2).toFixed(1) + '" height="4" fill="var(--text)"/>' +
      '<text x="12" y="336">0</text><text x="' + (12 + bar).toFixed(1) + '" y="336" text-anchor="middle">' + esc(fmtKm(nice) + ' ' + t('km')) + '</text></g>');
    out.push('</svg>');
    return out.join('');
  }
  function niceKm(x) {
    var p = Math.pow(10, Math.floor(Math.log10(x))), f = x / p;
    return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
  }

  /* ------------------------------------------------------------ score widgets */
  function ruler(score) {
    var x = 15 + 300 * score / 500, blocks = '';
    for (var i = 0; i < 10; i++) blocks += '<rect x="' + (15 + i * 30) + '" y="' + (i % 2 ? 20 : 16) + '" width="30" height="4"/>';
    var ticks = '';
    for (i = 0; i <= 5; i++) ticks += '<text x="' + (15 + i * 60) + '" y="38">' + num(i * 100) + '</text>';
    return '<svg role="img" aria-label="' + esc(t('score') + ' ' + score + ' / 500') + '" viewBox="0 0 330 46" width="330" height="46" style="width:100%;height:auto">' +
      '<g class="ink"><path d="M' + (x - 6) + ' 4L' + (x + 6) + ' 4L' + x + ' 14Z" fill="var(--brick)"/></g>' +
      '<rect x="15" y="16" width="300" height="8" fill="var(--paper)" stroke="var(--text)"/>' +
      '<g fill="var(--text)">' + blocks + '</g>' +
      '<g font-family="var(--sans)" font-size="10" fill="var(--muted-2)" text-anchor="middle">' + ticks + '</g></svg>';
  }
  function dial(score) {
    var cx = 165, cy = 150, r = 130, ticks = '';
    for (var v = 0; v <= 500; v += 25) {
      var a = Math.PI * (1 - v / 500), long = v % 100 === 0, r2 = r - (long ? 14 : 7);
      ticks += '<line x1="' + (cx + r * Math.cos(a)).toFixed(1) + '" y1="' + (cy - r * Math.sin(a)).toFixed(1) + '" x2="' + (cx + r2 * Math.cos(a)).toFixed(1) + '" y2="' + (cy - r2 * Math.sin(a)).toFixed(1) + '" stroke="var(--ink)" stroke-width="' + (long ? 1.6 : .8) + '"/>';
      if (long) ticks += '<text x="' + (cx + (r - 28) * Math.cos(a)).toFixed(1) + '" y="' + (cy - (r - 28) * Math.sin(a) + 4).toFixed(1) + '" text-anchor="middle">' + num(v) + '</text>';
    }
    return '<svg role="img" aria-label="' + esc(t('score') + ' ' + score + ' / 500') + '" viewBox="0 0 330 168" width="330" height="168" style="width:100%;height:auto">' +
      '<path d="M' + (cx - r) + ' ' + cy + 'A' + r + ' ' + r + ' 0 0 1 ' + (cx + r) + ' ' + cy + 'Z" fill="var(--paper-2)" stroke="var(--ink)" stroke-width="1.6"/>' +
      '<path d="M' + (cx - r + 18) + ' ' + cy + 'A' + (r - 18) + ' ' + (r - 18) + ' 0 0 1 ' + (cx + r - 18) + ' ' + cy + '" fill="none" stroke="var(--ink)" stroke-width=".6"/>' +
      '<g font-family="var(--sans)" font-size="10" fill="var(--muted-2)">' + ticks + '</g>' +
      '<g class="needle" data-angle="' + (180 * score / 500 - 90) + '" style="transform-origin:' + cx + 'px ' + cy + 'px;transform:rotate(-90deg)">' +
      '<path d="M' + cx + ' ' + (cy - r + 6) + 'L' + (cx + 4) + ' ' + cy + 'L' + (cx - 4) + ' ' + cy + 'Z" fill="var(--brick)"/></g>' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="6" fill="var(--ink)"/></svg>';
  }

  /* ------------------------------------------------------------ share card */
  function fontsReady() { return document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve(); }
  function shareCard(info) {
    var W = 1080, c = document.createElement('canvas');
    c.width = W; c.height = W;
    var g = c.getContext('2d');
    var css = getComputedStyle(document.documentElement);
    var v = function (n) { return css.getPropertyValue(n).trim(); };
    var paper = v('--paper'), ink = v('--ink'), text = v('--text'), brick = v('--brick'), muted = v('--muted');
    var disp = theme === 'chart' ? '"Rozha One", Georgia, serif' : 'Spectral, Georgia, serif';
    var dispW = theme === 'chart' ? '400' : '600';
    var sans = theme === 'chart' ? '"IBM Plex Sans Devanagari", sans-serif' : 'Mukta, sans-serif';
    var deva = '"Tiro Devanagari Hindi", serif';
    g.fillStyle = paper; g.fillRect(0, 0, W, W);
    // grain
    var rnd = mulberry(info.score * 31 + 7);
    for (var i = 0; i < 9000; i++) { g.fillStyle = 'rgba(107,84,51,' + (rnd() * 0.09).toFixed(3) + ')'; g.fillRect(rnd() * W, rnd() * W, 2, 2); }
    if (theme === 'chart') {
      // postage stamp: perforated edge
      g.fillStyle = '#c9b892'; g.fillRect(0, 0, W, W);
      g.fillStyle = paper; g.fillRect(40, 40, W - 80, W - 80);
      g.fillStyle = '#c9b892';
      for (var p = 40; p <= W - 40; p += 36) { [[p, 40], [p, W - 40], [40, p], [W - 40, p]].forEach(function (q) { g.beginPath(); g.arc(q[0], q[1], 11, 0, 7); g.fill(); }); }
      g.strokeStyle = ink; g.lineWidth = 6; g.strokeRect(90, 90, W - 180, W - 180);
      g.lineWidth = 2; g.strokeRect(108, 108, W - 216, W - 216);
      g.fillStyle = ink; g.fillRect(108, 108, W - 216, 150);
      g.fillStyle = paper; g.textAlign = 'center';
      g.font = dispW + ' 88px ' + disp; g.fillText(lang === 'hi' ? 'रेडियस' : 'RADIUS', W / 2, 210);
    } else {
      g.strokeStyle = ink; g.lineWidth = 4; g.strokeRect(60, 60, W - 120, W - 120);
      g.lineWidth = 1.5; g.strokeRect(78, 78, W - 156, W - 156);
      g.fillStyle = ink; g.textAlign = 'center';
      g.font = dispW + ' 84px ' + disp;
      g.fillText(lang === 'hi' ? 'रेडियस' : 'R A D I U S', W / 2, 200);
      g.fillRect(200, 236, W - 400, 2);
    }
    g.textAlign = 'center';
    g.fillStyle = text; g.font = '500 40px ' + sans;
    g.fillText(info.modeName + '  ·  ' + info.date + (info.practice ? '  ·  ' + t('practice') : ''), W / 2, 320);
    // legend row for the band
    var b = info.band;
    if (b) {
      var nm = lang === 'hi' ? b.hi : b.en;
      g.font = dispW + ' 62px ' + (lang === 'hi' ? deva : disp);
      var tw = g.measureText(nm).width, x0 = W / 2 - (tw + 70) / 2;
      g.fillStyle = b.color; g.fillRect(x0, 382, 44, 44);
      g.strokeStyle = text; g.lineWidth = 1.5; g.strokeRect(x0, 382, 44, 44);
      g.fillStyle = b.color; g.textAlign = 'left'; g.fillText(nm, x0 + 70, 426);
      g.textAlign = 'center';
    }
    g.fillStyle = text; g.font = dispW + ' 220px ' + disp;
    g.fillText(num(info.score), W / 2, 680);
    g.fillStyle = muted; g.font = '400 50px ' + disp; g.fillText('/ ' + num(500), W / 2, 750);
    // five dots
    var sx = W / 2 - 2 * 92;
    for (i = 0; i < 5; i++) {
      var s = info.dots.charAt(i), cx = sx + i * 92, cy = 840;
      g.lineWidth = 4; g.strokeStyle = ink;
      g.beginPath(); g.arc(cx, cy, 26, 0, Math.PI * 2); g.stroke();
      if (s === '●') { g.fillStyle = brick; g.beginPath(); g.arc(cx, cy, 24, 0, Math.PI * 2); g.fill(); }
      if (s === '◐') { g.fillStyle = brick; g.beginPath(); g.arc(cx, cy, 24, Math.PI / 2, Math.PI * 1.5); g.fill(); }
    }
    g.fillStyle = muted; g.font = '400 30px ' + sans;
    g.fillText(info.url.replace(/^https?:\/\//, '').replace(/\/$/, ''), W / 2, theme === 'chart' ? 930 : 950);
    return c;
  }
  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var x = Math.imul(a ^ a >>> 15, 1 | a); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; }; }

  /* ------------------------------------------------------------ views */
  function render(html) { app.innerHTML = html; window.scrollTo(0, 0); }
  function langBtn() { return '<button class="textbtn" id="lang" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + esc(t('lang')) + '</button>'; }
  function bindLang() {
    var b = document.getElementById('lang');
    if (b) b.onclick = function () { lang = lang === 'hi' ? 'en' : 'hi'; store.lang = lang; save(); applyTheme(); route(); };
  }
  function foot() { return '<p class="foot">' + esc(t('attribution')) + ' <a href="https://www.geonames.org/" rel="noopener">geonames.org</a></p>'; }

  function viewHome() {
    var ti = todayIndex(), iso = dateOf(ti);
    var html = '<header class="masthead"><div class="topline"><span class="eyebrow">' + esc(fmtDate(iso)) + '</span>' + langBtn() + '</div>' +
      '<div class="title"><svg class="compass" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="32" cy="32" r="19" fill="none" stroke="currentColor" stroke-width=".8"/><circle cx="32" cy="32" r="9" fill="none" stroke="currentColor" stroke-width=".8"/><path d="M32 24l6 11H26z" fill="var(--brick)"/></svg>' +
      '<h1>' + esc(t('title')) + '</h1><span class="sub" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + (lang === 'hi' ? 'Radius' : 'रेडियस') + '</span></div></header>' +
      '<p class="tagline">' + esc(t('tagline')) + '</p><nav class="modes">';
    MODES.forEach(function (mode) {
      var r = store.plays[playKey(mode, iso)], st = streak(mode);
      var status = r && r.done ? t('played', { score: num(r.score) }) : r && r.picks && r.picks.length ? t('resume') : t('play');
      html += '<a class="mode" href="#play-' + mode + '"><h2>' + esc(t(mode)) + '</h2>' +
        '<span class="go btn' + (r && r.done ? '' : ' primary') + '">' + esc(status) + '</span>' +
        '<span class="note">' + esc(t(mode + 'Note')) + '</span>' +
        '<span class="meta"><span>' + esc(t('sheet', { n: num(ti + 1) })) + '</span>' +
        (st.now || st.best ? '<span>' + esc(t('streak')) + ': ' + esc(daysText(st.now)) + (st.best > st.now ? ' (' + esc(t('best', { n: num(st.best) })) + ')' : '') + '</span>' : '') +
        '</span></a>';
    });
    html += '</nav><div class="btnrow"><a class="btn" href="#practice-india">' + esc(t('practice')) + '</a></div>' +
      '<div class="homefoot"><p class="note">' + esc(t('nextSheet')) + '</p>' + foot() + '</div>';
    render(html);
    bindLang();
    retryPending();
  }

  function viewPractice(mode) {
    var ti = todayIndex();
    var html = '<header class="masthead"><div class="topline"><a class="backlink" href="#">‹ ' + esc(t('back')) + '</a>' + langBtn() + '</div></header>' +
      '<h1 style="font-size:40px">' + esc(t('practice')) + '</h1><p class="note">' + esc(t('practiceIntro')) + '</p>' +
      '<nav class="tabs">' + MODES.map(function (m) { return '<a href="#practice-' + m + '"' + (m === mode ? ' aria-current="page"' : '') + '>' + esc(t(m)) + '</a>'; }).join('') + '</nav>';
    if (ti === 0) html += '<p>' + esc(t('practiceNone')) + '</p>';
    else {
      html += '<ul class="days">';
      for (var i = ti - 1; i >= Math.max(0, ti - 120); i--) {
        var iso = dateOf(i), r = store.plays[playKey(mode, iso)];
        html += '<li><a href="#play-' + mode + '-' + iso + '"><span><span class="dn">' + esc(t('sheet', { n: num(i + 1) })) + '</span> <span class="ds">' + esc(fmtDate(iso)) + '</span></span>' +
          '<span class="ds">' + (r && r.done ? esc(num(r.score)) + ' / ' + num(500) + (r.practice ? ' · ' + esc(t('practice')) : '') : '›') + '</span></a></li>';
      }
      html += '</ul>';
    }
    render(html);
    bindLang();
  }

  var current = null; // the sheet on screen

  function viewPlay(mode, iso, practice) {
    var idx = indexOf(iso);
    render('<p class="loading">' + esc(t('loading')) + '</p>');
    targetFor(mode, idx).then(function (pack) {
      var key = playKey(mode, iso);
      var rec = store.plays[key] || (store.plays[key] = { picks: [], done: false, practice: practice });
      current = { mode: mode, iso: iso, idx: idx, pack: pack, rec: rec, key: key, practice: practice };
      if (rec.done) viewResults(false); else drawPlay();
    }, function () {
      render('<div class="topline"><a class="backlink" href="#">‹ ' + esc(t('back')) + '</a></div><p>' + esc(t('loadFail')) + '</p>');
    });
  }

  function header() {
    var c = current, p = c.pack;
    var alt = otherName(p);
    return '<header class="masthead"><div class="topline"><a class="backlink" href="#">‹ ' + esc(t('back')) + '</a>' +
      '<span class="eyebrow">' + esc(t(c.mode)) + ' · ' + esc(t('sheet', { n: num(c.idx + 1) })) + (c.practice ? ' · ' + esc(t('practice')) : '') + '</span></div></header>' +
      '<div class="target"><h1>' + esc(placeName(p)) + '</h1>' + (alt ? '<span class="alt' + (lang === 'hi' ? ' latin' : '') + '" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + esc(alt) + '</span>' : '') + '</div>' +
      '<div class="region">' + esc(regionName(p.a1, p.cc, c.mode)) + (c.practice ? ' · ' + esc(fmtDate(c.iso)) : '') + '</div>';
  }

  function drawPlay() {
    var c = current, p = c.pack, rec = c.rec;
    var rows = rec.picks.map(function (q) { return { p: q }; });
    var slots = '';
    for (var i = 0; i < 5; i++) {
      var q = rec.picks[i];
      slots += q ? '<li><span><span class="pn">' + esc(placeName(q)) + '</span><span class="pr">' + esc(regionName(q.a1, q.cc, c.mode)) + '</span></span>' +
        '<button class="x" data-i="' + i + '" aria-label="' + esc(t('remove', { name: placeName(q) })) + '">×</button></li>'
        : '<li class="empty"><span>—</span></li>';
    }
    var n = rec.picks.length;
    render(header() +
      '<p class="lede">' + esc(t('nameUpTo', { place: placeName(p) })) + '<small>' + esc(t('anyTown')) + '</small></p>' +
      drawMap(p, rows, {}) +
      '<div class="field"><label for="q">' + esc(t('inputLabel')) + '</label>' +
      '<input id="q" type="text" inputmode="search" autocomplete="off" autocapitalize="words" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="sug" aria-autocomplete="list" aria-describedby="qmsg" placeholder="' + esc(t('inputHint')) + '"' + (n >= 5 ? ' disabled' : '') + '>' +
      '<ul class="suggest" id="sug" role="listbox" hidden></ul><span class="msg" id="qmsg" aria-live="polite">' + (n >= 5 ? esc(t('full')) : '') + '</span></div>' +
      '<ol class="picks">' + slots + '</ol>' +
      '<button class="btn primary" id="go"' + (n ? '' : ' disabled') + '>' + esc(n ? (n === 5 ? t('submit5') : t('submit', { n: num(n) })) : t('pickFirst')) + '</button>' +
      foot());
    app.querySelectorAll('.picks .x').forEach(function (b) {
      b.onclick = function () { rec.picks.splice(+b.dataset.i, 1); save(); drawPlay(); focusInput(); };
    });
    document.getElementById('go').onclick = finish;
    bindSearch();
  }
  function focusInput() { var i = document.getElementById('q'); if (i && !i.disabled) i.focus(); }

  function bindSearch() {
    var input = document.getElementById('q'), list = document.getElementById('sug'), msg = document.getElementById('qmsg');
    if (!input) return;
    var items = [], active = -1, token = 0, timer = null;
    function close() { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; }
    function reason(it) {
      if (it.id === current.pack.id) return t('isTarget');
      if (current.rec.picks.some(function (q) { return q.id === it.id; })) return t('already');
      return '';
    }
    function show() {
      if (!items.length) { close(); return; }
      list.innerHTML = items.map(function (it, i) {
        var why = reason(it), nm = placeName(it);
        var via = it.via && G.normName(it.via) !== G.normName(nm) ? ' <em>' + esc(it.via) + '</em>' : '';
        return '<li role="option" id="opt' + i + '"' + (why ? ' class="off" aria-disabled="true"' : '') + ' aria-selected="' + (i === active) + '" data-i="' + i + '">' +
          '<span class="nm">' + esc(nm) + via + '</span><span class="rg">' + esc(why || regionName(it.a1, it.cc, current.mode)) + '</span></li>';
      }).join('');
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
      if (active >= 0) input.setAttribute('aria-activedescendant', 'opt' + active);
    }
    function choose(i) {
      var it = items[i];
      if (!it || reason(it)) return;
      current.rec.picks.push({ id: it.id, name: it.name, hi: it.hi, a1: it.a1, cc: it.cc, lat: it.lat, lon: it.lon });
      save();
      drawPlay();
      focusInput();
    }
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var v = input.value, my = ++token;
      msg.textContent = '';
      timer = setTimeout(function () {
        search(v).then(function (res) {
          if (my !== token) return;
          items = res.items; active = items.length ? 0 : -1;
          if (!items.length && res.q.length >= 2) msg.textContent = t('noMatch');
          show();
        }, function () { if (my === token) msg.textContent = t('loadFail'); });
      }, 110);
    });
    input.addEventListener('keydown', function (e) {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); show(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); show(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (active >= 0) choose(active); e.preventDefault(); }
      else if (e.key === 'Escape') close();
    });
    input.addEventListener('blur', function () { setTimeout(close, 150); });
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) { var li = e.target.closest('li'); if (li) choose(+li.dataset.i); });
  }

  function finish() {
    var c = current, rec = c.rec;
    if (!rec.picks.length) return;
    var s = scorePicks(c.pack, rec.picks);
    rec.score = s.total; rec.done = true; rec.practice = c.practice;
    rec.at = Date.now();
    if (!c.practice) rec.pending = true;
    save();
    viewResults(true);
  }

  function viewResults(reveal) {
    var c = current, p = c.pack, rec = c.rec;
    var s = scorePicks(p, rec.picks);
    var b = band(rec.pct);
    var picked = {};
    rec.picks.forEach(function (q) { picked[q.id] = 1; });
    var missed = p.near.filter(function (n) { return !picked[n[0]]; }).slice(0, 5);
    var standing;
    if (rec.pct != null) standing = t(c.practice ? 'betterPast' : 'better', { p: num(Math.round(rec.pct)) });
    else standing = c.practice ? t('practiceRun') : (C.apiBase ? t('pending') : '');

    var html = header() + drawMap(p, s.rows, { results: true, reveal: reveal }) +
      '<div class="key"><span><svg aria-hidden="true" width="12" height="12"><path d="M6 1L11 10H1Z" fill="none" stroke="var(--ink)" stroke-width="1.4"/></svg>' + esc(t('keyTarget')) + '</span>' +
      '<span><svg aria-hidden="true" width="10" height="10"><circle cx="5" cy="5" r="4" fill="var(--brick)"/></svg>' + esc(t('keyPick')) + '</span>' +
      '<span><svg aria-hidden="true" width="10" height="10"><circle cx="5" cy="5" r="3.5" fill="none" stroke="var(--muted)" stroke-width="1.2"/></svg>' + esc(t('keyMissed')) + '</span></div>' +
      '<section class="section"><span class="eyebrow">' + esc(t('score')) + '</span>' +
      '<div class="big"><b>' + esc(num(s.total)) + '</b><span>' + esc(t('of500')) + '</span></div>' +
      (theme === 'chart' ? dial(s.total) : ruler(s.total)) + '</section>' +
      '<div class="band" id="band">' + bandHtml(b, standing) + '</div>' +
      '<table class="tally"><thead><tr><th>' + esc(t('place')) + '</th><th class="n">' + esc(t('distance')) + '</th><th class="n">' + esc(t('pts')) + '</th></tr></thead><tbody>' +
      s.rows.map(function (r) {
        return '<tr><td>' + esc(placeName(r.p)) + '<small>' + esc(regionName(r.p.a1, r.p.cc, c.mode)) + '</small></td><td class="n">' + esc(fmtKm(r.d)) + ' ' + esc(t('km')) + '</td><td class="n p">' + esc(num(r.pts)) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="note">' + esc(t('cutoff', { km: fmtKm(p.cutoff) })) + '. ' + esc(t('cutoffNote')) + '</p>' +
      '<section class="section"><span class="eyebrow">' + esc(t('missed')) + '</span><ul class="missed">' +
      missed.map(function (n) { return '<li>' + esc(placeName({ name: n[1], hi: n[2] })) + ' <span>' + esc(fmtKm(n[6])) + ' ' + esc(t('km')) + '</span></li>'; }).join('') + '</ul></section>' +
      '<section class="section"><span class="eyebrow">' + esc(t('share')) + '</span><img class="card" id="card" alt=""><div class="btnrow">' +
      '<button class="btn primary" id="share">' + esc(t('share')) + '</button><button class="btn" id="copy">' + esc(t('copy')) + '</button><a class="btn" id="save" download="radius.png">' + esc(t('saveImg')) + '</a></div></section>' +
      '<section class="section"><span class="eyebrow">' + esc(t('bands')) + '</span><div class="bandkey" id="bandkey">' + bandKey(b) + '</div></section>' +
      '<div class="btnrow">' + (c.practice ? '' : '<a class="btn" href="#practice-' + c.mode + '">' + esc(t('practiceAgain')) + '</a>') +
      '<a class="btn" href="#">' + esc(t('back')) + '</a></div>' +
      (c.practice ? '' : '<p class="note">' + esc(t('nextSheet')) + '</p>') + foot();
    render(html);
    var needle = app.querySelector('.needle');
    if (needle) {
      var ang = needle.getAttribute('data-angle');
      var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reveal || reduce) needle.style.transform = 'rotate(' + ang + 'deg)';
      else requestAnimationFrame(function () { requestAnimationFrame(function () { needle.style.transform = 'rotate(' + ang + 'deg)'; }); });
    }
    drawCard(s);
    document.getElementById('share').onclick = function () { doShare(s); };
    document.getElementById('copy').onclick = function () { copyText(shareText(s), this); };
    fetchStanding(s);
  }
  function bandHtml(b, standing) {
    if (!b) return standing ? '<span></span><p>' + esc(standing) + '</p>' : '';
    return '<span class="sw" style="background:' + b.color + '" aria-hidden="true"></span>' +
      '<span class="bn" style="color:' + b.color + '">' + esc(lang === 'hi' ? b.hi : b.en) + ' <span class="hi" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + esc(lang === 'hi' ? b.en : b.hi) + '</span></span>' +
      '<p>' + esc(standing) + '</p>';
  }
  function bandKey(mine) {
    return TX.bands.slice().reverse().map(function (b) {
      var me = mine && mine.min === b.min;
      return '<span class="sw" style="background:' + b.color + '" aria-hidden="true"></span><span' + (me ? ' class="me"' : '') + '>' + esc(lang === 'hi' ? b.hi : b.en) + '</span><span class="r">' + esc(b.range) + '%</span>';
    }).join('');
  }

  function fetchStanding(s) {
    var c = current, rec = c.rec;
    if (!C.apiBase) return;
    var ti = todayIndex(), live = !c.practice && c.idx >= ti - 1;
    var req = live ? submitScore(c.mode, c.iso, rec.score) : rankScore(c.mode, c.iso, s.total);
    req.then(function (r) {
      if (current !== c || typeof r.percentile !== 'number') return;
      rec.pct = r.percentile; rec.pending = false; save();
      var b = band(rec.pct);
      document.getElementById('band').innerHTML = bandHtml(b, t(c.practice ? 'betterPast' : 'better', { p: num(Math.round(rec.pct)) }));
      document.getElementById('bandkey').innerHTML = bandKey(b);
      drawCard(s);
    }, function () {
      if (current !== c || rec.pct != null || c.practice) return;
      document.getElementById('band').innerHTML = '<span></span><p>' + esc(t('offline')) + '</p>';
    });
  }
  function retryPending() {
    if (!C.apiBase) return;
    var ti = todayIndex();
    MODES.forEach(function (mode) {
      [ti, ti - 1].forEach(function (i) {
        if (i < 0) return;
        var iso = dateOf(i), r = store.plays[playKey(mode, iso)];
        if (r && r.done && r.pending && !r.practice) submitScore(mode, iso, r.score).then(function (x) { r.pct = x.percentile; r.pending = false; save(); }, function () {});
      });
    });
  }

  function shareInfo(s) {
    var c = current;
    return {
      modeName: t(c.mode), date: fmtDate(c.iso), score: s.total, dots: dots(s.rows),
      band: band(c.rec.pct), practice: c.practice, url: C.shareUrl || (location.origin + location.pathname)
    };
  }
  function shareText(s) {
    var i = shareInfo(s);
    var line2 = (i.band ? (lang === 'hi' ? i.band.hi : i.band.en) + ' · ' : '') + num(i.score) + '/' + num(500) + (i.practice ? ' · ' + t('practice') : '');
    return t('title') + ' · ' + i.modeName + ' · ' + i.date + '\n' + line2 + '\n' + i.dots + '\n' + i.url;
  }
  var cardCanvas = null;
  function drawCard(s) {
    fontsReady().then(function () {
      cardCanvas = shareCard(shareInfo(s));
      var url = cardCanvas.toDataURL('image/png');
      var img = document.getElementById('card'), a = document.getElementById('save');
      if (img) { img.src = url; img.alt = shareText(s).split('\n').slice(0, 3).join(', '); }
      if (a) a.href = url;
    });
  }
  function copyText(text, btn) {
    var done = function () { var old = btn.textContent; btn.textContent = t('copied'); setTimeout(function () { btn.textContent = old; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) { /* ignore */ } ta.remove();
  }
  function doShare(s) {
    var text = shareText(s);
    var btn = document.getElementById('share');
    if (!navigator.share) { copyText(text, btn); return; }
    var go = function (files) {
      var data = { text: text };
      if (files && navigator.canShare && navigator.canShare({ files: files })) data.files = files;
      navigator.share(data).catch(function (e) { if (!e || e.name !== 'AbortError') copyText(text, btn); });
    };
    if (cardCanvas && cardCanvas.toBlob) cardCanvas.toBlob(function (blob) { go(blob ? [new File([blob], 'radius.png', { type: 'image/png' })] : null); });
    else go(null);
  }

  /* ------------------------------------------------------------ router */
  function route() {
    var h = location.hash.replace(/^#\/?/, '');
    var m = /^(play|practice)-(india|world)(?:-(\d{4}-\d{2}-\d{2}))?$/.exec(h);
    var ti = todayIndex(), today = dateOf(ti);
    if (m && m[1] === 'play') {
      var iso = m[3] || today, idx = indexOf(iso);
      if (idx >= ti || idx < 0) { if (m[3]) { location.replace('#play-' + m[2]); return; } iso = today; }
      viewPlay(m[2], iso, iso !== today);
    } else if (m && m[1] === 'practice') {
      viewPractice(m[2]);
    } else {
      viewHome();
    }
  }

  render('<p class="loading">' + esc(t('loading')) + '</p>');
  boot().then(function (a) {
    cache.__regions = a[1];
    window.addEventListener('hashchange', route);
    route();
  }, function () { render('<p>' + esc(t('loadFail')) + '</p>'); });
})();
