import test from 'node:test';
import assert from 'node:assert/strict';
import { createSemanticTemplate, verifyEdit, restoreEdit, formatComparisonMarkdown } from '../scripts/verify_edit.mjs';

const fact = (id, subject, action, object, extra = {}) =>
  ({ id, subject, action, object, status: 'FACT', polarity: 'positive', ...extra });
const link = (original, edited, forward = 'ENTAILED', reverse = 'ENTAILED') =>
  ({ original, edited, forward, reverse });
function review(before, after, a, b, comparisons) {
  const data = createSemanticTemplate(before, after);
  assert.equal(data.original.length, a.length);
  assert.equal(data.edited.length, b.length);
  a.forEach((claims, i) => { data.original[i].claims = claims; });
  b.forEach((claims, i) => { data.edited[i].claims = claims; });
  data.comparisons = comparisons;
  return data;
}
function check(before, after, data, requireSemantic = true) {
  return verifyEdit(before, after, { semanticReview: data, requireSemantic });
}
const src = '다온랩은 서비스를 출시했습니다.';
const dst = '서비스는 다온랩이 출시했습니다.';
const original = fact('a', '다온랩', '출시', '서비스');
const edited = { ...original, id: 'b' };
const valid = () => review(src, dst, [[original]], [[edited]], [link('a', 'b')]);

test('no agent report means NOT_CHECKED and optional strict mode blocks release', () => {
  const result = verifyEdit(src, dst);
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.summary.semantic.status, 'NOT_CHECKED');
  assert.match(formatComparisonMarkdown(src, dst, result), /NOT_CHECKED/);
  assert.equal(verifyEdit(src, dst, { requireSemantic: true }).passed, false);
});

test('grounded paraphrase supports both directions and reports positions', () => {
  const result = check(src, dst, valid());
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.summary.semantic.status, 'PASS');
  assert.equal(result.summary.semantic.forward.ENTAILED, 1);
  assert.equal(result.summary.semantic.reverse.ENTAILED, 1);
  assert.equal(result.semanticChecks[0].editSentence, 1);
});

test('unlisted firms cannot trade responsibilities even when the agent claims equivalence', () => {
  const a = '다온랩은 설계를 맡고 바른텍은 제작을 맡습니다.';
  const b = '바른텍은 설계를 맡고 다온랩은 제작을 맡습니다.';
  const before = [fact('a', '다온랩', '맡', '설계'), fact('b', '바른텍', '맡', '제작')];
  const after = [fact('c', '바른텍', '맡', '설계'), fact('d', '다온랩', '맡', '제작')];
  for (const matches of [[link('a', 'c'), link('b', 'd')], [link('a', 'd'), link('b', 'c')]]) {
    const r = check(a, b, review(a, b, [before], [after], matches));
    assert.equal(r.summary.ruleVerdict, 'PASS');
    assert.equal(r.summary.semantic.status, 'ERROR');
    assert.ok(r.errors.some(e => e.code === 'SEMANTIC_ROLE_CHANGED'));
  }
});

test('certificate recipient and applicant cannot switch across sentences', () => {
  const a = '다온랩이 인증을 받았습니다. 바른텍은 심사를 신청했습니다.';
  const b = '바른텍이 인증을 받았습니다. 다온랩은 심사를 신청했습니다.';
  const r = check(a, b, review(a, b,
    [[fact('a', '다온랩', '받', '인증')], [fact('b', '바른텍', '신청', '심사')]],
    [[fact('c', '바른텍', '받', '인증')], [fact('d', '다온랩', '신청', '심사')]],
    [link('a', 'c'), link('b', 'd')]));
  assert.equal(r.summary.semantic.status, 'ERROR');
  assert.equal(r.semanticChecks[1].sentence, 2);
});

test('one clause can add an unsupported fact or drop an original one', () => {
  const changed = '다온랩은 자체 개발한 서비스를 출시했습니다.';
  const expanded = [edited, fact('extra', '다온랩', '자체 개발', '서비스')];
  const overlooked = check(src, changed, review(src, changed, [[original]], [[edited]], [link('a', 'b')]));
  assert.equal(overlooked.summary.semantic.status, 'UNCERTAIN');
  assert.equal(overlooked.passed, false);
  const r = check(src, changed, review(src, changed, [[original]], [expanded], [link('a', 'b')]));
  assert.equal(r.summary.semantic.added, 1);
  assert.ok(r.errors.some(e => e.code === 'SEMANTIC_CLAIM_ADDED' && e.editLines[0] === 1));
  const reversed = check(changed, src, review(changed, src, [expanded], [[original]], [link('b', 'a')]));
  assert.equal(reversed.summary.semantic.removed, 1);
  assert.ok(reversed.errors.some(e => e.code === 'SEMANTIC_CLAIM_REMOVED' && e.lines[0] === 1));
});

test('reordered clauses and sentence splits retain atomic bindings', () => {
  const a = '다온랩은 설계를 맡고 바른텍은 제작을 담당합니다.';
  const b = '바른텍은 제작을 맡습니다. 다온랩은 설계를 담당합니다.';
  const r = check(a, b, review(a, b,
    [[fact('a', '다온랩', '맡', '설계'), fact('b', '바른텍', '담당', '제작')]],
    [[fact('c', '바른텍', '맡', '제작')], [fact('d', '다온랩', '담당', '설계')]],
    [link('a', 'd'), link('b', 'c')]));
  assert.equal(r.summary.semantic.status, 'PASS');
  assert.equal(r.summary.semantic.matched, 2);
});

test('uncertainty and either direction of neutral evidence remain visible and can block release', () => {
  for (const [f, r, code] of [['UNCERTAIN', 'ENTAILED', 'SEMANTIC_UNCERTAIN'],
    ['NEUTRAL', 'ENTAILED', 'SEMANTIC_UNSUPPORTED'], ['ENTAILED', 'NEUTRAL', 'SEMANTIC_LOSS']]) {
    const data = valid();
    data.comparisons = [link('a', 'b', f, r)];
    const optional = check(src, dst, data, false);
    assert.equal(optional.verdict, 'WARNING');
    assert.equal(optional.summary.semantic.status, 'UNCERTAIN');
    assert.ok(optional.notices.some(n => n.code === code));
    assert.equal(check(src, dst, data).passed, false);
  }
});

test('contradiction, status and polarity changes override agent approval', () => {
  for (const change of [{ status: 'PLAN' }, { polarity: 'negative' }, null]) {
    const data = valid();
    if (change) data.edited[0].claims = [{ ...edited, ...change }];
    else data.comparisons[0].reverse = 'CONTRADICTION';
    assert.equal(check(src, dst, data).summary.semantic.status, 'ERROR');
  }
});

test('incomplete changed-sentence coverage, blank reviews and pending templates cannot pass', () => {
  const draft = dst + ' 자료는 별도로 제공합니다.';
  const data = createSemanticTemplate(src, draft);
  for (const d of [data, { ...data, original: [], edited: [] }]) {
    const r = check(src, draft, d);
    assert.equal(r.summary.semantic.uncovered, 3);
    assert.equal(r.summary.semantic.status, 'UNCERTAIN');
    assert.equal(r.passed, false);
  }
  const partial = { ...valid(), editedSha256: data.editedSha256 };
  assert.equal(check(src, draft, partial).summary.semantic.uncovered, 1);
});

test('evidence cannot be fabricated or attached to a different source revision', () => {
  for (const mutate of [
    d => { d.original[0].quote = '다온랩은'; },
    d => { d.edited[0].line = 42; },
    d => { d.edited[0].claims = [{ ...edited, subject: '바른텍' }]; },
    d => { d.edited[0].claims = [{ ...edited, context: [{ line: 1, quote: '거짓' }] }]; },
    d => { d.original.push(d.original[0]); },
    d => { d.edited[0].claims.push(edited); },
    d => { d.comparisons.push(d.comparisons[0]); },
    d => { d.comparisons[0].edited = 'missing'; },
    d => { delete d.comparisons[0].reverse; },
    d => { d.comparisons[0].forward = '__proto__'; },
  ]) {
    const d = valid();
    mutate(d);
    assert.equal(check(src, dst, d, false).summary.semantic.status, 'ERROR');
  }
  for (const [a, b] of [[src + ' ', dst], [src, dst + '\n']]) {
    assert.ok(check(a, b, valid()).errors.some(e => e.code === 'SEMANTIC_STALE'));
  }
});

test('context can resolve an omitted actor but hidden Markdown cannot be cited', () => {
  const head = '다온랩은 공급사입니다.\n<!-- 바른텍 -->\n';
  const a = head + src, b = head + '서비스를 출시했습니다.';
  const claim = { ...edited, context: [{ line: 1, quote: '다온랩' }] };
  const data = review(a, b, [[original]], [[claim]], [link('a', 'b')]);
  assert.equal(check(a, b, data).summary.semantic.status, 'PASS');
  claim.context = [{ line: 2, quote: '바른텍' }];
  claim.subject = '바른텍';
  assert.equal(check(a, b, data).summary.semantic.status, 'ERROR');
});

test('an approved semantic review cannot suppress the numeric verifier or carry through restoration', () => {
  const a = '다온랩은 서비스 30개를 출시했습니다.';
  const b = '다온랩은 서비스 20개를 출시했습니다.';
  const data = review(a, b, [[original]], [[edited]], [link('a', 'b')]);
  const r = check(a, b, data);
  assert.equal(r.summary.semantic.status, 'PASS');
  assert.equal(r.summary.ruleVerdict, 'ERROR');
  assert.equal(r.verdict, 'ERROR');
  assert.ok(r.errors.some(e => e.code === 'MISSING_FACT_OR_CODE'));
  assert.throws(() => restoreEdit(a, b, { semanticReview: data }), /INVALID_ARGUMENTS/);
});
