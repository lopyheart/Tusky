/**
 * Cloudflare Worker：Discord 服务器门槛 + 静态站点托管
 * ===========================================================================
 * 只做一件事：看看**当前浏览的用户**有没有加入指定服务器。
 *
 *   浏览器 ──► Worker ──┬─ 没有有效会话 ──► 302 /gate.html（index.html 不下发）
 *                       └─ 有有效会话   ──► 从 Static Assets 取文件返回
 *
 * 怎么判断「有没有加入」：
 *   用**用户自己的 OAuth 令牌**调 GET /users/@me/guilds，
 *   返回的就是「这个用户所在的服务器列表」，里面有没有 GUILD_ID 一目了然。
 *   —— 不需要 Bot，也不需要 Bot 在那个服务器里。
 *
 *   （可选）如果你还想要更严格的判定（例如能识别被封禁、或用户刚退群还没刷新），
 *   在环境变量里额外配 DISCORD_BOT_TOKEN，代码会自动改用 Bot 查成员接口。
 *   不配就是纯 OAuth 判断，对「只查浏览用户自己」这个需求已经足够。
 *
 * 环境变量（Settings → Variables and Secrets）
 *   必填：
 *     DISCORD_CLIENT_ID      1528155139431731341（公开）
 *     DISCORD_CLIENT_SECRET  应用密钥（Secret！只在服务端）
 *     SESSION_SECRET         随机 32 位以上字符串（Secret！）
 *   可选：
 *     GUILD_ID               默认 1379304008157499423
 *     DISCORD_BOT_TOKEN      （Secret）填了才启用 Bot 严格模式
 *     ALLOW_ORIGIN           默认 *
 *
 * 路由
 *   GET /auth/login             跳 Discord 授权页
 *   GET /auth/callback          换 token → 查个人服务器列表 → 签会话 Cookie
 *   GET /auth/logout            清 Cookie
 *   GET /api/config             { server:true, login:'/auth/login', guild:'...' }
 *   GET /api/me                 当前会话
 *   GET /api/verify?token=xxx   兼容纯静态 gate.html 的 PROXY 校验
 *   其它                         验会话 → 取文件
 */

const API = 'https://discord.com/api/v10';
const DEFAULT_GUILD = '1379304008157499423';
const SESSION_TTL = 7 * 24 * 60 * 60;          // 7 天（秒），想更严就改小
const COOKIE_SESSION = 'ios_session';
const COOKIE_GATE = 'ios_gate';                // 非 HttpOnly，只给前端守卫脚本看
const COOKIE_STATE = 'ios_oauth_state';

/* 不需要登录就能拿的路径（前缀匹配） */
const PUBLIC_PATHS = [
  '/gate.html',
  '/auth/',
  '/api/',
  '/assets/',
  '/icons/',
  '/manifest.webmanifest',
  '/sw.js',
  '/favicon.ico',
  '/robots.txt'
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.toLowerCase();

    try {
      /* ---------- 1. 认证与 API ---------- */
      if (path === '/auth/login') return authLogin(request, url, env);
      if (path === '/auth/callback') return authCallback(request, url, env);
      if (path === '/auth/logout') return authLogout(request, env);

      if (path === '/api/config') {
        return json({
          server: true,
          login: '/auth/login',
          logout: '/auth/logout',
          guild: env.GUILD_ID || DEFAULT_GUILD
        }, 200, { 'Cache-Control': 'no-store' });
      }

      if (path === '/api/me') {
        const s = await readSession(request, env);
        return json(s
          ? { ok: true, uid: s.uid, name: s.name, guild: s.guild, exp: s.exp }
          : { ok: false }, 200, { 'Cache-Control': 'no-store' });
      }

      /* 兼容纯静态部署时 gate.html 里的 PROXY 校验 */
      if (path === '/api/verify') return apiVerify(request, env);

      /* ---------- 2. 公开资源直接放行 ---------- */
      if (isPublic(path)) {
        const res = await env.ASSETS.fetch(request);
        return harden(res, path);
      }

      /* ---------- 3. 其余一律先验会话 ---------- */
      const session = await readSession(request, env);

      if (!session) {
        if (isDocumentRequest(request)) {
          return redirect('/gate.html?from=' + encodeURIComponent(url.pathname + url.search));
        }
        return json({ ok: false, error: 'UNAUTHENTICATED' }, 401, { 'Cache-Control': 'no-store' });
      }

      /* 已登录还去门槛页 → 直接送回主屏 */
      if (path === '/gate.html') return redirect('/');

      const target = path === '/' || path === '' ? new URL('/index.html', url) : url;
      const res = await env.ASSETS.fetch(new Request(target, request));
      return harden(res, path, true);
    } catch (err) {
      return new Response(
        'Worker error: ' + (err && err.message ? err.message : String(err)),
        { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }
  }
};

/* =========================== 路由实现 =========================== */

async function authLogin(request, url, env) {
  if (!env.DISCORD_CLIENT_ID) return errorPage('缺少 DISCORD_CLIENT_ID');

  /* state：随机数 + HMAC 签名，存短期 Cookie，回调时比对（防 CSRF） */
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const state = nonce + '.' + b64url(await hmac(env.SESSION_SECRET || '', nonce));

  const authorize = 'https://discord.com/oauth2/authorize?' + new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: 'code',
    scope: 'identify guilds',          /* guilds：读「我加入了哪些服务器」，非特权 */
    redirect_uri: callbackUrl(url),
    state,
    prompt: 'consent'
  }).toString();

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorize,
      'Set-Cookie': cookie(COOKIE_STATE, state, 600, { httpOnly: true }),
      'Cache-Control': 'no-store'
    }
  });
}

async function authCallback(request, url, env) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state') || '';
  const err = url.searchParams.get('error');

  if (err) return redirect('/gate.html?e=' + encodeURIComponent(err));
  if (!code) return redirect('/gate.html?e=no_code');

  /* 校验 state（防别人伪造回调） */
  const saved = getCookie(request, COOKIE_STATE) || '';
  const [nonce, sig] = state.split('.');
  if (!saved || saved !== state || !nonce || !sig) return redirect('/gate.html?e=bad_state');
  if (!await hmacVerify(env.SESSION_SECRET || '', nonce, b64urlDecode(sig))) {
    return redirect('/gate.html?e=bad_state');
  }

  if (!env.DISCORD_CLIENT_SECRET) return redirect('/gate.html?e=no_secret');

  /* 1) code → access_token（client_secret 只在服务端，浏览器永远拿不到） */
  let tok;
  try {
    const r = await fetch(API + '/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.DISCORD_CLIENT_ID,
        client_secret: env.DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: callbackUrl(url)
      })
    });
    tok = await r.json();
    if (!r.ok || !tok.access_token) {
      return redirect('/gate.html?e=' + encodeURIComponent(tok.error || 'token_failed'));
    }
  } catch (e) {
    return redirect('/gate.html?e=token_network');
  }

  const guildId = env.GUILD_ID || DEFAULT_GUILD;

  /* 2) 用户身份 */
  let me;
  try {
    const r = await fetch(API + '/users/@me', {
      headers: { Authorization: 'Bearer ' + tok.access_token }
    });
    if (!r.ok) return redirect('/gate.html?e=me_failed');
    me = await r.json();
  } catch (e) {
    return redirect('/gate.html?e=me_network');
  }

  /* 3) 判断是否在该服务器 */
  const m = await isMember(env, guildId, tok.access_token, me.id);
  if (!m.ok){
    if (m.reason === 'GUILDS_FAILED') return redirect('/gate.html?e=guilds_failed');
    return redirect('/gate.html?e=not_in_guild');
  }

  /* 4) 签会话 */
  const payload = {
    uid: me.id,
    name: me.username,
    guild: guildId,
    via: m.via,                       /* 'user' | 'bot'，方便排查 */
    iat: Date.now(),
    exp: Date.now() + SESSION_TTL * 1000
  };
  const session = await signSession(payload, env.SESSION_SECRET || '');

  const headers = new Headers({ Location: '/', 'Cache-Control': 'no-store' });
  headers.append('Set-Cookie', cookie(COOKIE_SESSION, session, SESSION_TTL, { httpOnly: true }));
  headers.append('Set-Cookie', cookie(COOKIE_GATE, '1', SESSION_TTL, { httpOnly: false }));
  headers.append('Set-Cookie', cookie(COOKIE_STATE, '', 0, { httpOnly: true }));
  return new Response(null, { status: 302, headers });
}

async function authLogout(request, env) {
  const headers = new Headers({ Location: '/gate.html', 'Cache-Control': 'no-store' });
  headers.append('Set-Cookie', cookie(COOKIE_SESSION, '', 0, { httpOnly: true }));
  headers.append('Set-Cookie', cookie(COOKIE_GATE, '', 0, { httpOnly: false }));
  return new Response(null, { status: 302, headers });
}

/* 兼容纯静态 gate.html 的 PROXY：GET /api/verify?token=xxx */
async function apiVerify(request, env) {
  const cors = {
    'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  };
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (request.method !== 'GET') return json({ ok: false, error: 'METHOD' }, 405, cors);

  const token = new URL(request.url).searchParams.get('token');
  if (!token) return json({ ok: false, error: 'NO_TOKEN' }, 400, cors);

  let me;
  try {
    const r = await fetch(API + '/users/@me', { headers: { Authorization: 'Bearer ' + token } });
    if (r.status === 401) return json({ ok: false, error: 'TOKEN_EXPIRED' }, 200, cors);
    if (!r.ok) return json({ ok: false, error: 'ME_' + r.status }, 200, cors);
    me = await r.json();
  } catch (e) {
    return json({ ok: false, error: 'NETWORK' }, 200, cors);
  }

  const guildId = env.GUILD_ID || DEFAULT_GUILD;
  const m = await isMember(env, guildId, token, me.id);
  if (!m.ok){
    return json({ ok: false, error: m.reason, uid: me.id, name: me.username }, 200, cors);
  }
  return json({
    ok: true,
    uid: me.id,
    name: me.username,
    global_name: me.global_name || me.username,
    server: guildId,
    via: m.via
  }, 200, cors);
}

/* =========================== 成员判断 ===========================
   默认（无 Bot）：用用户令牌读「我加入了哪些服务器」，看有没有 GUILD_ID。
   配了 Bot（可选）：改用 /guilds/{id}/members/{uid}，判定更严格。
   ============================================================== */

async function isMember(env, guildId, userToken, userId) {
  /* --- 严格模式：只有配了 Bot Token 才走 --- */
  if (env.DISCORD_BOT_TOKEN) {
    try {
      const r = await fetch(`${API}/guilds/${guildId}/members/${userId}`, {
        headers: {
          Authorization: 'Bot ' + env.DISCORD_BOT_TOKEN,
          'User-Agent': 'DiscordBot (https://example.com, 1.0)'
        }
      });
      if (r.ok) return { ok: true, via: 'bot' };
      if (r.status === 404) return { ok: false, reason: 'NOT_IN_GUILD' };
      /* 403/401：Bot 没进服务器或没开 Intent —— 不因此拒绝用户，
         自动退回用户令牌判断，避免「配置没弄好就把所有人挡在门外」 */
    } catch (e) { /* 落到下面 */ }
  }

  /* --- 默认：读用户自己的服务器列表 --- */
  try {
    const r = await fetch(API + '/users/@me/guilds', {
      headers: { Authorization: 'Bearer ' + userToken }
    });
    if (r.status === 401) return { ok: false, reason: 'TOKEN_EXPIRED' };
    if (!r.ok) return { ok: false, reason: 'GUILDS_FAILED' };
    const list = await r.json();
    if (!Array.isArray(list)) return { ok: false, reason: 'GUILDS_FAILED' };
    for (let i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(guildId)) return { ok: true, via: 'user' };
    }
    return { ok: false, reason: 'NOT_IN_GUILD' };
  } catch (e) {
    return { ok: false, reason: 'GUILDS_NETWORK' };
  }
}

function callbackUrl(url) {
  return url.origin + '/auth/callback';
}

/* =========================== 会话签名 =========================== */

const te = new TextEncoder();
const td = new TextDecoder();

function b64url(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret, usage) {
  return crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usage);
}

async function hmac(secret, data) {
  const key = await hmacKey(secret, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, te.encode(data)));
}

async function hmacVerify(secret, data, sigBytes) {
  try {
    const key = await hmacKey(secret, ['verify']);
    return await crypto.subtle.verify('HMAC', key, sigBytes, te.encode(data));
  } catch (e) {
    return false;
  }
}

async function signSession(payload, secret) {
  const body = b64url(te.encode(JSON.stringify(payload)));
  return body + '.' + b64url(await hmac(secret, body));
}

async function readSession(request, env) {
  const secret = env.SESSION_SECRET || '';
  if (!secret) return null;                       /* 没配密钥 → 一律当未登录 */
  const raw = getCookie(request, COOKIE_SESSION);
  if (!raw) return null;
  const i = raw.lastIndexOf('.');
  if (i <= 0) return null;
  const body = raw.slice(0, i), sig = raw.slice(i + 1);
  if (!await hmacVerify(secret, body, b64urlDecode(sig))) return null;
  let p;
  try { p = JSON.parse(td.decode(b64urlDecode(body))); } catch (e) { return null; }
  if (!p || !p.exp || p.exp < Date.now()) return null;
  if (String(p.guild) !== String(env.GUILD_ID || DEFAULT_GUILD)) return null;
  return p;
}

/* =========================== 小工具 =========================== */

function cookie(name, value, maxAge, opts) {
  const o = opts || {};
  let s = name + '=' + value + '; Path=/; Max-Age=' + maxAge + '; SameSite=Lax';
  if (o.httpOnly) s += '; HttpOnly';
  s += '; Secure';
  return s;
}

function getCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  const parts = raw.split(';');
  for (let i = 0; i < parts.length; i++) {
    const kv = parts[i].trim();
    const eq = kv.indexOf('=');
    if (eq > 0 && kv.slice(0, eq) === name) return decodeURIComponent(kv.slice(eq + 1));
  }
  return '';
}

function isPublic(path) {
  for (let i = 0; i < PUBLIC_PATHS.length; i++) {
    if (path === PUBLIC_PATHS[i] || path.indexOf(PUBLIC_PATHS[i]) === 0) return true;
  }
  return false;
}

function isDocumentRequest(request) {
  const dest = request.headers.get('Sec-Fetch-Dest');
  if (dest) return dest === 'document' || dest === 'iframe';
  const accept = request.headers.get('Accept') || '';
  return accept.indexOf('text/html') >= 0;
}

function redirect(to) {
  return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } });
}

function json(obj, status, extra) {
  const h = new Headers(extra || {});
  h.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(obj), { status, headers: h });
}

function harden(res, path, noStore) {
  const h = new Headers(res.headers);
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('X-Frame-Options', 'SAMEORIGIN');
  if (noStore || path.endsWith('.html') || path === '/') h.set('Cache-Control', 'no-store');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

function errorPage(msg) {
  return new Response(
    '<!doctype html><meta charset="utf-8"><title>配置错误</title>' +
    '<body style="font:15px/1.7 -apple-system,system-ui,sans-serif;padding:40px;color:#eee;background:#111">' +
    '<h1 style="font-size:18px">Worker 配置不完整</h1><p>' + msg + '</p>' +
    '<p style="color:#999">请在 Cloudflare 面板 → Settings → Variables and Secrets 里补齐环境变量。</p></body>',
    { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}
