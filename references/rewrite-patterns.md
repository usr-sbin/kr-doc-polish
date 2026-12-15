# Structural Rewrite Patterns (Anti-2nd-Order-AI-Tic Guide)

Do **not** maintain a mechanical 1:1 synonym dictionary (e.g., always replacing `중요합니다` with `핵심입니다`). Replacing one cliché with another creates a new AI tic. Instead, diagnose **why** a sentence reads artificially and apply the matching structural move.

---

## Pattern 1: Empty Shell Intros & Outros → Delete

- **Before**:
  > 오늘날 빠르게 변화하는 소프트웨어 개발 환경에서 문서의 품질을 높이는 것은 매우 중요합니다. 이 문서는 API 캐싱 전략을 다룹니다.
- **Bad Swap (Still AI)**:
  > 현대의 급변하는 개발 생태계에서 문서 품질은 핵심입니다. 본 문서는 API 캐싱 전략을 설명합니다.
- **Good Structural Fix (Delete shell)**:
  > 이 문서는 API 캐싱 전략을 다룹니다.

---

## Pattern 2: Filler Claim → Ground in Context or Flag

- **Before**:
  > Redis 캐싱을 도입함으로써 시스템의 전반적인 성능을 효과적으로 향상시키고 사용자에게 더욱 원활하고 혁신적인 경험을 제공할 수 있습니다.
- **Good Fix (Only if the source already contains these numbers and this target)**:
  > Redis 캐싱(TTL 6시간)을 도입해 동일 프로필 재조회 응답 시간을 450ms에서 40ms 이하로 줄일 수 있습니다.
- **Good Fix (When no evidence exists in the document)**:
  > Redis 캐싱을 도입하면 시스템 성능을 개선할 수 있습니다. `[확인 필요: 목표 응답 시간 또는 캐시 적중률 기준]`

---

## Pattern 3: Translationese & Passive Bloat → Active Subject + Concrete Verb

| Translationese Pattern | Structural Cause | Better Korean Direction |
| :--- | :--- | :--- |
| `성공적으로 완료되었습니다` | English `successfully completed` | `완료했습니다` / `끝났습니다` (`성공적으로` 삭제) |
| `~하는 것이 중요합니다` (반복 시) | English `It is important to...` | 이유가 원문에 있으면 그 이유를 직접 서술 |
| `~을 통해 ~할 수 있습니다` (반복 시) | English `By doing X, you can Y` | 수단과 가능성을 함께 유지 (`~하면 ~할 수 있습니다`) |
| `당신의 팀은 ~을 얻을 수 있습니다` | English `Your team can gain...` | `당신의` 제거 (`팀은 ~을 줄일 수 있습니다`) |
| `~에 대한 검토가 이루어졌습니다` | 불필요한 명사화·피동 | `~을 검토했습니다` |

---

## Pattern 4: Mechanical `**Keyword**: 1-Line` Symmetry → Vary by Function

Only apply to **prose/blog/proposal** sections with 4+ identical `- **키워드**: 추상 설명` items (skip API specs and checklists).

- **Before**:
  > - **확장성**: 트래픽 증가에도 안정적으로 대응할 수 있습니다.
  > - **신뢰성**: 장애 상황에서도 데이터 유실을 방지할 수 있습니다.
  > - **유지보수성**: 모듈화된 구조로 코드 변경이 용이합니다.
  > - **보안성**: 최소 권한 원칙으로 안전하게 데이터를 보호합니다.
- **Good Fix (Group into concrete claim + short list or table)**:
  > 트래픽이 늘어도 안정적으로 대응할 수 있고, 장애가 나도 데이터 유실을 막을 수 있습니다.
  > 코드를 모듈로 나눠 변경하기 쉽습니다. 데이터는 최소 권한 원칙으로 보호합니다.

---

## Pattern 5: Preserving Uncertainty & Conditions (Modality Guard)

- **Original**: `동시 요청이 500건을 넘을 경우 응답 지연이 발생할 수 있어, 2차 스프린트에서 큐 도입을 검토 예정입니다.`
- **WRONG (Modality Drift)**: `동시 요청 500건 초과 시 지연이 발생하므로 2차 스프린트에서 큐를 도입합니다.`
- **RIGHT (Tighter phrasing, exact modality kept)**: `동시 요청이 500건을 넘을 경우 응답이 지연될 수 있어, 2차 스프린트에서 큐 도입을 검토할 예정입니다.`

---

## Pattern 6: Modern LLM Patterns (Closing Echo, Long Walls, Abstract Triads)

- **Closing Echo (`CLOSING_ECHO`)**: When `## 마무리` repeats numbers/terms (`TTL 6시간`, `500건`, `read:user`) already covered in earlier sections, cut the summary parrot sentence and keep only **next actions** (load test criteria, rollout checklist, decision owner).
- **Long Compound-Sentence Wall (`LONG_SENTENCE_WALL`)**: Break 65+ non-space-char compound sentences (`~해 ~하고 ~할 수 있다`) into a claim sentence + a scope/detail sentence.
- **Abstract Triad (`ABSTRACT_TRIAD`)**: Replace `"서비스의 성능, 확장성, 보안성을 개선하기 위한 핵심 전략이다"` with concrete scope or delete if already stated in the body.
- **Antithesis Cliché (`ANTITHESIS_CLICHE`)**: When `"단순히 A가 아니라 B"` / `"A 자체보다 B"` repeats 2+ times, drop the negated strawman and state `B` directly.
- **Textbook Enumeration & Moral (`TEXTBOOK_ENUMERATION`, `TEXTBOOK_MORAL`)**: Replace mechanical `첫 번째로 / 두 번째로 / 마지막으로` with causal transitions or subheadings, and turn generic morals (`"~가 중요하다는 것을 배웠다"`, `"핵심임을 확인했다"`) into specific next steps only if the author already specified them.

## Pattern 7: Context before vocabulary

| 검토할 문장 | 수정 예시 | 그대로 둘 문맥 |
| --- | --- | --- |
| 이 시장을 세 가지 렌즈로 살펴본다. | 이 시장을 세 관점에서 살펴본다. | 실제 카메라 렌즈, 필자가 의도한 비유 |
| 설정이 적용되어지고 있습니다. | 설정이 적용되고 있습니다. | 수행자가 불명확하면 주체를 추가하지 않는다. |
| 요청하신 내용을 아래에 정리했습니다. 배포는 금요일입니다. | 배포는 금요일입니다. | 실제 회신이나 인사말이 필요한 고객 안내 |
| 자료에 대한 검토가 이루어졌습니다. | 자료를 검토했습니다. | 책임 소재를 명시하지 않는 연구 초록 |

## Pattern 8: Check the evidence in both directions

Match each new assertion to a source passage. If the draft only states a fee, never add a certification, industry ranking, guarantee, or inferred benefit. Check that deleting a vague paragraph did not also remove a location, deadline, actor, or exception. Compare names and technical terms outside the built-in list manually.
