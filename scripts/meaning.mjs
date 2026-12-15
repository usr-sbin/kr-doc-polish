// Conservative Korean anchors. These rules compare drafts, not external truth.
const places = [
  '서울', '부산', '인천', '대구', '대전', '광주', '울산', '세종', '제주', '수원', '성남', '판교',
  '춘천', '강릉', '원주', '청주', '천안', '여수', '포항', '창원', '김해', '성수동', '강남구',
  '대한민국', '한국', '미국', '중국', '일본', '독일', '프랑스', '영국', '도쿄', '뉴욕', '런던', '파리',
];
const brands = [
  '삼성전자', 'LG전자', 'SK하이닉스', '현대자동차', '네이버', '카카오', '구글', '마이크로소프트', '아마존', '애플',
  '한국은행', '금융위원회', '공정거래위원회', '개인정보보호위원회', '과학기술정보통신부', '중소벤처기업부',
  'OpenAI', 'Google', 'Microsoft', 'GitHub', 'GitLab', 'Slack', 'AWS', 'Azure', 'GCP',
  'Redis', 'MySQL', 'PostgreSQL', 'MongoDB', 'Oracle', 'Kubernetes', 'Docker',
];
const boundary = '(?=$|[^가-힣A-Za-z0-9]|에서는|에서|으로|까지|부터|에게|입니다|이다|[은는이가을를과와도의에로만](?![가-힣])|[은는이가을를과와도의에로만](?=서|는|도|만))';
const placePattern = new RegExp('(?<![가-힣A-Za-z0-9])(' + places.join('|') +
  ')(?:특별시|광역시|특별자치시|특별자치도|시)?' + boundary, 'gu');
const brandPattern = new RegExp('(?<![가-힣A-Za-z0-9])(' + brands.join('|') + ')' + boundary, 'gu');
const personPattern = /(?<![가-힣])([김이박최정강조윤장임한오서신권황안송전홍유고문손양남배백허노심하곽성차주우구민류나진지엄채원천방공][가-힣]{2})(?=\s+(?:대표|과장|팀장|부장|이사|대리|교수|연구원|매니저|기자|박사|선생님|사원|님|씨))/gu;
const namedSubject = /(?:담당자|대표자|책임자|저자|고객사|회사명|제품명|서비스명|기관명|프로젝트명)[은는이가]\s+([가-힣A-Za-z][가-힣A-Za-z0-9_-]{1,40}?)(?=입니다|이다|이며|이고|님|\s*씨)/gu;
const fieldPattern = /(?:담당자|대표자|책임자|저자|고객사|업체명|회사명|프로젝트명|제품명|기관명|서비스명|출발지|도착지|개최지)\s*[:：]\s*([가-힣A-Za-z][가-힣A-Za-z0-9_-]{1,40})/gu;
const organizationPattern = /(?<![가-힣])([가-힣]{2,12}(?:대학교|공단|공사|연구원|연구소|시청|은행|협회|재단|주식회사))(?=$|[^가-힣]|에서|으로|[은는이가을를과와의에])/gu;

const claims = [
  ['순위', /(?:국내|세계|업계|업종|시장|업계\s*내|대한민국)\s*(?:최초|유일|최대|최고|최저|최소|최상위|선두|일위|\d+\s*위)/],
  ['인증', /(?:공식\s*)?인증(?:을|도|까지)?\s*(?:획득|취득|통과|받|완료|확보|됐|되었|되었습니다)/],
  ['특허', /특허(?:를|가)?\s*(?:등록|획득|취득|보유|받|출원)/],
  ['수상', /(?:수상(?:했|하였|합)|대상(?:을)?\s*받았|우수상(?:을)?\s*받았)/],
  ['입증', /입증(?:했|됐|되었|된\s*사실)|(?:효과|안전성|성능)(?:이|가|은|는)?\s*(?:확인|검증)(?:됐|되었)/],
  ['보장', /(?:무조건|반드시|완벽하게|전액|평생|무제한|안전성[을은]?|수익[을은]?|효과[를는]?)\s*(?:보장|보증)(?:합|한|했|됩|된)/],
  ['계약', /(?:계약|협약)(?:을|이)?\s*체결(?:했|됐|한|되었|하였)/],
];

function add(index, key, line, role = '') {
  if (!index.has(key)) index.set(key, []);
  index.get(key).push({ line, role });
}

function placeRole(text, match, isRoute) {
  const label = text.slice(Math.max(0, match.index - 16), match.index)
    .match(/(본사|지사|지점|본점|출발지|도착지|개최지|근무지|목적지|경유지|거주지|생산지)(?:는|은|가|이|[:：])?\s*$/);
  if (label) return label[1];
  const offset = match.index + match[0].length;
  const tail = text.slice(offset, offset + 8);
  if (isRoute) {
    if (/^(?:에서|부터)/.test(tail)) return '출발';
    if (/^(?:까지|으로|로|에(?!서))/.test(tail)) return '도착';
  }
  return '';
}

function scan(lines) {
  const names = new Map();
  const assertions = new Map();
  for (const { lineNo, text } of lines) {
    if (!text) continue;
    const isRoute = /(?:출발|도착|이동|운행|운송|경유|항공|열차|배송|노선|에서.{1,32}(?:까지|로\s|에\s))/.test(text);
    const positions = new Set();
    for (const pattern of [placePattern, brandPattern, personPattern, fieldPattern, namedSubject, organizationPattern]) {
      for (const match of text.matchAll(pattern)) {
        // A labelled provider or institution may also match a dictionary entry.
        const position = match.index + match[0].lastIndexOf(match[1]);
        if (positions.has(position)) continue;
        positions.add(position);
        const role = pattern === placePattern
          ? placeRole(text, match, isRoute)
          : pattern === fieldPattern ? match[0].split(/[:：]/)[0].trim() : '';
        add(names, match[1], lineNo, role);
      }
    }
    const prose = text.replace(/"[^"]*"|“[^”]*”|‘[^’]*’/g, ' ');
    for (const sentence of prose.split(/(?<=[.!?])\s+/)) {
      if (/[?？]$/.test(sentence)) continue;
      for (const [key, pattern] of claims) {
        const hit = pattern.exec(sentence);
        if (!hit) continue;
        const tail = sentence.slice(hit.index, hit.index + hit[0].length + 32);
        if (/(?:지\s*않|지\s*못|아니|아닙|없습|여부|검토|예정|계획|목표|수\s*있|필요|가정|예시|기\s*(?:위해|전)|으면|한다면|받을\s*경우|추진|준비)/.test(tail)) continue;
        const topic = key === '순위' ? hit[0].replace(/\s/g, '') : key;
        add(assertions, topic, lineNo, sentence.replace(/\s/g, ''));
      }
    }
  }
  return { names, assertions };
}

function lineNumbers(entries) {
  return [...new Set(entries.map(item => item.line))].sort((a, b) => a - b);
}

// Consume identical roles first so document reordering doesn't look like a swap.
function unmatched(before, after) {
  const available = new Map();
  for (const item of after) available.set(item.role, (available.get(item.role) ?? 0) + 1);
  const remaining = [];
  for (const item of before) {
    if (available.get(item.role)) available.set(item.role, available.get(item.role) - 1);
    else remaining.push(item);
  }
  return remaining;
}

export function reviewMeaning(original, edited, protectedTerms = []) {
  if (!Array.isArray(protectedTerms) || protectedTerms.length > 32 ||
      protectedTerms.some(t => typeof t !== 'string' || !t.trim() || t.length > 100 || /[\r\n]/.test(t))) {
    throw new Error('INVALID_ARGUMENTS');
  }
  const before = scan(original);
  const after = scan(edited);
  const errors = [];
  const notices = [];
  const lost = [], added = [], swapped = [];
  for (const [name, old] of before.names) {
    const next = after.names.get(name) ?? [];
    const missing = unmatched(old, next);
    for (let i = 0; i < old.length - next.length; i++) lost.push(missing[i]);
    if (missing.some(x => x.role) && unmatched(next, old).some(x => x.role)) {
      for (const item of missing) swapped.push(item);
    }
  }
  for (const [name, next] of after.names) {
    if (!before.names.has(name)) for (const item of next) added.push(item);
  }
  if (lost.length || swapped.length) {
    errors.push({ code: 'ENTITY_CHANGED', lines: lineNumbers([...lost, ...swapped]), editLines: lineNumbers(added),
      message: '원문에 있던 지명·인명·기관·제품명 또는 지정된 역할이 바뀌거나 사라졌습니다. 원문과 대조하세요.' });
  } else if (added.length) {
    notices.push({ code: 'ENTITY_ADDED', lines: [], editLines: lineNumbers(added),
      message: '원문에 없는 고유명사나 담당자가 추가되었습니다. 출처를 확인하세요.' });
  }
  for (const [key, entries] of after.assertions) {
    const old = before.assertions.get(key) ?? [];
    if (entries.length > old.length) errors.push({
      code: 'UNSUPPORTED_CLAIM_ADDED', lines: [], editLines: lineNumbers(unmatched(entries, old)),
      message: '원문에서 근거를 찾을 수 없는 ' + key + ' 주장이 추가되었습니다. 해당 주장을 제거하거나 근거를 확인하세요.',
    });
  }
  for (const [key, entries] of before.assertions) {
    const next = after.assertions.get(key) ?? [];
    if (entries.length > next.length) errors.push({
      code: 'CLAIM_REMOVED', lines: lineNumbers(unmatched(entries, next)),
      message: '원문의 ' + key + ' 주장이 빠졌거나 불확실해졌습니다. 해당 문장을 확인하세요.',
    });
  }
  for (const term of new Set(protectedTerms)) {
    const count = lines => lines.reduce((sum, { text }) => sum + text.split(term).length - 1, 0);
    if (count(original) !== count(edited)) errors.push({
      code: 'PROTECTED_TERM_CHANGED',
      lines: original.filter(l => l.text.includes(term)).map(l => l.lineNo),
      editLines: edited.filter(l => l.text.includes(term)).map(l => l.lineNo),
      message: '사용자가 지정한 보호 용어의 표기 또는 등장 횟수가 달라졌습니다.',
    });
  }
  return { errors, notices };
}
