# Cloudflare Worker：Discord 服务器门槛

先回答两个问题：

> **「为啥 Bot 要加入这个服务器？」**
> 上一版用 Bot 查 `/guilds/{id}/members/{uid}`，那个接口是 Bot 视角，Bot 不在服务器里就查不到。
> 但你需要的只是「**看这个浏览的用户自己加入了哪些服务器**」—— 用**他本人的 OAuth 令牌**
> 调 `GET /users/@me/guilds` 就够了，**不用 Bot，也不用 Bot 进服务器**。
> 现在的代码默认就走这条路；Bot 只在你自己额外配了 `DISCORD_BOT_TOKEN` 时才启用（可选）。
>
> **「worker.js 放哪？」**
> 它不是网站的一部分，**不要放进 public 里**（放进去会被人直接下载）。
> 它和 `wrangler.toml` 一起放在**项目根目录**，`public/` 才是网站：

```
my-site/
├── wrangler.toml      ← 配置
├── worker.js          ← 门槛逻辑（放根目录）
└── public/            ← 整个 site 的内容都放进来
    ├── gate.html
    ├── index.html
    ├── apps/
    ├── assets/
    ├── icons/
    ├── manifest.webmanifest
    └── sw.js
```

---

## 一、它是怎么判断的

```
用户点「登录」→ /auth/login → Discord 授权页（scope: identify + guilds）
     ↓ 同意
/auth/callback → code 换 access_token（client_secret 只在服务端）
     ↓
GET /users/@me/guilds  ← 关键就是这一句，返回「我加入了哪些服务器」
     ↓
列表里有 1379304008157499423 吗？
    有 → 签 HttpOnly 会话 Cookie，302 回主屏
    没有 → 302 /gate.html?e=not_in_guild，提示去加入
```

之后每个请求：

```
浏览器 ──► Worker ──┬─ Cookie 验签失败/过期 ──► 302 /gate.html（页面字节不下发）
                    └─ 有效 ──► env.ASSETS.fetch() 返回文件
```

`guilds` 这个 scope **不是特权 scope**，只是授权页上多一行「查看你加入的服务器」，任何应用都能申请，不需要审核。

---

## 二、部署（4 步）

### 1. 整理目录
解压后的站点内容全放进 `public/`：

```bash
mkdir -p my-site/public
# 把 index.html gate.html apps/ assets/ icons/ manifest.webmanifest sw.js gate.html README.txt
# 全部拷进 my-site/public/
# 把 server/worker.js、server/wrangler.toml 拷到 my-site/ 根目录
```

### 2. 装 wrangler 并登录

```bash
npm i -g wrangler
wrangler login
```

### 3. 配环境变量

必填三个：

| 变量 | 类型 | 值 |
|---|---|---|
| `DISCORD_CLIENT_ID` | Text | `1528155139431731341` |
| `DISCORD_CLIENT_SECRET` | **Secret** | Developer Portal → OAuth2 → Client Secret |
| `SESSION_SECRET` | **Secret** | 随机 32+ 位，例如 `openssl rand -hex 32` |

可选：

| 变量 | 说明 |
|---|---|
| `GUILD_ID` | 默认 `1379304008157499423`，不用填 |
| `DISCORD_BOT_TOKEN` | **填了才启用 Bot 严格模式**；不填就纯靠用户令牌判断，完全够用 |
| `ALLOW_ORIGIN` | 只有 `/api/verify` 用，默认 `*` |

```bash
wrangler secret put DISCORD_CLIENT_SECRET
wrangler secret put SESSION_SECRET
# 想启用 Bot 严格模式再加：wrangler secret put DISCORD_BOT_TOKEN

wrangler deploy
```

### 4. Discord 后台加 Redirect URI

Developer Portal → 你的应用 → **OAuth2 → Redirects → Add Redirect**：

```
https://你的域名/auth/callback
```

⚠️ 是 `/auth/callback`，不是 `/gate.html`。协议、域名、路径、末尾斜杠都要一字不差。
本地测试再额外加一条 `http://localhost:8787/auth/callback`。

**（Bot 严格模式才需要）** 把 Bot 拉进服务器 + 打开 Bot 页的 Server Members Intent。
不用 Bot 模式的话，这两步都不用做。

---

## 三、验证真的锁上了

无痕窗口：

```
https://你的域名/               → 302 到 /gate.html
https://你的域名/index.html      → 302 到 /gate.html
https://你的域名/apps/calc.html  → 302 到 /gate.html
https://你的域名/assets/app.css  → 200（公开资源，不含隐私）
```

命令行：

```bash
curl -I https://你的域名/index.html
# 期望：HTTP/2 302   location: /gate.html?from=%2Findex.html
```

如果不是 302，九成是 `run_worker_first = true` 没生效，或者 `isPublic()` 白名单把路径放过去了。

---

## 四、安全性

| 攻击 | 结果 |
|---|---|
| 开 DevTools 塞 localStorage | ❌ 无效，页面根本不下发 |
| 改 Cookie 里的 uid | ❌ 无效，HMAC 验签失败 |
| 伪造 OAuth 回调 | ❌ 无效，state 有签名校验 |
| 抄别人的 Cookie | ⚠️ 有效期内可用。想更严就把 `SESSION_TTL` 调小，或自行绑 UA |
| 暴力请求 | ⚠️ 代码里没做限流，需要就在 Cloudflare 加 Rate Limiting 规则 |

`SESSION_TTL` 现在是 7 天，在 `worker.js` 顶部：
`const SESSION_TTL = 7 * 24 * 60 * 60;` —— 要 12 小时就改成 `12 * 60 * 60`。

---

## 五、排错对照表

| 地址栏出现 | 原因 | 怎么办 |
|---|---|---|
| `?e=bad_state` | state Cookie 过期或对不上（授权页停留太久 / 多标签同时登录） | 重来一次 |
| `?e=no_secret` | 没配 `DISCORD_CLIENT_SECRET` | 补 Secret |
| `?e=token_failed` | Discord 拒绝发令牌，多半是 redirect_uri 不一致 | 核对 Redirects |
| `?e=not_in_guild` | 用户确实不在服务器里 | 让人去加入，再点「重新登录」 |
| `?e=guilds_failed` | `/users/@me/guilds` 失败，通常是没授 `guilds` scope | 确认授权页给了权限 |
| 一直跳回 gate.html | 没配 `SESSION_SECRET`，会话永远验不过 | 补 Secret 后重新登录 |

---

## 六、如果你不想用 Worker

`gate.html` 在纯静态托管下也能跑（前端隐式授权 + 可选 PROXY），
区别只是：**那是前端拦截，懂 DevTools 的人能绕过去**。
建议至少把 `/api/verify` 部署上去当 PROXY，让判定在服务端做：

```js
// gate.html 顶部
var PROXY = 'https://你的worker域名/api/verify';
```

Worker 地址填好后，浏览器就不再直接调 Discord API，也不会有 CORS 问题。
