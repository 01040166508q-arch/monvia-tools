/* 운세마을 — AI 사주 리포트 화면 (소비자용 개편 레이어)
 *
 * 원본 client/index.html 은 손대지 않고, 서버가 HTML 응답에 이 스크립트를 더한다.
 * 이 파일이 맡는 것
 *   1) 홈(메뉴 5개) · AI 사주 리포트 · 마이페이지 세 화면의 동작
 *   2) 만세력 계산: 화면의 lunar-javascript(window.pillars)를 그대로 써서 사주 원국을 구하고,
 *      서버(/api/reports/preview)가 만든 무료 미리보기를 보여 준다.
 *   3) 결제: prepare → 나이스페이 결제창(또는 Mock) → confirm → 리포트 즉시 표시 + 재열람 링크
 *   4) 전자상거래법 제17조 대응: 무료 미리보기 · 결제 전 청약철회 제한 동의 체크 · 재열람 30일 표기
 *
 * 나이스페이 심사 대응(2026-12-18 보완)
 *   - 상품명에 'AI 자동 생성'을 명시하고, '전문가 상담' 메뉴는 화면에서 내렸다.
 *
 * 키링 검수(2026-12-19) 반영
 *   - 입력 화면에 '생년월일시 수집·이용 동의(보관 30일)' 체크박스 1개, 만 14세 미만 이용 제한(개인정보보호법 제22조의2).
 *   - 결제 화면에는 청약철회 제한 동의만 둔다(개인정보 동의를 결제 화면에 몰아 넣지 않는다).
 *   - 1,900원 입문 상품은 '첫 결제 1회 한정' 문구로 명확히 표기한다.
 */
(function () {
  'use strict';
  if (window.__unseReportUI) return;
  window.__unseReportUI = true;

  var KEEP_DAYS = 30;
  var MIN_AGE = 14;
  var CLIENT_KEY = 'unse-client-id';
  var BIRTH_KEY = 'unse-birth-v1';
  var MINE_KEY = 'unse-report-mine-v1';

  /* ---------------- 작은 도구 ---------------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }
  function pad(n) { return String(n).length < 2 ? '0' + n : String(n); }
  function dateText(ts) {
    if (!ts) return '-';
    var d = new Date(Number(ts));
    return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate());
  }
  function clientId() {
    try {
      var v = localStorage.getItem(CLIENT_KEY);
      if (v) return v;
      v = 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(CLIENT_KEY, v);
      return v;
    } catch (e) { return 'c-anon'; }
  }
  function mineList() {
    try { return JSON.parse(localStorage.getItem(MINE_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function rememberMine(item) {
    try {
      var list = mineList().filter(function (x) { return x.orderNo !== item.orderNo; });
      list.unshift(item);
      localStorage.setItem(MINE_KEY, JSON.stringify(list.slice(0, 20)));
    } catch (e) {}
  }
  function jsonFetch(url, opt) {
    return fetch(url, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok && d && !d.error) d.error = '요청을 처리하지 못했어요 (' + r.status + ')';
        return d;
      });
    });
  }

  /* ---------------- 스타일 ---------------- */
  var css = [
    '.uc-wrap{--uc-gold:#e8c476;--uc-line:rgba(232,196,118,.28);--uc-ink:#fdf3e3;--uc-muted:#bdb4d4;color:var(--uc-ink)}',
    '.uc-hero{margin:2px 0 18px;padding:18px 16px;border-radius:18px;border:1px solid var(--uc-line);',
    '  background:linear-gradient(160deg,rgba(70,52,132,.75),rgba(28,22,64,.85))}',
    '.uc-kicker{margin:0 0 6px;font-size:11.5px;font-weight:900;letter-spacing:.08em;color:var(--uc-gold);text-transform:uppercase}',
    '.uc-h1{margin:0 0 8px;font-family:"Noto Serif KR",var(--serif,serif);font-size:23px;line-height:1.35;font-weight:900}',
    '.uc-sub{margin:0;font-size:13.5px;line-height:1.65;color:#e6dff7}',
    '.uc-heroBtns{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}',
    '.uc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:46px;padding:0 16px;border-radius:13px;',
    '  border:1px solid var(--uc-line);background:rgba(255,243,227,.08);color:var(--uc-ink);font-size:14px;font-weight:800;cursor:pointer}',
    '.uc-btn.primary{background:linear-gradient(135deg,#f0d18c,#c99b45);color:#241703;border-color:transparent;box-shadow:0 10px 26px rgba(201,155,69,.32)}',
    '.uc-btn.wide{width:100%}',
    '.uc-btn:disabled{opacity:.45;cursor:not-allowed;box-shadow:none}',
    '.uc-btn:active{transform:scale(.985)}',
    '.uc-sec{margin:20px 0 0}',
    '.uc-h4{margin:0 0 10px;font-size:14px;font-weight:900;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}',
    '.uc-h4 span{font-size:11.5px;font-weight:700;color:var(--uc-muted)}',
    '.uc-tiers{display:grid;gap:10px}',
    '@media(min-width:760px){.uc-tiers{grid-template-columns:repeat(3,1fr)}}',
    '.uc-tier{text-align:left;padding:14px;border-radius:16px;border:1px solid var(--uc-line);background:rgba(20,16,44,.62);cursor:pointer;position:relative}',
    '.uc-tier.on{border-color:var(--uc-gold);box-shadow:0 0 0 1px var(--uc-gold),0 10px 26px rgba(232,196,118,.18);background:rgba(46,34,92,.8)}',
    '.uc-tier .badge{position:absolute;top:-9px;right:12px;background:linear-gradient(135deg,#f0d18c,#c99b45);color:#241703;',
    '  font-size:10.5px;font-weight:900;padding:3px 8px;border-radius:999px}',
    '.uc-tier h5{margin:0;font-size:15px;font-weight:900}',
    '.uc-tier .amt{margin:6px 0 8px;font-family:"Noto Serif KR",serif;font-size:22px;font-weight:900;color:#ffe9b8}',
    '.uc-tier .amt small{font-size:12px;font-weight:700;color:var(--uc-muted);margin-left:2px}',
    '.uc-tier ul{margin:0;padding:0;list-style:none;font-size:12.2px;line-height:1.6;color:#e6dff7}',
    '.uc-tier ul li::before{content:"· ";color:var(--uc-gold)}',
    '.uc-tier .vol{margin-top:8px;font-size:11.5px;color:var(--uc-muted)}',
    '.uc-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
    '@media(max-width:420px){.uc-grid{grid-template-columns:1fr}}',
    '.uc-card{display:flex;flex-direction:column;gap:3px;text-align:left;padding:12px;border-radius:14px;border:1px solid var(--uc-line);',
    '  background:linear-gradient(165deg,rgba(56,44,116,.6),rgba(24,20,52,.7));cursor:pointer}',
    '.uc-card .ic{font-size:18px}.uc-card .t{font-size:13.5px;font-weight:900}.uc-card .d{font-size:11.6px;color:var(--uc-muted);line-height:1.5}',
    '.uc-card .tag{margin-top:4px;font-size:10.5px;font-weight:800;color:var(--uc-gold)}',
    '.uc-card:active{transform:scale(.98)}',
    '.uc-note{margin:12px 0 0;font-size:11.8px;line-height:1.62;color:var(--uc-muted)}',
    '.uc-trust{margin:22px 0 8px;padding:13px 14px;border-radius:14px;border:1px dashed var(--uc-line);background:rgba(12,10,30,.4);font-size:11.8px;line-height:1.7;color:#ded6f0}',
    '.uc-trust b{color:var(--uc-gold)}',
    /* 입력 폼 */
    '.uc-form{margin-top:6px;display:grid;gap:10px}',
    '.uc-form .row2{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
    '@media(max-width:420px){.uc-form .row2{grid-template-columns:1fr}}',
    '.uc-field label{display:block;margin:0 0 5px;font-size:12px;font-weight:800;color:#efe7ff}',
    '.uc-field input,.uc-field select,.uc-field textarea{width:100%;padding:11px 12px;border-radius:11px;border:1px solid var(--uc-line);',
    '  background-color:rgba(10,8,32,.72);color:var(--uc-ink);font-size:14px;font-family:inherit}',
    '.uc-field textarea{min-height:64px;resize:vertical;line-height:1.55}',
    '.uc-inline{display:flex;align-items:center;gap:8px;font-size:12.5px;color:#e6dff7;margin-top:2px}',
    '.uc-inline input{width:18px;height:18px;min-height:18px}',
    '.uc-err{margin:6px 0 0;min-height:16px;font-size:12.5px;font-weight:800;color:#ff9f8a}',
    /* 미리보기 */
    '.uc-preview{margin-top:16px;padding:15px;border-radius:16px;border:1px solid var(--uc-line);background:linear-gradient(170deg,rgba(30,24,64,.9),rgba(16,12,38,.92))}',
    '.uc-preview h4{margin:0 0 4px;font-size:15.5px;font-weight:900}',
    '.uc-preview .meta{margin:0 0 12px;font-size:11.8px;color:var(--uc-muted);line-height:1.6}',
    '.uc-pillars{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:0 0 12px}',
    '.uc-pillars .p{padding:8px 4px;border-radius:12px;border:1px solid var(--uc-line);text-align:center;background:rgba(10,8,32,.55)}',
    '.uc-pillars .p .k{font-size:10.5px;font-weight:900;color:var(--uc-gold);letter-spacing:.1em}',
    '.uc-pillars .p .hz{font-family:"Noto Serif KR",serif;font-size:22px;font-weight:900;line-height:1.25}',
    '.uc-pillars .p .ko{font-size:11px;color:var(--uc-muted)}',
    '.uc-five{display:grid;gap:5px;margin:0 0 12px}',
    '.uc-five .f{display:grid;grid-template-columns:26px 1fr 26px;gap:8px;align-items:center;font-size:11.5px;font-weight:800}',
    '.uc-five .bar{height:8px;border-radius:999px;background:rgba(8,6,24,.8);overflow:hidden}',
    '.uc-five .bar i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#8b6ff0,#e87fa8,#e8c476)}',
    '.uc-free-para{margin:0 0 10px;padding:11px 12px;border-radius:12px;background:rgba(10,8,32,.55);font-size:13px;line-height:1.7}',
    '.uc-locked{margin-top:10px;padding:11px 12px;border-radius:12px;border:1px dashed var(--uc-line);font-size:12px;color:#d9d1ee;line-height:1.65}',
    '.uc-locked b{color:var(--uc-gold)}',
    /* 동의·결제 */
    '.uc-consent{margin:12px 0 0;padding:13px;border-radius:14px;border:1px solid var(--uc-line);background:rgba(12,10,30,.5)}',
    '.uc-consent p{margin:0 0 8px;font-size:11.8px;line-height:1.65;color:#ded6f0}',
    '.uc-check{display:flex;gap:9px;align-items:flex-start;font-size:12.4px;line-height:1.55;font-weight:800}',
    '.uc-check input{width:20px;height:20px;min-height:20px;margin-top:1px;flex:none}',
    '.uc-payline{display:flex;justify-content:space-between;align-items:center;gap:10px;margin:12px 0 0;font-size:13px;font-weight:900}',
    '.uc-payline .sum{color:#ffe9b8}',
    /* 리포트 */
    '.uc-report{margin-top:18px}',
    '.uc-report .head{padding:16px;border-radius:16px;border:1px solid var(--uc-line);background:linear-gradient(160deg,rgba(70,52,132,.6),rgba(20,16,44,.85))}',
    '.uc-report .head h3{margin:0 0 4px;font-family:"Noto Serif KR",serif;font-size:20px;font-weight:900}',
    '.uc-report .head .meta{font-size:11.8px;color:var(--uc-muted);line-height:1.65}',
    '.uc-toc{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0 0}',
    '.uc-toc button{font-size:11.5px;font-weight:800;padding:6px 10px;border-radius:999px;border:1px solid var(--uc-line);background:rgba(255,243,227,.06);color:#eee6ff;cursor:pointer}',
    '.uc-sec-block{margin:16px 0 0;padding:15px;border-radius:16px;border:1px solid var(--uc-line);background:rgba(16,12,38,.66)}',
    '.uc-sec-block h4{margin:0 0 8px;font-size:15px;font-weight:900;color:#ffe9b8}',
    '.uc-sec-block p{margin:0 0 9px;font-size:13.2px;line-height:1.78;color:#f0eaff}',
    '.uc-sec-block p:last-child{margin-bottom:0}',
    '.uc-sec-block ul{margin:0;padding-left:2px;list-style:none;font-size:12.8px;line-height:1.75;color:#e9e3f8}',
    '.uc-sec-block ul li{padding-left:14px;position:relative;margin-bottom:4px}',
    '.uc-sec-block ul li::before{content:"•";position:absolute;left:0;color:var(--uc-gold)}',
    '.uc-quote{margin:0 0 10px;padding:9px 11px;border-left:3px solid var(--uc-gold);background:rgba(232,196,118,.08);font-size:12.2px;color:#f2e9d6}',
    '.uc-months{display:grid;gap:6px}',
    '@media(min-width:640px){.uc-months{grid-template-columns:1fr 1fr}}',
    '.uc-month{display:grid;grid-template-columns:44px 1fr;gap:8px;padding:9px 10px;border-radius:11px;background:rgba(10,8,32,.55);font-size:12.2px;line-height:1.6}',
    '.uc-month b{color:var(--uc-gold)}',
    '.uc-month.good{box-shadow:inset 2px 0 0 rgba(120,220,150,.7)}',
    '.uc-disc{margin:16px 0 0;font-size:11.4px;line-height:1.7;color:var(--uc-muted)}',
    '.uc-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}',
    /* 마이페이지 */
    '.uc-mine{display:grid;gap:8px}',
    '.uc-mine .item{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:12px;border-radius:13px;border:1px solid var(--uc-line);background:rgba(16,12,38,.6)}',
    '.uc-mine .item .l{font-size:12.5px;line-height:1.5}',
    '.uc-mine .item .l b{display:block;font-size:13.5px}',
    '.uc-mine .item .l span{color:var(--uc-muted);font-size:11.5px}',
    '.uc-mine .expired{opacity:.55}',
    '.uc-skel{padding:14px;border-radius:14px;border:1px dashed var(--uc-line);font-size:12.5px;color:var(--uc-muted)}',
    /* 좁은 화면에서 상단 탭이 한 줄에 들어가게 */
    '@media(max-width:520px){#fNav button{font-size:11.5px;padding:4px 8px}}',
    '/* 사업자 정보 푸터가 화면 아래에 고정되어 있어, 창 내용이 그 아래로 가리지 않게 아래 여백(높이는 스크립트가 실측) */',
    '#fortunePanel #fBody{padding-bottom:calc(96px + env(safe-area-inset-bottom,0px))}',
    '@media(max-width:560px){',
    '  #unseBizFooterPanel{padding:8px 10px!important;font-size:10.6px!important;line-height:1.5!important}',
    '  #unseBizFooterPanel .bHead{font-size:11px!important;margin:0 0 3px!important}',
    '  #unseBizFooterPanel .bMeta{margin:0!important}',
    '}',
    '.uc-toc button{font-size:11px;padding:5px 9px}',
    '.uc-cta{margin:20px 0 6px;padding:14px;border-radius:16px;border:1px solid var(--uc-line);background:linear-gradient(160deg,rgba(70,52,132,.55),rgba(20,16,44,.8))}',
    '.uc-cta .t{font-size:12px;font-weight:900;color:var(--uc-gold);letter-spacing:.04em}',
    '.uc-cta p{margin:6px 0 10px;font-size:12.4px;line-height:1.65;color:#e8e1f8}',
    '.uc-cta .uc-btn{width:100%}',
    '/* 랜딩(입장 전) 화면의 소비자 바로가기 */',
    '#introReportLead{max-width:430px;margin:14px auto 8px;padding:9px 13px;border-radius:12px;background:rgba(18,14,40,.5);',
    '  font-size:12.5px;line-height:1.65;color:#f6ecdd;text-align:center}',
    '#introReportLead b{color:#ffe0a3}',
    '#introReportBtn{display:block;margin:0 auto;min-height:44px;padding:0 18px;border-radius:14px;border:1px solid rgba(255,214,160,.55);',
    '  background:rgba(24,20,52,.55);color:#ffe9c7;font-size:14px;font-weight:800;cursor:pointer}',
    '#introReportBtn:active{transform:scale(.98)}'
  ].join('\n');
  var styleEl = document.createElement('style');
  styleEl.id = 'ucStyles';
  styleEl.textContent = css;
  document.head.appendChild(styleEl);

  /* 인쇄(PDF 저장)용 — 리포트만 남긴다 */
  var printCss = document.createElement('style');
  printCss.textContent = [
    '@media print{',
    '  html,body{overflow:visible!important;height:auto!important;background:#fff!important}',
    '  #scene,#vignette,#seasonFx,#loading,#topbar,#actionBar,#joyBase,#zoomBox,#chatBtn,#soundBtn,#setBtn,#visitorBtn,',
    '  #coffeeBtn,#spotBtn,#tourBtn,#farewell,#feedbackSheet,#unsePayBtn,#unsePayPanel,#unseNetBadge,#toast,#sightCard,#dressPanel{display:none!important}',
    '  #fortunePanel{position:static!important;inset:auto!important;width:auto!important;max-height:none!important;height:auto!important;',
    '    transform:none!important;box-shadow:none!important;border:0!important;background:#fff!important;display:block!important}',
    '  #fortunePanel .fview{display:none!important}',
    '  #fortunePanel .fview[data-view="report"]{display:block!important}',
    '  #fortunePanel .fNavWrap,#fortunePanel .vHead,#fortunePanel .place,#fortunePanel .freeBadge,#ucForm,#ucPreview,#ucTiers,#ucPayBox,#ucPayResult,#ucMineTeaser,#ucReportCta{display:none!important}',
    '  #fBody{overflow:visible!important;max-height:none!important}',
    '  .uc-sec-block,.uc-report .head{border-color:#ddd!important;background:#fff!important}',
    '  .uc-sec-block h4,.uc-report .head h3,.uc-preview h4{color:#111!important}',
    '  .uc-sec-block p,.uc-sec-block ul,.uc-report .head .meta,.uc-disc,.uc-pillars .p .ko{color:#222!important}',
    '  .uc-toc,#ucReportActions{display:none!important}',
    '}'
  ].join('\n');
  document.head.appendChild(printCss);

  /* ---------------- 상품 정보 (서버 /api/health 의 products 를 우선 사용) ---------------- */
  var TIER_FALLBACK = [
    { id: 'ai-report-light', amount: 1900, name: 'AI 사주 리포트 · 입문 (첫 결제 1회 한정)', short: '입문', badge: '첫 결제 1회 한정', firstOnly: true,
      gives: ['사주 원국 4기둥', '총평·성격 요약', '오늘의 흐름과 실천 3가지'], volume: '약 1,200자' },
    { id: 'ai-report-basic', amount: 2900, name: 'AI 사주 리포트 · 기본', short: '기본', badge: '가장 많이 선택',
      gives: ['사주 원국·오행 분석', '6영역 풀이', '실천 5가지'], volume: '약 3,000자' },
    { id: 'ai-report-full', amount: 4900, name: 'AI 사주 리포트 · 풀패키지', short: '풀패키지', badge: '',
      gives: ['6영역 심화', '12개월 월별 흐름', '올해의 기회·주의 시기'], volume: '약 6,000자' }
  ];
  var tiers = TIER_FALLBACK.slice();
  fetch('/api/health').then(function (r) { return r.json(); }).then(function (d) {
    if (!d || !d.products) return;
    var list = ['ai-report-light', 'ai-report-basic', 'ai-report-full'].map(function (id) { return d.products[id]; }).filter(Boolean);
    if (list.length !== 3) return;
    tiers = list.map(function (p, i) {
      return {
        id: p.id, amount: p.amount, name: p.name,
        short: TIER_FALLBACK[i].short,
        firstOnly: !!p.firstOnly,
        badge: p.firstOnly ? '첫 결제 1회 한정' : (p.badge || (p.tier === 'basic' ? '가장 많이 선택' : '')),
        gives: p.gives || TIER_FALLBACK[i].gives,
        volume: String(p.volume || TIER_FALLBACK[i].volume).replace(/\s*·.*$/, '')
      };
    });
    renderHomeTiers();
    renderTiers();
  }).catch(function () {});

  var state = {
    birth: null, preview: null, tier: 'ai-report-basic',
    busy: false, report: null, reportKey: '', orderNo: ''
  };

  /* ---------------- 만세력 계산 ----------------
   * 원본 화면의 만세력과 같은 라이브러리(lunar-javascript)를 이 파일에서 직접 쓴다.
   *   Solar.fromYmdHms(...).getLunar().getEightChar() → 년주·월주·일주·시주(한자)
   * 라이브러리가 없으면 계산하지 않고 안내한다(원본 화면도 같은 방식으로 안내한다). */
  var STEM_H = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
  var BRANCH_H = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
  var STEMS_KO = ['갑', '을', '병', '정', '무', '기', '경', '신', '임', '계'];
  var BRANCHES_KO = ['자', '축', '인', '묘', '진', '사', '오', '미', '신', '유', '술', '해'];

  function gzIndex(str) {
    if (!str || str.length < 2) return [-1, -1];
    return [STEM_H.indexOf(str.charAt(0)), BRANCH_H.indexOf(str.charAt(1))];
  }
  /* [년, 월, 일, 시] 각각 [천간idx, 지지idx] — 실패하면 null */
  function computePillars(sy, sm, sd, hour, minute) {
    if (!window.Solar || typeof window.Solar.fromYmdHms !== 'function') return null;
    try {
      var ec = window.Solar.fromYmdHms(sy, sm, sd, hour == null ? 0 : hour, minute || 0, 0).getLunar().getEightChar();
      var arr = [ec.getYear(), ec.getMonth(), ec.getDay(), ec.getTime()];
      var out = arr.map(gzIndex);
      if (out.every(function (x) { return x[0] >= 0 && x[1] >= 0; })) return out;
      return null;
    } catch (e) { return null; }
  }

  /* 한국 날짜 기준 만 나이 — 만 14세 미만은 이용할 수 없다(개인정보보호법 제22조의2) */
  function ageAt(y, m, d) {
    var now = new Date();
    var age = now.getFullYear() - Number(y);
    var md = (now.getMonth() + 1) * 100 + now.getDate();
    if (md < Number(m) * 100 + Number(d)) age -= 1;
    return age;
  }

  function readForm() {
    var name = ($('ucName') && $('ucName').value || '').trim();
    var gender = ($('ucGender') && $('ucGender').value) || '';
    var cal = ($('ucCal') && $('ucCal').value) || 'solar';
    var dateStr = ($('ucDate') && $('ucDate').value) || '';
    var timeStr = ($('ucTime') && $('ucTime').value) || '';
    var timeUnknown = !!($('ucTimeUnknown') && $('ucTimeUnknown').checked);
    var question = ($('ucQuestion') && $('ucQuestion').value || '').trim();
    if (!dateStr) return { error: '생년월일을 넣어 주세요.' };
    var parts = dateStr.split('-').map(Number);
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return { error: '생년월일을 다시 확인해 주세요.' };
    var y = parts[0], m = parts[1], d = parts[2];

    /* 입력 화면 동의 — 판문월일시 수집·이용 동의(보관 30일). 결제 화면에는 청약철회 제한 동의만 둔다. */
    var privacyChk = $('ucPrivacyConsent');
    if (!privacyChk || !privacyChk.checked) {
      return { error: '생년월일시 수집·이용 동의(보관 ' + KEEP_DAYS + '일)에 체크해 주세요.' };
    }

    var sy = y, sm = m, sd = d;
    if (cal !== 'solar') {
      if (!window.Lunar) return { error: '음력 환산 도구를 불러오지 못했어요. 양력으로 바꿔 넣어 주세요.' };
      try {
        var lunar = window.Lunar.fromYmd(y, cal === 'lunarLeap' ? -m : m, d);
        var sol = lunar.getSolar();
        sy = sol.getYear(); sm = sol.getMonth(); sd = sol.getDay();
      } catch (e) {
        return { error: '음력 ' + y + '년 ' + m + '월 ' + d + '일에 해당하는 날짜를 찾지 못했어요. 윤달 여부를 확인해 주세요.' };
      }
    }
    if (ageAt(sy, sm, sd) < MIN_AGE) {
      return { error: '만 ' + MIN_AGE + '세 미만은 이용할 수 없어요. (개인정보보호법 제22조의2에 따라 법정대리인 동의 없이 아동의 개인정보를 수집하지 않습니다.)' };
    }

    var hour = null, minute = 0;
    if (!timeUnknown && timeStr) {
      var tp = timeStr.split(':').map(Number);
      if (tp.length >= 2 && tp[0] >= 0 && tp[0] <= 23) { hour = tp[0]; minute = tp[1] || 0; }
    }
    if (!window.Solar) return { error: '만세력 계산 도구를 불러오지 못했어요. 잠시 뒤 새로고침해 주세요.' };
    var ps = computePillars(sy, sm, sd, hour, minute);
    if (!ps || ps.length < 4) return { error: '간지를 계산하지 못했어요. 생년월일을 확인해 주세요.' };

    var STEMS = STEMS_KO, BRANCHES = BRANCHES_KO;
    var birth = {
      name: name || '손님',
      gender: gender,
      cal: cal,
      lunar: cal === 'solar' ? null : { y: y, m: m, d: d },
      solar: { y: sy, m: sm, d: sd, h: hour, mi: hour == null ? null : minute },
      pillars: {
        year: [STEMS[ps[0][0]], BRANCHES[ps[0][1]]],
        month: [STEMS[ps[1][0]], BRANCHES[ps[1][1]]],
        day: [STEMS[ps[2][0]], BRANCHES[ps[2][1]]],
        hour: hour == null ? null : [STEMS[ps[3][0]], BRANCHES[ps[3][1]]]
      },
      question: question
    };
    return { birth: birth };
  }

  /* ---------------- 홈 상품 카드 ---------------- */
  function tierCardHTML(t, selected) {
    return '<button type="button" class="uc-tier' + (selected ? ' on' : '') + '" data-tier="' + t.id + '" aria-pressed="' + (selected ? 'true' : 'false') + '">'
      + (t.badge ? '<span class="badge">' + esc(t.badge) + '</span>' : '')
      + '<h5>' + esc(t.name) + '</h5>'
      + '<div class="amt">' + won(t.amount) + (t.firstOnly ? ' <small>첫 결제 1회 한정</small>' : '') + '</div>'
      + '<ul>' + t.gives.map(function (g) { return '<li>' + esc(g) + '</li>'; }).join('') + '</ul>'
      + '<div class="vol">' + (t.firstOnly ? '첫 결제 1회 한정 · ' : '') + esc(t.volume) + ' · 결제 후 바로 생성</div>'
      + '</button>';
  }
  function renderHomeTiers() {
    var box = $('ucHomeTiers');
    if (!box) return;
    box.innerHTML = tiers.map(function (t, i) { return tierCardHTML(t, i === 1); }).join('');
  }
  function renderTiers() {
    var box = $('ucTiers');
    if (!box) return;
    box.innerHTML = tiers.map(function (t) { return tierCardHTML(t, t.id === state.tier); }).join('');
    bindTiers();
  }
  function bindTiers() {
    ['ucTiers', 'ucHomeTiers'].forEach(function (id) {
      var box = $(id);
      if (!box || box.__bound) return;
      box.__bound = true;
      box.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-tier]');
        if (!b) return;
        state.tier = b.getAttribute('data-tier');
        renderTiers();
        if (id === 'ucHomeTiers') goView('report');
        updatePayline();
      });
    });
  }

  /* ---------------- 미리보기 ---------------- */
  function fiveBars(five) {
    var keys = ['목', '화', '토', '금', '수'];
    var max = Math.max.apply(null, keys.map(function (k) { return five[k] || 0; }).concat([1]));
    return '<div class="uc-five">' + keys.map(function (k) {
      var v = five[k] || 0;
      return '<div class="f"><span>' + k + '</span><span class="bar"><i style="width:' + Math.round(v / max * 100) + '%"></i></span><span>' + v + '</span></div>';
    }).join('') + '</div>';
  }
  function pillarsHTML(pillars) {
    return '<div class="uc-pillars">' + pillars.map(function (p) {
      return '<div class="p"><div class="k">' + esc(p.label) + '주</div>'
        + '<div class="hz">' + esc(p.ganHanja) + esc(p.jiHanja) + '</div>'
        + '<div class="ko">' + esc(p.gan) + esc(p.ji) + '</div></div>';
    }).join('') + '</div>';
  }
  function showPreviewError(msg) {
    var el = $('ucErr');
    if (el) el.textContent = msg || '';
  }

  function loadPreview() {
    if (state.busy) return;
    showPreviewError('');
    var r = readForm();
    if (r.error) { showPreviewError(r.error); return; }
    state.birth = r.birth;
    state.busy = true;
    var btn = $('ucPreviewBtn');
    if (btn) { btn.disabled = true; btn.textContent = '만세력 계산 중…'; }
    jsonFetch('/api/reports/preview', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ birth: state.birth, privacyConsent: true })
    }).then(function (d) {
      if (!d.ok || !d.preview) throw new Error(d.error || '미리보기를 만들지 못했어요.');
      state.preview = d.preview;
      try { localStorage.setItem(BIRTH_KEY, JSON.stringify(state.birth)); } catch (e) {}
      renderPreview();
      renderTiers();
      renderPayBox();
      if ($('ucPreview')) {
        setTimeout(function () { try { $('ucPreview').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }, 80);
      }
    }).catch(function (e) {
      showPreviewError((e && e.message) || '미리보기를 만들지 못했어요.');
    }).then(function () {
      state.busy = false;
      if (btn) btn.textContent = '무료 미리보기 보기';
      updatePreviewBtn();
    });
  }

  /* 입력 화면 동의 체크 전에는 무료 미리보기 버튼을 잠근다 */
  function updatePreviewBtn() {
    var btn = $('ucPreviewBtn');
    if (!btn) return;
    var chk = $('ucPrivacyConsent');
    btn.disabled = !(chk && chk.checked) || state.busy;
  }

  function renderPreview() {
    var box = $('ucPreview');
    var p = state.preview;
    if (!box || !p) return;
    box.innerHTML = ''
      + '<h4>' + esc(p.headline) + '</h4>'
      + '<p class="meta">' + esc(p.birthText) + ' · ' + esc(p.dayMaster) + ' · ' + esc(p.animal) + '띠</p>'
      + pillarsHTML(p.pillars)
      + fiveBars(p.five)
      + '<p class="free-para-mark uc-kicker" style="margin:0 0 6px">무료 미리보기 · 총평</p>'
      + '<p class="uc-free-para">' + esc(p.summary) + '</p>'
      + '<p class="uc-note" style="margin-top:0">' + esc(p.fiveText) + '</p>'
      + '<div class="uc-locked"><b>전체 리포트에 들어가는 것</b><br>'
      + (p.lockedTitles || []).map(function (t) { return '· ' + esc(t); }).join('<br>')
      + '<br><span style="font-size:11.4px">' + esc(p.previewNote || '') + '</span></div>';
  }

  /* ---------------- 결제 전 동의 + 결제 버튼 ---------------- */
  function currentTier() {
    for (var i = 0; i < tiers.length; i++) if (tiers[i].id === state.tier) return tiers[i];
    return tiers[1];
  }
  function renderPayBox() {
    var box = $('ucPayBox');
    if (!box || !state.preview) return;
    var t = currentTier();
    box.innerHTML = ''
      + '<div class="uc-consent">'
      + '<p><b>결제 전에 확인해 주세요.</b><br>'
      + '· 리포트는 결제가 끝나는 즉시 자동으로 만들어지고 화면에 바로 열립니다(평균 1분 이내, 사람이 작성·상담하지 않습니다).<br>'
      + '· 결제일로부터 <b>' + KEEP_DAYS + '일</b> 동안 [마이페이지]에서 다시 볼 수 있고, 입력한 생년월일시도 같은 <b>' + KEEP_DAYS + '일</b> 동안 서버에 보관된 뒤 삭제됩니다.<br>'
      + '· 무료 미리보기(총평)는 결제 전에 확인하실 수 있습니다.</p>'
      + '<label class="uc-check"><input type="checkbox" id="ucConsent"><span>위 내용을 확인했고, 리포트가 즉시 제공되어 <b>제공이 시작된 뒤에는 청약철회가 제한</b>되는 것에 동의합니다. (필수)</span></label>'
      + '</div>'
      + '<div class="uc-payline"><span>' + esc(t.name) + '</span><span class="sum">' + won(t.amount) + '</span></div>'
      + '<button type="button" class="uc-btn primary wide" id="ucPayBtn" disabled style="margin-top:10px">' + won(t.amount) + ' 결제하고 리포트 받기</button>'
      + '<p class="uc-err" id="ucPayErr"></p>'
      + '<p class="uc-note">결제는 나이스페이 결제창에서 카드·간편결제로 진행됩니다. 결제대행: 나이스페이먼츠 · 상호 몬비아 · 문의 010-8278-3217</p>';
    var chk = $('ucConsent');
    if (chk) chk.addEventListener('change', updatePayline);
    var pay = $('ucPayBtn');
    if (pay) pay.addEventListener('click', startPay);
    updatePayline();
  }
  function updatePayline() {
    var chk = $('ucConsent');
    var pay = $('ucPayBtn');
    if (!pay) return;
    var t = currentTier();
    pay.textContent = won(t.amount) + ' 결제하고 리포트 받기';
    pay.disabled = !(chk && chk.checked) || state.busy;
  }
  function payError(msg) {
    var el = $('ucPayErr');
    if (el) el.textContent = msg || '';
  }

  function startPay() {
    if (state.busy) return;
    if (!state.birth) { payError('먼저 생년월일을 넣고 무료 미리보기를 확인해 주세요.'); return; }
    var chk = $('ucConsent');
    if (!chk || !chk.checked) { payError('결제 전 확인·동의에 체크해 주세요.'); return; }
    payError('');
    state.busy = true;
    updatePayline();
    var pay = $('ucPayBtn');
    if (pay) pay.textContent = '주문을 준비하고 있어요…';
    var tier = state.tier;
    jsonFetch('/api/payments/prepare', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        productId: tier, clientId: clientId(), room: 1, consent: true, privacyConsent: true, birth: state.birth
      })
    }).then(function (order) {
      if (!order || !order.ok || !order.orderId) {
        var e = new Error((order && order.error) || '주문을 만들지 못했어요.');
        e.code = order && order.code;
        throw e;
      }
      state.orderNo = order.orderId;
      if (order.mock) {
        return jsonFetch('/api/payments/confirm', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ orderId: order.orderId, clientId: clientId(), room: 1, mock: true })
        }).then(function (res) {
          if (!res || !res.ok) throw new Error((res && res.error) || 'Mock 결제를 마치지 못했어요.');
          afterPaid(res, true);
        });
      }
      var load = (window.__unsePay && window.__unsePay.loadNicePay) || function () {
        return new Promise(function (resolve, reject) {
          if (window.AUTHNICE) return resolve();
          var s = document.createElement('script');
          s.src = 'https://pay.nicepay.co.kr/v1/js/';
          s.onload = resolve; s.onerror = reject;
          document.head.appendChild(s);
        });
      };
      return load().then(function () {
        window.AUTHNICE.requestPay({
          clientId: order.clientKey,
          method: 'cardAndEasyPay',
          orderId: order.orderId,
          amount: order.amount,
          goodsName: order.goodsName,
          returnUrl: location.origin + '/api/payments/return',
          fnError: function (err) {
            state.busy = false;
            updatePayline();
            payError('결제 오류: ' + ((err && err.errorMsg) || '결제가 취소됐어요.'));
          }
        });
      });
    }).catch(function (e) {
      state.busy = false;
      updatePayline();
      if (e && e.code === 'FIRST_ONLY_USED') {
        state.tier = 'ai-report-basic';
        renderTiers();
        updatePayline();
      }
      payError((e && e.message) || '결제를 시작하지 못했어요.');
    });
  }

  function afterPaid(res, mock) {
    state.busy = false;
    if (!res || !res.report) {
      payError('결제는 끝났는데 리포트를 받지 못했어요. 마이페이지에서 다시 열어 보세요.');
      return;
    }
    state.report = res.report;
    state.reportKey = res.reportKey || '';
    rememberMine({
      orderNo: res.report.orderNo, reportKey: state.reportKey,
      tier: res.report.tier, createdAt: res.report.createdAt, expiresAt: res.report.expiresAt
    });
    renderReport(res.report, { justPaid: true, mock: mock });
    if (window.__unsePay && window.__unsePay.send) window.__unsePay.send({ type: 'payment', productId: 'ai-report' });
    setTimeout(function () {
      var box = $('ucReport');
      if (box) { try { box.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }
    }, 120);
  }

  /* ---------------- 리포트 렌더 ---------------- */
  function sectionHTML(s) {
    var out = '<div class="uc-sec-block" id="ucSec-' + esc(s.id) + '"><h4>' + esc(s.title) + '</h4>';
    if (s.quote) out += '<div class="uc-quote">“' + esc(s.quote) + '”</div>';
    (s.paragraphs || []).forEach(function (p) { out += '<p>' + esc(p) + '</p>'; });
    if (s.months && s.months.length) {
      out += '<div class="uc-months">' + s.months.map(function (m) {
        return '<div class="uc-month' + (m.good ? ' good' : '') + '"><b>' + m.month + '월</b><span>' + esc(m.tone) + ' · ' + esc(m.text) + '</span></div>';
      }).join('') + '</div>';
    }
    if (s.bullets && s.bullets.length) {
      out += '<ul>' + s.bullets.map(function (b) { return '<li>' + esc(b) + '</li>'; }).join('') + '</ul>';
    }
    return out + '</div>';
  }

  function reportLink(orderNo, key) {
    return location.origin + '/?reportOrder=' + encodeURIComponent(orderNo) + '&rk=' + encodeURIComponent(key) + '#report';
  }

  function renderReport(report, opt) {
    var box = $('ucReport');
    if (!box || !report) return;
    opt = opt || {};
    var toc = (report.sections || []).map(function (s) {
      return '<button type="button" data-jump="ucSec-' + esc(s.id) + '">' + esc(s.title) + '</button>';
    }).join('');
    box.innerHTML = ''
      + '<div class="head">'
      + '<h3>' + esc(report.productName || 'AI 사주 리포트') + '</h3>'
      + '<div class="meta">' + esc(report.name) + ' · ' + esc(report.birthText) + '<br>'
      + '접수번호 <b>' + esc(report.orderNo) + '</b> · 생성 ' + dateText(report.createdAt)
      + ' · 재열람 ' + dateText(report.expiresAt) + '까지(' + KEEP_DAYS + '일)</div>'
      + (opt.justPaid ? '<p class="uc-note" style="margin:10px 0 0;color:#ffe9b8">✅ 결제가 끝나고 리포트가 바로 생성됐어요. 이 화면은 마이페이지에서 ' + KEEP_DAYS + '일 동안 다시 볼 수 있습니다.</p>' : '')
      + '<div class="uc-toc">' + toc + '</div>'
      + '</div>'
      + pillarsHTML(report.pillars)
      + fiveBars(report.five)
      + (report.sections || []).map(sectionHTML).join('')
      + '<p class="uc-disc">' + esc(report.disclaimer) + '</p>'
      + '<div class="uc-actions" id="ucReportActions">'
      + '<button type="button" class="uc-btn" data-act="print">🖨️ PDF로 저장</button>'
      + '<button type="button" class="uc-btn" data-act="link">🔗 재열람 링크 복사</button>'
      + '<button type="button" class="uc-btn" data-act="mypage">내 리포트 보기</button>'
      + '</div>'
      + '<p class="uc-err" id="ucLinkMsg"></p>';
    box.querySelectorAll('[data-jump]').forEach(function (b) {
      b.addEventListener('click', function () {
        var el = $(b.getAttribute('data-jump'));
        if (el) { try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }
      });
    });
    box.querySelectorAll('[data-act]').forEach(function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-act');
        if (act === 'print') { try { window.print(); } catch (e) {} }
        if (act === 'link') {
          var link = reportLink(report.orderNo, state.reportKey || '');
          var msg = $('ucLinkMsg');
          var done = function (ok) {
            if (!msg) return;
            msg.style.color = ok ? '#9ce6b0' : '#ff9f8a';
            msg.textContent = ok ? '재열람 링크를 복사했어요. 본인만 쓰는 링크예요.' : '링크: ' + link;
          };
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(link).then(function () { done(true); }).catch(function () { done(false); });
          } else done(false);
        }
        if (act === 'mypage') goView('mypage');
      });
    });
  }

  /* ---------------- 마이페이지 ---------------- */
  function renderMypage() {
    var box = $('ucMypageList');
    if (!box) return;
    var local = mineList();
    box.innerHTML = '<div class="uc-skel">불러오는 중…</div>';
    jsonFetch('/api/reports?clientId=' + encodeURIComponent(clientId())).then(function (d) {
      var items = (d && d.items) || [];
      if (!items.length) items = local.map(function (x) { return Object.assign({ expired: Date.now() > Number(x.expiresAt) }, x); });
      if (!items.length) {
        box.innerHTML = '<div class="uc-skel">아직 받은 리포트가 없어요. <b>AI 사주 리포트</b>에서 무료 미리보기부터 확인해 보세요.</div>'
          + '<button type="button" class="uc-btn primary wide" data-go-report style="margin-top:10px">AI 사주 리포트 보기</button>';
        var go = box.querySelector('[data-go-report]');
        if (go) go.addEventListener('click', function () { goView('report'); });
        return;
      }
      box.innerHTML = '<div class="uc-mine">' + items.map(function (it) {
        var expired = it.expired || Date.now() > Number(it.expiresAt || 0);
        return '<div class="item' + (expired ? ' expired' : '') + '">'
          + '<div class="l"><b>' + esc((it.tier === 'full' ? '풀패키지' : it.tier === 'basic' ? '기본' : '입문') + ' 리포트') + '</b>'
          + '<span>' + esc(it.orderNo) + ' · ' + dateText(it.createdAt)
          + (expired ? ' · 재열람 기간 종료' : ' · ' + dateText(it.expiresAt) + '까지') + '</span></div>'
          + (expired ? '' : '<button type="button" class="uc-btn" data-open="' + esc(it.orderNo) + '" data-rk="' + esc(it.reportKey || '') + '">다시 보기</button>')
          + '</div>';
      }).join('') + '</div>'
        + '<p class="uc-note">리포트는 결제일로부터 ' + KEEP_DAYS + '일 동안 다시 볼 수 있어요. 생년월일시도 같은 ' + KEEP_DAYS + '일 동안 서버에 보관된 뒤 삭제되고, 기간이 지난 리포트는 다시 열리지 않습니다.</p>'
        + '<button type="button" class="uc-btn" data-go-report style="margin-top:12px">새 리포트 받기</button>';
      box.querySelectorAll('[data-open]').forEach(function (b) {
        b.addEventListener('click', function () { openReport(b.getAttribute('data-open'), b.getAttribute('data-rk')); });
      });
      var go = box.querySelector('[data-go-report]');
      if (go) go.addEventListener('click', function () { goView('report'); });
    }).catch(function () {
      box.innerHTML = '<div class="uc-skel">목록을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.</div>';
    });
  }

  function openReport(orderNo, key) {
    if (!orderNo) return;
    goView('report');
    var box = $('ucReport');
    if (box) box.innerHTML = '<div class="uc-skel">리포트를 불러오는 중…</div>';
    jsonFetch('/api/reports?orderNo=' + encodeURIComponent(orderNo) + '&rk=' + encodeURIComponent(key || ''))
      .then(function (d) {
        if (d && d.ok && d.report) {
          state.report = d.report;
          state.reportKey = key || '';
          renderReport(d.report, { justPaid: false });
          setTimeout(function () { if (box) { try { box.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} } }, 100);
        } else {
          if (box) box.innerHTML = '<div class="uc-skel">' + esc((d && d.error) || '리포트를 열지 못했어요.') + '</div>';
        }
      }).catch(function () {
        if (box) box.innerHTML = '<div class="uc-skel">리포트를 열지 못했어요. 잠시 뒤 다시 시도해 주세요.</div>';
      });
  }

  /* ---------------- 화면 이동 ---------------- */
  function goView(view) {
    if (typeof window.openFortune === 'function') { window.openFortune(view); return; }
    var panel = $('fortunePanel');
    if (panel) panel.classList.add('open');
  }

  /* ---------------- 초기 연결 ---------------- */
  function hydrateBirth() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(BIRTH_KEY) || 'null'); } catch (e) { saved = null; }
    if (!saved || !saved.solar) return;
    if ($('ucName') && !$('ucName').value) $('ucName').value = saved.name && saved.name !== '손님' ? saved.name : '';
    if ($('ucGender') && saved.gender) $('ucGender').value = saved.gender;
    if ($('ucCal') && saved.cal) $('ucCal').value = saved.cal;
    var s = saved.solar;
    if ($('ucDate') && !$('ucDate').value) $('ucDate').value = s.y + '-' + pad(s.m) + '-' + pad(s.d);
    if (saved.cal && saved.cal !== 'solar' && saved.lunar && $('ucDate')) {
      $('ucDate').value = saved.lunar.y + '-' + pad(saved.lunar.m) + '-' + pad(saved.lunar.d);
    }
    if (s.h != null && $('ucTime')) { $('ucTime').value = pad(s.h) + ':' + pad(s.mi || 0); }
    if (s.h == null && $('ucTimeUnknown')) $('ucTimeUnknown').checked = true;
    if (saved.question && $('ucQuestion')) $('ucQuestion').value = saved.question;
  }

  /* 사업자 정보 푸터 높이만큼 창 내용 아래를 비워 마지막 항목이 가리지 않게 한다 */
  function fitPanelPadding() {
    var f = document.getElementById('unseBizFooterPanel');
    var b = document.getElementById('fBody');
    if (!f || !b) return;
    b.style.paddingBottom = ((f.offsetHeight || 0) + 20) + 'px';
  }

  /* 무료로 본 결과 아래에 'AI 사주 리포트' 전환 카드 한 장 (화면마다 1개만) */
  var CTA_VIEWS = ['today', 'saju', 'calendar', 'tarot', 'compat'];
  function mountFreeCta() {
    CTA_VIEWS.forEach(function (view) {
      var box = document.querySelector('#fortunePanel .fview[data-view="' + view + '"]');
      if (!box || box.querySelector('.uc-cta')) return;
      var el = document.createElement('div');
      el.className = 'uc-cta';
      el.innerHTML = '<div class="t">여기까지는 무료예요</div>'
        + '<p>생년월일시를 넣으면 사주 원국과 6영역을 AI가 리포트로 정리해 드립니다. 결제 전에 총평은 무료로 볼 수 있어요.</p>'
        + '<button type="button" class="uc-btn primary" data-uc-go="report">AI 사주 리포트 보기 (무료 미리보기)</button>';
      box.appendChild(el);
    });
  }

  function init() {
    applyNavLabels();
    mountFreeCta();
    fitPanelPadding();
    setTimeout(fitPanelPadding, 1500);
    window.addEventListener('resize', fitPanelPadding);
    window.addEventListener('orientationchange', fitPanelPadding);
    window.addEventListener('resize', function () { applyNavLabels(); });
    bindIntroReportButton();
    renderHomeTiers();
    renderTiers();
    bindTiers();
    hydrateBirth();

    var form = $('ucForm');
    if (form) {
      form.addEventListener('submit', function (e) { e.preventDefault(); loadPreview(); });
    }
    var tUnknown = $('ucTimeUnknown');
    if (tUnknown) tUnknown.addEventListener('change', function () {
      if ($('ucTime')) $('ucTime').disabled = tUnknown.checked;
    });
    var pChk = $('ucPrivacyConsent');
    if (pChk) pChk.addEventListener('change', updatePreviewBtn);
    updatePreviewBtn();

    /* 홈 카드 이동 */
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-uc-go]');
      if (b) { goView(b.getAttribute('data-uc-go')); }
    });

    /* 상담(내려간 화면)으로 들어오는 길을 리포트로 돌린다 — 3D 골목 스팟 포함 */
    var origOpen = window.openFortune;
    if (typeof origOpen === 'function' && !origOpen.__ucWrapped) {
      var wrapped = function (view) {
        var v = view || 'hub';
        if (v === 'detail' || v === 'expert') v = 'report';
        var r = origOpen.apply(this, [v]);
        if (v === 'mypage') renderMypage();
        highlightNav(v);
        fitPanelPadding();
        setTimeout(fitPanelPadding, 400);
        return r;
      };
      wrapped.__ucWrapped = true;
      window.openFortune = wrapped;
    }
    /* 마이페이지 탭을 누르면 목록 새로고침 */
    var nav = $('fNav');
    if (nav) nav.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-view]');
      if (b && b.getAttribute('data-view') === 'mypage') setTimeout(renderMypage, 60);
    });

    /* 결제 후 돌아온 주소: ?reportOrder=RP…&rk=… */
    var q = new URLSearchParams(location.search);
    var ro = q.get('reportOrder');
    if (ro) {
      var rk = q.get('rk') || '';
      goView('report');
      setTimeout(function () { openReport(ro, rk); }, 400);
    } else if (q.get('paid') === 'fail') {
      setTimeout(function () {
        goView('report');
        payError('결제가 완료되지 않았어요. 다시 시도해 주세요.');
      }, 500);
    }

    /* 리포트 화면에 마이페이지 안내 */
    var teaser = $('ucMineTeaser');
    if (teaser) teaser.addEventListener('click', function () { goView('mypage'); });
  }

  /* 좁은 화면(≤560px)에서는 탭 이름을 줄여 5개가 한 줄에 들어오게 한다 */
  var NAV_SHORT = {
    hub: '홈', report: 'AI 리포트', calendar: '만세력', compat: '궁합', mypage: '내 리포트'
  };
  function applyNavLabels() {
    var nav = $('fNav');
    if (!nav) return;
    var narrow = window.innerWidth <= 560;
    nav.querySelectorAll('button[data-view]').forEach(function (b) {
      var v = b.getAttribute('data-view');
      var full = b.getAttribute('data-full-label');
      if (!full) { full = b.textContent.trim(); b.setAttribute('data-full-label', full); }
      var label = (!narrow && NAV_SHORT[v]) ? full : (NAV_SHORT[v] || full);
      if (b.textContent.trim() !== label) b.textContent = label;
    });
  }

  /* 입장 전 화면의 'AI 사주 리포트 보기' — 3D 골목에 들어가지 않고 바로 리포트 화면으로 */
  function bindIntroReportButton() {
    var btn = $('introReportBtn');
    if (!btn || btn.__bound) return;
    btn.__bound = true;
    btn.addEventListener('click', function () {
      var loading = $('loading');
      if (loading && !loading.classList.contains('gone')) loading.classList.add('gone');
      goView('report');
    });
  }

  function highlightNav(view) {
    var nav = $('fNav');
    if (!nav) return;
    var hit = nav.querySelector('button[data-view="' + view + '"]');
    if (!hit) return;
    nav.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === hit); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  /* 테스트·다른 화면에서 읽을 수 있게 (개인정보는 담지 않는다) */
  window.__unseReport = {
    state: state,
    readForm: readForm,
    loadPreview: loadPreview,
    renderReport: renderReport,
    openReport: openReport,
    renderMypage: renderMypage,
    goView: goView
  };
})();
