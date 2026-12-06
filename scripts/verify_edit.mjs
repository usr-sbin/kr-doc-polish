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

function cleanLineForNumericScan(rawLine) {
  return rawLine
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`[^`]+`/g, ' ');
}

function isMeaningfulNumberToken(token) {
  return token.length >= 2 || /[^\d]/.test(token);
}

function extractNumericFactTokens(text) {
  const parsed = parseMarkdownLines(text);
  const tokens = new Set();

  for (const line of parsed) {
    if (line.kind === 'excluded') continue;
    const body = cleanLineForNumericScan(line.raw);
    const matches = body.match(NUMERIC_FACT_REGEX);
    if (!matches) continue;
    for (const m of matches) {
      if (isMeaningfulNumberToken(m)) {
        tokens.add(m);
      }
    }
  }
  return [...tokens];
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
    if (line.kind === 'excluded') continue;
    const body = cleanLineForNumericScan(line.raw);
    for (const match of body.matchAll(NUMERIC_FACT_REGEX)) {
      const num = match[0];
      if (!isMeaningfulNumberToken(num)) continue;
      const before = body.slice(0, match.index).trim();
      if (!before) continue;
      // Ignore anchor across clause separators like comma/colon/period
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

  // 2. Numeric / version / unit fact preservation (exact token set, NOT substring match!)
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

  // 2b. Number-context swap detection (e.g., "평일 30명, 주말 50명" -> "평일 50명, 주말 30명")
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

  // 3. Modality / uncertainty / condition preservation (global >= 1 AND per-rewritten-hunk!)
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

  if (!modalityFailed) {
    const hunks = computeDiffHunks(originalText, editedText);
    const driftedHunks = [];
    for (const h of hunks) {
      const removedText = h.removed.join('\n').trim();
      const addedText = h.added.join('\n').trim();
      if (!removedText || !addedText) continue; // skip pure deletions (e.g., shell intro/outro)
      const remMod = countModalityInText(removedText);
      const addMod = countModalityInText(addedText);
      if (remMod.total >= 1 && addMod.total === 0) {
        driftedHunks.push({
          line: h.origStart,
          removedCount: remMod.total,
          patterns: Object.keys(remMod.byPattern),
        });
      }
    }
    if (driftedHunks.length > 0) {
      errors.push({
        code: 'MODALITY_DRIFT',
        message: `수정된 구간(${driftedHunks.map((d) => `L${d.line}`).join(', ')})에서 조건·불확실성 표현이 모두 사라져 단정문으로 바뀌었습니다.`,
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
