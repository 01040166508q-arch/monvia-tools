// 운세마을 서버 — Cloudflare Workers + Durable Objects
// - VillageRoom DO: 골목(방)별 실시간 접속(WebSocket), 메모/방명록 영구 저장
// - Ledger DO: 주문/이용권 원장 (결제 준비·확정·지급 기록)
// - 나이스페이먼츠: 키가 있으면 실결제 검증, 없으면 Mock 결제 모드

const PRODUCTS = {
  gift: {
    id: 'gift',
    name: '마음전달 기프트',
    amount: 1900,
    description: '이웃에게 보내는 선물·메시지 아이템 (비환전성, 현금으로 바꿀 수 없음)',
  },
  ticket: {
    id: 'ticket',
    name: '전문상담·운세 이용권',
    amount: 1900,
    description: '고민대화/상세 운세 콘텐츠 이용권 (의료·치료 행위가 아님)',
  },
};

const MAX_TEXT = 300;
const MAX_MEMOS = 200;
const MAX_GUESTBOOK = 200;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...corsHeaders() },
  });
}
function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
}
function cleanText(v, max = MAX_TEXT) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}
function clampNum(v, min, max, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
function roomIdFrom(raw, env) {
  const max = clampNum(env.MAX_ROOMS, 1, 200, 20);
  const n = Math.floor(clampNum(raw, 1, max, 1));
  return n;
}
function makeOrderId() {
  const t = Date.now().toString(36).toUpperCase();
  const r = crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
  return `UM${t}${r}`; // 나이스페이 orderId: 영문/숫자, 64자 이내
}
function basicAuth(clientKey, secretKey) {
  return 'Basic ' + btoa(`${clientKey}:${secretKey}`);
}
function isMock(env) {
  return !env.NICEPAY_CLIENT_KEY || !env.NICEPAY_SECRET_KEY;
}

// ─────────────────────────────────────────────────────────────
// Worker 진입점
// ─────────────────────────────────────────────────────────────
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    // 실시간 접속: /ws?room=1&name=닉네임
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return json({ error: 'websocket upgrade required' }, 426);
      }
      const room = roomIdFrom(url.searchParams.get('room'), env);
      const stub = env.VILLAGE_ROOM.get(env.VILLAGE_ROOM.idFromName(`room-${room}`));
      const fwd = new URL(request.url);
      fwd.searchParams.set('room', String(room));
      return stub.fetch(new Request(fwd, request));
    }

    if (url.pathname === '/api/health') {
      return json({ ok: true, mockPayments: isMock(env), maxRooms: roomIdFrom(9999, env), time: new Date().toISOString() });
    }

    if (url.pathname === '/api/products') {
      return json({ products: Object.values(PRODUCTS), mockPayments: isMock(env) });
    }

    if (url.pathname === '/api/rooms') {
      // 방별 접속자 수는 각 DO 에 물어봅니다 (기본 5개 골목만 조회해 비용 절약)
      const max = Math.min(5, roomIdFrom(9999, env));
      const rooms = [];
      for (let i = 1; i <= max; i++) {
        const stub = env.VILLAGE_ROOM.get(env.VILLAGE_ROOM.idFromName(`room-${i}`));
        const res = await stub.fetch('https://room.internal/stats');
        const data = await res.json().catch(() => ({ count: 0 }));
        rooms.push({ room: i, name: `${i}번 골목`, count: data.count ?? 0 });
      }
      return json({ rooms });
    }

    if (url.pathname === '/api/payments/prepare' && request.method === 'POST') {
      return preparePayment(request, env, url);
    }
    if (url.pathname === '/api/payments/confirm' && request.method === 'POST') {
      return confirmPayment(request, env);
    }
    // 나이스페이 결제창 returnUrl (인증 결과 POST 수신 -> 승인 -> 마을로 복귀)
    if (url.pathname === '/api/payments/return') {
      return paymentReturn(request, env, url);
    }

    // 그 외 경로는 정적 클라이언트(client/dist) 서빙
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json({ error: 'not found' }, 404);
  },
};

// ─────────────────────────────────────────────────────────────
// 결제: 준비 -> (클라이언트 결제창) -> 확정(서버 검증) -> 지급+알림
// ─────────────────────────────────────────────────────────────
async function preparePayment(request, env, url) {
  const body = await request.json().catch(() => ({}));
  const product = PRODUCTS[body.productId];
  if (!product) return json({ error: 'unknown product' }, 400);

  const order = {
    orderId: makeOrderId(),
    productId: product.id,
    goodsName: product.name,
    amount: product.amount,
    buyerId: cleanText(body.buyerId, 64) || 'guest',
    buyerName: cleanText(body.buyerName, 40) || '이웃',
    room: roomIdFrom(body.room, env),
    targetName: cleanText(body.targetName, 40), // 기프트 수신자 닉네임(선택)
    message: cleanText(body.message, 120),
    status: 'prepared',
    mock: isMock(env),
    createdAt: Date.now(),
  };

  const ledger = env.LEDGER.get(env.LEDGER.idFromName('ledger'));
  await ledger.fetch('https://ledger.internal/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(order),
  });

  return json({
    orderId: order.orderId,
    amount: order.amount,
    goodsName: order.goodsName,
    mock: order.mock,
    // 클라이언트 키는 결제창 호출에 필요한 공개 키입니다. Secret Key 는 절대 내려보내지 않습니다.
    clientKey: order.mock ? null : env.NICEPAY_CLIENT_KEY,
    returnUrl: env.NICEPAY_RETURN_URL || `${url.origin}/api/payments/return`,
  });
}

async function confirmPayment(request, env) {
  const body = await request.json().catch(() => ({}));
  const orderId = cleanText(body.orderId, 64);
  if (!orderId) return json({ error: 'orderId required' }, 400);

  const ledger = env.LEDGER.get(env.LEDGER.idFromName('ledger'));
  const getRes = await ledger.fetch(`https://ledger.internal/orders/${encodeURIComponent(orderId)}`);
  if (!getRes.ok) return json({ error: 'order not found' }, 404);
  const order = await getRes.json();

  if (order.status === 'paid') {
    return json({ ok: true, alreadyPaid: true, orderId, productId: order.productId });
  }

  // 1) 검증
  if (isMock(env)) {
    // Mock 모드: 실제 돈이 오가지 않습니다. 흐름 테스트 전용.
    if (body.mock !== true) return json({ error: 'mock payment requires { mock: true }' }, 400);
  } else {
    const tid = cleanText(body.tid, 64);
    if (!tid) return json({ error: 'tid required for real payment' }, 400);
    const verified = await verifyNicepay(env, tid);
    if (!verified.ok) return json({ error: verified.error }, 402);
    if (verified.orderId !== order.orderId || verified.amount !== order.amount) {
      return json({ error: 'amount/order mismatch' }, 402);
    }
    order.tid = tid;
  }

  // 2) 지급 기록 (원장에 이용권/기프트 적립)
  order.status = 'paid';
  order.paidAt = Date.now();
  const grantRes = await ledger.fetch('https://ledger.internal/grant', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(order),
  });
  const grant = await grantRes.json().catch(() => ({}));

  // 3) 같은 골목에 실시간 알림 (WebSocket broadcast)
  await notifyRoom(env, order.room, {
    type: 'gift',
    productId: order.productId,
    fromName: order.buyerName,
    targetName: order.targetName || null,
    message: order.message || '',
    mock: order.mock,
    at: Date.now(),
  }).catch(() => {});

  return json({ ok: true, orderId, productId: order.productId, mock: order.mock, balance: grant.balance ?? null });
}

// 나이스페이먼츠 서버 검증: GET https://api.nicepay.co.kr/v1/payments/{tid}
// 인증: Basic base64(clientKey:secretKey)
async function verifyNicepay(env, tid) {
  try {
    const res = await fetch(`https://api.nicepay.co.kr/v1/payments/${encodeURIComponent(tid)}`, {
      headers: { Authorization: basicAuth(env.NICEPAY_CLIENT_KEY, env.NICEPAY_SECRET_KEY) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.resultMsg || `nicepay verify failed (${res.status})` };
    // resultCode 0000 + status paid 인 경우만 성공으로 인정
    if (data.resultCode !== '0000' || data.status !== 'paid') {
      return { ok: false, error: data.resultMsg || `payment not paid (status=${data.status})` };
    }
    return { ok: true, orderId: data.orderId, amount: Number(data.amount) };
  } catch (e) {
    return { ok: false, error: `nicepay verify error: ${e.message}` };
  }
}

// 나이스페이 결제창 인증 후 returnUrl 로 POST 되는 결과 처리:
// authResultCode=0000 이면 tid 로 승인(POST /v1/payments/{tid}) 후 confirm 과 같은 지급 절차를 탑니다.
async function paymentReturn(request, env, url) {
  let params = {};
  if (request.method === 'POST') {
    const ct = request.headers.get('content-type') || '';
    if (ct.includes('form')) {
      const form = await request.formData().catch(() => null);
      if (form) for (const [k, v] of form.entries()) params[k] = String(v);
    } else {
      params = await request.json().catch(() => ({}));
    }
  } else {
    params = Object.fromEntries(url.searchParams.entries());
  }

  const orderId = cleanText(params.orderId, 64);
  const tid = cleanText(params.tid, 64);
  const back = (q) => Response.redirect(`${url.origin}/?${q}`, 303);

  if (params.authResultCode !== '0000' || !tid || !orderId) {
    return back(`pay=fail&orderId=${encodeURIComponent(orderId)}`);
  }

  // 승인 요청 (금액은 원장 주문 금액과 대조)
  const ledger = env.LEDGER.get(env.LEDGER.idFromName('ledger'));
  const getRes = await ledger.fetch(`https://ledger.internal/orders/${encodeURIComponent(orderId)}`);
  if (!getRes.ok) return back('pay=fail');
  const order = await getRes.json();

  try {
    const approve = await fetch(`https://api.nicepay.co.kr/v1/payments/${encodeURIComponent(tid)}`, {
      method: 'POST',
      headers: {
        Authorization: basicAuth(env.NICEPAY_CLIENT_KEY, env.NICEPAY_SECRET_KEY),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ amount: order.amount }),
    });
    const data = await approve.json().catch(() => ({}));
    if (!approve.ok || data.resultCode !== '0000') return back(`pay=fail&orderId=${encodeURIComponent(orderId)}`);
  } catch {
    return back(`pay=fail&orderId=${encodeURIComponent(orderId)}`);
  }

  // 승인 성공 -> 내부 confirm 재사용 (서버 검증 + 지급 + 알림)
  const confirmReq = new Request('https://internal/api/payments/confirm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId, tid }),
  });
  const res = await confirmPayment(confirmReq, env);
  return back(res.ok ? `pay=ok&orderId=${encodeURIComponent(orderId)}` : `pay=fail&orderId=${encodeURIComponent(orderId)}`);
}

async function notifyRoom(env, room, payload) {
  const stub = env.VILLAGE_ROOM.get(env.VILLAGE_ROOM.idFromName(`room-${roomIdFrom(room, env)}`));
  await stub.fetch('https://room.internal/notify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// ─────────────────────────────────────────────────────────────
// VillageRoom Durable Object — 골목(방) 1개 = DO 1개
// ─────────────────────────────────────────────────────────────
export class VillageRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.peers = new Map(); // ws -> {id,name,x,z,ry,action,color}
    // Hibernation 이후에도 기존 소켓 복원
    for (const ws of this.state.getWebSockets()) {
      const att = ws.deserializeAttachment();
      if (att) this.peers.set(ws, att);
    }
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/stats') {
      return json({ count: this.peers.size });
    }
    if (url.pathname === '/notify' && request.method === 'POST') {
      const payload = await request.json().catch(() => ({}));
      this.broadcast(payload);
      return json({ ok: true, delivered: this.peers.size });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return json({ error: 'websocket only' }, 426);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const room = roomIdFrom(url.searchParams.get('room'), this.env);
    const peer = {
      id: crypto.randomUUID().slice(0, 8),
      name: cleanText(url.searchParams.get('name'), 20) || '느린 퇴근길',
      color: cleanText(url.searchParams.get('color'), 16) || '#7fb069',
      x: clampNum(url.searchParams.get('x'), -60, 60, 0),
      z: clampNum(url.searchParams.get('z'), -60, 60, 10),
      ry: 0,
      action: 'idle',
      room,
    };

    this.state.acceptWebSocket(server); // Hibernation API
    server.serializeAttachment(peer);
    this.peers.set(server, peer);

    const [memos, guestbook] = await Promise.all([
      this.state.storage.get('memos').then((v) => v ?? []),
      this.state.storage.get('guestbook').then((v) => v ?? []),
    ]);

    server.send(JSON.stringify({
      type: 'welcome',
      you: peer,
      room,
      count: this.peers.size,
      peers: [...this.peers.values()],
      memos,
      guestbook,
    }));
    this.broadcast({ type: 'join', peer, count: this.peers.size }, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(payload, except = null) {
    const msg = JSON.stringify(payload);
    for (const ws of this.peers.keys()) {
      if (ws === except) continue;
      try { ws.send(msg); } catch { /* 끊긴 소켓은 close 에서 정리 */ }
    }
  }

  async webSocketMessage(ws, raw) {
    const peer = this.peers.get(ws);
    if (!peer) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {
      case 'move': {
        peer.x = clampNum(msg.x, -60, 60, peer.x);
        peer.z = clampNum(msg.z, -60, 60, peer.z);
        peer.ry = clampNum(msg.ry, -Math.PI * 2, Math.PI * 2, peer.ry);
        peer.action = cleanText(msg.action, 20) || 'idle';
        ws.serializeAttachment(peer);
        this.broadcast({ type: 'move', id: peer.id, x: peer.x, z: peer.z, ry: peer.ry, action: peer.action }, ws);
        break;
      }
      case 'action': { // 인사/앉기/리액션/커피 등
        peer.action = cleanText(msg.action, 20) || 'idle';
        ws.serializeAttachment(peer);
        this.broadcast({ type: 'action', id: peer.id, action: peer.action, emoji: cleanText(msg.emoji, 8) }, ws);
        break;
      }
      case 'chat': {
        const text = cleanText(msg.text, 200);
        if (!text) return;
        this.broadcast({ type: 'chat', id: peer.id, name: peer.name, text, at: Date.now() });
        break;
      }
      case 'memo': { // 전봇대·게시판 메모 (영구 저장)
        const text = cleanText(msg.text, 200);
        if (!text) return;
        const memos = (await this.state.storage.get('memos')) ?? [];
        const memo = { id: crypto.randomUUID().slice(0, 8), name: peer.name, text, at: Date.now() };
        memos.push(memo);
        await this.state.storage.put('memos', memos.slice(-MAX_MEMOS));
        this.broadcast({ type: 'memo', memo });
        break;
      }
      case 'guestbook': { // 방명록 (영구 저장)
        const text = cleanText(msg.text, 200);
        if (!text) return;
        const guestbook = (await this.state.storage.get('guestbook')) ?? [];
        const entry = { id: crypto.randomUUID().slice(0, 8), name: peer.name, text, at: Date.now() };
        guestbook.push(entry);
        await this.state.storage.put('guestbook', guestbook.slice(-MAX_GUESTBOOK));
        this.broadcast({ type: 'guestbook', entry });
        break;
      }
      case 'ping': {
        ws.send(JSON.stringify({ type: 'pong', count: this.peers.size, at: Date.now() }));
        break;
      }
      default:
        break;
    }
  }

  async webSocketClose(ws) {
    const peer = this.peers.get(ws);
    this.peers.delete(ws);
    if (peer) this.broadcast({ type: 'leave', id: peer.id, count: this.peers.size });
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}

// ─────────────────────────────────────────────────────────────
// Ledger Durable Object — 주문/이용권 원장 (단일 인스턴스)
// ─────────────────────────────────────────────────────────────
export class Ledger {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/orders' && request.method === 'POST') {
      const order = await request.json();
      await this.state.storage.put(`order:${order.orderId}`, order);
      return json({ ok: true });
    }

    const m = url.pathname.match(/^\/orders\/(.+)$/);
    if (m && request.method === 'GET') {
      const order = await this.state.storage.get(`order:${decodeURIComponent(m[1])}`);
      if (!order) return json({ error: 'not found' }, 404);
      return json(order);
    }

    if (url.pathname === '/grant' && request.method === 'POST') {
      const order = await request.json();
      // 중복 지급 방지: 이미 paid 로 기록됐으면 그대로 반환
      const saved = await this.state.storage.get(`order:${order.orderId}`);
      if (saved?.status === 'paid' && saved?.grantedAt) {
        const bal = (await this.state.storage.get(`balance:${order.buyerId}`)) ?? {};
        return json({ ok: true, alreadyGranted: true, balance: bal });
      }
      order.grantedAt = Date.now();
      await this.state.storage.put(`order:${order.orderId}`, order);

      const key = `balance:${order.buyerId}`;
      const balance = (await this.state.storage.get(key)) ?? { gift: 0, ticket: 0 };
      balance[order.productId] = (balance[order.productId] ?? 0) + 1;
      await this.state.storage.put(key, balance);
      return json({ ok: true, balance });
    }

    return json({ error: 'not found' }, 404);
  }
}
