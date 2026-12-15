#!/usr/bin/env node
/**
 * Zero-dependency post-edit invariant verifier for kr-doc-polish (v1.7.0).
 * Enforces:
 * 1. Exact preservation of numbers (ASCII/Unicode − signs, accounting parens (320만원), + sign,
 *    Korean money compounds 1억 2천만 원 <-> 120,000,000원, clock+timezone UTC instants 09:00 KST <-> 00:00 UTC,
 *    compound time 1시간 30분 <-> 90분, %p vs %, storage/comma normalization, 영업일 vs 일, duplicates).
 * 2. Anchor-aware number pairing across reordered items (24/24 permutation accuracy) and simultaneous
 *    ERROR (mutated fact) + WARNING (newly added fact) separation inside the same hunk.
 * 3. Fenced code block integrity (backtick/tilde syntax-normalized), Markdown & HTML links (inline,
 *    reference-style, autolinks, <a href>) with section/label context swap detection, and Table
 *    deletion / cross-table swap / split-table preservation checks.
 * 4. Clause deletion guard (mandatory/prohibition/exemption clauses), semantic polarity flips
 *    (VAT 별도↔포함, 늦은 날↔이른 날, 일부/하나라도↔모두, 분모/분자 기준, 배수 %로↔증감 % 증가,
 *    있으면↔없으면, 판매자↔구매자, 다음 날↔당일, 정상↔지연/장애), and per-sentence modality tracking.
 */

import { checkSize, parseCli, readDocument, redactFindings, runCli, MAX_CELLS } from './cli.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeParsedDocument, parseMarkdownLines } from './analyze_doc.mjs';
import { reviewMeaning } from './meaning.mjs';
import { assessQuality, EDIT_LIMITS } from './quality.mjs';
import { assessSemantic, reviewTemplate } from './semantic.mjs';

const MODALITY_PATTERNS = [
  /수\s*있(?!었)/g,
  /수\s*없(?!었)/g,
  /가능성/g,
  /여지가\s*있/g,
  /예정/g,
  /검토/g,
  /추정/g,
  /추측/g,
  /보인다|보입니다|보여요|보임/g,
  /판단된다|판단됩니다/g,
  /예상된다|예상됩니다/g,
  /미정/g,
  /경우/g,
  /조건/g,
  /단,/g,
  /다만/g,
  /제외|뺀|빼고|빼면|공제한/g,
  /한정|국한|에\s*한(?:해|하여|한|함|합)/g,
  /목표/g,
  /잠정/g,
  /일시적/g,
  /확정\s*전/g,
];

const REPLACEMENT_WATCHLIST = [
  '핵심',
  '실제로',
  '명확히',
  '구체적으로',
  '직접적으로',
  '분명히',
  '결국',
  '본질적으로',
  '사실상',
  '단순히',
  '압도적',
  '탁월한',
];

// 1. Korean dates, 2. Clock times (+ optional timezone for UTC equivalence),
// 3. Accounting negative parens like (320만원), 4. Korean compound money (1억 2천만 원),
// 5. Compound durations (1시간 30분 / 1분 30초), 6. Signed/unsigned numbers with units
const KOREAN_HOURS = ['한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한', '열두'];
const TZ = '(?:KST|UTC|GMT|EST|PST|JST|CET)';
const CLOCK_HOUR = '(?:\\d{1,2}|' + KOREAN_HOURS.join('|') + ')';
const NATIVE_DURATION = '(?<![가-힣A-Za-z0-9])(' + KOREAN_HOURS.join('|') +
  ')\\s*시간(?:\\s*(?:반|\\d{1,2}\\s*분))?';
const NATIVE_DURATION_TOKEN = new RegExp('^' + NATIVE_DURATION + '$');
// Don't read durations ("한 시간") or nouns ("두 시스템", "한 시점") as clocks.
const CLOCK_END = '(?=$|[^가-힣]|부터|까지|마다|이후|이전|경|쯤|입니다|이다|이며|이고|에|에는|으로|[은는이가을를로와과도만의](?![가-힣]))';
const KOREAN_CLOCK = '(?:(오전|오후)\\s*)?(' + CLOCK_HOUR + ')\\s*시(?:\\s*(?:(\\d{1,2})\\s*분|반))?' + CLOCK_END;
const CLOCK = '(?:' + KOREAN_CLOCK + '|(?:(?:오전|오후)\\s*)?\\d{1,2}:\\d{2}(?![:\\d]))';
const CLOCK_TOKEN = new RegExp('^' + KOREAN_CLOCK + '(?:\\s*(' + TZ + '))?$');
const TIMEZONE_REGEX = new RegExp('\\b' + TZ + '\\b', 'g');
const CLOCK_WITH_TZ_STRIP_REGEX = new RegExp(CLOCK + '\\s*' + TZ + '\\b', 'g');

const NUMERIC_FACT_REGEX = new RegExp([
  /(?<![\dA-Za-z.,])(?:\d{4}년\s*)?\d{1,2}월\s*\d{1,2}일/.source,
  NATIVE_DURATION,
  /(?<![\dA-Za-z.,-])\d+\s*시간\s*반(?!복|대)/.source,
  // A native Korean hour must start a word. Digits can follow particles directly.
  '(?<![\\dA-Za-z.,])(?=\\d|오[전후]|(?<![가-힣]))' + CLOCK + '(?:\\s*' + TZ + '\\b)?',
  /\(\s*\d+(?:[.,]\d+)*\s*(?:억\s*원|천\s*만\s*원|백\s*만\s*원|십\s*만\s*원|만\s*원|천\s*원|원|%p|%)\s*\)|(?<![\dA-Za-z.,\-+−–－＋])(?:(?<=^|[\s([:은는이가을를])[+\-−–－＋]\s*)?(?:\d+(?:[.,]\d+)?\s*억(?:\s*\d+(?:[.,]\d+)?\s*(?:천\s*만|백\s*만|십\s*만|만))?|\d+(?:[.,]\d+)?\s*(?:천\s*만|백\s*만|십\s*만|만|천))\s*원(?![\dA-Za-z%])|(?<![\dA-Za-z.,-])\d+(?:\.\d+)?\s*시간\s*\d+(?:\.\d+)?\s*분(?:\s*\d+(?:\.\d+)?\s*초)?(?![\dA-Za-z%])|(?<![\dA-Za-z.,-])\d+(?:\.\d+)?\s*분\s*\d+(?:\.\d+)?\s*초(?![\dA-Za-z%])|(?<![\dA-Za-z.,\-+−–－＋])(?:(?<=^|[\s([:은는이가을를])[+\-−–－＋]\s*)?v?\d+(?:[.,]\d+)*(?:\s*(?:%p|퍼센트포인트|%|ms|영업일|초|분|시간|일|주|개월|년|만\s*원|억\s*원|원|명|건|개|회|배|KB|MB|GB|TB|차|단계))?(?![\dA-Za-z%])/.source,
].join('|'), 'g');

const TZ_OFFSET_MINUTES = {
  KST: 9 * 60,
  JST: 9 * 60,
  UTC: 0,
  GMT: 0,
  CET: 1 * 60,
  EST: -5 * 60,
  PST: -8 * 60,
};

const KOREAN_PARTICLES_REGEX = /(?:에서는|으로는|까지는|부터는|은|는|이|가|을|를|의|에|로|으로|와|과|도|만|까지|부터)$/;

const PREFIX_BOUND_OP = {
  최소: 'gte',
  하한: 'gte',
  적어도: 'gte',
  최대: 'lte',
  상한: 'lte',
};

const SUFFIX_BOUND_OP = {
  이상: 'gte',
  이하: 'lte',
  이내: 'lte',
  초과: 'gt',
  미만: 'lt',
  이전: 'before',
  이후: 'after',
};

const BOUND_OP_LABELS = {
  gte: '≥(이상/최소)',
  lte: '≤(이하/최대/이내/까지)',
  gt: '>(초과)',
  lt: '<(미만)',
  before: '이전',
  after: '이후',
};

const POLICY_ANTONYM_PAIRS = [
  {
    label: '가능↔불가능',
    pos: /(?<!불)가능(?!하지\s*않|치\s*않)|수\s*있(?!었)/g,
    neg: /불가능|불가(?=[하합니됨함.,\s]|$)|가능하지\s*않|가능치\s*않|수\s*없(?!었)/g,
  },
  {
    label: '허용↔금지',
    pos: /허용(?!하지\s*않|되지\s*않)/g,
    neg: /금지|불허|허용하지\s*않|허용되지\s*않/g,
  },
  {
    label: '포함↔제외/별도',
    pos: /포함(?!하지\s*않|되지\s*않)/g,
    neg: /제외|별도|뺀|빼고|빼면|공제한|포함하지\s*않|포함되지\s*않/g,
  },
  {
    label: '필수↔선택',
    pos: /필수/g,
    neg: /선택(?:\s*(?:사항|항목|옵션)|이다|입니다|적)/g,
  },
  { label: '유료↔무료', pos: /유료/g, neg: /무료/g },
  { label: '공개↔비공개', pos: /(?<!비)공개/g, neg: /비공개/g },
  {
    label: '지원↔미지원',
    pos: /(?<!미)지원(?!하지\s*않|되지\s*않)/g,
    neg: /미지원|지원하지\s*않|지원되지\s*않/g,
  },
  {
    label: '적용↔미적용',
    pos: /(?<!미)적용(?!하지\s*않|되지\s*않)/g,
    neg: /미적용|적용하지\s*않|적용되지\s*않/g,
  },
  {
    label: '있음↔없음 조건',
    pos: /있(?:는\s*경우|으면|어야|을\s*(?:때|경우|시)|다면|는\s*때)/g,
    neg: /없(?:는\s*경우|으면|어야|을\s*(?:때|경우|시)|다면|는\s*때)/g,
  },
  { label: '경우에만↔경우에도', pos: /경우에만/g, neg: /경우에도/g },
  {
    label: '정상↔비정상/장애/지연',
    pos: /정상(?:이다|입니다|임|작동|처리|동작|상태)/g,
    neg: /비정상|장애|오류|실패|중단|지연/g,
  },
  {
    label: '늦은/최종↔이른/최초',
    pos: /늦은\s*(?:날|시점|일자|시간|쪽)|나중(?:\s*날|에\s*도래)|가장\s*(?:큰|높은|많은|긴)|최댓값|큰\s*값/g,
    neg: /이른\s*(?:날|시점|일자|시간|쪽)|먼저(?:\s*도래)|빠른\s*(?:날|시점|일자|시간)|가장\s*(?:작은|낮은|적은|짧은)|최솟값|작은\s*값/g,
  },
  {
    label: '일부/하나라도(∃)↔모두/전부(∀)',
    pos: /(?:한\s*(?:곳|명|건|개|팀|부서)|하나|어느\s*하나|단\s*하나)(?:이)?라도|일부(?:만|(?:이)?라도)?(?=\s|$|[.,])|적어도\s*하나/g,
    neg: /모두|전부|전원|전체가|모든\s*(?:곳|명|건|개|팀|부서|항목|당사자|구성원)/g,
  },
];

const BASELINE_OFFSET_MAP = [
  { regex: /당일|그\s*날|해당\s*일/g, key: '당일' },
  { regex: /다음\s*날|익일/g, key: '다음 날' },
  { regex: /전\s*날|전일|직전\s*일/g, key: '전날' },
];

const OPPOSING_PARTY_PAIRS = [
  { label: '판매자↔구매자', a: /판매자|매도인/g, b: /구매자|매수인|소비자/g },
  { label: '발주사↔수주사', a: /발주사|발주처/g, b: /수주사|수주처|공급사|협력사/g },
  { label: '임대인↔임차인', a: /임대인/g, b: /임차인/g },
  { label: '송신자↔수신자', a: /송신자|발신자/g, b: /수신자/g },
  { label: '채권자↔채무자', a: /채권자/g, b: /채무자/g },
  { label: '회사/사업자↔이용자/회원', a: /회사|사업자|운영사|제공자/g, b: /이용자|회원|고객/g },
  { label: '갑↔을', a: /(?<![가-힣])갑(?=[은는이가의]|에게)/g, b: /(?<![가-힣])을(?=[은는이가의]|에게)/g },
];

const OBLIGATION_REGEX = /[가-힣]야\s*(?:한다|합니다|해요|함|됨)|의무가\s*있/g;
const EXEMPTION_REGEX = /(?:하지\s*)?않아도\s*(?:된다|됩니다|됨)|의무가\s*없|면제된다|면제됩니다/g;
const PROHIBITION_REGEX = /(?:하면|해서는)\s*안\s*(?:된다|됩니다|됨)|금지한다|금지됩니다|불허한다/g;

const AND_CONDITION_REGEX = /(?:이고|이며|이면서)(?=\s|$|[.,])|모두\s*충족/g;
const OR_CONDITION_REGEX = /(?:이거나|거나)(?=\s|$|[.,])|또는|혹은/g;

const RECURRENCE_MAP = [
  { regex: /매일/g, key: '매일' },
  { regex: /매주/g, key: '매주' },
  { regex: /격주/g, key: '격주' },
  { regex: /매월|매달/g, key: '매월' },
  { regex: /매분기|분기별/g, key: '분기별' },
  { regex: /매년|연간/g, key: '매년' },
];

const EXCLUSIVE_MAN_IGNORE = new Set([
  '경우에',
  '까지',
  '이하',
  '이상',
  '초과',
  '미만',
  '이내',
  '조회',
  '읽기',
  '일부',
  '최소',
  '최대',
  '약간',
  '조금',
  '하루',
  '한번',
  '하나',
  '단순',
]);

const MODALITY_STOP_STEMS = new Set([
  '가능',
  '예정',
  '검토',
  '경우',
  '조건',
  '제외',
  '목표',
  '추정',
  '미정',
  '잠정',
  '일시',
  '있다',
  '없다',
  '된다',
  '한다',
]);

function extractFencedCodeBlocksWithLines(text) {
  const rawLines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLang = '';
  let startLine = 0;
  let buf = [];
  let normBuf = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();
    const m = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (m) {
      if (!inFence) {
        inFence = true;
        fenceChar = m[1][0];
        fenceLang = (m[2] || '').trim().toLowerCase();
        startLine = i + 1;
        buf = [trimmed];
        normBuf = [`FENCE:${fenceLang}`];
      } else if (m[1][0] === fenceChar && (m[2] || '').trim() === '') {
        buf.push(trimmed);
        normBuf.push('ENDFENCE');
        blocks.push({
          startLine,
          endLine: i + 1,
          content: buf.join('\n'),
          normalizedContent: normBuf.join('\n'),
        });
        inFence = false;
        fenceChar = '';
        fenceLang = '';
        buf = [];
        normBuf = [];
      } else {
        buf.push(line);
        normBuf.push(line);
      }
    } else if (inFence) {
      buf.push(line);
      normBuf.push(line);
    }
  }
  return blocks;
}

function extractInlineCodesWithLines(text, parsed = parseMarkdownLines(text)) {
  const items = []; // { code, lineNo }
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    for (const m of line.raw.matchAll(/`[^`\n]+`/g)) {
      items.push({ code: m[0].trim(), lineNo: line.lineNo });
    }
  }
  return items;
}

function extractMarkdownLinks(text, parsed = parseMarkdownLines(text)) {
  if (!/[<\[]/.test(text)) return [];
  const refDefs = new Map(); // refId (lower) -> { id, url, lineNo }
  const usedRefIds = new Set();

  // Pass 1: collect reference-style link definitions: [id]: https://...
  for (const line of parsed) {
    if (line.kind === 'excluded' && line.reason !== 'table') continue;
    const defMatch = line.raw.match(/^\s*\[([^\]]+)\]:\s*<?([^\s>]+)>?/);
    if (defMatch) {
      const id = defMatch[1].trim();
      refDefs.set(id.toLowerCase(), { id, url: defMatch[2].trim(), lineNo: line.lineNo });
    }
  }

  const links = []; // { label, url, lineNo, refLineNo?, heading, lineAnchor, kind }
  let currentHeading = '';
  const buildLineAnchor = (raw) =>
    raw
      .replace(/`[^`]+`/g, ' ')
      .replace(/(?<!!)\[[^\]]+\]\([^)]+\)/g, ' ')
      .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ')
      .replace(/<(?:https?|mailto):[^\s>]+>/gi, ' ')
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .trim()
      .replace(/\s+/g, ' ');

  for (const line of parsed) {
    if (line.kind === 'heading') {
      currentHeading = line.text.trim();
    }
    if (!isFactCheckableLine(line)) continue;
    if (/^\s*\[[^\]]+\]:\s*<?[^\s>]+>?/.test(line.raw)) continue;
    if (!/[<\[]/.test(line.raw)) continue;
    const withoutInlineCode = line.raw.replace(/`[^`]+`/g, ' ');
    const lineAnchor = buildLineAnchor(line.raw);

    // Inline links: [label](url)
    for (const m of withoutInlineCode.matchAll(/(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      links.push({
        label: m[1].trim(),
        url: m[2].trim(),
        lineNo: line.lineNo,
        heading: currentHeading,
        lineAnchor,
        kind: 'inline',
      });
    }

    // HTML anchor links: <a href="/a">label</a> or <a href="/a">
    for (const m of withoutInlineCode.matchAll(
      /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>(?:([\s\S]*?)<\/a>)?/gi
    )) {
      const url = (m[1] || m[2] || m[3] || '').trim();
      if (!url) continue;
      const innerLabel = (m[4] || '').replace(/<[^>]+>/g, '').trim();
      links.push({
        label: innerLabel || url,
        url,
        lineNo: line.lineNo,
        heading: currentHeading,
        lineAnchor,
        kind: 'html',
      });
    }

    // Autolinks: <https://...> or <mailto:...>
    for (const m of withoutInlineCode.matchAll(/<((?:https?|mailto):[^\s>]+)>/gi)) {
      const url = m[1].trim();
      links.push({
        label: url,
        url,
        lineNo: line.lineNo,
        heading: currentHeading,
        lineAnchor,
        kind: 'autolink',
      });
    }

    // Reference-style usages: [label][id], [id][], or shortcut [id] (when defined in refDefs)
    const withoutInlineLinks = withoutInlineCode.replace(/(?<!!)\[[^\]]+\]\([^)]+\)/g, ' ');
    for (const m of withoutInlineLinks.matchAll(/(?<!!)\[([^\]]+)\]\[([^\]]*)\]/g)) {
      const label = m[1].trim();
      const refId = (m[2].trim() || label).toLowerCase();
      const def = refDefs.get(refId);
      if (def) {
        usedRefIds.add(refId);
        links.push({
          label,
          url: def.url,
          lineNo: line.lineNo,
          refLineNo: def.lineNo,
          heading: currentHeading,
          lineAnchor,
          kind: 'ref-usage',
        });
      }
    }
    const withoutExplicitRefs = withoutInlineLinks.replace(/(?<!!)\[[^\]]+\]\[[^\]]*\]/g, ' ');
    for (const m of withoutExplicitRefs.matchAll(/(?<!!)\[([^\]]+)\](?![(\[:])/g)) {
      const label = m[1].trim();
      const refId = label.toLowerCase();
      const def = refDefs.get(refId);
      if (def) {
        usedRefIds.add(refId);
        links.push({
          label,
          url: def.url,
          lineNo: line.lineNo,
          refLineNo: def.lineNo,
          heading: currentHeading,
          lineAnchor,
          kind: 'ref-usage',
        });
      }
    }
  }

  // Only include unused reference definitions when no active links use references
  if (links.length === 0) {
    for (const [refId, def] of refDefs.entries()) {
      if (!usedRefIds.has(refId)) {
        links.push({
          label: def.id,
          url: def.url,
          lineNo: def.lineNo,
          heading: '',
          lineAnchor: '',
          kind: 'ref-def',
        });
      }
    }
  }

  return links;
}

function extractMarkdownTables(text, parsed = parseMarkdownLines(text)) {
  const tables = [];
  let curRows = [];
  let currentHeading = '';

  const flush = () => {
    if (curRows.length >= 3) {
      const splitCells = (raw) =>
        raw
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = splitCells(curRows[0].raw);
      const isSep = /^\|[\s:|-]+\|$/.test(curRows[1].raw.trim());
      if (isSep && headers.length >= 2) {
        const tuples = new Map(); // `${rowKey}||${colHeader}` -> { value, lineNo }
        for (let r = 2; r < curRows.length; r++) {
          const cells = splitCells(curRows[r].raw);
          const rowKey = cells[0];
          if (!rowKey) continue;
          for (let c = 1; c < Math.min(headers.length, cells.length); c++) {
            const colHeader = headers[c];
            if (!colHeader) continue;
            tuples.set(`${rowKey}||${colHeader}`, {
              rowKey,
              colHeader,
              value: cells[c],
              lineNo: curRows[r].lineNo,
            });
          }
        }
        tables.push({
          startLine: curRows[0].lineNo,
          endLine: curRows[curRows.length - 1].lineNo,
          heading: currentHeading,
          schemaKey: headers.join('||'),
          tuples,
        });
      }
    }
    curRows = [];
  };

  for (const line of parsed) {
    if (line.reason === 'table') {
      curRows.push(line);
    } else {
      flush();
      if (line.kind === 'heading') {
        currentHeading = line.text.trim();
      }
    }
  }
  flush();
  return tables;
}

function isFactCheckableLine(line) {
  if (line.kind !== 'excluded') return true;
  if (line.reason === 'table') {
    return !/^\|[\s:|-]+\|$/.test(line.raw.trim());
  }
  return false;
}

function cleanLineForNumericScan(rawLine) {
  if (/^\s*\[[^\]]+\]:\s*<?[^\s>]+>?/.test(rawLine)) return '';
  return rawLine
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/\|/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1')
    .replace(/<a\b[^>]*>/gi, ' ')
    .replace(/<(?:https?|mailto):[^\s>]+>/gi, ' ')
    .replace(/`[^`]+`/g, ' ');
}

function isMeaningfulNumberToken(token) {
  return token.length >= 2 || /[^\d]/.test(token);
}

/**
 * Canonicalize equivalent numeric/time/money/timezone/storage representations while preserving sign & unit precision:
 * - "1억 2천만 원" / "120,000,000원" -> "120000000원"
 * - "(320만원)" / "-320만원" / "−320만원" -> "-3200000원"
 * - "2퍼센트포인트" / "2%p" -> "2%p" (distinct from "2%")
 * - "1시간 30분" / "90분" / "1.5시간" -> "5400000ms"
 * - "1초" / "1,000ms" -> "1000ms"
 * - "2,000KB" / "2MB" -> "2000KB" (1024-base if doc mentions 1024)
 * - "09:00 KST" / "오전 9시 KST" / "00:00 UTC" -> "utc:0d:00:00"
 * - "09:00" / "오전 9시" -> "clock:09:00"
 * - "5영업일" stays distinct from "5일"
 * - "+3.5%" -> "3.5%" (distinct from "-3.5%" / "−3.5%")
 */
export function canonicalizeNumericToken(rawToken, options = {}) {
  let t = rawToken.trim().replace(/,/g, '');

  // Accounting negative parentheses: (320만원) -> -320만원, (3.5%) -> -3.5%
  const acctParen = t.match(/^\(\s*(.+?)\s*\)$/);
  if (acctParen) {
    t = `-${acctParen[1].trim()}`;
  }

  // Korean date
  if (/^\d/.test(t) && /월\s*\d{1,2}일$/.test(t)) {
    return t.replace(/\s+/g, ' ');
  }

  // Clock time with timezone -> canonical UTC instant + day shift ("09:00 KST" <-> "00:00 UTC")
  const formatClockWithTz = (h, min, tz) => {
    if (!tz) return `clock:${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    const offset = TZ_OFFSET_MINUTES[tz];
    if (offset === undefined) return `clock:${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:${tz}`;
    let utcTotal = h * 60 + min - offset;
    let dayShift = 0;
    while (utcTotal < 0) {
      utcTotal += 1440;
      dayShift -= 1;
    }
    while (utcTotal >= 1440) {
      utcTotal -= 1440;
      dayShift += 1;
    }
    const uh = String(Math.floor(utcTotal / 60)).padStart(2, '0');
    const um = String(utcTotal % 60).padStart(2, '0');
    return `utc:${dayShift}d:${uh}:${um}`;
  };

  const krClock = t.match(CLOCK_TOKEN) ?? t.match(/^(?:(오전|오후)\s*)?(\d{1,2}):(\d{2})(?:\s*(KST|UTC|GMT|EST|PST|JST|CET))?$/);
  if (krClock) {
    let h = /^\d+$/.test(krClock[2]) ? Number(krClock[2]) : KOREAN_HOURS.indexOf(krClock[2]) + 1;
    const min = krClock[3] ? Number(krClock[3]) : t.includes('반') ? 30 : 0;
    if (min > 59 || h > 23 || (krClock[1] && (h === 0 || h > 12))) return t;
    if (krClock[1] === '오후' && h < 12) h += 12;
    if (krClock[1] === '오전' && h === 12) h = 0;
    return formatClockWithTz(h, min, krClock[4] || '');
  }

  // Compound duration: H시간 M분 (S초) or M분 S초 -> ms
  const native = t.match(NATIVE_DURATION_TOKEN);
  if (native) t = t.replace(native[1], String(KOREAN_HOURS.indexOf(native[1]) + 1));
  t = t.replace(/시간\s*반$/, '시간 30분');
  const hmMatch = t.match(/^(\d+(?:\.\d+)?)\s*시간\s*(\d+(?:\.\d+)?)\s*분(?:\s*(\d+(?:\.\d+)?)\s*초)?$/);
  if (hmMatch) {
    const totalMs =
      Number(hmMatch[1]) * 3600000 +
      Number(hmMatch[2]) * 60000 +
      (hmMatch[3] ? Number(hmMatch[3]) * 1000 : 0);
    if (Number.isFinite(totalMs)) return `${totalMs}ms`;
  }
  const msCompMatch = t.match(/^(\d+(?:\.\d+)?)\s*분\s*(\d+(?:\.\d+)?)\s*초$/);
  if (msCompMatch) {
    const totalMs = Number(msCompMatch[1]) * 60000 + Number(msCompMatch[2]) * 1000;
    if (Number.isFinite(totalMs)) return `${totalMs}ms`;
  }

  // Normalize Unicode minus (−/–/－) and explicit positive sign (+/＋)
  t = t.replace(/^[−–－]\s*/, '-');
  t = t.replace(/^-\s+/, '-');
  t = t.replace(/^[+＋]\s*/, '');

  // Korean monetary compounds -> canonical 원 ("1억 2천만 원" -> "120000000원", "-250만원" -> "-2500000원")
  if (/원$/.test(t)) {
    const neg = t.startsWith('-');
    const body = neg ? t.slice(1).trim() : t;
    const krMoney = body.match(
      /^(?:(\d+(?:\.\d+)?)\s*억)?(?:\s*(\d+(?:\.\d+)?)\s*(천\s*만|백\s*만|십\s*만|만|천))?\s*원$/
    );
    if (krMoney && (krMoney[1] || krMoney[2])) {
      let total = 0;
      if (krMoney[1]) total += Number(krMoney[1]) * 100000000;
      if (krMoney[2]) {
        const unit = krMoney[3].replace(/\s+/g, '');
        const mult =
          unit === '천만' ? 10000000 : unit === '백만' ? 1000000 : unit === '십만' ? 100000 : unit === '만' ? 10000 : 1000;
        total += Number(krMoney[2]) * mult;
      }
      if (Number.isFinite(total)) {
        const rounded = Math.round(total * 1000) / 1000;
        return `${neg ? '-' : ''}${rounded}원`;
      }
    }
  }

  t = t.replace(/\s*퍼센트포인트$/, '%p');
  t = t.replace(/\s*만\s*원$/, '만원');
  t = t.replace(/\s*억\s*원$/, '억원');
  t = t.replace(/\s+(?=%p|%|ms|영업일|초|분|시간|일|주|개월|년|원|명|건|개|회|배|KB|MB|GB|TB|차|단계$)/, '');

  // Time duration units: 시간 / 분 / 초 <-> ms
  const hourMatch = t.match(/^(-?\d+(?:\.\d+)?)시간$/);
  if (hourMatch) {
    const msVal = Number(hourMatch[1]) * 3600000;
    if (Number.isFinite(msVal)) return `${msVal}ms`;
  }
  const minMatch = t.match(/^(-?\d+(?:\.\d+)?)분$/);
  if (minMatch) {
    const msVal = Number(minMatch[1]) * 60000;
    if (Number.isFinite(msVal)) return `${msVal}ms`;
  }
  const secMatch = t.match(/^(-?\d+(?:\.\d+)?)초$/);
  if (secMatch) {
    const msVal = Number(secMatch[1]) * 1000;
    if (Number.isFinite(msVal)) return `${msVal}ms`;
  }

  // Storage units: KB / MB / GB (default SI 1000, or 1024 if binary)
  const kbBase = options.binaryStorage ? 1024 : 1000;
  const storageMatch = t.match(/^(-?\d+(?:\.\d+)?)(KB|MB|GB)$/i);
  if (storageMatch) {
    const val = Number(storageMatch[1]);
    const unit = storageMatch[2].toUpperCase();
    if (Number.isFinite(val)) {
      if (unit === 'KB') return `${val}KB`;
      if (unit === 'MB') return `${val * kbBase}KB`;
      if (unit === 'GB') return `${val * kbBase * kbBase}KB`;
    }
  }

  return t;
}

const ANCHOR_MODIFIER_SKIP = new Set(['최대', '최소', '상한', '하한', '적어도', '약', '총', '약간', '대략']);

function extractBeforeAnchor(body, matchIndex) {
  const before = body.slice(0, matchIndex).trim();
  if (!before || /[,.;:!?)\]}]$/.test(before)) return '';
  const parts = before.split(/[\s(\[]+/);
  for (let i = parts.length - 1; i >= 0 && i >= parts.length - 3; i--) {
    const rawWord = parts[i];
    if (!rawWord || /[,.;:!?)\]}]$/.test(rawWord)) break;
    const norm = normalizeAnchorWord(rawWord);
    if (!norm) continue;
    if (ANCHOR_MODIFIER_SKIP.has(norm)) continue;
    return norm;
  }
  return '';
}

function extractNumericEntries(text, options, lines) {
  const cached = options.entries.get(text);
  if (cached) return cached;
  const parsed = lines ?? parseMarkdownLines(text);
  const entries = [];
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const raw = match[0].trim();
      if (!isMeaningfulNumberToken(raw)) continue;
      const anchor = extractBeforeAnchor(body, match.index);
      entries.push({ raw, canonical: canonicalizeNumericToken(raw, options), anchor, lineNo: line.lineNo,
        body, index: match.index, end: match.index + match[0].length });
    }
  }
  options.entries.set(text, entries);
  return entries;
}

function extractTimezones(text, parsed = parseMarkdownLines(text)) {
  const zones = [];
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    // Skip timezones already paired with a clock time (canonicalized as UTC instant in extractNumericEntries)
    const stripped = line.raw.replace(CLOCK_WITH_TZ_STRIP_REGEX, ' ');
    for (const m of stripped.matchAll(TIMEZONE_REGEX)) {
      zones.push({ tz: m[0], lineNo: line.lineNo });
    }
  }
  return zones;
}

/**
 * Anchor-aware pairing between missing/dropped original facts and newly added facts inside a single diff hunk.
 * Returns { pairs: [{ missing, added, anchor }], unalignedMissing: [], unalignedAdded: [], unmatchedMissing: [], leftoverAdded: [] }.
 */
function pairHunkNumericChanges(removedText, addedText, matchedMissing, numOpts) {
  const remNums = extractNumericEntries(removedText, numOpts);
  const addNums = extractNumericEntries(addedText, numOpts);
  const remCounts = countCanonicalTokens(remNums);
  const addCounts = countCanonicalTokens(addNums);

  // Build hunk-level missing list with local anchor from removedText
  const usedRemIdx = new Set();
  const missingList = matchedMissing.map((m) => {
    let anchor = '';
    if (m.kind === 'number') {
      const idx = remNums.findIndex((e, i) => !usedRemIdx.has(i) && e.canonical === m.canonical);
      if (idx !== -1) {
        usedRemIdx.add(idx);
        anchor = remNums[idx].anchor || '';
      }
    }
    const unit = m.kind === 'timezone' ? 'timezone' : extractNumericUnit(m.raw);
    return { ...m, anchor, unit };
  });

  // Build newly added entries in addedText (count in added > count in removed)
  const excessQuota = new Map();
  for (const [canon, addCnt] of addCounts.entries()) {
    const diff = addCnt - (remCounts.get(canon) || 0);
    if (diff > 0) excessQuota.set(canon, diff);
  }
  const addedList = [];
  for (const e of addNums) {
    const q = excessQuota.get(e.canonical) || 0;
    if (q > 0) {
      excessQuota.set(e.canonical, q - 1);
      addedList.push({
        raw: e.raw,
        canonical: e.canonical,
        anchor: e.anchor || '',
        kind: 'number',
        unit: extractNumericUnit(e.raw),
      });
    }
  }
  const remTzCounts = new Map();
  for (const z of extractTimezones(removedText)) remTzCounts.set(z.tz, (remTzCounts.get(z.tz) || 0) + 1);
  const addTzList = extractTimezones(addedText);
  const addTzCounts = new Map();
  for (const z of addTzList) addTzCounts.set(z.tz, (addTzCounts.get(z.tz) || 0) + 1);
  const tzQuota = new Map();
  for (const [tz, cnt] of addTzCounts.entries()) {
    const diff = cnt - (remTzCounts.get(tz) || 0);
    if (diff > 0) tzQuota.set(tz, diff);
  }
  for (const z of addTzList) {
    const q = tzQuota.get(z.tz) || 0;
    if (q > 0) {
      tzQuota.set(z.tz, q - 1);
      addedList.push({ raw: z.tz, canonical: z.tz, anchor: '', kind: 'timezone', unit: 'timezone' });
    }
  }

  const pairs = [];
  const usedMiss = new Set();
  const usedAdd = new Set();

  // Tier 1: Exact anchor match (solves reordered items like "접수 12건, 승인 34건" -> "승인 35건, 접수 13건"
  // AND simultaneous mutation + new addition like "정원 25명" -> "대기자 11명, 정원 26명")
  missingList.forEach((m, mi) => {
    if (!m.anchor) return;
    let ai = addedList.findIndex(
      (a, idx) => !usedAdd.has(idx) && a.kind === m.kind && a.anchor === m.anchor && a.unit === m.unit
    );
    if (ai === -1) {
      ai = addedList.findIndex((a, idx) => !usedAdd.has(idx) && a.kind === m.kind && a.anchor === m.anchor);
    }
    if (ai !== -1) {
      usedMiss.add(mi);
      usedAdd.add(ai);
      pairs.push({ missing: m, added: addedList[ai], anchor: m.anchor });
    }
  });

  // Tier 2: Unique unambiguous 1-to-1 match by unit (only when exactly 1 missing & 1 added share that unit,
  // or overall only 1 missing & 1 added remain)
  const remMissIndices = missingList.map((_, i) => i).filter((i) => !usedMiss.has(i));
  const remAddIndices = addedList.map((_, i) => i).filter((i) => !usedAdd.has(i));

  if (remMissIndices.length === 1 && remAddIndices.length === 1) {
    const mi = remMissIndices[0];
    const ai = remAddIndices[0];
    if (missingList[mi].kind === addedList[ai].kind) {
      usedMiss.add(mi);
      usedAdd.add(ai);
      pairs.push({
        missing: missingList[mi],
        added: addedList[ai],
        anchor: missingList[mi].anchor === addedList[ai].anchor ? missingList[mi].anchor : '',
      });
    }
  } else {
    // Try unique unit-level 1-to-1 match for remaining items
    for (const mi of remMissIndices) {
      if (usedMiss.has(mi)) continue;
      const m = missingList[mi];
      if (!m.unit) continue;
      const sameUnitMiss = remMissIndices.filter((i) => !usedMiss.has(i) && missingList[i].unit === m.unit);
      const sameUnitAdd = remAddIndices.filter((i) => !usedAdd.has(i) && addedList[i].unit === m.unit);
      if (sameUnitMiss.length === 1 && sameUnitAdd.length === 1) {
        const ai = sameUnitAdd[0];
        usedMiss.add(mi);
        usedAdd.add(ai);
        pairs.push({ missing: m, added: addedList[ai], anchor: '' });
      }
    }
  }

  const finalRemMiss = missingList.filter((_, i) => !usedMiss.has(i));
  const finalRemAdd = addedList.filter((_, i) => !usedAdd.has(i));

  // If >=2 missing and >=2 added remain unaligned (ambiguous permutation without anchor match),
  // report them honestly as unaligned sets instead of guessing wrong pairs!
  const isAmbiguousMulti = finalRemMiss.length >= 2 && finalRemAdd.length >= 2;
  return {
    pairs,
    unalignedMissing: isAmbiguousMulti ? finalRemMiss : [],
    unalignedAdded: isAmbiguousMulti ? finalRemAdd : [],
    unmatchedMissing: isAmbiguousMulti ? [] : finalRemMiss,
    leftoverAdded: isAmbiguousMulti ? [] : finalRemAdd,
  };
}

function extractMetricBaseExpressions(text) {
  const map = new Map(); // '분모' | '분자' -> Set of phrase strings
  const addExpr = (role, rawPhrase) => {
    const cleaned = rawPhrase
      .replace(/^.*?(?:은|는|이|가|의)\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 2) {
      if (!map.has(role)) map.set(role, new Set());
      map.get(role).add(cleaned);
    }
  };
  // "구매 고객 수를 분모로 계산"
  for (const m of text.matchAll(/([가-힣A-Za-z0-9\s]{2,24}?)(?:을|를)\s*(분모|분자)(?:로|에)/g)) {
    addExpr(m[2], m[1]);
  }
  // "분모는 구매 고객 수로" / "분모로 구매 고객 수를"
  for (const m of text.matchAll(/(분모|분자)(?:는|은|로)\s*([가-힣A-Za-z0-9\s]{2,24}?)(?:으로|로|을|를|이다|입니다|[.,]|$)/g)) {
    addExpr(m[1], m[2]);
  }
  return map;
}

function detectPercentTargetVsDeltaFlip(removedText, addedText) {
  const remPercents = [...removedText.matchAll(/\d+(?:\.\d+)?%/g)].map((m) => m[0]);
  const addPercentSet = new Set([...addedText.matchAll(/\d+(?:\.\d+)?%/g)].map((m) => m[0]));
  const flips = [];
  for (const p of new Set(remPercents)) {
    if (!addPercentSet.has(p)) continue;
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const targetRe = new RegExp(`${esc}(?:\\s*수준)?(?:으)?로\\s*(?:증가|상승|확대|늘|감소|하락|축소|줄)`);
    const deltaRe = new RegExp(
      `(?:보다|대비)[^.,\\n]{0,16}${esc}\\s*(?:더\\s*)?(?:증가|상승|확대|감소|하락|축소)|(?<!에서\\s)${esc}\\s+(?:더\\s*)?(?:증가|상승|확대|감소|하락|축소)`
    );
    const remTarget = targetRe.test(removedText);
    const addTarget = targetRe.test(addedText);
    const remDelta = !remTarget && deltaRe.test(removedText);
    const addDelta = !addTarget && deltaRe.test(addedText);
    if ((remTarget && addDelta) || (remDelta && addTarget)) {
      flips.push(p);
    }
  }
  return flips;
}

function countCanonicalTokens(entries) {
  const map = new Map();
  for (const e of entries) {
    map.set(e.canonical, (map.get(e.canonical) || 0) + 1);
  }
  return map;
}

function normalizeAnchorWord(word) {
  const cleaned = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!cleaned || /^\d+$/.test(cleaned)) return '';
  const stripped =
    cleaned.length >= 3
      ? cleaned.replace(KOREAN_PARTICLES_REGEX, '')
      : cleaned.replace(/(?:은|는|이|가|을|를|의|에|로)$/, '');
  return (stripped || cleaned).toLowerCase();
}

function extractAnchoredNumbers(text, options) {
  const anchorMap = new Map(); // normalizedAnchor -> { values: Set, lines: Set }

  for (const { body, index, canonical, lineNo } of extractNumericEntries(text, options)) {
    const before = body.slice(0, index).trim();
    if (!before || /[,.;:!?)\]}]$/.test(before)) continue;
    const parts = before.split(/[\s(\[]+/);
    const anchor = normalizeAnchorWord(parts[parts.length - 1]);
    if (!anchor) continue;
    if (!anchorMap.has(anchor)) anchorMap.set(anchor, { values: new Set(), lines: new Set() });
    anchorMap.get(anchor).values.add(canonical);
    anchorMap.get(anchor).lines.add(lineNo);
  }
  return anchorMap;
}

function extractAnchoredInlineCodes(text, parsed = parseMarkdownLines(text)) {
  const anchorMap = new Map(); // normalizedAnchor -> { values: Set, lines: Set }

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = line.raw.replace(/\|/g, ' ');
    for (const match of body.matchAll(/`[^`\n]+`/g)) {
      const code = match[0].trim();
      const before = body.slice(0, match.index).trim();
      if (!before || /[,.;:!?)\]}]$/.test(before)) continue;
      const parts = before.split(/[\s(\[]+/);
      const anchor = normalizeAnchorWord(parts[parts.length - 1]);
      if (!anchor) continue;
      if (!anchorMap.has(anchor)) anchorMap.set(anchor, { values: new Set(), lines: new Set() });
      anchorMap.get(anchor).values.add(code);
      anchorMap.get(anchor).lines.add(line.lineNo);
    }
  }
  return anchorMap;
}

function extractNumericBounds(text, options) {
  const boundMap = new Map(); // canonicalNum -> { ops: Set, opCounts: Map, raw: string, lines: Set }

  const addBound = (canonical, raw, op, lineNo) => {
    if (!boundMap.has(canonical)) {
      boundMap.set(canonical, { ops: new Set(), opCounts: new Map(), raw, lines: new Set() });
    }
    const entry = boundMap.get(canonical);
    entry.ops.add(op);
    entry.opCounts.set(op, (entry.opCounts.get(op) || 0) + 1);
    entry.lines.add(lineNo);
  };

  for (const { body, index, end, raw, canonical, lineNo } of extractNumericEntries(text, options)) {
    const before = body.slice(0, index).trim();
    if (before && !/[,.;:!?)\]}]$/.test(before)) {
      const prevWord = normalizeAnchorWord(before.split(/[\s(\[]+/).pop() || '');
      if (PREFIX_BOUND_OP[prevWord]) addBound(canonical, raw, PREFIX_BOUND_OP[prevWord], lineNo);
    }

    const afterRaw = body.slice(end);
    const after = afterRaw.trim();

    if (/^까지(?:만|는|도)?(?:\s|$|[.,!?)\]])/.test(afterRaw)) {
      const isSpan = /부터/.test(before);
      const isReachedLevel =
        /^까지(?:만|는|도)?\s*(?:상승|급등|오르|올랐|올라|치솟|증가|늘어|내려|하락|떨어)/.test(afterRaw);
      if (!isSpan && !isReachedLevel) {
        addBound(canonical, raw, 'lte', lineNo);
      }
    }

    if (after) {
      if (/^(?:을|를)?\s*(?:넘지|넘기지|초과하지)\s*않/.test(after)) {
        addBound(canonical, raw, 'lte', lineNo);
      } else if (/^안(?:에|에서|으로)(?=\s|$|[.,!?)\]])/.test(after)) {
        addBound(canonical, raw, 'lte', lineNo);
      } else {
        const suffixMatch = after.match(
          /^(이상|이하|이내|초과|미만|이전|이후)(?:이면서|이며|이고|이거나|이나|이면|인데|이라|이다|입니다|인|일|만|은|는|이|가|을|를|의|에|로|으로)?(?=\s|$|[.,!?)\]])/
        );
        if (suffixMatch) {
          addBound(canonical, raw, SUFFIX_BOUND_OP[suffixMatch[1]], lineNo);
        } else if (
          /^(?:을|를)?\s*(?:넘(?:을|는|으면|어|기|겼|긴|길)|초과(?:하|한|할|하는|하면|했|해|함|된|될|되))|^보다\s*(?:많|큰|크|높)/.test(
            after
          )
        ) {
          addBound(canonical, raw, 'gt', lineNo);
        } else if (/^(?:에|을|를)?\s*미달(?:하|한|할|하는|하면)|^보다\s*(?:적|작|낮)/.test(after)) {
          addBound(canonical, raw, 'lt', lineNo);
        }
      }
    }
  }
  return boundMap;
}

function countModalityInText(text) {
  let total = 0;
  const byPattern = {};
  for (const re of MODALITY_PATTERNS) {
    const count = (text.match(re) || []).length;
    if (count > 0) {
      byPattern[re.source] = count;
      total += count;
    }
  }
  return { total, byPattern };
}

function extractModalityCountsWithLines(text, parsed = parseMarkdownLines(text)) {
  const activeLines = parsed.filter((l) => l.kind === 'prose' || l.kind === 'bullet');
  let total = 0;
  const byPattern = {};
  const lines = new Set();

  for (const item of activeLines) {
    for (const re of MODALITY_PATTERNS) {
      const count = (item.cleaned.match(re) || []).length;
      if (count > 0) {
        byPattern[re.source] = (byPattern[re.source] || 0) + count;
        total += count;
        lines.add(item.lineNo);
      }
    }
  }
  return { total, byPattern, lines: [...lines] };
}

function splitSentencesForAlignment(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

function extractKoreanStems(sentence) {
  const words = sentence.match(/[가-힣]{2,}/g) || [];
  const stems = new Set();
  for (const w of words) {
    const prefix = w.slice(0, 2);
    if (!MODALITY_STOP_STEMS.has(prefix)) stems.add(prefix);
  }
  return stems;
}

function getSentenceModalityProfile(sentence) {
  const hasNeg = /수\s*없(?!었)/.test(sentence);
  const hasPos = /수\s*있(?!었)/.test(sentence);
  const total = countModalityInText(sentence).total;
  return { total, hasNeg, hasPos, stems: extractKoreanStems(sentence) };
}

// Match only sentences sharing a stem. Preserve first-in-document tie breaking.
function createSentenceMatcher(sentences) {
  const byStem = new Map();
  sentences.forEach(({ stems }, index) => {
    for (const stem of stems) {
      if (!byStem.has(stem)) byStem.set(stem, []);
      byStem.get(stem).push(index);
    }
  });
  const cache = new Map();
  return stems => {
    const key = [...stems].join('|');
    if (cache.has(key)) return cache.get(key);
    const overlaps = new Map();
    for (const stem of stems) {
      for (const index of byStem.get(stem) ?? []) {
        overlaps.set(index, (overlaps.get(index) ?? 0) + 1);
      }
    }
    let best = -1;
    let score = 0;
    for (const [index, count] of overlaps) {
      const ratio = count / Math.min(stems.size, sentences[index].stems.size);
      if (ratio > score || (ratio === score && index < best)) {
        best = index;
        score = ratio;
      }
    }
    const match = score >= 0.4 ? sentences[best] : null;
    cache.set(key, match);
    return match;
  };
}

function extractBaselineDateStems(text) {
  const stems = new Set();
  for (const m of text.matchAll(/([가-힣]{2,6})(?:일|시점)부터/g)) {
    stems.add(m[1].slice(0, 2));
  }
  for (const m of text.matchAll(/([가-힣]{2,6})한\s*날부터/g)) {
    stems.add(m[1].slice(0, 2));
  }
  return stems;
}

function extractBaselineOffsets(text) {
  const keys = new Set();
  for (const item of BASELINE_OFFSET_MAP) {
    if (item.regex.test(text)) keys.add(item.key);
    item.regex.lastIndex = 0;
  }
  return keys;
}

function extractRecurrenceKeys(text) {
  const keys = new Set();
  for (const item of RECURRENCE_MAP) {
    if (item.regex.test(text)) keys.add(item.key);
    item.regex.lastIndex = 0;
  }
  return keys;
}

function extractPerEntityUnits(text) {
  const units = new Set();
  // "파일당", "메일당", "계정당", "계정별로", "기기당", "업체당"
  for (const m of text.matchAll(/([가-힣]{2,5})(?:당|별로?)(?=\s|$|[.,!?])/g)) {
    const stem = m[1];
    if (!/^(?:해당|할당|담당|적당|정당|개별|별도|구별|차별|분별|식별|특별)$/.test(m[0])) {
      units.add(stem);
    }
  }
  return units;
}

function extractExclusiveRoleNouns(text) {
  const roles = new Set();
  const addRole = (noun) => {
    if (noun && !EXCLUSIVE_MAN_IGNORE.has(noun) && !/(?:까지|경우에|이하|이상|초과|미만)$/.test(noun)) {
      roles.add(noun);
    }
  };
  // "성인만", "관리자만"
  for (const m of text.matchAll(/([가-힣]{2,6})만(?=\s|$|[.,!?])/g)) {
    addRole(m[1]);
  }
  // "성인으로 한정한다", "관리자에 제한된다", "회원으로 국한한다"
  for (const m of text.matchAll(/([가-힣]{2,6}?)(?:으로|로|에)\s*(?:한정|제한|국한)/g)) {
    addRole(m[1]);
  }
  // "성인에 한해", "관리자에 한하여", "회원에 한한다"
  for (const m of text.matchAll(/([가-힣]{2,6})에\s*한(?:해|하여|한|함|합|합니다|한다|된다)/g)) {
    addRole(m[1]);
  }
  // "성인 전용", "오직 성인이/성인에게"
  for (const m of text.matchAll(/([가-힣]{2,6})\s*전용/g)) {
    addRole(m[1]);
  }
  for (const m of text.matchAll(/오직\s+([가-힣]{2,6})(?:은|는|이|가|을|를|에게)(?=\s|$|[.,!?])/g)) {
    addRole(m[1]);
  }
  return roles;
}

function extractNegatedVerbStems(text) {
  const stems = new Set();
  for (const m of text.matchAll(/([가-힣]{2,6})하지\s*않[가-힣]*/g)) {
    const stem = m[1];
    if (!/^(?:초과|가능|허용|포함|지원|적용)$/.test(stem)) {
      stems.add(stem);
    }
  }
  return stems;
}

function detectProcessSequenceReversal(removedText, addedText) {
  const pivot = removedText.match(/한\s*(?:뒤|후)\s+/);
  if (!pivot || pivot.index === undefined) return null;
  const beforeChunk = removedText
    .slice(0, pivot.index)
    .split(/(?:[.,]|하고|하며|이며)/)
    .pop()
    .trim();
  const afterChunk = removedText
    .slice(pivot.index + pivot[0].length)
    .split(/[.,]/)[0]
    .trim();

  const firstStems = [...extractKoreanStems(beforeChunk)];
  const secondStems = [...extractKoreanStems(afterChunk)];
  if (firstStems.length === 0 || secondStems.length === 0) return null;

  const firstPos = Math.min(...firstStems.map((s) => addedText.indexOf(s)).filter((i) => i >= 0));
  const secondPos = Math.min(...secondStems.map((s) => addedText.indexOf(s)).filter((i) => i >= 0));
  if (!Number.isFinite(firstPos) || !Number.isFinite(secondPos)) return null;
  if (secondPos < firstPos) {
    return `${beforeChunk} → ${afterChunk}`;
  }
  return null;
}

const EPISTEMIC_HEDGE_PATTERNS = [
  /수\s*있(?!었)/g,
  /가능성/g,
  /여지가\s*있/g,
  /추정/g,
  /추측/g,
  /보인다|보입니다|보여요|보임/g,
  /판단된다|판단됩니다/g,
  /예상된다|예상됩니다/g,
  /미정/g,
  /잠정/g,
];

const HIGHLIGHT_CONDITION_REGEX =
  /최소|최대|하한|상한|적어도|이상|이하|이내|초과|미만|이전|이후|까지(?:만|는|도)?|불가능[가-힣]*|가능하지\s*않[가-힣]*|가능치\s*않[가-힣]*|(?<!불)가능[가-힣]*|허용하지\s*않[가-힣]*|허용되지\s*않[가-힣]*|허용[가-힣]*|금지[가-힣]*|불허[가-힣]*|포함하지\s*않[가-힣]*|포함되지\s*않[가-힣]*|포함[가-힣]*|제외[가-힣]*|수\s*없[가-힣]*|수\s*있[가-힣]*|하지\s*않아도\s*(?:된다|됩니다|됨)|하면\s*안\s*(?:된다|됩니다|됨)|해서는\s*안\s*(?:된다|됩니다|됨)|[가-힣]+야\s*(?:한다|합니다|해요|함)|이거나|또는|혹은|이고|이며|이면서|매일|매주|격주|매월|매달|매분기|분기별|매년|연간/g;

function hunkContainsLine(h, lineNo) {
  return h.origStart !== null && lineNo >= h.origStart && lineNo <= h.origEnd;
}

function hunkOverlapsRange(h, start, end) {
  if (h.origStart !== null) {
    return h.origStart <= end && h.origEnd >= start;
  }
  if (h.anchorOrigLine !== null && h.anchorOrigLine !== undefined) {
    return h.anchorOrigLine >= start && h.anchorOrigLine < end;
  }
  return false;
}

function extractNumericUnit(rawToken) {
  const t = rawToken.trim().replace(/,/g, '');
  if (/월\s*\d{1,2}일$/.test(t)) return 'date';
  if (CLOCK_TOKEN.test(t) || /^(?:(?:오전|오후)\s*)?\d{1,2}:\d{2}/.test(t)) return 'clock';
  const m = t.match(/(%p|퍼센트포인트|%|ms|영업일|초|분|시간|일|주|개월|년|만\s*원|억\s*원|원|명|건|개|회|배|KB|MB|GB|TB|차|단계)$/);
  if (!m) return '';
  return m[1].replace(/\s+/g, '');
}

function extractEpistemicHedges(text) {
  const stripTags = text.replace(/`?\[(?:확인\s*필요|근거\s*필요)[^\]]*\]`?/g, '');
  const hits = [];
  for (const re of EPISTEMIC_HEDGE_PATTERNS) {
    for (const m of stripTags.matchAll(re)) {
      hits.push(m[0]);
    }
  }
  return hits;
}

function countWordOccurrences(text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (text.match(new RegExp(escaped, 'g')) || []).length;
}

export function verifyEdit(originalText, editedText, options = {}) {
  return verifyHunks(originalText, editedText, options, computeDiffHunks(originalText, editedText));
}

export function createSemanticTemplate(original, edited, { redact = false } = {}) {
  const hunks = computeDiffHunks(original, edited);
  return reviewTemplate(original, edited, parseMarkdownLines(original), parseMarkdownLines(edited), hunks, redact);
}

const RESTORABLE = new Set([
  'ENTITY_CHANGED', 'PROTECTED_TERM_CHANGED', 'MODALITY_DRIFT', 'UNSUPPORTED_CLAIM_ADDED',
  'CLAIM_REMOVED', 'MISSING_FACT_OR_CODE', 'NUMBER_CONTEXT_SWAP', 'BOUND_OR_POLARITY_FLIP',
  'OBLIGATION_OR_LOGIC_DRIFT', 'STYLE_INTRODUCED',
]);

// Restore only isolated sentences. Structural changes and uncertain alignment
// stay in the report for manual review. Never write to either input file.
export function restoreEdit(original, edited, options = {}) {
  // Restoration creates a different document. Review the final candidate separately.
  if (options.semanticReview !== undefined || options.requireSemantic) throw new Error('INVALID_ARGUMENTS');
  const hunks = computeDiffHunks(original, edited);
  const initial = verifyHunks(original, edited, options, hunks);
  const unchanged = { ...initial, candidate: edited,
    recovery: { initialVerdict: initial.verdict, restoredLines: [] } };
  const targets = [...initial.errors, ...initial.notices].filter(item => RESTORABLE.has(item.code));
  if (!targets.length) return unchanged;
  const before = parseMarkdownLines(original);
  const after = parseMarkdownLines(edited);
  const parts = edited.split(/(\r?\n)/);
  const restored = new Set();
  let attempts = 0;
  for (const h of hunks) {
    if (!h.removed.length || h.removed.length !== h.added.length) continue;
    for (let i = 0; i < h.removed.length; i++) {
      const origLine = h.origStart + i;
      const editLine = h.editStart + i;
      const a = before[origLine - 1], b = after[editLine - 1];
      if (a.kind !== 'prose' || b.kind !== 'prose' || a.heading !== b.heading) continue;
      if (a.raw.length + b.raw.length > 4000 || /[`<>|\[\]*]|(?<!\w)_|_(?!\w)/.test(a.raw + ' ' + b.raw)) continue;
      const codes = new Set(targets.filter(item =>
        item.lines?.includes(origLine) || item.editLines?.includes(editLine)).map(item => item.code));
      if (!codes.size) continue;
      const old = a.raw.split(/(?<=[.!?])(\s+)/);
      const next = b.raw.split(/(?<=[.!?])(\s+)/);
      if (old.length !== next.length) continue;
      for (let j = 0; j < old.length; j += 2) {
        if (old[j] === next[j] || !old[j].trim() || !next[j].trim()) continue;
        if (++attempts > 32) return unchanged;
        const words = new Set(old[j].match(/[가-힣A-Za-z]{2,}/g));
        if (!(next[j].match(/[가-힣A-Za-z]{2,}/g) ?? []).some(w => words.has(w))) continue;
        const local = verifyEdit(old[j], next[j], options);
        if (![...local.errors, ...local.notices].some(item => codes.has(item.code))) continue;
        next[j] = old[j];
        restored.add(editLine);
      }
      if (restored.has(editLine)) {
        const bom = editLine === 1 && edited.startsWith('\uFEFF') ? '\uFEFF' : '';
        parts[(editLine - 1) * 2] = bom + next.join('');
      }
    }
  }
  if (!restored.size) return unchanged;
  const candidate = parts.join('');
  const final = verifyEdit(original, candidate, options);
  // Only offer a revision that clears all blocking checks without adding new warnings.
  if (!final.passed || final.notices.some(n => !initial.notices.some(prev => prev.code === n.code))) return unchanged;
  return { ...final, candidate, recovery: { initialVerdict: initial.verdict, restoredLines: [...restored] } };
}

function verifyHunks(originalText, editedText, options, diffHunks) {
  const profile = options.profile || 'auto';
  const binaryStorage = /1,024\s*KB|1024\s*KB/i.test(originalText);
  // Scope all reuse to this verification. Never retain documents between requests.
  const origLines = parseMarkdownLines(originalText);
  const editLines = originalText === editedText ? origLines : parseMarkdownLines(editedText);
  const numOpts = { binaryStorage, entries: new Map() };
  const origAnalysis = analyzeParsedDocument(originalText, origLines, { profile });
  const editAnalysis = origLines === editLines ? origAnalysis : analyzeParsedDocument(editedText, editLines, { profile });
  const mode = options.mode === 'auto' ? origAnalysis.recommendation.mode : options.mode ?? 'light';
  if (!Object.hasOwn(EDIT_LIMITS, mode)) throw new Error('INVALID_ARGUMENTS');

  const errors = [];
  const notices = [];

  // 1. Inline code preservation
  const origCodeItems = extractInlineCodesWithLines(originalText, origLines);
  const missingCodeMap = new Map();
  for (const item of origCodeItems) {
    if (!editedText.includes(item.code)) {
      if (!missingCodeMap.has(item.code)) missingCodeMap.set(item.code, new Set());
      missingCodeMap.get(item.code).add(item.lineNo);
    }
  }
  if (missingCodeMap.size > 0) {
    const missingCodes = [...missingCodeMap.entries()].map(([code, lineSet]) => ({
      code,
      lines: [...lineSet].sort((a, b) => a - b),
    }));
    const missing = missingCodes.map((c) => c.code);
    const lines = [...new Set(missingCodes.flatMap((c) => c.lines))].sort((a, b) => a - b);
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `인라인 코드 토큰이 누락되었습니다: ${missing.join(', ')}`,
      lines,
      missing,
      missingCodes,
    });
  }

  // 1b. Inline code context swap ("기본값은 `false`다 ... `true`" -> "기본값은 `true`다 ... `false`")
  const origCodeSet = new Set(origCodeItems.map((i) => i.code));
  const origCodeAnchors = extractAnchoredInlineCodes(originalText, origLines);
  const editCodeAnchors = extractAnchoredInlineCodes(editedText, editLines);
  const swappedCodes = [];
  const swappedCodeLines = new Set();
  for (const [anchor, origInfo] of origCodeAnchors.entries()) {
    const editInfo = editCodeAnchors.get(anchor);
    if (!editInfo) continue;
    const hasOverlap = [...origInfo.values].some((c) => editInfo.values.has(c));
    const movedFromElsewhere = [...editInfo.values].some((c) => origCodeSet.has(c));
    if (!hasOverlap && movedFromElsewhere) {
      const itemLines = [...origInfo.lines].sort((a, b) => a - b);
      swappedCodes.push({ anchor, before: [...origInfo.values], after: [...editInfo.values], lines: itemLines });
      for (const ln of itemLines) swappedCodeLines.add(ln);
    }
  }
  if (swappedCodes.length > 0) {
    errors.push({
      code: 'CODE_CONTEXT_SWAP',
      message: `코드 값의 대상/역할이 뒤바뀌었습니다: ${swappedCodes.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`,
      lines: [...swappedCodeLines].sort((a, b) => a - b),
      swapped: swappedCodes,
    });
  }

  // 1c. Fenced code block content preservation (backtick/tilde syntax-normalized, 2-pass LCS-aware, full line ranges)
  const origFences = extractFencedCodeBlocksWithLines(originalText);
  const editFences = extractFencedCodeBlocksWithLines(editedText);
  if (origFences.length > 0) {
    const editFenceCounts = new Map();
    for (const f of editFences) {
      const key = f.normalizedContent || f.content;
      editFenceCounts.set(key, (editFenceCounts.get(key) || 0) + 1);
    }
    const resolvedFenceIdx = new Set();
    // Pass 1: untouched fences consume exact matches first
    origFences.forEach((f, idx) => {
      const overlapsDiff = diffHunks.some((h) => hunkOverlapsRange(h, f.startLine, f.endLine));
      if (!overlapsDiff) {
        const key = f.normalizedContent || f.content;
        const rem = editFenceCounts.get(key) || 0;
        if (rem > 0) {
          editFenceCounts.set(key, rem - 1);
          resolvedFenceIdx.add(idx);
        }
      }
    });
    // Pass 2: fences overlapping diff hunks check remaining counts
    const alteredFences = [];
    origFences.forEach((f, idx) => {
      if (resolvedFenceIdx.has(idx)) return;
      const key = f.normalizedContent || f.content;
      const rem = editFenceCounts.get(key) || 0;
      if (rem > 0) {
        editFenceCounts.set(key, rem - 1);
      } else {
        alteredFences.push({ startLine: f.startLine, endLine: f.endLine });
      }
    });
    if (alteredFences.length > 0) {
      const expandedLines = [];
      for (const f of alteredFences) {
        for (let ln = f.startLine; ln <= f.endLine; ln++) expandedLines.push(ln);
      }
      const rangeLabel = alteredFences
        .map((f) => (f.startLine === f.endLine ? `L${f.startLine}` : `L${f.startLine}~L${f.endLine}`))
        .join(', ');
      errors.push({
        code: 'CODE_BLOCK_MODIFIED',
        message: `원문의 코드 블록 내용이 변경되거나 누락되었습니다 (${rangeLabel}).`,
        lines: [...new Set(expandedLines)].sort((a, b) => a - b),
        ranges: alteredFences.map((f) => ({ start: f.startLine, end: f.endLine })),
        alteredFences,
      });
    }
  }

  // 1d. Markdown & HTML link destination preservation + context-bound (heading/label) URL swap detection
  const origLinks = extractMarkdownLinks(originalText, origLines);
  const editLinks = extractMarkdownLinks(editedText, editLines);
  if (origLinks.length > 0) {
    const editUrlCounts = new Map();
    for (const l of editLinks) {
      editUrlCounts.set(l.url, (editUrlCounts.get(l.url) || 0) + 1);
    }
    const hunkByLine = new Map();
    for (const h of diffHunks) {
      if (h.origStart === null) continue;
      for (let line = h.origStart; line <= h.origEnd; line++) hunkByLine.set(line, h);
    }
    const linkMeta = origLinks.map((l) => {
      const usageHunk = hunkByLine.get(l.lineNo);
      const refHunk = hunkByLine.get(l.refLineNo);
      const activeHunk = usageHunk || refHunk;
      const effectiveLine = !usageHunk && refHunk ? l.refLineNo : l.lineNo;
      return { link: l, activeHunk, effectiveLine };
    });

    const resolvedLinkIdx = new Set();
    // Pass 1: completely untouched links consume editUrlCounts first
    linkMeta.forEach((m, idx) => {
      if (!m.activeHunk) {
        const rem = editUrlCounts.get(m.link.url) || 0;
        if (rem > 0) {
          editUrlCounts.set(m.link.url, rem - 1);
          resolvedLinkIdx.add(idx);
        }
      }
    });
    // Pass 2: links inside a diff hunk whose exact URL still appears in that SAME hunk's added text
    const linksByHunk = new Map();
    linkMeta.forEach((m, idx) => {
      if (resolvedLinkIdx.has(idx) || !m.activeHunk) return;
      if (!linksByHunk.has(m.activeHunk)) {
        const addedChunk = m.activeHunk.added.join('\n');
        const addedUrls = new Set(extractMarkdownLinks(addedChunk).map((a) => a.url));
        linksByHunk.set(m.activeHunk, { addedChunk, addedUrls });
      }
      const { addedChunk, addedUrls } = linksByHunk.get(m.activeHunk);
      const sameHunkKeepsUrl = addedUrls.has(m.link.url) || addedChunk.includes(m.link.url);
      if (sameHunkKeepsUrl) {
        const rem = editUrlCounts.get(m.link.url) || 0;
        if (rem > 0) {
          editUrlCounts.set(m.link.url, rem - 1);
          resolvedLinkIdx.add(idx);
        }
      }
    });
    // Pass 3: remaining links check leftover editUrlCounts (moved across hunks), else blame exact line
    const brokenLinks = [];
    linkMeta.forEach((m, idx) => {
      if (resolvedLinkIdx.has(idx)) return;
      const rem = editUrlCounts.get(m.link.url) || 0;
      if (rem > 0) {
        editUrlCounts.set(m.link.url, rem - 1);
      } else {
        brokenLinks.push({ ...m.link, lineNo: m.effectiveLine });
      }
    });

    // Context-bound URL swap check: catches same-label links under different headings/lines swapping URLs!
    const baseKeyUrls = new Map();
    for (const l of origLinks) {
      if (l.kind === 'autolink') continue;
      const bk = `${l.heading || ''}||${l.label}`;
      if (!baseKeyUrls.has(bk)) baseKeyUrls.set(bk, new Set());
      baseKeyUrls.get(bk).add(l.url);
    }
    const buildCtxKey = (l) => {
      const bk = `${l.heading || ''}||${l.label}`;
      if ((baseKeyUrls.get(bk)?.size || 0) > 1 && l.lineAnchor) {
        return `${bk}||${l.lineAnchor}`;
      }
      return bk;
    };
    const origCtxMap = new Map(); // ctxKey -> { urls: Set, items: [] }
    for (const m of linkMeta) {
      if (m.link.kind === 'autolink') continue;
      const ck = buildCtxKey(m.link);
      if (!origCtxMap.has(ck)) origCtxMap.set(ck, { urls: new Set(), items: [] });
      origCtxMap.get(ck).urls.add(m.link.url);
      origCtxMap.get(ck).items.push({ ...m.link, lineNo: m.effectiveLine });
    }
    const editCtxMap = new Map(); // ctxKey -> Set of urls
    for (const l of editLinks) {
      if (l.kind === 'autolink') continue;
      const ck = buildCtxKey(l);
      if (!editCtxMap.has(ck)) editCtxMap.set(ck, new Set());
      editCtxMap.get(ck).add(l.url);
    }
    const brokenLineUrlSet = new Set(brokenLinks.map((b) => `${b.lineNo}||${b.url}`));
    const swappedLinks = [];
    for (const [ck, origInfo] of origCtxMap.entries()) {
      const editUrls = editCtxMap.get(ck);
      if (!editUrls) continue;
      for (const item of origInfo.items) {
        if (editUrls.has(item.url)) continue;
        if (brokenLineUrlSet.has(`${item.lineNo}||${item.url}`)) continue;
        const ctxLabel = item.heading ? `${item.heading}/${item.label}` : item.label;
        swappedLinks.push({
          ...item,
          ctxLabel,
          afterUrls: [...editUrls],
        });
      }
    }

    if (brokenLinks.length > 0 || swappedLinks.length > 0) {
      const allLinkLines = [
        ...new Set([...brokenLinks.map((l) => l.lineNo), ...swappedLinks.map((l) => l.lineNo)]),
      ].sort((a, b) => a - b);
      const parts = [];
      if (brokenLinks.length > 0) {
        parts.push(
          brokenLinks
            .map((l) => (l.kind === 'autolink' ? `<${l.url}>` : `[${l.label}](${l.url})`))
            .join(', ')
        );
      }
      if (swappedLinks.length > 0) {
        parts.push(
          swappedLinks
            .map((s) => `${s.ctxLabel}(${s.url}→${s.afterUrls.join('/')})`)
            .join(', ')
        );
      }
      errors.push({
        code: 'LINK_TARGET_CHANGED',
        message: `링크 목적지(URL)가 변경·교환되거나 누락되었습니다: ${parts.join('; ')}`,
        lines: allLinkLines,
        brokenLinks,
        swappedLinks,
      });
    }
  }

  // 1e. Markdown table deletion, cross-table swap, and split-table preservation check
  const origTables = extractMarkdownTables(originalText, origLines);
  const editTables = extractMarkdownTables(editedText, editLines);
  if (origTables.length > 0) {
    const cellValuesEquivalent = (a, b) => {
      if (a.trim() === b.trim()) return true;
      const aNums = extractNumericEntries(a, numOpts);
      const bNums = extractNumericEntries(b, numOpts);
      if (aNums.length === 1 && bNums.length === 1 && aNums[0].raw === a.trim() && bNums[0].raw === b.trim()) {
        return aNums[0].canonical === bNums[0].canonical;
      }
      return false;
    };

    const usedEditIdx = new Set();
    const pairedTables = origTables.map((t, ti) => {
      let targetIdx = -1;
      if (t.heading) {
        targetIdx = editTables.findIndex(
          (et, ei) => !usedEditIdx.has(ei) && et.heading === t.heading && et.schemaKey === t.schemaKey
        );
        if (targetIdx === -1) {
          targetIdx = editTables.findIndex((et, ei) => !usedEditIdx.has(ei) && et.heading === t.heading);
        }
      }
      if (targetIdx === -1 && origTables.length === editTables.length && !usedEditIdx.has(ti)) {
        targetIdx = ti;
      }
      if (targetIdx === -1) {
        let bestOverlap = 0;
        editTables.forEach((et, ei) => {
          if (usedEditIdx.has(ei)) return;
          let overlap = 0;
          for (const k of t.tuples.keys()) {
            if (et.tuples.has(k)) overlap++;
          }
          if (overlap > bestOverlap) {
            bestOverlap = overlap;
            targetIdx = ei;
          }
        });
      }
      if (targetIdx !== -1) usedEditIdx.add(targetIdx);
      return { origTable: t, targetIdx };
    });

    // Unclaimed extra edit tables (present when a single table was split into multiple tables)
    const unclaimedEditTables = editTables.filter((_, ei) => !usedEditIdx.has(ei));

    const deletedTables = [];
    const tableMismatches = [];
    const mismatchItems = [];
    const mismatchLines = new Set();

    for (const { origTable: t, targetIdx } of pairedTables) {
      if (targetIdx === -1) {
        deletedTables.push({ startLine: t.startLine, endLine: t.endLine, heading: t.heading });
        for (let ln = t.startLine; ln <= t.endLine; ln++) mismatchLines.add(ln);
        continue;
      }

      const targetEdit = editTables[targetIdx];
      for (const [k, info] of t.tuples.entries()) {
        let editInfo = targetEdit.tuples.get(k);
        // If table was split into extra tables, allow rows moved into an unclaimed split table
        if (!editInfo && unclaimedEditTables.length > 0) {
          for (const extra of unclaimedEditTables) {
            if (extra.tuples.has(k)) {
              editInfo = extra.tuples.get(k);
              break;
            }
          }
        }
        if (!editInfo) {
          tableMismatches.push(`${info.rowKey}/${info.colHeader}(${info.value}→누락·이동)`);
          mismatchItems.push({
            rowKey: info.rowKey,
            colHeader: info.colHeader,
            before: info.value,
            after: '누락·이동',
            lineNo: info.lineNo,
            headerLine: t.startLine,
          });
          mismatchLines.add(t.startLine);
          mismatchLines.add(info.lineNo);
        } else if (!cellValuesEquivalent(info.value, editInfo.value)) {
          tableMismatches.push(`${info.rowKey}/${info.colHeader}(${info.value}→${editInfo.value})`);
          mismatchItems.push({
            rowKey: info.rowKey,
            colHeader: info.colHeader,
            before: info.value,
            after: editInfo.value,
            lineNo: info.lineNo,
            headerLine: t.startLine,
          });
          mismatchLines.add(t.startLine);
          mismatchLines.add(info.lineNo);
        }
      }
    }

    if (deletedTables.length > 0 || tableMismatches.length > 0) {
      const msgParts = [];
      if (deletedTables.length > 0) {
        msgParts.push(
          `원문의 표가 삭제되었습니다 (${deletedTables.map((d) => `L${d.startLine}~L${d.endLine}`).join(', ')})`
        );
      }
      if (tableMismatches.length > 0) {
        msgParts.push(`표의 행·열 기준 셀 값이 바뀌었습니다: ${tableMismatches.join(', ')}`);
      }
      errors.push({
        code: 'TABLE_INTEGRITY_ERROR',
        message: msgParts.join('; '),
        lines: [...mismatchLines].sort((a, b) => a - b),
        ranges: deletedTables.map((d) => ({ start: d.startLine, end: d.endLine })),
        deletedTables,
        mismatches: tableMismatches,
        mismatchItems,
      });
    }
  }

  // 2. Numeric / date / sign / %p / 영업일 / clock / storage / timezone preservation (global + per-hunk occurrence-exact)
  const origNumEntries = extractNumericEntries(originalText, numOpts, origLines);
  const editNumEntries = extractNumericEntries(editedText, numOpts, editLines);
  const origNumCounts = countCanonicalTokens(origNumEntries);
  const editNumCounts = countCanonicalTokens(editNumEntries);
  const editNumSet = new Set(editNumEntries.map((e) => e.canonical));
  const origUniqueMap = new Map(); // canonical -> { raw, lines: Set }
  for (const e of origNumEntries) {
    if (!origUniqueMap.has(e.canonical)) origUniqueMap.set(e.canonical, { raw: e.raw, lines: new Set() });
    origUniqueMap.get(e.canonical).lines.add(e.lineNo);
  }
  const missingNums = [];
  const missingItems = [];
  const missingNumLines = new Set();
  const globallyMissingCanon = new Set();

  for (const [canonical, info] of origUniqueMap.entries()) {
    if (!editNumSet.has(canonical)) {
      globallyMissingCanon.add(canonical);
      const itemLines = [...info.lines].sort((a, b) => a - b);
      missingNums.push(info.raw);
      missingItems.push({ raw: info.raw, canonical, kind: 'number', lines: itemLines });
      for (const ln of itemLines) missingNumLines.add(ln);
    }
  }

  // Per-hunk occurrence drop check: catches "보관 기간 30일 -> 40일" even when another "30일" remains unchanged!
  const hunkDroppedCanonKeys = new Set();
  for (const h of diffHunks) {
    if (h.origStart === null) continue;
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;

    const remEntries = extractNumericEntries(removedText, numOpts);
    const addEntries = extractNumericEntries(addedText, numOpts);
    const remCounts = countCanonicalTokens(remEntries);
    const addCounts = countCanonicalTokens(addEntries);
    const remRawByCanon = new Map();
    for (const e of remEntries) {
      if (!remRawByCanon.has(e.canonical)) remRawByCanon.set(e.canonical, e.raw);
    }
    const hasReplacementNumInHunk = [...addCounts.entries()].some(
      ([c, cnt]) => cnt > (remCounts.get(c) || 0)
    );

    for (const [canonical, remCount] of remCounts.entries()) {
      if (globallyMissingCanon.has(canonical)) continue;
      const addCount = addCounts.get(canonical) || 0;
      const origGlobal = origNumCounts.get(canonical) || 0;
      const editGlobal = editNumCounts.get(canonical) || 0;
      if (addCount < remCount && editGlobal < origGlobal && (hasReplacementNumInHunk || remCount >= 2)) {
        const raw = remRawByCanon.get(canonical) || origUniqueMap.get(canonical)?.raw || canonical;
        hunkDroppedCanonKeys.add(`${h.origStart}||${canonical}`);
        if (!missingNums.includes(raw)) missingNums.push(raw);
        missingItems.push({ raw, canonical, kind: 'number', lines: [h.origStart] });
        missingNumLines.add(h.origStart);
      }
    }
  }

  // Timezone preservation (KST -> UTC, global + per-hunk occurrence drop)
  const origTzs = extractTimezones(originalText, origLines);
  const editTzEntries = extractTimezones(editedText, editLines);
  const origTzCounts = new Map();
  for (const z of origTzs) origTzCounts.set(z.tz, (origTzCounts.get(z.tz) || 0) + 1);
  const editTzCounts = new Map();
  for (const z of editTzEntries) editTzCounts.set(z.tz, (editTzCounts.get(z.tz) || 0) + 1);
  const editTzSet = new Set(editTzEntries.map((z) => z.tz));
  const missingTzMap = new Map();
  for (const z of origTzs) {
    if (!editTzSet.has(z.tz)) {
      if (!missingTzMap.has(z.tz)) missingTzMap.set(z.tz, new Set());
      missingTzMap.get(z.tz).add(z.lineNo);
    }
  }
  for (const [tz, lineSet] of missingTzMap.entries()) {
    const itemLines = [...lineSet].sort((a, b) => a - b);
    if (!missingNums.includes(tz)) missingNums.push(tz);
    missingItems.push({ raw: tz, canonical: tz, kind: 'timezone', lines: itemLines });
    for (const ln of itemLines) missingNumLines.add(ln);
  }
  for (const h of diffHunks) {
    if (h.origStart === null) continue;
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;
    const remTzCounts = new Map();
    for (const z of extractTimezones(removedText)) remTzCounts.set(z.tz, (remTzCounts.get(z.tz) || 0) + 1);
    const addTzCounts = new Map();
    for (const z of extractTimezones(addedText)) addTzCounts.set(z.tz, (addTzCounts.get(z.tz) || 0) + 1);
    for (const [tz, remCount] of remTzCounts.entries()) {
      if (missingTzMap.has(tz)) continue;
      if ((addTzCounts.get(tz) || 0) < remCount && (editTzCounts.get(tz) || 0) < (origTzCounts.get(tz) || 0)) {
        if (!missingNums.includes(tz)) missingNums.push(tz);
        missingItems.push({ raw: tz, canonical: tz, kind: 'timezone', lines: [h.origStart] });
        missingNumLines.add(h.origStart);
      }
    }
  }

  if (missingNums.length > 0) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `원문의 숫자·부호·단위·시간대 팩트가 수정본에서 사라지거나 변형되었습니다: ${missingNums.join(', ')}`,
      lines: [...missingNumLines].sort((a, b) => a - b),
      missing: missingNums,
      missingItems,
    });
  }

  // 2b. Per-hunk duplicate number drop check ("30명 중 30명" -> "30명 중 20명" when not already in missingItems)
  const dupNumberDrops = [];
  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;
    const remEntries = extractNumericEntries(removedText, numOpts);
    const remCounts = countCanonicalTokens(remEntries);
    const addCounts = countCanonicalTokens(extractNumericEntries(addedText, numOpts));
    const rawMap = new Map();
    for (const e of remEntries) if (!rawMap.has(e.canonical)) rawMap.set(e.canonical, e.raw);
    for (const [num, remCount] of remCounts.entries()) {
      const addCount = addCounts.get(num) || 0;
      if (remCount >= 2 && addCount < remCount && !hunkDroppedCanonKeys.has(`${h.origStart}||${num}`)) {
        dupNumberDrops.push({ line: h.origStart, token: rawMap.get(num) || num, before: remCount, after: addCount });
      }
    }
  }
  if (dupNumberDrops.length > 0) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `수정 구간에서 중복 숫자의 개수가 줄거나 변형되었습니다: ${dupNumberDrops.map((d) => `L${d.line} ${d.token}(${d.before}→${d.after}회)`).join(', ')}`,
      lines: dupNumberDrops.map((d) => d.line),
      duplicateDrops: dupNumberDrops,
    });
  }

  // 2c. Number/date context swap detection
  const origNumSet = new Set(origUniqueMap.keys());
  const origAnchors = extractAnchoredNumbers(originalText, numOpts);
  const editAnchors = extractAnchoredNumbers(editedText, numOpts);
  const swappedBindings = [];
  const swappedNumLines = new Set();
  for (const [anchor, origInfo] of origAnchors.entries()) {
    const editInfo = editAnchors.get(anchor);
    if (!editInfo) continue;
    const hasOverlap = [...origInfo.values].some((n) => editInfo.values.has(n));
    const movedFromElsewhere = [...editInfo.values].some((n) => origNumSet.has(n));
    if (!hasOverlap && movedFromElsewhere) {
      const itemLines = [...origInfo.lines].sort((a, b) => a - b);
      swappedBindings.push({ anchor, before: [...origInfo.values], after: [...editInfo.values], lines: itemLines });
      for (const ln of itemLines) swappedNumLines.add(ln);
    }
  }
  if (swappedBindings.length > 0) {
    errors.push({
      code: 'NUMBER_CONTEXT_SWAP',
      message: `숫자·날짜가 다른 대상/문맥과 뒤바뀌었습니다: ${swappedBindings.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`,
      lines: [...swappedNumLines].sort((a, b) => a - b),
      swapped: swappedBindings,
    });
  }

  // 2d. Canonical numeric bound comparison (gte, lte, gt, lt, before, after)
  const origBounds = extractNumericBounds(originalText, numOpts);
  const editBounds = extractNumericBounds(editedText, numOpts);
  const boundIssues = [];
  const boundLines = new Set();
  for (const [num, origInfo] of origBounds.entries()) {
    if (!editNumSet.has(num)) continue;
    const editOpSet = editBounds.get(num)?.ops || new Set();
    for (const origOp of origInfo.ops) {
      if (editOpSet.has(origOp)) continue;
      const newOps = [...editOpSet].filter((op) => !origInfo.ops.has(op));
      const itemLines = [...origInfo.lines].sort((a, b) => a - b);
      for (const ln of itemLines) boundLines.add(ln);
      if (newOps.length > 0) {
        boundIssues.push({
          token: origInfo.raw || num,
          before: BOUND_OP_LABELS[origOp] || origOp,
          after: BOUND_OP_LABELS[newOps[0]] || newOps[0],
          kind: 'changed',
          lines: itemLines,
        });
      } else {
        boundIssues.push({
          token: origInfo.raw || num,
          before: BOUND_OP_LABELS[origOp] || origOp,
          after: '(삭제)',
          kind: 'dropped',
          lines: itemLines,
        });
      }
    }
  }
  if (boundIssues.length > 0) {
    errors.push({
      code: 'BOUND_OR_POLARITY_FLIP',
      message: `숫자의 상한·하한 또는 경계 조건이 변경·삭제되었습니다: ${boundIssues.map((f) => `${f.token}(${f.before}→${f.after})`).join(', ')}`,
      lines: [...boundLines].sort((a, b) => a - b),
      boundIssues,
    });
  }

  // 2e. Per-hunk semantic policy checks (including full deletion of mandatory/prohibition/exemption clauses)
  const antonymFlips = [];
  const logicIssues = [];
  const origObligGlobal = (originalText.match(OBLIGATION_REGEX) || []).length;
  const editObligGlobal = (editedText.match(OBLIGATION_REGEX) || []).length;
  const origProhibGlobal = (originalText.match(PROHIBITION_REGEX) || []).length;
  const editProhibGlobal = (editedText.match(PROHIBITION_REGEX) || []).length;
  const origExemptGlobal = (originalText.match(EXEMPTION_REGEX) || []).length;
  const editExemptGlobal = (editedText.match(EXEMPTION_REGEX) || []).length;

  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText) continue;

    // Pure deletion of obligation / prohibition / exemption clauses ("승인은 반드시 서면으로 받아야 한다." deleted)
    if (!addedText) {
      const remOblig = (removedText.match(OBLIGATION_REGEX) || []).length;
      const remProhib = (removedText.match(PROHIBITION_REGEX) || []).length;
      const remExempt = (removedText.match(EXEMPTION_REGEX) || []).length;
      if (remOblig > 0 && editObligGlobal < origObligGlobal) {
        logicIssues.push({ line: h.origStart, reason: '의무·필수 조항(~해야 한다)이 통째로 삭제됨' });
      }
      if (remProhib > 0 && editProhibGlobal < origProhibGlobal) {
        logicIssues.push({ line: h.origStart, reason: '금지 조항(~하면 안 된다/금지)이 통째로 삭제됨' });
      }
      if (remExempt > 0 && editExemptGlobal < origExemptGlobal) {
        logicIssues.push({ line: h.origStart, reason: '의무 면제·예외 조항이 통째로 삭제됨' });
      }
      continue;
    }

    // Antonym & analytic negation flips
    for (const pair of POLICY_ANTONYM_PAIRS) {
      const remPos = (removedText.match(pair.pos) || []).length;
      const addPos = (addedText.match(pair.pos) || []).length;
      const remNeg = (removedText.match(pair.neg) || []).length;
      const addNeg = (addedText.match(pair.neg) || []).length;
      if ((remPos > addPos && addNeg > remNeg) || (remNeg > addNeg && addPos > remPos)) {
        antonymFlips.push({ line: h.origStart, pair: pair.label });
      }
    }

    // General verb negation flip ("이용을 시작한" <-> "이용을 시작하지 않은")
    const remNegStems = extractNegatedVerbStems(removedText);
    const addNegStems = extractNegatedVerbStems(addedText);
    const hasAffirmativeVerb = (text, stem) =>
      new RegExp(`${stem}(?:한|하는|한다|합니다|했다|했습니다|할|해|하여)(?!\\s*않)`).test(text);

    for (const stem of addNegStems) {
      if (!remNegStems.has(stem) && hasAffirmativeVerb(removedText, stem)) {
        antonymFlips.push({ line: h.origStart, pair: `${stem}(긍정→부정)` });
      }
    }
    for (const stem of remNegStems) {
      if (!addNegStems.has(stem) && hasAffirmativeVerb(addedText, stem)) {
        antonymFlips.push({ line: h.origStart, pair: `${stem}(부정→긍정)` });
      }
    }

    // Obligation downgrade ("알려야 한다" -> "알릴 수 있다")
    const remOblig = (removedText.match(OBLIGATION_REGEX) || []).length;
    const addOblig = (addedText.match(OBLIGATION_REGEX) || []).length;
    if (remOblig > 0 && addOblig === 0) {
      logicIssues.push({ line: h.origStart, reason: '의무 표현(~해야 한다)이 사라지거나 선택·허용으로 약화됨' });
    }

    // Exemption vs Prohibition flip ("하지 않아도 된다" <-> "하면 안 된다")
    const remExempt = (removedText.match(EXEMPTION_REGEX) || []).length;
    const addExempt = (addedText.match(EXEMPTION_REGEX) || []).length;
    const remProhib = (removedText.match(PROHIBITION_REGEX) || []).length;
    const addProhib = (addedText.match(PROHIBITION_REGEX) || []).length;
    if ((remExempt > addExempt && addProhib > remProhib) || (remProhib > addProhib && addExempt > remExempt)) {
      logicIssues.push({ line: h.origStart, reason: '의무 면제(~않아도 된다)와 금지(~하면 안 된다)가 뒤바뀜' });
    }

    // AND <-> OR condition flip
    const remAnd = (removedText.match(AND_CONDITION_REGEX) || []).length;
    const addAnd = (addedText.match(AND_CONDITION_REGEX) || []).length;
    const remOr = (removedText.match(OR_CONDITION_REGEX) || []).length;
    const addOr = (addedText.match(OR_CONDITION_REGEX) || []).length;
    if ((remAnd > addAnd && addOr > remOr) || (remOr > addOr && addAnd > remAnd)) {
      logicIssues.push({ line: h.origStart, reason: '논리 조건(AND↔OR)이 변경됨' });
    }

    // Baseline date stem flip ("탈퇴일부터" -> "가입일부터")
    const remBases = extractBaselineDateStems(removedText);
    const addBases = extractBaselineDateStems(addedText);
    if (remBases.size > 0 && addBases.size > 0) {
      for (const b of remBases) {
        if (!addBases.has(b)) {
          logicIssues.push({ line: h.origStart, reason: `기산일 기준이 변경됨 (${b} → ${[...addBases].join('/')})` });
        }
      }
    }

    // Baseline date offset flip ("승인 다음 날부터" -> "승인 당일부터")
    const remOffsets = extractBaselineOffsets(removedText);
    const addOffsets = extractBaselineOffsets(addedText);
    if (remOffsets.size > 0 && addOffsets.size > 0) {
      for (const o of remOffsets) {
        if (!addOffsets.has(o)) {
          logicIssues.push({ line: h.origStart, reason: `기산일 기준 시점이 변경됨 (${o} → ${[...addOffsets].join('/')})` });
        }
      }
    }

    // Opposing party / cost-bearer role flip ("판매자 부담" -> "구매자 부담")
    for (const pair of OPPOSING_PARTY_PAIRS) {
      const remA = (removedText.match(pair.a) || []).length;
      const addA = (addedText.match(pair.a) || []).length;
      const remB = (removedText.match(pair.b) || []).length;
      const addB = (addedText.match(pair.b) || []).length;
      if ((remA > addA && addB > remB) || (remB > addB && addA > remA)) {
        logicIssues.push({ line: h.origStart, reason: `책임·거래 당사자 주체가 반대로 변경됨 (${pair.label})` });
      }
    }

    // Recurrence cycle flip ("매월 1회" -> "매년 1회")
    const remRec = extractRecurrenceKeys(removedText);
    const addRec = extractRecurrenceKeys(addedText);
    if (remRec.size > 0 && addRec.size > 0) {
      for (const r of remRec) {
        if (!addRec.has(r)) {
          logicIssues.push({ line: h.origStart, reason: `반복 주기가 변경됨 (${r} → ${[...addRec].join('/')})` });
        }
      }
    }

    // Per-entity quota scope flip ("파일당" -> "메일당", "계정당" -> "기기당", allowing "계정당" <-> "계정별로")
    const remUnits = extractPerEntityUnits(removedText);
    const addUnits = extractPerEntityUnits(addedText);
    if (remUnits.size > 0 && addUnits.size > 0) {
      for (const u of remUnits) {
        if (!addUnits.has(u)) {
          logicIssues.push({ line: h.origStart, reason: `적용 단위·대상이 변경됨 (${u}당 → ${[...addUnits].join('/')})` });
        }
      }
    }

    // Exclusive role restriction dropped ("관리자만" -> "관리자와 제휴사")
    const remRoles = extractExclusiveRoleNouns(removedText);
    const addRoles = extractExclusiveRoleNouns(addedText);
    for (const role of remRoles) {
      if (!addRoles.has(role) && addedText.includes(role)) {
        logicIssues.push({ line: h.origStart, reason: `배타적 권한·대상 제한("${role}만")이 완화 또는 삭제됨` });
      }
    }

    // Coordinated-pair scope reduction ("분모와 분자에서 모두" -> "분자에서만")
    for (const m of removedText.matchAll(/([가-힣]{2,6}?)(?:와|과|및)\s*([가-힣]{2,6}?)(?:에서|을|를|의|이|가)?\s+모두/g)) {
      const itemA = normalizeAnchorWord(m[1]);
      const itemB = normalizeAnchorWord(m[2]);
      if (!itemA || !itemB) continue;
      const missingParts = [itemA, itemB].filter((item) => !addedText.includes(item));
      if (missingParts.length > 0) {
        logicIssues.push({
          line: h.origStart,
          reason: `병렬 적용 대상(${itemA}·${itemB} 모두) 중 누락 발생: ${missingParts.join(', ')}`,
        });
      }
    }

    // Process/approval order reversal ("팀장이 승인한 뒤 재무팀이 지급" -> "재무팀이 지급한 뒤 팀장이 승인")
    const reversedSeq = detectProcessSequenceReversal(removedText, addedText);
    if (reversedSeq) {
      logicIssues.push({ line: h.origStart, reason: `처리·승인 순서가 역전됨 (원래 순서: ${reversedSeq})` });
    }

    // Formula denominator / numerator base swap ("구매 고객 수를 분모로 계산" -> "전체 방문자 수를 분모로 계산")
    const remBasesMetric = extractMetricBaseExpressions(removedText);
    const addBasesMetric = extractMetricBaseExpressions(addedText);
    for (const [role, remPhrases] of remBasesMetric.entries()) {
      const addPhrases = addBasesMetric.get(role);
      if (!addPhrases || addPhrases.size === 0) continue;
      for (const rp of remPhrases) {
        const remStems = extractKoreanStems(rp);
        if (remStems.size === 0) continue;
        const hasOverlap = [...addPhrases].some((ap) => {
          const addStems = extractKoreanStems(ap);
          return [...remStems].some((st) => addStems.has(st));
        });
        if (!hasOverlap) {
          logicIssues.push({
            line: h.origStart,
            reason: `계산 기준(${role})이 변경됨 (${rp} → ${[...addPhrases].join('/')})`,
          });
        }
      }
    }

    // Percentage target multiplier vs delta flip ("기존의 150%로 증가" vs "기존보다 150% 증가")
    const pctFlips = detectPercentTargetVsDeltaFlip(removedText, addedText);
    for (const pct of pctFlips) {
      antonymFlips.push({
        line: h.origStart,
        pair: `배수/도달 비율(${pct}로)↔증감 폭(${pct} 증가/감소)`,
      });
    }
  }

  if (antonymFlips.length > 0) {
    errors.push({
      code: 'BOUND_OR_POLARITY_FLIP',
      message: `수정 구간에서 긍정·부정 핵심 의미가 반전되었습니다: ${antonymFlips.map((f) => `L${f.line} ${f.pair}`).join(', ')}`,
      lines: [...new Set(antonymFlips.map((f) => f.line))],
      antonymFlips,
    });
  }

  if (logicIssues.length > 0) {
    errors.push({
      code: 'OBLIGATION_OR_LOGIC_DRIFT',
      message: `수정 구간에서 의무·논리·기준 조건이 변질되었습니다: ${logicIssues.map((i) => `L${i.line} ${i.reason}`).join('; ')}`,
      lines: [...new Set(logicIssues.map((i) => i.line))],
      logicIssues,
    });
  }

  // 3. Modality / uncertainty / condition preservation
  const origModality = extractModalityCountsWithLines(originalText, origLines);
  const editModality = extractModalityCountsWithLines(editedText, editLines);
  let modalityFailed = false;
  if (origModality.total >= 1) {
    const retention = editModality.total / origModality.total;
    if (retention < 0.75) {
      modalityFailed = true;
      const droppedHunkLines = diffHunks
        .filter((h) => {
          if (h.origStart === null) return false;
          const remMod = countModalityInText(h.removed.join('\n')).total;
          const addMod = countModalityInText(h.added.join('\n')).total;
          return remMod > addMod;
        })
        .map((h) => h.origStart);
      const changedLines = diffHunks.filter((h) => h.origStart !== null).map((h) => h.origStart);
      const targetLines = origModality.lines.filter((ln) =>
        diffHunks.some((h) => hunkContainsLine(h, ln))
      );
      errors.push({
        code: 'MODALITY_DRIFT',
        message: `조건·불확실성·면책 표현이 삭제되었습니다 (원문 ${origModality.total}회 → 수정본 ${editModality.total}회). 단정적 왜곡 여부를 확인하세요.`,
        lines: droppedHunkLines.length > 0 ? droppedHunkLines : targetLines.length > 0 ? targetLines : changedLines,
        originalCounts: origModality.byPattern,
        editedCounts: editModality.byPattern,
      });
    }
  }

  // 3b. Per-hunk and per-sentence modality alignment
  if (!modalityFailed) {
    const driftedHunks = [];
    for (const h of diffHunks) {
      const removedText = h.removed.join('\n').trim();
      const addedText = h.added.join('\n').trim();
      if (!removedText || !addedText) continue;

      const remMod = countModalityInText(removedText);
      const addMod = countModalityInText(addedText);
      if (remMod.total >= 1 && addMod.total === 0) {
        driftedHunks.push({ line: h.origStart, reason: '수정 구간 내 조건·불확실성 표현 전부 소실' });
        continue;
      }

      // Every alignment warning requires a positive or negative "수 있/없" target.
      if (!removedText.includes('수') && !addedText.includes('수')) continue;
      const stripTags = (t) => t.replace(/`?\[(?:확인\s*필요|근거\s*필요)[^\]]*\]`?/g, '').trim();
      const remSents = splitSentencesForAlignment(stripTags(removedText))
        .map((text) => ({ text, ...getSentenceModalityProfile(text) }))
        .filter((s) => s.stems.size > 0);
      const addSents = splitSentencesForAlignment(stripTags(addedText))
        .map((text) => ({ text, ...getSentenceModalityProfile(text) }))
        .filter((s) => s.stems.size > 0);

      if (remSents.length >= 2 && addSents.length >= 2) {
        const lostTargets = [];
        const gainedTargets = [];
        const matchSentence = createSentenceMatcher(addSents);
        for (const rs of remSents) {
          const bestMatch = matchSentence(rs.stems);
          if (!bestMatch) continue;

          if ((rs.hasNeg && bestMatch.hasPos) || (rs.hasPos && bestMatch.hasNeg)) {
            driftedHunks.push({ line: h.origStart, reason: `긍정·부정 반전 ("${rs.text}" → "${bestMatch.text}")` });
          } else if ((rs.hasPos || rs.hasNeg) && bestMatch.total === 0) {
            const keptElsewhere = addSents.some(
              (as) => (as.hasPos || as.hasNeg) && [...rs.stems].some((st) => as.stems.has(st))
            );
            if (!keptElsewhere) lostTargets.push({ from: rs.text, to: bestMatch.text });
          } else if (rs.total === 0 && (bestMatch.hasPos || bestMatch.hasNeg)) {
            gainedTargets.push({ from: rs.text, to: bestMatch.text });
          }
        }
        if (lostTargets.length > 0 && gainedTargets.length > 0) {
          driftedHunks.push({
            line: h.origStart,
            reason: `불확실성 대상 변경 ("${lostTargets[0].from}" → "${lostTargets[0].to}", "${gainedTargets[0].from}" → "${gainedTargets[0].to}")`,
          });
        } else if (lostTargets.length > 0 && addMod.total < remMod.total) {
          driftedHunks.push({
            line: h.origStart,
            reason: `문단 내 개별 문장의 조건·불확실성 소실 ("${lostTargets[0].from}" → "${lostTargets[0].to}")`,
          });
        }
      }
    }

    if (driftedHunks.length > 0) {
      errors.push({
        code: 'MODALITY_DRIFT',
        message: `수정된 구간에서 조건·불확실성 의미가 변질되었습니다: ${driftedHunks.map((d) => `L${d.line} ${d.reason}`).join('; ')}`,
        lines: [...new Set(driftedHunks.map((d) => d.line))],
        driftedHunks,
      });
    }
  }

  // 4. [확인 필요] / [근거 필요] tag cap (<= 5)
  const verifyTags = editedText.match(/\[(?:확인\s*필요|근거\s*필요)[^\]]*\]/g) || [];
  if (verifyTags.length > 5) {
    errors.push({
      code: 'TAG_SPAM',
      message: `[확인 필요] 태그가 ${verifyTags.length}개로 상한(5개)을 초과했습니다. 가장 중요한 3~5곳만 남기세요.`,
      count: verifyTags.length,
    });
  }

  // 5. Anti-2nd-Order AI Tic check
  const editActiveText = editLines
    .filter((l) => l.kind === 'prose' || l.kind === 'bullet')
    .map((l) => l.cleaned)
    .join('\n');
  const origActiveText = origLines
    .filter((l) => l.kind === 'prose' || l.kind === 'bullet')
    .map((l) => l.cleaned)
    .join('\n');
  const editChars = Math.max(1, editAnalysis.metrics.proseChars);

  const spikedWords = [];
  for (const word of REPLACEMENT_WATCHLIST) {
    const before = countWordOccurrences(origActiveText, word);
    const after = countWordOccurrences(editActiveText, word);
    const delta = after - before;
    const densityPer1k = (after / editChars) * 1000;
    if (delta >= 3 && densityPer1k >= 3.5) {
      spikedWords.push({ word, before, after, densityPer1k: Number(densityPer1k.toFixed(2)) });
    }
  }
  if (spikedWords.length > 0) {
    errors.push({
      code: 'REPLACEMENT_TIC_SPIKE',
      message: `특정 치환어가 과도하게 반복되어 2차 AI 어투가 발생했습니다: ${spikedWords.map((w) => `${w.word}(${w.before}→${w.after})`).join(', ')}`,
      spikedWords,
    });
  }

  // 6. Cliché / warning regression check
  // Contextual style hints have their own severity policy in assessQuality.
  const baseline = origAnalysis.warnings.filter(w => w.source !== 'style');
  const current = editAnalysis.warnings.filter(w => w.source !== 'style');
  if (current.length > baseline.length) {
    errors.push({
      code: 'CLICHE_REGRESSION',
      editLines: [...new Set(current.filter(w => !baseline.some(o => o.code === w.code))
        .flatMap(w => w.lines ?? []))],
      message: `수정 후 기본 진단 경고가 증가했습니다 (${baseline.length}개 → ${current.length}개).`,
      newWarnings: current.map((w) => w.code),
    });
  }

  // 7. Light-mode heading preservation using 2-pass LCS-aware multiset matching
  // Pass 1 consumes headings untouched by diffHunks so duplicate headings blame the exact changed line!
  if (mode === 'light') {
    const origHeadingItems = origLines.filter((l) => l.kind === 'heading');
    const editHeadingItems = editLines.filter((l) => l.kind === 'heading');

    if (origHeadingItems.length >= 2) {
      const editCounts = new Map();
      for (const h of editHeadingItems) {
        editCounts.set(h.text, (editCounts.get(h.text) || 0) + 1);
      }
      let preserved = 0;
      const resolvedHeadingIdx = new Set();

      // Pass 1: exact unchanged heading lines consume editCounts first
      origHeadingItems.forEach((h, idx) => {
        const inDiff = diffHunks.some((dh) => hunkContainsLine(dh, h.lineNo));
        if (!inDiff) {
          const rem = editCounts.get(h.text) || 0;
          if (rem > 0) {
            preserved++;
            editCounts.set(h.text, rem - 1);
            resolvedHeadingIdx.add(idx);
          }
        }
      });

      // Pass 2: headings inside diff hunks match remaining counts (for reordered headings) or are marked changed
      const changedHeadings = [];
      origHeadingItems.forEach((h, idx) => {
        if (resolvedHeadingIdx.has(idx)) return;
        const rem = editCounts.get(h.text) || 0;
        if (rem > 0) {
          preserved++;
          editCounts.set(h.text, rem - 1);
        } else {
          changedHeadings.push({ line: h.lineNo, text: h.text });
        }
      });
      changedHeadings.sort((a, b) => a.line - b.line);

      if (preserved / origHeadingItems.length < 0.75) {
        notices.push({
          code: 'LIGHT_MODE_HEADING_CHANGE',
          message: `light 모드에서 헤딩 변경 폭이 큽니다 (${preserved}/${origHeadingItems.length} 보존). 의도된 변경인지 확인하세요.`,
          lines: changedHeadings.map((c) => c.line),
          changedHeadings,
          preserved,
          total: origHeadingItems.length,
        });
      }
    }
  }

  // 8. Context-review WARNING notices (non-blocking; exit code 0)
  // 8a. Per-hunk newly added numeric bound on an unbounded number ("정원은 80명이다" -> "정원은 최대 80명이다")
  // Evaluated per hunk + global (num, op) count increase so duplicate numbers in other hunks are neither missed nor falsely blamed!
  const addedBounds = [];
  for (const h of diffHunks) {
    if (h.origStart === null) continue;
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;

    const remNumSet = new Set(extractNumericEntries(removedText, numOpts).map((e) => e.canonical));
    const remHunkBounds = extractNumericBounds(removedText, numOpts);
    const addHunkBounds = extractNumericBounds(addedText, numOpts);

    for (const [num, addInfo] of addHunkBounds.entries()) {
      if (!remNumSet.has(num)) continue;
      const remOpSet = remHunkBounds.get(num)?.ops || new Set();
      if (remOpSet.size > 0) continue; // Changing an existing bound in this hunk is handled as ERROR in 2d
      for (const editOp of addInfo.ops) {
        const origGlobalOpCount = origBounds.get(num)?.opCounts.get(editOp) || 0;
        const editGlobalOpCount = editBounds.get(num)?.opCounts.get(editOp) || 0;
        if (editGlobalOpCount > origGlobalOpCount) {
          addedBounds.push({
            token: addInfo.raw || num,
            opLabel: BOUND_OP_LABELS[editOp] || editOp,
            lines: [h.origStart],
          });
        }
      }
    }
  }
  if (addedBounds.length > 0) {
    notices.push({
      code: 'BOUND_CONDITION_ADDED',
      message: `원문에 없던 상한·하한 경계 조건이 추가되었습니다: ${addedBounds.map((b) => `${b.token}(+${b.opLabel})`).join(', ')}. 문맥상 의도된 보완인지 확인하세요.`,
      lines: [...new Set(addedBounds.flatMap((b) => b.lines))].sort((a, b) => a - b),
      addedBounds,
    });
  }

  // 8b. Per-hunk newly added numeric/timezone fact (supports simultaneous mutation + new addition via anchor pairing!)
  const addedFactItems = [];
  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!addedText) continue;

    const hunkMissing = missingItems.filter((m) => m.lines.some((ln) => hunkContainsLine(h, ln)));
    if (hunkMissing.length > 0) {
      // Hunk has mutated facts (ERROR): only emit WARNING for truly unpaired LEFTOVER new facts
      // (e.g., "정원은 25명이다" -> "대기자는 11명이며 정원은 26명이다" => ERROR 25명->26명 + WARNING 11명)
      const paired = pairHunkNumericChanges(removedText, addedText, hunkMissing, numOpts);
      const seen = new Set();
      const tokens = [];
      for (const a of paired.leftoverAdded) {
        if (seen.has(a.canonical)) continue;
        const origGlobalCnt = a.kind === 'timezone' ? origTzCounts.get(a.canonical) || 0 : origNumCounts.get(a.canonical) || 0;
        const editGlobalCnt = a.kind === 'timezone' ? editTzCounts.get(a.canonical) || 0 : editNumCounts.get(a.canonical) || 0;
        const isExistingOrdinalLabel = a.kind === 'number' && origGlobalCnt > 0 && /(?:차|단계)$/.test(a.raw);
        if (editGlobalCnt > origGlobalCnt && !isExistingOrdinalLabel) {
          seen.add(a.canonical);
          tokens.push(a.anchor ? `${a.anchor} ${a.raw}` : a.raw);
        }
      }
      if (tokens.length > 0) {
        addedFactItems.push({
          line: h.origStart,
          editLine: h.editStart,
          tokens,
        });
      }
      continue;
    }

    const remNumCounts = countCanonicalTokens(extractNumericEntries(removedText, numOpts));
    const addNumEntries = extractNumericEntries(addedText, numOpts);
    const addNumCounts = countCanonicalTokens(addNumEntries);

    const remTzCounts = new Map();
    for (const z of extractTimezones(removedText)) remTzCounts.set(z.tz, (remTzCounts.get(z.tz) || 0) + 1);
    const addTzList = extractTimezones(addedText);
    const addTzCounts = new Map();
    for (const z of addTzList) addTzCounts.set(z.tz, (addTzCounts.get(z.tz) || 0) + 1);

    const seen = new Set();
    const tokens = [];
    for (const e of addNumEntries) {
      if (seen.has(e.canonical)) continue;
      const remHunkCnt = remNumCounts.get(e.canonical) || 0;
      const addHunkCnt = addNumCounts.get(e.canonical) || 0;
      const origGlobalCnt = origNumCounts.get(e.canonical) || 0;
      const editGlobalCnt = editNumCounts.get(e.canonical) || 0;
      const isExistingOrdinalLabel = origGlobalCnt > 0 && /(?:차|단계)$/.test(e.raw);
      if (addHunkCnt > remHunkCnt && editGlobalCnt > origGlobalCnt && !isExistingOrdinalLabel) {
        seen.add(e.canonical);
        tokens.push(e.raw);
      }
    }
    for (const z of addTzList) {
      if (seen.has(z.tz)) continue;
      const remHunkCnt = remTzCounts.get(z.tz) || 0;
      const addHunkCnt = addTzCounts.get(z.tz) || 0;
      const origGlobalCnt = origTzCounts.get(z.tz) || 0;
      const editGlobalCnt = editTzCounts.get(z.tz) || 0;
      if (addHunkCnt > remHunkCnt && editGlobalCnt > origGlobalCnt) {
        seen.add(z.tz);
        tokens.push(z.tz);
      }
    }
    if (tokens.length > 0) {
      addedFactItems.push({
        line: h.origStart,
        editLine: h.editStart,
        tokens,
      });
    }
  }
  if (addedFactItems.length > 0) {
    const allTokens = [...new Set(addedFactItems.flatMap((i) => i.tokens))];
    notices.push({
      code: 'UNVERIFIED_FACT_ADDED',
      message: `원문에 없던 새 수치·시간대 팩트가 추가되었습니다: ${allTokens.join(', ')}. 출처가 확인된 사실인지 검토하세요.`,
      lines: [...new Set(addedFactItems.map((i) => i.line).filter((ln) => ln !== null))].sort((a, b) => a - b),
      editLines: [...new Set(addedFactItems.map((i) => i.editLine).filter((ln) => ln !== null))].sort((a, b) => a - b),
      addedFactItems,
    });
  }

  // 8c. Newly added epistemic hedging (whole-hunk OR individual declarative sentence inside multi-sentence paragraph)
  const addedHedges = [];
  for (const h of diffHunks) {
    if (h.origStart === null) continue;
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;
    // Skip hunks already flagged for modality/logic/polarity errors
    const hunkHasError = errors.some(
      (e) => Array.isArray(e.lines) && e.lines.some((ln) => hunkContainsLine(h, ln))
    );
    if (hunkHasError) continue;

    const remModTotal = countModalityInText(removedText).total;
    const remHedges = extractEpistemicHedges(removedText);
    const addHedges = extractEpistemicHedges(addedText);

    if (remModTotal === 0 && remHedges.length === 0 && addHedges.length > 0) {
      addedHedges.push({
        line: h.origStart,
        tokens: [...new Set(addHedges)],
      });
      continue;
    }

    // Multi-sentence paragraph: detect individual declarative sentence gaining epistemic hedging
    if (addHedges.length > remHedges.length) {
      const stripTags = (t) => t.replace(/`?\[(?:확인\s*필요|근거\s*필요)[^\]]*\]`?/g, '').trim();
      const remSents = splitSentencesForAlignment(stripTags(removedText))
        .map((text) => ({ text, ...getSentenceModalityProfile(text) }))
        .filter((s) => s.stems.size > 0);
      const addSents = splitSentencesForAlignment(stripTags(addedText))
        .map((text) => ({ text, ...getSentenceModalityProfile(text), hedges: extractEpistemicHedges(text) }))
        .filter((s) => s.stems.size > 0);
      if (remSents.length >= 2 && addSents.length >= 2) {
        const gainedTokens = [];
        const matchSentence = createSentenceMatcher(addSents);
        for (const rs of remSents) {
          if (rs.total > 0) continue;
          const bestMatch = matchSentence(rs.stems);
          if (bestMatch && bestMatch.hedges.length > 0) {
            gainedTokens.push(...bestMatch.hedges);
          }
        }
        if (gainedTokens.length > 0) {
          addedHedges.push({
            line: h.origStart,
            tokens: [...new Set(gainedTokens)],
          });
        }
      }
    }
  }
  if (addedHedges.length > 0) {
    notices.push({
      code: 'MODALITY_ADDED',
      message: `원문의 단정 표현에 불확실성·유보 표현이 새로 추가되었습니다: ${addedHedges.map((a) => `L${a.line} ${a.tokens.join('/')}`).join(', ')}. 의도된 완화인지 확인하세요.`,
      lines: [...new Set(addedHedges.map((a) => a.line))].sort((a, b) => a - b),
      addedHedges,
    });
  }

  if (originalText !== editedText) {
    // Cancel unchanged rows before counting repeated names. A heading or code
    // fence edit may change a row's eligibility without changing its text.
    const factLines = (lines, other) => lines
      .filter((line, i) => isFactCheckableLine(line) &&
        (line.raw !== other[i]?.raw || !isFactCheckableLine(other[i])))
      .map(({ lineNo, raw }) => ({
        lineNo, text: cleanLineForNumericScan(raw).replace(/\[(?:확인|근거)\s*필요[^\]]*\]/g, '').replace(/\*\*/g, ''),
      }));
    const meaning = reviewMeaning(factLines(origLines, editLines), factLines(editLines, origLines), options.protect);
    errors.push(...meaning.errors);
    notices.push(...meaning.notices);
  }
  const quality = assessQuality(origLines, editLines, origAnalysis, editAnalysis, mode);
  errors.push(...quality.errors);
  notices.push(...quality.notices);
  const verdictOf = () => errors.length ? 'ERROR' : notices.length ? 'WARNING' : 'PASS';
  const ruleVerdict = verdictOf();
  const semantic = assessSemantic(originalText, editedText, origLines, editLines, diffHunks, options);
  errors.push(...semantic.errors);
  notices.push(...semantic.notices);
  const verdict = verdictOf();

  return {
    passed: errors.length === 0,
    verdict,
    mode,
    ...(semantic.checks.length ? { semanticChecks: semantic.checks } : {}),
    summary: {
      ruleVerdict,
      semantic: semantic.summary,
      quality: quality.summary,
      originalWarnings: origAnalysis.warnings.length,
      editedWarnings: editAnalysis.warnings.length,
      originalClicheHits: origAnalysis.metrics.clicheHits,
      editedClicheHits: editAnalysis.metrics.clicheHits,
      verifyTagCount: verifyTags.length,
      modalityRetention:
        origModality.total > 0 ? Number((editModality.total / origModality.total).toFixed(2)) : 1,
    },
    errors,
    notices,
  };
}

/**
 * Compute minimal line-level diff hunks using LCS (zero external dependencies).
 */
export function computeDiffHunks(originalText, editedText) {
  checkSize(originalText);
  checkSize(editedText);
  const a = originalText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const b = editedText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const m = a.length;
  const n = b.length;

  if ((m + 1) * (n + 1) > MAX_CELLS) throw new RangeError('DIFF_TOO_LARGE');
  if (originalText === editedText) return [];

  // A common subsequence of length k bounds every optimal path to at most
  // m-k deletions and n-k insertions. Keep the original deletion-first tie rule.
  const ids = new Map();
  const left = a.map(line => {
    if (!ids.has(line)) ids.set(line, ids.size + 1);
    return ids.get(line);
  });
  const right = b.map(line => ids.get(line) ?? 0);
  let aligned = 0;
  for (let i = 0; i < Math.min(m, n); i++) if (left[i] === right[i]) aligned++;
  let prefix = 0;
  while (prefix < Math.min(m, n) && left[prefix] === right[prefix]) prefix++;
  let suffix = 0;
  while (suffix < Math.min(m, n) - prefix && left[m - 1 - suffix] === right[n - 1 - suffix]) suffix++;
  const k = Math.max(aligned, prefix + suffix);
  if (k === m && k === n) return [];
  const deletions = m - k;
  const insertions = n - k;
  // A zero sentinel on either side makes out-of-band neighbors safe.
  const stride = Math.min(n, deletions + insertions + 1) + 2;
  const offsets = new Int32Array(m + 1);
  for (let i = 0; i <= m; i++) offsets[i] = i * stride + 1 - Math.max(0, i - deletions);
  // The input line limit keeps all LCS lengths below 65536.
  const dp = new Uint16Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    const row = offsets[i];
    const next = offsets[i + 1];
    const first = Math.max(0, i - deletions);
    for (let j = Math.min(n - 1, i + insertions); j >= first; j--) {
      dp[row + j] = left[i] === right[j] ? dp[next + j + 1] + 1 : Math.max(dp[next + j], dp[row + j + 1]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ type: 'equal', origLine: i + 1, editLine: j + 1, text: a[i] });
      i++;
      j++;
    } else if (dp[offsets[i + 1] + j] >= dp[offsets[i] + j + 1]) {
      ops.push({ type: 'del', origLine: i + 1, text: a[i] });
      i++;
    } else {
      ops.push({ type: 'add', editLine: j + 1, text: b[j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: 'del', origLine: i + 1, text: a[i] });
    i++;
  }
  while (j < n) {
    ops.push({ type: 'add', editLine: j + 1, text: b[j] });
    j++;
  }

  const hunks = [];
  let cur = null;
  let lastOrigLine = 0;
  for (const op of ops) {
    if (op.type === 'equal') {
      if (cur) {
        hunks.push(cur);
        cur = null;
      }
      lastOrigLine = op.origLine;
      continue;
    }
    if (!cur) {
      cur = {
        origStart: null,
        origEnd: null,
        editStart: null,
        editEnd: null,
        anchorOrigLine: lastOrigLine,
        removed: [],
        added: [],
      };
    }
    if (op.type === 'del') {
      if (cur.origStart === null) {
        cur.origStart = op.origLine;
        cur.anchorOrigLine = op.origLine;
      }
      cur.origEnd = op.origLine;
      cur.removed.push(op.text);
      lastOrigLine = op.origLine;
    } else {
      if (cur.editStart === null) cur.editStart = op.editLine;
      cur.editEnd = op.editLine;
      cur.added.push(op.text);
    }
  }
  if (cur) hunks.push(cur);

  return hunks.filter((h) => {
    const rem = h.removed.join('').trim();
    const add = h.added.join('').trim();
    return rem.length > 0 || add.length > 0;
  });
}

function formatHunkScopedMessage(item, h, numOpts) {
  const removedText = h.removed.join('\n');
  const addedText = h.added.join('\n');

  if (item.code === 'MISSING_FACT_OR_CODE') {
    // 1. Numeric / timezone facts scoped to this hunk (anchor-aware pairing + honest unaligned reporting)
    if (Array.isArray(item.missingItems)) {
      const matched = item.missingItems.filter((m) => m.lines.some((ln) => hunkContainsLine(h, ln)));
      if (matched.length > 0) {
        const result = pairHunkNumericChanges(removedText, addedText, matched, numOpts);
        const parts = [];
        for (const p of result.pairs) {
          const prefix = p.anchor ? `${p.anchor} ` : '';
          parts.push(`${prefix}\`${p.missing.raw}\` → \`${p.added.raw}\``);
        }
        for (const m of result.unmatchedMissing) {
          const prefix = m.anchor ? `${m.anchor} ` : '';
          parts.push(`${prefix}\`${m.raw}\`(누락)`);
        }
        if (result.unalignedMissing.length > 0) {
          const origList = result.unalignedMissing.map((m) => `\`${m.raw}\``).join(', ');
          const editList = result.unalignedAdded.map((a) => `\`${a.raw}\``).join(', ');
          parts.push(`원문 수치 ${origList} ↔ 수정본 수치 ${editList} (개별 대응 확인 필요)`);
        }
        return `원문 수치·팩트가 변경·누락되었습니다: ${parts.join(', ')}`;
      }
    }

    // 2. Inline code tokens scoped to this hunk
    if (Array.isArray(item.missingCodes)) {
      const matched = item.missingCodes.filter((c) => c.lines.some((ln) => hunkContainsLine(h, ln)));
      if (matched.length > 0) {
        const remCodes = new Set(extractInlineCodesWithLines(removedText).map((c) => c.code));
        const newAddCodes = [
          ...new Set(extractInlineCodesWithLines(addedText).map((c) => c.code).filter((c) => !remCodes.has(c))),
        ];
        const parts = matched.map((c, idx) =>
          matched.length === newAddCodes.length ? `${c.code} → ${newAddCodes[idx]}` : `${c.code}(누락)`
        );
        return `인라인 코드가 변경·누락되었습니다: ${parts.join(', ')}`;
      }
    }

    // 3. Duplicate number drops scoped to this hunk
    if (Array.isArray(item.duplicateDrops)) {
      const matched = item.duplicateDrops.filter((d) => hunkContainsLine(h, d.line));
      if (matched.length > 0) {
        return `수정 구간에서 중복 숫자의 개수가 줄거나 변형되었습니다: ${matched.map((d) => `${d.token}(${d.before}→${d.after}회)`).join(', ')}`;
      }
    }
  }

  if (item.code === 'CODE_BLOCK_MODIFIED' && Array.isArray(item.alteredFences)) {
    const matched = item.alteredFences.filter((f) => hunkOverlapsRange(h, f.startLine, f.endLine));
    if (matched.length > 0) {
      const label = matched
        .map((f) => (f.startLine === f.endLine ? `L${f.startLine}` : `L${f.startLine}~L${f.endLine}`))
        .join(', ');
      return `코드 블록(${label}) 내용이 변경되거나 누락되었습니다.`;
    }
  }

  if (item.code === 'LINK_TARGET_CHANGED') {
    const parts = [];
    if (Array.isArray(item.brokenLinks)) {
      const matched = item.brokenLinks.filter((l) => hunkContainsLine(h, l.lineNo));
      if (matched.length > 0) {
        const addLinks = extractMarkdownLinks(addedText);
        for (const l of matched) {
          const sameLabel = addLinks.find((a) => a.label === l.label && a.url !== l.url);
          if (sameLabel) {
            parts.push(
              l.kind === 'autolink' ? `<${l.url}> → <${sameLabel.url}>` : `[${l.label}](${l.url}) → ${sameLabel.url}`
            );
          } else if (matched.length === 1 && addLinks.length === 1 && addLinks[0].url !== l.url) {
            parts.push(
              l.kind === 'autolink' ? `<${l.url}> → <${addLinks[0].url}>` : `[${l.label}](${l.url}) → ${addLinks[0].url}`
            );
          } else {
            parts.push(l.kind === 'autolink' ? `<${l.url}>` : `[${l.label}](${l.url})`);
          }
        }
      }
    }
    if (Array.isArray(item.swappedLinks)) {
      const matchedSwaps = item.swappedLinks.filter((s) => hunkContainsLine(h, s.lineNo));
      for (const s of matchedSwaps) {
        parts.push(`${s.ctxLabel}: ${s.url} → ${s.afterUrls.join('/')}`);
      }
    }
    if (parts.length > 0) {
      return `링크 목적지(URL)가 변경·교환되거나 누락되었습니다: ${parts.join(', ')}`;
    }
  }

  if (item.code === 'TABLE_INTEGRITY_ERROR') {
    if (Array.isArray(item.deletedTables)) {
      const matchedDel = item.deletedTables.filter((d) => hunkOverlapsRange(h, d.startLine, d.endLine));
      if (matchedDel.length > 0) {
        return `원문의 표(${matchedDel.map((d) => `L${d.startLine}~L${d.endLine}`).join(', ')})가 삭제되었습니다.`;
      }
    }
    if (Array.isArray(item.mismatchItems)) {
      let matched = item.mismatchItems.filter((m) => hunkContainsLine(h, m.lineNo));
      if (matched.length === 0) {
        matched = item.mismatchItems.filter((m) => hunkContainsLine(h, m.headerLine));
      }
      if (matched.length > 0) {
        return `표의 행·열 기준 셀 값이 바뀌었습니다: ${matched.map((m) => `${m.rowKey}/${m.colHeader}(${m.before}→${m.after})`).join(', ')}`;
      }
    }
  }

  if (item.code === 'CODE_CONTEXT_SWAP' && Array.isArray(item.swapped)) {
    const matched = item.swapped.filter((s) => Array.isArray(s.lines) && s.lines.some((ln) => hunkContainsLine(h, ln)));
    if (matched.length > 0) {
      return `코드 값의 대상/역할이 뒤바뀌었습니다: ${matched.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`;
    }
  }

  if (item.code === 'NUMBER_CONTEXT_SWAP' && Array.isArray(item.swapped)) {
    const matched = item.swapped.filter((s) => Array.isArray(s.lines) && s.lines.some((ln) => hunkContainsLine(h, ln)));
    if (matched.length > 0) {
      return `숫자·날짜가 다른 대상/문맥과 뒤바뀌었습니다: ${matched.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`;
    }
  }

  if (item.code === 'BOUND_OR_POLARITY_FLIP') {
    if (Array.isArray(item.boundIssues)) {
      const matched = item.boundIssues.filter(
        (b) => Array.isArray(b.lines) && b.lines.some((ln) => hunkContainsLine(h, ln))
      );
      if (matched.length > 0) {
        return `숫자의 상한·하한 또는 경계 조건이 변경·삭제되었습니다: ${matched.map((f) => `${f.token}(${f.before}→${f.after})`).join(', ')}`;
      }
    }
    if (Array.isArray(item.antonymFlips)) {
      const matched = item.antonymFlips.filter((f) => hunkContainsLine(h, f.line));
      if (matched.length > 0) {
        return `수정 구간에서 긍정·부정 핵심 의미가 반전되었습니다: ${matched.map((f) => f.pair).join(', ')}`;
      }
    }
  }

  if (item.code === 'OBLIGATION_OR_LOGIC_DRIFT' && Array.isArray(item.logicIssues)) {
    const matched = item.logicIssues.filter((i) => hunkContainsLine(h, i.line));
    if (matched.length > 0) {
      return `수정 구간에서 의무·논리·기준 조건이 변질되었습니다: ${matched.map((i) => i.reason).join('; ')}`;
    }
  }

  if (item.code === 'MODALITY_DRIFT') {
    if (Array.isArray(item.driftedHunks)) {
      const matched = item.driftedHunks.filter((d) => hunkContainsLine(h, d.line));
      if (matched.length > 0) {
        return `수정 구간에서 조건·불확실성 의미가 변질되었습니다: ${matched.map((d) => d.reason).join('; ')}`;
      }
    } else {
      const remMod = countModalityInText(removedText).total;
      const addMod = countModalityInText(addedText).total;
      if (remMod > addMod) {
        return `이 구간에서 조건·불확실성 표현이 감소했습니다 (${remMod}회 → ${addMod}회). 단정적 왜곡 여부를 확인하세요.`;
      }
    }
  }

  if (item.code === 'LIGHT_MODE_HEADING_CHANGE' && Array.isArray(item.changedHeadings)) {
    const matched = item.changedHeadings.filter((c) => hunkContainsLine(h, c.line));
    if (matched.length > 0) {
      return `light 모드에서 제목(${matched.map((c) => `\`${c.text}\``).join(', ')})이 변경되었습니다 (전체 ${item.preserved}/${item.total} 보존). 의도된 변경인지 확인하세요.`;
    }
  }

  if (item.code === 'BOUND_CONDITION_ADDED' && Array.isArray(item.addedBounds)) {
    const matched = item.addedBounds.filter(
      (b) => Array.isArray(b.lines) && b.lines.some((ln) => hunkContainsLine(h, ln))
    );
    if (matched.length > 0) {
      return `원문에 없던 상한·하한 경계 조건이 추가되었습니다: ${matched.map((b) => `${b.token}(+${b.opLabel})`).join(', ')}. 문맥상 의도된 보완인지 확인하세요.`;
    }
  }

  if (item.code === 'UNVERIFIED_FACT_ADDED' && Array.isArray(item.addedFactItems)) {
    const matched = item.addedFactItems.filter(
      (i) => (i.line !== null && hunkContainsLine(h, i.line)) || (i.editLine !== null && h.editStart !== null && i.editLine >= h.editStart && i.editLine <= h.editEnd)
    );
    if (matched.length > 0) {
      const tokens = [...new Set(matched.flatMap((i) => i.tokens))];
      return `원문에 없던 새 수치·시간대 팩트가 추가되었습니다: ${tokens.map((t) => `\`${t}\``).join(', ')}. 출처가 확인된 사실인지 검토하세요.`;
    }
  }

  if (item.code === 'MODALITY_ADDED' && Array.isArray(item.addedHedges)) {
    const matched = item.addedHedges.filter((a) => hunkContainsLine(h, a.line));
    if (matched.length > 0) {
      const tokens = [...new Set(matched.flatMap((a) => a.tokens))];
      return `원문의 단정 표현에 불확실성·유보 표현(${tokens.map((t) => `\`${t}\``).join(', ')})이 새로 추가되었습니다. 의도된 완화인지 확인하세요.`;
    }
  }

  return item.message;
}

function collectHunkHighlightTokens(h, numOpts) {
  const removedText = h.removed.join('\n');
  const addedText = h.added.join('\n');

  const countMap = (arr) => {
    const m = new Map();
    for (const x of arr) m.set(x, (m.get(x) || 0) + 1);
    return m;
  };
  const diffMultiset = (aList, bList) => {
    const bCounts = countMap(bList);
    const out = [];
    for (const x of aList) {
      const rem = bCounts.get(x) || 0;
      if (rem > 0) bCounts.set(x, rem - 1);
      else out.push(x);
    }
    return [...new Set(out)];
  };

  const remNumRaws = extractNumericEntries(removedText, numOpts).map((e) => e.raw);
  const addNumRaws = extractNumericEntries(addedText, numOpts).map((e) => e.raw);
  const remTzs = extractTimezones(removedText).map((z) => z.tz);
  const addTzs = extractTimezones(addedText).map((z) => z.tz);
  const remConds = [...removedText.matchAll(HIGHLIGHT_CONDITION_REGEX)].map((m) => m[0]);
  const addConds = [...addedText.matchAll(HIGHLIGHT_CONDITION_REGEX)].map((m) => m[0]);

  const removedTokens = [
    ...diffMultiset(remNumRaws, addNumRaws),
    ...diffMultiset(remTzs, addTzs),
    ...diffMultiset(remConds, addConds),
  ];
  const addedTokens = [
    ...diffMultiset(addNumRaws, remNumRaws),
    ...diffMultiset(addTzs, remTzs),
    ...diffMultiset(addConds, remConds),
  ];
  return { removedTokens, addedTokens };
}

function compileHighlights(tokens) {
  const sorted = [...new Set(tokens.filter((t) => t && t.trim().length > 0))].sort((a, b) => b.length - a.length);
  if (sorted.length === 0) return null;

  const escaped = sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![\\dA-Za-z*])(?:${escaped.join('|')})(?![\\dA-Za-z*])`, 'g');
}

function highlightTokensInMarkdownLine(line, tokenRegex) {
  if (!tokenRegex || /^(`{3,}|~{3,})/.test(line.trim())) return line;
  // Protect inline code, markdown links, and existing bold spans from mutation
  const parts = line.split(/(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // protected span
      return part.replace(tokenRegex, (m) => `**${m}**`);
    })
    .join('');
}

export function formatComparisonMarkdown(originalText, editedText, report) {
  return renderComparison(originalText, editedText, report, computeDiffHunks(originalText, editedText));
}

function renderComparison(originalText, editedText, report, hunks) {
  const binaryStorage = /1,024\s*KB|1024\s*KB/i.test(originalText);
  const numOpts = { binaryStorage, entries: new Map() };
  const origFences = extractFencedCodeBlocksWithLines(originalText);
  const editFences = extractFencedCodeBlocksWithLines(editedText);
  const isLineInFences = (lineNo, fences) =>
    lineNo !== null && fences.some((f) => lineNo >= f.startLine && lineNo <= f.endLine);

  const lines = [];
  const s = report.summary;

  lines.push('## 원본 vs 수정본 비교');
  lines.push('');
  lines.push(
    `- 검증 결과: **${report.verdict || (report.passed ? 'PASS' : 'ERROR')}** (${report.mode} 모드)` +
      ` | 경고 ${s.originalWarnings} → ${s.editedWarnings}` +
      ` | 상투어 ${s.originalClicheHits} → ${s.editedClicheHits}` +
      ` | 모달리티 보존율 ${Math.round(s.modalityRetention * 100)}%` +
      ` | [확인 필요] ${s.verifyTagCount}개`
  );

  lines.push('- 규칙 검사 **' + (s.ruleVerdict ?? report.verdict) + '** · 의미 검토 **' + (s.semantic?.status ?? 'NOT_CHECKED') + '**' +
    (s.semantic?.matched !== undefined ? ' · 연결 ' + s.semantic.matched + '건 · 미검토 ' + s.semantic.uncovered + '문장' : ''));
  if (s.quality) {
    const q = s.quality;
    lines.push(`- 어절 변경률 ${(q.wordChangeRate * 100).toFixed(1)}% · 원문 문장 수정률 ${(q.sentenceTouchRate * 100).toFixed(1)}%`);
    lines.push(`- 진단 유형별 변화 — 해소 ${q.resolved.length}개 · 새로 발생 ${q.introduced.length}개 · 남은 유형 ${q.remaining.length}개`);
  }
  if (report.errors.length > 0) {
    lines.push('');
    lines.push('### 검토 필요 항목 (ERROR)');
    for (const err of report.errors) {
      lines.push(`- \`${err.code}\`: ${err.message}`);
    }
  }

  if (report.notices && report.notices.length > 0) {
    lines.push('');
    lines.push('### 참고 경고 (WARNING)');
    for (const notice of report.notices) {
      lines.push(`- \`${notice.code}\`: ${notice.message}`);
    }
  }

  lines.push('');
  if (hunks.length === 0) {
    lines.push('변경된 내용이 없습니다.');
    return lines.join('\n');
  }

  const matchesHunk = (item, h) => {
    if (Array.isArray(item.ranges) && item.ranges.length > 0) {
      if (item.ranges.some((r) => hunkOverlapsRange(h, r.start, r.end))) return true;
    }
    if (Array.isArray(item.lines) && item.lines.length > 0 && h.origStart !== null) {
      if (item.lines.some((ln) => hunkContainsLine(h, ln))) return true;
    }
    if (Array.isArray(item.editLines) && item.editLines.length > 0 && h.editStart !== null) {
      if (item.editLines.some((ln) => ln >= h.editStart && ln <= h.editEnd)) return true;
    }
    return false;
  };

  hunks.forEach((h, idx) => {
    const loc =
      h.origStart !== null
        ? h.origStart === h.origEnd
          ? `L${h.origStart}`
          : `L${h.origStart}~L${h.origEnd}`
        : `추가 L${h.editStart}`;

    const hunkErrors = report.errors.filter((e) => matchesHunk(e, h));
    const hunkNotices = (report.notices || []).filter((n) => matchesHunk(n, h));

    // If there is only 1 changed hunk and unattached errors exist, attach them to that hunk so nothing goes unmarked
    if (hunks.length === 1 && hunkErrors.length === 0 && report.errors.length > 0) {
      hunkErrors.push(...report.errors);
    }

    const isFlagged = hunkErrors.length > 0 || hunkNotices.length > 0;
    const flagTag = hunkErrors.length > 0 ? ' [검토 필요]' : hunkNotices.length > 0 ? ' [참고 경고]' : '';
    lines.push(`### 변경 ${idx + 1} (${loc})${flagTag}`);

    const needsHighlights = isFlagged && (hunkErrors.length || hunkNotices.some(n => n.code !== 'OVER_EDIT'));
    const highlights = needsHighlights ? collectHunkHighlightTokens(h, numOpts) : { removedTokens: [], addedTokens: [] };
    const removedRegex = compileHighlights(highlights.removedTokens);
    const addedRegex = compileHighlights(highlights.addedTokens);

    const removedBody = h.removed
      .map((text, offset) => ({ text, lineNo: h.origStart !== null ? h.origStart + offset : null }))
      .filter((r) => r.text.trim().length > 0);
    const addedBody = h.added
      .map((text, offset) => ({ text, lineNo: h.editStart !== null ? h.editStart + offset : null }))
      .filter((a) => a.text.trim().length > 0);

    if (removedBody.length > 0) {
      lines.push('- **원본**:');
      for (const r of removedBody) {
        const rendered =
          isFlagged && !isLineInFences(r.lineNo, origFences)
            ? highlightTokensInMarkdownLine(r.text, removedRegex)
            : r.text;
        lines.push(`  > ${rendered}`);
      }
    } else {
      lines.push('- **원본**: *(없음)*');
    }

    if (addedBody.length > 0) {
      lines.push('- **수정본**:');
      for (const a of addedBody) {
        const rendered =
          isFlagged && !isLineInFences(a.lineNo, editFences)
            ? highlightTokensInMarkdownLine(a.text, addedRegex)
            : a.text;
        lines.push(`  > ${rendered}`);
      }
    } else {
      lines.push('- **수정본**: *(삭제)*');
    }

    for (const he of hunkErrors) {
      const scopedMsg = formatHunkScopedMessage(he, h, numOpts);
      lines.push(`- **검토 사유** (\`${he.code}\`): ${scopedMsg}`);
    }
    for (const hn of hunkNotices) {
      const scopedMsg = formatHunkScopedMessage(hn, h, numOpts);
      lines.push(`- **참고 경고** (\`${hn.code}\`): ${scopedMsg}`);
    }
    lines.push('');
  });

  return lines.join('\n').trimEnd();
}

export function formatUnifiedDiff(originalText, editedText) {
  return renderDiff(computeDiffHunks(originalText, editedText));
}

function renderDiff(hunks) {
  if (hunks.length === 0) return 'No changes.';

  const out = [];
  for (const h of hunks) {
    const loc =
      h.origStart !== null
        ? `@@ -${h.origStart},${h.removed.length} +${h.editStart ?? 0},${h.added.length} @@`
        : `@@ +${h.editStart},${h.added.length} @@`;
    out.push(loc);
    for (const r of h.removed) out.push(`- ${r}`);
    for (const a of h.added) out.push(`+ ${a}`);
  }
  return out.join('\n');
}

// CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runCli((args) => {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/verify_edit.mjs <original.md> <edited.md> [--mode auto|light|balanced|deep] [--profile auto|tech-spec|business-doc|tech-blog|academic|column|general] [--protect term] [--restore (JSON only)] [--format json|markdown|diff] [--redact] [--semantic-template | --semantic-review review.json] [--require-semantic]');
    return;
  }
  const { positional, values: { profile, redact, mode, format, protect, restore,
    'semantic-template': template, 'semantic-review': reviewPath, 'require-semantic': requireSemantic } } = parseCli(args, 2);
  const orig = readDocument(positional[0]);
  const edit = readDocument(positional[1]);
  if (template) {
    console.log(JSON.stringify(createSemanticTemplate(orig, edit, { redact })));
    return;
  }
  const options = { mode, profile, protect, requireSemantic };
  if (reviewPath) {
    const raw = readDocument(reviewPath);
    try {
      options.semanticReview = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('INVALID_SEMANTIC_JSON');
    }
  }
  const hunks = restore ? null : computeDiffHunks(orig, edit);
  const result = restore ? restoreEdit(orig, edit, options) : verifyHunks(orig, edit, options, hunks);

  if (redact) {
    const { passed, verdict, summary, errors, notices } = result;
    const safe = { passed, verdict, summary, errors: redactFindings(errors), notices: redactFindings(notices) };
    if (restore) safe.recovery = result.recovery;
    if (format === 'markdown' || format === 'diff') {
      const locations = hunks.map(h =>
        `@@ -${h.origStart ?? 0},${h.removed.length} +${h.editStart ?? 0},${h.added.length} @@`);
      const findings = [...safe.errors, ...safe.notices].map(f =>
        `- ${f.code} ${f.lines.join(', ')}${f.editLines?.length ? ' → ' + f.editLines.join(', ') : ''}`);
      console.log([`# ${verdict} [REDACTED]`, '규칙 검사 ' + summary.ruleVerdict + ' · 의미 검토 ' + summary.semantic.status, ...findings, ...locations].join('\n\n'));
    } else {
      console.log(JSON.stringify(safe, null, 2));
    }
  } else if (format === 'markdown') {
    console.log(renderComparison(orig, edit, result, hunks));
  } else if (format === 'diff') {
    console.log('# ' + result.verdict + ' · 규칙 검사 ' + result.summary.ruleVerdict + ' · 의미 검토 ' + result.summary.semantic.status + '\n' + renderDiff(hunks));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
  process.exitCode = result.passed ? 0 : 2;
});
