/* 운세마을 AI 사주 리포트 테스트 (Node 18+ / 의존성 없음)
 *
 *   node server/test/report.test.mjs      (npm test 에 포함)
 *
 * 확인 범위
 * - /api/health 에 AI 리포트 3종(1,900 / 2,900 / 4,900)과 '전문가 상담 비활성' 표시
 * - 무료 미리보기: 정상/잘못된 생년월일, 시간 모름, 같은 입력이면 같은 미리보기
 * - 주문: 동의 체크 없으면 거절, 금액은 서버 고정(클라이언트 금액 무시), 입문(1,900)은 첫 결제 1회만
 * - 결제 승인(Mock) → RP 접수번호 · 리포트 즉시 생성 · 재열람 30일 · 중복 confirm 은 같은 리포트
 * - 다시 보기: 접수번호+열람키, 틀린 키 403, 기간 만료 410, clientId 목록
 * - 관리자 주문 목록에 리포트 포함
 * - 결제 returnUrl 리다이렉트에 reportOrder/rk 포함
 * - 결제 알림(텔레그램) 1건 · 상품명 형식
 */
import assert from 'node:assert/strict';
import worker, { Ledger } from '../src/index.js';
import { REPORT_PRODUCTS, REPORT_KEEP_DAYS, REPORT_MIN_AGE, buildPreview, buildReport, normalizeBirth, ageAt, isUnderMinAge } from '../src/report.js';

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
function makeEnv(over = {}) {
  const storage = new MemStorage();
  const doPending = [];
  const ledger = new Ledger({ storage, waitUntil: (p) => { doPending.push(p); } }, over);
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
      get: () => ({ fetch: async (u) => { roomHits.push(String(u)); return new Response('{"ok":true}', { status: 200 }); } }),
    },
    ...over,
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

/* 1984-07-02 09:30 — lunar-javascript(Solar.fromYmdHms→getEightChar) 실제 값: 甲子 庚午 丁酉 乙巳 */
const BIRTH = {
  name: '테스트손님', gender: 'm', cal: 'solar',
  solar: { y: 1984, m: 7, d: 2, h: 9, mi: 30 },
  pillars: { year: ['갑', '자'], month: ['경', '오'], day: ['정', '유'], hour: ['을', '사'] },
  question: '올해 이직해도 될까요',
};
const BIRTH_NO_TIME = {
  name: '시간모름', gender: 'f', cal: 'solar',
  solar: { y: 1996, m: 2, d: 24, h: null, mi: null },
  pillars: { year: ['병', '자'], month: ['경', '인'], day: ['계', '미'], hour: null },
};

console.log('\n[0] 상품·상태 기본값');
await okAsync('health: AI 리포트 3종 가격(1,900/2,900/4,900) · 재열람 30일 · 전문가 상담 비활성', async () => {
  const d = await jsonOf(await api(makeEnv().env, ctx(), '/api/health'));
  assert.equal(d.ok, true);
  assert.equal(d.aiReports, true);
  assert.equal(d.reportKeepDays, 30);
  assert.equal(d.expertConsult, false, '전문가 상담은 기본 비활성');
  assert.equal(d.products['ai-report-light'].amount, 1900);
  assert.equal(d.products['ai-report-basic'].amount, 2900);
  assert.equal(d.products['ai-report-full'].amount, 4900);
  assert.equal(d.products['expert-ticket'], undefined, '전문상담가 이용권은 내렸다');
  assert.equal(d.reportMinAge, 14, '만 14세 미만 이용 제한');
  assert.equal(d.products['ai-report-light'].firstOnly, true);
  assert.match(d.products['ai-report-light'].name, /첫 결제 1회 한정/);
  assert.match(d.products['ai-report-light'].goodsName, /첫 결제 1회 한정/);
});
await okAsync('전문가 상담 주문은 기본값에서 410 (금지업종 대응)', async () => {
  const r = await api(makeEnv().env, ctx(), '/api/payments/prepare', {
    method: 'POST', body: { productId: 'expert_consult', field: '타로', minutes: 10, modes: ['채팅 상담'], applicantName: 'a', phone: '01000000000', topic: 'b', clientId: 'c-x' },
  });
  assert.equal(r.status, 410);
  assert.match((await jsonOf(r)).error, /AI 사주 리포트/);
});
await okAsync('리포트 엔진: 같은 생년월일시는 같은 미리보기(미리보기와 본문이 어긋나지 않게)', async () => {
  const b1 = normalizeBirth(BIRTH), b2 = normalizeBirth(BIRTH);
  assert.deepEqual(buildPreview(b1), buildPreview(b2));
  const p = buildPreview(b1);
  assert.equal(p.pillars.length, 4);
  assert.equal(p.animal, '쥐');
  assert.equal(p.five.목 + p.five.화 + p.five.토 + p.five.금 + p.five.수, 8);
  assert.ok(p.lockedTitles.length >= 2);
  assert.ok(p.summary.length > 40);
});

console.log('\n[1] 무료 미리보기 API');
await okAsync('정상 생년월일 → 사주 원국·오행·총평', async () => {
  const d = await jsonOf(await api(makeEnv().env, ctx(), '/api/reports/preview', { method: 'POST', body: { birth: BIRTH, privacyConsent: true } }));
  assert.equal(d.ok, true);
  assert.equal(d.preview.pillars.length, 4);
  assert.ok(d.preview.headline.includes('사주'));
  assert.equal(d.keepDays, 30, '미리보기 응답에도 보관 기간 30일이 실린다');
});
await okAsync('시간 모름 → 세 기둥으로 미리보기 (시주 없음)', async () => {
  const d = await jsonOf(await api(makeEnv().env, ctx(), '/api/reports/preview', { method: 'POST', body: { birth: BIRTH_NO_TIME, privacyConsent: true } }));
  assert.equal(d.ok, true);
  assert.equal(d.preview.pillars.length, 3);
});
await okAsync('생년월일시 수집·이용 동의(입력 화면) 없으면 미리보기 400', async () => {
  const r = await api(makeEnv().env, ctx(), '/api/reports/preview', { method: 'POST', body: { birth: BIRTH } });
  assert.equal(r.status, 400);
  const d = await jsonOf(r);
  assert.equal(d.code, 'PRIVACY_CONSENT_REQUIRED');
  assert.match(d.error, /수집·이용 동의/);
});
await okAsync('만 14세 미만은 미리보기·주문 모두 막힌다 (개인정보보호법 제22조의2)', async () => {
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  const y = now.getUTCFullYear() - 10;
  const withTime = (s) => s < 10 ? '0' + s : String(s);
  const child = {
    name: '아이', gender: '', cal: 'solar',
    solar: { y, m: 1, d: 1, h: null, mi: null },
    pillars: { year: ['갑', '자'], month: ['병', '인'], day: ['무', '진'], hour: null },
  };
  assert.equal(isUnderMinAge({ y, m: 1, d: 1 }), true);
  assert.equal(isUnderMinAge({ y: 1984, m: 7, d: 2 }), false);
  assert.equal(REPORT_MIN_AGE, 14);
  const r = await api(makeEnv().env, ctx(), '/api/reports/preview', { method: 'POST', body: { birth: child, privacyConsent: true } });
  assert.equal(r.status, 400);
  const d = await jsonOf(r);
  assert.equal(d.code, 'UNDER_14');
  assert.match(d.error, /만 14세 미만/);
  const r2 = await api(makeEnv().env, ctx(), '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-kid', consent: true, privacyConsent: true, birth: child },
  });
  assert.equal(r2.status, 400);
  assert.equal((await jsonOf(r2)).code, 'UNDER_14');
});
await okAsync('잘못된 날짜·간지는 400', async () => {
  const bad = [
    { ...BIRTH, solar: { y: 1984, m: 2, d: 31, h: 9, mi: 0 } },
    { ...BIRTH, solar: { y: 1800, m: 1, d: 1 } },
    { ...BIRTH, pillars: { year: ['갑'], month: ['신', '미'], day: ['경', '신'] } },
    { ...BIRTH, pillars: { year: ['갑', '자'], month: ['신', '미'], day: ['경', '신'], hour: ['신', '사'] }, solar: { y: 1984, m: 7, d: 2, h: 9, mi: 0 } },
  ];
  for (const b of bad.slice(0, 3)) {
    const r = await api(makeEnv().env, ctx(), '/api/reports/preview', { method: 'POST', body: { birth: b, privacyConsent: true } });
    assert.equal(r.status, 400, JSON.stringify(b.solar));
  }
});

console.log('\n[2] 주문 — 동의·금액·첫 결제 1회');
let envBox, c, orderId, reportNo, reportKey, paidReport;
await okAsync('동의 체크 없으면 400', async () => {
  envBox = makeEnv({ ADMIN_PASSWORD: 'pw' });
  c = ctx();
  const r = await api(envBox.env, c, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-1', birth: BIRTH },
  });
  assert.equal(r.status, 400);
  assert.match((await jsonOf(r)).error, /동의/);
});
await okAsync('청약철회 동의(결제 화면) 없으면 400 · 생년월일시 수집·이용 동의 없으면 400', async () => {
  const r1 = await api(envBox.env, c, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-1', privacyConsent: true, birth: BIRTH },
  });
  assert.equal(r1.status, 400);
  assert.equal((await jsonOf(r1)).code, 'CONSENT_REQUIRED');
  const r2 = await api(envBox.env, c, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-1', consent: true, birth: BIRTH },
  });
  assert.equal(r2.status, 400);
  assert.equal((await jsonOf(r2)).code, 'PRIVACY_CONSENT_REQUIRED');
});
await okAsync('생년월일이 없으면 400', async () => {
  const r = await api(envBox.env, c, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-1', consent: true, privacyConsent: true },
  });
  assert.equal(r.status, 400);
});
await okAsync('기본 2,900원 — 클라이언트가 보낸 금액(100원)은 무시', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-1', consent: true, privacyConsent: true, birth: BIRTH, amount: 100 },
  }));
  assert.equal(d.ok, true);
  assert.equal(d.amount, 2900);
  assert.match(d.goodsName, /기본/);
  assert.equal(d.mock, true);
  assert.equal(d.preview.pillars.length, 4, '주문 응답에도 미리보기가 함께 온다');
  orderId = d.orderId;
});

console.log('\n[3] 승인 → RP 접수번호 · 즉시 생성 · 재열람 30일');
await okAsync('confirm(Mock) → 리포트 본문·열람키·RP 번호', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/payments/confirm', {
    method: 'POST', body: { orderId, clientId: 'c-1', room: 1, mock: true },
  }));
  assert.equal(d.ok, true);
  assert.ok(d.report, '결제 직후 리포트가 온다');
  assert.match(d.report.orderNo, /^RP\d{8}-[A-Z2-9]{4}$/);
  assert.equal(d.report.tier, 'basic');
  assert.equal(d.report.amount, 2900);
  assert.ok(d.report.sections.length >= 8, '기본은 6영역 + 총평·성격·실천');
  assert.equal(d.report.keepDays, 30);
  assert.equal(d.report.expiresAt - d.report.createdAt, 30 * 24 * 3600 * 1000);
  assert.match(d.reportKey, /^[0-9a-f]{24}$/);
  assert.ok(d.report.disclaimer.includes('확정적으로 예측하지 않'));
  reportNo = d.report.orderNo;
  reportKey = d.reportKey;
  paidReport = d.report;
});
await okAsync('리포트 본문에 금액·상품명이 붙고, 결제 전 미리보기 문장과 이어진다', async () => {
  assert.equal(paidReport.productName, 'AI 사주 리포트 · 기본');
  assert.equal(paidReport.sections[0].title, '총평');
  const preview = buildPreview(normalizeBirth(BIRTH));
  assert.equal(paidReport.sections[0].paragraphs[0], preview.summary, '미리보기 총평 = 결제 후 총평 첫 문단');
});
await okAsync('중복 confirm → 같은 리포트를 다시 주지 않고 그대로 반환', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/payments/confirm', {
    method: 'POST', body: { orderId, clientId: 'c-1', room: 1, mock: true },
  }));
  assert.equal(d.ok, true);
  assert.equal(d.alreadyPaid, true);
  assert.equal(d.report.orderNo, reportNo);
  assert.equal(d.reportKey, reportKey);
});
await okAsync('입문(1,900)은 첫 결제 1회만 — 이미 산 브라우저는 409', async () => {
  const r = await api(envBox.env, c, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-light', clientId: 'c-1', consent: true, privacyConsent: true, birth: BIRTH },
  });
  assert.equal(r.status, 409);
  const d = await jsonOf(r);
  assert.equal(d.code, 'FIRST_ONLY_USED');
  assert.match(d.error, /2,900/);
  assert.match(d.error, /첫 결제 1회 한정/);
});
await okAsync('다른 브라우저는 입문 1,900원 구매 가능', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-light', clientId: 'c-2', consent: true, privacyConsent: true, birth: BIRTH_NO_TIME },
  }));
  assert.equal(d.ok, true);
  assert.equal(d.amount, 1900);
  const conf = await jsonOf(await api(envBox.env, c, '/api/payments/confirm', {
    method: 'POST', body: { orderId: d.orderId, clientId: 'c-2', room: 1, mock: true },
  }));
  assert.equal(conf.report.tier, 'light');
  assert.equal(conf.report.sections.length, 2, '입문은 총평·성격만');
});

console.log('\n[4] 다시 보기 · 마이페이지 목록');
await okAsync('접수번호 + 열람키 → 리포트 그대로', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/reports?orderNo=' + reportNo + '&rk=' + reportKey));
  assert.equal(d.ok, true);
  assert.equal(d.report.orderNo, reportNo);
  assert.equal(d.report.sections[0].paragraphs[0], paidReport.sections[0].paragraphs[0]);
});
await okAsync('열람키가 틀리면 403', async () => {
  const r = await api(envBox.env, c, '/api/reports?orderNo=' + reportNo + '&rk=deadbeefdeadbeefdeadbeef');
  assert.equal(r.status, 403);
});
await okAsync('없는 접수번호는 404', async () => {
  const r = await api(envBox.env, c, '/api/reports?orderNo=RP20260101-ZZZZ&rk=x');
  assert.equal(r.status, 404);
});
await okAsync('clientId 목록 — 내 것만, 만료 여부 포함', async () => {
  const d = await jsonOf(await api(envBox.env, c, '/api/reports?clientId=c-1'));
  assert.equal(d.ok, true);
  assert.equal(d.count, 1);
  assert.equal(d.items[0].orderNo, reportNo);
  assert.equal(d.items[0].expired, false);
  assert.equal(d.items[0].reportKey, reportKey);
  const other = await jsonOf(await api(envBox.env, c, '/api/reports?clientId=nobody'));
  assert.equal(other.count, 0);
});
await okAsync('30일이 지나면 410 EXPIRED', async () => {
  const box = makeEnv();
  const cc = ctx();
  const prep = await jsonOf(await api(box.env, cc, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-full', clientId: 'c-3', consent: true, privacyConsent: true, birth: BIRTH },
  }));
  const paid = await jsonOf(await api(box.env, cc, '/api/payments/confirm', {
    method: 'POST', body: { orderId: prep.orderId, clientId: 'c-3', mock: true },
  }));
  const entry = await box.storage.get('report:' + paid.report.orderNo);
  entry.report.expiresAt = Date.now() - 1000;
  await box.storage.put('report:' + paid.report.orderNo, entry);
  const r = await api(box.env, cc, '/api/reports?orderNo=' + paid.report.orderNo + '&rk=' + paid.reportKey);
  assert.equal(r.status, 410);
  const d = await jsonOf(r);
  assert.equal(d.code, 'EXPIRED');
  assert.ok(d.summary.orderNo);
});
await okAsync('보관 30일이 지난 리포트는 새 주문 때 서버에서 실제로 삭제된다', async () => {
  const box = makeEnv();
  const cc = ctx();
  const prep = await jsonOf(await api(box.env, cc, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-full', clientId: 'c-p1', consent: true, privacyConsent: true, birth: BIRTH },
  }));
  const paid = await jsonOf(await api(box.env, cc, '/api/payments/confirm', {
    method: 'POST', body: { orderId: prep.orderId, clientId: 'c-p1', mock: true },
  }));
  const entry = await box.storage.get('report:' + paid.report.orderNo);
  entry.report.expiresAt = Date.now() - 1000;
  await box.storage.put('report:' + paid.report.orderNo, entry);
  const prep2 = await jsonOf(await api(box.env, cc, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-p2', consent: true, privacyConsent: true, birth: BIRTH_NO_TIME },
  }));
  assert.equal(prep2.ok, true);
  assert.equal(await box.storage.get('report:' + paid.report.orderNo), undefined, '만료된 리포트 본문(생년월일시 포함)이 삭제된다');
  const list = (await box.storage.get('reports')) || [];
  assert.ok(!list.some((r) => r.orderNo === paid.report.orderNo), '목록에서도 빠진다');
});
await okAsync('결제가 끝나면 주문 레코드에 생년월일시 원본을 남기지 않는다', async () => {
  const box = makeEnv();
  const cc = ctx();
  const prep = await jsonOf(await api(box.env, cc, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-scrub', consent: true, privacyConsent: true, birth: BIRTH },
  }));
  assert.ok(box.storage.map.get('order:' + prep.orderId).report.birth, '결제 전에는 주문에 생년월일시가 있다');
  await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: prep.orderId, clientId: 'c-scrub', mock: true } });
  const order = box.storage.map.get('order:' + prep.orderId);
  assert.equal(order.report.birth, undefined, '결제 후 주문 레코드에서 생년월일시를 지운다');
  assert.equal(order.status, 'paid');
});

console.log('\n[5] 관리자 주문 목록 · 상태');
await okAsync('관리자 목록에 리포트가 들어온다 (금액·문의)', async () => {
  const r = await api(envBox.env, c, '/api/admin/orders', { headers: { 'x-admin-password': 'pw' } });
  const d = await jsonOf(r);
  assert.equal(r.status, 200);
  assert.equal(d.counts.reports, 2, 'c-1 기본 + c-2 입문');
  const one = d.reports.find((x) => x.orderNo === reportNo);
  assert.equal(one.amount, 2900);
  assert.ok(String(one.birthText).includes('1984'));
  assert.equal(one.question, '올해 이직해도 될까요');
});

console.log('\n[6] 결제창 returnUrl 리다이렉트 · 알림');
await okAsync('/api/payments/return → /?paid=…&reportOrder=RP…&rk=…#report', async () => {
  const box = makeEnv({ NICEPAY_CLIENT_KEY: 'ck_test', NICEPAY_SECRET_KEY: 'sk_test' });
  const cc = ctx();
  const prep = await jsonOf(await api(box.env, cc, '/api/payments/prepare', {
    method: 'POST', body: { productId: 'ai-report-full', clientId: 'c-9', consent: true, privacyConsent: true, birth: BIRTH },
  }));
  assert.equal(prep.mock, false);
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const url = String(u);
    if (url.startsWith('https://api.nicepay.co.kr/v1/payments/')) {
      const sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ resultCode: '0000', status: 'paid', orderId: prep.orderId, amount: sent.amount }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200 });
  };
  try {
    const res = await worker.fetch(new Request(ORIGIN + '/api/payments/return?tid=T1&orderId=' + encodeURIComponent(prep.orderId), { method: 'GET' }), box.env, cc);
    assert.equal(res.status, 302);
    const loc = res.headers.get('location');
    assert.match(loc, /reportOrder=RP/);
    assert.match(loc, /rk=[0-9a-f]{24}/);
    assert.match(loc, /#report$/);
  } finally { globalThis.fetch = orig; }
});
await okAsync('리포트 결제 → 관리자 텔레그램 1건 · 구분은 AI 사주 리포트', async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    calls.push({ url: String(u), body: init && init.body ? JSON.parse(init.body) : null });
    return new Response('{"ok":true}', { status: 200 });
  };
  try {
    const box = makeEnv({ TELEGRAM_BOT_TOKEN: '123:TEST', TELEGRAM_ADMIN_CHAT_ID: '111' });
    const cc = ctx();
    const prep = await jsonOf(await api(box.env, cc, '/api/payments/prepare', {
      method: 'POST', body: { productId: 'ai-report-basic', clientId: 'c-7', consent: true, privacyConsent: true, birth: BIRTH },
    }));
    await api(box.env, cc, '/api/payments/confirm', { method: 'POST', body: { orderId: prep.orderId, clientId: 'c-7', mock: true } });
    await Promise.all([...cc.pending, ...box.doPending]);
    const tg = calls.filter((x) => x.url.startsWith('https://api.telegram.org/'));
    assert.equal(tg.length, 1);
    const text = tg[0].body.text;
    assert.ok(text.includes('구분: AI 사주 리포트'));
    assert.ok(text.includes('상품: AI 사주 리포트 · 기본'));
    assert.ok(text.includes('결제 금액: 2,900원'));
    assert.ok(text.includes('접수번호: RP'));
  } finally { globalThis.fetch = orig; }
});

console.log('\n' + (failed === 0 ? '✅ ALL PASSED' : '❌ FAILED') + ' — ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
