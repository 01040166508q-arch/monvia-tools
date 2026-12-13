// 결제 호출 UI 모듈 — 나이스페이먼츠
// 흐름: POST /api/payments/prepare (주문 생성)
//       -> Mock 이면 바로 POST /api/payments/confirm { mock:true }
//       -> 실결제면 나이스페이 JS SDK 결제창(AUTHNICE.requestPay) 호출
//          인증 완료 시 서버 returnUrl(/api/payments/return)이 승인+지급 처리 후 마을로 복귀
import { apiUrl } from './network.js';

export const PRODUCTS = [
  { id: 'gift', name: '마음전달 기프트', amount: 1900, note: '이웃에게 보내는 선물·메시지 (비환전성)' },
  { id: 'ticket', name: '전문상담·운세 이용권', amount: 1900, note: '고민대화/상세 운세 이용권 (의료 행위가 아님)' },
];

let sdkPromise = null;
function loadNicepaySdk() {
  if (window.AUTHNICE) return Promise.resolve(window.AUTHNICE);
  if (!sdkPromise) {
    sdkPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://pay.nicepay.co.kr/v1/js/';
      s.onload = () => (window.AUTHNICE ? resolve(window.AUTHNICE) : reject(new Error('나이스페이 SDK 로드 실패')));
      s.onerror = () => reject(new Error('나이스페이 SDK 로드 실패'));
      document.head.appendChild(s);
    });
  }
  return sdkPromise;
}

/**
 * @param {object} opts { productId, buyerId, buyerName, room, targetName, message, onStatus }
 * @returns {Promise<{ok:boolean, mock?:boolean, orderId?:string, error?:string}>}
 */
export async function purchase(opts) {
  const onStatus = opts.onStatus || (() => {});
  onStatus('주문을 준비하고 있어요…');

  const prepRes = await fetch(apiUrl('/api/payments/prepare'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      productId: opts.productId,
      buyerId: opts.buyerId,
      buyerName: opts.buyerName,
      room: opts.room,
      targetName: opts.targetName || '',
      message: opts.message || '',
    }),
  });
  const prep = await prepRes.json().catch(() => ({}));
  if (!prepRes.ok) return { ok: false, error: prep.error || '주문 준비 실패' };

  if (prep.mock) {
    // Mock 결제: 실제 돈이 오가지 않음. 서버 검증·지급·실시간 알림 흐름만 테스트.
    onStatus('테스트(Mock) 결제로 진행해요. 실제 금액은 청구되지 않아요.');
    const confRes = await fetch(apiUrl('/api/payments/confirm'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: prep.orderId, mock: true }),
    });
    const conf = await confRes.json().catch(() => ({}));
    if (!confRes.ok || !conf.ok) return { ok: false, error: conf.error || 'Mock 결제 확정 실패' };
    return { ok: true, mock: true, orderId: prep.orderId, balance: conf.balance };
  }

  // 실결제: 나이스페이 결제창 호출. 완료 후 서버 returnUrl 이 승인/지급을 처리합니다.
  onStatus('나이스페이 결제창을 여는 중이에요…');
  const AUTHNICE = await loadNicepaySdk();
  return new Promise((resolve) => {
    AUTHNICE.requestPay({
      clientId: prep.clientKey,
      method: 'card',
      orderId: prep.orderId,
      amount: prep.amount,
      goodsName: prep.goodsName,
      returnUrl: prep.returnUrl,
      fnError: (result) => resolve({ ok: false, error: result?.errorMsg || '결제가 취소됐어요' }),
    });
    // 성공 시 페이지가 returnUrl 로 이동하므로 이 Promise 는 복귀 후 ?pay=ok 로 확인합니다.
  });
}

// 결제창 복귀(?pay=ok|fail) 감지 — main.js 에서 호출
export function readPaymentReturn() {
  const q = new URLSearchParams(location.search);
  const pay = q.get('pay');
  if (!pay) return null;
  q.delete('pay');
  q.delete('orderId');
  const rest = q.toString();
  history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : ''));
  return pay; // 'ok' | 'fail'
}
