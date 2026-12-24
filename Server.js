// server.js - Yaaya Auth Server (Render.com)
// Zero external deps; uses Upstash Redis REST if configured, else in-memory Map.

const http = require('http');
const crypto = require('crypto');
const url = require('url');

const PORT = process.env.PORT || 3000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'YayaKey@2027#Secure';
const SIGN_SECRET = process.env.SIGN_SECRET || 'YAAYA_OWNERS_834987';

const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';

// Fallback in-memory store
const mem = new Map();

function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

function hwidHash(serial) {
  return crypto.createHash('sha256').update(serial).digest('hex').slice(0, 32);
}

function fmtDate(unix) {
  const d = new Date(unix * 1000);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
         `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

// ---------- Storage abstraction ----------
async function kvGet(key) {
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
    });
    const j = await res.json();
    return j.result ? JSON.parse(j.result) : null;
  }
  return mem.get(key) || null;
}

async function kvSet(key, value) {
  const str = JSON.stringify(value);
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    await fetch(`${UPSTASH_URL}/set/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
      body: str,
    });
    return;
  }
  mem.set(key, value);
}

async function kvDel(key) {
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    await fetch(`${UPSTASH_URL}/del/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
    });
    return;
  }
  mem.delete(key);
}

async function kvListKeys() {
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    const res = await fetch(`${UPSTASH_URL}/keys/key:*`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
    });
    const j = await res.json();
    return (j.result || []).map(k => k.replace(/^key:/, ''));
  }
  return Array.from(mem.keys()).map(k => k.replace(/^key:/, ''));
}

// ---------- Helpers ----------
function parseBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', chunk => (data += chunk));
    req.on('end', () => {
      let obj = {};
      try {
        obj = JSON.parse(data);
      } catch (_) {
        const params = new URLSearchParams(data);
        params.forEach((v, k) => (obj[k] = v));
      }
      resolve(obj);
    });
  });
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

function sendHtml(res, code, html) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

// ---------- /connect (Lua endpoint) ----------
async function handleConnect(req, res, query) {
  const body = await parseBody(req);
  const game = String(body.game || query.game || 'PUBG').trim();
  const key = String(body.user_key || body.key || query.user_key || query.key || '').trim().toUpperCase();
  const serial = String(body.serial || query.serial || '').trim();

  if (!key || !serial || !game) {
    return sendJson(res, 200, { status: false, reason: 'bad parameter' });
  }

  const rec = await kvGet('key:' + key);
  if (!rec) return sendJson(res, 200, { status: false, reason: 'invalid' });
  if (rec.banned) return sendJson(res, 200, { status: false, reason: 'key block reason no feedback' });

  const now = Math.floor(Date.now() / 1000);
  if (rec.expire_at && now > rec.expire_at) {
    return sendJson(res, 200, { status: false, reason: 'expired key' });
  }

  const h = hwidHash(serial);
  if (!rec.hwid) {
    rec.hwid = h;
    rec.last_seen = now;
    await kvSet('key:' + key, rec);
  } else if (rec.hwid !== h) {
    return sendJson(res, 200, { status: false, reason: 'max devices' });
  } else {
    rec.last_seen = now;
    await kvSet('key:' + key, rec);
  }

  const expire_at = rec.expire_at || 0;
  const expired_date = expire_at > 0 ? fmtDate(expire_at) : '2099-12-31 23:59:59';
  const token = md5(`${game}-${key}-${serial}-${SIGN_SECRET}`);

  return sendJson(res, 200, {
    status: true,
    data: { token, rng: now, expired_date },
  });
}

// ---------- /admin ----------
async function handleAdmin(req, res, query) {
  const body = req.method === 'POST' ? await parseBody(req) : {};
  const pass = body.pass || query.pass || '';
  const action = body.action || query.action || '';
  const keyParam = String(body.key || query.key || '').trim().toUpperCase();

  if (pass !== ADMIN_PASS) {
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Yaaya Admin</title>
    <style>body{background:#111;color:#eee;font-family:sans-serif;padding:30px}
    input,button{padding:10px;border-radius:6px;border:0;margin:5px;background:#333;color:#fff}
    button{background:#4caf50;cursor:pointer}</style></head><body>
    <h1>★ YAAYA ADMIN LOGIN ★</h1>
    <form method="get" action="/admin">
      <input type="password" name="pass" placeholder="Admin password" required>
      <button>Login</button>
    </form></body></html>`;
    return sendHtml(res, 200, html);
  }

  let msg = '';
  if (action === 'add') {
    const days = Math.max(1, parseInt(body.days || query.days || '30', 10));
    const parts = [];
    for (let i = 0; i < 4; i++) parts.push(crypto.randomBytes(2).toString('hex').toUpperCase());
    const newKey = parts.join('-');
    const now = Math.floor(Date.now() / 1000);
    const rec = { hwid: '', expire_at: now + days * 86400, created_at: now, last_seen: 0, banned: false };
    await kvSet('key:' + newKey, rec);
    msg = `Key created: <b>${newKey}</b> (${days} days)`;
  } else if (action === 'ban' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    if (rec) { rec.banned = true; await kvSet('key:' + keyParam, rec); msg = `Banned: ${keyParam}`; }
  } else if (action === 'unban' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    if (rec) { rec.banned = false; await kvSet('key:' + keyParam, rec); msg = `Unbanned: ${keyParam}`; }
  } else if (action === 'resethwid' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    if (rec) { rec.hwid = ''; await kvSet('key:' + keyParam, rec); msg = `HWID reset: ${keyParam}`; }
  } else if (action === 'delete' && keyParam) {
    await kvDel('key:' + keyParam);
    msg = `Deleted: ${keyParam}`;
  }

  const keys = await kvListKeys();
  const rows = [];
  for (const k of keys) {
    const r = await kvGet('key:' + k);
    if (!r) continue;
    const exp = r.expire_at ? fmtDate(r.expire_at) : 'never';
    const st = r.banned ? '<span style="color:#f55">BANNED</span>'
      : (r.expire_at && Date.now() / 1000 > r.expire_at ? '<span style="color:#f55">EXPIRED</span>'
      : '<span style="color:#4caf50">ACTIVE</span>');
    rows.push(`<tr><td><b>${k}</b></td><td>${r.hwid ? r.hwid.slice(0, 10) + '…' : 'unbound'}</td>
      <td>${exp}</td><td>${st}</td></tr>`);
  }

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Yaaya Admin</title>
  <style>body{background:#111;color:#eee;font-family:sans-serif;padding:20px}
  input,button{padding:8px;border-radius:6px;border:0;margin:4px;background:#333;color:#fff}
  button{background:#4caf50;cursor:pointer}button.red{background:#f55}button.orange{background:#ff9800}
  table{width:100%;border-collapse:collapse;margin-top:20px;font-size:13px}
  th,td{padding:8px;border-bottom:1px solid #333;text-align:left}th{background:#222}
  .box{background:#222;padding:15px;border-radius:8px;margin-bottom:15px}
  .msg{background:#2a4a2a;padding:10px;border-radius:6px;margin-bottom:15px}</style></head><body>
  <h1>★ YAAYA RENDER ADMIN ★</h1>
  ${msg ? `<div class="msg">${msg}</div>` : ''}
  <div class="box"><h3>Create Key</h3>
    <form method="get" action="/admin">
      <input type="hidden" name="pass" value="${pass}">
      <input type="hidden" name="action" value="add">
      <input type="number" name="days" value="30" min="1" style="width:90px"> days
      <button>Create</button>
    </form></div>
  <div class="box"><h3>Manage Key</h3>
    <form method="get" action="/admin">
      <input type="hidden" name="pass" value="${pass}">
      <input type="text" name="key" placeholder="KEY-XXXX-XXXX-XXXX" style="width:220px">
      <button name="action" value="ban" class="red">Ban</button>
      <button name="action" value="unban">Unban</button>
      <button name="action" value="resethwid" class="orange">Reset HWID</button>
      <button name="action" value="delete" class="red">Delete</button>
    </form></div>
  <h3>Keys (${rows.length})</h3>
  <table><tr><th>Key</th><th>HWID</th><th>Expires</th><th>Status</th></tr>${rows.join('')}</table>
  </body></html>`;
  return sendHtml(res, 200, html);
}

// ---------- HTTP Server ----------
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const path = parsed.pathname;
  const query = parsed.query || {};

  try {
    if (path === '/connect' || path === '/api/verify.php') {
      return await handleConnect(req, res, query);
    }
    if (path === '/admin') {
      return await handleAdmin(req, res, query);
    }
    if (path === '/') {
      return sendJson(res, 200, { ok: true, service: 'Yaaya Auth', endpoints: ['/connect', '/admin'] });
    }
    return sendJson(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String(e) });
  }
});

server.listen(PORT, () => console.log(`Yaaya auth server listening on ${PORT}`));
