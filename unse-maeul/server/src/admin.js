/* 운세마을 관리자 페이지 (/admin) — 접수 확인 · 상태 변경 · 새 결제 알림 전용 정적 HTML.
 *
 * 데이터는 /api/admin/orders · /api/admin/orders/status 를 X-Admin-Password 헤더로 호출해 받습니다.
 * 비밀번호는 이 페이지 메모리에만 두고 localStorage/sessionStorage 에 저장하지 않습니다.
 * (그래서 새로고침하면 다시 입력합니다.)
 *
 * 30초 자동 갱신(끄기 가능) + 미처리(접수완료) 건수 배지 + 새 건이 늘면 안내 배너/브라우저 알림.
 */
export const ADMIN_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>운세마을 관리자</title>
<meta name="robots" content="noindex,nofollow">
<style>
  :root{
    --bg:#101425; --card:#1c2136; --card2:#232943; --line:rgba(255,214,160,.22);
    --ink:#fdf3e3; --muted:#b7b1a4; --gold:#ffd9a0; --ok:#7ddc9b; --warn:#ffb36b; --hot:#ff8f8f;
  }
  *{box-sizing:border-box}
  html,body{margin:0}
  body{
    background:radial-gradient(1100px 560px at 50% -12%,#2b2742,#12162a 62%);
    color:var(--ink); min-height:100vh;
    font:14px/1.55 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif;
  }
  .wrap{width:min(1040px,94vw);margin:0 auto;padding:26px 0 64px}
  header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}
  header h1{margin:0;font-size:19px;letter-spacing:.2px}
  header .sub{color:var(--muted);font-size:12px}
  header .spacer{flex:1}
  .card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px}
  .card h2{margin:0 0 8px;font-size:15px}
  .muted{color:var(--muted)}
  .small{font-size:12px}
  label.f{display:block;font-size:12px;font-weight:800;color:var(--gold);margin:10px 0 5px}
  input[type=password]{
    width:100%;padding:11px 12px;border-radius:11px;border:1px solid var(--line);
    background:#12162a;color:var(--ink);font-size:15px
  }
  button{
    font:inherit;font-weight:800;cursor:pointer;border-radius:11px;border:1px solid transparent;
    padding:9px 14px;background:linear-gradient(135deg,#ffd0a0,#ffb36b);color:#3a2410
  }
  button.ghost{background:transparent;border-color:var(--line);color:var(--gold)}
  button.sm{padding:5px 10px;font-size:12px}
  button[aria-pressed=true]{outline:2px solid var(--gold);outline-offset:1px}
  .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  .msg{margin-top:10px;font-size:13px;min-height:18px;color:var(--ok)}
  .msg.bad{color:var(--hot)}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px}
  .stat{background:var(--card2);border:1px solid var(--line);border-radius:14px;padding:12px 14px;position:relative}
  .stat b{display:block;font-size:22px;color:var(--gold);line-height:1.2}
  .stat span{font-size:12px;color:var(--muted)}
  .stat.hot{border-color:rgba(255,143,143,.55);box-shadow:0 0 0 1px rgba(255,143,143,.25) inset}
  .stat.hot b{color:var(--hot)}
  .bell{
    position:absolute;right:10px;top:10px;font-size:11px;font-weight:900;color:#3a2410;
    background:var(--hot);border-radius:999px;padding:2px 8px;color:#2a0f0f
  }
  .tabs{display:flex;gap:8px;margin:4px 0 10px;flex-wrap:wrap;align-items:center}
  .tabs button[aria-pressed=true]{background:linear-gradient(135deg,#ffd0a0,#ffb36b);color:#3a2410;border-color:transparent}
  .cnt{display:inline-block;min-width:18px;margin-left:6px;padding:0 6px;border-radius:999px;
    background:var(--hot);color:#2a0f0f;font-size:11px;font-weight:900}
  .cnt.zero{display:none}
  .autoRow{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-bottom:10px}
  .switch{display:inline-flex;gap:6px;align-items:center;cursor:pointer;font-weight:800;color:var(--gold)}
  .switch input{width:16px;height:16px}
  .banner{
    display:none;margin-bottom:12px;padding:11px 14px;border-radius:13px;font-weight:800;
    background:rgba(255,143,143,.14);border:1px solid rgba(255,143,143,.55);color:#ffd7d7
  }
  .banner.show{display:block}
  .item{background:var(--card2);border:1px solid var(--line);border-radius:14px;padding:14px;margin:10px 0}
  .item.fresh{border-color:rgba(255,143,143,.6)}
  .item .top{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
  .item .no{font-weight:900;color:var(--gold);letter-spacing:.3px}
  .item .amt{margin-left:auto;font-weight:900}
  .item .when{font-size:11px;color:var(--muted)}
  dl{display:grid;grid-template-columns:96px 1fr;gap:4px 10px;margin:10px 0 0}
  dt{color:var(--muted);font-size:12px}
  dd{margin:0;word-break:break-word}
  .topic{white-space:pre-wrap;background:rgba(255,243,227,.06);border-radius:10px;padding:8px 10px;margin-top:8px}
  .status{display:inline-flex;gap:6px;margin-top:12px;flex-wrap:wrap}
  .pill{border-radius:999px;padding:3px 10px;font-size:12px;font-weight:900;border:1px solid var(--line)}
  .pill.now{background:rgba(125,220,155,.16);color:var(--ok);border-color:rgba(125,220,155,.5)}
  .pill.wait{background:rgba(255,143,143,.16);color:#ffc9c9;border-color:rgba(255,143,143,.5)}
  .empty{color:var(--muted);font-size:13px;padding:16px;text-align:center;border:1px dashed var(--line);border-radius:14px}
  a{color:var(--gold)}
  @media (max-width:560px){ .item .amt{margin-left:0} dl{grid-template-columns:78px 1fr} }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>🏯 운세마을 관리자</h1>
    <span class="sub">전문가 상담 · 기왓장 결제 접수 · 불편해요 피드백</span>
    <span class="spacer"></span>
    <button type="button" class="ghost sm" id="notifyBtn" hidden>🔔 브라우저 알림 켜기</button>
    <button type="button" class="ghost sm" id="logoutBtn" hidden>로그아웃</button>
  </header>

  <section class="card" id="loginCard">
    <h2>🔐 관리자 비밀번호</h2>
    <p class="small muted" style="margin:0">비밀번호는 이 화면 안에서만 쓰이고 저장되지 않습니다. 새로고침하면 다시 입력해 주세요.</p>
    <form id="loginForm" autocomplete="off" onsubmit="return false">
      <label class="f" for="pw">비밀번호</label>
      <input type="password" id="pw" name="pw" placeholder="관리자 비밀번호" autocomplete="current-password">
      <div class="row" style="margin-top:14px">
        <button type="submit">들어가기</button>
      </div>
    </form>
    <div class="msg" id="msg"></div>
  </section>

  <section id="board" hidden>
    <div class="banner" id="banner" role="status" aria-live="polite"></div>

    <div class="stats">
      <div class="stat" id="statConsults"><b id="statC">0</b><span>전문가 상담 접수</span></div>
      <div class="stat" id="statNew"><b id="statN">0</b><span>미처리 (접수완료)</span></div>
      <div class="stat" id="statTiles"><b id="statT">0</b><span>기왓장 봉안</span></div>
      <div class="stat" id="statFeedback"><b id="statF">0</b><span>새 피드백 (미확인)</span></div>
      <div class="stat"><b id="statSum">0원</b><span>결제 완료 합계</span></div>
    </div>

    <div class="tabs">
      <button type="button" id="tabConsult" aria-pressed="true">🧑‍🏫 전문가 상담<span class="cnt zero" id="cntConsult">0</span></button>
      <button type="button" class="ghost" id="tabTile" aria-pressed="false">🏯 기왓장<span class="cnt zero" id="cntTile">0</span></button>
      <button type="button" class="ghost" id="tabFeedback" aria-pressed="false">💬 불편해요 피드백<span class="cnt zero" id="cntFeedback">0</span></button>
      <span class="spacer" style="flex:1"></span>
      <button type="button" class="ghost sm" id="refreshBtn">↻ 새로고침</button>
    </div>

    <div class="autoRow">
      <label class="switch"><input type="checkbox" id="autoRefresh" checked> 30초 자동 갱신</label>
      <span id="autoState">켜짐 · 10초 뒤 첫 갱신</span>
      <span class="spacer" style="flex:1"></span>
      <span id="lastLoaded"></span>
    </div>

    <div class="msg" id="msg2"></div>
    <div id="list"></div>
  </section>
</div>

<script>
(function () {
  var pw = '';
  var tab = 'consult';
  var data = { consultations: [], tiles: [], feedbacks: [], counts: {} };
  var prevUnprocessed = 0;
  var firstLoad = true;
  var timer = 0, tick = 0;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }
  function when(ts) {
    if (!ts) return '-';
    try {
      return new Date(ts).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return '-'; }
  }
  function msg(t, bad, where) {
    var el = $(where || 'msg');
    el.textContent = t || '';
    el.className = 'msg' + (bad ? ' bad' : '');
  }
  function call(path, body) {
    var opt = { method: body ? 'POST' : 'GET', headers: { 'x-admin-password': pw }, cache: 'no-store' };
    if (body) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(path, opt).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: '응답을 읽지 못했어요 (HTTP ' + r.status + ')' }; });
    });
  }

  /* ---------- 로그인 ---------- */
  function login(ev) {
    if (ev) ev.preventDefault();
    pw = $('pw').value.trim();
    if (!pw) { msg('비밀번호를 입력해 주세요.', true); return; }
    msg('확인 중…');
    Promise.all([call('/api/admin/orders'), call('/api/admin/feedback')]).then(function (res) {
      var d = res[0], f = res[1];
      if (!d.ok) { msg(d.error || '들어가지 못했어요.', true); pw = ''; return; }
      $('loginCard').hidden = true;
      $('board').hidden = false;
      $('logoutBtn').hidden = false;
      $('notifyBtn').hidden = !('Notification' in window) || Notification.permission === 'granted';
      msg('');
      apply(d, f && f.ok ? f : {}, true);
      startAuto();
    }).catch(function () { msg('서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.', true); });
  }

  /* ---------- 데이터 반영 · 새 건 알림 ---------- */
  function apply(d, fb, initial) {
    data.consultations = d.consultations || [];
    data.tiles = d.tiles || [];
    data.counts = d.counts || {};
    data.feedbacks = (fb && fb.feedbacks) || [];
    var fc = (fb && fb.counts) || {};
    var newF = fc.feedbackNew == null ? 0 : Number(fc.feedbackNew);
    data.counts.feedback = fc.feedback == null ? data.feedbacks.length : Number(fc.feedback);
    data.counts.feedbackNew = newF;

    var newC = data.counts.received == null ? 0 : Number(data.counts.received);
    var newT = data.counts.tileNew == null ? 0 : Number(data.counts.tileNew);
    var total = newC + newT + newF;

    $('statC').textContent = data.counts.consultations == null ? data.consultations.length : data.counts.consultations;
    $('statN').textContent = total;
    $('statT').textContent = data.counts.tiles == null ? data.tiles.length : data.counts.tiles;
    $('statF').textContent = newF;
    $('statNew').className = 'stat' + (total > 0 ? ' hot' : '');
    $('statConsults').className = 'stat' + (newC > 0 ? ' hot' : '');
    $('statTiles').className = 'stat' + (newT > 0 ? ' hot' : '');
    $('statFeedback').className = 'stat' + (newF > 0 ? ' hot' : '');

    var sum = 0;
    data.consultations.forEach(function (c) { sum += Number(c.amount) || 0; });
    data.tiles.forEach(function (t) { sum += Number(t.amount) || 0; });
    $('statSum').textContent = won(sum);

    var cc = $('cntConsult'), ct = $('cntTile'), cf = $('cntFeedback');
    cc.textContent = newC; cc.className = 'cnt' + (newC > 0 ? '' : ' zero');
    ct.textContent = newT; ct.className = 'cnt' + (newT > 0 ? '' : ' zero');
    cf.textContent = newF; cf.className = 'cnt' + (newF > 0 ? '' : ' zero');

    if (!initial && total > prevUnprocessed) {
      var addC = Math.max(0, newC - prevC), addT = Math.max(0, newT - prevT), addF = Math.max(0, newF - prevF);
      notifyNew(addC, addT, addF, total);
    }
    prevUnprocessed = total;
    prevC = newC; prevT = newT; prevF = newF;
    $('lastLoaded').textContent = '마지막 확인 ' + when(Date.now());
    render();
  }
  var prevC = 0, prevT = 0, prevF = 0;

  function notifyNew(addC, addT, addF, total) {
    var parts = [];
    if (addC > 0) parts.push('전문가 상담 ' + addC + '건');
    if (addT > 0) parts.push('기왓장 ' + addT + '건');
    if (addF > 0) parts.push('피드백 ' + addF + '건');
    var text = '🔔 새 접수' + (parts.length ? ' · ' + parts.join(', ') : '') + ' (미처리 ' + total + '건)';
    var b = $('banner');
    b.textContent = text + ' — 확인 후 상태를 바꿔 주세요.';
    b.className = 'banner show';
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        var n = new Notification('운세마을 · 새 접수', { body: (parts.join(', ') || total + '건') + ' · 관리자 화면에서 확인하세요', tag: 'unse-admin' });
        n.onclick = function () { try { window.focus(); } catch (e) {} n.close(); };
      }
    } catch (e) {}
  }

  /* ---------- 목록 ---------- */
  function statusBar(kind, row) {
    var list = kind === 'consult' ? ['접수완료', '배정완료', '상담완료']
      : (kind === 'feedback' ? ['접수완료', '확인완료'] : ['접수완료', '봉안완료']);
    var cur = row.status || '접수완료';
    var key = row.orderNo || row.id || '';
    return '<div class="status">' + list.map(function (s) {
      var on = cur === s;
      return '<button type="button" class="sm' + (on ? '' : ' ghost') + '" aria-pressed="' + (on ? 'true' : 'false') +
        '" data-kind="' + kind + '" data-no="' + esc(key) + '" data-status="' + esc(s) + '">' + esc(s) + '</button>';
    }).join('') + '</div>';
  }
  function pill(status) {
    var s = status || '접수완료';
    return '<span class="pill' + (s === '접수완료' ? ' wait' : ' now') + '">' + esc(s) + '</span>';
  }

  function consultRow(c) {
    var picked = c.selectedExpert
      ? '직접 선택 · ' + esc(c.selectedExpert)
      : (c.assignedExpert ? '자동 배정 · ' + esc(c.assignedExpert) : '자동 배정 (무관)');
    return '<div class="item' + ((c.status || '접수완료') === '접수완료' ? ' fresh' : '') + '">' +
      '<div class="top"><span class="no">' + esc(c.orderNo) + '</span>' + pill(c.status) +
        '<span class="amt">' + won(c.amount) + '</span></div>' +
      '<div class="when">결제·접수 ' + esc(when(c.paidAt || c.createdAt)) + '</div>' +
      '<dl>' +
        '<dt>상담 분야</dt><dd>' + esc(c.field) + ' · ' + esc(String(c.minutes || 10)) + '분</dd>' +
        '<dt>희망 전문가</dt><dd>' + picked + '</dd>' +
        '<dt>상담 방식</dt><dd>' + esc((c.modes || []).join(' · ')) + ' / ' + esc(c.preferredTime || '-') + ' 희망</dd>' +
        '<dt>신청자</dt><dd>' + esc(c.applicantName) + '</dd>' +
        '<dt>연락처</dt><dd><a href="tel:' + esc(String(c.phone || '').replace(/[^0-9+]/g, '')) + '">' + esc(c.phone || '-') + '</a></dd>' +
      '</dl>' +
      '<div class="topic">' + esc(c.topic) + '</div>' +
      statusBar('consult', c) +
      '</div>';
  }

  function tileRow(t) {
    return '<div class="item' + ((t.status || '접수완료') === '접수완료' ? ' fresh' : '') + '">' +
      '<div class="top"><span class="no">' + esc(t.orderNo) + '</span>' + pill(t.status) +
        '<span class="amt">' + won(t.amount) + '</span></div>' +
      '<div class="when">봉안 ' + esc(when(t.createdAt)) + '</div>' +
      '<dl>' +
        '<dt>기와 테마</dt><dd>' + esc(t.themeName || t.theme) + '</dd>' +
        '<dt>봉안자</dt><dd>' + esc(t.name) + '</dd>' +
        '<dt>연락처</dt><dd>' + (t.phone ? '<a href="tel:' + esc(String(t.phone).replace(/[^0-9+]/g, '')) + '">' + esc(t.phone) + '</a>' : '<span class="muted">없음</span>') + '</dd>' +
      '</dl>' +
      '<div class="topic">“' + esc(t.wish) + '”</div>' +
      statusBar('tile', t) +
      '</div>';
  }

  function feedbackRow(f) {
    var where = [];
    if (f.pageName) where.push(f.pageName);
    if (f.room) where.push(f.room + '번 골목');
    if (f.lang) where.push(f.lang);
    return '<div class="item' + ((f.status || '접수완료') === '접수완료' ? ' fresh' : '') + '">' +
      '<div class="top"><span class="no">' + esc(f.id) + '</span>' + pill(f.status) +
        '<span class="amt">' + esc(f.kindLabel || (f.kind === 'idea' ? '함께 만들기 제안' : '불편 신고')) + '</span></div>' +
      '<div class="when">접수 ' + esc(when(f.createdAt)) + '</div>' +
      '<dl>' +
        '<dt>구분</dt><dd>' + esc(f.kindLabel || '-') + (f.category ? ' · ' + esc(f.category) : '') + '</dd>' +
        '<dt>화면</dt><dd>' + (where.length ? esc(where.join(' / ')) : '<span class="muted">모름</span>') + '</dd>' +
        (f.nickname ? '<dt>닉네임</dt><dd>' + esc(f.nickname) + '</dd>' : '') +
      '</dl>' +
      '<div class="topic">' + (f.message ? esc(f.message) : '<span class="muted">(내용 없이 종류만 골랐어요)</span>') + '</div>' +
      statusBar('feedback', f) +
      '<div class="status"><button type="button" class="sm ghost" data-fb-del="' + esc(f.id) + '">🗑 지우기</button></div>' +
      '</div>';
  }

  function render() {
    var box = $('list');
    if (tab === 'consult') {
      box.innerHTML = data.consultations.length
        ? data.consultations.map(consultRow).join('')
        : '<div class="empty">아직 전문가 상담 접수가 없어요.</div>';
    } else if (tab === 'tile') {
      box.innerHTML = data.tiles.length
        ? data.tiles.map(tileRow).join('')
        : '<div class="empty">아직 봉안된 기왓장이 없어요.</div>';
    } else {
      box.innerHTML = data.feedbacks.length
        ? data.feedbacks.map(feedbackRow).join('')
        : '<div class="empty">아직 도착한 피드백이 없어요.</div>';
    }
    [['tabConsult', 'consult'], ['tabTile', 'tile'], ['tabFeedback', 'feedback']].forEach(function (p) {
      var el = $(p[0]);
      el.setAttribute('aria-pressed', tab === p[1] ? 'true' : 'false');
      el.className = tab === p[1] ? '' : 'ghost';
    });
  }

  function reload(quiet) {
    if (!pw) return Promise.resolve();
    if (!quiet) msg('불러오는 중…', false, 'msg2');
    return Promise.all([call('/api/admin/orders'), call('/api/admin/feedback')]).then(function (res) {
      var d = res[0], f = res[1];
      if (!d.ok) { msg(d.error || '접수 내역을 불러오지 못했어요.', true, 'msg2'); return; }
      apply(d, f && f.ok ? f : {}, false);
      if (!quiet) msg('', false, 'msg2');
    }).catch(function () { msg('서버에 연결하지 못했어요.', true, 'msg2'); });
  }

  function changeStatus(kind, no, status) {
    msg('상태를 바꾸는 중…', false, 'msg2');
    var path = kind === 'feedback' ? '/api/admin/feedback/status' : '/api/admin/orders/status';
    var payload = kind === 'feedback' ? { id: no, status: status } : { kind: kind, orderNo: no, status: status };
    call(path, payload).then(function (d) {
      if (!d.ok) { msg(d.error || '상태를 바꾸지 못했어요.', true, 'msg2'); return; }
      reload(true);
    }).catch(function () { msg('상태를 바꾸지 못했어요.', true, 'msg2'); });
  }

  function deleteFeedback(id) {
    if (!confirm('이 피드백을 지울까요? 되돌릴 수 없어요 · ' + id)) return;
    msg('지우는 중…', false, 'msg2');
    call('/api/admin/feedback/delete', { id: id }).then(function (d) {
      if (!d.ok) { msg(d.error || '지우지 못했어요.', true, 'msg2'); return; }
      reload(true);
    }).catch(function () { msg('지우지 못했어요.', true, 'msg2'); });
  }

  /* ---------- 30초 자동 갱신 ---------- */
  function startAuto() {
    stopAuto();
    if (!$('autoRefresh').checked) { $('autoState').textContent = '꺼짐'; return; }
    tick = 30;
    $('autoState').textContent = '켜짐 · 30초마다 갱신';
    timer = setInterval(function () {
      if (document.hidden) return;
      tick--;
      if (tick <= 0) { tick = 30; reload(true); $('autoState').textContent = '켜짐 · 30초마다 갱신'; }
      else $('autoState').textContent = '켜짐 · ' + tick + '초 뒤 갱신';
    }, 1000);
  }
  function stopAuto() { if (timer) { clearInterval(timer); timer = 0; } }

  $('loginForm').addEventListener('submit', login);
  $('logoutBtn').addEventListener('click', function () {
    stopAuto();
    pw = '';
    data = { consultations: [], tiles: [], feedbacks: [], counts: {} };
    prevUnprocessed = 0; prevC = 0; prevT = 0; prevF = 0; firstLoad = true;
    $('list').innerHTML = '';
    $('banner').className = 'banner';
    $('board').hidden = true;
    $('logoutBtn').hidden = true;
    $('notifyBtn').hidden = true;
    $('loginCard').hidden = false;
    $('pw').value = '';
    msg('로그아웃했어요.');
  });
  $('refreshBtn').addEventListener('click', function () { reload(false); });
  $('autoRefresh').addEventListener('change', startAuto);
  $('notifyBtn').addEventListener('click', function () {
    if (!('Notification' in window)) return;
    Notification.requestPermission().then(function (p) {
      $('notifyBtn').hidden = p === 'granted';
      msg(p === 'granted' ? '브라우저 알림을 켰어요.' : '브라우저 알림이 거부됐어요. 화면 배너로 알려드려요.', p !== 'granted');
    }).catch(function () {});
  });
  $('tabConsult').addEventListener('click', function () { tab = 'consult'; render(); });
  $('tabTile').addEventListener('click', function () { tab = 'tile'; render(); });
  $('tabFeedback').addEventListener('click', function () { tab = 'feedback'; render(); });
  $('list').addEventListener('click', function (e) {
    var del = e.target.closest ? e.target.closest('button[data-fb-del]') : null;
    if (del) { deleteFeedback(del.getAttribute('data-fb-del')); return; }
    var b = e.target.closest ? e.target.closest('button[data-status]') : null;
    if (!b) return;
    changeStatus(b.getAttribute('data-kind'), b.getAttribute('data-no'), b.getAttribute('data-status'));
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && pw) reload(true);
  });
})();
</script>
</body>
</html>`;
