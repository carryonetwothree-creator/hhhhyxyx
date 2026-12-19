/**
 * sw.js — Service Worker
 * 只缓存应用外壳（HTML/CSS/JS/图标），实现冷启动离线壳与"添加到主屏幕"全屏。
 *
 * 策略（v6 修正）：
 *  - 代码外壳（HTML/CSS/JS）：network-first —— 每次启动优先取网络最新版，
 *    成功后更新缓存；离线时用缓存。避免升级后老用户因 cache-first 一直拿旧代码
 *    （如地址簿读取逻辑更新）而无法生效。
 *  - 静态图标：cache-first。
 *  - 跨域 API / 图片 / 媒体 / 地址簿请求：一律不接管（直连）。
 *
 * 升级提示：改动本文件任意内容即会触发浏览器更新 SW；activate 会清理旧版本缓存。
 */
const CACHE = 'private-space-shell-v19';
const SHELL = [
  './', './index.html', './manifest.webmanifest',
  './css/app.css',
  './js/main.js', './js/config.js', './js/api.js', './js/ws.js',
  './js/ui.js', './js/store.js', './js/router.js', './js/media.js', './js/gamevoice.js', './js/pet.js',
  './js/pages/login.js', './js/pages/home.js', './js/pages/friends.js',
  './js/pages/chat.js', './js/pages/group.js', './js/pages/moments.js',
  './js/pages/game.js', './js/pages/call.js', './js/pages/settings.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // 只接管同源 GET 的应用外壳；跨域请求（GitHub API / CDN / 独立托管后端）一律直连，
  // 尤其地址簿读取绝不能被 SW 缓存，否则隧道换地址后 APP 永远读到旧地址。
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  // 服务端路径一律直连（同源部署时 /api /files /ws 与壳同域）
  if (/\/(api|files|ws)\//.test(url.pathname)) return;
  // 图标走 cache-first；代码外壳（html/css/js/manifest）走 network-first
  const isIcon = /\/icons\//.test(url.pathname);
  // 兼容同源根路径(/) 与 GitHub Pages 子路径(/<repo>/)：首页以 / 结尾也算外壳
  const isCode = url.pathname.endsWith('/') ||
                 /\.(html|webmanifest|css|js)$/.test(url.pathname) ||
                 /\/(css|js)\//.test(url.pathname);
  if (!isIcon && !isCode) return;

  if (isCode) {
    // network-first：每次启动取最新版，成功即更新缓存；离线回退缓存
    e.respondWith(
      fetch(e.request).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      }).catch(() => caches.match(e.request))
    );
  } else {
    // 图标 cache-first
    e.respondWith(
      caches.match(e.request).then(cached => cached || fetch(e.request).then(resp => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return resp;
      }))
    );
  }
});
