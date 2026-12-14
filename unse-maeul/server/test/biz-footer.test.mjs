/* 사업자 정보 푸터 회귀 확인 (카카오 비즈니스 채널 심사 대응)
 *
 *   node server/test/biz-footer.test.mjs        (또는 npm test)
 *
 * 카카오는 홈페이지에서 ① 서비스명(운세마을) ② 하단 사업자 정보를 확인한다.
 * 원본 client/index.html 은 그대로 두고 주입 레이어(client/network-payment.js)에서만
 * 푸터를 넣으므로, 그 레이어에 정보·부착 위치가 남아 있는지 확인한다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..', '..');
const JS = readFileSync(join(ROOT, 'client', 'network-payment.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'client', 'index.html'), 'utf8');
const SERVER = readFileSync(join(ROOT, 'server', 'src', 'index.js'), 'utf8');

let passed = 0, failed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}

console.log('[1] 사업자 정보 문구');
for (const [label, value] of [
  ['서비스명 운세마을', '운세마을'],
  ['상호 몬비아', '몬비아'],
  ['대표자 유영범', '유영범'],
  ['사업자등록번호', '313-19-02420'],
  ['통신판매업신고', '2026-전남여수-0338'],
  ['사업장 소재지', '전남광주통합특별시 여수시 무선6길 33, 303호(선원동)'],
  ['고객센터', '010-8278-3217'],
  ['이메일', 'yewooda@naver.com'],
]) ok(label + ' 가 푸터에 있다', () => assert.ok(JS.includes(value), label + ' 없음'));

console.log('[2] 푸터가 붙는 자리');
ok('입장 전 화면(#loading)에 붙인다', () => {
  assert.match(JS, /getElementById\('loading'\)[\s\S]{0,80}appendChild\(bizFooterTop\)/);
});
ok('운세 창(#fortunePanel)에 붙인다', () => {
  assert.match(JS, /getElementById\('fortunePanel'\)[\s\S]{0,80}appendChild\(bizFooterPanel\)/);
});
ok('언어를 바꿔도 푸터 문구를 다시 그린다', () => {
  assert.match(JS, /applyOwnLang[\s\S]{0,600}bizFooterHTML\(\)/);
});
ok('두 푸터를 페이지 어디서든 확인할 수 있게 문서 제목에 서비스명을 둔다', () => {
  assert.ok(HTML.includes('<title>운세마을</title>'));
  assert.match(JS, /document\.title\s*=\s*BIZ_INFO\.service/);
});

console.log('[3] 원본은 그대로 · 서버가 주입');
ok('원본 index.html 에는 사업자 푸터를 넣지 않는다(체크섬 유지)', () => {
  assert.ok(!HTML.includes('313-19-02420'), '원본 파일에 사업자번호가 들어감');
});
ok('서버가 HTML 응답에 network-payment.js 를 주입한다', () => {
  assert.ok(SERVER.includes('network-payment.js'));
});
ok('푸터는 기존 버튼·창을 가리지 않도록 겹침 없는 배치를 쓴다', () => {
  assert.match(JS, /layBizTopFooter/);
  assert.match(JS, /#loading\.unseBizTall\{justify-content:flex-start;overflow-y:auto/);
});

console.log(failed ? '❌ 사업자 푸터 — ' + passed + ' passed, ' + failed + ' failed'
  : '✅ 사업자 푸터 — ' + passed + ' passed, 0 failed');
if (failed) process.exit(1);
