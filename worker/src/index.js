/* Radius score counter: a Cloudflare Worker with a D1 database.

   POST /api/submit  {mode, day, score, device}
        Records one total per device, mode and day (the first one counts),
        then returns {percentile, total}.
   GET  /api/rank?mode=india&day=2026-12-20&score=230
        Percentile of a score against that day's players, without recording.
   GET  /api/hist?mode=india&day=2026-12-20
        That day's histogram: {total, scores: {score: count}}.

   No accounts and no personal data: the device id is a random string made in
   the browser, stored here only as a salted hash and deleted after three days.
   Scores cannot be checked server-side, so the histogram trusts the browser. */

const MODES = new Set(['india', 'world', 'relay-india', 'relay-world']);
const IST_MS = 19800000, DAY_MS = 86400000;

function istDay(offset = 0) {
  return new Date(Math.floor((Date.now() + IST_MS) / DAY_MS) * DAY_MS + offset * DAY_MS).toISOString().slice(0, 10);
}
function cors(env, req) {
  const allowed = (env.ALLOWED_ORIGIN || '*').split(',').map(s => s.trim());
  const origin = req.headers.get('origin') || '';
  const allow = allowed.includes('*') ? '*' : (allowed.includes(origin) ? origin : allowed[0]);
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'origin'
  };
}
function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
}
async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function validDay(day, allowPast) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return false;
  if (allowPast) return day <= istDay(0);
  return day === istDay(0) || day === istDay(-1);
}
function validScore(s, mode) { return Number.isInteger(s) && s >= 0 && s <= (String(mode).indexOf('relay-') === 0 ? 1000 : 500); }

async function percentile(db, day, mode, score) {
  const r = await db.prepare(
    `SELECT COALESCE(SUM(n),0) AS total,
            COALESCE(SUM(CASE WHEN score < ?3 THEN n ELSE 0 END),0) AS below,
            COALESCE(SUM(CASE WHEN score = ?3 THEN n ELSE 0 END),0) AS equal
       FROM hist WHERE day = ?1 AND mode = ?2`).bind(day, mode, score).first();
  const total = r.total || 0;
  if (!total) return { percentile: 50, total: 0 };
  return { percentile: Math.round(1000 * (r.below + 0.5 * r.equal) / total) / 10, total };
}

export default {
  async fetch(req, env) {
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const url = new URL(req.url);
    try {
      if (url.pathname === '/api/submit' && req.method === 'POST') {
        let b;
        try { b = await req.json(); } catch { return json({ error: 'bad json' }, 400, h); }
        const { mode, day, score, device } = b || {};
        if (!MODES.has(mode) || !validDay(day, false) || !validScore(score, mode) ||
            typeof device !== 'string' || device.length < 8 || device.length > 64) {
          return json({ error: 'bad request' }, 400, h);
        }
        const dev = await sha256((env.SALT || 'radius') + '|' + device);
        const ins = await env.DB.prepare('INSERT OR IGNORE INTO plays (day, mode, device, score) VALUES (?1, ?2, ?3, ?4)')
          .bind(day, mode, dev, score).run();
        let counted = score;
        if (ins.meta && ins.meta.changes) {
          await env.DB.prepare('INSERT INTO hist (day, mode, score, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(day, mode, score) DO UPDATE SET n = n + 1')
            .bind(day, mode, score).run();
        } else {
          const row = await env.DB.prepare('SELECT score FROM plays WHERE day = ?1 AND mode = ?2 AND device = ?3').bind(day, mode, dev).first();
          if (row) counted = row.score;
        }
        return json({ ...(await percentile(env.DB, day, mode, counted)), score: counted }, 200, h);
      }
      if (url.pathname === '/api/rank' && req.method === 'GET') {
        const mode = url.searchParams.get('mode'), day = url.searchParams.get('day'), score = Number(url.searchParams.get('score'));
        if (!MODES.has(mode) || !validDay(day, true) || !validScore(score, mode)) return json({ error: 'bad request' }, 400, h);
        return json(await percentile(env.DB, day, mode, score), 200, h);
      }
      if (url.pathname === '/api/hist' && req.method === 'GET') {
        const mode = url.searchParams.get('mode'), day = url.searchParams.get('day');
        if (!MODES.has(mode) || !validDay(day, true)) return json({ error: 'bad request' }, 400, h);
        const rows = await env.DB.prepare('SELECT score, n FROM hist WHERE day = ?1 AND mode = ?2 ORDER BY score').bind(day, mode).all();
        const scores = {}; let total = 0;
        for (const r of rows.results || []) { scores[r.score] = r.n; total += r.n; }
        return json({ total, scores }, 200, h);
      }
      if (url.pathname === '/' || url.pathname === '/api') return json({ ok: true, today: istDay(0) }, 200, h);
      return json({ error: 'not found' }, 404, h);
    } catch (e) {
      return json({ error: 'server error' }, 500, h);
    }
  },

  async scheduled(event, env) {
    await env.DB.prepare('DELETE FROM plays WHERE day < ?1').bind(istDay(-3)).run();
  }
};
