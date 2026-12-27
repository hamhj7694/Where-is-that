# 다시찾다. 프론트엔드

React·TypeScript·Vite 기반의 갤러리 검색, 공개 습득물 찾기, 등록 물품 관리 화면이다. [검색 개선 현황과 다음 작업](../docs/search-status.md) · [검색 검증 기록](../docs/search-stages-20261227.md)

```powershell
cd "C:\Users\mbc\Documents\git\비전 AI 활용하여 웹서비스 만들기\frontend"
npm install
npm run dev
```

개발 서버: http://127.0.0.1:5179

## 인증 (회원가입·로그인)

`/auth/login`에서 **이메일 회원가입/로그인**과 **카카오 로그인**을 제공한다. 인증은 모두 `[backend/](../backend/README.md)`의 FastAPI 서버가 처리하며, 프론트엔드에는 **카카오 키를 포함한 어떤 비밀값도 넣지 않는다.**

- `npm run dev`를 실행하면 Vite가 로컬 갤러리 브릿지와 함께 FastAPI 서버(`127.0.0.1:8000`)도 자동으로 실행하고, `/api` 요청을 그 서버로 프록시한다.
- 서버를 직접 실행하거나 키를 입력하려면 `backend/.env.example`을 `backend/.env`로 복사해 값을 채운다. 카카오 JavaScript 키·REST API 키·클라이언트 시크릿은 **서버 .env에만** 있다.
- 카카오 콘솔과 서버 `.env`에 `http://127.0.0.1:5179/auth/kakao/callback`을 Redirect URI로 설정한다. 로그인도 `http://127.0.0.1:5179`에서 시작한다. `.env`를 바꾼 후 백엔드를 재시작한다.
- 로그인 상태는 서버 세션 쿠키(HttpOnly·SameSite=Lax)로 유지된다. 브라우저를 새로고침해도 세션이 살아 있고, 로그아웃하면 서버 세션과 쿠키가 삭제된다.
- `npm run dev:web`은 웹 서버만 실행한다. 인증을 쓰려면 백엔드를 별도로 띄워야 한다.

전체 개발 서버는 8000번의 `/api/health`와 `/openapi.json`에서 인증 조회·로그아웃·보관함 조회 메서드를 확인한 뒤 Vite를 시작한다. 포트가 비어 있으면 백엔드를 시작하고, 호환되지 않는 서버나 확인할 수 없는 응답이면 해당 프로세스를 유지한 채 실행을 중단한다. `npm.cmd run dev:web`을 선택한 경우 이 개발 시작 검사는 생략되며, 계정 화면의 기존 오류 안내를 사용한다.

## Windows 폴더·파일의 실제 위치 연결

Windows에서 `npm run dev`는 웹 서버와 기기 내 사진 연결 프로그램(`127.0.0.1:5178`)을 함께 실행한다. 갤러리 연결/이미지 추가의 사진·폴더 선택 버튼은 Windows 기본 선택창을 열고, 사용자가 고른 파일의 **실제 절대경로**를 함께 받는다. 특정 사용자 경로를 코드에 넣거나 기준 경로를 직접 입력할 필요가 없다. 폴더를 고르면 하위 폴더 이미지까지 포함한다.

이미 실행 중인 웹 서버를 재시작하지 않고 연결 기능만 켜려면 별도 터미널에서 `npm run dev:local-gallery`를 실행한다. 연결 프로그램이 없는 환경에서는 기존 브라우저 선택 방식으로 전환되며, 브라우저가 주는 상대경로와 수동 위치 설정만 사용할 수 있다. `npm run dev:web`는 웹 서버만 실행한다.

이 기능은 현재 **Windows 로컬 개발 환경용**이다. 배포 웹사이트에서 각 방문자의 절대경로를 받으려면 해당 사용자 PC에 로컬 연결 프로그램을 설치·실행하는 배포 방식이 추가로 필요하다. 일반 웹브라우저만으로 절대경로를 얻는 기능은 아니다. 프로덕션 빌드는 이 개발용 연결을 시도하지 않는다.

연결 프로그램은 localhost에서만 실행되고 허용된 개발 웹 주소와 세션 토큰을 확인한다. 사용자가 명시 선택한 파일·폴더 범위만 읽으며 외부 서버로 사진이나 경로를 전송하지 않는다. 읽기가 끝나면 임시 선택 권한을 해제한다. 연결한 사진은 이 브라우저의 IndexedDB에 보관해 페이지 이동·새로고침 후에도 유지되고, 절대경로 정보는 세션 메모리에만 둔다. 취소·실패는 기존 갤러리를 바꾸지 않는다.

```powershell
npm run lint
npm run typecheck
npm test
npm run build
```

## 구현 범위

- `/`: 비로그인 홈, `/gallery`: 갤러리에서 사진 찾기, `/lost-found`: 분실물 찾기.
- 네비게이션의 홈 항목은 제거하고 로고로 홈에 복귀한다. 두 검색 모드는 네비게이션 바로 아래의 전환 영역에 배치한다.
- 경로별 독립된 텍스트·참고 사진. 모드를 바꿔도 서로의 사진을 자동 전달하지 않는다.
- 실제 로컬 사진 미리보기/변경/삭제, 드래그 앤 드롭, 이미지 디코드 오류, 빈 입력 안내.
- 실제 폴더/다중 사진 선택. 연결한 자료 전체를 검색 대상으로 표시한다. 참고 사진은 검색 모집단을 대신하지 않는다.
- 글만/사진만/혼합의 검색 입력 확인. F2 요청 계약은 항상 이미지·설명조건 두 경로다.
- 반응형 내비·이메일 회원가입/로그인·카카오 OAuth 로그인·갤러리 관리·사진 처리 안내·네이티브 모달.
- 한글 IME 조합 중 Enter 전송 방지, Shift+Enter 줄바꿈, 키보드 탭·모드 화살표·focus·Escape.

## 현재 연결 상태 (2026-11-23 갱신)

**계정 인증**은 FastAPI 서버(DB·비밀번호 해싱·세션, 카카오 OAuth 포함)로 연결했다. **AI·검색·공개 API도 연결했다.** `/lost-found`는 제출 즉시 `POST /api/ai/search/prepare`로 조건을 분석하고, `POST /api/lostfound/search`·`/api/lostfound/browse`로 경찰청·포털기관 습득물을 조회한다. 사진이 없어도 자연어 시각 특징으로 공개 사진을 분석하고(`POST /api/ai/vision/match-public`), 사진만 있는 항목과 설명만 있는 항목을 같은 후보 풀에서 점수화한다. `/direct-search`는 공식 코드표 기반 전용 필터 API로 전체를 스캔하되 AI 점수로 재정렬하지 않는다. AI 실패 시 원문 검색으로 폴백한다.

**여전히 로컬/브라우저에만 두는 것**: F1/F2 검색 입력·참고 사진·갤러리 원본, F3 사진과 검색정보(계정과 무관). 파일은 Blob URL로 미리 보고 서버로 전송하지 않는다. 연결한 갤러리는 IndexedDB에 보관해 새로고침 후에도 유지되고, 검색 입력은 새로고침하면 사라진다. **서버 원본/벡터 저장·로컬 인덱스 영속화는 하지 않는다.** 모델 키·비밀값은 프론트엔드 환경변수에 넣지 않는다.

아키텍처·이관 런북·금지 사항은 `../vision_search_planning/14_코덱스_이관_핸드오프.md`를 따른다. 위 "검색 버튼은 요약만 연다 / 사진 예시는 샘플이다" 같은 과거 문구는 이 절이 대체한다.

## 디자인·출처

현재 디자인·제품 경계는 `../vision_search_planning/11_프론트엔드_픽스_확정문서.md`와 `10_디자인_마스터_작업로그.md`, 그리고 `src/**` 코드를 기준으로 한다. 과거 디자인 방향 문서는 `docs/DESIGN_old.md`로 이관되어 참조하지 않는다. Design process adapted from **unslop by Damir Sokolovsky (@heydamir)** — [원본](https://github.com/heydamir/unslop), [CC BY4.0](https://creativecommons.org/licenses/by/4.0/). 스킬을 실제 설치하고 signs/tokens/visuals/refs 지침을 읽어 적용했다. Figma 파일은 변경하지 않았다.
## 브라우저 사진 검색을 포함한 운영 빌드

새 PC에서 저장소를 내려받은 뒤 프런트엔드 폴더에서 `npm ci`를 실행한다. 사진 검색에 필요한 공개 모델과 실행 파일 10개는 [data002-c-v1](public/local-models/data002-c-v1/)에 포함되어 있다. [검사 목록](src/features/search/browser-model-assets.json)과 [구성 요소별 출처와 라이선스](../deploy/vercel/licenses/components.txt)를 함께 보관한다.

파일이 손상됐다면 작업 중인 변경을 먼저 보관하고 `git restore --source=HEAD -- public/local-models/data002-c-v1`으로 복구한다. 검증된 실험 자료에서 다시 준비할 때만 `node scripts/stage-browser-photo-model.mjs <실험자료경로>`를 사용한다. 그 외의 로컬 모델, 사용자 사진, 데이터베이스, 인증 정보는 저장소에 추가하지 않는다.

`npm run build:release`는 10개 파일의 크기와 SHA-256을 확인하고 갤러리와 분실물 참고 사진의 브라우저 추론을 켜서 `dist-release/`를 만든다. 이 디렉터리는 HTTPS로 제공하고 `/api/*`는 FastAPI 백엔드로 연결한다. SPA 경로는 `index.html`로 연결하되 `/local-models/*`는 실제 파일을 제공해야 한다. 사용자 사진 분석은 브라우저에서 실행된다.

운영 백엔드는 경찰청·포털기관 API 설정과 영속 데이터 경로를 별도로 사용한다. 설명 리랭커는 `GEUGEO_DESCRIPTION_RERANKER_DIR`의 로컬 모델을 사용한다. 선택적 문장 해석을 켜려면 백엔드에서 접근할 수 있는 루프백 Ollama에 `qwen3.5:4b`를 준비하고 `GEUGEO_LOCAL_TARGET_GRAPH=1`로 시작한다.

### Vercel 배포

기존 웹과 API의 통합 프로젝트는 `dasichatda`다. GitHub Actions는 빌드와 배포 파일을 검증한다. 운영 반영은 별도 작업이다. 저장소 루트에서 아래 순서로 준비한다.

```bash
npm --prefix frontend run build:release
python deploy/vercel/stage.py
python -B deploy/vercel/check_stage.py
```

기존 Vercel 팀·프로젝트 연결을 확인하고 환경변수나 인증 파일은 Git에 추가하지 않는다. 운영 배포 후에는 도메인의 JS·CSS가 해당 빌드와 일치하는지, API가 정상인지 각각 확인한다.

웹과 FastAPI를 같은 Vercel 프로젝트에 배포할 때는 저장소 루트에 `.vercel-stage` 폴더를 만들고 해당 폴더를 `vercel link`로 연결한다. 루트에서 `npm --prefix frontend run build:release`와 `python deploy/vercel/stage.py`를 실행한 뒤 `.vercel-stage/upload`에서 `vercel deploy --environment preview`로 미리보기를 만든다. 배포 패키지에는 공개 웹 자산, 검증한 브라우저 모델, 백엔드 코드와 프롬프트가 들어간다. 운영 키는 Vercel에서 서버 전용으로 설정한다. Turso의 `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`을 연결하면 원격 저장소를 사용한다. 데이터베이스 준비 전에도 `/api/health`는 웹 서버의 실행 여부를 확인할 수 있다. 운영 전에는 별도로 저장과 재조회, 검색 세션 이어보기와 모델 실행을 검증한다.

다른 로컬 웹 포트(예: `5254`)도 `/api`를 8000번으로 프록시한다. 백엔드 시작 시 `GEUGEO_ALLOWED_ORIGINS`에 실제 접속 출처를 정확히 추가한다(예: `http://127.0.0.1:5254`). Vercel은 같은 프로젝트의 배포 주소를 자동으로 등록한다. 공개 목록은 서버의 `POLICE_SERVICE_KEY`를 사용한다.

지도는 `KAKAO_MAP_JAVASCRIPT_KEY`와 `KAKAO_MAP_REST_API_KEY`로 카카오 로그인과 별도로 연결한다. 카카오 개발자 콘솔에서 카카오맵을 활성화하고 JavaScript 키의 SDK 도메인에 지도 사용을 검증할 로컬 주소와 배포 주소를 등록한다. 브라우저에는 지도 JavaScript 키만 제공된다. 배포 검증에서는 실제 경찰청·포털기관 목록과 후보 상세에 그려진 지도를 확인한다. [카카오맵 설정](https://developers.kakao.com/docs/ko/kakaomap/common)

운영 주소는 [다시찾다](https://dasichatda.vercel.app)다. 운영 빌드를 다시 만들어 스테이징한 뒤 같은 업로드 폴더에서 `vercel deploy --prod`로 공개한다. Preview와 Production에는 각각 전용 DB를 연결한다. 글로 공개 사진을 검색할 때 서버가 `public_clip_unavailable`을 반환하면 브라우저가 기존 TinyCLIP으로 검색어와 공개 사진을 비교한다. 배포 검수는 비로그인 브라우저에서 ‘사진이 닮은 후보’의 비교 완료 수가 증가하고 실제 카드가 보이는지 확인한다.

#### 프런트엔드만 별도 프로젝트로 배포할 때

검증된 모델 파일이 준비된 이 폴더를 프로젝트 루트로 사용한다. Git에 포함된 공개 모델과 실행 파일을 릴리스 빌드에서 검증한다. `DASICHATDA_API_ORIGIN`에는 배포한 FastAPI 서버의 HTTPS 주소만 설정한다. Vercel의 Preview와 Production 환경 및 로컬 빌드 환경에 해당 주소를 설정한다. 서버 주소가 없는 미리보기는 웹 화면을 제공하고 API 요청에 503을 반환한다. 운영 배포에는 실제 서버 주소가 필요하다.

1. `vercel link`로 프로젝트를 연결하고 `vercel pull --environment=preview`, `vercel build`, `vercel deploy --prebuilt` 순서로 미리보기를 만든다.
2. 백엔드의 `GEUGEO_ALLOWED_ORIGINS`에 검수용 웹 주소를 등록하고, HTTPS 운영 환경에서 `GEUGEO_COOKIE_SECURE=true`를 사용한다. 경찰청 키 등 서버 비밀값은 백엔드에 설정한다.
3. 미리보기에서 `/api/health`의 JSON 응답, 결과 상세 주소 새로고침, 글·사진·복합 검색, 로그인 쿠키를 확인한다. 운영 설정으로 배포할 때는 `vercel pull --environment=production`, `vercel build --prod`, `vercel deploy --prebuilt --prod` 순서로 진행하고 운영 주소에서도 확인한다.
팀 전용 Vercel 미리보기 빌드는 `VITE_PROTECTED_VERCEL_PREVIEW=1` 환경에서 `npm run build:release`를 실행한다. 이 모드에서는 공개 검색 요청에 Vercel 팀 인증이 적용된다. 다시찾다 자체 로그인 쿠키는 미리보기의 계정 API 경로에만 발급한다. 공개 운영 빌드에서는 이 플래그를 설정하지 않는다.
