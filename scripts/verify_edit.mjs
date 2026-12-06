#!/usr/bin/env node
/**
 * Zero-dependency post-edit invariant verifier for kr-doc-polish (v1.6.0).
 * Enforces:
 * 1. Exact preservation of numbers (ASCII/Unicode − signs, + sign, %p vs %, compound time units
 *    1시간 30분 <-> 90분, comma/storage/clock normalization, 영업일 vs 일, timezones, duplicates).
 * 2. Fenced code block full line-range integrity, Markdown links (inline, reference-style, autolinks)
 *    with 3-pass hunk-exact attribution, and Table deletion / cross-table section-bound integrity.
 * 3. Per-hunk occurrence-aware numeric & bound verification (separating duplicate numbers across hunks).
 * 4. Canonical bound operators (>=, <=, >, <, before, after) supporting Korean particles/endings.
 * 5. Modality, per-sentence hedging changes, conditional/status polarity, party responsibility flips,
 *    baseline date offsets (당일/다음 날/전날), obligation vs exemption vs prohibition, AND/OR logic,
 *    process sequence, coordinated-pair scope, recurrence cycles, and exclusive role synonyms.
 * 6. Context-review WARNING notices, per-hunk scoped review reasons, and inline token highlighting.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeDocument, parseMarkdownLines } from './analyze_doc.mjs';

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

// Compound Korean dates, clock times (09:00 / 오전 9시), compound durations (1시간 30분 / 1분 30초),
// then signed/unsigned numbers (including Unicode minus −/–/－ and +/＋) with units (영업일 before 일, %p before %)
const NUMERIC_FACT_REGEX =
  /(?<![\dA-Za-z.,])(?:\d{4}년\s*)?\d{1,2}월\s*\d{1,2}일|(?<![\dA-Za-z.,])(?:오전|오후)\s*\d{1,2}시(?:\s*\d{1,2}분)?|(?<![\dA-Za-z.,])\d{1,2}:\d{2}(?![:\d])|(?<![\dA-Za-z.,-])\d+(?:\.\d+)?\s*시간\s*\d+(?:\.\d+)?\s*분(?:\s*\d+(?:\.\d+)?\s*초)?(?![\dA-Za-z%])|(?<![\dA-Za-z.,-])\d+(?:\.\d+)?\s*분\s*\d+(?:\.\d+)?\s*초(?![\dA-Za-z%])|(?<![\dA-Za-z.,\-+−–－＋])(?:(?<=^|[\s([:은는이가을를])[+\-−–－＋]\s*)?v?\d+(?:[.,]\d+)*(?:\s*(?:%p|퍼센트포인트|%|ms|영업일|초|분|시간|일|주|개월|년|만\s*원|억\s*원|원|명|건|개|회|배|KB|MB|GB|TB|차|단계))?(?![\dA-Za-z%])/g;

const TIMEZONE_REGEX = /\b(?:KST|UTC|GMT|EST|PST|JST|CET)\b/g;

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
    label: '포함↔제외',
    pos: /포함(?!하지\s*않|되지\s*않)/g,
    neg: /제외|뺀|빼고|빼면|공제한|포함하지\s*않|포함되지\s*않/g,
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
  let startLine = 0;
  let buf = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();
    const m = trimmed.match(/^(`{3,}|~{3,})/);
    if (m) {
      if (!inFence) {
        inFence = true;
        fenceChar = m[1][0];
        startLine = i + 1;
        buf = [trimmed];
      } else if (m[1][0] === fenceChar) {
        buf.push(trimmed);
        blocks.push({ startLine, endLine: i + 1, content: buf.join('\n') });
        inFence = false;
        fenceChar = '';
        buf = [];
      } else {
        buf.push(line);
      }
    } else if (inFence) {
      buf.push(line);
    }
  }
  return blocks;
}

function extractInlineCodesWithLines(text) {
  const parsed = parseMarkdownLines(text);
  const items = []; // { code, lineNo }
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    for (const m of line.raw.matchAll(/`[^`\n]+`/g)) {
      items.push({ code: m[0].trim(), lineNo: line.lineNo });
    }
  }
  return items;
}

function extractMarkdownLinks(text) {
  const parsed = parseMarkdownLines(text);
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

  const links = []; // { label, url, lineNo, refLineNo?, kind }
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    if (/^\s*\[[^\]]+\]:\s*<?[^\s>]+>?/.test(line.raw)) continue;
    const withoutInlineCode = line.raw.replace(/`[^`]+`/g, ' ');

    // Inline links: [label](url)
    for (const m of withoutInlineCode.matchAll(/(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      links.push({ label: m[1].trim(), url: m[2].trim(), lineNo: line.lineNo, kind: 'inline' });
    }

    // Autolinks: <https://...> or <mailto:...>
    for (const m of withoutInlineCode.matchAll(/<((?:https?|mailto):[^\s>]+)>/gi)) {
      const url = m[1].trim();
      links.push({ label: url, url, lineNo: line.lineNo, kind: 'autolink' });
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
          kind: 'ref-usage',
        });
      }
    }
  }

  // Only include unused reference definitions when no active links use references
  // (avoids pooling unused definitions with active reference usages during ref-swap checks)
  if (links.length === 0) {
    for (const [refId, def] of refDefs.entries()) {
      if (!usedRefIds.has(refId)) {
        links.push({
          label: def.id,
          url: def.url,
          lineNo: def.lineNo,
          kind: 'ref-def',
        });
      }
    }
  }

  return links;
}

function extractMarkdownTables(text) {
  const parsed = parseMarkdownLines(text);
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
    .replace(/<(?:https?|mailto):[^\s>]+>/gi, ' ')
    .replace(/`[^`]+`/g, ' ');
}

function isMeaningfulNumberToken(token) {
  return token.length >= 2 || /[^\d]/.test(token);
}

/**
 * Canonicalize equivalent numeric/time/storage representations while preserving sign & unit precision:
 * - "1,000만 원" / "1000만원" -> "1000만원"
 * - "2퍼센트포인트" / "2%p" -> "2%p" (distinct from "2%")
 * - "1시간 30분" / "90분" / "1.5시간" -> "5400000ms"
 * - "1초" / "1,000ms" -> "1000ms"
 * - "2,000KB" / "2MB" -> "2000KB" (1024-base if doc mentions 1024)
 * - "09:00" / "오전 9시" -> "clock:09:00"
 * - "5영업일" stays distinct from "5일"
 * - "-250만원" / "−250만원" preserves minus sign; "+3.5%" normalizes to "3.5%" (distinct from "-3.5%")
 */
export function canonicalizeNumericToken(rawToken, options = {}) {
  let t = rawToken.trim().replace(/,/g, '');

  // Korean date
  if (/^\d/.test(t) && /월\s*\d{1,2}일$/.test(t)) {
    return t.replace(/\s+/g, ' ');
  }

  // Clock time: 09:00 or 오전 9시 / 오후 2시 30분
  const hhmm = t.match(/^(\d{1,2}):(\d{2})$/);
  if (hhmm) {
    const hh = String(Number(hhmm[1])).padStart(2, '0');
    return `clock:${hh}:${hhmm[2]}`;
  }
  const krClock = t.match(/^(오전|오후)\s*(\d{1,2})시(?:\s*(\d{1,2})분)?$/);
  if (krClock) {
    let h = Number(krClock[2]);
    const min = String(krClock[3] ? Number(krClock[3]) : 0).padStart(2, '0');
    if (krClock[1] === '오후' && h < 12) h += 12;
    if (krClock[1] === '오전' && h === 12) h = 0;
    return `clock:${String(h).padStart(2, '0')}:${min}`;
  }

  // Compound duration: H시간 M분 (S초) or M분 S초 -> ms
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

function extractNumericEntries(text, options = {}) {
  const parsed = parseMarkdownLines(text);
  const entries = [];
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const raw = match[0].trim();
      if (!isMeaningfulNumberToken(raw)) continue;
      entries.push({ raw, canonical: canonicalizeNumericToken(raw, options), lineNo: line.lineNo });
    }
  }
  return entries;
}

function extractTimezones(text) {
  const parsed = parseMarkdownLines(text);
  const zones = [];
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    for (const m of line.raw.matchAll(TIMEZONE_REGEX)) {
      zones.push({ tz: m[0], lineNo: line.lineNo });
    }
  }
  return zones;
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

function extractAnchoredNumbers(text, options = {}) {
  const parsed = parseMarkdownLines(text);
  const anchorMap = new Map(); // normalizedAnchor -> { values: Set, lines: Set }

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const raw = match[0].trim();
      if (!isMeaningfulNumberToken(raw)) continue;
      const canonical = canonicalizeNumericToken(raw, options);
      const before = body.slice(0, match.index).trim();
      if (!before || /[,.;:!?)\]}]$/.test(before)) continue;
      const parts = before.split(/[\s(\[]+/);
      const anchor = normalizeAnchorWord(parts[parts.length - 1]);
      if (!anchor) continue;
      if (!anchorMap.has(anchor)) anchorMap.set(anchor, { values: new Set(), lines: new Set() });
      anchorMap.get(anchor).values.add(canonical);
      anchorMap.get(anchor).lines.add(line.lineNo);
    }
  }
  return anchorMap;
}

function extractAnchoredInlineCodes(text) {
  const parsed = parseMarkdownLines(text);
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

function extractNumericBounds(text, options = {}) {
  const parsed = parseMarkdownLines(text);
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

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const raw = match[0].trim();
      if (!isMeaningfulNumberToken(raw)) continue;
      const canonical = canonicalizeNumericToken(raw, options);

      const before = body.slice(0, match.index).trim();
      if (before && !/[,.;:!?)\]}]$/.test(before)) {
        const prevWord = normalizeAnchorWord(before.split(/[\s(\[]+/).pop() || '');
        if (PREFIX_BOUND_OP[prevWord]) addBound(canonical, raw, PREFIX_BOUND_OP[prevWord], line.lineNo);
      }

      const afterRaw = body.slice(match.index + match[0].length);
      const after = afterRaw.trim();

      if (/^까지(?:만|는|도)?(?:\s|$|[.,!?)\]])/.test(afterRaw)) {
        const isSpan = /부터/.test(before);
        const isReachedLevel =
          /^까지(?:만|는|도)?\s*(?:상승|급등|오르|올랐|올라|치솟|증가|늘어|내려|하락|떨어)/.test(afterRaw);
        if (!isSpan && !isReachedLevel) {
          addBound(canonical, raw, 'lte', line.lineNo);
        }
      }

      if (after) {
        if (/^(?:을|를)?\s*(?:넘지|넘기지|초과하지)\s*않/.test(after)) {
          addBound(canonical, raw, 'lte', line.lineNo);
        } else if (/^안(?:에|에서|으로)(?=\s|$|[.,!?)\]])/.test(after)) {
          addBound(canonical, raw, 'lte', line.lineNo);
        } else {
          const suffixMatch = after.match(
            /^(이상|이하|이내|초과|미만|이전|이후)(?:이면서|이며|이고|이거나|이나|이면|인데|이라|이다|입니다|인|일|만|은|는|이|가|을|를|의|에|로|으로)?(?=\s|$|[.,!?)\]])/
          );
          if (suffixMatch) {
            addBound(canonical, raw, SUFFIX_BOUND_OP[suffixMatch[1]], line.lineNo);
          } else if (
            /^(?:을|를)?\s*(?:넘(?:을|는|으면|어|기|겼|긴|길)|초과(?:하|한|할|하는|하면|했|해|함|된|될|되))|^보다\s*(?:많|큰|크|높)/.test(
              after
            )
          ) {
            addBound(canonical, raw, 'gt', line.lineNo);
          } else if (/^(?:에|을|를)?\s*미달(?:하|한|할|하는|하면)|^보다\s*(?:적|작|낮)/.test(after)) {
            addBound(canonical, raw, 'lt', line.lineNo);
          }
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

function extractModalityCountsWithLines(text) {
  const parsed = parseMarkdownLines(text);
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
  if (/^(?:오전|오후)\s*\d|^\d{1,2}:\d{2}$/.test(t)) return 'clock';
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
  const mode = options.mode || 'light';
  const profile = options.profile || 'auto';
  const binaryStorage = /1,024\s*KB|1024\s*KB/i.test(originalText);
  const numOpts = { binaryStorage };

  const origAnalysis = analyzeDocument(originalText, { profile });
  const editAnalysis = analyzeDocument(editedText, { profile });

  const errors = [];
  const notices = [];
  const diffHunks = computeDiffHunks(originalText, editedText);

  // 1. Inline code preservation
  const origCodeItems = extractInlineCodesWithLines(originalText);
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
  const origCodeAnchors = extractAnchoredInlineCodes(originalText);
  const editCodeAnchors = extractAnchoredInlineCodes(editedText);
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

  // 1c. Fenced code block content preservation with 2-pass LCS-aware matching & full line ranges
  const origFences = extractFencedCodeBlocksWithLines(originalText);
  const editFences = extractFencedCodeBlocksWithLines(editedText);
  if (origFences.length > 0) {
    const editFenceCounts = new Map();
    for (const f of editFences) {
      editFenceCounts.set(f.content, (editFenceCounts.get(f.content) || 0) + 1);
    }
    const resolvedFenceIdx = new Set();
    // Pass 1: untouched fences consume exact matches first
    origFences.forEach((f, idx) => {
      const overlapsDiff = diffHunks.some((h) => hunkOverlapsRange(h, f.startLine, f.endLine));
      if (!overlapsDiff) {
        const rem = editFenceCounts.get(f.content) || 0;
        if (rem > 0) {
          editFenceCounts.set(f.content, rem - 1);
          resolvedFenceIdx.add(idx);
        }
      }
    });
    // Pass 2: fences overlapping diff hunks check remaining counts
    const alteredFences = [];
    origFences.forEach((f, idx) => {
      if (resolvedFenceIdx.has(idx)) return;
      const rem = editFenceCounts.get(f.content) || 0;
      if (rem > 0) {
        editFenceCounts.set(f.content, rem - 1);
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

  // 1d. Markdown link destination preservation (inline, reference-style, autolinks) with 3-pass hunk-exact matching
  const origLinks = extractMarkdownLinks(originalText);
  const editLinks = extractMarkdownLinks(editedText);
  if (origLinks.length > 0) {
    const editUrlCounts = new Map();
    for (const l of editLinks) {
      editUrlCounts.set(l.url, (editUrlCounts.get(l.url) || 0) + 1);
    }
    const linkMeta = origLinks.map((l) => {
      const usageHunk = diffHunks.find((h) => hunkContainsLine(h, l.lineNo)) || null;
      const refHunk = l.refLineNo ? diffHunks.find((h) => hunkContainsLine(h, l.refLineNo)) || null : null;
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
    linkMeta.forEach((m, idx) => {
      if (resolvedLinkIdx.has(idx) || !m.activeHunk) return;
      const addedChunk = m.activeHunk.added.join('\n');
      const addedUrls = new Set(extractMarkdownLinks(addedChunk).map((a) => a.url));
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
    if (brokenLinks.length > 0) {
      errors.push({
        code: 'LINK_TARGET_CHANGED',
        message: `링크 목적지(URL)가 변경되거나 누락되었습니다: ${brokenLinks.map((l) => (l.kind === 'autolink' ? `<${l.url}>` : `[${l.label}](${l.url})`)).join(', ')}`,
        lines: [...new Set(brokenLinks.map((l) => l.lineNo))].sort((a, b) => a - b),
        brokenLinks,
      });
    }
  }

  // 1e. Markdown table deletion & section/table-bound (rowKey, colHeader) -> cellValue integrity check
  const origTables = extractMarkdownTables(originalText);
  const editTables = extractMarkdownTables(editedText);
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
    const deletedTables = [];
    const tableMismatches = [];
    const mismatchItems = [];
    const mismatchLines = new Set();

    origTables.forEach((t, ti) => {
      let targetIdx = -1;
      // 1. Prefer matching same section heading
      if (t.heading) {
        targetIdx = editTables.findIndex(
          (et, ei) => !usedEditIdx.has(ei) && et.heading === t.heading && et.schemaKey === t.schemaKey
        );
        if (targetIdx === -1) {
          targetIdx = editTables.findIndex((et, ei) => !usedEditIdx.has(ei) && et.heading === t.heading);
        }
      }
      // 2. If same number of tables, match positionally
      if (targetIdx === -1 && origTables.length === editTables.length && !usedEditIdx.has(ti)) {
        targetIdx = ti;
      }
      // 3. Otherwise pick best overlapping (rowKey, colHeader) table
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

      if (targetIdx === -1) {
        deletedTables.push({ startLine: t.startLine, endLine: t.endLine, heading: t.heading });
        for (let ln = t.startLine; ln <= t.endLine; ln++) mismatchLines.add(ln);
        return;
      }

      usedEditIdx.add(targetIdx);
      const targetEdit = editTables[targetIdx];
      for (const [k, info] of t.tuples.entries()) {
        const editInfo = targetEdit.tuples.get(k);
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
    });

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
  const origNumEntries = extractNumericEntries(originalText, numOpts);
  const editNumEntries = extractNumericEntries(editedText, numOpts);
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
  const origTzs = extractTimezones(originalText);
  const editTzEntries = extractTimezones(editedText);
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

  // 2e. Per-hunk semantic policy checks
  const antonymFlips = [];
  const logicIssues = [];

  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;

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
  const origModality = extractModalityCountsWithLines(originalText);
  const editModality = extractModalityCountsWithLines(editedText);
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
        for (const rs of remSents) {
          let bestMatch = null;
          let bestRatio = 0;
          for (const as of addSents) {
            let overlap = 0;
            for (const st of rs.stems) {
              if (as.stems.has(st)) overlap++;
            }
            const denom = Math.max(1, Math.min(rs.stems.size, as.stems.size));
            const ratio = overlap / denom;
            if (overlap >= 1 && ratio > bestRatio) {
              bestRatio = ratio;
              bestMatch = as;
            }
          }
          if (!bestMatch || bestRatio < 0.4) continue;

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
  const editActiveText = parseMarkdownLines(editedText)
    .filter((l) => l.kind === 'prose' || l.kind === 'bullet')
    .map((l) => l.cleaned)
    .join('\n');
  const origActiveText = parseMarkdownLines(originalText)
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
  if (editAnalysis.warnings.length > origAnalysis.warnings.length) {
    errors.push({
      code: 'CLICHE_REGRESSION',
      message: `수정 후 진단 경고가 오히려 증가했습니다 (${origAnalysis.warnings.length}개 → ${editAnalysis.warnings.length}개).`,
      newWarnings: editAnalysis.warnings.map((w) => w.code),
    });
  }

  // 7. Light-mode heading preservation using 2-pass LCS-aware multiset matching
  // Pass 1 consumes headings untouched by diffHunks so duplicate headings blame the exact changed line!
  if (mode === 'light') {
    const origHeadingItems = parseMarkdownLines(originalText).filter((l) => l.kind === 'heading');
    const editHeadingItems = parseMarkdownLines(editedText).filter((l) => l.kind === 'heading');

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

  // 8b. Per-hunk newly added numeric/timezone fact (catches new "14일" even if another paragraph already had "14일")
  const addedFactItems = [];
  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!addedText) continue;
    // Skip hunks that already have missing/mutated original numbers/timezones (already ERROR)
    const hunkHasMissingFact = missingItems.some((m) => m.lines.some((ln) => hunkContainsLine(h, ln)));
    if (hunkHasMissingFact) continue;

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
        for (const rs of remSents) {
          if (rs.total > 0) continue;
          let bestMatch = null;
          let bestRatio = 0;
          for (const as of addSents) {
            let overlap = 0;
            for (const st of rs.stems) if (as.stems.has(st)) overlap++;
            const denom = Math.max(1, Math.min(rs.stems.size, as.stems.size));
            const ratio = overlap / denom;
            if (overlap >= 1 && ratio > bestRatio) {
              bestRatio = ratio;
              bestMatch = as;
            }
          }
          if (bestMatch && bestRatio >= 0.4 && bestMatch.hedges.length > 0) {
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

  const verdict = errors.length > 0 ? 'ERROR' : notices.length > 0 ? 'WARNING' : 'PASS';

  return {
    passed: errors.length === 0,
    verdict,
    mode,
    summary: {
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
  const a = originalText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const b = editedText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const m = a.length;
  const n = b.length;

  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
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
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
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
    // 1. Numeric / timezone facts scoped to this hunk
    if (Array.isArray(item.missingItems)) {
      const matched = item.missingItems.filter((m) => m.lines.some((ln) => hunkContainsLine(h, ln)));
      if (matched.length > 0) {
        const remNums = extractNumericEntries(removedText, numOpts);
        const addNums = extractNumericEntries(addedText, numOpts);
        const remNumSet = new Set(remNums.map((e) => e.canonical));
        const newAddNums = [];
        const seenAdd = new Set();
        for (const e of addNums) {
          if (!remNumSet.has(e.canonical) && !seenAdd.has(e.canonical)) {
            seenAdd.add(e.canonical);
            newAddNums.push({ raw: e.raw, canonical: e.canonical, kind: 'number', unit: extractNumericUnit(e.raw) });
          }
        }
        const remTzSet = new Set(extractTimezones(removedText).map((z) => z.tz));
        for (const z of extractTimezones(addedText)) {
          if (!remTzSet.has(z.tz) && !seenAdd.has(z.tz)) {
            seenAdd.add(z.tz);
            newAddNums.push({ raw: z.tz, canonical: z.tz, kind: 'timezone', unit: 'timezone' });
          }
        }

        const usedAddIdx = new Set();
        const parts = matched.map((m) => {
          const mUnit = m.kind === 'timezone' ? 'timezone' : extractNumericUnit(m.raw);
          let pairIdx = newAddNums.findIndex(
            (a, idx) => !usedAddIdx.has(idx) && a.kind === m.kind && (mUnit ? a.unit === mUnit : true)
          );
          if (pairIdx === -1 && matched.length === 1) {
            pairIdx = newAddNums.findIndex((a, idx) => !usedAddIdx.has(idx) && a.kind === m.kind);
          }
          if (pairIdx !== -1) {
            usedAddIdx.add(pairIdx);
            return `\`${m.raw}\` → \`${newAddNums[pairIdx].raw}\``;
          }
          return `\`${m.raw}\`(누락)`;
        });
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

  if (item.code === 'LINK_TARGET_CHANGED' && Array.isArray(item.brokenLinks)) {
    const matched = item.brokenLinks.filter((l) => hunkContainsLine(h, l.lineNo));
    if (matched.length > 0) {
      const addLinks = extractMarkdownLinks(addedText);
      const parts = matched.map((l) => {
        const sameLabel = addLinks.find((a) => a.label === l.label && a.url !== l.url);
        if (sameLabel) {
          return l.kind === 'autolink' ? `<${l.url}> → <${sameLabel.url}>` : `[${l.label}](${l.url}) → ${sameLabel.url}`;
        }
        if (matched.length === 1 && addLinks.length === 1 && addLinks[0].url !== l.url) {
          return l.kind === 'autolink'
            ? `<${l.url}> → <${addLinks[0].url}>`
            : `[${l.label}](${l.url}) → ${addLinks[0].url}`;
        }
        return l.kind === 'autolink' ? `<${l.url}>` : `[${l.label}](${l.url})`;
      });
      return `링크 목적지(URL)가 변경되거나 누락되었습니다: ${parts.join(', ')}`;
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

function highlightTokensInMarkdownLine(line, tokens) {
  if (!tokens || tokens.length === 0) return line;
  const trimmed = line.trim();
  if (/^(`{3,}|~{3,})/.test(trimmed)) return line;

  const sorted = [...new Set(tokens.filter((t) => t && t.trim().length > 0))].sort((a, b) => b.length - a.length);
  if (sorted.length === 0) return line;

  const escaped = sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const tokenRegex = new RegExp(`(?<![\\dA-Za-z*])(?:${escaped.join('|')})(?![\\dA-Za-z*])`, 'g');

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
  const hunks = computeDiffHunks(originalText, editedText);
  const binaryStorage = /1,024\s*KB|1024\s*KB/i.test(originalText);
  const numOpts = { binaryStorage };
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

    const highlights = isFlagged ? collectHunkHighlightTokens(h, numOpts) : { removedTokens: [], addedTokens: [] };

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
            ? highlightTokensInMarkdownLine(r.text, highlights.removedTokens)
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
            ? highlightTokensInMarkdownLine(a.text, highlights.addedTokens)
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
  const hunks = computeDiffHunks(originalText, editedText);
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
if (isMain) {
  const args = process.argv.slice(2);
  const valueFlags = new Set(['--mode', '--profile', '--format']);
  const positional = args.filter((a, idx) => !a.startsWith('--') && !valueFlags.has(args[idx - 1]));
  if (positional.length < 2 || args.includes('--help') || args.includes('-h')) {
    console.error(
      'Usage: node scripts/verify_edit.mjs <original.md> <edited.md> [--mode light|balanced|deep] [--format json|markdown|diff]'
    );
    process.exit(positional.length >= 2 ? 0 : 1);
  }
  const modeIdx = args.indexOf('--mode');
  const mode = modeIdx !== -1 ? args[modeIdx + 1] : 'light';
  const profileIdx = args.indexOf('--profile');
  const profile = profileIdx !== -1 ? args[profileIdx + 1] : 'auto';
  const formatIdx = args.indexOf('--format');
  const format = formatIdx !== -1 ? args[formatIdx + 1] : 'json';

  const orig = fs.readFileSync(positional[0], 'utf8');
  const edit = fs.readFileSync(positional[1], 'utf8');
  const result = verifyEdit(orig, edit, { mode, profile });

  if (format === 'markdown') {
    console.log(formatComparisonMarkdown(orig, edit, result));
  } else if (format === 'diff') {
    console.log(formatUnifiedDiff(orig, edit));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
  process.exit(result.passed ? 0 : 2);
}
