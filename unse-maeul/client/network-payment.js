/* 운세마을 원본 무수정 연동 레이어
 * 원본 client/index.html 은 한 줄도 고치지 않는다. 이 스크립트는 서버가 응답할 때만
 * </body> 앞에 주입되며, 원본이 이미 열어 둔 훅(window.NetLayer.connect/sendState,
 * 전역 scene/makePerson/nameSprite/showBubble/addChatMsg/sendChat)만 사용한다.
 * 훅이 없으면 오버레이 UI만으로 동작한다. */
(function () {
  'use strict';
  if (window.__unseNetPayment) return;
  window.__unseNetPayment = true;

  var clientId = localStorage.getItem('unse-client-id');
  if (!clientId) {
    clientId = 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    try { localStorage.setItem('unse-client-id', clientId); } catch (e) {}
  }

  var ws = null, room = 1, myId = null, reconnectTimer = null, lastState = null, entered = false;
  var peers = {}; // id -> {person, target:{x,y,z,ry}, name}
  /* 모바일에서 다른 앱으로 갔다 돌아왔을 때를 위해 마지막 입장 상태를 이 기기에 남긴다.
   * (골목·닉네임·마지막 좌표·시각) 12시간 안이면 새로고침(reload)돼도 바로 그 자리로 들어간다. */
  var SESSION_KEY = 'unse-session-v1';
  var SESSION_KEEP_MS = 12 * 3600 * 1000;
  function readSession() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { d = null; }
    if (!d || typeof d !== 'object' || !d.at) return null;
    if (Date.now() - Number(d.at) > SESSION_KEEP_MS) return null;
    return d;
  }
  function writeSession(patch) {
    var cur = {};
    try { cur = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') || {}; } catch (e) { cur = {}; }
    var next = Object.assign({}, cur, patch || {}, { at: Date.now() });
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(next)); } catch (e) {}
    return next;
  }
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  var session = readSession();
  var spotSavedAt = 0;

  /* ---------- 얼굴 사진 썸네일 (같은 골목 사람들에게만, 64px JPEG) ----------
   * WS 한 메시지는 8KB 까지라 원본 사진을 그대로 보내지 않는다. */
  var FACE_THUMB = 64;
  var myFaceThumb = '', myFaceSrc = null, lastSentFace = '';
  function currentFaceUrl() { return (window.custom && window.custom.face) || ''; }
  function faceThumbOf(src, size, quality, cb) {
    var img = new Image();
    img.onload = function () {
      try {
        var side = Math.min(img.naturalWidth, img.naturalHeight) || 1;
        var cv = document.createElement('canvas');
        cv.width = cv.height = size;
        var g = cv.getContext('2d');
        g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
        cb(cv.toDataURL('image/jpeg', quality));
      } catch (e) { cb(''); }
    };
    img.onerror = function () { cb(''); };
    img.src = src;
  }
  function ensureFaceThumb(cb) {
    var src = currentFaceUrl();
    if (!src) { myFaceSrc = ''; myFaceThumb = ''; cb(''); return; }
    if (src === myFaceSrc && myFaceThumb) { cb(myFaceThumb); return; }
    faceThumbOf(src, FACE_THUMB, 0.6, function (thumb) {
      if (thumb && thumb.length > 6000) {   // 더 조여서 한 번 더
        faceThumbOf(src, 48, 0.5, function (small) { myFaceSrc = src; myFaceThumb = small; cb(small); });
        return;
      }
      myFaceSrc = src; myFaceThumb = thumb; cb(thumb);
    });
  }
  function sendFace(force) {
    ensureFaceThumb(function (thumb) {
      if (!thumb) {
        /* 사진을 뺐으면 다른 사람 화면에서도 지우게 알린다 */
        if (lastSentFace !== '') { lastSentFace = ''; send({ type: 'face', face: '' }); }
        return;
      }
      if (thumb.length > 7000) return;
      if (!force && thumb === lastSentFace) return;
      lastSentFace = thumb;
      send({ type: 'face', face: thumb });
    });
  }
  /* 꾸미기에서 사진을 바꾸면 원래 적용 함수가 끝난 뒤 새 썸네일을 알린다 */
  (function hookFacePhoto() {
    if (typeof window.applyFacePhoto !== 'function' || window.applyFacePhoto.__unseWrapped) return;
    var orig = window.applyFacePhoto;
    window.applyFacePhoto = function () {
      var r = orig.apply(this, arguments);
      try { sendFace(false); } catch (e) {}
      return r;
    };
    window.applyFacePhoto.__unseWrapped = true;
  })();

  /* ---------- 오버레이 UI ---------- */
  var style = document.createElement('style');
  style.textContent =
    '#unseNetBadge{position:fixed;left:50%;top:calc(8px + env(safe-area-inset-top,0px));transform:translateX(-50%);z-index:80;' +
    'background:rgba(24,28,48,.78);color:#fdf3e3;border:1px solid rgba(255,214,160,.35);border-radius:999px;' +
    'padding:5px 12px;font-size:12px;font-weight:700;pointer-events:none;white-space:nowrap}' +
    '#unsePayBtn{position:fixed;right:10px;top:calc(112px + env(safe-area-inset-top,0px));z-index:80;' +
    'background:linear-gradient(135deg,#ff9eb5,#ffb36b);color:#4a2c14;border:none;border-radius:999px;' +
    'padding:8px 12px;font-size:12px;font-weight:900;box-shadow:0 6px 18px rgba(0,0,0,.35);cursor:pointer}' +
    '#unsePayPanel{position:fixed;right:10px;top:calc(154px + env(safe-area-inset-top,0px));z-index:81;width:min(330px,92vw);max-height:70vh;overflow-y:auto;' +
    'background:rgba(24,28,48,.95);color:#fdf3e3;border:1px solid rgba(255,214,160,.35);border-radius:16px;padding:14px;display:none}' +
    '#unsePayPanel h3{margin:0 0 4px;font-size:15px}#unsePayPanel p{margin:0 0 10px;font-size:12px;opacity:.85;line-height:1.5}' +
    '.unseItem{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 10px;margin:6px 0;' +
    'background:rgba(255,243,227,.08);border-radius:11px;font-size:13px}' +
    '.unseItem button{background:#ffb36b;color:#4a2c14;border:none;border-radius:9px;padding:7px 11px;font-weight:900;cursor:pointer}' +
    '#unsePayMsg{font-size:12px;margin-top:8px;min-height:16px;color:#ffd9a0}' +
    /* 다른 창(꾸미기·설정·운세마을·접속자 등)이 열려 있으면 결제 버튼·창은 숨김 — 창과 겹치지 않게 */
    'body.unsePanelOpen #unsePayBtn,body.unsePanelOpen #unsePayPanel{display:none!important}' +
    /* 좁은 화면에서는 알림(toast)이 버튼 아래로 내려오게 */
    '@media (max-width:700px){#toast{top:calc(164px + env(safe-area-inset-top,0px))}}' +
    /* 온라인 기왓장: 3D 기도터에 올라간 소원 기왓장 목록 */
    '.unseTileRow{padding:9px 11px;margin:6px 0;background:rgba(255,243,227,.08);border-radius:11px;border-left:3px solid rgba(255,179,107,.6)}' +
    '.unseTileTop{display:flex;justify-content:space-between;gap:8px;align-items:baseline;font-size:13px}' +
    '.unseTileTop b{font-size:13px}.unseTileTop span{font-size:12px;color:#ffd9a0;font-weight:900;white-space:nowrap}' +
    '.unseTileWish{font-size:13px;margin-top:3px;line-height:1.45;color:#fdf3e3}' +
    '.unseTileMeta{display:flex;justify-content:space-between;gap:8px;margin-top:5px;font-size:11px;opacity:.7}' +
    '.unseTileEmpty{font-size:12px;opacity:.75;margin:4px 0;color:#fdf3e3}' +
    /* 사업자 정보 푸터 (입장 전 화면 맨 아래 · 운세 창 맨 아래) */
    '.unseBizFooter{font-size:11.5px;line-height:1.55;color:rgba(255,247,235,.88);text-align:center;word-break:keep-all;overflow-wrap:anywhere;text-shadow:0 1px 3px rgba(0,0,0,.5)}' +
    '.unseBizFooter p{margin:0}' +
    '.unseBizFooter b{color:#fff8ec;font-weight:800}' +
    '.unseBizFooter .bHead{font-size:12px;color:#ffe9c2;font-weight:800;letter-spacing:.02em}' +
    '.unseBizFooter .bMeta{margin-top:2px}' +
    '.unseBizFooter .bNo{white-space:nowrap}' +
    '#unseBizFooterTop{width:100%;flex:none;padding:12px 16px calc(12px + env(safe-area-inset-bottom,0px));' +
    'background:linear-gradient(180deg,rgba(12,10,34,0) 0%,rgba(12,10,34,.5) 30%,rgba(12,10,34,.8) 100%)}' +
    '#loading.unseBizTall{justify-content:flex-start;overflow-y:auto;-webkit-overflow-scrolling:touch;padding-top:18px}' +
    '#unseBizFooterPanel{flex:none;padding:9px 14px 10px;border-top:1px solid rgba(212,175,105,.28);background:rgba(10,8,32,.42)}' +
    '#unseBizFooterPanel .bHead{font-size:11.5px}' +
    '@media (max-width:430px){.unseBizFooter{font-size:10.5px;line-height:1.5}' +
    '#unseBizFooterPanel{padding:8px 10px 9px}}';
  document.head.appendChild(style);

  /* 원본의 한/영 언어 선택을 따라가요 (원본 문구는 원본 번역기가, 이 레이어 문구는 여기서) */
  function isEn() { return document.documentElement.lang === 'en' || window.__unseLang === 'en'; }
  function L(ko, en) { return isEn() ? en : ko; }

  /* ---------- 사업자 정보 푸터 ----------
   * 카카오 비즈니스 채널 심사는 홈페이지에서 ① 서비스명(운세마을) ② 하단 사업자 정보를 확인한다.
   * 그래서 ① 입장 전(로딩) 화면 맨 아래 ② 운세 창(#fortunePanel) 맨 아래 두 곳에 같은 문구를 둔다.
   * 작은 회색 글씨로 두고, 기존 버튼·안내 문구와 겹치지 않게 흐름 안에 넣는다. */
  var BIZ_INFO = {
    service: '운세마을', company: '몬비아', ceo: '유영범', bizNo: '313-19-02420',
    mail: '2026-전남여수-0338', addr: '전남광주통합특별시 여수시 무선6길 33, 303호(선원동)',
    tel: '010-8278-3217', email: 'yewooda@naver.com'
  };
  function bizFooterHTML() {
    return '<p class="bHead">' + BIZ_INFO.service +
      L(' 사업자 정보', ' business information') + '</p>' +
      '<p class="bMeta">' +
      L('상호 ', 'Business name ') + BIZ_INFO.company + ' · ' +
      L('대표 ', 'CEO ') + BIZ_INFO.ceo + ' · ' +
      L('사업자등록번호 ', 'Business registration no. ') + '<span class="bNo">' + BIZ_INFO.bizNo + '</span></p>' +
      '<p class="bMeta">' +
      L('통신판매업신고 ', 'Mail-order sales registration no. ') + '<span class="bNo">' + BIZ_INFO.mail + '</span> · ' +
      L('사업장 소재지 ', 'Address ') + BIZ_INFO.addr + '</p>' +
      '<p class="bMeta">' +
      L('고객센터 ', 'Customer center ') + '<span class="bNo">' + BIZ_INFO.tel + '</span> · ' +
      L('이메일 ', 'Email ') + '<span class="bNo">' + BIZ_INFO.email + '</span></p>';
  }
  /* 서비스명을 페이지 어디서든 확인할 수 있게 문서 제목·설명도 한 번 더 맞춘다 (이미 맞으면 그대로) */
  try {
    if (!document.title || document.title.indexOf(BIZ_INFO.service) < 0) document.title = BIZ_INFO.service;
  } catch (e) {}

  var bizFooterTop = document.createElement('div');
  bizFooterTop.id = 'unseBizFooterTop';
  bizFooterTop.className = 'unseBizFooter';
  bizFooterTop.setAttribute('data-no-i18n', '');
  bizFooterTop.setAttribute('role', 'contentinfo');
  bizFooterTop.setAttribute('aria-label', L('사업자 정보', 'Business information'));
  bizFooterTop.innerHTML = bizFooterHTML();

  var bizFooterPanel = document.createElement('div');
  bizFooterPanel.id = 'unseBizFooterPanel';
  bizFooterPanel.className = 'unseBizFooter';
  bizFooterPanel.setAttribute('data-no-i18n', '');
  bizFooterPanel.setAttribute('role', 'contentinfo');
  bizFooterPanel.setAttribute('aria-label', L('사업자 정보', 'Business information'));
  bizFooterPanel.innerHTML = bizFooterHTML();

  function mountBizFooters() {
    var loading = document.getElementById('loading');
    if (loading && !bizFooterTop.parentNode) loading.appendChild(bizFooterTop);
    var fp = document.getElementById('fortunePanel');
    if (fp && !bizFooterPanel.parentNode) fp.appendChild(bizFooterPanel);
    layBizTopFooter();
  }
  /* 입장 전 화면 푸터 자리 잡기
   * 기본은 흐름 안(그래서 어떤 화면에서도 안내 문구·버튼과 겹칠 수 없다).
   * 화면에 다 들어가면 맨 아래에 붙여 푸터처럼 보이게 하고,
   * 좁은 화면처럼 넘치면 위에서부터 스크롤되게 만든다. */
  function layBizTopFooter() {
    var loading = document.getElementById('loading');
    if (!loading || !bizFooterTop.parentNode) return;
    bizFooterTop.style.position = 'static';
    bizFooterTop.style.left = bizFooterTop.style.transform = '';
    bizFooterTop.style.bottom = '';
    bizFooterTop.style.marginTop = '14px';
    loading.style.paddingBottom = '';
    loading.classList.remove('unseBizTall');
    var fits = loading.scrollHeight <= loading.clientHeight + 1;
    if (fits) {
      bizFooterTop.style.position = 'absolute';
      bizFooterTop.style.left = '50%';
      bizFooterTop.style.bottom = '0';
      bizFooterTop.style.transform = 'translateX(-50%)';
      bizFooterTop.style.marginTop = '0';
      var h = bizFooterTop.offsetHeight || 0;
      loading.style.paddingBottom = (h + 12) + 'px';
      if (loading.scrollHeight > loading.clientHeight + 1) {   // 붙였더니 넘치면 흐름으로 되돌린다
        bizFooterTop.style.position = 'static';
        bizFooterTop.style.left = bizFooterTop.style.transform = '';
        bizFooterTop.style.bottom = '';
        bizFooterTop.style.marginTop = '14px';
        loading.style.paddingBottom = '';
        fits = false;
      }
    }
    if (!fits) loading.classList.add('unseBizTall');
  }
  window.__unseBizFooterLayout = layBizTopFooter;
  mountBizFooters();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountBizFooters);
  window.addEventListener('load', mountBizFooters);
  window.addEventListener('resize', layBizTopFooter);
  window.addEventListener('orientationchange', layBizTopFooter);
  setTimeout(layBizTopFooter, 1200);   // 웹폰트가 늦게 와 높이가 바뀌는 경우

  var badge = document.createElement('div');
  badge.id = 'unseNetBadge';
  badge.setAttribute('data-no-i18n', '');
  badge.textContent = L('🌐 실시간 연결 준비 중…', '🌐 Connecting…');
  document.body.appendChild(badge);

  var payBtn = document.createElement('button');
  payBtn.id = 'unsePayBtn';
  payBtn.type = 'button';
  payBtn.setAttribute('data-no-i18n', '');
  payBtn.textContent = L('💝 마음전달 기프트', '💝 Gift');
  document.body.appendChild(payBtn);

  /* 2026-12-19: '전문상담가 이용권'은 원천사 금지업종 우려로 내렸다(나이스페이 심사 보완).
   * 유료 운세 상품은 화면 안 'AI 사주 리포트'(/report-ui.js)로만 판매한다. */
  var PRODUCTS = [
    { id: 'gift-heart', ko: '💝 마음전달 기프트 (하트 메시지)', en: '💝 Heart message gift', amount: 1900 },
    { id: 'gift-coffee', ko: '☕ 마음전달 기프트 (커피 한 잔 마음)', en: '☕ Coffee gift', amount: 1900 },
    { id: 'gift-flower', ko: '🌸 마음전달 기프트 (꽃 한 송이 마음)', en: '🌸 Flower gift', amount: 1900 }
  ];
  var panel = document.createElement('div');
  panel.id = 'unsePayPanel';
  panel.setAttribute('data-no-i18n', '');
  function panelHTML() {
    return '<h3>' + L('💝 마음전달 기프트', '💝 Gift') + '</h3>' +
      '<p>' + L('이웃에게 보내는 비환전성 선물·메시지 아이템이에요. 유료 운세 상품은 [AI 사주 리포트] 탭에서 확인하실 수 있어요.',
        'Gifts are non-exchangeable in-app items you send to a neighbor. Paid fortune reports are on the AI report tab.') +
      ' <span id="unseBalance"></span></p>' +
      PRODUCTS.map(function (p) {
        return '<div class="unseItem"><span>' + L(p.ko, p.en) + '<br><b>' + p.amount.toLocaleString() + L('원', ' KRW') + '</b></span>' +
          '<button type="button" data-product="' + p.id + '">' + L('결제', 'Pay') + '</button></div>';
      }).join('') +
      '<div id="unsePayMsg"></div>';
  }
  panel.innerHTML = panelHTML();
  document.body.appendChild(panel);
  payBtn.addEventListener('click', function () {
    panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
    refreshBalance();
  });

  /* 원본 창이 열려 있는 동안은 결제 버튼을 숨겨요 (오른쪽 위 자리라 꾸미기 창 등과 겹침) */
  var PANEL_SEL = '#dressPanel.open,#fortunePanel.open,#visitorPanel.open,#socialPanel.open,' +
    '#reactTray.open,#sightCard.open,#sightList.open,#feedbackSheet.open,#farewell.open,.panel.open';
  var lastPanelOpen = null;
  function syncPayVisibility() {
    var open = false;
    try { open = !!document.querySelector(PANEL_SEL); } catch (e) { open = false; }
    if (open === lastPanelOpen) return;
    lastPanelOpen = open;
    document.body.classList.toggle('unsePanelOpen', open);
    if (open) panel.style.display = 'none';
  }
  try {
    new MutationObserver(syncPayVisibility).observe(document.body, {
      attributes: true, subtree: true, attributeFilter: ['class']
    });
  } catch (e) {}
  syncPayVisibility();

  /* 원본 언어 토글이 바뀌면 이 레이어 문구도 같이 바뀌게 */
  function applyOwnLang() {
    payBtn.textContent = L('💝 마음전달 기프트', '💝 Gift');
    panel.innerHTML = panelHTML();
    var bizLabel = L('사업자 정보', 'Business information');
    [bizFooterTop, bizFooterPanel].forEach(function (f) {
      if (!f) return;
      f.innerHTML = bizFooterHTML();
      f.setAttribute('aria-label', bizLabel);
    });
    layBizTopFooter();
    if (lastCount === null) badge.textContent = L('🌐 실시간 연결 준비 중…', '🌐 Connecting…');
    else setBadge(lastCount);
    refreshBalance();
    // 온라인 기왓장: 목록·확인서 문구도 언어를 따라가요 (스크롤 이동 없이 다시 그림)
    if (typeof renderTiles === 'function') renderTiles();
    if (lastTile && typeof showTileConfirmation === 'function') {
      var fb = document.getElementById('fBody');
      var scrollTop = fb ? fb.scrollTop : 0;
      showTileConfirmation(lastTile, true);
      if (fb) fb.scrollTop = scrollTop;
    }
    // 전문가 상담: 버튼·전문가 선택·확인서 문구도 언어를 따라가요
    try { if (typeof refreshConsultI18n === 'function') refreshConsultI18n(); } catch (e) {}
    // '불편해요' 모달 버튼·안내 문구도 언어를 따라가요
    try { if (typeof window.__unseFbI18n === 'function') window.__unseFbI18n(); } catch (e) {}
  }
  try {
    new MutationObserver(applyOwnLang).observe(document.documentElement, {
      attributes: true, attributeFilter: ['lang']
    });
  } catch (e) {}

  function payMsg(t) { var el = document.getElementById('unsePayMsg'); if (el) el.textContent = t; }
  window.addEventListener('resize', syncPayVisibility);
  function refreshBalance() {
    fetch('/api/payments/balance?clientId=' + encodeURIComponent(clientId))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var el = document.getElementById('unseBalance');
        if (el && d && d.balance) el.textContent = L('보유: 기프트 ' + (d.balance.gift || 0) + '개 · 이용권 ' + (d.balance.ticket || 0) + '장', 'Balance: ' + (d.balance.gift || 0) + ' gifts · ' + (d.balance.ticket || 0) + ' passes');
      }).catch(function () {});
  }

  /* ---------- 결제: prepare → 나이스페이 결제창(또는 Mock) → confirm ---------- */
  function loadNicePay() {
    return new Promise(function (resolve, reject) {
      if (window.AUTHNICE) return resolve();
      var s = document.createElement('script');
      s.src = 'https://pay.nicepay.co.kr/v1/js/';
      s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  /* 다른 화면(AI 사주 리포트)이 같은 나이스페이 결제창 설정을 쓰도록 열어 둔다 */
  window.__unsePay = {
    loadNicePay: loadNicePay,
    clientId: clientId,
    room: function () { return room; },
    send: function (obj) { try { send(obj); } catch (e) {} },
    refreshBalance: function () { try { refreshBalance(); } catch (e) {} }
  };
  function buy(productId) {
    payMsg('주문 만드는 중…');
    fetch('/api/payments/prepare', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: productId, clientId: clientId, room: room })
    }).then(function (r) { return r.json(); }).then(function (order) {
      if (!order || !order.orderId) throw new Error((order && order.error) || '주문 실패');
      if (order.mock) {
        // 키 미설정 Mock 모드: 실제 청구 없이 서버 confirm 흐름만 검증
        return fetch('/api/payments/confirm', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orderId: order.orderId, clientId: clientId, room: room, mock: true })
        }).then(function (r) { return r.json(); }).then(function (res) {
          if (!res.ok) throw new Error(res.error || 'Mock 결제 실패');
          payMsg('✅ (Mock) 지급 완료! 실제 청구는 없었어요.');
          refreshBalance();
          send({ type: 'payment', productId: productId });
        });
      }
      return loadNicePay().then(function () {
        window.AUTHNICE.requestPay({
          clientId: order.clientKey,
          method: 'cardAndEasyPay',
          orderId: order.orderId,
          amount: order.amount,
          goodsName: order.goodsName,
          returnUrl: location.origin + '/api/payments/return',
          fnError: function (e) { payMsg('결제 오류: ' + (e && e.errorMsg || '취소됐어요')); }
        });
      });
    }).catch(function (e) { payMsg('⚠️ ' + e.message); });
  }
  panel.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-product]');
    if (b) buy(b.getAttribute('data-product'));
  });
  /* ---------- 온라인 기왓장 (나이스페이 실결제 + 서버 저장 + 3D 기도터 모두에게 공유) ---------- */
  var TILE_THEME_LABEL = {
    moonlight: { ko: '달빛 소원 기와', en: 'Moonlight wish tile', emoji: '🌙' },
    sunrise:   { ko: '해돋이 기와', en: 'Sunrise tile', emoji: '🌅' },
    health:    { ko: '건강·평안 기와', en: 'Health & peace tile', emoji: '💪' },
    wealth:    { ko: '사업·재물 기와', en: 'Business & wealth tile', emoji: '💰' },
    love:      { ko: '인연·가족 기와', en: 'Love & family tile', emoji: '💞' },
    study:     { ko: '학업·합격 기와', en: 'Study & exam tile', emoji: '📚' },
    peace:     { ko: '마음 평안 기와', en: 'Peace of mind tile', emoji: '🕊️' },
    thanks:    { ko: '감사·축원 기와', en: 'Gratitude & blessing tile', emoji: '🙏' }
  };
  var tilesCache = [], tileSeen = {}, lastTile = null;

  function escH(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function themeInfo(t) {
    return TILE_THEME_LABEL[(t && t.theme) || 'moonlight'] ||
      { ko: (t && t.themeName) || '소원 기와', en: (t && t.themeName) || 'Wish tile', emoji: '🏯' };
  }
  function themeText(t) { var i = themeInfo(t); return i.emoji + ' ' + L(i.ko, i.en); }
  function wonText(n) {
    return Number(n || 0).toLocaleString(isEn() ? 'en-US' : 'ko-KR') + L('원', ' KRW');
  }
  function tileHint(t) { var el = document.getElementById('tileHint'); if (el) el.textContent = t || ''; }
  function focusEl(id) { var el = document.getElementById(id); if (el && el.focus) { try { el.focus(); } catch (e) {} } }

  /* 3D 기도터에 한 장씩 봉안 (같은 접수번호는 한 번만) */
  function addTileToScene(t) {
    if (!t || !t.orderNo || tileSeen[t.orderNo]) return;
    tileSeen[t.orderNo] = true;
    try {
      if (typeof window.addTilePrayer === 'function') window.addTilePrayer(t.name || L('소원', 'Wish'));
    } catch (e) {}
  }
  function renderTiles() {
    var box = document.getElementById('tileList'); if (!box) return;
    if (!tilesCache.length) {
      box.innerHTML = '<p class="unseTileEmpty">' +
        L('아직 봉안된 기왓장이 없어요. 첫 기왓장의 주인이 되어 보세요.',
          'No tiles enshrined yet. Be the first to place one.') + '</p>';
      return;
    }
    box.innerHTML = tilesCache.slice(0, 100).map(function (t) {
      return '<div class="unseTileRow">' +
        '<div class="unseTileTop"><b>' + escH(themeText(t)) + '</b><span>' + escH(wonText(t.amount)) + '</span></div>' +
        '<div class="unseTileWish">“' + escH(t.wish) + '”</div>' +
        '<div class="unseTileMeta"><span>' + escH(t.name) + '</span><span>' + escH(t.orderNo) + '</span></div>' +
        '</div>';
    }).join('');
  }
  function upsertTile(t) {
    if (!t || !t.orderNo) return;
    tilesCache = [t].concat(tilesCache.filter(function (x) { return x.orderNo !== t.orderNo; }));
    renderTiles();
  }
  function loadTiles() {
    fetch('/api/tiles').then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.tiles) return;
      tilesCache = d.tiles;
      tilesCache.forEach(addTileToScene);
      renderTiles();
    }).catch(function () { renderTiles(); });
  }

  function copyTileText(text, btn) {
    if (typeof window.copyText === 'function') { window.copyText(text, btn); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { if (btn) { var o = btn.textContent; btn.textContent = L('복사됐어요 ✓', 'Copied ✓'); setTimeout(function () { btn.textContent = o; }, 1800); } }).catch(function () {});
    }
  }
  function saveTileText(name, text) {
    if (typeof window.downloadText === 'function') { window.downloadText(name, text); return; }
    try {
      var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 600);
    } catch (e) {}
  }
  function tileReceiptText(t) {
    var when = '';
    try { when = new Date(t.createdAt).toLocaleString(isEn() ? 'en-US' : 'ko-KR'); } catch (e) {}
    return L('[운세마을 온라인 기왓장 봉안 확인서]', '[Fortune Village online roof-tile receipt]') + '\n' +
      L('접수번호: ', 'Receipt no.: ') + t.orderNo + '\n' +
      L('기와 테마: ', 'Tile theme: ') + themeText(t) + '\n' +
      L('봉안자: ', 'Name: ') + t.name + '\n' +
      L('소원: ', 'Wish: ') + t.wish + '\n' +
      L('봉안 금액: ', 'Amount: ') + wonText(t.amount) + '\n' +
      L('봉안 일시: ', 'Enshrined at: ') + when + '\n';
  }

  /* 결제 승인 후: 접수번호 확인서 + 3D 기도터 + 목록에 즉시 반영 */
  function showTileConfirmation(t, noScroll) {
    if (!t || !t.orderNo) return;
    lastTile = t;
    addTileToScene(t);
    upsertTile(t);
    var box = document.getElementById('tileSummary'); if (!box) return;
    var when = '';
    try {
      when = new Date(t.createdAt).toLocaleString(isEn() ? 'en-US' : 'ko-KR',
        { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (e) {}
    box.innerHTML = '<h4>' + L('🏯 기왓장 봉안 확인서', '🏯 Roof-tile enshrinement receipt') + '</h4>' +
      '<div class="tileRow"><b>' + L('접수번호', 'Receipt no.') + '</b><span>' + escH(t.orderNo) + '</span></div>' +
      '<div class="tileRow"><b>' + L('기와 테마', 'Tile theme') + '</b><span>' + escH(themeText(t)) + '</span></div>' +
      '<div class="tileRow"><b>' + L('봉안자', 'Name') + '</b><span>' + escH(t.name) + '</span></div>' +
      '<div class="tileRow"><b>' + L('소원', 'Wish') + '</b><span>' + escH(t.wish) + '</span></div>' +
      '<div class="tileRow"><b>' + L('봉안 금액', 'Amount') + '</b><span>' + escH(wonText(t.amount)) + '</span></div>' +
      '<div class="tileRow"><b>' + L('봉안 일시', 'Enshrined at') + '</b><span>' + escH(when) + '</span></div>' +
      '<div class="realBtns">' +
      '<button type="button" data-tile="copy">' + L('📋 확인서 복사', '📋 Copy receipt') + '</button>' +
      '<button type="button" class="ghost" data-tile="save">' + L('확인서 저장', 'Save receipt') + '</button>' +
      '</div>' +
      '<p class="note" style="margin-top:10px">' +
      L('기도터에 실제로 봉안됐어요. 접수번호로 봉안 내역을 확인할 수 있어요.',
        'It is enshrined at the prayer spot. Keep the receipt number to check it later.') + '</p>';
    box.classList.add('show');
    var copyBtn = box.querySelector('[data-tile="copy"]');
    var saveBtn = box.querySelector('[data-tile="save"]');
    if (copyBtn) copyBtn.addEventListener('click', function () { copyTileText(tileReceiptText(t), copyBtn); });
    if (saveBtn) saveBtn.addEventListener('click', function () {
      saveTileText('운세마을-기왓장-봉안-확인서-' + t.orderNo + '.txt', tileReceiptText(t));
    });
    if (!noScroll) {
      setTimeout(function () { try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} }, 120);
    }
  }

  function showTileByOrder(orderNo) {
    if (!orderNo) return;
    fetch('/api/tiles?orderNo=' + encodeURIComponent(orderNo)).then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.tiles || !d.tiles[0]) return;
      try { if (window.openFortune) window.openFortune('prayer'); } catch (e) {}
      setTimeout(function () {
        showTileConfirmation(d.tiles[0]);
        var sec = document.getElementById('tileSection');
        if (sec && sec.scrollIntoView) { try { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }
      }, 420);
    }).catch(function () {});
  }

  /* 결제 생성 → 나이스페이 결제창(또는 Mock) */
  function payTile(p) {
    p = p || {};
    var name = String(p.name || '').trim();
    var phone = String(p.phone || '').trim();
    var wish = String(p.wish || '').trim();
    var theme = String(p.theme || 'moonlight');
    var amount = parseInt(p.amount, 10) || 1000;
    if (!name) {
      tileHint(L('봉안자 이름을 먼저 넣어주세요. ⭐ 내 정보를 넣었다면 자동으로 채워져요.',
        'Please enter the name for your tile. ⭐ Saved info fills it in.'));
      focusEl('tileName'); return;
    }
    if (!wish) {
      tileHint(L('기왓장에 새길 소원을 한 줄 적어주세요.', 'Write a one-line wish for your tile.'));
      focusEl('tileWish'); return;
    }
    if (phone && phone.replace(/[^0-9]/g, '').length < 9) {
      tileHint(L('연락처 숫자를 확인해 주세요. 비워두어도 결제할 수 있어요.',
        'Check the contact number, or leave it empty.'));
      focusEl('tilePhone'); return;
    }
    tileHint(L('결제창을 준비하고 있어요…', 'Preparing the payment window…'));
    fetch('/api/payments/create', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        productId: 'wish_tile', amount: amount, theme: theme,
        applicantName: name, phone: phone, wish: wish,
        clientId: clientId, room: room
      })
    }).then(function (r) { return r.json(); }).then(function (order) {
      if (!order || !order.orderId) throw new Error((order && order.error) || L('주문을 만들지 못했어요.', 'Could not create the order.'));
      if (order.mock) {
        return fetch('/api/payments/confirm', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orderId: order.orderId, clientId: clientId, room: room, mock: true })
        }).then(function (r) { return r.json(); }).then(function (res) {
          if (!res.ok) throw new Error(res.error || L('Mock 결제 실패', 'Mock payment failed'));
          tileHint(L('✅ (Mock) 기왓장이 봉안됐어요. 실제 청구는 없었어요.',
            '✅ (Mock) Tile enshrined. Nothing was charged.'));
          if (res.tile) showTileConfirmation(res.tile);
        });
      }
      return loadNicePay().then(function () {
        if (!window.AUTHNICE) throw new Error(L('결제 모듈을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.', 'Could not load the payment module. Please try again shortly.'));
        window.AUTHNICE.requestPay({
          clientId: order.clientKey,
          method: 'cardAndEasyPay',
          orderId: order.orderId,
          amount: order.amount,
          goodsName: order.goodsName,
          returnUrl: location.origin + '/api/payments/return',
          fnError: function (e) {
            tileHint(L('결제 오류: ', 'Payment error: ') + ((e && e.errorMsg) || L('취소됐어요', 'cancelled')));
          }
        });
      });
    }).catch(function (e) { tileHint('⚠️ ' + (e && e.message ? e.message : e)); });
  }
  window.UnseTiles = { pay: payTile, refresh: loadTiles, show: showTileByOrder };

  /* ================= 전문가 상담: 나이스페이 실결제 + 서버 접수 (EX 접수번호) =================
   * 원본 화면의 [전문가 상담] 탭(#expertBtn)을 그대로 쓰지 않고, 결제·서버 접수 흐름으로 바꿔 끼워요.
   * 금액은 서버가 분야·시간으로 다시 계산하니 화면의 숫자는 표시용입니다. */
  var EXPERT_PRICES = {
    '사주 명리 전문가': { 10: 9900, 20: 16900, 30: 21900 },
    '타로 전문가': { 10: 7900, 20: 13900, 30: 18900 },
    '손금·관상 전문가': { 10: 7900, 20: 11900, 30: 15900 },
    '궁합 전문가': { 10: 9900, 20: 16900, 30: 21900 },
    '기도·축원 전문가': { 10: 7900, 20: 12900, 30: 17900 },
    '종합 운세 전문가': { 10: 8900, 20: 14900, 30: 19900 }
  };
  var pickedExpert = null;   // {id, stage, field} 소비자가 직접 고른 전문가
  var lastConsult = null;    // 마지막 접수 확인서

  function digitsOnly(v) { return String(v == null ? '' : v).replace(/[^0-9]/g, ''); }
  function expertVal(id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; }
  function curFieldName() {
    if (typeof window.expertField === 'string' && window.expertField) return window.expertField;
    var on = document.querySelector('#expertGrid .templeBtn.on');
    return on ? on.getAttribute('data-field') : '사주 명리 전문가';
  }
  function curMinuteValue() {
    var m = parseInt(window.expertMinutes, 10);
    if (m === 10 || m === 20 || m === 30) return m;
    var on = document.querySelector('#expertDuration .chip.on');
    var n = on ? parseInt(digitsOnly(on.textContent), 10) : 10;
    return (n === 20 || n === 30) ? n : 10;
  }
  function curModeList() {
    if (Object.prototype.toString.call(window.expertModes) === '[object Array]' && window.expertModes.length) {
      return window.expertModes.slice(0, 3);
    }
    var out = [], chips = document.querySelectorAll('#expertMode .chip');
    for (var i = 0; i < chips.length; i++) if (chips[i].classList.contains('on')) out.push(chips[i].getAttribute('data-mode'));
    return out.length ? out : ['채팅 상담'];
  }
  function curTimeBand() {
    if (typeof window.expertTime === 'string' && window.expertTime) return window.expertTime;
    var on = document.querySelector('#expertTime .chip.on');
    return on ? on.getAttribute('data-time') : '저녁';
  }
  function expertPool(field) {
    var all = window.__betaExperts || [];
    return all.filter(function (x) { return x && x.field === field; });
  }

  /* 희망 전문가 고르기 (승인 전문가가 없으면 분야 배정 대기 안내) */
  function pickButtonHTML(key, text, on) {
    return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-pick="' + escH(key) +
      '" aria-pressed="' + (on ? 'true' : 'false') + '">' + escH(text) + '</button>';
  }
  function renderExpertPicker() {
    var box = document.getElementById('expertPick');
    var hint = document.getElementById('expertPickHint');
    if (!box) return;
    var field = curFieldName();
    var pool = expertPool(field);
    if (pickedExpert && pickedExpert.field !== field) pickedExpert = null;
    if (pickedExpert && !pool.some(function (x) { return String(x.id) === String(pickedExpert.id); })) pickedExpert = null;
    var html = pickButtonHTML('auto', L('🤝 자동 배정 (무관)', '🤝 Auto match (any expert)'), !pickedExpert);
    pool.forEach(function (x) {
      html += pickButtonHTML('e' + x.id, '🧑‍🏫 ' + x.stage, !!pickedExpert && String(pickedExpert.id) === String(x.id));
    });
    box.innerHTML = html;
    if (hint) {
      hint.textContent = !pool.length
        ? L('이 분야는 아직 승인 전문가가 없어 「분야 배정 대기」로 접수돼요. 전문가가 등록되면 이 분야 신청을 우선 연결해요.',
            'No approved expert in this field yet, so your request is queued and connected first once one is approved.')
        : pickedExpert
          ? L('선택: ' + pickedExpert.stage + ' (' + field + ') · 이 전문가에게 우선 연결해요.',
              'Selected: ' + pickedExpert.stage + ' — we connect you to this expert first.')
          : L('전문가를 직접 고르면 그 분에게 먼저 연결하고, 「자동 배정」이면 조건에 맞는 승인 전문가에게 배정해요.',
              'Pick an expert to be connected to them first, or use auto match to be matched with a suitable approved expert.');
    }
  }

  var pickBox = document.getElementById('expertPick');
  if (pickBox) pickBox.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-pick]');
    if (!b) return;
    var key = b.getAttribute('data-pick'), field = curFieldName();
    if (key === 'auto') pickedExpert = null;
    else {
      var id = key.slice(1);
      var hit = expertPool(field).filter(function (x) { return String(x.id) === String(id); })[0];
      pickedExpert = hit ? { id: hit.id, stage: hit.stage, field: field } : null;
    }
    renderExpertPicker();
    if (typeof window.tapBell === 'function') window.tapBell();
  });

  function scrollToForm() {
    var a = document.getElementById('expertFormStart');
    if (!a || !a.scrollIntoView) return;
    try { a.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
  }

  /* 확인서 · 안내 문구 */
  function consultWon(n) { return Number(n || 0).toLocaleString(isEn() ? 'en-US' : 'ko-KR') + L('원', ' KRW'); }
  function expertChoiceText(c) {
    if (c && c.selectedExpert) return L('직접 선택 · ' + c.selectedExpert, 'Chosen by you · ' + c.selectedExpert);
    if (c && c.assignedExpert) return L('자동 배정 · ' + c.assignedExpert, 'Auto-matched · ' + c.assignedExpert);
    return L('자동 배정 (무관) · 조건에 맞는 승인 전문가', 'Auto match (any expert)');
  }
  function consultReceiptText(c) {
    var when = '';
    try { when = new Date(c.paidAt || c.createdAt).toLocaleString(isEn() ? 'en-US' : 'ko-KR'); } catch (e) {}
    return L('[운세마을 전문가 상담 접수 · 결제 완료 확인서]', '[Fortune Village expert consultation receipt]') + '\n' +
      L('접수번호: ', 'Receipt no.: ') + (c.orderNo || '') + '\n' +
      L('상담 분야: ', 'Field: ') + (c.field || '') + ' · ' + (c.minutes || 10) + L('분', ' min') + '\n' +
      L('결제 금액: ', 'Paid: ') + consultWon(c.amount) + '\n' +
      L('희망 전문가: ', 'Expert: ') + expertChoiceText(c) + '\n' +
      L('상담 방식: ', 'Method: ') + ((c.modes || []).join(' · ') || '-') + ' / ' + L(c.preferredTime || '-', c.preferredTime || '-') + '\n' +
      L('신청자: ', 'Name: ') + (c.applicantName || '') + '\n' +
      L('고민: ', 'Concern: ') + (c.topic || '') + '\n' +
      L('접수 상태: ', 'Status: ') + (c.status || '접수완료') + '\n' +
      L('접수 일시: ', 'Received at: ') + when + '\n';
  }
  function rowHTML(k, v) { return '<div class="tileRow"><b>' + escH(k) + '</b><span>' + escH(v) + '</span></div>'; }

  function showConsultReceipt(c, noScroll) {
    if (!c || !c.orderNo) return;
    lastConsult = c;
    var box = document.getElementById('expertSummary');
    if (!box) return;
    box.setAttribute('data-no-i18n', '');
    var when = '';
    try {
      when = new Date(c.paidAt || c.createdAt).toLocaleString(isEn() ? 'en-US' : 'ko-KR',
        { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (e) {}
    box.innerHTML = '<h4>' + L('💳 전문가 상담 접수 · 결제 완료 확인서', '💳 Expert consultation · payment complete') + '</h4>' +
      rowHTML(L('접수번호', 'Receipt no.'), c.orderNo) +
      rowHTML(L('상담 분야', 'Field'), (c.field || '') + ' · ' + (c.minutes || 10) + L('분', ' min')) +
      rowHTML(L('결제 금액', 'Paid'), consultWon(c.amount)) +
      rowHTML(L('희망 전문가', 'Expert'), expertChoiceText(c)) +
      rowHTML(L('상담 방식', 'Method'), ((c.modes || []).join(' · ') || '-') + ' / ' + (c.preferredTime || '-') + L(' 희망', ' preferred')) +
      rowHTML(L('신청자', 'Name'), c.applicantName || '') +
      rowHTML(L('고민', 'Concern'), c.topic || '') +
      rowHTML(L('접수 상태', 'Status'), c.status || L('접수완료', 'Received')) +
      rowHTML(L('접수 일시', 'Received at'), when) +
      '<div class="realBtns">' +
      '<button type="button" data-consult="copy">' + L('📋 확인서 복사', '📋 Copy receipt') + '</button>' +
      '<button type="button" class="ghost" data-consult="save">' + L('확인서 저장', 'Save receipt') + '</button>' +
      '</div>' +
      '<p class="note" style="margin-top:10px">' +
      L('결제가 확인돼 상담 접수가 완료됐어요. 접수번호로 문의할 수 있고, 전문가 배정·일정은 운영자가 연락으로 안내해요.',
        'Payment confirmed and your consultation is booked. Keep the receipt number, and the operator will contact you about the expert and schedule.') +
      '</p>';
    box.classList.add('show');
    var copyBtn = box.querySelector('[data-consult="copy"]');
    var saveBtn = box.querySelector('[data-consult="save"]');
    if (copyBtn) copyBtn.addEventListener('click', function () { copyTileText(consultReceiptText(c), copyBtn); });
    if (saveBtn) saveBtn.addEventListener('click', function () {
      saveTileText('운세마을-전문가상담-접수확인서-' + c.orderNo + '.txt', consultReceiptText(c));
    });
    if (!noScroll) setTimeout(function () { try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} }, 140);
  }

  function showConsultByOrder(orderNo) {
    if (!orderNo) return;
    fetch('/api/consultations?orderNo=' + encodeURIComponent(orderNo))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var c = d && d.consultations && d.consultations[0];
        if (!c) return;
        try { if (window.openFortune) window.openFortune('expert'); } catch (e) {}
        setTimeout(function () {
          showConsultReceipt(c);
          renderExpertPicker();
        }, 380);
      }).catch(function () {});
  }

  /* 신청 · 결제 */
  function expertBtnLabel() { return L('💳 결제하고 전문가 연결 신청', '💳 Pay & request expert matching'); }
  function expertPayHint(t) {
    var el = document.getElementById('expertPayHint');
    if (!el) {
      el = document.createElement('p');
      el.className = 'note'; el.id = 'expertPayHint'; el.setAttribute('data-no-i18n', '');
      el.style.margin = '10px 0 0';
      var b = document.getElementById('expertBtn');
      if (b && b.parentNode) b.parentNode.insertBefore(el, b.nextSibling);
    }
    el.textContent = t || '';
  }
  function focusEl2(id) { var el = document.getElementById(id); if (el && el.focus) { try { el.focus(); } catch (e) {} } }

  function submitConsult() {
    var name = expertVal('expertName'), phone = expertVal('expertPhone'), topic = expertVal('expertTopic');
    if (!name) { expertPayHint(L('이름(닉네임)을 먼저 넣어 주세요.', 'Please enter your name first.')); focusEl2('expertName'); return; }
    if (digitsOnly(phone).length < 9) {
      expertPayHint(L('연락처를 확인해 주세요. 상담 연결에 꼭 필요해요.', 'Please check your contact number — we need it to connect you.'));
      focusEl2('expertPhone'); return;
    }
    if (topic.length < 2) {
      expertPayHint(L('상담받고 싶은 고민을 한두 줄 적어 주세요.', 'Please write your concern in a line or two.'));
      focusEl2('expertTopic'); return;
    }
    var field = curFieldName(), minutes = curMinuteValue(), modes = curModeList(), time = curTimeBand();
    if (pickedExpert && pickedExpert.field !== field) pickedExpert = null;
    var chosen = pickedExpert;
    var assigned = null;
    if (!chosen && typeof window.__betaAssign === 'function') {
      try { assigned = window.__betaAssign(field, modes, time); } catch (e) { assigned = null; }
    }
    var price = (EXPERT_PRICES[field] || EXPERT_PRICES['종합 운세 전문가'])[minutes];
    expertPayHint(L('상담료 ' + price.toLocaleString('ko-KR') + '원 결제창을 준비하고 있어요…',
      'Preparing the ' + price.toLocaleString('en-US') + ' KRW payment window…'));
    fetch('/api/payments/create', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        productId: 'expert_consult', field: field, minutes: minutes, modes: modes, preferredTime: time,
        applicantName: name, phone: phone, topic: topic,
        assignedExpert: assigned ? clean(assigned.stage, 40) : '',
        selectedExpert: chosen ? chosen.stage : '',
        selectedExpertId: chosen ? chosen.id : 0,
        expertTelegramChatId: chosen && chosen.telegramChatId ? String(chosen.telegramChatId) : '',
        clientId: clientId, room: room
      })
    }).then(function (r) { return r.json(); }).then(function (order) {
      if (!order || !order.orderId) throw new Error((order && order.error) || L('주문을 만들지 못했어요.', 'Could not create the order.'));
      if (order.mock) {
        return fetch('/api/payments/confirm', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orderId: order.orderId, clientId: clientId, room: room, mock: true })
        }).then(function (r) { return r.json(); }).then(function (res) {
          if (!res.ok) throw new Error(res.error || L('Mock 결제 실패', 'Mock payment failed'));
          expertPayHint(L('✅ (Mock) 상담 접수가 완료됐어요. 실제 청구는 없었어요.',
            '✅ (Mock) Consultation booked. Nothing was charged.'));
          if (res.consultation) showConsultReceipt(res.consultation);
        });
      }
      return loadNicePay().then(function () {
        if (!window.AUTHNICE) throw new Error(L('결제 모듈을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.', 'Could not load the payment module. Please try again shortly.'));
        window.AUTHNICE.requestPay({
          clientId: order.clientKey,
          method: 'cardAndEasyPay',
          orderId: order.orderId,
          amount: order.amount,
          goodsName: order.goodsName,
          returnUrl: location.origin + '/api/payments/return',
          fnError: function (e) {
            expertPayHint(L('결제 오류: ', 'Payment error: ') + ((e && e.errorMsg) || L('취소됐어요', 'cancelled')));
          }
        });
      });
    }).catch(function (e) { expertPayHint('⚠️ ' + (e && e.message ? e.message : e)); });
  }
  function clean(v, n) { return String(v == null ? '' : v).slice(0, n); }

  /* 원본 신청 버튼을 결제 버튼으로 교체 (원본의 로컬 임시 접수번호 흐름을 끊는다) */
  function setupExpertButton() {
    var old = document.getElementById('expertBtn');
    if (!old || old.getAttribute('data-unse-pay') === '1') return;
    var btn = old.cloneNode(false);
    btn.setAttribute('data-no-i18n', '');
    btn.setAttribute('data-unse-pay', '1');
    btn.textContent = expertBtnLabel();
    old.parentNode.replaceChild(btn, old);
    btn.addEventListener('click', submitConsult);
  }

  /* 원본 탭/카드에서 전문가를 고르면 그대로 이어지게 */
  window.UnseConsult = {
    pickExpert: function (opt) {
      opt = opt || {};
      var field = opt.field || curFieldName();
      pickedExpert = opt.stage ? { id: opt.id || 0, stage: String(opt.stage).slice(0, 40), field: field } : null;
      renderExpertPicker();
      setTimeout(scrollToForm, 160);
    },
    focusForm: function () { setTimeout(scrollToForm, 160); },
    refresh: renderExpertPicker,
    show: showConsultByOrder,
    submit: submitConsult
  };

  function refreshConsultI18n() {
    var btn = document.getElementById('expertBtn');
    if (btn && btn.getAttribute('data-unse-pay') === '1') btn.textContent = expertBtnLabel();
    renderExpertPicker();
    if (lastConsult) {
      var box = document.getElementById('expertSummary');
      if (box && box.classList.contains('show')) showConsultReceipt(lastConsult, true);
    }
  }

  (function hookExpertOriginals() {
    if (typeof window.setExpertField === 'function' && !window.setExpertField.__unseWrapped) {
      var origSet = window.setExpertField;
      window.setExpertField = function () {
        var r = origSet.apply(this, arguments);
        try { renderExpertPicker(); } catch (e) {}
        return r;
      };
      window.setExpertField.__unseWrapped = true;
    }
    if (typeof window.openFortune === 'function' && !window.openFortune.__unseWrapped) {
      var origOpen = window.openFortune;
      window.openFortune = function (v) {
        var r = origOpen.apply(this, arguments);
        if (v === 'expert') { try { renderExpertPicker(); } catch (e) {} }
        return r;
      };
      window.openFortune.__unseWrapped = true;
    }
    if (typeof window.__redrawExpertCards === 'function' && !window.__redrawExpertCards.__unseWrapped) {
      var origRedraw = window.__redrawExpertCards;
      window.__redrawExpertCards = function () {
        var r = origRedraw.apply(this, arguments);
        try { renderExpertPicker(); } catch (e) {}
        return r;
      };
      window.__redrawExpertCards.__unseWrapped = true;
    }
    var summary = document.getElementById('expertSummary');
    if (summary) summary.setAttribute('data-no-i18n', '');
    setupExpertButton();
    renderExpertPicker();
  })();

  // 나이스페이 return 후 ?paid=... 처리 (기왓장 / 기프트·이용권)
  (function handlePaidReturn() {
    if (!/[?&]paid=/.test(location.search)) return;
    /* 전문가 상담: EX 접수번호로 돌아오면 상담 화면을 열어 확인서를 보여줘요 */
    var cs = location.search.match(/[?&]consultOrder=([^&]+)/);
    if (cs) { showConsultByOrder(decodeURIComponent(cs[1])); return; }
    var m = location.search.match(/[?&]tileOrder=([^&]+)/);
    if (m) { showTileByOrder(decodeURIComponent(m[1])); return; }
    if (/[?&]paid=fail/.test(location.search)) {
      tileHint(L('결제가 완료되지 않았어요. 다시 시도해 주세요.', 'Payment was not completed. Please try again.'));
      var sec = document.getElementById('tileSection');
      if (sec && sec.scrollIntoView) setTimeout(function () { try { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }, 300);
      return;
    }
    refreshBalance(); payMsg('✅ 결제가 확인됐어요.'); panel.style.display = 'block';
  })();
  loadTiles();

  /* ================= '불편해요' 피드백: 서버 취합 + 관리자 알림 =================
   * 원본 모달은 클립보드 복사만 한다. 원본 동작(복사·토스트)은 그대로 두고,
   * 같은 버튼에서 /api/feedback 으로도 보내 모달 내용이 서버(/admin)에 모이게 한다.
   * 실패해도 복사는 이미 됐으니 그대로 안내만 바꾼다. */
  (function hookFeedback() {
    var btn = document.getElementById('fbCopyBtn');
    if (!btn || btn.getAttribute('data-unse-fb') === '1') return;
    btn.setAttribute('data-unse-fb', '1');
    btn.setAttribute('data-no-i18n', '');
    var noteEl = document.querySelector('#feedbackCard .note');
    if (noteEl) noteEl.setAttribute('data-no-i18n', '');

    function fbLabel() { return L('📨 운영자에게 보내기', '📨 Send to the operator'); }
    function fbNote() {
      return L('보내면 관리자 화면에 바로 모여요. 지금 보고 있는 화면 이름도 함께 전해지고, 복사도 같이 돼서 직접 보낼 수도 있어요.',
        'Your note is collected on the operator screen along with the page you are viewing. It is copied too, so you can also send it yourself.');
    }
    btn.textContent = fbLabel();
    if (noteEl) noteEl.textContent = fbNote();

    function setDone(text) {
      var d = document.getElementById('fbDone');
      if (!d) return;
      d.textContent = text;
      d.classList.add('show');
    }
    function pageName() {
      try {
        if (typeof window.fbViewName === 'function') return String(window.fbViewName()).slice(0, 40);
        var on = document.querySelector('#fNav button.on');
        return on ? on.textContent.trim().slice(0, 40) : '';
      } catch (e) { return ''; }
    }

    btn.addEventListener('click', function () {
      var textEl = document.getElementById('fbText');
      var text = textEl ? String(textEl.value || '').trim() : '';
      var category = String(window.fbCat || '').trim();
      if (!category && !text) return; // 원본이 “종류를 고르거나 내용을 적어주세요” 토스트를 띄운다
      var kind = window.fbMode === 'idea' ? 'idea' : 'bug';
      fetch('/api/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: kind, category: category, message: text,
          nickname: (window.custom && window.custom.name) || '',
          room: room, lang: isEn() ? 'en' : 'ko',
          pageName: pageName(), pageUrl: location.origin + location.pathname, clientId: clientId
        })
      }).then(function (r) { return r.json().catch(function () { return {}; }); })
        .then(function (d) {
          if (!d || !d.ok) throw new Error((d && d.error) || 'send failed');
          var msg = L('보냈어요 ✓ 운영자가 확인하고 고칠게요. (' + d.feedback.id + ')',
            'Sent ✓ The operator will check it. (' + d.feedback.id + ')');
          setDone(msg);
          setTimeout(function () { setDone(msg); }, 500); // 원본 복사 완료 문구가 나중에 덮어써도 다시 보여준다
        })
        .catch(function () {
          setTimeout(function () {
            setDone(L('지금은 바로 전송이 안 돼요. 복사된 내용을 운영자에게 붙여넣어 보내주세요.',
              'Sending failed right now — please paste the copied text to the operator.'));
          }, 600);
        });
    });

    // 언어를 바꾸면 버튼·안내 문구도 따라간다 (applyOwnLang 에서 호출)
    window.__unseFbI18n = function () {
      btn.textContent = fbLabel();
      if (noteEl) noteEl.textContent = fbNote();
    };
  })();

  /* ---------- 실시간 WebSocket ---------- */
  var lastCount = null;
  function setBadge(count) {
    lastCount = count;
    /* 접속 인원은 원본 상단 접속 뱃지(👥 접속 N명)에 그대로 반영되고,
       이 오버레이 뱃지는 구역 이름표와 겹치므로 연결되면 숨겨요 (끊김만 알림) */
    badge.style.display = 'none';
    var vc = document.getElementById('visitorCount'); if (vc) vc.textContent = count;
    var vo = document.getElementById('vOnline'); if (vo) vo.textContent = count + '명';
  }
  function send(obj) { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (e) {} } }

  /* 마지막 좌표를 가끔(4초) 기기에 남긴다 — 원본은 0.2초마다 상태를 보낸다 */
  function rememberSpot(st) {
    if (!st) return;
    var now = Date.now();
    if (now - spotSavedAt < 4000) return;
    spotSavedAt = now;
    session = writeSession({
      room: room,
      name: (window.custom && window.custom.name) || '',
      pos: { x: +st.x || 0, y: +st.y || 0, z: +st.z || 0, ry: +st.ry || 0 }
    });
  }

  /* 저장한 자리로 되돌린다 (원본 플레이어 객체를 그대로 쓴다) */
  function restoreSpot() {
    var p = session && session.pos;
    if (!p || !window.player || !window.player.group) return;
    try {
      window.player.group.position.set(+p.x || 0, +p.y || 0, +p.z || 0);
      if (typeof p.ry === 'number') window.player.group.rotation.y = p.ry;
    } catch (e) {}
  }

  function applyPeerFace(id, face) {
    var e = peers[id];
    if (!e) return;
    var v = String(face == null ? '' : face);
    if (v && (!/^data:image\/(jpeg|png|webp);base64,/.test(v) || v.length > 7000)) return;
    if (v) e.face = v; else delete e.face;
    if (e.person && typeof window.setAvatarFace === 'function') {
      try { window.setAvatarFace(e.person, v); } catch (err) {}
    }
  }

  function ensurePeer(id, name, look) {
    if (peers[id] || id === myId) return peers[id];
    var entry = { name: name || '이웃', target: null, person: null, form: (look && look.form) || 'human' };
    // 원본 전역 훅이 있으면 원본 캐릭터 생성기로 실제 아바타를 세운다
    if (window.scene && typeof window.makePerson === 'function') {
      try {
        var top = (look && look.top) || 0x6b9a7a;
        var person = window.makePerson({ top: top, bottom: (look && look.bottom) || 0x3a3f4c, cap: (look && look.hat) || 0x8c4a3a });
        person.group.position.set(0, 0, 14);
        if (typeof window.nameSprite === 'function') person.group.add(window.nameSprite(entry.name));
        /* 다른 사람의 모습(사람/동물·성별)도 그대로 보여준다 */
        if (typeof window.applyAvatarForm === 'function' && look) {
          try { window.applyAvatarForm(person, look.form || 'human', look.gender || 'male'); } catch (e2) {}
        }
        /* 이미 받아 둔 상대 사진이 있으면 사람 얼굴/동물 가슴 배지에 붙인다 */
        if (entry.face && typeof window.setAvatarFace === 'function') {
          try { window.setAvatarFace(person, entry.face); } catch (e3) {}
        }
        window.scene.add(person.group);
        entry.person = person;
      } catch (e) { entry.person = null; }
    }
    peers[id] = entry;
    return entry;
  }
  function removePeer(id) {
    var e = peers[id]; if (!e) return;
    if (e.person && window.scene) { try { window.scene.remove(e.person.group); } catch (err) {} }
    delete peers[id];
  }
  // 원격 아바타 부드러운 이동
  (function tick() {
    requestAnimationFrame(tick);
    Object.keys(peers).forEach(function (id) {
      var e = peers[id];
      if (!e.person || !e.target) return;
      var g = e.person.group, t = e.target;
      g.position.x += (t.x - g.position.x) * 0.18;
      g.position.y += ((t.y || 0) - g.position.y) * 0.18;
      g.position.z += (t.z - g.position.z) * 0.18;
      if (typeof t.ry === 'number') g.rotation.y = t.ry;
    });
  })();

  function onMessage(m) {
    if (!m || !m.type) return;
    if (m.type === 'pong') { lastPongAt = Date.now(); return; }
    if (m.type === 'welcome') {
      myId = m.id; setBadge(m.count); lastPongAt = Date.now();
      badge.style.display = 'none';
      (m.peers || []).forEach(function (p) {
        ensurePeer(p.id, p.name, p.state && p.state.look);
        if (p.state && peers[p.id]) peers[p.id].target = p.state;
        if (p.face && peers[p.id]) applyPeerFace(p.id, p.face);
      });
      (m.memos || []).forEach(function (memo) { appendMemo(memo, true); });
      if (lastState) send({ type: 'state', state: lastState });
      sendFace(true);   // 내 사진도 같은 골목 사람들에게 알린다
      /* 다시 붙은 뒤 서버에 남아 있는 기록(잔액·기왓장)을 다시 불러온다 */
      try { refreshBalance(); } catch (e) {}
      try { loadTiles(); } catch (e) {}
    } else if (m.type === 'presence') {
      setBadge(m.count);
      if (m.joined) {
        ensurePeer(m.joined.id, m.joined.name, null);
        sendFace(true);   // 새로 들어온 사람에게 내 사진을 다시 알린다
      }
      if (m.left) removePeer(m.left);
    } else if (m.type === 'face') {
      if (m.id && typeof m.face === 'string') applyPeerFace(m.id, m.face);
    } else if (m.type === 'state') {
      var e = ensurePeer(m.id, m.name, m.state && m.state.look);
      if (e) e.target = m.state;
      /* 상대가 사람↔동물로 바꾸면 그 모습으로 바로 바꿔 보여준다 */
      var look = m.state && m.state.look;
      if (e && e.person && look && look.form && e.form !== look.form && typeof window.applyAvatarForm === 'function') {
        e.form = look.form;
        try { window.applyAvatarForm(e.person, look.form, look.gender || 'male'); } catch (err) {}
      }
    } else if (m.type === 'chat') {
      if (typeof window.addChatMsg === 'function') window.addChatMsg('other', m.name || '이웃', m.text || '');
      var pe = peers[m.id];
      if (pe && pe.person && typeof window.showBubble === 'function') {
        try { window.showBubble(pe.person, m.text || '', 5); } catch (err) {}
      }
    } else if (m.type === 'tile_added') {
      if (m.tile) {
        addTileToScene(m.tile);
        upsertTile(m.tile);
        if (typeof window.addChatMsg === 'function')
          window.addChatMsg('sys', '', L('🏯 ', '🏯 ') + (m.tile.name || L('이웃', 'A neighbor')) +
            L('님의 소원 기왓장이 기도터에 봉안됐어요.', ' placed a wish tile at the prayer spot.'));
      }
    } else if (m.type === 'memo') {
      appendMemo(m.memo, false);
    } else if (m.type === 'payment') {
      if (typeof window.addChatMsg === 'function')
        window.addChatMsg('sys', '', '💝 ' + (m.name || '이웃') + '님이 마음전달/이용권을 결제했어요.');
      refreshBalance();
    }
  }
  function appendMemo(memo, silent) {
    if (!memo || !memo.text) return;
    var list = document.getElementById('memoList');
    /* 내가 방금 쓴 메모(또는 기기에 남은 메모)와 같은 문구는 한 줄로만 보여요 */
    var listed = false;
    if (list) {
      if (list.querySelector('[data-memo-id="' + memo.id + '"]')) listed = true;
      else {
        var rows = list.querySelectorAll('div');
        for (var ri = 0; ri < rows.length; ri++) {
          if ((rows[ri].textContent || '').indexOf(memo.text) >= 0) { listed = true; break; }
        }
      }
    }
    if (list && !listed) {
      var div = document.createElement('div');
      div.setAttribute('data-memo-id', memo.id);
      div.textContent = '📌 ' + memo.text + (memo.name ? ' — ' + memo.name : '');
      list.prepend(div);
    }
    if (!silent && typeof window.addChatMsg === 'function')
      window.addChatMsg('sys', '', '📌 새 메모: ' + memo.text);
  }

  /* ---------- 연결 유지: 화면 복귀·새로고침 후에도 같은 자리로 ---------- */
  var connectCount = 0;        // 이 페이지에서 연결한 횟수 (2번째부터는 재입장 rejoin)
  var reconnectDelay = 1000;   // 1s → 2s → 4s → 8s (최대 10s)
  var lastPongAt = 0;

  function scheduleReconnect(immediate) {
    clearTimeout(reconnectTimer);
    var delay = immediate ? 0 : reconnectDelay;
    reconnectDelay = Math.min(10000, reconnectDelay * 2);
    reconnectTimer = setTimeout(function () { if (entered) connect(room); }, delay);
  }

  /* 살아있어 보이는 소켓도 백그라운드에서 죽었 수 있다 — 핑으로 확인하고 죽었으면 다시 붙는다 */
  var ensureAt = 0;
  function ensureConnected() {
    if (!entered) return;
    var now = Date.now();
    if (now - ensureAt < 1500) return;
    ensureAt = now;
    if (!ws || ws.readyState === 2 || ws.readyState === 3) {
      reconnectDelay = 1000;
      scheduleReconnect(true);
      return;
    }
    if (ws.readyState === 0) return; // 연결 중이면 기다린다
    var at = now;
    try { ws.send(JSON.stringify({ type: 'ping', at: at })); } catch (e) { scheduleReconnect(true); return; }
    setTimeout(function () {
      if (!entered) return;
      if (!lastPongAt || lastPongAt < at) { // 2.5초 안에 답이 없으면 죽은 소켓으로 본다
        try { ws.close(); } catch (e) {}
        reconnectDelay = 1000;
        scheduleReconnect(true);
      }
    }, 2500);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') ensureConnected();
  });
  window.addEventListener('pageshow', function () { ensureConnected(); });
  window.addEventListener('online', function () { ensureConnected(); });
  window.addEventListener('focus', function () { ensureConnected(); });

  function connect(channel) {
    var want = parseInt(channel, 10);
    var savedRoom = (connectCount === 0 && session && session.room)
      ? Math.max(1, Math.min(99, Number(session.room) || 1)) : 0;
    var pick = savedRoom || ((want >= 1 && want <= 99) ? want : 1);
    room = Math.max(1, Math.min(99, pick));
    entered = true;
    connectCount++;
    /* 마을에 들어왔으니 뒤로가기 가드를 켠다 (창이 없을 때 1번은 안내만) */
    try { if (histGuard) histGuard.enter(); } catch (e) {}
    if (ws) { try { ws.close(); } catch (e) {} ws = null; }
    Object.keys(peers).forEach(removePeer);
    var name = (window.custom && window.custom.name) || '조용한 손님';
    var returning = !!session;   // 이 기기에서 최근에 들어왔던 사람 (새로고침 뒤 자동 입장 포함)
    session = writeSession({ room: room, name: name });
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(proto + '//' + location.host + '/ws?room=' + room +
      '&clientId=' + encodeURIComponent(clientId) + '&name=' + encodeURIComponent(name) +
      '&rejoin=' + ((connectCount > 1 || returning) ? '1' : '0'));
    ws.onopen = function () {
      reconnectDelay = 1000;
      lastPongAt = Date.now();
      if (badge) badge.style.display = 'none';
    };
    ws.onmessage = function (ev) { try { onMessage(JSON.parse(ev.data)); } catch (e) {} };
    ws.onclose = function () {
      badge.style.display = '';
      badge.textContent = entered
        ? L('🌐 다시 연결하는 중…', '🌐 Reconnecting…')
        : L('🌐 실시간 연결 끊김 · 다시 연결 중…', '🌐 Disconnected · reconnecting…');
      scheduleReconnect(false);
    };
    ws.onerror = function () { try { ws.close(); } catch (e) {} };
    /* 새로고침 뒤 첫 연결이면 저장해 둔 자리로 돌아간다 */
    if (connectCount === 1 && session && session.pos) {
      restoreSpot();
      setTimeout(restoreSpot, 500);
    }
  }

  /* 새로고침(reload)돼도 12시간 안에 들어왔던 사람은 입장 버튼을 다시 누르지 않아도 된다 */
  (function autoReenter() {
    if (!session) return;
    if (session.room) { try { window.channel = Math.max(1, Math.min(99, Number(session.room) || 1)); } catch (e) {} }
    var tries = 0;
    var timer = setInterval(function () {
      if (entered) { clearInterval(timer); return; }
      var btn = document.getElementById('enterBtn');
      var shown = btn && btn.style.display && btn.style.display !== 'none';
      if (shown) {
        clearInterval(timer);
        try { btn.click(); } catch (e) {}
        setTimeout(restoreSpot, 600);
      } else if (++tries > 240) clearInterval(timer); // 2분까지만 기다린다
    }, 500);
  })();

  /* '나가기'를 누를 때만 기억을 지운다 — 그러면 다음 방문엔 입장 화면부터 시작한다 */
  (function hookExit() {
    var exitBtn = document.getElementById('exitBtn');
    if (exitBtn) exitBtn.addEventListener('click', function () {
      clearSession(); session = null;
    });
    var backBtn = document.getElementById('backBtn');
    if (backBtn) backBtn.addEventListener('click', function () {
      session = writeSession({ room: room });
    });
  })();

  /* 원본이 기대하는 NetLayer 인터페이스 (원본 코드 무수정) */
  window.NetLayer = {
    connect: connect,
    sendState: function (state) { lastState = state; send({ type: 'state', state: state }); rememberSpot(state); },
    sendChat: function (text) { send({ type: 'chat', text: String(text || '').slice(0, 200) }); },
    sendMemo: function (text) { send({ type: 'memo', text: String(text || '').slice(0, 200) }); }
  };

  /* 상태 확인용 (읽기 전용) — 재연결·상대 모습·사진 수신 여부를 볼 수 있다 */
  window.UnseNet = {
    info: function () {
      return {
        room: room, myId: myId, entered: entered,
        online: !!ws && ws.readyState === 1, connectCount: connectCount,
        peers: Object.keys(peers).map(function (id) {
          return { id: id, name: peers[id].name, form: peers[id].form, hasFace: !!peers[id].face, hasPerson: !!peers[id].person };
        })
      };
    },
    /* 뒤로가기 가드 상태 (읽기 전용) — 열린 창·쌓인 히스토리 칸·이탈 확인 창구 */
    backGuard: function () { try { return histGuard.info(); } catch (e) { return null; } }
  };

  /* 원본 채팅 전송을 감싸 실시간으로도 보낸다 (원본 동작은 그대로 실행) */
  if (typeof window.sendChat === 'function' && !window.sendChat.__unseWrapped) {
    var origSendChat = window.sendChat;
    window.sendChat = function (text) {
      var r = origSendChat.apply(this, arguments);
      window.NetLayer.sendChat(text);
      return r;
    };
    window.sendChat.__unseWrapped = true;
  }
  /* 원본 메모 게시 버튼 → 서버 영구 저장으로도 전송 */
  var memoBtn = document.getElementById('memoSubmit');
  if (memoBtn) memoBtn.addEventListener('click', function () {
    var input = document.getElementById('memoInput');
    if (input && input.value.trim()) window.NetLayer.sendMemo(input.value.trim());
  });

  /* ================= 뒤로가기 · 창 닫기 가드 =================
   * 휴대폰 뒤로가기(버튼·스와이프)를 누르면 창이 닫히지 않고 사이트를 나가 버려
   * 실시간 연결(WebSocket)이 끊기고 처음부터 다시 들어와야 했다. 이 가드는
   *   ① 창(운세·꾸미기·대화·메모·신고·접속자·리액션·볼거리·작별)이 열려 있으면
   *      뒤로가기 1번 = 그 창만 닫고 사이트에는 그대로 머문다.
   *   ② 창이 하나도 없으면 뒤로가기 1번은 안내 토스트로 막고, 2.5초 안에
   *      한 번 더 누르면 그때 실제로 나간다.
   *   ③ X 버튼·바깥 클릭으로 창을 닫았을 때는 남은 히스토리 칸을 조용히 되돌려
   *      칸이 쌓여 '뒤로가기가 안 먹는' 일이 없게 한다.
   * index.html 은 건드리지 않는다. 이 파일은 서버 응답에만 주입되므로
   * 원본이 나중에 교체돼도 가드는 그대로 따라간다. */
  /* @back-guard-start */
  function makeBackGuard(env) {
    var doc = env.doc, win = env.win, hist = env.history;
    var isEntered = env.isEntered || function () { return true; };
    var say = env.toast || function () {};
    var EXIT_MS = 2500;
    var LAYER_MARK = 'unseLayer', GUARD_MARK = 'unseGuard';
    /* 아래에서 위로 쌓이는 순서. 뒤로가기는 이 중 맨 위(배열 뒤쪽) 창부터 닫는다. */
    var LAYERS = [
      { id: 'chanPanel' }, { id: 'donatePanel' }, { id: 'setPanel' }, { id: 'memoPanel' },
      { id: 'reactTray', close: 'closeReactTray', btn: 'reactBtn' },
      { id: 'sightCard', close: 'closeSightCard' },
      { id: 'dressPanel', close: 'closeDress', btn: 'dressBtn' },
      { id: 'socialPanel', close: 'closeSocial', btn: 'chatBtn' },
      { id: 'visitorPanel' },
      { id: 'fortunePanel', close: 'closeFortune' },
      { id: 'feedbackSheet' },
      { id: 'farewell' }
    ];
    var layerEntries = 0;   // 지금 히스토리에 쌓여 있다고 보는 창 칸 수
    var pendingSilent = 0;  // 우리가 부른 history.back() 의 popstate 는 세지 않는다
    var exitUntil = 0;      // 이 시각 전에 한 번 더 누르면 나간다
    var leaving = false;    // 나가는 중 — 남은 popstate 는 무시
    var armed = false;      // 마을에 들어왔을 때만 켠다
    var queueId = 0, observer = null;

    function mark() {
      var s = null;
      try { s = hist.state; } catch (e) { s = null; }
      return (s && s.__unse) || '';
    }
    function pushEntry(m) {
      try { hist.pushState({ __unse: m }, ''); return true; } catch (e) { return false; }
    }
    function silentBack() {
      if (mark() !== LAYER_MARK) return;   // 우리가 쌓은 칸이 아니면 건드리지 않는다
      pendingSilent++;
      try { hist.back(); } catch (e) { pendingSilent = Math.max(0, pendingSilent - 1); }
      /* popstate 가 끝내 오지 않아도 카운터가 남지 않게 한다 */
      setTimeout(function () { if (pendingSilent > 0) pendingSilent--; }, 1200);
    }
    function openStack() {
      var out = [];
      for (var i = 0; i < LAYERS.length; i++) {
        var el = doc.getElementById(LAYERS[i].id);
        if (el && el.classList && el.classList.contains('open')) out.push(LAYERS[i]);
      }
      return out;
    }
    function closeLayer(l) {
      var el = doc.getElementById(l.id);
      /* 원본이 쓰는 닫기 함수가 있으면 그걸 쓴다 (명상 타이머·카메라·읽음 표시 등 부수 효과 유지) */
      var fn = l.close ? win[l.close] : null;
      if (typeof fn === 'function') { try { fn(); } catch (e) {} }
      if (el && el.classList) el.classList.remove('open');
      if (l.btn) { var b = doc.getElementById(l.btn); if (b && b.classList) b.classList.remove('on'); }
      /* 원본이 전역 변수로 들고 있는 열림 표시도 확실히 내린다 (함수를 못 찾았을 때 대비) */
      if (l.id === 'fortunePanel') win.__fortuneOpen = false;
      if (l.id === 'dressPanel') win.dressingOpen = false;
      if (l.id === 'socialPanel') win.socialOpen = false;
      if (l.id === 'sightCard') win.sightCardOpen = false;
    }
    function ensureGuard() {
      if (!armed || leaving) return false;
      if (mark()) return false;           // 이미 우리 칸 위에 있다
      return pushEntry(GUARD_MARK);
    }
    function sync() {
      if (!doc.body) return 0;
      var want = openStack().length;
      while (layerEntries > want) { layerEntries--; silentBack(); }
      while (layerEntries < want) { if (!pushEntry(LAYER_MARK)) break; layerEntries++; }
      if (!want) ensureGuard();
      return want;
    }
    function schedule() {
      if (queueId) return;
      queueId = setTimeout(function () { queueId = 0; try { sync(); } catch (e) {} }, 0);
    }
    function onPop() {
      if (pendingSilent > 0) { pendingSilent--; return; }
      if (leaving) return;
      var stack = openStack();
      if (stack.length) {
        /* 브라우저가 이미 한 칸 나왔으니 그 칸을 '창 하나 닫기'로 쓴다 */
        if (layerEntries > 0) layerEntries--;
        closeLayer(stack[stack.length - 1]);
        sync();
        return;
      }
      if (!armed || !isEntered()) return;  // 입장 전에는 그냥 나가게 둔다
      var now = Date.now();
      if (now < exitUntil) {               // 두 번째 뒤로가기 — 이번엔 정말 나간다
        exitUntil = 0; leaving = true;
        try { hist.back(); } catch (e) {}
        setTimeout(function () { leaving = false; }, 1500);
        return;
      }
      exitUntil = now + EXIT_MS;
      say(env.leaveMessage || '한 번 더 뒤로가기 누르면 마을을 나가요');
      ensureGuard();
    }

    return {
      attach: function () {
        try { win.addEventListener('popstate', onPop); } catch (e) {}
        try {
          if (env.Observer && doc.body) {
            observer = new env.Observer(schedule);
            observer.observe(doc.body, { attributes: true, attributeFilter: ['class'], subtree: true });
          }
        } catch (e) { observer = null; }
        schedule();
        return this;
      },
      enter: function () { armed = true; try { sync(); } catch (e) {} return this; },
      leave: function () { armed = false; return this; },
      sync: sync,
      reset: function () { layerEntries = 0; pendingSilent = 0; exitUntil = 0; leaving = false; },
      info: function () {
        return {
          armed: armed, layers: openStack().map(function (l) { return l.id; }),
          layerEntries: layerEntries, guardState: mark(),
          canLeaveInner: exitUntil > Date.now(), leaving: leaving
        };
      }
    };
  }
  /* @back-guard-end */
  var histGuard = makeBackGuard({
    doc: document, win: window, history: window.history,
    Observer: window.MutationObserver,
    isEntered: function () { return entered; },
    toast: function (m) { try { if (typeof window.toast === 'function') window.toast(m); } catch (e) {} },
    leaveMessage: L('한 번 더 뒤로가기 누르면 마을을 나가요', 'Press back once more to leave the village')
  }).attach();

  refreshBalance();
})();
