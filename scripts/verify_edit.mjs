#!/usr/bin/env node
/**
 * Zero-dependency post-edit invariant verifier for kr-doc-polish.
 * Enforces:
 * 1. Exact preservation of numbers, versions, units, and code tokens.
 * 2. Preservation of uncertainty/condition/scope modality markers.
 * 3. Cap on [확인 필요] tags (<= 5).
 * 4. Anti-2nd-order AI tic detection (catches over-repeated replacement words).
 * 5. No cliché regression and heading preservation in light mode.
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

function extractFencedCodeBlocks(text) {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  return (normalized.match(/```[\s\S]*?```|~~~[\s\S]*?~~~/g) || []).map((b) => b.trim());
}

function extractInlineCodes(text) {
  const withoutFences = text.replace(/```[\s\S]*?```/g, '').replace(/~~~[\s\S]*?~~~/g, '');
  return [...new Set((withoutFences.match(/`[^`\n]+`/g) || []).map((s) => s.trim()))];
}

const NUMERIC_FACT_REGEX =
  /(?<![\dA-Za-z.,])v?\d+(?:[.,-]\d+)*(?:%|ms|s|초|분|시간|일|주|개월|년|원|만원|억원|명|건|개|회|배|KB|MB|GB|TB|차|단계)?(?![\dA-Za-z%])/g;

const KOREAN_PARTICLES_REGEX = /(?:에서는|으로는|까지는|부터는|은|는|이|가|을|를|의|에|로|으로|와|과|도|만|까지|부터)$/;

// Canonical numeric bound operators: >= (gte), <= (lte), > (gt), < (lt), before, after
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
];

const MODALITY_STOP_STEMS = new Set(['가능', '예정', '검토', '경우', '조건', '제외', '목표', '추정', '미정', '잠정', '일시', '있다', '없다', '된다', '한다']);

function isFactCheckableLine(line) {
  if (line.kind !== 'excluded') return true;
  // Include Markdown table data rows (skip table separator lines like |---|---|)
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

function extractNumericFactList(text) {
  const parsed = parseMarkdownLines(text);
  const tokens = [];

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    const matches = body.match(NUMERIC_FACT_REGEX);
    if (!matches) continue;
    for (const m of matches) {
      if (isMeaningfulNumberToken(m)) {
        tokens.push(m);
      }
    }
  }
  return tokens;
}

function extractNumericFactTokens(text) {
  return [...new Set(extractNumericFactList(text))];
}

function countTokens(list) {
  const map = new Map();
  for (const t of list) map.set(t, (map.get(t) || 0) + 1);
  return map;
}

function normalizeAnchorWord(word) {
  const cleaned = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!cleaned) return '';
  if (/^\d+$/.test(cleaned)) return '';
  const stripped =
    cleaned.length >= 3
      ? cleaned.replace(KOREAN_PARTICLES_REGEX, '')
      : cleaned.replace(/(?:은|는|이|가|을|를|의|에|로)$/, '');
  return (stripped || cleaned).toLowerCase();
}

function extractAnchoredNumbers(text) {
  const parsed = parseMarkdownLines(text);
  const anchorMap = new Map(); // normalizedAnchor -> Set(numToken)

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const num = match[0];
      if (!isMeaningfulNumberToken(num)) continue;
      const before = body.slice(0, match.index).trim();
      if (!before) continue;
      if (/[,.;:!?()[\]{}]$/.test(before)) continue;
      const parts = before.split(/\s+/);
      const anchor = normalizeAnchorWord(parts[parts.length - 1]);
      if (!anchor) continue;
      if (!anchorMap.has(anchor)) anchorMap.set(anchor, new Set());
      anchorMap.get(anchor).add(num);
    }
  }
  return anchorMap;
}

function extractNumericBounds(text) {
  const parsed = parseMarkdownLines(text);
  const boundMap = new Map(); // numToken -> Set(canonicalOp: 'gte'|'lte'|'gt'|'lt'|'before'|'after')

  const addBound = (num, op) => {
    if (!boundMap.has(num)) boundMap.set(num, new Set());
    boundMap.get(num).add(op);
  };

  for (const line of parsed) {
    if (!isFactCheckableLine(line)) continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const num = match[0];
      if (!isMeaningfulNumberToken(num)) continue;

      const before = body.slice(0, match.index).trim();
      if (before && !/[,.;:!?)\]}]$/.test(before)) {
        const prevWord = normalizeAnchorWord(before.split(/[\s(\[]+/).pop() || '');
        if (PREFIX_BOUND_OP[prevWord]) addBound(num, PREFIX_BOUND_OP[prevWord]);
      }

      const afterRaw = body.slice(match.index + num.length);
      const after = afterRaw.trim();

      // Directly attached limit particles: "30명까지", "30명까지만" (excluding time spans "부터 ... 까지" and reached-level verbs like "18%까지 급등")
      if (/^까지(?:만|는|도)?(?:\s|$|[.,!?)\]])/.test(afterRaw)) {
        const isSpan = /부터/.test(before);
        const isReachedLevel = /^까지(?:만|는|도)?\s*(?:상승|급등|오르|올랐|올라|치솟|증가|늘어|내려|하락|떨어)/.test(afterRaw);
        if (!isSpan && !isReachedLevel) {
          addBound(num, 'lte');
        }
      }

      if (after) {
        const afterTokens = after.split(/[\s)\]]+/);
        const nextWord = normalizeAnchorWord(afterTokens[0] || '');
        if (SUFFIX_BOUND_OP[nextWord]) {
          addBound(num, SUFFIX_BOUND_OP[nextWord]);
        } else if (/^(?:을|를)?\s*넘(?:을|는|으면|어|기)|^보다\s*(?:많|큰|크|높)/.test(after)) {
          addBound(num, 'gt');
        } else if (/^보다\s*(?:적|작|낮)/.test(after)) {
          addBound(num, 'lt');
        }
      }
    }
  }
  return boundMap;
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
    polarity: hasNeg ? 'neg' : hasPos ? 'pos' : total > 0 ? 'other' : 'none',
    stems: extractKoreanStems(sentence),
  };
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

  // 1b. Fenced code block preservation in light mode
  const origFences = extractFencedCodeBlocks(originalText);
  const editFences = extractFencedCodeBlocks(editedText);
  if (origFences.length > 0 && editFences.length < origFences.length) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `원문의 코드 블록이 누락되었습니다 (${origFences.length}개 → ${editFences.length}개).`,
    });
  }

  // 2. Numeric / version / unit fact preservation (includes Markdown tables!)
  const origNums = extractNumericFactTokens(originalText);
  const editNumSet = new Set(extractNumericFactTokens(editedText));
  const missingNums = origNums.filter((num) => !editNumSet.has(num));
  if (missingNums.length > 0) {
    errors.push({
      code: 'MISSING_FACT_OR_CODE',
      message: `원문의 숫자·버전·단위 팩트가 수정본에서 사라지거나 변형되었습니다: ${missingNums.join(', ')}`,
      missing: missingNums,
    });
  }

  // 2b. Per-hunk duplicate number drop check (e.g., "30명 중 30명" -> "30명 중 20명")
  const diffHunks = computeDiffHunks(originalText, editedText);
  const dupNumberDrops = [];
  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;
    const remCounts = countTokens(extractNumericFactList(removedText));
    const addCounts = countTokens(extractNumericFactList(addedText));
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
      duplicateDrops: dupNumberDrops,
    });
  }

  // 2c. Number-context swap detection (e.g., "평일 30명, 주말 50명" -> "평일 50명, 주말 30명")
  const origNumSet = new Set(origNums);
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
      message: `숫자가 다른 대상/문맥과 뒤바뀌었습니다: ${swappedBindings.map((s) => `${s.anchor}(${s.before.join('/')}→${s.after.join('/')})`).join(', ')}`,
      swapped: swappedBindings,
    });
  }

  // 2d. Canonical numeric bound comparison (allows equivalent paraphrases like 최대 30명 ↔ 30명 이하/까지만, 최소 30% ↔ 30% 이상;
  // blocks flips like 이상→초과, 최대→최소, and bound deletions like 최대 30명→30명)
  const origBounds = extractNumericBounds(originalText);
  const editBounds = extractNumericBounds(editedText);
  const boundIssues = [];
  for (const [num, origOpSet] of origBounds.entries()) {
    if (!editNumSet.has(num)) continue; // already reported by MISSING_FACT_OR_CODE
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

  // 2e. Per-hunk policy/fact antonym polarity flip ("가능하다" <-> "불가능하다", "허용" <-> "금지", etc.)
  const antonymFlips = [];
  for (const h of diffHunks) {
    const removedText = h.removed.join('\n').trim();
    const addedText = h.added.join('\n').trim();
    if (!removedText || !addedText) continue;
    for (const pair of POLICY_ANTONYM_PAIRS) {
      const remPos = (removedText.match(pair.pos) || []).length;
      const addPos = (addedText.match(pair.pos) || []).length;
      const remNeg = (removedText.match(pair.neg) || []).length;
      const addNeg = (addedText.match(pair.neg) || []).length;
      if ((remPos > addPos && addNeg > remNeg) || (remNeg > addNeg && addPos > remPos)) {
        antonymFlips.push({ line: h.origStart, pair: pair.label });
      }
    }
  }
  if (antonymFlips.length > 0) {
    errors.push({
      code: 'BOUND_OR_POLARITY_FLIP',
      message: `수정 구간에서 긍정·부정 핵심 의미가 반전되었습니다: ${antonymFlips.map((f) => `L${f.line} ${f.pair}`).join(', ')}`,
      antonymFlips,
    });
  }

  // 3. Modality / uncertainty / condition preservation (global, polarity flip, hunk, and per-sentence target!)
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

  // 3b. Positive/Negative modality polarity flip ("지연될 수 없다" <-> "지연될 수 있다")
  const origNegCount = origModality.byPattern['수\\s*없(?!었)'] || 0;
  const editNegCount = editModality.byPattern['수\\s*없(?!었)'] || 0;
  const origPosCount = origModality.byPattern['수\\s*있(?!었)'] || 0;
  const editPosCount = editModality.byPattern['수\\s*있(?!었)'] || 0;
  if (
    !modalityFailed &&
    ((origNegCount > editNegCount && editPosCount > origPosCount) ||
      (origPosCount > editPosCount && editNegCount > origNegCount))
  ) {
    modalityFailed = true;
    errors.push({
      code: 'BOUND_OR_POLARITY_FLIP',
      message: `가능/불가능 긍정·부정 극성이 반전되었습니다 (수 없다: ${origNegCount}→${editNegCount}, 수 있다: ${origPosCount}→${editPosCount}).`,
    });
  }

  // 3c. Per-hunk and per-sentence modality alignment (catches "지연될 수 있다. 실패한다." -> "지연된다. 실패할 수 있다.")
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

      // Sentence-level alignment: detect target shift ("지연될 수 있다. 실패한다." -> "지연된다. 실패할 수 있다.")
      // and sentence-level polarity flip ("지연될 수 없다" <-> "지연될 수 있다") without false positives on sentence splits.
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
            // Confirm no other added sentence sharing the same stems kept the modality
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

  // 7. Light-mode heading preservation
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

  return {
    passed: errors.length === 0,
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

  // DP table for LCS lengths
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  // Backtrack edit operations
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

  // Group contiguous non-equal operations into hunks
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

  // Drop pure blank-line-only noise hunks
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
    `- 검증 결과: **${report.passed ? 'PASS' : 'FAIL'}** (${report.mode} 모드)` +
      ` | 경고 ${s.originalWarnings} → ${s.editedWarnings}` +
      ` | 상투어 ${s.originalClicheHits} → ${s.editedClicheHits}` +
      ` | 모달리티 보존율 ${Math.round(s.modalityRetention * 100)}%` +
      ` | [확인 필요] ${s.verifyTagCount}개`
  );

  if (report.errors.length > 0) {
    lines.push('');
    lines.push('### 검증 오류');
    for (const err of report.errors) {
      lines.push(`- \`${err.code}\`: ${err.message}`);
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
    lines.push(`### 변경 ${idx + 1} (${loc})`);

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
