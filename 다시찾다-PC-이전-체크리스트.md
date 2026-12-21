# 다시찾다. 새 PC로 작업 옮기기

Windows PowerShell 기준 · [GitHub main](https://github.com/hamhj7694/Where-is-that/tree/main) · 확인한 버전 [4679509](https://github.com/hamhj7694/Where-is-that/commit/4679509e144294877b69f8522da166398b999528)

이미 백업을 마쳤다면 **2단계부터** 시작한다. 로컬 개발에는 2~3단계만 필요하다. 이 문서에는 실제 API 키와 데이터베이스가 들어 있지 않다.

## 1. 기존 PC를 초기화하기 전에

- [ ] 기존 PC에서 실제로 사용한 프로젝트의 `backend\.env`를 암호화된 외부 저장소나 비밀번호 관리자의 보안 파일로 보관한다. 다른 기기에서 백업을 열 수 있는지 확인한다. 파일 안에 실제로 유효한 키가 있는지는 별도 확인이 필요하다.
- [ ] GitHub, Vercel의 기존 `dasichatda` 프로젝트, Turso 관리 경로, 공공데이터포털, 카카오디벨로퍼스에 새 기기에서도 로그인할 수 있도록 2단계 인증 수단과 복구 방법을 확인한다.
- [ ] 로컬 데이터가 필요하다면 서버를 정상 종료하고 `backend\data\`를 별도로 보관한다. 프로젝트 폴더가 여러 개라면 각 폴더의 SQLite 파일, 선택형 모델과 평가 자료를 확인한다. 개발용 DB끼리 덮어쓰거나 운영 DB에 합치지 않는다.
- [ ] 갤러리 사진 원본과 보존할 테스트 자료를 옮긴다. [사진 처리 안내](https://dasichatda.vercel.app/privacy)에 따르면 검색 기록, 북마크, 갤러리 분석 정보는 브라우저별로 관리한다. 꼭 필요한 기록은 초기화 전 별도 보관하고 새 PC에서 사진 폴더를 다시 연결한다. 운영 계정에 직접 등록한 보관함 항목은 같은 계정으로 확인한다.
- [ ] GitHub 저장소는 공개다. 키, DB, 브라우저 세션, Vercel 로그인 토큰을 커밋하거나 이슈에 붙이지 않는다. `.venv`, `node_modules`, `.vercel-stage`는 재구성할 수 있다.

## 2. 새 PC에서 준비하기

Git, Node.js 24와 npm, Python 3.12와 Windows Python 런처를 준비한다. 아래 명령은 새 폴더에서 시작한다.

```powershell
git clone --branch main https://github.com/hamhj7694/Where-is-that.git
Set-Location -LiteralPath .\Where-is-that
git log -1 --oneline
npm.cmd --prefix frontend ci
py -3.12 -m venv backend\.venv
.\backend\.venv\Scripts\python.exe -m pip install "fastapi>=0.115,<1" "uvicorn>=0.30,<1" "httpx>=0.27,<1" "python-dotenv>=1,<2" "pillow>=11,<14" "langgraph>=1.2,<2" "pytest>=8"
if (-not (Test-Path -LiteralPath backend\.env)) {
    Copy-Item -LiteralPath backend\.env.example -Destination backend\.env
}
git check-ignore -v backend/.env
```

위 설치는 브라우저 TinyCLIP과 로컬 SQLite를 쓰는 기본 개발용이다. 서버 OpenCLIP·YOLOE까지 개발한다면 `backend/requirements-dev.txt`와 별도 가중치도 확인한다. TinyCLIP과 브라우저 실행 파일 10개는 이미 main에 들어 있다.

## 3. 필요한 값만 복원하기

백업한 파일에서 필요한 항목을 새 `backend\.env`에 옮긴다. 위의 `git check-ignore` 결과에 `backend/.env`가 표시되는지 먼저 확인한다. 프로젝트 루트에는 비밀 파일을 만들지 않는다. 구버전의 AI 옵션·포트 설정은 그대로 복제하지 않는다.

| 사용 기능 | 설정 |
|---|---|
| 실제 경찰청 공개 목록 | `POLICE_SERVICE_KEY`에 공공데이터포털 일반 인증키의 디코딩 값을 사용 |
| 보관 장소와 지도 | `KAKAO_MAP_JAVASCRIPT_KEY`, `KAKAO_MAP_REST_API_KEY`. 별도 지도 키가 비어 있으면 코드가 각각 일반 카카오 키를 사용한다. 해당 앱의 지도 권한과 JS SDK 도메인 등록을 확인한다. |
| 카카오 로그인 개발 시 | `KAKAO_JAVASCRIPT_KEY`, `KAKAO_REST_API_KEY`, 필요한 경우 `KAKAO_CLIENT_SECRET`. `KAKAO_REDIRECT_URI`는 카카오에 등록한 주소와 맞춘다. 기본값은 `http://127.0.0.1:5179/auth/kakao/callback`이다. |
| 외부 생성형 AI | 현재 검색에 `OPENAI_API_KEY`는 불필요하다. |
| 로컬 DB | `TURSO_DATABASE_URL`과 `TURSO_AUTH_TOKEN`은 넣지 않는다. 이 값이 없으면 기본 로컬 DB `backend/data/app.db`를 사용한다. |

브라우저 모델로 개발 서버를 실행하려면 다음 명령을 같은 PowerShell 창에서 실행한다. 브라우저에 노출되는 `VITE_` 설정에는 비밀값을 넣지 않는다.

```powershell
$env:VITE_DATA002_BROWSER_F1 = "1"
$env:VITE_DATA002_BROWSER_F2 = "1"
$env:GEUGEO_LOCAL_VISION_ENABLED = "0"
$env:GEUGEO_YOLOE_ENABLED = "0"
npm.cmd --prefix frontend run dev
```

[개발 웹](http://127.0.0.1:5179/lost-found)과 [서버 상태](http://127.0.0.1:8000/api/health)를 연다. 글만, 사진만, 글과 사진을 함께 넣어 각각 검색한다. 추천·설명·사진 영역의 표시 상태를 확인하고, 보관기관 위치가 검증된 상세 화면에서 지도를 확인한다. 기기 분석 서버는 5181번을 사용한다. 이전 PC의 방문 통계 제외 설정은 새 브라우저에서 필요하면 다시 선택한다.

## 4. 배포나 운영 통계가 필요할 때만

PC 변경으로 기존 [운영 사이트](https://dasichatda.vercel.app/)를 다시 배포할 필요는 없다. 기존 Vercel Production에 경찰청·지도 키 3개, Turso 연결 변수 2개, `GEUGEO_METRICS`가 등록된 것을 확인했다. 운영 DB를 개발용으로 연결하지 않는다.

개발 서버를 실행 중이면 새 PowerShell 창에서 저장소 루트로 이동한다. 운영 통계 도구는 Vercel CLI 68.9.0을 사용한다. 아래 명령을 실행하다 팀 식별자를 물으면 Vercel 대시보드의 기존 프로젝트 URL에서 팀에 해당하는 부분을 입력한다. 이 단계는 프로젝트만 연결하며 배포하지 않는다.

```powershell
npm.cmd --prefix frontend run build:release
py -3.12 deploy\vercel\stage.py
npm.cmd install --global vercel@68.9.0
vercel.cmd login
$teamSlug = Read-Host 'Vercel 팀 식별자 (team slug)'
vercel.cmd link --cwd .vercel-stage/upload --scope $teamSlug --project dasichatda
```

기존 프로젝트를 선택하고 로컬로 환경변수를 내려받을 필요는 없다. 운영 통계가 필요하면 아래처럼 전용 의존성을 설치하고 통계 도구를 실행한다.

```powershell
py -3.12 -m pip install --target .vercel-stage\qa-libsql-0111 "libsql==0.1.11"
.\다시찾다-운영통계.cmd
```

참고할 공식 문서는 [Vercel 프로젝트 연결](https://vercel.com/docs/cli/link), [프로젝트 환경변수](https://vercel.com/docs/environment-variables), [GitHub 파일 제외 설정](https://docs.github.com/en/get-started/git-basics/ignoring-files)이다.

## 검증 범위

원격 main과 동일한 커밋에서 앱 소스만 추출했다. 임시 폴더에서 npm 캐시를 사용해 의존성을 설치하고 모델 파일 10개의 해시와 릴리스 빌드를 확인했다. 빌드된 시작 페이지가 운영 배포용 파일과 일치했다. 기존 Python 실행 환경에서 실제 키 없이 새 로컬 DB와 서버 상태 응답 200을 확인했다. 새 PC에서의 패키지 설치, 외부 서비스 재로그인, 키 유효성 및 운영 통계 재연결은 확인 전이다.
