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

에이전트가 `SKILL.md` 규칙에 따라 문서를 다듬고 나면, `scripts/verify_edit.mjs`가 원문과 수정본을 비교합니다. 숫자나 코드가 빠졌는지, `"발생할 수 있다"` 같은 유보 표현이 단정문으로 바뀌었는지, `[확인 필요]` 태그가 5개를 넘었는지, 특정 치환어가 갑자기 늘어나지는 않았는지 확인한 뒤, 변경된 구간마다 원본과 수정본을 나란히 비교할 수 있는 리포트를 함께 출력합니다.

## 검사 항목

`analyze_doc.mjs`가 확인하는 신호는 다음과 같습니다.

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

## 테스트 구성

`tests/fixtures/`에 14개 샘플 문서를 두고 `npm test`로 회귀 테스트를 돌립니다.

- 실제 GPT와 Gemini로 작성한 기획서, 기술 블로그, API 명세서 6편
- 자연스러운 상투어가 1~2개 포함된 일반 보고서와 짧은 PR 메모 (오탐 0건 확인용)
- 숫자 누락, 조건 삭제, `[확인 필요]` 6개 남발, `"핵심"` 6회 반복이 들어간 악성 수정본 (`verify_edit.mjs` 차단 확인용)
- 빈 입력, UTF-8 BOM이 붙은 YAML frontmatter, 코드 블록 삭제 케이스

## 한계

- 형태소 분석기 없이 정규식과 한글 종성 규칙으로만 동작합니다. 가벼운 대신 문맥에 따라 판단해야 하는 미묘한 비문이나 논리 오류까지 잡아내지는 못합니다.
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
│   └── verify_edit.mjs              # 수정본 검증 스크립트
└── tests/
    ├── fixtures/                    # 테스트용 샘플 문서 14종
    └── run_tests.mjs                # node:test 테스트 스위트
```

## License

MIT
