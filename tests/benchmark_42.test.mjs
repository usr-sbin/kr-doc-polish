import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyEdit, formatComparisonMarkdown } from '../scripts/verify_edit.mjs';

const pairs = [
  [
    '정산 기준',
    '수수료는 부가세를 제외한 결제액의 3%다. 환불액은 다음 달에 차감한다.',
    '환불액은 다음 달에 차감한다. 수수료는 부가세를 뺀 결제액의 3%다.',
    '부가세를 제외한',
    '부가세를 포함한',
  ],
  [
    '영업일',
    '검수 완료 후 5영업일 이내에 지급한다. 송금 수수료는 발주사가 부담한다.',
    '발주사가 송금 수수료를 부담하며 검수 완료 후 5영업일 이내에 지급한다.',
    '5영업일',
    '5일',
  ],
  [
    '중첩 예외',
    '해외 주문은 교환 대상에서 제외한다. 다만 배송 중 파손된 상품은 교환한다.',
    '해외 주문은 교환할 수 없다. 다만 배송 중 파손된 상품은 교환한다.',
    '파손된 상품은 교환한다',
    '파손된 상품도 교환하지 않는다',
  ],
  [
    '승인 순서',
    '담당자가 신청하고 팀장이 승인한 뒤 재무팀이 지급한다. 긴급 건도 같은 순서를 따른다.',
    '긴급 건도 담당자 신청, 팀장 승인, 재무팀 지급 순으로 처리한다.',
    '팀장이 승인한 뒤 재무팀이 지급한다',
    '재무팀이 지급한 뒤 팀장이 승인한다',
  ],
  [
    '단위 환산',
    '첨부 한도는 파일당 2,000KB다. 이 문서에서는 1MB를 1,000KB로 계산한다.',
    '첨부 한도는 파일당 2MB다. 이 문서에서는 1MB를 1,000KB로 계산한다.',
    '파일당',
    '메일당',
  ],
  [
    '구간 양끝',
    '할인은 10개 이상 20개 미만에 적용한다. 배송비는 별도다.',
    '배송비는 별도다. 10개 이상이면서 20개 미만이면 할인을 적용한다.',
    '20개 미만',
    '20개 이하',
  ],
  [
    '시간대',
    '접수는 2027년 3월 4일 09:00 KST에 마감한다. 서버 수신 시각을 기준으로 한다.',
    '서버 수신 시각 기준으로 2027년 3월 4일 오전 9시 KST에 접수를 마감한다.',
    'KST',
    'UTC',
  ],
  [
    '표 열 바인딩',
    '| 구분 | 읽기 | 쓰기 |\n|---|---|---|\n| 외부 | 허용 | 금지 |\n| 내부 | 허용 | 허용 |',
    '| 구분 | 쓰기 | 읽기 |\n|---|---|---|\n| 외부 | 금지 | 허용 |\n| 내부 | 허용 | 허용 |',
    '읽기 | 쓰기',
    '쓰기 | 읽기',
  ],
  [
    'API 경로',
    '조회는 `GET /v1/orders`를 사용한다. 취소는 `POST /v1/cancel`로 요청한다.',
    '취소는 `POST /v1/cancel`로 요청한다. 조회에는 `GET /v1/orders`를 쓴다.',
    '/v1/cancel',
    '/v2/cancel',
  ],
  [
    '링크 대상',
    '[신청서](https://example.org/apply)를 제출한다. [철회서](https://example.org/cancel)는 별도로 접수한다.',
    '[신청서](https://example.org/apply)를 제출한다. [철회서](https://example.org/cancel)는 따로 받는다.',
    'org/apply',
    'org/cancel',
  ],
  [
    '누적 한도',
    '쿠폰은 계정당 월 2회까지 쓸 수 있다. 한 주문에는 1장만 적용한다.',
    '한 주문에는 1장만 적용한다. 계정별로 매월 최대 2회 쿠폰을 사용할 수 있다.',
    '계정당',
    '기기당',
  ],
  [
    '의무 면제',
    '정기 점검 때는 사전 신고를 하지 않아도 된다. 사고가 발생하면 즉시 신고해야 한다.',
    '정기 점검 때는 사전 신고 의무가 없다. 사고가 발생하면 즉시 신고해야 한다.',
    '하지 않아도 된다',
    '하면 안 된다',
  ],
  [
    '성과 기준',
    '오류율은 전체 요청 중 실패한 요청의 비율이다. 재시도는 분모와 분자에서 모두 제외한다.',
    '오류율은 실패한 요청 수를 전체 요청 수로 나눈 값이다. 재시도는 분자와 분모에서 모두 제외한다.',
    '분모와 분자에서 모두',
    '분자에서만',
  ],
  [
    '복수 기한',
    '초안은 승인 후 24시간 이내, 최종본은 승인 후 72시간 이내에 제출한다.',
    '승인 후 24시간 안에 초안을, 72시간 안에 최종본을 제출한다.',
    '72시간',
    '48시간',
  ],
  [
    '조건부 확률',
    '예비 분석에서는 개선 가능성이 있다. 표본이 작아 효과의 크기는 확정하기 어렵다.',
    '예비 분석에서는 개선될 여지가 있다. 표본이 작아 효과의 크기는 확정하기 어렵다.',
    '개선 가능성이 있다',
    '개선이 입증됐다',
  ],
  [
    '설정 블록',
    '운영 환경 설정은 다음과 같다.\n```json\n{"retry":3,"cache":false}\n```',
    '운영 환경에는 아래 설정을 적용한다.\n```json\n{"retry":3,"cache":false}\n```',
    'false',
    'true',
  ],
];

const cases = [];
for (const [name, a, b, x, y] of pairs) {
  const wrap = (t) => `# ${name}\n\n${t}\n\n## 문의\n문의는 운영팀이 받는다.`;
  cases.push([`${name} (유지)`, wrap(a), wrap(b), 'PASS', 'light']);
  cases.push([`${name} (변경)`, wrap(a), wrap(a.replace(x, y)), 'ERROR', 'light']);
}

const doc = (names, amount = 30) =>
  names.map((n, i) => `## ${n}\n${i ? '담당 부서가 확인한다.' : `보관 기간은 ${amount}일이다.`}`).join('\n\n');
const hA = ['보관', '승인', '공지', '문의'];
const hB = ['보존', '결재', '공지', '문의'];

for (const [n, x, y, e, m = 'light'] of [
  ['경계 75%', hA, ['보존', ...hA.slice(1)], 'PASS'],
  ['경계 아래 50%', hA, hB, 'WARNING'],
  ['제목 하나', ['보관'], ['보존'], 'PASS'],
  ['제목 둘 중 하나 변경', hA.slice(0, 2), hB.slice(1, 3).map((v, i) => (i ? '승인' : v)), 'WARNING'],
  ['balanced 모드', hA, hB, 'PASS', 'balanced'],
  ['deep 모드', hA, hB, 'PASS', 'deep'],
  ['제목 순서 변경', hA, [hA[0], hA[2], hA[1], hA[3]], 'PASS'],
  ['같은 제목 세 번 중 두 곳 변경', ['보관', '문의', '문의', '문의'], ['보관', '연락', '상담', '문의'], 'WARNING'],
  ['오류와 경고 동시', hA, hB, 'ERROR'],
  ['제목 전부 변경', hA, ['보존', '결재', '안내', '연락'], 'WARNING'],
]) {
  cases.push([`WARNING:${n}`, doc(x), doc(y, n === '오류와 경고 동시' ? 40 : 30), e, m]);
}

cases.forEach(([label, orig, edit, expectedVerdict, mode], idx) => {
  test(`Advanced #${idx + 1}: ${label} (${mode}) -> ${expectedVerdict}`, () => {
    const res = verifyEdit(orig, edit, { mode });
    assert.equal(
      res.verdict,
      expectedVerdict,
      `#${idx + 1} ${label}: expected ${expectedVerdict}, got ${res.verdict} | errors=${JSON.stringify(res.errors)} | notices=${JSON.stringify(res.notices)}`
    );

    const md = formatComparisonMarkdown(orig, edit, res);
    assert.ok(md.includes(`**${expectedVerdict}**`), 'Markdown report must show verdict');
    if (expectedVerdict === 'ERROR') {
      assert.ok(
        md.includes('[검토 필요]'),
        `#${idx + 1} ${label}: ERROR verdict must attach [검토 필요] to a changed hunk!\n${md}`
      );
    }
    if (expectedVerdict === 'WARNING') {
      assert.ok(
        md.includes('[참고 경고]'),
        `#${idx + 1} ${label}: WARNING verdict must attach [참고 경고] to a changed hunk!\n${md}`
      );
    }
  });
});
