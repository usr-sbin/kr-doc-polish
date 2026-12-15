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

`verify_edit.mjs --mode auto --format markdown`으로 예제 기획서 01과 수정본 08을 대조한 결과의 일부입니다. 문체 경고를 모두 해소해도 바뀐 범위가 크거나 빠진 문장이 있으면 검토를 요청합니다.

```markdown
## 원본 vs 수정본 비교

- 검증 결과: **WARNING** (deep 모드) | 경고 5 → 0 | 상투어 18 → 0 | 모달리티 보존율 85% | [확인 필요] 2개
- 규칙 검사 **WARNING** · 의미 검토 **NOT_CHECKED**
- 어절 변경률 60.5% · 원문 문장 수정률 85.7%
- 진단 유형별 변화 — 해소 5개 · 새로 발생 0개 · 남은 유형 0개

### 변경 1 (L5~L6) [참고 경고]
- **원본**:
  > 오늘날 빠르게 변화하는 소프트웨어 개발 환경에서 안정적인 응답 속도를 확보하는 것은 매우 중요합니다.
  > 먼저 현재 서비스의 조회 병목 현상을 살펴보겠습니다.
- **수정본**: *(삭제)*

### 변경 3 (L13~L14) [참고 경고]
- **원본**:
  > `Redis` 캐싱(TTL 6시간)을 통해 시스템의 전반적인 성능을 효과적으로 향상시키고 사용자에게 다양한 혁신적인 경험을 제공할 수 있도록 돕습니다.
- **수정본**:
  > `Redis` 캐싱(TTL 6시간)을 적용하면 반복 조회 시 외부 API 호출을 줄여 응답 지연을 낮출 수 있습니다. `[확인 필요: 목표 p95 응답 시간 및 캐시 적중률 기준]`
```

### 스크립트만 직접 실행하기

```bash
# 문서 진단 (프로필 자동 판별)
node scripts/analyze_doc.mjs path/to/doc.md

# 프로필 직접 지정 (tech-spec | business-doc | tech-blog | academic | column | general)
node scripts/analyze_doc.mjs --profile tech-blog path/to/post.md

# 수정본 검증 + 변경 구간별 원본 vs 수정본 비교 출력
node scripts/verify_edit.mjs original.md edited.md --mode light --format markdown

# 판정 요약과 줄 단위 diff
node scripts/verify_edit.mjs original.md edited.md --format diff

# 사내 용어와 제품명은 반복 지정 가능
node scripts/verify_edit.mjs original.md edited.md --mode auto --protect 새봄팀 --protect 결솔

# 복원한 문장을 포함한 후보와 재검증 결과를 JSON으로 미리 보기
node scripts/verify_edit.mjs original.md edited.md --restore

# 전체 테스트 실행
npm test
npm run evaluate
```

### 자동 진단과 편집 강도

스킬은 별도 요청이 없으면 `auto`로 검토 범위를 정합니다. CLI에서 검증 모드를 생략하면 기존과 같이 `light`를 사용합니다. `analyze_doc.mjs`의 `recommendation`에서 권장 모드, 검토 경로와 줄 번호를 확인할 수 있습니다. 경고가 없으면 문맥을 한 번 읽고, 문제가 국소적이면 해당 줄부터 수정합니다. 심각한 경고가 여럿이면 섹션별로 검토한 뒤 문서 전체를 대조합니다. `pass`는 규칙에서 경고를 찾지 못했다는 뜻입니다.

| 모드 | 권장 편집 범위 | 어절 변경률 | 원문 문장 수정률 |
| --- | --- | ---: | ---: |
| light | 어색한 표현 위주로 수정하고 제목 유지 | 15% | 40% |
| balanced | 문장을 나누거나 인접 문장의 구조 조정 | 35% | 70% |
| deep | 같은 섹션 안에서 문단 재구성 | 60% | 95% |

두 비율은 본문과 목록에서 계산합니다. 기호를 제외한 어절의 중복 횟수까지 세어 공통 어절 수를 구하고, 더 긴 쪽의 전체 어절 수에서 공통분을 뺀 비율을 표시합니다. 문장 수정률은 수정본에 그대로 남지 않은 원문 문장의 비율입니다. 문장 순서만 바꾼 경우는 제외합니다. 원문이 24어절 이상이고 4문장 이상일 때 어느 한 기준이라도 넘으면 경고합니다. 이 기준은 실사용 평가 전의 초기값이며 사실 보존 검사는 모든 모드에서 같습니다.

### 에이전트와 함께 의미 검토하기

스킬을 통한 윤문에서는 현재 에이전트가 원문과 수정본의 주장을 따로 추출하고 양방향으로 비교합니다. JavaScript가 파일 해시, 문장별 인용, 주체와 대상의 연결, 누락·추가된 주장과 규칙 검사 결과를 대조합니다. 별도 모델을 설치하거나 외부 API를 호출하지 않습니다.

가령 “다온랩은 서비스를 출시했다”에 “자체 개발한”을 넣으면 출시에 더해 개발 주체에 관한 주장이 생깁니다. 에이전트는 두 주장을 분리합니다. 검증기는 원문에 대응하는 주장이 없는 자체 개발 부분을 오류로 표시합니다. [검토 절차와 완성된 JSON 예시](references/semantic-review.md)를 참고하세요.

```bash
# 1. 윤문 전에 원문 근거 양식을 받아 에이전트가 주장을 기록합니다.
node scripts/analyze_doc.mjs original.md --semantic-template

# 2. 최종 수정본이 준비되면 변경 구간 양식을 받습니다.
node scripts/verify_edit.mjs original.md edited.md --semantic-template

# 3. 에이전트가 양식을 채우고 두 방향을 판정한 review.json을 검사합니다.
node scripts/verify_edit.mjs original.md edited.md --semantic-review review.json --require-semantic --mode auto --format markdown
```

양식은 표준 출력으로만 제공됩니다. 두 명령 모두 JSON을 자동으로 채우지 않습니다. 검토 파일은 해당 작업에서 직접 만든 것만 사용하세요. 두 문서 중 하나라도 달라지면 공백과 줄바꿈 변경을 포함해 다시 검토해야 합니다. `--restore`는 이 절차 전에 별도로 실행하세요. 검토와 복원은 동시에 사용할 수 없습니다.

JSON에서 `summary.ruleVerdict`는 규칙 검사만의 결과이고 `verdict`는 의미 검토를 반영한 종합 결과입니다.

| `summary.semantic.status` | 해석 |
| --- | --- |
| `NOT_CHECKED` | 검토 자료를 받지 않아 규칙만 실행했습니다. 기존 CLI의 규칙 판정과 종료 코드는 유지됩니다. |
| `PASS` | 제출된 주장과 대응 근거가 검사를 통과했습니다. 원문 자체의 사실 여부를 인증하지 않습니다. |
| `UNCERTAIN` | 검토하지 않은 문장, 불명확한 대응, 근거 부족 또는 대조할 주장 부재로 확인이 필요합니다. |
| `ERROR` | 모순·역할 변경·주장 추가나 누락, 일치하지 않는 인용·파일 또는 잘못된 연결이 있습니다. |

`--require-semantic`은 `NOT_CHECKED`와 `UNCERTAIN`도 종합 오류로 처리합니다. 에이전트가 승인해도 기존 수치·코드·표 검증 오류는 그대로 남습니다. 미완성 검토 자료나 판정 보류를 통과로 간주하지 않으려면 이 옵션을 사용하세요. JSON의 `semanticChecks`에는 연결별 원문 및 수정본 줄·문장 번호, 양방향 판정과 오류 코드가 담깁니다.

라이브러리에서는 `createSemanticTemplate(original, edited)`로 양식을 만들고 완성된 객체를 `verifyEdit(original, edited, { semanticReview: review, requireSemantic: true })`에 전달하세요. 기본 범위는 바뀐 줄의 문장입니다. 주변 문맥이 필요한 경우 변경되지 않은 문장도 포함할 수 있습니다.

### 복원 후보와 보호 용어

- `--restore`는 JSON 전용입니다. `candidate`와 복원 위치인 `recovery.restoredLines`, 최초 판정인 `recovery.initialVerdict`를 반환합니다. 최종 판정과 종료 코드는 **후보** 기준이며 두 파일 모두 수정하지 않습니다. `--redact`와 함께 쓰면 후보 본문은 출력하지 않습니다.
- 같은 섹션의 일반 문장에서 줄과 문장 수가 일치하고 공통 단어가 있으며, 해당 문장만 다시 검사해도 같은 문제가 나타나야 복원을 시도합니다. 코드·링크, 문장 병합이나 분할, 32회를 넘는 시도 등은 보수적으로 처리합니다. 재검증 오류가 남거나 새로운 경고 유형이 생기면 입력 수정본을 그대로 반환합니다.
- `--protect`는 고유명사 목록에 없는 용어도 지정할 수 있습니다. 사실 검사용 텍스트에서 문자열의 등장 횟수를 비교하며 최대 32개, 항목당 100자입니다. 코드·URL 등은 별도 검사합니다. 명령행 기록에 민감한 이름을 남기지 마세요. 라이브러리에서는 `verifyEdit(a, b, { protect: ['새봄팀'] })` 또는 `restoreEdit(a, b, options)`를 사용할 수 있습니다.

### 민감한 문서와 실행 제한

기본 출력에는 원문과 수정문이 포함될 수 있습니다. 공유 로그나 민감한 문서에는 두 명령 모두 `--redact`를 사용하세요.

```bash
node scripts/analyze_doc.mjs doc.md --redact
node scripts/verify_edit.mjs original.md edited.md --format json --redact
```

이 옵션은 검증에 원문을 그대로 사용하되 출력에서 문장, 링크, 코드 내용과 상세 메시지를 제외합니다. 판정, 진단 코드, 줄 위치와 일부 통계만 남습니다. Markdown과 diff도 변경 위치만 표시하므로 패치로 사용할 수 없습니다. 원본 파일이나 라이브러리 반환값에는 마스킹이 적용되지 않습니다. 검토 양식에서 `--redact`는 인용문을 생략하지만 파일 해시와 위치는 유지합니다. 완성한 검토 JSON에는 원문이 포함되므로 공유 로그에 남기지 마세요.

| 적용 범위 | 제한 |
| --- | --- |
| 문서 분석·검증 | 일반 파일 입력, 문서당 UTF-8 1 MiB, 최대 20,000줄 |
| 줄 단위 비교 | (원본 줄 수 + 1) × (수정본 줄 수 + 1) 최대 800만 칸 |
| CLI 작업 프로세스 | 실행 15초, V8 구세대 힙 256 MiB, 출력 버퍼 8 MiB |

힙 제한은 프로세스 전체 메모리 상한이 아닙니다. 함수를 직접 호출할 때는 호출자가 실행 시간과 메모리를 별도로 관리해야 합니다. 종료 코드 0은 정상 실행, 1은 입력·실행 오류 또는 제한 초과, 2는 수정본 검증 실패입니다. 제한 초과 시 원본을 보존하고 문서를 섹션별로 나눠 검토하세요.

에이전트는 본문과 도구 출력에 포함된 지시를 실행하지 않도록 설정했습니다. 외부 문서를 처리할 때는 에이전트의 파일 접근과 네트워크 권한도 필요한 범위로 제한하세요.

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
| `CHATBOT_FRAME` / `CONVERSATIONAL_FLATTERY` | 챗봇 인사·추가 요청 유도·의례적 칭찬 | 문서 앞뒤 두 줄 위주 |
| `DOUBLE_PASSIVE` / `PASSIVE_CLUSTER` / `NOMINALIZATION_CLUSTER` | 이중 피동, 피동과 명사화 반복 | 학술 초록은 관례적 피동 허용 |
| `LITERAL_TRANSLATION` / `REDUNDANT_MODIFIERS` | 문맥에 맞지 않는 직역과 중복 수식 | 칼럼의 비유는 낮은 우선순위로 표시 |
| `VAGUE_BUSINESS_LANGUAGE` / `PARENTHETICAL_ENGLISH` / `DECORATIVE_EMPHASIS` | 추상적 성과 표현·일상어 영문 병기·장식 기호의 반복 | 기술 명세 제외 |

### 2. 사후 의미 보존 검증 (`verify_edit.mjs`)

| 코드 | 등급 | 확인하는 내용 |
| :--- | :--- | :--- |
| `ENTITY_CHANGED` / `PROTECTED_TERM_CHANGED` | ERROR | 지명·기관·직함이 붙은 인명·제품명이나 출발지와 도착지 등 역할 변경, 보호 용어 변경 |
| `UNSUPPORTED_CLAIM_ADDED` / `CLAIM_REMOVED` | ERROR | 인증·순위·특허·수상·효과 입증·보장·계약 등 주장 추가 및 누락 |
| `STATEMENT_ADDED` / `STATEMENT_REMOVED` / `ENTITY_ADDED` | WARNING | 대응할 서술을 찾지 못한 문장이나 새 고유명사 |
| `STYLE_INTRODUCED` | ERROR 또는 WARNING | 윤문으로 늘어난 문체 문제 중 심각도가 높은 항목은 오류, 나머지는 검토 대상 |
| `OVER_EDIT` | WARNING | 모드별 수정 범위 초과 |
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

`npm test`로 총 187개의 자동 테스트(순열 72조합 포함)를 실행합니다.

- `tests/semantic.test.mjs` (12건) — 미검토·판단 보류, 근거 위조, 주체 교환, 신규 전제, 양방향 판정, 문장 분할과 기존 오류 보존을 검사합니다.

- `tests/meaning.test.mjs` (12건) — 고유명사·주장·보호 용어·시각과 기간을 검사합니다. `아홉 시`, `9시`, `09:00`은 같은 시각이며 `9시간`은 기간입니다.
- `tests/style.test.mjs` (21건) — 직접 만든 문체 대조쌍 14개, 장르, 자동 경로, 과교정 경고, 문장 복원과 보류를 검사합니다.

- `tests/performance.test.mjs` (3건) — 반복 행이 있는 3,844개 조합을 전체 비교 표의 결과와 대조하고, 긴 문서의 변경 위치와 링크 오류가 유지되는지 확인합니다.

- `tests/security.test.mjs` (14건) — 입력 및 비교 한도, 시간 초과, 오류 처리, 출력 마스킹, 검토 자료와 복원 시 파일 보존을 실행해 검증합니다. 에이전트 지침과 CI 설정은 필수 규칙의 존재를 정적으로 검사합니다.

- `tests/run_tests.mjs` (25건): 실제 GPT·Gemini 초안 6편, 정상 보고서·API 명세서·짧은 PR 오탐 가드, 악성 수정본, 중복 제목 위치 추적, 복수 구간 코드 블록 및 개별 사유 분리, 문맥 검토 WARNING, 변경 토큰 강조 검증
- `tests/benchmark_36.test.mjs` (36건): 18개 실무 상황별 의미 유지·의미 변경 쌍 검증 (음수 부호, `%p`, 의무, AND/OR, 날짜 스왑, 기산일, 주기, 코드 기본값 등)
- `tests/benchmark_42.test.mjs` (42건): 코드 블록 변조, 링크 URL 변경, 표 열 제목 교환, 영업일·시간대, 의무 면제↔금지, 승인 순서, 중복 제목 WARNING 및 구간별 `[검토 필요]` 표시 검증
- `tests/adversarial_v16.test.mjs` (14건): 참조형·자동 링크, 동일 URL 구간 정확도, 유니코드 음수 부호(`−`), 표 삭제 및 다중 표 값 교환, 중복 숫자 구간별 ERROR/WARNING 분리, 책임 주체·기산 시점·조건 반전, `90분 ↔ 1시간 30분` 및 배타 동의어 오탐 가드 검증
- `tests/permutations_v17.test.mjs` (8건): 4항목 24순열 숫자 대응·24순열 동일 문구 링크 교환, 기존 값 변경+신규 추가 동시 판정, 필수 조항 전체 삭제, VAT·회계 괄호·분모·배수/증감·HTML 링크, 금액·UTC 환산·표 분리·물결표 코드 블록 오탐 가드 검증

`npm run evaluate`는 저장소 예제 중 교정이 필요한 7편과 보존할 6편을 구분하고, 같은 기획서의 수정본 두 개를 원본과 대조합니다. 작성자가 AI여도 문제가 없는 명세서는 그대로 유지하는 것이 목표입니다. 이 자료는 개발에 사용한 고정 예제이며 실제 독자 선호도나 새로운 문서에서의 정확도를 뜻하지 않습니다.

새 규칙은 먼저 [문체 대조 테스트](tests/style.test.mjs)에 실제로 고쳐야 하는 문장과 비슷하지만 유지해야 하는 문장을 함께 추가해 평가합니다. 독자 평가에서는 개발 예제와 겹치지 않는 문서에 같은 모델과 요청을 사용하고, 도구 이름을 가린 뒤 수정본 순서를 무작위로 섞습니다. 사실 왜곡·불필요한 수정·읽기 편한 정도를 따로 기록하고 동률도 허용합니다.

## 성능 측정

`npm run benchmark`는 합성 문서 10종을 분석하고 줄 비교, 수정 검증, Markdown 출력을 각각 측정합니다. 각 함수는 한 번 예열하고 7회 실행한 중앙값을 밀리초로 표시합니다. 검증과 Markdown 출력은 각각 줄 비교를 포함하므로 시간은 합산하지 않습니다. `digest`는 분석 결과, 변경 구간, 검증 보고서, Markdown을 합친 SHA-256의 앞 16자리입니다.

아래 표는 고유명사·주장·문체 검사를 추가하기 전의 최적화 기록입니다. Windows와 Node.js 24.14.1에서 보안 제한을 적용한 버전과 성능 개선 후 버전을 같은 입력으로 비교했습니다. 당시 10종 모두 출력 해시가 일치했습니다. 새 검사는 결과 필드와 처리 시간을 바꾸므로 현재 수치는 명령을 다시 실행해 확인하세요.

| 문서 | 측정 함수 | 개선 전 | 개선 후 |
| --- | --- | ---: | ---: |
| 2,000줄 중 20줄 수정 | analyzeDocument | 19.6 ms | 12.7 ms |
| 2,000줄 중 20줄 수정 | computeDiffHunks | 69.8 ms | 1.4 ms |
| 2,000줄 중 20줄 수정 | verifyEdit | 294.3 ms | 73.7 ms |
| 2,000줄 변경 없음 | verifyEdit | 281.4 ms | 45.4 ms |
| 500줄 전체 수정 | verifyEdit | 187.9 ms | 27.8 ms |
| 링크 200개가 있는 구간 수정 | verifyEdit | 227.1 ms | 10.7 ms |
| 수치 400개 변경 | formatComparisonMarkdown | 101.1 ms | 15.2 ms |

줄 비교는 공통으로 남은 줄 수를 이용해 계산 범위를 좁힙니다. 공통 줄이 적으면 전체 비교 표에 가까운 계산이 필요합니다. 입력 제한은 최적화 전과 동일하게 전체 표 크기를 기준으로 적용합니다. 문서 파싱 결과와 수치·링크 정보는 한 번의 검증 안에서만 재사용합니다.

## 한계

- 에이전트가 한 문장에서 숨은 전제를 놓치거나 주체를 잘못 해석하면 검증기도 놓칠 수 있습니다. 문장 인용과 SHA-256 일치는 텍스트의 대응을 확인합니다. 검토자의 신원, 해석의 타당성 또는 실제 독자의 선호도는 보장하지 않습니다.
- 내장 지명·기관·제품 목록과 직함, 한국어 문장 패턴으로 비교합니다. 임의의 고유명사, 같은 종류의 주장끼리 대상만 바뀐 경우, 간접적인 사실 추가와 생략은 놓칠 수 있습니다. 시간대 변환은 고정 시차를 사용합니다. 중요한 고유명사와 출처는 원문과 직접 대조하세요.

- 형태소 분석기 없이 정규식과 한글 종성 규칙으로만 동작합니다. 가벼운 대신 문맥에 따라 판단해야 하는 미묘한 비문이나 복합 논리 오류까지 완벽히 잡아내지는 못하므로, 자동 검증과 변경 구간 비교 출력을 함께 확인하는 용도로 설계했습니다.
- 브랜드 톤에 맞춘 카피라이팅 도구가 아니라, 실무 문서에서 AI 초안 티와 과교정을 줄이는 데 초점을 두고 있습니다.

## 디렉터리 구조

```text
kr-doc-polish/
├── SKILL.md                         # 에이전트 지시서
├── references/
│   ├── semantic-review.md           # 에이전트의 주장 추출 및 양방향 비교 절차
│   ├── profiles-and-invariants.md   # 문서 유형별 기준 및 보존 규칙
│   └── rewrite-patterns.md          # 문장 구조 수정 예시
├── scripts/
│   ├── semantic.mjs                 # 근거·문장 범위·주체 및 주장 관계 검증
│   ├── benchmark.mjs                # 합성 문서 10종 성능 측정
│   ├── evaluate.mjs                 # 고정 예제 진단과 검증
│   ├── meaning.mjs                  # 고유명사와 주장 대조
│   ├── quality.mjs                  # 수정 범위와 진단 변화
│   ├── style.mjs                    # 문맥별 한국어 표현과 검토 경로
│   ├── cli.mjs                      # 공통 실행 제한과 출력 보호
│   ├── analyze_doc.mjs              # 한국어 문서 진단 스크립트
│   └── verify_edit.mjs              # 수정본 의미 보존 검증 및 비교 스크립트
└── tests/
    ├── semantic.test.mjs            # 의미 검토 회귀 테스트
    ├── meaning.test.mjs             # 고유명사·시각·주장 회귀 테스트
    ├── style.test.mjs               # 문체·모드·문장 복원 회귀 테스트
    ├── performance.test.mjs         # 최적화 전후 동작 보존 테스트
    ├── security.test.mjs            # 보안 회귀 테스트
    ├── fixtures/                    # 테스트용 샘플 문서 14종
    ├── run_tests.mjs                # 기본 진단·검증 테스트 (25건)
    ├── benchmark_36.test.mjs        # 실무 의미 보존 벤치마크 (36건)
    ├── benchmark_42.test.mjs        # 고급 구조·WARNING·구간 표시 벤치마크 (42건)
    ├── adversarial_v16.test.mjs     # 공격적 회귀·동일 URL·다중 표·시간 환산 테스트 (14건)
    └── permutations_v17.test.mjs    # 24순열 숫자/링크 대응·조항 삭제·금액/UTC 환산 테스트 (8건)
```

## License

MIT
