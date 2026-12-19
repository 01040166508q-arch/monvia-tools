/* 운세마을 원본 무수정 풀스택 서버 (Cloudflare Workers + Durable Objects)
 *
 * 원본 client/index.html 은 바이트 그대로 자산으로 서빙하고, HTML 응답 시에만
 * </body> 앞에 /network-payment.js 스크립트 태그를 주입한다. 원본 파일 자체는 무수정.
 *
 * - GET  /                원본 HTML + 연동 스크립트 주입
 * - WS   /ws?room=N       VillageRoom DO: 방별 접속자·위치·방향·앉기·리액션·채팅 동기화,
 *                         메모/방명록 DO storage 영구 저장
 * - POST /api/payments/prepare  주문번호 생성 (마음전달 기프트 / 전문상담가 이용권 각 1,900원)
 * - POST /api/payments/create   같은 역할의 별칙 (온라인 기왓장 클라이언트가 사용)
 * - POST /api/payments/confirm  Secret Key 서버 검증 후 지급 (중복 지급 방지 원장)
 * - POST /api/payments/return   나이스페이먼츠 결제창 returnUrl (승인+검증 후 /?paid= 로 리다이렉트)
 * - POST /api/payments/nicepay-return  위 returnUrl 의 별칙
 * - GET  /api/payments/balance  보유 기프트/이용권
 * - GET  /api/tiles             온라인 기왓장 공개 목록 (최근 100건, 연락처 제외) / ?orderNo= 단건
 * - POST /api/payments/create   productId: 'expert_consult' — 전문가 상담 (분야·시간으로 서버가 금액 계산)
 * - GET  /api/consultations     ?orderNo=EX… 단건 (연락처 제외) — 결제 완료 확인서 화면용
 * - POST /api/feedback          '불편해요' 신고·제안 접수 (Ledger 저장 + 텔레그램 1건 알림)
 * - GET  /api/admin/feedback    관리자: 피드백 목록 + 미확인 건수 (X-Admin-Password / Bearer)
 * - POST /api/admin/feedback/status  관리자: 피드백 접수완료 / 확인완료 상태 변경
 * - POST /api/admin/feedback/delete  관리자: 피드백 한 건 지우기 (스팸·검증용 정리)
 * - GET|POST /api/admin/orders  관리자: 기왓장 + 전문가 상담 접수 내역 (X-Admin-Password / Bearer)
 * - POST /api/admin/orders/status  관리자: 접수완료 / 배정완료 / 상담완료 상태 변경
 * - GET  /admin                 관리자 페이지 (비밀번호 입력 → 접수 확인·상태 변경)
 * - GET  /api/health
 *
 * WS /ws 로 사람이 입장하면 TELEGRAM_BOT_TOKEN·TELEGRAM_ADMIN_CHAT_ID 가 있을 때
 * '👋 새 방문자 입장 · N번 골목 · 닉네임 (현재 N명)' 한 줄을 보낸다 (같은 clientId 60초 중복 방지).
 *
 * NOTIFY_WEBHOOK_URL 이 설정되어 있으면 새 결제(기왓장·상담) 완료 시 JSON 을 비동기 전송한다.
 * ADMIN_PASSWORD 가 없으면 /api/admin/* 는 503 으로 거절한다.
 *
 * 온라인 기왓장(wish_tile): 결제 승인 완료 시 Ledger 가 기왓장을 저장하고 GW 접수번호를
 * 발급하며, 방(room)에 tile_added 를 브로드캐스트해 접속자 모두의 3D 기도터·목록에 반영한다.
 * 금액은 1,000 / 1,900 / 3,000 / 5,000 / 10,000원만 서버에서 허용한다.
 *
 * NICEPAY_CLIENT_KEY / NICEPAY_SECRET_KEY 가 없으면 Mock 결제 모드(실제 청구 없음).
 */
import { ADMIN_HTML } from './admin.js';
import {
  REPORT_PRODUCTS, REPORT_KEEP_DAYS, REPORT_MIN_AGE, normalizeBirth, buildPreview, buildReport, reportSummary,
  isUnderMinAge,
} from './report.js';

/* 테스트용 내부 함수 노출 (알림 포맷·서명 검증) */
export {
  solapiAuthHeader, buildSolapiMessage, solapiText, telegramText, notifySms, notifyTelegram,
  joinAlertText, nextJoinLog, notifyJoin, telegramFeedbackText, feedbackId,
};

/* 유료 디지털 상품
 * 2026-12-19: 나이스페이 심사 보완(12-18 16:44)에 따라 '전문상담가 이용권'(상담사 연결)을 내리고
 * 결제 즉시 자동 생성되는 AI 사주 리포트 3종으로 대체했다(REPORT_PRODUCTS).
 * 마음전달 기프트는 상담과 무관한 메시지 상품이라 그대로 둔다. */
const PRODUCTS = {
  'gift-heart':    { name: '마음전달 기프트 (하트 메시지)', amount: 1900, kind: 'gift' },
  'gift-coffee':   { name: '마음전달 기프트 (커피 한 잔 마음)', amount: 1900, kind: 'gift' },
  'gift-flower':   { name: '마음전달 기프트 (꽃 한 송이 마음)', amount: 1900, kind: 'gift' },
};

/* 전문가 상담(expert_consult)은 원천사 금지업종(상담사 신점·사주 상담) 우려로 기본 비활성.
 * 코드는 남겨 두되, 상담 기능을 다시 열려면 Worker 변수 EXPERT_CONSULT_ENABLED=1 을 넣어야 한다.
 * (화면에서도 '전문가 상담' 메뉴는 내렸다 — client/index.html · report-ui.js) */
function expertEnabled(env) {
  return String(env && env.EXPERT_CONSULT_ENABLED).toLowerCase() === '1' || String(env && env.EXPERT_CONSULT_ENABLED).toLowerCase() === 'true';
}

/* 온라인 기왓장: 결제가 끝나면 3D 기도터에 봉안되고 서버(Ledger)에 저장되는 소원 기왓장.
 * 테마와 금액은 서버에서 고정 검증한다 (클라이언트 금액 조작 불가). */
const TILE_THEMES = {
  moonlight: '달빛 소원 기와',
  sunrise:   '해돋이 기와',
  health:    '건강·평안 기와',
  wealth:    '사업·재물 기와',
  love:      '인연·가족 기와',
  study:     '학업·합격 기와',
  peace:     '마음 평안 기와',
  thanks:    '감사·축원 기와',
};
/* 사용자 요청(2026-12-13): 가격은 싸게 — 부담 없는 저가 봉안 금액만 허용 */
const TILE_AMOUNTS = [1000, 1900, 3000, 5000, 10000];
const TILE_LIST_LIMIT = 100; // 공개 목록 최대 100건
const TILE_KEEP = 300;       // 저장은 300건까지 보관

/* 전문가 상담 (expert_consult): 분야 · 시간별 상담료는 서버가 직접 계산한다 (클라이언트 금액 조작 불가).
 * 화면(client)의 분야 이름은 '타로 전문가' 처럼 뒤에 '전문가'가 붙으므로 두 형태 모두 받는다. */
const EXPERT_FIELDS = {
  '사주 명리':   { name: '사주 명리 전문가', prices: { 10: 9900,  20: 16900, 30: 21900 } },
  '타로':        { name: '타로 전문가',      prices: { 10: 7900,  20: 13900, 30: 18900 } },
  '손금·관상':   { name: '손금·관상 전문가', prices: { 10: 7900,  20: 11900, 30: 15900 } },
  '궁합':        { name: '궁합 전문가',      prices: { 10: 9900,  20: 16900, 30: 21900 } },
  '기도·축원':   { name: '기도·축원 전문가', prices: { 10: 7900,  20: 12900, 30: 17900 } },
  '종합 운세':   { name: '종합 운세 전문가', prices: { 10: 8900,  20: 14900, 30: 19900 } },
};
const EXPERT_MINUTES = [10, 20, 30];
const EXPERT_MODES = ['채팅 상담', '음성 상담', '영상 상담'];
const EXPERT_TIMES = ['오전', '오후', '저녁', '밤'];
const CONSULT_KEEP = 300;          // 상담 접수 보관 건수
const REPORT_KEEP = 1000;          // AI 리포트 보관 건수
const CONSULT_STATUSES = ['접수완료', '배정완료', '상담완료'];
const TILE_STATUSES = ['접수완료', '봉안완료'];

/* '불편해요' 신고·제안: 모달의 두 탭(bug / idea)과 같은 구분을 쓴다 */
const FEEDBACK_KINDS = { bug: '불편 신고', idea: '함께 만들기 제안' };
const FEEDBACK_STATUSES = ['접수완료', '확인완료'];
const FEEDBACK_KEEP = 500;            // 피드백 보관 건수
const FEEDBACK_WINDOW_MS = 10 * 60 * 1000; // 같은 clientId/IP 10분에 12건까지
const FEEDBACK_WINDOW_MAX = 12;

/* 접속 알림: 같은 브라우저(clientId)가 새로고침·재연결로 도배하지 않게 60초 창.
 * 재입장(rejoin=1)으로 다시 붙은 경우엔 10분 안이면 같은 사람으로 보고 조용히 넘어간다. */
const JOIN_ALERT_WINDOW_MS = 60 * 1000;
const JOIN_REJOIN_WINDOW_MS = 10 * 60 * 1000;
const JOIN_LOG_KEEP_MS = 24 * 3600 * 1000;
const JOIN_LOG_MAX = 500;

/* '타로' / '타로 전문가' 둘 다 같은 분야로 맞춘다 */
function expertFieldKey(raw) {
  const v = clean(raw, 40).trim();
  if (!v) return null;
  if (EXPERT_FIELDS[v]) return v;
  const base = v.replace(/\s*전문가\s*$/, '').trim();
  if (EXPERT_FIELDS[base]) return base;
  for (const k of Object.keys(EXPERT_FIELDS)) if (EXPERT_FIELDS[k].name === v) return k;
  return null;
}

/* 공개용 상담 접수: 연락처(phone)는 포함하지 않는다 */
const publicConsultation = (c) => c && ({
  orderNo: c.orderNo,
  field: c.field,
  minutes: c.minutes,
  amount: c.amount,
  modes: c.modes || [],
  preferredTime: c.preferredTime || '',
  applicantName: c.applicantName,
  topic: c.topic,
  assignedExpert: c.assignedExpert || '',
  selectedExpert: c.selectedExpert || '',
  selectedExpertId: c.selectedExpertId || 0,
  status: c.status || '접수완료',
  createdAt: c.createdAt,
  paidAt: c.paidAt || c.createdAt,
});

/* 공개용 기왓장: 연락처(phone)는 절대 포함하지 않는다 */
const publicTile = (t) => t && ({
  orderNo: t.orderNo,
  theme: t.theme,
  themeName: t.themeName || TILE_THEMES[t.theme] || '',
  name: t.name,
  wish: t.wish,
  amount: t.amount,
  createdAt: t.createdAt,
});

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

const clampRoom = (v) => Math.max(1, Math.min(99, parseInt(v, 10) || 1));
const clean = (v, n) => String(v == null ? '' : v).slice(0, n);
const digits = (v) => String(v == null ? '' : v).replace(/[^0-9]/g, '');

/* 길이까지 흔들리지 않는 비밀번호 비교 (조기 반환 없이 전체를 훑는다) */
function safeEqual(a, b) {
  const x = String(a == null ? '' : a), y = String(b == null ? '' : b);
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

/* 관리자 인증: Authorization: Bearer <pw> 또는 X-Admin-Password: <pw> */
function adminDenied(request, env) {
  if (!env.ADMIN_PASSWORD) {
    return json({ ok: false, error: '관리자 비밀번호가 아직 설정되지 않았어요 (ADMIN_PASSWORD)' }, 503);
  }
  const auth = request.headers.get('authorization') || '';
  const given = (auth.replace(/^Bearer\s+/i, '').trim() || (request.headers.get('x-admin-password') || '').trim());
  if (!safeEqual(given, env.ADMIN_PASSWORD)) return json({ ok: false, error: '비밀번호가 맞지 않아요' }, 401);
  return null;
}

/* 새 결제 알림: NOTIFY_WEBHOOK_URL 이 있을 때만, 응답을 기다리지 않고 보낸다 */
function notifyWebhook(env, ctx, payload) {
  const url = env.NOTIFY_WEBHOOK_URL;
  if (!url || !/^https?:\/\//i.test(String(url))) return;
  try {
    ctx.waitUntil(fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(Object.assign({ at: new Date().toISOString() }, payload)),
    }).catch(() => {}));
  } catch (e) { /* 알림 실패는 결제 결과에 영향을 주지 않는다 */ }
}

/* ================= 텔레그램 봇 푸시 (관리자 + 배정 전문가 동시 알림) =================
 * TELEGRAM_BOT_TOKEN(Secret) + TELEGRAM_ADMIN_CHAT_ID(쉼표로 여러 개)
 * + 전문가 chat_id는 EXPERT_TELEGRAM_MAP(JSON: {"달빛선생":"123456789"}) 또는
 *   신청 시 받은 expertTelegramChatId 로 찾는다. 토큰/챗ID가 없으면 조용히 건너뛴다. */
const DEFAULT_BASE_URL = 'https://unse-maeul.01040166508q.workers.dev';

function telegramChatIds(v) {
  return String(v == null ? '' : v).split(',').map((s) => s.trim()).filter(Boolean);
}

function expertChatFromMap(raw, name) {
  if (!raw || !name) return '';
  let map;
  try { map = JSON.parse(String(raw)); } catch (e) { return ''; }
  if (!map || typeof map !== 'object') return '';
  const hit = map[name];
  return hit == null ? '' : String(hit).trim();
}

function telegramText(p) {
  const base = (p.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const won = (n) => Number(n || 0).toLocaleString('ko-KR') + '원';
  const lines = ['[운세마을 새 결제 · 접수]'];
  if (p.kind === 'consult') {
    lines.push('구분: 전문가 상담');
    lines.push('접수번호: ' + p.orderNo);
    lines.push('결제 금액: ' + won(p.amount));
    lines.push('신청자: ' + (p.applicantName || '-') + ' · ' + (p.phone || '-'));
    lines.push('분야·시간: ' + (p.field || '-') + ' · ' + (p.minutes || 10) + '분');
    lines.push('방식·희망: ' + ((p.modes || []).join(' · ') || '-') + ' / ' + (p.preferredTime || '-'));
    lines.push('희망 전문가: ' + (p.expertLabel || '자동 배정 (무관)'));
    if (p.topic) lines.push('고민: ' + p.topic);
    lines.push('관리자: ' + base + '/admin');
  } else if (p.kind === 'tile') {
    lines.push('구분: 기왓장 봉안');
    lines.push('접수번호: ' + p.orderNo);
    lines.push('결제 금액: ' + won(p.amount));
    lines.push('봉안자: ' + (p.applicantName || '-') + ' · ' + (p.phone || '-'));
    lines.push('기와: ' + (p.themeName || p.theme || '-'));
    if (p.wish) lines.push('소원: ' + p.wish);
    lines.push('관리자: ' + base + '/admin');
  } else if (p.kind === 'report') {
    lines.push('구분: AI 사주 리포트');
    lines.push('상품: ' + (p.productName || 'AI 사주 리포트'));
    lines.push('접수번호: ' + p.orderNo);
    lines.push('결제 금액: ' + won(p.amount));
    lines.push('신청자: ' + (p.applicantName || '-'));
    lines.push('안내: 결제 즉시 자동 생성 · 재열람 30일');
    lines.push('관리자: ' + base + '/admin');
  } else {
    lines.push('구분: ' + (p.productName || '이용권·기프트'));
    if (p.orderNo) lines.push('주문번호: ' + p.orderNo);
    lines.push('결제 금액: ' + won(p.amount));
    lines.push('관리자: ' + base + '/admin');
  }
  return lines.join('\n');
}

/* 텔레그램 한 줄 보내기 (토큰·chat_id 없으면 조용히 건너뛴다). 보낸 대상 수를 돌려준다. */
function sendTelegramTo(env, ctx, ids, text) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token || !text) return 0;
  const targets = [];
  (ids || []).forEach((v) => {
    const id = String(v == null ? '' : v).trim();
    if (id && targets.indexOf(id) < 0) targets.push(id);   // 중복 chat_id 제거
  });
  if (!targets.length) return 0;
  for (const chatId of targets) {
    try {
      ctx.waitUntil(fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ chat_id: chatId, text: text, disable_web_page_preview: true }),
      }).catch(() => {}));
    } catch (e) { /* 알림 실패는 본래 흐름(입장·접수)에 영향을 주지 않는다 */ }
  }
  return targets.length;
}

function notifyTelegram(env, ctx, p) {
  const ids = telegramChatIds(env.TELEGRAM_ADMIN_CHAT_ID);
  ids.push(expertChatFromMap(env.EXPERT_TELEGRAM_MAP, p.expertName || ''));
  ids.push(p.expertTelegramChatId);
  return sendTelegramTo(env, ctx, ids, telegramText(p));
}

/* ================= 사람 접속 알림 (가볍게 한 줄) =================
 * 같은 clientId 가 60초 안에 다시 들어오면(새로고침·재연결) 보내지 않는다.
 * 이 기록은 방(DO) 저장소에 두어 hibernation 후에도 유지한다. */
function joinAlertText(p) {
  const room = clampRoom(p && p.room);
  const name = clean(p && p.name, 40).trim() || '조용한 손님';
  const count = Math.max(1, parseInt(p && p.count, 10) || 1);
  return '👋 새 방문자 입장 · ' + room + '번 골목 · ' + name + ' (현재 ' + count + '명)';
}

/* 순수 함수: 이전 기록 + id + 지금 → {alert, log}. 오래된 기록은 24시간 뒤 정리. */
function nextJoinLog(log, id, now, windowMs) {
  const win = windowMs == null ? JOIN_ALERT_WINDOW_MS : windowMs;
  const at = now == null ? Date.now() : now;
  const src = (log && typeof log === 'object') ? log : {};
  const out = {};
  Object.keys(src).forEach((k) => {
    const t = Number(src[k]);
    if (t && at - t < JOIN_LOG_KEEP_MS && at - t >= 0) out[k] = t;
  });
  const key = clean(id, 64) || 'peer';
  const last = Number(out[key] || 0);
  const alert = !(last && at - last < win);
  if (alert) out[key] = at;
  /* 기록이 너무 많아지면 오래된 것부터 버린다 */
  const keys = Object.keys(out);
  if (keys.length > JOIN_LOG_MAX) {
    keys.sort((a, b) => out[a] - out[b]);
    keys.slice(0, keys.length - JOIN_LOG_MAX).forEach((k) => { delete out[k]; });
  }
  return { alert, log: out };
}

function notifyJoin(env, ctx, p) {
  const sent = sendTelegramTo(env, ctx, telegramChatIds(env.TELEGRAM_ADMIN_CHAT_ID), joinAlertText(p));
  if (sent) { try { console.log('[join-alert] ' + joinAlertText(p)); } catch (e) {} }
  return sent;
}

function telegramFeedbackText(p) {
  const base = (p.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const one = String(p.message || '').replace(/\s+/g, ' ').trim();
  const lead = (one ? one.slice(0, 60) : '') || p.category || p.kindLabel || '내용 없음';
  const lines = ['💬 새 피드백 · ' + lead];
  lines.push('구분: ' + (p.kindLabel || FEEDBACK_KINDS[p.kind] || '불편 신고') + (p.category ? ' · ' + p.category : ''));
  if (one && (one.length > 60 || one !== String(p.message || '').trim())) lines.push('내용: ' + one.slice(0, 300));
  const where = [];
  if (p.pageName) where.push(clean(p.pageName, 40));
  if (p.room) where.push(clampRoom(p.room) + '번 골목');
  if (p.lang) where.push(clean(p.lang, 8));
  if (where.length) lines.push('화면: ' + where.join(' · '));
  if (p.pageUrl) lines.push('주소: ' + clean(p.pageUrl, 200));
  if (p.nickname) lines.push('닉네임: ' + clean(p.nickname, 40));
  lines.push('접수번호: ' + p.id);
  lines.push('관리자: ' + base + '/admin');
  return lines.join('\n');
}

function notifyFeedbackTelegram(env, ctx, p) {
  return sendTelegramTo(env, ctx, telegramChatIds(env.TELEGRAM_ADMIN_CHAT_ID), telegramFeedbackText(p));
}

/* 피드백 접수번호 FB + 날짜(KST) + 4자리 */
function feedbackId(now) {
  const at = now == null ? Date.now() : now;
  const kst = new Date(at + 9 * 3600 * 1000);
  const stamp = String(kst.getUTCFullYear()) +
    String(kst.getUTCMonth() + 1).padStart(2, '0') +
    String(kst.getUTCDate()).padStart(2, '0');
  const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += CODE[Math.floor(Math.random() * CODE.length)];
  return 'FB' + stamp + '-' + code;
}

/* ================= 솔라피(Solapi) 문자 · 카카오 알림톡 =================
 * SOLAPI_API_KEY / SOLAPI_API_SECRET(Secret) + SOLAPI_SENDER(발신번호, 숫자만)
 * + ADMIN_SMS_PHONE(쉼표로 여러 개) + 전문가 번호는 EXPERT_PHONE_MAP(JSON: {"달빛선생":"010..."})
 * SOLAPI_PFID + SOLAPI_TEMPLATE_ID 가 둘 다 있으면 카카오 알림톡(ATA), 아니면 SMS/LMS.
 * 키·발신번호가 없으면 조용히 건너뛴다. */
function phoneDigits(v) { return String(v == null ? '' : v).replace(/[^0-9]/g, ''); }

function expertPhoneFromMap(raw, name) {
  if (!raw || !name) return '';
  let map;
  try { map = JSON.parse(String(raw)); } catch (e) { return ''; }
  if (!map || typeof map !== 'object') return '';
  const hit = map[name];
  return hit == null ? '' : phoneDigits(hit);
}

function byteLength(s) {
  let n = 0;
  for (const ch of String(s || '')) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : (c < 0x800 ? 2 : (c < 0x10000 ? 3 : 4));
  }
  return n;
}

function solapiText(p) {
  const won = (n) => Number(n || 0).toLocaleString('ko-KR') + '원';
  if (p.kind === 'consult') {
    return ['[운세마을] 전문가 상담 접수',
      '접수번호 ' + p.orderNo,
      '결제 ' + won(p.amount),
      '신청자 ' + (p.applicantName || '-') + ' ' + (p.phone || ''),
      (p.field || '-') + ' ' + (p.minutes || 10) + '분 · ' + ((p.modes || []).join('·') || '-') + ' / ' + (p.preferredTime || '-'),
      '희망 전문가: ' + (p.expertLabel || '자동 배정 (무관)'),
      p.topic ? '고민: ' + String(p.topic).slice(0, 80) : '',
    ].filter(Boolean).join('\n');
  }
  if (p.kind === 'tile') {
    return ['[운세마을] 기왓장 봉안',
      '접수번호 ' + p.orderNo,
      '결제 ' + won(p.amount),
      '봉안자 ' + (p.applicantName || '-') + ' ' + (p.phone || ''),
      (p.themeName || p.theme || '-'),
      p.wish ? '소원: ' + String(p.wish).slice(0, 80) : '',
    ].filter(Boolean).join('\n');
  }
  if (p.kind === 'report') {
    return ['[운세마을] AI 사주 리포트 결제',
      '상품 ' + (p.productName || 'AI 사주 리포트'),
      '접수번호 ' + (p.orderNo || '-'),
      '결제 ' + won(p.amount),
      '신청자 ' + (p.applicantName || '-'),
    ].filter(Boolean).join('\n');
  }
  return ['[운세마을] ' + (p.productName || '이용권·기프트') + ' 결제',
    p.orderNo ? '주문번호 ' + p.orderNo : '',
    '결제 ' + won(p.amount),
  ].filter(Boolean).join('\n');
}

/* 카카오 알림톡(ATA) 또는 SMS/LMS 메시지 한 건 */
function buildSolapiMessage(env, to, text, p) {
  const from = phoneDigits(env.SOLAPI_SENDER);
  const pfId = env.SOLAPI_PFID ? String(env.SOLAPI_PFID).trim() : '';
  const templateId = env.SOLAPI_TEMPLATE_ID ? String(env.SOLAPI_TEMPLATE_ID).trim() : '';
  if (pfId && templateId) {
    return {
      to: to, from: from, text: text, type: 'ATA',
      kakaoOptions: {
        pfId: pfId, templateId: templateId, disableSms: false,
        variables: {
          '#{구분}': p.kind === 'consult' ? '전문가 상담' : (p.kind === 'tile' ? '기왓장 봉안' : (p.kind === 'report' ? 'AI 사주 리포트' : (p.productName || '이용권'))),
          '#{접수번호}': p.orderNo || '',
          '#{금액}': Number(p.amount || 0).toLocaleString('ko-KR') + '원',
          '#{신청자}': p.applicantName || '-',
          '#{전문가}': p.expertLabel || p.expertName || '',
        },
      },
    };
  }
  return { to: to, from: from, text: text, type: byteLength(text) > 90 ? 'LMS' : 'SMS' };
}

/* 솔라피 HMAC-SHA256 인증 헤더 (Web Crypto) */
async function solapiAuthHeader(apiKey, apiSecret, now, salt) {
  const date = (now instanceof Date ? now : new Date()).toISOString();
  let s = salt;
  if (!s) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    s = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(String(apiSecret)),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(date + s));
  const hex = Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
  return 'HMAC-SHA256 apiKey=' + apiKey + ', date=' + date + ', salt=' + s + ', signature=' + hex;
}

function notifySms(env, ctx, p) {
  const apiKey = env.SOLAPI_API_KEY, apiSecret = env.SOLAPI_API_SECRET;
  const from = phoneDigits(env.SOLAPI_SENDER);
  if (!apiKey || !apiSecret || !from) return;
  const targets = [];
  const push = (v) => {
    const n = phoneDigits(v);
    if (n && targets.indexOf(n) < 0) targets.push(n);   // 숫자 정규화 + 중복 제거
  };
  String(env.ADMIN_SMS_PHONE == null ? '' : env.ADMIN_SMS_PHONE).split(',').forEach(push);
  push(expertPhoneFromMap(env.EXPERT_PHONE_MAP, p.expertName || ''));
  push(p.expertPhone);
  if (!targets.length) return;
  const text = solapiText(p);
  const messages = targets.map((to) => buildSolapiMessage(env, to, text, p));
  ctx.waitUntil((async () => {
    try {
      const auth = await solapiAuthHeader(apiKey, apiSecret);
      await fetch('https://api.solapi.com/messages/v4/send-many/detail', {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8', authorization: auth },
        body: JSON.stringify({ messages: messages, allowDuplicates: false }),
      });
    } catch (e) { /* 알림 실패는 결제 결과에 영향을 주지 않는다 */ }
  })());
}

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
      if (body.tile && body.tile.orderNo) {
        // 새 기왓장: 접속 중인 모든 클라이언트의 3D 기도터·목록에 즉시 반영
        this.broadcast({ type: 'tile_added', tile: publicTile(body.tile) });
      } else {
        this.broadcast({ type: 'payment', name: clean(body.name, 40) || '이웃', productId: clean(body.productId, 40) });
      }
      return json({ ok: true });
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const id = clean(url.searchParams.get('clientId'), 64) || ('p-' + Math.random().toString(36).slice(2, 10));
    const name = clean(url.searchParams.get('name'), 40) || '조용한 손님';
    const roomNo = clampRoom(url.searchParams.get('room'));
    const rejoin = url.searchParams.get('rejoin') === '1';
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id, name, state: null });
    this.peers.set(server, { id, name, state: null });

    /* 사람이 들어오면 관리자 텔레그램에 가볍게 한 줄 (같은 clientId 60초 중복 방지).
     * 알림 실패·지연은 입장을 막지 않고, 응답이 끝나도 waitUntil 로 마저 보낸다. */
    const alertJob = this.alertJoin(id, name, roomNo, rejoin).catch(() => {});
    try { if (this.ctx.waitUntil) this.ctx.waitUntil(alertJob); } catch (e) { /* 없으면 그냥 비동기로 둔다 */ }

    const memos = (await this.ctx.storage.get('memos')) || [];
    const peerList = [...this.peers.values()]
      .filter((p) => p.id !== id)
      .map((p) => ({ id: p.id, name: p.name, state: p.state, face: p.face || '' }));
    server.send(JSON.stringify({ type: 'welcome', id, count: this.peers.size, peers: peerList, memos: memos.slice(-50) }));
    this.broadcast({ type: 'presence', count: this.peers.size, joined: { id, name } }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  /* 접속 알림: 저장소에 남긴 최근 입장 기록으로 중복을 걸러 보낸다
   * (rejoin 이면 10분, 새 입장이면 60초 창) */
  async alertJoin(id, name, roomNo, rejoin) {
    let log = null;
    try { log = await this.ctx.storage.get('joinlog'); } catch (e) { log = null; }
    const next = nextJoinLog(log, id, Date.now(), rejoin ? JOIN_REJOIN_WINDOW_MS : JOIN_ALERT_WINDOW_MS);
    if (!next.alert) return false;
    try { await this.ctx.storage.put('joinlog', next.log); } catch (e) { /* 기록 실패해도 알림은 보낸다 */ }
    notifyJoin(this.env, this.ctx, { room: roomNo, name, count: this.peers.size });
    return true;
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

    /* 화면 복귀 확인 핑 — 백그라운드에서 죽은 소켓을 클라이언트가 빨리 알아채게 */
    if (m.type === 'ping') {
      try { ws.send(JSON.stringify({ type: 'pong', at: Date.now() })); } catch (e) {}
      return;
    }

    /* 같은 골목 사람들에게만 보이는 얼굴 사진 썸네일 (64px JPEG, 8KB 메시지 제한 내)
     * 빈 값은 '사진을 뺐다'는 뜻이라 다른 화면에서도 지운다. */
    if (m.type === 'face') {
      const face = String(m.face || '');
      if (face === '') {
        me.face = '';
        this.broadcast({ type: 'face', id: me.id, face: '' }, ws);
        return;
      }
      if (face.length > 6500 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(face)) return;
      me.face = face;
      this.broadcast({ type: 'face', id: me.id, face }, ws);
      return;
    }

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

    if (url.pathname === '/prepare' || url.pathname === '/create') {
      const clientId = clean(body.clientId, 64);
      if (!clientId) return json({ ok: false, error: 'clientId 필요' }, 400);
      const mock = !(this.env.NICEPAY_CLIENT_KEY && this.env.NICEPAY_SECRET_KEY);

      /* --- 온라인 기왓장 (wish_tile): 금액·테마·이름·소원 서버 검증 --- */
      if (body.productId === 'wish_tile') {
        const amount = parseInt(body.amount, 10);
        if (TILE_AMOUNTS.indexOf(amount) < 0) return json({ ok: false, error: '봉안 금액을 확인해 주세요' }, 400);
        const theme = clean(body.theme, 24);
        if (!TILE_THEMES[theme]) return json({ ok: false, error: '기와 테마를 골라 주세요' }, 400);
        const applicantName = clean(body.applicantName, 20).trim();
        if (!applicantName) return json({ ok: false, error: '봉안자 이름을 넣어 주세요' }, 400);
        const wish = clean(body.wish, 80).trim();
        if (!wish) return json({ ok: false, error: '기왓장에 새길 소원을 적어 주세요' }, 400);
        const phone = clean(body.phone, 20).trim();
        const orderId = 'unse-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        const order = {
          orderId, productId: 'wish_tile', amount, kind: 'tile',
          clientId, room: clampRoom(body.room), status: 'prepared', createdAt: Date.now(),
          tile: { theme, applicantName, phone, wish }, // phone 은 비공개
        };
        await this.ctx.storage.put('order:' + orderId, order);
        return json({
          ok: true, orderId, amount, goodsName: '운세마을 소원 기왓장 봉안', mock,
          clientKey: mock ? null : this.env.NICEPAY_CLIENT_KEY,
        });
      }

      /* --- 전문가 상담 (expert_consult): 기본 비활성 (원천사 금지업종 대응) --- */
      if (body.productId === 'expert_consult') {
        if (!expertEnabled(this.env)) {
          return json({ ok: false, error: '전문가 상담 판매는 운영하지 않아요. AI 사주 리포트를 이용해 주세요.' }, 410);
        }
        const fieldKey = expertFieldKey(body.field);
        if (!fieldKey) return json({ ok: false, error: '상담 분야를 다시 골라 주세요' }, 400);
        const field = EXPERT_FIELDS[fieldKey];
        const minutes = parseInt(body.minutes, 10);
        if (EXPERT_MINUTES.indexOf(minutes) < 0) return json({ ok: false, error: '상담 시간은 10·20·30분 중에서 골라 주세요' }, 400);
        const amount = field.prices[minutes]; // 서버 고정 가격표 (클라이언트 금액 무시)
        const modesIn = Array.isArray(body.modes) ? body.modes : (body.modes ? [body.modes] : []);
        const modes = EXPERT_MODES.filter((m) => modesIn.indexOf(m) >= 0);
        if (!modes.length) return json({ ok: false, error: '상담 방식을 한 가지 이상 골라 주세요' }, 400);
        const wanted = clean(body.preferredTime, 10).trim();
        const preferredTime = EXPERT_TIMES.indexOf(wanted) >= 0 ? wanted : '저녁';
        const applicantName = clean(body.applicantName, 20).trim();
        if (!applicantName) return json({ ok: false, error: '신청자 이름을 넣어 주세요' }, 400);
        const phone = clean(body.phone, 20).trim();
        if (digits(phone).length < 9) return json({ ok: false, error: '연락처를 확인해 주세요 (상담 연결에 필요해요)' }, 400);
        const topic = clean(body.topic, 200).trim();
        if (topic.length < 2) return json({ ok: false, error: '상담받고 싶은 고민을 적어 주세요' }, 400);
        /* 원본 화면의 베타 자동 배정 결과(활동명)가 있으면 같이 저장한다 */
        const ae = body.assignedExpert;
        const assignedExpert = clean(typeof ae === 'string' ? ae : (ae && typeof ae === 'object' ? ae.stage : ''), 40).trim();
        /* 소비자가 직접 고른 전문가 (활동명 + 베타 승인 전문가 id), 고르지 않았으면 '자동 배정' */
        const selectedExpert = clean(body.selectedExpert, 40).trim();
        const selectedExpertId = Math.max(0, parseInt(body.selectedExpertId, 10) || 0);
        const expertTelegramChatId = clean(body.expertTelegramChatId, 32).trim();
        if (expertTelegramChatId && !/^-?\d{4,20}$/.test(expertTelegramChatId)) {
          return json({ ok: false, error: '전문가 알림 chat_id 형식이 올바르지 않아요' }, 400);
        }
        const orderId = 'unse-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        const order = {
          orderId, productId: 'expert_consult', amount, kind: 'consult',
          clientId, room: clampRoom(body.room), status: 'prepared', createdAt: Date.now(),
          consult: {
            field: field.name, fieldKey, minutes, modes, preferredTime,
            applicantName, phone, topic, assignedExpert, selectedExpert, selectedExpertId,
            expertTelegramChatId,
          },
        };
        await this.ctx.storage.put('order:' + orderId, order);
        return json({
          ok: true, orderId, amount,
          goodsName: '운세마을 ' + field.name + ' ' + minutes + '분 상담',
          mock, clientKey: mock ? null : this.env.NICEPAY_CLIENT_KEY,
        });
      }

      /* --- AI 사주 리포트 (ai-report-*): 결제 즉시 자동 생성되는 디지털 콘텐츠 ---
       * 생년월일시(만세력 계산값 포함)는 주문에 넣어 두고, 결제 승인 뒤 서버가 리포트를 만들어
       * 다시 볼 수 있게 보관한다. 클라이언트는 생년월일시만 보내고 내용은 서버가 만든다. */
      if (REPORT_PRODUCTS[body.productId]) {
        const product = REPORT_PRODUCTS[body.productId];
        const birth = normalizeBirth(body.birth);
        if (!birth) return json({ ok: false, error: '생년월일(과 태어난 시간)을 확인해 주세요' }, 400);
        /* 입력 화면 동의 — 생년월일시 수집·이용 동의(보관 30일). 결제 화면에는 청약철회 제한 동의만 둔다. */
        if (body.privacyConsent !== true) {
          return json({ ok: false, code: 'PRIVACY_CONSENT_REQUIRED', error: '생년월일시 수집·이용 동의(보관 ' + REPORT_KEEP_DAYS + '일)에 동의해 주세요' }, 400);
        }
        /* 만 14세 미만 이용 제한 — 개인정보보호법 제22조의2 */
        if (isUnderMinAge(birth.solar)) {
          return json({ ok: false, code: 'UNDER_14', error: '만 ' + REPORT_MIN_AGE + '세 미만은 이용할 수 없어요. (개인정보보호법 제22조의2에 따라 법정대리인 동의 없이 아동의 개인정보를 수집하지 않습니다.)' }, 400);
        }
        if (body.consent !== true) {
          return json({ ok: false, code: 'CONSENT_REQUIRED', error: '결제 전 청약철회 제한 안내에 동의해 주세요' }, 400);
        }
        if (product.firstOnly) {
          const mine = (await this.ctx.storage.get('reports')) || [];
          const bought = mine.filter((r) => r.clientId === clientId).length;
          if (bought > 0) {
            return json({
              ok: false, code: 'FIRST_ONLY_USED',
              error: '1,900원 입문 리포트는 첫 결제 1회 한정이에요. 기본(2,900원) 또는 풀패키지(4,900원)로 진행해 주세요.',
            }, 409);
          }
        }
        /* 보관 기간(30일)이 지난 리포트·미결제 주문의 생년월일시는 새 주문 때 정리한다 */
        await this.purgeExpiredReports();
        const orderId = 'unse-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        const order = {
          orderId, productId: product.id, amount: product.amount, kind: 'report',
          clientId, room: clampRoom(body.room), status: 'prepared', createdAt: Date.now(),
          report: { birth, tier: product.tier, productName: product.name, consentAt: Date.now(), privacyConsentAt: Date.now() },
        };
        await this.ctx.storage.put('order:' + orderId, order);
        return json({
          ok: true, orderId, amount: product.amount, goodsName: product.goodsName,
          mock, clientKey: mock ? null : this.env.NICEPAY_CLIENT_KEY,
          preview: buildPreview(birth),
        });
      }

      const product = PRODUCTS[body.productId];
      if (!product) return json({ ok: false, error: '없는 상품이에요' }, 400);
      const orderId = 'unse-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      const order = {
        orderId, productId: body.productId, amount: product.amount, kind: product.kind,
        clientId, room: clampRoom(body.room), status: 'prepared', createdAt: Date.now(),
      };
      await this.ctx.storage.put('order:' + orderId, order);
      return json({
        ok: true, orderId, amount: product.amount, goodsName: product.name, mock,
        clientKey: mock ? null : this.env.NICEPAY_CLIENT_KEY, // 클라이언트 키는 공개용
      });
    }

    if (url.pathname === '/confirm') {
      const order = await this.ctx.storage.get('order:' + clean(body.orderId, 80));
      if (!order) return json({ ok: false, error: '주문을 찾을 수 없어요' }, 404);
      if (order.status === 'paid') {
        // 중복 confirm: 다시 지급하지 않고 현재 상태만 반환
        if (order.kind === 'tile') {
          const tile = order.tileOrderNo ? await this.ctx.storage.get('tile:' + order.tileOrderNo) : null;
          return json({ ok: true, alreadyPaid: true, tile: publicTile(tile), room: order.room, productId: order.productId });
        }
        if (order.kind === 'consult') {
          const c = order.consultOrderNo ? await this.ctx.storage.get('consult:' + order.consultOrderNo) : null;
          return json({ ok: true, alreadyPaid: true, consultation: publicConsultation(c), room: order.room, productId: order.productId });
        }
        if (order.kind === 'report') {
          const r = order.reportOrderNo ? await this.ctx.storage.get('report:' + order.reportOrderNo) : null;
          return json({
            ok: true, alreadyPaid: true, room: order.room, productId: order.productId,
            report: r ? r.report : null, reportKey: order.reportKey || '', summary: r ? reportSummary(r.report) : null,
          });
        }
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

      /* 온라인 기왓장: 결제 승인 완료 시 자동으로 서버에 저장하고 GW 접수번호 발급 */
      if (order.kind === 'tile') {
        const tile = await this.issueTile(order);
        await this.ctx.storage.put('order:' + order.orderId, order);
        return json({ ok: true, mock, tile: publicTile(tile), room: order.room, productId: order.productId });
      }

      /* 전문가 상담: 결제 승인 완료 시 접수 내역을 서버에 저장하고 EX 접수번호를 발급 */
      if (order.kind === 'consult') {
        const consultation = await this.issueConsultation(order);
        await this.ctx.storage.put('order:' + order.orderId, order);
        return json({ ok: true, mock, consultation: publicConsultation(consultation), room: order.room, productId: order.productId });
      }

      /* AI 사주 리포트: 결제 승인 완료 즉시 리포트를 생성해 보관하고 RP 접수번호를 발급 */
      if (order.kind === 'report') {
        const issued = await this.issueReport(order);
        await this.ctx.storage.put('order:' + order.orderId, order);
        return json({
          ok: true, mock, room: order.room, productId: order.productId,
          report: issued.report, reportKey: issued.key, summary: reportSummary(issued.report),
        });
      }

      await this.ctx.storage.put('order:' + order.orderId, order);
      const bal = await this.balance(order.clientId);
      bal[order.kind] = (bal[order.kind] || 0) + 1;
      await this.ctx.storage.put('balance:' + order.clientId, bal);
      return json({ ok: true, mock, balance: bal, room: order.room, productId: order.productId });
    }

    if (url.pathname === '/balance') {
      return json({ ok: true, balance: await this.balance(clean(url.searchParams.get('clientId'), 64)) });
    }

    /* 공개 기왓장 목록 (연락처 제외, 최근 100건) / 단건 조회 */
    if (url.pathname === '/tiles' && request.method === 'GET') {
      const want = clean(url.searchParams.get('orderNo'), 40);
      const tiles = (await this.ctx.storage.get('tiles')) || [];
      if (want) {
        const one = await this.ctx.storage.get('tile:' + want);
        return json({ ok: true, count: one ? 1 : 0, tiles: one ? [publicTile(one)] : [] });
      }
      const list = tiles.slice(0, TILE_LIST_LIMIT).map(publicTile);
      return json({ ok: true, count: list.length, total: tiles.length, tiles: list });
    }
    /* 공개 상담 단건 조회 (연락처 제외) — 결제 완료 확인서 화면이 사용 */
    if (url.pathname === '/consultations' && request.method === 'GET') {
      const want = clean(url.searchParams.get('orderNo'), 40).trim();
      if (!want) return json({ ok: false, error: '접수번호가 필요해요' }, 400);
      const one = await this.ctx.storage.get('consult:' + want);
      return json({ ok: true, count: one ? 1 : 0, consultations: one ? [publicConsultation(one)] : [] });
    }

    /* AI 사주 리포트 다시 보기 (접수번호 + 열람키) / 내 리포트 목록(clientId) */
    if (url.pathname === '/reports' && request.method === 'GET') {
      const want = clean(url.searchParams.get('orderNo'), 40).trim();
      if (want) {
        const one = await this.ctx.storage.get('report:' + want);
        if (!one) return json({ ok: false, error: '리포트를 찾을 수 없어요. 접수번호를 확인해 주세요.' }, 404);
        if (clean(url.searchParams.get('rk'), 64) !== one.key) {
          return json({ ok: false, error: '열람 키가 맞지 않아요. 마이페이지에서 다시 열어 주세요.' }, 403);
        }
        if (Date.now() > Number(one.report.expiresAt || 0)) {
          return json({ ok: false, code: 'EXPIRED', error: '재열람 기간(' + REPORT_KEEP_DAYS + '일)이 지났어요.', summary: reportSummary(one.report) }, 410);
        }
        return json({ ok: true, report: one.report, summary: reportSummary(one.report) });
      }
      const clientId = clean(url.searchParams.get('clientId'), 64);
      if (!clientId) return json({ ok: false, error: 'clientId가 필요해요' }, 400);
      const all = (await this.ctx.storage.get('reports')) || [];
      const mine = all.filter((r) => r.clientId === clientId);
      return json({
        ok: true, count: mine.length,
        items: mine.map((r) => ({
          ...reportSummary(r.report), reportKey: r.key,
          expired: Date.now() > Number(r.report.expiresAt || 0),
        })),
      });
    }

    /* '불편해요' 신고·제안 접수 — 서버에 저장하고 관리자 텔레그램으로 1건 알린다 */
    if (url.pathname === '/feedback' && request.method === 'POST') {
      const kind = body.kind === 'idea' ? 'idea' : 'bug';
      const category = clean(body.category, 40).trim();
      const message = clean(body.message, 1000).trim();
      if (!category && !message) return json({ ok: false, error: '어디가 불편한지 한 줄만 적어 주세요' }, 400);
      const clientId = clean(body.clientId, 64);
      const ip = clean(request.headers.get('cf-connecting-ip'), 64);
      const rateKey = clientId || ip;
      if (rateKey && !(await this.feedbackAllowed(rateKey))) {
        return json({ ok: false, error: '잠시 뒤에 다시 보내 주세요 (연속 접수 제한)' }, 429);
      }
      const createdAt = Date.now();
      const fb = {
        id: feedbackId(createdAt),
        kind, kindLabel: FEEDBACK_KINDS[kind],
        category, message,
        nickname: clean(body.nickname, 40).trim(),
        room: clampRoom(body.room),
        lang: clean(body.lang, 8) || 'ko',
        pageName: clean(body.pageName, 40).trim(),
        pageUrl: /^https?:\/\//i.test(String(body.pageUrl || '')) ? clean(body.pageUrl, 200) : '',
        clientId,
        country: clean(request.headers.get('cf-ipcountry'), 4),
        userAgent: clean(request.headers.get('user-agent'), 200),
        status: '접수완료', createdAt,
      };
      await this.ctx.storage.put('feedback:' + fb.id, fb);
      const list = (await this.ctx.storage.get('feedbacks')) || [];
      list.unshift(fb);
      await this.ctx.storage.put('feedbacks', list.slice(0, FEEDBACK_KEEP));
      notifyFeedbackTelegram(this.env, this.ctx, {
        ...fb, baseUrl: this.env.PUBLIC_BASE_URL || '',
      });
      return json({ ok: true, feedback: { id: fb.id, createdAt: fb.createdAt, status: fb.status } });
    }

    /* 관리자: 피드백 목록 + 미확인(접수완료) 건수 */
    if (url.pathname === '/admin/feedback' && request.method === 'GET') {
      const list = (await this.ctx.storage.get('feedbacks')) || [];
      const fresh = list.filter((f) => (f.status || '접수완료') === '접수완료').length;
      return json({
        ok: true,
        counts: { feedback: list.length, feedbackNew: fresh },
        feedbacks: list.map((f) => ({ ...f })),
      });
    }

    /* 관리자: 피드백 상태 변경 (접수완료 / 확인완료) */
    if (url.pathname === '/admin/feedback/status' && request.method === 'POST') {
      const id = clean(body.id, 40).trim();
      const status = clean(body.status, 12).trim();
      if (!/^FB[0-9]{8}-[A-Z2-9]{4}$/.test(id)) return json({ ok: false, error: '피드백 번호가 올바르지 않아요' }, 400);
      if (FEEDBACK_STATUSES.indexOf(status) < 0) return json({ ok: false, error: '바꿀 수 없는 상태예요' }, 400);
      const fb = await this.ctx.storage.get('feedback:' + id);
      if (!fb) return json({ ok: false, error: '피드백을 찾을 수 없어요' }, 404);
      fb.status = status;
      fb.updatedAt = Date.now();
      await this.ctx.storage.put('feedback:' + id, fb);
      const list = (await this.ctx.storage.get('feedbacks')) || [];
      const i = list.findIndex((x) => x.id === id);
      if (i >= 0) { list[i] = fb; await this.ctx.storage.put('feedbacks', list); }
      return json({ ok: true, id, status });
    }

    /* 관리자: 피드백 한 건 지우기 (스팸·검증용) */
    if (url.pathname === '/admin/feedback/delete' && request.method === 'POST') {
      const id = clean(body.id, 40).trim();
      if (!/^FB[0-9]{8}-[A-Z2-9]{4}$/.test(id)) return json({ ok: false, error: '피드백 번호가 올바르지 않아요' }, 400);
      const list = (await this.ctx.storage.get('feedbacks')) || [];
      const next = list.filter((x) => x.id !== id);
      if (next.length === list.length) return json({ ok: false, error: '피드백을 찾을 수 없어요' }, 404);
      await this.ctx.storage.delete('feedback:' + id);
      await this.ctx.storage.put('feedbacks', next);
      return json({ ok: true, id, removed: 1 });
    }

    /* 관리자: 기왓장 + 전문가 상담 접수 내역 + AI 리포트 판매 내역 — 인증은 Worker 에서 확인 */
    if (url.pathname === '/admin/orders') {
      const tiles = (await this.ctx.storage.get('tiles')) || [];
      const consultations = (await this.ctx.storage.get('consultations')) || [];
      const reports = (await this.ctx.storage.get('reports')) || [];
      const received = consultations.filter((c) => (c.status || '접수완료') === '접수완료').length;
      const tileNew = tiles.filter((t) => (t.status || '접수완료') === '접수완료').length;
      return json({
        ok: true,
        counts: { consultations: consultations.length, received, tiles: tiles.length, tileNew, reports: reports.length },
        consultations: consultations.map((c) => ({ ...c })),
        reports: reports.map((r) => ({
          ...reportSummary(r.report), amount: r.amount, clientId: r.clientId,
          question: (r.report && r.report.sections.find((s) => s.quote) || {}).quote || '',
        })),
        tiles: tiles.map((t) => ({
          ...t, themeName: t.themeName || TILE_THEMES[t.theme] || '', phone: t.phone || '',
          status: t.status || '접수완료',
        })),
      });
    }

    /* 관리자: 상태 변경 (전문가 상담: 접수완료 / 배정완료 / 상담완료, 기왓장: 접수완료 / 봉안완료) */
    if (url.pathname === '/admin/status' && request.method === 'POST') {
      const kind = body.kind === 'tile' ? 'tile' : 'consult';
      const orderNo = clean(body.orderNo, 40).trim();
      const status = clean(body.status, 12).trim();
      const allowed = kind === 'tile' ? TILE_STATUSES : CONSULT_STATUSES;
      if (!orderNo) return json({ ok: false, error: '접수번호가 필요해요' }, 400);
      if (allowed.indexOf(status) < 0) return json({ ok: false, error: '바꿀 수 없는 상태예요' }, 400);
      if (kind === 'consult') {
        const c = await this.ctx.storage.get('consult:' + orderNo);
        if (!c) return json({ ok: false, error: '상담 접수를 찾을 수 없어요' }, 404);
        c.status = status; c.updatedAt = Date.now();
        await this.ctx.storage.put('consult:' + orderNo, c);
        const list = (await this.ctx.storage.get('consultations')) || [];
        const i = list.findIndex((x) => x.orderNo === orderNo);
        if (i >= 0) { list[i] = c; await this.ctx.storage.put('consultations', list); }
        return json({ ok: true, kind, orderNo, status });
      }
      const t = await this.ctx.storage.get('tile:' + orderNo);
      if (!t) return json({ ok: false, error: '기왓장을 찾을 수 없어요' }, 404);
      t.status = status; t.updatedAt = Date.now();
      await this.ctx.storage.put('tile:' + orderNo, t);
      const tiles = (await this.ctx.storage.get('tiles')) || [];
      const j = tiles.findIndex((x) => x.orderNo === orderNo);
      if (j >= 0) { tiles[j] = t; await this.ctx.storage.put('tiles', tiles); }
      return json({ ok: true, kind, orderNo, status });
    }
    return json({ ok: false, error: 'not found' }, 404);
  }

  /* 기왓장 저장 + GW 접수번호 발급 (orderNo 중복 방지) */
  async issueTile(order) {
    const meta = order.tile || {};
    const theme = TILE_THEMES[meta.theme] ? meta.theme : 'moonlight';
    const createdAt = Date.now();
    const kst = new Date(createdAt + 9 * 3600 * 1000); // 한국 시간 기준 날짜
    const stamp = String(kst.getUTCFullYear()) +
      String(kst.getUTCMonth() + 1).padStart(2, '0') +
      String(kst.getUTCDate()).padStart(2, '0');
    const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let orderNo = null;
    for (let i = 0; i < 6 && !orderNo; i++) {
      let code = '';
      for (let j = 0; j < 4; j++) code += CODE[Math.floor(Math.random() * CODE.length)];
      const cand = 'GW' + stamp + '-' + code;
      if (!(await this.ctx.storage.get('tile:' + cand))) orderNo = cand;
    }
    if (!orderNo) orderNo = 'GW' + stamp + '-' + createdAt.toString(36).toUpperCase().slice(-6);

    const tile = {
      orderNo, theme, themeName: TILE_THEMES[theme],
      name: clean(meta.applicantName, 20), wish: clean(meta.wish, 80),
      phone: clean(meta.phone, 20),
      amount: order.amount, createdAt, orderId: order.orderId, status: '접수완료',
    };
    await this.ctx.storage.put('tile:' + orderNo, tile);
    const tiles = (await this.ctx.storage.get('tiles')) || [];
    tiles.unshift(tile);
    await this.ctx.storage.put('tiles', tiles.slice(0, TILE_KEEP));
    order.tileOrderNo = orderNo;
    /* 새 기왓장 결제: 관리자에게 텔레그램·문자 알림 (실패는 무시) */
    const notify = {
      kind: 'tile', orderNo, amount: order.amount,
      applicantName: tile.name, phone: tile.phone,
      theme: tile.theme, themeName: tile.themeName, wish: tile.wish,
      baseUrl: this.env.PUBLIC_BASE_URL || '',
    };
    notifyTelegram(this.env, this.ctx, notify);
    notifySms(this.env, this.ctx, notify);
    return tile;
  }

  /* 전문가 상담 접수 저장 + EX 접수번호 발급 (orderNo 중복 방지) */
  async issueConsultation(order) {
    const meta = order.consult || {};
    const paidAt = order.paidAt || Date.now();
    const createdAt = Date.now();
    const kst = new Date(createdAt + 9 * 3600 * 1000); // 한국 시간 기준 날짜
    const stamp = String(kst.getUTCFullYear()) +
      String(kst.getUTCMonth() + 1).padStart(2, '0') +
      String(kst.getUTCDate()).padStart(2, '0');
    const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let orderNo = null;
    for (let i = 0; i < 6 && !orderNo; i++) {
      let code = '';
      for (let j = 0; j < 4; j++) code += CODE[Math.floor(Math.random() * CODE.length)];
      const cand = 'EX' + stamp + '-' + code;
      if (!(await this.ctx.storage.get('consult:' + cand))) orderNo = cand;
    }
    if (!orderNo) orderNo = 'EX' + stamp + '-' + createdAt.toString(36).toUpperCase().slice(-4);

    const consultation = {
      orderNo,
      field: clean(meta.field, 40),
      fieldKey: clean(meta.fieldKey, 20),
      minutes: parseInt(meta.minutes, 10) || 10,
      amount: order.amount,
      modes: Array.isArray(meta.modes) ? meta.modes.slice(0, 3) : [],
      preferredTime: clean(meta.preferredTime, 10),
      applicantName: clean(meta.applicantName, 20),
      phone: clean(meta.phone, 20),
      topic: clean(meta.topic, 200),
      assignedExpert: clean(meta.assignedExpert, 40),
      selectedExpert: clean(meta.selectedExpert, 40),
      selectedExpertId: Math.max(0, parseInt(meta.selectedExpertId, 10) || 0),
      status: '접수완료',
      createdAt, paidAt, orderId: order.orderId,
    };
    await this.ctx.storage.put('consult:' + orderNo, consultation);
    const list = (await this.ctx.storage.get('consultations')) || [];
    list.unshift(consultation);
    await this.ctx.storage.put('consultations', list.slice(0, CONSULT_KEEP));
    order.consultOrderNo = orderNo;
    /* 새 전문가 상담 결제: 관리자 + 선택/배정 전문가에게 텔레그램·문자 동시 알림 (실패는 무시) */
    const notify = {
      kind: 'consult', orderNo, amount: order.amount,
      applicantName: consultation.applicantName, phone: consultation.phone,
      field: consultation.field, minutes: consultation.minutes,
      modes: consultation.modes, preferredTime: consultation.preferredTime,
      topic: consultation.topic,
      expertLabel: consultation.selectedExpert
        ? '직접 선택 · ' + consultation.selectedExpert
        : (consultation.assignedExpert ? '자동 배정 · ' + consultation.assignedExpert : '자동 배정 (무관)'),
      expertName: consultation.selectedExpert || consultation.assignedExpert || '',
      expertTelegramChatId: meta.expertTelegramChatId || '',
      baseUrl: this.env.PUBLIC_BASE_URL || '',
    };
    notifyTelegram(this.env, this.ctx, notify);
    notifySms(this.env, this.ctx, notify);
    return consultation;
  }

  /* AI 사주 리포트 저장 + RP 접수번호·열람키 발급 (orderNo 중복 방지)
   * 결제 승인 순간에 리포트를 만들어 두므로, 다시 들어와도 같은 내용을 본다. */
  /* 개인정보 보관 기간(30일) 정리 — 재열람 기간이 지난 리포트와 생년월일시가 남은 미결제 주문을 실제로 삭제한다.
   * 화면·방침의 '30일 재열람 / 서버 보관 30일'과 같은 숫자(REPORT_KEEP_DAYS)를 쓴다. */
  async purgeExpiredReports(now = Date.now()) {
    const t = Number(now) || Date.now();
    const list = (await this.ctx.storage.get('reports')) || [];
    const alive = [], dead = [];
    for (const r of list) {
      const exp = r && r.report ? Number(r.report.expiresAt || 0) : 0;
      if (exp && t <= exp) alive.push(r); else dead.push(r);
    }
    if (dead.length) {
      for (const r of dead) await this.ctx.storage.delete('report:' + r.orderNo);
      await this.ctx.storage.put('reports', alive);
    }
    /* 결제 전 이탈한 주문(생년월일시가 남아 있음) — storage.list 를 지원하는 Cloudflare DO 런타임에서만 */
    if (typeof this.ctx.storage.list === 'function') {
      try {
        const keepMs = REPORT_KEEP_DAYS * 24 * 3600 * 1000;
        const orders = await this.ctx.storage.list({ prefix: 'order:' });
        for (const [k, o] of orders) {
          if (o && o.report && o.report.birth && t - Number(o.createdAt || 0) > keepMs) await this.ctx.storage.delete(k);
        }
      } catch (e) {}
    }
    return dead.length;
  }

  async issueReport(order) {
    const meta = order.report || {};
    const paidAt = order.paidAt || Date.now();
    await this.purgeExpiredReports(paidAt);
    const kst = new Date(paidAt + 9 * 3600 * 1000);
    const stamp = String(kst.getUTCFullYear()) +
      String(kst.getUTCMonth() + 1).padStart(2, '0') +
      String(kst.getUTCDate()).padStart(2, '0');
    const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let orderNo = null;
    for (let i = 0; i < 6 && !orderNo; i++) {
      let code = '';
      for (let j = 0; j < 4; j++) code += CODE[Math.floor(Math.random() * CODE.length)];
      const cand = 'RP' + stamp + '-' + code;
      if (!(await this.ctx.storage.get('report:' + cand))) orderNo = cand;
    }
    if (!orderNo) orderNo = 'RP' + stamp + '-' + paidAt.toString(36).toUpperCase().slice(-4);
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    const key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

    const report = buildReport(meta.birth, meta.tier || 'basic', orderNo, paidAt);
    report.productName = meta.productName || '';
    report.amount = order.amount;

    const entry = { orderNo, clientId: order.clientId, key, amount: order.amount, report };
    await this.ctx.storage.put('report:' + orderNo, entry);
    const list = (await this.ctx.storage.get('reports')) || [];
    list.unshift(entry);
    await this.ctx.storage.put('reports', list.slice(0, REPORT_KEEP));
    order.reportOrderNo = orderNo;
    order.reportKey = key;

    const notify = {
      kind: 'report', orderNo, amount: order.amount,
      applicantName: meta.birth ? meta.birth.name : '',
      productName: meta.productName || (REPORT_PRODUCTS[order.productId] || {}).name || 'AI 사주 리포트',
      tier: meta.tier || '', baseUrl: this.env.PUBLIC_BASE_URL || '',
    };
    notifyTelegram(this.env, this.ctx, notify);
    notifySms(this.env, this.ctx, notify);
    /* 주문 레코드에는 생년월일시 원본을 남기지 않는다 — 서버 보관은 report:<RP> 한 곳으로 모으고 30일 뒤 파기 */
    order.report = {
      tier: meta.tier || '', productName: meta.productName || '',
      consentAt: meta.consentAt || 0, privacyConsentAt: meta.privacyConsentAt || 0,
    };
    return { report, key };
  }

  async balance(clientId) {
    if (!clientId) return { gift: 0, ticket: 0 };
    return (await this.ctx.storage.get('balance:' + clientId)) || { gift: 0, ticket: 0 };
  }

  /* 연속 접수 제한: 같은 clientId(없으면 IP) 10분에 12건까지 */
  async feedbackAllowed(rateKey) {
    const key = 'fbrate:' + rateKey;
    const now = Date.now();
    const arr = ((await this.ctx.storage.get(key)) || []).filter((t) => now - Number(t) < FEEDBACK_WINDOW_MS);
    if (arr.length >= FEEDBACK_WINDOW_MAX) return false;
    arr.push(now);
    await this.ctx.storage.put(key, arr);
    return true;
  }
}

/* 결제 완료 알림 본문 (기왓장 / 전문가 상담 / 기프트·이용권) — 연락처는 넣지 않는다 */
function paidPayload(data) {
  if (data.tile && data.tile.orderNo) {
    return {
      event: 'tile.paid', orderNo: data.tile.orderNo, amount: data.tile.amount,
      name: data.tile.name, theme: data.tile.theme,
    };
  }
  if (data.consultation && data.consultation.orderNo) {
    const c = data.consultation;
    return {
      event: 'consult.paid', orderNo: c.orderNo, amount: c.amount, field: c.field,
      minutes: c.minutes, modes: c.modes, preferredTime: c.preferredTime,
      applicantName: c.applicantName, topic: c.topic, assignedExpert: c.assignedExpert,
      selectedExpert: c.selectedExpert || '', selectedExpertId: c.selectedExpertId || 0,
    };
  }
  return { event: 'payment.paid', productId: data.productId, amount: data.amount };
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
        expertConsult: expertEnabled(env),
        aiReports: true, reportKeepDays: REPORT_KEEP_DAYS, reportMinAge: REPORT_MIN_AGE,
        products: REPORT_PRODUCTS,
        admin: !!env.ADMIN_PASSWORD,
        telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_ADMIN_CHAT_ID),
        feedback: true,
        joinAlerts: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_ADMIN_CHAT_ID),
        sms: !!(env.SOLAPI_API_KEY && env.SOLAPI_API_SECRET && phoneDigits(env.SOLAPI_SENDER)),
        webhook: !!env.NOTIFY_WEBHOOK_URL,
        time: new Date().toISOString(),
      });
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      return roomStub(url.searchParams.get('room')).fetch(request);
    }

    if ((url.pathname === '/api/payments/prepare' || url.pathname === '/api/payments/create') && request.method === 'POST') {
      return ledger().fetch(new Request('https://ledger/prepare', request));
    }
    /* AI 사주 리포트: 무료 미리보기(결제 전) · 다시 보기 · 내 리포트 목록 */
    if (url.pathname === '/api/reports/preview' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const birth = normalizeBirth(body.birth);
      if (!birth) return json({ ok: false, error: '생년월일(과 태어난 시간)을 확인해 주세요' }, 400);
      /* 입력 화면에서 받은 생년월일시 수집·이용 동의(보관 30일) — 서버에서도 확인한다 */
      if (body.privacyConsent !== true) {
        return json({ ok: false, code: 'PRIVACY_CONSENT_REQUIRED', error: '생년월일시 수집·이용 동의(보관 ' + REPORT_KEEP_DAYS + '일)에 체크해 주세요.' }, 400);
      }
      /* 만 14세 미만 이용 제한 — 개인정보보호법 제22조의2 */
      if (isUnderMinAge(birth.solar)) {
        return json({ ok: false, code: 'UNDER_14', error: '만 ' + REPORT_MIN_AGE + '세 미만은 이용할 수 없어요. (개인정보보호법 제22조의2에 따라 법정대리인 동의 없이 아동의 개인정보를 수집하지 않습니다.)' }, 400);
      }
      return json({ ok: true, preview: buildPreview(birth), keepDays: REPORT_KEEP_DAYS });
    }
    if (url.pathname === '/api/reports' && request.method === 'GET') {
      return ledger().fetch(new Request('https://ledger/reports' + url.search, { method: 'GET' }));
    }
    /* 관리자 페이지 · 관리자 API (ADMIN_PASSWORD Secret 으로 인증) */
    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      return new Response(ADMIN_HTML, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-robots-tag': 'noindex, nofollow',
        },
      });
    }
    if (url.pathname === '/api/admin/orders' && (request.method === 'GET' || request.method === 'POST')) {
      const denied = adminDenied(request, env);
      if (denied) return denied;
      return ledger().fetch(new Request('https://ledger/admin/orders', { method: 'GET' }));
    }
    if (url.pathname === '/api/admin/orders/status' && request.method === 'POST') {
      const denied = adminDenied(request, env);
      if (denied) return denied;
      return ledger().fetch(new Request('https://ledger/admin/status', request));
    }
    /* '불편해요' 피드백: 누구나 접수(POST), 읽기·상태 변경은 관리자만 */
    if (url.pathname === '/api/feedback' && request.method === 'POST') {
      return ledger().fetch(new Request('https://ledger/feedback', request));
    }
    if (url.pathname === '/api/admin/feedback' && request.method === 'GET') {
      const denied = adminDenied(request, env);
      if (denied) return denied;
      return ledger().fetch(new Request('https://ledger/admin/feedback', { method: 'GET' }));
    }
    if (url.pathname === '/api/admin/feedback/status' && request.method === 'POST') {
      const denied = adminDenied(request, env);
      if (denied) return denied;
      return ledger().fetch(new Request('https://ledger/admin/feedback/status', request));
    }
    if (url.pathname === '/api/admin/feedback/delete' && request.method === 'POST') {
      const denied = adminDenied(request, env);
      if (denied) return denied;
      return ledger().fetch(new Request('https://ledger/admin/feedback/delete', request));
    }
    /* 결제 완료 확인서 화면: 상담 접수 단건 (연락처 제외) */
    if (url.pathname === '/api/consultations' && request.method === 'GET') {
      return ledger().fetch(new Request('https://ledger/consultations' + url.search, { method: 'GET' }));
    }
    if (url.pathname === '/api/payments/confirm' && request.method === 'POST') {
      const body = await request.clone().json().catch(() => ({}));
      const res = await ledger().fetch(new Request('https://ledger/confirm', request));
      const data = await res.clone().json().catch(() => ({}));
      if (data.ok && !data.alreadyPaid) {
        ctx.waitUntil(roomStub(body.room || data.room)
          .fetch('https://room/notify', { method: 'POST', body: JSON.stringify({ productId: data.productId, tile: data.tile }) })
          .catch(() => {}));
        notifyWebhook(env, ctx, paidPayload(data));
        /* 기프트·이용권은 발급 기록이 따로 없으니 여기서 텔레그램·문자 알림
         * (기왓장·상담·AI 리포트는 각자 발급 단계에서 알림을 보낸다) */
        if (!data.tile && !data.consultation && !data.report) {
          const prod = PRODUCTS[data.productId];
          const notify = {
            kind: 'gift', orderNo: body.orderId || '', amount: prod ? prod.amount : 0,
            productName: prod ? prod.name : (data.productId || '이용권'),
            expertName: '', baseUrl: env.PUBLIC_BASE_URL || '',
          };
          notifyTelegram(env, ctx, notify);
          notifySms(env, ctx, notify);
        }
      }
      return res;
    }
    if (url.pathname === '/api/payments/balance') {
      return ledger().fetch(new Request('https://ledger/balance' + url.search, request));
    }
    /* 공개 기왓장 목록 (모든 접속자가 3D 기도터·목록에서 공유) */
    if (url.pathname === '/api/tiles' && request.method === 'GET') {
      return ledger().fetch(new Request('https://ledger/tiles' + url.search, { method: 'GET' }));
    }
    if (url.pathname === '/api/payments/return' || url.pathname === '/api/payments/nicepay-return') {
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
          .fetch('https://room/notify', { method: 'POST', body: JSON.stringify({ productId: data.productId, tile: data.tile }) })
          .catch(() => {}));
        notifyWebhook(env, ctx, paidPayload(data));
        if (!data.tile && !data.consultation && !data.report) {
          const prod = PRODUCTS[data.productId];
          const notify = {
            kind: 'gift', orderNo: orderId, amount: prod ? prod.amount : 0,
            productName: prod ? prod.name : (data.productId || '이용권'),
            expertName: '', baseUrl: env.PUBLIC_BASE_URL || '',
          };
          notifyTelegram(env, ctx, notify);
          notifySms(env, ctx, notify);
        }
      }
      const tileQ = data.ok && data.tile && data.tile.orderNo
        ? '&tileOrder=' + encodeURIComponent(data.tile.orderNo) : '';
      const consultQ = data.ok && data.consultation && data.consultation.orderNo
        ? '&consultOrder=' + encodeURIComponent(data.consultation.orderNo) : '';
      const reportQ = data.ok && data.report && data.report.orderNo
        ? '&reportOrder=' + encodeURIComponent(data.report.orderNo) + '&rk=' + encodeURIComponent(data.reportKey || '') : '';
      return Response.redirect(url.origin + '/?paid=' + (data.ok ? encodeURIComponent(orderId) : 'fail') + tileQ + consultQ + reportQ + '#report', 302);
    }

    /* 정적 자산: 원본 HTML은 응답 시에만 연동 스크립트 주입 (파일 무수정) */
    const assetRes = await env.ASSETS.fetch(request);
    const isHtml = url.pathname === '/' || url.pathname === '/index.html' ||
      (assetRes.headers.get('content-type') || '').includes('text/html');
    if (isHtml && assetRes.ok) {
      const html = await assetRes.text();
      const injected = html.includes('</body>')
        ? html.replace('</body>', '<script src="/network-payment.js" defer></script>\n<script src="/report-ui.js" defer></script>\n</body>')
        : html + '<script src="/network-payment.js" defer></script><script src="/report-ui.js" defer></script>';
      return new Response(injected, {
        status: assetRes.status,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }
    return assetRes;
  },
};
