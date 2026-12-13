/* 운세마을 원본 무수정 풀스택 서버 (Cloudflare Workers + Durable Objects)
 *
 * 원본 client/index.html 은 바이트 그대로 자산으로 서빙하고, HTML 응답 시에만
 * </body> 앞에 /network-payment.js 스크립트 태그를 주입한다. 원본 파일 자체는 무수정.
 *
 * - GET  /                원본 HTML + 연동 스크립트 주입
 * - WS   /ws?room=N       VillageRoom DO: 방별 접속자·위치·방향·앉기·리액션·채팅 동기화,
 *                         메모/방명록 DO storage 영구 저장
 * - POST /api/payments/prepare  주문번호 생성 (마음전달 기프트 / 전문상담가 이용권 각 1,900원)
 * - POST /api/payments/confirm  Secret Key 서버 검증 후 지급 (중복 지급 방지 원장)
 * - POST /api/payments/return   나이스페이먼츠 결제창 returnUrl (승인+검증 후 /?paid= 로 리다이렉트)
 * - GET  /api/payments/balance  보유 기프트/이용권
 * - GET  /api/health
 *
 * NICEPAY_CLIENT_KEY / NICEPAY_SECRET_KEY 가 없으면 Mock 결제 모드(실제 청구 없음).
 */

const PRODUCTS = {
  'gift-heart':    { name: '마음전달 기프트 (하트 메시지)', amount: 1900, kind: 'gift' },
  'gift-coffee':   { name: '마음전달 기프트 (커피 한 잔 마음)', amount: 1900, kind: 'gift' },
  'gift-flower':   { name: '마음전달 기프트 (꽃 한 송이 마음)', amount: 1900, kind: 'gift' },
  'expert-ticket': { name: '전문상담가 이용권 (비의료 고민대화/운세)', amount: 1900, kind: 'ticket' },
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

const clampRoom = (v) => Math.max(1, Math.min(99, parseInt(v, 10) || 1));
const clean = (v, n) => String(v == null ? '' : v).slice(0, n);

/* ================= VillageRoom: 골목(방) 1개 = DO 1개 ================= */
export class VillageRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.peers = new Map(); // ws -> {id, name, state}
    // Hibernation 후에도 접속자 복원
    for (const ws of ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() || {};
      this.peers.set(ws, { id: att.id || 'peer', name: att.name || '이웃', state: att.state || null });
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/notify' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      this.broadcast({ type: 'payment', name: clean(body.name, 40) || '이웃', productId: clean(body.productId, 40) });
      return json({ ok: true });
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const id = clean(url.searchParams.get('clientId'), 64) || ('p-' + Math.random().toString(36).slice(2, 10));
    const name = clean(url.searchParams.get('name'), 40) || '조용한 손님';
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id, name, state: null });
    this.peers.set(server, { id, name, state: null });

    const memos = (await this.ctx.storage.get('memos')) || [];
    const peerList = [...this.peers.values()]
      .filter((p) => p.id !== id)
      .map((p) => ({ id: p.id, name: p.name, state: p.state }));
    server.send(JSON.stringify({ type: 'welcome', id, count: this.peers.size, peers: peerList, memos: memos.slice(-50) }));
    this.broadcast({ type: 'presence', count: this.peers.size, joined: { id, name } }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(obj, except) {
    const msg = JSON.stringify(obj);
    for (const ws of this.peers.keys()) {
      if (ws === except) continue;
      try { ws.send(msg); } catch (e) { /* 닫힌 소켓은 close 핸들러가 정리 */ }
    }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 8192) return;
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    const me = this.peers.get(ws);
    if (!me || !m || !m.type) return;

    if (m.type === 'state' && m.state && typeof m.state === 'object') {
      const s = m.state;
      const state = {
        x: +s.x || 0, y: +s.y || 0, z: +s.z || 0, ry: +s.ry || 0,
        sitting: !!s.sitting,
        reaction: clean(s.reaction, 24) || null,
        look: s.look && typeof s.look === 'object'
          ? { top: s.look.top | 0, bottom: s.look.bottom | 0, hat: s.look.hat | 0, name: clean(s.look.name, 40) }
          : null,
      };
      me.state = state;
      try { ws.serializeAttachment({ id: me.id, name: me.name, state }); } catch (e) {}
      this.broadcast({ type: 'state', id: me.id, name: me.name, state }, ws);
    } else if (m.type === 'chat') {
      const text = clean(m.text, 200).trim();
      if (text) this.broadcast({ type: 'chat', id: me.id, name: me.name, text }, ws);
    } else if (m.type === 'memo') {
      const text = clean(m.text, 200).trim();
      if (!text) return;
      const memo = { id: 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, name: me.name, at: Date.now() };
      const memos = (await this.ctx.storage.get('memos')) || [];
      memos.push(memo);
      await this.ctx.storage.put('memos', memos.slice(-200)); // 영구 저장, 재접속 유지
      this.broadcast({ type: 'memo', memo }); // 본인 포함 전원
    } else if (m.type === 'payment') {
      this.broadcast({ type: 'payment', name: me.name, productId: clean(m.productId, 40) }, ws);
    }
  }

  async webSocketClose(ws) {
    const me = this.peers.get(ws);
    this.peers.delete(ws);
    this.broadcast({ type: 'presence', count: this.peers.size, left: me ? me.id : null });
  }
  async webSocketError(ws) { return this.webSocketClose(ws); }
}

/* ================= Ledger: 주문/이용권 원장 (중복 지급 방지) ================= */
export class Ledger {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }

  async fetch(request) {
    const url = new URL(request.url);
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};

    if (url.pathname === '/prepare') {
      const product = PRODUCTS[body.productId];
      if (!product) return json({ ok: false, error: '없는 상품이에요' }, 400);
      const clientId = clean(body.clientId, 64);
      if (!clientId) return json({ ok: false, error: 'clientId 필요' }, 400);
      const orderId = 'unse-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      const order = {
        orderId, productId: body.productId, amount: product.amount, kind: product.kind,
        clientId, room: clampRoom(body.room), status: 'prepared', createdAt: Date.now(),
      };
      await this.ctx.storage.put('order:' + orderId, order);
      const mock = !(this.env.NICEPAY_CLIENT_KEY && this.env.NICEPAY_SECRET_KEY);
      return json({
        ok: true, orderId, amount: product.amount, goodsName: product.name, mock,
        clientKey: mock ? null : this.env.NICEPAY_CLIENT_KEY, // 클라이언트 키는 공개용
      });
    }

    if (url.pathname === '/confirm') {
      const order = await this.ctx.storage.get('order:' + clean(body.orderId, 80));
      if (!order) return json({ ok: false, error: '주문을 찾을 수 없어요' }, 404);
      if (order.status === 'paid') {
        // 중복 confirm: 다시 지급하지 않고 현재 잔액만 반환
        return json({ ok: true, alreadyPaid: true, balance: await this.balance(order.clientId), room: order.room });
      }
      const mock = !(this.env.NICEPAY_CLIENT_KEY && this.env.NICEPAY_SECRET_KEY);
      if (mock) {
        if (!body.mock) return json({ ok: false, error: 'Mock 모드에서는 mock:true 필요' }, 400);
      } else {
        // 실결제: Secret Key로 나이스페이 승인 API 서버 검증
        const tid = clean(body.tid, 80);
        if (!tid) return json({ ok: false, error: 'tid 필요' }, 400);
        const auth = btoa(this.env.NICEPAY_SECRET_KEY + ':');
        const res = await fetch('https://api.nicepay.co.kr/v1/payments/' + encodeURIComponent(tid), {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Basic ' + auth },
          body: JSON.stringify({ amount: order.amount }),
        });
        const data = await res.json().catch(() => ({}));
        if (!(data.resultCode === '0000' && data.status === 'paid' &&
              data.orderId === order.orderId && Number(data.amount) === order.amount)) {
          return json({ ok: false, error: '결제 검증 실패', detail: data.resultMsg || data.resultCode || res.status }, 402);
        }
        order.tid = tid;
      }
      order.status = 'paid';
      order.paidAt = Date.now();
      await this.ctx.storage.put('order:' + order.orderId, order);
      const bal = await this.balance(order.clientId);
      bal[order.kind] = (bal[order.kind] || 0) + 1;
      await this.ctx.storage.put('balance:' + order.clientId, bal);
      return json({ ok: true, mock, balance: bal, room: order.room, productId: order.productId });
    }

    if (url.pathname === '/balance') {
      return json({ ok: true, balance: await this.balance(clean(url.searchParams.get('clientId'), 64)) });
    }
    return json({ ok: false, error: 'not found' }, 404);
  }

  async balance(clientId) {
    if (!clientId) return { gift: 0, ticket: 0 };
    return (await this.ctx.storage.get('balance:' + clientId)) || { gift: 0, ticket: 0 };
  }
}

/* ================= Worker 라우터 ================= */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const ledger = () => env.LEDGER.get(env.LEDGER.idFromName('main'));
    const roomStub = (n) => env.VILLAGE_ROOM.get(env.VILLAGE_ROOM.idFromName('room-' + clampRoom(n)));

    if (url.pathname === '/api/health') {
      return json({
        ok: true, service: 'unse-maeul-original-fullstack',
        mockPayments: !(env.NICEPAY_CLIENT_KEY && env.NICEPAY_SECRET_KEY),
        time: new Date().toISOString(),
      });
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      return roomStub(url.searchParams.get('room')).fetch(request);
    }

    if (url.pathname === '/api/payments/prepare' && request.method === 'POST') {
      return ledger().fetch(new Request('https://ledger/prepare', request));
    }
    if (url.pathname === '/api/payments/confirm' && request.method === 'POST') {
      const body = await request.clone().json().catch(() => ({}));
      const res = await ledger().fetch(new Request('https://ledger/confirm', request));
      const data = await res.clone().json().catch(() => ({}));
      if (data.ok && !data.alreadyPaid) {
        ctx.waitUntil(roomStub(body.room || data.room)
          .fetch('https://room/notify', { method: 'POST', body: JSON.stringify({ productId: data.productId }) })
          .catch(() => {}));
      }
      return res;
    }
    if (url.pathname === '/api/payments/balance') {
      return ledger().fetch(new Request('https://ledger/balance' + url.search, request));
    }
    if (url.pathname === '/api/payments/return') {
      // 나이스페이 결제창 returnUrl: tid/orderId 받아 서버 검증(confirm) 후 마을로 복귀
      let tid = url.searchParams.get('tid'), orderId = url.searchParams.get('orderId');
      if (request.method === 'POST') {
        const form = await request.formData().catch(() => null);
        if (form) { tid = tid || form.get('tid'); orderId = orderId || form.get('orderId'); }
      }
      if (!tid || !orderId) return Response.redirect(url.origin + '/?paid=fail', 302);
      const res = await ledger().fetch(new Request('https://ledger/confirm', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId, tid }),
      }));
      const data = await res.json().catch(() => ({}));
      if (data.ok && !data.alreadyPaid) {
        ctx.waitUntil(roomStub(data.room)
          .fetch('https://room/notify', { method: 'POST', body: JSON.stringify({ productId: data.productId }) })
          .catch(() => {}));
      }
      return Response.redirect(url.origin + '/?paid=' + (data.ok ? encodeURIComponent(orderId) : 'fail'), 302);
    }

    /* 정적 자산: 원본 HTML은 응답 시에만 연동 스크립트 주입 (파일 무수정) */
    const assetRes = await env.ASSETS.fetch(request);
    const isHtml = url.pathname === '/' || url.pathname === '/index.html' ||
      (assetRes.headers.get('content-type') || '').includes('text/html');
    if (isHtml && assetRes.ok) {
      const html = await assetRes.text();
      const injected = html.includes('</body>')
        ? html.replace('</body>', '<script src="/network-payment.js" defer></script>\n</body>')
        : html + '<script src="/network-payment.js" defer></script>';
      return new Response(injected, {
        status: assetRes.status,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }
    return assetRes;
  },
};
