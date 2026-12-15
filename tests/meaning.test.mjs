import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalizeNumericToken, formatComparisonMarkdown, verifyEdit } from '../scripts/verify_edit.mjs';

const rejects = (before, after, code, opts) => {
  const report = verifyEdit(before, after, opts);
  assert.ok(report.errors.some(e => e.code === code), JSON.stringify(report));
  assert.equal(report.verdict, 'ERROR');
  return report;
};

test('P0: location changed with the rest of the sentence unchanged', () => {
  const r = rejects('우리 회사는 서울에서 출발합니다.', '우리 회사는 부산에서 출발합니다.', 'ENTITY_CHANGED');
  assert.deepEqual(r.errors[0].lines, [1]);
  const duplicate = rejects('서울에서 출발합니다.\n서울에서 도착합니다.', '부산에서 출발합니다.\n서울에서 도착합니다.', 'ENTITY_CHANGED');
  assert.deepEqual(duplicate.errors[0].lines, [1]);
});

test('P0: weekday and weekend hours cannot trade places', () => {
  rejects('신청은 평일 9시, 주말 10시에 시작합니다.', '신청은 평일 10시, 주말 9시에 시작합니다.', 'NUMBER_CONTEXT_SWAP');
});

test('P0: new non-numeric claims require review even if the price is intact', () => {
  const before = '수수료는 10%입니다.';
  const after = before + ' 업계 최초로 인증받았습니다.';
  rejects(before, after, 'UNSUPPORTED_CLAIM_ADDED');
});

test('native Korean, minutes, meridiem, timezone and midnight are equivalent to the right clocks', () => {
  for (const [a, b] of [
    ['9시', '09:00'], ['9 시 30 분', '09:30'], ['오전 열두 시', '00:00'],
    ['오후 두 시 반', '14:30'], ['오후 12시', '12:00'], ['아홉 시 KST', '00:00 UTC'],
    ['오후 2:30', '14:30'], ['오전 12:30', '00:30'],
  ]) {
    assert.equal(canonicalizeNumericToken(a), canonicalizeNumericToken(b), a);
    assert.equal(verifyEdit('접수는 ' + a + '에 시작합니다.', '접수는 ' + b + '에 시작합니다.').verdict, 'PASS', a);
  }
});

test('durations and prose are not interpreted as time of day', () => {
  assert.equal(verifyEdit('1시간 30분', '90분').verdict, 'PASS');
  for (const time of ['한 시간 반', '1시간 반', '한 시간 30분']) assert.equal(verifyEdit(time, '90분').verdict, 'PASS', time);
  rejects('세 시간을 기다립니다.', '두 시간을 기다립니다.', 'MISSING_FACT_OR_CODE');
  assert.notEqual(canonicalizeNumericToken('9시간'), canonicalizeNumericToken('9시'));
  assert.equal(verifyEdit('한 시점에 두 시스템을 점검한다.', '동시에 시스템 두 개를 점검한다.').passed, true);
  rejects('평일 아홉 시, 주말 열 시', '평일 열 시, 주말 아홉 시', 'NUMBER_CONTEXT_SWAP');
  rejects('회의는 9시입니다.', '회의는 9시 반입니다.', 'MISSING_FACT_OR_CODE');
});

test('entity checks cover people, providers, institutions and routes', () => {
  for (const [a, b] of [
    ['담당자는 김민수입니다.', '담당자는 박영희입니다.'],
    ['김지훈 팀장이 검토합니다.', '이하나 팀장이 검토합니다.'],
    ['호스팅은 AWS를 사용합니다.', '호스팅은 Azure를 사용합니다.'],
    ['서울대학교에서 주최합니다.', '고려대학교에서 주최합니다.'],
    ['서울에서 부산으로 출발합니다.', '부산에서 서울로 출발합니다.'],
    ['본사는 서울, 지사는 부산입니다.', '본사는 부산, 지사는 서울입니다.'],
    ['개최지: 대전', '개최지: 세종'],
  ]) rejects(a, b, 'ENTITY_CHANGED');
});

test('case particles, reordered place names and excluded blocks avoid spurious drift', () => {
  for (const [a, b] of [
    ['서울에서 출발합니다.', '서울특별시에서 출발합니다.'],
    ['서울에서 설명회를 엽니다.', '서울에 설명회가 열립니다.'],
    ['서울과 부산을 잇습니다.', '부산과 서울을 잇습니다.'],
    ['김민수 팀장이 확인합니다.', '김민수 팀장은 확인합니다.'],
    ['> 서울에서 출발합니다.', '> 부산에서 출발합니다.'],
    ['업무를 시작합니다.', '업무를 시작합니다. [확인 필요: 부산 인증 획득 여부]'],
    ['신청하고 팀장이 승인한다.', '신청 후 팀장이 승인한다.'],
    ['담당자가 안내합니다.', '담당자가 설명합니다.'],
  ]) assert.equal(verifyEdit(a, b).verdict, 'PASS', a);
});

test('explicit protected terminology is literal and occurrence aware', () => {
  const opts = { protect: ['결솔+', '새봄팀'] };
  rejects('결솔+ 배포\n결솔+ 담당은 새봄팀', '결솔 배포\n결솔+ 담당은 새봄팀', 'PROTECTED_TERM_CHANGED', opts);
  assert.equal(verifyEdit('결솔+ 담당은 새봄팀', '새봄팀 담당은 결솔+', opts).verdict, 'PASS');
});

test('a new unsupported claim attaches to the correct insertion', () => {
  const a = '배송을 시작합니다.\n\n접수합니다.';
  const b = '배송을 시작합니다.\n세계 최초로 특허를 획득했습니다.\n\n접수합니다.';
  const r = rejects(a, b, 'UNSUPPORTED_CLAIM_ADDED');
  assert.deepEqual(r.errors[0].editLines, [2]);
  assert.match(formatComparisonMarkdown(a, b, r), /추가 L2.*검토 필요/);
});

test('unsupported claims cannot be introduced by replacing a pre-existing claim', () => {
  rejects('국내 최초로 인증받았습니다.', '세계 최초로 인증받았습니다.', 'UNSUPPORTED_CLAIM_ADDED');
  rejects('예약을 받습니다.', '예약을 받습니다. 업계 1위입니다.', 'UNSUPPORTED_CLAIM_ADDED');
  rejects('인증을 받지 않았습니다.', '인증을 받았습니다.', 'UNSUPPORTED_CLAIM_ADDED');
  rejects('특허를 획득했습니다.', '제품을 판매합니다.', 'CLAIM_REMOVED');
});

test('plans, questions, quotations and negation do not count as new achievements', () => {
  for (const s of ['인증을 받을 예정입니다.', '인증을 받지 않았습니다.', '인증을 받았나요?',
    '인증을 받기 위해 준비합니다.', '인증을 받으면 시작합니다.', '인증을 받은 것은 아닙니다.', '“업계 최초로 인증받았습니다.”라는 예문입니다.']) {
    const report = verifyEdit('계획을 공유합니다.', '계획을 공유합니다. ' + s);
    assert.ok(!report.errors.some(e => e.code === 'UNSUPPORTED_CLAIM_ADDED'), s);
  }
});

test('unpaired statement addition and deletion surface as review notices', () => {
  const a = '자료를 저장합니다.';
  const b = a + ' 고객 정보는 별도 보관합니다.';
  assert.ok(verifyEdit(a, b).notices.some(n => n.code === 'STATEMENT_ADDED'));
  assert.ok(verifyEdit(b, a).notices.some(n => n.code === 'STATEMENT_REMOVED'));
  assert.equal(verifyEdit(b, '고객 정보는 별도 보관합니다. ' + a).verdict, 'PASS');
  const revised = verifyEdit('서류를 꼼꼼하게 검토한 후 기록합니다.', '서류를 검토한 후 기록합니다. 고객 정보는 외부 기관에 전송합니다.');
  assert.ok(revised.notices.some(n => n.code === 'STATEMENT_ADDED'));
});
