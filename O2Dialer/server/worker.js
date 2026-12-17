// O2Dialer license server: Cloudflare Worker + D1 database (both free tier).
// One file. Paste it into a Worker, bind a D1 database named DB, add a secret ADMIN_TOKEN. See README.md.

const HEARTBEAT_SEC = 300;       // how often an app that is open reports in
const OFFLINE_UNLIMITED = 9999;  // offline_hours value that means "no limit"
let schemaReady = false;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS codes (
     code TEXT PRIMARY KEY, label TEXT, max_uses INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0,
     offline_hours INTEGER NOT NULL DEFAULT 0, can_import INTEGER NOT NULL DEFAULT 1, can_export INTEGER NOT NULL DEFAULT 1,
     expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
     note TEXT, updated_at INTEGER)`,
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
  // older databases were created before these columns existed: add them once, best effort
  try { await ensureColumns(env, 'codes', [['note', 'TEXT'], ['updated_at', 'INTEGER']]); } catch { /* read-only or busy */ }
  schemaReady = true;
}
async function ensureColumns(env, table, cols) {
  const info = (await env.DB.prepare(`PRAGMA table_info(${table})`).all()).results || [];
  const have = new Set(info.map((r) => r.name));
  for (const [name, type] of cols) {
    if (have.has(name)) continue;
    try { await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`).run(); } catch { /* already added */ }
  }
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
  'maintenance', 'heartbeat_sec', 'notice_def_tone', 'notice_def_show_sec',
  'banner_active', 'banner',
  'notice_text', 'notice_tone', 'notice_button_label', 'notice_button_url',
  'notice_show_sec', 'notice_starts_at', 'notice_ends_at', 'notice_version'];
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
  await logEvent(env, null, 'codes_issued', out.join(','));
  return json({ codes: out });
}

async function adminCodeAction(req, env, action) {
  const b = await readJson(req);
  const code = normCode(b.code);
  if (!code) return json({ error: 'bad_request' }, 400);
  if (action === 'revoke') await env.DB.prepare('UPDATE codes SET revoked=?, updated_at=? WHERE code=?').bind(flag(b.revoked, 1), now(), code).run();
  else await env.DB.prepare('DELETE FROM codes WHERE code=?').bind(code).run();
  await logEvent(env, null, 'code_updated', `${action}: ${code}`);
  return json({ ok: true });
}

async function adminCodeUpdate(req, env) {
  const b = await readJson(req);
  const code = normCode(b.code);
  if (!code) return json({ error: 'bad_request' }, 400);
  const c = await env.DB.prepare('SELECT * FROM codes WHERE code=?').bind(code).first();
  if (!c) return json({ error: 'not_found' }, 404);
  const sets = [];
  const vals = [];
  const put = (col, v) => { sets.push(`${col}=?`); vals.push(v); };
  if (b.label !== undefined) put('label', str(typeof b.label === 'string' ? b.label.trim() : '', 60));
  if (b.note !== undefined) put('note', str(typeof b.note === 'string' ? b.note.trim() : '', 200));
  if (b.max_uses !== undefined) put('max_uses', int(b.max_uses, 1, 10000, Number(c.max_uses) || 1));
  if (b.offline_hours !== undefined) put('offline_hours', int(b.offline_hours, 0, OFFLINE_UNLIMITED, Number(c.offline_hours) || 0));
  if (b.can_import !== undefined) put('can_import', flag(b.can_import, 1));
  if (b.can_export !== undefined) put('can_export', flag(b.can_export, 1));
  if (b.expires_days !== undefined) {
    const days = int(b.expires_days, 0, 3650, 0);
    put('expires_at', days ? now() + days * 86400000 : null);
  }
  if (!sets.length) return json({ error: 'nothing_to_update' }, 400);
  put('updated_at', now());
  await env.DB.prepare(`UPDATE codes SET ${sets.join(', ')} WHERE code=?`).bind(...vals, code).run();
  await logEvent(env, null, 'code_updated', code);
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

async function adminDeviceLogout(req, env) {
  const b = await readJson(req);
  const id = str(b.id, 40);
  if (!id) return json({ error: 'bad_request' }, 400);
  const dev = await env.DB.prepare('SELECT * FROM devices WHERE id=?').bind(id).first();
  if (!dev) return json({ error: 'not_found' }, 404);
  // the device keeps its row and settings, but its token can never match again:
  // the next call from the app returns 401 and asks for an activation code again.
  await env.DB.prepare('UPDATE devices SET token_hash=?, state=? WHERE id=?').bind('revoked_' + randomHex(24), 'idle', id).run();
  await logEvent(env, id, 'force_logout', 'by admin');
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
          if (path === '/api/admin/codes/update') return await adminCodeUpdate(req, env);
          if (path === '/api/admin/codes/revoke') return await adminCodeAction(req, env, 'revoke');
          if (path === '/api/admin/codes/delete') return await adminCodeAction(req, env, 'delete');
          if (path === '/api/admin/message') return await adminSetMessage(req, env);
          if (path === '/api/admin/settings') return await adminSetSettings(req, env);
          if (path === '/api/admin/devices/update') return await adminUpdateDevice(req, env);
          if (path === '/api/admin/devices/delete') return await adminDeleteDevice(req, env);
          if (path === '/api/admin/devices/logout') return await adminDeviceLogout(req, env);
        }
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: 'server_error', detail: String((e && e.message) || e).slice(0, 200) }, 500);
    }
  },
};

// ------------------------------------------------------------------ admin dashboard (Arabic/English, RTL/LTR)
const ADMIN_BUILD = 'v19.1 2026-12-17';
const ADMIN_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="admin-build" content="v19.1 2026-12-17">
<title>O2Dialer — لوحة التحكم</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600&display=swap" rel="stylesheet">
<style>
:root{
  --bg:#F3F4F6; --surface:#FFFFFF; --surface-2:#F8F9FB; --ink:#14151A; --ink-2:#3A3D47;
  --muted:#747884; --faint:#A6A9B3; --line:#E6E8ED; --line-2:#EFF1F4;
  --brand:#E11D2E; --brand-ink:#B4131F; --brand-soft:#FDECEE;
  --ok:#0F8A5B; --ok-soft:#E4F4EC; --warn:#B3690F; --warn-soft:#FCF1E3;
  --bad:#D31F3C; --bad-soft:#FCEAEE; --info:#2F5FD0; --info-soft:#EAF0FD;
  --side:#111216; --side-2:#1A1C22; --side-3:#23262E; --side-ink:#F4F5F7; --side-mut:#8C909C;
  --r:16px; --r-sm:10px; --r-xs:8px;
  --shadow:0 1px 2px rgba(17,19,26,.04), 0 10px 28px -16px rgba(17,19,26,.16);
  --shadow-lg:0 24px 60px -20px rgba(17,19,26,.35);
  --font:"IBM Plex Sans Arabic","Segoe UI",Tahoma,system-ui,sans-serif;
  --mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
  --side-w:256px;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:var(--font);background:var(--bg);color:var(--ink);font-size:14px;line-height:1.6;-webkit-font-smoothing:antialiased}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer}
a{color:inherit;text-decoration:none}
.hide{display:none!important}
.mono{font-family:var(--mono);letter-spacing:.01em}
.mut{color:var(--muted)}
.num{direction:ltr;unicode-bidi:isolate}
svg.ic{width:18px;height:18px;flex:0 0 auto;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}

/* ---------- buttons ---------- */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:38px;padding:0 14px;border-radius:var(--r-sm);
  border:1px solid var(--line);background:var(--surface);font-weight:600;font-size:13.5px;white-space:nowrap;transition:.15s}
.btn:hover{background:var(--surface-2);border-color:#D9DCE3}
.btn:active{transform:translateY(1px)}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn.primary{background:var(--brand);border-color:var(--brand);color:#fff;box-shadow:0 6px 14px -8px rgba(225,29,46,.7)}
.btn.primary:hover{background:var(--brand-ink);border-color:var(--brand-ink)}
.btn.ghost{background:transparent;border-color:transparent;color:var(--ink-2)}
.btn.ghost:hover{background:var(--surface-2);border-color:transparent}
.btn.danger{color:var(--bad);border-color:#F2C6CE;background:var(--surface)}
.btn.danger:hover{background:var(--bad-soft)}
.btn.sm{height:32px;padding:0 10px;font-size:12.5px;border-radius:var(--r-xs)}
.btn.icon{width:38px;padding:0}
.btn.wide{width:100%}
.btn svg.ic{width:16px;height:16px}

/* ---------- form controls ---------- */
.inp{width:100%;min-width:0;max-width:100%;height:42px;padding:0 12px;border:1px solid #D8DBE2;border-radius:var(--r-sm);background:var(--surface);outline:none;transition:.15s}
.inp:focus{border-color:var(--brand);box-shadow:0 0 0 3px var(--brand-soft)}
textarea.inp{height:auto;min-height:104px;padding:10px 12px;resize:vertical;line-height:1.7}
select.inp{appearance:none;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23747884' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:left 12px center;padding-left:34px}
html[dir=ltr] select.inp{background-position:right 12px center;padding-left:12px;padding-right:34px}
.inp::placeholder{color:var(--faint)}
.field{display:flex;flex-direction:column;gap:6px;margin-bottom:14px;min-width:0}
.field>label{font-size:12.5px;font-weight:600;color:var(--ink-2)}
.field .hint{font-size:12px;color:var(--muted)}
.grid2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 14px}
@media(max-width:480px){.grid2{grid-template-columns:1fr}}

.sw{position:relative;display:inline-flex;flex:0 0 auto;cursor:pointer}
.sw input{position:absolute;opacity:0;width:0;height:0}
.sw .tr{width:42px;height:24px;border-radius:99px;background:#D4D7DE;transition:.18s;display:block}
.sw .tr::after{content:"";position:absolute;top:3px;inset-inline-start:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:.18s}
.sw input:checked+.tr{background:var(--brand)}
.sw input:checked+.tr::after{transform:translateX(18px)}
html[dir=ltr] .sw input:checked+.tr::after{transform:translateX(18px)}
html[dir=rtl] .sw input:checked+.tr::after{transform:translateX(-18px)}

/* ---------- segmented / chips ---------- */
.seg{display:inline-flex;gap:2px;padding:3px;background:#ECEDF1;border-radius:var(--r-sm);flex-wrap:wrap}
.seg button{border:0;background:transparent;height:32px;padding:0 12px;border-radius:var(--r-xs);font-size:12.5px;font-weight:600;color:var(--muted);transition:.15s}
.seg button:hover{color:var(--ink)}
.seg button.on{background:var(--surface);color:var(--ink);box-shadow:0 1px 3px rgba(17,19,26,.12)}

/* ---------- layout shell ---------- */
.app{display:flex;min-height:100vh}
.side{position:fixed;top:0;bottom:0;inset-inline-start:0;width:var(--side-w);background:var(--side);color:var(--side-ink);
  display:flex;flex-direction:column;padding:20px 14px;z-index:30}
.brand{display:flex;align-items:center;gap:10px;padding:2px 8px 20px}
.brand .mark{width:36px;height:36px;border-radius:10px;background:var(--brand);display:grid;place-items:center;color:#fff;flex:0 0 auto}
.brand .mark svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.brand .nm{font-weight:700;font-size:15px;letter-spacing:.06em;line-height:1.2}
.brand .sb{font-size:11px;color:var(--side-mut);display:block;letter-spacing:0;font-weight:500}
.nav{display:flex;flex-direction:column;gap:2px;flex:1;overflow:auto}
.nav .nl{font-size:10.5px;font-weight:600;letter-spacing:.08em;color:#5E626E;padding:14px 10px 6px;text-transform:uppercase}
.nav button{display:flex;align-items:center;gap:11px;width:100%;height:42px;padding:0 11px;border:0;border-radius:10px;background:transparent;
  color:#B9BDC8;font-weight:500;font-size:13.5px;text-align:start;transition:.14s}
.nav button:hover{background:var(--side-2);color:#fff}
.nav button.on{background:var(--side-3);color:#fff;font-weight:600}
.nav button.on svg.ic{color:#FF6B78}
.nav button .cnt{margin-inline-start:auto;font-size:11px;font-weight:600;color:var(--side-mut);background:var(--side-2);border-radius:6px;padding:1px 7px}
.nav button.on .cnt{background:rgba(255,255,255,.08);color:#fff}
.side-ft{border-top:1px solid rgba(255,255,255,.07);padding-top:14px;display:flex;flex-direction:column;gap:10px}
.live-row{display:flex;align-items:center;gap:8px;padding:0 8px;font-size:11.5px;color:var(--side-mut)}
.side-ft .row{display:flex;gap:8px;padding:0 4px}
.side-ft .btn{flex:1;background:var(--side-2);border-color:transparent;color:#D5D8E0;height:36px;font-size:12.5px}
.side-ft .btn:hover{background:var(--side-3)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--ok);flex:0 0 auto;display:inline-block}
.dot.dim{background:#C4C7CF}
.dot.warn{background:#E09A2D}
.dot.bad{background:var(--bad)}
.dot.live{box-shadow:0 0 0 3px rgba(15,138,91,.18)}

.main{flex:1;min-width:0;margin-inline-start:var(--side-w);display:flex;flex-direction:column;min-height:100vh}
.mhead{position:sticky;top:0;z-index:20;background:rgba(243,244,246,.86);backdrop-filter:blur(10px);border-bottom:1px solid transparent;
  padding:22px 34px 14px;display:flex;align-items:flex-end;gap:16px}
.mhead .ttl{flex:1;min-width:0}
.mhead .crumb{font-size:11.5px;color:var(--muted);font-weight:500;margin-bottom:2px}
.mhead h1{margin:0;font-size:23px;font-weight:700;letter-spacing:-.01em;line-height:1.3}
.mhead .sub{color:var(--muted);font-size:13px;margin-top:2px}
.mhead .acts{display:flex;align-items:center;gap:8px;padding-bottom:2px}
.mobile-bar{display:none}
.mtabs{display:none}
.content{padding:10px 34px 48px;max-width:1240px;width:100%}

/* ---------- cards & sections ---------- */
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--shadow)}
.sec{margin-bottom:18px}
.sec-h{display:flex;align-items:center;gap:10px;margin:0 0 10px}
.sec-h h2{margin:0;font-size:15px;font-weight:700;flex:1}
.sec-h .lnk{font-size:12.5px;font-weight:600;color:var(--brand);border:0;background:none;padding:4px 6px;border-radius:6px}
.sec-h .lnk:hover{background:var(--brand-soft)}

/* ---------- stats ---------- */
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:6px 0 20px}
.stat{padding:18px 18px 16px;display:flex;flex-direction:column;gap:4px;min-height:150px;position:relative;overflow:hidden}
.stat .lb{font-size:12.5px;color:var(--muted);font-weight:500;display:flex;align-items:center;gap:7px}
.stat .lb .ic{width:15px;height:15px;color:var(--faint)}
.stat .vl{font-size:30px;font-weight:700;letter-spacing:-.02em;line-height:1.25;direction:ltr;unicode-bidi:isolate;text-align:start}
.stat .vl small{font-size:15px;font-weight:600;color:var(--muted);letter-spacing:0}
.stat .cap{font-size:11.5px;color:var(--muted);margin-top:auto;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.stat .cap b{color:var(--ink-2);font-weight:600}
.viz{margin-top:8px;height:34px;display:flex;align-items:flex-end;gap:3px}
.viz i{flex:1;border-radius:2px;background:#E4E6EB;min-height:3px}
.viz i.on{background:var(--brand)}
.segbar{display:flex;height:6px;border-radius:99px;overflow:hidden;background:#ECEDF1;margin-top:10px}
.segbar i{display:block;height:100%}
.ringwrap{display:flex;align-items:center;gap:10px;margin-top:6px}
.ring{width:44px;height:44px;transform:rotate(-90deg)}
.ring circle{fill:none;stroke-width:5}
.ring .tr{stroke:#ECEDF1}
.ring .pr{stroke:var(--brand);stroke-linecap:round;transition:stroke-dashoffset .6s}
.stats-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 12px;flex-wrap:wrap}

/* ---------- lists / rows ---------- */
.list{overflow:hidden}
.row{display:flex;align-items:center;gap:12px;width:100%;padding:13px 18px;border:0;background:transparent;text-align:start;
  border-top:1px solid var(--line-2);transition:background .12s;min-height:56px}
.list>.row:first-child,.list>.trow:first-child{border-top:0}
button.row:hover{background:var(--surface-2)}
.row .t{flex:1;min-width:0;font-weight:500;display:flex;flex-direction:column;gap:1px}
.row .t .sub{font-size:12px;color:var(--muted);font-weight:400}
.row .chev{width:16px;height:16px;color:var(--faint);flex:0 0 auto}
.row .st{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--muted);font-weight:500;flex:0 0 auto}
.empty{padding:42px 20px;text-align:center;color:var(--muted);font-size:13px;line-height:1.9}
.empty .eic{width:44px;height:44px;border-radius:12px;background:var(--surface-2);display:grid;place-items:center;margin:0 auto 10px;color:var(--faint)}
.empty .eic svg{width:22px;height:22px}
.empty b{display:block;color:var(--ink-2);font-weight:600;font-size:13.5px}

/* ---------- table ---------- */
.thead,.trow{display:grid;grid-template-columns:1.5fr 1.3fr .9fr .65fr .8fr .9fr 22px;align-items:center;gap:10px;padding:0 18px}
.thead{height:40px;border-bottom:1px solid var(--line);font-size:11.5px;font-weight:600;color:var(--muted);background:var(--surface-2)}
.trow{width:100%;border:0;background:transparent;text-align:start;min-height:58px;border-top:1px solid var(--line-2);transition:background .12s}
.trow:first-child{border-top:0}
.trow:hover{background:var(--surface-2)}
.trow .c-code{font-family:var(--mono);font-weight:600;font-size:12.5px;direction:ltr;text-align:start}
.trow .c-lbl{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.trow .c-lbl.none{color:var(--faint)}
.trow .c-state{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:500}
.trow .c-uses,.trow .c-exp,.trow .c-act{font-size:12.5px;color:var(--ink-2)}
.trow .c-exp,.trow .c-act{color:var(--muted)}
.trow .c-chev{width:16px;height:16px;color:var(--faint)}
@media(max-width:860px){
  .thead{display:none}
  .trow{display:flex;flex-wrap:wrap;gap:2px 10px;padding:14px 16px;min-height:0;position:relative}
  .trow .c-code{flex:1 1 100%;font-size:13px}
  .trow .c-lbl{flex:1 1 auto}
  .trow .c-state{flex:0 0 auto}
  .trow .c-uses,.trow .c-exp,.trow .c-act{font-size:11.5px}
  .trow .c-act{display:none}
  .trow .c-chev{position:absolute;inset-inline-end:14px;top:18px}
}

/* ---------- toolbar ---------- */
.toolbar{display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap}
.search{position:relative;flex:1;min-width:200px;max-width:360px}
.search svg{position:absolute;inset-inline-start:12px;top:50%;transform:translateY(-50%);width:16px;height:16px;color:var(--faint);pointer-events:none}
.search .inp{padding-inline-start:36px;height:40px;background:var(--surface)}
.toolbar .seg{background:var(--surface);border:1px solid var(--line)}
.toolbar .seg button.on{background:var(--ink);color:#fff}

/* ---------- badges ---------- */
.badge{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;padding:3px 9px;border-radius:99px;white-space:nowrap}
.badge.ok{background:var(--ok-soft);color:var(--ok)}
.badge.warn{background:var(--warn-soft);color:var(--warn)}
.badge.bad{background:var(--bad-soft);color:var(--bad)}
.badge.mut{background:#EEF0F3;color:var(--muted)}
.badge.info{background:var(--info-soft);color:var(--info)}

/* ---------- attention ---------- */
.att .row .t{font-size:13.5px}
.att .row .dot{margin-inline-start:2px}

/* ---------- chart ---------- */
.chartcard{padding:18px 20px 16px}
.chart-hd{display:flex;align-items:baseline;gap:8px;margin-bottom:14px}
.chart-hd b{font-size:19px;font-weight:700;direction:ltr;unicode-bidi:isolate}
.chart-hd span{font-size:12.5px;color:var(--muted)}
.chart{display:flex;align-items:flex-end;gap:6px;height:132px}
.chart i{flex:1;border-radius:5px 5px 2px 2px;background:#D9DDE5;min-height:3px;position:relative;transition:height .4s ease}
.chart i.on{background:var(--brand)}
.chart i.z{min-height:3px;background:#ECEEF2}
.chart i:hover{background:#C2C7D2}
.chart i.on:hover{background:var(--brand-ink)}
.chart-x{display:flex;gap:6px;margin-top:8px}
.chart-x span{flex:1;text-align:center;font-size:10.5px;color:var(--faint);font-weight:500}
.chart-x span.on{color:var(--brand);font-weight:700}

/* ---------- messages view ---------- */
.msg-grid{display:grid;grid-template-columns:1.25fr .9fr;gap:16px;margin-bottom:18px}
@media(max-width:900px){.msg-grid{grid-template-columns:1fr}}
.msg-card{padding:22px}
.msg-kicker{font-size:10.5px;font-weight:700;letter-spacing:.1em;color:var(--faint);text-transform:uppercase}
.msg-card h3{margin:4px 0 12px;font-size:16.5px;font-weight:700}
.msg-text{font-size:15px;line-height:1.9;color:var(--ink);background:var(--surface-2);border:1px solid var(--line-2);border-radius:12px;padding:14px 16px;margin-bottom:16px;white-space:pre-wrap;word-break:break-word;min-height:64px}
.msg-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 18px;margin-bottom:18px}
.msg-meta .kv{display:flex;flex-direction:column;gap:1px;min-width:0}
.kv{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-top:1px solid var(--line-2);font-size:13px}
.kv:first-child{border-top:0}
.kv span{color:var(--muted)}
.kv b{font-weight:600;text-align:end;word-break:break-word}
.msg-meta .kv{border:0;padding:0}
.msg-meta .kv span{font-size:11.5px}
.msg-meta .kv b{font-size:13px;text-align:start}
.msg-acts{display:flex;gap:8px;flex-wrap:wrap}
.steps{display:flex;flex-direction:column;gap:0;margin-top:4px}
.step{display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-top:1px solid var(--line-2)}
.step:first-child{border-top:0;padding-top:0}
.step .n{width:26px;height:26px;border-radius:8px;background:var(--brand-soft);color:var(--brand);font-weight:700;font-size:12px;display:grid;place-items:center;flex:0 0 auto;direction:ltr}
.step b{display:block;font-size:13.5px;font-weight:600}
.step span{display:block;font-size:12.5px;color:var(--muted)}
.pill-live{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;padding:3px 9px;border-radius:99px;background:#EEF0F3;color:var(--muted);margin-inline-start:auto}
.pill-live.is-live{background:var(--ok-soft);color:var(--ok)}
.msg-top{display:flex;align-items:center;gap:10px;margin-bottom:6px}

/* ---------- settings ---------- */
.setgrid{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}
@media(max-width:900px){.setgrid{grid-template-columns:1fr}}
.set-col{display:flex;flex-direction:column;gap:16px}
.set-h{padding:14px 18px;border-bottom:1px solid var(--line-2);font-size:12px;font-weight:700;color:var(--muted);letter-spacing:.02em;display:flex;align-items:center;gap:8px}
.set-h svg.ic{width:15px;height:15px;color:var(--faint)}
.setrow{display:flex;align-items:center;gap:14px;padding:14px 18px;border-top:1px solid var(--line-2)}
.setrow:first-of-type{border-top:0}
.setrow .tx{flex:1;min-width:0}
.setrow .tx b{display:block;font-size:13.5px;font-weight:600}
.setrow .tx span{display:block;font-size:12px;color:var(--muted);margin-top:1px}
.setrow .inp{width:150px;flex:0 0 auto;height:38px}
.setrow .inp.num{width:92px;text-align:center;direction:ltr}
@media(max-width:520px){.setrow{flex-wrap:wrap}.setrow .inp{width:100%}}
.savebar{display:flex;justify-content:flex-start;margin-top:18px}

/* ---------- login ---------- */
.login-wrap{min-height:100vh;display:grid;place-items:center;padding:24px;
  background:radial-gradient(900px 480px at 85% -10%,rgba(225,29,46,.10),transparent 60%),radial-gradient(700px 420px at 0% 100%,rgba(17,19,26,.06),transparent 60%),var(--bg)}
.login{width:100%;max-width:420px;background:var(--surface);border:1px solid var(--line);border-radius:22px;padding:34px 30px 26px;box-shadow:var(--shadow-lg)}
.login .mark{width:48px;height:48px;border-radius:14px;background:var(--brand);display:grid;place-items:center;color:#fff;margin-bottom:18px;box-shadow:0 10px 22px -10px rgba(225,29,46,.8)}
.login .mark svg{width:26px;height:26px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.login h1{margin:0 0 4px;font-size:21px;font-weight:700}
.login p.lead{margin:0 0 24px;color:var(--muted);font-size:13px}
.login .field{margin-bottom:10px}
.tokrow{display:flex;gap:6px}
.tokrow .inp{flex:1;direction:ltr;text-align:left;font-family:var(--mono);font-size:12.5px}
.tokrow .btn{height:42px;padding:0 11px;font-size:12.5px}
.tokmeta{display:flex;justify-content:space-between;gap:10px;font-size:11.5px;color:var(--muted);margin-top:6px}
.err{display:flex;align-items:flex-start;gap:8px;background:var(--bad-soft);color:var(--bad);border:1px solid #F4CBD3;border-radius:10px;padding:9px 12px;font-size:12.5px;margin-top:12px}
.err svg{width:16px;height:16px;margin-top:1px;flex:0 0 auto}
.login .build{display:block;text-align:center;color:var(--faint);font-size:11px;margin-top:18px;direction:ltr}

/* ---------- drawer / modal ---------- */
.ov{position:fixed;inset:0;background:rgba(15,17,23,.42);backdrop-filter:blur(2px);z-index:60;animation:fade .18s ease}
@keyframes fade{from{opacity:0}to{opacity:1}}
.drawer{position:fixed;top:0;bottom:0;inset-inline-end:0;width:min(480px,100vw);background:var(--surface);z-index:61;
  display:flex;flex-direction:column;box-shadow:var(--shadow-lg);animation:slidein .24s cubic-bezier(.2,.8,.2,1)}
@keyframes slidein{from{transform:translateX(var(--drawer-from,100%))}to{transform:none}}
html[dir=rtl]{--drawer-from:-100%}
html[dir=ltr]{--drawer-from:100%}
.drawer-h{padding:20px 22px 14px;display:flex;align-items:flex-start;gap:12px;border-bottom:1px solid var(--line-2)}
.drawer-h .dt{flex:1;min-width:0}
.drawer-h h3{margin:0;font-size:17px;font-weight:700;word-break:break-word}
.drawer-h .dsub{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--muted);margin-top:3px}
.drawer-h .x{width:34px;height:34px;border-radius:9px;border:0;background:transparent;display:grid;place-items:center;color:var(--muted);flex:0 0 auto}
.drawer-h .x:hover{background:var(--surface-2);color:var(--ink)}
.drawer-b{flex:1;overflow-y:auto;overflow-x:hidden;padding:18px 22px 22px}
.drawer-f{padding:14px 22px;border-top:1px solid var(--line-2);background:var(--surface-2);display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.drawer-f .sp{flex:1}
.dsep{height:1px;background:var(--line-2);margin:16px 0}
.dtoggle{display:flex;align-items:center;gap:12px;padding:12px 0;border-top:1px solid var(--line-2)}
.dtoggle .tx{flex:1;min-width:0}
.dtoggle .tx b{display:block;font-size:13px;font-weight:600}
.dtoggle .tx span{display:block;font-size:12px;color:var(--muted)}
.recip-list{border:1px solid var(--line);border-radius:12px;overflow:auto;max-height:190px;margin-top:8px}
.recip-list button{display:flex;align-items:center;gap:9px;width:100%;padding:10px 12px;border:0;border-top:1px solid var(--line-2);background:transparent;text-align:start;font-size:13px}
.recip-list button:first-child{border-top:0}
.recip-list button:hover{background:var(--surface-2)}
.recip-list button.on{background:var(--brand-soft);color:var(--brand-ink);font-weight:600}
.recip-list button .t{flex:1;min-width:0;display:flex;flex-direction:column}
.recip-list button .sub{font-size:11.5px;color:var(--muted);font-weight:400}
.cnote{font-size:12px;color:var(--muted);background:var(--surface-2);border:1px solid var(--line-2);border-radius:10px;padding:9px 12px}
.modal{position:fixed;inset:0;z-index:70;display:grid;place-items:center;padding:20px;background:rgba(15,17,23,.45);backdrop-filter:blur(2px);animation:fade .16s ease}
.modal .box{width:100%;max-width:400px;background:var(--surface);border-radius:18px;padding:22px;box-shadow:var(--shadow-lg);animation:pop .2s cubic-bezier(.2,.8,.2,1)}
@keyframes pop{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
.modal h3{margin:0 0 6px;font-size:16.5px;font-weight:700}
.modal p{margin:0 0 18px;color:var(--muted);font-size:13px;line-height:1.8}
.modal .f{display:flex;gap:8px;justify-content:flex-start}
@media(max-width:640px){
  .drawer{top:auto;bottom:0;inset-inline:0;width:100%;height:min(88vh,760px);border-radius:20px 20px 0 0;animation:slideup .24s cubic-bezier(.2,.8,.2,1)}
  @keyframes slideup{from{transform:translateY(100%)}to{transform:none}}
}

/* ---------- toasts ---------- */
.toasts{position:fixed;bottom:22px;inset-inline:0;z-index:90;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none}
.toast{background:#17181E;color:#fff;border-radius:11px;padding:10px 16px;font-size:13px;font-weight:500;box-shadow:var(--shadow-lg);
  animation:toastin .2s ease;max-width:min(420px,90vw);text-align:center}
.toast.err{background:var(--bad)}
@keyframes toastin{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}

/* ---------- skeleton / loading ---------- */
.loading .content{opacity:.55;pointer-events:none;transition:.15s}

/* ---------- responsive ---------- */
@media(max-width:940px){
  .side{display:none}
  .main{margin-inline-start:0}
  .mobile-bar{display:flex;align-items:center;gap:10px;padding:12px 16px 0}
  .mobile-bar .brand{padding:0;flex:1}
  .mobile-bar .brand .nm{color:var(--ink)}
  .mobile-bar .brand .sb{color:var(--muted)}
  .mobile-bar .mact{display:flex;gap:6px}
  .mobile-bar .btn{height:36px}
  .mobile-bar .btn.ghost{border-color:var(--line);background:var(--surface)}
  .mtabs{display:flex;gap:6px;overflow-x:auto;padding:12px 16px 4px;scrollbar-width:none;position:sticky;top:0;z-index:19;background:rgba(243,244,246,.92);backdrop-filter:blur(10px)}
  .mtabs::-webkit-scrollbar{display:none}
  .mtabs button{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--line);background:var(--surface);height:36px;padding:0 13px;border-radius:99px;font-size:12.5px;font-weight:600;color:var(--muted);white-space:nowrap;flex:0 0 auto}
  .mtabs button svg.ic{width:15px;height:15px}
  .mtabs button.on{background:var(--ink);border-color:var(--ink);color:#fff}
  .mhead{position:static;background:transparent;backdrop-filter:none;padding:14px 16px 8px;border-bottom:0}
  .mhead h1{font-size:20px}
  .mhead .ttl .crumb,.mhead .sub{display:none}
  .content{padding:6px 16px 40px}
  .stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
}
@media(max-width:520px){
  .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .stat{padding:14px;min-height:132px}
  .stat .vl{font-size:24px}
  .toolbar{gap:8px}
  .search{max-width:none}
}
</style>
</head>
<body>

<!-- ================= LOGIN ================= -->
<div class="login-wrap" id="login">
  <form class="login" id="loginForm" autocomplete="off">
    <div class="mark"><svg viewBox="0 0 24 24"><path d="M12 3 4 6.5v6.2c0 4.6 3.3 7.6 8 8.3 4.7-.7 8-3.7 8-8.3V6.5L12 3Z"/><path d="M9 12.2l2.1 2.1L15.4 10"/></svg></div>
    <h1 id="lgTitle">لوحة تحكم O2Dialer</h1>
    <p class="lead" id="lgLead">أكواد التفعيل والأجهزة المسجّلة على حسابك.</p>
    <div class="field">
      <label for="tok" id="lgTokLbl">رمز الأدمن (ADMIN_TOKEN)</label>
      <div class="tokrow">
        <input id="tok" class="inp" type="password" placeholder="••••••••••••" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false">
        <button type="button" class="btn" id="tokEye">إظهار</button>
      </div>
      <div class="tokmeta"><span id="tokLen"></span></div>
    </div>
    <div id="lerr"></div>
    <button class="btn primary wide" id="go" type="submit" style="margin-top:16px;height:44px">دخول</button>
    <span class="build" id="lgBuild">build v19.1 · 2026-12-17</span>
  </form>
</div>

<!-- ================= APP ================= -->
<div id="app" class="app hide">
  <aside class="side">
    <div class="brand">
      <span class="mark"><svg viewBox="0 0 24 24"><path d="M12 3 4 6.5v6.2c0 4.6 3.3 7.6 8 8.3 4.7-.7 8-3.7 8-8.3V6.5L12 3Z"/><path d="M9 12.2l2.1 2.1L15.4 10"/></svg></span>
      <span class="nm">O2DIALER<span class="sb" id="sbTxt">لوحة التحكم</span></span>
    </div>
    <nav class="nav" id="nav"></nav>
    <div class="side-ft">
      <div class="live-row"><span class="dot live" id="liveDot"></span><span id="liveTxt">متصل</span></div>
      <div class="row">
        <button class="btn" id="langBtn" type="button">EN</button>
        <button class="btn" id="outBtn" type="button">تسجيل الخروج</button>
      </div>
    </div>
  </aside>

  <div class="main">
    <div class="mobile-bar">
      <div class="brand">
        <span class="mark"><svg viewBox="0 0 24 24"><path d="M12 3 4 6.5v6.2c0 4.6 3.3 7.6 8 8.3 4.7-.7 8-3.7 8-8.3V6.5L12 3Z"/><path d="M9 12.2l2.1 2.1L15.4 10"/></svg></span>
        <span class="nm">O2DIALER</span>
      </div>
      <div class="mact">
        <button class="btn ghost" id="langBtn2" type="button">EN</button>
        <button class="btn ghost" id="outBtn2" type="button" aria-label="خروج"><svg class="ic" viewBox="0 0 24 24"><path d="M15 17l5-5-5-5"/><path d="M20 12H9"/><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6"/></svg></button>
      </div>
    </div>
    <nav class="mtabs" id="mtabs"></nav>
    <header class="mhead">
      <div class="ttl">
        <div class="crumb" id="crumb"></div>
        <h1 id="pageTitle">نظرة عامة</h1>
        <div class="sub" id="pageSub"></div>
      </div>
      <div class="acts" id="pageActs"></div>
    </header>
    <main class="content" id="content"></main>
  </div>
</div>

<div id="layer"></div>
<div class="toasts" id="toasts"></div>

<script>
(function(){
"use strict";
var BUILD="v19.1", BUILD_FULL="v19.1 · 2026-12-17";
var IC={
  shield:'<svg class="ic" viewBox="0 0 24 24"><path d="M12 3 4 6.5v6.2c0 4.6 3.3 7.6 8 8.3 4.7-.7 8-3.7 8-8.3V6.5L12 3Z"/><path d="M9 12.2l2.1 2.1L15.4 10"/></svg>',
  grid:'<svg class="ic" viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/></svg>',
  key:'<svg class="ic" viewBox="0 0 24 24"><circle cx="8" cy="12" r="3.4"/><path d="M11.4 12H20"/><path d="M17.4 12v3"/><path d="M20 12v2.4"/></svg>',
  phone:'<svg class="ic" viewBox="0 0 24 24"><rect x="7" y="2.8" width="10" height="18.4" rx="2.8"/><path d="M10.8 18.6h2.4"/></svg>',
  pulse:'<svg class="ic" viewBox="0 0 24 24"><path d="M3 12h4l2.2-6 3.4 12L15 12h6"/></svg>',
  msg:'<svg class="ic" viewBox="0 0 24 24"><path d="M4 5.5h16v11H9l-5 3v-14Z"/><path d="M8 9h8M8 13h5"/></svg>',
  gear:'<svg class="ic" viewBox="0 0 24 24"><path d="M4 7h9"/><path d="M17 7h3"/><circle cx="15" cy="7" r="2.1"/><path d="M4 17h3"/><path d="M11 17h9"/><circle cx="9" cy="17" r="2.1"/></svg>',
  search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  chev:'<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6l-6 6 6 6"/></svg>',
  plus:'<svg class="ic" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  refresh:'<svg class="ic" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 5v6h-6"/></svg>',
  x:'<svg class="ic" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  alert:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 8v5"/><path d="M12 16.5h.01"/><circle cx="12" cy="12" r="8.5"/></svg>',
  check:'<svg class="ic" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  copy:'<svg class="ic" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>',
  sliders:'<svg class="ic" viewBox="0 0 24 24"><path d="M4 7h9"/><path d="M17 7h3"/><circle cx="15" cy="7" r="2.1"/><path d="M4 17h3"/><path d="M11 17h9"/><circle cx="9" cy="17" r="2.1"/></svg>',
  clock:'<svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  bell:'<svg class="ic" viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16Z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/></svg>',
  inbox:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13l2.5-7h11L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5Z"/><path d="M4 13h5l1 2.5h4l1-2.5h5"/></svg>'
};

/* ---------------- i18n ---------------- */
var LANG="ar";
try{ LANG = localStorage.getItem("o2admin.lang")==="en" ? "en" : "ar"; }catch(e){}
var LK="o2admin.lang";
function en(){ return LANG==="en"; }
function T(a,b){ return en() ? b : a; }

/* ---------------- state ---------------- */
var TOKEN="", timer=null, lastSync=0, busy=false;
var D={devices:[],codes:[],events:[],server_time:0,stats:null,daily:[],message:null};
var SET={default_validity_days:0,default_max_uses:1,default_offline_hours:0,maintenance:0,heartbeat_sec:300,
  notice_def_tone:"info",notice_def_show_sec:0};
var HB=300;
var VIEW="overview", S={period:"today",fcode:"all",fdev:"all",fact:"7",qcode:"",qdev:""};
var LAYER=null, LAYERDATA=null;

function $(id){ return document.getElementById(id); }
function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); }
function nf(n){ n=Number(n); return isFinite(n) ? n.toLocaleString("en-US") : "0"; }
function ms(v){ v=Number(v); if(!isFinite(v)||v<=0) return 0; return v<1e11 ? v*1000 : v; }
function ago(ts){
  ts=ms(ts); if(!ts) return T("لم يظهر بعد","Never");
  var s=Math.max(0,Math.round((Date.now()-ts)/1000));
  if(s<45) return T("الآن","Just now");
  if(s<3600){ var m=Math.round(s/60); return T("منذ "+m+" دقيقة", m+" min ago"); }
  if(s<86400){ var h=Math.round(s/3600); return T("منذ "+h+" ساعة", h+" h ago"); }
  if(s<2592000){ var d=Math.round(s/86400); return T("منذ "+d+" يوم", d+" d ago"); }
  var mo=Math.round(s/2592000); return T("منذ "+mo+" شهر", mo+" mo ago");
}
function dShort(ts){
  ts=ms(ts); if(!ts) return "—"; var d=new Date(ts); if(isNaN(d.getTime())) return "—";
  return d.getDate()+"/"+(d.getMonth()+1)+"/"+String(d.getFullYear()).slice(2);
}
function dtLocal(ts){
  ts=ms(ts); if(!ts) return "—"; var d=new Date(ts); if(isNaN(d.getTime())) return "—";
  var p=function(n){return (n<10?"0":"")+n};
  return d.getFullYear()+"/"+p(d.getMonth()+1)+"/"+p(d.getDate())+" "+p(d.getHours())+":"+p(d.getMinutes());
}
function toLocalInput(v){ var d=new Date(Number(v)||0); if(!v||isNaN(d.getTime())) return ""; var p=function(n){return (n<10?"0":"")+n};
  return d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate())+"T"+p(d.getHours())+":"+p(d.getMinutes()); }
function fromLocalInput(v){ if(!v) return 0; var t=new Date(v).getTime(); return isFinite(t)?t:0; }

/* ---------------- api ---------------- */
function api(path,method,body){
  return fetch(path,{method:method||"GET",headers:{"Authorization":"Bearer "+TOKEN,"Content-Type":"application/json"},
    body:body?JSON.stringify(body):undefined}).then(function(r){
      return r.text().then(function(txt){
        var data=null, ok=false;
        try{ data=txt?JSON.parse(txt):null; ok=true; }catch(e){}
        if(!r.ok){
          if(r.status===401 && path.indexOf("/overview")>=0) doLogout(true);
          var msg=(data&&(data.detail||data.error))||""; 
          var err=new Error(msg||"HTTP "+r.status); err.status=r.status; err.code=(data&&data.error)||"";
          throw err;
        }
        if(!ok) throw new Error(T("السيرفر رجّع رد غير مفهوم","The server returned an unreadable reply"));
        return data;
      });
    },function(){ var e=new Error(T("مفيش اتصال بالسيرفر. اتأكد من الشبكة وجرب تاني.","No connection to the server. Check your network and try again.")); e.net=true; throw e; });
}
function errText(e){
  if(e&&e.net) return e.message;
  if(e&&e.status===401) return T("السيرفر رفض الرمز (كود 401).","The server rejected the token (401).");
  if(e&&e.status===503) return T("الـ Worker مفيهوش ADMIN_TOKEN متسجل.","The worker has no ADMIN_TOKEN set.");
  return T("السيرفر رجّع خطأ","Server error")+(e&&e.status?(" ("+e.status+")"):"")+(e&&e.message?(": "+e.message):"");
}

/* ---------------- ui bits ---------------- */
function toast(msg,isErr){
  var el=document.createElement("div"); el.className="toast"+(isErr?" err":""); el.textContent=msg; $("toasts").appendChild(el);
  setTimeout(function(){ el.style.transition="opacity .2s,transform .2s"; el.style.opacity="0"; el.style.transform="translateY(6px)";
    setTimeout(function(){ if(el.parentNode) el.remove(); },220); },isErr?3200:2200);
}
function copyText(t){
  var done=function(){ toast(T("اتنسخ","Copied")); };
  if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(t).then(done,function(){ fallbackCopy(t); done(); }); }
  else { fallbackCopy(t); done(); }
}
function fallbackCopy(t){ var ta=document.createElement("textarea"); ta.value=t; ta.style.position="fixed"; ta.style.opacity="0";
  document.body.appendChild(ta); ta.select(); try{ document.execCommand("copy"); }catch(e){} ta.remove(); }

/* ---------------- domain helpers ---------------- */
function codeState(c){
  if(!c) return "free";
  if(c.revoked) return "revoked";
  var exp=ms(c.expires_at);
  if(exp && exp < D.server_time) return "expired";
  var uses=Number(c.uses)||0, max=(c.max_uses===null||c.max_uses===undefined)?1:Number(c.max_uses);
  if(!(max>0) || uses>=max) return "used";
  return "free";
}
function codeWord(s){ return {free:T("متاح","Available"),used:T("مستخدم","Used"),expired:T("منتهي","Expired"),revoked:T("ملغي","Revoked")}[s]||s; }
function codeDot(s){ return {free:"",used:"warn",expired:"dim",revoked:"bad"}[s]||""; }
function devState(d){
  if(!d) return "never";
  if(d.status!=="active") return "suspended";
  if(!d.last_seen) return "never";
  return (D.server_time-ms(d.last_seen)) < HB*2.5*1000 ? "online" : "offline";
}
function devWord(s){ return {online:T("متصل","Online"),offline:T("مش بيبلّغ","Silent"),never:T("لسه مفتحش","Never opened"),suspended:T("موقوف","Paused")}[s]||s; }
function devDot(s){ return {online:"live",offline:"warn",never:"dim",suspended:"bad"}[s]||""; }
function sum(arr,k){ return arr.reduce(function(a,x){ return a+(Number(x&&x[k])||0); },0); }
function codeLastActivity(c){
  var t=0;
  (D.devices||[]).forEach(function(d){ if(d.code!==c.code) return; var v=Math.max(Number(d.last_validate)||0,Number(d.last_seen)||0); if(v>t) t=v; });
  return t;
}
var OFFLINE=[[0,"إنترنت مطلوب","Internet required"],[24,"٢٤ ساعة","24 hours"],[72,"٣ أيام","3 days"],[168,"أسبوع","1 week"],[9999,"بدون حد","No limit"]];
var VALIDITY=[[0,"بدون انتهاء","No expiry"],[1,"يوم","1 day"],[7,"أسبوع","1 week"],[30,"شهر","1 month"],[90,"٣ شهور","3 months"],[365,"سنة","1 year"]];
var SHOWS=[[0,"لحد ما يقفلها","Until closed"],[10,"١٠ ثواني","10 seconds"],[30,"٣٠ ثانية","30 seconds"],[60,"دقيقة","1 minute"],[300,"٥ دقايق","5 minutes"]];
var HBS=[[60,"دقيقة","1 minute"],[300,"٥ دقايق","5 minutes"],[600,"١٠ دقايق","10 minutes"],[900,"١٥ دقيقة","15 minutes"],[1800,"٣٠ دقيقة","30 minutes"],[3600,"ساعة","1 hour"]];
var TONES=[["info","هادية","Quiet"],["strong","واضحة","Clear"],["alert","قوية","Strong"]];
var EVT={
  activated:["تفعيل جهاز","Device activated"], activate_denied:["محاولة تفعيل مرفوضة","Activation denied"],
  reactivated_on_device:["إعادة تفعيل على الجهاز","Reactivated on device"], validate_denied:["تحقق مرفوض","Validation denied"],
  suspended:["إيقاف جهاز","Device paused"], reactivated:["إعادة تفعيل","Device restored"], settings_changed:["تغيير إعدادات","Settings changed"],
  campaign_start:["بدء حملة","Campaign started"], campaign_end:["انتهاء حملة","Campaign ended"], app_open:["فتح التطبيق","App opened"],
  force_logout:["طرد جهاز","Device signed out"], codes_issued:["إصدار أكواد","Codes issued"], code_updated:["تعديل كود","Code updated"],
  message_sent:["إرسال رسالة","Message sent"], message_cleared:["مسح الرسالة","Message cleared"]
};
function opts(list,cur){ return list.map(function(o){ return '<option value="'+o[0]+'"'+(Number(cur)===Number(o[0])?" selected":"")+'>'+esc(T(o[1],o[2]))+"</option>"; }).join(""); }
function toneWord(k){ var t=TONES.filter(function(x){return x[0]===k;})[0]||TONES[0]; return T(t[1],t[2]); }
function showWord(v){ var t=SHOWS.filter(function(x){return Number(x[0])===Number(v);})[0]||SHOWS[0]; return T(t[1],t[2]); }

/* ---------------- data load ---------------- */
function mergeSettings(s){
  var o={default_validity_days:0,default_max_uses:1,default_offline_hours:0,maintenance:0,heartbeat_sec:300,notice_def_tone:"info",notice_def_show_sec:0};
  if(s&&typeof s==="object"){ for(var k in o){ if(s[k]!==undefined&&s[k]!==null) o[k]=s[k]; } }
  return o;
}
function apply(d){
  d=d||{};
  D.devices=d.devices||[]; D.codes=d.codes||[];
  D.server_time=ms(d.server_time)||Date.now();
  if(d.settings) SET=mergeSettings(d.settings);
  HB=Number(SET.heartbeat_sec)||Number(d.heartbeat_sec)||300;
  D.stats=d.stats||null; D.daily=d.daily||[];
  D.message=d.message||null;
  lastSync=Date.now();
}
function load(initial){
  var app=$("app");
  if(initial) app.classList.add("loading");
  return api("/api/admin/overview").then(function(d){
    app.classList.remove("loading");
    apply(d);
    if(!LAYER) render();
    loadEvents();
  }).catch(function(e){
    app.classList.remove("loading");
    if(!e||e.status!==401) toast(errText(e),true);
  });
}
function loadEvents(){
  return api("/api/admin/events?limit=120").then(function(d){
    D.events=d.events||[];
    if(!LAYER && (VIEW==="activity"||VIEW==="overview")) render();
  }).catch(function(){});
}
function startTimer(){ if(timer) clearInterval(timer); timer=setInterval(function(){ if(!document.hidden && TOKEN && !LAYER) load(); },20000); }
function tickLive(){
  if($("liveTxt")) $("liveTxt").textContent = lastSync ? T("متصل · آخر تحديث "+ago(lastSync),"Live · updated "+ago(lastSync)) : T("متصل","Live");
}

/* ---------------- shell render ---------------- */
var NAV=[
  ["overview","نظرة عامة","Overview",IC.grid],
  ["codes","الأكواد","Codes",IC.key],
  ["devices","الأجهزة","Devices",IC.phone],
  ["activity","السجل","Activity",IC.pulse],
  ["messages","مركز الرسائل","Messages",IC.msg],
  ["settings","الإعدادات","Settings",IC.gear]
];
var META={
  overview:["نظرة عامة","Overview","ملخص سريع لحالة الأكواد والأجهزة والنشاط.","A quick summary of codes, devices and activity."],
  codes:["الأكواد","Codes","أنشئ أكواد التفعيل وتحكّم في صلاحية كل كود.","Create activation codes and control each code."],
  devices:["الأجهزة","Devices","كل الأجهزة المفعّلة وحالتها وصلاحياتها.","All activated devices, their state and permissions."],
  activity:["السجل","Activity","كل ما حدث على السيرفر من الأجهزة والإدارة.","Everything that happened on the server."],
  messages:["مركز الرسائل","Messages","أرسل رسالة تظهر داخل التطبيق لكل الأجهزة أو لجهاز محدد.","Send a message that shows inside the app."],
  settings:["الإعدادات","Settings","الافتراضيات وسلوك السيرفر.","Defaults and server behaviour."]
};
function renderNav(){
  var counts={overview:"",codes:D.codes.length?nf(D.codes.length):"",devices:D.devices.length?nf(D.devices.length):"",activity:"",messages:D.message?1:"",settings:""};
  var html='<div class="nl">'+esc(T("القائمة","Menu"))+"</div>";
  html+=NAV.map(function(n){
    return '<button type="button" data-act="nav" data-view="'+n[0]+'" class="'+(VIEW===n[0]?"on":"")+'">'+n[3]+"<span>"+esc(T(n[1],n[2]))+'</span>'+(counts[n[0]]?'<span class="cnt">'+counts[n[0]]+"</span>":"")+"</button>";
  }).join("");
  $("nav").innerHTML=html;
  $("mtabs").innerHTML=NAV.map(function(n){
    return '<button type="button" data-act="nav" data-view="'+n[0]+'" class="'+(VIEW===n[0]?"on":"")+'">'+n[3]+"<span>"+esc(T(n[1],n[2]))+"</span></button>";
  }).join("");
  $("langBtn").textContent=en()?"AR":"EN";
  $("langBtn2").textContent=en()?"AR":"EN";
  $("sbTxt").textContent=T("لوحة التحكم","Admin panel");
  $("outBtn").textContent=T("تسجيل الخروج","Sign out");
}
function renderHead(){
  var m=META[VIEW]||META.overview;
  $("crumb").textContent=T("الرئيسية","Home")+" / "+T(m[0],m[1]);
  $("pageTitle").textContent=T(m[0],m[1]);
  $("pageSub").textContent=T(m[2],m[3]);
  var acts='<button type="button" class="btn icon" data-act="refresh" title="'+esc(T("تحديث","Refresh"))+'">'+IC.refresh+"</button>";
  if(VIEW==="codes"||VIEW==="overview") acts='<button type="button" class="btn primary" data-act="new-code">'+IC.plus+"<span>"+esc(T("كود جديد","New code"))+"</span></button>"+acts;
  if(VIEW==="messages") acts='<button type="button" class="btn primary" data-act="msg-new">'+IC.plus+"<span>"+esc(T("رسالة جديدة","New message"))+"</span></button>"+acts;
  $("pageActs").innerHTML=acts;
}
function render(){
  if(!TOKEN) return;
  document.documentElement.lang=en()?"en":"ar";
  document.documentElement.dir=en()?"ltr":"rtl";
  renderNav(); renderHead();
  var c=$("content");
  if(VIEW==="overview") c.innerHTML=viewOverview();
  else if(VIEW==="codes") c.innerHTML=viewCodes();
  else if(VIEW==="devices") c.innerHTML=viewDevices();
  else if(VIEW==="activity") c.innerHTML=viewActivity();
  else if(VIEW==="messages") c.innerHTML=viewMessages();
  else c.innerHTML=viewSettings();
  tickLive();
  if(VIEW==="codes" && S.qcode){ var q=$("q-code"); if(q){ q.focus(); q.setSelectionRange(q.value.length,q.value.length); } }
  if(VIEW==="devices" && S.qdev){ var q2=$("q-dev"); if(q2){ q2.focus(); q2.setSelectionRange(q2.value.length,q2.value.length); } }
}

/* ---------------- overview ---------------- */
function viewOverview(){
  var ds=D.devices||[], cs=D.codes||[];
  var online=0,offline=0,never=0,susp=0;
  ds.forEach(function(d){ var s=devState(d); if(s==="online")online++; else if(s==="offline")offline++; else if(s==="never")never++; else susp++; });
  var free=0,used=0,exp=0,rev=0;
  cs.forEach(function(c){ var s=codeState(c); if(s==="free")free++; else if(s==="used")used++; else if(s==="expired")exp++; else rev++; });
  var st=(D.stats&&D.stats[S.period])||{calls:0,answered:0,rate:0,active:0,activations:0,campaigns:0};
  var calls=Number(st.calls)||0, ans=Number(st.answered)||0, rate=Number(st.rate)||0;
  var total=ds.length||0, ctot=cs.length||0;
  var today=new Date().toISOString().slice(0,10);
  var daily=(D.daily||[]).slice(-14);
  var maxC=1; daily.forEach(function(x){ maxC=Math.max(maxC,Number(x.c)||0); });

  var html="";

  /* period + stats */
  html+='<div class="stats-foot"><div class="seg">'+[["today",T("اليوم","Today")],["d7",T("٧ أيام","7 days")],["d30",T("٣٠ يوم","30 days")],["all",T("الكل","All time")]].map(function(p){
    return '<button type="button" data-act="period" data-p="'+p[0]+'" class="'+(S.period===p[0]?"on":"")+'">'+esc(p[1])+"</button>";
  }).join("")+"</div></div>";

  html+='<div class="stats">';
  /* devices */
  html+='<div class="card stat"><span class="lb">'+IC.phone+T("أجهزة متصلة","Online devices")+'</span><span class="vl">'+nf(online)+"<small> / "+nf(total)+"</small></span>"+
    '<div class="segbar">'+
      (total?'<i style="width:'+(online/total*100).toFixed(1)+'%;background:var(--ok)"></i>':'')+
      (total?'<i style="width:'+((offline+never)/total*100).toFixed(1)+'%;background:#E3B873"></i>':'')+
      (total?'<i style="width:'+(susp/total*100).toFixed(1)+'%;background:var(--bad)"></i>':'')+
    "</div>"+
    '<span class="cap">'+T("متصل "+nf(online)+" · غير متصل "+nf(offline+never)+" · موقوف "+nf(susp),nf(online)+" online · "+nf(offline+never)+" silent · "+nf(susp)+" paused")+"</span></div>";
  /* calls */
  html+='<div class="card stat"><span class="lb">'+IC.pulse+T("اتصالات الفترة","Calls in period")+'</span><span class="vl">'+nf(calls)+"</span>"+
    '<div class="viz">'+daily.map(function(x){ var v=Number(x.c)||0; var h=Math.max(3,Math.round(v/maxC*32)); return '<i class="'+(v>0?"on":"")+'" style="height:'+h+'px" title="'+x.d+" · "+v+'"></i>'; }).join("")+"</div>"+
    '<span class="cap">'+T("مردود عليها "+nf(ans)+" اتصال",nf(ans)+" answered")+"</span></div>";
  /* rate */
  var r=18.5, cir=2*Math.PI*r, off=cir*(1-Math.min(100,Math.max(0,rate))/100);
  html+='<div class="card stat"><span class="lb">'+IC.check+T("نسبة الردّ","Answer rate")+'</span><span class="vl">'+nf(rate)+"<small>%</small></span>"+
    '<div class="ringwrap"><svg class="ring" viewBox="0 0 44 44"><circle class="tr" cx="22" cy="22" r="'+r+'"></circle>'+
    '<circle class="pr" cx="22" cy="22" r="'+r+'" stroke-dasharray="'+cir.toFixed(1)+'" stroke-dashoffset="'+off.toFixed(1)+'"></circle></svg>'+
    '<span class="cap" style="margin:0">'+T("من "+nf(calls)+" اتصال",nf(calls)+" calls")+"</span></div></div>";
  /* codes */
  html+='<div class="card stat"><span class="lb">'+IC.key+T("أكواد متاحة","Available codes")+'</span><span class="vl">'+nf(free)+"<small> / "+nf(ctot)+"</small></span>"+
    '<div class="segbar">'+
      (ctot?'<i style="width:'+(free/ctot*100).toFixed(1)+'%;background:var(--ok)"></i>':'')+
      (ctot?'<i style="width:'+(used/ctot*100).toFixed(1)+'%;background:#E3B873"></i>':'')+
      (ctot?'<i style="width:'+((exp+rev)/ctot*100).toFixed(1)+'%;background:var(--bad)"></i>':'')+
    "</div>"+
    '<span class="cap">'+T("متاح "+nf(free)+" · مستخدم "+nf(used)+" · منتهي "+nf(exp+rev),nf(free)+" free · "+nf(used)+" used · "+nf(exp+rev)+" expired")+"</span></div>";
  html+="</div>";

  /* attention */
  var items=[];
  if(susp){ var sp0=ds.filter(function(d){return devState(d)==="suspended";})[0]; items.push({t:T(susp===1?"جهاز موقوف — "+((sp0&&sp0.name)||T("بدون اسم","Unnamed")):susp+" أجهزة موقوفة", susp+" paused device"+(susp>1?"s":"")),dot:"bad",go:"devices",f:"suspended"}); }
  var oldOff=ds.filter(function(d){ return devState(d)==="offline" && (D.server_time-ms(d.last_seen))>86400000; });
  if(oldOff.length) items.push({t:T(oldOff.length===1?(oldOff[0].name||T("جهاز","Device"))+" مش بيبلّغ من "+ago(oldOff[0].last_seen).replace("منذ ",""):oldOff.length+" أجهزة مش بتظهر", oldOff.length+" devices silent for over a day"),dot:"warn",go:"devices",f:"offline"});
  if(never) items.push({t:T(never+" جهاز لسه مفتحش التطبيق", never===1?"1 device never opened the app":never+" devices never opened the app"),dot:"dim",go:"devices",f:"offline"});
  var dead=cs.filter(function(c){ var s=codeState(c); return s==="used"||s==="expired"; });
  if(dead.length) items.push({t:T(dead.length+" كود خلص أو انتهى", dead.length===1?"1 code used or expired":dead.length+" codes used or expired"),dot:"warn",go:"codes",f:"used"});
  var soon=cs.filter(function(c){ var e=ms(c.expires_at); return e && !c.revoked && e>D.server_time && (e-D.server_time)<7*86400000; });
  if(soon.length) items.push({t:T(soon.length+" كود بينتهي خلال أسبوع", soon.length===1?"1 code expires within a week":soon.length+" codes expire within a week"),dot:"warn",go:"codes",f:"free"});
  var denied=(D.events||[]).filter(function(e){ return (e.type==="activate_denied"||e.type==="validate_denied") && (Date.now()-ms(e.ts))<2*86400000; });
  if(denied.length) items.push({t:T(denied.length+" محاولة تفعيل مرفوضة", denied.length===1?"1 denied activation attempt":denied.length+" denied activation attempts"),dot:"bad",go:"activity",f:"7"});
  if(!free) items.push({t:T("مفيش ولا كود متاح","No available codes"),dot:"warn",go:"codes",f:"all"});
  var attHtml = items.length
    ? items.slice(0,6).map(function(it){ return '<button type="button" class="row" data-act="goto" data-view="'+it.go+'" data-filter="'+(it.f||"")+'"><span class="dot '+it.dot+'"></span><span class="t">'+esc(it.t)+"</span>"+IC.chev+"</button>"; }).join("")
    : '<div class="empty"><div class="eic">'+IC.check+'</div><b>'+esc(T("كله تمام","All good"))+"</b>"+esc(T("مفيش حاجة محتاجة منك دلوقتي","Nothing needs your attention right now"))+"</div>";
  html+='<div class="sec"><div class="sec-h"><h2>'+esc(T("محتاج انتباهك","Needs attention"))+'</h2></div><div class="card list att">'+attHtml+"</div></div>";

  /* chart */
  var wdA=["ح","ن","ث","ر","خ","ج","س"], wdE=["S","M","T","W","T","F","S"];
  var totalCalls=0; daily.forEach(function(x){ totalCalls+=Number(x.c)||0; });
  var bars="", labs="";
  daily.forEach(function(x){
    var v=Number(x.c)||0, z=v<=0, h=z?3:Math.max(6,Math.round(v/maxC*100));
    var dt=new Date(x.d+"T00:00:00"), w= en()?wdE[dt.getDay()]:wdA[dt.getDay()];
    bars+='<i class="'+(x.d===today?"on ":"")+(z?"z":"")+'" style="height:'+h+'%" title="'+x.d+" · "+v+'"></i>';
    labs+='<span class="'+(x.d===today?"on":"")+'">'+w+"</span>";
  });
  html+='<div class="sec"><div class="card chartcard"><div class="chart-hd"><b>'+nf(totalCalls)+"</b><span>"+esc(T("اتصال في آخر ١٤ يوم","calls in the last 14 days"))+'</span></div>'+
    '<div class="chart">'+bars+'</div><div class="chart-x">'+labs+"</div></div></div>";

  /* recent activity */
  var evs=(D.events||[]).slice(0,6);
  html+='<div class="sec"><div class="sec-h"><h2>'+esc(T("آخر النشاط","Recent activity"))+'</h2><button type="button" class="lnk" data-act="nav" data-view="activity">'+esc(T("عرض الكل","View all"))+"</button></div>"+
    '<div class="card list">'+(evs.length?evs.map(evRow).join(""):'<div class="empty">'+esc(T("مفيش نشاط لسه","No activity yet"))+"</div>")+"</div></div>";

  return html;
}
function evRow(e){
  var label=EVT[e.type]?T(EVT[e.type][0],EVT[e.type][1]):T("حدث","Event");
  var d=(D.devices||[]).filter(function(x){return x.id===e.device_id;})[0];
  var who=e.device_id ? (d?(d.name||d.model||T("جهاز","Device")):T("جهاز محذوف","Deleted device")) : "";
  var det=String(e.detail||"");
  if(det==="by admin") det=T("بواسطة الأدمن","by admin");
  else if(det==="invalid code") det=T("كود غير صحيح","invalid code");
  var sub=[who,det].filter(Boolean).join(" · ");
  return '<div class="row"><span class="dot dim"></span><span class="t">'+esc(label)+'<span class="sub">'+esc(sub+(sub?" · ":"")+ago(e.ts))+"</span></span></div>";
}

/* ---------------- codes ---------------- */
function viewCodes(){
  var defs=[["all",T("الكل","All")],["free",T("متاح","Available")],["used",T("مستخدم","Used")],["expired",T("منتهي","Expired")],["revoked",T("ملغي","Revoked")]];
  var html='<div class="toolbar"><div class="search">'+IC.search+'<input class="inp" id="q-code" data-act="qcode" placeholder="'+esc(T("ابحث بكود أو ملاحظة","Search code or note"))+'" value="'+esc(S.qcode)+'" autocomplete="off"></div>'+
    '<div class="seg">'+defs.map(function(d){ return '<button type="button" data-act="fcode" data-f="'+d[0]+'" class="'+(S.fcode===d[0]?"on":"")+'">'+esc(d[1])+"</button>"; }).join("")+"</div></div>";
  var rows=(D.codes||[]).filter(function(c){
    var s=codeState(c);
    if(S.fcode!=="all" && s!==S.fcode) return false;
    if(S.qcode){ var q=S.qcode.toLowerCase(); return (String(c.code)+" "+(c.label||"")+" "+(c.note||"")).toLowerCase().indexOf(q)>=0; }
    return true;
  });
  if(!rows.length){
    return html+'<div class="card list"><div class="empty"><div class="eic">'+IC.key+"</div><b>"+esc(D.codes.length?T("مفيش كود بالفلتر ده","No code matches this filter"):T("مفيش أكواد لسه","No codes yet"))+"</b>"+esc(T("اضغط «كود جديد» عشان تعمل أول كود.","Press “New code” to create your first code."))+"</div></div>";
  }
  html+='<div class="card"><div class="thead"><span>'+esc(T("الكود","Code"))+"</span><span>"+esc(T("الاسم","Label"))+"</span><span>"+esc(T("الحالة","State"))+"</span><span>"+esc(T("الأجهزة","Devices"))+"</span><span>"+esc(T("الانتهاء","Expires"))+"</span><span>"+esc(T("آخر نشاط","Last activity"))+"</span><span></span></div>";
  html+=rows.map(function(c){
    var s=codeState(c), lbl=(c.label||"").trim(), max=Number(c.max_uses)||0, used=Number(c.uses)||0, last=codeLastActivity(c);
    return '<button type="button" class="trow" data-act="open-code" data-code="'+esc(c.code)+'">'+
      '<span class="c-code">'+esc(c.code)+"</span>"+
      '<span class="c-lbl'+(lbl?"":" none")+'">'+(lbl?esc(lbl):"—")+"</span>"+
      '<span class="c-state"><span class="dot '+codeDot(s)+'"></span>'+esc(codeWord(s))+"</span>"+
      '<span class="c-uses num">'+esc(used+" / "+(max?max:"∞"))+"</span>"+
      '<span class="c-exp">'+esc(ms(c.expires_at)?dShort(c.expires_at):T("بدون","None"))+"</span>"+
      '<span class="c-act">'+esc(last?ago(last):"—")+"</span>"+
      '<span class="c-chev">'+IC.chev+"</span></button>";
  }).join("");
  return html+"</div>";
}

/* ---------------- devices ---------------- */
function viewDevices(){
  var defs=[["all",T("الكل","All")],["online",T("متصل","Online")],["offline",T("مش متصل","Silent")],["suspended",T("موقوف","Paused")]];
  var html='<div class="toolbar"><div class="search">'+IC.search+'<input class="inp" id="q-dev" data-act="qdev" placeholder="'+esc(T("اسم الجهاز أو الموديل","Device name or model"))+'" value="'+esc(S.qdev)+'" autocomplete="off"></div>'+
    '<div class="seg">'+defs.map(function(d){ return '<button type="button" data-act="fdev" data-f="'+d[0]+'" class="'+(S.fdev===d[0]?"on":"")+'">'+esc(d[1])+"</button>"; }).join("")+"</div></div>";
  var rows=(D.devices||[]).filter(function(d){
    var s=devState(d);
    if(S.fdev==="online" && s!=="online") return false;
    if(S.fdev==="suspended" && s!=="suspended") return false;
    if(S.fdev==="offline" && !(s==="offline"||s==="never")) return false;
    if(S.qdev){ var q=S.qdev.toLowerCase(); return (String(d.name||"")+" "+(d.model||"")+" "+(d.code||"")+" "+(d.uid||"")).toLowerCase().indexOf(q)>=0; }
    return true;
  });
  if(!rows.length){
    return html+'<div class="card list"><div class="empty"><div class="eic">'+IC.phone+"</div><b>"+esc(D.devices.length?T("مفيش جهاز بالفلتر ده","No device matches this filter"):T("مفيش أجهزة مسجّلة لسه","No devices registered yet"))+"</b>"+esc(T("الأجهزة تظهر هنا أول ما تتفعّل بكود من التطبيق.","Devices appear here as soon as they activate with a code in the app."))+"</div></div>";
  }
  html+='<div class="card list">'+rows.map(function(d){
    var s=devState(d);
    var sub=[d.model||"",d.os?("Android "+d.os):"",d.app_version?("v"+d.app_version):""].filter(Boolean).join(" · ");
    return '<button type="button" class="row" data-act="open-dev" data-id="'+esc(d.id)+'">'+
      '<span class="dot '+devDot(s)+'"></span>'+
      '<span class="t">'+esc(d.name||d.model||T("بدون اسم","Unnamed"))+'<span class="sub">'+esc(sub+(sub?" · ":"")+ago(d.last_seen))+"</span></span>"+
      '<span class="st">'+esc(devWord(s))+"</span>"+IC.chev+"</button>";
  }).join("")+"</div>";
  return html;
}

/* ---------------- activity ---------------- */
function viewActivity(){
  var defs=[["1",T("آخر ٢٤ ساعة","Last 24 hours")],["7",T("آخر ٧ أيام","Last 7 days")],["30",T("آخر ٣٠ يوم","Last 30 days")],["0",T("الكل","All time")]];
  var html='<div class="toolbar"><div class="seg">'+defs.map(function(d){ return '<button type="button" data-act="fact" data-f="'+d[0]+'" class="'+(S.fact===d[0]?"on":"")+'">'+esc(d[1])+"</button>"; }).join("")+"</div></div>";
  var days=Number(S.fact)||0, from=days?Date.now()-days*86400000:0;
  var rows=(D.events||[]).filter(function(e){ return !from || ms(e.ts)>=from; }).slice(0,120);
  if(!rows.length) return html+'<div class="card list"><div class="empty"><div class="eic">'+IC.pulse+"</div><b>"+esc(T("مفيش نشاط في الفترة دي","No activity in this period"))+"</b>"+esc(T("جرّب فترة أطول.","Try a longer period."))+"</div></div>";
  return html+'<div class="card list">'+rows.map(evRow).join("")+"</div>";
}

/* ---------------- messages ---------------- */
function msgLive(){
  var m=D.message; if(!m||!m.text) return false;
  if(m.enabled!==undefined && Number(m.enabled)===0) return false;
  var t=Date.now(), st=Number(m.starts_at)||0, en2=Number(m.ends_at)||0;
  if(st&&t<st) return false; if(en2&&t>en2) return false;
  return true;
}
function msgStateText(){
  var m=D.message;
  if(!m||!m.text) return T("مفيش رسالة منشورة","No message published");
  var t=Date.now(), st=Number(m.starts_at)||0, en2=Number(m.ends_at)||0;
  if(Number(m.enabled)===0) return T("موقوفة","Paused");
  if(st&&t<st) return T("مجدولة · تبدأ "+dtLocal(st),"Scheduled · starts "+dtLocal(st));
  if(en2&&t>en2) return T("خلص وقتها","Expired");
  return T("ظاهرة دلوقتي","Live now")+(en2?" · "+T("لحد "+dtLocal(en2),"until "+dtLocal(en2)):"");
}
function msgTargetLabel(m){
  if(!m||!m.target||m.target==="*") return T("كل الأجهزة","All devices");
  var d=(D.devices||[]).filter(function(x){return x.id===m.target;})[0];
  return d?(d.name||d.model||T("جهاز","Device")):T("جهاز محذوف","Deleted device");
}
function viewMessages(){
  var m=D.message, has=!!(m&&m.text), live=msgLive();
  var pill=live?T("منشورة الآن","Live now"):(has?T("غير نشطة","Inactive"):T("غير منشورة","Not published"));
  var html='<div class="msg-grid">';
  html+='<article class="card msg-card"><div class="msg-top"><span class="msg-kicker">'+esc(T("الرسالة الحالية","CURRENT MESSAGE"))+'</span><span class="pill-live'+(live?" is-live":"")+'"><span class="dot '+(live?"live":"dim")+'"></span>'+esc(pill)+"</span></div>"+
    '<h3>'+esc(T("رسالة التطبيق","App message"))+'</h3>'+
    '<div class="msg-text">'+(has?esc(m.text):'<span class="mut">'+esc(T("لا توجد رسالة منشورة حاليًا.","No message is published right now."))+"</span>")+"</div>";
  if(has){
    html+='<div class="msg-meta">'+
      '<div class="kv"><span>'+esc(T("المرسل إليه","Recipient"))+"</span><b>"+esc(msgTargetLabel(m))+"</b></div>"+
      '<div class="kv"><span>'+esc(T("قوة الرسالة","Weight"))+"</span><b>"+esc(toneWord(m.tone||"info"))+"</b></div>"+
      '<div class="kv"><span>'+esc(T("مدة الظهور","Show for"))+"</span><b>"+esc(showWord(m.show_sec||0))+"</b></div>"+
      '<div class="kv"><span>'+esc(T("الحالة","Status"))+"</span><b>"+esc(msgStateText())+"</b></div>"+
      (Number(m.starts_at)?'<div class="kv"><span>'+esc(T("تبدأ","Starts"))+"</span><b>"+esc(dtLocal(m.starts_at))+"</b></div>":"")+
      (Number(m.ends_at)?'<div class="kv"><span>'+esc(T("تنتهي","Ends"))+"</span><b>"+esc(dtLocal(m.ends_at))+"</b></div>":"")+
      (m.button_label?'<div class="kv"><span>'+esc(T("زر","Button"))+"</span><b>"+esc(m.button_label)+"</b></div>":"")+
      "</div>";
  }
  html+='<div class="msg-acts">'+
    '<button type="button" class="btn primary" data-act="msg-edit">'+IC.msg+"<span>"+esc(has?T("تعديل الرسالة","Edit message"):T("إنشاء رسالة","Create message"))+"</span></button>"+
    (has&&live?'<button type="button" class="btn danger" data-act="msg-off">'+esc(T("إيقاف الرسالة","Pause message"))+"</button>":"")+
    (has&&!live&&Number(m.enabled)===0?'<button type="button" class="btn" data-act="msg-on">'+esc(T("إعادة التشغيل","Resume"))+"</button>":"")+
    "</div></article>";
  html+='<article class="card msg-card"><span class="msg-kicker">'+esc(T("كيف تعمل","HOW IT WORKS"))+'</span><h3>'+esc(T("تظهر من غير تحديث البرنامج","No app update needed"))+"</h3>"+
    '<div class="steps">'+
      '<div class="step"><span class="n">1</span><div><b>'+esc(T("اكتب الرسالة","Write the message"))+"</b><span>"+esc(T("اختار النص والمرسل إليه.","Pick the text and the recipient."))+"</span></div></div>"+
      '<div class="step"><span class="n">2</span><div><b>'+esc(T("حدد التوقيت","Set the window"))+"</b><span>"+esc(T("وقت البداية والنهاية، والقوة، ومدة الظهور.","Start and end time, weight, and show duration."))+"</span></div></div>"+
      '<div class="step"><span class="n">3</span><div><b>'+esc(T("انشر أو أوقف","Publish or pause"))+"</b><span>"+esc(T("التغييرات توصل للأجهزة عند أول اتصال بالسيرفر.","Changes reach devices on their next server contact."))+"</span></div></div>"+
    "</div></article></div>";
  return html;
}

/* ---------------- settings ---------------- */
function viewSettings(){
  var html='<div class="setgrid">';
  html+='<div class="set-col">';
  html+='<div class="card"><div class="set-h">'+IC.sliders+esc(T("الافتراضيات","Defaults"))+'</div>'+
    '<div class="setrow"><div class="tx"><b>'+esc(T("صلاحية الكود","Code validity"))+"</b><span>"+esc(T("بتتطبق على أي كود جديد.","Applies to any new code."))+'</span></div><select class="inp" id="s-validity">'+opts(VALIDITY,SET.default_validity_days)+"</select></div>"+
    '<div class="setrow"><div class="tx"><b>'+esc(T("أجهزة لكل كود","Devices per code"))+"</b><span>"+esc(T("عدد الأجهزة اللي الكود الواحد يفعّلها.","How many devices one code can activate."))+'</span></div><input class="inp num" id="s-uses" type="number" min="1" max="10000" value="'+esc(Number(SET.default_max_uses)||1)+'"></div>'+
    '<div class="setrow"><div class="tx"><b>'+esc(T("وضع الأوفلاين","Offline mode"))+"</b><span>"+esc(T("مدة العمل بدون إنترنت.","How long the app works without internet."))+'</span></div><select class="inp" id="s-offline">'+opts(OFFLINE,SET.default_offline_hours)+"</select></div></div>";
  html+='<div class="card"><div class="set-h">'+IC.msg+esc(T("افتراضيات الرسالة","Message defaults"))+'</div>'+
    '<div class="setrow"><div class="tx"><b>'+esc(T("قوة الرسالة","Message weight"))+"</b><span>"+esc(T("الرسالة الجديدة تبدأ بالقيمة دي.","A new message starts with this."))+'</span></div><select class="inp" id="s-tone">'+TONES.map(function(t){return '<option value="'+t[0]+'"'+((SET.notice_def_tone||"info")===t[0]?" selected":"")+">"+esc(T(t[1],t[2]))+"</option>";}).join("")+"</select></div>"+
    '<div class="setrow"><div class="tx"><b>'+esc(T("مدة الظهور","Show for"))+"</b><span>"+esc(T("مدة ظهور الرسالة الجديدة.","How long a new message stays."))+'</span></div><select class="inp" id="s-show">'+opts(SHOWS,SET.notice_def_show_sec)+"</select></div></div>";
  html+="</div>";
  html+='<div class="set-col">';
  html+='<div class="card"><div class="set-h">'+IC.shield+esc(T("الحالة","Status"))+'</div>'+
    '<div class="setrow"><div class="tx"><b>'+esc(T("وضع الصيانة","Maintenance mode"))+"</b><span>"+esc(T("يمنع بدء حملات جديدة على كل الأجهزة.","Stops new campaigns on all devices."))+'</span></div><label class="sw"><input type="checkbox" id="s-maint"'+(Number(SET.maintenance)?" checked":"")+'><span class="tr"></span></label></div></div>';
  html+='<div class="card"><div class="set-h">'+IC.clock+esc(T("التشغيل","Operation"))+'</div>'+
    '<div class="setrow"><div class="tx"><b>'+esc(T("تحديث حالة الأجهزة كل","Check devices every"))+"</b><span>"+esc(T("التطبيق بيسأل السيرفر بالمدة دي وهو مفتوح.","The app asks the server at this interval while open."))+'</span></div><select class="inp" id="s-hb">'+opts(HBS,HB)+"</select></div></div>";
  html+="</div></div>";
  html+='<div class="savebar"><button type="button" class="btn primary" data-act="save-settings">'+IC.check+"<span>"+esc(T("حفظ الإعدادات","Save settings"))+"</span></button></div>";
  return html;
}

/* ---------------- layer (drawer / confirm) ---------------- */
function closeLayer(){
  LAYER=null; LAYERDATA=null; $("layer").innerHTML=""; document.body.style.overflow="";
  if(TOKEN) render();
}
function openDrawer(o){
  LAYER=o.kind||"drawer"; LAYERDATA=o.data||null;
  var h='<div class="ov" data-act="close-layer"></div><aside class="drawer" role="dialog" aria-modal="true">'+
    '<div class="drawer-h"><div class="dt"><h3>'+esc(o.title)+"</h3>"+(o.sub?'<div class="dsub">'+o.sub+"</div>":"")+'</div><button type="button" class="x" data-act="close-layer" aria-label="'+esc(T("إغلاق","Close"))+'">'+IC.x+"</button></div>"+
    '<div class="drawer-b">'+o.body+"</div>"+
    '<div class="drawer-f">'+(o.foot||"")+"</div></aside>";
  $("layer").innerHTML=h; document.body.style.overflow="hidden";
}
function openConfirm(title,desc,okLabel,fn,danger){
  LAYER="confirm"; LAYERDATA=fn;
  $("layer").innerHTML='<div class="modal" data-act="modal-bg"><div class="box"><h3>'+esc(title)+"</h3><p>"+esc(desc)+'</p><div class="f"><button type="button" class="btn '+(danger?"danger":"primary")+'" data-act="confirm-ok">'+esc(okLabel)+'</button><button type="button" class="btn ghost" data-act="close-layer">'+esc(T("إلغاء","Cancel"))+"</button></div></div></div>";
  document.body.style.overflow="hidden";
}
function saving(btn,on,label){
  if(!btn) return; btn.disabled=!!on;
  if(on){ btn.dataset.old=btn.innerHTML; btn.innerHTML='<span class="mut">'+esc(T("جارٍ الحفظ…","Saving…"))+"</span>"; }
  else if(label){ btn.innerHTML=esc(label); btn.disabled=false; }
  else if(btn.dataset.old){ btn.innerHTML=btn.dataset.old; }
}

/* ---------------- drawers: code ---------------- */
function openCode(code){
  var c=(D.codes||[]).filter(function(x){return x.code===code;})[0]; if(!c) return;
  var s=codeState(c);
  var body=
    '<div class="field"><label>'+esc(T("الاسم أو ملاحظة","Label"))+'</label><input id="cs-label" class="inp" maxlength="60" value="'+esc(c.label||"")+'" placeholder="'+esc(T("مثلا: فريق المبيعات","e.g. Sales team"))+'"></div>'+
    '<div class="field"><label>'+esc(T("ملاحظة داخلية","Internal note"))+'</label><input id="cs-note" class="inp" maxlength="200" value="'+esc(c.note||"")+'" placeholder="'+esc(T("اختياري","Optional"))+'"></div>'+
    '<div class="grid2"><div class="field"><label>'+esc(T("أجهزة مسموحة","Devices allowed"))+'</label><input id="cs-uses" class="inp num" type="number" min="1" max="10000" value="'+esc(Math.max(1,Number(c.max_uses)||1))+'"></div>'+
    '<div class="field"><label>'+esc(T("وضع الأوفلاين","Offline mode"))+'</label><select id="cs-off" class="inp">'+opts(OFFLINE,c.offline_hours)+"</select></div></div>"+
    '<div class="field"><label>'+esc(T("صلاحية الكود من دلوقتي","Validity from now"))+'</label><select id="cs-exp" class="inp">'+opts(VALIDITY,0)+'</select><span class="hint">'+esc(T("اختر صلاحية جديدة لو عايز تمدد الكود. «بدون انتهاء» تشيل تاريخ الانتهاء.","Pick a new validity to extend the code. “No expiry” removes the expiry date."))+"</span></div>"+
    '<div class="dtoggle"><div class="tx"><b>'+esc(T("استيراد أرقام","Import numbers"))+"</b><span>"+esc(T("السماح بسحب الأرقام من الجهاز.","Allow pulling numbers from the device."))+'</span></div><label class="sw"><input type="checkbox" id="cs-imp"'+(Number(c.can_import)?" checked":"")+'><span class="tr"></span></label></div>'+
    '<div class="dtoggle"><div class="tx"><b>'+esc(T("تصدير ومشاركة","Export and share"))+"</b><span>"+esc(T("السماح بمشاركة الأرقام من الجهاز.","Allow sharing numbers from the device."))+'</span></div><label class="sw"><input type="checkbox" id="cs-exp2"'+(Number(c.can_export)?" checked":"")+'><span class="tr"></span></label></div>'+
    '<div class="dsep"></div>'+
    '<div class="kv"><span>'+esc(T("الاستخدام","Usage"))+'</span><b class="num">'+esc((Number(c.uses)||0)+" / "+(Number(c.max_uses)||0))+"</b></div>"+
    '<div class="kv"><span>'+esc(T("الانتهاء","Expires"))+"</span><b>"+esc(ms(c.expires_at)?dtLocal(c.expires_at):T("بدون انتهاء","No expiry"))+"</b></div>"+
    '<div class="kv"><span>'+esc(T("اتعمل","Created"))+"</span><b>"+esc(ago(c.created_at))+"</b></div>"+
    '<div class="kv"><span>'+esc(T("آخر نشاط","Last activity"))+"</span><b>"+esc(codeLastActivity(c)?ago(codeLastActivity(c)):"—")+"</b></div>";
  var foot=
    '<button type="button" class="btn primary" data-act="save-cs" data-code="'+esc(c.code)+'">'+esc(T("حفظ التعديلات","Save changes"))+"</button>"+
    '<button type="button" class="btn" data-act="cs-copy" data-code="'+esc(c.code)+'">'+IC.copy+"<span>"+esc(T("نسخ","Copy"))+"</span></button>"+
    '<span class="sp"></span>'+
    (s==="revoked"
      ? '<button type="button" class="btn" data-act="cs-revoke" data-code="'+esc(c.code)+'" data-r="0">'+esc(T("استرجاع الكود","Restore code"))+"</button>"
      : '<button type="button" class="btn" data-act="cs-revoke" data-code="'+esc(c.code)+'" data-r="1">'+esc(T("إلغاء الكود","Revoke code"))+"</button>")+
    '<button type="button" class="btn danger" data-act="cs-delete" data-code="'+esc(c.code)+'">'+esc(T("حذف","Delete"))+"</button>";
  openDrawer({title:c.code,sub:'<span class="dot '+codeDot(s)+'"></span>'+esc(codeWord(s)),body:body,foot:foot});
}

/* ---------------- drawers: new code ---------------- */
function openNewCode(){
  var body=
    '<div class="grid2"><div class="field"><label>'+esc(T("عدد الأكواد","Number of codes"))+'</label><input id="is-count" class="inp num" type="number" min="1" max="20" value="1"></div>'+
    '<div class="field"><label>'+esc(T("أجهزة لكل كود","Devices per code"))+'</label><input id="is-uses" class="inp num" type="number" min="1" max="10000" value="'+esc(Number(SET.default_max_uses)||1)+'"></div></div>'+
    '<div class="field"><label>'+esc(T("الاسم أو ملاحظة","Label (optional)"))+'</label><input id="is-label" class="inp" maxlength="60" placeholder="'+esc(T("مثلا: فريق المبيعات","e.g. Sales team"))+'"></div>'+
    '<div class="field"><label>'+esc(T("الصلاحية","Validity"))+'</label><select id="is-exp" class="inp">'+opts(VALIDITY,SET.default_validity_days)+"</select></div>"+
    '<div class="field"><label>'+esc(T("وضع الأوفلاين","Offline mode"))+'</label><select id="is-off" class="inp">'+opts(OFFLINE,SET.default_offline_hours)+"</select></div>";
  var foot='<button type="button" class="btn primary" data-act="save-nc">'+esc(T("إصدار الأكواد","Create codes"))+"</button><button type=\\"button\\" class=\\"btn ghost\\" data-act=\\"close-layer\\">"+esc(T("إلغاء","Cancel"))+"</button>";
  openDrawer({title:T("كود جديد","New code"),sub:esc(T("الأكواد بتظهر في القايمة على طول.","Codes appear in the list right away.")),body:body,foot:foot});
}

/* ---------------- drawers: device ---------------- */
function openDevice(id){
  var d=(D.devices||[]).filter(function(x){return x.id===id;})[0]; if(!d) return;
  var s=devState(d);
  var body=
    '<div class="field"><label>'+esc(T("اسم الجهاز","Device name"))+'</label><input id="ds-name" class="inp" maxlength="60" value="'+esc(d.name||"")+'" placeholder="'+esc(d.model||T("بدون اسم","Unnamed"))+'"></div>'+
    '<div class="field"><label>'+esc(T("ملاحظة","Note"))+'</label><input id="ds-note" class="inp" maxlength="200" value="'+esc(d.note||"")+'" placeholder="'+esc(T("اختياري","Optional"))+'"></div>'+
    '<div class="field"><label>'+esc(T("وضع الأوفلاين","Offline mode"))+'</label><select id="ds-off" class="inp">'+opts(OFFLINE,d.offline_hours)+"</select></div>"+
    '<div class="dtoggle"><div class="tx"><b>'+esc(T("بدء الحملات","Start campaigns"))+"</b><span>"+esc(T("السماح للجهاز يبدأ حملة.","Allow the device to start a campaign."))+'</span></div><label class="sw"><input type="checkbox" id="ds-start"'+(Number(d.can_start)?" checked":"")+'><span class="tr"></span></label></div>'+
    '<div class="dtoggle"><div class="tx"><b>'+esc(T("استيراد أرقام","Import numbers"))+"</b><span>"+esc(T("السماح بسحب الأرقام.","Allow pulling numbers."))+'</span></div><label class="sw"><input type="checkbox" id="ds-imp"'+(Number(d.can_import)?" checked":"")+'><span class="tr"></span></label></div>'+
    '<div class="dtoggle"><div class="tx"><b>'+esc(T("تصدير ومشاركة","Export and share"))+"</b><span>"+esc(T("السماح بمشاركة الأرقام.","Allow sharing numbers."))+'</span></div><label class="sw"><input type="checkbox" id="ds-exp"'+(Number(d.can_export)?" checked":"")+'><span class="tr"></span></label></div>'+
    '<div class="dsep"></div>'+
    '<div class="kv"><span>'+esc(T("الموديل","Model"))+"</span><b>"+esc(d.model||"—")+"</b></div>"+
    '<div class="kv"><span>'+esc(T("الإصدار","Version"))+"</span><b>"+esc((d.app_version||"—")+" · "+(d.os||"—"))+"</b></div>"+
    '<div class="kv"><span>'+esc(T("الكود","Code"))+'</span><b class="mono">'+esc(d.code||"—")+"</b></div>"+
    '<div class="kv"><span>'+esc(T("آخر ظهور","Last seen"))+"</span><b>"+esc(ago(d.last_seen))+"</b></div>"+
    '<div class="kv"><span>'+esc(T("مكالمات اليوم","Calls today"))+'</span><b class="num">'+esc(nf(d.calls_today)+" / "+nf(d.answered_today))+"</b></div>"+
    '<div class="kv"><span>'+esc(T("الحملات","Campaigns"))+"</span><b>"+esc(nf(d.campaigns))+"</b></div>";
  var foot=
    '<button type="button" class="btn primary" data-act="save-ds" data-id="'+esc(d.id)+'">'+esc(T("حفظ التعديلات","Save changes"))+"</button>"+
    (s==="suspended"
      ? '<button type="button" class="btn" data-act="ds-status" data-id="'+esc(d.id)+'" data-to="active">'+esc(T("إرجاع الجهاز","Restore device"))+"</button>"
      : '<button type="button" class="btn" data-act="ds-status" data-id="'+esc(d.id)+'" data-to="suspended">'+esc(T("إيقاف الجهاز","Pause device"))+"</button>")+
    '<span class="sp"></span>'+
    '<button type="button" class="btn danger" data-act="ds-logout" data-id="'+esc(d.id)+'">'+esc(T("طرد الجهاز","Sign out device"))+"</button>"+
    '<button type="button" class="btn danger" data-act="ds-delete" data-id="'+esc(d.id)+'">'+esc(T("حذف","Delete"))+"</button>";
  openDrawer({title:d.name||d.model||T("جهاز","Device"),sub:'<span class="dot '+devDot(s)+'"></span>'+esc(devWord(s)),body:body,foot:foot});
}

/* ---------------- drawers: message ---------------- */
function recipHTML(target){
  if(target==="*") return '<div class="cnote">'+esc(T("الرسالة توصل لكل الأجهزة المفعّلة.","The message reaches every activated device."))+"</div>";
  var rows=(D.devices||[]).map(function(d){
    var on=d.id===target;
    return '<button type="button" data-pick="'+esc(d.id)+'" data-q="'+esc(((d.name||"")+" "+(d.model||"")+" "+(d.uid||"")).toLowerCase())+'" class="'+(on?"on":"")+'"><span class="dot '+devDot(devState(d))+'"></span><span class="t">'+esc(d.name||d.model||T("بدون اسم","Unnamed"))+'<span class="sub">'+esc([d.model,(d.uid||"").slice(0,10)].filter(Boolean).join(" · "))+"</span></span></button>";
  }).join("");
  return (rows?'<div class="search" style="margin-top:8px;max-width:none"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input class="inp" id="nt-q" placeholder="'+esc(T("دوّر باسم الجهاز","Search by device name"))+'" autocomplete="off"></div>':"")+
    '<div class="recip-list" id="nt-picks">'+(rows||'<div class="empty" style="padding:18px">'+esc(T("مفيش أجهزة لسه","No devices yet"))+"</div>")+"</div>";
}
function openMessage(){
  var m=D.message||{};
  var st={target:m.target||"*",tone:m.tone||SET.notice_def_tone||"info",show:Number(m.show_sec||SET.notice_def_show_sec)||0,enabled:(m.enabled===undefined?1:Number(m.enabled)),editing:!!(m&&m.text)};
  LAYER="message"; LAYERDATA=st;
  var body=
    '<div class="field"><label>'+esc(T("المرسل إليه","Recipient"))+'</label><div class="seg" id="nt-target">'+
      '<button type="button" data-t="*" class="'+(st.target==="*"?"on":"")+'">'+esc(T("كل الأجهزة","Everyone"))+'</button>'+
      '<button type="button" data-t="one" class="'+(st.target!=="*"?"on":"")+'">'+esc(T("جهاز محدد","One device"))+"</button></div>"+
      '<div id="nt-recip" style="margin-top:10px">'+recipHTML(st.target)+"</div></div>"+
    '<div class="field"><label for="nt-text">'+esc(T("نص الرسالة","Message text"))+'</label><textarea id="nt-text" class="inp" maxlength="500" placeholder="'+esc(T("مثلا: صيانة السيرفر النهاردة ٦ مساءً","e.g. Server maintenance today at 6pm"))+'">'+esc(m.text||"")+"</textarea></div>"+
    '<div class="grid2"><div class="field"><label>'+esc(T("قوة الرسالة","Message weight"))+'</label><div class="seg" id="nt-tone">'+TONES.map(function(t){return '<button type="button" data-tone="'+t[0]+'" class="'+((st.tone||"info")===t[0]?"on":"")+'">'+esc(T(t[1],t[2]))+"</button>";}).join("")+"</div></div>"+
    '<div class="field"><label for="nt-show">'+esc(T("مدة الظهور","Show for"))+'</label><select id="nt-show" class="inp">'+opts(SHOWS,st.show)+"</select></div></div>"+
    '<div class="grid2"><div class="field"><label for="nt-bl">'+esc(T("زر (اختياري) — النص","Button (optional) — label"))+'</label><input id="nt-bl" class="inp" maxlength="30" value="'+esc(m.button_label||"")+'" placeholder="'+esc(T("مثلا: افتح الإعدادات","e.g. Open settings"))+'"></div>'+
    '<div class="field"><label for="nt-bu">'+esc(T("رابط الزر","Button link"))+'</label><input id="nt-bu" class="inp" dir="ltr" maxlength="300" value="'+esc(m.button_url||"")+'" placeholder="https://…"></div></div>'+
    '<div class="grid2"><div class="field"><label for="nt-st">'+esc(T("تبدأ","Starts"))+'</label><input id="nt-st" class="inp" type="datetime-local" value="'+toLocalInput(m.starts_at)+'"></div>'+
    '<div class="field"><label for="nt-en">'+esc(T("تنتهي","Ends"))+'</label><input id="nt-en" class="inp" type="datetime-local" value="'+toLocalInput(m.ends_at)+'"></div></div>'+
    (st.editing?'<div class="dtoggle"><div class="tx"><b>'+esc(T("مفعّلة","Enabled"))+"</b><span>"+esc(T("إيقافها يخفيها من كل الأجهزة فورًا.","Switching it off hides it from all devices right away."))+'</span></div><label class="sw"><input type="checkbox" id="nt-on"'+(st.enabled?" checked":"")+'><span class="tr"></span></label></div>':"")+
    '<div class="kv" style="margin-top:6px"><span>'+esc(T("الحالة","Status"))+'</span><b>'+esc(msgStateFor(st))+"</b></div>";
  var foot='<button type="button" class="btn primary" data-act="save-msg">'+esc(T("حفظ الرسالة","Save message"))+"</button>"+
    (st.editing?'<button type="button" class="btn danger" data-act="msg-clear">'+esc(T("مسح الرسالة","Delete message"))+"</button>":"")+
    '<button type="button" class="btn ghost" data-act="close-layer">'+esc(T("إلغاء","Cancel"))+"</button>";
  openDrawer({kind:"message",data:st,title:st.editing?T("تعديل رسالة","Edit message"):T("رسالة جديدة","New message"),sub:esc(T("بتظهر في التطبيق مع أول تحديث ليه (٥ دقايق كحد أقصى).","Shows in the app on its next update (5 minutes at most).")),body:body,foot:foot});
  wireRecip(st);
}
function msgStateFor(st){
  var t=Date.now(), s2=Number(st.starts_at)||0, e2=Number(st.ends_at)||0;
  if(!st.editing) return T("جديدة","New");
  if(!st.enabled) return T("موقوفة","Paused");
  if(s2&&t<s2) return T("مجدولة","Scheduled");
  if(e2&&t>e2) return T("خلص وقتها","Expired");
  return T("ظاهرة دلوقتي","Live now");
}
function wireRecip(st){
  var host=$("nt-recip");
  function rebind(){
    if(!host) return;
    Array.prototype.forEach.call(host.querySelectorAll("[data-pick]"),function(b){
      b.onclick=function(){ st.target=b.getAttribute("data-pick"); host.innerHTML=recipHTML(st.target); bind(); };
    });
    var q=$("nt-q");
    if(q) q.oninput=function(){
      var v=(q.value||"").toLowerCase();
      Array.prototype.forEach.call(host.querySelectorAll("[data-pick]"),function(b){ b.classList.toggle("hide", v && b.getAttribute("data-q").indexOf(v)<0); });
    };
  }
  function bind(){
    var host2=$("nt-recip");
    Array.prototype.forEach.call(host2.querySelectorAll("[data-pick]"),function(b){
      b.onclick=function(){ st.target=b.getAttribute("data-pick"); host2.innerHTML=recipHTML(st.target); wireRecip(st); };
    });
    var q=$("nt-q");
    if(q) q.oninput=function(){
      var v=(q.value||"").toLowerCase();
      Array.prototype.forEach.call(host2.querySelectorAll("[data-pick]"),function(b){ b.classList.toggle("hide", v && b.getAttribute("data-q").indexOf(v)<0); });
    };
  }
  bind();
  Array.prototype.forEach.call(document.querySelectorAll("#nt-target [data-t]"),function(b){
    b.onclick=function(){
      var t=b.getAttribute("data-t");
      if(t==="one" && st.target==="*"){
        var first=(D.devices||[])[0];
        if(!first){ toast(T("مفيش أجهزة لسه","No devices yet"),true); return; }
        st.target=first.id;
      } else if(t==="*"){ st.target="*"; }
      Array.prototype.forEach.call(document.querySelectorAll("#nt-target [data-t]"),function(x){ x.classList.toggle("on",(x.getAttribute("data-t")==="*")===(st.target==="*")); });
      var h=$("nt-recip"); if(h){ h.innerHTML=recipHTML(st.target); wireRecip(st); }
    };
  });
  Array.prototype.forEach.call(document.querySelectorAll("#nt-tone [data-tone]"),function(b){
    b.onclick=function(){
      st.tone=b.getAttribute("data-tone");
      Array.prototype.forEach.call(document.querySelectorAll("#nt-tone [data-tone]"),function(x){ x.classList.toggle("on",x===b); });
    };
  });
}
function msgPayload(st,over){
  var o={text:(st.text||"").trim(),tone:st.tone||"info",show_sec:Number(st.show)||0,
    button_label:st.button_label||"",button_url:st.button_url||"",
    starts_at:Number(st.starts_at)||0,ends_at:Number(st.ends_at)||0,
    target:st.target||"*",enabled:st.enabled===undefined?1:Number(st.enabled)};
  if(over) for(var k in over) o[k]=over[k];
  return o;
}

/* ---------------- login ---------------- */
function showLogin(){ $("login").classList.remove("hide"); $("app").classList.add("hide"); }
function showApp(){ $("login").classList.add("hide"); $("app").classList.remove("hide"); }
function doLogout(expired){
  try{ localStorage.removeItem("o2admin"); }catch(e){}
  TOKEN=""; if(timer) clearInterval(timer); timer=null; closeLayer(); showLogin();
  $("lerr").innerHTML = expired ? '<div class="err">'+IC.alert+"<span>"+esc(T("الجلسة انتهت (كود 401) — اكتب الرمز تاني.","Session expired (401) — enter the token again."))+"</span></div>" : "";
  if(!expired) $("tok").value="";
  paintLoginText();
}
function paintLoginText(){
  $("lgTitle").textContent=T("لوحة تحكم O2Dialer","O2Dialer admin panel");
  $("lgLead").textContent=T("أكواد التفعيل والأجهزة المسجّلة على حسابك.","Activation codes and devices registered on your account.");
  $("lgTokLbl").textContent=T("رمز الأدمن (ADMIN_TOKEN)","Admin token (ADMIN_TOKEN)");
  $("tokEye").textContent=T("إظهار","Show");
  $("tokEye").dataset.vis="0";
  $("go").textContent=T("دخول","Sign in");
  $("lgBuild").textContent="build "+BUILD_FULL;
  $("tokLen").textContent=$("tok").value?($("tok").value.length+" "+T("حرف","chars")):"";
}
function doLogin(){
  var t=$("tok").value.trim(); if(!t) return;
  var b=$("go"); b.disabled=true; b.textContent=T("جارٍ التحقق…","Checking…");
  TOKEN=t;
  api("/api/admin/overview").then(function(d){
    try{ localStorage.setItem("o2admin",t); }catch(e){}
    b.disabled=false; paintLoginText(); $("lerr").innerHTML="";
    showApp(); apply(d); render(); loadEvents(); startTimer();
    if(location.hash && META[location.hash.slice(1)]) { VIEW=location.hash.slice(1); render(); }
  }).catch(function(e){
    TOKEN=""; b.disabled=false; paintLoginText();
    $("lerr").innerHTML='<div class="err">'+IC.alert+"<span>"+esc(e&&e.status===401?T("الرمز غير صحيح.","The token is not correct."):errText(e))+"</span></div>";
  });
}

/* ---------------- actions ---------------- */
var ACT={
  "nav":function(el){ VIEW=el.getAttribute("data-view"); S.qcode=""; S.qdev=""; try{ history.replaceState(null,"","#"+VIEW); }catch(e){} render(); window.scrollTo({top:0,behavior:"instant" in window?"instant":"auto"}); },
  "refresh":function(){ load(); },
  "close-layer":function(){ closeLayer(); },
  "modal-bg":function(el,e){ if(e.target===el) closeLayer(); },
  "confirm-ok":function(){
    var fn=LAYERDATA; $("layer").innerHTML=""; LAYER=null; document.body.style.overflow="";
    if(typeof fn==="function") fn();
  },
  "period":function(el){ S.period=el.getAttribute("data-p"); render(); },
  "goto":function(el){ VIEW=el.getAttribute("data-view"); var f=el.getAttribute("data-filter");
    if(VIEW==="codes" && f) S.fcode=f; if(VIEW==="devices" && f) S.fdev=f; if(VIEW==="activity" && f) S.fact=f; render(); },
  "fcode":function(el){ S.fcode=el.getAttribute("data-f"); render(); },
  "fdev":function(el){ S.fdev=el.getAttribute("data-f"); render(); },
  "fact":function(el){ S.fact=el.getAttribute("data-f"); render(); },
  "new-code":function(){ openNewCode(); },
  "open-code":function(el){ openCode(el.getAttribute("data-code")); },
  "open-dev":function(el){ openDevice(el.getAttribute("data-id")); },
  "cs-copy":function(el){ copyText(el.getAttribute("data-code")); },
  "save-cs":function(el){
    var code=el.getAttribute("data-code"); var p={code:code,label:$("cs-label").value,note:$("cs-note").value,
      max_uses:Number($("cs-uses").value)||1,offline_hours:Number($("cs-off").value)||0,expires_days:Number($("cs-exp").value)||0,
      can_import:$("cs-imp").checked?1:0,can_export:$("cs-exp2").checked?1:0};
    saving(el,true);
    api("/api/admin/codes/update","POST",p).then(function(){ closeLayer(); toast(T("اتحفظ","Saved")); load(); })
      .catch(function(e){ saving(el,false); toast(errText(e),true); });
  },
  "cs-revoke":function(el){
    var code=el.getAttribute("data-code"), r=el.getAttribute("data-r")==="1";
    if(!r){ ACT._revoke(code,0); return; }
    openConfirm(T("إلغاء الكود؟","Revoke this code?"),T("الكود هيتوقف عن التفعيل فورًا. الأجهزة اللي اتفعّلت بيه مش هتتأثر.","The code stops activating right away. Devices already activated with it are not affected."),T("إلغاء الكود","Revoke"),function(){ ACT._revoke(code,1); },true);
  },
  _revoke:function(code,r){
    api("/api/admin/codes/revoke","POST",{code:code,revoked:r}).then(function(){ closeLayer(); toast(r?T("اتلغى الكود","Code revoked"):T("اتسترجع الكود","Code restored")); load(); })
      .catch(function(e){ toast(errText(e),true); });
  },
  "cs-delete":function(el){
    var code=el.getAttribute("data-code");
    openConfirm(T("حذف الكود؟","Delete this code?"),T("الكود هيتشال من القاعدة نهائيًا. الخطوة دي مفيش رجوع فيها.","The code is removed from the database. This cannot be undone."),T("حذف","Delete"),function(){
      api("/api/admin/codes/delete","POST",{code:code}).then(function(){ closeLayer(); toast(T("اتحذف الكود","Code deleted")); load(); }).catch(function(e){ toast(errText(e),true); });
    },true);
  },
  "save-nc":function(el){
    var p={count:Number($("is-count").value)||1,label:$("is-label").value,max_uses:Number($("is-uses").value)||1,
      expires_days:Number($("is-exp").value)||0,offline_hours:Number($("is-off").value)||0};
    saving(el,true);
    api("/api/admin/codes","POST",p).then(function(res){
      var list=(res&&res.codes)||[];
      closeLayer(); toast(list.length>1?T("اتعمل "+list.length+" كود","Created "+list.length+" codes"):T("اتعمل كود","Code created"));
      if(list.length) copyText(list.join("\\n")); load();
    }).catch(function(e){ saving(el,false); toast(errText(e),true); });
  },
  "save-ds":function(el){
    var id=el.getAttribute("data-id");
    var p={id:id,name:$("ds-name").value,note:$("ds-note").value,offline_hours:Number($("ds-off").value)||0,
      can_start:$("ds-start").checked?1:0,can_import:$("ds-imp").checked?1:0,can_export:$("ds-exp").checked?1:0};
    saving(el,true);
    api("/api/admin/devices/update","POST",p).then(function(){ closeLayer(); toast(T("اتحفظ","Saved")); load(); })
      .catch(function(e){ saving(el,false); toast(errText(e),true); });
  },
  "ds-status":function(el){
    var id=el.getAttribute("data-id"), to=el.getAttribute("data-to");
    if(to==="active"){ api("/api/admin/devices/update","POST",{id:id,status:"active"}).then(function(){ closeLayer(); toast(T("اتفعّل الجهاز","Device restored")); load(); }).catch(function(e){ toast(errText(e),true); }); return; }
    openConfirm(T("إيقاف الجهاز؟","Pause this device?"),T("الجهاز مش هيعرف يبدأ حملة لحد ما ترجّعه.","The device cannot start campaigns until you restore it."),T("إيقاف","Pause"),function(){
      api("/api/admin/devices/update","POST",{id:id,status:"suspended"}).then(function(){ closeLayer(); toast(T("اتوقف الجهاز","Device paused")); load(); }).catch(function(e){ toast(errText(e),true); });
    },true);
  },
  "ds-logout":function(el){
    var id=el.getAttribute("data-id");
    openConfirm(T("طرد الجهاز؟","Sign out this device?"),T("هيتطلب تسجيل دخول جديد بالكود على الجهاز ده.","This device will need to sign in again with a code."),T("طرد","Sign out"),function(){
      api("/api/admin/devices/logout","POST",{id:id}).then(function(){ closeLayer(); toast(T("اتطرد الجهاز","Device signed out")); load(); }).catch(function(e){ toast(errText(e),true); });
    },true);
  },
  "ds-delete":function(el){
    var id=el.getAttribute("data-id");
    openConfirm(T("حذف الجهاز؟","Delete this device?"),T("هيتشال مع سجل أحداثه نهائيًا. مفيش رجوع في الخطوة دي.","It is removed with its event history. This cannot be undone."),T("حذف","Delete"),function(){
      api("/api/admin/devices/delete","POST",{id:id}).then(function(){ closeLayer(); toast(T("اتحذف الجهاز","Device deleted")); load(); }).catch(function(e){ toast(errText(e),true); });
    },true);
  },
  "msg-new":function(){ openMessage(); },
  "msg-edit":function(){ openMessage(); },
  "msg-off":function(){
    var st=LAYERDATA || (D.message?{text:D.message.text,tone:D.message.tone||"info",show:D.message.show_sec||0,button_label:D.message.button_label||"",button_url:D.message.button_url||"",starts_at:D.message.starts_at||0,ends_at:D.message.ends_at||0,target:D.message.target||"*",enabled:0}:null);
    if(!st) return;
    openConfirm(T("إيقاف الرسالة؟","Pause the message?"),T("هتختفي من كل الأجهزة على طول.","It hides from all devices right away."),T("إيقاف","Pause"),function(){
      api("/api/admin/message","POST",msgPayload(st,{enabled:0})).then(function(){ closeLayer(); toast(T("الرسالة اتوقفت","Message paused")); load(); }).catch(function(e){ toast(errText(e),true); });
    },true);
  },
  "msg-on":function(){
    var m=D.message; if(!m) return;
    api("/api/admin/message","POST",{text:m.text,tone:m.tone||"info",show_sec:Number(m.show_sec)||0,button_label:m.button_label||"",button_url:m.button_url||"",starts_at:Number(m.starts_at)||0,ends_at:Number(m.ends_at)||0,target:m.target||"*",enabled:1})
      .then(function(){ toast(T("الرسالة اتشغلت","Message resumed")); load(); }).catch(function(e){ toast(errText(e),true); });
  },
  "save-msg":function(el){
    var st=LAYERDATA||{};
    if(!st.editing){ st.editing=true; }
    st.text=$("nt-text").value; st.show=Number($("nt-show").value)||0;
    st.button_label=$("nt-bl").value; st.button_url=$("nt-bu").value;
    st.starts_at=fromLocalInput($("nt-st").value); st.ends_at=fromLocalInput($("nt-en").value);
    var on=$("nt-on"); if(on) st.enabled=on.checked?1:0;
    var text=(st.text||"").trim();
    if(!text){ toast(T("اكتب نص الرسالة الأول","Write the message first"),true); return; }
    saving(el,true);
    api("/api/admin/message","POST",msgPayload(st,{text:text})).then(function(){ closeLayer(); toast(T("الرسالة اتحفظت","Message saved")); load(); })
      .catch(function(e){ saving(el,false); toast(errText(e),true); });
  },
  "msg-clear":function(){
    openConfirm(T("مسح الرسالة؟","Delete the message?"),T("هتتشال من كل الأجهزة على طول.","It disappears from all devices right away."),T("مسح","Delete"),function(){
      api("/api/admin/message","POST",{text:""}).then(function(){ closeLayer(); toast(T("الرسالة اتمسحت","Message deleted")); load(); }).catch(function(e){ toast(errText(e),true); });
    },true);
  },
  "save-settings":function(el){
    var p={default_validity_days:Number($("s-validity").value)||0,default_max_uses:Number($("s-uses").value)||1,
      default_offline_hours:Number($("s-offline").value)||0,maintenance:$("s-maint").checked?1:0,heartbeat_sec:Number($("s-hb").value)||300,
      notice_def_tone:$("s-tone").value||"info",notice_def_show_sec:Number($("s-show").value)||0};
    saving(el,true);
    api("/api/admin/settings","POST",p).then(function(res){
      if(res&&res.settings) SET=mergeSettings(res.settings);
      HB=Number(SET.heartbeat_sec)||HB;
      saving(el,false); toast(T("الإعدادات اتحفظت","Settings saved")); render();
    }).catch(function(e){ saving(el,false); toast(errText(e),true); });
  }
};

/* ---------------- events ---------------- */
document.addEventListener("click",function(e){
  var el=e.target.closest?e.target.closest("[data-act]"):null;
  if(!el) return;
  var act=el.getAttribute("data-act");
  if(act==="qcode"||act==="qdev") return;
  var fn=ACT[act]; if(!fn) return;
  if(act==="modal-bg" && e.target!==el) return;
  e.preventDefault();
  fn(el,e);
});
document.addEventListener("input",function(e){
  if(e.target && e.target.id==="q-code"){ S.qcode=e.target.value; render(); }
  if(e.target && e.target.id==="q-dev"){ S.qdev=e.target.value; render(); }
});
document.addEventListener("keydown",function(e){
  if(e.key==="Escape" && LAYER) closeLayer();
});
/* login wiring */
$("loginForm").addEventListener("submit",function(e){ e.preventDefault(); doLogin(); });
$("tokEye").addEventListener("click",function(){
  var t=$("tok"), show=t.type==="password";
  t.type=show?"text":"password"; this.textContent=show?T("إخفاء","Hide"):T("إظهار","Show");
});
$("tok").addEventListener("input",function(){ $("tokLen").textContent=this.value?(this.value.length+" "+T("حرف","chars")):""; });
$("langBtn").addEventListener("click",toggleLang);
$("langBtn2").addEventListener("click",toggleLang);
$("outBtn").addEventListener("click",function(){ doLogout(false); });
$("outBtn2").addEventListener("click",function(){ doLogout(false); });
function toggleLang(){
  LANG=en()?"ar":"en"; try{ localStorage.setItem(LK,LANG); }catch(e){}
  document.documentElement.lang=LANG; document.documentElement.dir=en()?"ltr":"rtl";
  paintLoginText();
  if(TOKEN && $("app").classList.contains("hide")===false && !LAYER) render();
  if(LAYER && LAYER==="message" && LAYERDATA){
    /* keep simple: close composer on language switch */
    closeLayer();
  }
  tickLive();
}
document.documentElement.lang=en()?"en":"ar";
document.documentElement.dir=en()?"ltr":"rtl";
paintLoginText();

/* boot */
try{ TOKEN=localStorage.getItem("o2admin")||""; }catch(e){}
if(TOKEN){
  showApp();
  api("/api/admin/overview",null,null).then(function(d){
    apply(d); render(); loadEvents(); startTimer();
    if(location.hash && META[location.hash.slice(1)]){ VIEW=location.hash.slice(1); render(); }
  }).catch(function(e){
    if(e&&e.status!==401){ showLogin(); toast(errText(e),true); }
  });
}
setInterval(function(){ if(TOKEN && !LAYER && !document.hidden) tickLive(); },15000);
})();
</script>
</body>
</html>
`;
