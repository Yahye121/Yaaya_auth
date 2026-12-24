// server.js - Yaaya Auth Server (Render + Upstash Redis + Blue/White UI)
const http = require('http');
const crypto = require('crypto');
const url = require('url');

const PORT = process.env.PORT || 3000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'Yaaya2025!';
const SIGN_SECRET = process.env.SIGN_SECRET || 'YAAYA_OWNERS_834987';

const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';

const mem = new Map();

function md5(str) { return crypto.createHash('md5').update(str).digest('hex'); }
function hwidHash(serial) { return crypto.createHash('sha256').update(serial).digest('hex').slice(0, 32); }
function fmtDate(unix) {
  const d = new Date(unix * 1000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

async function upstash(path, method = 'GET', body = null) {
  const res = await fetch(`${UPSTASH_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${UPSTASH_TOKEN}`,
      ...(body !== null ? { 'Content-Type': 'text/plain' } : {}),
    },
    body: body !== null ? body : undefined,
  });
  return res.json();
}

async function kvGet(key) {
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    const j = await upstash(`/get/${encodeURIComponent(key)}`);
    if (j.result === null || j.result === undefined) return null;
    try { return JSON.parse(j.result); } catch { return null; }
  }
  return mem.get(key) || null;
}
async function kvSet(key, value) {
  const str = JSON.stringify(value);
  if (UPSTASH_URL && UPSTASH_TOKEN) { await upstash(`/set/${encodeURIComponent(key)}`, 'POST', str); return; }
  mem.set(key, value);
}
async function kvDel(key) {
  if (UPSTASH_URL && UPSTASH_TOKEN) { await upstash(`/del/${encodeURIComponent(key)}`, 'POST'); return; }
  mem.delete(key);
}
async function kvListKeys() {
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    const j = await upstash(`/keys/${encodeURIComponent('key:*')}`);
    return (j.result || []).map(k => k.replace(/^key:/, ''));
  }
  return Array.from(mem.keys()).map(k => k.replace(/^key:/, ''));
}

function parseBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', c => (data += c));
    req.on('end', () => {
      let obj = {};
      try { obj = JSON.parse(data); }
      catch {
        const p = new URLSearchParams(data);
        p.forEach((v, k) => (obj[k] = v));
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

// ================= /connect =================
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

  if (!Array.isArray(rec.hwids)) {
    rec.hwids = rec.hwid ? [rec.hwid] : [];
  }
  const maxDevices = Math.max(1, parseInt(rec.max_devices || 1, 10));
  const h = hwidHash(serial);

  if (!rec.hwids.includes(h)) {
    if (rec.hwids.length >= maxDevices) {
      return sendJson(res, 200, { status: false, reason: 'max devices' });
    }
    rec.hwids.push(h);
  }
  rec.last_seen = now;
  await kvSet('key:' + key, rec);

  const expire_at = rec.expire_at || 0;
  const expired_date = expire_at > 0 ? fmtDate(expire_at) : '2099-12-31 23:59:59';
  const token = md5(`${game}-${key}-${serial}-${SIGN_SECRET}`);

  return sendJson(res, 200, {
    status: true,
    data: { token, rng: now, expired_date },
  });
}

// ================= /admin UI (Blue & White) =================
const BASE_CSS = `
:root{--bg:#070b12;--card:#0e1622;--border:#1e2d42;--blue:#3b9eff;--blue2:#60b6ff;--muted:#7b8ea3;--white:#eef5fc;--red:#ff5c5c;}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(circle at top,#0e1a2b 0%,#06090f 60%);color:var(--white);font-family:system-ui,-apple-system,sans-serif;padding:18px}
.card{max-width:520px;margin:0 auto;background:linear-gradient(180deg,#101b2a,#0b121c);border:1px solid var(--border);border-radius:18px;padding:24px;box-shadow:0 0 40px rgba(59,158,255,.08)}
.card.wide{max-width:900px}
h1{margin:0 0 6px;font-size:22px;color:var(--white)}
.sub{color:var(--muted);font-size:13px;margin-bottom:20px}
label{display:block;font-size:11px;letter-spacing:1.5px;color:var(--muted);margin:16px 0 8px;text-transform:uppercase}
input,select{width:100%;padding:14px;background:#0a121d;border:1px solid var(--border);border-radius:10px;color:var(--white);font-size:15px;outline:none}
input:focus,select:focus{border-color:var(--blue);box-shadow:0 0 0 2px rgba(59,158,255,.18)}
.btn{width:100%;padding:14px;margin-top:22px;background:linear-gradient(90deg,#2563eb,#3b9eff);color:#ffffff;font-weight:700;border:0;border-radius:10px;font-size:15px;cursor:pointer;letter-spacing:.5px}
.btn:hover{filter:brightness(1.08)}
.preview{margin-top:22px;padding:16px;border:1px dashed #24476e;border-radius:12px;background:rgba(59,158,255,.06)}
.preview .fmt{color:var(--blue2);font-weight:700;font-size:18px;letter-spacing:1px;margin:6px 0}
.preview small{color:var(--muted)}
.msg{padding:12px;border-radius:10px;background:rgba(59,158,255,.12);border:1px solid #24476e;margin-bottom:16px;color:#bfe0ff;font-size:14px}
.msg.err{background:rgba(255,92,92,.12);border-color:#5a2e2e;color:#ffb3b3}
table{width:100%;border-collapse:collapse;margin-top:18px;font-size:13px}
th,td{padding:10px;border-bottom:1px solid #162232;text-align:left}
th{color:var(--muted);font-size:11px;letter-spacing:1px;text-transform:uppercase}
.badge{padding:3px 8px;border-radius:6px;font-size:11px;font-weight:700}
.badge.ok{background:rgba(59,158,255,.18);color:#7cc4ff}
.badge.bad{background:rgba(255,92,92,.15);color:var(--red)}
.badge.warn{background:rgba(255,180,50,.15);color:#ffb432}
.actions button{padding:6px 10px;border-radius:6px;border:0;font-size:12px;cursor:pointer;margin:2px;background:#16263a;color:#dbe9f7}
.actions button.red{background:#3a1d1d;color:#ff8a8a}
.actions button.orange{background:#3a2c14;color:#ffbf66}
.icon{width:42px;height:42px;border-radius:12px;background:rgba(59,158,255,.12);border:1px solid #24476e;display:flex;align-items:center;justify-content:center;color:var(--blue2);font-size:20px;margin-bottom:14px}
`;

async function handleAdmin(req, res, query) {
  const body = req.method === 'POST' ? await parseBody(req) : {};
  const pass = body.pass || query.pass || '';
  const action = body.action || query.action || '';
  const keyParam = String(body.key || query.key || '').trim().toUpperCase();

  if (pass !== ADMIN_PASS) {
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>YAAYA Admin</title><style>${BASE_CSS}</style></head>
    <body><div class="card">
      <div class="icon">✦</div>
      <h1>YAAYA License Control</h1>
      <div class="sub">Fields marked below are saved to your database.</div>
      <form method="get" action="/admin">
        <label>Admin Password</label>
        <input type="password" name="pass" placeholder="Enter admin password" required>
        <button class="btn">LOGIN</button>
      </form>
    </div></body></html>`;
    return sendHtml(res, 200, html);
  }

  let msg = '';
  let msgErr = false;
  const now = Math.floor(Date.now() / 1000);

  if (action === 'add') {
    const game = String(body.game || query.game || 'PUBG').trim() || 'PUBG';
    const maxDevices = Math.max(1, parseInt(body.max_devices || query.max_devices || '1', 10));
    const days = Math.max(1, parseInt(body.days || query.days || '10', 10));
    const note = String(body.note || query.note || '').trim().slice(0, 120);
    const prefix = String(body.prefix || query.prefix || 'YAAYA').trim().toUpperCase();

    let newKey = String(body.key_value || query.key_value || '').trim().toUpperCase();
    if (!newKey) {
      const parts = [];
      for (let i = 0; i < 4; i++) parts.push(crypto.randomBytes(2).toString('hex').toUpperCase());
      newKey = prefix + '-' + parts.join('-');
    }

    const exists = await kvGet('key:' + newKey);
    if (exists) {
      msg = `Key already exists: ${newKey}`;
      msgErr = true;
    } else {
      const rec = {
        game,
        hwids: [],
        hwid: '',
        max_devices: maxDevices,
        expire_at: now + days * 86400,
        created_at: now,
        last_seen: 0,
        banned: false,
        note
      };
      await kvSet('key:' + newKey, rec);
      msg = `Key created: ${newKey} (${days} days, max ${maxDevices} devices)`;
    }
  } else if (action === 'ban' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    if (rec) { rec.banned = true; await kvSet('key:' + keyParam, rec); msg = `Banned: ${keyParam}`; }
  } else if (action === 'unban' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    if (rec) { rec.banned = false; await kvSet('key:' + keyParam, rec); msg = `Unbanned: ${keyParam}`; }
  } else if (action === 'resethwid' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    if (rec) { rec.hwids = []; rec.hwid = ''; await kvSet('key:' + keyParam, rec); msg = `HWID reset: ${keyParam}`; }
  } else if (action === 'delete' && keyParam) {
    await kvDel('key:' + keyParam);
    msg = `Deleted: ${keyParam}`;
  } else if (action === 'updatedays' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    const d = Math.max(1, parseInt(body.days || query.days || '10', 10));
    if (rec) { rec.expire_at = now + d * 86400; await kvSet('key:' + keyParam, rec); msg = `Days set to ${d} for ${keyParam}`; }
  } else if (action === 'setdevices' && keyParam) {
    const rec = await kvGet('key:' + keyParam);
    const md = Math.max(1, parseInt(body.max_devices || query.max_devices || '1', 10));
    if (rec) { rec.max_devices = md; await kvSet('key:' + keyParam, rec); msg = `Max devices set to ${md} for ${keyParam}`; }
  }

  const keys = await kvListKeys();
  const rows = [];
  for (const k of keys) {
    const r = await kvGet('key:' + k);
    if (!r) continue;
    const hwids = Array.isArray(r.hwids) ? r.hwids : (r.hwid ? [r.hwid] : []);
    const maxD = Math.max(1, parseInt(r.max_devices || 1, 10));
    const exp = r.expire_at ? fmtDate(r.expire_at) : 'never';
    const expired = r.expire_at && now > r.expire_at;
    const st = r.banned ? '<span class="badge bad">BANNED</span>'
      : (expired ? '<span class="badge bad">EXPIRED</span>'
      : '<span class="badge ok">ACTIVE</span>');
    const devBadge = `<span class="badge ${hwids.length >= maxD ? 'warn' : 'ok'}">${hwids.length}/${maxD}</span>`;
    rows.push(`<tr>
      <td><b>${k}</b>${r.note ? `<br><small style="color:#7b8ea3">${r.note}</small>` : ''}</td>
      <td>${r.game || 'PUBG'}</td>
      <td>${devBadge}</td>
      <td>${exp}</td>
      <td>${st}</td>
      <td class="actions">
        <form method="get" action="/admin" style="display:inline">
          <input type="hidden" name="pass" value="${pass}">
          <input type="hidden" name="key" value="${k}">
          <button name="action" value="ban" class="red">Ban</button>
          <button name="action" value="unban">Unban</button>
          <button name="action" value="resethwid" class="orange">Reset HWID</button>
          <button name="action" value="delete" class="red">Del</button>
        </form>
      </td>
    </tr>`);
  }

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>YAAYA Admin</title><style>${BASE_CSS}</style></head>
  <body>
    <div class="card">
      <div class="icon">✦</div>
      <h1>License configuration</h1>
      <div class="sub">Fields marked below are saved to your local database.</div>
      ${msg ? `<div class="msg ${msgErr ? 'err' : ''}">${msg}</div>` : ''}

      <form method="get" action="/admin">
        <input type="hidden" name="pass" value="${pass}">
        <input type="hidden" name="action" value="add">

        <label>Game / Product</label>
        <select name="game">
          <option value="PUBG">PUBG Mobile</option>
        </select>

        <label>Max Devices</label>
        <input type="number" name="max_devices" value="10" min="1" max="999">

        <label>Validity Duration (Days)</label>
        <input type="number" name="days" value="10" min="1" max="3650" placeholder="e.g. 10, 30, 365">

        <label>Key Prefix <small style="color:#3c4f58">OPTIONAL</small></label>
        <input type="text" name="prefix" value="YAAYA" placeholder="e.g. YAAYA, LOZANO, VIP" style="text-transform:uppercase">

        <label>Custom Key Value <small style="color:#3c4f58">OPTIONAL</small></label>
        <input type="text" name="key_value" placeholder="Leave blank to auto-generate with prefix" style="text-transform:uppercase">

        <label>Internal Note</label>
        <input type="text" name="note" placeholder="Optional note for this license">

        <div class="preview">
          <small>PREVIEW / KEY FORMAT</small>
          <div class="fmt">PREFIX-XXXX-XXXX-XXXX</div>
          <small>A unique key is generated automatically using your prefix if the key field is blank.</small>
        </div>

        <button class="btn">GENERATE LICENSE KEY</button>
      </form>
    </div>

    <div class="card wide" style="margin-top:20px">
      <h1>Active Keys (${rows.length})</h1>
      <table>
        <tr><th>Key</th><th>Game</th><th>Devices</th><th>Expires</th><th>Status</th><th>Actions</th></tr>
        ${rows.join('')}
      </table>
    </div>
  </body></html>`;
  return sendHtml(res, 200, html);
}

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const path = parsed.pathname;
  const query = parsed.query || {};
  try {
    if (path === '/connect' || path === '/api/verify.php') return await handleConnect(req, res, query);
    if (path === '/admin') return await handleAdmin(req, res, query);
    if (path === '/') return sendJson(res, 200, { ok: true, service: 'Yaaya Auth', upstash: !!(UPSTASH_URL && UPSTASH_TOKEN), endpoints: ['/connect', '/admin'] });
    return sendJson(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String(e) });
  }
});

server.listen(PORT, () => console.log(`Yaaya auth server listening on ${PORT}`));
