// 운세마을 클라이언트 — 3D 이동/조이스틱, 실시간 이웃, 채팅 말풍선, 운세 메뉴, 결제 UI
import * as THREE from 'three';
import './style.css';
import { buildVillage, makeAvatar, makeCat, makeDog, makeSeagull, animateAvatar, showBubble, setAvatarName } from './world.js';
import { VillageNetwork } from './network.js';
import { purchase, readPaymentReturn, PRODUCTS } from './payments.js';

const $ = (s) => document.querySelector(s);
const COLORS = ['#7fb069', '#ff8a5c', '#5b8ad9', '#e06ba8', '#ffb84d', '#8a6fd9'];
const NAMES = ['느린 퇴근길', '따뜻한 유자차', '달빛 산책', '바닷가 이웃', '골목 고양이'];

const state = {
  name: localStorage.getItem('um-name') || NAMES[Math.floor(Math.random() * NAMES.length)],
  color: localStorage.getItem('um-color') || COLORS[0],
  room: Number(localStorage.getItem('um-room') || 1),
  buyerId: localStorage.getItem('um-buyer') || (() => {
    const id = `guest-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem('um-buyer', id);
    return id;
  })(),
  entered: false,
  yaw: 0, // 카메라 방향
  camDist: 9,
  keys: new Set(),
  joy: { x: 0, y: 0, active: false },
  action: 'idle',
  sound: false,
};

// ── Three.js 기본 ────────────────────────────────────────────
const canvas = $('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 320);
const { sea } = buildVillage(scene);

const me = makeAvatar(state.color, state.name);
me.position.set(0, 0, 16);
scene.add(me);

const cat = makeCat(); cat.position.set(-6, 0, 6); scene.add(cat);
const dog = makeDog(); dog.position.set(6, 0, 10); scene.add(dog);
const gulls = [0, 1, 2].map((i) => {
  const g = makeSeagull();
  g.userData.phase = i * 2.1;
  scene.add(g);
  return g;
});

const peerAvatars = new Map(); // id -> {group, target:Vector3, ry, moving}
function ensurePeer(peer) {
  if (peerAvatars.has(peer.id)) return peerAvatars.get(peer.id);
  const group = makeAvatar(peer.color || '#5b8ad9', peer.name);
  group.position.set(peer.x ?? 0, 0, peer.z ?? 10);
  scene.add(group);
  const rec = { group, target: group.position.clone(), ry: peer.ry || 0, moving: false, lastMoveAt: 0 };
  peerAvatars.set(peer.id, rec);
  return rec;
}
function removePeer(id) {
  const rec = peerAvatars.get(id);
  if (rec) { scene.remove(rec.group); peerAvatars.delete(id); }
}

// ── 네트워크 ─────────────────────────────────────────────────
const net = new VillageNetwork();

function toast(text, ms = 3600) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}

function updatePresence() {
  $('#presence').textContent = net.connected
    ? `👥 ${state.room}번 골목 · ${net.count}명`
    : '연결 중…';
}

net.addEventListener('status', updatePresence);
net.addEventListener('welcome', (e) => {
  for (const id of [...peerAvatars.keys()]) removePeer(id);
  for (const p of e.detail.peers) if (p.id !== e.detail.you.id) ensurePeer(p);
  updatePresence();
  renderBoard();
});
net.addEventListener('join', (e) => { ensurePeer(e.detail.peer); updatePresence(); toast(`👋 ${e.detail.peer.name} 님이 들어왔어요`); });
net.addEventListener('leave', (e) => { removePeer(e.detail.id); updatePresence(); });
net.addEventListener('move', (e) => {
  const rec = peerAvatars.get(e.detail.id);
  if (!rec) return;
  rec.target.set(e.detail.x, 0, e.detail.z);
  rec.ry = e.detail.ry;
  rec.moving = e.detail.action === 'walk';
  rec.lastMoveAt = performance.now();
});
net.addEventListener('action', (e) => {
  const rec = peerAvatars.get(e.detail.id);
  if (!rec) return;
  rec.group.userData.action = e.detail.action;
  rec.group.userData.actionUntil = performance.now() + 2600;
  if (e.detail.emoji) showBubble(rec.group, e.detail.emoji, 2200);
});
net.addEventListener('chat', (e) => {
  const { id, name, text } = e.detail;
  if (net.you && id === net.you.id) showBubble(me, text);
  else {
    const rec = peerAvatars.get(id);
    if (rec) showBubble(rec.group, text);
    else toast(`💬 ${name}: ${text}`);
  }
});
net.addEventListener('memo', () => { renderBoard(); toast('📌 새 메모가 게시판에 붙었어요'); });
net.addEventListener('guestbook', () => renderBoard());
net.addEventListener('gift', (e) => {
  const d = e.detail;
  const what = d.productId === 'gift' ? '마음전달 기프트' : '전문상담·운세 이용권';
  toast(`💝 ${d.fromName} 님이 ${d.targetName ? `${d.targetName} 님에게 ` : ''}${what}를 보냈어요${d.mock ? ' (테스트)' : ''}${d.message ? ` — “${d.message}”` : ''}`, 5200);
});

// ── 입장 ─────────────────────────────────────────────────────
const nameInput = $('#nameInput');
nameInput.value = state.name;
const colorRow = $('#colorRow');
for (const c of COLORS) {
  const b = document.createElement('button');
  b.style.background = c;
  b.className = c === state.color ? 'selected' : '';
  b.setAttribute('aria-label', `아바타 색 ${c}`);
  b.onclick = () => {
    state.color = c;
    colorRow.querySelectorAll('button').forEach((x) => x.classList.toggle('selected', x === b));
  };
  colorRow.appendChild(b);
}

const roomSelect = $('#roomSelect');
for (let i = 1; i <= 10; i++) {
  const o = document.createElement('option');
  o.value = i;
  o.textContent = `${i}번 골목`;
  roomSelect.appendChild(o);
}
roomSelect.value = String(state.room);
roomSelect.onchange = () => {
  state.room = Number(roomSelect.value);
  localStorage.setItem('um-room', String(state.room));
  if (state.entered) { net.switchRoom(state.room); toast(`${state.room}번 골목으로 이동했어요`); }
};

$('#enterBtn').onclick = () => {
  state.name = nameInput.value.trim().slice(0, 20) || state.name;
  localStorage.setItem('um-name', state.name);
  localStorage.setItem('um-color', state.color);
  setAvatarName(me, state.name);
  me.userData.body.material.color.set(state.color);
  $('#entry').hidden = true;
  state.entered = true;
  net.connect(state.room, state.name, state.color);
  toast('🌙 운세마을에 오신 걸 환영해요');
};

// 결제창 복귀 알림
const payResult = readPaymentReturn();
if (payResult === 'ok') setTimeout(() => toast('💝 결제가 완료돼 이용권/기프트가 지급됐어요', 5200), 600);
if (payResult === 'fail') setTimeout(() => toast('결제가 완료되지 않았어요. 다시 시도해 주세요'), 600);

// ── 이동/카메라 입력 ─────────────────────────────────────────
addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) return;
  state.keys.add(e.key.toLowerCase());
});
addEventListener('keyup', (e) => state.keys.delete(e.key.toLowerCase()));

let dragging = false;
let lastPointer = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' && e.clientX < innerWidth * 0.45) return; // 왼쪽은 조이스틱
  dragging = true;
  lastPointer = { x: e.clientX, y: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging || !lastPointer) return;
  state.yaw -= (e.clientX - lastPointer.x) * 0.005;
  state.camDist = THREE.MathUtils.clamp(state.camDist + (e.clientY - lastPointer.y) * 0.03, 4, 18);
  lastPointer = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener('pointerup', () => { dragging = false; lastPointer = null; });
canvas.addEventListener('wheel', (e) => {
  state.camDist = THREE.MathUtils.clamp(state.camDist + Math.sign(e.deltaY) * 0.9, 4, 18);
}, { passive: true });
$('#zoomIn').onclick = () => { state.camDist = Math.max(4, state.camDist - 1.4); };
$('#zoomOut').onclick = () => { state.camDist = Math.min(18, state.camDist + 1.4); };

// 조이스틱
const joyEl = $('#joystick');
const knob = $('#joystickKnob');
function joyMove(e) {
  const r = joyEl.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  let dx = (e.clientX - cx) / (r.width / 2);
  let dy = (e.clientY - cy) / (r.height / 2);
  const len = Math.hypot(dx, dy);
  if (len > 1) { dx /= len; dy /= len; }
  state.joy.x = Math.abs(dx) < 0.12 ? 0 : dx;
  state.joy.y = Math.abs(dy) < 0.12 ? 0 : dy;
  knob.style.transform = `translate(calc(-50% + ${dx * 32}px), calc(-50% + ${dy * 32}px))`;
}
joyEl.addEventListener('pointerdown', (e) => { state.joy.active = true; joyEl.setPointerCapture(e.pointerId); joyMove(e); });
joyEl.addEventListener('pointermove', (e) => { if (state.joy.active) joyMove(e); });
const joyEnd = () => { state.joy = { x: 0, y: 0, active: false }; knob.style.transform = 'translate(-50%,-50%)'; };
joyEl.addEventListener('pointerup', joyEnd);
joyEl.addEventListener('pointercancel', joyEnd);

// 행동 버튼
const ACTION_EMOJI = { greet: '🙇', sit: '🪑', coffee: '☕', heart: '💛', dance: '💃' };
document.querySelectorAll('#actionbar [data-action]').forEach((btn) => {
  btn.onclick = () => doAction(btn.dataset.action);
});
function doAction(action) {
  state.action = action;
  me.userData.action = action;
  me.userData.actionUntil = performance.now() + (action === 'sit' ? 8000 : 2600);
  showBubble(me, ACTION_EMOJI[action] || '', 2200);
  net.sendAction(action, ACTION_EMOJI[action] || '');
}
$('#memoBtn').onclick = () => openPanel('board');

// 채팅
$('#chatbar').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#chatInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  if (!net.sendChat(text)) showBubble(me, text); // 오프라인이면 내 말풍선만
});

// 소리 (파도/바람 합성음, 파일 없음)
let audio = null;
$('#soundBtn').onclick = () => {
  state.sound = !state.sound;
  $('#soundBtn').textContent = state.sound ? '🔊' : '🔇';
  if (state.sound && !audio) {
    const ctx = new AudioContext();
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) { last = last * 0.98 + (Math.random() * 2 - 1) * 0.02; data[i] = last * 3; }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    const gain = ctx.createGain();
    gain.gain.value = 0.16;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.09;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.07;
    lfo.connect(lfoGain).connect(gain.gain);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
    lfo.start();
    audio = { ctx, gain };
  }
  if (audio) audio.gain.gain.value = state.sound ? 0.16 : 0;
};

// ── 운세/결제 패널 ───────────────────────────────────────────
const panel = $('#panel');
const panelBody = $('#panelBody');
let currentTab = 'today';

function openPanel(tab = 'today') {
  panel.hidden = false;
  selectTab(tab);
}
$('#fortuneBtn').onclick = () => openPanel('today');
$('#panelClose').onclick = () => { panel.hidden = true; };
document.querySelectorAll('#panelTabs button').forEach((b) => { b.onclick = () => selectTab(b.dataset.tab); });

function selectTab(tab) {
  currentTab = tab;
  document.querySelectorAll('#panelTabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  const titles = { today: '오늘의 운세', saju: '사주', tarot: '타로', palm: '손금', match: '궁합', gift: '💝 마음 전하기', expert: '전문상담', board: '메모·방명록' };
  $('#panelTitle').textContent = titles[tab] || '운세마을';
  ({ today: renderToday, saju: renderSaju, tarot: renderTarot, palm: renderPalm, match: renderMatch, gift: renderGift, expert: renderExpert, board: renderBoardTab }[tab] || renderToday)();
}

const FORTUNES = [
  '오늘은 골목 끝 등불처럼, 작은 친절이 크게 돌아오는 날이에요.',
  '서두르지 않아도 돼요. 파도처럼 밀려왔다가 좋은 소식이 닿아요.',
  '오래 미뤄둔 연락 하나가 행운의 문을 열어요.',
  '돈보다 사람 운이 좋은 날. 이웃과 나눈 커피 한 잔이 복이 돼요.',
  '새로운 일을 시작하기 좋은 기운이에요. 작게라도 첫걸음을 떼어보세요.',
  '몸이 보내는 신호를 들어주세요. 쉬는 것도 운을 모으는 일이에요.',
  '뜻밖의 제안이 들어올 수 있어요. 조건을 차분히 살펴보세요.',
];
function dailySeed(str) {
  let h = 0;
  for (const ch of str) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h;
}
function renderToday() {
  const today = new Date().toISOString().slice(0, 10);
  const seed = dailySeed(today + state.name);
  const score = 55 + (seed % 45);
  panelBody.innerHTML = `
    <div class="card">
      <h3>${state.name} 님의 오늘</h3>
      <p>${FORTUNES[seed % FORTUNES.length]}</p>
      <p style="margin-top:10px">행운 지수 <strong>${score}점</strong> · 행운의 색 <strong>${['노랑', '초록', '하늘', '분홍', '보라'][seed % 5]}</strong></p>
      <p class="muted">재미로 보는 운세예요. 중요한 결정은 전문가 상담을 권해요.</p>
    </div>
    <button class="ghost" id="goGift">💝 이웃에게 마음 전하기 (1,900원)</button>`;
  $('#goGift').onclick = () => selectTab('gift');
}

const STEMS = '갑을병정무기경신임계';
const BRANCHES = '자축인묘진사오미신유술해';
function renderSaju() {
  panelBody.innerHTML = `
    <p>생년월일시를 넣으면 사주팔자(연·월·일·시주)를 간단히 풀어드려요. 양력 기준 간이 계산이에요.</p>
    <div class="row">
      <input type="date" id="birthDate" />
      <input type="time" id="birthTime" value="12:00" />
    </div>
    <button class="buy" id="sajuBtn">사주 보기</button>
    <div id="sajuResult"></div>`;
  $('#sajuBtn').onclick = () => {
    const v = $('#birthDate').value;
    if (!v) { toast('생년월일을 넣어주세요'); return; }
    const d = new Date(`${v}T${$('#birthTime').value || '12:00'}`);
    const yearStem = STEMS[(d.getFullYear() - 4) % 10];
    const yearBranch = BRANCHES[(d.getFullYear() - 4) % 12];
    const dayCount = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
    const dayStem = STEMS[((dayCount + 9) % 10 + 10) % 10];
    const dayBranch = BRANCHES[((dayCount + 1) % 12 + 12) % 12];
    const hourBranch = BRANCHES[Math.floor(((d.getHours() + 1) % 24) / 2)];
    const elements = { 갑: '목', 을: '목', 병: '화', 정: '화', 무: '토', 기: '토', 경: '금', 신: '금', 임: '수', 계: '수' };
    $('#sajuResult').innerHTML = `
      <div class="card">
        <h3>연주 ${yearStem}${yearBranch} · 일주 ${dayStem}${dayBranch} · 시지 ${hourBranch}</h3>
        <p>일간은 <strong>${dayStem}(${elements[dayStem]})</strong> 이에요. ${elements[dayStem]}의 기운이 중심이라
        ${{ 목: '성장하고 뻗어나가는', 화: '밝고 표현하는', 토: '중심을 잡고 품는', 금: '맺고 끊는 결단력의', 수: '흐르고 적응하는' }[elements[dayStem]]} 성향이 강하게 나타나요.</p>
        <p class="muted">절기·대운까지 보는 정밀 풀이는 전문상담 이용권으로 이어서 볼 수 있어요.</p>
      </div>`;
  };
}

const TAROT = [
  ['⭐ 별', '희망과 회복의 카드예요. 방향이 다시 보이기 시작해요.'],
  ['🌙 달', '불안한 만큼 직감이 예민한 시기예요. 확인하고 움직이세요.'],
  ['☀️ 태양', '밝은 성과와 인정을 뜻해요. 자신 있게 드러내세요.'],
  ['🎡 운명의 수레바퀴', '흐름이 바뀌는 전환점이에요. 기회를 놓치지 마세요.'],
  ['💛 연인', '관계와 선택의 카드예요. 마음이 가는 쪽이 답에 가까워요.'],
  ['🏰 탑', '기존 틀이 흔들릴 수 있어요. 무너진 자리에서 새로 세우세요.'],
  ['🌱 마법사', '준비된 재능을 쓸 때예요. 시작이 곧 실력이에요.'],
  ['⚖️ 정의', '균형과 공정한 결과를 뜻해요. 기록을 남겨두세요.'],
];
function renderTarot() {
  const picks = [...TAROT].sort(() => Math.random() - 0.5).slice(0, 3);
  const labels = ['과거', '현재', '미래'];
  panelBody.innerHTML = `
    <p>마음속 질문을 떠올리고 카드를 한 장씩 눌러 뒤집어보세요.</p>
    <div class="tarot-row">${picks.map((_, i) => `<div class="tarot-card" data-i="${i}">🌙<br />${labels[i]}</div>`).join('')}</div>
    <div id="tarotResult"></div>
    <button class="ghost" id="tarotAgain">다시 섞기</button>`;
  panelBody.querySelectorAll('.tarot-card').forEach((card) => {
    card.onclick = () => {
      const i = Number(card.dataset.i);
      card.classList.add('flipped');
      card.innerHTML = picks[i][0];
      $('#tarotResult').innerHTML += `<div class="card"><h3>${labels[i]} — ${picks[i][0]}</h3><p>${picks[i][1]}</p></div>`;
      card.onclick = null;
    };
  });
  $('#tarotAgain').onclick = renderTarot;
}

function renderPalm() {
  panelBody.innerHTML = `
    <p>손바닥을 펴고 아래 선들을 하나씩 확인해보세요. 모르는 분도 쉽게 볼 수 있게 표시했어요.</p>
    <div class="card">
      <h3>🟢 생명선</h3><p>엄지와 검지 사이에서 손목 쪽으로 휘는 선. 길고 또렷하면 체력과 회복력이 좋은 편이에요.</p>
      <h3>🔵 두뇌선</h3><p>생명선 위에서 손바닥 가운데를 가로지르는 선. 길면 생각이 깊고, 아래로 기울면 상상력이 풍부해요.</p>
      <h3>🩷 감정선</h3><p>새끼손가락 아래에서 검지 쪽으로 가는 선. 길고 곧으면 감정 표현이 솔직한 편이에요.</p>
      <h3>🟣 운명선</h3><p>손목에서 중지 방향으로 올라가는 세로선. 또렷하면 목표 의식이 강해요. 없어도 걱정 마세요, 만들어가는 운이에요.</p>
    </div>
    <p class="muted">사진을 올리면 안내선을 겹쳐 볼 수 있는 기능은 전문가 상담에서 이어서 제공해요.</p>`;
}

function renderMatch() {
  panelBody.innerHTML = `
    <p>두 분의 생년월일을 넣으면 궁합 점수를 간단히 계산해요.</p>
    <div class="row"><input type="date" id="matchA" /><input type="date" id="matchB" /></div>
    <button class="buy" id="matchBtn">궁합 보기</button>
    <div id="matchResult"></div>`;
  $('#matchBtn').onclick = () => {
    const a = $('#matchA').value;
    const b = $('#matchB').value;
    if (!a || !b) { toast('두 분 생년월일을 모두 넣어주세요'); return; }
    const score = 50 + (dailySeed(a + b) % 50);
    $('#matchResult').innerHTML = `
      <div class="card"><h3>궁합 ${score}점</h3>
      <p>${score >= 85 ? '서로의 기운이 잘 보완되는 조합이에요.' : score >= 70 ? '맞춰가며 깊어지는 조합이에요.' : '다른 만큼 배울 점이 많은 조합이에요. 대화가 열쇠예요.'}</p>
      <p class="muted">성격·취향·거리까지 보는 상세 매칭은 전문상담에서 이어져요.</p></div>`;
  };
}

function buyButton(product, extra = {}) {
  return `<button class="buy" data-buy="${product.id}">${product.name} · ${product.amount.toLocaleString()}원 결제하기</button>`;
}
function wireBuyButtons(getExtra) {
  panelBody.querySelectorAll('[data-buy]').forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      const extra = getExtra ? getExtra() : {};
      const result = await purchase({
        productId: btn.dataset.buy,
        buyerId: state.buyerId,
        buyerName: state.name,
        room: state.room,
        ...extra,
        onStatus: (t) => toast(t, 4200),
      }).catch((e) => ({ ok: false, error: e.message }));
      btn.disabled = false;
      if (result.ok) {
        toast(result.mock ? '💝 테스트 결제가 완료됐어요 (실제 청구 없음)' : '💝 결제가 완료됐어요', 5200);
        panel.hidden = true;
      } else {
        toast(`결제 실패: ${result.error || '알 수 없는 오류'}`);
      }
    };
  });
}

function renderGift() {
  const p = PRODUCTS[0];
  panelBody.innerHTML = `
    <div class="card">
      <h3>💝 ${p.name}</h3>
      <p>${p.note}. 같은 골목 이웃들에게 실시간으로 마음이 전해져요.</p>
      <p class="price">${p.amount.toLocaleString()}원</p>
      <input id="giftTarget" maxlength="40" placeholder="받는 이웃 이름표 (선택)" />
      <input id="giftMessage" maxlength="120" placeholder="전할 한마디 (선택)" />
      ${buyButton(p)}
      <p class="muted">비환전성 아이템이라 현금으로 바꿀 수 없어요. 결제 키가 없을 때는 테스트(Mock) 결제로 동작해요.</p>
    </div>`;
  wireBuyButtons(() => ({ targetName: $('#giftTarget').value.trim(), message: $('#giftMessage').value.trim() }));
}

function renderExpert() {
  const p = PRODUCTS[1];
  panelBody.innerHTML = `
    <div class="card">
      <h3>🔮 ${p.name}</h3>
      <p>${p.note}. 사주·타로·궁합 상세 풀이와 고민대화에 사용해요.</p>
      <p class="price">${p.amount.toLocaleString()}원</p>
      ${buyButton(p)}
      <p class="muted">운세 상담은 의료·치료 행위가 아니며, 건강 문제는 의료기관 상담을 권해요.
      전문가 실시간 상담은 검증·승인된 전문가가 등록된 뒤 열립니다.</p>
    </div>`;
  wireBuyButtons();
}

function renderBoardTab() {
  panelBody.innerHTML = `
    <h3>📌 전봇대 메모</h3>
    <div class="row"><input id="memoInput" maxlength="200" placeholder="게시판에 붙일 메모" /><button class="buy" id="memoSend" style="width:auto;margin:6px 0">붙이기</button></div>
    <ul id="memoList"></ul>
    <h3 style="margin-top:18px">📖 방명록</h3>
    <div class="row"><input id="guestInput" maxlength="200" placeholder="방명록 한 줄" /><button class="buy" id="guestSend" style="width:auto;margin:6px 0">남기기</button></div>
    <ul id="guestList"></ul>
    <p class="muted">메모와 방명록은 서버에 저장돼 다시 접속해도 남아요.</p>`;
  $('#memoSend').onclick = () => {
    const v = $('#memoInput').value.trim();
    if (v && net.sendMemo(v)) $('#memoInput').value = '';
    else if (v) toast('연결된 뒤에 붙일 수 있어요');
  };
  $('#guestSend').onclick = () => {
    const v = $('#guestInput').value.trim();
    if (v && net.sendGuestbook(v)) $('#guestInput').value = '';
    else if (v) toast('연결된 뒤에 남길 수 있어요');
  };
  renderBoard();
}
function renderBoard() {
  const memoList = $('#memoList');
  const guestList = $('#guestList');
  if (memoList) {
    memoList.innerHTML = [...net.memos].reverse().slice(0, 30)
      .map((m) => `<li><strong>${escapeHtml(m.name)}</strong> · ${escapeHtml(m.text)}</li>`).join('') || '<li class="muted">아직 메모가 없어요</li>';
  }
  if (guestList) {
    guestList.innerHTML = [...net.guestbook].reverse().slice(0, 30)
      .map((m) => `<li><strong>${escapeHtml(m.name)}</strong> · ${escapeHtml(m.text)}</li>`).join('') || '<li class="muted">첫 방명록을 남겨보세요</li>';
  }
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ── 메인 루프 ────────────────────────────────────────────────
function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
let lastSent = 0;
let lastSentPos = new THREE.Vector3(999, 0, 999);

function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  // 이동 입력 (카메라 방향 기준)
  let ix = 0;
  let iz = 0;
  if (state.keys.has('w') || state.keys.has('arrowup')) iz -= 1;
  if (state.keys.has('s') || state.keys.has('arrowdown')) iz += 1;
  if (state.keys.has('a') || state.keys.has('arrowleft')) ix -= 1;
  if (state.keys.has('d') || state.keys.has('arrowright')) ix += 1;
  ix += state.joy.x;
  iz += state.joy.y;
  const len = Math.hypot(ix, iz);
  const moving = state.entered && len > 0.12;
  if (moving) {
    const nx = ix / Math.max(1, len);
    const nz = iz / Math.max(1, len);
    const sin = Math.sin(state.yaw);
    const cos = Math.cos(state.yaw);
    const wx = nx * cos + nz * sin;
    const wz = -nx * sin + nz * cos;
    const speed = 5.2;
    me.position.x = THREE.MathUtils.clamp(me.position.x + wx * speed * dt, -44, 30);
    me.position.z = THREE.MathUtils.clamp(me.position.z + wz * speed * dt, -36, 36);
    const targetRy = Math.atan2(wx, wz);
    let diff = targetRy - me.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    me.rotation.y += diff * Math.min(1, dt * 12);
    if (me.userData.action === 'sit') me.userData.actionUntil = 0; // 걸으면 일어나기
  }
  animateAvatar(me, t, moving);

  // 위치 동기화 (10Hz, 변화 있을 때만)
  const now = performance.now();
  if (state.entered && now - lastSent > 100 && me.position.distanceTo(lastSentPos) > 0.05) {
    net.sendMove(+me.position.x.toFixed(2), +me.position.z.toFixed(2), +me.rotation.y.toFixed(3), moving ? 'walk' : 'idle');
    lastSent = now;
    lastSentPos.copy(me.position);
  }

  // 이웃 아바타 보간
  for (const rec of peerAvatars.values()) {
    const before = rec.group.position.clone();
    rec.group.position.lerp(rec.target, Math.min(1, dt * 10));
    let diff = rec.ry - rec.group.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    rec.group.rotation.y += diff * Math.min(1, dt * 10);
    const isMoving = rec.group.position.distanceTo(before) > 0.004;
    animateAvatar(rec.group, t, isMoving);
  }

  // 동물 산책
  cat.position.set(-6 + Math.sin(t * 0.22) * 5, 0, 6 + Math.cos(t * 0.17) * 4);
  cat.rotation.y = Math.atan2(Math.cos(t * 0.22), -Math.sin(t * 0.17)) + Math.PI / 2;
  cat.userData.tail.rotation.z = Math.sin(t * 3) * 0.4;
  dog.position.set(6 + Math.sin(t * 0.16 + 2) * 6, 0, 12 + Math.cos(t * 0.13 + 2) * 5);
  dog.rotation.y = Math.atan2(Math.cos(t * 0.16 + 2), -Math.sin(t * 0.13 + 2)) + Math.PI / 2;
  dog.userData.tail.rotation.z = Math.sin(t * 7) * 0.55;

  // 갈매기
  for (const g of gulls) {
    const p = g.userData.phase;
    g.position.set(-34 + Math.sin(t * 0.24 + p) * 10, 6.5 + Math.sin(t * 0.9 + p) * 0.8, Math.cos(t * 0.19 + p) * 18);
    g.rotation.y = Math.atan2(Math.cos(t * 0.24 + p), -Math.sin(t * 0.19 + p)) + Math.PI / 2;
    const flap = Math.sin(t * 7 + p) * 0.55;
    g.userData.wingL.rotation.z = flap;
    g.userData.wingR.rotation.z = -flap;
  }

  // 바다 물결
  sea.position.y = 0.12 + Math.sin(t * 0.8) * 0.05;

  // 카메라 (아바타 뒤에서 따라오기)
  const camX = me.position.x + Math.sin(state.yaw) * state.camDist;
  const camZ = me.position.z + Math.cos(state.yaw) * state.camDist;
  camera.position.lerp(new THREE.Vector3(camX, state.camDist * 0.62 + 1.6, camZ), Math.min(1, dt * 6));
  camera.lookAt(me.position.x, 1.5, me.position.z);

  renderer.render(scene, camera);
}
tick();
