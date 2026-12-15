import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDocument } from '../scripts/analyze_doc.mjs';
import { verifyEdit, restoreEdit } from '../scripts/verify_edit.mjs';

// Synthetic minimal pairs, not a sample of human authors.
const pairs = [
  ['CHATBOT_FRAME', '물론입니다! 요청하신 내용을 아래에 정리했습니다. 추가 질문이 있으시면 언제든 말씀해 주세요.',
    '문의 사항은 운영팀에 알려 주세요.'],
  ['CHATBOT_FRAME', '필요하시면 표로 다시 정리해 드릴게요.', '설문 결과는 표로 정리했습니다.'],
  ['DOUBLE_PASSIVE', '이 기능은 지원되어지고 있으며, 관련 작업이 수행되어지고 있습니다.',
    '이 기능은 지원되며 관련 작업을 진행하고 있습니다.'],
  ['DOUBLE_PASSIVE', '보고서가 잘못 쓰여졌습니다.', '보고서가 잘못 쓰였습니다.'],
  ['LITERAL_TRANSLATION', '이 시장을 세 가지 렌즈로 살펴보자. 변화의 축은 가격과 품질이다.',
    '이 카메라는 세 가지 렌즈로 같은 피사체를 촬영합니다.'],
  ['LITERAL_TRANSLATION', '시장의 변화가 성장을 드라이브합니다.', '백업 파일을 드라이브에 저장합니다.'],
  ['LITERAL_TRANSLATION', '논의는 결국 비용 문제에 닫힌다.', '예산안 접수 창구는 정오에 닫힌다.'],
  ['NOMINALIZATION_CLUSTER', '검토를 진행했습니다.\n자료에 대한 분석이 이루어졌습니다.', '검토를 진행했습니다.'],
  ['PASSIVE_CLUSTER', '실험이 수행되었습니다.\n자료가 제공됩니다.\n결과가 확인되었습니다.',
    '검체는 밀봉된 상태로 전달되었습니다.'],
  ['VAGUE_BUSINESS_LANGUAGE', '차별화된 가치를 제공합니다.\n시너지를 극대화합니다.', '가시적인 성과는 아직 없습니다.'],
  ['PARENTHETICAL_ENGLISH', '문제(Problem)와 목표(Goal), 결과(Result)를 정리합니다.',
    '목표(Goal)와 지연 시간(p95)을 확인합니다.'],
  ['REDUNDANT_MODIFIERS', '사전에 미리 예약해 주세요.', '사전에 예약해 주세요.'],
  ['CONVERSATIONAL_FLATTERY', '정말 날카로운 질문입니다!', '학생들이 질문을 준비했습니다.'],
  ['DECORATIVE_EMPHASIS', '🚀 시작\n✨ 설치\n🎯 결과', '💡 전원을 먼저 확인하세요.'],
];

for (const [code, awkward, clean] of pairs) {
  test(code + ' / ' + awkward.slice(0, 20), () => {
    const report = analyzeDocument(awkward);
    const finding = report.warnings.find(w => w.code === code);
    assert.ok(finding, JSON.stringify(report.warnings));
    assert.ok(['high', 'medium', 'low'].includes(finding.severity));
    assert.ok(finding.lines.every(n => report.recommendation.focusLines.includes(n)));
    assert.equal(analyzeDocument(clean).status, 'pass', clean);
  });
}

test('ignore style examples in protected spans and blocks', () => {
  const example = '처리되어지고 있습니다.';
  const text = ['---', example, '---', '> ' + example, '`' + example + '`', '“' + example + '”',
    '‘' + example + '’', '| ' + example + ' |', '<!-- ' + example + ' -->', '~~~', example, '~~~'].join('\n');
  assert.equal(analyzeDocument(text).status, 'pass');
});

test('profiles preserve academic passive voice, engineering lists and intentional metaphors', () => {
  const passive = pairs.find(([code]) => code === 'PASSIVE_CLUSTER')[1];
  const academic = analyzeDocument('# 논문 초록\n' + passive);
  assert.equal(academic.profile, 'academic');
  assert.equal(academic.status, 'pass');
  assert.equal(analyzeDocument(passive, { profile: 'tech-spec' }).status, 'pass');
  const column = analyzeDocument('# 칼럼\n이 시장을 세 가지 렌즈로 봅니다.');
  assert.equal(column.profile, 'column');
  assert.equal(column.warnings[0].severity, 'low');
});

test('automatic review routing changes with evidence and respects explicit mode', () => {
  assert.equal(analyzeDocument('기록을 저장합니다.').recommendation.route, 'check');
  const draft = '물론입니다! 요청하신 내용을 정리했습니다.\n작업이 수행되어지고 있습니다.';
  assert.equal(analyzeDocument(draft).recommendation.route, 'section-review');
  assert.equal(verifyEdit(draft, draft, { mode: 'auto' }).mode, 'deep');
  assert.equal(verifyEdit(draft, draft, { mode: 'light' }).mode, 'light');
  for (const mode of ['light', 'balanced', 'deep', 'auto']) {
    assert.equal(verifyEdit('평일 9시', '평일 8시', { mode }).passed, false);
  }
});

test('mode budgets distinguish light, balanced and deep without penalizing tiny inputs', () => {
  const lines = Array.from({ length: 10 }, (_, i) => '운영팀은 매일 오전에 지점 ' + i + ' 기록을 확인합니다.');
  const before = lines.join('\n');
  const edited = n => lines.map((l, i) => i < n ? l.replace('확인합니다', '점검합니다') : l).join('\n');
  const over = (n, mode) => verifyEdit(before, edited(n), { mode }).notices.some(x => x.code === 'OVER_EDIT');
  assert.equal(over(5, 'light'), true);
  assert.equal(over(5, 'balanced'), false);
  assert.equal(over(8, 'balanced'), true);
  assert.equal(over(8, 'deep'), false);
  assert.equal(verifyEdit(before, edited(5)).summary.quality.sentenceTouchRate, 0.5);
  assert.equal(verifyEdit('저장합니다.', '기록합니다.').summary.quality.measured, false);
});

test('changing warning types cannot hide a newly introduced double passive', () => {
  const report = verifyEdit('사전에 미리 예약합니다.', '예약이 처리되어지고 있습니다.');
  assert.ok(report.errors.some(e => e.code === 'STYLE_INTRODUCED'));
  assert.deepEqual(report.summary.quality.resolved, ['REDUNDANT_MODIFIERS']);
  assert.deepEqual(report.summary.quality.introduced, ['DOUBLE_PASSIVE']);
  const metaphor = verifyEdit('시장 변화를 살펴봅니다.', '이 시장을 세 가지 렌즈로 살펴봅니다.', { profile: 'column' });
  assert.equal(metaphor.verdict, 'WARNING');
  assert.ok(metaphor.notices.some(n => n.code === 'STYLE_INTRODUCED'));
  const repeated = verifyEdit('처리되어지고 있습니다.\n접수됩니다.', '처리되어지고 있습니다.\n접수되어지고 있습니다.');
  assert.ok(repeated.errors.some(e => e.code === 'STYLE_INTRODUCED'));
});

test('local recovery keeps other sentences, BOM and CRLF, then verifies the candidate', () => {
  const orig = '우리 회사는 서울에서 출발합니다. 서류를 확인하게 됩니다.\n별도 안내입니다.';
  const edited = '\uFEFF우리 회사는 부산에서 출발합니다. 서류를 확인합니다.\r\n별도 안내입니다.';
  const result = restoreEdit(orig, edited);
  assert.equal(result.candidate, edited.replace('부산', '서울'));
  assert.deepEqual(result.recovery, { initialVerdict: 'ERROR', restoredLines: [1] });
  assert.equal(result.verdict, 'PASS');
  assert.equal(verifyEdit(orig, result.candidate).verdict, 'PASS');
});

test('recover introduced style and dropped hedges without touching protected syntax', () => {
  for (const [orig, edit] of [
    ['해당 기능은 다음 분기에 출시할 수 있습니다.', '해당 기능은 다음 분기에 출시합니다.'],
    ['이 기능은 지원됩니다.', '이 기능은 지원되어지고 있습니다.'],
  ]) assert.equal(restoreEdit(orig, edit).candidate, orig);
  for (const [orig, edit] of [
    ['우리 회사는 서울에서 출발합니다.', '우리 회사는 부산에서 출발합니다. 일정은 별도입니다.'],
    ['기본값은 `false`입니다.', '기본값은 `true`입니다.'],
    ['기록을 보관합니다.', '기록을 보관합니다.\n업계 최초로 인증받았습니다.'],
    ['우리는 서울에서 출발합니다.\n`false`', '우리는 부산에서 출발합니다.\n`true`'],
  ]) {
    const result = restoreEdit(orig, edit);
    assert.equal(result.verdict, 'ERROR');
    assert.equal(result.candidate, edit);
    assert.deepEqual(result.recovery.restoredLines, []);
  }
});
