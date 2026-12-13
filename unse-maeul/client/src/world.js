// 운세마을 3D 월드 — Three.js 로 그린 동네 골목/해변/시장, 아바타·동물
import * as THREE from 'three';

const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...opts });

function box(w, h, d, color, x = 0, y = 0, z = 0, opts) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, opts));
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
function cyl(rt, rb, h, color, x = 0, y = 0, z = 0, seg = 14) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat(color));
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
function sphere(r, color, x = 0, y = 0, z = 0, opts) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 16), mat(color, opts));
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

export function makeTextSprite(text, { size = 44, bg = 'rgba(20,24,48,0.72)', fg = '#fff8ec' } = {}) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.font = `700 ${size}px sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 36;
  canvas.width = Math.max(64, w);
  canvas.height = size + 30;
  const c = canvas.getContext('2d');
  c.fillStyle = bg;
  c.beginPath();
  c.roundRect(0, 0, canvas.width, canvas.height, 22);
  c.fill();
  c.font = `700 ${size}px sans-serif`;
  c.fillStyle = fg;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  const scale = 0.011;
  sprite.scale.set(canvas.width * scale, canvas.height * scale, 1);
  return sprite;
}

function house(x, z, ry, wall, roof) {
  const g = new THREE.Group();
  g.add(box(4.4, 2.6, 3.6, wall, 0, 1.3, 0));
  const roofMesh = new THREE.Mesh(new THREE.ConeGeometry(3.6, 1.5, 4), mat(roof));
  roofMesh.position.y = 3.35;
  roofMesh.rotation.y = Math.PI / 4;
  roofMesh.scale.set(1.15, 1, 0.95);
  roofMesh.castShadow = true;
  g.add(roofMesh);
  g.add(box(0.9, 1.6, 0.08, 0x6b4a2f, 0, 0.8, 1.84)); // 문
  const winMat = { emissive: 0xffc46b, emissiveIntensity: 0.9 };
  g.add(box(0.9, 0.9, 0.06, 0xffe2ae, -1.3, 1.5, 1.84, winMat));
  g.add(box(0.9, 0.9, 0.06, 0xffe2ae, 1.3, 1.5, 1.84, winMat));
  g.position.set(x, 0, z);
  g.rotation.y = ry;
  return g;
}

function tree(x, z, s = 1) {
  const g = new THREE.Group();
  g.add(cyl(0.14, 0.2, 1.6, 0x6b4a2f, 0, 0.8, 0));
  g.add(sphere(1.05, 0x3f6b4f, 0, 2.2, 0));
  g.add(sphere(0.75, 0x4c7d5c, 0.6, 1.8, 0.3));
  g.position.set(x, 0, z);
  g.scale.setScalar(s);
  return g;
}

function lantern(x, y, z, color = 0xffb84d) {
  const g = new THREE.Group();
  g.add(sphere(0.17, color, 0, 0, 0, { emissive: color, emissiveIntensity: 1.4 }));
  const light = new THREE.PointLight(color, 5, 7, 1.8);
  g.add(light);
  g.position.set(x, y, z);
  return g;
}

export function buildVillage(scene) {
  // 하늘/조명: 해질녘
  scene.background = new THREE.Color(0x2a3560);
  scene.fog = new THREE.Fog(0x2a3560, 42, 110);
  scene.add(new THREE.HemisphereLight(0xbfd0ff, 0x4a3a2c, 0.85));
  const sun = new THREE.DirectionalLight(0xffb27a, 1.6);
  sun.position.set(-24, 26, -14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -45; sun.shadow.camera.right = 45;
  sun.shadow.camera.top = 45; sun.shadow.camera.bottom = -45;
  scene.add(sun);

  // 별
  const starGeo = new THREE.BufferGeometry();
  const starPos = [];
  for (let i = 0; i < 700; i++) {
    const a = Math.random() * Math.PI * 2;
    const e = Math.random() * Math.PI * 0.45 + 0.12;
    starPos.push(Math.cos(a) * Math.cos(e) * 130, Math.sin(e) * 130, Math.sin(a) * Math.cos(e) * 130);
  }
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
  scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.55, transparent: true, opacity: 0.85 })));
  const moon = sphere(3.2, 0xfff3d6, -52, 42, -78, { emissive: 0xffe9b8, emissiveIntensity: 1.2 });
  scene.add(moon);

  // 땅/골목길/광장
  const ground = new THREE.Mesh(new THREE.CircleGeometry(58, 48), mat(0x51684f));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const road = box(7, 0.06, 74, 0x8a7f72, 0, 0.03, 2);
  road.castShadow = false;
  scene.add(road);
  const plaza = new THREE.Mesh(new THREE.CircleGeometry(9, 36), mat(0xa08b74));
  plaza.rotation.x = -Math.PI / 2;
  plaza.position.set(0, 0.05, -8);
  plaza.receiveShadow = true;
  scene.add(plaza);

  // 해변 + 바다 (서쪽)
  const sand = box(22, 0.08, 76, 0xe6d3a3, -34, 0.04, 0);
  sand.castShadow = false;
  scene.add(sand);
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(44, 90),
    new THREE.MeshStandardMaterial({ color: 0x2e6f9e, roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.92 }),
  );
  sea.rotation.x = -Math.PI / 2;
  sea.position.set(-66, 0.12, 0);
  scene.add(sea);
  // 방파제 + 등대
  scene.add(box(16, 0.7, 2.2, 0x9aa0a8, -48, 0.35, -18));
  const lighthouse = new THREE.Group();
  lighthouse.add(cyl(0.9, 1.2, 5.4, 0xf4f1ea, 0, 2.7, 0));
  lighthouse.add(cyl(0.95, 1.05, 1.1, 0xd94f4f, 0, 3.6, 0));
  lighthouse.add(sphere(0.55, 0xffe9a8, 0, 5.8, 0, { emissive: 0xffd97a, emissiveIntensity: 2 }));
  const beam = new THREE.PointLight(0xffd97a, 30, 34, 1.6);
  beam.position.y = 5.8;
  lighthouse.add(beam);
  lighthouse.position.set(-55, 0, -18);
  scene.add(lighthouse);

  // 집들 (운세관/점집/상담방 간판)
  const houses = [
    [-9, -16, 0.5, 0xf2e3c9, 0x8a4b3a, '사주 명리관'],
    [9, -16, -0.5, 0xe8d8f0, 0x5b4a8a, '타로 점집'],
    [-10, -2, Math.PI / 2, 0xd8ecd8, 0x3f6b4f, '손금·관상방'],
    [10, -2, -Math.PI / 2, 0xfde8d8, 0xb05c3a, '궁합 다리'],
    [-9, 12, Math.PI / 2, 0xd8e8f8, 0x3a5a8a, '전문가 상담방'],
    [10, 12, -Math.PI / 2, 0xfff0d8, 0x8a6b3a, '달빛 정자'],
    [14, 24, -2.4, 0xf2e3c9, 0x8a4b3a, '소원 기도터'],
    [-14, 24, 2.4, 0xe8d8f0, 0x5b4a8a, '명상 쉼터'],
  ];
  for (const [x, z, ry, wall, roof, label] of houses) {
    scene.add(house(x, z, ry, wall, roof));
    const sign = makeTextSprite(label, { size: 40, bg: 'rgba(58,31,0,0.78)', fg: '#ffd9a0' });
    sign.position.set(x, 4.6, z);
    scene.add(sign);
  }

  // 편의점 + 파라솔 평상 + 자판기
  const store = new THREE.Group();
  store.add(box(6, 3, 4.4, 0xf6f2e8, 0, 1.5, 0));
  store.add(box(6.3, 0.5, 4.7, 0x3f8a6b, 0, 3.2, 0));
  store.add(box(4.6, 1.9, 0.08, 0xbfe3ff, 0, 1.25, 2.24, { emissive: 0x9fd0ff, emissiveIntensity: 0.5 }));
  const storeSign = makeTextSprite('달빛 편의점', { size: 40, bg: 'rgba(20,60,45,0.85)', fg: '#d8ffe9' });
  storeSign.position.set(0, 4.1, 0);
  store.add(storeSign);
  store.position.set(11, 0, 4);
  store.rotation.y = -Math.PI / 2;
  scene.add(store);
  scene.add(box(2.6, 0.35, 1.6, 0xb08954, 7.4, 0.35, 4)); // 평상
  const parasol = new THREE.Mesh(new THREE.ConeGeometry(1.9, 0.7, 10), mat(0xff8a5c));
  parasol.position.set(7.4, 2.5, 4);
  parasol.castShadow = true;
  scene.add(parasol);
  scene.add(cyl(0.05, 0.05, 2.2, 0x888888, 7.4, 1.3, 4));
  scene.add(box(1, 1.9, 0.8, 0xd94f4f, 8.2, 0.95, 8.5)); // 자판기

  // 버스정류장 (입구) + 횡단보도
  const stop = new THREE.Group();
  stop.add(box(3.6, 0.14, 1.4, 0x5b6b8a, 0, 2.5, 0));
  stop.add(cyl(0.06, 0.06, 2.5, 0x666666, -1.6, 1.25, 0));
  stop.add(cyl(0.06, 0.06, 2.5, 0x666666, 1.6, 1.25, 0));
  stop.add(box(3.2, 0.14, 0.6, 0xb08954, 0, 0.55, 0));
  const stopSign = makeTextSprite('운세마을 정류장', { size: 38 });
  stopSign.position.set(0, 3.2, 0);
  stop.add(stopSign);
  stop.position.set(5.4, 0, 20);
  stop.rotation.y = -Math.PI / 2;
  scene.add(stop);
  for (let i = 0; i < 5; i++) scene.add(box(0.7, 0.07, 5.4, 0xf4f1ea, -2.4 + i * 1.2, 0.06, 20));

  // 전봇대 + 메모 게시판
  for (const z of [-20, -6, 8, 26]) {
    scene.add(cyl(0.13, 0.16, 6.4, 0x6b5a4a, -4.6, 3.2, z));
    scene.add(box(2.2, 0.12, 0.12, 0x6b5a4a, -4.6, 5.9, z));
  }
  const board = new THREE.Group();
  board.add(box(2.6, 1.7, 0.12, 0x8a6b4a, 0, 1.5, 0));
  board.add(box(2.3, 1.4, 0.05, 0xfff6dd, 0, 1.5, 0.08));
  const boardSign = makeTextSprite('📌 메모 게시판', { size: 36 });
  boardSign.position.set(0, 2.8, 0);
  board.add(boardSign);
  board.position.set(-5.2, 0, 14);
  board.rotation.y = Math.PI / 2.6;
  scene.add(board);

  // 달빛 시장 골목 (동쪽): 가판대 + 등불 줄
  for (let i = 0; i < 4; i++) {
    const z = -22 + i * 7;
    const stall = new THREE.Group();
    stall.add(box(3, 1.05, 1.6, 0xb08954, 0, 0.55, 0));
    const awning = box(3.4, 0.1, 2.1, [0xff8a5c, 0x7fb069, 0x5b8ad9, 0xe06ba8][i], 0, 2.25, 0);
    awning.rotation.x = 0.18;
    stall.add(awning);
    for (const dx of [-1.4, 1.4]) stall.add(cyl(0.05, 0.05, 2.2, 0x777777, dx, 1.1, 0.7));
    stall.position.set(19, 0, z);
    stall.rotation.y = -Math.PI / 2;
    scene.add(stall);
  }
  const marketSign = makeTextSprite('달빛 시장 골목', { size: 40, bg: 'rgba(58,31,0,0.78)', fg: '#ffd9a0' });
  marketSign.position.set(18, 4.4, -12);
  scene.add(marketSign);

  // 등불 줄 (골목 위)
  const lanternColors = [0xffb84d, 0xff8a5c, 0xffd97a, 0xe06ba8];
  for (let i = 0; i < 9; i++) {
    const z = -24 + i * 6;
    for (let j = 0; j < 5; j++) {
      const t = j / 4;
      const x = -5 + t * 10;
      const y = 5.1 - Math.sin(t * Math.PI) * 0.7;
      // PointLight 는 몇 개만 (성능), 나머지는 발광 재질만
      if (j === 2 && i % 3 === 0) scene.add(lantern(x, y, z, lanternColors[i % 4]));
      else scene.add(sphere(0.16, lanternColors[(i + j) % 4], x, y, z, { emissive: lanternColors[(i + j) % 4], emissiveIntensity: 1.3 }));
    }
  }

  // 공원 벤치/나무/분수
  for (const [x, z, ry] of [[-14, -12, 0.8], [15, -24, -0.6], [-16, 6, 1.4], [16, 18, -1.2]]) {
    const bench = new THREE.Group();
    bench.add(box(2.2, 0.14, 0.65, 0xb08954, 0, 0.55, 0));
    bench.add(box(2.2, 0.6, 0.12, 0xb08954, 0, 0.95, -0.3));
    bench.position.set(x, 0, z);
    bench.rotation.y = ry;
    scene.add(bench);
  }
  for (const [x, z, s] of [[-16, -20, 1.2], [17, -8, 1], [-18, -4, 0.9], [18, 26, 1.15], [-12, 30, 1], [13, -30, 1.25], [-20, 16, 1.05], [22, 6, 0.95]]) {
    scene.add(tree(x, z, s));
  }
  const fountain = new THREE.Group();
  fountain.add(cyl(2.1, 2.3, 0.7, 0x9aa8b8, 0, 0.35, 0, 24));
  fountain.add(cyl(0.22, 0.3, 1.7, 0x9aa8b8, 0, 1.1, 0));
  fountain.add(sphere(0.5, 0xbfe3ff, 0, 2.1, 0, { emissive: 0x9fd0ff, emissiveIntensity: 0.7, transparent: true, opacity: 0.85 }));
  fountain.position.set(0, 0, -8);
  scene.add(fountain);

  // 소원등 나무
  const wishTree = tree(6.5, -20, 1.5);
  scene.add(wishTree);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    scene.add(sphere(0.14, lanternColors[i % 4], 6.5 + Math.cos(a) * 1.5, 2.6 + (i % 3) * 0.5, -20 + Math.sin(a) * 1.5,
      { emissive: lanternColors[i % 4], emissiveIntensity: 1.5 }));
  }

  return { sea, lighthouse };
}

// ── 아바타 ───────────────────────────────────────────────────
export function makeAvatar(color = '#7fb069', name = '') {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.62, 6, 14), mat(new THREE.Color(color).getHex()));
  body.position.y = 0.82;
  body.castShadow = true;
  g.add(body);
  const head = sphere(0.3, 0xf2c9a0, 0, 1.62, 0);
  g.add(head);
  const hat = new THREE.Mesh(new THREE.ConeGeometry(0.38, 0.34, 16), mat(0x3b2d6b));
  hat.position.y = 1.92;
  hat.castShadow = true;
  g.add(hat);
  const armL = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.42, 4, 10), mat(new THREE.Color(color).getHex()));
  armL.position.set(-0.46, 0.95, 0);
  const armR = armL.clone();
  armR.position.x = 0.46;
  g.add(armL, armR);
  const legL = box(0.2, 0.42, 0.22, 0x3a4460, -0.16, 0.21, 0);
  const legR = box(0.2, 0.42, 0.22, 0x3a4460, 0.16, 0.21, 0);
  g.add(legL, legR);

  const nameSprite = makeTextSprite(name || '이웃', { size: 40 });
  nameSprite.position.y = 2.45;
  g.add(nameSprite);

  g.userData = { body, head, hat, armL, armR, legL, legR, nameSprite, bubble: null, bubbleUntil: 0, action: 'idle', actionUntil: 0 };
  return g;
}

export function setAvatarName(avatar, name) {
  const old = avatar.userData.nameSprite;
  const sprite = makeTextSprite(name || '이웃', { size: 40 });
  sprite.position.y = 2.45;
  avatar.remove(old);
  avatar.add(sprite);
  avatar.userData.nameSprite = sprite;
}

export function showBubble(avatar, text, ms = 4200) {
  if (avatar.userData.bubble) avatar.remove(avatar.userData.bubble);
  const bubble = makeTextSprite(text.slice(0, 40), { size: 38, bg: 'rgba(255,248,236,0.95)', fg: '#2b2118' });
  bubble.position.y = 3.05;
  avatar.add(bubble);
  avatar.userData.bubble = bubble;
  avatar.userData.bubbleUntil = performance.now() + ms;
}

export function animateAvatar(avatar, t, moving) {
  const u = avatar.userData;
  const now = performance.now();
  if (u.bubble && now > u.bubbleUntil) { avatar.remove(u.bubble); u.bubble = null; }
  const acting = now < u.actionUntil ? u.action : 'idle';

  // 기본 자세 초기화
  u.armL.rotation.set(0, 0, 0.15);
  u.armR.rotation.set(0, 0, -0.15);
  u.legL.rotation.x = 0;
  u.legR.rotation.x = 0;
  avatar.position.y = 0;
  avatar.rotation.z = 0;

  if (acting === 'sit') {
    avatar.position.y = -0.42;
    u.legL.rotation.x = -1.35;
    u.legR.rotation.x = -1.35;
  } else if (acting === 'greet') {
    avatar.rotation.x = Math.sin(Math.min(1, (u.actionUntil - now) / 900) * Math.PI) * 0.35;
  } else if (acting === 'heart' || acting === 'dance') {
    u.armL.rotation.z = 2.4 + Math.sin(t * 8) * 0.35;
    u.armR.rotation.z = -2.4 - Math.sin(t * 8) * 0.35;
    avatar.position.y = Math.abs(Math.sin(t * 6)) * 0.16;
    if (acting === 'dance') avatar.rotation.y += Math.sin(t * 4) * 0.02;
  } else if (acting === 'coffee') {
    u.armR.rotation.x = -1.9 + Math.sin(t * 2.2) * 0.25;
  } else if (moving) {
    const s = Math.sin(t * 9);
    u.armL.rotation.x = s * 0.75;
    u.armR.rotation.x = -s * 0.75;
    u.legL.rotation.x = -s * 0.8;
    u.legR.rotation.x = s * 0.8;
    avatar.position.y = Math.abs(Math.cos(t * 9)) * 0.05;
  } else {
    avatar.position.y = Math.sin(t * 1.8) * 0.02; // 숨쉬기
  }
}

// ── 동물 ─────────────────────────────────────────────────────
export function makeCat() {
  const g = new THREE.Group();
  g.add(sphere(0.3, 0xf0a860, 0, 0.34, 0));
  g.children[0].scale.set(1, 0.85, 1.35);
  g.add(sphere(0.22, 0xf6bc7d, 0, 0.52, 0.42));
  for (const dx of [-0.13, 0.13]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.18, 8), mat(0xf0a860));
    ear.position.set(dx, 0.74, 0.42);
    g.add(ear);
  }
  const tail = cyl(0.045, 0.06, 0.55, 0xf0a860, 0, 0.55, -0.5);
  tail.rotation.x = -0.9;
  g.add(tail);
  const label = makeTextSprite('🐱 달이', { size: 34 });
  label.position.y = 1.15;
  g.add(label);
  g.userData = { tail };
  return g;
}

export function makeDog() {
  const g = new THREE.Group();
  const body = sphere(0.36, 0xe8e2d4, 0, 0.42, 0);
  body.scale.set(1, 0.9, 1.4);
  g.add(body);
  g.add(sphere(0.26, 0xf4eee0, 0, 0.66, 0.52));
  for (const dx of [-0.2, 0.2]) g.add(sphere(0.13, 0xc9a06b, dx, 0.62, 0.48));
  const tail = cyl(0.05, 0.07, 0.5, 0xe8e2d4, 0, 0.66, -0.55);
  tail.rotation.x = -1.1;
  g.add(tail);
  const label = makeTextSprite('🐶 복실이', { size: 34 });
  label.position.y = 1.35;
  g.add(label);
  g.userData = { tail };
  return g;
}

export function makeSeagull() {
  const g = new THREE.Group();
  const body = sphere(0.24, 0xf6f8fa, 0, 0, 0);
  body.scale.set(1, 0.85, 1.5);
  g.add(body);
  g.add(sphere(0.15, 0xffffff, 0, 0.14, 0.36));
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.26, 8), mat(0xffb84d));
  beak.rotation.x = Math.PI / 2;
  beak.position.set(0, 0.12, 0.58);
  g.add(beak);
  const wingL = box(0.85, 0.05, 0.34, 0xdfe6ee, -0.5, 0.08, 0);
  const wingR = box(0.85, 0.05, 0.34, 0xdfe6ee, 0.5, 0.08, 0);
  g.add(wingL, wingR);
  g.userData = { wingL, wingR };
  return g;
}
