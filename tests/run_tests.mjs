import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeDocument } from '../scripts/analyze_doc.mjs';
import {
  verifyEdit,
  computeDiffHunks,
  formatComparisonMarkdown,
  formatUnifiedDiff,
} from '../scripts/verify_edit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

test('1. Detects AI proposal clichés, shell intro/outro, and 4+ bold-colon symmetry', () => {
  const res = analyzeDocument(fixture('01_ai_draft_proposal.md'));
  const codes = res.warnings.map((w) => w.code);

  assert.equal(res.status, 'needs_polish');
  assert.equal(res.profile, 'business-doc');
  assert.equal(res.statsEnabled, true, 'Full proposal must run with statsEnabled=true');
  assert.ok(codes.includes('SHELL_INTRO'), `Expected SHELL_INTRO, got: ${codes}`);
  assert.ok(codes.includes('SHELL_OUTRO'), `Expected SHELL_OUTRO, got: ${codes}`);
  assert.ok(codes.includes('MECHANICAL_BOLD_COLON_LIST'), `Expected MECHANICAL_BOLD_COLON_LIST, got: ${codes}`);
  assert.ok(codes.includes('CLICHE_CLUSTER'), `Expected CLICHE_CLUSTER, got: ${codes}`);
});

test('2. Detects AI tech blog shells, connector overuse, and cliché density', () => {
  const res = analyzeDocument(fixture('02_ai_draft_blog.md'));
  const codes = res.warnings.map((w) => w.code);

  assert.equal(res.status, 'needs_polish');
  assert.equal(res.profile, 'tech-blog');
  assert.equal(res.statsEnabled, true, 'Full blog draft must run with statsEnabled=true');
  assert.ok(codes.includes('SHELL_INTRO'), `Expected SHELL_INTRO, got: ${codes}`);
  assert.ok(codes.includes('SHELL_OUTRO'), `Expected SHELL_OUTRO, got: ${codes}`);
  assert.ok(codes.includes('CLICHE_CLUSTER'), `Expected CLICHE_CLUSTER, got: ${codes}`);
  assert.ok(codes.includes('CONNECTOR_OVERUSE'), `Expected CONNECTOR_OVERUSE, got: ${codes}`);
  assert.ok(codes.includes('UNIFORM_RHYTHM'), `Expected UNIFORM_RHYTHM on robotic uniform blog, got: ${codes}`);
});

test('3. [Constraint #1 - False Positive Guard] Passes clean human report with natural isolated phrases', () => {
  const res = analyzeDocument(fixture('03_human_clean_report.md'));

  assert.equal(res.statsEnabled, true, 'Human report must be evaluated with statsEnabled=true to prove zero false positives');
  assert.equal(
    res.status,
    'pass',
    `Clean human report must NOT trigger warnings, got: ${JSON.stringify(res.warnings)}`
  );
  assert.equal(res.warnings.length, 0);
  assert.equal(res.dominantRegister, 'formal');
});

test('4. [Constraint #1 - Block Exemption] Passes tech spec with code blocks, tables, blockquotes, and param lists', () => {
  const res = analyzeDocument(fixture('04_human_tech_spec.md'));

  assert.equal(res.profile, 'tech-spec');
  assert.equal(
    res.status,
    'pass',
    `Tech spec must ignore code/table/blockquote/param lists, got: ${JSON.stringify(res.warnings)}`
  );
  assert.equal(res.warnings.length, 0);
});

test('5. [Constraint #3 - Short & Outline Gate] Disables noisy stats on short outline PR memo', () => {
  const res = analyzeDocument(fixture('05_short_pr_memo.md'));

  assert.equal(res.statsEnabled, false);
  assert.equal(res.status, 'pass', `Short outline PR should pass cleanly, got: ${JSON.stringify(res.warnings)}`);
  assert.ok(res.infos.some((i) => i.code === 'STATS_GATE_DISABLED'));
});

test('6. Detects awkward register mixing (합니다체 vs 해요체) while ignoring quoted dialogue', () => {
  const res = analyzeDocument(fixture('06_mixed_register_doc.md'));
  const codes = res.warnings.map((w) => w.code);

  assert.equal(res.status, 'needs_polish');
  assert.ok(codes.includes('REGISTER_MIXING'), `Expected REGISTER_MIXING, got: ${codes}`);
});

test('7. [Constraints #2, #4, Anti-2nd-Order-Tic] Rejects bad edit with fact loss, modality drift, tag spam, and replacement tic spike', () => {
  const orig = fixture('01_ai_draft_proposal.md');
  const badEdit = fixture('07_edited_bad_drift.md');
  const report = verifyEdit(orig, badEdit, { mode: 'light' });
  const errCodes = report.errors.map((e) => e.code);

  assert.equal(report.passed, false);
  assert.ok(errCodes.includes('MISSING_FACT_OR_CODE'), `Expected MISSING_FACT_OR_CODE, got: ${errCodes}`);
  assert.ok(errCodes.includes('MODALITY_DRIFT'), `Expected MODALITY_DRIFT, got: ${errCodes}`);
  assert.ok(errCodes.includes('TAG_SPAM'), `Expected TAG_SPAM, got: ${errCodes}`);
  assert.ok(errCodes.includes('REPLACEMENT_TIC_SPIKE'), `Expected REPLACEMENT_TIC_SPIKE, got: ${errCodes}`);
});

test('8. [End-to-End Positive] Properly polished proposal passes both analyzer and post-edit invariant verifier', () => {
  const orig = fixture('01_ai_draft_proposal.md');
  const goodEdit = fixture('08_edited_good_proposal.md');

  const analysis = analyzeDocument(goodEdit, { profile: 'business-doc' });
  assert.equal(
    analysis.status,
    'pass',
    `Polished doc should have 0 warnings, got: ${JSON.stringify(analysis.warnings)}`
  );

  const report = verifyEdit(orig, goodEdit, { mode: 'light', profile: 'business-doc' });
  assert.equal(
    report.passed,
    true,
    `Polished doc must pass all invariants, got errors: ${JSON.stringify(report.errors)}`
  );
  assert.ok(report.summary.editedClicheHits < report.summary.originalClicheHits);
  assert.ok(report.summary.verifyTagCount <= 5);
});

test('9. [v1.1 Real GPT Draft] Detects abstract triad, ~을 통해/통한, modern fillers, and classifies outline bullets accurately', () => {
  const res = analyzeDocument(fixture('09_real_gpt_proposal.md'));
  const codes = res.warnings.map((w) => w.code);

  assert.equal(res.status, 'needs_polish');
  assert.ok(codes.includes('ABSTRACT_TRIAD'), `Expected ABSTRACT_TRIAD, got: ${codes}`);
  assert.ok(
    codes.includes('SHORT_DOC_TRANSLATIONESE') || codes.includes('CLICHE_CLUSTER'),
    `Expected translationese/filler cluster, got: ${codes}`
  );
  assert.equal(
    res.metrics.registerCounts.unknown,
    0,
    `Expected all Korean outline bullets to be classified (unknown=0), got: ${JSON.stringify(res.metrics.registerCounts)}`
  );
});

test('10. [v1.1 Real Gemini Draft] Detects long compound-sentence wall, closing echo, and modern filler cluster', () => {
  const res = analyzeDocument(fixture('10_real_gemini_proposal.md'));
  const codes = res.warnings.map((w) => w.code);

  assert.equal(res.status, 'needs_polish');
  assert.ok(codes.includes('LONG_SENTENCE_WALL'), `Expected LONG_SENTENCE_WALL, got: ${codes}`);
  assert.ok(codes.includes('CLOSING_ECHO'), `Expected CLOSING_ECHO, got: ${codes}`);
  assert.ok(codes.includes('CLICHE_CLUSTER'), `Expected CLICHE_CLUSTER, got: ${codes}`);
});

test('11. [v1.2 Real GPT Tech Blog] Detects antithesis clichés, textbook enumeration, textbook morals, and classifies past-tense plain endings', () => {
  const res = analyzeDocument(fixture('11_real_gpt_blog.md'));
  const codes = res.warnings.map((w) => w.code);

  assert.equal(res.status, 'needs_polish');
  assert.equal(res.profile, 'tech-blog');
  assert.ok(codes.includes('ANTITHESIS_CLICHE'), `Expected ANTITHESIS_CLICHE, got: ${codes}`);
  assert.ok(codes.includes('TEXTBOOK_ENUMERATION'), `Expected TEXTBOOK_ENUMERATION, got: ${codes}`);
  assert.ok(codes.includes('TEXTBOOK_MORAL'), `Expected TEXTBOOK_MORAL, got: ${codes}`);
  assert.equal(
    res.metrics.registerCounts.unknown,
    0,
    `Expected all past-tense plain sentences classified (unknown=0), got: ${JSON.stringify(res.metrics.registerCounts)}`
  );
});

test('12. [v1.2 Real Gemini Tech Blog] Detects textbook moral endings and classifies all past-tense plain sentences', () => {
  const res = analyzeDocument(fixture('12_real_gemini_blog.md'));
  const codes = res.warnings.map((w) => w.code);

  assert.equal(res.status, 'needs_polish');
  assert.equal(res.profile, 'tech-blog');
  assert.ok(codes.includes('TEXTBOOK_MORAL'), `Expected TEXTBOOK_MORAL, got: ${codes}`);
  assert.equal(
    res.metrics.registerCounts.unknown,
    0,
    `Expected unknown=0, got: ${JSON.stringify(res.metrics.registerCounts)}`
  );
});

test('13. [Test C Real GPT & Gemini API Specs] Passes clean API specs with zero false positives', () => {
  const gpt = analyzeDocument(fixture('13_real_gpt_api_spec.md'));
  const gemini = analyzeDocument(fixture('14_real_gemini_api_spec.md'));

  assert.equal(gpt.profile, 'tech-spec');
  assert.equal(gpt.status, 'pass', `GPT API spec had unexpected warnings: ${JSON.stringify(gpt.warnings)}`);
  assert.equal(gemini.profile, 'tech-spec');
  assert.equal(gemini.status, 'pass', `Gemini API spec had unexpected warnings: ${JSON.stringify(gemini.warnings)}`);
});

test('14. [Edge Cases] Handles empty input, UTF-8 BOM frontmatter, and catches dropped fenced code blocks', () => {
  const empty = analyzeDocument('');
  assert.equal(empty.status, 'pass');
  assert.equal(empty.statsEnabled, false);

  const bomDoc = '\uFEFF---\ntitle: 성공적으로 작성된 효과적인 테스트\n---\n\n# 제목\n\n정상 본문입니다.\n';
  const bomRes = analyzeDocument(bomDoc);
  assert.equal(bomRes.status, 'pass', 'BOM frontmatter must be excluded without false positives');
  assert.equal(bomRes.metrics.clicheHits, 0);

  const withCode = '# 예시\n\n```js\nconsole.log(1);\n```\n';
  const droppedCode = '# 예시\n\n코드가 삭제되었습니다.\n';
  const verify = verifyEdit(withCode, droppedCode);
  assert.equal(verify.passed, false);
  assert.ok(verify.errors.some((e) => e.code === 'CODE_BLOCK_MODIFIED' || e.code === 'MISSING_FACT_OR_CODE'));
});

test('15. [Comparison Output] Formats hunk-by-hunk original vs edited markdown and unified diff cleanly', () => {
  const orig = fixture('01_ai_draft_proposal.md');
  const edited = fixture('08_edited_good_proposal.md');
  const report = verifyEdit(orig, edited, { mode: 'light', profile: 'business-doc' });

  const hunks = computeDiffHunks(orig, edited);
  assert.ok(hunks.length >= 2, 'Expected multiple diff hunks between draft and polished doc');

  const md = formatComparisonMarkdown(orig, edited, report);
  assert.ok(md.includes('## 원본 vs 수정본 비교'));
  assert.ok(md.includes('**원본**'));
  assert.ok(md.includes('**수정본**'));
  assert.ok(md.includes('*(삭제)*'), 'Expected deleted shell outro/intro to be marked as deleted');

  const diff = formatUnifiedDiff(orig, edited);
  assert.ok(diff.includes('- ') && diff.includes('+ '));

  const unchangedMd = formatComparisonMarkdown(orig, orig, verifyEdit(orig, orig));
  assert.ok(unchangedMd.includes('변경된 내용이 없습니다.'));
});

test('16. [v1.2.1 Numeric Boundary & Context Swap] Catches 30명->300명 substring mutation and 평일/주말 number swap without false positives', () => {
  // 30명 -> 300명 must fail (previously bypassed by substring includes("30"))
  const sub = verifyEdit('최대 30명', '최대 300명');
  assert.equal(sub.passed, false);
  assert.ok(sub.errors.some((e) => e.code === 'MISSING_FACT_OR_CODE'));

  // 평일 30명, 주말 50명 -> 평일 50명, 주말 30명 must fail with NUMBER_CONTEXT_SWAP
  const swap = verifyEdit('평일 30명, 주말 50명', '평일 50명, 주말 30명');
  assert.equal(swap.passed, false);
  assert.ok(swap.errors.some((e) => e.code === 'NUMBER_CONTEXT_SWAP'));

  // Natural particle normalization must pass without false positive
  const safe = verifyEdit('평일은 30명, 주말은 50명입니다.', '평일 30명, 주말 50명입니다.');
  assert.equal(safe.passed, true, `Expected natural rewording to pass, got: ${JSON.stringify(safe.errors)}`);
});

test('17. [v1.2.1 Single-Modality & Per-Hunk Modality Guard] Catches single-occurrence and localized hunk modality drops', () => {
  // Single modality drop: 지연될 수 있다. -> 지연된다.
  const single = verifyEdit('지연될 수 있다.', '지연된다.');
  assert.equal(single.passed, false);
  assert.ok(single.errors.some((e) => e.code === 'MODALITY_DRIFT'));

  // Long doc where global retention is 80% (4/5), yet 1 rewritten line lost its modality
  const origLong = [
    '장애 시 지연될 수 있다.',
    '2차 배포에서 검토 예정이다.',
    '단, 관리자 API는 제외한다.',
    '트래픽 급증 경우 대기열이 쌓일 수 있다.',
  ].join('\n');
  const editLong = [
    '장애 시 지연된다.',
    '2차 배포에서 검토 예정이다.',
    '단, 관리자 API는 제외한다.',
    '트래픽 급증 경우 대기열이 쌓일 수 있다.',
  ].join('\n');
  const hunkDrop = verifyEdit(origLong, editLong);
  assert.equal(hunkDrop.passed, false);
  assert.ok(hunkDrop.errors.some((e) => e.code === 'MODALITY_DRIFT'));
});

test('18. [v1.2.2 Bound & Polarity Flips + Modality Target Shift] Catches 최대↔최소, 이상↔이하, 수 없다↔수 있다, and target shift', () => {
  const bound1 = verifyEdit('최대 30명', '최소 30명');
  assert.equal(bound1.passed, false);
  assert.ok(bound1.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));

  const bound2 = verifyEdit('30% 이상', '30% 이하');
  assert.equal(bound2.passed, false);
  assert.ok(bound2.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));

  const polarity = verifyEdit('지연될 수 없다', '지연될 수 있다');
  assert.equal(polarity.passed, false);
  assert.ok(polarity.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));

  const shift = verifyEdit('지연될 수 있다. 실패한다.', '지연된다. 실패할 수 있다.');
  assert.equal(shift.passed, false);
  assert.ok(shift.errors.some((e) => e.code === 'MODALITY_DRIFT'));
});

test('19. [v1.2.2 Duplicate Numbers & Markdown Table Facts] Catches 30명 중 30명->20명 and table numeric mutation', () => {
  const dup = verifyEdit('30명 중 30명', '30명 중 20명');
  assert.equal(dup.passed, false);
  assert.ok(dup.errors.some((e) => e.code === 'MISSING_FACT_OR_CODE'));

  const origTable = '| 항목 | 값 |\n|---|---|\n| 목표 | 30% |\n';
  const editTable = '| 항목 | 값 |\n|---|---|\n| 목표 | 40% |\n';
  const tbl = verifyEdit(origTable, editTable);
  assert.equal(tbl.passed, false);
  assert.ok(tbl.errors.some((e) => e.code === 'MISSING_FACT_OR_CODE'));
});

test('20. [v1.2.3 Inclusive/Exclusive Bounds, Bound Deletion, Antonym Flips] Catches 이상→초과, 최대 30명→30명, 가능하다→불가능하다', () => {
  const strict1 = verifyEdit('30명 이상', '30명 초과');
  assert.equal(strict1.passed, false);
  assert.ok(strict1.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));

  const strict2 = verifyEdit('30명 이하', '30명 미만');
  assert.equal(strict2.passed, false);
  assert.ok(strict2.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));

  const dropBound = verifyEdit('최대 30명', '30명');
  assert.equal(dropBound.passed, false);
  assert.ok(dropBound.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));

  const antonym = verifyEdit('참여가 가능하다', '참여가 불가능하다');
  assert.equal(antonym.passed, false);
  assert.ok(antonym.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));
});

test('21. [v1.2.4 Canonical Bounds & Analytic Negation] Allows equivalent paraphrases (이상↔최소, 최대↔이하/까지) and catches 가능하지 않다', () => {
  const validParaphrases = [
    ['30% 이상', '최소 30%'],
    ['최대 30명', '30명 이하'],
    ['최대 30명까지 신청할 수 있다', '30명까지만 신청할 수 있다'],
    ['최소 30명이 필요하다', '30명 이상이 필요하다'],
    ['30명 이하만 신청 가능하다', '최대 30명까지만 신청 가능하다'],
  ];
  for (const [orig, edit] of validParaphrases) {
    const r = verifyEdit(orig, edit);
    assert.equal(r.passed, true, `Valid paraphrase "${orig}" -> "${edit}" must PASS, got: ${JSON.stringify(r.errors)}`);
  }

  // Analytic negation flip: 신청이 가능하다. -> 신청이 가능하지 않다.
  const analyticNeg = verifyEdit('신청이 가능하다.', '신청이 가능하지 않다.');
  assert.equal(analyticNeg.passed, false);
  assert.ok(analyticNeg.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));
});

test('22. [v1.5 P0 Duplicate Heading Attribution] Tracks exact changed line among identical headings (tests #40 & #48)', () => {
  // Case #48: first duplicate heading changed, second unchanged
  const orig48 = '## 문의\n메일 안내\n\n## 문의\n전화 안내';
  const edit48 = '## 연락\n메일 안내\n\n## 문의\n전화 안내';
  const res48 = verifyEdit(orig48, edit48, { mode: 'light' });
  assert.equal(res48.verdict, 'WARNING');
  assert.deepEqual(res48.notices[0].lines, [1], 'Must record exact changed heading line L1, not unchanged L4');
  const md48 = formatComparisonMarkdown(orig48, edit48, res48);
  assert.ok(md48.includes('### 변경 1 (L1) [참고 경고]'), `Expected [참고 경고] on L1 hunk:\n${md48}`);
  assert.ok(md48.includes('제목(`문의`)'));

  // Case #40: 3 duplicate headings where 1st & 2nd changed and 3rd stayed unchanged
  const orig40 = '## 보관\n본문\n\n## 문의\n본문\n\n## 문의\n본문\n\n## 문의\n본문';
  const edit40 = '## 보관\n본문\n\n## 연락\n본문\n\n## 상담\n본문\n\n## 문의\n본문';
  const res40 = verifyEdit(orig40, edit40, { mode: 'light' });
  assert.equal(res40.verdict, 'WARNING');
  assert.deepEqual(res40.notices[0].lines, [4, 7], 'Must record exact changed heading lines [4, 7], not unchanged L10');
  const md40 = formatComparisonMarkdown(orig40, edit40, res40);
  assert.ok(md40.includes('### 변경 1 (L4) [참고 경고]'), `Expected [참고 경고] on L4 hunk:\n${md40}`);
  assert.ok(md40.includes('### 변경 2 (L7) [참고 경고]'), `Expected [참고 경고] on L7 hunk:\n${md40}`);
});

test('23. [v1.5 P0 Multi-Hunk Code Block Range] Attaches CODE_BLOCK_MODIFIED to interior code hunk and pure insertions without flagging prose hunk (test #53)', () => {
  const orig = '설정 안내\n\n```json\n{"cache":false}\n```';
  const edit = '설정 설명\n\n```json\n{"cache":true}\n```';
  const res = verifyEdit(orig, edit, { mode: 'light' });
  assert.equal(res.verdict, 'ERROR');
  const codeErr = res.errors.find((e) => e.code === 'CODE_BLOCK_MODIFIED');
  assert.ok(codeErr, 'Expected CODE_BLOCK_MODIFIED error');
  assert.deepEqual(codeErr.lines, [3, 4, 5], 'Must span full fenced block lines [3, 4, 5]');

  const md = formatComparisonMarkdown(orig, edit, res);
  const sections = md.split('### 변경 ');
  assert.ok(sections[1].startsWith('1 (L1)\n'), `Prose hunk must NOT be flagged:\n${sections[1]}`);
  assert.ok(!sections[1].includes('[검토 필요]'));
  assert.ok(sections[2].startsWith('2 (L4) [검토 필요]'), `Code interior hunk must be flagged:\n${sections[2]}`);
  assert.ok(sections[2].includes('CODE_BLOCK_MODIFIED'));
  assert.ok(sections[2].includes('{"cache":false}'), 'Must NOT corrupt JSON code lines with markdown bold');

  // Pure insertion inside fenced code block alongside a prose hunk
  const editInsert = '설정 설명\n\n```json\n{"cache":false}\n{"debug":true}\n```';
  const resIns = verifyEdit(orig, editInsert, { mode: 'light' });
  assert.equal(resIns.verdict, 'ERROR');
  const mdIns = formatComparisonMarkdown(orig, editInsert, resIns);
  assert.ok(mdIns.includes('추가 L5) [검토 필요]'), `Pure insertion inside code block must attach [검토 필요]:\n${mdIns}`);
});

test('24. [v1.5 P1 Per-Hunk Scoped Reasons & P2 Inline Highlighting] Separates distinct hunk errors and highlights changed tokens (test #45)', () => {
  const orig = '기간은 30일이다.\n유지 문장이다.\n결과는 50건이다.';
  const edit = '기간은 40일이다.\n유지 문장이다.\n결과는 60건이다.';
  const res = verifyEdit(orig, edit, { mode: 'light' });
  assert.equal(res.verdict, 'ERROR');

  const md = formatComparisonMarkdown(orig, edit, res);
  const sections = md.split('### 변경 ');
  assert.equal(sections.length, 3, `Expected 2 diff hunks:\n${md}`);

  // Hunk 1 must mention 30일 -> 40일 ONLY (not 50건) and highlight 30일 / 40일
  assert.ok(sections[1].includes('`30일` → `40일`'), `Hunk 1 must scope reason to 30일->40일:\n${sections[1]}`);
  assert.ok(!sections[1].includes('50건'), `Hunk 1 must NOT repeat Hunk 2 token 50건:\n${sections[1]}`);
  assert.ok(sections[1].includes('**30일**') && sections[1].includes('**40일**'), `Hunk 1 must highlight changed numbers:\n${sections[1]}`);

  // Hunk 2 must mention 50건 -> 60건 ONLY (not 30일) and highlight 50건 / 60건
  assert.ok(sections[2].includes('`50건` → `60건`'), `Hunk 2 must scope reason to 50건->60건:\n${sections[2]}`);
  assert.ok(!sections[2].includes('30일'), `Hunk 2 must NOT repeat Hunk 1 token 30일:\n${sections[2]}`);
  assert.ok(sections[2].includes('**50건**') && sections[2].includes('**60건**'), `Hunk 2 must highlight changed numbers:\n${sections[2]}`);
});

test('25. [v1.5 P1 Context-Review WARNINGs] Emits non-blocking WARNING for added bounds, unverified added facts, and newly added hedging', () => {
  // Added numeric bound on unbounded number
  const rBound = verifyEdit('정원은 30명이다.', '정원은 최대 30명이다.');
  assert.equal(rBound.passed, true, 'Context-review WARNING must stay non-blocking (passed=true)');
  assert.equal(rBound.verdict, 'WARNING');
  assert.ok(rBound.notices.some((n) => n.code === 'BOUND_CONDITION_ADDED'));
  const mdBound = formatComparisonMarkdown('정원은 30명이다.', '정원은 최대 30명이다.', rBound);
  assert.ok(mdBound.includes('[참고 경고]') && mdBound.includes('**최대**'));

  // Newly invented numeric fact
  const rFact = verifyEdit('보관 기간을 준수한다.', '보관 기간 30일을 준수한다.');
  assert.equal(rFact.passed, true);
  assert.equal(rFact.verdict, 'WARNING');
  assert.ok(rFact.notices.some((n) => n.code === 'UNVERIFIED_FACT_ADDED'));

  // Newly added epistemic hedging on declarative sentence
  const rHedge = verifyEdit('복구 중에는 접속이 지연된다.', '복구 중에는 접속이 지연될 수 있다.');
  assert.equal(rHedge.passed, true);
  assert.equal(rHedge.verdict, 'WARNING');
  assert.ok(rHedge.notices.some((n) => n.code === 'MODALITY_ADDED'));

  // Equivalent verb-bound paraphrase ("500건을 초과할 경우" -> "500건을 넘을 경우") must PASS with 0 warnings
  const rEquiv = verifyEdit('동시 요청이 500건을 초과할 경우 지연된다.', '동시 요청이 500건을 넘을 경우 지연된다.');
  assert.equal(rEquiv.verdict, 'PASS', `Expected PASS for equivalent > bound, got: ${JSON.stringify(rEquiv)}`);
});
