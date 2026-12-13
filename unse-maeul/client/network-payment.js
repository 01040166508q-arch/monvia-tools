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
    '@media (max-width:700px){#toast{top:calc(164px + env(safe-area-inset-top,0px))}}';
  document.head.appendChild(style);

  /* 원본의 한/영 언어 선택을 따라가요 (원본 문구는 원본 번역기가, 이 레이어 문구는 여기서) */
  function isEn() { return document.documentElement.lang === 'en' || window.__unseLang === 'en'; }
  function L(ko, en) { return isEn() ? en : ko; }

  var badge = document.createElement('div');
  badge.id = 'unseNetBadge';
  badge.setAttribute('data-no-i18n', '');
  badge.textContent = L('🌐 실시간 연결 준비 중…', '🌐 Connecting…');
  document.body.appendChild(badge);

  var payBtn = document.createElement('button');
  payBtn.id = 'unsePayBtn';
  payBtn.type = 'button';
  payBtn.setAttribute('data-no-i18n', '');
  payBtn.textContent = L('💝 마음전달 · 이용권', '💝 Gifts · Pass');
  document.body.appendChild(payBtn);

  var PRODUCTS = [
    { id: 'gift-heart', ko: '💝 마음전달 기프트 (하트 메시지)', en: '💝 Heart message gift', amount: 1900 },
    { id: 'gift-coffee', ko: '☕ 마음전달 기프트 (커피 한 잔 마음)', en: '☕ Coffee gift', amount: 1900 },
    { id: 'gift-flower', ko: '🌸 마음전달 기프트 (꽃 한 송이 마음)', en: '🌸 Flower gift', amount: 1900 },
    { id: 'expert-ticket', ko: '🧑‍🏫 전문상담가 이용권 1,900원', en: '🧑‍🏫 Expert consultation pass', amount: 1900 }
  ];
  var panel = document.createElement('div');
  panel.id = 'unsePayPanel';
  panel.setAttribute('data-no-i18n', '');
  function panelHTML() {
    return '<h3>' + L('💝 마음전달 · 전문상담 이용권', '💝 Gifts & expert consultation') + '</h3>' +
      '<p>' + L('마음전달 기프트는 이웃에게 보내는 비환전성 선물·메시지 아이템이에요. 전문상담가 이용권은 비의료 고민대화/운세 콘텐츠 이용권이에요.',
        'Gifts are non-exchangeable in-app items you send to a neighbor. The expert pass covers non-medical counseling and fortune content.') +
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
    payBtn.textContent = L('💝 마음전달 · 이용권', '💝 Gifts · Pass');
    panel.innerHTML = panelHTML();
    if (lastCount === null) badge.textContent = L('🌐 실시간 연결 준비 중…', '🌐 Connecting…');
    else setBadge(lastCount);
    refreshBalance();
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
          method: 'card',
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
  // 나이스페이 return 후 ?paid=orderId 로 돌아오면 잔액 갱신
  if (/[?&]paid=/.test(location.search)) { refreshBalance(); payMsg('✅ 결제가 확인됐어요.'); panel.style.display = 'block'; }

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

  function ensurePeer(id, name, look) {
    if (peers[id] || id === myId) return peers[id];
    var entry = { name: name || '이웃', target: null, person: null };
    // 원본 전역 훅이 있으면 원본 캐릭터 생성기로 실제 아바타를 세운다
    if (window.scene && typeof window.makePerson === 'function') {
      try {
        var top = (look && look.top) || 0x6b9a7a;
        var person = window.makePerson({ top: top, bottom: (look && look.bottom) || 0x3a3f4c, cap: (look && look.hat) || 0x8c4a3a });
        person.group.position.set(0, 0, 14);
        if (typeof window.nameSprite === 'function') person.group.add(window.nameSprite(entry.name));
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
    if (m.type === 'welcome') {
      myId = m.id; setBadge(m.count);
      (m.peers || []).forEach(function (p) { ensurePeer(p.id, p.name, p.state && p.state.look); if (p.state && peers[p.id]) peers[p.id].target = p.state; });
      (m.memos || []).forEach(function (memo) { appendMemo(memo, true); });
      if (lastState) send({ type: 'state', state: lastState });
    } else if (m.type === 'presence') {
      setBadge(m.count);
      if (m.joined) ensurePeer(m.joined.id, m.joined.name, null);
      if (m.left) removePeer(m.left);
    } else if (m.type === 'state') {
      var e = ensurePeer(m.id, m.name, m.state && m.state.look);
      if (e) e.target = m.state;
    } else if (m.type === 'chat') {
      if (typeof window.addChatMsg === 'function') window.addChatMsg('other', m.name || '이웃', m.text || '');
      var pe = peers[m.id];
      if (pe && pe.person && typeof window.showBubble === 'function') {
        try { window.showBubble(pe.person, m.text || '', 5); } catch (err) {}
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
    if (list && !list.querySelector('[data-memo-id="' + memo.id + '"]')) {
      var div = document.createElement('div');
      div.setAttribute('data-memo-id', memo.id);
      div.textContent = '📌 ' + memo.text + (memo.name ? ' — ' + memo.name : '');
      list.prepend(div);
    }
    if (!silent && typeof window.addChatMsg === 'function')
      window.addChatMsg('sys', '', '📌 새 메모: ' + memo.text);
  }

  function connect(channel) {
    room = Math.max(1, Math.min(99, parseInt(channel, 10) || 1));
    entered = true;
    if (ws) { try { ws.close(); } catch (e) {} ws = null; }
    Object.keys(peers).forEach(removePeer);
    var name = (window.custom && window.custom.name) || '조용한 손님';
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(proto + '//' + location.host + '/ws?room=' + room +
      '&clientId=' + encodeURIComponent(clientId) + '&name=' + encodeURIComponent(name));
    ws.onmessage = function (ev) { try { onMessage(JSON.parse(ev.data)); } catch (e) {} };
    ws.onclose = function () {
      badge.style.display = '';
      badge.textContent = L('🌐 실시간 연결 끊김 · 다시 연결 중…', '🌐 Disconnected · reconnecting…');
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(function () { if (entered) connect(room); }, 2500);
    };
    ws.onerror = function () { try { ws.close(); } catch (e) {} };
  }

  /* 원본이 기대하는 NetLayer 인터페이스 (원본 코드 무수정) */
  window.NetLayer = {
    connect: connect,
    sendState: function (state) { lastState = state; send({ type: 'state', state: state }); },
    sendChat: function (text) { send({ type: 'chat', text: String(text || '').slice(0, 200) }); },
    sendMemo: function (text) { send({ type: 'memo', text: String(text || '').slice(0, 200) }); }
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

  refreshBalance();
})();
