# 다시찾다. 검색 개발 절차

적용 범위는 DATA-002, AI-QUALITY, SEARCH, API 및 기존 검색 기능 복구다. 최신 사용자 지시와 [AGENTS.md](AGENTS.md)의 제품·개인정보 정책을 따른다. 기준 저장소는 `hamhj7694/Where-is-that`다.

[검색 개선 현황과 이슈별 다음 작업](docs/search-status.md) · [단계별 회귀 시험](docs/search-stages-20261227.md)

## 재사용 순서

1. 현재 작업 트리에 남아 있는 정상 함수·모듈을 먼저 찾는다. 과거 코드가 필요하면 해당 기능을 검증한 커밋의 함수·모듈을 그대로 쓸 수 있는지 확인한다.
2. 의존성·모델·API 계약을 확인한 독립 파일은 파일 단위로 가져올 수 있다.
3. 현재 구현과 계약이 다른 경우 필요한 함수나 구간만 선별 병합한다.
4. 데이터 형식이나 실행 환경 차이는 필요한 호환 어댑터에서 해결한다.
5. 기존 구현으로 목표를 충족할 수 없을 때 새 코드를 작성하고, 해결되지 않은 차이를 기록한다.

과거 전체 백엔드를 일괄 교체하지 않는다. 비교에는 우선 읽기 전용 `git show` 및 `git diff`를 쓰며, 실행 분리가 필요하면 별도 작업 디렉터리나 격리된 Git worktree를 사용한다. 기존 브랜치, 미커밋 파일 및 사용자 데이터는 보존한다.

## 단계별 확인

| 단계 | 수행할 작업 |
|---|---|
| BASELINE | 현재 로컬 코드, 브랜치·HEAD·작업 트리, 재현 증상을 기록한다. 기존 감사·실측 자료에서 기능별 기준 커밋을 고른다. 함수·클래스·프롬프트·가중치·의존성 및 API의 입력과 응답을 확인한다. |
| CHECKPOINT | 대상 파일과 기존 사용자 변경을 구분한다. 이식 범위, 되돌릴 변경 단위, A/B/C 평가 자료와 통과 기준을 먼저 기록한다. |
| IMPLEMENT | 검증한 함수·파일부터 재사용한다. 성격이 다른 변경은 독립적으로 적용한다. 운영 요청과 저장·개인정보 계약은 최신 구현을 따르며 필요한 어댑터를 분리한다. |
| TEST | 같은 검색어·사진·후보·평가 기준으로 A는 과거, B는 현재, C는 개선 구현을 비교한다. 모델·가중치·전처리·필터·캐시 상태 차이를 기록한다. 실제 추론, 통제 응답, 코드 검토를 각각 명시한다. |
| REGRESSION | BLACK/WHITE 화면과 모션, 계정별 격리, F1 기기 내 처리, F2 참고 사진 임시 처리, F1/F3에서 F2로의 연결, 기록·북마크, 공개 후보 전체 설명 비교를 확인한다. 첫 결과 표시, 다음 후보 누적, 자동 순위·탐색 위치 보호, 스크롤·포커스 복원, 새 검색의 이전 응답 차단, 중단·재시도를 검증한다. |
| GATE | 정답 후보 수집률과 순위 품질을 별도로 판단한다. 정확도, 첫 관련 결과 시간, 호출량, 개인정보 및 기존 UI의 회귀를 확인한다. 이식 후 결함은 해당 변경만 되돌리거나 분리한다. |
| RECORD | 출처 SHA, 파일·함수·프롬프트, 그대로 옮긴 코드, 수정한 부분, 신규 코드의 이유, A/B/C 결과, 최신 기능 검증, 제한·미검증과 되돌리는 방법을 남긴다. |
| NEXT | 완료한 범위와 남은 과제를 업데이트한다. 승인되지 않은 외부 AI·웹 참고 경로의 실행, Git 커밋·푸시, 데이터 이전·삭제, 개인정보 정책 변경 및 운영 배포는 기존 승인 규칙을 따른다. |

같은 가중치로 실행할 수 없는 과거 모델 또는 서비스는 코드 검토로 표시한다. 예전 외부 모델을 승인 없이 호출하거나 그 결과를 오프라인 폴백의 점수로 대체하지 않는다. 같은 입력 자료라도 모델이나 모집단이 다르면 수치를 직접 비교하기 어려운 이유를 남긴다.

## 실제 웹 검색의 비교 검증

1. 먼저 사용자가 지정한 시작 화면과 입력 방식에서 재현한다. 보고서에 실제 URL·백엔드·커밋·작업 트리와 사용한 공개 목록을 기록한다.
2. 과거·현재·수정판에 같은 고정 후보, 사진, 필터를 공급한다. 기본 검색 범위 비교와 동일 작업량 비교를 나눠 기록하고 실시간 공개 목록 실측을 구분한다. 관리번호와 평가 질의는 테스트에만 둔다.
3. 첫 관련 카드, 첫 관련 사진 카드, 후보 수집 종료, 사진 비교 종료, 화면 종료 시간을 구분한다. 미실행·실패·자연 종료를 구분하고, 콜드·웜과 후보 수 및 실제 모델 호출을 함께 기록한다.
4. UI에서 검색창 제출, 채널별 실제 카드, 추가 후보, 상세 복귀, 진행 표시를 확인한다. 비교 지연은 API·모델·브라우저 렌더링 단계에서 위치를 확인한 후 수정한다.
5. 설계 우선 요청에는 구현 전에 원인 가설과 이미 확인된 증거, 단계별 변경, 회귀 조건을 사용자에게 제시한다. 범위가 재현되면 해당 단계부터 수정하고 같은 자료에서 다시 검수한다.

축소 체크아웃에서 아래의 검수 문서 링크가 열리지 않으면 동일 저장소의 전체 로컬 체크아웃 또는 기록된 커밋에서 문서를 읽고 실제 출처를 남긴다. 소스와 보고서가 다른 시점을 가리키면 실행한 소스를 기준으로 판정한다.

## 기능별 기준 커밋과 재사용 지점

| 기준 커밋 | 과거 코드에서 확인한 기능 | 현재의 재사용 판단 |
|---|---|---|
| `b2fde8b` | `backend/app/ai_pipeline.py`의 `prepare_search`, `rank_candidates`, `match_visual_features`. `backend/prompts/interpret_search.txt`, `compare_candidates.txt`, `match_visual_features.txt`와 구형 임베딩 호출 계약. | 문장·사진·설명 입력과 판정 형식 비교에 사용한다. 실제 경로는 `search_intent.clues_for`와 `local_reference_rank.rank_reference_batch`를 먼저 확인한다. 구형 외부 요청은 현재 정책으로 제한된다. |
| `043fce2` | `backend/app/local_vision.py`의 CLIP 이미지·텍스트 임베딩과 코사인 비교, YOLOE 크롭 및 `backend/app/ai_graph.py`의 모델 분기. | 현재 `embed_image`와 `_cosine`의 함수 구문이 같다. 최신 모델 로딩과 배치 처리, 비영속 참고 벡터 경로를 사용한다. 그래프 분기는 소비하는 서비스와 정책을 확인한 뒤 판단한다. |
| `4544d74` | `local_vision.py`의 `needs_crop`, `crop_target`과 `ai_graph.py`의 `_visual_census`, `backend/prompts/crop_census.txt`. | 세 함수 구문이 현재 코드에 남아 있다. `crop_target`의 전체 사진 복귀를 재사용한다. 사용자의 수동 크롭과 공개 사진의 선택적 자동 크롭을 구분하고, 외부 VLM 분기는 현재 실행 권한을 따른다. |
| `82270ed` | `local_vision.py` 텍스트 프롬프트와 점수 보정, `ai_graph.py`의 낮은 신뢰도 판단, `backend/scripts/eval_visual_search.py`의 `_rank`, `_aggregate`, `_run_variant`. | 과거 평가용 점수와 테스트 사례를 찾아 최신 동일 입력과 비교하는 기준으로 쓴다. 새 모델의 임계값은 평가 후 결정한다. |
| `aa78587` | `backend/app/web_reference.py`의 `lookup`, `enrich`, `ai_graph.py`의 낮은 점수 폴백. `main.py`의 조회 작업과 시각 후보 선별. | 외부 웹 경로는 코드 수준 참고로 둔다. 현재 허용된 공개 단서와 기간 수집을 사용하며, 과거 조기 종료가 최신의 추가 후보 탐색을 생략하지 않는지 점검한다. |
| `960dd30` | `backend/app/main.py`의 `_rank_browse_result`, `police_api.py`의 `_term_matches`, `text_signal_score`, 제목과 공개 기록 순위. | `_term_matches`의 구문이 같다. 순위는 최신 설명·비고·습득 장소 근거와 채널별 정렬이 유지되도록 선별한다. |
| `7fd5d26` | `backend/app/name_terms.py`의 `is_person_name`, `without_person_names`, `strip_person_names`. `DirectSearchPage.tsx`의 `priorScoresForSearch`. | 이름을 사진·웹 확장으로 보내지 않는 규칙을 우선 재사용한다. 현재 `without_person_names`와 `strip_person_names`의 함수 구문이 같다. 점수 재사용은 최신 검색 ID·범위·조건에 묶는다. |
| `60dcbc7` | `backend/app/public_photo_api.py`의 `_public_photo_url`, `_fingerprint`, 공개 사진 처리. `backend/app/main.py`의 `_restore_visual_scores`와 직접 찾기 작업 API. | 공개 사진 URL 검사와 지문 함수 구문이 현재 코드에 남아 있다. 중복 사진과 서로 다른 공개 기록을 구분하며, 최신 커서·누적 결과·실패 복구를 함께 사용한다. 참고 사진은 공개 사진 요청의 입력에서 제외한다. |
| `ef0e40b` | `backend/app/search_period.py`의 `resolve_period`, `category_priority`. `police_api.py`의 기간·후보 수집. `backend/app/gallery_rank.py`의 `rank_gallery_batch`와 결과 결합. | 기간 파싱 함수들과 `order_period_photos`의 구문이 현재 코드와 같다. 이전 프록시·기록·외부 문장 해석 경로를 함께 옮기지 않는다. 현재 기기 분석과 계정별 기록·후보 보호 위에 정렬 함수를 이식할 수 있는지 확인한다. |

함수 비교는 로컬 Git의 해당 SHA와 현재 작업 트리에서 Python 구문 구조를 대조한 결과다. 모듈의 상수, 호출 대상, 가중치와 정책이 달라지면 동일 함수도 실행 결과가 달라질 수 있다. 기준 HEAD는 `259f09172cc00cfbef9393acacfb4aa771757da4`이고 이후 로컬 변경을 현재 구현으로 읽었다. 과거 흐름은 [HISTORICAL_SEARCH_AUDIT.md](design_packages/implementation_results/runs/2026-12-01_SEARCH_CORE_001/HISTORICAL_SEARCH_AUDIT.md)에 정리돼 있다.

## DATA-002와 기존 실측 자료

- Python을 브라우저에서 직접 쓸 수 없으면 기간 파싱, 필드 계약, 코사인·채널별 결합, 동일 파일 우선 등 이식할 알고리즘과 테스트 벡터를 먼저 정한다. 모델 버전·가중치·토크나이저·이미지 전처리·벡터 정규화·실제 검색 순위를 함께 검증한다. 호환이 입증되기 전에는 브라우저·네이티브 또는 서로 다른 모델의 벡터를 섞지 않는다. 모델별 인덱스 구분과 기존 Worker 실험 계획을 따른다. [DATA-002 모델 결정](design_packages/implementation_results/runs/2026-12-01_DATA002_EXP/DATA002_MODEL_DECISION.md)
- 이전 F1 합성 홀드아웃 한국어 37건에서 Hit@5는 과거 `259f091` 오프라인 폴백 75.7%, 당시 SEARCH-CORE-001 기준 83.8%, 복구 후 83.8%였다. Recall@5는 각각 44.0%, 47.8%, 47.8%였다. 이 실측은 아홉 커밋 각각이나 외부 LLM 경로의 품질을 판정하는 자료로 쓰지 않는다. [검색 품질 비교](design_packages/implementation_results/runs/2026-12-01_SEARCH_CORE_RECOVERY/IMPLEMENTATION_REPORT.md)
- DATA-003의 별도 F2 기기 내 실측은 합성 정답 사례 5건에서 Hit@1과 Hit@5 각각 4/5, Recall@5 65%, MRR 0.80이었다. 개발용 5181 경로의 결과다. 운영 API 수집률, 실물 사진·브라우저 배포 엔진 성능은 후속 검증 범위다. [DATA-003 검증 자료](design_packages/implementation_results/runs/2026-12-01_DATA003_RECOVERY/QA_RESULTS.json)

## 공개 검색의 완료와 복구

- 페이지 커서는 받은 응답의 실제 범위로 전진하고, 자동 탐색은 회차 예산이나 범위 불일치에서 멈춘다. 남은 범위는 이어서 확인할 수 있도록 표시한다.
- 완료·생략·대상 없음·최종 실패·중단을 각각 기록한다. 늦은 응답은 이전 세션에 남기고, 사진 재시도에 목록 API나 이미 성공한 분석을 다시 실행하지 않는다. 테스트에 확인한 요청 수, 부분 결과, 실패 종류, 종료 이후 네트워크 정리를 남긴다.
