import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyEdit, formatComparisonMarkdown } from '../scripts/verify_edit.mjs';

function permutations(arr) {
  if (arr.length <= 1) return [arr];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    for (const p of permutations(rest)) {
      out.push([arr[i], ...p]);
    }
  }
  return out;
}

test('v1.7 Problem #1: Anchor-matches reordered numeric changes in the same hunk', () => {
  const orig = '접수 12건, 승인 34건이다.';
  const edit = '승인 35건, 접수 13건이다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  const md = formatComparisonMarkdown(orig, edit, res);
  assert.ok(md.includes('접수 `12건` → `13건`'), `Must pair 접수 12건 -> 13건:\n${md}`);
  assert.ok(md.includes('승인 `34건` → `35건`'), `Must pair 승인 34건 -> 35건:\n${md}`);
  assert.ok(!md.includes('`12건` → `35건`'), `Must NOT mis-pair 12건 -> 35건:\n${md}`);
});

test('v1.7 Problem #2: Emits BOTH ERROR (mutated fact) and WARNING (new fact) in the same hunk', () => {
  const orig = '정원은 25명이다.';
  const edit = '대기자는 11명이며 정원은 26명이다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  assert.ok(res.errors.some((e) => e.code === 'MISSING_FACT_OR_CODE'));
  assert.ok(res.notices.some((n) => n.code === 'UNVERIFIED_FACT_ADDED'), `Must emit WARNING for 11명:\n${JSON.stringify(res)}`);

  const md = formatComparisonMarkdown(orig, edit, res);
  assert.ok(md.includes('정원 `25명` → `26명`'), `Must report 정원 25명 -> 26명:\n${md}`);
  assert.ok(md.includes('대기자 11명'), `Must report 대기자 11명 as WARNING:\n${md}`);
  assert.ok(!md.includes('`25명` → `11명`'), `Must NOT mis-pair 25명 -> 11명:\n${md}`);
});

test('v1.7 Permutations (4! = 24): 24/24 numeric reorder PASS and 24/24 numeric mutation exact pairing accuracy', () => {
  const items = [
    { name: '접수', orig: '12건', edit: '13건' },
    { name: '승인', orig: '34건', edit: '35건' },
    { name: '반려', orig: '56건', edit: '57건' },
    { name: '보류', orig: '78건', edit: '79건' },
  ];
  const origDoc = items.map((x) => `${x.name} ${x.orig}`).join(', ') + '이다.';
  const perms = permutations([0, 1, 2, 3]);
  assert.equal(perms.length, 24);

  for (const p of perms) {
    // 1. Reorder only (values unchanged) -> PASS
    const sameDoc = p.map((idx) => `${items[idx].name} ${items[idx].orig}`).join(', ') + '이다.';
    const resSame = verifyEdit(origDoc, sameDoc);
    assert.equal(resSame.verdict, 'PASS', `Reorder [${p}] with unchanged numbers must PASS: ${JSON.stringify(resSame)}`);

    // 2. Reorder + all values mutated -> ERROR with exact 4/4 anchor pairs
    const mutDoc = p.map((idx) => `${items[idx].name} ${items[idx].edit}`).join(', ') + '이다.';
    const resMut = verifyEdit(origDoc, mutDoc);
    assert.equal(resMut.verdict, 'ERROR', `Reorder [${p}] with mutated numbers must ERROR`);
    const md = formatComparisonMarkdown(origDoc, mutDoc, resMut);
    for (const it of items) {
      assert.ok(
        md.includes(`${it.name} \`${it.orig}\` → \`${it.edit}\``),
        `Permutation [${p}] failed to match ${it.name} ${it.orig}->${it.edit}:\n${md}`
      );
    }
  }
});

test('v1.7 Permutations (4! = 24): Detects ALL 23/23 non-identity same-label link URL swaps across headings', () => {
  const sections = ['접수', '승인', '반려', '보류'];
  const buildDoc = (order) =>
    sections.map((sec, idx) => `## ${sec}\n[상세](https://example.org/${order[idx]})`).join('\n\n');

  const origDoc = buildDoc([0, 1, 2, 3]);
  const perms = permutations([0, 1, 2, 3]);
  assert.equal(perms.length, 24);

  for (const p of perms) {
    const isIdentity = p.every((v, i) => v === i);
    const editDoc = buildDoc(p);
    const res = verifyEdit(origDoc, editDoc);
    if (isIdentity) {
      assert.equal(res.verdict, 'PASS');
    } else {
      assert.equal(res.verdict, 'ERROR', `Link swap permutation [${p}] must be ERROR, got ${res.verdict}`);
      assert.ok(res.errors.some((e) => e.code === 'LINK_TARGET_CHANGED'));
    }
  }
});

test('v1.7 Ambiguous Unanchored Multi-Number Swap: Reports honest unaligned sets instead of wrong guesses', () => {
  const orig = '12건, 34건이다.';
  const edit = '35건, 13건이다.';
  const res = verifyEdit(orig, edit);
  assert.equal(res.verdict, 'ERROR');
  const md = formatComparisonMarkdown(orig, edit, res);
  assert.ok(md.includes('개별 대응 확인 필요'), `Ambiguous unanchored numbers should report unaligned sets:\n${md}`);
});

test('v1.7 Missed #10: Detects full deletion of mandatory, prohibition, and exemption clauses', () => {
  const origOblig = '# 승인 정책\n\n신청은 온라인으로 받는다.\n\n승인은 반드시 서면으로 받아야 한다.';
  const editOblig = '# 승인 정책\n\n신청은 온라인으로 받는다.';
  const resOblig = verifyEdit(origOblig, editOblig);
  assert.equal(resOblig.verdict, 'ERROR');
  assert.ok(resOblig.errors.some((e) => e.code === 'OBLIGATION_OR_LOGIC_DRIFT'));

  const origProhib = '# 보안 규칙\n\n로그를 보관한다.\n\n외부 공유를 금지한다.';
  const editProhib = '# 보안 규칙\n\n로그를 보관한다.';
  const resProhib = verifyEdit(origProhib, editProhib);
  assert.equal(resProhib.verdict, 'ERROR');
  assert.ok(resProhib.errors.some((e) => e.code === 'OBLIGATION_OR_LOGIC_DRIFT'));
});

test('v1.7 Missed #13, #14, #15, #17, #18, #19, #26, #27: Detects all 8 semantic/structural flips', () => {
  // #13 늦은 날 -> 이른 날
  assert.equal(verifyEdit('승인과 입금 중 늦은 날을 기준으로 한다.', '승인과 입금 중 이른 날을 기준으로 한다.').verdict, 'ERROR');

  // #14 한 곳이라도 동의 -> 모두 동의
  assert.equal(verifyEdit('한 곳이라도 동의하면 진행한다.', '모두 동의하면 진행한다.').verdict, 'ERROR');

  // #15 구매 고객 수를 분모로 -> 전체 방문자 수를 분모로
  assert.equal(verifyEdit('구매 고객 수를 분모로 계산한다.', '전체 방문자 수를 분모로 계산한다.').verdict, 'ERROR');

  // #17 회계 음수 괄호 (320만원) -> 320만원 (ERROR) vs -320만원 (PASS)
  assert.equal(verifyEdit('영업손익은 (320만원)이다.', '영업손익은 320만원이다.').verdict, 'ERROR');
  assert.equal(verifyEdit('영업손익은 (320만원)이다.', '영업손익은 -320만원이다.').verdict, 'PASS');

  // #18 기존의 150%로 증가 -> 기존보다 150% 증가
  assert.equal(verifyEdit('트래픽이 기존의 150%로 증가했다.', '트래픽이 기존보다 150% 증가했다.').verdict, 'ERROR');

  // #19 VAT 별도 -> VAT 포함
  assert.equal(verifyEdit('이용 요금은 VAT 별도다.', '이용 요금은 VAT 포함이다.').verdict, 'ERROR');

  // #26 동일 문구 링크 목적지 교환 (불릿 문맥)
  const bulletOrig = '- 접수: [상세](https://example.org/a)\n- 승인: [상세](https://example.org/b)';
  const bulletEdit = '- 접수: [상세](https://example.org/b)\n- 승인: [상세](https://example.org/a)';
  assert.equal(verifyEdit(bulletOrig, bulletEdit).verdict, 'ERROR');

  // #27 HTML 링크 href="/a" -> href="/b"
  const htmlRes = verifyEdit('<a href="/a">신청서</a>를 제출한다.', '<a href="/b">신청서</a>를 제출한다.');
  assert.equal(htmlRes.verdict, 'ERROR');
  assert.ok(htmlRes.errors.some((e) => e.code === 'LINK_TARGET_CHANGED'));
});

test('v1.7 False Positives #1~#4: Allows Korean money conversion, UTC instant equivalence, split tables, and tilde fences', () => {
  // FP #1: 1억 2천만 원 <-> 120,000,000원
  const moneyRes = verifyEdit('예산은 1억 2천만 원이다.', '예산은 120,000,000원이다.');
  assert.equal(moneyRes.verdict, 'PASS', `1억 2천만 원 -> 120,000,000원 must PASS: ${JSON.stringify(moneyRes)}`);

  // FP #2: 09:00 KST <-> 00:00 UTC (same date) PASS; 09:00 KST -> 09:00 UTC ERROR; midnight rollover error caught
  const tzEquiv = verifyEdit('2027년 3월 4일 09:00 KST에 마감한다.', '2027년 3월 4일 00:00 UTC에 마감한다.');
  assert.equal(tzEquiv.verdict, 'PASS', `09:00 KST -> 00:00 UTC must PASS: ${JSON.stringify(tzEquiv)}`);
  const tzWrong = verifyEdit('2027년 3월 4일 09:00 KST에 마감한다.', '2027년 3월 4일 09:00 UTC에 마감한다.');
  assert.equal(tzWrong.verdict, 'ERROR');
  const tzRolloverWrong = verifyEdit('2027년 3월 4일 02:00 KST에 마감한다.', '2027년 3월 4일 17:00 UTC에 마감한다.');
  assert.equal(tzRolloverWrong.verdict, 'ERROR', 'Same date with day-shift rollover must stay ERROR');

  // FP #3: One table split into two tables preserving all rows and values
  const origTable = [
    '| 지역 | 인원 |',
    '|---|---|',
    '| 서울 | 20명 |',
    '| 경기 | 30명 |',
    '| 부산 | 40명 |',
    '| 대구 | 15명 |',
  ].join('\n');
  const splitTables = [
    '| 지역 | 인원 |',
    '|---|---|',
    '| 서울 | 20명 |',
    '| 경기 | 30명 |',
    '',
    '| 지역 | 인원 |',
    '|---|---|',
    '| 부산 | 40명 |',
    '| 대구 | 15명 |',
  ].join('\n');
  const splitRes = verifyEdit(origTable, splitTables);
  assert.equal(splitRes.verdict, 'PASS', `Split table preserving all data must PASS: ${JSON.stringify(splitRes)}`);

  // FP #4: Backtick fence -> tilde fence with identical code content
  const backtickDoc = '설정:\n```json\n{"cache":false}\n```';
  const tildeDoc = '설정:\n~~~json\n{"cache":false}\n~~~';
  const tildeMutDoc = '설정:\n~~~json\n{"cache":true}\n~~~';
  assert.equal(verifyEdit(backtickDoc, tildeDoc).verdict, 'PASS');
  assert.equal(verifyEdit(backtickDoc, tildeMutDoc).verdict, 'ERROR');
});
