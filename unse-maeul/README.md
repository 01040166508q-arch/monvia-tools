# 운세마을 풀스택 (동네 골목 쉼터)

링크 하나로 들어오는 3D 운세마을을 **실제 다수 이용자가 동시에 접속·결제·소통**할 수 있는
서비스 운영용 프로젝트로 정리한 소스코드입니다.

- **프론트엔드** `client/` — Vite + Three.js 3D 마을 (아바타 이동 WASD/조이스틱, 고양이 달이·강아지 복실이·갈매기, 리액션, 채팅 말풍선, 운세 메뉴, 결제 UI) + 실시간 네트워크 모듈
- **백엔드** `server/` — Cloudflare Workers + Durable Objects. 골목(방) 1개 = Durable Object 1개로 방별 동시 접속 처리
- **결제** 나이스페이먼츠(Nicepay) — 키가 없으면 **Mock 결제 모드**로 바로 흐름 테스트 가능

## 구조

```
unse-maeul-fullstack/
├─ client/                  # Vite + Three.js
│  ├─ index.html
│  ├─ vite.config.js        # 로컬 개발 프록시 (/api, /ws -> 8787)
│  └─ src/
│     ├─ main.js            # 이동/조이스틱/카메라, 운세·결제 패널 UI
│     ├─ world.js           # 3D 마을/아바타/동물 생성
│     ├─ network.js         # WebSocket 실시간 모듈 (자동 재연결)
│     ├─ payments.js        # 나이스페이 결제 호출 (Mock/실결제)
│     └─ style.css
├─ server/                  # Cloudflare Workers + Durable Objects
│  ├─ wrangler.toml         # DO 바인딩, 정적 자산(client/dist) 서빙
│  └─ src/index.js          # Worker 라우팅 + VillageRoom DO + Ledger DO + 결제 검증
├─ scripts/check.mjs        # 문법 검사
├─ .env.example
└─ package.json             # 워크스페이스 루트
```

## 로컬 실행

필요: Node.js 18+

```bash
npm install

# 터미널 1 — 서버 (Workers 로컬, http://localhost:8787)
npm run dev:server

# 터미널 2 — 클라이언트 (http://localhost:5173)
npm run dev:client
```

브라우저에서 `http://localhost:5173` 접속 → 이름표 정하고 입장.
창을 2개 열면 같은 골목에서 서로의 아바타·채팅·메모가 실시간으로 보입니다.
결제 버튼은 키가 없으므로 Mock 결제로 동작합니다(실제 청구 없음).

문법 검사:

```bash
npm run check
```

## Cloudflare 배포

```bash
npm install
npx wrangler login          # 최초 1회, 브라우저 인증

npm run build               # client/dist 생성
npm run deploy              # build + wrangler deploy (server/)
```

배포가 끝나면 `https://unse-maeul.<계정>.workers.dev` 주소가 나옵니다.
같은 Worker가 정적 페이지(`/`), API(`/api/*`), 실시간 접속(`/ws`)을 모두 서빙하므로
**이 주소 하나만 공유하면 됩니다.**

- 골목(방) 개수: `server/wrangler.toml` 의 `MAX_ROOMS` (기본 20, 1번~20번 골목)
- 커스텀 도메인: Cloudflare 대시보드 → Workers → unse-maeul → Settings → Domains & Routes
- 로그 확인: `npm run tail -w server`

> Durable Objects(SQLite 백엔드)는 Workers 무료 플랜에서도 사용할 수 있습니다.
> 동시 접속이 크게 늘면 유료 플랜(Workers Paid) 전환을 검토하세요.

## 실시간 프로토콜 (WebSocket)

접속: `GET /ws?room=1&name=닉네임&color=%237fb069`

| 방향 | type | 내용 |
|---|---|---|
| 서버→클라 | `welcome` | 내 정보, 같은 방 접속자 목록, 접속자 수, 메모/방명록 |
| 서버→클라 | `join` / `leave` | 이웃 입장/퇴장 + 접속자 수 |
| 양방향 | `move` | 아바타 위치·방향·행동(walk/idle) |
| 양방향 | `action` | 인사/앉기/리액션/커피 등 행동 + 이모지 |
| 양방향 | `chat` | 채팅 (말풍선) |
| 양방향 | `memo` | 전봇대·게시판 메모 — **DO storage 영구 저장** |
| 양방향 | `guestbook` | 방명록 — **DO storage 영구 저장** |
| 서버→클라 | `gift` | 결제 완료 실시간 알림 (마음전달/이용권) |
| 양방향 | `ping`/`pong` | 연결 유지 + 접속자 수 |

메모/방명록은 방별 Durable Object storage에 저장되어 서버 재시작·재접속 후에도 유지됩니다.
(방마다 최근 200개 보관)

## 결제 (나이스페이먼츠)

상품 2종 (각 1,900원):

| productId | 상품 | 비고 |
|---|---|---|
| `gift` | 마음전달 기프트 | 이웃에게 보내는 선물·메시지, **비환전성** |
| `ticket` | 전문상담·운세 이용권 | 고민대화/상세 운세 콘텐츠, **의료 행위가 아님** 표기 |

흐름:

1. 클라이언트 → `POST /api/payments/prepare` `{ productId, buyerId, buyerName, room, targetName?, message? }`
   → 서버가 주문번호(`orderId`)를 만들어 Ledger DO에 저장하고 `{ orderId, amount, goodsName, mock, clientKey, returnUrl }` 반환
2. **Mock 모드**(키 없음): 클라이언트 → `POST /api/payments/confirm` `{ orderId, mock: true }`
   → 서버가 지급 기록 + 같은 골목에 WebSocket `gift` 알림
3. **실결제 모드**: 클라이언트가 나이스페이 JS SDK(`https://pay.nicepay.co.kr/v1/js/`)로
   `AUTHNICE.requestPay({ clientId, method:'card', orderId, amount, goodsName, returnUrl })` 결제창 호출
   → 인증 완료 시 나이스페이가 `returnUrl`(`/api/payments/return`)로 POST
   → 서버가 Secret Key로 승인(`POST https://api.nicepay.co.kr/v1/payments/{tid}`) 후
   검증(`GET .../payments/{tid}`, `resultCode=0000` + `status=paid` + 금액/주문번호 대조)
   → Ledger DO에 이용권/기프트 지급(중복 지급 방지) + 실시간 알림 → 마을로 복귀(`?pay=ok`)

### 실결제 켜기

1. 나이스페이먼츠 가맹점 계약 후 **Client Key / Secret Key** 발급
   (테스트 키는 나이스페이 개발자센터에서 먼저 받아 흐름을 검증하세요)
2. 키를 Cloudflare Secret으로 등록 (소스코드·깃에 절대 넣지 마세요):

```bash
cd server
npx wrangler secret put NICEPAY_CLIENT_KEY
npx wrangler secret put NICEPAY_SECRET_KEY
npx wrangler deploy
```

3. 로컬에서 실결제 테스트 시에는 `server/.dev.vars` 파일에 같은 이름으로 넣으면 됩니다
   (`.gitignore`에 포함되어 있어 커밋되지 않습니다).

키가 등록되면 Mock 모드는 자동으로 꺼지고 실결제창이 열립니다.
`GET /api/health` 의 `mockPayments` 값으로 현재 모드를 확인할 수 있습니다.

### 운영 전 체크리스트

- [ ] 사업자 정보·이용약관·개인정보처리방침·환불 정책 페이지 게시 (PG 심사 필수)
- [ ] 나이스페이 심사 시 서비스 URL에 상품/가격/환불 안내가 보이는지 확인
- [ ] 전문가 상담은 검증·승인된 전문가 등록 후 오픈 (현재 UI에 안내 표기됨)
- [ ] 기프트는 비환전성, 상담은 비의료 표기 유지
- [ ] 개인정보는 최소 수집 (현재: 닉네임/이름표, 주문 기록만 저장)

## API 요약

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/health` | 상태 + Mock 결제 여부 |
| GET | `/api/products` | 상품 목록 |
| GET | `/api/rooms` | 1~5번 골목 접속자 수 |
| POST | `/api/payments/prepare` | 주문 생성 |
| POST | `/api/payments/confirm` | 결제 확정(서버 검증) + 지급 + 알림 |
| POST | `/api/payments/return` | 나이스페이 결제창 returnUrl |
| WS | `/ws?room=N&name=...` | 골목 실시간 접속 |
