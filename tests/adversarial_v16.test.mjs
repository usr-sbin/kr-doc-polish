import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyEdit, formatComparisonMarkdown } from '../scripts/verify_edit.mjs';

test('v1.6 #23: Detects reference-style Markdown link URL change on definition line and usage swap', () => {
  const origDef = '[신청][doc]을 제출한다.\n\n[doc]: https://example.org/a';
  const editDef = '[신청][doc]을 제출한다.\n\n[doc]: https://example.org/b';
  const resDef = verifyEdit(origDef, editDef);
  assert.equal(resDef.verdict, 'ERROR');
  assert.ok(resDef.errors.some((e) => e.code === 'LINK_TARGET_CHANGED'));
  const mdDef = formatComparisonMarkdown(origDef, editDef, resDef);
  assert.ok(mdDef.includes('### 변경 1 (L3) [검토 필요]'), `Must attach [검토 필요] to L3 ref-def hunk:\n${mdDef}`);

  const origRefSwap = '[신청][a]을 제출한다.\n\n[a]: https://example.org/a\n[b]: https://example.org/b';
  const editRefSwap = '[신청][b]을 제출한다.\n\n[a]: https://example.org/a\n[b]: https://example.org/b';
  const resSwap = verifyEdit(origRefSwap, editRefSwap);
  assert.equal(resSwap.verdict, 'ERROR');
  assert.ok(resSwap.errors.some((e) => e.code === 'LINK_TARGET_CHANGED'));
});

test('v1.6 #24: Detects Markdown autolink URL mutation (<https://example.org/a> -> /b)', () => {
  const orig = '자세한 안내는 <https://example.org/a>에서 확인한다.';
  const edit = '자세한 안내는 <https://example.org/b>에서 확인한다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'LINK_TARGET_CHANGED'));
  const md = formatComparisonMarkdown(orig, edit, res);
  assert.ok(md.includes('[검토 필요]') && md.includes('https://example.org/a'));
});

test('v1.6 #26: Detects Unicode minus sign flip (+3.5% -> −3.5%) while allowing ASCII/Unicode minus equivalence', () => {
  const orig = '변동률은 +3.5%다.';
  const edit = '변동률은 \u22123.5%다.'; // U+2212 MINUS SIGN
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'MISSING_FACT_OR_CODE'));

  // Equivalent Unicode minus vs ASCII minus must PASS
  const equiv = verifyEdit('변동률은 -3.5%다.', '변동률은 \u22123.5%다.');
  assert.equal(equiv.verdict, 'PASS');
});

test('v1.6 #28: Detects baseline date offset flip (승인 다음 날부터 14일 -> 승인 당일부터 14일)', () => {
  const orig = '승인 다음 날부터 14일 이내에 지급한다.';
  const edit = '승인 당일부터 14일 이내에 지급한다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'OBLIGATION_OR_LOGIC_DRIFT'));
});

test('v1.6 #30: Detects opposing responsibility/party flip (판매자 부담 -> 구매자 부담)', () => {
  const orig = '반송비는 판매자 부담으로 처리한다.';
  const edit = '반송비는 구매자 부담으로 처리한다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'OBLIGATION_OR_LOGIC_DRIFT'));
});

test('v1.6 #31: Detects conditional existence polarity flip (승인이 없으면 출금 불가 -> 승인이 있으면 출금 불가)', () => {
  const orig = '승인이 없으면 출금 불가하다.';
  const edit = '승인이 있으면 출금 불가하다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));
});

test('v1.6 #32: Detects value swaps across two separate Markdown tables (same schema or section-bound)', () => {
  // Case A: distinct section headings with identical table schemas
  const origA = [
    '## 서울',
    '| 항목 | 인원 |',
    '|---|---|',
    '| 정원 | 20명 |',
    '',
    '## 부산',
    '| 항목 | 인원 |',
    '|---|---|',
    '| 정원 | 40명 |',
  ].join('\n');
  const editA = [
    '## 서울',
    '| 항목 | 인원 |',
    '|---|---|',
    '| 정원 | 40명 |',
    '',
    '## 부산',
    '| 항목 | 인원 |',
    '|---|---|',
    '| 정원 | 20명 |',
  ].join('\n');
  const resA = verifyEdit(origA, editA);
  assert.equal(resA.verdict, 'ERROR');
  assert.ok(resA.errors.some((e) => e.code === 'TABLE_INTEGRITY_ERROR'));

  // Case B: two separate tables where rows swap between tables
  const origB = [
    '## 1차 배정',
    '| 지역 | 인원 |',
    '|---|---|',
    '| 서울 | 20명 |',
    '',
    '## 2차 배정',
    '| 지역 | 인원 |',
    '|---|---|',
    '| 부산 | 40명 |',
  ].join('\n');
  const editB = [
    '## 1차 배정',
    '| 지역 | 인원 |',
    '|---|---|',
    '| 부산 | 40명 |',
    '',
    '## 2차 배정',
    '| 지역 | 인원 |',
    '|---|---|',
    '| 서울 | 20명 |',
  ].join('\n');
  const resB = verifyEdit(origB, editB);
  assert.equal(resB.verdict, 'ERROR');
  assert.ok(resB.errors.some((e) => e.code === 'TABLE_INTEGRITY_ERROR'));
});

test('v1.6 #33: Detects complete deletion of a Markdown table', () => {
  const orig = [
    '# 권한 안내',
    '',
    '| 구분 | 읽기 | 쓰기 |',
    '|---|---|---|',
    '| 외부 | 허용 | 금지 |',
  ].join('\n');
  const edit = '# 권한 안내\n\n외부 권한을 확인한다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'TABLE_INTEGRITY_ERROR'));
  const md = formatComparisonMarkdown(orig, edit, res);
  assert.ok(md.includes('[검토 필요]') && md.includes('표(L3~L5)가 삭제'));
});

test('v1.6 #41: Detects status flip & per-sentence hedging changes inside the same paragraph', () => {
  // Status flip inside multi-sentence paragraph where sentence 1 already has hedging
  const orig = '복구 중에는 접속이 지연될 수 있다. 결제는 정상이다.';
  const edit = '복구 중에는 접속이 지연될 수 있다. 결제도 지연될 수 있다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'BOUND_OR_POLARITY_FLIP'));

  // Per-sentence hedging addition inside multi-sentence paragraph (no status flip -> WARNING)
  const origH = '복구 중에는 접속이 지연될 수 있다. 정산은 오늘 완료된다.';
  const editH = '복구 중에는 접속이 지연될 수 있다. 정산은 오늘 완료될 수 있다.';
  const resH = verifyEdit(origH, editH);
  assert.equal(resH.verdict, 'WARNING');
  assert.ok(resH.notices.some((n) => n.code === 'MODALITY_ADDED'));
});

test('v1.6 #14 & #15: Detects WARNING even when same bound or number already exists in another paragraph', () => {
  // #14: another paragraph already has 최대 80명, adding 최대 to another 80명 must still WARN
  const orig14 = '행사 정원은 최대 80명이다.\n\n대기자는 80명이다.';
  const edit14 = '행사 정원은 최대 80명이다.\n\n대기자는 최대 80명이다.';
  const res14 = verifyEdit(orig14, edit14);
  assert.equal(res14.verdict, 'WARNING');
  assert.ok(res14.notices.some((n) => n.code === 'BOUND_CONDITION_ADDED'));
  assert.deepEqual(res14.notices[0].lines, [3]);

  // #15: another paragraph already has 14일, adding new 14일 in another hunk must still WARN
  const orig15 = '환불 기한은 14일이다.\n\n보증금은 즉시 반환한다.';
  const edit15 = '환불 기한은 14일이다.\n\n보증금은 14일 이내에 반환한다.';
  const res15 = verifyEdit(orig15, edit15);
  assert.equal(res15.verdict, 'WARNING');
  assert.ok(res15.notices.some((n) => n.code === 'UNVERIFIED_FACT_ADDED'));
  assert.deepEqual(res15.notices[0].lines, [3]);
});

test('v1.6 #22: Same URL used twice blames ONLY the hunk whose URL changed, NOT the label-only hunk', () => {
  const orig = '[신청](https://example.org/a)\n\n[접수](https://example.org/a)';
  const edit = '[신청](https://example.org/b)\n\n[접수하기](https://example.org/a)';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  const linkErr = res.errors.find((e) => e.code === 'LINK_TARGET_CHANGED');
  assert.deepEqual(linkErr.lines, [1], 'Must blame ONLY L1 where URL changed, not L3 where label changed');

  const md = formatComparisonMarkdown(orig, edit, res);
  const sections = md.split('### 변경 ');
  assert.ok(sections[1].startsWith('1 (L1) [검토 필요]'), `Hunk 1 (L1) must be flagged:\n${sections[1]}`);
  assert.ok(sections[2].startsWith('2 (L3)\n') && !sections[2].includes('[검토 필요]'), `Hunk 2 (L3) must NOT be flagged:\n${sections[2]}`);
});

test('v1.6 #13: Same number across 2 hunks warns ONLY the hunk where bound was added', () => {
  const orig = '정원은 80명이다.\n유지 문장.\n대기자는 80명이다.';
  const edit = '정원은 최대 80명이다.\n유지 문장.\n대기 인원은 80명이다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'WARNING');
  const boundNotice = res.notices.find((n) => n.code === 'BOUND_CONDITION_ADDED');
  assert.deepEqual(boundNotice.lines, [1], 'Must warn ONLY L1, not L3');

  const md = formatComparisonMarkdown(orig, edit, res);
  const sections = md.split('### 변경 ');
  assert.ok(sections[1].startsWith('1 (L1) [참고 경고]'), `Hunk 1 must have [참고 경고]:\n${sections[1]}`);
  assert.ok(sections[2].startsWith('2 (L3)\n') && !sections[2].includes('[참고 경고]'), `Hunk 2 must NOT have [참고 경고]:\n${sections[2]}`);
});

test('v1.6 #21: Mutating one occurrence of a duplicate number (30일->40일) while another 30일 stays is ERROR, not WARNING', () => {
  const orig = '보관 기간은 30일이다.\n백업 보관 기간은 30일이다.';
  const edit = '보관 기간은 40일이다.\n백업 보관 기간은 30일이다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR', `Expected ERROR, got ${res.verdict}: ${JSON.stringify(res)}`);
  assert.ok(res.errors.some((e) => e.code === 'MISSING_FACT_OR_CODE'));
  assert.equal(res.notices.filter((n) => n.code === 'UNVERIFIED_FACT_ADDED').length, 0, 'Must NOT emit redundant UNVERIFIED_FACT_ADDED');
  const md = formatComparisonMarkdown(orig, edit, res);
  assert.ok(md.includes('`30일` → `40일`'), `Must display 30일 -> 40일:\n${md}`);
});

test('v1.6 FP #1 & #2: Allows compound time conversion (90분 <-> 1시간 30분) and exclusive role synonyms (성인만 <-> 성인으로 한정한다)', () => {
  const timeRes = verifyEdit('대기 시간은 90분이다.', '대기 시간은 1시간 30분이다.');
  assert.equal(timeRes.verdict, 'PASS', `Expected PASS for 90분 -> 1시간 30분, got: ${JSON.stringify(timeRes)}`);

  const timeResRev = verifyEdit('대기 시간은 1시간 30분이다.', '대기 시간은 90분이다.');
  assert.equal(timeResRev.verdict, 'PASS', `Expected PASS for 1시간 30분 -> 90분, got: ${JSON.stringify(timeResRev)}`);

  const roleRes = verifyEdit('성인만 신청할 수 있다.', '신청 대상은 성인으로 한정한다.');
  assert.equal(roleRes.verdict, 'PASS', `Expected PASS for 성인만 -> 성인으로 한정한다, got: ${JSON.stringify(roleRes)}`);
});
