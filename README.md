# kr-doc-polish (한국어 문서 AI 말투 제거 · 의미 보존 검증 스킬)

AI가 작성한 한국어 문서(기획서, 기술 블로그, 보고서, README 등)에서 반복되는 상투어와 기계적인 문장 구조를 정리해 주는 에이전트 스킬입니다.

단어를 일괄 치환하는 방식 대신, 문제가 몰려 있는 구간만 진단하고 원문의 숫자, 코드, 조건 표현은 그대로 유지하도록 만들었습니다. 별도 패키지 설치 없이 Node.js 20 이상에서 바로 돌아갑니다.

## 설치 및 실행

### 에이전트 스킬로 설치

가장 간단한 방법은 `skills` CLI로 설치하는 것입니다. 사용 중인 AI 툴(Antigravity, Claude Code, Codex, Cursor 등) 경로에 맞춰 자동으로 설치되며 중첩 `.git` 폴더가 남지 않습니다.

```bash
# 권장: 한 줄 설치
npx skills add usr-sbin/kr-doc-polish

# 모든 프로젝트에서 전역으로 쓰려면
npx skills add usr-sbin/kr-doc-polish -g
```

수동으로 클론해서 넣고 싶다면 사용 중인 에이전트 폴더에 바로 받을 수 있습니다.

```bash
# Antigravity / Codex / Agent Skills 표준 경로
git clone https://github.com/usr-sbin/kr-doc-polish.git .agents/skills/kr-doc-polish

# Claude Code 경로
git clone https://github.com/usr-sbin/kr-doc-polish.git .claude/skills/kr-doc-polish

# Cursor 경로
git clone https://github.com/usr-sbin/kr-doc-polish.git .cursor/skills/kr-doc-polish
```

설치 후에는 사용 중인 AI 툴의 호출 기호로 바로 불러오거나, 자연어로 문서 퇴고를 요청하면 자동으로 적용됩니다.

| AI 툴 | 직접 호출 | 예시 프롬프트 |
| :--- | :--- | :--- |
| Antigravity | `/kr-doc-polish` | `/kr-doc-polish docs/proposal.md 다듬고 원본이랑 비교해줘` |
| Claude Code | `/kr-doc-polish` | `/kr-doc-polish README.md 한국어 AI 티 빼줘` |
| Codex | `$kr-doc-polish` | `$kr-doc-polish blog-draft.md light 모드로 퇴고해줘` |
| Cursor | `/kr-doc-polish` | `/kr-doc-polish 이 기획서 자연스럽게 다듬어줘` |

모든 프로젝트에서 공통으로 쓰려면 프로젝트 폴더 대신 전역 스킬 경로(`~/.agents/skills/kr-doc-polish` 또는 `~/.claude/skills/kr-doc-polish`)에 클론해 두면 됩니다.

### 실행 결과 예시

`verify_edit.mjs --format markdown`을 돌리면 수정된 구간만 추려서 원본과 바로 대조해 줍니다.

```markdown
## 원본 vs 수정본 비교

- 검증 결과: **PASS** (light 모드) | 경고 5 → 0 | 상투어 18 → 0 | 모달리티 보존율 85% | [확인 필요] 2개

### 변경 1 (L5~L6)
- **원본**:
  > 오늘날 빠르게 변화하는 소프트웨어 개발 환경에서 안정적인 응답 속도를 확보하는 것은 매우 중요합니다.
  > 먼저 현재 서비스의 조회 병목 현상을 살펴보겠습니다.
- **수정본**: *(삭제)*

### 변경 3 (L13~L14)
- **원본**:
  > `Redis` 캐싱(TTL 6시간)을 통해 시스템의 전반적인 성능을 효과적으로 향상시키고 사용자에게 다양한 혁신적인 경험을 제공할 수 있도록 돕습니다.
- **수정본**:
  > `Redis` 캐싱(TTL 6시간)을 적용하면 반복 조회 시 외부 API 호출을 줄여 응답 지연을 낮출 수 있습니다. `[확인 필요: 목표 p95 응답 시간 및 캐시 적중률 기준]`
```

### 스크립트만 직접 실행하기

```bash
# 문서 진단 (프로필 자동 판별)
node scripts/analyze_doc.mjs path/to/doc.md

# 프로필 직접 지정 (tech-spec | business-doc | tech-blog | general)
node scripts/analyze_doc.mjs --profile tech-blog path/to/post.md

# 수정본 검증 + 변경 구간별 원본 vs 수정본 비교 출력
node scripts/verify_edit.mjs original.md edited.md --mode light --format markdown

# Git 스타일 라인 diff만 보고 싶을 때
node scripts/verify_edit.mjs original.md edited.md --format diff

# 전체 테스트 실행
npm test
```

## 동작 방식

`"중요합니다"`를 무조건 `"핵심입니다"`로 바꾸면 그 단어가 문서에 도배되면서 또 다른 AI 어투가 생깁니다. 그래서 검사와 수정을 두 단계로 나눴습니다.

먼저 `scripts/analyze_doc.mjs`가 문서를 읽어 문제가 뭉쳐 있는 위치만 JSON으로 뽑아냅니다. 한두 번 자연스럽게 쓴 표현이나 코드 블록, 표, 인용문, API 파라미터 목록, 짧은 개조식 메모는 건드리지 않습니다.

에이전트가 `SKILL.md` 규칙에 따라 문서를 다듬고 나면, `scripts/verify_edit.mjs`가 원문과 수정본을 대조해 `PASS`, `WARNING`, `ERROR` 3단계로 판정합니다. 숫자나 코드 블록, 링크, 표 구조, 조건과 의무 표현이 변질되지 않았는지 확인하고, 문제가 발견된 변경 구간에는 해당 구간에 해당하는 `[검토 필요]` 또는 `[참고 경고]` 사유만 분리해 붙이며 바뀐 숫자·조건 표현을 문장 안에서 굵게 강조해 보여줍니다.

## 검사 항목

### 1. 사전 진단 (`analyze_doc.mjs`)

| 코드 | 확인하는 내용 | 예외 기준 |
| :--- | :--- | :--- |
| `CLICHE_CLUSTER` | `~을 통해/통한`, `효과적인`, `엄격히 준수`, `쾌적한 사용자 경험` 등 상투어 밀집 | 1,000자당 4회 이상, 총 4회 이상일 때만 경고 |
| `SHELL_INTRO` / `SHELL_OUTRO` | `"오늘날 빠르게 변화하는..."`, `"결론적으로 큰 가치를..."` 같은 빈 도입/마무리 | 문서 첫 2줄, 마지막 2줄 산문만 확인 |
| `CLOSING_ECHO` | `마무리`나 `결론` 섹션에서 앞 본문의 수치와 용어를 그대로 다시 읊는 경우 | 4개 이상(60% 이상) 중복 시 경고 |
| `LONG_SENTENCE_WALL` | 공백 제외 평균 55자 이상으로 긴 복문이 이어지는 경우 | 짧은 문서나 개조식 문서 제외 |
| `ANTITHESIS_CLICHE` | `"단순히 A가 아니라 B"`, `"A 자체보다 B"` 구문 반복 | 2회 이상 반복 시 경고 |
| `ABSTRACT_TRIAD` | `"성능, 확장성, 보안성"` 같은 추상 명사 3단 나열 | - |
| `TEXTBOOK_ENUMERATION` | `첫 번째로`, `두 번째로`, `마지막으로` 식의 교과서 서수 나열 | 3회 이상 반복 시 경고 |
| `TEXTBOOK_MORAL` | `"중요하다는 것을 배웠다"`, `"핵심임을 확인했다"` 같은 일반론 결말 | - |
| `MECHANICAL_BOLD_COLON_LIST` | `- **키워드**: 설명` 형태의 불릿이 4개 이상 연속되는 경우 | `tech-spec` 프로필, API/파라미터 섹션 제외 |
| `REGISTER_MIXING` | 한 문서 안에 `합니다체`, `해요체`, `평서체`가 섞인 경우 | 인용문, 코드 블록, `평서체+개조식` 조합 제외 |

### 2. 사후 의미 보존 검증 (`verify_edit.mjs` v1.7)

| 코드 | 등급 | 확인하는 내용 |
| :--- | :--- | :--- |
| `MISSING_FACT_OR_CODE` | ERROR | 숫자, ASCII·유니코드 음수 부호(`-250만원`, `+3.5%→−3.5%`), 회계 음수 괄호(`(320만원)→320만원`), 단위(`%p` vs `%`, `영업일` vs `일`), 시간대(`KST/UTC`), 중복 숫자의 구간별 변형, 인라인 코드 누락 (`1억 2천만 원 ↔ 120,000,000원`, `1초 ↔ 1,000ms`, `90분 ↔ 1시간 30분`, `09:00 KST ↔ 00:00 UTC`, `2,000KB ↔ 2MB` 같은 동치 환산은 허용). 항목 순서가 바뀌어도 항목명 기준으로 대응하고, 대응이 모호하면 오추정 대신 원문·수정본 수치 목록을 나란히 표시 |
| `CODE_BLOCK_MODIFIED` | ERROR | 펜스 코드 블록 전체 줄 범위(`L시작~L끝`) 기준 내부 설정값 변경, 줄 추가, 블록 누락 (내용이 같은 백틱↔물결표 펜스 변환은 허용) |
| `LINK_TARGET_CHANGED` | ERROR | 인라인, 참조형(`[label][id]`), 자동 링크(`<https://...>`), HTML 링크(`<a href="...">`)의 URL 변경·누락 및 동일 문구 링크의 소속 제목·문맥 간 URL 교환 |
| `TABLE_INTEGRITY_ERROR` | ERROR | Markdown 표 전체 삭제, 서로 다른 표 사이의 셀·행 교환, `(행, 열) → 셀 값` 관계 깨짐 (데이터를 그대로 유지한 1표→2표 분리는 허용) |
| `NUMBER_CONTEXT_SWAP` / `CODE_CONTEXT_SWAP` | ERROR | 숫자, 날짜, 코드 값의 대상 뒤바뀜 (`평일 30명/주말 50명`, `6월 10일/20일`, `기본값 false/true`) |
| `BOUND_OR_POLARITY_FLIP` | ERROR | 상한·하한 및 경계 조건 변경·삭제 (`최대↔최소`, `이상↔초과`, `최대 30명→30명`), 배수↔증감 혼동(`150%로 증가↔150% 증가`), 긍정·부정·상태·양화 반전 (`가능↔가능하지 않다`, `VAT 별도↔포함`, `있으면↔없으면`, `늦은 날↔이른 날`, `한 곳이라도↔모두`, `정상이다→지연될 수 있다`). 동치 표현(`최대 30명 ↔ 30명 이하/까지만/넘지 않는다`, `500건을 초과할 ↔ 넘을`)은 허용 |
| `OBLIGATION_OR_LOGIC_DRIFT` | ERROR | 의무·금지·면제 조항 전체 삭제, 의무 약화(`알려야 한다→알릴 수 있다`), 면제↔금지 반전, AND↔OR 변경, 처리 순서 역전, 기산일·기준 시점(`탈퇴일부터→가입일부터`, `다음 날부터→당일부터`), 책임 당사자 반전(`판매자→구매자`), 분모·분자 계산 기준 변경, 반복 주기(`매월→매년`), 적용 단위(`파일당→메일당`), 배타 권한(`관리자만`, 단 `성인만 ↔ 성인으로 한정한다` 허용), 병렬 대상 누락 |
| `MODALITY_DRIFT` | ERROR | 유보·조건 표현의 단정화 (`지연될 수 있다→지연된다`, 동일 문단 내 개별 문장 유보 소실 및 대상 변경). `추정된다↔보인다`, `가능성이 있다↔여지가 있다` 같은 동의어는 허용 |
| `TAG_SPAM` / `REPLACEMENT_TIC_SPIKE` | ERROR | `[확인 필요]` 태그 5개 초과 남발 또는 특정 치환어 반복으로 인한 2차 AI 어투 |
| `LIGHT_MODE_HEADING_CHANGE` | WARNING | `light` 모드에서 제목 보존율이 75% 미만으로 떨어진 경우 (중복 제목도 실제 바뀐 줄 번호만 추적, 종료 코드 0) |
| `BOUND_CONDITION_ADDED` / `UNVERIFIED_FACT_ADDED` / `MODALITY_ADDED` | WARNING | 구간별 출현 횟수 기준으로 원문에 없던 경계 조건(`30명→최대 30명`), 새 수치·시간대 팩트(기존 수치 변경 ERROR와 한 구간에 혼재해도 분리 표시), 단정 문장에 새로 추가된 유보 표현을 문맥 확인 대상으로 표시 (종료 코드 0) |

## 테스트 구성

`npm test`로 총 125개의 자동 테스트(순열 72조합 포함)를 실행합니다.

- `tests/run_tests.mjs` (25건): 실제 GPT·Gemini 초안 6편, 정상 보고서·API 명세서·짧은 PR 오탐 가드, 악성 수정본, 중복 제목 위치 추적, 복수 구간 코드 블록 및 개별 사유 분리, 문맥 검토 WARNING, 변경 토큰 강조 검증
- `tests/benchmark_36.test.mjs` (36건): 18개 실무 상황별 의미 유지·의미 변경 쌍 검증 (음수 부호, `%p`, 의무, AND/OR, 날짜 스왑, 기산일, 주기, 코드 기본값 등)
- `tests/benchmark_42.test.mjs` (42건): 코드 블록 변조, 링크 URL 변경, 표 열 제목 교환, 영업일·시간대, 의무 면제↔금지, 승인 순서, 중복 제목 WARNING 및 구간별 `[검토 필요]` 표시 검증
- `tests/adversarial_v16.test.mjs` (14건): 참조형·자동 링크, 동일 URL 구간 정확도, 유니코드 음수 부호(`−`), 표 삭제 및 다중 표 값 교환, 중복 숫자 구간별 ERROR/WARNING 분리, 책임 주체·기산 시점·조건 반전, `90분 ↔ 1시간 30분` 및 배타 동의어 오탐 가드 검증
- `tests/permutations_v17.test.mjs` (8건): 4항목 24순열 숫자 대응·24순열 동일 문구 링크 교환, 기존 값 변경+신규 추가 동시 판정, 필수 조항 전체 삭제, VAT·회계 괄호·분모·배수/증감·HTML 링크, 금액·UTC 환산·표 분리·물결표 코드 블록 오탐 가드 검증

## 한계

- 형태소 분석기 없이 정규식과 한글 종성 규칙으로만 동작합니다. 가벼운 대신 문맥에 따라 판단해야 하는 미묘한 비문이나 복합 논리 오류까지 완벽히 잡아내지는 못하므로, 자동 검증과 변경 구간 비교 출력을 함께 확인하는 용도로 설계했습니다.
- 브랜드 톤에 맞춘 카피라이팅 도구가 아니라, 실무 문서에서 AI 초안 티와 과교정을 줄이는 데 초점을 두고 있습니다.

## 디렉터리 구조

```text
kr-doc-polish/
├── SKILL.md                         # 에이전트 지시서
├── references/
│   ├── profiles-and-invariants.md   # 문서 유형별 기준 및 보존 규칙
│   └── rewrite-patterns.md          # 문장 구조 수정 예시
├── scripts/
│   ├── analyze_doc.mjs              # 한국어 문서 진단 스크립트
│   └── verify_edit.mjs              # 수정본 의미 보존 검증 및 비교 스크립트
└── tests/
    ├── fixtures/                    # 테스트용 샘플 문서 14종
    ├── run_tests.mjs                # 기본 진단·검증 테스트 (25건)
    ├── benchmark_36.test.mjs        # 실무 의미 보존 벤치마크 (36건)
    ├── benchmark_42.test.mjs        # 고급 구조·WARNING·구간 표시 벤치마크 (42건)
    ├── adversarial_v16.test.mjs     # 공격적 회귀·동일 URL·다중 표·시간 환산 테스트 (14건)
    └── permutations_v17.test.mjs    # 24순열 숫자/링크 대응·조항 삭제·금액/UTC 환산 테스트 (8건)
```

## License

MIT
