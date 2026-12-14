# 운세마을 원본 무수정 풀스택 (실시간 + 결제 연동)

처음 만든 원본 `동네 골목 쉼터(운세마을)` 앱을 **단 한 줄도 새로 짜거나 단순화하거나
교체하지 않고 100% 그대로 유지**한 채, 서버/결제 연동만 추가로 붙인 프로젝트입니다.

## 원본 유지 원칙 (UI 최소 수정)

- `client/index.html` 은 Muse Space에서 내보낸 원본 (`dongne-golmog-swimteo.html`)을 기준으로 하며,
  씬·캐릭터·NPC·메타 모드·모든 운세 기능은 손대지 않았습니다. 서버·결제 연동은
  `client/network-payment.js` 주입 레이어에서만 하고, 원본 파일은 아래 **세 가지 변경**만 했습니다.
  - 2026-12-13: `전문가 연결` + `실제 전문가 정보` 두 탭을 **`전문가 상담` 한 탭으로 통합**
    (전문가 카드 위 → 신청·결제 폼 아래, 희망 전문가 선택 단계 추가, `data-view="experts"` 제거).
  - 2026-12-13: `동물 아바타`를 고른 상태에서도 첨부한 사진이 보이도록 수정
    (사람 얼굴 메시는 숨겨져 있어 사진이 사라지던 버그 — 동물은 머리 옆 원형 사진 배지로 표시).
- 현재 SHA-256 (2026-12-14 반영본):

  ```
  5a2db7e7f80d38afdadee89092c53b656c0992ac0ed8c359c947953ed316114f  client/index.html
  ```

- 겨울 낮 눈 내리는 3D 골목 쉼터 씬(27번 마을버스 표지판, 버스정류장, 골목 건물·벤치·조명),
  고양이 달이·강아지 복실이와 간식/상호작용, NPC 이웃 8명, 아바타 꾸미기, 리액션,
  메타 모드, 운세마을 메뉴 전체 UI, 캐릭터 이동·조이스틱 방향까지 원본 그대로입니다.
- 연동은 별도 파일 `client/network-payment.js` 로만 합니다. 서버가 HTML을 응답할 때만
  `</body>` 앞에 이 스크립트 태그를 주입하며, **원본 파일 자체는 수정하지 않습니다.**
- 연동 스크립트는 원본이 이미 열어 둔 훅만 사용합니다:
  `window.NetLayer.connect(channel)` / `NetLayer.sendState({x,y,z,ry,sitting,look,reaction})`
  (원본 메인 루프가 0.2초마다 호출), 전역 `scene` / `makePerson` / `nameSprite` /
  `showBubble` / `addChatMsg` / `sendChat`. 훅이 없으면 오버레이 UI만으로 동작합니다.

## 사업자 정보 푸터 (2026-12-14 · 카카오 비즈니스 채널 심사 대응)

- 카카오 비즈니스 채널 심사는 홈페이지에서 **① 서비스명(`운세마을`) ② 하단 사업자 정보**를 확인합니다.
  원본 `client/index.html` 은 그대로 두고 주입 레이어(`client/network-payment.js`)에서 푸터를 붙입니다.
- 보이는 곳 두 군데: **입장 전(로딩) 화면 맨 아래** · **운세 창(`#fortunePanel`) 맨 아래**.
  문구는 서비스명·상호·대표자·사업자등록번호·통신판매업신고·사업장 소재지·고객센터·이메일.
- 배치: 기본은 흐름 안(안내 문구·버튼과 겹칠 수 없음) → 화면에 다 들어가면 맨 아래에 붙이고,
  좁은 화면(예: 360×640)에서 넘치면 위에서부터 스크롤되게 `#loading.unseBizTall` 로 바꿉니다.
  한/영 전환을 따라가고(`applyOwnLang`), 확인은 `node server/test/biz-footer.test.mjs`.
- 로컬 렌더 확인: `python3 scripts/footer-shot.py shots` (390×844·412×915·360×640·1440×900, 한/영).

## 구조

```
client/
  index.html            원본 그대로 (무수정, 체크섬 위 참조)
  network-payment.js    실시간 + 결제 연동 레이어 (주입됨)
server/
  src/index.js          Cloudflare Worker + Durable Objects (VillageRoom, Ledger)
  wrangler.toml         자산(client/) + DO 바인딩 + 마이그레이션
package.json
.env.example
README.md
```

## 실시간 멀티플레이 (Cloudflare Workers + Durable Objects `/ws`)

- 골목(방) 1개 = `VillageRoom` Durable Object 1개. 원본 채널 선택(1~3번 골목)이
  그대로 방 전환으로 연결됩니다 (`NetLayer.connect(channel)`).
- 동기화: 방별 실시간 접속자 수(오버레이 배지 + 원본 접속자 표시), 아바타 위치·방향·앉기·
  리액션·꾸미기 색상(원본 `makePerson` 으로 원격 아바타를 실제로 세움), 채팅(원본 채팅창 +
  아바타 머리 위 말풍선), 결제 알림.
- 메모/방명록: 원본 메모 게시 시 서버로도 전송되어 DO storage에 영구 저장되고,
  재접속 시 welcome 메시지로 다시 내려옵니다.
- 아바타 얼굴 사진: 꾸미기에서 붙인 사진은 **같은 골목 사람에게만** 64px JPEG 썸네일(2KB 안팠)로
  `face` 메시지에 실려 서로의 아바타(사람은 얼굴, 동물은 머리 옆 배지)에 보입니다.
  원본 사진은 이 기기(localStorage)에만 있고 서버에는 저장하지 않으며, 방을 나가면 전달되지 않습니다.

### 사람 접속 알림 (텔레그램 한 줄)

- `/ws` 로 사람이 들어오면 `TELEGRAM_BOT_TOKEN` + `TELEGRAM_ADMIN_CHAT_ID` 가 있을 때
  `👋 새 방문자 입장 · N번 골목 · 닉네임 (현재 N명)` 한 줄을 보냅니다 (`ctx.waitUntil`, 실패해도 입장은 그대로).
- 도배 방지: 같은 `clientId` 는 60초 안에 다시 들어와도 보내지 않고, 클라이언트가 재입장으로
  표시한(`&rejoin=1`, 새로고침·화면 복귀·백그라운드 복귀) 연결은 **10분** 안이면 조용히 넘어갑니다.
  입장 기록은 방 DO storage(`joinlog`)에 남아 hibernation 후에도 유지되고, 24시간·500건까지만 보관합니다.

### 모바일 화면 복귀 · 새로고침에도 같은 자리로

- 클라이언트 레이어가 `localStorage` 의 `unse-session-v1` 에 **마지막 입장 시각·골목·닉네임·마지막 좌표**를
  남깁니다(좌표는 4초에 한 번). `나가기` 를 누를 때만 지웁니다.
- 12시간 안에 들어왔던 기기에서 페이지가 다시 로드되면 `운세마을로 들어가기` 를 누르지 않아도
  저장한 골목·좌표로 자동 입장합니다.
- 탭은 살아 있고 WebSocket 만 끊긴 경우: `visibilitychange`/`pageshow`/`focus`/`online` 또는 `onclose` 에서
  1초→2초→4초→8초(최대 10초) 백오프로 조용히 다시 붙습니다. 화면 복귀 시에는 즉시 1회 시도하고,
  살아 보이는 소켓도 `ping`/`pong` 으로 2.5초 안에 답이 없으면 죽은 소켓으로 보고 새로 연결합니다.
  재연결 중에는 입장 모달을 다시 띄우지 않고 상단 상태 줄만 잠깐 보였다가 복구되면 사라집니다.
- 기록 보존 위치: 닉네임·아바타 `unse-look-v1`, 내 정보(사주) `unse-profile-v1`, 친구 `unse-friends-v1`,
  언어 `unse-lang-v1`, 입장 상태 `unse-session-v1`, 익명 clientId `unse-client-id`(이상 localStorage).
  보유 기프트·이용권은 `GET /api/payments/balance`, 기왓장은 `GET /api/tiles`, 상담·주문 기록은
  서버(Ledger DO)에 있으며, 재연결(`welcome`) 때 잔액과 기왓장을 다시 불러옵니다.

### '불편해요' 피드백 취합

- 원본 모달의 `📨 운영자에게 보내기`(구 '복사') 버튼이 원본 복사 동작을 그대로 두고
  `POST /api/feedback` 으로도 보냅니다. 구분(불편 신고/함께 만들기 제안)·종류·내용·화면 이름·
  골목·언어·닉네임·pageUrl·clientId 를 받아 `Ledger` DO 에 `FB…` 접수번호로 저장하고 텔레그램에 1건 알립니다.
- 관리자: `GET /api/admin/feedback` (미확인 건수), `POST /api/admin/feedback/status` (접수완료/확인완료),
  `POST /api/admin/feedback/delete` (스팸·검증용 지우기). `/admin` 의 `💬 불편해요 피드백` 탭에서 최신순으로 봅니다.
- 같은 브라우저는 10분에 12건까지만 접수됩니다(429).

## 결제 (나이스페이먼츠)

상품 (서버 `PRODUCTS` 에 고정, 클라이언트 금액 조작 불가):

| 상품 | 가격 | 비고 |
|---|---|---|
| 마음전달 기프트 (하트/커피/꽃 메시지) | 1,900원 | 이웃에게 보내는 비환전성 선물·메시지 아이템 |
| 전문상담가 이용권 | 1,900원 | 비의료 고민대화/운세 콘텐츠 이용권 |

온라인 기왓장 (`wish_tile`): 결제가 끝나면 3D 기도터에 봉안되고 서버에 저장되어 모든 접속자에게 보여요.

| 봉안 금액 | 1,000원 / 1,900원 / 3,000원 / 5,000원 / 10,000원 (서버 허용 목록) |
|---|---|
| 테마 | 달빛 소원 · 해돋이 · 건강·평안 · 사업·재물 · 인연·가족 · 학업·합격 · 마음 평안 · 감사·축원 |
| 저장 | `Ledger` DO `tiles` (최근 300건 보관, 공개 목록은 최근 100건) |
| 접수번호 | `GWYYYYMMDD-XXXX` |
| 공개 범위 | 테마·이름·소원·금액·시각만 공개, **연락처는 공개하지 않음** |

흐름: 결제 버튼 → `POST /api/payments/create` → 나이스페이먼츠 결제창 → `/api/payments/return`
→ 서버 승인 검증 → `Ledger` 에 기왓장 저장 + `GW` 접수번호 발급 → 같은 방에 `tile_added`
브로드캐스트 → 접속자 모두의 3D 기도터(`addTilePrayer`)와 「기도터에 올라간 소원 기왓장」 목록에 즉시 반영.
페이지 진입 시 `GET /api/tiles` 로 이미 봉안된 기왓장을 불러옵니다.

기존 기프트/이용권 흐름: 결제 버튼 → `POST /api/payments/prepare` (주문번호 생성, 원장 DO 저장) →
나이스페이먼츠 결제창(`AUTHNICE.requestPay`) → `returnUrl` `/api/payments/return` →
서버가 Secret Key로 승인 API(`POST https://api.nicepay.co.kr/v1/payments/{tid}`) 검증
(`resultCode=0000`, `status=paid`, 주문번호·금액 대조) → 원장에 지급(중복 confirm 시
재지급 없음) → 같은 골목에 WebSocket 실시간 알림.

- 키는 환경변수로 분리: `NICEPAY_CLIENT_KEY`, `NICEPAY_SECRET_KEY`.
- **키가 없으면 Mock 결제 모드**: 실제 청구 없이 prepare → confirm → 지급 흐름만 테스트됩니다.
- `GET /api/payments/balance?clientId=...` 로 보유 기프트/이용권 조회.
- `GET /api/tiles` 로 온라인 기왓장 공개 목록 조회 (`?orderNo=GW...` 단건 조회).
- `GET /api/health` 로 서버·Mock 여부 확인.

## 전문가 상담 (expert_consult) · 관리자 페이지

`전문가 상담` 탭 하나에서 **전문가 정보 확인 → 희망 전문가 선택 → 상담료 결제 → 접수**까지 이어집니다.

| 분야 | 10분 | 20분 | 30분 |
|---|---|---|---|
| 사주 명리 | 9,900 | 16,900 | 21,900 |
| 타로 | 7,900 | 13,900 | 18,900 |
| 손금·관상 | 7,900 | 11,900 | 15,900 |
| 궁합 | 9,900 | 16,900 | 21,900 |
| 기도·축원 | 7,900 | 12,900 | 17,900 |
| 종합 운세 | 8,900 | 14,900 | 19,900 |

- 금액은 `POST /api/payments/create` (`productId: 'expert_consult'`) 에서 서버 `EXPERT_FIELDS`
  가격표로 **다시 계산**합니다 (클라이언트 금액 조작 불가). 분야 이름은 `타로` / `타로 전문가` 둘 다 허용.
- 검증 항목: 분야 · 시간(10/20/30) · 방식(채팅/음성/영상, 1개 이상) · 희망 시간대 · 신청자 이름 · 연락처(9자리 이상) · 고민(2자 이상).
- 희망 전문가: 소비자가 직접 고른 전문가(`selectedExpert`, `selectedExpertId`) 또는 `자동 배정`(무관).
  승인 전문가가 없는 분야는 `분야 배정 대기`로 접수되고, 전문가가 등록되면 우선 연결됩니다.
- 결제 승인 후 `Ledger` DO 에 `consultations` 목록 + `consult:<EX…>` 단건으로 저장,
  **`EXYYYYMMDD-XXXX` 접수번호** 발급. 중복 confirm 은 접수번호를 그대로 돌려줍니다.
- `GET /api/consultations?orderNo=EX…` 는 **연락처를 뺀** 확인서용 단건 조회입니다.
- 관리자: `GET /admin` (비밀번호 입력) · `GET|POST /api/admin/orders` · `POST /api/admin/orders/status`.
  인증은 `X-Admin-Password` 또는 `Authorization: Bearer <ADMIN_PASSWORD>`, 실패 시 401,
  `ADMIN_PASSWORD` 가 없으면 503. 상태값은 상담 `접수완료/배정완료/상담완료`, 기왓장 `접수완료/봉안완료`.
- 관리자 페이지는 30초 자동 갱신(끄기 가능) · 미처리(접수완료) 배지 · 새 접수 배너 + 브라우저 알림을 제공합니다.

## 결제 완료 알림 (텔레그램 · 솔라피 문자/알림톡 · 웹훅)

결제 승인 즉시 `ctx.waitUntil` 로 비동기 발송하며, 설정이 없으면 조용히 건너뜁니다.

| 채널 | 환경변수 | 내용 |
|---|---|---|
| 웹훅 | `NOTIFY_WEBHOOK_URL` | `{event:'consult.paid'|'tile.paid'|'payment.paid', …}` JSON POST |
| 텔레그램 | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID`(쉼표), `EXPERT_TELEGRAM_MAP`(JSON) | `[운세마을 새 결제 · 접수]` + 접수번호·금액·신청자·연락처·분야·고민·`/admin` 링크 |
| 솔라피 | `SOLAPI_API_KEY`, `SOLAPI_API_SECRET`, `SOLAPI_SENDER`, `ADMIN_SMS_PHONE`(쉼표), `EXPERT_PHONE_MAP`(JSON), 선택 `SOLAPI_PFID`+`SOLAPI_TEMPLATE_ID` | 회원 1건 = `send-many/detail` 1회, `ATA`(알림톡) 또는 `SMS`/`LMS` |

- 텔레그램/문자 모두 **관리자 + 선택·배정된 전문가**에게 동시 발송하고 chat_id/번호 중복은 제거합니다.
- 알림톡 템플릿 변수: `#{구분}`, `#{접수번호}`, `#{금액}`, `#{신청자}`, `#{전문가}`.
- `GET /api/health` 의 `telegram`, `sms`, `webhook`, `admin` 값으로 설정 여부를 확인할 수 있습니다.

## 로컬 실행

```bash
npm install
npm run dev        # wrangler dev --local, http://localhost:8787
npm run check      # 문법 검사 + 원본 체크섬 출력
npm test           # 서버 단위 테스트 (가격표·EX 접수번호·관리자 인증·알림 payload/서명)
```

## 배포 (Cloudflare)

```bash
npm install
npx wrangler login
npm run deploy
# 실결제 키 등록 (나이스페이 계약 후 발급받은 키)
npx wrangler secret put NICEPAY_CLIENT_KEY --config server/wrangler.toml
npx wrangler secret put NICEPAY_SECRET_KEY --config server/wrangler.toml
```

배포 주소 하나로 원본 마을 + 실시간 + 결제가 함께 열립니다. 나이스페이 관리자에
returnUrl 도메인을 등록해야 실결제창이 열립니다.

## 한계 (정직하게)

- 원격 아바타는 원본 `makePerson` 으로 세우지만, 원본 NPC 수준의 걷기 애니메이션·
  동물 폼·실사 얼굴까지는 동기화하지 않습니다 (위치·방향·앉기·리액션·색상·이름·채팅 말풍선까지).
- 접속자 수는 실시간 배지가 정확하고, 원본 접속자 표시는 같은 기기 탭 기준 값과
  번갈아 보일 수 있어 배지를 기준으로 보세요.
- 실결제·실시간 다수 접속은 Cloudflare 배포 + 나이스페이 키 등록 후에 실제로 켜집니다.
  그전까지는 로컬 Mock으로 흐름만 검증된 상태입니다.
