/* Radius and Relay: daily near-places games. Plain JavaScript, no build step.
   Routes (plain hashes, so they survive any host):
            #                             all games (Kahaan, Radius, Relay)
            #radius  #relay               a game's front page
            #play-india                   today's Radius sheet (india or world)
            #play-relay-india             today's Relay sheet (relay-india or relay-world)
            #play-india-2026-12-20        a past sheet (practice)
            #practice-india               list of past sheets                 */
(function () {
  'use strict';

  var C = window.RadiusConfig || {};
  var TX = window.RadiusText;
  var G = window.RadiusGeo;
  var GAMES = { radius: ['india', 'world'], relay: ['relay-india', 'relay-world'] };
  var KAHAAN = 'https://kahaan-game.github.io/kahan/';
  var MAX_HOPS = 10;
  // Points shown as four colours, in the game and in the share text.
  var TIER_EMOJI = ['\uD83D\uDFE9', '\uD83D\uDFE8', '\uD83D\uDFE7', '\uD83D\uDFE5'];   // green, yellow, orange, red squares
  var TIER_COLOR = ['#3b8a4c', '#d6a21e', '#e2742b', '#c23a2b'];
  function tier(pts) { return pts >= 75 ? 0 : pts >= 50 ? 1 : pts >= 25 ? 2 : 3; }
  var GAME_ICON = { radius: '\uD83D\uDCE1', relay: '\uD83C\uDFC3' };       // satellite dish, runner
  var AREA_ICON = { india: '\uD83C\uDDEE\uD83C\uDDF3', world: '\uD83C\uDF0D' }; // Indian flag, globe
  function gameOf(mode) { return mode.indexOf('relay-') === 0 ? 'relay' : 'radius'; }
  function area(mode) { return mode.replace('relay-', ''); }
  var DATA = 'data/';
  var DAY_MS = 86400000, IST_MS = 19800000;
  var app = document.getElementById('app');

  /* ------------------------------------------------------------ storage */
  var KEY = 'radius:v2';
  var store = (function () {
    try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.v === 2) return s; } catch (e) { /* ignore */ }
    return { v: 2, plays: {}, best: {} };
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
  function targetFor(mode, idx, rec) {
    // A sheet someone already started keeps its place, even if the day's target was
    // later swapped for a better-known one (replaced.json lists the old ids).
    return Promise.all([getJSON('schedule-' + mode + '.json'), getJSON('replaced.json').catch(function () { return {}; })]).then(function (a) {
      var s = a[0], was = (a[1][mode] || {})[dateOf(idx)];
      var started = rec && ((rec.picks && rec.picks.length) || (rec.hops && rec.hops.length) || rec.done);
      var id = rec && rec.tid ? rec.tid : (started && was ? was : s[idx % s.length]);
      return getJSON('t/' + id + '.json');
    });
  }

  function regionName(a1, cc, mode) {
    var R = cache.__regions || {};
    var st = R.a && R.a[a1], co = R.c && R.c[cc];
    var pick = function (x) { return x ? (lang === 'hi' && x[1] ? x[1] : x[0]) : ''; };
    var s = pick(st), c = pick(co);
    if (area(mode) === 'india' && cc === 'IN') return s || c;
    return s && c ? s + ', ' + c : (s || c);
  }
  function placeName(p) { return lang === 'hi' && p.hi ? p.hi : p.name; }
  function otherName(p) { return lang === 'hi' ? (p.hi ? p.name : '') : (p.hi || ''); }

  /* ------------------------------------------------------------ autocomplete index */
  var manifestP = null;
  function shardKey(manifest, q) {
    for (var L = Math.min(q.length, 10); L >= 1; L--) { if (manifest[q.slice(0, L)]) return q.slice(0, L); }
    return null;
  }
  // india: offer only places in India or close to it (the India-mode pool).
  function search(raw, india) {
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
        // bigger places first; an exact name match counts as about 30 times bigger,
        // so "addis" puts Addis Ababa above Addis, Louisiana but "delhi" still gives Delhi
        var weight = function (e) { return Math.log(1 + sh.p[e[2]][6]) / Math.LN10 + (e[0] === q ? 1.5 : 0); };
        hits.sort(function (a, b) { return weight(b) - weight(a) || a[0].length - b[0].length; });
        var seen = {}, items = [];
        for (var j = 0; j < hits.length && items.length < 7; j++) {
          var p = sh.p[hits[j][2]];
          if (seen[p[0]]) continue;
          if (india && p[7] === 0) continue; // older index files have no flag: keep everything
          seen[p[0]] = 1;
          items.push({ id: p[0], name: p[1], hi: p[2], a1: p[3], cc: p[3].split('.')[0], lat: p[4], lon: p[5], via: hits[j][1] });
        }
        return { q: q, items: items };
      });
    });
  }

  /* India modes stay in and around India: search offers only places in India or
     within about 200 km of it, and picks and hops are ranked against those
     cities only (the build marks them). */
  function inIndia(mode) { return area(mode) === 'india'; }

  /* ------------------------------------------------------------ scoring */
  // Radius: a pick's rank is how many reference cities are closer to the
  // target than it is. pack.near holds the 100 closest, nearest first.
  function rankIn(near, d, id) {
    var n = 0;
    for (var i = 0; i < near.length; i++) {
      if (near[i][6] >= d) break;
      if (near[i][0] !== id) n++;
    }
    return n;
  }
  function scorePicks(pack, picks) {
    var total = 0;
    var rows = picks.map(function (p) {
      var d = G.dist(pack.lat, pack.lon, p.lat, p.lon);
      var rank = rankIn(pack.near, d, p.id);
      var pts = G.points(rank);
      total += pts;
      return { p: p, d: d, rank: rank, pts: pts };
    });
    return { rows: rows, total: total };
  }
  // The distance at which a pick stops earning `min` points.
  function ringFor(near, min) {
    var r = 0;
    while (r + 1 < near.length && G.points(r + 1) >= min) r++;
    return near[Math.min(r, near.length - 1)][6];
  }
  var RINGS = [75, 50, 25, 10];

  // Relay: rank of a hop among reference cities of the mode's size.
  function refsFor(mode) {
    return getJSON('refs.json').then(function (R) {
      var min = (meta.rankPopulation && meta.rankPopulation[mode]) || R.pop, ind = inIndia(mode), k = min + ':' + ind;
      if (!R.__by) R.__by = {};
      if (!R.__by[k]) {
        var lat = [], lon = [], id = [];
        for (var i = 0; i < R.id.length; i++) {
          if (R.people[i] < min || (ind && R.india && !R.india[i])) continue;
          lat.push(R.lat[i]); lon.push(R.lon[i]); id.push(R.id[i]);
        }
        R.__by[k] = { lat: lat, lon: lon, id: id, pop: min };
      }
      return R.__by[k];
    });
  }
  function hopRank(refs, from, to, d) {
    var n = 0;
    for (var i = 0; i < refs.id.length; i++) {
      if (refs.id[i] === from.id || refs.id[i] === to.id) continue;
      if (G.dist(from.lat, from.lon, refs.lat[i], refs.lon[i]) < d) n++;
    }
    return n;
  }
  function relayScore(rec) {
    var s = 0, km = 0;
    (rec.hops || []).forEach(function (h) { s += h.pts; km += h.d; });
    return { total: s, km: km, hops: (rec.hops || []).length };
  }

  function fmtKm(d) { return d < 10 ? (Math.round(d * 10) / 10).toFixed(1) : String(Math.round(d)); }
  function fmtPop(n) { return lang === 'hi' ? (n >= 100000 ? num(n / 100000) + ' लाख' : num(n)) : n.toLocaleString('en-US'); }
  function hopsText(n) { return n === 1 ? t('hop1') : t('hopsN', { n: num(n) }); }
  /* Bands come from the score alone: the share of the most you could score. */
  function band(score, max) {
    if (score == null || !max) return null;
    var share = score * 100 / max;
    for (var i = 0; i < TX.bands.length; i++) if (share >= TX.bands[i].min) return TX.bands[i];
    return TX.bands[TX.bands.length - 1];
  }
  function bandRange(b, max) {
    var i = TX.bands.indexOf(b), lo = Math.ceil(b.min * max / 100);
    var hi = i === 0 ? max : Math.ceil(TX.bands[i - 1].min * max / 100) - 1;
    return num(lo) + '\u2013' + num(hi);
  }
  function squares(list) { return list.map(function (pts) { return pts == null ? '\u2B1C' : TIER_EMOJI[tier(pts)]; }).join(''); }
  function sq(pts) { return '<i class="sq" style="background:' + TIER_COLOR[tier(pts)] + '" aria-hidden="true"></i>'; }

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

  /* ------------------------------------------------------------ sonar chart */
  // A round chart centred on one place, drawn with an azimuthal equidistant
  // projection: every ring is an exact distance. No coastlines or borders.
  var S = 360, CX = 180, RD = 154, EDGE = 148;
  function sonar(o) {
    var h = Math.max(o.h, 1), sc = RD / h;
    var out = [], labels = [], boxes = [[CX - 10, CX - 12, CX + 10, CX + 8]];
    function px(lat, lon) {
      var p = G.project(o.lat, o.lon, lat, lon);
      var x = p[0] * sc, y = -p[1] * sc, r = Math.sqrt(x * x + y * y), off = false;
      if (r > EDGE) { x *= EDGE / r; y *= EDGE / r; off = true; }
      return [CX + x, CX + y, off];
    }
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
    function polar(a, r) { return [CX + r * Math.sin(a * Math.PI / 180), CX - r * Math.cos(a * Math.PI / 180)]; }

    out.push('<svg class="map sonar' + (o.reveal ? ' reveal' : '') + '" role="img" aria-label="' + esc(o.aria) + '" viewBox="0 0 ' + S + ' ' + S + '" width="' + S + '" height="' + S + '">');
    out.push('<rect class="sheet" width="' + S + '" height="' + S + '"/>');
    out.push('<circle class="disc" cx="180" cy="180" r="' + RD + '"/>');
    // score zones, tinted darker toward the centre
    if (o.zones) {
      out.push('<g class="ink">');
      o.zones.forEach(function (z) { out.push('<circle class="zone" cx="180" cy="180" r="' + Math.min(RD, z.r * sc).toFixed(1) + '"/>'); });
      out.push('</g>');
    }
    // bearings and rim ticks
    var g = '';
    for (var a = 0; a < 360; a += 30) { var e = polar(a, RD); g += 'M180 180L' + e[0].toFixed(1) + ' ' + e[1].toFixed(1); }
    out.push('<path class="bear" d="' + g + '"/>');
    g = '';
    for (a = 0; a < 360; a += 5) {
      var len = a % 30 === 0 ? 8 : a % 10 === 0 ? 5 : 2.5, p1 = polar(a, RD), p2 = polar(a, RD + len);
      g += 'M' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1) + 'L' + p2[0].toFixed(1) + ' ' + p2[1].toFixed(1);
    }
    out.push('<path class="tick" d="' + g + '"/>');
    out.push('<circle class="rim" cx="180" cy="180" r="' + RD + '"/>');
    [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(function (c) {
      var q = polar(c[1], RD + 16);
      out.push('<text class="card" x="' + q[0].toFixed(1) + '" y="' + (q[1] + 4).toFixed(1) + '" text-anchor="middle">' + c[0] + '</text>');
    });
    // rings
    out.push('<g class="ink">');
    (o.rings || []).forEach(function (rg) {
      var r = rg.r * sc;
      if (r > RD + 0.5) return;
      out.push('<circle class="ring' + (rg.cls ? ' ' + rg.cls : '') + '" cx="180" cy="180" r="' + r.toFixed(1) + '"/>');
      if (rg.label) {
        var q = polar(rg.at || 22, r);
        out.push('<text class="ringlabel" x="' + q[0].toFixed(1) + '" y="' + (q[1] + 3).toFixed(1) + '" text-anchor="middle">' + esc(rg.label) + '</text>');
        boxes.push([q[0] - 9, q[1] - 6, q[0] + 9, q[1] + 5]);
      }
    });
    out.push('</g>');
    // faint contacts: other cities on the chart
    if (o.contacts && o.contacts.length) {
      g = '';
      o.contacts.forEach(function (c) {
        var q = px(c[0], c[1]);
        if (!q[2]) g += '<circle cx="' + q[0].toFixed(1) + '" cy="' + q[1].toFixed(1) + '" r="1.3"/>';
      });
      out.push('<g class="contact ink late">' + g + '</g>');
    }
    // lines from the centre (Radius) or the path (Relay)
    var pts = (o.picks || []).map(function (k) { var q = px(k.lat, k.lon); return { k: k, x: q[0], y: q[1], off: q[2] }; });
    out.push('<g class="ink late">');
    if (o.path) {
      var d = 'M180 180';
      pts.forEach(function (q) { if (!q.k.broke) d += 'L' + q.x.toFixed(1) + ' ' + q.y.toFixed(1); });
      out.push('<path class="path" d="' + d + '"/>');
      var br = pts.filter(function (q) { return q.k.broke; })[0];
      if (br) {
        var prev = pts.filter(function (q) { return !q.k.broke; }).slice(-1)[0];
        out.push('<path class="path broke" d="M' + (prev ? prev.x.toFixed(1) + ' ' + prev.y.toFixed(1) : '180 180') + 'L' + br.x.toFixed(1) + ' ' + br.y.toFixed(1) + '"/>');
      }
    } else {
      pts.forEach(function (q) { out.push('<path class="line" d="M180 180L' + q.x.toFixed(1) + ' ' + q.y.toFixed(1) + '"/>'); });
    }
    out.push('</g>');
    // missed cities
    (o.missed || []).forEach(function (m) {
      var q = px(m.lat, m.lon);
      out.push('<circle class="miss ink late" cx="' + q[0].toFixed(1) + '" cy="' + q[1].toFixed(1) + '" r="3.5"/>');
      boxes.push([q[0] - 4, q[1] - 4, q[0] + 4, q[1] + 4]);
      m.q = q;
    });
    // pings
    pts.forEach(function (q, i) {
      var k = q.k, x = q.x.toFixed(1), y = q.y.toFixed(1);
      if (k.broke) {
        out.push('<path class="cross" d="M' + (q.x - 4.5).toFixed(1) + ' ' + (q.y - 4.5).toFixed(1) + 'l9 9m0 -9l-9 9"/>');
      } else {
        out.push('<circle class="halo' + (k.isNew ? ' new' : '') + '" cx="' + x + '" cy="' + y + '" r="8"/>');
        out.push('<circle class="pick' + (k.zero ? ' zero' : '') + '" cx="' + x + '" cy="' + y + '" r="4.2"/>');
        if (k.num) out.push('<text class="num" x="' + x + '" y="' + (q.y + 2.6).toFixed(1) + '" text-anchor="middle">' + k.num + '</text>');
      }
      boxes.push([q.x - 6, q.y - 6, q.x + 6, q.y + 6]);
    });
    pts.forEach(function (q) { if (q.k.label) place(q.x, q.y, q.k.label + (q.off ? ' →' : ''), q.k.broke ? 'bad' : ''); });
    (o.missed || []).forEach(function (m) { if (m.label) place(m.q[0], m.q[1], m.label, 'miss-l', true); });
    if (o.centerLabel) place(CX, CX + 4, o.centerLabel, 'ctr');
    out.push(labels.join(''));
    // centre mark
    out.push('<path class="trig" d="M180 171L188 185L172 185Z"/><circle class="trigdot" cx="180" cy="180.6" r="1.8"/>');
    // sweep, once, on reveal
    if (o.reveal) {
      var e1 = polar(0, RD), e2 = polar(-50, RD);
      out.push('<g class="sweep"><path d="M180 180L' + e2[0].toFixed(1) + ' ' + e2[1].toFixed(1) + 'A' + RD + ' ' + RD + ' 0 0 1 ' + e1[0].toFixed(1) + ' ' + e1[1].toFixed(1) + 'Z"/><path class="edge" d="M180 180L' + e1[0].toFixed(1) + ' ' + e1[1].toFixed(1) + '"/></g>');
    }
    // scale bar, bottom left corner
    var nice = niceKm(h * 0.4);
    while (nice * sc > 62 && nice > 1) nice = niceKm(nice / 2.01);
    var bar = nice * sc;
    out.push('<g class="scale"><rect x="10" y="344" width="' + bar.toFixed(1) + '" height="4" fill="var(--paper)" stroke="var(--text)" stroke-width=".8"/>' +
      '<rect x="10" y="344" width="' + (bar / 2).toFixed(1) + '" height="4" fill="var(--text)"/>' +
      '<text x="10" y="339">' + esc(fmtKm(nice) + ' ' + t('km')) + '</text></g>');
    out.push('</svg>');
    return out.join('');
  }
  function niceKm(x) {
    var p = Math.pow(10, Math.floor(Math.log10(x))), f = x / p;
    return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * p;
  }

  function radiusChart(pack, rows, o) {
    var near = pack.near, k = Math.min(34, near.length - 1);
    var outer = ringFor(near, 10);
    var h = near[k][6] * 1.15;
    var picked = {};
    rows.forEach(function (r) { picked[r.p.id] = 1; });
    var opt = { lat: pack.lat, lon: pack.lon, reveal: o.reveal };
    if (o.results) {
      var far = 0;
      rows.forEach(function (r) { far = Math.max(far, r.d); });
      h = Math.min(Math.max(outer * 1.12, far * 1.06), near[near.length - 1][6] * 1.05);
      var missed = near.filter(function (n) { return !picked[n[0]]; }).slice(0, 5);
      var mset = {};
      missed.forEach(function (n) { mset[n[0]] = 1; });
      opt.zones = RINGS.map(function (m) { return { r: ringFor(near, m) }; }).reverse();
      opt.rings = RINGS.map(function (m, i) { return { r: ringFor(near, m), label: String(m), cls: i === RINGS.length - 1 ? 'cut' : '', at: 22 + i * 9 }; });
      opt.contacts = near.filter(function (n) { return !picked[n[0]] && !mset[n[0]]; }).map(function (n) { return [n[4], n[5]]; });
      opt.missed = missed.map(function (n) { return { lat: n[4], lon: n[5], label: placeName({ name: n[1], hi: n[2] }) }; });
      opt.aria = (lang === 'hi' ? 'चार्ट: आपकी चुनी जगहें, अंक-घेरे और सबसे पास के छूटे शहर' : 'Chart: your picks, the score rings, and the closest cities you missed');
    } else {
      opt.rings = [0.25, 0.5, 0.75].map(function (f) { return { r: h * f, cls: 'faint' }; });
      opt.aria = (lang === 'hi' ? 'चार्ट: लक्ष्य और आपकी चुनी जगहें' : 'Chart: the target and your picks');
    }
    opt.h = h;
    opt.picks = rows.map(function (r, i) {
      return { lat: r.p.lat, lon: r.p.lon, zero: o.results && r.pts === 0, isNew: o.newId === r.p.id,
        label: placeName(r.p) + (o.results ? ' ' + fmtKm(r.d) : '') };
    });
    return sonar(opt);
  }

  function relayChart(pack, rec, o) {
    var hops = rec.hops || [], all = hops.slice();
    if (rec.broke) all.push(rec.broke);
    var far = 0;
    all.forEach(function (x) { far = Math.max(far, G.dist(pack.lat, pack.lon, x.p.lat, x.p.lon)); });
    var h = Math.max(far * 1.15, 25);
    var nice = niceKm(h / 4);
    var rings = [];
    for (var r = nice; r < h * 0.98; r += nice) rings.push({ r: r, cls: 'faint', label: rings.length % 2 ? fmtKm(r) : '', at: 200 });
    var many = all.length > 8;
    return sonar({
      lat: pack.lat, lon: pack.lon, h: h, reveal: o.reveal, path: true, rings: rings,
      aria: lang === 'hi' ? 'चार्ट: शुरुआत से आपकी रिले का रास्ता' : 'Chart: your relay’s path from the start',
      centerLabel: placeName(pack),
      picks: all.map(function (x, i) {
        var last = i === all.length - 1;
        return { lat: x.p.lat, lon: x.p.lon, broke: x === rec.broke, isNew: o.newId === x.p.id && x !== rec.broke, num: many ? String(i + 1) : '',
          label: (!many || last || x === rec.broke) ? placeName(x.p) : '' };
      })
    });
  }

  /* ------------------------------------------------------------ score widgets */
  function ruler(score, max) {
    var x = 15 + 300 * Math.min(score, max) / max, blocks = '';
    for (var i = 0; i < 10; i++) blocks += '<rect x="' + (15 + i * 30) + '" y="' + (i % 2 ? 20 : 16) + '" width="30" height="4"/>';
    var ticks = '';
    for (i = 0; i <= 5; i++) ticks += '<text x="' + (15 + i * 60) + '" y="38">' + num(i * max / 5) + '</text>';
    return '<svg role="img" aria-label="' + esc(t('score') + ' ' + score + ' / ' + max) + '" viewBox="0 0 330 46" width="330" height="46" style="width:100%;height:auto">' +
      '<g class="ink"><path d="M' + (x - 6) + ' 4L' + (x + 6) + ' 4L' + x + ' 14Z" fill="var(--brick)"/></g>' +
      '<rect x="15" y="16" width="300" height="8" fill="var(--paper)" stroke="var(--text)"/>' +
      '<g fill="var(--text)">' + blocks + '</g>' +
      '<g font-family="var(--sans)" font-size="10" fill="var(--muted-2)" text-anchor="middle">' + ticks + '</g></svg>';
  }
  function dial(score, max) {
    var cx = 165, cy = 150, r = 130, ticks = '', step = max / 20;
    for (var v = 0; v <= max; v += step) {
      var a = Math.PI * (1 - v / max), long = Math.round(v / step) % 4 === 0, r2 = r - (long ? 14 : 7);
      ticks += '<line x1="' + (cx + r * Math.cos(a)).toFixed(1) + '" y1="' + (cy - r * Math.sin(a)).toFixed(1) + '" x2="' + (cx + r2 * Math.cos(a)).toFixed(1) + '" y2="' + (cy - r2 * Math.sin(a)).toFixed(1) + '" stroke="var(--ink)" stroke-width="' + (long ? 1.6 : .8) + '"/>';
      if (long) ticks += '<text x="' + (cx + (r - 28) * Math.cos(a)).toFixed(1) + '" y="' + (cy - (r - 28) * Math.sin(a) + 4).toFixed(1) + '" text-anchor="middle">' + num(Math.round(v)) + '</text>';
    }
    return '<svg role="img" aria-label="' + esc(t('score') + ' ' + score + ' / ' + max) + '" viewBox="0 0 330 168" width="330" height="168" style="width:100%;height:auto">' +
      '<path d="M' + (cx - r) + ' ' + cy + 'A' + r + ' ' + r + ' 0 0 1 ' + (cx + r) + ' ' + cy + 'Z" fill="var(--paper-2)" stroke="var(--ink)" stroke-width="1.6"/>' +
      '<path d="M' + (cx - r + 18) + ' ' + cy + 'A' + (r - 18) + ' ' + (r - 18) + ' 0 0 1 ' + (cx + r - 18) + ' ' + cy + '" fill="none" stroke="var(--ink)" stroke-width=".6"/>' +
      '<g font-family="var(--sans)" font-size="10" fill="var(--muted-2)">' + ticks + '</g>' +
      '<g class="needle" data-angle="' + (180 * Math.min(score, max) / max - 90) + '" style="transform-origin:' + cx + 'px ' + cy + 'px;transform:rotate(-90deg)">' +
      '<path d="M' + cx + ' ' + (cy - r + 6) + 'L' + (cx + 4) + ' ' + cy + 'L' + (cx - 4) + ' ' + cy + 'Z" fill="var(--brick)"/></g>' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="6" fill="var(--ink)"/></svg>';
  }
  function meter(score, max) { return theme === 'chart' ? dial(score, max) : ruler(score, max); }

  /* ------------------------------------------------------------ share card */
  // 1080 x 1080. Radius: a sonar disc with five pings on fixed bearings, a
  // better pick sitting nearer the centre. Relay: the run as a chain of
  // beads. Neither shows a place name or a direction.
  function fontsReady() { return document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve(); }
  function shareCard(info) {
    var W = 1080, c = document.createElement('canvas');
    c.width = W; c.height = W;
    var g = c.getContext('2d');
    var css = getComputedStyle(document.documentElement);
    var v = function (n) { return css.getPropertyValue(n).trim(); };
    var paper = v('--paper'), paper2 = v('--paper-2'), ink = v('--ink'), text = v('--text'), brick = v('--brick'), muted = v('--muted'), grid = v('--grid');
    var disp = theme === 'chart' ? '"Rozha One", Georgia, serif' : 'Spectral, Georgia, serif';
    var dispW = theme === 'chart' ? '400' : '600';
    var sans = theme === 'chart' ? '"IBM Plex Sans Devanagari", sans-serif' : 'Mukta, sans-serif';
    var deva = '"Tiro Devanagari Hindi", serif';
    var font = function (w, px, fam) { g.font = w + ' ' + px + 'px ' + (lang === 'hi' && fam !== sans ? deva + ', ' + fam : fam); };
    g.fillStyle = paper; g.fillRect(0, 0, W, W);
    var rnd = mulberry(info.score * 31 + 7);
    for (var i = 0; i < 9000; i++) { g.fillStyle = 'rgba(107,84,51,' + (rnd() * 0.08).toFixed(3) + ')'; g.fillRect(rnd() * W, rnd() * W, 2, 2); }
    var top;
    if (theme === 'chart') {
      g.fillStyle = '#c9b892'; g.fillRect(0, 0, W, W);
      g.fillStyle = paper; g.fillRect(40, 40, W - 80, W - 80);
      g.fillStyle = '#c9b892';
      for (var p = 40; p <= W - 40; p += 36) { [[p, 40], [p, W - 40], [40, p], [W - 40, p]].forEach(function (q) { g.beginPath(); g.arc(q[0], q[1], 11, 0, 7); g.fill(); }); }
      g.strokeStyle = ink; g.lineWidth = 6; g.strokeRect(84, 84, W - 168, W - 168);
      g.lineWidth = 2; g.strokeRect(100, 100, W - 200, W - 200);
      g.fillStyle = ink; g.fillRect(100, 100, W - 200, 120);
      g.fillStyle = paper; g.textAlign = 'center';
      font(dispW, 64, disp); g.fillText(info.gameName.toUpperCase(), W / 2, 172);
      top = 268;
    } else {
      g.strokeStyle = ink; g.lineWidth = 4; g.strokeRect(54, 54, W - 108, W - 108);
      g.lineWidth = 1.5; g.strokeRect(70, 70, W - 140, W - 140);
      g.fillStyle = ink; g.textAlign = 'center';
      font(dispW, 70, disp);
      g.fillText(lang === 'hi' ? info.gameName : info.gameName.toUpperCase().split('').join(' '), W / 2, 168);
      g.fillRect(300, 196, W - 600, 2);
      top = 252;
    }
    g.textAlign = 'center';
    g.fillStyle = text; font('500', 34, sans);
    g.fillText(info.modeName + '  ·  ' + info.date + (info.practice ? '  ·  ' + t('practice') : ''), W / 2, top);

    if (info.game === 'radius') {
      // sonar disc
      var cx = W / 2, cy = top + 250, R = 210;
      g.fillStyle = paper2; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
      [1, 0.75, 0.5, 0.25].forEach(function (f, k) {
        g.fillStyle = 'rgba(31,58,95,.06)'; g.beginPath(); g.arc(cx, cy, R * f, 0, Math.PI * 2); g.fill();
        g.strokeStyle = ink; g.lineWidth = k ? 1.2 : 3; g.stroke();
      });
      g.strokeStyle = grid; g.lineWidth = 1.2; g.setLineDash([3, 7]);
      for (var a = 0; a < 360; a += 30) { var ra = a * Math.PI / 180; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + R * Math.sin(ra), cy - R * Math.cos(ra)); g.stroke(); }
      g.setLineDash([]);
      g.strokeStyle = ink; g.lineWidth = 2;
      for (a = 0; a < 360; a += 10) { var rb = a * Math.PI / 180, l = a % 30 ? 8 : 16; g.beginPath(); g.moveTo(cx + R * Math.sin(rb), cy - R * Math.cos(rb)); g.lineTo(cx + (R + l) * Math.sin(rb), cy - (R + l) * Math.cos(rb)); g.stroke(); }
      // centre mark
      g.fillStyle = paper; g.strokeStyle = ink; g.lineWidth = 3;
      g.beginPath(); g.moveTo(cx, cy - 16); g.lineTo(cx + 14, cy + 10); g.lineTo(cx - 14, cy + 10); g.closePath(); g.fill(); g.stroke();
      // five pings on fixed bearings
      info.pts.forEach(function (pt, k) {
        var ang = (k * 72) * Math.PI / 180, rr = pt == null ? R : 30 + (R - 30) * (1 - pt / 100);
        var x = cx + rr * Math.sin(ang), y = cy - rr * Math.cos(ang);
        g.setLineDash([2, 6]); g.strokeStyle = text; g.lineWidth = 2;
        if (pt != null) { g.beginPath(); g.moveTo(cx, cy); g.lineTo(x, y); g.stroke(); }
        g.setLineDash([]);
        var col = pt == null ? muted : TIER_COLOR[tier(pt)];
        if (pt == null || pt === 0) {
          g.strokeStyle = col; g.lineWidth = 5; g.beginPath(); g.arc(x, y, 14, 0, Math.PI * 2); g.stroke();
        } else {
          g.strokeStyle = col; g.globalAlpha = .5; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 28, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
          g.fillStyle = col; g.beginPath(); g.arc(x, y, 16, 0, Math.PI * 2); g.fill();
          g.strokeStyle = ink; g.lineWidth = 2; g.stroke();
        }
      });
    } else {
      // relay: one coloured square per hop, empty outlines for hops not played
      var size = 62, gap = 14, n = MAX_HOPS, wdt = n * size + (n - 1) * gap, x0 = W / 2 - wdt / 2, y0 = top + 110;
      g.strokeStyle = text; g.lineWidth = 2; g.setLineDash([2, 6]);
      g.beginPath(); g.moveTo(x0, y0 + size / 2); g.lineTo(x0 + wdt, y0 + size / 2); g.stroke(); g.setLineDash([]);
      for (var k = 0; k < n; k++) {
        var x = x0 + k * (size + gap), pt = info.pts[k];
        g.fillStyle = pt == null ? paper : TIER_COLOR[tier(pt)];
        g.fillRect(x, y0, size, size);
        g.strokeStyle = pt == null ? muted : ink; g.lineWidth = pt == null ? 2 : 3;
        g.strokeRect(x, y0, size, size);
      }
      // colour key
      font('400', 26, sans);
      var keys = ['\u2265 75', '50\u201374', '25\u201349', '< 25'], kw = keys.map(function (k) { return g.measureText(k).width + 30; });
      var kx = W / 2 - (kw.reduce(function (a, b) { return a + b; }, 0) + 28 * 3) / 2, ky = y0 + size + 50;
      g.textAlign = 'left';
      keys.forEach(function (k, j) {
        g.fillStyle = TIER_COLOR[j]; g.fillRect(kx, ky - 19, 20, 20);
        g.fillStyle = muted; g.fillText(k, kx + 30, ky); kx += kw[j] + 28;
      });
      g.textAlign = 'center';
      // stats
      g.fillStyle = text; font('500', 38, sans);
      g.fillText(info.hopsText + '   ·   ' + info.kmText, W / 2, top + 300);
    }

    // score and band
    var sy = info.game === 'radius' ? top + 590 : top + 520;
    g.textAlign = 'center';
    var b = info.band, nm = b ? (lang === 'hi' ? b.hi : b.en) : '';
    font(dispW, info.game === 'radius' ? 120 : 190, disp);
    var sTxt = num(info.score), sw = g.measureText(sTxt).width;
    font('400', 44, disp);
    var mTxt = ' / ' + num(info.max), mw = g.measureText(mTxt).width;
    var sx = W / 2 - (sw + mw) / 2;
    g.textAlign = 'left';
    g.fillStyle = text; font(dispW, info.game === 'radius' ? 120 : 190, disp); g.fillText(sTxt, sx, sy);
    g.fillStyle = muted; font('400', 44, disp); g.fillText(mTxt, sx + sw, sy);
    if (b) {
      font(dispW, 50, disp);
      var tw = g.measureText(nm).width, x1 = W / 2 - (tw + 58) / 2, by = sy + 74;
      g.fillStyle = b.color; g.fillRect(x1, by - 36, 36, 36);
      g.strokeStyle = text; g.lineWidth = 1.5; g.strokeRect(x1, by - 36, 36, 36);
      g.fillStyle = b.color; g.fillText(nm, x1 + 58, by);
    }
    g.textAlign = 'center';
    g.fillStyle = muted; font('400', 28, sans);
    g.fillText(info.url.replace(/^https?:\/\//, '').replace(/\/$/, ''), W / 2, theme === 'chart' ? 958 : 990);
    return c;
  }
  function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var x = Math.imul(a ^ a >>> 15, 1 | a); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; }; }

  /* ------------------------------------------------------------ views */
  function render(html) { app.innerHTML = html; window.scrollTo(0, 0); showVisits(); }  // every page redraws the footer, so put the count back
  function langBtn() { return '<button class="textbtn" id="lang" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + esc(t('lang')) + '</button>'; }
  function bindLang() {
    var b = document.getElementById('lang');
    if (b) b.onclick = function () { lang = lang === 'hi' ? 'en' : 'hi'; store.lang = lang; save(); applyTheme(); route(); };
  }
  function foot() {
    return '<p class="foot">' + esc(t('attribution')) + ' <a href="https://www.geonames.org/" rel="noopener">geonames.org</a></p>' +
      '<p class="foot">' + esc(t('privacy')) + ' <a href="https://www.goatcounter.com" rel="noopener">GoatCounter</a>' +
      '<span id="visits"></span></p>';
  }

  /* ------------------------------------------------------------ visit counter
     GoatCounter counts each game as its own page (/radius, /relay, and the home
     page), with no cookies. The footer shows the visits to all three added up.
     A page that has had no visit yet answers 404 (counted as 0), and a new visit
     takes a few seconds to reach the count, so the footer asks again later. */
  var counted = {}, visitTotal = 0, visitAll = 0;
  function basePath() { return location.pathname.replace(/index\.html$/, '').replace(/\/?$/, '/'); }
  function statPath(game) { return basePath() + (game || ''); }
  function showVisits() {
    var el = document.getElementById('visits');
    if (!el) return;
    if (visitTotal > 0) el.textContent = ' \u00b7 ' + t('visits', { n: num(visitTotal) });
    else if (visitAll > 0) el.textContent = ' \u00b7 ' + t('visitsAll', { n: num(visitAll) });
  }
  function fetchVisits() {
    var paths = [statPath(''), statPath('radius'), statPath('relay')];
    return Promise.all(paths.map(function (p) {
      return fetch(C.counter + '/counter/' + encodeURIComponent(p) + '.json').then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { return d && d.count ? parseInt(String(d.count).replace(/[^0-9]/g, ''), 10) || 0 : 0; }, function () { return 0; });
    })).then(function (n) {
      var total = n[0] + n[1] + n[2];
      if (total > visitTotal) visitTotal = total;
      showVisits();
      // GoatCounter keeps a counter answer for up to four hours, so a page with no
      // visits yet can stay at "not found" for a while: then show the total for the
      // whole GoatCounter site (this game and Kahaan) instead of nothing.
      if (!visitTotal && !counted.__total) {
        counted.__total = 1;
        fetch(C.counter + '/counter/TOTAL.json').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
          var all = d && d.count ? parseInt(String(d.count).replace(/[^0-9]/g, ''), 10) || 0 : 0;
          if (all && !visitTotal) { visitAll = all; showVisits(); }
        }, function () {});
      }
      return total;
    });
  }
  function countVisit(game) {
    if (!C.counter || C.demo) return;
    var path = statPath(game);
    if (!counted[path]) {
      counted[path] = 1;
      (function send(tries) {
        if (window.goatcounter && window.goatcounter.count) {
          window.goatcounter.count({ path: path, title: document.title + (game ? ' \u00b7 ' + game : '') });
          setTimeout(fetchVisits, 12000);  // let this visit reach the count
        } else if (tries < 20) setTimeout(function () { send(tries + 1); }, 500);
      })(0);
    }
    showVisits();
    if (!counted.__fetched) { counted.__fetched = 1; fetchVisits(); }
  }
  function emblem(kind) {
    if (kind === 'relay') return '<svg class="emblem" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M14 42L25 30L36 36L50 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 3"/><circle cx="14" cy="42" r="3.4" fill="var(--paper)" stroke="currentColor" stroke-width="1.4"/><circle cx="25" cy="30" r="3.4" fill="var(--brick)"/><circle cx="36" cy="36" r="3.4" fill="var(--brick)"/><circle cx="50" cy="20" r="3.4" fill="var(--brick)"/></svg>';
    if (kind === 'kahaan') return '<svg class="emblem" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="18" y="17" width="28" height="30" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M22 24H42M22 29H42M22 34H36" stroke="currentColor" stroke-width="1"/><path d="M38 38a5 5 0 1 1 10 0c0 4-5 9-5 9s-5-5-5-9z" fill="var(--brick)"/></svg>';
    return '<svg class="emblem" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="32" cy="32" r="19" fill="none" stroke="currentColor" stroke-width=".8"/><circle cx="32" cy="32" r="9" fill="none" stroke="currentColor" stroke-width=".8"/><path d="M32 24l6 11H26z" fill="var(--brick)"/></svg>';
  }

  function viewHub() {
    var iso = dateOf(todayIndex());
    var line = function (mode) {
      var r = store.plays[playKey(mode, iso)];
      return r && r.done ? t(area(mode)) + ' ' + num(r.score) : '';
    };
    var status = function (game) { return GAMES[game].map(line).filter(Boolean).join(' · '); };
    var html = '<header class="masthead"><div class="topline"><span class="eyebrow">' + esc(fmtDate(iso)) + '</span>' + langBtn() + '</div>' +
      '<div class="title"><h1>' + esc(t('hubTitle')) + '</h1></div></header>' +
      '<p class="tagline">' + esc(t('hubIntro')) + '</p><nav class="games">' +
      '<a class="game" href="' + KAHAAN + '" rel="noopener">' + emblem('kahaan') + '<span class="gt"><h2>' + esc(t('kahaan')) + '</h2><span class="note">' + esc(t('kahaanNote')) + '</span></span><span class="arrow" aria-hidden="true">↗</span></a>' +
      ['radius', 'relay'].map(function (game) {
        var st = status(game);
        return '<a class="game" href="#' + game + '">' + emblem(game) + '<span class="gt"><h2>' + esc(t(game)) + '</h2><span class="note">' + esc(t(game + 'Note')) + '</span>' +
          (st ? '<span class="meta">' + esc(t('played', { score: st })) + '</span>' : '') + '</span><span class="arrow" aria-hidden="true">›</span></a>';
      }).join('') + '</nav><div class="homefoot"><p class="note">' + esc(t('nextSheet')) + '</p>' + foot() + '</div>';
    render(html);
    bindLang();
  }

  function viewGame(game) {
    var ti = todayIndex(), iso = dateOf(ti);
    var html = '<header class="masthead"><div class="topline"><a class="backlink" href="#">‹ ' + esc(t('allGames')) + '</a>' + langBtn() + '</div>' +
      '<div class="title">' + emblem(game) + '<h1>' + esc(t(game)) + '</h1><span class="sub" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + esc(lang === 'hi' ? TX.en[game] : TX.hi[game]) + '</span></div></header>' +
      '<p class="tagline">' + esc(t(game === 'relay' ? 'relayTagline' : 'tagline')) + '</p><nav class="modes">';
    GAMES[game].forEach(function (mode) {
      var r = store.plays[playKey(mode, iso)], st = streak(mode);
      var status = r && r.done ? t('played', { score: num(r.score) }) : r && ((r.picks && r.picks.length) || (r.hops && r.hops.length)) ? t('resume') : t('play');
      html += '<a class="mode" href="#play-' + mode + '"><h2>' + esc(t(area(mode))) + '</h2>' +
        '<span class="go btn' + (r && r.done ? '' : ' primary') + '">' + esc(status) + '</span>' +
        '<span class="note">' + esc(t(game === 'relay' ? mode + 'Note' : mode + 'Note')) + '</span>' +
        '<span class="meta"><span>' + esc(t('sheet', { n: num(ti + 1) })) + '</span>' +
        (st.now || st.best ? '<span>' + esc(t('streak')) + ': ' + esc(daysText(st.now)) + (st.best > st.now ? ' (' + esc(t('best', { n: num(st.best) })) + ')' : '') + '</span>' : '') +
        '</span></a>';
    });
    html += '</nav><div class="btnrow"><a class="btn" href="#practice-' + GAMES[game][0] + '">' + esc(t('practice')) + '</a></div>' +
      '<div class="homefoot"><p class="note">' + esc(t('nextSheet')) + '</p>' + foot() + '</div>';
    render(html);
    bindLang();
  }

  function viewPractice(mode) {
    var ti = todayIndex(), game = gameOf(mode);
    var html = '<header class="masthead"><div class="topline"><a class="backlink" href="#' + game + '">‹ ' + esc(t(game)) + '</a>' + langBtn() + '</div></header>' +
      '<h1 style="font-size:40px">' + esc(t('practice')) + '</h1><p class="note">' + esc(t('practiceIntro')) + '</p>' +
      '<nav class="tabs">' + GAMES[game].map(function (m) { return '<a href="#practice-' + m + '"' + (m === mode ? ' aria-current="page"' : '') + '>' + esc(t(area(m))) + '</a>'; }).join('') + '</nav>';
    if (ti === 0) html += '<p>' + esc(t('practiceNone')) + '</p>';
    else {
      html += '<ul class="days">';
      for (var i = ti - 1; i >= Math.max(0, ti - 120); i--) {
        var iso = dateOf(i), r = store.plays[playKey(mode, iso)];
        html += '<li><a href="#play-' + mode + '-' + iso + '"><span><span class="dn">' + esc(t('sheet', { n: num(i + 1) })) + '</span> <span class="ds">' + esc(fmtDate(iso)) + '</span></span>' +
          '<span class="ds">' + (r && r.done ? esc(num(r.score)) + (r.practice ? ' · ' + esc(t('practice')) : '') : '›') + '</span></a></li>';
      }
      html += '</ul>';
    }
    render(html);
    bindLang();
  }

  var current = null; // the sheet on screen

  function viewPlay(mode, iso, practice) {
    var idx = indexOf(iso), game = gameOf(mode);
    render('<p class="loading">' + esc(t('loading')) + '</p>');
    var key0 = playKey(mode, iso);
    Promise.all([targetFor(mode, idx, store.plays[key0]), game === 'relay' ? refsFor(mode) : null]).then(function (a) {
      var pack = a[0];
      // India mode ranks against cities in or near India only (the pack's nearIN list)
      if (inIndia(mode) && pack.nearIN) pack = Object.assign({}, pack, { near: pack.nearIN });
      var key = playKey(mode, iso);
      var rec = store.plays[key] || (store.plays[key] = game === 'relay' ? { hops: [], done: false, practice: practice } : { picks: [], done: false, practice: practice });
      if (!rec.tid) { rec.tid = pack.id; save(); }
      current = { mode: mode, game: game, iso: iso, idx: idx, pack: pack, refs: a[1], rec: rec, key: key, practice: practice };
      if (rec.done) viewResults(false);
      else if (game === 'relay') drawRelay(); else drawPlay();
    }, function () {
      render('<div class="topline"><a class="backlink" href="#">‹ ' + esc(t('allGames')) + '</a></div><p>' + esc(t('loadFail')) + '</p>');
    });
  }

  function header() {
    var c = current, p = c.pack;
    var alt = otherName(p);
    return '<header class="masthead"><div class="topline"><a class="backlink" href="#' + c.game + '">‹ ' + esc(t(c.game)) + '</a>' +
      '<span class="eyebrow">' + esc(t(area(c.mode))) + ' · ' + esc(t('sheet', { n: num(c.idx + 1) })) + (c.practice ? ' · ' + esc(t('practice')) : '') + '</span></div></header>' +
      '<div class="target"><h1>' + esc(placeName(p)) + '</h1>' + (alt ? '<span class="alt' + (lang === 'hi' ? ' latin' : '') + '" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + esc(alt) + '</span>' : '') + '</div>' +
      '<div class="region">' + esc(regionName(p.a1, p.cc, c.mode)) + (c.practice ? ' · ' + esc(fmtDate(c.iso)) : '') + '</div>';
  }
  function inputField(disabled, msg) {
    return '<div class="field"><label for="q">' + esc(t('inputLabel')) + '</label>' +
      '<input id="q" type="text" inputmode="search" autocomplete="off" autocapitalize="words" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="sug" aria-autocomplete="list" aria-describedby="qmsg" placeholder="' + esc(t('inputHint')) + '"' + (disabled ? ' disabled' : '') + '>' +
      '<ul class="suggest" id="sug" role="listbox" hidden></ul><span class="msg" id="qmsg" aria-live="polite">' + esc(msg || '') + '</span></div>';
  }

  /* ---- Radius play */
  function drawPlay(newId) {
    var c = current, p = c.pack, rec = c.rec;
    var rows = rec.picks.map(function (q) { return { p: q }; });
    var slots = '';
    for (var i = 0; i < 5; i++) {
      var q = rec.picks[i];
      slots += q ? '<li><span><span class="pn">' + esc(placeName(q)) + '</span><span class="pr">' + esc(regionName(q.a1, q.cc, c.mode)) + '</span></span><span class="lock" aria-hidden="true">●</span></li>'
        : '<li class="empty"><span>—</span></li>';
    }
    var n = rec.picks.length;
    render(header() +
      '<p class="lede">' + esc(t('nameUpTo', { place: placeName(p) })) + '<small>' + esc(t('anyTown')) + '</small></p>' +
      radiusChart(p, rows, { newId: newId }) +
      inputField(n >= 5, n >= 5 ? t('full') : '') +
      '<ol class="picks">' + slots + '</ol>' +
      '<button class="btn primary" id="go"' + (n ? '' : ' disabled') + '>' + esc(n ? (n === 5 ? t('submit5') : t('submit', { n: num(n) })) : t('pickFirst')) + '</button>' +
      foot());
    document.getElementById('go').onclick = finish;
    bindSearch(function (it) {
      if (it.id === current.pack.id) return t('isTarget');
      if (current.rec.picks.some(function (q) { return q.id === it.id; })) return t('already');
      return '';
    }, function (it) {
      if (current.rec.picks.length >= 5) return;
      current.rec.picks.push(slim(it));
      save();
      drawPlay(it.id);
      // the fifth pick ends the sheet: show the results after a short beat
      if (current.rec.picks.length >= 5) { var c5 = current; setTimeout(function () { if (current === c5 && !c5.rec.done) finish(); }, 700); }
      else focusInput();
    });
  }
  function slim(it) { return { id: it.id, name: it.name, hi: it.hi, a1: it.a1, cc: it.cc, lat: it.lat, lon: it.lon }; }
  function focusInput() { var i = document.getElementById('q'); if (i && !i.disabled) i.focus(); }

  function bindSearch(reason, choose) {
    var input = document.getElementById('q'), list = document.getElementById('sug'), msg = document.getElementById('qmsg');
    if (!input) return;
    var items = [], active = -1, token = 0, timer = null;
    function close() { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; }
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
    function pick(i) {
      var it = items[i];
      if (!it || reason(it)) return;
      close();
      choose(it);
    }
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var v = input.value, my = ++token;
      msg.textContent = '';
      timer = setTimeout(function () {
        search(v, inIndia(current.mode)).then(function (res) {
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
      else if (e.key === 'Enter') { if (active >= 0) pick(active); e.preventDefault(); }
      else if (e.key === 'Escape') close();
    });
    input.addEventListener('blur', function () { setTimeout(close, 150); });
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) { var li = e.target.closest('li'); if (li) pick(+li.dataset.i); });
  }

  function finish() {
    var c = current, rec = c.rec;
    if (!rec.picks.length || rec.done) return;
    var s = scorePicks(c.pack, rec.picks);
    rec.score = s.total; rec.done = true; rec.practice = c.practice;
    rec.at = Date.now();
    save();
    viewResults(true);
  }

  /* ---- Relay play */
  function lastPlace() {
    var c = current, h = c.rec.hops;
    return h.length ? h[h.length - 1].p : { id: c.pack.id, name: c.pack.name, hi: c.pack.hi, a1: c.pack.a1, cc: c.pack.cc, lat: c.pack.lat, lon: c.pack.lon };
  }
  function hopRow(h, i) {
    return '<li><span><span class="pn">' + esc(placeName(h.p)) + '</span><span class="pr">' + esc(t('hopN', { n: num(i + 1) })) + ' · ' + esc(fmtKm(h.d)) + ' ' + esc(t('km')) + '</span></span>' +
      '<span class="hp">' + sq(h.pts) + esc(t('ptsN', { n: num(h.pts) })) + '</span></li>';
  }
  function drawRelay(newId, note) {
    var last = newId && current.rec.hops.length ? current.rec.hops[current.rec.hops.length - 1] : null;
    var c = current, rec = c.rec, from = lastPlace(), s = relayScore(rec);
    var list = rec.hops.map(function (h, i) { return hopRow(h, i); }).reverse().join('');
    render(header() +
      '<p class="lede">' + esc(t('nameNear', { place: placeName(from) })) +
      '<small>' + esc(t('relayRules', { max: num(MAX_HOPS) })) + '</small></p>' +
      relayChart(c.pack, rec, { newId: newId }) +
      (last ? '<p class="lasthop" role="status">' + sq(last.pts) + '<span>' + esc(t('lastHop', { place: placeName(last.p), km: fmtKm(last.d), pts: num(last.pts) })) + '</span></p>' : '') +
      '<div class="baton"><span class="eyebrow">' + esc(t('batonAt')) + '</span><b>' + esc(placeName(from)) + '</b>' +
      '<span class="tallyline">' + esc(t('hopOf', { n: num(s.hops + 1), max: num(MAX_HOPS) })) + ' · ' + esc(num(s.total)) + ' / ' + esc(num(MAX_HOPS * 100)) + ' · ' + esc(t('kmN', { km: fmtKm(s.km) })) + '</span></div>' +
      inputField(false, note || '') +
      (list ? '<ol class="hops">' + list + '</ol>' : '') +
      foot());
    bindSearch(function (it) {
      if (it.id === c.pack.id || rec.hops.some(function (h) { return h.p.id === it.id; })) return t('inRelay');
      return '';
    }, function (it) {
      var p = slim(it), prev = lastPlace();
      var d = G.dist(prev.lat, prev.lon, p.lat, p.lon);
      var rank = hopRank(c.refs, prev, p, d), pts = G.hop(rank);
      rec.hops.push({ p: p, d: d, rank: rank, pts: pts });
      save();
      if (rec.hops.length >= MAX_HOPS) { endRelay('full'); return; }
      drawRelay(p.id);
      focusInput();
    });
  }
  function endRelay(how) {
    var c = current, rec = c.rec;
    rec.end = how;
    rec.score = relayScore(rec).total; rec.done = true; rec.practice = c.practice;
    rec.at = Date.now();
    save();
    viewResults(true);
  }

  /* ---- results (both games) */
  function viewResults(reveal) {
    var c = current, p = c.pack, rec = c.rec, relay = c.game === 'relay';
    var s = relay ? null : scorePicks(p, rec.picks);
    var total = relay ? relayScore(rec).total : s.total, max = relay ? MAX_HOPS * 100 : 500;
    var b = band(total, max);
    var standing = c.practice ? t('practiceRun') : '';
    var key = '<div class="key"><span><svg aria-hidden="true" width="12" height="12"><path d="M6 1L11 10H1Z" fill="none" stroke="var(--ink)" stroke-width="1.4"/></svg>' + esc(t(relay ? 'keyStart' : 'keyTarget')) + '</span>' +
      '<span><svg aria-hidden="true" width="10" height="10"><circle cx="5" cy="5" r="4" fill="var(--brick)"/></svg>' + esc(t('keyPick')) + '</span>' +
      (relay ? (rec.broke ? '<span><svg aria-hidden="true" width="10" height="10"><path d="M1 1L9 9M9 1L1 9" stroke="var(--brick)" stroke-width="1.6"/></svg>' + esc(t('keyBreak')) + '</span>' : '')
        : '<span><svg aria-hidden="true" width="10" height="10"><circle cx="5" cy="5" r="3.5" fill="none" stroke="var(--muted)" stroke-width="1.2"/></svg>' + esc(t('keyMissed')) + '</span>') + '</div>';

    var body;
    if (relay) {
      var rs = relayScore(rec), from = { name: p.name, hi: p.hi };
      var endLine = rec.hops.length >= MAX_HOPS ? t('relayFull', { n: num(MAX_HOPS) }) : t('relayStopped', { place: placeName(lastPlace()) });
      var all = rec.hops.slice();
      body = '<p class="endline">' + esc(endLine) + '</p>' +
        '<p class="squares" aria-hidden="true">' + rec.hops.map(function (h) { return sq(h.pts); }).join('') + '</p>' +
        '<div class="stats"><span><b>' + esc(num(rs.hops)) + '</b>' + esc(t('hops')) + '</span><span><b>' + esc(t('kmN', { km: fmtKm(rs.km) })) + '</b>' + esc(t('covered')) + '</span></div>' +
        '<section class="section"><span class="eyebrow">' + esc(t('relayPath')) + '</span><ol class="hops">' +
        '<li class="start"><span><span class="pn">' + esc(placeName(from)) + '</span><span class="pr">' + esc(t('start')) + '</span></span><span class="hp"></span></li>' +
        all.map(function (h, i) { return hopRow(h, i); }).join('') + '</ol></section>';
    } else {
      body = '<table class="tally"><thead><tr><th>' + esc(t('place')) + '</th><th class="n">' + esc(t('distance')) + '</th><th class="n">' + esc(t('pts')) + '</th></tr></thead><tbody>' +
        s.rows.map(function (r) {
          return '<tr><td>' + esc(placeName(r.p)) + '<small>' + esc(regionName(r.p.a1, r.p.cc, c.mode)) + '</small></td><td class="n">' + esc(fmtKm(r.d)) + ' ' + esc(t('km')) + '<small>' + esc(t('closerN', { n: num(r.rank) })) + '</small></td><td class="n p">' + esc(num(r.pts)) + '</td></tr>';
        }).join('') + '</tbody></table>' +
        '<p class="note">' + esc(t('rankNote', { pop: fmtPop(meta.referencePopulation || 100000), place: placeName(p) })) + ' ' +
        esc(t('ringsNote', { km: RINGS.map(function (m) { return fmtKm(ringFor(p.near, m)); }).join(', ') })) + '</p>';
      var picked = {};
      rec.picks.forEach(function (q) { picked[q.id] = 1; });
      var missed = p.near.filter(function (n) { return !picked[n[0]]; }).slice(0, 5);
      body += '<section class="section"><span class="eyebrow">' + esc(t('missed')) + '</span><ul class="missed">' +
        missed.map(function (n) { return '<li>' + esc(placeName({ name: n[1], hi: n[2] })) + ' <span>' + esc(fmtKm(n[6])) + ' ' + esc(t('km')) + '</span></li>'; }).join('') + '</ul></section>';
    }

    var html = header() + (relay ? relayChart(p, rec, { reveal: reveal }) : radiusChart(p, s.rows, { results: true, reveal: reveal })) + key +
      '<section class="section"><span class="eyebrow">' + esc(t('score')) + '</span>' +
      '<div class="big"><b>' + esc(num(total)) + '</b><span>' + esc(t('ofMax', { max: num(max) })) + '</span></div>' +
      meter(total, max) + '</section>' +
      '<div class="band" id="band">' + bandHtml(b, standing) + '</div>' + body +
      '<section class="section"><span class="eyebrow">' + esc(t('share')) + '</span><img class="card" id="card" alt=""><div class="btnrow">' +
      '<button class="btn primary" id="share">' + esc(t('share')) + '</button><button class="btn" id="copy">' + esc(t('copy')) + '</button><a class="btn" id="save" download="' + c.game + '.png">' + esc(t('saveImg')) + '</a></div></section>' +
      '<section class="section"><span class="eyebrow">' + esc(t('bands')) + '</span><div class="bandkey" id="bandkey">' + bandKey(b, max) + '</div></section>' +
      '<div class="btnrow">' + (c.practice ? '' : '<a class="btn" href="#practice-' + c.mode + '">' + esc(t('practiceAgain')) + '</a>') +
      '<a class="btn" href="#' + c.game + '">' + esc(t(c.game)) + '</a><a class="btn" href="#">' + esc(t('allGames')) + '</a></div>' +
      (c.practice ? '' : '<p class="note">' + esc(t('nextSheet')) + '</p>') + foot();
    render(html);
    var needle = app.querySelector('.needle');
    if (needle) {
      var ang = needle.getAttribute('data-angle');
      var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!reveal || reduce) needle.style.transform = 'rotate(' + ang + 'deg)';
      else requestAnimationFrame(function () { requestAnimationFrame(function () { needle.style.transform = 'rotate(' + ang + 'deg)'; }); });
    }
    var info = shareInfo();
    drawCard(info);
    document.getElementById('share').onclick = function () { doShare(); };
    document.getElementById('copy').onclick = function () { copyText(shareText(shareInfo()), this); };
  }
  function bandHtml(b, standing) {
    if (!b) return standing ? '<span></span><p>' + esc(standing) + '</p>' : '';
    return '<span class="sw" style="background:' + b.color + '" aria-hidden="true"></span>' +
      '<span class="bn" style="color:' + b.color + '">' + esc(lang === 'hi' ? b.hi : b.en) + ' <span class="hi" lang="' + (lang === 'hi' ? 'en' : 'hi') + '">' + esc(lang === 'hi' ? b.en : b.hi) + '</span></span>' +
      '<p>' + esc(standing) + '</p>';
  }
  function bandKey(mine, max) {
    return TX.bands.slice().reverse().map(function (b) {
      var me = mine === b;
      return '<span class="sw" style="background:' + b.color + '" aria-hidden="true"></span><span' + (me ? ' class="me"' : '') + '>' + esc(lang === 'hi' ? b.hi : b.en) + '</span><span class="r">' + esc(bandRange(b, max)) + '</span>';
    }).join('');
  }

  function shareInfo() {
    var c = current, rec = c.rec, relay = c.game === 'relay';
    var info = {
      game: c.game, gameName: t(c.game), area: area(c.mode), modeName: t(area(c.mode)), date: fmtDate(c.iso), band: null, practice: c.practice,
      url: C.shareUrl || (location.origin + location.pathname)
    };
    if (relay) {
      var rs = relayScore(rec);
      info.score = rs.total; info.max = MAX_HOPS * 100;
      info.pts = rec.hops.map(function (h) { return h.pts; });
      info.hopsText = hopsText(rs.hops);
      info.kmText = t('kmN', { km: fmtKm(rs.km) });
    } else {
      var s = scorePicks(c.pack, rec.picks);
      info.score = s.total; info.max = 500;
      info.pts = [0, 1, 2, 3, 4].map(function (i) { return s.rows[i] ? s.rows[i].pts : null; });
    }
    info.band = band(info.score, info.max);
    return info;
  }
  // e.g.  📡 Radius 🇮🇳 India · 13 Dec 2026
  //       🟩🟩🟨🟧🟥
  //       305/500 · Surveyor
  function shareText(i) {
    var line3 = num(i.score) + '/' + num(i.max) + (i.game === 'relay' ? ' · ' + i.kmText : '') +
      (i.band ? ' · ' + (lang === 'hi' ? i.band.hi : i.band.en) : '') + (i.practice ? ' · ' + t('practice') : '');
    return GAME_ICON[i.game] + ' ' + i.gameName + ' ' + AREA_ICON[i.area] + ' ' + i.modeName + ' · ' + i.date + '\n' +
      squares(i.pts) + '\n' + line3 + '\n' + i.url;
  }
  var cardCanvas = null;
  function drawCard(info) {
    fontsReady().then(function () {
      cardCanvas = shareCard(info);
      var url = cardCanvas.toDataURL('image/png');
      var img = document.getElementById('card'), a = document.getElementById('save');
      if (img) { img.src = url; img.alt = shareText(info).split('\n').slice(0, 3).join(', '); }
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
  function doShare() {
    var info = shareInfo(), text = shareText(info);
    var btn = document.getElementById('share');
    if (!navigator.share) { copyText(text, btn); return; }
    var go = function (files) {
      var data = { text: text };
      if (files && navigator.canShare && navigator.canShare({ files: files })) data.files = files;
      navigator.share(data).catch(function (e) { if (!e || e.name !== 'AbortError') copyText(text, btn); });
    };
    if (cardCanvas && cardCanvas.toBlob) cardCanvas.toBlob(function (blob) { go(blob ? [new File([blob], current.game + '.png', { type: 'image/png' })] : null); });
    else go(null);
  }

  /* ------------------------------------------------------------ router */
  function route() {
    var h = location.hash.replace(/^#\/?/, '');
    var m = /^(play|practice)-((?:relay-)?(?:india|world))(?:-(\d{4}-\d{2}-\d{2}))?$/.exec(h);
    var ti = todayIndex(), today = dateOf(ti);
    if (m && m[1] === 'play') {
      var iso = m[3] || today, idx = indexOf(iso);
      if (idx >= ti || idx < 0) { if (m[3]) { location.replace('#play-' + m[2]); return; } iso = today; }
      viewPlay(m[2], iso, iso !== today);
    } else if (m && m[1] === 'practice') {
      viewPractice(m[2]);
    } else if (h === 'radius' || h === 'relay') {
      viewGame(h);
    } else {
      viewHub();
    }
    countVisit(m ? (m[2].indexOf('relay-') === 0 ? 'relay' : 'radius') : (h === 'radius' || h === 'relay') ? h : '');
  }

  render('<p class="loading">' + esc(t('loading')) + '</p>');
  boot().then(function (a) {
    cache.__regions = a[1];
    window.addEventListener('hashchange', route);
    route();
  }, function () { render('<p>' + esc(t('loadFail')) + '</p>'); });
})();
