/* 운세마을 뒤로가기·창 닫기 가드 단위 테스트 (Node 18+ / 의존성 없음)
 *
 *   node server/test/back-guard.test.mjs        (npm test 에 포함)
 *
 * client/network-payment.js 의 가드 코드를 @back-guard-start ~ @back-guard-end 사이에서
 * 그대로 떼어 내, 히스토리·DOM 을 가짜로 둔 환경에서 실제 로직을 실행한다.
 * - 창이 열려 있을 때 뒤로가기 = 그 창만 닫기 (사이트 이탈·연결 끊김 없음)
 * - 창이 없을 때 뒤로가기 1번 = 안내 토스트 + 가드 복구, 2.5초 안에 한 번 더 = 실제 이탈
 * - X·바깥 클릭으로 닫았을 때 남은 히스토리 칸 정리 (칸이 쌓이지 않음)
 * - 입장 전에는 뒤로가기를 막지 않는다
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', '..', 'client', 'network-payment.js'), 'utf8');

const START = '/* @back-guard-start */';
const END = '/* @back-guard-end */';
const a = src.indexOf(START);
const b = src.indexOf(END);
if (a < 0 || b < 0 || b < a) {
  console.error('✗ network-payment.js 에서 가드 구간(@back-guard-start ~ @back-guard-end)을 찾지 못했습니다');
  process.exit(1);
}
const guardSrc = src.slice(a + START.length, b);
const factory = new Function('env', guardSrc + '\nreturn makeBackGuard(env);');

let passed = 0, failed = 0;
async function ok(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}
const tick = () => new Promise((r) => setTimeout(r, 6));

/* ---------- 가짜 환경 ---------- */
function makeClassList(el) {
  const set = new Set();
  return {
    add: (c) => set.add(c),
    remove: (c) => set.delete(c),
    contains: (c) => set.has(c),
    _set: set,
  };
}
function makeEnv({ entered = true, withPrevPage = true } = {}) {
  const ids = ['chanPanel', 'donatePanel', 'setPanel', 'memoPanel', 'reactTray', 'sightCard',
    'dressPanel', 'socialPanel', 'visitorPanel', 'fortunePanel', 'feedbackSheet', 'farewell',
    'reactBtn', 'dressBtn', 'chatBtn'];
  const els = {};
  ids.forEach((id) => { els[id] = { id, classList: makeClassList(id) }; });

  const doc = {
    body: { id: 'body' },
    getElementById: (id) => els[id] || null,
    _els: els,
  };

  /* 히스토리: [이전 페이지, 마을] 에서 시작 (withPrevPage=false 면 마을만) */
  const entries = withPrevPage ? [{ __page: 'prev' }, null] : [null];
  let cursor = entries.length - 1;
  let listener = null;
  const pushes = [];
  const backs = [];
  const hist = {
    get state() { return entries[cursor]; },
    pushState(state) {
      entries.length = cursor + 1;
      entries.push(state);
      cursor = entries.length - 1;
      pushes.push(state);
    },
    back() {
      backs.push(cursor);
      if (cursor <= 0) return;           // 더 갈 곳이 없으면 브라우저도 아무 일도 하지 않는다
      cursor--;
      setTimeout(() => { if (listener) listener({ state: hist.state }); }, 0);
    },
    _cursor: () => cursor,
    _entries: () => entries,
    _len: () => entries.length,
    _pushes: () => pushes,
    _backs: () => backs,
    _setListener: (f) => { listener = f; },
  };

  const toasts = [];
  const observers = [];
  function Observer(cb) { this.cb = cb; observers.push(this); }
  Observer.prototype.observe = function () {};

  const win = {
    addEventListener: (type, f) => { if (type === 'popstate') hist._setListener(f); },
    __fortuneOpen: false,
  };
  /* 원본 index.html 의 닫기 함수를 흉내 낸다 */
  ['closeFortune', 'closeDress', 'closeSocial', 'closeReactTray', 'closeSightCard'].forEach((fn) => {
    win[fn] = () => {
      win[fn]._called = (win[fn]._called || 0) + 1;
      const id = { closeFortune: 'fortunePanel', closeDress: 'dressPanel', closeSocial: 'socialPanel', closeReactTray: 'reactTray', closeSightCard: 'sightCard' }[fn];
      els[id].classList.remove('open');
      if (id === 'fortunePanel') win.__fortuneOpen = false;
    };
  });

  const env = {
    doc, win, history: hist, Observer,
    isEntered: () => entered,
    toast: (m) => toasts.push(m),
    leaveMessage: '한 번 더 뒤로가기 누르면 마을을 나가요',
  };
  return {
    env, els, hist, toasts, doc,
    fire: () => observers.forEach((o) => o.cb && o.cb()),
    setEntered: (v) => { entered = v; },
  };
}
async function open(env, id) { env.els[id].classList.add('open'); env.fire(); await tick(); }
async function closeByApp(env, id) { env.els[id].classList.remove('open'); env.fire(); await tick(); }
async function swap(env, from, to) {
  env.els[from].classList.remove('open'); env.els[to].classList.add('open'); env.fire(); await tick();
}

console.log('\n[1] 창이 없을 때: 입장 후 뒤로가기 1번 = 안내, 2번 = 이탈');
await ok('입장하면 가드 칸 1개가 쌓인다 (창 칸은 0)', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  assert.equal(t.hist.state.__unse, 'unseGuard');
  assert.equal(g.info().layerEntries, 0);
  assert.equal(t.hist._cursor(), 2);
});
await ok('뒤로가기 1번 → 사이트에 그대로, 안내 토스트, 가드 복구', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  t.hist.back();
  await tick();
  assert.deepEqual(t.toasts, ['한 번 더 뒤로가기 누르면 마을을 나가요']);
  assert.equal(t.hist._cursor(), 2, '가드가 다시 쌓여 마을 화면에 머문다');
  assert.equal(t.hist.state.__unse, 'unseGuard');
  assert.equal(g.info().canLeaveInner, true, '2.5초 안이면 다음 번에 나갈 수 있다');
});
await ok('2.5초 안에 한 번 더 → 이전 페이지로 실제 이탈', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  t.hist.back();
  await tick();
  t.hist.back();
  await tick();
  await tick();
  assert.equal(t.hist._cursor(), 0, '이전 페이지로 나간다');
  assert.equal(t.hist.state.__page, 'prev');
});
await ok('2.5초가 지나면 다시 안내부터 (한 번에 나가지 않는다)', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  t.hist.back();
  await tick();
  /* 시간이 지난 상황을 만든다 */
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 5000;
    t.hist.back();
    await tick();
  } finally { Date.now = realNow; }
  assert.equal(t.toasts.length, 2, '다시 안내가 나온다');
  assert.equal(t.hist._cursor(), 2, '여전히 마을에 머문다');
});

console.log('\n[2] 창이 열려 있을 때: 뒤로가기 = 그 창만 닫기 (연결 유지)');
await ok('운세 창을 열면 히스토리 칸이 1개 더 쌓인다', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'fortunePanel');
  assert.equal(t.hist.state.__unse, 'unseLayer');
  assert.equal(g.info().layerEntries, 1);
  assert.deepEqual(g.info().layers, ['fortunePanel']);
});
await ok('뒤로가기 → 운세 창만 닫히고 마을·가드가 그대로', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'fortunePanel');
  t.hist.back();
  await tick();
  assert.equal(t.els.fortunePanel.classList.contains('open'), false, '창이 닫힌다');
  assert.equal(t.env.win.__fortuneOpen, false);
  assert.equal(t.hist.state.__unse, 'unseGuard', '사이트 밖으로 나가지 않는다');
  assert.equal(t.hist._cursor(), 2);
  assert.equal(g.info().layerEntries, 0);
  assert.deepEqual(t.toasts, [], '창만 닫을 때는 안내 토스트가 없다');
});
await ok('창이 닫힌 뒤 한 번 더 뒤로가기 → 안내 (한 번에 이탈하지 않음)', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'fortunePanel');
  t.hist.back();
  await tick();
  t.hist.back();
  await tick();
  assert.equal(t.toasts.length, 1);
  assert.equal(t.hist._cursor(), 2);
});
await ok('패널(setPanel) 위에 신고 창: 뒤로가기는 위 창부터 하나씩', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'setPanel');
  await open(t, 'feedbackSheet');
  assert.equal(g.info().layerEntries, 2);
  t.hist.back();
  await tick();
  assert.equal(t.els.feedbackSheet.classList.contains('open'), false, '신고 창이 먼저 닫힌다');
  assert.equal(t.els.setPanel.classList.contains('open'), true, '아래 패널은 남는다');
  assert.equal(g.info().layerEntries, 1);
  t.hist.back();
  await tick();
  assert.equal(t.els.setPanel.classList.contains('open'), false);
  assert.equal(t.hist.state.__unse, 'unseGuard');
});
await ok('패널을 다른 패널로 바꿔도 칸은 1개만 (대화 → 후원 → 설정)', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'chanPanel');
  await swap(t, 'chanPanel', 'donatePanel');
  await swap(t, 'donatePanel', 'setPanel');
  assert.equal(g.info().layerEntries, 1);
  assert.deepEqual(g.info().layers, ['setPanel']);
});

console.log('\n[3] X 버튼·바깥 클릭으로 닫았을 때: 남은 히스토리 칸 정리');
await ok('꾸미기 창을 X 로 닫으면 칸이 남지 않는다', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'dressPanel');
  await closeByApp(t, 'dressPanel');
  await tick();
  assert.equal(g.info().layerEntries, 0);
  assert.equal(t.hist.state.__unse, 'unseGuard');
  assert.equal(t.hist._cursor(), 2, '칸이 쌓이지 않아 뒤로가기가 바로 안내로 간다');
  assert.equal(t.env.win.closeDress._called, undefined, '앱이 이미 닫았으면 닫기 함수를 또 부르지 않는다');
});
await ok('여러 번 열고 닫아도 칸이 쌓이지 않는다 (5회 반복)', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  for (let i = 0; i < 5; i++) {
    await open(t, 'socialPanel');
    await closeByApp(t, 'socialPanel');
    await tick();
  }
  assert.equal(t.hist._cursor(), 2);
  assert.equal(t.hist.state.__unse, 'unseGuard');
  t.hist.back();
  await tick();
  assert.equal(t.toasts.length, 1, '뒤로가기 1번이면 바로 안내가 나온다 (죽은 칸 없음)');
});
await ok('뒤로가기로 닫은 뒤 X 로 또 닫아도 칸이 남지 않는다', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'fortunePanel');
  t.hist.back();
  await tick();
  await closeByApp(t, 'fortunePanel');   // 이미 닫혀 있음 — 그대로 한 번 더
  await tick();
  assert.equal(g.info().layerEntries, 0);
  assert.equal(t.hist._cursor(), 2);
});

console.log('\n[4] 입장 전에는 막지 않는다');
await ok('입장 전 뒤로가기 → 안내도 가드도 없이 그대로 나간다', async () => {
  const t = makeEnv();
  t.setEntered(false);
  const g = factory(t.env).attach();
  assert.equal(t.hist._pushes().length, 0, '가드 칸을 쌓지 않는다');
  /* 입장하지 않음 */
  t.hist.back();
  await tick();
  await tick();
  assert.deepEqual(t.toasts, []);
  assert.equal(t.hist._cursor(), 0, '그대로 이전 페이지로 나간다');
});
await ok('입장 전 창을 열었다 닫으면 창은 닫히지만 가드는 쌓이지 않는다', async () => {
  const t = makeEnv();
  t.setEntered(false);
  const g = factory(t.env).attach();
  await open(t, 'fortunePanel');
  t.hist.back();
  await tick();
  assert.equal(t.els.fortunePanel.classList.contains('open'), false);
  assert.equal((t.hist.state && t.hist.state.__unse) || '', '', '가드 칸은 쌓이지 않는다');
  assert.equal(t.hist._cursor(), 1, '창 칸에서 멈춰 마을 화면에 그대로 있다');
});

console.log('\n[5] 안전장치');
await ok('가드 구간이 실제 주입 스크립트에 들어 있고 문법이 맞다', async () => {
  assert.ok(src.includes('var histGuard = makeBackGuard('));
  assert.ok(src.includes("win.addEventListener('popstate', onPop)"));
  assert.ok(/histGuard\.enter\(\)/.test(src), 'connect() 가 입장 시 가드를 켠다');
  assert.ok(/window\.UnseNet[\s\S]*backGuard/.test(src), 'UnseNet.backGuard() 로 상태를 확인할 수 있다');
});
await ok('가드 상태 조회는 읽기 전용 정보만 준다', async () => {
  const t = makeEnv();
  const g = factory(t.env).attach();
  g.enter();
  await open(t, 'dressPanel');
  const info = g.info();
  assert.deepEqual(Object.keys(info).sort(), ['armed', 'canLeaveInner', 'guardState', 'layerEntries', 'layers', 'leaving']);
  assert.deepEqual(info.layers, ['dressPanel']);
});

console.log('');
if (failed) { console.log(`❌ ${failed} failed, ${passed} passed`); process.exit(1); }
console.log(`✅ 뒤로가기 가드 — ${passed} passed, 0 failed`);
