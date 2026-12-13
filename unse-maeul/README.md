# 운세마을 원본 무수정 풀스택 (실시간 + 결제 연동)

처음 만든 원본 `동네 골목 쉼터(운세마을)` 앱을 **단 한 줄도 새로 짜거나 단순화하거나
교체하지 않고 100% 그대로 유지**한 채, 서버/결제 연동만 추가로 붙인 프로젝트입니다.

## 원본 무수정 원칙

- `client/index.html` 은 Muse Space에서 내보낸 원본
  (`dongne-golmog-swimteo.html`)을 **바이트 단위로 그대로 복사**한 파일입니다.
- 원본 SHA-256 체크섬 (복사본과 동일함을 `cmp` + `sha256sum` 으로 검증함):

  ```
  106c8252fa34be646480af6b12d5b3bfe558a2042b9e33ae7304708998976044  client/index.html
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

## 로컬 실행

```bash
npm install
npm run dev        # wrangler dev --local, http://localhost:8787
npm run check      # 문법 검사 + 원본 체크섬 출력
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
