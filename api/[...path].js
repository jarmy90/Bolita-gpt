// api/[...path].js
// BOLITA API for Vercel (Serverless Node.js) — v6
// Goal: Never fail silently. If RapidAPI key is invalid/missing, return clear diagnostics.
// Compatible with the existing BOLITA index.html diagnostics UI.

const UPSTREAM_BASE = 'https://api.sofascore.com/api/v1';
const RAPID_HOST = process.env.RAPIDAPI_HOST || 'sportapi7.p.rapidapi.com';
const RAPID_KEY = process.env.RAPIDAPI_KEY || '';

const COMMON_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'https://www.sofascore.com/',
  'Accept': 'application/json',
  'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8'
};

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

function isWithinUpcomingWindow(kickoffMs) {
  if (!kickoffMs) return false;
  const now = Date.now();
  return kickoffMs >= now - 30 * 60 * 1000 && kickoffMs <= now + 12 * 60 * 60 * 1000;
}

function clampInt(v, lo, hi, dflt) {
  const n = parseInt(String(v ?? ''), 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

function sendJson(res, data, status = 200, cacheSec = 30) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (status === 200 && cacheSec > 0) {
    res.setHeader('Cache-Control', `s-maxage=${cacheSec}, stale-while-revalidate=60`);
  } else {
    res.setHeader('Cache-Control', 'no-store');
  }
  return res.status(status).json(data);
}

async function fetchText(url, headers, timeoutMs = 12000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort('timeout'), timeoutMs);
  try {
    const r = await fetch(url, { headers, signal: controller.signal });
    const text = await r.text().catch(() => '');
    return { ok: r.ok, status: r.status, text };
  } finally {
    clearTimeout(t);
  }
}

function tryJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

async function sofaGet(path) {
  const url = `${UPSTREAM_BASE}${path}`;
  const r = await fetchText(url, COMMON_HEADERS, 12000);
  return { http: r.status, json: tryJson(r.text), text: r.text };
}

async function rapidGet(endpoint) {
  if (!RAPID_KEY) {
    return { http: 0, json: { error: 'RAPIDAPI_KEY missing' }, text: 'RAPIDAPI_KEY missing' };
  }
  const url = `https://${RAPID_HOST}${endpoint}`;
  const headers = {
    'X-RapidAPI-Host': RAPID_HOST,
    'X-RapidAPI-Key': RAPID_KEY,
    'Accept': 'application/json',
    'User-Agent': 'Mozilla/5.0'
  };
  const r = await fetchText(url, headers, 12000);
  return { http: r.status, json: tryJson(r.text), text: r.text };
}

function normalizeSofaEvent(ev, sport, isLive) {
  const hS = ev.homeScore || {};
  const aS = ev.awayScore || {};

  const score = {
    home: String(hS.current ?? hS.display ?? '0'),
    away: String(aS.current ?? aS.display ?? '0'),
    setsHome: [],
    setsAway: [],
    pointH: hS.point ?? '',
    pointA: aS.point ?? ''
  };

  if (sport === 'tennis') {
    for (let i = 1; i <= 5; i++) {
      const k = `period${i}`;
      if (hS[k] !== undefined) {
        score.setsHome.push(String(hS[k]));
        score.setsAway.push(String(aS[k] ?? '0'));
      }
    }
  }

  const statusType = String(ev.status?.type || '').toLowerCase();
  const finalized = statusType === 'finished' || statusType === 'ended';

  return {
    home: ev.homeTeam?.name || 'Home',
    away: ev.awayTeam?.name || 'Away',
    tournament: ev.tournament?.name || '',
    status: ev.status?.description || (isLive ? 'Live' : 'Upcoming'),
    isLive: isLive && !finalized,
    kickoffMs: ev.startTimestamp ? ev.startTimestamp * 1000 : null,
    sport,
    eid: `sofa_${ev.id}`,
    sofaId: ev.id,
    score
  };
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return sendJson(res, null, 204, 0);

  // Route from catch-all /api/<...>
  const segs = req.query.path || [];
  const route = '/' + (Array.isArray(segs) ? segs.join('/') : String(segs)).toLowerCase();

  // Root
  if (route === '/' || route === '/api') {
    return sendJson(res, {
      ok: true,
      message: 'BOLITA API v6 (Vercel) ✅',
      upstream: UPSTREAM_BASE,
      rapidapi_host: RAPID_HOST,
      rapidapi_key: RAPID_KEY ? 'present' : 'missing',
      endpoints: [
        '/api/test',
        '/api/debug',
        '/api/tennis/live?limit=100',
        '/api/football/live?limit=100',
        '/api/tennis/upcoming',
        '/api/football/upcoming',
        '/api/tennis/pbp/<eventId>'
      ]
    }, 200, 0);
  }

  if (route === '/test') {
    return sendJson(res, {
      ok: true,
      time: new Date().toISOString(),
      upstream: UPSTREAM_BASE,
      rapidapi_host: RAPID_HOST,
      rapidapi_key: RAPID_KEY ? 'present' : 'missing'
    }, 200, 0);
  }

  // DEBUG (compatible with your existing UI's testAPIDiagnostics)
  if (route === '/debug') {
    const today = todayUTC();
    const results = {};

    // Native checks
    const tn = await sofaGet('/sport/tennis/events/live');
    const fn = await sofaGet('/sport/football/events/live');
    results.sofa_native_live_tennis = tn.http === 200 ? tn.json : { error: `HTTP ${tn.http}`, message: (tn.text || '').slice(0, 200) };
    results.sofa_native_live_football = fn.http === 200 ? fn.json : { error: `HTTP ${fn.http}`, message: (fn.text || '').slice(0, 200) };

    // Rapid checks
    const tr = await rapidGet('/api/v1/sport/tennis/events/live');
    const fr = await rapidGet('/api/v1/sport/football/events/live');
    results.sportapi7_live_tennis = tr.http === 200 ? tr.json : { error: `HTTP ${tr.http}`, message: (tr.text || '').slice(0, 200), json: tr.json };
    results.sportapi7_live_football = fr.http === 200 ? fr.json : { error: `HTTP ${fr.http}`, message: (fr.text || '').slice(0, 200), json: fr.json };

    // Return
    return sendJson(res, {
      success: true,
      today,
      keyUsed: RAPID_KEY ? (RAPID_KEY.slice(0, 6) + '...' + RAPID_KEY.slice(-4)) : 'missing',
      results
    }, 200, 0);
  }

  // Live
  if (route === '/tennis/live' || route === '/football/live') {
    const sport = route.includes('tennis') ? 'tennis' : 'football';
    const limit = clampInt(req.query.limit, 1, 250, 80);
    const sourcePref = String(req.query.source || '').toLowerCase(); // 'native' | 'rapid'

    let raw = null;
    let source = 'unknown';

    // Try preferred source first
    if (sourcePref === 'rapid') {
      const r = await rapidGet(`/api/v1/sport/${sport}/events/live`);
      if (r.http === 200 && Array.isArray(r.json?.events)) { raw = r.json.events; source = 'rapidapi'; }
      else return sendJson(res, { success: false, error: 'RapidAPI failed', rapid_http: r.http, rapid_body: r.json || r.text }, 502, 0);
    }

    if (sourcePref === 'native') {
      const n = await sofaGet(`/sport/${sport}/events/live`);
      if (n.http === 200 && Array.isArray(n.json?.events)) { raw = n.json.events; source = 'sofa_native'; }
      else return sendJson(res, { success: false, error: 'Sofa native failed', native_http: n.http, native_body: n.json || n.text }, 502, 0);
    }

    // Auto mode
    if (!raw) {
      const n = await sofaGet(`/sport/${sport}/events/live`);
      if (n.http === 200 && Array.isArray(n.json?.events)) {
        raw = n.json.events;
        source = 'sofa_native';
      } else {
        const r = await rapidGet(`/api/v1/sport/${sport}/events/live`);
        if (r.http === 200 && Array.isArray(r.json?.events)) {
          raw = r.json.events;
          source = 'rapidapi';
        } else {
          return sendJson(res, {
            success: false,
            error: 'No source available (native blocked and rapid failed)',
            native_http: n.http,
            native_body: n.json || (n.text || '').slice(0, 200),
            rapid_http: r.http,
            rapid_body: r.json || (r.text || '').slice(0, 200)
          }, 502, 0);
        }
      }
    }

    const events = raw.slice(0, limit).map(ev => normalizeSofaEvent(ev, sport, true));
    return sendJson(res, { success: true, source, count: events.length, events }, 200, 10);
  }

  // Upcoming
  if (route === '/tennis/upcoming' || route === '/football/upcoming') {
    const sport = route.includes('tennis') ? 'tennis' : 'football';
    const date = String(req.query.date || todayUTC());
    const limit = clampInt(req.query.limit, 1, 250, 80);

    const n = await sofaGet(`/sport/${sport}/scheduled-events/${date}`);
    let raw = (n.http === 200 && Array.isArray(n.json?.events)) ? n.json.events : null;
    let source = 'sofa_native';

    if (!raw) {
      const r = await rapidGet(`/api/v1/sport/${sport}/scheduled-events/${date}`);
      if (r.http === 200 && Array.isArray(r.json?.events)) {
        raw = r.json.events;
        source = 'rapidapi';
      } else {
        return sendJson(res, {
          success: false,
          error: 'Upcoming failed on both sources',
          native_http: n.http,
          native_body: n.json || (n.text || '').slice(0, 200),
          rapid_http: r.http,
          rapid_body: r.json || (r.text || '').slice(0, 200)
        }, 502, 0);
      }
    }

    raw = raw
      .filter(ev => {
        const st = ev.status?.type || ev.status?.code;
        return st === 'notstarted' || st === 0 || st === 'scheduled';
      })
      .filter(ev => isWithinUpcomingWindow(ev.startTimestamp ? ev.startTimestamp * 1000 : null))
      .sort((a,b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));

    const events = raw.slice(0, limit).map(ev => normalizeSofaEvent(ev, sport, false));
    return sendJson(res, { success: true, source, count: events.length, events }, 200, 30);
  }

  // PBP
  if (route.startsWith('/tennis/pbp/')) {
    const id = route.split('/')[3]?.replace('sofa_', '').trim();
    if (!id) return sendJson(res, { success: false, error: 'Missing event id' }, 400, 0);

    const n = await sofaGet(`/event/${id}/incidents`);
    if (n.http === 200 && n.json) {
      return sendJson(res, { success: true, source: 'sofa_native', eventId: id, incidents: n.json?.incidents || [] }, 200, 0);
    }

    const r = await rapidGet(`/api/v1/event/${id}/incidents`);
    if (r.http === 200 && Array.isArray(r.json?.incidents)) {
      return sendJson(res, { success: true, source: 'rapidapi', eventId: id, incidents: r.json.incidents }, 200, 0);
    }

    return sendJson(res, { success: false, error: 'PBP failed', native_http: n.http, native_body: n.json || n.text, rapid_http: r.http, rapid_body: r.json || r.text }, 502, 0);
  }

  return sendJson(res, { ok: false, error: 'Not found', route }, 404, 0);
};
