/* 운세마을 AI 사주 리포트 — 생성 엔진
 *
 * 원칙
 * - 만세력(간지·음력·절기)은 화면(client)의 lunar-javascript 계산값을 받아 쓴다.
 *   서버는 그 값을 검증하고, 그 위에서 '사람이 상담하지 않는 자동 생성 콘텐츠'를 만든다.
 * - 같은 생년월일시면 같은 리포트가 나온다(미리보기와 결제 후 본문이 어긋나지 않게).
 *   문장 선택은 생년월일시 해시로 고정한다.
 * - 상담·예측을 팔지 않는다. 미래를 단정하지 않고, 근거(간지·오행·십성)와 실천 항목을 준다.
 * - 의료·법률·투자 판단을 대신하지 않는다는 문장을 리포트 끝에 항상 붙인다.
 *
 * 나이스페이 심사 대응(2026-12-18 보완 요청)
 * - '전문상담가 이용권'을 내리고, 결제 즉시 자동 생성되는 디지털 콘텐츠 상품으로 대체한다.
 * - 모든 유료 상품에 무료 미리보기 + 결제 전 청약철회 제한 동의 + 재열람 기간(30일) 표기가 붙는다.
 */

export const REPORT_KEEP_DAYS = 30;

/* 만 14세 미만 이용 제한 — 개인정보보호법 제22조의2(아동의 개인정보 보호).
 * 법정대리인 동의 확인 절차를 두는 대신 만 14세 미만은 이용 자체를 막는다. */
export const REPORT_MIN_AGE = 14;

/* 기준 시각(now)의 한국 날짜 기준 만 나이. 생년월일이 잘못됐으면 -1. */
export function ageAt(solar, now = Date.now()) {
  const by = Number(solar && solar.y), bm = Number(solar && solar.m), bd = Number(solar && solar.d);
  if (!(by >= 1900) || !(bm >= 1 && bm <= 12) || !(bd >= 1 && bd <= 31)) return -1;
  const k = new Date(Number(now) + 9 * 3600 * 1000); // KST
  const today = (k.getUTCMonth() + 1) * 100 + k.getUTCDate();
  let age = k.getUTCFullYear() - by;
  if (today < bm * 100 + bd) age -= 1;
  return age;
}
export function isUnderMinAge(solar, now = Date.now()) {
  return ageAt(solar, now) < REPORT_MIN_AGE;
}

export const REPORT_PRODUCTS = {
  'ai-report-light': {
    id: 'ai-report-light', tier: 'light', amount: 1900, firstOnly: true,
    badge: '첫 결제 1회 한정',
    name: 'AI 사주 리포트 · 입문 (첫 결제 1회 한정)',
    goodsName: '운세마을 AI 사주 리포트 · 입문 (첫 결제 1회 한정)',
    summary: '첫 결제 1회 한정 — 총평과 오늘의 흐름까지, 처음 사는 분을 위한 가벼운 리포트',
    gives: ['사주 원국 4기둥', '총평·성격 요약', '오늘의 흐름과 실천 3가지'],
    volume: '약 1,200자 · 결제 후 바로',
  },
  'ai-report-basic': {
    id: 'ai-report-basic', tier: 'basic', amount: 2900, badge: '가장 많이 선택',
    name: 'AI 사주 리포트 · 기본',
    goodsName: '운세마을 AI 사주 리포트 · 기본 6영역',
    summary: '일·재물·애정·건강·관계·성장 6영역을 한 번에',
    gives: ['사주 원국·오행 분석', '6영역 풀이', '지금 흐름과 실천 5가지'],
    volume: '약 3,000자 · 결제 후 바로',
  },
  'ai-report-full': {
    id: 'ai-report-full', tier: 'full', amount: 4900, badge: '',
    name: 'AI 사주 리포트 · 풀패키지',
    goodsName: '운세마을 AI 사주 리포트 · 풀패키지',
    summary: '6영역에 12개월 흐름과 올해의 고비까지',
    gives: ['사주 원국·오행·십성 분석', '6영역 심화 풀이', '12개월 월별 흐름', '올해의 기회·주의 시기'],
    volume: '약 6,000자 · 결제 후 바로',
  },
};

export const TIER_ORDER = { light: 1, basic: 2, full: 3 };

/* ---------------- 기본 상수 ---------------- */

const STEMS = ['갑', '을', '병', '정', '무', '기', '경', '신', '임', '계'];
const STEM_HANJA = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
const BRANCHES = ['자', '축', '인', '묘', '진', '사', '오', '미', '신', '유', '술', '해'];
const BRANCH_HANJA = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
const BRANCH_ANIMAL = ['쥐', '소', '호랑이', '토끼', '용', '뱀', '말', '양', '원숭이', '닭', '개', '돼지'];

const ELEMENTS = ['목', '화', '토', '금', '수'];
const STEM_ELEMENT = ['목', '목', '화', '화', '토', '토', '금', '금', '수', '수'];
const BRANCH_ELEMENT = ['수', '토', '목', '목', '토', '화', '화', '토', '금', '금', '토', '수'];

/* 오행 상생: 목→화→토→금→수→목 / 상극: 목→토→수→화→금→목 */
const GENERATES = { 목: '화', 화: '토', 토: '금', 금: '수', 수: '목' };
const CONTROLS = { 목: '토', 토: '수', 수: '화', 화: '금', 금: '목' };

const EL_HANJA = { 목: '목(木)', 화: '화(火)', 토: '토(土)', 금: '금(金)', 수: '수(水)' };

/* 조사 자동 선택 — 받침 유무로 은/는, 이/가, 을/를, 과/와 를 고른다.
 * 한글로 끝나지 않으면(숫자·영문·괄호) 받침 없다고 보고 처리한다. */
function hasBatchim(word) {
  const s = String(word == null ? '' : word).trim();
  if (!s) return false;
  const code = s.charCodeAt(s.length - 1);
  if (code < 0xac00 || code > 0xd7a3) return false;
  return (code - 0xac00) % 28 !== 0;
}
function J(word, withB, withoutB) { return String(word) + (hasBatchim(word) ? withB : withoutB); }
const I_GA = (w) => J(w, '이', '가');
const EUN_NEUN = (w) => J(w, '은', '는');
const EUL_REUL = (w) => J(w, '을', '를');
const GWA_WA = (w) => J(w, '과', '와');

const ELEMENT_TRAIT = {
  목: {
    key: '성장', img: '봄의 나무',
    good: '시작하는 힘, 기획, 사람을 키우는 힘',
    weak: '벌여 놓고 마무리하지 못하는 습관',
  },
  화: {
    key: '표현', img: '한낮의 불',
    good: '표현력, 설득, 분위기를 끌어올리는 힘',
    weak: '감정이 앞서 말이 빨라지는 순간',
  },
  토: {
    key: '중심', img: '넓은 들',
    good: '버티는 힘, 신뢰, 중간에서 조율하는 힘',
    weak: '결정을 미루며 자리만 지키는 습관',
  },
  금: {
    key: '정리', img: '단단한 쇠',
    good: '기준, 결단, 마무리하는 힘',
    weak: '기준으로 사람을 재단하는 습관',
  },
  수: {
    key: '유연', img: '깊은 물',
    good: '관찰, 적응, 흐름을 읽는 힘',
    weak: '생각이 길어져 시작이 늦는 습관',
  },
};

const DAY_MASTER = {
  갑: { ko: '갑목(甲木)', text: '곧게 자라는 큰 나무', core: '한번 세운 기준을 오래 지키는 사람입니다. 앞에서 길을 열고, 자기 몫을 마무리하지 않으면 잠이 잘 오지 않는 성격이에요.' },
  을: { ko: '을목(乙木)', text: '담장을 타고 오르는 덩굴', core: '부드럽게 굽히면서도 결국 자기 자리를 찾아가는 사람입니다. 분위기를 읽는 감각이 좋아 사람들 사이에서 없으면 안 되는 역할을 맡습니다.' },
  병: { ko: '병화(丙火)', text: '한낮의 해', core: '숨기지 않는 사람입니다. 좋으면 좋다고 크게 말하고, 그 밝기로 주변을 데웁니다. 대신 기운이 빠지면 회복에 시간이 걸려요.' },
  정: { ko: '정화(丁火)', text: '밤에 켜 둔 등불', core: '한 사람에게 깊게 비추는 사람입니다. 넓게 알리는 것보다 곁에 있는 사람을 오래 밝히는 쪽에 강점이 있습니다.' },
  무: { ko: '무토(戊土)', text: '큰 산', core: '쉽게 흔들리지 않는 중심이 있습니다. 사람들이 기대는 자리에 서고, 그 무게를 견디느라 속으로 지칠 때가 있어요.' },
  기: { ko: '기토(己土)', text: '잘 가꾼 밭', core: '주변을 실제로 돌보는 사람입니다. 말보다 손이 먼저 가고, 그 손이 결국 사람을 남깁니다.' },
  경: { ko: '경금(庚金)', text: '단단한 쇠', core: '기준이 분명한 사람입니다. 맞는지 아닌지를 빨리 판단하고, 그 판단대로 움직입니다. 그 기준이 때로 사람에게 엄격해집니다.' },
  신: { ko: '신금(辛金)', text: '다듬은 보석', core: '결을 보는 눈이 있는 사람입니다. 대충 넘기지 못해 손이 오래 가지만, 그 결과물은 남들이 쉽게 흉내내지 못합니다.' },
  임: { ko: '임수(壬水)', text: '큰 강', core: '큰 흐름을 읽는 사람입니다. 눈앞의 일보다 방향을 먼저 보고, 한번 방향이 잡히면 빠르게 갑니다.' },
  계: { ko: '계수(癸水)', text: '이슬비', core: '조용히 스며드는 사람입니다. 티를 내지 않으면서 상황을 바꾸고, 남들이 놓친 것을 오래 기억합니다.' },
};

/* 십성 분류: 일간 기준 대상 오행의 관계 */
function tenGod(dayEl, targetEl) {
  if (dayEl === targetEl) return '비겁';
  if (GENERATES[dayEl] === targetEl) return '식상';
  if (CONTROLS[dayEl] === targetEl) return '재성';
  if (GENERATES[targetEl] === dayEl) return '인성';
  if (CONTROLS[targetEl] === dayEl) return '관성';
  return '비겁';
}

const TEN_GOD_TEXT = {
  비겁: '내 힘으로 밀어붙이는 자리',
  식상: '만들어서 내보이는 자리',
  재성: '현실의 숫자와 성과로 남는 자리',
  관성: '역할과 책임을 맡는 자리',
  인성: '배우고 받아들여 쌓는 자리',
};

/* ---------------- 입력 검증 ---------------- */

const SOLAR_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
function daysInMonth(y, m) { return m === 2 && isLeap(y) ? 29 : SOLAR_DAYS[m - 1]; }

function cleanText(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n); }

function pillarOf(raw) {
  if (!raw) return null;
  const arr = Array.isArray(raw) ? raw : null;
  if (!arr || arr.length !== 2) return null;
  const g = STEMS.indexOf(String(arr[0]).replace(/\(.*$/, '').trim());
  const j = BRANCHES.indexOf(String(arr[1]).replace(/\(.*$/, '').trim());
  if (g < 0 || j < 0) return null;
  return [g, j];
}

/* 화면이 보낸 생년월일시를 검증한다. 형식이 어긋나면 null. */
export function normalizeBirth(input) {
  const src = input && typeof input === 'object' ? input : {};
  const solar = src.solar && typeof src.solar === 'object' ? src.solar : {};
  const y = parseInt(solar.y, 10), m = parseInt(solar.m, 10), d = parseInt(solar.d, 10);
  if (!(y >= 1900 && y <= 2100) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= daysInMonth(y, m))) return null;
  const rawH = solar.h === '' || solar.h == null ? null : parseInt(solar.h, 10);
  const rawMi = solar.mi === '' || solar.mi == null ? 0 : parseInt(solar.mi, 10);
  const hasTime = rawH !== null && rawH >= 0 && rawH <= 23;
  const hour = hasTime ? rawH : null;
  const minute = hasTime ? (Number.isFinite(rawMi) && rawMi >= 0 && rawMi <= 59 ? rawMi : 0) : null;

  const p = src.pillars && typeof src.pillars === 'object' ? src.pillars : {};
  const year = pillarOf(p.year), month = pillarOf(p.month), day = pillarOf(p.day), hourP = pillarOf(p.hour);
  if (!year || !month || !day) return null;
  if (hour !== null && !hourP) return null;

  const calIn = String(src.cal || 'solar');
  const cal = calIn === 'lunar' ? 'lunar' : (calIn === 'lunarLeap' ? 'lunarLeap' : 'solar');
  const genderIn = String(src.gender || '');
  const gender = genderIn === 'm' || genderIn === 'f' ? genderIn : '';

  const lunar = src.lunar && typeof src.lunar === 'object'
    ? { y: parseInt(src.lunar.y, 10) || 0, m: parseInt(src.lunar.m, 10) || 0, d: parseInt(src.lunar.d, 10) || 0 }
    : null;

  return {
    name: cleanText(src.name, 20) || '손님',
    gender, cal, lunar,
    solar: { y, m, d, h: hour, mi: minute },
    pillars: { year, month, day, hour: hasTime ? hourP : null },
    question: cleanText(src.question, 160),
  };
}

/* ---------------- 계산 ---------------- */

function elementCounts(pillars) {
  const c = { 목: 0, 화: 0, 토: 0, 금: 0, 수: 0 };
  const list = [pillars.year, pillars.month, pillars.day, pillars.hour].filter(Boolean);
  for (const [g, j] of list) { c[STEM_ELEMENT[g]]++; c[BRANCH_ELEMENT[j]]++; }
  return c;
}

function hashOf(birth) {
  const s = [birth.solar.y, birth.solar.m, birth.solar.d, birth.solar.h, birth.solar.mi,
    birth.pillars.year, birth.pillars.month, birth.pillars.day].join('|');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}
function pick(arr, seed, salt) { return arr[(seed + (salt || 0) * 7919) % arr.length]; }

function seasonOf(monthBranch) {
  const j = monthBranch;
  if (j === 2 || j === 3) return '봄';
  if (j === 5 || j === 6) return '여름';
  if (j === 8 || j === 9) return '가을';
  if (j === 11 || j === 0) return '겨울';
  return '환절기';
}
const SEASON_TEXT = {
  봄: '봄 기운(목)이 자라는 계절에 태어났습니다',
  여름: '여름 기운(화)이 가장 뜨거운 계절에 태어났습니다',
  가을: '가을 기운(금)이 서늘하게 내려앉는 계절에 태어났습니다',
  겨울: '겨울 기운(수)이 깊은 계절에 태어났습니다',
  환절기: '계절이 바뀌는 토(土)의 달에 태어났습니다',
};

function dayMasterOf(pillars) { return STEMS[pillars.day[0]]; }
function animalOf(pillars) { return BRANCH_ANIMAL[pillars.year[1]]; }

function strongWeak(counts) {
  const sorted = ELEMENTS.slice().sort((a, b) => counts[b] - counts[a]);
  return { strong: sorted[0], second: sorted[1], weak: sorted[4], sorted };
}

function missingNote(counts) {
  const zero = ELEMENTS.filter((e) => counts[e] === 0);
  if (!zero.length) return '다섯 기운이 모두 들어 있어 한쪽으로 크게 치우치지 않은 사주입니다.';
  return zero.map((e) => EL_HANJA[e]).join('·') + ' 기운이 원국에 없어, 그 자리는 평소 의식해서 채워 주는 게 좋습니다.';
}

function birthText(birth) {
  const s = birth.solar;
  const calLabel = birth.cal === 'solar' ? '양력' : (birth.cal === 'lunarLeap' ? '음력 윤달' : '음력');
  const t = s.h == null ? '태어난 시간 모름' : String(s.h).padStart(2, '0') + ':' + String(s.mi || 0).padStart(2, '0');
  const src = birth.lunar && birth.lunar.y
    ? '음력 ' + birth.lunar.y + '년 ' + birth.lunar.m + '월 ' + birth.lunar.d + '일 → '
    : '';
  return src + s.y + '년 ' + s.m + '월 ' + s.d + '일 ' + t + ' (' + calLabel + ' 기준)';
}

function pillarRows(birth) {
  const names = [['년', birth.pillars.year], ['월', birth.pillars.month], ['일', birth.pillars.day], ['시', birth.pillars.hour]];
  return names.filter((x) => x[1]).map(([label, [g, j]]) => ({
    label,
    gan: STEMS[g], ganHanja: STEM_HANJA[g],
    ji: BRANCHES[j], jiHanja: BRANCH_HANJA[j],
    element: EL_HANJA[STEM_ELEMENT[g]],
  }));
}

/* ---------------- 총평 ---------------- */

const SUMMARY_OPEN = [
  '지금 사주에서 먼저 보이는 건 {trait}입니다.',
  '이 사주의 중심에는 {trait}이 서 있습니다.',
  '한 줄로 줄이면 {trait} 쪽 사람입니다.',
];

function buildSummary(birth, seed) {
  const counts = elementCounts(birth.pillars);
  const { strong, weak } = strongWeak(counts);
  const dm = DAY_MASTER[dayMasterOf(birth.pillars)];
  const season = seasonOf(birth.pillars.month[1]);
  const st = ELEMENT_TRAIT[strong];
  const wk = ELEMENT_TRAIT[weak];
  const trait = dm.text + ' — ' + st.key + '의 힘';
  const open = pick(SUMMARY_OPEN, seed, 1).replace('{trait}', trait).replace('{trait}이', I_GA(trait));
  const p1 = open + ' ' + SEASON_TEXT[season] + '. '
    + EL_HANJA[strong] + ' 기운이 상대적으로 두텁고 ' + EL_HANJA[weak] + ' 기운이 얇습니다.';
  const p2 = dm.core + ' 강한 ' + EL_HANJA[strong] + ' 기운은 ' + st.good + '으로 나타납니다. '
    + '반대로 ' + I_GA(wk.weak) + ' 이 사주의 숙제로 남습니다.';
  return { paragraphs: [p1, p2] };
}

function buildPersonality(birth, seed, tier) {
  const counts = elementCounts(birth.pillars);
  const { strong, weak } = strongWeak(counts);
  const st = ELEMENT_TRAIT[strong], wk = ELEMENT_TRAIT[weak];
  const dm = DAY_MASTER[dayMasterOf(birth.pillars)];
  const paras = [
    dm.ko + ' 일간은 ' + dm.text + '에 비유합니다. ' + pick([
      '이 사람의 판단은 감정보다 기준에서 먼저 나옵니다.',
      '이 사람은 말보다 행동이 반 박자 늦지만, 한번 움직이면 오래 갑니다.',
      '겉으로는 담담해 보여도 속에서 계산이 끝나야 입을 엽니다.',
    ], seed, 2),
    '기운의 배분을 보면 ' + I_GA(strong) + ' ' + counts[strong] + '개로 가장 많고 '
      + I_GA(weak) + ' ' + counts[weak] + '개입니다. '
      + st.img + '의 성질이 앞에 서고, ' + wk.img + '의 성질이 뒤에서 받쳐 주는 구조입니다.',
  ];
  if (tier !== 'light') {
    paras.push('사람들 앞에서는 ' + I_GA(st.good.split(',')[0]) + ' 먼저 보입니다. 그래서 처음 만난 사람은 이 사람을 '
      + pick(['무던하다', '믿음직하다', '말이 짧다', '부드럽다'], seed, 3) + '고 기억합니다. '
      + '반대로 가까운 사람은 ' + EUL_REUL(wk.weak) + ' 더 자주 봅니다. 이 간격을 알면 관계에서 오해가 줄어듭니다.');
  }
  return {
    paragraphs: paras,
    bullets: [
      '강점 — ' + st.good,
      '주의 — ' + wk.weak,
      missingNote(counts),
    ],
  };
}

/* ---------------- 영역별 풀이 ---------------- */

const FIELD_ADVICE = {
  일: {
    title: '일·직업',
    work: '혼자 밀어붙이는 일보다 기준을 세우고 순서를 정하는 자리에서 강합니다',
    fields: ['기획·정리', '현장 관리', '교육·설명', '검수·품질'],
  },
  재물: { title: '재물', work: '크게 한 번보다 작은 단위를 반복해서 쌓는 쪽이 남습니다' },
  애정: { title: '애정·관계', work: '표현이 늦어 마음보다 행동이 먼저 보이는 편입니다' },
  건강: { title: '건강', work: '몰아서 쓰고 몰아서 쉬는 패턴이 몸에 가장 먼저 흔적을 남깁니다' },
  관계: { title: '관계·가족', work: '넓게보다 깊게, 오래 보는 사람에게 힘을 씁니다' },
  성장: { title: '성장·공부', work: '새것을 배울 때 손으로 먼저 익히는 방식이 오래 남습니다' },
};

function fieldText(key, birth, seed) {
  const counts = elementCounts(birth.pillars);
  const { strong, weak } = strongWeak(counts);
  const dmStem = dayMasterOf(birth.pillars);
  const dayEl = STEM_ELEMENT[STEMS.indexOf(dmStem)];
  const f = FIELD_ADVICE[key];
  const hasOf = (rel) => {
    const list = [birth.pillars.year, birth.pillars.month, birth.pillars.day, birth.pillars.hour].filter(Boolean);
    return list.some(([g, j]) => tenGod(dayEl, STEM_ELEMENT[g]) === rel || tenGod(dayEl, BRANCH_ELEMENT[j]) === rel);
  };

  if (key === '일') {
    return {
      title: f.title,
      paragraphs: [
        '일의 자리에서는 ' + f.work + '. ' + EL_HANJA[strong] + ' 기운이 두꺼워 '
          + EUL_REUL(ELEMENT_TRAIT[strong].key) + ' 요구하는 업무에서 덜 지칩니다.',
        (hasOf('관성')
          ? '관성(역할·책임)이 원국에 있어 조직 안에서 맡은 자리를 끝까지 해내는 힘이 있습니다. '
          : '관성(역할·책임)이 얇아, 규칙이 많은 조직보다 자기 순서를 만들 수 있는 자리에서 성과가 납니다. ')
          + '반대로 ' + EL_HANJA[weak] + ' 기운이 얇아 ' + EUL_REUL(ELEMENT_TRAIT[weak].key)
          + ' 필요로 하는 순간(마무리·정산·인사)에는 일부러 시간을 떼어 두는 게 좋습니다.',
      ],
      bullets: f.fields.slice(0, 3).map((x) => x + ' 쪽이 잘 맞습니다'),
    };
  }
  if (key === '재물') {
    const wealthEl = CONTROLS[dayEl];
    const wealthCount = counts[wealthEl];
    return {
      title: f.title,
      paragraphs: [
        '재물은 일간인 ' + J(DAY_MASTER[dmStem].ko, '이', '가') + ' 직접 다루는 ' + EL_HANJA[wealthEl] + ' 기운으로 봅니다. 원국에 ' + wealthCount + '개로, '
          + (wealthCount >= 2 ? '들어올 곳과 나갈 곳이 함께 있어 관리가 곧 실력입니다.'
            : wealthCount === 1 ? '한 곳에서 만들어 한 곳으로 모으는 구조입니다.'
              : '재성 기운이 얇아, 큰 한 방보다 매달 들어오는 작은 흐름을 만드는 쪽이 맞습니다.'),
        f.work + '. ' + (hasOf('식상')
          ? '식상(만들어 내보내는 힘)이 있어 직접 만들어 파는 일에 손이 붙습니다.'
          : '식상이 얇아 남이 만든 것을 유통·정리하는 쪽이 안전합니다.'),
      ],
      bullets: [
        '들어오는 돈과 나가는 돈을 같은 장부에 적어 두세요 — 이 사주는 눈에 보여야 통제가 됩니다',
        '수익이 나면 먼저 떼어 두는 비율을 정해 두세요 (예: 들어오는 금액의 10%)',
      ],
    };
  }
  if (key === '애정') {
    return {
      title: f.title,
      paragraphs: [
        f.work + '. ' + EL_HANJA[strong] + ' 기운이 앞서 ' + ELEMENT_TRAIT[strong].good.split(',')[0]
          + '으로 마음을 보이는데, 상대는 그걸 마음으로 읽지 못할 때가 있습니다.',
        '인연의 자리는 일간과 일지의 관계로 봅니다. ' + (hasOf('관성')
          ? '관성이 있어 관계 안에서 책임을 먼저 지는 편입니다. 그 무게를 혼자 지면 서운함이 쌓입니다.'
          : '관성이 얇아 상대에게 맞추기보다 자기 리듬을 지키려 합니다. 그 점을 미리 말해 두면 다툼이 줄어듭니다.'),
      ],
      bullets: [
        '좋을 때 말하지 말고, 마음이 정리된 다음 한 번에 말하세요',
        '상대에게 바라는 것을 한 문장으로 적어 두면 기대와 서운함이 갈리지 않습니다',
      ],
    };
  }
  if (key === '건강') {
    return {
      title: f.title,
      paragraphs: [
        f.work + '. 오행에서 ' + EL_HANJA[weak] + ' 기운이 얇은 편이라, 그 기운이 맡는 컨디션이 먼저 흔들립니다.',
        '이 항목은 사주 상징으로 본 생활 습관 조언이며 의학적 진단이 아닙니다. 실제 증상이 이어지면 병원 진료가 먼저입니다.',
      ],
      bullets: [
        '잠드는 시간을 먼저 고정하고, 기상 시간은 그다음에 맞추세요',
        '몰아서 쉬는 방식보다 하루 두 번 10분씩 끊어 쉬는 쪽이 이 사주에 맞습니다',
      ],
    };
  }
  if (key === '관계') {
    return {
      title: f.title,
      paragraphs: [
        f.work + '. ' + EL_HANJA[strong] + ' 기운이 강해 처음에는 ' + I_GA(ELEMENT_TRAIT[strong].key)
          + ' 앞서 보이지만, 실제로 마음을 여는 데는 시간이 걸립니다.',
        '가족·가까운 사람과의 관계에서는 ' + (hasOf('비겁')
          ? '비겁이 있어 손발이 맞는 동료가 힘이 됩니다. 다만 이해가 엇갈릴 때 감정이 크게 오르니 한 박자 두는 습관이 필요합니다.'
          : '비겁이 얇아 혼자 처리하려는 습관이 생깁니다. 도움을 청하는 걸 연습하면 관계가 오히려 가까워집니다.'),
      ],
    };
  }
  return {
    title: f.title,
    paragraphs: [
      f.work + '. ' + EL_HANJA[strong] + ' 기운을 쓰는 공부가 오래 갑니다.',
      (hasOf('인성')
        ? '인성(배움을 받아들이는 힘)이 있어 설명을 들으면 구조가 잡히는 타입입니다. '
        : '인성이 얇아 설명만 들으면 남지 않습니다. 직접 해 보고 틀리는 쪽이 빠릅니다. ')
        + '새로 배우는 일이 생기면 첫 3일을 손으로 익히는 데 쓰세요. 그 뒤로는 속도가 붙습니다.',
    ],
  };
}

/* ---------------- 올해·월별 흐름 ---------------- */

const MONTH_TONE = [
  '정리와 준비', '움직임의 시작', '관계의 재편', '속도를 내는 달', '드러나는 달', '점검의 달',
  '확장의 달', '수확의 달', '균형의 달', '마무리의 시작', '숨 고르기', '결산의 달',
];
const MONTH_CAUTION = [
  '서두르면 두 번 일하게 됩니다', '말이 앞서면 관계가 상합니다', '돈이 새는 곳을 먼저 막으세요',
  '몸이 먼저 신호를 보냅니다', '계약서는 한 번 더 읽으세요', '미뤄 둔 일이 돌아옵니다',
];

function monthFlow(birth, seed) {
  const dayEl = STEM_ELEMENT[STEMS.indexOf(dayMasterOf(birth.pillars))];
  const rows = [];
  for (let m = 1; m <= 12; m++) {
    /* 2027년 기준 월별 지지 — 입춘 이후 기준을 양력 달에 근사 (2월=인, 3월=묘 …) */
    const branchIdx = m % 12;
    const el = BRANCH_ELEMENT[branchIdx];
    const rel = tenGod(dayEl, el);
    const good = rel === '재성' || rel === '식상' || rel === '인성';
    rows.push({
      month: m,
      tone: MONTH_TONE[m - 1],
      good,
      text: (good
        ? TEN_GOD_TEXT[rel] + '이라 ' + pick(['밀어붙이기 좋습니다', '성과가 남기 좋습니다', '배운 걸 써먹기 좋습니다'], seed, m)
        : TEN_GOD_TEXT[rel] + '이라 ' + pick(['속도보다 정확도가 중요합니다', '내 자리를 먼저 지키세요', '확인 없이 움직이면 손해가 큽니다'], seed, m + 20))
        + '. ' + pick(MONTH_CAUTION, seed, m),
    });
  }
  return rows;
}

/* ---------------- 질문 맞춤 ---------------- */

const QUESTIONS = [
  { re: /(이직|취업|직장|회사|일자리|퇴사|면접)/, text: '일과 자리에 대한 질문으로 읽었습니다. 이 사주는 옮기는 결정을 미루면 오히려 더 오래 흔들립니다. 다만 다음 자리가 정해지기 전에 나가면 회복에 시간이 걸리니, 확인한 뒤 움직이는 순서를 지키세요.' },
  { re: /(돈|재물|수입|매출|투자|사업|장사)/, text: '돈에 대한 질문으로 읽었습니다. 큰 결정보다 이번 달 들어오고 나가는 숫자를 먼저 적어 보세요. 이 사주는 눈에 보이는 장부가 생기면 판단이 빨라지고, 안 보이면 같은 실수를 반복합니다.' },
  { re: /(연애|결혼|애정|인연|궁합|이별|짝)/, text: '관계에 대한 질문으로 읽었습니다. 상대의 마음을 추측하기보다 이번 주에 한 번, 짧게라도 확인하는 말을 꺼내는 쪽이 낫습니다. 이 사주는 말을 아끼다가 오해를 만드는 패턴이 가장 자주 나옵니다.' },
  { re: /(시험|공부|자격|합격|면허)/, text: '배움과 시험에 대한 질문으로 읽었습니다. 계획을 세우는 시간을 줄이고 첫 3일을 실제로 앉아서 해 보세요. 이 사주는 시작이 반이고, 시작하면 오래 갑니다.' },
  { re: /(건강|몸|병|다이어트|잠)/, text: '몸에 대한 질문으로 읽었습니다. 사주로는 생활 리듬만 말할 수 있고 진단은 아닙니다. 잠드는 시간을 먼저 고정하고, 증상이 이어지면 진료를 먼저 받으세요.' },
  { re: /(이사|집|부동산|매매|전세|월세)/, text: '집과 자리에 대한 질문으로 읽었습니다. 이 사주는 자리를 옮길 때 사람과의 거리가 함께 바뀌는 것을 중요하게 봅니다. 조건표보다 이웃과 동선을 먼저 확인하면 후회가 적습니다.' },
];

function questionAnswer(q) {
  if (!q) return null;
  for (const item of QUESTIONS) if (item.re.test(q)) return item.text;
  return '적어 주신 질문은 이번 리포트에서 지금 흐름과 실천 항목으로 풀어 두었습니다. 질문이 구체적일수록 다음 리포트에서 더 좁혀 드릴 수 있습니다.';
}

/* ---------------- 조립 ---------------- */

/* 미리보기 아래에 '전체 리포트에 들어가는 것'으로 보여 줄 목록 (풀패키지 기준) */
function lockTitles(tier) {
  const all = ['6영역 풀이 (일·재물·애정·건강·관계·성장)', '적어 주신 질문에 대한 조언', '지금 바로 할 수 있는 실천 5가지', '12개월 월별 흐름', '올해의 기회·주의 시기'];
  if (tier === 'light') return all;
  if (tier === 'basic') return all.filter((x) => x !== '12개월 월별 흐름' && x !== '올해의 기회·주의 시기');
  return all;
}

function sectionsFor(birth, tier, seed) {
  const counts = elementCounts(birth.pillars);
  const { strong, weak } = strongWeak(counts);
  const dm = DAY_MASTER[dayMasterOf(birth.pillars)];
  const out = [];

  out.push({
    id: 'summary', title: '총평', ...buildSummary(birth, seed),
    bullets: [
      '일간 ' + dm.ko + ' · ' + EL_HANJA[strong] + ' ' + counts[strong] + '개 · ' + EL_HANJA[weak] + ' ' + counts[weak] + '개',
      birth.solar.y + '년생 · ' + animalOf(birth.pillars) + '띠',
    ],
  });

  out.push({ id: 'self', title: '성격과 기질', ...buildPersonality(birth, seed, tier) });

  if (tier !== 'light') {
    for (const key of ['일', '재물', '애정', '건강', '관계', '성장']) {
      out.push({ id: 'f-' + key, title: FIELD_ADVICE[key].title, ...fieldText(key, birth, seed) });
    }
    if (birth.question) {
      out.push({ id: 'question', title: '적어 주신 질문에 대하여', paragraphs: [questionAnswer(birth.question)], quote: birth.question });
    }
    out.push({
      id: 'practice', title: '지금 바로 할 수 있는 실천',
      paragraphs: ['아래 항목은 이 사주에서 약한 자리를 채우는 순서입니다. 한 번에 다 하지 말고 위에서부터 하나씩, 일주일 단위로 붙이세요.'],
      bullets: [
        '아침 10분, 오늘 결정할 일 하나만 적기 — ' + ELEMENT_TRAIT[strong].key + '의 힘을 한 곳에 모읍니다',
        EL_HANJA[weak] + ' 기운 채우기 — ' + (weak === '수' ? '물을 자주 마시고, 걷거나 씻는 시간을 하루 한 번 확보하기'
          : weak === '목' ? '새로 시작하는 작은 일 하나를 매주 만들기'
            : weak === '화' ? '사람을 만나 말하는 시간을 주 1회 확보하기'
              : weak === '토' ? '먹고 자는 시간을 고정하기'
                : '정리·청소·기록처럼 끝이 보이는 일을 하나씩 마무리하기'),
        '돈 나가는 곳 3개만 이번 주에 확인하기',
        '결정을 미루는 일은 마감을 오늘로 당겨 적기',
        '잠드는 시간 30분 앞당기기 — 회복이 판단의 속도를 바꿉니다',
      ],
    });
  }

  if (tier === 'full') {
    const flow = monthFlow(birth, seed);
    const goodMonths = flow.filter((r) => r.good).slice(0, 3).map((r) => r.month + '월');
    const careMonths = flow.filter((r) => !r.good).slice(0, 3).map((r) => r.month + '월');
    out.push({
      id: 'months', title: '12개월 흐름 (2027년)',
      paragraphs: ['2027년은 정미(丁未)년입니다. 아래 달별 흐름은 입춘 이후 절기 기준을 양력 달에 근사해 배치한 것이라, 같은 해라도 절입 시각에 따라 하루 이틀 차이가 날 수 있습니다.'],
      months: flow,
      bullets: [
        '밀어붙이기 좋은 달 — ' + (goodMonths.join(', ') || '없음'),
        '속도를 낮출 달 — ' + (careMonths.join(', ') || '없음'),
      ],
    });
  }

  return out;
}

export function buildPreview(birth) {
  const seed = hashOf(birth);
  const counts = elementCounts(birth.pillars);
  const { strong, weak } = strongWeak(counts);
  const dm = DAY_MASTER[dayMasterOf(birth.pillars)];
  const summary = buildSummary(birth, seed);
  return {
    name: birth.name,
    birthText: birthText(birth),
    pillars: pillarRows(birth),
    five: counts,
    fiveText: missingNote(counts),
    dayMaster: dm.ko,
    dayMasterText: dm.text,
    animal: animalOf(birth.pillars),
    headline: dm.text + ' · ' + J(EL_HANJA[strong], '이', '가') + ' 앞서고 ' + J(EL_HANJA[weak], '이', '가') + ' 숙제인 사주',
    summary: summary.paragraphs[0],
    lockedTitles: lockTitles('full'),
    keepDays: REPORT_KEEP_DAYS,
    previewNote: '미리보기는 무료입니다. 전체 리포트는 결제 후 바로 생성되며, 결제일로부터 ' + REPORT_KEEP_DAYS + '일 동안 다시 볼 수 있습니다. 생년월일시도 그 ' + REPORT_KEEP_DAYS + '일 뒤 서버에서 삭제됩니다.',
  };
}

export function buildReport(birth, tier, orderNo, paidAt) {
  const seed = hashOf(birth);
  const counts = elementCounts(birth.pillars);
  const sections = sectionsFor(birth, tier, seed);
  const keep = REPORT_KEEP_DAYS * 24 * 3600 * 1000;
  const created = paidAt || Date.now();
  return {
    orderNo,
    tier,
    name: birth.name,
    gender: birth.gender,
    birthText: birthText(birth),
    pillars: pillarRows(birth),
    five: counts,
    fiveText: missingNote(counts),
    dayMaster: DAY_MASTER[dayMasterOf(birth.pillars)].ko,
    animal: animalOf(birth.pillars),
    sections,
    createdAt: created,
    expiresAt: created + keep,
    keepDays: REPORT_KEEP_DAYS,
    disclaimer: '이 리포트는 입력한 생년월일시의 간지·오행을 AI가 계산해 만든 참고·오락 목적의 콘텐츠입니다. 미래를 확정적으로 예측하지 않으며, 의료·법률·투자 판단을 대신하지 않습니다.',
  };
}

export function reportSummary(r) {
  return {
    orderNo: r.orderNo, tier: r.tier, name: r.name,
    birthText: r.birthText, dayMaster: r.dayMaster, animal: r.animal,
    createdAt: r.createdAt, expiresAt: r.expiresAt, keepDays: r.keepDays,
  };
}
