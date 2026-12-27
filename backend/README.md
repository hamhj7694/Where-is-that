# 다시찾다. API (FastAPI)

[검색 개선 현황](../docs/search-status.md) · [운영 통계와 복구 점검](../docs/operations-recovery.md)

공개 상세 조회의 기본 동작은 위치까지 확인하는 방식이다. `location=defer`로 물품과 보관기관을 먼저 받고 `locationPending`이 참일 때만 같은 기록을 `location=cached`로 조회한다. 후속 요청은 기존 상세 캐시만 사용한다. 캐시가 만료되면 상세를 다시 확인하고, 위치 오류만으로 기존 연락처를 지우지 않는다.

일반 이메일 회원가입/로그인과 카카오 OAuth를 한 곳에서 관리하는 서버다. **카카오 키를 포함한 모든 비밀값은 서버 `.env`에만 두고 브라우저에는 전달하지 않는다.**

## 다시찾다 운영자 통계

[다시찾다-운영통계.cmd](../다시찾다-운영통계.cmd)를 이 PC에서 더블 클릭한다. 브라우저가 열리면 실행 창을 남겨 둔다. 통계 탭이 보이는 동안 15초마다 갱신한다. ‘조회 종료’를 누르거나 1시간이 지나면 연결이 종료된다. 다시 열려면 실행 파일을 새로 실행한다. 포트와 세션이 매번 바뀌므로 예전 주소를 북마크하지 않는다.

- Vercel에는 `GEUGEO_METRICS=1`로 방문 기록을 받는 웹과 API만 배포한다. 관리 화면과 조회 모듈은 업로드 대상에서 제외하며 운영의 `/api/owner/` 경로는 404를 반환한다. `GEUGEO_METRICS=0`으로 다시 배포하면 새 방문 수집을 중지할 수 있다. 화면을 닫거나 PC를 꺼도 서버 집계는 계속된다.
- [단일 HTML](app/analytics.html)에는 실제 값이나 DB 키가 없다. [실행 도구](scripts/owner_stats.py)가 이 PC의 Vercel CLI 로그인과 `.vercel-stage/upload/.vercel/project.json`의 `dasichatda` 연결을 사용한다. 운영 환경 변수는 CLI의 자식 프로세스에서 사용하고 브라우저에는 합계와 날짜만 전달한다. 운영 DB에서 고정된 집계 쿼리만 실행한다. 사용자 목록·검색어·사진은 조회하지 않는다.
- 이 PC에서는 Python 3.12, Node.js, Vercel CLI 68.9.0, libsql 0.1.11을 사용한다. CLI는 전역 설치 또는 npm 실행 캐시, libsql은 Python 환경 또는 `.vercel-stage/qa-libsql-0111`에서 찾는다. 캐시가 지워졌으면 해당 버전을 다시 설치하고 Vercel 로그인을 확인한다. 비밀값을 HTML·실행 파일·저장소에 적지 않는다.
- 연결만 확인하려면 터미널에서 `.\다시찾다-운영통계.cmd --check`를 실행한다. 다른 로컬 브라우저를 선택하려면 `--pair`로 실행하고 표시된 로컬 주소를 열어 2분 안에 화면의 번호를 같은 실행 창에 입력한 다음 브라우저를 새로고침한다. 일반 실행은 일회용 링크로 기본 브라우저를 연다.
- 기존 GitHub OAuth 경로는 별도의 비 Vercel 설치에서만 사용한다. 이 PC에서 운영자 화면을 여는 데 GitHub OAuth 앱 등록은 필요 없다.

### 방문 통계 읽기

- 방문 횟수는 첫 이용, 30분 이상 활동이 없다가 돌아온 경우, 한국 날짜가 바뀐 뒤 처음 다시 이용한 경우에 한 번씩 늘어난다. 새로고침, 탭 전환과 서비스 안에서의 이동은 같은 방문으로 묶는다. 자정에 켜 둔 탭만으로 새 방문이 생기지 않는다.
- 순방문자는 같은 브라우저를 하루에 한 번, 누적으로는 전체 기간에 한 번 센다. 같은 날 오전과 저녁 두 번 방문하면 2회, 순방문자 1명이다. 재방문자는 이전 날짜에도 온 브라우저다. 브라우저를 공유하거나 기기·프로필을 바꾸거나 저장소를 지우면 실제 인원과 다를 수 있다.
- 각 지표의 첫 집계일 전은 ‘—’로 표시한다. 서버 요청 횟수나 과거 일별 순방문자로 방문 횟수를 추정하지 않는다. 회원은 현재 남아 있는 일반·카카오 계정 기준이다. 탈퇴한 회원은 과거 일별 가입 수에서도 빠진다.

운영 검수 전에 각 브라우저에서 `/privacy#visit-settings`를 먼저 열고 ‘이 브라우저의 방문을 통계에서 제외하기’를 체크한다. 이 안내 페이지 자체는 집계하지 않는다. 설정은 사이트와 브라우저 프로필별로 적용되며 이전 집계와 호스팅 요청 기록은 유지된다. 개발 모드, WebDriver, DNT·GPC 신호가 있는 브라우저는 집계하지 않는다. 일반 브라우저로 동작하는 자동화는 검수 제외 설정이 필요하다.

브라우저에는 무작위 식별자, 마지막 활동 시각과 제외 설정을 저장한다. 방문 통계 DB에는 식별자의 해시, 첫날과 최근 날짜, 일별 합계를 저장한다. 동시 요청과 재시도의 중복 집계를 막는 날짜별 해시는 30분 뒤 만료되며 다음 집계 요청에서 정리한다. IP, 계정, 검색어, 사진은 방문 통계에 저장하지 않는다.

## 실행

```powershell
cd "C:\Users\mbc\Documents\git\비전 AI 활용하여 웹서비스 만들기\backend"
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

프론트엔드에서 `npm run dev`를 실행하면 Vite가 `/api`를 이 서버(8000)로 프록시한다. 서버를 따로 띄우지 않아도 `scripts/dev.mjs`가 자동으로 실행을 시도한다.

## 점검

```powershell
.\.venv\Scripts\python.exe -m pytest
curl http://127.0.0.1:8000/api/health
```

### AI search pipeline (2026-11-23 갱신)

역할은 **두 개**다. `multimodal`은 자연어·이미지·joint 해석과 AND/OR/NOT 조건, 맥락 채점을 맡고 `imageSimilarity`는 사진 임베딩 코사인 유사도를 계산한다. `llm`/`vlm`/`vision`은 호환용 별칭이다. 기본값은 멀티모달 `openai-compatible` · `gpt-6-luna`, 유사도는 `GEUGEO_AI_SIMILARITY_PROVIDER=local-clip`(사전학습 CLIP `ViT-B-32`/`laion2b_s34b_b79k` + YOLOE `yoloe-11s-seg.pt`, 별도 학습 없음). `OPENAI_API_KEY`는 서버 `.env` 전용이고 역할별 설정은 `.env.example`에 있다. 환경변수 변경 후에는 서버를 재시작해야 한다. `gpt-6-luna`는 `temperature`를 거부하므로 요청에서 보내지 않는다.

프롬프트는 `backend/prompts/`에서 코드 수정 없이 갱신할 수 있다. `GET /api/ai/status`는 키 값을 노출하지 않고 가용성만 보고한다. `POST /api/ai/search/prepare`는 combined/image/context 계획과 필터를 돌려준다. `POST /api/ai/vision/match-public`은 공개 기관 사진과 설명을 대조해 0~100 점수를 반환한다. LangGraph는 사진 없으면 LLM만, 사진 있으면 VLM 설명 → joint 멀티모달을 호출하고, 로컬 임베딩이 성공하면 폴백을 생략한다. 크롭은 객체 ≥2개 또는 종류 ≥2가지일 때만 수행하며 VLM census가 게이팅을 보강한다.

AI 안내·동의는 팝업이 아니라 `/lost-found` 하단 요약으로 처리한다. 실패 시 원문 검색으로 폴백한다. 직접 찾기는 점수 재정렬 없이 공개 API 순서를 유지한다. 유사도 점수는 동일 실물·소유권·회수 보장이 아니다. 전체 이관 상태와 실측 수치는 `../vision_search_planning/14_코덱스_이관_핸드오프.md`를 참조한다.

실검색 평가: `.\.venv\Scripts\python.exe scripts\eval_visual_search.py`(결과는 `data/eval/`, gitignored). 이관 시점 백엔드 pytest **97개 통과**, 이미지 R@1 **1.000**.

## 엔드포인트

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | `/api/auth/signup` | `{email, password, nickname?, recoveryQuestion, recoveryAnswer}` 가입 후 세션 쿠키 발급 |
| POST | `/api/auth/login` | `{email, password}` 로그인 후 세션 쿠키 발급 |
| GET | `/api/auth/me` | 현재 로그인 사용자. 미로그인이면 401 |
| POST | `/api/auth/logout` | 서버 세션 삭제 + 쿠키 삭제 |
| GET | `/api/auth/recovery-questions` | 보안 질문 목록 |
| POST | `/api/auth/find-email` | `{nickname, recoveryQuestion, recoveryAnswer}` → `{emails}` |
| POST | `/api/auth/reset-password` | `{email, recoveryQuestion, recoveryAnswer, newPassword}` → 비밀번호 변경·기존 세션 종료 |
| POST | `/api/auth/kakao/start` | `{returnTo}` → 카카오 인가 URL과 `state` 쿠키 |
| POST | `/api/auth/kakao/callback` | `{code, state}` → 토큰 교환·사용자 조회·세션 발급 |
| POST | `/api/lostfound/search` | `{keyword, page?, rows?, hints?}` → 경찰서·포털기관 습득물 통합 검색 |
| POST | `/api/lostfound/browse` | 공식 코드표 필터로 전체 스캔, 건수·페이지 재계산(공개 순서 유지) |
| GET | `/api/lostfound/map-config` | Kakao **JavaScript 키만** 전달(REST/서비스키는 서버 전용) |
| POST | `/api/lostfound/geocode` · `/api/lostfound/route` | 보관장소 좌표·길안내(서버 REST 키 사용) |
| GET | `/api/lostfound/{source}/{atcId}/{fdSn}` | 선택한 습득물 1건 상세 + 보관장소 좌표·카카오맵 링크 |
| GET | `/api/ai/status` · POST `/api/ai/search/prepare` · `/api/ai/vision/match-public` | AI 상태·조건 분석·공개 사진/설명 대조(키 값 비노출) |
| GET | `/api/health` · `/health` | 상태 확인(같은 응답, `/health`는 스키마 제외 별칭) |

## 보안 메모

- 비밀번호와 보안 질문 답변은 PBKDF2-HMAC-SHA256(200,000회, salt 16바이트)로 해싱한다. 평문은 저장하지 않는다. 답변은 공백·대소문자를 정규화해 검증한다.
- 비밀번호 재설정은 해당 사용자의 모든 세션을 삭제하므로 기존 로그인은 종료된다.
- 세션 토큰은 `secrets.token_urlsafe(32)`로 만들고 **해시만 DB에 저장**한다. 브라우저에는 HttpOnly·SameSite=Lax 쿠키로 전달한다.
- 카카오 `state`는 httponly 쿠키 + DB 기록으로 검증하고, 콜백에서 일회용으로 삭제한다.
- `Origin` 헤더를 검사하고 CORS 출처를 `.env`의 `GEUGEO_ALLOWED_ORIGINS`로 제한한다.
- `client_secret`과 REST API 키는 서버에서만 쓴다. 프론트엔드에는 `VITE_KAKAO_*` 변수가 없다.
- 카카오 콘솔의 **앱 > 플랫폼 키 > REST API 키 > 클라이언트 시크릿**에서 발급된 값을 `.env`의 `KAKAO_CLIENT_SECRET`에 넣어야 토큰 교환이 된다. 비어 있으면 카카오가 `KOE010(invalid_client)`을 반환한다. 값을 바꾼 뒤에는 서버를 재시작해야 적용된다.
- DB는 `backend/data/app.db`(git 제외)다. **로그인 상태의 ‘찾은 기록’·‘사진 등록해 두기’ 항목만 계정에 저장**하고, F1/F2 검색 입력·참고 사진·갤러리 원본은 브라우저에만 둔다.
- 경찰청 서비스키도 `.env`의 `POLICE_SERVICE_KEY`에만 둔다. **디코딩된 키**를 넣어야 한다(인코딩된 키를 그대로 넣으면 이중 인코딩으로 인증 실패). 브라우저 번들에는 절대 넣지 않는다.
- 경찰청 API는 XML만 지원한다. 경찰서(`LosfundInfoInqireService`)와 포털기관(`LosPtfundInfoInqireService`)을 모두 조회한다. 목록 검색·선택 건 상세 외에 공식 코드표 필터 API(`getLosfundInfoAccToClAreaPd`/`getPtLosfundInfoAccToClAreaPd`)를 분류·지역·색상·기간 필터에 사용한다. 코드 없는 값은 기존 텍스트 필터로 폴백한다.
- 검색 결과는 `lostfound_cache`에 5분, 상세는 24시간, 카카오 지오코딩 결과는 `geo_cache`에 30일 캐시한다. 캐시 키에 사용자 ID는 넣지 않는다.
- 카카오맵은 서버에서 보관장소를 지오코딩해 좌표와 `map.kakao.com/link/map/...` 링크만 반환한다. JavaScript 키를 브라우저에 노출하지 않는다.
- 오류 신고는 `bug_reports` 테이블에 저장한다. 운영자는 SQLite 또는 Turso의 권한 있는 SQL 콘솔에서 아래 쿼리로 최신 신고를 확인할 수 있다. `events_json`의 `secondsAgo`는 신고 창을 연 시점 기준이다.

```sql
SELECT id, datetime(created_at, 'unixepoch') AS received_utc, description, events_json
FROM bug_reports ORDER BY created_at DESC LIMIT 50;
```
