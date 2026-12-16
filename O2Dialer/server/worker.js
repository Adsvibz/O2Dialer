// O2Dialer license server: Cloudflare Worker + D1 database (both free tier).
// One file. Paste it into a Worker, bind a D1 database named DB, add a secret ADMIN_TOKEN. See README.md.

const HEARTBEAT_SEC = 300;       // how often an app that is open reports in
const OFFLINE_UNLIMITED = 9999;  // offline_hours value that means "no limit"
let schemaReady = false;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS codes (
     code TEXT PRIMARY KEY, label TEXT, max_uses INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0,
     offline_hours INTEGER NOT NULL DEFAULT 0, can_import INTEGER NOT NULL DEFAULT 1, can_export INTEGER NOT NULL DEFAULT 1,
     expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS devices (
     id TEXT PRIMARY KEY, uid TEXT NOT NULL UNIQUE, name TEXT, model TEXT, app_version TEXT, os TEXT, note TEXT,
     code TEXT, token_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
     can_start INTEGER NOT NULL DEFAULT 1, can_import INTEGER NOT NULL DEFAULT 1, can_export INTEGER NOT NULL DEFAULT 1,
     offline_hours INTEGER NOT NULL DEFAULT 0,
     state TEXT, called INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
     calls_today INTEGER NOT NULL DEFAULT 0, answered_today INTEGER NOT NULL DEFAULT 0, campaigns INTEGER NOT NULL DEFAULT 0,
     last_seen INTEGER, last_validate INTEGER, last_campaign INTEGER, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS events (
     id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT, ts INTEGER NOT NULL, type TEXT NOT NULL, detail TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_events_device ON events(device_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS stats_daily (
     day TEXT NOT NULL, device_id TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
     answered INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (day, device_id))`,
  `CREATE INDEX IF NOT EXISTS idx_stats_day ON stats_daily(day)`,
];

async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  schemaReady = true;
}

// ------------------------------------------------------------------ helpers
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC_HEADERS } });
const now = () => Date.now();
const str = (v, max) => (typeof v === 'string' && v.length ? v.slice(0, max) : null);
const int = (v, lo, hi, dflt) => {
  if (v === null || v === undefined || v === '') return dflt;
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const flag = (v, dflt) => (v === undefined || v === null ? dflt : v ? 1 : 0);

async function readJson(req) {
  try { return (await req.json()) || {}; } catch { return {}; }
}
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O/1/I
function newCode() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  const c = [...a].map((b) => CODE_ALPHABET[b % 32]).join('');
  return `O2D-${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}`;
}
function normCode(s) {
  if (typeof s !== 'string') return null;
  let c = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c.startsWith('O2D')) c = c.slice(3);
  if (c.length !== 12) return null;
  return `O2D-${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}`;
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function bearer(req) {
  const h = req.headers.get('Authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}
const isAdmin = (req, env) => !!env.ADMIN_TOKEN && safeEqual(bearer(req), String(env.ADMIN_TOKEN));

async function deviceAuth(req, env) {
  const t = bearer(req);
  if (t.length < 32) return null;
  return await env.DB.prepare('SELECT * FROM devices WHERE token_hash=?').bind(await sha256Hex(t)).first();
}
async function logEvent(env, deviceId, type, detail) {
  await env.DB.prepare('INSERT INTO events (device_id, ts, type, detail) VALUES (?,?,?,?)')
    .bind(deviceId ?? null, now(), type, detail ? String(detail).slice(0, 200) : null).run();
  if (deviceId && Math.random() < 0.05) {
    await env.DB.prepare('DELETE FROM events WHERE device_id=? AND id NOT IN (SELECT id FROM events WHERE device_id=? ORDER BY id DESC LIMIT 200)')
      .bind(deviceId, deviceId).run();
  }
}
// Admin message shown inside the app. Stored in settings as JSON. The app parses
// { id, text }; every other field below is additive and an older build ignores it.
async function rawAppMessage(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key='app_message'").first();
    if (!row || !row.value) return null;
    const m = JSON.parse(row.value);
    return m && m.text ? m : null;
  } catch { return null; }
}
// What a given device is allowed to see right now: target match, window, on/off.
function messageFor(m, dev) {
  if (!m || !m.text) return null;
  if (Number(m.enabled) === 0) return null;
  const t = now();
  const st = Number(m.starts_at) || 0;
  const en = Number(m.ends_at) || 0;
  if (st && t < st) return null;
  if (en && t > en) return null;
  const target = m.target && m.target !== '*' ? String(m.target) : '*';
  if (target !== '*' && (!dev || dev.id !== target)) return null;
  const out = { id: Number(m.id) || 0, text: String(m.text) };
  if (m.tone) out.tone = String(m.tone);
  if (m.button_label) out.button_label = String(m.button_label);
  if (m.button_url) out.button_url = String(m.button_url);
  if (Number(m.show_sec) > 0) out.show_sec = Number(m.show_sec);
  return out;
}
async function getAppMessage(env, dev) { return messageFor(await rawAppMessage(env), dev); }

// settings live in the same key/value table; app_message is the only reserved key
const SETTING_KEYS = ['default_validity_days', 'default_max_uses', 'default_offline_hours',
  'maintenance', 'heartbeat_sec', 'notice_def_tone', 'notice_def_show_sec'];
async function readSettings(env) {
  const rows = (await env.DB.prepare("SELECT key, value FROM settings WHERE key <> 'app_message'").all()).results;
  const o = {};
  for (const r of rows) {
    const v = String(r.value);
    const n = Number(v);
    o[r.key] = v !== '' && Number.isFinite(n) ? n : v;
  }
  return o;
}
async function settingNum(env, key, dflt) {
  const v = (await readSettings(env))[key];
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? n : dflt;
}
async function heartbeatSec(env) {
  try { return int(await settingNum(env, 'heartbeat_sec', HEARTBEAT_SEC), 30, 3600, HEARTBEAT_SEC); } catch { return HEARTBEAT_SEC; }
}
async function maintenanceOn(env) {
  try { return Number(await settingNum(env, 'maintenance', 0)) === 1; } catch { return false; }
}

const policyOf = async (d, env) => ({
  status: d.status,
  can_start: !!d.can_start && !(await maintenanceOn(env)),
  can_import: !!d.can_import,
  can_export: !!d.can_export,
  offline_hours: d.offline_hours,
  heartbeat_sec: await heartbeatSec(env),
  server_time: now(),
  message: await getAppMessage(env, d),
});

// ------------------------------------------------------------------ device API
async function activate(req, env) {
  const b = await readJson(req);
  const code = normCode(b.code);
  const uid = str(b.uid, 64);
  if (!code || !uid) return json({ error: 'bad_request' }, 400);
  const ts = now();
  const existing = await env.DB.prepare('SELECT * FROM devices WHERE uid=?').bind(uid).first();
  const c = await env.DB.prepare('SELECT * FROM codes WHERE code=?').bind(code).first();
  if (!c || c.revoked || (c.expires_at && c.expires_at < ts)) {
    await logEvent(env, existing ? existing.id : null, 'activate_denied', 'invalid code');
    return json({ error: 'invalid_code' }, 403);
  }
  const model = str(b.model, 60);
  const os = str(b.os, 30);
  const app = str(b.app, 20);
  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);

  if (existing) {
    // Known device activating again (reinstall, new token): no extra use is consumed.
    if (existing.status !== 'active') return json({ error: 'suspended' }, 403);
    await env.DB.prepare('UPDATE devices SET token_hash=?, model=?, app_version=?, os=?, last_seen=? WHERE id=?')
      .bind(tokenHash, model, app, os, ts, existing.id).run();
    await logEvent(env, existing.id, 'reactivated_on_device', null);
    return json({ device_id: existing.id, token, policy: await policyOf(existing, env) });
  }

  const used = await env.DB.prepare(
    'UPDATE codes SET uses=uses+1 WHERE code=? AND revoked=0 AND uses<max_uses AND (expires_at IS NULL OR expires_at>?)'
  ).bind(code, ts).run();
  if (!used.meta || !used.meta.changes) {
    await logEvent(env, null, 'activate_denied', 'code fully used');
    return json({ error: 'code_used' }, 403);
  }
  const id = 'd_' + randomHex(6);
  await env.DB.prepare(
    `INSERT INTO devices (id, uid, name, model, app_version, os, code, token_hash, status, can_start, can_import, can_export,
       offline_hours, last_seen, created_at) VALUES (?,?,?,?,?,?,?,?, 'active', 1, ?, ?, ?, ?, ?)`
  ).bind(id, uid, str(b.name, 60) || model || 'Android', model, app, os, code, tokenHash,
    c.can_import, c.can_export, c.offline_hours, ts, ts).run();
  await logEvent(env, id, 'activated', code);
  const dev = await env.DB.prepare('SELECT * FROM devices WHERE id=?').bind(id).first();
  return json({ device_id: id, token, policy: await policyOf(dev, env) });
}

async function validate(req, env) {
  const dev = await deviceAuth(req, env);
  if (!dev) return json({ error: 'unauthorized' }, 401);
  const b = await readJson(req);
  const ts = now();
  await env.DB.prepare('UPDATE devices SET last_seen=?, last_validate=?, app_version=COALESCE(?, app_version), state=COALESCE(?, state) WHERE id=?')
    .bind(ts, ts, str(b.app, 20), str(b.state, 16), dev.id).run();
  if (dev.status !== 'active' || !dev.can_start) await logEvent(env, dev.id, 'validate_denied', dev.status);
  return json({ ok: dev.status === 'active' && !!dev.can_start && !(await maintenanceOn(env)), policy: await policyOf(dev, env) });
}

async function heartbeat(req, env) {
  const dev = await deviceAuth(req, env);
  if (!dev) return json({ error: 'unauthorized' }, 401);
  const b = await readJson(req);
  await env.DB.prepare(
    `UPDATE devices SET last_seen=?, app_version=COALESCE(?, app_version), state=?, called=?, total=?,
       calls_today=?, answered_today=?, campaigns=? WHERE id=?`
  ).bind(now(), str(b.app, 20), str(b.state, 16) || 'idle', int(b.called, 0, 1e7, 0), int(b.total, 0, 1e7, 0),
    int(b.calls_today, 0, 1e7, 0), int(b.answered_today, 0, 1e7, 0), int(b.campaigns, 0, 1e5, 0), dev.id).run();
  await recordDay(env, dev.id, b);
  return json({ ok: true, policy: await policyOf(dev, env) });
}

// Read-only poll for the app: just the message this device may see right now.
// No writes, no counters, no policy, and it never touches last_seen.
async function deviceMessage(req, env) {
  const dev = await deviceAuth(req, env);
  if (!dev) return json({ error: 'unauthorized' }, 401);
  return json({ message: await getAppMessage(env, dev) });
}

const EVENT_TYPES = ['campaign_start', 'campaign_end', 'app_open'];
async function deviceEvent(req, env) {
  const dev = await deviceAuth(req, env);
  if (!dev) return json({ error: 'unauthorized' }, 401);
  const b = await readJson(req);
  if (!EVENT_TYPES.includes(b.type)) return json({ error: 'bad_request' }, 400);
  if (b.type === 'campaign_start') await env.DB.prepare('UPDATE devices SET last_campaign=?, last_seen=? WHERE id=?').bind(now(), now(), dev.id).run();
  await logEvent(env, dev.id, b.type, str(b.detail, 200));
  return json({ ok: true });
}

// ------------------------------------------------------------------ admin API
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
async function recordDay(env, deviceId, b) {
  // Counters are a side record: nothing here may ever fail a heartbeat, because the
  // heartbeat is how a device learns its policy and its message.
  try {
    const calls = int(b.calls_today, 0, 1e7, 0);
    const answered = int(b.answered_today, 0, 1e7, 0);
    if (!calls && !answered) return;
    const day = dayKey(now());
    const row = await env.DB.prepare('SELECT calls, answered FROM stats_daily WHERE day=? AND device_id=?').bind(day, deviceId).first();
    if (row) {
      await env.DB.prepare('UPDATE stats_daily SET calls=?, answered=?, updated_at=? WHERE day=? AND device_id=?')
        .bind(Math.max(Number(row.calls) || 0, calls), Math.max(Number(row.answered) || 0, answered), now(), day, deviceId).run();
    } else {
      await env.DB.prepare('INSERT INTO stats_daily (day, device_id, calls, answered, updated_at) VALUES (?,?,?,?,?)')
        .bind(day, deviceId, calls, answered, now()).run();
    }
  } catch { /* ignore */ }
}
function dayFrom(p) {
  const d = new Date(); d.setUTCHours(0, 0, 0, 0);
  if (p === 'today') return dayKey(d.getTime());
  if (p === 'd7') return dayKey(d.getTime() - 6 * 86400000);
  if (p === 'd30') return dayKey(d.getTime() - 29 * 86400000);
  return '0000-01-01';
}
async function statsPeriods(env, devices) {
  const out = {};
  const starts = (await env.DB.prepare("SELECT ts FROM events WHERE type='campaign_start'").all()).results.map((r) => Number(r.ts) || 0);
  for (const p of ['today', 'd7', 'd30', 'all']) {
    const from = dayFrom(p);
    const row = await env.DB.prepare(
      'SELECT COALESCE(SUM(calls),0) AS calls, COALESCE(SUM(answered),0) AS answered, COUNT(DISTINCT device_id) AS active FROM stats_daily WHERE day >= ?'
    ).bind(from).first();
    const by = (await env.DB.prepare(
      'SELECT device_id AS id, SUM(calls) AS calls FROM stats_daily WHERE day >= ? GROUP BY device_id ORDER BY calls DESC LIMIT 5'
    ).bind(from).all()).results;
    const calls = Number(row && row.calls) || 0;
    const answered = Number(row && row.answered) || 0;
    const startMs = p === 'all' ? 0 : Date.parse(from + 'T00:00:00Z');
    out[p] = {
      calls, answered,
      rate: calls ? Math.round((answered / calls) * 100) : 0,
      active: Number(row && row.active) || 0,
      activations: devices.filter((d) => (Number(d.created_at) || 0) >= startMs).length,
      campaigns: starts.filter((ts) => ts >= startMs).length,
      by_device: by.map((b) => ({ id: b.id, calls: Number(b.calls) || 0 })),
    };
  }
  return out;
}
async function dailySeries(env) {
  const base = new Date(); base.setUTCHours(0, 0, 0, 0);
  const from = dayKey(base.getTime() - 13 * 86400000);
  const rows = (await env.DB.prepare(
    'SELECT day, SUM(calls) AS c, SUM(answered) AS a FROM stats_daily WHERE day >= ? GROUP BY day'
  ).bind(from).all()).results;
  const map = {};
  for (const r of rows) map[r.day] = { d: r.day, c: Number(r.c) || 0, a: Number(r.a) || 0 };
  const out = [];
  for (let i = 13; i >= 0; i--) {
    const k = dayKey(base.getTime() - i * 86400000);
    out.push(map[k] || { d: k, c: 0, a: 0 });
  }
  return out;
}

async function adminOverview(env) {
  const devices = (await env.DB.prepare(
    `SELECT id, uid, name, model, app_version, os, note, code, status, can_start, can_import, can_export, offline_hours,
       state, called, total, calls_today, answered_today, campaigns, last_seen, last_validate, last_campaign, created_at
     FROM devices ORDER BY COALESCE(last_seen, created_at) DESC`).all()).results;
  const codes = (await env.DB.prepare('SELECT * FROM codes ORDER BY created_at DESC LIMIT 300').all()).results;
  // the panel must open even if the counters cannot be read
  let stats = {}, daily = [];
  try { stats = await statsPeriods(env, devices); } catch { stats = {}; }
  try { daily = await dailySeries(env); } catch { daily = []; }
  let settings = {};
  try { settings = await readSettings(env); } catch { settings = {}; }
  return json({
    devices, codes,
    message: await rawAppMessage(env),
    settings, stats, daily,
    heartbeat_sec: await heartbeatSec(env),
    server_time: now(),
  });
}

async function adminSetSettings(req, env) {
  const b = await readJson(req);
  const sets = [];
  for (const k of SETTING_KEYS) {
    if (b[k] === undefined || b[k] === null) continue;
    const v = typeof b[k] === 'number' ? String(Math.trunc(b[k])) : String(b[k]).slice(0, 200);
    sets.push([k, v]);
  }
  if (!sets.length) return json({ error: 'nothing_to_update' }, 400);
  for (const [k, v] of sets) {
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"
    ).bind(k, v, now()).run();
  }
  return json({ ok: true, settings: await readSettings(env) });
}

const MESSAGE_TONES = ['info', 'strong', 'alert'];
async function adminSetMessage(req, env) {
  const b = await readJson(req);
  const text = str(typeof b.text === 'string' ? b.text.trim() : '', 500);
  if (!text) {
    await env.DB.prepare("DELETE FROM settings WHERE key='app_message'").run();
    await logEvent(env, null, 'message_cleared', 'by admin');
    return json({ ok: true, message: null });
  }
  // Only fields the caller actually sets are stored, so a plain {text} message keeps
  // exactly the { id, text } shape an app built from main already parses.
  const prev = (await rawAppMessage(env)) || {};
  const msg = { id: now(), text };
  const tone = MESSAGE_TONES.includes(b.tone) ? b.tone : (b.tone === undefined ? prev.tone : null);
  if (tone) msg.tone = tone;
  const showSec = int(b.show_sec, 0, 3600, b.show_sec === undefined ? (Number(prev.show_sec) || 0) : 0);
  if (showSec > 0) msg.show_sec = showSec;
  const bl = str(b.button_label, 30);
  const bu = str(b.button_url, 300);
  if (bl !== null) msg.button_label = bl;
  else if (prev.button_label) msg.button_label = String(prev.button_label);
  if (bu !== null) msg.button_url = bu;
  else if (prev.button_url) msg.button_url = String(prev.button_url);
  const st = int(b.starts_at, 0, 9e15, b.starts_at === undefined ? (Number(prev.starts_at) || 0) : 0);
  const en = int(b.ends_at, 0, 9e15, b.ends_at === undefined ? (Number(prev.ends_at) || 0) : 0);
  if (st > 0) msg.starts_at = st;
  if (en > 0) msg.ends_at = en;
  const target = str(b.target, 40);
  if (target && target !== '*') msg.target = target;
  else if (!target && prev.target && prev.target !== '*') msg.target = String(prev.target);
  const enabled = b.enabled === undefined ? (prev.enabled === undefined ? 1 : Number(prev.enabled)) : flag(b.enabled, 1);
  if (!enabled) msg.enabled = 0;
  await env.DB.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('app_message', ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"
  ).bind(JSON.stringify(msg), msg.id).run();
  await logEvent(env, null, 'message_sent', text);
  return json({ ok: true, message: msg });
}

async function adminCreateCodes(req, env) {
  const b = await readJson(req);
  const count = int(b.count, 1, 20, 1);
  const days = int(b.expires_days, 0, 3650, 0);
  const out = [];
  for (let i = 0; i < count; i++) {
    const code = newCode();
    await env.DB.prepare(
      'INSERT INTO codes (code, label, max_uses, offline_hours, can_import, can_export, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?)'
    ).bind(code, str(b.label, 60), int(b.max_uses, 1, 10000, 1), int(b.offline_hours, 0, OFFLINE_UNLIMITED, 0),
      flag(b.can_import, 1), flag(b.can_export, 1), days ? now() + days * 86400000 : null, now()).run();
    out.push(code);
  }
  return json({ codes: out });
}

async function adminCodeAction(req, env, action) {
  const b = await readJson(req);
  const code = normCode(b.code);
  if (!code) return json({ error: 'bad_request' }, 400);
  if (action === 'revoke') await env.DB.prepare('UPDATE codes SET revoked=? WHERE code=?').bind(flag(b.revoked, 1), code).run();
  else await env.DB.prepare('DELETE FROM codes WHERE code=?').bind(code).run();
  return json({ ok: true });
}

async function adminUpdateDevice(req, env) {
  const b = await readJson(req);
  const id = str(b.id, 40);
  if (!id) return json({ error: 'bad_request' }, 400);
  const dev = await env.DB.prepare('SELECT * FROM devices WHERE id=?').bind(id).first();
  if (!dev) return json({ error: 'not_found' }, 404);
  const sets = [];
  const vals = [];
  const put = (col, v) => { sets.push(`${col}=?`); vals.push(v); };
  if (b.name !== undefined) put('name', str(b.name, 60) || dev.name);
  if (b.note !== undefined) put('note', str(b.note, 200));
  if (b.status !== undefined && (b.status === 'active' || b.status === 'suspended')) put('status', b.status);
  if (b.can_start !== undefined) put('can_start', flag(b.can_start, 1));
  if (b.can_import !== undefined) put('can_import', flag(b.can_import, 1));
  if (b.can_export !== undefined) put('can_export', flag(b.can_export, 1));
  if (b.offline_hours !== undefined) put('offline_hours', int(b.offline_hours, 0, OFFLINE_UNLIMITED, 0));
  if (!sets.length) return json({ error: 'nothing_to_update' }, 400);
  await env.DB.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE id=?`).bind(...vals, id).run();
  if (b.status && b.status !== dev.status) await logEvent(env, id, b.status === 'suspended' ? 'suspended' : 'reactivated', 'by admin');
  else await logEvent(env, id, 'settings_changed', Object.keys(b).filter((k) => k !== 'id').join(','));
  return json({ ok: true });
}

async function adminDeleteDevice(req, env) {
  const b = await readJson(req);
  const id = str(b.id, 40);
  if (!id) return json({ error: 'bad_request' }, 400);
  await env.DB.prepare('DELETE FROM events WHERE device_id=?').bind(id).run();
  await env.DB.prepare('DELETE FROM devices WHERE id=?').bind(id).run();
  return json({ ok: true });
}

async function adminEvents(url, env) {
  const id = url.searchParams.get('device');
  const limit = int(url.searchParams.get('limit'), 1, 200, 60);
  const rows = id
    ? (await env.DB.prepare('SELECT ts, type, detail FROM events WHERE device_id=? ORDER BY id DESC LIMIT ?').bind(id, limit).all()).results
    : (await env.DB.prepare('SELECT device_id, ts, type, detail FROM events ORDER BY id DESC LIMIT ?').bind(limit).all()).results;
  return json({ events: rows });
}

// ------------------------------------------------------------------ router
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && (path === '/' || path === '/admin')) {
        return new Response(ADMIN_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...SEC_HEADERS } });
      }
      if (req.method === 'GET' && path === '/health') return json({ ok: true, time: now(), build: ADMIN_BUILD });
      if (!env.DB) return json({ error: 'database_not_bound' }, 500);
      await ensureSchema(env);

      if (req.method === 'POST') {
        if (path === '/api/activate') return await activate(req, env);
        if (path === '/api/validate') return await validate(req, env);
        if (path === '/api/heartbeat') return await heartbeat(req, env);
        if (path === '/api/event') return await deviceEvent(req, env);
      }
      if (req.method === 'GET' && path === '/api/message') return await deviceMessage(req, env);
      if (path.startsWith('/api/admin/')) {
        if (!isAdmin(req, env)) return json({ error: 'unauthorized' }, 401);
        if (req.method === 'GET' && path === '/api/admin/overview') return await adminOverview(env);
        if (req.method === 'GET' && path === '/api/admin/events') return await adminEvents(url, env);
        if (req.method === 'POST') {
          if (path === '/api/admin/codes') return await adminCreateCodes(req, env);
          if (path === '/api/admin/codes/revoke') return await adminCodeAction(req, env, 'revoke');
          if (path === '/api/admin/codes/delete') return await adminCodeAction(req, env, 'delete');
          if (path === '/api/admin/message') return await adminSetMessage(req, env);
          if (path === '/api/admin/settings') return await adminSetSettings(req, env);
          if (path === '/api/admin/devices/update') return await adminUpdateDevice(req, env);
          if (path === '/api/admin/devices/delete') return await adminDeleteDevice(req, env);
        }
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: 'server_error', detail: String((e && e.message) || e).slice(0, 200) }, 500);
    }
  },
};

// ------------------------------------------------------------------ admin dashboard (Arabic, RTL)
const ADMIN_BUILD = 'v10.2 2026-12-16';
const ADMIN_HTML = `<!doctype html>
<html lang="ar" dir="rtl"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<script>try{if(localStorage.getItem('o2admin.lang')==='en'){document.documentElement.lang='en';document.documentElement.dir='ltr'}}catch(e){}</script>
<meta name="admin-build" content="v10.2 2026-12-16">
<title>O2Dialer — لوحة التحكم</title>
<style>
:root{
  --bg:#F4F4F5; --card:#FFFFFF; --ink:#1C1C1E; --muted:#8A8A8E; --faint:#B9B9BE;
  --line:rgba(0,0,0,.08); --red:#D70012;
  --r:18px; --en:ui-monospace,SFMono-Regular,Menlo,monospace;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,BlinkMacSystemFont,"SF Arabic","Segoe UI",Tahoma,sans-serif;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
.hide{display:none!important}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
input,select,textarea{font:inherit;color:inherit}
h1,h2,h3,p{margin:0}

/* ---------- login ---------- */
.login-wrap{min-height:100dvh;display:grid;place-items:center;padding:24px}
.login{width:100%;max-width:376px;background:var(--card);border-radius:24px;padding:32px 26px;box-shadow:0 30px 70px -54px rgba(0,0,0,.5)}
.login .mark{width:46px;height:46px;border-radius:14px;background:#1C1C1E;color:#fff;display:grid;place-items:center;margin-bottom:24px}
.login .mark svg{width:23px;height:23px}
.login h1{font-size:24px;line-height:1.35;letter-spacing:-.3px;margin-bottom:8px}
.login .lead{color:var(--muted);font-size:14px;margin-bottom:30px;line-height:1.65}
.field{display:block;margin-bottom:18px}
.field label{display:block;font-size:12.5px;color:var(--muted);margin-bottom:4px}
.inp{width:100%;height:44px;border:0;border-bottom:1px solid var(--line);background:none;border-radius:0;padding:0;font-size:17px;outline:none;transition:border-color .18s}
.inp:focus{border-bottom-color:var(--ink)}
.inp.short{max-width:120px;text-align:end}
input[type=number]::-webkit-outer-spin-button,input[type=number]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
input[type=number]{-moz-appearance:textfield;appearance:textfield}
.inp::placeholder{color:var(--faint)}
textarea.inp{height:auto;padding:6px 0;min-height:76px;resize:vertical;line-height:1.65}
select.inp{appearance:none;padding-inline-end:20px;background-image:linear-gradient(45deg,transparent 50%,#8A8A8E 50%),linear-gradient(135deg,#8A8A8E 50%,transparent 50%);background-position:calc(0% + 10px) 50%,calc(0% + 15px) 50%;background-size:5px 5px,5px 5px;background-repeat:no-repeat}
.tokrow{display:flex;align-items:center;gap:14px}
.tokrow .inp{flex:1;min-width:0}
.tokbtn{flex:none;font-size:13.5px;color:var(--muted);padding:6px 0}
.tokmeta{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;margin-top:10px;font-size:12.5px;color:var(--muted);line-height:1.55}
.tokmeta #tokLen{white-space:nowrap;flex:none}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:52px;padding:0 24px;border-radius:15px;border:0;background:none;font-size:15.5px;font-weight:600;color:var(--ink)}
.btn.p{background:#1C1C1E;color:#fff}
.btn.wide{width:100%}
.btn:disabled{opacity:.5}
.btn.ghost{color:var(--muted);font-weight:500}
.btn.danger{color:var(--red);font-weight:500}
.btn.sm{height:42px;font-size:14px;padding:0 16px}
.err{display:flex;gap:9px;align-items:flex-start;color:var(--red);font-size:13.5px;line-height:1.55;margin-top:8px}
.err svg{width:16px;height:16px;flex:none;margin-top:3px}
.ldet{font-size:13px;color:#6B6B70;line-height:1.7;margin-top:10px}
.ldet code{font-family:var(--en);border-bottom:1px solid var(--line);padding-bottom:1px}
.build{display:block;text-align:center;margin-top:22px;font-size:11px;color:var(--faint)}
.spin{width:15px;height:15px;border-radius:50%;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;animation:sp .7s linear infinite;display:inline-block}
@keyframes sp{to{transform:rotate(360deg)}}

/* ---------- shell ---------- */
.shell{max-width:none;margin:0;padding:0 14px calc(40px + env(safe-area-inset-bottom))}
.topbar{display:flex;align-items:center;gap:12px;padding:22px 0 6px}
.brand{font-size:14.5px;font-weight:700;letter-spacing:.4px}
.live{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--muted)}
.dot{width:6px;height:6px;border-radius:50%;background:#1C1C1E;flex:none}
.dot.mid{background:var(--muted)}
.dot.dim{background:#C9C9CE}
.dot.ring{background:transparent;box-shadow:inset 0 0 0 1.4px #1C1C1E}
.spacer{flex:1}
.icon-btn{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;color:var(--ink);margin-inline-start:-6px}
.icon-btn svg{width:20px;height:20px;stroke-width:1.7}

.tabs{margin:6px -14px 0;padding:0 14px;overflow-x:auto;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tabs-in{position:relative;display:flex;gap:18px;width:max-content;padding:10px 0 16px}
.tab{font-size:14.5px;color:var(--muted);white-space:nowrap;position:relative;z-index:1}
.tab.on{color:var(--ink);font-weight:600}
#tabInk{position:absolute;bottom:10px;left:0;height:2px;border-radius:2px;background:var(--ink);opacity:0;transition:transform .36s cubic-bezier(.22,1.14,.36,1),width .36s cubic-bezier(.22,1.14,.36,1),opacity .18s}
#tabInk.on{opacity:1}

/* ---------- overview ---------- */
.statbar{display:flex;align-items:center;gap:18px;margin-top:26px;padding:0 4px;flex-wrap:wrap}
.statbar .seg{gap:18px}
.statbar .link{font-size:13.5px}
.statbar #statCustom{margin-inline-start:auto;color:var(--muted)}
.statbar #statCustom:hover{color:var(--ink)}
.stats{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);background:var(--card);border-radius:var(--r);padding:22px 4px;margin-top:12px}
.stat{position:relative;padding:2px 4px;border-radius:12px;transition:background .16s}
.stat:active{background:#F7F7F8}
.stat .chev{position:absolute;top:4px;inset-inline-end:6px;width:12px;height:12px;color:#D2D2D6;stroke-width:2.2}
.cbars{display:flex;align-items:flex-end;gap:3px;height:44px;margin:14px 0 4px}
.cbars i{flex:1;min-height:2px;background:#EBEBEE;border-radius:3px;display:block}
.cbars i.on{background:var(--ink)}
.cnote{font-size:12.5px;color:var(--muted);margin-top:2px}
.txb{display:block;flex:1;text-align:start;background:none;border:0;padding:0;font:inherit;color:inherit;cursor:pointer}
.txb b{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.txb span{display:block;font-size:12.5px;color:var(--muted);margin-top:2px}
.stat{text-align:center;position:relative;animation:vIn .42s cubic-bezier(.2,.8,.25,1) both;animation-delay:calc(var(--i,0) * 60ms)}
.stat+.stat::before{content:"";position:absolute;inset-inline-start:0;top:16%;height:68%;width:1px;background:var(--line)}
.stat b{display:block;font-size:24px;font-weight:600;letter-spacing:-.5px;font-variant-numeric:tabular-nums;line-height:1.15}
.stat span{display:block;font-size:11.5px;color:var(--muted);margin-top:4px;overflow-wrap:anywhere}
.sec{margin-top:42px}
.sec h2{font-size:13px;font-weight:600;color:var(--muted);margin-bottom:14px}
.list{background:var(--card);border-radius:var(--r);overflow:hidden}
.row{display:flex;align-items:center;gap:14px;width:100%;min-height:66px;padding:16px 20px;text-align:start;border-top:1px solid var(--line);animation:vIn .34s cubic-bezier(.2,.8,.25,1) both;animation-delay:calc(var(--i,0) * 34ms)}
.row:first-child{border-top:0}
.row .t{flex:1;min-width:0;font-size:16px;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .sub{display:block;font-size:12.5px;color:var(--muted);margin-top:3px;font-weight:400}
.row .chev{width:16px;height:16px;color:#CFCFD4;flex:none;stroke-width:1.8}
.row .mono{font-family:var(--en);font-size:15.5px;letter-spacing:.4px;direction:ltr;text-align:start}
.row .t.cell{display:flex;align-items:baseline;gap:10px;min-width:0;overflow:hidden}
.row .t.cell .mono{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .t.cell .lbl{flex:0 1 auto;font-size:12.5px;color:var(--muted);font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.empty{padding:30px 20px;text-align:center;color:var(--muted);font-size:14px;line-height:1.7}

/* ---------- toolbar (quiet) ---------- */
.bar{display:flex;align-items:center;gap:16px;margin:24px 0 6px}
.bar .grow{flex:1}
.link{font-size:14px;color:var(--muted);display:inline-flex;align-items:center;gap:6px}
.link.on{color:var(--ink)}
.link svg{width:14px;height:14px;stroke-width:1.8}
.searchline{display:flex;align-items:center;gap:10px;flex:1;min-width:0;border-bottom:1px solid var(--line);padding:6px 0 8px}
.searchline svg{width:17px;height:17px;color:var(--muted);flex:none;stroke-width:1.8}
.searchline input{border:0;background:none;outline:none;flex:1;min-width:0;font-size:15.5px}
.chiprow{display:flex;gap:20px;margin:10px 0 4px}
.addbtn{width:42px;height:42px;border-radius:50%;background:#1C1C1E;color:#fff;display:grid;place-items:center;flex:none}
.addbtn svg{width:19px;height:19px;stroke-width:2.2}

/* ---------- settings ---------- */
.set{display:flex;align-items:center;gap:16px;padding:20px;border-top:1px solid var(--line);animation:vIn .34s cubic-bezier(.2,.8,.25,1) both;animation-delay:calc(var(--i,0) * 34ms)}
.set:first-child{border-top:0}
.set .tx{flex:1;min-width:0}
.set .tx b{display:block;font-size:15.5px;font-weight:500}
.set .tx span{display:block;font-size:12.5px;color:var(--muted);margin-top:3px;line-height:1.6}
.set .inp{width:124px;flex:none;text-align:end;font-size:15.5px}
.set select.set-sel{width:auto;min-width:124px;max-width:60%}
.set .inp.num{text-align:end}
.sw{position:relative;display:inline-flex;flex:none}
.sw input{position:absolute;opacity:0;width:0;height:0}
.sw .tr{width:50px;height:30px;border-radius:99px;background:#E6E6E9;position:relative;transition:background .2s}
.sw .tr::after{content:"";position:absolute;top:2px;left:2px;width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.22);transition:transform .34s cubic-bezier(.34,1.56,.64,1)}
.sw input:checked+.tr{background:#1C1C1E}
.sw input:checked+.tr::after{transform:translateX(20px)}

/* ---------- sheet ---------- */
.sheet-bg{position:fixed;inset:0;background:rgba(0,0,0,.22);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);z-index:40;display:flex;align-items:flex-end;animation:fade .2s ease both}
.sheet{width:100%;max-width:620px;margin:0 auto;background:#fff;border-radius:24px 24px 0 0;padding:10px 0 calc(26px + env(safe-area-inset-bottom));max-height:92dvh;overflow:auto;animation:up .42s cubic-bezier(.22,1.16,.36,1) both}
.grab{width:36px;height:4px;border-radius:99px;background:#E4E4E7;margin:0 auto 16px}
.sheet-h{padding:2px 24px 16px}
.sheet-h h3{font-size:21px;letter-spacing:-.3px;line-height:1.35}
.sheet-h .sub{font-size:13px;color:var(--muted);margin-top:6px;display:flex;align-items:center;gap:8px}
.sheet-b{padding:0 24px}
.sheet-b .field{margin-bottom:16px}
.sheet-b .field:last-child{margin-bottom:0}
.sheet-f{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:22px 24px 0}
.sheet-f .btn.p{flex:0 0 auto;min-width:136px}
.seg{display:flex;gap:22px}
.seg .link{font-size:15px}
.kv{display:flex;justify-content:space-between;gap:16px;padding:14px 0;border-top:1px solid var(--line);font-size:14px}
.kv:first-child{border-top:0}
.kv span{color:var(--muted)}
.kv b{font-weight:500}
.sheet-note{font-size:12.5px;color:var(--muted);line-height:1.7;padding:14px 24px 0}

/* ---------- toasts ---------- */
.toast-host{position:fixed;inset-inline:0;bottom:calc(22px + env(safe-area-inset-bottom));z-index:60;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none;padding:0 20px}
.toast{background:#1C1C1E;color:#fff;font-size:13.5px;padding:12px 18px;border-radius:14px;animation:toastIn .3s cubic-bezier(.2,.9,.25,1) both;max-width:100%}
.toast.err{background:var(--red)}

/* ---------- skeleton ---------- */
.sk{background:linear-gradient(100deg,#F1F1F3 20%,#F8F8FA 40%,#F1F1F3 60%);background-size:200% 100%;animation:shimmer 1.1s linear infinite;border-radius:8px}
.sk-row{display:flex;align-items:center;gap:14px;padding:21px 20px;border-top:1px solid var(--line)}
.sk-row:first-child{border-top:0}
.sk-a{height:12px;width:56%}
.sk-b{height:10px;width:28%;margin-top:9px}

/* ---------- motion ---------- */
@keyframes vIn{from{opacity:0;transform:translateY(9px)}to{opacity:1;transform:none}}
@keyframes up{from{transform:translateY(104%)}to{transform:translateY(0)}}
@keyframes fade{from{opacity:0}to{opacity:1}}
@keyframes shimmer{100%{background-position:-200% 0}}
@keyframes toastIn{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}
@keyframes rip{from{opacity:.32;transform:scale(.2)}to{opacity:0;transform:scale(2.6)}}
@keyframes checkPop{0%{transform:scale(.6);opacity:0}60%{transform:scale(1.1)}100%{transform:scale(1);opacity:1}}
.btn:active,.row:active,.icon-btn:active,.tab:active,.link:active,.addbtn:active,.set:active{transform:scale(.975)}
.btn,.row,.icon-btn,.tab,.link,.addbtn,.set{transition:transform .13s cubic-bezier(.2,.8,.3,1),color .16s,background .16s,border-color .16s}
.btn.p{position:relative;overflow:hidden;isolation:isolate}
.btn.p .rip{position:absolute;width:140px;height:140px;border-radius:50%;background:#fff;margin:-70px 0 0 -70px;pointer-events:none;animation:rip .6s ease-out forwards}
.is-copied{color:transparent!important;position:relative}
.is-copied::after{content:"";position:absolute;inset:0;background:no-repeat center/17px 17px url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%231C1C1E' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 12.6l5.4 5.4L20 6.6'/%3E%3C/svg%3E");animation:checkPop .34s cubic-bezier(.34,1.56,.64,1) both}
section[id^="view-"].fade-in{animation:vIn .26s cubic-bezier(.2,.8,.25,1) both}


/* ---------- v9: panels open in place, codes read as a table ---------- */
.expand{overflow:hidden;animation:expIn .24s cubic-bezier(.22,1,.36,1) both}
@keyframes expIn{from{max-height:0;opacity:0}to{max-height:2400px;opacity:1}}
.expand-in{padding:2px 22px 18px;border-top:1px solid var(--line);background:#FCFCFD}
.expand-h{display:flex;align-items:flex-start;gap:12px;padding:16px 0 4px}
.expand-h h3{font-size:17.5px;font-weight:600;margin:0;line-height:1.35;overflow-wrap:anywhere}
.expand-h .sub{font-size:12.5px;color:var(--muted);margin-top:3px}
.expand-x{margin-inline-start:6px;margin-top:-2px;color:var(--muted);font-size:12.5px;flex:none;border:1px solid var(--line);border-radius:999px;padding:3px 12px;background:var(--card);line-height:1.5}
.expand-x:hover{color:var(--ink)}
.expand-f{display:flex;align-items:center;gap:12px;padding:16px 0 2px}
.expand-f .btn{flex:1}
.expand-b{max-width:720px}
@media(min-width:900px){
  .expand-in{max-width:1000px;margin-inline:auto}
  .expand-b{max-width:none;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 40px;align-items:start}
  .expand-b .field{margin-bottom:14px}
  .expand-b>.cbars{max-width:560px}
  .expand-b>#nt-recip{max-width:620px}
  .expand-b>.seg{max-width:440px}
  .expand-f{justify-content:flex-start;gap:12px}
  .expand-f .btn{flex:0 0 auto;min-width:210px}
  .expand-b>.field.wide,.expand-b>.list,.expand-b>.set,.expand-b>.seg,
  .expand-b>.cbars,.expand-b>.cnote,.expand-b>.empty,.expand-b>#nt-recip{grid-column:1/-1}
}
.expand-b .field{display:block;padding:0;margin-bottom:16px}
.expand-b .field label{display:block;font-size:12.5px;color:var(--muted);margin-bottom:3px}
.expand-b .field .inp{width:100%}
.expand-b .kv{padding:10px 0;border-top:1px solid var(--line)}
.expand-b .set{padding:14px 0}
.expand-b #nt-recip{margin-bottom:18px}
.expand-b #nt-picks{max-height:264px;overscroll-behavior:contain;background:var(--card)}
.expand-b #nt-picks .row{height:88px;min-height:88px}
.row.open,.trow.open,.stat.open{background:#FBFBFC}
.row.open .chev,.trow.open .c-chev,.stat.open .chev{transform:rotate(-90deg)}
.tbl{display:block;padding:0}
.thead{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) 96px 78px 92px 108px 18px;gap:14px;align-items:center;padding:13px 22px 11px;font-size:11.5px;color:var(--muted);border-bottom:1px solid var(--line)}
.trow{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) 96px 78px 92px 108px 18px;gap:14px;align-items:center;width:100%;text-align:start;padding:16px 22px;border-top:1px solid var(--line);cursor:pointer;transition:background .14s}
.trow:first-of-type{border-top:0}
.trow:hover{background:#FAFAFB}
.trow .c-code{font-family:var(--en);font-size:15.5px;letter-spacing:.3px;direction:ltr;text-align:start;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.trow .c-lbl{font-size:13.5px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.trow .c-state{display:inline-flex;align-items:center;gap:7px;font-size:13px;color:var(--muted)}
.trow .c-uses{font-size:13.5px;font-variant-numeric:tabular-nums;direction:ltr;text-align:start}
.trow .c-exp,.trow .c-act{font-size:13px;color:var(--muted);white-space:nowrap}
.trow .c-chev{width:16px;height:16px;color:#CFCFD4;justify-self:end;transition:transform .2s}
@media(max-width:1023px){
  .thead{display:none}
  .trow{display:flex;gap:11px;padding:18px 20px;min-height:66px}
  .trow .c-state{order:-1}
  .trow .c-state .w{display:none}
  .trow .c-uses,.trow .c-exp,.trow .c-act{display:none}
  .trow .c-code{flex:none}
  .trow .c-chev{margin-inline-start:auto;justify-self:auto}
  .expand-in{padding:2px 16px 16px}
  .expand-f{flex-direction:column-reverse;gap:8px}
  .expand-f .btn{width:100%}
}
@media(min-width:1600px){
  .thead,.trow{grid-template-columns:minmax(0,1.7fr) minmax(0,1.1fr) 110px 90px 104px 120px 18px}
}

/* ---------- language + mirrored layout ---------- */
.lang{width:auto;min-width:46px;padding:0 9px;display:inline-flex;align-items:center;justify-content:center;gap:3px;font-size:11.5px;font-weight:700;letter-spacing:.5px}
.lang span{transition:color .18s}
.lang .s{color:#D8D8DC;font-weight:400}
html[dir=rtl] .lang .a{color:var(--ink)}
html[dir=rtl] .lang .e{color:var(--faint)}
html[dir=ltr] .lang .a{color:var(--faint)}
html[dir=ltr] .lang .e{color:var(--ink)}
html[dir=ltr] .row .chev,html[dir=ltr] .stat .chev{transform:scaleX(-1)}
html[dir=ltr] select.inp{background-position:calc(100% - 10px) 50%,calc(100% - 15px) 50%}
html[dir=ltr] .mono,html[dir=ltr] code,html[dir=ltr] .inp[dir=ltr]{direction:ltr;unicode-bidi:isolate;text-align:start}
html[dir=ltr] .tabs,html[dir=ltr] .tabs-in{direction:ltr}

/* ---------- fluid: use the whole screen ---------- */
@media(min-width:430px){.shell{padding:0 18px calc(40px + env(safe-area-inset-bottom))}
  .tabs{margin:6px -18px 0;padding:0 18px}}
@media(min-width:768px){
  .shell{max-width:1120px;margin:0 auto;padding:0 28px calc(56px + env(safe-area-inset-bottom))}
  .topbar{padding:26px 0 8px}
  .tabs{margin:4px -28px 0;padding:0 28px}
  .tabs-in{gap:34px;padding:12px 0 18px}
  .tab{font-size:15.5px}
  .stats{padding:30px 10px;margin-top:30px}
  .stat b{font-size:31px}
  .stat span{font-size:12.5px;margin-top:6px}
  .sec{margin-top:48px}
  .sec h2{font-size:13.5px;margin-bottom:16px}
  .row{min-height:74px;padding:18px 24px}
  .row .t{font-size:16.5px}
  .list.split{display:grid;grid-template-columns:1fr 1fr}
  .list.split .row{border-top:1px solid var(--line)}
  .list.split .row:nth-child(-n+2){border-top:0}
  .list.split .row:nth-child(even){border-inline-start:1px solid var(--line)}
  .bar{margin:30px 0 8px}
  .sheet{max-width:680px;border-radius:26px 26px 0 0;margin-bottom:24px}
  .sheet-b{padding:0 30px}
  .sheet-h{padding:2px 30px 16px}
  .sheet-f{padding:24px 30px 0}
  .set{padding:22px 24px}
  .empty{padding:38px 24px}
}
@media(min-width:1100px){
  .shell{padding:0 36px calc(64px + env(safe-area-inset-bottom))}
  .tabs{margin:4px -36px 0;padding:0 36px}
  .stats{padding:36px 12px}
  .stat b{font-size:34px}
}

/* ---------- desktop: a real wide layout, not a stretched phone ---------- */
@media(min-width:1024px){
  body{font-size:17px}
  .shell{max-width:1680px;margin:0 auto;padding:0 32px 56px;
    display:grid;grid-template-columns:236px minmax(0,1fr);grid-template-rows:auto 1fr;gap:0 44px;align-items:start}
  .topbar{grid-column:1/-1;grid-row:1;padding:26px 0 10px}
  .brand{font-size:16px;letter-spacing:.5px}
  .live{font-size:13.5px}
  .icon-btn{width:44px;height:44px}
  /* nav becomes a right rail */
  .tabs{grid-column:1;grid-row:2;margin:0;padding:10px 0 0;overflow:visible}
  .tabs-in{flex-direction:column;gap:4px;width:auto;padding:0}
  .tab{font-size:16px;padding:11px 14px;border-radius:12px;text-align:start;width:100%;color:var(--muted)}
  .tab.on{background:#FFFFFF;color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.04)}
  #tabInk{display:none}
  .shell>section{grid-column:2;grid-row:2;min-width:0}
  /* content */
  .statbar{margin-top:16px}
  .stats{padding:34px 12px;margin-top:12px}
  .statbar .link{font-size:15px}
  .stat b{font-size:38px;letter-spacing:-1px}
  .stat span{font-size:13px;margin-top:8px}
  .sec{margin-top:44px}
  .sec h2{font-size:14px;margin-bottom:18px}
  .row{min-height:78px;padding:20px 26px}
  .row .t{font-size:17px}
  .row .t.cell .mono{font-size:16.5px}
  .row .t.cell .lbl{font-size:13.5px}
  .row .sub{font-size:13px;margin-top:4px}
  .row .chev{width:18px;height:18px}
  .list.split{grid-template-columns:1fr 1fr}
  .bar{margin:26px 0 10px;gap:22px}
  .link{font-size:15px}
  .searchline input{font-size:16px}
  .set{padding:24px 26px}
  .set .tx b{font-size:16.5px}
  .set .tx span{font-size:13.5px}
  .set .inp{width:150px;font-size:16px}
  .empty{padding:44px 26px;font-size:15px}
  .sheet{max-width:720px;border-radius:22px;margin-bottom:40px}
  .sheet-h h3{font-size:23px}
  .sheet-b .field label{font-size:13px}
  .inp{font-size:17px}
  /* settings: two columns of cards */
  #view-settings{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 28px;align-items:start}
  #view-settings>.sec{margin-top:24px}
  #view-settings>#noticeSec{grid-column:1/-1}
  #view-settings>#noticeSec .row{min-height:84px}
  #view-settings>div:last-child{grid-column:1/-1;max-width:420px;margin-top:8px}
}
@media(min-width:1500px){
  .shell{grid-template-columns:264px minmax(0,1fr);gap:0 56px}
  .list.split{grid-template-columns:repeat(3,1fr)}
  .list.split .row:nth-child(-n+3){border-top:0}
  .list.split .row:nth-child(3n+2){border-inline-start:1px solid var(--line)}
  .list.split .row:nth-child(3n){border-inline-start:1px solid var(--line)}
  .stat b{font-size:42px}
}
@media(max-width:520px){
  .set .tx{flex:1 1 auto;min-width:0}
  .set select.set-sel{flex:1 1 100%;width:100%;max-width:100%;text-align:start;margin-top:2px}
  .stats{padding:20px 2px}
  .stat b{font-size:21px}
  .stat span{font-size:10.5px}
  .statbar{gap:14px}
  .statbar .link{font-size:12.5px}
}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media(max-width:380px){
  .shell{padding:0 16px calc(36px + env(safe-area-inset-bottom))}
  .stat b{font-size:21px}
  .stat span{font-size:11px}
  .row{padding:15px 17px}
  .tabs-in{gap:24px}
}
</style>
</head><body>

<!-- ============ login ============ -->
<div class="login-wrap" id="loginView">
  <form class="login" id="loginForm" autocomplete="off">
    <div class="mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6.5v6.2c0 4.6 3.3 7.6 8 8.3 4.7-.7 8-3.7 8-8.3V6.5L12 3Z"/><path d="M9 12.2l2.1 2.1L15.4 10"/></svg></div>
    <h1>لوحة تحكم O2Dialer</h1>
    <p class="lead">أكواد التفعيل والأجهزة المسجّلة على حسابك.</p>
    <div class="field">
      <label for="tok">رمز الأدمن (ADMIN_TOKEN)</label>
      <div class="tokrow">
        <input id="tok" class="inp" type="password" placeholder="••••••••••••" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="text">
        <button type="button" class="tokbtn" id="tokEye">إظهار</button>
        <button type="button" class="tokbtn" id="tokPaste">لصق</button>
      </div>
      <div class="tokmeta"><span id="tokInfo">حساس لحالة الحروف، من غير مسافات.</span><span id="tokLen"></span></div>
    </div>
    <div id="lerr"></div>
    <button class="btn p wide" id="go" type="submit" style="margin-top:22px">دخول</button>
    <span class="build">build v6.0 · 2026-12-16</span>
  </form>
</div>

<!-- ============ app ============ -->
<div id="appView" class="hide">
  <div class="shell">
    <div class="topbar">
      <span class="brand">O2DIALER</span>
      <span class="live"><span class="dot" id="liveDot"></span><span id="liveTxt">متصل</span></span>
      <span class="spacer"></span>
      <button class="icon-btn lang" id="langBtn" aria-label="Language"><span class="a">AR</span><span class="s">/</span><span class="e">EN</span></button>
      <button class="icon-btn" id="refreshBtn" aria-label="تحديث"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5v6h-6"/></svg></button>
      <button class="icon-btn" id="outBtn" aria-label="خروج"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M15 17l5-5-5-5"/><path d="M20 12H9"/><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6"/></svg></button>
    </div>

    <nav class="tabs" id="tabs">
      <div class="tabs-in">
        <span id="tabInk"></span>
        <button class="tab on" data-view="overview">نظرة عامة</button>
        <button class="tab" data-view="codes">الأكواد</button>
        <button class="tab" data-view="devices">الأجهزة</button>
        <button class="tab" data-view="activity">السجل</button>
        <button class="tab" data-view="settings">الإعدادات</button>
      </div>
    </nav>

    <section id="view-overview">
      <div class="statbar">
        <div class="seg" id="statPeriod">
          <button class="link" data-p="today">اليوم</button>
          <button class="link" data-p="d7">٧ أيام</button>
          <button class="link" data-p="d30">٣٠ يوم</button>
          <button class="link" data-p="all">الكل</button>
        </div>
        <button class="link" id="statCustom">تخصيص</button>
      </div>
      <div class="stats" id="stats"></div>
      <div class="sec">
        <h2>محتاج انتباهك</h2>
        <div class="list split" id="attList"></div>
      </div>
    </section>

    <section id="view-codes" class="hide">
      <div class="bar">
        <button class="addbtn" id="newCodeBtn" aria-label="كود جديد"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></button>
        <button class="link" id="codeSearchBtn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>بحث</button>
        <button class="link" id="codeFilterBtn">الكل</button>
        <span class="grow"></span>
      </div>
      <div class="searchline hide" id="codeSearchWrap"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input id="codeSearch" placeholder="كود أو ملاحظة" autocomplete="off"></div>
      <div class="chiprow hide" id="codeChips"></div>
      <div class="list split" id="codeList"></div>
    </section>

    <section id="view-devices" class="hide">
      <div class="bar">
        <button class="link" id="devSearchBtn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>بحث</button>
        <button class="link" id="devFilterBtn">الكل</button>
        <span class="grow"></span>
      </div>
      <div class="searchline hide" id="devSearchWrap"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input id="devSearch" placeholder="اسم الجهاز أو الموديل" autocomplete="off"></div>
      <div class="chiprow hide" id="devChips"></div>
      <div class="list split" id="devList"></div>
    </section>

    <section id="view-activity" class="hide">
      <div class="bar">
        <button class="link" id="actFilterBtn">آخر ٧ أيام</button>
        <span class="grow"></span>
      </div>
      <div class="chiprow hide" id="actChips"></div>
      <div class="list split" id="actList"></div>
    </section>

    <section id="view-settings" class="hide">
      <div class="sec" style="margin-top:30px">
        <h2>الافتراضيات</h2>
        <div class="list">
          <div class="set"><div class="tx"><b>صلاحية الكود</b><span>بتتطبق على أي كود جديد</span></div>
            <select class="inp set-sel" id="s-validity"><option value="0">بدون انتهاء</option><option value="1">يوم</option><option value="7">أسبوع</option><option value="30">شهر</option><option value="90">٣ شهور</option><option value="365">سنة</option></select></div>
          <div class="set"><div class="tx"><b>أجهزة لكل كود</b><span>عدد الأجهزة اللي الكود الواحد يفعّلها</span></div>
            <input class="inp num" id="s-uses" type="number" min="1" max="10000" value="1"></div>
          <div class="set"><div class="tx"><b>وضع الأوفلاين</b><span>مدة العمل بدون إنترنت</span></div>
            <select class="inp set-sel" id="s-offline"><option value="0">إنترنت مطلوب</option><option value="24">٢٤ ساعة</option><option value="72">٣ أيام</option><option value="168">أسبوع</option><option value="9999">بدون حد</option></select></div>
        </div>
      </div>
      <div class="sec">
        <h2>الحالة</h2>
        <div class="list">
          <div class="set"><div class="tx"><b>وضع الصيانة</b><span>يمنع بدء حملات جديدة على كل الأجهزة</span></div>
            <label class="sw"><input type="checkbox" id="s-maint"><span class="tr"></span></label></div>
        </div>
      </div>
      <div class="sec">
        <h2>التشغيل</h2>
        <div class="list">
          <div class="set"><div class="tx"><b>تحديث حالة الأجهزة كل</b><span>التطبيق بيسأل السيرفر بالمدة دي وهو مفتوح</span></div>
            <select class="inp set-sel" id="s-hb"><option value="60">دقيقة</option><option value="300">٥ دقايق</option><option value="600">١٠ دقايق</option><option value="900">١٥ دقيقة</option><option value="1800">٣٠ دقيقة</option><option value="3600">ساعة</option></select></div>
          <button class="row" id="defRow">
            <span class="t">افتراضيات الرسالة<span class="sub" id="defState">هادية · لحد ما يقفلها</span></span>
            <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg>
          </button>
        </div>
      </div>
      <div class="sec" id="noticeSec">
        <h2>رسالة للسيرفر</h2>
        <div class="list">
          <button class="row" id="noticeRow">
            <span class="dot" id="noticeDot"></span>
            <span class="t">رسالة تظهر في التطبيق<span class="sub" id="noticeState">مقفولة</span></span>
            <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg>
          </button>
        </div>
      </div>
      <div style="margin-top:30px"><button class="btn p wide" id="saveSettings">حفظ الإعدادات</button></div>
    </section>
  </div>
</div>

<div id="sheetHost"></div>
<div class="toast-host" id="toasts"></div>

<script>
(function(){
"use strict";
var BUILD='v8.1', BUILD_FULL='v8.1 · 2026-12-16';
var TOKEN='', HB=300, timer=null, lastSync=0, autoRefresh=true;
var D={devices:[],codes:[],events:[],server_time:0,stats:null,daily:[],notices:[]};
var SET={default_validity_days:0,default_max_uses:1,default_offline_hours:0,maintenance:0,banner_active:0,banner:'',
  notice_text:'',notice_tone:'info',notice_button_label:'',notice_button_url:'',notice_show_sec:0,notice_starts_at:0,notice_ends_at:0,notice_version:0,
  notice_def_tone:'info',notice_def_show_sec:0,heartbeat_sec:300};
var VIEW='overview', RERR=[];
var Q={codes:'',devices:''}, F={codes:'all',devices:'all',activity:'7'};
var RM=false; try{RM=window.matchMedia('(prefers-reduced-motion: reduce)').matches}catch(e){}

function $(id){return document.getElementById(id)}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function nf(n){n=Number(n);return isFinite(n)?n.toLocaleString('en-US'):'0'}
function ms(v){v=Number(v);if(!isFinite(v)||v<=0)return 0;return v<1e11?v*1000:v}
function ago(ts){
  ts=ms(ts); if(!ts) return 'لم يظهر بعد';
  var s=Math.max(0,Math.round((Date.now()-ts)/1000));
  if(s<45) return 'الآن';
  if(s<3600) return 'منذ '+Math.round(s/60)+' دقيقة';
  if(s<86400) return 'منذ '+Math.round(s/3600)+' ساعة';
  if(s<2592000) return 'منذ '+Math.round(s/86400)+' يوم';
  return 'منذ '+Math.round(s/2592000)+' شهر';
}
function dShort(ts){ts=ms(ts);if(!ts)return '—';var d=new Date(ts);if(isNaN(d.getTime()))return '—';return d.getDate()+'/'+(d.getMonth()+1)+'/'+String(d.getFullYear()).slice(2)}

/* ---------------- api ---------------- */
function ApiErr(kind,info){var e=new Error(kind);e.kind=kind;e.api=info||{};return e}
function api(path,method,body,opt){
  opt=opt||{};
  return fetch(path,{method:method||'GET',headers:{'Authorization':'Bearer '+TOKEN,'Content-Type':'application/json'},
    body:body?JSON.stringify(body):undefined}).then(function(r){
      return r.text().then(function(txt){
        var data=null,parsed=false;
        try{data=txt?JSON.parse(txt):null;parsed=true}catch(e){}
        if(!r.ok){
          var info={status:r.status,code:(data&&data.error)||'',detail:(data&&(data.detail||data.message))||'',body:String(txt||'').slice(0,180)};
          if(r.status===401&&!opt.keepSession) doLogout('expired');
          throw ApiErr('http',info);
        }
        if(!parsed) throw ApiErr('bad_json',{status:r.status,body:String(txt||'').slice(0,180)});
        return data;
      });
    },function(){throw ApiErr('network',{})});
}
function errText(e){
  var i=(e&&e.api)||{}, k=(e&&e.kind)||'';
  if(k==='network') return 'مفيش اتصال بالسيرفر. اتأكد من الشبكة وجرب تاني.';
  if(k==='bad_json') return 'السيرفر رجّع رد غير مفهوم بدل البيانات (كود '+(i.status||'؟')+').';
  if(i.status===503&&i.code==='admin_token_not_set') return 'الـ Worker مفيهوش ADMIN_TOKEN متسجل، فمفيش رمز يتحقق منه أصلاً.';
  if(i.status===401) return 'السيرفر رفض الرمز (كود 401).';
  if(i.detail) return 'السيرفر رجّع خطأ (كود '+i.status+'): '+i.detail;
  return 'السيرفر رجّع خطأ (كود '+(i.status||'؟')+')'+(i.code?' — '+i.code:'');
}
function errDetails(e){
  var i=(e&&e.api)||{};
  return 'build '+BUILD_FULL+'\\nkind '+((e&&e.kind)||'-')+'\\nstatus '+(i.status||'-')+'\\ncode '+(i.code||'-')+
    '\\ndetail '+(i.detail||'-')+'\\nbody '+(i.body||'-');
}

/* ---------------- ui bits ---------------- */
function toast(msg,opt){
  opt=opt||{};
  var el=document.createElement('div'); el.className='toast'+(opt.err?' err':'');
  el.textContent=msg; $('toasts').appendChild(el);
  setTimeout(function(){el.style.transition='opacity .2s,transform .2s';el.style.opacity='0';el.style.transform='translateY(6px)';
    setTimeout(function(){if(el.parentNode)el.remove()},220)},opt.err?3200:2200);
}
function copyText(t,el){
  var done=function(){
    toast('اتنسخ');
    if(el&&el.classList){el.classList.add('is-copied');setTimeout(function(){el.classList.remove('is-copied')},900)}
  };
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(t).then(done,function(){fallbackCopy(t);done()});
  } else {fallbackCopy(t);done()}
}
function fallbackCopy(t){
  var ta=document.createElement('textarea'); ta.value=t; ta.style.position='fixed'; ta.style.opacity='0';
  document.body.appendChild(ta); ta.select(); try{document.execCommand('copy')}catch(e){} ta.remove();
}
function showLogin(){$('loginView').classList.remove('hide');$('appView').classList.add('hide')}
function showApp(){$('loginView').classList.add('hide');$('appView').classList.remove('hide')}
function setBusy(on){var g=$('go');if(!g)return;g.disabled=!!on;g.innerHTML=on?'<span class="spin"></span> بيتحقق':'دخول'}
function doLogout(reason){
  try{localStorage.removeItem('o2admin')}catch(e){}
  TOKEN=''; if(timer)clearInterval(timer); timer=null; showLogin();
  if(reason==='expired') $('lerr').innerHTML='<div class="err">'+IC.alert+'<span>الجلسة انتهت (كود 401) — اكتب الرمز تاني.</span></div>';
  else {$('lerr').innerHTML=''; $('tok').value='';}
}
var IC={
  alert:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 8v5"/><path d="M12 16.5h.01"/><circle cx="12" cy="12" r="8.5"/></svg>',
  chev:'<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg>'
};

/* ---------------- state ---------------- */
function codeState(c){
  if(!c) return 'free';
  if(c.revoked) return 'revoked';
  var exp=ms(c.expires_at);
  if(exp && exp < D.server_time) return 'expired';
  var uses=Number(c.uses)||0, max=(c.max_uses===null||c.max_uses===undefined)?1:Number(c.max_uses);
  if(!(max>0) || uses>=max) return 'used';
  return 'free';
}
var CODE_WORD={free:'متاح',used:'مستخدم',expired:'منتهي',revoked:'ملغي'};
var CODE_DOT={free:'',used:'dim',expired:'mid',revoked:'ring'};
function devState(d){
  if(!d) return 'never';
  if(d.status!=='active') return 'suspended';
  if(!d.last_seen) return 'never';
  return (D.server_time-ms(d.last_seen)) < HB*2.5*1000 ? 'online' : 'offline';
}
var DEV_WORD={online:'متصل',offline:'مش بيبلّغ',never:'لسه مفتحش',suspended:'موقوف'};
var DEV_DOT={online:'',offline:'mid',never:'dim',suspended:'ring'};
function sum(arr,k){return arr.reduce(function(a,x){return a+(Number(x&&x[k])||0)},0)}

/* ---------------- data ---------------- */
function normalize(){
  var TK=['last_seen','last_validate','last_campaign','created_at'];
  (D.devices||[]).forEach(function(d){if(!d)return;TK.forEach(function(k){if(d[k])d[k]=ms(d[k])})});
  (D.codes||[]).forEach(function(c){if(!c)return;['expires_at','created_at','updated_at'].forEach(function(k){if(c[k])c[k]=ms(c[k])})});
  (D.events||[]).forEach(function(e){if(e&&e.ts)e.ts=ms(e.ts)});
}
function mergeSettings(s){
  var o={default_validity_days:0,default_max_uses:1,default_offline_hours:0,maintenance:0,banner_active:0,banner:'',
    notice_text:'',notice_tone:'info',notice_button_label:'',notice_button_url:'',notice_show_sec:0,notice_starts_at:0,notice_ends_at:0,notice_version:0,
    notice_def_tone:'info',notice_def_show_sec:0,heartbeat_sec:300};
  if(s&&typeof s==='object'){for(var k in o){if(s[k]!==undefined&&s[k]!==null)o[k]=s[k]}}
  return o;
}
function apply(d){
  d=d||{};
  if(d.heartbeat_sec) HB=d.heartbeat_sec;
  D.devices=d.devices||[]; D.codes=d.codes||[]; D.events=D.events||[];
  D.server_time=ms(d.server_time)||Date.now();
  if(d.settings) SET=mergeSettings(d.settings);
  if(d.stats) D.stats=d.stats;
  if(d.daily) D.daily=d.daily;
  if(d.message!==undefined) D.message=d.message||null;
  D.notices=messageToNotices(D.message);
  normalize(); lastSync=Date.now();
  try{renderAll()}catch(e){RERR.push('render: '+((e&&e.message)||e))}
  try{loadEvents()}catch(e){}
}
function load(){
  $('appView').classList.add('is-loading');
  return api('/api/admin/overview').then(function(d){$('appView').classList.remove('is-loading');apply(d)})
    .catch(function(e){$('appView').classList.remove('is-loading');toast(errText(e),{err:true})});
}
function loadEvents(){
  var host=$('actList');
  if(host&&!host.children.length) host.innerHTML=skeleton();
  return api('/api/admin/events?limit=120').then(function(d){
    D.events=d.events||[]; normalize();
    try{renderActivity();renderAttention()}catch(e){}
    motion();
  }).catch(function(){});
}
function skeleton(){
  var out='';
  for(var i=0;i<4;i++) out+='<div class="sk-row"><div class="sk" style="width:8px;height:8px;border-radius:50%"></div><div style="flex:1"><div class="sk sk-a" style="width:'+(62-i*10)+'%"></div><div class="sk sk-b" style="width:'+(34+i*7)+'%"></div></div></div>';
  return out;
}
function startTimer(){
  if(timer) clearInterval(timer);
  timer=setInterval(function(){if(autoRefresh&&!document.hidden)load()},20000);
}

/* ---------------- render: overview ---------------- */
function renderStats(){
  var on=D.devices.filter(function(d){return devState(d)==='online'}).length;
  var calls=sum(D.devices,'calls_today'), ans=sum(D.devices,'answered_today');
  var rate=calls?Math.round(ans/calls*100):0;
  var free=D.codes.filter(function(c){return codeState(c)==='free'}).length;
  var items=[[on,'أجهزة متصلة',''],[calls,'اتصالات اليوم',''],[rate,'نسبة الردّ','%'],[free,'أكواد متاحة','']];
  var box=$('stats');
  if(!box.dataset.built){
    box.innerHTML=items.map(function(it,i){
      return '<div class="stat" style="--i:'+i+'"><b id="sv'+i+'">0</b><span>'+esc(it[1])+'</span></div>';
    }).join('');
    box.dataset.built='1';
  }
  items.forEach(function(it,i){countUp($('sv'+i),it[0],it[2])});
}
function countUp(el,to,suffix){
  if(!el) return;
  suffix=suffix||'';
  if(RM){el.textContent=nf(to)+suffix;return}
  var dur=520, t0=performance.now();
  (function step(t){
    var k=Math.min(1,(t-t0)/dur), e=1-Math.pow(1-k,3);
    el.textContent=nf(Math.round(to*e))+suffix;
    if(k<1) requestAnimationFrame(step);
  })(t0);
}
function renderAttention(){
  var items=[];
  var susp=D.devices.filter(function(d){return devState(d)==='suspended'});
  if(susp.length) items.push({txt:susp.length===1?('جهاز موقوف — '+(susp[0].name||susp[0].model||'بدون اسم')):(susp.length+' أجهزة موقوفة'),dot:'ring',go:'devices'});
  var offline=D.devices.filter(function(d){return devState(d)==='offline' && (D.server_time-ms(d.last_seen))>86400000});
  if(offline.length) items.push({txt:offline.length===1?((offline[0].name||'جهاز')+' مش بيبلّغ من '+ago(offline[0].last_seen).replace('منذ ','')):(offline.length+' أجهزة مش بتظهر'),dot:'mid',go:'devices'});
  var never=D.devices.filter(function(d){return devState(d)==='never'});
  if(never.length) items.push({txt:never.length+' جهاز لسه مفتحش التطبيق',dot:'dim',go:'devices'});
  var dead=D.codes.filter(function(c){var s=codeState(c);return s==='used'||s==='expired'});
  if(dead.length) items.push({txt:dead.length+' كود خلص أو انتهى',dot:'mid',go:'codes'});
  var exp=D.codes.filter(function(c){var e=ms(c.expires_at);return e&&!c.revoked&&e>D.server_time&&(e-D.server_time)<7*86400000});
  if(exp.length) items.push({txt:exp.length+' كود بينتهي خلال أسبوع',dot:'mid',go:'codes'});
  var denied=D.events.filter(function(e){return (e.type==='activate_denied'||e.type==='validate_denied')&&(Date.now()-ms(e.ts))<2*86400000});
  if(denied.length) items.push({txt:denied.length+' محاولة تفعيل مرفوضة',dot:'ring',go:'activity'});
  if(!D.codes.filter(function(c){return codeState(c)==='free'}).length) items.push({txt:'مفيش ولا كود متاح',dot:'mid',go:'codes'});
  var host=$('attList');
  if(!items.length){host.innerHTML='<div class="empty">كله تمام<br>مفيش حاجة محتاجة منك دلوقتي</div>';return}
  host.innerHTML=items.slice(0,6).map(function(it,i){
    return '<button class="row" data-go="'+it.go+'" style="--i:'+i+'"><span class="dot '+(it.dot||'')+'"></span>'+
      '<span class="t">'+esc(it.txt)+'</span>'+IC.chev+'</button>';
  }).join('');
  Array.prototype.forEach.call(host.querySelectorAll('[data-go]'),function(b){
    b.onclick=function(){setView(b.getAttribute('data-go'))};
  });
}

/* ---------------- render: codes ---------------- */
function renderCodes(){
  var list=$('codeList'); if(!list) return;
  var rows=(D.codes||[]).filter(function(c){
    var s=codeState(c);
    if(F.codes==='free'&&s!=='free') return false;
    if(F.codes==='used'&&s!=='used') return false;
    if(F.codes==='expired'&&s!=='expired') return false;
    if(F.codes==='revoked'&&s!=='revoked') return false;
    if(Q.codes){
      var q=Q.codes.toLowerCase();
      return (String(c.code)+' '+(c.label||'')+' '+(c.note||'')).toLowerCase().indexOf(q)>=0;
    }
    return true;
  });
  if(!rows.length){list.innerHTML='<div class="empty">'+(D.codes.length?'مفيش كود بالفلتر ده':'مفيش أكواد لسه')+'</div>';return}
  list.innerHTML=rows.map(function(c,i){
    var s=codeState(c);
    var lbl=(c.label||'').trim();
    return '<button class="row" data-code="'+esc(c.code)+'" style="--i:'+Math.min(i,10)+'">'+
      '<span class="dot '+(CODE_DOT[s]||'')+'"></span>'+
      '<span class="t cell"><span class="mono">'+esc(c.code)+'</span>'+
      (lbl?'<span class="lbl">'+esc(lbl)+'</span>':'')+'</span>'+IC.chev+'</button>';
  }).join('');
  Array.prototype.forEach.call(list.querySelectorAll('[data-code]'),function(b){
    b.onclick=function(){var code=b.getAttribute('data-code');openCode(code)};
  });
}
function codeChips(){
  var box=$('codeChips');
  var defs=[['all','الكل'],['free','متاح'],['used','مستخدم'],['expired','منتهي'],['revoked','ملغي']];
  box.innerHTML=defs.map(function(d){
    return '<button class="link'+(F.codes===d[0]?' on':'')+'" data-f="'+d[0]+'">'+d[1]+'</button>';
  }).join('');
  Array.prototype.forEach.call(box.querySelectorAll('[data-f]'),function(b){
    b.onclick=function(){F.codes=b.getAttribute('data-f');renderCodes();codeChips();$('codeFilterBtn').textContent=(defs.filter(function(d){return d[0]===F.codes})[0]||['','الكل'])[1]};
  });
}

/* ---------------- render: devices ---------------- */
function renderDevices(){
  var list=$('devList'); if(!list) return;
  var rows=(D.devices||[]).filter(function(d){
    var s=devState(d);
    if(F.devices==='online'&&s!=='online') return false;
    if(F.devices==='suspended'&&s!=='suspended') return false;
    if(F.devices==='offline'&&!(s==='offline'||s==='never')) return false;
    if(Q.devices){
      var q=Q.devices.toLowerCase();
      return (String(d.name||'')+' '+(d.model||'')+' '+(d.code||'')).toLowerCase().indexOf(q)>=0;
    }
    return true;
  });
  if(!rows.length){list.innerHTML='<div class="empty">'+(D.devices.length?'مفيش جهاز بالفلتر ده':'مفيش أجهزة مسجّلة لسه')+'</div>';return}
  list.innerHTML=rows.map(function(d,i){
    var s=devState(d);
    return '<button class="row" data-dev="'+esc(d.id)+'" style="--i:'+Math.min(i,10)+'">'+
      '<span class="dot '+(DEV_DOT[s]||'')+'"></span>'+
      '<span class="t">'+esc(d.name||d.model||'بدون اسم')+'</span>'+IC.chev+'</button>';
  }).join('');
  Array.prototype.forEach.call(list.querySelectorAll('[data-dev]'),function(b){
    b.onclick=function(){openDevice(b.getAttribute('data-dev'))};
  });
}
function devChips(){
  var box=$('devChips');
  var defs=[['all','الكل'],['online','متصل'],['offline','مش متصل'],['suspended','موقوف']];
  box.innerHTML=defs.map(function(d){return '<button class="link'+(F.devices===d[0]?' on':'')+'" data-f="'+d[0]+'">'+d[1]+'</button>'}).join('');
  Array.prototype.forEach.call(box.querySelectorAll('[data-f]'),function(b){
    b.onclick=function(){F.devices=b.getAttribute('data-f');renderDevices();devChips();
      $('devFilterBtn').textContent=(defs.filter(function(d){return d[0]===F.devices})[0]||['','الكل'])[1]};
  });
}

/* ---------------- render: activity ---------------- */
var EVT={activated:'تفعيل جهاز',activate_denied:'محاولة تفعيل مرفوضة',reactivated_on_device:'إعادة تفعيل على الجهاز',
  validate_denied:'تحقق مرفوض',suspended:'إيقاف جهاز',reactivated:'إعادة تفعيل',settings_changed:'تغيير إعدادات',
  campaign_start:'بدء حملة',campaign_end:'انتهاء حملة',app_open:'فتح التطبيق',force_logout:'طرد جهاز',
  codes_issued:'إصدار أكواد',code_updated:'تعديل كود'};
function devName(id){
  var d=(D.devices||[]).filter(function(x){return x.id===id})[0];
  return d?(d.name||d.model||'جهاز'):'جهاز محذوف';
}
function renderActivity(){
  var list=$('actList'); if(!list) return;
  var days=Number(F.activity)||7;
  var from=Date.now()-days*86400000;
  var rows=(D.events||[]).filter(function(e){return !from||ms(e.ts)>=from}).slice(0,120);
  if(!rows.length){list.innerHTML='<div class="empty">مفيش نشاط في الفترة دي</div>';return}
  list.innerHTML=rows.map(function(e,i){
    var label=EVT[e.type]||e.type||'حدث';
    var who=e.device_id?devName(e.device_id):'';
    return '<div class="row" style="--i:'+Math.min(i,12)+'"><span class="dot dim"></span>'+
      '<span class="t">'+esc(label)+'<span class="sub">'+esc([who,e.detail].filter(Boolean).join(' · '))+' · '+esc(ago(e.ts))+'</span></span></div>';
  }).join('');
}
function actChips(){
  var box=$('actChips');
  var defs=[['1','آخر ٢٤ ساعة'],['7','آخر ٧ أيام'],['30','آخر ٣٠ يوم'],['0','الكل']];
  box.innerHTML=defs.map(function(d){return '<button class="link'+(F.activity===d[0]?' on':'')+'" data-f="'+d[0]+'">'+d[1]+'</button>'}).join('');
  Array.prototype.forEach.call(box.querySelectorAll('[data-f]'),function(b){
    b.onclick=function(){F.activity=b.getAttribute('data-f');renderActivity();actChips();
      $('actFilterBtn').textContent=(defs.filter(function(d){return d[0]===F.activity})[0]||['','آخر ٧ أيام'])[1]};
  });
}

/* ---------------- notice (server message) ---------------- */
function noticeOn(){
  var t=Date.now(), st=Number(SET.notice_starts_at)||0, en=Number(SET.notice_ends_at)||0;
  if(!(SET.notice_text||'').trim()) return false;
  if(st&&t<st) return false;
  if(en&&t>en) return false;
  return true;
}
function noticeStateText(){
  var st=Number(SET.notice_starts_at)||0, en=Number(SET.notice_ends_at)||0;
  if(!(SET.notice_text||'').trim()) return 'مقفولة';
  if(noticeOn()) return 'ظاهرة دلوقتي'+(en?(' · لحد '+dShort(en)):'');
  if(st&&Date.now()<st) return 'مجدولة · تبدأ '+dShort(st);
  return 'خلص وقتها';
}
function renderNotice(){
  var row=$('noticeRow'); if(!row) return;
  var dot=$('noticeDot'), tx=$('noticeState');
  var on=noticeOn();
  if(dot) dot.className='dot'+(on?'':' dim');
  if(tx) tx.textContent=noticeStateText();
}
function toLocalInput(msv){
  var d=new Date(Number(msv)||0); if(!msv||isNaN(d.getTime())) return '';
  var p=function(n){return (n<10?'0':'')+n};
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+p(d.getHours())+':'+p(d.getMinutes());
}
function fromLocalInput(v){ if(!v) return 0; var d=new Date(v); return isNaN(d.getTime())?0:d.getTime(); }

function openNotice(){
  var tones=[['info','هادية'],['strong','واضحة'],['alert','قوية']];
  var durs=[[0,'لحد ما يقفلها'],[10,'١٠ ثواني'],[30,'٣٠ ثانية'],[60,'دقيقة'],[300,'٥ دقايق']];
  var body=
    '<div class="field wide"><label for="nt-text">نص الرسالة</label><textarea id="nt-text" class="inp" maxlength="500" placeholder="مثلا: صيانة السيرفر النهاردة ٦ مساءً">'+esc(SET.notice_text||'')+'</textarea></div>'+
    '<div class="field"><label>قوة الرسالة</label><div class="seg" id="nt-tone">'+
      tones.map(function(t){return '<button type="button" class="link'+((SET.notice_tone||'info')===t[0]?' on':'')+'" data-tone="'+t[0]+'">'+t[1]+'</button>'}).join('')+'</div></div>'+
    '<div class="field"><label for="nt-show">مدة الظهور</label><select id="nt-show" class="inp">'+
      durs.map(function(d){return '<option value="'+d[0]+'"'+(Number(SET.notice_show_sec)===d[0]?' selected':'')+'>'+d[1]+'</option>'}).join('')+'</select></div>'+
    '<div class="field"><label for="nt-bl">زرار (اختياري) — النص</label><input id="nt-bl" class="inp" maxlength="30" value="'+esc(SET.notice_button_label||'')+'" placeholder="مثلا: افتح الإعدادات"></div>'+
    '<div class="field"><label for="nt-bu">الرابط اللي الزرار يفتحه</label><input id="nt-bu" class="inp" dir="ltr" maxlength="300" value="'+esc(SET.notice_button_url||'')+'" placeholder="https://…"></div>'+
    '<div class="field"><label for="nt-st">تبدأ</label><input id="nt-st" class="inp" type="datetime-local" value="'+toLocalInput(SET.notice_starts_at)+'"></div>'+
    '<div class="field"><label for="nt-en">تنتهي</label><input id="nt-en" class="inp" type="datetime-local" value="'+toLocalInput(SET.notice_ends_at)+'"></div>'+
    '<div class="kv"><span>الحالة</span><b id="nt-state">'+esc(noticeStateText())+'</b></div>';
  var foot='<div class="sheet-f" style="justify-content:flex-start;gap:22px;padding-top:14px">'+
    '<button class="btn ghost sm" id="nt-now">إرسال دلوقتي</button>'+
    '<button class="btn ghost sm" id="nt-off">قفّلها</button></div>';
  sheet({
    title:'رسالة للسيرفر', sub:'بتوصل للأجهزة على طول، من غير تحديث', body:body, foot:foot, okLabel:'حفظ',
    onOk:function(){ saveNotice(false); }
  });
  var tone=(SET.notice_tone||'info');
  Array.prototype.forEach.call(document.querySelectorAll('#nt-tone [data-tone]'),function(b){
    b.onclick=function(){
      tone=b.getAttribute('data-tone');
      Array.prototype.forEach.call(document.querySelectorAll('#nt-tone [data-tone]'),function(x){x.classList.toggle('on',x===b)});
    };
  });
  var now=$('nt-now'); if(now) now.onclick=function(){saveNotice(true)};
  var off=$('nt-off'); if(off) off.onclick=function(){
    confirmSheet('تقفل الرسالة؟','هتختفي من كل الأجهزة على طول.','اقفلها',function(){
      api('/api/admin/settings','POST',{notice_text:''}).then(function(res){
        if(res&&res.settings) SET=mergeSettings(res.settings);
        toast('الرسالة اتقفلت'); closeSheet(); renderNotice();
      }).catch(function(e){toast(errText(e),{err:true})});
    });
  };
}
function saveNotice(sendNow){
  var payload={
    notice_text:$('nt-text').value,
    notice_tone:(document.querySelector('#nt-tone .on')||{}).getAttribute?document.querySelector('#nt-tone .on').getAttribute('data-tone'):(SET.notice_tone||'info'),
    notice_show_sec:Number($('nt-show').value)||0,
    notice_button_label:$('nt-bl').value,
    notice_button_url:$('nt-bu').value,
    notice_starts_at:fromLocalInput($('nt-st').value),
    notice_ends_at:fromLocalInput($('nt-en').value)
  };
  if(sendNow) payload.notice_starts_at=Date.now();
  if(!(payload.notice_text||'').trim()){toast('اكتب نص الرسالة الأول',{err:true});return}
  var ok=$('noticeRow');
  api('/api/admin/settings','POST',payload).then(function(res){
    if(res&&res.settings) SET=mergeSettings(res.settings);
    toast(sendNow?'الرسالة اتبعتت دلوقتي':'الرسالة اتحفظت');
    closeSheet(); renderNotice();
  }).catch(function(e){toast(errText(e),{err:true})});
}

/* ---------------- render: settings ---------------- */
function renderSettings(){
  var v=$('s-validity'), u=$('s-uses'), o=$('s-offline');
  if(v){var d=Number(SET.default_validity_days)||0;
    if(![].some.call(v.options,function(x){return Number(x.value)===d})){var op=document.createElement('option');op.value=String(d);op.textContent=d+' يوم';v.appendChild(op)}
    v.value=String(d);}
  if(u) u.value=String(Number(SET.default_max_uses)||1);
  if(o){var oh=Number(SET.default_offline_hours)||0;
    if(![].some.call(o.options,function(x){return Number(x.value)===oh})){var op2=document.createElement('option');op2.value=String(oh);op2.textContent=oh+' ساعة';o.appendChild(op2)}
    o.value=String(oh);}
  if($('s-maint')) $('s-maint').checked=!!Number(SET.maintenance);
  if($('s-hb')){
    var hbv=String(Number(SET.heartbeat_sec)||300);
    if(![].some.call($('s-hb').options,function(x){return x.value===hbv})){
      var op3=document.createElement('option'); op3.value=hbv; op3.textContent=Math.round(Number(hbv)/60)+'m'; $('s-hb').appendChild(op3);
    }
    $('s-hb').value=hbv;
  }
  if($('defState')) $('defState').textContent=defaultsText();
  if($('s-bannerOn')) $('s-bannerOn').checked=!!Number(SET.banner_active);
  if($('s-banner')) $('s-banner').value=SET.banner||'';
  if($('bannerWrap')) $('bannerWrap').classList.toggle('hide',!Number(SET.banner_active));
}
function renderAll(){
  RERR=[];
  guard('stats',renderStats); guard('attention',renderAttention);
  guard('codes',renderCodes); guard('devices',renderDevices);
  guard('activity',renderActivity); guard('settings',renderSettings); guard('notice',renderNotice);
  try{tick()}catch(e){}
  motion();
}
function guard(name,fn){try{fn()}catch(e){RERR.push(name+': '+((e&&e.message)||e))}}
function tick(){
  if($('liveTxt')) $('liveTxt').textContent=lastSync?('آخر تحديث '+ago(lastSync)):'—';
  var d=$('liveDot'); if(d) d.className='dot'+(autoRefresh?'':' dim');
}

/* ---------------- sheets ---------------- */
function closeSheet(){$('sheetHost').innerHTML='';document.body.style.overflow=''}
function sheet(o){
  var host=$('sheetHost');
  var okBtn=o.danger
    ? '<button class="btn danger" data-ok>'+esc(o.okLabel||'تأكيد')+'</button>'
    : '<button class="btn p" data-ok>'+esc(o.okLabel||'حفظ')+'</button>';
  host.innerHTML='<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true">'+
    '<div class="grab"></div>'+
    '<div class="sheet-h"><h3>'+esc(o.title)+'</h3>'+(o.sub?'<div class="sub">'+o.sub+'</div>':'')+'</div>'+
    (o.body?'<div class="sheet-b">'+o.body+'</div>':'')+
    (o.note?'<div class="sheet-note">'+esc(o.note)+'</div>':'')+
    (o.okLabel===null?'':'<div class="sheet-f">'+okBtn+'<button class="btn ghost" data-cancel>'+esc(o.cancelLabel||'إلغاء')+'</button></div>')+
    (o.foot||'')+
    '</div></div>';
  var bg=host.querySelector('.sheet-bg');
  bg.addEventListener('click',function(e){if(e.target===bg)closeSheet()});
  var c=host.querySelector('[data-cancel]'); if(c) c.onclick=closeSheet;
  var ok=host.querySelector('[data-ok]'); if(ok&&o.onOk) ok.onclick=function(){o.onOk(host)};
  var f=host.querySelector('input,textarea,select');
  if(f&&!('ontouchstart' in window)) setTimeout(function(){try{f.focus()}catch(e){}},80);
  document.body.style.overflow='hidden';
}
function confirmSheet(title,desc,okLabel,onOk){
  sheet({title:title,sub:esc(desc),okLabel:okLabel,danger:true,onOk:onOk});
}
function statusSub(word,dot){return '<span class="dot '+(dot||'')+'"></span>'+esc(word)}

function openCode(code){
  var c=(D.codes||[]).filter(function(x){return x.code===code})[0];
  if(!c) return;
  var s=codeState(c);
  var days=[0,1,7,30,90,365], cur=0;
  if(c.expires_at){
    var left=Math.max(0,Math.round((ms(c.expires_at)-D.server_time)/86400000));
    cur=days.filter(function(d){return d<=left}).pop()||0;
  }
  var body=
    '<div class="field"><label for="cs-label">اسم أو ملاحظة</label><input id="cs-label" class="inp" maxlength="60" value="'+esc(c.label||'')+'" placeholder="مثلا: فريق المبيعات"></div>'+
    '<div class="field"><label for="cs-note">ملاحظة داخلية</label><input id="cs-note" class="inp" maxlength="200" value="'+esc(c.note||'')+'" placeholder="اختياري"></div>'+
    '<div class="field"><label for="cs-uses">أجهزة مسموحة</label><input id="cs-uses" class="inp short" type="number" min="1" max="10000" dir="ltr" value="'+esc(Math.max(1,Number(c.max_uses)||1))+'"></div>'+
    '<div class="field"><label for="cs-off">وضع الأوفلاين</label><select id="cs-off" class="inp">'+
      [[0,'إنترنت مطلوب'],[24,'٢٤ ساعة'],[72,'٣ أيام'],[168,'أسبوع'],[9999,'بدون حد']].map(function(o){
        return '<option value="'+o[0]+'"'+(Number(c.offline_hours)===o[0]?' selected':'')+'>'+o[1]+'</option>'}).join('')+'</select></div>'+
    '<div class="field"><label for="cs-exp">صلاحية الكود من دلوقتي</label><select id="cs-exp" class="inp">'+
      [[0,'بدون انتهاء'],[1,'يوم'],[7,'أسبوع'],[30,'شهر'],[90,'٣ شهور'],[365,'سنة']].map(function(o){
        return '<option value="'+o[0]+'"'+(cur===o[0]?' selected':'')+'>'+o[1]+'</option>'}).join('')+'</select></div>'+
    '<div class="set" style="padding:18px 0;border-top:1px solid var(--line)"><div class="tx"><b>استيراد أرقام</b><span>السماح بسحب الأرقام من الجهاز</span></div><label class="sw"><input type="checkbox" id="cs-imp"'+(Number(c.can_import)?' checked':'')+'><span class="tr"></span></label></div>'+
    '<div class="set" style="padding:18px 0;border-top:1px solid var(--line)"><div class="tx"><b>تصدير ومشاركة</b><span>السماح بمشاركة الأرقام من الجهاز</span></div><label class="sw"><input type="checkbox" id="cs-exp2"'+(Number(c.can_export)?' checked':'')+'><span class="tr"></span></label></div>'+
    '<div style="margin-top:8px"><div class="kv"><span>الاستخدام</span><b dir="ltr">'+esc((Number(c.uses)||0)+' / '+(Number(c.max_uses)||0))+'</b></div>'+
    '<div class="kv"><span>الانتهاء</span><b>'+esc(ms(c.expires_at)?dShort(c.expires_at):'بدون انتهاء')+'</b></div>'+
    '<div class="kv"><span>اتعمل</span><b>'+esc(ago(c.created_at))+'</b></div></div>';
  var foot='<div class="sheet-f" style="justify-content:flex-start;gap:24px;padding-top:14px">'+
    '<button class="btn ghost sm" id="cs-revoke">'+(s==='revoked'?'استرجاع الكود':'إلغاء الكود')+'</button>'+
    '<button class="btn ghost sm" id="cs-del">حذف الكود</button>'+
    '<button class="btn ghost sm" id="cs-copy">نسخ</button></div>';
  sheet({
    title:c.code, sub:statusSub(CODE_WORD[s],CODE_DOT[s]), body:body, foot:foot, okLabel:'حفظ',
    onOk:function(host){
      var payload={code:c.code,label:$('cs-label').value,note:$('cs-note').value,
        max_uses:Number($('cs-uses').value)||1, offline_hours:Number($('cs-off').value)||0,
        expires_days:Number($('cs-exp').value)||0,
        can_import:$('cs-imp').checked?1:0, can_export:$('cs-exp2').checked?1:0};
      act('/api/admin/codes/update',payload,'اتحفظ');
    }
  });
  var rv=$('cs-revoke');
  if(rv) rv.onclick=function(){
    if(s==='revoked'){act('/api/admin/codes/revoke',{code:c.code,revoked:0},'اتسترجع');return}
    confirmSheet('إلغاء الكود؟','الكود هيتوقف عن التفعيل فوراً، والأجهزة اللي اتفعّلت بيه مش هتتأثر.','إلغاء الكود',
      function(){act('/api/admin/codes/revoke',{code:c.code,revoked:1},'اتلغى')});
  };
  var del=$('cs-del');
  if(del) del.onclick=function(){
    confirmSheet('حذف الكود؟','الكود هيتشال من القاعدة نهائياً. الخطوة دي مفيش رجوع فيها.','حذف',
      function(){act('/api/admin/codes/delete',{code:c.code},'اتحذف')});
  };
  var cp=$('cs-copy');
  if(cp) cp.onclick=function(){copyText(c.code,cp)};
}

function openDevice(id){
  var d=(D.devices||[]).filter(function(x){return x.id===id})[0];
  if(!d) return;
  var s=devState(d);
  var body=
    '<div class="field"><label for="ds-name">اسم الجهاز</label><input id="ds-name" class="inp" maxlength="60" value="'+esc(d.name||'')+'" placeholder="' + esc(d.model||'بدون اسم') + '"></div>'+
    '<div class="field"><label for="ds-note">ملاحظة</label><input id="ds-note" class="inp" maxlength="200" value="'+esc(d.note||'')+'" placeholder="اختياري"></div>'+
    '<div class="field"><label for="ds-off">وضع الأوفلاين</label><select id="ds-off" class="inp">'+
      [[0,'إنترنت مطلوب'],[24,'٢٤ ساعة'],[72,'٣ أيام'],[168,'أسبوع'],[9999,'بدون حد']].map(function(o){
        return '<option value="'+o[0]+'"'+(Number(d.offline_hours)===o[0]?' selected':'')+'>'+o[1]+'</option>'}).join('')+'</select></div>'+
    '<div class="set" style="padding:18px 0;border-top:1px solid var(--line)"><div class="tx"><b>بدء الحملات</b><span>السماح للجهاز يبدأ حملة</span></div><label class="sw"><input type="checkbox" id="ds-start"'+(Number(d.can_start)?' checked':'')+'><span class="tr"></span></label></div>'+
    '<div class="set" style="padding:18px 0;border-top:1px solid var(--line)"><div class="tx"><b>استيراد أرقام</b><span>السماح بسحب الأرقام</span></div><label class="sw"><input type="checkbox" id="ds-imp"'+(Number(d.can_import)?' checked':'')+'><span class="tr"></span></label></div>'+
    '<div class="set" style="padding:18px 0;border-top:1px solid var(--line)"><div class="tx"><b>تصدير ومشاركة</b><span>السماح بمشاركة الأرقام</span></div><label class="sw"><input type="checkbox" id="ds-exp"'+(Number(d.can_export)?' checked':'')+'><span class="tr"></span></label></div>'+
    '<div style="margin-top:8px">'+
      '<div class="kv"><span>الموديل</span><b>'+esc(d.model||'—')+'</b></div>'+
      '<div class="kv"><span>الإصدار</span><b>'+esc(d.app_version||'—')+' · '+esc(d.os||'—')+'</b></div>'+
      '<div class="kv"><span>الكود</span><b dir="ltr">'+esc(d.code||'—')+'</b></div>'+
      '<div class="kv"><span>آخر ظهور</span><b>'+esc(ago(d.last_seen))+'</b></div>'+
      '<div class="kv"><span>مكالمات اليوم</span><b dir="ltr">'+esc(nf(d.calls_today)+' / '+nf(d.answered_today))+'</b></div>'+
    '</div>';
  var foot='<div class="sheet-f" style="justify-content:flex-start;gap:24px;padding-top:14px">'+
    '<button class="btn ghost sm" id="ds-susp">'+(s==='suspended'?'إرجاع الجهاز':'إيقاف الجهاز')+'</button>'+
    '<button class="btn ghost sm" id="ds-logout">طرد الجهاز</button>'+
    '<button class="btn ghost sm" id="ds-del">حذف</button></div>';
  sheet({
    title:d.name||d.model||'جهاز', sub:statusSub(DEV_WORD[s],DEV_DOT[s]), body:body, foot:foot, okLabel:'حفظ',
    onOk:function(){
      act('/api/admin/devices/update',{id:d.id,name:$('ds-name').value,note:$('ds-note').value,
        offline_hours:Number($('ds-off').value)||0,
        can_start:$('ds-start').checked?1:0,can_import:$('ds-imp').checked?1:0,can_export:$('ds-exp').checked?1:0},'اتحفظ');
    }
  });
  var sp=$('ds-susp');
  if(sp) sp.onclick=function(){
    var to=s==='suspended'?'active':'suspended';
    if(to==='active'){act('/api/admin/devices/update',{id:d.id,status:'active'},'اتفعّل');return}
    confirmSheet('إيقاف الجهاز؟','الجهاز مش هيعرف يبدأ حملة لحد ما ترجّعه.','إيقاف',
      function(){act('/api/admin/devices/update',{id:d.id,status:'suspended'},'اتوقف')});
  };
  var lo=$('ds-logout');
  if(lo) lo.onclick=function(){
    confirmSheet('طرد الجهاز؟','هيتطلب تسجيل دخول جديد بالكود على الجهاز ده.','طرد',
      function(){act('/api/admin/devices/logout',{id:d.id},'اتطرد')});
  };
  var dl=$('ds-del');
  if(dl) dl.onclick=function(){
    confirmSheet('حذف الجهاز؟','هيتشال مع سجل أحداثه نهائياً. مفيش رجوع في الخطوة دي.','حذف',
      function(){act('/api/admin/devices/delete',{id:d.id},'اتحذف')});
  };
}

function openIssue(){
  var body=
    '<div class="field"><label for="is-count">عدد الأكواد</label><input id="is-count" class="inp short" type="number" min="1" max="50" dir="ltr" value="1"></div>'+
    '<div class="field"><label for="is-label">اسم أو ملاحظة</label><input id="is-label" class="inp" maxlength="60" placeholder="مثلا: فريق المبيعات"></div>'+
    '<div class="field"><label for="is-uses">أجهزة لكل كود</label><input id="is-uses" class="inp short" type="number" min="1" max="10000" dir="ltr" value="'+esc(Number(SET.default_max_uses)||1)+'"></div>'+
    '<div class="field"><label for="is-exp">الصلاحية</label><select id="is-exp" class="inp">'+
      [[0,'بدون انتهاء'],[1,'يوم'],[7,'أسبوع'],[30,'شهر'],[90,'٣ شهور'],[365,'سنة']].map(function(o){
        return '<option value="'+o[0]+'"'+(Number(SET.default_validity_days)===o[0]?' selected':'')+'>'+o[1]+'</option>'}).join('')+'</select></div>'+
    '<div class="field"><label for="is-off">وضع الأوفلاين</label><select id="is-off" class="inp">'+
      [[0,'إنترنت مطلوب'],[24,'٢٤ ساعة'],[72,'٣ أيام'],[168,'أسبوع'],[9999,'بدون حد']].map(function(o){
        return '<option value="'+o[0]+'"'+(Number(SET.default_offline_hours)===o[0]?' selected':'')+'>'+o[1]+'</option>'}).join('')+'</select></div>';
  sheet({
    title:'كود جديد', sub:'الأكواد بتظهر في القايمة على طول', body:body, okLabel:'إصدار',
    onOk:function(){
      var payload={count:Number($('is-count').value)||1,label:$('is-label').value,
        max_uses:Number($('is-uses').value)||1, expires_days:Number($('is-exp').value)||0,
        offline_hours:Number($('is-off').value)||0};
      act('/api/admin/codes',payload,null,function(res){
        var list=(res&&res.codes)||[];
        toast(list.length>1?('اتعمل '+list.length+' كود'):'اتعمل كود');
        if(list.length===1) copyText(list[0]);
        if(list.length>1) copyText(list.join('\\n'));
      });
    }
  });
}

function act(path,payload,okMsg,after){
  return api(path,'POST',payload).then(function(res){
    if(okMsg) toast(okMsg);
    if(after) after(res);
    closeSheet();
    return load();
  }).catch(function(e){
    toast(errText(e),{err:true});
  });
}

/* ---------------- settings ---------------- */
function saveSettings(){
  var payload={default_validity_days:Number($('s-validity').value)||0,
    default_max_uses:Number($('s-uses').value)||1,
    default_offline_hours:Number($('s-offline').value)||0,
    maintenance:$('s-maint').checked?1:0,
    heartbeat_sec:Number($('s-hb').value)||300};
  var b=$('saveSettings'); b.disabled=true;
  api('/api/admin/settings','POST',payload).then(function(res){
    if(res&&res.settings) SET=mergeSettings(res.settings);
    toast('الإعدادات اتحفظت'); b.disabled=false; renderSettings();
  }).catch(function(e){toast(errText(e),{err:true});b.disabled=false});
}

/* ---------------- views ---------------- */
function setView(v){
  VIEW=v;
  ['overview','codes','devices','activity','settings'].forEach(function(x){
    var el=$('view-'+x); if(el) el.classList.toggle('hide',x!==v);
  });
  Array.prototype.forEach.call(document.querySelectorAll('#tabs .tab'),function(t){
    t.classList.toggle('on',t.getAttribute('data-view')===v);
  });
  try{if(history.replaceState)history.replaceState(null,'','#'+v)}catch(e){}
  try{
    if(v==='overview'){renderStats();renderAttention()}
    if(v==='codes') renderCodes();
    if(v==='devices') renderDevices();
    if(v==='activity'){renderActivity(); if(!D.events.length) loadEvents();}
    if(v==='settings'){renderSettings();renderNotice()}
  }catch(e){}
  var sec=$('view-'+v);
  if(sec&&!RM){sec.classList.remove('fade-in');void sec.offsetWidth;sec.classList.add('fade-in')}
  try{
    var act2=document.querySelector('#tabs .tab.on');
    if(act2&&act2.scrollIntoView) act2.scrollIntoView({block:'nearest',inline:'nearest',behavior:RM?'auto':'smooth'});
  }catch(e){}
  window.scrollTo({top:0,behavior:RM?'auto':'smooth'});
  motion();
}

/* ---------------- motion ---------------- */
function ink(){
  var host=$('tabs'), bar=$('tabInk');
  if(!host||!bar) return;
  var on=host.querySelector('.tab.on');
  if(!on||!on.offsetWidth){bar.classList.remove('on');return}
  bar.style.width=on.offsetWidth+'px';
  bar.style.transform='translate('+on.offsetLeft+'px,0)';
  bar.classList.add('on');
}
function stagger(){
  if(RM) return;
  [['#attList .row',9],['#codeList .row',11],['#devList .row',11],['#actList .row',12],['.set',6]].forEach(function(p){
    var n=document.querySelectorAll(p[0]);
    for(var i=0;i<n.length;i++) n[i].style.setProperty('--i',Math.min(i,p[1]));
  });
}
function motion(){try{if(!RM)stagger();ink()}catch(e){}}
function hookMotion(){
  if(!RM) document.addEventListener('pointerdown',function(e){
    var t=e.target, b=t&&t.closest?t.closest('.btn.p'):null;
    if(!b) return;
    var r=b.getBoundingClientRect();
    var s=document.createElement('span'); s.className='rip';
    s.style.left=(e.clientX-r.left)+'px'; s.style.top=(e.clientY-r.top)+'px';
    b.appendChild(s); setTimeout(function(){if(s.parentNode)s.remove()},620);
  },{passive:true});
  window.addEventListener('resize',function(){ink()});
  var host=$('tabs'); if(host) host.addEventListener('scroll',function(){ink()},{passive:true});
  setTimeout(ink,60); setTimeout(ink,420);
}

/* ---------------- boot ---------------- */
function boot(){
  Array.prototype.forEach.call(document.querySelectorAll('#tabs .tab'),function(t){
    t.onclick=function(){setView(t.getAttribute('data-view'))};
  });
  $('loginForm').onsubmit=function(e){e.preventDefault();doLogin()};
  (function(){
    var t=$('tok'), eye=$('tokEye'), paste=$('tokPaste'), len=$('tokLen'), info=$('tokInfo');
    if(!t) return;
    function upd(){
      var v=t.value;
      if(len) len.textContent=v?(v.length+' حرف'):'';
      if(!info) return;
      if(/^O2D-/i.test(v.trim())) info.textContent='ده شكله كود تفعيل تطبيق، مش رمز الأدمن.';
      else if(/\\s/.test(v.trim())) info.textContent='في مسافة جوه الرمز، وده مش هيقبله السيرفر.';
      else info.textContent='حساس لحالة الحروف، من غير مسافات.';
    }
    t.addEventListener('input',upd); upd();
    if(eye) eye.onclick=function(){
      var show=t.type==='password';
      t.type=show?'text':'password'; eye.textContent=show?'إخفاء':'إظهار';
      try{t.focus();t.setSelectionRange(t.value.length,t.value.length)}catch(e){}
    };
    if(paste) paste.onclick=function(){
      if(navigator.clipboard&&navigator.clipboard.readText){
        navigator.clipboard.readText().then(function(s){t.value=(s||'').trim();upd();t.focus()},
          function(){toast('مقدرتش أقرا الحافظة، الصق بإيدك',{err:true})});
      } else toast('الصق بإيدك من قائمة اللصق',{err:true});
    };
  })();
  $('outBtn').onclick=function(){confirmSheet('تسجيل الخروج؟','الرمز هيتشال من الجهاز ده.','خروج',function(){closeSheet();doLogout()})};
  $('refreshBtn').onclick=function(){load()};
  $('newCodeBtn').onclick=openIssue;
  $('saveSettings').onclick=saveSettings;
  $('noticeRow').onclick=openNotices;
  if($('defRow')) $('defRow').onclick=openDefaults;
  $('codeSearchBtn').onclick=function(){
    var w=$('codeSearchWrap'); w.classList.toggle('hide');
    if(!w.classList.contains('hide')) $('codeSearch').focus();
  };
  $('codeSearch').addEventListener('input',function(){Q.codes=this.value;renderCodes()});
  $('codeFilterBtn').onclick=function(){
    var box=$('codeChips'); box.classList.toggle('hide');
    if(!box.children.length) codeChips();
  };
  $('devSearchBtn').onclick=function(){
    var w=$('devSearchWrap'); w.classList.toggle('hide');
    if(!w.classList.contains('hide')) $('devSearch').focus();
  };
  $('devSearch').addEventListener('input',function(){Q.devices=this.value;renderDevices()});
  $('devFilterBtn').onclick=function(){
    var box=$('devChips'); box.classList.toggle('hide');
    if(!box.children.length) devChips();
  };
  $('actFilterBtn').onclick=function(){
    var box=$('actChips'); box.classList.toggle('hide');
    if(!box.children.length) actChips();
  };
  try{TOKEN=localStorage.getItem('o2admin')||''}catch(e){TOKEN=''}
  if(TOKEN){
    api('/api/admin/overview').then(function(d){
      showApp();
      RERR=[]; try{apply(d)}catch(e){RERR.push('apply: '+((e&&e.message)||e))}
      startTimer();
      var h=(location.hash||'').replace('#','');
      if(['overview','codes','devices','activity','settings'].indexOf(h)>=0) setView(h);
    }).catch(function(e){
      var st=(e&&e.api&&e.api.status)||0;
      if(st===401) doLogout('expired');
      else {showLogin(); $('lerr').innerHTML='<div class="err">'+IC.alert+'<span>'+esc(errText(e))+'</span></div>';}
    });
  } else showLogin();
}
function doLogin(){
  var v=$('tok').value.trim(); if(!v)return;
  TOKEN=v; $('lerr').innerHTML=''; setBusy(true);
  api('/api/admin/overview',null,null,{keepSession:true}).then(function(d){
    try{localStorage.setItem('o2admin',TOKEN)}catch(e){}
    showApp();
    RERR=[]; try{apply(d)}catch(e){RERR.push('apply: '+((e&&e.message)||e))}
    startTimer(); setBusy(false);
    if(RERR.length) toast('دخلت، بس فيه جزء مقدرش يترسم: '+RERR[0],{err:true});
  }).catch(function(e){
    TOKEN=''; setBusy(false);
    var extra='', st=(e&&e.api&&e.api.status)||0;
    if(st===401){
      if(/^O2D-/i.test(v)) extra='<div class="ldet">اللي كتبته شكله كود تفعيل تطبيق (O2D-...)، والرمز المطلوب هنا هو ADMIN_TOKEN اللي انت عملته في Cloudflare.</div>';
      else extra='<div class="ldet">اللي كتبته طوله '+v.length+' حرف. قارنه بقيمة <code>ADMIN_TOKEN</code> بالظبط: نفس الحروف، من غير مسافات زيادة في الأول أو الآخر.</div>';
    } else if(st===503&&e.api.code==='admin_token_not_set'){
      extra='<div class="ldet">افتح Cloudflare ← الـ Worker ← Settings ← Variables and Secrets، ضيف Secret اسمه <code>ADMIN_TOKEN</code>، اعمل Deploy، وجرب تاني.</div>';
    } else if(st>=500){
      extra='<div class="ldet">السيرفر نفسه واقع أو بيرمي خطأ، مش الرمز. لو الخطأ فضل، ابعتلي التفاصيل دي.</div>';
    }
    $('lerr').innerHTML='<div class="err">'+IC.alert+'<span>'+esc(errText(e))+'</span></div>'+extra+
      '<button type="button" class="btn ghost sm" id="lerrCopy" style="margin-top:10px">انسخ التفاصيل</button>';
    var b=$('lerrCopy'); if(b) b.onclick=function(){copyText(errDetails(e),b)};
    try{$('tok').focus()}catch(err){}
  });
}

boot();
hookMotion();

/* ================= v8: counters, notice list, defaults ================= */
var PERIOD='today', HIDDEN=[];
try{var hp=localStorage.getItem('o2admin.period'); if(hp&&['today','d7','d30','all'].indexOf(hp)>=0) PERIOD=hp;}catch(e){}
var HIDDEN_DEFAULT=['campaigns'];
HIDDEN=HIDDEN_DEFAULT.slice();
try{var hj=localStorage.getItem('o2admin.counters'); if(hj) HIDDEN=JSON.parse(hj)||[];}catch(e){}

var PERIODS=[['today','اليوم','Today'],['d7','٧ أيام','7 days'],['d30','٣٠ يوم','30 days'],['all','الكل','All time']];
var COUNTERS=[
  {k:'calls',       f:'calls',       ar:'اتصالات',    en:'Calls',          p:1},
  {k:'answer',      f:'rate',        ar:'نسبة الردّ',  en:'Answer rate',    p:1, suf:'%'},
  {k:'devices',     f:'active',      ar:'أجهزة نشطة',  en:'Active devices', p:1},
  {k:'activations', f:'activations', ar:'تفعيلات',     en:'Activations',    p:1},
  {k:'campaigns',   f:'campaigns',   ar:'حملات',       en:'Campaigns',      p:1},
  {k:'codes',       f:'codes',       ar:'أكواد متاحة', en:'Codes available',p:0}
];
function periodName(p){for(var i=0;i<PERIODS.length;i++) if(PERIODS[i][0]===p) return L(PERIODS[i][1],PERIODS[i][2]); return ''}
function statVal(k,p){
  if(k==='codes'){var f=0;(D.codes||[]).forEach(function(c){if(codeState(c)==='free') f++});return f}
  var c=COUNTERS.filter(function(x){return x.k===k})[0]||{};
  var s=(D.stats&&D.stats[p])||{};
  return Number(s[c.f||k]||0)||0;
}
function visibleCounters(){
  var out=COUNTERS.filter(function(c){return HIDDEN.indexOf(c.k)<0});
  return out.length?out:COUNTERS.slice(0,1);
}
function renderStats(){
  var box=$('stats'); if(!box) return;
  var list=visibleCounters();
  box.innerHTML=list.map(function(c,i){
    return '<button class="stat" data-c="'+c.k+'" style="--i:'+i+'">'+
      '<b id="sv'+i+'">0</b><span>'+esc(L(c.ar,c.en))+'</span></button>';
  }).join('');
  list.forEach(function(c,i){countUp($('sv'+i),statVal(c.k,PERIOD),c.suf||'')});
  Array.prototype.forEach.call(box.querySelectorAll('[data-c]'),function(b){
    b.onclick=function(){openCounter(b.getAttribute('data-c'))};
  });
  var seg=$('statPeriod');
  if(seg) Array.prototype.forEach.call(seg.querySelectorAll('[data-p]'),function(b){
    b.classList.toggle('on',b.getAttribute('data-p')===PERIOD);
    b.onclick=function(){PERIOD=b.getAttribute('data-p');try{localStorage.setItem('o2admin.period',PERIOD)}catch(e){};renderStats()};
  });
  var cu=$('statCustom'); if(cu) cu.onclick=openCustom;
}

/* ---- counter detail ---- */
function devById(id){return (D.devices||[]).filter(function(d){return d.id===id})[0]||null}
function devName(d){return d?(d.name||d.model||L('بدون اسم','Unnamed')):L('جهاز محذوف','Deleted device')}
function shortUid(d){return ((d&&d.uid)||'').slice(0,10)}
function daysIn(p){return p==='today'?1:(p==='d7'?7:(p==='d30'?30:Math.max(1,Math.round((Date.now()-Math.min.apply(null,(D.devices||[]).map(function(d){return Number(d.created_at)||Date.now()}))) / 86400000))))}

function counterRows(k,p){
  var s=(D.stats&&D.stats[p])||{}, t=Date.now();
  var calls=Number(s.calls||0), ans=Number(s.answered||0), rate=Number(s.rate||0);
  var devs=D.devices||[], codes=D.codes||[];
  if(k==='calls') return [
    [L('مردود عليها','Answered'), nf(ans)],
    [L('مش مردود عليها','Not answered'), nf(Math.max(0,calls-ans))],
    [L('نسبة الردّ','Answer rate'), rate+'%'],
    [L('المتوسط في اليوم','Daily average'), nf(Math.round(calls/daysIn(p)))]
  ];
  if(k==='answer') return [
    [L('مكالمات','Calls'), nf(calls)],
    [L('مردود عليها','Answered'), nf(ans)],
    [L('أعلى جهاز','Top device'), topDeviceName(s)]
  ];
  if(k==='devices') return [
    [L('كل الأجهزة','All devices'), nf(devs.length)],
    [L('نشطة في الفترة','Active in this period'), nf(Number(s.active||0))],
    [L('موقوفة','Suspended'), nf(devs.filter(function(d){return devState(d)==='suspended'}).length)],
    [L('متصلة دلوقتي','Online right now'), nf(devs.filter(function(d){return devState(d)==='online'}).length)]
  ];
  if(k==='activations') return [
    [L('كل الأجهزة','All devices'), nf(devs.length)],
    [L('اتفعّلت في الفترة','Activated in this period'), nf(Number(s.activations||0))],
    [L('آخر تفعيل','Last activation'), devs.length?dShort(Math.max.apply(null,devs.map(function(d){return Number(d.created_at)||0}))):'—']
  ];
  if(k==='campaigns') return [
    [L('حملات اتبدأت','Campaigns started'), nf(Number(s.campaigns||0))],
    [L('أجهزة اشتغلت','Devices that ran'), nf(devs.filter(function(d){return Number(d.last_campaign||0)>=pStart(p)}).length)],
    [L('آخر حملة','Last campaign'), ago(Math.max.apply(null,[0].concat(devs.map(function(d){return Number(d.last_campaign)||0}))))]
  ];
  var free=0,used=0,exp=0,rev=0;
  codes.forEach(function(c){var st=codeState(c); if(st==='free')free++; else if(st==='used')used++; else if(st==='expired')exp++; else if(st==='revoked')rev++;});
  return [
    [L('متاحة','Available'), nf(free)],
    [L('مستخدمة','Used'), nf(used)],
    [L('منتهية','Expired'), nf(exp)],
    [L('ملغاة','Revoked'), nf(rev)]
  ];
}
function topDeviceName(s){
  var bd=(s&&s.by_device)||[];
  if(!bd.length) return '—';
  var d=devById(bd[0].id);
  return (d?devName(d):L('جهاز محذوف','Deleted device'))+' · '+nf(bd[0].calls);
}
function barsHTML(k){
  if(k!=='calls'&&k!=='answer') return '';
  var daily=D.daily||[];
  if(!daily.length) return '';
  var max=1; daily.forEach(function(d){max=Math.max(max,Number(d.c)||0)});
  var today=new Date().toISOString().slice(0,10);
  return '<div class="cbars">'+daily.map(function(d){
    var v=k==='calls'?Number(d.c)||0:Math.round((Number(d.a)||0)/Math.max(1,Number(d.c)||0)*100);
    var h=Math.max(2,Math.round(v/Math.max(1,max)*42));
    return '<i class="'+(d.d===today?'on':'')+'" style="height:'+h+'px" title="'+esc(d.d)+'"></i>';
  }).join('')+'</div><div class="cnote">'+esc(L('آخر ١٤ يوم','Last 14 days'))+'</div>';
}
function pStart(p){
  var now=Date.now(), d=new Date();
  if(p==='today'){d.setHours(0,0,0,0);return d.getTime()}
  if(p==='d7') return now-6*86400000;
  if(p==='d30') return now-29*86400000;
  return 0;
}
var CTP=null;
function counterBody(k,p){
  var c=COUNTERS.filter(function(x){return x.k===k})[0];
  return '<div class="seg" id="ctP">'+PERIODS.map(function(x){
      return '<button type="button" class="link'+(x[0]===p?' on':'')+'" data-ctp="'+x[0]+'">'+esc(L(x[1],x[2]))+'</button>';
    }).join('')+'</div>'+
    '<div class="kv" style="margin-top:16px"><span>'+esc(L('القيمة','Value'))+'</span><b>'+(c.suf==='%'?statVal('answer',p)+'%':nf(statVal(k,p)))+'</b></div>'+
    counterRows(k,p).map(function(r){return '<div class="kv"><span>'+esc(r[0])+'</span><b>'+esc(r[1])+'</b></div>'}).join('')+
    barsHTML(k);
}
function openCounter(k){
  var c=COUNTERS.filter(function(x){return x.k===k})[0]; if(!c) return;
  CTP=PERIOD;
  sheet({
    title:L(c.ar,c.en),
    sub:esc(c.p?L('كل اللي داخل الرقم ده','What is inside this number'):L('حالة دلوقتي، مش مرتبطة بفترة','Current state, not tied to a period')),
    body:counterBody(k,CTP), okLabel:null,
    foot:'<div class="sheet-f" style="justify-content:space-between;padding-top:16px">'+
      '<button class="btn ghost sm" id="ctHide">'+esc(L('إخفاء العداد','Hide this counter'))+'</button>'+
      '<button class="btn ghost sm" data-cancel>'+esc(L('إغلاق','Close'))+'</button></div>'
  });
  wireCounter(k);
}
function wireCounter(k){
  Array.prototype.forEach.call(document.querySelectorAll('[data-ctp]'),function(b){
    b.onclick=function(){
      CTP=b.getAttribute('data-ctp');
      var host=document.querySelector('.sheet-b'); if(host) host.innerHTML=counterBody(k,CTP);
      wireCounter(k);
    };
  });
  var h=$('ctHide');
  if(h) h.onclick=function(){
    if(HIDDEN.indexOf(k)<0) HIDDEN.push(k);
    try{localStorage.setItem('o2admin.counters',JSON.stringify(HIDDEN))}catch(e){}
    closeSheet(); renderStats(); toast(L('اتشال من النظرة العامة','Removed from the overview'));
  };
}
function openCustom(){
  var body='<div class="list">'+COUNTERS.map(function(c){
    return '<div class="set"><div class="tx"><b>'+esc(L(c.ar,c.en))+'</b><span>'+
      esc(c.p?L('بيتحسب بالفترة المختارة','Counts for the chosen period'):L('حالة دلوقتي','Current state'))+
      '</span></div><label class="sw"><input type="checkbox" data-ck="'+c.k+'"'+(HIDDEN.indexOf(c.k)<0?' checked':'')+'><span class="tr"></span></label></div>';
  }).join('')+'</div>';
  sheet({
    title:L('عدادات النظرة العامة','Overview counters'),
    sub:esc(L('اختار اللي يظهر','Pick the ones you want to see')),
    body:body, okLabel:L('تم','Done'),
    onOk:function(){
      var out=[];
      Array.prototype.forEach.call(document.querySelectorAll('[data-ck]'),function(el){
        if(!el.checked) out.push(el.getAttribute('data-ck'));
      });
      HIDDEN=out;
      try{localStorage.setItem('o2admin.counters',JSON.stringify(HIDDEN))}catch(e){}
      closeSheet(); renderStats();
    }
  });
}

/* ---- server messages: a list, each with a target ---- */
function noticeState(n){
  var t=Date.now(), st=Number(n.starts_at)||0, en=Number(n.ends_at)||0;
  if(!Number(n.enabled)) return {ar:'مقفولة',en:'Off'};
  if(st&&t<st) return {ar:'مجدولة',en:'Scheduled'};
  if(en&&t>en) return {ar:'خلص وقتها',en:'Expired'};
  return {ar:'ظاهرة دلوقتي',en:'Live now'};
}
function noticeTargetLabel(n){
  if(!n) return '';
  if(!n.target||n.target==='*') return L('الكل','Everyone');
  var d=devById(n.target);
  return d?devName(d):L('جهاز محذوف','Deleted device');
}
function liveNotices(){
  return (D.notices||[]).filter(function(n){
    var t=Date.now(), st=Number(n.starts_at)||0, en=Number(n.ends_at)||0;
    return Number(n.enabled)&&String(n.text||'').trim()&&(!st||t>=st)&&(!en||t<=en);
  });
}
function renderNotice(){
  var el=$('noticeState'), dot=$('noticeDot');
  var list=D.notices||[];
  if(!el) return;
  if(!list.length){ el.textContent=L('مفيش رسائل','No messages'); if(dot) dot.className='dot dim'; return }
  var live=liveNotices()[0];
  var n=live||list[0];
  var st=noticeState(n);
  el.textContent=noticeTargetLabel(n)+' · '+L(st.ar,st.en);
  if(dot) dot.className='dot'+(live?'':' dim');
}
function openNotices(){
  var list=D.notices||[];
  var body=list.length? '<div class="list">'+list.map(function(n){
      var st=noticeState(n);
      return '<div class="set" style="align-items:center">'+
        '<button type="button" class="tx txb" data-n="'+esc(n.id)+'"><b>'+esc(String(n.text||'').slice(0,70))+'</b>'+
        '<span>'+esc(noticeTargetLabel(n))+' · '+esc(L(st.ar,st.en))+'</span></button>'+
        '<label class="sw"><input type="checkbox" data-non="'+esc(n.id)+'"'+(Number(n.enabled)?' checked':'')+'><span class="tr"></span></label>'+
        '</div>';
    }).join('')+'</div>'
    : '<div class="empty">'+esc(L('مفيش رسائل لسه','No messages yet'))+'</div>';
  sheet({
    title:L('رسائل السيرفر','Server messages'),
    sub:esc(L('كل رسالة ليها هدف ووقت، وتقدر تقفلها','Each message has a target and a window, and can be switched off')),
    body:body, okLabel:L('رسالة جديدة','New message'),
    onOk:function(){ openNotice(null) }
  });
  Array.prototype.forEach.call(document.querySelectorAll('.sheet-b [data-n]'),function(b){
    b.onclick=function(){ openNotice(b.getAttribute('data-n')) };
  });
  Array.prototype.forEach.call(document.querySelectorAll('.sheet-b [data-non]'),function(el){
    el.onchange=function(){
      var id=el.getAttribute('data-non'), on=el.checked?1:0;
      api('/api/admin/message','POST',msgToggle(id,on)).then(function(res){
        if(res&&res.message!==undefined){D.message=res.message||null;D.notices=messageToNotices(D.message)}
        renderNotice(); toast(L(on?'اتفتحت':'اتقفلت',on?'Switched on':'Switched off'));
        openNotices();
      }).catch(function(e){el.checked=!on;toast(errText(e),{err:true})});
    };
  });
}
function recipHTML(st){
  if(st.target==='*') return '<div class="cnote">'+esc(L('الرسالة توصل لكل الأجهزة','The message reaches every device'))+'</div>';
  var chosen=devById(st.target);
  var rows=(D.devices||[]).map(function(d){
    var on=d.id===st.target;
    return '<button type="button" class="row" data-pick="'+esc(d.id)+'" data-q="'+esc((devName(d)+' '+(d.model||'')+' '+(d.uid||'')).toLowerCase())+'" style="min-height:58px">'+
      '<span class="dot '+(devState(d)==='online'?'':'dim')+'"></span>'+
      '<span class="t">'+esc(devName(d))+'<span class="sub">'+esc((d.name&&d.model?d.model+' · ':'')+shortUid(d))+'</span></span>'+
      (on?IC.chev:'')+'</button>';
  }).join('');
  return (chosen?'':'')+
    '<div class="searchline" style="margin:6px 0 0"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>'+
    '<input id="nt-q" placeholder="'+esc(L('دوّر باسم الجهاز','Search by device name'))+'" autocomplete="off"></div>'+
    '<div class="list" id="nt-picks" style="margin-top:8px;max-height:264px;overflow:auto">'+(rows||
      '<div class="empty" style="padding:20px">'+esc(L('مفيش أجهزة لسه','No devices yet'))+'</div>')+'</div>';
}
function openNotice(id){
  var list=D.notices||[];
  var n=id?list.filter(function(x){return String(x.id)===String(id)})[0]:null;
  var st={
    target:(n&&n.target)||'*',
    tone:(n&&n.tone)||SET.notice_def_tone||'info',
    show:Number(n?n.show_sec:SET.notice_def_show_sec)||0,
    enabled:n?Number(n.enabled):1
  };
  var tones=[['info','هادية','Quiet'],['strong','واضحة','Clear'],['alert','قوية','Strong']];
  var durs=[[0,'لحد ما يقفلها','Until closed'],[10,'١٠ ثواني','10 seconds'],[30,'٣٠ ثانية','30 seconds'],[60,'دقيقة','A minute'],[300,'٥ دقايق','5 minutes']];
  var body=
    '<div class="field"><label>'+esc(L('المرسل إليه','Recipient'))+'</label><div class="seg" id="nt-target">'+
      '<button type="button" class="link'+(st.target==='*'?' on':'')+'" data-t="*">'+esc(L('كل اليوزرز','Everyone'))+'</button>'+
      '<button type="button" class="link'+(st.target!=='*'?' on':'')+'" data-t="one">'+esc(L('يوزر معين','One user'))+'</button>'+
    '</div></div>'+
    '<div id="nt-recip">'+recipHTML(st)+'</div>'+
    '<div class="field"><label for="nt-text">'+esc(L('نص الرسالة','Message text'))+'</label>'+
      '<textarea id="nt-text" class="inp" maxlength="500" placeholder="'+esc(L('مثلا: صيانة السيرفر النهاردة ٦ مساءً','e.g. Server maintenance today at 6pm'))+'">'+esc((n&&n.text)||'')+'</textarea></div>'+
    '<div class="field"><label>'+esc(L('قوة الرسالة','Message weight'))+'</label><div class="seg" id="nt-tone">'+
      tones.map(function(t){return '<button type="button" class="link'+((st.tone||'info')===t[0]?' on':'')+'" data-tone="'+t[0]+'">'+esc(L(t[1],t[2]))+'</button>'}).join('')+'</div></div>'+
    '<div class="field"><label for="nt-show">'+esc(L('مدة الظهور','Show for'))+'</label><select id="nt-show" class="inp">'+
      durs.map(function(d){return '<option value="'+d[0]+'"'+(Number(st.show)===d[0]?' selected':'')+'>'+esc(L(d[1],d[2]))+'</option>'}).join('')+'</select></div>'+
    '<div class="field"><label for="nt-bl">'+esc(L('زرار (اختياري) — النص','Button (optional) — label'))+'</label><input id="nt-bl" class="inp" maxlength="30" value="'+esc((n&&n.button_label)||'')+'" placeholder="'+esc(L('مثلا: افتح الإعدادات','e.g. Open settings'))+'"></div>'+
    '<div class="field"><label for="nt-bu">'+esc(L('الرابط اللي الزرار يفتحه','Link the button opens'))+'</label><input id="nt-bu" class="inp" dir="ltr" maxlength="300" value="'+esc((n&&n.button_url)||'')+'" placeholder="https://…"></div>'+
    '<div class="field"><label for="nt-st">'+esc(L('تبدأ','Starts'))+'</label><input id="nt-st" class="inp" type="datetime-local" value="'+toLocalInput(n?n.starts_at:0)+'"></div>'+
    '<div class="field"><label for="nt-en">'+esc(L('تنتهي','Ends'))+'</label><input id="nt-en" class="inp" type="datetime-local" value="'+toLocalInput(n?n.ends_at:0)+'"></div>'+
    (n?'<div class="kv"><span>'+esc(L('مفعّلة','Enabled'))+'</span><label class="sw"><input type="checkbox" id="nt-on"'+(st.enabled?' checked':'')+'><span class="tr"></span></label></div>':'')+
    '<div class="kv"><span>'+esc(L('الحالة','Status'))+'</span><b id="nt-state">'+esc(L(noticeState(n||{enabled:1}).ar,noticeState(n||{enabled:1}).en))+'</b></div>';
  sheet({
    title:n?L('تعديل رسالة','Edit message'):L('رسالة جديدة','New message'),
    sub:esc(L('بتظهر في التطبيق مع أول تحديث ليه (٥ دقايق كحد أقصى)، أو في ثواني بعد ما تفتحه','Shows in the app on its next update (5 minutes at most), or seconds after it is opened')),
    body:body, okLabel:L('حفظ','Save'),
    onOk:function(){
      var text=($('nt-text').value||'').trim();
      if(!text){ toast(L('اكتب نص الرسالة الأول','Write the message first'),{err:true}); return }
      var payload={
        text:text, tone:st.tone, show_sec:Number($('nt-show').value)||0,
        button_label:$('nt-bl').value, button_url:$('nt-bu').value,
        starts_at:fromLocalInput($('nt-st').value), ends_at:fromLocalInput($('nt-en').value),
        target:st.target, enabled:st.enabled
      };
      if(n) payload.id=n.id;
      api('/api/admin/message','POST',payload).then(function(res){
        if(res&&res.message!==undefined){D.message=res.message||null;D.notices=messageToNotices(D.message)}
        toast(L('الرسالة اتحفظت','Message saved')); closeSheet(); renderNotice();
      }).catch(function(e){toast(errText(e),{err:true})});
    }
  });
  // recipient control
  Array.prototype.forEach.call(document.querySelectorAll('#nt-target [data-t]'),function(b){
    b.onclick=function(){
      var t=b.getAttribute('data-t');
      if(t==='one'&&st.target==='*'){
        var first=(D.devices||[])[0];
        st.target=first?first.id:'*';
        if(!first){toast(L('مفيش أجهزة لسه','No devices yet'),{err:true});return}
      } else if(t==='*'){ st.target='*'; }
      Array.prototype.forEach.call(document.querySelectorAll('#nt-target [data-t]'),function(x){
        x.classList.toggle('on',(x.getAttribute('data-t')==='*')===(st.target==='*'));
      });
      var host=$('nt-recip'); if(host){ host.innerHTML=recipHTML(st); wireRecip(st); }
    };
  });
  Array.prototype.forEach.call(document.querySelectorAll('#nt-tone [data-tone]'),function(b){
    b.onclick=function(){
      st.tone=b.getAttribute('data-tone');
      Array.prototype.forEach.call(document.querySelectorAll('#nt-tone [data-tone]'),function(x){x.classList.toggle('on',x===b)});
    };
  });
  var on=$('nt-on'); if(on) on.onchange=function(){st.enabled=on.checked?1:0};
  wireRecip(st);
}
function wireRecip(st){
  Array.prototype.forEach.call(document.querySelectorAll('#nt-picks [data-pick]'),function(b){
    b.onclick=function(){
      st.target=b.getAttribute('data-pick');
      var host=$('nt-recip'); if(host){ host.innerHTML=recipHTML(st); wireRecip(st); }
    };
  });
  var q=$('nt-q');
  if(q) q.oninput=function(){
    var v=(q.value||'').toLowerCase();
    Array.prototype.forEach.call(document.querySelectorAll('#nt-picks [data-pick]'),function(b){
      var hit=!v||(b.getAttribute('data-q')||'').indexOf(v)>=0;
      b.classList.toggle('hide',!hit);
    });
  };
}

/* ---- message defaults ---- */
function defaultsText(){
  var tones={'info':'هادية','strong':'واضحة','alert':'قوية'};
  var durs={0:'لحد ما يقفلها',10:'١٠ ثواني',30:'٣٠ ثانية',60:'دقيقة',300:'٥ دقايق'};
  var t=L(tones[SET.notice_def_tone||'info']||'هادية',({'info':'Quiet','strong':'Clear','alert':'Strong'})[SET.notice_def_tone||'info']||'Quiet');
  var d=L(durs[Number(SET.notice_def_show_sec)||0]||'لحد ما يقفلها',({'0':'Until closed','10':'10 seconds','30':'30 seconds','60':'A minute','300':'5 minutes'})[String(Number(SET.notice_def_show_sec)||0)]||'Until closed');
  return t+' · '+d;
}
function openDefaults(){
  var tones=[['info','هادية','Quiet'],['strong','واضحة','Clear'],['alert','قوية','Strong']];
  var durs=[[0,'لحد ما يقفلها','Until closed'],[10,'١٠ ثواني','10 seconds'],[30,'٣٠ ثانية','30 seconds'],[60,'دقيقة','A minute'],[300,'٥ دقايق','5 minutes']];
  var tone=SET.notice_def_tone||'info';
  var body='<div class="field"><label>'+esc(L('قوة الرسالة','Message weight'))+'</label><div class="seg" id="df-tone">'+
      tones.map(function(t){return '<button type="button" class="link'+(tone===t[0]?' on':'')+'" data-tone="'+t[0]+'">'+esc(L(t[1],t[2]))+'</button>'}).join('')+'</div></div>'+
    '<div class="field"><label for="df-show">'+esc(L('مدة الظهور','Show for'))+'</label><select id="df-show" class="inp">'+
      durs.map(function(d){return '<option value="'+d[0]+'"'+(Number(SET.notice_def_show_sec)===d[0]?' selected':'')+'>'+esc(L(d[1],d[2]))+'</option>'}).join('')+'</select></div>';
  sheet({
    title:L('افتراضيات الرسالة','Message defaults'),
    sub:esc(L('الرسالة الجديدة تبدأ بالقيم دي','A new message starts from these')),
    body:body, okLabel:L('حفظ','Save'),
    onOk:function(){
      api('/api/admin/settings','POST',{notice_def_tone:tone,notice_def_show_sec:Number($('df-show').value)||0}).then(function(res){
        if(res&&res.settings) SET=mergeSettings(res.settings);
        if($('defState')) $('defState').textContent=defaultsText();
        toast(L('اتحفظ','Saved')); closeSheet();
      }).catch(function(e){toast(errText(e),{err:true})});
    }
  });
  Array.prototype.forEach.call(document.querySelectorAll('#df-tone [data-tone]'),function(b){
    b.onclick=function(){
      tone=b.getAttribute('data-tone');
      Array.prototype.forEach.call(document.querySelectorAll('#df-tone [data-tone]'),function(x){x.classList.toggle('on',x===b)});
    };
  });
}
function fromLocalInput(v){
  if(!v) return 0;
  var t=new Date(v).getTime();
  return isFinite(t)?t:0;
}

/* ================= i18n: Arabic is the source, English rides on top ================= */
var LK='o2admin.lang';
var LANG='ar'; try{LANG=(localStorage.getItem(LK)==='en')?'en':'ar'}catch(e){}

/** New code passes both strings; legacy markup is translated by the dictionary below. */
function L(ar,en){return LANG==='en'?en:ar}

var EN={
'تحديث':'Refresh','بحث':'Search','لصق':'Paste','لوحة تحكم O2Dialer':'O2Dialer admin panel',
'أكواد التفعيل والأجهزة المسجّلة على حسابك.':'The activation codes and devices registered on your account.',
'رمز الأدمن (ADMIN_TOKEN)':'Admin token (ADMIN_TOKEN)','أكواد التفعيل':'Activation codes',
'اليوم':'Today','٧ أيام':'7 days','٣٠ يوم':'30 days','التشغيل':'Operation',
'تحديث حالة الأجهزة كل':'Check devices every','التطبيق بيسأل السيرفر بالمدة دي وهو مفتوح':'The app asks the server at this interval while it is open',
'١٠ دقايق':'10 minutes','١٥ دقيقة':'15 minutes','٣٠ دقيقة':'30 minutes','افتراضيات الرسالة':'Message defaults',
'رسائل السيرفر':'Server messages','رسالة جديدة':'New message','تعديل رسالة':'Edit message','المرسل إليه':'Recipient',
'كل اليوزرز':'Everyone','يوزر معين':'One user','مفيش رسائل':'No messages','مفيش رسائل لسه':'No messages yet',
'مفيش أجهزة لسه':'No devices yet','دوّر باسم الجهاز':'Search by device name','مفيش جهاز بالاسم ده':'No device by that name',
'عدادات النظرة العامة':'Overview counters','تخصيص':'Customize','إخفاء العداد':'Hide this counter','إغلاق':'Close',
'القيمة':'Value','مردود عليها':'Answered','مش مردود عليها':'Not answered','المتوسط في اليوم':'Daily average',
'أعلى جهاز':'Top device','كل الأجهزة':'All devices','نشطة في الفترة':'Active in this period','متصلة دلوقتي':'Online right now',
'اتفعّلت في الفترة':'Activated in this period','آخر تفعيل':'Last activation','حملات اتبدأت':'Campaigns started',
'أجهزة اشتغلت':'Devices that ran','آخر حملة':'Last campaign','حالة دلوقتي':'Current state','مستخدمة':'Used',
'منتهية':'Expired','ملغاة':'Revoked','آخر ١٤ يوم':'Last 14 days','مفيش عدادات ظاهرة':'No counters shown',
'اتشال من النظرة العامة':'Removed from the overview','اتفتحت':'Switched on','اتقفلت':'Switched off',
'الرسالة توصل لكل الأجهزة':'The message reaches every device','مفعّلة':'Enabled','جهاز محذوف':'Deleted device',
'بيتحسب بالفترة المختارة':'Counts for the chosen period','كل اللي داخل الرقم ده':'What is inside this number',
'حالة دلوقتي، مش مرتبطة بفترة':'Current state, not tied to a period','الرسالة الجديدة تبدأ بالقيم دي':'A new message starts from these',
'أسبوع':'A week','يوم':'A day','شهر':'A month','سنة':'A year','دقيقة':'A minute','ساعة':'An hour',
'الكل':'All','حفظ':'Save','حذف':'Delete','تأكيد':'Confirm','إلغاء':'Cancel','دخول':'Sign in','خروج':'Sign out',
'إنترنت مطلوب':'Internet required','بدون اسم':'Unnamed','بدون انتهاء':'No expiry','بدون حد':'No limit',
'٢٤ ساعة':'24 hours','٣ أيام':'3 days','٣ شهور':'3 months','جهاز':'device','كود':'code',
'وضع الأوفلاين':'Offline mode','استيراد أرقام':'Import numbers','تصدير ومشاركة':'Export and share',
'اسم أو ملاحظة':'Name or note','ملاحظة':'Note','ملاحظة داخلية':'Internal note','اسم الجهاز':'Device name',
'اسم الجهاز أو الموديل':'Device name or model','كود جديد':'New code','كود أو ملاحظة':'Code or note',
'متاح':'Available','مستخدم':'Used','منتهي':'Expired','ملغي':'Revoked','موقوف':'Suspended','متصل':'Online',
'مش متصل':'Offline','لسه مفتحش':'Not opened yet','مش بيبلّغ':'Not reporting','لم يظهر بعد':'Never seen',
'الآن':'now','؟':'?','حدث':'Event','الحالة':'Status','الموديل':'Model','الإصدار':'Version','الكود':'Code',
'آخر ظهور':'Last seen','آخر تحديث':'Updated','اتصالات اليوم':"Today's calls",'مكالمات اليوم':"Today's calls",
'نسبة الردّ':'Answer rate','أجهزة متصلة':'Connected devices','أكواد متاحة':'Available codes',
'محاولة تفعيل مرفوضة':'Rejected activation','إيقاف جهاز':'Suspended device','جهاز محذوف':'Device deleted',
'تفعيل جهاز':'Device activated','إعادة تفعيل على الجهاز':'Reactivated on device','تحقق مرفوض':'Check refused',
'إعادة تفعيل':'Reactivate','تغيير إعدادات':'Settings changed','بدء حملة':'Campaign started',
'انتهاء حملة':'Campaign ended','فتح التطبيق':'App opened','طرد جهاز':'Device signed out',
'إصدار أكواد':'Codes issued','تعديل كود':'Code edited','الاستخدام':'Usage','الانتهاء':'Expires','اتعمل':'Created',
'الصلاحية':'Validity','الصلاحية من دلوقتي':'Validity from now','صلاحية الكود من دلوقتي':'Code validity from now',
'أجهزة لكل كود':'Devices per code','أجهزة مسموحة':'Allowed devices','عدد الأكواد':'How many codes',
'بدء الحملات':'Start campaigns','السماح للجهاز يبدأ حملة':'Allow the device to start a campaign',
'السماح بسحب الأرقام':'Allow importing numbers','السماح بسحب الأرقام من الجهاز':'Allow pulling numbers from the device',
'السماح بمشاركة الأرقام':'Allow sharing numbers','السماح بمشاركة الأرقام من الجهاز':'Allow sharing numbers from the device',
'إرجاع الجهاز':'Restore device','إيقاف الجهاز':'Suspend device','طرد الجهاز':'Sign the device out',
'إلغاء الكود':'Revoke code','استرجاع الكود':'Restore code','حذف الكود':'Delete code','نسخ':'Copy','إصدار':'Issue',
'إخفاء':'Hide','إظهار':'Show','إرسال دلوقتي':'Send now','قفّلها':'Close it','اقفلها':'Close it',
'اتنسخ':'Copied','اتحفظ':'Saved','اتحذف':'Deleted','اتلغى':'Revoked','اتسترجع':'Restored','اتطرد':'Signed out',
'اتوقف':'Suspended','اتفعّل':'Activated','كله تمام':'All good','مفيش حاجة محتاجة منك دلوقتي':'Nothing needs you right now',
'مفيش كود بالفلتر ده':'No code matches this filter','مفيش أكواد لسه':'No codes yet',
'مفيش جهاز بالفلتر ده':'No device matches this filter','مفيش أجهزة مسجّلة لسه':'No devices registered yet',
'مفيش نشاط في الفترة دي':'No activity in this period','مفيش ولا كود متاح':'No code available',
'أجهزة موقوفة':'suspended devices','أجهزة مش بتظهر':'devices not reporting',
'جهاز لسه مفتحش التطبيق':'device has not opened the app yet','كود خلص أو انتهى':'code used or expired',
'كود بينتهي خلال أسبوع':'code expires within a week','جهاز موقوف —':'Suspended device —',
'مش بيبلّغ من':'not reporting since','· لحد':'· until','مقفولة':'Closed','ظاهرة دلوقتي':'Live now',
'مجدولة · تبدأ':'Scheduled · starts','خلص وقتها':'Expired',
'هادية':'Quiet','واضحة':'Clear','قوية':'Strong','لحد ما يقفلها':'Until closed','١٠ ثواني':'10 seconds',
'٣٠ ثانية':'30 seconds','٥ دقايق':'5 minutes','مدة الظهور':'Show for','قوة الرسالة':'Message weight',
'نص الرسالة':'Message text','زرار (اختياري) — النص':'Button (optional) — label',
'الرابط اللي الزرار يفتحه':'Link the button opens','تبدأ':'Starts','تنتهي':'Ends','رسالة للسيرفر':'Server message',
'بتوصل للأجهزة على طول، من غير تحديث':'Reaches the devices immediately, no refresh needed',
'تقفل الرسالة؟':'Close the message?','هتختفي من كل الأجهزة على طول.':'It disappears from every device immediately.',
'الرسالة اتقفلت':'Message closed','اكتب نص الرسالة الأول':'Write the message first',
'الرسالة اتبعتت دلوقتي':'Message sent now','الرسالة اتحفظت':'Message saved','الإعدادات اتحفظت':'Settings saved',
'الافتراضيات':'Defaults','صلاحية الكود':'Code validity','بتتطبق على أي كود جديد':'Applies to every new code',
'عدد الأجهزة اللي الكود الواحد يفعّلها':'How many devices one code activates',
'مدة العمل بدون إنترنت':'How long it works without internet','وضع الصيانة':'Maintenance mode',
'يمنع بدء حملات جديدة على كل الأجهزة':'Blocks new campaigns on every device',
'رسالة تظهر في التطبيق':'A message shown in the app',
'تظهر جوه التطبيق لما تكون مفعّلة':'Shown in the app while it is on',
'نظرة عامة':'Overview','الأكواد':'Codes','الأجهزة':'Devices','السجل':'Activity','الإعدادات':'Settings',
'محتاج انتباهك':'Needs your attention','حفظ الإعدادات':'Save settings',
'مثلا: صيانة السيرفر النهاردة ٦ مساءً':'e.g. Server maintenance today at 6pm',
'مثلا: افتح الإعدادات':'e.g. Open settings','مثلا: فريق المبيعات':'e.g. Sales team','اختياري':'optional',
'مفيش اتصال بالسيرفر. اتأكد من الشبكة وجرب تاني.':'No connection to the server. Check your network and try again.',
'السيرفر رجّع رد غير مفهوم بدل البيانات (كود':'The server returned something that is not data (code',
'الـ Worker مفيهوش ADMIN_TOKEN متسجل، فمفيش رمز يتحقق منه أصلاً.':'The Worker has no ADMIN_TOKEN set, so there is no token to check against.',
'السيرفر رفض الرمز (كود 401).':'The server rejected the token (401).',
'السيرفر رجّع خطأ (كود':'The server returned an error (code',
'بيتحقق':'Checking','الجلسة انتهت (كود 401) — اكتب الرمز تاني.':'Session expired (401) — enter the token again.',
'تسجيل الخروج؟':'Sign out?','الرمز هيتشال من الجهاز ده.':'The token is removed from this device.',
'إلغاء الكود؟':'Revoke this code?',
'الكود هيتوقف عن التفعيل فوراً، والأجهزة اللي اتفعّلت بيه مش هتتأثر.':'The code stops activating immediately. Devices already activated with it are not affected.',
'حذف الكود؟':'Delete this code?','الكود هيتشال من القاعدة نهائياً. الخطوة دي مفيش رجوع فيها.':'The code is deleted from the database for good. This cannot be undone.',
'إيقاف الجهاز؟':'Suspend this device?','الجهاز مش هيعرف يبدأ حملة لحد ما ترجّعه.':'The device cannot start a campaign until you restore it.',
'طرد الجهاز؟':'Sign this device out?','هيتطلب تسجيل دخول جديد بالكود على الجهاز ده.':'This device will need to sign in again with a code.',
'حذف الجهاز؟':'Delete this device?','هيتشال مع سجل أحداثه نهائياً. مفيش رجوع في الخطوة دي.':'It is deleted with its event history for good. This cannot be undone.',
'الأكواد بتظهر في القايمة على طول':'The codes appear in the list right away',
'ده شكله كود تفعيل تطبيق، مش رمز الأدمن.':'That looks like an app activation code, not the admin token.',
'في مسافة جوه الرمز، وده مش هيقبله السيرفر.':'There is a space inside the token, which the server will reject.',
'حساس لحالة الحروف، من غير مسافات.':'Case sensitive, no spaces.',
'مقدرتش أقرا الحافظة، الصق بإيدك':'Could not read the clipboard, paste it yourself',
'الصق بإيدك من قائمة اللصق':'Paste it yourself from the paste menu',
'دخلت، بس فيه جزء مقدرش يترسم:':'You are in, but part of the page could not render:',
'اللي كتبته طوله':'What you typed is','حرف':'characters','حرف. قارنه بقيمة':'characters. Compare it with',
'بالظبط: نفس الحروف، من غير مسافات زيادة في الأول أو الآخر.':'exactly: the same characters, with no extra spaces at either end.',
'اللي كتبته شكله كود تفعيل تطبيق (O2D-...)، والرمز المطلوب هنا هو ADMIN_TOKEN اللي انت عملته في Cloudflare.':'What you typed looks like an app activation code (O2D-...). The token needed here is the ADMIN_TOKEN you created in Cloudflare.',
'افتح Cloudflare ← الـ Worker ← Settings ← Variables and Secrets، ضيف Secret اسمه':'Open Cloudflare → the Worker → Settings → Variables and Secrets, add a Secret named',
'، اعمل Deploy، وجرب تاني.':', Deploy, and try again.',
'السيرفر نفسه واقع أو بيرمي خطأ، مش الرمز. لو الخطأ فضل، ابعتلي التفاصيل دي.':'The server itself is down or erroring, not the token. If it persists, send me these details.',
'انسخ التفاصيل':'Copy details'
};

/* composed strings: numbers, names and dates inside an Arabic sentence */
var ENP=[
  [/^آخر تحديث (.+)$/, 'Updated $1'],
  [/^ظاهرة دلوقتي · لحد (.+)$/, 'Live now · until $1'],
  [/^مجدولة · تبدأ (.+)$/, 'Scheduled · starts $1'],
  [/^جهاز موقوف — (.+)$/, 'Suspended device — $1'],
  [/^(.+) مش بيبلّغ من (.+)$/, '$1 not reporting since $2'],
  [/^(\\d+) دقيقة$/, '$1 min'],
  [/^(\\d+) ساعة$/, '$1 h'],
  [/^(\\d+) يوم$/, '$1 d'],
  [/^(\\d+) شهر$/, '$1 mo'],
  [/^(\\d+) أيام$/, '$1 days'],
  [/^منذ (\\d+) دقيقة$/, '$1 min ago'],
  [/^منذ (\\d+) ساعة$/, '$1 h ago'],
  [/^منذ (\\d+) يوم$/, '$1 d ago'],
  [/^منذ (\\d+) شهر$/, '$1 mo ago'],
  [/^(\\d+) أجهزة موقوفة$/, '$1 suspended devices'],
  [/^1 أجهزة موقوفة$/, '1 suspended device'],
  [/^(\\d+) أجهزة مش بتظهر$/, '$1 devices not reporting'],
  [/^1 أجهزة مش بتظهر$/, '1 device not reporting'],
  [/^(\\d+) جهاز لسه مفتحش التطبيق$/, '$1 devices have not opened the app'],
  [/^1 جهاز لسه مفتحش التطبيق$/, '1 device has not opened the app'],
  [/^(\\d+) كود خلص أو انتهى$/, '$1 codes used or expired'],
  [/^1 كود خلص أو انتهى$/, '1 code used or expired'],
  [/^(\\d+) كود بينتهي خلال أسبوع$/, '$1 codes expire within a week'],
  [/^1 كود بينتهي خلال أسبوع$/, '1 code expires within a week'],
  [/^(\\d+) محاولة تفعيل مرفوضة$/, '$1 rejected activation attempts'],
  [/^1 محاولة تفعيل مرفوضة$/, '1 rejected activation attempt'],
  [/^(\\d+) حرف$/, '$1 characters'],
  [/^آخر (.+)$/, 'Last $1']
];

var __td=0;
/** One Arabic phrase: an exact entry, or a pattern, then the leftover is tried again. */
function trSeg(t){
  var hit=EN[t];
  if(hit) return hit;
  for(var i=0;i<ENP.length;i++){
    var m=ENP[i][0].exec(t);
    if(!m) continue;
    var rep=ENP[i][1];
    var groups=m.slice(1).map(function(g){
      if(!g) return g;
      if(!/[\\u0600-\\u06FF]/.test(g)) return g;
      if(__td>=3) return g;
      __td++; var out=trSeg(g.replace(/^\\s+|\\s+$/g,'')); __td--;
      return out;
    });
    return rep.replace(/\\$(\\d)/g,function(_,n){var v=groups[Number(n)-1];return v===undefined?'':v});
  }
  return t;
}
/** A text node: a whole phrase, or a composed line with " · " between the parts. */
function trText(s){
  var t=String(s).replace(/^\\s+|\\s+$/g,'');
  if(!t||!/[\\u0600-\\u06FF]/.test(t)) return s;
  var one=trSeg(t);
  if(one!==t) return s.replace(t,one);
  if(t.indexOf(' · ')>=0){
    var parts=t.split(' · ').map(function(x){ return trSeg(x.replace(/^\\s+|\\s+$/g,'')) });
    var joined=parts.join(' · ');
    if(joined!==t) return s.replace(t,joined);
  }
  return s;
}

var SKIP={SCRIPT:1,STYLE:1,CODE:1,PRE:1,TEXTAREA:1};
function trAttrs(el){
  var a=['placeholder','title','aria-label'];
  for(var i=0;i<a.length;i++){
    var v=el.getAttribute&&el.getAttribute(a[i]);
    if(!v||!/[\\u0600-\\u06FF]/.test(v)) continue;
    var key='__a_'+a[i];
    if(LANG==='en'){ if(el[key]===undefined){ el[key]=v; el.setAttribute(a[i],trText(v)); } }
    else if(el[key]!==undefined){ el.setAttribute(a[i],el[key]); el[key]=undefined; }
  }
}
function trNode(n){
  if(!n||n.nodeType!==3) return;
  var cur=n.nodeValue;
  if(LANG==='en'){
    if(n.__en!==undefined&&cur===n.__en) return;
    if(!/[\\u0600-\\u06FF]/.test(cur)) return;
    var out=trText(cur);
    if(out!==cur){ n.__ar=cur; n.__en=out; n.nodeValue=out; }
  }else if(n.__ar!==undefined&&cur===n.__en){
    n.nodeValue=n.__ar; n.__ar=undefined; n.__en=undefined;
  }
}
function trWalk(root){
  if(!root) return;
  if(root.nodeType===3){ trNode(root); return; }
  if(root.nodeType!==1) return;
  if(SKIP[root.tagName]) return;
  trAttrs(root);
  var kids=root.childNodes||[];
  for(var i=0;i<kids.length;i++) trWalk(kids[i]);
}
function applyDir(){
  var h=document.documentElement;
  h.lang=LANG==='en'?'en':'ar';
  h.dir=LANG==='en'?'ltr':'rtl';
  document.title=LANG==='en'?'O2Dialer — Admin panel':'O2Dialer — لوحة التحكم';
  var b=$('langBtn'); if(b) b.setAttribute('aria-label',LANG==='en'?'Switch to Arabic':'التبديل للإنجليزي');
}
function setLang(next){
  LANG=next;
  try{localStorage.setItem(LK,next)}catch(e){}
  applyDir();
  trWalk(document.body);
  try{renderAll()}catch(e){}
  try{renderStats()}catch(e){}
}
function bootI18n(){
  applyDir();
  if(LANG==='en') trWalk(document.body);
  var b=$('langBtn');
  if(b) b.onclick=function(){setLang(LANG==='en'?'ar':'en')};
  try{
    var mo=new MutationObserver(function(recs){
      if(LANG!=='en') return;
      for(var i=0;i<recs.length;i++){
        var r=recs[i];
        if(r.type==='characterData') trNode(r.target);
        else for(var j=0;j<r.addedNodes.length;j++) trWalk(r.addedNodes[j]);
      }
    });
    mo.observe(document.body,{childList:true,subtree:true,characterData:true});
  }catch(e){}
}
setTimeout(bootI18n,0);

/* ================= v9: inline expansion, codes table, wide settings ================= */
var LAST_ROW=null, EXP_STACK=[];
var ANCHOR_SEL='.row,.trow,.stat,#statCustom,#noticeRow,#defRow,.txb,.addbtn';
document.addEventListener('click',function(e){
  var t=e.target&&e.target.closest?e.target.closest(ANCHOR_SEL):null;
  if(t) LAST_ROW=t;
},true);

function clearExpands(){
  while(EXP_STACK.length){
    var b=EXP_STACK.pop();
    if(b&&b.parentNode) b.parentNode.removeChild(b);
  }
  var open=document.querySelectorAll('.row.open,.trow.open,.stat.open');
  for(var i=0;i<open.length;i++) open[i].classList.remove('open');
}
function closeDeepest(){
  var box=EXP_STACK.pop();
  if(box&&box.parentNode) box.parentNode.removeChild(box);
  if(!EXP_STACK.length){
    var open=document.querySelectorAll('.row.open,.trow.open,.stat.open');
    for(var i=0;i<open.length;i++) open[i].classList.remove('open');
  }
}
function closeSheet(){ closeDeepest() }

/** Opens a panel under the row that was tapped. Nothing is covered, nothing dims. */
function inlineSheet(anchor,o){
  if(!anchor||!anchor.isConnected){
    anchor=document.querySelector('#view-'+VIEW+' .list')||document.querySelector('#view-'+VIEW)||document.body;
  }
  var host=anchor;
  if(anchor.closest('.stats')) host=document.querySelector('.stats');
  else if(!anchor.classList.contains('row')&&!anchor.classList.contains('trow')&&anchor.closest('.set')) host=anchor.closest('.set');
  var parent=host.parentNode;
  if(!parent) return;
  // one open per level
  var sibs=parent.querySelectorAll(':scope > .expand');
  for(var i=0;i<sibs.length;i++){
    var k=EXP_STACK.indexOf(sibs[i]); if(k>=0) EXP_STACK.splice(k,1);
    sibs[i].remove();
  }
  var prev=parent.querySelectorAll('.row.open,.trow.open,.stat.open');
  for(var j=0;j<prev.length;j++) prev[j].classList.remove('open');
  var box=document.createElement('div');
  box.className='expand';
  box.innerHTML='<div class="expand-in">'+
    '<div class="expand-h"><div style="min-width:0"><h3>'+esc(o.title||'')+'</h3>'+
      (o.sub?'<div class="sub">'+o.sub+'</div>':'')+'</div>'+
      '<button type="button" class="link expand-x" data-x>'+esc(L('إغلاق','Close'))+'</button></div>'+
    (o.body?'<div class="expand-b">'+o.body+'</div>':'')+
    (o.note?'<div class="sheet-note">'+esc(o.note)+'</div>':'')+
    (o.foot||'')+
    (o.okLabel===null?'':'<div class="expand-f">'+
      '<button type="button" class="btn '+(o.danger?'danger':'p')+'" data-ok>'+esc(o.okLabel||L('حفظ','Save'))+'</button>'+
      '<button type="button" class="btn ghost" data-cancel>'+esc(o.cancelLabel||L('إلغاء','Cancel'))+'</button>'+
    '</div>')+
    '</div>';
  host.parentNode.insertBefore(box,host.nextSibling);
  anchor.classList.add('open');
  EXP_STACK.push(box);
  var x=box.querySelector('[data-x]'); if(x) x.onclick=function(){closeDeepest()};
  var c=box.querySelector('[data-cancel]'); if(c) c.onclick=function(){closeDeepest()};
  var ok=box.querySelector('[data-ok]'); if(ok&&o.onOk) ok.onclick=function(){o.onOk(box)};
  try{var r=box.getBoundingClientRect(); if(r.top>window.innerHeight-120) box.scrollIntoView({block:'nearest',behavior:RM?'auto':'smooth'})}catch(e){}
  return box;
}

/* every open* below keeps calling sheet(); it now lands inline under its row */
function sheet(o){ inlineSheet(LAST_ROW,o) }

/* a refresh must not rebuild the page under an open panel */
function load(){
  if(EXP_STACK.length) return Promise.resolve();
  $('appView').classList.add('is-loading');
  return api('/api/admin/overview').then(function(d){$('appView').classList.remove('is-loading');apply(d)})
    .catch(function(e){$('appView').classList.remove('is-loading');toast(errText(e),{err:true})});
}
(function(){
  var rb=document.getElementById('refreshBtn');
  if(rb) rb.addEventListener('click',function(){clearExpands()},true);
})();

/* ---------------- codes as a real table ---------------- */
function codeLastActivity(c){
  var t=0;
  (D.devices||[]).forEach(function(d){
    if(d.code!==c.code) return;
    var v=Math.max(Number(d.last_validate)||0,Number(d.last_seen)||0);
    if(v>t) t=v;
  });
  return t;
}
function renderCodes(){
  var list=$('codeList'); if(!list) return;
  list.className='list tbl';
  var rows=(D.codes||[]).filter(function(c){
    var s=codeState(c);
    if(F.codes==='free'&&s!=='free') return false;
    if(F.codes==='used'&&s!=='used') return false;
    if(F.codes==='expired'&&s!=='expired') return false;
    if(F.codes==='revoked'&&s!=='revoked') return false;
    if(Q.codes){
      var q=Q.codes.toLowerCase();
      return (String(c.code)+' '+(c.label||'')+' '+(c.note||'')).toLowerCase().indexOf(q)>=0;
    }
    return true;
  });
  if(!rows.length){
    list.innerHTML='<div class="empty">'+esc(D.codes.length?L('مفيش كود بالفلتر ده','No code matches this filter'):L('مفيش أكواد لسه','No codes yet'))+'</div>';
    return;
  }
  var head='<div class="thead">'+
    '<span>'+esc(L('الكود','Code'))+'</span>'+
    '<span>'+esc(L('الاسم','Label'))+'</span>'+
    '<span>'+esc(L('الحالة','State'))+'</span>'+
    '<span>'+esc(L('الأجهزة','Devices'))+'</span>'+
    '<span>'+esc(L('الانتهاء','Expires'))+'</span>'+
    '<span>'+esc(L('آخر نشاط','Last activity'))+'</span>'+
    '<span></span></div>';
  list.innerHTML=head+rows.map(function(c){
    var s=codeState(c);
    var lbl=(c.label||'').trim();
    var max=Number(c.max_uses)||0;
    var used=Number(c.uses)||0;
    var last=codeLastActivity(c);
    return '<button type="button" class="trow" data-code="'+esc(c.code)+'">'+
      '<span class="c-code mono">'+esc(c.code)+'</span>'+
      '<span class="c-lbl">'+(lbl?esc(lbl):'<span style="color:#C9C9CE">—</span>')+'</span>'+
      '<span class="c-state"><span class="dot '+(CODE_DOT[s]||'')+'"></span><span class="w">'+esc(CODE_WORD[s]||'')+'</span></span>'+
      '<span class="c-uses num">'+esc(used+' / '+(max?max:'∞'))+'</span>'+
      '<span class="c-exp mut">'+esc(ms(c.expires_at)?dShort(c.expires_at):L('بدون','None'))+'</span>'+
      '<span class="c-act mut">'+esc(last?ago(last):'—')+'</span>'+
      '<span class="c-chev">'+IC.chev+'</span>'+
    '</button>';
  }).join('');
  Array.prototype.forEach.call(list.querySelectorAll('[data-code]'),function(b){
    b.onclick=function(){ openCode(b.getAttribute('data-code')) };
  });
}

/* the message list lives inline now, so its lines and switches are wired by delegation */
document.addEventListener('click',function(e){
  var el=e.target&&e.target.closest?e.target.closest('[data-n]'):null;
  if(!el||el.hasAttribute('data-non')) return;
  if(el.__v9wired) return;
  el.__v9wired=1;
  openNotice(el.getAttribute('data-n'));
},false);
document.addEventListener('change',function(e){
  var el=e.target;
  if(!el||!el.hasAttribute||!el.hasAttribute('data-non')) return;
  var id=el.getAttribute('data-non'), on=el.checked?1:0;
  api('/api/admin/message','POST',msgToggle(id,on)).then(function(res){
    if(res&&res.message!==undefined){D.message=res.message||null;D.notices=messageToNotices(D.message)}
    var n=(D.notices||[]).filter(function(x){return String(x.id)===String(id)})[0];
    var row=el.closest('.set'), sub=row&&row.querySelector('.txb span');
    if(n&&sub){ var st=noticeState(n); sub.textContent=noticeTargetLabel(n)+' · '+L(st.ar,st.en); }
    renderNotice();
    toast(L(on?'اتفتحت':'اتقفلت',on?'Switched on':'Switched off'));
  }).catch(function(err){el.checked=!on;toast(errText(err),{err:true})});
},true);

/* ---- v10: the message control edits the worker's app_message object ---- */
function messageToNotices(m){
  if(!m||!m.text) return [];
  return [{id:m.id,target:m.target||'*',text:m.text,tone:m.tone||'info',
    show_sec:Number(m.show_sec)||0,button_label:m.button_label||'',button_url:m.button_url||'',
    starts_at:Number(m.starts_at)||0,ends_at:Number(m.ends_at)||0,
    enabled:(m.enabled===undefined?1:Number(m.enabled))}];
}
function msgPayload(n,over){
  var o={text:(n&&n.text)||'',tone:(n&&n.tone)||'info',show_sec:Number(n&&n.show_sec)||0,
    button_label:(n&&n.button_label)||'',button_url:(n&&n.button_url)||'',
    starts_at:Number(n&&n.starts_at)||0,ends_at:Number(n&&n.ends_at)||0,
    target:(n&&n.target)||'*',enabled:(n&&n.enabled===undefined?1:Number(n.enabled))};
  if(over) for(var k in over) o[k]=over[k];
  return o;
}
function msgToggle(id,on){
  var n=(D.notices||[]).filter(function(x){return String(x.id)===String(id)})[0]||{};
  return msgPayload(n,{enabled:on?1:0});
}

})();
</script>
</body></html>
`;
