#!/usr/bin/env node
/**
 * Zero-dependency post-edit invariant verifier for kr-doc-polish (v1.4.0).
 * Enforces:
 * 1. Exact preservation of numbers (negative signs, %p vs %, comma/time/storage/clock
 *    normalization, 영업일 vs 일, timezones, Markdown tables, compound dates, duplicates).
 * 2. Fenced code block content, Markdown link URLs, and Table (row, col) cell tuple integrity.
 * 3. Context binding preservation for numbers, dates, per-entity quotas (파일당/계정당), and inline code.
 * 4. Canonical bound operators (>=, <=, >, <, before, after) supporting Korean particles/endings
 *    (이상이면서, 이하이며, 안에, 넘지 않는다, 까지).
 * 5. Modality, polarity, obligation vs exemption vs prohibition, AND/OR logic, process sequence,
 *    coordinated-pair scope (분모와 분자 모두), baseline dates, recurrence cycles, exclusive roles.
 * 6. Multiset heading preservation (WARNING), [확인 필요] cap (<= 5), anti-2nd-order AI tic guard,
 *    and 100% hunk-attached ERROR/WARNING callouts in comparison reports.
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

// Compound Korean dates, clock times (09:00 / 오전 9시), then signed/unsigned numbers with units (영업일 before 일, %p before %)
const NUMERIC_FACT_REGEX =
  /(?<![\dA-Za-z.,])(?:\d{4}년\s*)?\d{1,2}월\s*\d{1,2}일|(?<![\dA-Za-z.,])(?:오전|오후)\s*\d{1,2}시(?:\s*\d{1,2}분)?|(?<![\dA-Za-z.,])\d{1,2}:\d{2}(?![:\d])|(?<![\dA-Za-z.,-])(?:(?<=^|[\s([:은는이가을를])-\s*)?v?\d+(?:[.,]\d+)*(?:\s*(?:%p|퍼센트포인트|%|ms|영업일|초|분|시간|일|주|개월|년|만\s*원|억\s*원|원|명|건|개|회|배|KB|MB|GB|TB|차|단계))?(?![\dA-Za-z%])/g;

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
  { label: '있는 경우↔없는 경우', pos: /있는\s*경우/g, neg: /없는\s*경우/g },
  { label: '경우에만↔경우에도', pos: /경우에만/g, neg: /경우에도/g },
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
  const links = []; // { label, url, lineNo }
  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const withoutInlineCode = line.raw.replace(/`[^`]+`/g, ' ');
    for (const m of withoutInlineCode.matchAll(/(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      links.push({ label: m[1].trim(), url: m[2].trim(), lineNo: line.lineNo });
    }
  }
  return links;
}

function extractMarkdownTables(text) {
  const parsed = parseMarkdownLines(text);
  const tables = [];
  let curRows = [];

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
  return rawLine
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/\|/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`[^`]+`/g, ' ');
}

function isMeaningfulNumberToken(token) {
  return token.length >= 2 || /[^\d]/.test(token);
}

/**
 * Canonicalize equivalent numeric/time/storage representations while preserving sign & unit precision:
 * - "1,000만 원" / "1000만원" -> "1000만원"
 * - "2퍼센트포인트" / "2%p" -> "2%p" (distinct from "2%")
 * - "1초" / "1,000ms" -> "1000ms"
 * - "2,000KB" / "2MB" -> "2000KB" (1024-base if doc mentions 1024)
 * - "09:00" / "오전 9시" -> "clock:09:00"
 * - "5영업일" stays distinct from "5일"
 * - "-250만원" preserves minus sign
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

  t = t.replace(/^-\s+/, '-');
  t = t.replace(/\s*퍼센트포인트$/, '%p');
  t = t.replace(/\s*만\s*원$/, '만원');
  t = t.replace(/\s*억\s*원$/, '억원');
  t = t.replace(/\s+(?=%p|%|ms|영업일|초|분|시간|일|주|개월|년|원|명|건|개|회|배|KB|MB|GB|TB|차|단계$)/, '');

  // Time unit: N초 <-> N*1000ms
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
  const boundMap = new Map(); // canonicalNum -> { ops: Set, lines: Set }

  const addBound = (canonical, op, lineNo) => {
    if (!boundMap.has(canonical)) boundMap.set(canonical, { ops: new Set(), lines: new Set() });
    boundMap.get(canonical).ops.add(op);
    boundMap.get(canonical).lines.add(lineNo);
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
        if (PREFIX_BOUND_OP[prevWord]) addBound(canonical, PREFIX_BOUND_OP[prevWord], line.lineNo);
      }

      const afterRaw = body.slice(match.index + match[0].length);
      const after = afterRaw.trim();

      if (/^까지(?:만|는|도)?(?:\s|$|[.,!?)\]])/.test(afterRaw)) {
        const isSpan = /부터/.test(before);
        const isReachedLevel =
          /^까지(?:만|는|도)?\s*(?:상승|급등|오르|올랐|올라|치솟|증가|늘어|내려|하락|떨어)/.test(afterRaw);
        if (!isSpan && !isReachedLevel) {
          addBound(canonical, 'lte', line.lineNo);
        }
      }

      if (after) {
        if (/^(?:을|를)?\s*(?:넘지|넘기지|초과하지)\s*않/.test(after)) {
          addBound(canonical, 'lte', line.lineNo);
        } else if (/^안(?:에|에서|으로)(?=\s|$|[.,!?)\]])/.test(after)) {
          addBound(canonical, 'lte', line.lineNo);
        } else {
          const suffixMatch = after.match(
            /^(이상|이하|이내|초과|미만|이전|이후)(?:이면서|이며|이고|이거나|이나|이면|인데|이라|이다|입니다|인|일|만|은|는|이|가|을|를|의|에|로|으로)?(?=\s|$|[.,!?)\]])/
          );
          if (suffixMatch) {
            addBound(canonical, SUFFIX_BOUND_OP[suffixMatch[1]], line.lineNo);
          } else if (/^(?:을|를)?\s*넘(?:을|는|으면|어|기)|^보다\s*(?:많|큰|크|높)/.test(after)) {
            addBound(canonical, 'gt', line.lineNo);
          } else if (/^보다\s*(?:적|작|낮)/.test(after)) {
            addBound(canonical, 'lt', line.lineNo);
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
  for (const m of text.matchAll(/([가-힣]{2,6})만(?=\s|$|[.,!?])/g)) {
    const noun = m[1];
    if (!EXCLUSIVE_MAN_IGNORE.has(noun) && !/(?:까지|경우에|이하|이상|초과|미만)$/.test(noun)) {
      roles.add(noun);
    }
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
    const missing = [...missingCodeMap.keys()];
    const lines = [...new Set([...missingCodeMap.values()].flatMap((s) => [...s]))];
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `인라인 코드 토큰이 누락되었습니다: ${missing.join(', ')}`,
      lines,
      missing,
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
      swappedCodes.push({ anchor, before: [...origInfo.values], after: [...editInfo.values] });
      for (const ln of origInfo.lines) swappedCodeLines.add(ln);
    }
  }
  if (swappedCodes.length > 0) {
    errors.push({
      code: 'CODE_CONTEXT_SWAP',
      message: `코드 값의 대상/역할이 뒤바뀌었습니다: ${swappedCodes.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`,
      lines: [...swappedCodeLines],
      swapped: swappedCodes,
    });
  }

  // 1c. Fenced code block content preservation (catches '{"cache":false}' -> '{"cache":true}')
  const origFences = extractFencedCodeBlocksWithLines(originalText);
  const editFences = extractFencedCodeBlocksWithLines(editedText);
  if (origFences.length > 0) {
    const editFenceCounts = new Map();
    for (const f of editFences) {
      editFenceCounts.set(f.content, (editFenceCounts.get(f.content) || 0) + 1);
    }
    const alteredFenceLines = [];
    for (const f of origFences) {
      const rem = editFenceCounts.get(f.content) || 0;
      if (rem > 0) {
        editFenceCounts.set(f.content, rem - 1);
      } else {
        alteredFenceLines.push(f.startLine);
      }
    }
    if (alteredFenceLines.length > 0) {
      errors.push({
        code: 'CODE_BLOCK_MODIFIED',
        message: `원문의 코드 블록 내용이 변경되거나 누락되었습니다 (L${alteredFenceLines.join(', L')}).`,
        lines: alteredFenceLines,
      });
    }
  }

  // 1d. Markdown link destination preservation ([신청서](.../apply) -> [신청서](.../cancel))
  const origLinks = extractMarkdownLinks(originalText);
  const editLinks = extractMarkdownLinks(editedText);
  if (origLinks.length > 0) {
    const editUrlCounts = new Map();
    for (const l of editLinks) {
      editUrlCounts.set(l.url, (editUrlCounts.get(l.url) || 0) + 1);
    }
    const brokenLinks = [];
    for (const l of origLinks) {
      const rem = editUrlCounts.get(l.url) || 0;
      if (rem > 0) {
        editUrlCounts.set(l.url, rem - 1);
      } else {
        brokenLinks.push(l);
      }
    }
    if (brokenLinks.length > 0) {
      errors.push({
        code: 'LINK_TARGET_CHANGED',
        message: `링크 목적지(URL)가 변경되거나 누락되었습니다: ${brokenLinks.map((l) => `[${l.label}](${l.url})`).join(', ')}`,
        lines: [...new Set(brokenLinks.map((l) => l.lineNo))],
        brokenLinks,
      });
    }
  }

  // 1e. Markdown table (rowKey, colHeader) -> cellValue integrity check (catches column header swaps!)
  const origTables = extractMarkdownTables(originalText);
  const editTables = extractMarkdownTables(editedText);
  if (origTables.length > 0 && editTables.length > 0) {
    const editTupleLookup = new Map();
    for (const t of editTables) {
      for (const [k, v] of t.tuples.entries()) {
        if (!editTupleLookup.has(k)) editTupleLookup.set(k, new Set());
        editTupleLookup.get(k).add(v.value);
      }
    }
    const tableMismatches = [];
    const mismatchLines = new Set();
    for (const t of origTables) {
      for (const [k, info] of t.tuples.entries()) {
        const editVals = editTupleLookup.get(k);
        if (!editVals) continue;
        if (!editVals.has(info.value)) {
          tableMismatches.push(`${info.rowKey}/${info.colHeader}(${info.value}→${[...editVals].join('/')})`);
          mismatchLines.add(t.startLine);
          mismatchLines.add(info.lineNo);
        }
      }
    }
    if (tableMismatches.length > 0) {
      errors.push({
        code: 'TABLE_INTEGRITY_ERROR',
        message: `표의 행·열 기준 셀 값이 바뀌었습니다: ${tableMismatches.join(', ')}`,
        lines: [...mismatchLines],
        mismatches: tableMismatches,
      });
    }
  }

  // 2. Numeric / date / sign / %p / 영업일 / clock / storage / timezone preservation
  const origNumEntries = extractNumericEntries(originalText, numOpts);
  const editNumEntries = extractNumericEntries(editedText, numOpts);
  const editNumSet = new Set(editNumEntries.map((e) => e.canonical));
  const origUniqueMap = new Map(); // canonical -> { raw, lines: Set }
  for (const e of origNumEntries) {
    if (!origUniqueMap.has(e.canonical)) origUniqueMap.set(e.canonical, { raw: e.raw, lines: new Set() });
    origUniqueMap.get(e.canonical).lines.add(e.lineNo);
  }
  const missingNums = [];
  const missingNumLines = new Set();
  for (const [canonical, info] of origUniqueMap.entries()) {
    if (!editNumSet.has(canonical)) {
      missingNums.push(info.raw);
      for (const ln of info.lines) missingNumLines.add(ln);
    }
  }

  // Timezone preservation (KST -> UTC)
  const origTzs = extractTimezones(originalText);
  const editTzSet = new Set(extractTimezones(editedText).map((z) => z.tz));
  for (const z of origTzs) {
    if (!editTzSet.has(z.tz)) {
      if (!missingNums.includes(z.tz)) missingNums.push(z.tz);
      missingNumLines.add(z.lineNo);
    }
  }

  if (missingNums.length > 0) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `원문의 숫자·부호·단위·시간대 팩트가 수정본에서 사라지거나 변형되었습니다: ${missingNums.join(', ')}`,
      lines: [...missingNumLines],
      missing: missingNums,
    });
  }

  // 2b. Per-hunk duplicate number drop check ("30명 중 30명" -> "30명 중 20명")
  const dupNumberDrops = [];
  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;
    const remCounts = countCanonicalTokens(extractNumericEntries(removedText, numOpts));
    const addCounts = countCanonicalTokens(extractNumericEntries(addedText, numOpts));
    for (const [num, remCount] of remCounts.entries()) {
      const addCount = addCounts.get(num) || 0;
      if (remCount >= 2 && addCount < remCount) {
        dupNumberDrops.push({ line: h.origStart, token: num, before: remCount, after: addCount });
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
      swappedBindings.push({ anchor, before: [...origInfo.values], after: [...editInfo.values] });
      for (const ln of origInfo.lines) swappedNumLines.add(ln);
    }
  }
  if (swappedBindings.length > 0) {
    errors.push({
      code: 'NUMBER_CONTEXT_SWAP',
      message: `숫자·날짜가 다른 대상/문맥과 뒤바뀌었습니다: ${swappedBindings.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`,
      lines: [...swappedNumLines],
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
      for (const ln of origInfo.lines) boundLines.add(ln);
      if (newOps.length > 0) {
        boundIssues.push({
          token: num,
          before: BOUND_OP_LABELS[origOp] || origOp,
          after: BOUND_OP_LABELS[newOps[0]] || newOps[0],
          kind: 'changed',
        });
      } else {
        boundIssues.push({
          token: num,
          before: BOUND_OP_LABELS[origOp] || origOp,
          after: '(삭제)',
          kind: 'dropped',
        });
      }
    }
  }
  if (boundIssues.length > 0) {
    errors.push({
      code: 'BOUND_OR_POLARITY_FLIP',
      message: `숫자의 상한·하한 또는 경계 조건이 변경·삭제되었습니다: ${boundIssues.map((f) => `${f.token}(${f.before}→${f.after})`).join(', ')}`,
      lines: [...boundLines],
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
      const changedLines = diffHunks.filter((h) => h.origStart !== null).map((h) => h.origStart);
      const targetLines = origModality.lines.filter((ln) =>
        diffHunks.some((h) => h.origStart !== null && ln >= h.origStart && ln <= h.origEnd)
      );
      errors.push({
        code: 'MODALITY_DRIFT',
        message: `조건·불확실성·면책 표현이 삭제되었습니다 (원문 ${origModality.total}회 → 수정본 ${editModality.total}회). 단정적 왜곡 여부를 확인하세요.`,
        lines: targetLines.length > 0 ? targetLines : changedLines,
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

  // 7. Light-mode heading preservation using MULTISET counts (fixes duplicate heading over-counting!)
  if (mode === 'light') {
    const origHeadingItems = parseMarkdownLines(originalText).filter((l) => l.kind === 'heading');
    const editHeadingItems = parseMarkdownLines(editedText).filter((l) => l.kind === 'heading');

    if (origHeadingItems.length >= 2) {
      const editCounts = new Map();
      for (const h of editHeadingItems) {
        editCounts.set(h.text, (editCounts.get(h.text) || 0) + 1);
      }
      let preserved = 0;
      const changedHeadingLines = [];
      for (const h of origHeadingItems) {
        const rem = editCounts.get(h.text) || 0;
        if (rem > 0) {
          preserved++;
          editCounts.set(h.text, rem - 1);
        } else {
          changedHeadingLines.push(h.lineNo);
        }
      }
      if (preserved / origHeadingItems.length < 0.75) {
        notices.push({
          code: 'LIGHT_MODE_HEADING_CHANGE',
          message: `light 모드에서 헤딩 변경 폭이 큽니다 (${preserved}/${origHeadingItems.length} 보존). 의도된 변경인지 확인하세요.`,
          lines: changedHeadingLines,
        });
      }
    }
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
  for (const op of ops) {
    if (op.type === 'equal') {
      if (cur) {
        hunks.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur) {
      cur = { origStart: null, origEnd: null, editStart: null, editEnd: null, removed: [], added: [] };
    }
    if (op.type === 'del') {
      if (cur.origStart === null) cur.origStart = op.origLine;
      cur.origEnd = op.origLine;
      cur.removed.push(op.text);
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

export function formatComparisonMarkdown(originalText, editedText, report) {
  const hunks = computeDiffHunks(originalText, editedText);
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
    if (Array.isArray(item.lines) && item.lines.length > 0 && h.origStart !== null) {
      return item.lines.some((ln) => ln >= h.origStart && ln <= h.origEnd);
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

    const flagTag = hunkErrors.length > 0 ? ' [검토 필요]' : hunkNotices.length > 0 ? ' [참고 경고]' : '';
    lines.push(`### 변경 ${idx + 1} (${loc})${flagTag}`);

    const removedBody = h.removed.filter((l) => l.trim().length > 0);
    const addedBody = h.added.filter((l) => l.trim().length > 0);

    if (removedBody.length > 0) {
      lines.push('- **원본**:');
      for (const r of removedBody) lines.push(`  > ${r}`);
    } else {
      lines.push('- **원본**: *(없음)*');
    }

    if (addedBody.length > 0) {
      lines.push('- **수정본**:');
      for (const a of addedBody) lines.push(`  > ${a}`);
    } else {
      lines.push('- **수정본**: *(삭제)*');
    }

    for (const he of hunkErrors) {
      lines.push(`- **검토 사유** (\`${he.code}\`): ${he.message}`);
    }
    for (const hn of hunkNotices) {
      lines.push(`- **참고 경고** (\`${hn.code}\`): ${hn.message}`);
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
