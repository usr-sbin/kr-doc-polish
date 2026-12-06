---
name: kr-doc-polish
description: >-
  Diagnoses and polishes Korean technical documents, PRDs, proposals, reports,
  READMEs, and tech blog drafts to remove AI-like boilerplate, translationese
  clusters, and mechanical formatting without over-correcting natural human
  writing or distorting facts. Use when the user asks to polish, proofread,
  de-AI, or improve the readability of a Korean document.
---

# Korean Document Polisher (`kr-doc-polish`)

Remove AI-generated fluff, translationese clustering, and mechanical symmetry from Korean documents while **preserving the author's original voice, factual accuracy, and legal/technical precision**.

## Hard Invariants (Never Violate)

1. **No Blind Word Swaps**: Never replace a single natural occurrence of `"중요합니다"` or `"~을 통해"` with a fixed synonym. Only intervene when expressions cluster above threshold or carry zero information.
2. **Zero Fact or Modality Drift**: Preserve all numbers, versions, dates, proper nouns, code identifiers, technical terms, and uncertainty/condition markers (`~할 수 있음`, `검토 중`, `예정`, `가능성`, `단, ~제외`). Never turn a cautious statement into a certainty.
3. **Preserve Original Register**: Detect the document's dominant voice (`합니다체` / `해요체` / `평서체` / `개조식`) and keep it. Fix only unintended mixing within the same section.
4. **Cap `[확인 필요]` Tags at 5**: When a sentence lacks concrete evidence, delete empty filler if redundant, or mark at most **3–5 highest-impact gaps** with `[확인 필요: 구체적 수치/근거]` — never invent fake facts and never nag every paragraph.
5. **Respect Clean Human Writing**: If the diagnostic script reports `status: "pass"` (zero warnings), do **not** invent cosmetic edits. Report that the document already reads naturally.

## Workflow (Default: 1-Turn Delivery)

Unless the user asks for `balanced` or `deep`, default to **`light` mode** (minimal diff, preserving ~85%+ of the author's phrasing) and deliver in a single turn.

### Step 1: Run Diagnostic Analysis
Run the zero-dependency analyzer script on the target file:

```bash
node ./scripts/analyze_doc.mjs <target-file.md> [--profile auto|tech-spec|business-doc|tech-blog]
```

* If the script cannot run in the current environment, fall back to the manual checklist in [profiles-and-invariants.md](./references/profiles-and-invariants.md).
* Check `statsEnabled` in the JSON output: for short documents (`< 450` non-space prose chars or `< 10` prose sentences) or heavy outline docs, ignore density/rhythm heuristics and fix only clear translationese or register mixing.

### Step 2: Apply Structural Edits (Not Synonym Swaps)
Consult [rewrite-patterns.md](./references/rewrite-patterns.md) when rewriting flagged lines:

1. **Shell Intros/Outros, Closing Echo & Textbook Morals** (`오늘날 빠르게 변화하는...`, `CLOSING_ECHO`, `TEXTBOOK_MORAL` like `중요하다는 것을 배웠다`, `점을 체감했다`, `핵심임을 확인했다`): Delete boilerplate summary/moralizing fluff and keep concrete technical takeaways or next actions.
2. **Empty Filler Claims, Abstract Triads & Antithesis Clichés** (`성능, 확장성, 보안성`, `ANTITHESIS_CLICHE` like repeated `단순히 A가 아니라 B`, `TEXTBOOK_ENUMERATION` like `첫 번째로/두 번째로/마지막으로`): Replace rhetorical padding with direct statements; mark missing implementation details with `[확인 필요]` (max 5 total).
3. **Long Compound-Sentence Wall (`LONG_SENTENCE_WALL`)**: When prose averages `>= 55` non-space chars per sentence, split chained `~해 ~하고 ~할 수 있다` clauses into crisp two-sentence beats without losing conditions.
4. **Mechanical Symmetry** (4+ consecutive `- **키워드**: 설명` bullets in non-spec prose): Break monotony selectively by converting one group into compact prose or a table—do **not** alter API specs, checklists, or parameter lists.
5. **Register Mixing**: Align outlier sentences to the document's dominant register while leaving quoted dialogue untouched.

### Step 3: Verify Post-Edit Invariants & Build Comparison
Keep the original text intact until verification succeeds (when editing a file on disk, write to a temporary file or compare in memory before overwriting). Run the post-edit verifier with `--format markdown` to both check invariants and generate a hunk-by-hunk original-vs-edited comparison:

```bash
node ./scripts/verify_edit.mjs <original-file.md> <edited-file.md> [--mode light|balanced|deep] --format markdown
```

(Use `--format diff` for a compact unified `-`/`+` diff, or `--format json` for raw metrics.)

Fix any reported failure before presenting the result (`verdict` is `ERROR`, `WARNING`, or `PASS`; `--format markdown` attaches `[검토 필요]` / `[참고 경고]` callouts directly under each affected hunk):
* `MISSING_FACT_OR_CODE`: Restore dropped/altered numbers (negative signs, `%p` vs `%`, `영업일` vs `일`, timezones `KST/UTC`, dates, tables), versions, or inline code tokens.
* `CODE_BLOCK_MODIFIED` / `LINK_TARGET_CHANGED` / `TABLE_INTEGRITY_ERROR`: Restore altered fenced code block contents, changed Markdown link URLs, or swapped Markdown table column/row bindings.
* `NUMBER_CONTEXT_SWAP` / `CODE_CONTEXT_SWAP`: Restore swapped number/date/code bindings (`평일/주말`, `6월 10일/20일`, `기본값 false/true`).
* `BOUND_OR_POLARITY_FLIP`: Restore inverted/changed/dropped bounds (`최대↔최소`, `이상↔초과`, `이하이며↔미만이며`) or flipped polarity (`수 없다↔수 있다`, `가능↔가능하지 않다`, `시작한↔시작하지 않은`, `있는 경우에만↔없는 경우에도`).
* `OBLIGATION_OR_LOGIC_DRIFT`: Restore weakened obligations (`알려야 한다→알릴 수 있다`), exemption↔prohibition flips (`하지 않아도 된다→하면 안 된다`), AND↔OR swaps, process order reversals (`승인한 뒤 지급`), per-entity unit swaps (`파일당→메일당`, `계정당→기기당`), coordinated-pair drops (`분모와 분자 모두`), baseline date changes (`탈퇴일부터→가입일부터`), recurrence changes (`매월→매년`), or widened exclusive roles (`관리자만`).
* `MODALITY_DRIFT`: Restore dropped or target-shifted condition/hedging nuance.
* `TAG_SPAM`: Reduce `[확인 필요]` markers to `<= 5`.
* `REPLACEMENT_TIC_SPIKE`: Vary wording so a replacement word does not create a new AI tic.

### Step 4: Present Side-by-Side Comparison First
Always let the user immediately inspect what changed without hunting through the whole document:
1. **진단 및 검증 요약** (문서 프로필, 경고 변화, 모달리티 보존율, `verify_edit.mjs` PASS 여부)
2. **원본 vs 수정본 비교** (변경된 구간마다 `원본`과 `수정본`을 바로 대조해 출력; 삭제된 문장은 `*(삭제)*`로 표기)
3. **최종 수정본** (원본과 비교한 뒤 바로 복사/적용할 수 있는 전체 본문, 단 `status: "pass"`로 수정이 없으면 생략)
4. **남은 `[확인 필요]` 항목** (있을 경우 최대 3~5개 목록)
