/* 몬비아 전산 PWA 서비스워커
   범위: /monvia-tools/dashboard/ 안에서만 동작합니다. */
const CACHE = 'monvia-dashboard-v22';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './snapshot.json',
  './feed.json',
  './schedules.json',
  './music.json',
  './verify.json',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

function networkFirst(request, fallbackUrl) {
  return fetch(request)
    .then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(request, copy));
      }
      return res;
    })
    .catch(() =>
      caches.match(request).then((hit) => {
        if (hit) return hit;
        if (fallbackUrl) return caches.match(fallbackUrl);
        return new Response('오프라인 상태입니다. 연결 후 다시 열어 주세요.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
    );
}

function staleWhileRevalidate(request) {
  return caches.match(request).then((hit) => {
    const refresh = fetch(request)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(request, copy));
        }
        return res;
      })
      .catch(() => hit);
    return hit || refresh;
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 외부 채널 링크는 그대로 통과

  // 페이지 이동은 네트워크 우선, 끊기면 저장된 화면
  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, './index.html'));
    return;
  }
  // 스케줄·피드·검증 데이터는 항상 최신 우선
  if (url.pathname.endsWith('/snapshot.json') || url.pathname.endsWith('/schedules.json') || url.pathname.endsWith('/feed.json') ||
      url.pathname.endsWith('/music.json') || url.pathname.endsWith('/verify.json')) {
    event.respondWith(networkFirst(req));
    return;
  }
  event.respondWith(staleWhileRevalidate(req));
});
