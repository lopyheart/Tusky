/* Service Worker：离线缓存 + 秒开
   v3：修掉「装到主屏后一直显示旧 index.html」的问题
   —— 页面导航改为 no-store 网络优先，并且新 SW 立即接管后让页面自动重载一次。 */
var CACHE = 'ios-home-v16';
var PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/app.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './apps/app.html',
  './apps/bag.html',
  './apps/calc.html',
  './apps/calendar.html',
  './apps/camera.html',
  './apps/chat.html',
  './apps/check.html',
  './apps/clock.html',
  './apps/cloud.html',
  './apps/code.html',
  './apps/compass.html',
  './apps/folder.html',
  './apps/game.html',
  './apps/heart.html',
  './apps/image.html',
  './apps/map.html',
  './apps/message.html',
  './apps/music.html',
  './apps/note.html',
  './apps/phone.html',
  './apps/sliders.html',
  './apps/tv.html',
  './apps/wallet.html'
];

/* 安装：拉新缓存，并立刻跳过等待 */
self.addEventListener('install', function(e){
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then(function(c){
      return Promise.all(PRECACHE.map(function(u){
        return c.add(new Request(u, { cache: 'reload' })).catch(function(){});
      }));
    })
  );
});

/* 激活：删旧缓存 + 立刻接管所有页面 */
self.addEventListener('activate', function(e){
  e.waitUntil(
    caches.keys().then(function(keys){
      return Promise.all(keys.map(function(k){ if (k !== CACHE) return caches.delete(k); }));
    }).then(function(){ return self.clients.claim(); })
  );
});

/* 让页面可以主动要求跳过等待 */
self.addEventListener('message', function(e){
  if (e.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', function(e){
  var req = e.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch(err){ return; }
  if (url.origin !== self.location.origin) return;   /* 外部字体/图标交给网络 */

  /* ---- 页面导航：永远先问网络（禁用 HTTP 缓存），离线才用缓存 ----
     这是关键：以前会命中旧的 index.html，导致主屏里看到的还是旧版本 */
  if (req.mode === 'navigate'){
    e.respondWith(
      fetch(req.url, { cache: 'no-store', credentials: 'same-origin' })
        .then(function(res){
          var copy = res.clone();
          caches.open(CACHE).then(function(c){ c.put(req, copy); }).catch(function(){});
          return res;
        })
        .catch(function(){
          return caches.match(req, { ignoreSearch: true }).then(function(hit){
            return hit || caches.match('./index.html');
          });
        })
    );
    return;
  }

  /* ---- 静态资源：缓存优先（版本号变了自然会换新） ---- */
  e.respondWith(
    caches.match(req).then(function(hit){
      if (hit) return hit;
      return fetch(req).then(function(res){
        if (res && res.status === 200 && res.type === 'basic'){
          var copy = res.clone();
          caches.open(CACHE).then(function(c){ c.put(req, copy); }).catch(function(){});
        }
        return res;
      }).catch(function(){
        return caches.match('./index.html');
      });
    })
  );
});
