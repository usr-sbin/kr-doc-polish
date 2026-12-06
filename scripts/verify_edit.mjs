#!/usr/bin/env node
/**
 * Zero-dependency post-edit invariant verifier for kr-doc-polish (v1.3.0).
 * Enforces:
 * 1. Exact preservation of numbers (including negative signs, %p vs %, comma/time-unit
 *    normalization, Markdown tables, compound Korean dates, and per-hunk duplicates).
 * 2. Context binding preservation for numbers & inline code tokens (catches swaps like
 *    평일 30명/주말 50명, 6월 10일/6월 20일, 기본값 false/true).
 * 3. Canonical bound operators (>=, <=, >, <, before, after) supporting Korean particles/endings
 *    (이하이며, 넘지 않는다, 까지) while blocking flips/drops.
 * 4. Modality, polarity, obligation (해야 한다 -> 할 수 있다), AND/OR logic, clause negation
 *    (시작한 -> 시작하지 않은, 있는 경우에만 -> 없는 경우에도), exclusive role (관리자만),
 *    baseline dates (탈퇴일부터 -> 가입일부터), and recurrence cycles (매월 -> 매년).
 * 5. [확인 필요] cap (<= 5), anti-2nd-order AI tic guard, and hunk-attached comparison output.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeDocument, parseMarkdownLines } from './analyze_doc.mjs';

const MODALITY_PATTERNS = [
  /수\s*있(?!었)/g,
  /수\s*없(?!었)/g,
  /가능성/g,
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
  /제외/g,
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

// Compound Korean dates first, then signed/unsigned numbers with units (%p before %!)
const NUMERIC_FACT_REGEX =
  /(?<![\dA-Za-z.,])(?:\d{4}년\s*)?\d{1,2}월\s*\d{1,2}일|(?<![\dA-Za-z.,-])(?:(?<=^|[\s([:은는이가을를])-\s*)?v?\d+(?:[.,]\d+)*(?:\s*(?:%p|퍼센트포인트|%|ms|초|분|시간|일|주|개월|년|만\s*원|억\s*원|원|명|건|개|회|배|KB|MB|GB|TB|차|단계))?(?![\dA-Za-z%])/g;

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
  lte: '≤(이하/최대/까지)',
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
    neg: /제외|포함하지\s*않|포함되지\s*않/g,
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
    label: '있는 경우↔없는 경우',
    pos: /있는\s*경우/g,
    neg: /없는\s*경우/g,
  },
  {
    label: '경우에만↔경우에도',
    pos: /경우에만/g,
    neg: /경우에도/g,
  },
];

const OBLIGATION_REGEX = /[가-힣]야\s*(?:한다|합니다|해요|함|됨)|의무가\s*있/g;
const AND_CONDITION_REGEX = /(?:이고|이며)(?=\s|$|[.,])|모두\s*충족/g;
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

function extractFencedCodeBlocks(text) {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  return (normalized.match(/```[\s\S]*?```|~~~[\s\S]*?~~~/g) || []).map((b) => b.trim());
}

function extractInlineCodes(text) {
  const withoutFences = text.replace(/```[\s\S]*?```/g, '').replace(/~~~[\s\S]*?~~~/g, '');
  return [...new Set((withoutFences.match(/`[^`\n]+`/g) || []).map((s) => s.trim()))];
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
 * Canonicalize equivalent numeric representations while preserving sign and unit precision:
 * - "1,000만 원" / "1000만원" -> "1000만원"
 * - "2퍼센트포인트" / "2%p" -> "2%p" (distinct from "2%")
 * - "1초" / "1,000ms" -> "1000ms"
 * - "- 250만원" -> "-250만원" (preserves negative sign!)
 */
export function canonicalizeNumericToken(rawToken) {
  let t = rawToken.trim().replace(/,/g, '');
  // Preserve Korean date neatly
  if (/^\d/.test(t) && /월\s*\d{1,2}일$/.test(t)) {
    return t.replace(/\s+/g, ' ');
  }
  t = t.replace(/^-\s+/, '-');
  t = t.replace(/\s*퍼센트포인트$/, '%p');
  t = t.replace(/\s*만\s*원$/, '만원');
  t = t.replace(/\s*억\s*원$/, '억원');
  t = t.replace(/\s+(?=%p|%|ms|초|분|시간|일|주|개월|년|원|명|건|개|회|배|KB|MB|GB|TB|차|단계$)/, '');

  // Exact time unit equivalence: N초 <-> N*1000ms
  const secMatch = t.match(/^(-?\d+(?:\.\d+)?)초$/);
  if (secMatch) {
    const msVal = Number(secMatch[1]) * 1000;
    if (Number.isFinite(msVal)) return `${msVal}ms`;
  }
  return t;
}

function extractNumericEntries(text) {
  const parsed = parseMarkdownLines(text);
  const entries = []; // { raw, canonical, lineNo }

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const raw = match[0].trim();
      if (!isMeaningfulNumberToken(raw)) continue;
      entries.push({ raw, canonical: canonicalizeNumericToken(raw), lineNo: line.lineNo });
    }
  }
  return entries;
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

function extractAnchoredNumbers(text) {
  const parsed = parseMarkdownLines(text);
  const anchorMap = new Map(); // normalizedAnchor -> Set(canonicalNum)

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const raw = match[0].trim();
      if (!isMeaningfulNumberToken(raw)) continue;
      const canonical = canonicalizeNumericToken(raw);
      const before = body.slice(0, match.index).trim();
      if (!before || /[,.;:!?)\]}]$/.test(before)) continue;
      const parts = before.split(/[\s(\[]+/);
      const anchor = normalizeAnchorWord(parts[parts.length - 1]);
      if (!anchor) continue;
      if (!anchorMap.has(anchor)) anchorMap.set(anchor, new Set());
      anchorMap.get(anchor).add(canonical);
    }
  }
  return anchorMap;
}

function extractAnchoredInlineCodes(text) {
  const parsed = parseMarkdownLines(text);
  const anchorMap = new Map(); // normalizedAnchor -> Set(codeToken)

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
      if (!anchorMap.has(anchor)) anchorMap.set(anchor, new Set());
      anchorMap.get(anchor).add(code);
    }
  }
  return anchorMap;
}

function extractNumericBounds(text) {
  const parsed = parseMarkdownLines(text);
  const boundMap = new Map(); // canonicalNum -> Set(canonicalOp)

  const addBound = (canonical, op) => {
    if (!boundMap.has(canonical)) boundMap.set(canonical, new Set());
    boundMap.get(canonical).add(op);
  };

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const raw = match[0].trim();
      if (!isMeaningfulNumberToken(raw)) continue;
      const canonical = canonicalizeNumericToken(raw);

      const before = body.slice(0, match.index).trim();
      if (before && !/[,.;:!?)\]}]$/.test(before)) {
        const prevWord = normalizeAnchorWord(before.split(/[\s(\[]+/).pop() || '');
        if (PREFIX_BOUND_OP[prevWord]) addBound(canonical, PREFIX_BOUND_OP[prevWord]);
      }

      const afterRaw = body.slice(match.index + match[0].length);
      const after = afterRaw.trim();

      // Attached limit particles: "30명까지", "30명까지만"
      if (/^까지(?:만|는|도)?(?:\s|$|[.,!?)\]])/.test(afterRaw)) {
        const isSpan = /부터/.test(before);
        const isReachedLevel =
          /^까지(?:만|는|도)?\s*(?:상승|급등|오르|올랐|올라|치솟|증가|늘어|내려|하락|떨어)/.test(afterRaw);
        if (!isSpan && !isReachedLevel) {
          addBound(canonical, 'lte');
        }
      }

      if (after) {
        // Check negated upper bound first: "30만 원을 넘지 않는다", "초과하지 않는다" => lte (<=)
        if (/^(?:을|를)?\s*(?:넘지|넘기지|초과하지)\s*않/.test(after)) {
          addBound(canonical, 'lte');
        } else {
          // Prefix match bound word with Korean copula/particles/endings (e.g., 이하이며, 미만이며, 이상이고, 이상이거나)
          const suffixMatch = after.match(
            /^(이상|이하|이내|초과|미만|이전|이후)(?:이며|이고|이거나|이나|이면|인데|이라|이다|입니다|인|일|만|은|는|이|가|을|를|의|에|로|으로)?(?=\s|$|[.,!?)\]])/
          );
          if (suffixMatch) {
            addBound(canonical, SUFFIX_BOUND_OP[suffixMatch[1]]);
          } else if (/^(?:을|를)?\s*넘(?:을|는|으면|어|기)|^보다\s*(?:많|큰|크|높)/.test(after)) {
            addBound(canonical, 'gt');
          } else if (/^보다\s*(?:적|작|낮)/.test(after)) {
            addBound(canonical, 'lt');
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

function extractModalityCounts(text) {
  const parsed = parseMarkdownLines(text);
  const activeText = parsed
    .filter((l) => l.kind === 'prose' || l.kind === 'bullet')
    .map((l) => l.cleaned)
    .join('\n');
  return countModalityInText(activeText);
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
  return {
    total,
    hasNeg,
    hasPos,
    stems: extractKoreanStems(sentence),
  };
}

function extractBaselineDateStems(text) {
  const stems = new Set();
  // "탈퇴일부터", "가입일부터", "결제일부터"
  for (const m of text.matchAll(/([가-힣]{2,6})(?:일|시점)부터/g)) {
    stems.add(m[1].slice(0, 2));
  }
  // "탈퇴한 날부터", "결제한 날부터"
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
  // Matches any Korean conjugation of "~하지 않-" (않은, 않는, 않으며, 않고, 않는다, 않습니다, 않음)
  for (const m of text.matchAll(/([가-힣]{2,6})하지\s*않[가-힣]*/g)) {
    const stem = m[1];
    if (!/^(?:초과|가능|허용|포함|지원|적용)$/.test(stem)) {
      stems.add(stem);
    }
  }
  return stems;
}

function countWordOccurrences(text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (text.match(new RegExp(escaped, 'g')) || []).length;
}

export function verifyEdit(originalText, editedText, options = {}) {
  const mode = options.mode || 'light';
  const profile = options.profile || 'auto';

  const origAnalysis = analyzeDocument(originalText, { profile });
  const editAnalysis = analyzeDocument(editedText, { profile });

  const errors = [];
  const notices = [];
  const diffHunks = computeDiffHunks(originalText, editedText);

  // 1. Inline code preservation
  const origCodes = extractInlineCodes(originalText);
  const missingCodes = origCodes.filter((code) => !editedText.includes(code));
  if (missingCodes.length > 0) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `인라인 코드 토큰이 누락되었습니다: ${missingCodes.join(', ')}`,
      missing: missingCodes,
    });
  }

  // 1b. Inline code context swap ("기본값은 `false`다 ... `true`" -> "기본값은 `true`다 ... `false`")
  const origCodeSet = new Set(origCodes);
  const origCodeAnchors = extractAnchoredInlineCodes(originalText);
  const editCodeAnchors = extractAnchoredInlineCodes(editedText);
  const swappedCodes = [];
  for (const [anchor, origSet] of origCodeAnchors.entries()) {
    const editSet = editCodeAnchors.get(anchor);
    if (!editSet) continue;
    const hasOverlap = [...origSet].some((c) => editSet.has(c));
    const movedFromElsewhere = [...editSet].some((c) => origCodeSet.has(c));
    if (!hasOverlap && movedFromElsewhere) {
      swappedCodes.push({ anchor, before: [...origSet], after: [...editSet] });
    }
  }
  if (swappedCodes.length > 0) {
    errors.push({
      code: 'CODE_CONTEXT_SWAP',
      message: `코드 값의 대상/역할이 뒤바뀌었습니다: ${swappedCodes.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`,
      swapped: swappedCodes,
    });
  }

  // 1c. Fenced code block preservation
  const origFences = extractFencedCodeBlocks(originalText);
  const editFences = extractFencedCodeBlocks(editedText);
  if (origFences.length > 0 && editFences.length < origFences.length) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `원문의 코드 블록이 누락되었습니다 (${origFences.length}개 → ${editFences.length}개).`,
    });
  }

  // 2. Numeric / date / sign / %p / unit fact preservation (canonicalized, includes Markdown tables!)
  const origNumEntries = extractNumericEntries(originalText);
  const editNumEntries = extractNumericEntries(editedText);
  const editNumSet = new Set(editNumEntries.map((e) => e.canonical));
  const origUniqueMap = new Map();
  for (const e of origNumEntries) {
    if (!origUniqueMap.has(e.canonical)) origUniqueMap.set(e.canonical, e.raw);
  }
  const missingNums = [];
  for (const [canonical, raw] of origUniqueMap.entries()) {
    if (!editNumSet.has(canonical)) missingNums.push(raw);
  }
  if (missingNums.length > 0) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `원문의 숫자·부호·단위·날짜 팩트가 수정본에서 사라지거나 변형되었습니다: ${missingNums.join(', ')}`,
      missing: missingNums,
    });
  }

  // 2b. Per-hunk duplicate number drop check ("30명 중 30명" -> "30명 중 20명")
  const dupNumberDrops = [];
  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;
    const remCounts = countCanonicalTokens(extractNumericEntries(removedText));
    const addCounts = countCanonicalTokens(extractNumericEntries(addedText));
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

  // 2c. Number/date context swap detection ("평일 30명, 주말 50명", "시범 운영 6월 10일, 정식 출시 6월 20일")
  const origNumSet = new Set(origUniqueMap.keys());
  const origAnchors = extractAnchoredNumbers(originalText);
  const editAnchors = extractAnchoredNumbers(editedText);
  const swappedBindings = [];
  for (const [anchor, origSet] of origAnchors.entries()) {
    const editSet = editAnchors.get(anchor);
    if (!editSet) continue;
    const hasOverlap = [...origSet].some((n) => editSet.has(n));
    const movedFromElsewhere = [...editSet].some((n) => origNumSet.has(n));
    if (!hasOverlap && movedFromElsewhere) {
      swappedBindings.push({
        anchor,
        before: [...origSet],
        after: [...editSet],
      });
    }
  }
  if (swappedBindings.length > 0) {
    errors.push({
      code: 'NUMBER_CONTEXT_SWAP',
      message: `숫자·날짜가 다른 대상/문맥과 뒤바뀌었습니다: ${swappedBindings.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`,
      swapped: swappedBindings,
    });
  }

  // 2d. Canonical numeric bound comparison (gte, lte, gt, lt, before, after)
  const origBounds = extractNumericBounds(originalText);
  const editBounds = extractNumericBounds(editedText);
  const boundIssues = [];
  for (const [num, origOpSet] of origBounds.entries()) {
    if (!editNumSet.has(num)) continue;
    const editOpSet = editBounds.get(num) || new Set();
    for (const origOp of origOpSet) {
      if (editOpSet.has(origOp)) continue;
      const newOps = [...editOpSet].filter((op) => !origOpSet.has(op));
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
      boundIssues,
    });
  }

  // 2e. Per-hunk semantic policy checks: antonyms, verb negation flip, obligation, AND/OR, baseline date, recurrence, exclusive role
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
    // Require the stem to appear in affirmative verb form (e.g., 시작한/시작하는/시작한다) to avoid noun-to-verb false positives.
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

    // AND <-> OR condition flip ("이상이고" <-> "이상이거나")
    const remAnd = (removedText.match(AND_CONDITION_REGEX) || []).length;
    const addAnd = (addedText.match(AND_CONDITION_REGEX) || []).length;
    const remOr = (removedText.match(OR_CONDITION_REGEX) || []).length;
    const addOr = (addedText.match(OR_CONDITION_REGEX) || []).length;
    if ((remAnd > addAnd && addOr > remOr) || (remOr > addOr && addAnd > remAnd)) {
      logicIssues.push({ line: h.origStart, reason: '논리 조건(AND↔OR)이 변경됨' });
    }

    // Baseline date stem flip ("탈퇴일부터" -> "가입일부터", allowing "탈퇴일부터" -> "탈퇴한 날부터")
    const remBases = extractBaselineDateStems(removedText);
    const addBases = extractBaselineDateStems(addedText);
    if (remBases.size > 0 && addBases.size > 0) {
      for (const b of remBases) {
        if (!addBases.has(b)) {
          logicIssues.push({
            line: h.origStart,
            reason: `기산일 기준이 변경됨 (${b} → ${[...addBases].join('/')})`,
          });
        }
      }
    }

    // Recurrence cycle flip ("매월 1회" -> "매년 1회")
    const remRec = extractRecurrenceKeys(removedText);
    const addRec = extractRecurrenceKeys(addedText);
    if (remRec.size > 0 && addRec.size > 0) {
      for (const r of remRec) {
        if (!addRec.has(r)) {
          logicIssues.push({
            line: h.origStart,
            reason: `반복 주기가 변경됨 (${r} → ${[...addRec].join('/')})`,
          });
        }
      }
    }

    // Exclusive role restriction dropped ("관리자만" -> "관리자와 제휴사 담당자가")
    const remRoles = extractExclusiveRoleNouns(removedText);
    const addRoles = extractExclusiveRoleNouns(addedText);
    for (const role of remRoles) {
      if (!addRoles.has(role) && addedText.includes(role)) {
        logicIssues.push({
          line: h.origStart,
          reason: `배타적 권한·대상 제한("${role}만")이 완화 또는 삭제됨`,
        });
      }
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
  const origModality = extractModalityCounts(originalText);
  const editModality = extractModalityCounts(editedText);
  let modalityFailed = false;
  if (origModality.total >= 1) {
    const retention = editModality.total / origModality.total;
    if (retention < 0.75) {
      modalityFailed = true;
      errors.push({
        code: 'MODALITY_DRIFT',
        message: `조건·불확실성·면책 표현이 삭제되었습니다 (원문 ${origModality.total}회 → 수정본 ${editModality.total}회). 단정적 왜곡 여부를 확인하세요.`,
        originalCounts: origModality.byPattern,
        editedCounts: editModality.byPattern,
      });
    }
  }

  // 3b. Per-hunk and per-sentence modality target-shift check
  if (!modalityFailed) {
    const driftedHunks = [];
    for (const h of diffHunks) {
      const removedText = h.removed.join('\n').trim();
      const addedText = h.added.join('\n').trim();
      if (!removedText || !addedText) continue;

      const remMod = countModalityInText(removedText);
      const addMod = countModalityInText(addedText);
      if (remMod.total >= 1 && addMod.total === 0) {
        driftedHunks.push({
          line: h.origStart,
          reason: '수정 구간 내 조건·불확실성 표현 전부 소실',
        });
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
            driftedHunks.push({
              line: h.origStart,
              reason: `긍정·부정 반전 ("${rs.text}" → "${bestMatch.text}")`,
            });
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

  // 5. Anti-2nd-Order AI Tic check (replacement word spike)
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

  // 7. Light-mode heading preservation (WARNING tier)
  if (mode === 'light') {
    const origHeadings = parseMarkdownLines(originalText)
      .filter((l) => l.kind === 'heading')
      .map((l) => l.text);
    const editHeadings = parseMarkdownLines(editedText)
      .filter((l) => l.kind === 'heading')
      .map((l) => l.text);

    if (origHeadings.length >= 2) {
      const preserved = origHeadings.filter((h) => editHeadings.includes(h)).length;
      if (preserved / origHeadings.length < 0.75) {
        notices.push({
          code: 'LIGHT_MODE_HEADING_CHANGE',
          message: `light 모드에서 헤딩 변경 폭이 큽니다 (${preserved}/${origHeadings.length} 보존). 의도된 변경인지 확인하세요.`,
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

  hunks.forEach((h, idx) => {
    const loc =
      h.origStart !== null
        ? h.origStart === h.origEnd
          ? `L${h.origStart}`
          : `L${h.origStart}~L${h.origEnd}`
        : `추가 L${h.editStart}`;

    const hunkErrors = report.errors.filter(
      (e) => Array.isArray(e.lines) && h.origStart !== null && e.lines.some((ln) => ln >= h.origStart && ln <= h.origEnd)
    );
    const flagTag = hunkErrors.length > 0 ? ' [검토 필요]' : '';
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
