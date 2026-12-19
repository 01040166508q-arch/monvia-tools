/* 운세마을 서버 로컬 테스트 (Node 18+ / 의존성 없음)
 *
 *   node server/test/index.test.mjs        (또는 npm test)
 *
 * Durable Object 저장소와 방(WebSocket) 바인딩만 메모리 가짜로 바꿔,
 * Worker 라우터 → Ledger DO 흐름을 실제 코드 그대로 호출해 확인한다.
 * - 전문가 상담(expert_consult): 분야·시간 서버 가격 계산, 입력 검증, EX 접수번호, 중복 confirm
 * - 선택 전문가(selectedExpert) 저장, 공개 조회(연락처 제외)
 * - 관리자 API(ADMIN_PASSWORD 401/200), 상태 변경, /admin 페이지
 * - NOTIFY_WEBHOOK_URL 훅(설정 시 1회 전송, 미설정 시 무시)
 * - 기왓장(wish_tile)·기프트 회귀 확인
 */
import assert from 'node:assert/strict';
import worker, { Ledger, VillageRoom, joinAlertText, nextJoinLog, notifyJoin, telegramFeedbackText, solapiAuthHeader, buildSolapiMessage, solapiText } from '../src/index.js';
import { ADMIN_HTML } from '../src/admin.js';

const ORIGIN = 'https://unse-maeul.test';
let passed = 0, failed = 0;

function ok(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}
async function okAsync(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}

class MemStorage {
  constructor() { this.map = new Map(); }
  async get(k) { return this.map.get(k); }
  async put(k, v) { this.map.set(k, v); return k; }
  async delete(k) { return this.map.delete(k); }
}

/* 테스트용 환경: 실제 NICEPAY 키 대신 'Mock 모드'를 쓰려면 키를 비우면 되지만,
 * 여기서는 실결제 분기를 확인하기 위해 키를 넣고 confirm 을 mock 으로 건너뛰지 않는다.
 * (실결제 confirm 은 나이스페이 API 를 부르므로, 검증은 Mock 모드 env 로 한다.) */
function makeEnv(over = {}) {
  const storage = new MemStorage();
  const doPending = [];
  /* 전문가 상담 코드는 기본 비활성(원천사 금지업종 대응)이라, 기존 상담 테스트는 플래그를 켜서 돌린다.
   * 기본값이 꺼져 있는지는 아래 [0] 구역에서 따로 확인한다. */
  const base = { EXPERT_CONSULT_ENABLED: '1', ...over };
  const ledger = new Ledger({ storage, waitUntil: (p) => { doPending.push(p); } }, base);
  const roomHits = [];
  const env = {
    ASSETS: {
      fetch: async () => new Response('<html><body><div id="app">village</div></body></html>', {
        status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    },
    LEDGER: { idFromName: () => 'main', get: () => ({ fetch: (req) => ledger.fetch(req) }) },
    VILLAGE_ROOM: {
      idFromName: (n) => n,
      get: () => ({ fetch: async (u, init) => { roomHits.push(String(u)); return new Response('{"ok":true}', { status: 200 }); } }),
    },
    ...base,
  };
  return { env, storage, ledger, roomHits, doPending };
}
function ctx() {
  const pending = [];
  return { waitUntil: (p) => { pending.push(p); }, pending };
}
function api(env, c, path, { method = 'GET', body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  return worker.fetch(new Request(ORIGIN + path, init), env, c);
}
async function jsonOf(res) { return res.json(); }

const CONSULT = {
  productId: 'expert_consult',
  field: '타로 전문가',
  minutes: 10,
  modes: ['채팅 상담', '음성 상담'],
  preferredTime: '저녁',
  applicantName: '테스트손님',
  phone: '010-0000-0000',
  topic: '올해 이직 시기를 보고 싶어요',
  selectedExpert: '달빛선생',
  selectedExpertId: 7,
  clientId: 'c-test-1',
  room: 1,
};

console.log('\n[1] 전문가 상담 주문 생성 — 서버가 금액을 계산·검증');
let envBox, c, orderId, receiptNo;

await okAsync('타로 10분 = 7,900원 (클라이언트 금액 조작 무시)', async () => {
  envBox = makeEnv({ ADMIN_PASSWORD: 'test-pw-1234' });
  c = ctx();
  const res = await api(envBox.env, c, '/api/payments/create', { method: 'POST', body: { ...CONSULT, amount: 100 } });
  const d = await jsonOf(res);
  assert.equal(res.status, 200);
  assert.equal(d.ok, true);
  assert.equal(d.amount, 7900);
  assert.match(d.goodsName, /타로/);
  assert.equal(d.mock, true);
  orderId = d.orderId;
});
await okAsync('분야 이름은 "타로" / "타로 전문가" 둘 다 같은 가격', async () => {
  const a = await jsonOf(await api(envBox.env, c, '/api/payments/create', { method: 'POST', body: { ...CONSULT, field: '타로', minutes: 30 } }));
  assert.equal(a.amount, 18900);
  const b = await jsonOf(await api(envBox.env, c, '/api/payments/create', { method: 'POST', body: { ...CONSULT, field: '사주 명리 전문가', minutes: 20 } }));
  assert.equal(b.amount, 16900);
});
await okAsync('가격표 전수 확인 (10/20/30분 × 6분야)', async () => {
  const table = {
    '사주 명리': [9900, 16900, 21900], '타로': [7900, 13900, 18900], '손금·관상': [7900, 11900, 15900],
    '궁합': [9900, 16900, 21900], '기도·축원': [7900, 12900, 17900], '종합 운세': [8900, 14900, 19900],
  };
  for (const [field, prices] of Object.entries(table)) {
    for (let i = 0; i < 3; i++) {
      const d = await jsonOf(await api(envBox.env, c, '/api/payments/create', {
        method: 'POST', body: { ...CONSULT, field, minutes: [10, 20, 30][i] },
      }));
      assert.equal(d.amount, prices[i], field + ' ' + [10, 20, 30][i] + '분');
    }
  }
});
await okAsync('잘못된 시간(15분)·분야·연락처·고민은 거절', async () => {
  const bad = [
    [{ ...CONSULT, minutes: 15 }, '상담 시간'],
    [{ ...CONSULT, field: '점성술' }, '상담 분야'],
    [{ ...CONSULT, phone: '1234' }, '연락처'],
    [{ ...CONSULT, topic: ' ' }, '고민'],
    [{ ...CONSULT, applicantName: '' }, '이름'],
    [{ ...CONSULT, modes: [] }, '상담 방식'],
  ];
  for (const [body, needle] of bad) {
    const r = await api(envBox.env, c, '/api/payments/create', { method: 'POST', body });
    const d = await jsonOf(r);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(d.ok, false);
    assert.ok(String(d.error).includes(needle), d.error + ' / ' + needle);
  }
});

console.log('\n[2] 승인 → EX 접수번호 · 서버 저장 · 중복 confirm');
await okAsync('confirm(Mock) → EX 접수번호 + 접수완료 + 선택 전문가 보존', async () => {
  const r = await api(envBox.env, c, '/api/payments/confirm', {
    method: 'POST', body: { orderId, clientId: CONSULT.clientId, room: 1, mock: true },
  });
  const d = await jsonOf(r);
  assert.equal(d.ok, true);
  const con = d.consultation;
  assert.match(con.orderNo, /^EX\d{8}-[A-Z2-9]{4}$/);
  assert.equal(con.amount, 7900);
  assert.equal(con.field, '타로 전문가');
  assert.equal(con.minutes, 10);
  assert.equal(con.status, '접수완료');
  assert.equal(con.selectedExpert, '달빛선생');
  assert.equal(con.selectedExpertId, 7);
  assert.deepEqual(con.modes, ['채팅 상담', '음성 상담']);
  assert.equal(con.phone, undefined, '공개 응답에는 연락처가 없어야 함');
  receiptNo = con.orderNo;
});
await okAsync('Ledger 저장소에 consultations 목록 + consult:<EX> 단건', async () => {
  const list = await envBox.storage.get('consultations');
  assert.equal(list.length, 1);
  assert.equal(list[0].orderNo, receiptNo);
  assert.equal(list[0].phone, '010-0000-0000', '서버 저장은 연락처 포함(관리자용)');
  const one = await envBox.storage.get('consult:' + receiptNo);
  assert.equal(one.orderNo, receiptNo);
});
await okAsync('중복 confirm → alreadyPaid, 접수번호 그대로', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/payments/confirm', {
    method: 'POST', body: { orderId, clientId: CONSULT.clientId, room: 1, mock: true },
  }));
  assert.equal(d.ok, true);
  assert.equal(d.alreadyPaid, true);
  assert.equal(d.consultation.orderNo, receiptNo);
  const list = await envBox.storage.get('consultations');
  assert.equal(list.length, 1, '중복 접수 없음');
});
await okAsync('공개 조회 /api/consultations?orderNo= — 연락처 제외', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/consultations?orderNo=' + receiptNo));
  assert.equal(d.ok, true);
  assert.equal(d.consultations.length, 1);
  assert.equal(d.consultations[0].orderNo, receiptNo);
  assert.equal(d.consultations[0].phone, undefined);
});

console.log('\n[3] 관리자 API · /admin 페이지');
await okAsync('비밀번호 없이 /api/admin/orders → 401', async () => {
  const r = await api(envBox.env, c, '/api/admin/orders');
  assert.equal(r.status, 401);
  assert.equal((await jsonOf(r)).ok, false);
});
await okAsync('틀린 비밀번호 → 401', async () => {
  const r = await api(envBox.env, c, '/api/admin/orders', { headers: { 'x-admin-password': 'nope' } });
  assert.equal(r.status, 401);
});
await okAsync('Authorization: Bearer 로도 인증', async () => {
  const r = await api(envBox.env, c, '/api/admin/orders', { method: 'POST', headers: { authorization: 'Bearer test-pw-1234' } });
  const d = await jsonOf(r);
  assert.equal(r.status, 200);
  assert.equal(d.ok, true);
  assert.equal(d.consultations.length, 1);
  assert.equal(d.consultations[0].phone, '010-0000-0000', '관리자는 연락처를 본다');
  assert.equal(d.consultations[0].selectedExpert, '달빛선생');
  assert.equal(d.counts.received, 1);
});
await okAsync('ADMIN_PASSWORD 미설정 → 503 (조용히 열리지 않음)', async () => {
  const box = makeEnv();
  const r = await api(box.env, ctx(), '/api/admin/orders', { headers: { 'x-admin-password': 'x' } });
  assert.equal(r.status, 503);
});
await okAsync('상태 변경 접수완료 → 배정완료, counts 갱신', async () => {
  const r = await api(envBox.env, c, '/api/admin/orders/status', {
    method: 'POST', headers: { 'x-admin-password': 'test-pw-1234' },
    body: { kind: 'consult', orderNo: receiptNo, status: '배정완료' },
  });
  const d = await jsonOf(r);
  assert.equal(r.status, 200);
  assert.equal(d.status, '배정완료');
  const after = await jsonOf(await api(envBox.env, c, '/api/admin/orders', { headers: { 'x-admin-password': 'test-pw-1234' } }));
  assert.equal(after.consultations[0].status, '배정완료');
  assert.equal(after.counts.received, 0);
  const bad = await api(envBox.env, c, '/api/admin/orders/status', {
    method: 'POST', headers: { 'x-admin-password': 'test-pw-1234' },
    body: { kind: 'consult', orderNo: receiptNo, status: '취소됨' },
  });
  assert.equal(bad.status, 400);
});
await okAsync('GET /admin → 200 HTML (비밀번호 입력 화면 포함)', async () => {
  const r = await api(envBox.env, c, '/admin');
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.ok(html.includes('운세마을 관리자'));
  assert.ok(html.includes('30초 자동 갱신'));
  assert.ok(html.includes('/api/admin/orders'));
});

console.log('\n[4] 기왓장 · 기프트 회귀');
await okAsync('기왓장 1,000원 생성 → GW 접수번호 · 대기(접수완료) 상태', async () => {
  const create = await jsonOf(await api(envBox.env, c, '/api/payments/create', {
    method: 'POST', body: { productId: 'wish_tile', amount: 1000, theme: 'moonlight', applicantName: '기와손님', phone: '010-1111-2222', wish: '가족 건강', clientId: 'c-test-1', room: 1 },
  }));
  assert.equal(create.amount, 1000);
  const d = await jsonOf(await api(envBox.env, c, '/api/payments/confirm', {
    method: 'POST', body: { orderId: create.orderId, clientId: 'c-test-1', room: 1, mock: true },
  }));
  assert.match(d.tile.orderNo, /^GW\d{8}-[A-Z2-9]{4}$/);
  assert.equal(d.tile.phone, undefined, '공개 기왓장에는 연락처 없음');
  const tiles = await jsonOf(await api(envBox.env, c, '/api/tiles'));
  assert.equal(tiles.count, 1);
  assert.equal(tiles.tiles[0].orderNo, d.tile.orderNo);
  const admin = await jsonOf(await api(envBox.env, c, '/api/admin/orders', { headers: { 'x-admin-password': 'test-pw-1234' } }));
  assert.equal(admin.tiles[0].phone, '010-1111-2222', '관리자는 기왓장 연락처를 본다');
  assert.equal(admin.tiles[0].status, '접수완료');
  assert.equal(admin.counts.tileNew, 1);
});
await okAsync('허용 목록 밖 봉안 금액(2,000원)은 거절', async () => {
  const r = await api(envBox.env, c, '/api/payments/create', {
    method: 'POST', body: { productId: 'wish_tile', amount: 2000, theme: 'moonlight', applicantName: 'x', wish: 'y', clientId: 'c-test-1' },
  });
  assert.equal(r.status, 400);
});
await okAsync('기프트 상품(1,900원) 그대로 동작', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/payments/create', {
    method: 'POST', body: { productId: 'gift-heart', clientId: 'c-test-1', room: 1 },
  }));
  assert.equal(d.amount, 1900);
});

console.log('\n[5] /api/health · NOTIFY_WEBHOOK_URL');
await okAsync('health: mockPayments / expertConsult / admin 표시', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/health'));
  assert.equal(d.ok, true);
  assert.equal(d.mockPayments, true);
  assert.equal(d.expertConsult, true);
  assert.equal(d.admin, true);
  const box = makeEnv();
  const d2 = await jsonOf(await api(box.env, ctx(), '/api/health'));
  assert.equal(d2.admin, false);
});
await okAsync('웹훅 미설정 → 외부 전송 없음', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u) => { calls.push(String(u)); return new Response('{}', { status: 200 }); };
  try {
    const box = makeEnv();
    const cc = ctx();
    await api(box.env, cc, '/api/payments/create', { method: 'POST', body: { productId: 'gift-heart', clientId: 'c-w', room: 1 } }).then((r) => r.json());
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.length, 0);
  } finally { globalThis.fetch = orig; }
});
await okAsync('웹훅 설정 → 상담 결제 완료 시 JSON 1회 전송', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    calls.push({ url: String(u), body: init && init.body ? JSON.parse(init.body) : null, headers: (init && init.headers) || {} });
    return new Response('{}', { status: 200 });
  };
  try {
    const box = makeEnv({ NOTIFY_WEBHOOK_URL: 'https://hooks.example.test/unse' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: 'c-test-1', room: 1, mock: true } }).then((r) => r.json());
    await Promise.all(cc.pending);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://hooks.example.test/unse');
    assert.equal(calls[0].body.event, 'consult.paid');
    assert.match(calls[0].body.orderNo, /^EX/);
    assert.equal(calls[0].body.amount, 7900);
    assert.equal(calls[0].body.selectedExpert, '달빛선생');
  } finally { globalThis.fetch = org(orig); }
});
function org(o) { return o; }

console.log('\n[6] 결제창 returnUrl 리다이렉트에 consultOrder 포함');
await okAsync('/api/payments/return?paid … → /?paid=…&consultOrder=EX… (실결제 승인 검증)', async () => {
  const box = makeEnv({ NICEPAY_CLIENT_KEY: 'ck_test', NICEPAY_SECRET_KEY: 'sk_test' });
  const cc = ctx();
  const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
  assert.equal(create.mock, false, '키가 있으면 실결제 모드');
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.startsWith('https://api.nicepay.co.kr/v1/payments/')) {
      const sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ resultCode: '0000', status: 'paid', orderId: create.orderId, amount: sent.amount }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200 });
  };
  try {
    const res = await worker.fetch(new Request(
      ORIGIN + '/api/payments/return?tid=T123&orderId=' + encodeURIComponent(create.orderId), { method: 'GET' }), box.env, cc);
    assert.equal(res.status, 302);
    const loc = res.headers.get('location');
    assert.match(loc, /consultOrder=EX/);
    assert.match(loc, /paid=/);
  } finally { globalThis.fetch = orig; }
});

console.log('\n[7] 텔레그램 봇 푸시 (관리자 + 전문가 동시, 중복 제거)');
function tgRecorder() {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    calls.push({ url: String(u), body: init && init.body ? JSON.parse(init.body) : null, headers: (init && init.headers) || {} });
    return new Response('{"ok":true}', { status: 200 });
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}
function tgOnly(calls) { return calls.filter((x) => x.url.startsWith('https://api.telegram.org/')); }

await okAsync('토큰 미설정 → 텔레그램 전송 없음', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv();
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: CONSULT.clientId, room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    assert.equal(tgOnly(rec.calls).length, 0);
  } finally { rec.restore(); }
});

await okAsync('상담 결제 → 관리자(중복 제거) + 전문가(맵) 동시 발송 · payload 포맷', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({
      TELEGRAM_BOT_TOKEN: '123456:TEST-TOKEN',
      TELEGRAM_ADMIN_CHAT_ID: '111, 222,111 ,',
      EXPERT_TELEGRAM_MAP: '{"달빛선생":"333"}',
      PUBLIC_BASE_URL: 'https://unse-maeul.test',
    });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: CONSULT.clientId, room: 1, mock: true } }).then((r) => r.json());
    await Promise.all([...cc.pending, ...box.doPending]);
    const tg = tgOnly(rec.calls);
    assert.equal(tg.length, 3, '관리자 111/222 + 전문가 333 (111 중복 제거)');
    assert.deepEqual(tg.map((x) => x.body.chat_id).sort(), ['111', '222', '333']);
    tg.forEach((x) => {
      assert.match(x.url, /^https:\/\/api\.telegram\.org\/bot123456:TEST-TOKEN\/sendMessage$/);
      assert.equal(x.body.disable_web_page_preview, true);
      const t = x.body.text;
      assert.ok(t.startsWith('[운세마을 새 결제 · 접수]'));
      assert.ok(t.includes('구분: 전문가 상담'));
      assert.ok(t.includes('접수번호: EX'));
      assert.ok(t.includes('결제 금액: 7,900원'));
      assert.ok(t.includes('신청자: 테스트손님 · 010-0000-0000'));
      assert.ok(t.includes('분야·시간: 타로 전문가 · 10분'));
      assert.ok(t.includes('방식·희망: 채팅 상담 · 음성 상담 / 저녁'));
      assert.ok(t.includes('희망 전문가: 직접 선택 · 달빛선생'));
      assert.ok(t.includes('고민: 올해 이직 시기를 보고 싶어요'));
      assert.ok(t.includes('관리자: https://unse-maeul.test/admin'));
    });
  } finally { rec.restore(); }
});

await okAsync('신청에 담긴 전문가 chat_id 로도 발송 + 관리자와 같은 ID 는 한 번만', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({ TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '555000' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', {
      method: 'POST', body: { ...CONSULT, selectedExpert: '별빛쌤', expertTelegramChatId: '555000', modes: ['영상 상담'] },
    }));
    assert.equal(create.ok, true);
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: CONSULT.clientId, room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    assert.equal(tgOnly(rec.calls).length, 1, '같은 chat_id 는 한 번만');
  } finally { rec.restore(); }
});

await okAsync('잘못된 chat_id 형식은 생성 단계에서 400', async () => {
  const box = makeEnv();
  const r = await api(box.env, ctx(), '/api/payments/create', {
    method: 'POST', body: { ...CONSULT, expertTelegramChatId: 'not-a-chat-id' },
  });
  assert.equal(r.status, 400);
});

await okAsync('기왓장 결제 → 텔레그램(기왓장 봉안 · 소원)', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({ TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '777' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', {
      method: 'POST', body: { productId: 'wish_tile', amount: 3000, theme: 'health', applicantName: '기와손님', phone: '010-1111-2222', wish: '가족 건강', clientId: 'c-tile', room: 1 },
    }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: 'c-tile', room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    const tg = tgOnly(rec.calls);
    assert.equal(tg.length, 1);
    const t = tg[0].body.text;
    assert.ok(t.includes('구분: 기왓장 봉안'));
    assert.ok(t.includes('접수번호: GW'));
    assert.ok(t.includes('결제 금액: 3,000원'));
    assert.ok(t.includes('봉안자: 기와손님 · 010-1111-2222'));
    assert.ok(t.includes('기와: 건강·평안 기와'));
    assert.ok(t.includes('소원: 가족 건강'));
  } finally { rec.restore(); }
});

await okAsync('기프트 결제 → 이용권/기프트 알림', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({ TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '888' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: { productId: 'gift-coffee', clientId: 'c-gift', room: 1 } }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: 'c-gift', room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    const tg = tgOnly(rec.calls);
    assert.equal(tg.length, 1);
    assert.ok(tg[0].body.text.includes('구분: 마음전달 기프트'));
    assert.ok(tg[0].body.text.includes('결제 금액: 1,900원'));
  } finally { rec.restore(); }
});

await okAsync('토큰은 있는데 chat_id 가 없으면 조용히 건너뜀', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({ TELEGRAM_BOT_TOKEN: 'T' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: CONSULT.clientId, room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    assert.equal(tgOnly(rec.calls).length, 0);
  } finally { rec.restore(); }
});

console.log('\n[8] 솔라피 문자/알림톡 — HMAC 서명 · payload · 중복 제거');
await okAsync('HMAC-SHA256 서명을 Web Crypto로 만들고 다시 검증', async () => {
  const date = new Date('2026-12-13T06:00:00.000Z'), salt = 'abc123';
  const header = await solapiAuthHeader('KEY123', 'SECRET456', date, salt);
  assert.ok(header.startsWith('HMAC-SHA256 '));
  assert.ok(header.includes('apiKey=KEY123'));
  assert.ok(header.includes('date=2026-12-13T06:00:00.000Z'));
  assert.ok(header.includes('salt=abc123'));
  const sig = header.match(/signature=([0-9a-f]{64})$/);
  assert.ok(sig, '서명은 hex 64자');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('SECRET456'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expect = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(date.toISOString() + salt))),
    (b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(sig[1], expect, '직접 계산한 HMAC과 같아야 함');
  const h2 = await solapiAuthHeader('KEY123', 'SECRET456');
  assert.match(h2, /salt=[0-9a-f]{32}/, 'salt 미지정 시 랜덤 16바이트 hex');
});

await okAsync('SMS/LMS 분기 (짧은 문자=SMS, 긴 문자=LMS)', async () => {
  const short = buildSolapiMessage({ SOLAPI_SENDER: '02-1234-5678' }, '01012345678', '짧은 안내', { kind: 'gift', amount: 1900 });
  assert.equal(short.type, 'SMS');
  assert.equal(short.from, '0212345678', '발신번호는 숫자만');
  assert.equal(short.to, '01012345678');
  const longText = solapiText({ kind: 'consult', orderNo: 'EX20261213-ABCD', amount: 7900, applicantName: '테스트손님', phone: '010-0000-0000', field: '타로 전문가', minutes: 10, modes: ['채팅 상담', '음성 상담'], preferredTime: '저녁', expertLabel: '직접 선택 · 달빛선생', topic: '올해 이직 시기를 보고 싶어요' });
  const long = buildSolapiMessage({ SOLAPI_SENDER: '0212345678' }, '01012345678', longText, { kind: 'consult' });
  assert.equal(long.type, 'LMS');
  assert.ok(longText.includes('[운세마을] 전문가 상담 접수'));
  assert.ok(longText.includes('접수번호 EX20261213-ABCD'));
  assert.ok(longText.includes('결제 7,900원'));
  assert.ok(longText.includes('신청자 테스트손님 010-0000-0000'));
});

await okAsync('PFID + TEMPLATE_ID 있으면 카카오 알림톡(ATA) · 변수 포함', async () => {
  const msg = buildSolapiMessage(
    { SOLAPI_SENDER: '0212345678', SOLAPI_PFID: 'KA01PF123', SOLAPI_TEMPLATE_ID: 'TPL-1' },
    '01012345678', '본문', { kind: 'consult', orderNo: 'EX20261213-ABCD', amount: 7900, applicantName: '테스트손님', expertLabel: '직접 선택 · 달빛선생' });
  assert.equal(msg.type, 'ATA');
  assert.equal(msg.kakaoOptions.pfId, 'KA01PF123');
  assert.equal(msg.kakaoOptions.templateId, 'TPL-1');
  assert.equal(msg.kakaoOptions.variables['#{접수번호}'], 'EX20261213-ABCD');
  assert.equal(msg.kakaoOptions.variables['#{금액}'], '7,900원');
  assert.equal(msg.kakaoOptions.variables['#{신청자}'], '테스트손님');
});

function solapiCalls(calls) { return calls.filter((x) => x.url === 'https://api.solapi.com/messages/v4/send-many/detail'); }

await okAsync('결제 완료 → 관리자 + 전문가 번호로 한 번에 발송 (중복 제거)', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({
      SOLAPI_API_KEY: 'K', SOLAPI_API_SECRET: 'S', SOLAPI_SENDER: '02-1234-5678',
      ADMIN_SMS_PHONE: '010-1111-2222, 01033334444',
      EXPERT_PHONE_MAP: '{"달빛선생":"010-1111-2222"}',
    });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: CONSULT.clientId, room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    const sms = solapiCalls(rec.calls);
    assert.equal(sms.length, 1, 'send-many 한 번');
    const body = sms[0].body;
    assert.equal(body.allowDuplicates, false);
    assert.deepEqual(body.messages.map((m) => m.to), ['01011112222', '01033334444'], '관리자 2명(전문가 번호는 관리자와 중복 → 한 번만)');
    body.messages.forEach((m) => {
      assert.equal(m.from, '0212345678');
      assert.ok(['SMS', 'LMS'].includes(m.type));
      assert.ok(m.text.includes('전문가 상담 접수'));
    });
    assert.match(sms[0].headers.authorization, /^HMAC-SHA256 apiKey=K, date=.*, salt=.*, signature=[0-9a-f]{64}$/);
  } finally { rec.restore(); }
});

await okAsync('솔라피 키/발신번호 없으면 조용히 스킵 (결제는 정상)', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({ ADMIN_SMS_PHONE: '01011112222' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
    const d = await jsonOf(await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: CONSULT.clientId, room: 1, mock: true } }));
    await Promise.all([...cc.pending, ...box.doPending]);
    assert.equal(d.ok, true);
    assert.equal(solapiCalls(rec.calls).length, 0);
  } finally { rec.restore(); }
});

await okAsync('발신번호만 있고 키 없으면 스킵 · 수신번호 없으면 스킵', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({ SOLAPI_SENDER: '0212345678', ADMIN_SMS_PHONE: '01011112222' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', { method: 'POST', body: CONSULT }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: CONSULT.clientId, room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    assert.equal(solapiCalls(rec.calls).length, 0);
  } finally { rec.restore(); }
});

await okAsync('기왓장 결제 → 문자에는 봉안·접수번호·소원', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({ SOLAPI_API_KEY: 'K', SOLAPI_API_SECRET: 'S', SOLAPI_SENDER: '0212345678', ADMIN_SMS_PHONE: '01099998888' });
    const cc = ctx();
    const create = await jsonOf(await api(box.env, cc, '/api/payments/create', {
      method: 'POST', body: { productId: 'wish_tile', amount: 5000, theme: 'wealth', applicantName: '기와손님', phone: '010-1111-2222', wish: '사업 번창', clientId: 'c-t2', room: 1 },
    }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: create.orderId, clientId: 'c-t2', room: 1, mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    const sms = solapiCalls(rec.calls);
    assert.equal(sms.length, 1);
    const t = sms[0].body.messages[0].text;
    assert.ok(t.includes('기왓장 봉안'));
    assert.ok(t.includes('접수번호 GW'));
    assert.ok(t.includes('결제 5,000원'));
    assert.ok(t.includes('봉안자 기와손님 010-1111-2222'));
    assert.ok(t.includes('소원: 사업 번창'));
  } finally { rec.restore(); }
});

console.log('\n[9] 사람 접속 알림 (1줄 · 중복 방지 · 실패해도 입장은 그대로)');
await okAsync('알림 문구: 👋 새 방문자 입장 · N번 골목 · 닉네임 (현재 N명)', async () => {
  assert.equal(joinAlertText({ room: '1', name: '민들레', count: 3 }), '👋 새 방문자 입장 · 1번 골목 · 민들레 (현재 3명)');
  assert.equal(joinAlertText({ room: 120, name: '  ', count: 0 }), '👋 새 방문자 입장 · 99번 골목 · 조용한 손님 (현재 1명)');
  assert.equal(joinAlertText({}).includes('\n'), false, '한 줄이어야 함');
});
await okAsync('같은 clientId 는 60초 안에 다시 알리지 않음 · 다른 사람은 바로 알림', async () => {
  const t0 = 1_000_000;
  const a = nextJoinLog(null, 'c-1', t0);
  assert.equal(a.alert, true);
  const b = nextJoinLog(a.log, 'c-1', t0 + 30_000);
  assert.equal(b.alert, false, '30초 뒤 새로고침은 조용히');
  const c = nextJoinLog(b.log, 'c-2', t0 + 31_000);
  assert.equal(c.alert, true, '다른 사람은 바로 알림');
  const d = nextJoinLog(c.log, 'c-1', t0 + 61_000);
  assert.equal(d.alert, true, '60초가 지나면 다시 알림');
});
await okAsync('오래된 입장 기록은 24시간 뒤 정리 · 기록은 500개까지만', async () => {
  const t0 = 5_000_000;
  const old = { 'c-old': t0 - 25 * 3600 * 1000 };
  const r = nextJoinLog(old, 'c-new', t0);
  assert.equal(old['c-old'] in r.log, false, '24시간 지난 기록은 버린다');
  assert.equal(r.log['c-new'], t0);
  const many = {};
  for (let i = 0; i < 520; i++) many['p' + i] = t0 - i;
  const capped = nextJoinLog(many, 'p-new', t0 + 1);
  assert.ok(Object.keys(capped.log).length <= 500, '보관은 500개 이하');
});
await okAsync('관리자 chat_id 로 발송 · 같은 ID 는 한 번만 · 토큰 없으면 조용히 건너뜀', async () => {
  const rec = tgRecorder();
  try {
    const env = { TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '111, 222,111' };
    const cc = ctx();
    assert.equal(notifyJoin(env, cc, { room: 2, name: '민들레', count: 1 }), 2);
    await Promise.all(cc.pending);
    const tg = tgOnly(rec.calls);
    assert.equal(tg.length, 2);
    assert.deepEqual(tg.map((x) => x.body.chat_id).sort(), ['111', '222']);
    tg.forEach((x) => {
      assert.equal(x.body.text, '👋 새 방문자 입장 · 2번 골목 · 민들레 (현재 1명)');
      assert.equal(x.body.disable_web_page_preview, true);
    });
    assert.equal(notifyJoin({}, ctx(), { room: 1, name: 'x', count: 1 }), 0, '토큰 없으면 0');
    assert.equal(notifyJoin({ TELEGRAM_BOT_TOKEN: 'T' }, ctx(), { room: 1, name: 'x', count: 1 }), 0, 'chat_id 없으면 0');
  } finally { rec.restore(); }
});
await okAsync('VillageRoom.alertJoin: 첫 입장만 발송, 60초 안 재입장은 저장소 기록으로 무시', async () => {
  const rec = tgRecorder();
  try {
    const storage = new MemStorage();
    const env = { TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '900' };
    const room = new VillageRoom({
      storage, getWebSockets: () => [], waitUntil: (p) => p.catch(() => {}),
    }, env);
    room.peers.set('ws-a', { id: 'ws-a', name: '민들레', state: null });
    assert.equal(await room.alertJoin('c-a', '민들레', 3), true);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(await room.alertJoin('c-a', '민들레', 3), false, '같은 clientId 60초 중복 방지');
    await new Promise((r) => setTimeout(r, 10));
    const tg = tgOnly(rec.calls);
    assert.equal(tg.length, 1);
    assert.match(tg[0].body.text, /^👋 새 방문자 입장 · 3번 골목 · 민들레 \(현재 1명\)$/);
    const log = await storage.get('joinlog');
    assert.ok(log && log['c-a'], '입장 기록이 방 저장소에 남는다');
  } finally { rec.restore(); }
});

console.log('\n[9-2] 화면 복귀 재접속 — 재입장(rejoin) 10분 조용히 · 핑/퐁');
await okAsync('rejoin=1 로 다시 붙으면 10분 안에는 알림 없음 · 10분이 지나면 다시 알림', async () => {
  const rec = tgRecorder();
  try {
    const storage = new MemStorage();
    const env = { TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '901' };
    const room = new VillageRoom({ storage, getWebSockets: () => [], waitUntil: (p) => p.catch(() => {}) }, env);
    room.peers.set('ws-b', { id: 'ws-b', name: '민들레', state: null });
    assert.equal(await room.alertJoin('c-r', '민들레', 1, false), true, '처음 입장은 알림');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(await room.alertJoin('c-r', '민들레', 1, true), false, '3분 뒤 재입장(rejoin)은 조용히');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(tgOnly(rec.calls).length, 1, '알림은 처음 한 번만');
    /* 10분 넘게 지난 뒤 재입장은 새로 알림 */
    const old = Date.now() - 11 * 60 * 1000;
    await storage.put('joinlog', { 'c-r': old });
    assert.equal(await room.alertJoin('c-r', '민들레', 1, true), true, '10분 지난 재입장은 알림');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(tgOnly(rec.calls).length, 2);
  } finally { rec.restore(); }
});
await okAsync('핑을 보내면 퐁으로 답한다 (죽은 소켓 판별용)', async () => {
  const sent = [];
  const fakeWs = { send: (t) => sent.push(t), serializeAttachment: () => {}, deserializeAttachment: () => ({}) };
  const room = new VillageRoom({ storage: new MemStorage(), getWebSockets: () => [], waitUntil: () => {} }, {});
  room.peers.set(fakeWs, { id: 'p1', name: '민들레', state: null });
  await room.webSocketMessage(fakeWs, JSON.stringify({ type: 'ping', at: 123 }));
  assert.equal(sent.length, 1);
  const msg = JSON.parse(sent[0]);
  assert.equal(msg.type, 'pong');
  assert.equal(typeof msg.at, 'number');
  await room.webSocketMessage(fakeWs, JSON.stringify({ type: 'ping' }).slice(0, 0) + '{}');
  assert.equal(sent.length, 1, 'type 이 없는 메시지는 무시');
});

await okAsync('얼굴 사진 썸네일: 같은 방 사람에게만 전달 · 형식·크기 검사', async () => {
  const room = new VillageRoom({ storage: new MemStorage(), getWebSockets: () => [], waitUntil: () => {} }, {});
  const sentA = [], sentB = [];
  const a = { send: (t) => sentA.push(t), serializeAttachment: () => {}, deserializeAttachment: () => ({}) };
  const b = { send: (t) => sentB.push(t), serializeAttachment: () => {}, deserializeAttachment: () => ({}) };
  room.peers.set(a, { id: 'A', name: '가', state: null });
  room.peers.set(b, { id: 'B', name: '나', state: null });
  const face = 'data:image/jpeg;base64,' + 'A'.repeat(2000);
  await room.webSocketMessage(a, JSON.stringify({ type: 'face', face }));
  assert.equal(sentA.length, 0, '보낸 사람에게는 돌려주지 않는다');
  assert.equal(sentB.length, 1);
  const msg = JSON.parse(sentB[0]);
  assert.equal(msg.type, 'face');
  assert.equal(msg.id, 'A');
  assert.equal(msg.face, face);
  assert.equal(room.peers.get(a).face, face);
  await room.webSocketMessage(a, JSON.stringify({ type: 'face', face: 'data:text/html;base64,AAAA' }));
  await room.webSocketMessage(a, JSON.stringify({ type: 'face', face: 'data:image/jpeg;base64,' + 'A'.repeat(7000) }));
  assert.equal(sentB.length, 1, 'html·너무 큰 사진은 무시');
  /* 사진을 빼면 빈 값으로 다른 사람 화면에서도 지운다 */
  await room.webSocketMessage(a, JSON.stringify({ type: 'face', face: '' }));
  assert.equal(sentB.length, 2);
  assert.equal(JSON.parse(sentB[1]).face, '');
  assert.equal(room.peers.get(a).face, '');
});

console.log('\n[10] 불편해요 피드백 — 저장 · 관리자 조회 · 상태/삭제 · 알림');
let fbId = '';
await okAsync('내용도 종류도 없으면 400 (빈 신고 거절)', async () => {
  const box = makeEnv({ ADMIN_PASSWORD: 'test-pw-1234' });
  const r = await api(box.env, ctx(), '/api/feedback', { method: 'POST', body: { kind: 'bug', message: '   ', clientId: 'c-fb' } });
  assert.equal(r.status, 400);
  assert.equal((await jsonOf(r)).ok, false);
});
await okAsync('접수 → FB 접수번호 · 서버 저장 · 텔레그램 1건', async () => {
  const rec = tgRecorder();
  try {
    const box = makeEnv({
      ADMIN_PASSWORD: 'test-pw-1234', TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '555',
      PUBLIC_BASE_URL: 'https://unse-maeul.test',
    });
    const cc = ctx();
    const r = await api(box.env, cc, '/api/feedback', {
      method: 'POST',
      headers: { 'user-agent': 'Mozilla/5.0 Test' },
      body: {
        kind: 'bug', category: '버튼이 안 눌려요', message: '손금 사진에서 안내선이 왼쪽으로 밀려요',
        nickname: '민들레', room: 3, lang: 'ko', pageName: '손금 보기',
        pageUrl: 'https://unse-maeul.test/?v=palm', clientId: 'c-fb',
      },
    });
    const d = await jsonOf(r);
    assert.equal(r.status, 200);
    assert.equal(d.ok, true);
    assert.match(d.feedback.id, /^FB\d{8}-[A-Z2-9]{4}$/);
    assert.equal(d.feedback.status, '접수완료');
    fbId = d.feedback.id;
    const saved = await box.storage.get('feedback:' + fbId);
    assert.equal(saved.message, '손금 사진에서 안내선이 왼쪽으로 밀려요');
    assert.equal(saved.category, '버튼이 안 눌려요');
    assert.equal(saved.kindLabel, '불편 신고');
    assert.equal(saved.room, 3);
    assert.equal(saved.lang, 'ko');
    assert.equal(saved.pageName, '손금 보기');
    assert.equal(saved.userAgent, 'Mozilla/5.0 Test');
    const list = await box.storage.get('feedbacks');
    assert.equal(list.length, 1);
    assert.equal(list[0].id, fbId);
    await Promise.all(cc.pending);
    const tg = tgOnly(rec.calls);
    assert.equal(tg.length, 1);
    assert.equal(tg[0].body.chat_id, '555');
    const t = tg[0].body.text;
    assert.ok(t.startsWith('💬 새 피드백 · '), t);
    assert.ok(t.includes('구분: 불편 신고 · 버튼이 안 눌려요'));
    assert.ok(t.includes('손금 사진에서 안내선이 왼쪽으로 밀려요'));
    assert.ok(t.includes('화면: 손금 보기 · 3번 골목 · ko'));
    assert.ok(t.includes('접수번호: ' + fbId));
    assert.ok(t.includes('관리자: https://unse-maeul.test/admin'));
  } finally { rec.restore(); }
});
await okAsync('제안(idea)·종류만 골라도 접수 · javascript: 주소는 버린다', async () => {
  const box = makeEnv({ ADMIN_PASSWORD: 'pw' });
  const d = await jsonOf(await api(box.env, ctx(), '/api/feedback', {
    method: 'POST', body: { kind: 'idea', category: '마을 꾸미기', message: '', pageUrl: 'javascript:alert(1)', clientId: 'c-fb-idea' },
  }));
  assert.equal(d.ok, true);
  const saved = await box.storage.get('feedback:' + d.feedback.id);
  assert.equal(saved.kind, 'idea');
  assert.equal(saved.kindLabel, '함께 만들기 제안');
  assert.equal(saved.pageUrl, '', 'http(s) 아닌 주소는 저장하지 않는다');
});
await okAsync('관리자 조회: 비밀번호 필요 · 미확인 건수 · 목록', async () => {
  const box = makeEnv({ ADMIN_PASSWORD: 'test-pw-1234' });
  await api(box.env, ctx(), '/api/feedback', { method: 'POST', body: { kind: 'bug', category: '느리거나 깜빡여요', message: '첫 화면이 느려요', clientId: 'c-fb-2' } });
  const no = await api(box.env, ctx(), '/api/admin/feedback');
  assert.equal(no.status, 401);
  const r = await api(box.env, ctx(), '/api/admin/feedback', { headers: { 'x-admin-password': 'test-pw-1234' } });
  const d = await jsonOf(r);
  assert.equal(r.status, 200);
  assert.equal(d.ok, true);
  assert.equal(d.counts.feedback, 1);
  assert.equal(d.counts.feedbackNew, 1);
  assert.equal(d.feedbacks[0].message, '첫 화면이 느려요');
});
await okAsync('상태 변경 접수완료 → 확인완료 (미확인 0) · 잘못된 값은 400', async () => {
  const box = makeEnv({ ADMIN_PASSWORD: 'test-pw-1234' });
  const made = await jsonOf(await api(box.env, ctx(), '/api/feedback', { method: 'POST', body: { kind: 'bug', message: '버튼이 안 눌려요', clientId: 'c-fb-3' } }));
  const id = made.feedback.id;
  const r = await api(box.env, ctx(), '/api/admin/feedback/status', {
    method: 'POST', headers: { 'x-admin-password': 'test-pw-1234' }, body: { id, status: '확인완료' },
  });
  assert.equal(r.status, 200);
  const after = await jsonOf(await api(box.env, ctx(), '/api/admin/feedback', { headers: { 'x-admin-password': 'test-pw-1234' } }));
  assert.equal(after.feedbacks[0].status, '확인완료');
  assert.equal(after.counts.feedbackNew, 0);
  const bad = await api(box.env, ctx(), '/api/admin/feedback/status', {
    method: 'POST', headers: { 'x-admin-password': 'test-pw-1234' }, body: { id, status: '보류' },
  });
  assert.equal(bad.status, 400);
  const missing = await api(box.env, ctx(), '/api/admin/feedback/status', {
    method: 'POST', headers: { 'x-admin-password': 'test-pw-1234' }, body: { id: 'FB20261213-ZZZZ', status: '확인완료' },
  });
  assert.equal(missing.status, 404);
  const unauthorized = await api(box.env, ctx(), '/api/admin/feedback/status', { method: 'POST', body: { id, status: '확인완료' } });
  assert.equal(unauthorized.status, 401);
});
await okAsync('관리자가 한 건 지우기 (스팸·검증용 정리) · 없는 번호는 404', async () => {
  const box = makeEnv({ ADMIN_PASSWORD: 'test-pw-1234' });
  const made = await jsonOf(await api(box.env, ctx(), '/api/feedback', { method: 'POST', body: { kind: 'bug', message: '지울 테스트', clientId: 'c-fb-del' } }));
  const id = made.feedback.id;
  const r = await api(box.env, ctx(), '/api/admin/feedback/delete', {
    method: 'POST', headers: { 'x-admin-password': 'test-pw-1234' }, body: { id },
  });
  assert.equal(r.status, 200);
  assert.equal(await box.storage.get('feedback:' + id), undefined);
  const after = await jsonOf(await api(box.env, ctx(), '/api/admin/feedback', { headers: { 'x-admin-password': 'test-pw-1234' } }));
  assert.equal(after.feedbacks.length, 0);
  const again = await api(box.env, ctx(), '/api/admin/feedback/delete', {
    method: 'POST', headers: { 'x-admin-password': 'test-pw-1234' }, body: { id },
  });
  assert.equal(again.status, 404);
});
await okAsync('같은 브라우저 10분에 12건까지만 (13번째는 429)', async () => {
  const box = makeEnv({ ADMIN_PASSWORD: 'pw' });
  const cc = ctx();
  for (let i = 0; i < 12; i++) {
    const d = await jsonOf(await api(box.env, cc, '/api/feedback', { method: 'POST', body: { kind: 'bug', message: '연속 ' + i, clientId: 'c-flood' } }));
    assert.equal(d.ok, true, 'i=' + i);
  }
  const r = await api(box.env, cc, '/api/feedback', { method: 'POST', body: { kind: 'bug', message: '13번째', clientId: 'c-flood' } });
  assert.equal(r.status, 429);
  const other = await jsonOf(await api(box.env, cc, '/api/feedback', { method: 'POST', body: { kind: 'bug', message: '다른 사람', clientId: 'c-other' } }));
  assert.equal(other.ok, true, '다른 브라우저는 영향 없음');
});
await okAsync('/admin 페이지에 피드백 탭·목록·지우기가 있고 접수 API 경로를 쓴다', async () => {
  const box = makeEnv({ ADMIN_PASSWORD: 'test-pw-1234' });
  const html = await (await api(box.env, ctx(), '/admin')).text();
  assert.ok(html.includes('불편해요 피드백'));
  assert.ok(html.includes('id="tabFeedback"'));
  assert.ok(html.includes('/api/admin/feedback'));
  assert.ok(html.includes('/api/admin/feedback/status'));
  assert.ok(html.includes('/api/admin/feedback/delete'));
  assert.ok(html.includes('data-fb-del'));
  assert.ok(html.includes('새 피드백 (미확인)'));
});
await okAsync('health: feedback / joinAlerts 표시', async () => {
  const box = makeEnv({ TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_ADMIN_CHAT_ID: '1' });
  const d = await jsonOf(await api(box.env, ctx(), '/api/health'));
  assert.equal(d.feedback, true);
  assert.equal(d.joinAlerts, true);
  const none = await jsonOf(await api(makeEnv().env, ctx(), '/api/health'));
  assert.equal(none.joinAlerts, false);
});

console.log('\n[11] 관리자 페이지 인라인 스크립트 문법 · 비밀번호 유출 방지');
await okAsync('/admin 인라인 스크립트가 문법 오류 없이 파싱된다', async () => {
  const m = ADMIN_HTML.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, '인라인 스크립트가 있어야 해요');
  new Function(m[1]); // 문법 오류면 throw
  assert.ok(m[1].includes('deleteFeedback'));
  assert.ok(m[1].includes('feedbackRow'));
});
await okAsync('피드백 상태 버튼은 접수완료/확인완료이고 row.id 를 쓴다', async () => {
  const m = ADMIN_HTML.match(/<script>([\s\S]*?)<\/script>/);
  const js = m[1];
  assert.ok(js.includes("kind === 'feedback' ? ['접수완료', '확인완료']"), '피드백 상태 목록');
  assert.ok(js.includes('row.orderNo || row.id'), '피드백은 id 로 상태를 바꿔야 해요');
});
await okAsync('로그인 폼은 JS 가 깨져도 GET 으로 비밀번호를 URL 에 남기지 않는다', async () => {
  assert.ok(/<form id="loginForm"[^>]*onsubmit="return false"/.test(ADMIN_HTML));
});

console.log('\n' + (failed === 0 ? '✅ ALL PASSED' : '❌ FAILED') + ' — ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
