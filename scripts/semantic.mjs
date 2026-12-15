import { createHash } from 'node:crypto';

// The host agent extracts claims and judges entailment. This module validates
// the evidence, coverage and bindings. It never loads or runs a language model.
const labels = ['ENTAILED', 'CONTRADICTION', 'NEUTRAL', 'UNCERTAIN'];
const statuses = ['FACT', 'PLAN', 'POSSIBLE', 'ESTIMATE', 'REQUIRED', 'FORBIDDEN', 'CONDITIONAL'];
const fields = ['subject', 'action', 'object', 'location', 'time', 'condition'];
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const key = row => row.line + ':' + row.sentence;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const literal = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
const validId = id => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(id);
const eligible = row => row && row.kind !== 'blank' &&
  (row.kind !== 'excluded' || ['table', 'blockquote'].includes(row.reason)) &&
  !(row.reason === 'table' && /^\|[\s:|-]+\|$/.test(row.raw.trim()));

function segments(row) {
  return row.raw.trim().split(/(?<=[.!?。！？])\s+/u);
}

function units(lines, hunks, start, end, redact) {
  const result = [];
  for (const h of hunks) {
    if (h[start] === null) continue;
    for (let line = h[start]; line <= h[end]; line++) {
      const row = lines[line - 1];
      if (!eligible(row)) continue;
      segments(row).forEach((quote, i) => {
        result.push({ line, sentence: i + 1, ...(redact ? {} : { quote }), claims: null });
      });
    }
  }
  return result;
}

export function sourceTemplate(original, lines, redact = false) {
  return {
    version: 1, originalSha256: digest(original),
    original: units(lines, [{ start: 1, end: lines.length }], 'start', 'end', redact),
  };
}

export function reviewTemplate(original, edited, origLines, editLines, hunks, redact = false) {
  return {
    version: 1, originalSha256: digest(original), editedSha256: digest(edited),
    original: units(origLines, hunks, 'origStart', 'origEnd', redact),
    edited: units(editLines, hunks, 'editStart', 'editEnd', redact),
    comparisons: [],
  };
}

function issue(code, message, original, edited) {
  return { code, message, lines: original ? [original.line] : [], editLines: edited ? [edited.line] : [] };
}

function validateClaim(claim, quote, lines) {
  if (!record(claim) || !validId(claim.id) || !statuses.includes(claim.status) ||
      !['positive', 'negative'].includes(claim.polarity) || !literal(claim.action) ||
      !quote.includes(claim.action) || !Object.hasOwn(claim, 'subject') || !Object.hasOwn(claim, 'object')) return false;
  // A pronoun or omitted subject may refer to evidence on a different line.
  const context = claim.context ?? [];
  if (!Array.isArray(context) || context.length > 4) return false;
  for (const c of context) {
    if (!record(c) || !Number.isSafeInteger(c.line) || !eligible(lines[c.line - 1]) ||
        !literal(c.quote) || !lines[c.line - 1].raw.includes(c.quote)) return false;
  }
  return fields.every(field => {
    const value = claim[field];
    return value == null || (literal(value) && (quote.includes(value) || context.some(c => c.quote.includes(value))));
  });
}

function readSide(input, expected, lines) {
  const pending = new Map(expected.map(row => [key(row), row]));
  const seen = new Set();
  const claims = new Map();
  const extraLines = new Map();
  let nonFacts = 0;
  for (const unit of input) {
    if (!record(unit) || !Number.isSafeInteger(unit.line) || !Number.isSafeInteger(unit.sentence) ||
        unit.sentence < 1 || !eligible(lines[unit.line - 1]) || seen.has(key(unit))) return null;
    seen.add(key(unit));
    let quote = pending.get(key(unit))?.quote;
    if (quote === undefined) {
      // Additional unchanged evidence is allowed for moves, merges and references.
      if (!extraLines.has(unit.line)) extraLines.set(unit.line, segments(lines[unit.line - 1]));
      quote = extraLines.get(unit.line)[unit.sentence - 1];
    }
    if (!quote || unit.quote !== quote) return null;
    if (unit.claims === null) continue;
    if (!Array.isArray(unit.claims)) return null;
    if (!unit.claims.length) {
      if (!['HEADING', 'GREETING', 'TRANSITION', 'FORMATTING', 'QUESTION'].includes(unit.nonFact)) continue;
      if (unit.nonFact === 'HEADING' && lines[unit.line - 1].kind !== 'heading') return null;
      nonFacts++;
    } else if (unit.nonFact !== undefined) return null;
    pending.delete(key(unit));
    for (const claim of unit.claims) {
      if (!validateClaim(claim, quote, lines) || claims.has(claim.id)) return null;
      claims.set(claim.id, { claim, line: unit.line, sentence: unit.sentence, quote, single: unit.claims.length === 1 });
    }
  }
  return { claims, pending: [...pending.values()], nonFacts };
}

function counters() {
  return { ENTAILED: 0, CONTRADICTION: 0, NEUTRAL: 0, UNCERTAIN: 0 };
}

// Independently catch reassignment even if two links were mistakenly marked
// ENTAILED. A change of wording alone is not evidence of an actor swap.
function roleIndex(claims) {
  const index = new Map();
  for (const { claim } of claims.values()) {
    for (const field of ['action', 'object', 'location']) {
      if (!claim[field] || !claim.subject) continue;
      const k = field + ':' + claim[field];
      if (!index.has(k)) index.set(k, new Set());
      index.get(k).add(claim.subject);
    }
  }
  return index;
}

// When one intact sentence gains a phrase but the agent extracted the exact
// same single claim, ask for another look. This cannot decide factuality.
function unexplainedPhrase(a, b) {
  if (!a.single || !b.single || fields.some(k => a.claim[k] !== b.claim[k])) return false;
  let left = a.quote.match(/[\p{L}\p{N}]+/gu) ?? [];
  let right = b.quote.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (left.length > right.length) [left, right] = [right, left];
  const extra = right.length - left.length;
  if (extra < 2) return false;
  let first = 0;
  while (first < left.length && left[first] === right[first]) first++;
  for (let i = first; i < left.length; i++) if (left[i] !== right[i + extra]) return false;
  return true;
}

function compare(a, b, pair, roles) {
  const src = a.claim, dst = b.claim;
  if ([pair.forward, pair.reverse].includes('CONTRADICTION')) {
    return issue('SEMANTIC_CONTRADICTION', '원문과 수정본의 주장이 모순됩니다.', a, b);
  }
  if (src.status !== dst.status || src.polarity !== dst.polarity) {
    return issue('SEMANTIC_STATUS_CHANGED', '주장의 확정 여부, 의무 또는 긍정·부정이 달라졌습니다.', a, b);
  }
  for (const field of ['action', 'object', 'location']) {
    // A verb shared elsewhere can be a synonym ("맡다", "담당하다").
    if (field === 'action' && src.subject === dst.subject && src.object && src.object === dst.object) continue;
    const previous = roles.get(field + ':' + dst[field]);
    if (dst[field] && dst.subject && previous && !previous.has(dst.subject)) {
      return issue('SEMANTIC_ROLE_CHANGED', '원래 다른 주체에 연결된 행위·대상·장소가 옮겨졌습니다.', a, b);
    }
  }
  if (pair.forward === 'NEUTRAL') return issue('SEMANTIC_UNSUPPORTED', '수정된 주장을 뒷받침할 원문 근거가 부족합니다.', a, b);
  if (pair.reverse === 'NEUTRAL') return issue('SEMANTIC_LOSS', '수정본에서 원문의 의미를 전부 확인할 수 없습니다.', a, b);
  if (unexplainedPhrase(a, b)) {
    return issue('SEMANTIC_UNCERTAIN', '주장 구조에 반영되지 않은 구절이 추가되거나 빠졌습니다. 별도 주장인지 확인하세요.', a, b);
  }
  if (pair.forward === 'UNCERTAIN' || pair.reverse === 'UNCERTAIN' ||
      src.subject !== dst.subject || Boolean(src.object) !== Boolean(dst.object) ||
      ['location', 'time', 'condition'].some(k => (src[k] ?? null) !== (dst[k] ?? null))) {
    return issue('SEMANTIC_UNCERTAIN', '주체·조건·대상의 대응이 불명확합니다. 근거 문장을 직접 확인하세요.', a, b);
  }
  return null;
}

export function assessSemantic(original, edited, origLines, editLines, hunks, options) {
  const review = options.semanticReview;
  const errors = [], notices = [], checks = [];
  const summary = { status: 'NOT_CHECKED', scope: 'changed_sentences' };
  const finish = status => {
    summary.status = status;
    if (options.requireSemantic && (status === 'NOT_CHECKED' || status === 'UNCERTAIN')) {
      errors.push(issue('SEMANTIC_REQUIRED', '완료된 의미 검토가 필요합니다. 미검토 또는 판단 보류 항목을 확인하세요.'));
    }
    return { summary, errors, notices, checks };
  };
  if (review === undefined) return finish('NOT_CHECKED');
  const invalid = (code, message) => {
    errors.push(issue(code, message));
    return finish('ERROR');
  };
  if (!record(review) || review.version !== 1 ||
      ![review.original, review.edited, review.comparisons].every(Array.isArray)) {
    return invalid('SEMANTIC_INVALID', '의미 검토 데이터의 버전 또는 형식이 올바르지 않습니다.');
  }
  const template = reviewTemplate(original, edited, origLines, editLines, hunks);
  if (review.originalSha256 !== template.originalSha256 || review.editedSha256 !== template.editedSha256) {
    return invalid('SEMANTIC_STALE', '검토한 파일과 현재 파일이 다릅니다. 두 문서를 다시 검토하세요.');
  }
  const before = readSide(review.original, template.original, origLines);
  const after = readSide(review.edited, template.edited, editLines);
  if (!before || !after) return invalid('SEMANTIC_INVALID_EVIDENCE', '근거 위치·인용문·주장 필드 또는 식별자를 확인하세요.');
  const forward = counters(), reverse = counters();
  const linked = new Set(), used = new Set();
  const roles = roleIndex(before.claims);
  for (const pair of review.comparisons) {
    if (!record(pair) || !before.claims.has(pair.original) || !after.claims.has(pair.edited) ||
        linked.has(pair.original) || used.has(pair.edited) ||
        !labels.includes(pair.forward) || !labels.includes(pair.reverse)) {
      return invalid('SEMANTIC_INVALID_PAIR', '주장 연결이 중복되었거나 식별자 또는 양방향 판정이 올바르지 않습니다.');
    }
    linked.add(pair.original);
    used.add(pair.edited);
    forward[pair.forward]++;
    reverse[pair.reverse]++;
    const a = before.claims.get(pair.original), b = after.claims.get(pair.edited);
    const finding = compare(a, b, pair, roles);
    if (finding) {
      const uncertain = ['SEMANTIC_UNSUPPORTED', 'SEMANTIC_LOSS', 'SEMANTIC_UNCERTAIN'].includes(finding.code);
      (uncertain ? notices : errors).push(finding);
    }
    checks.push({ original: pair.original, edited: pair.edited, line: a.line, sentence: a.sentence,
      editLine: b.line, editSentence: b.sentence,
      forward: pair.forward, reverse: pair.reverse, finding: finding?.code ?? null });
  }
  Object.assign(summary, {
    originalClaims: before.claims.size, editedClaims: after.claims.size,
    matched: linked.size, forward, reverse, nonFacts: before.nonFacts + after.nonFacts,
    uncovered: before.pending.length + after.pending.length,
  });
  if (summary.uncovered || !(before.claims.size + after.claims.size)) {
    notices.push({ code: 'SEMANTIC_INCOMPLETE', message: '양쪽 검토 범위를 확인하세요. 빠진 문장이 있거나 검증할 주장이 없습니다.',
      lines: [...new Set(before.pending.map(u => u.line))], editLines: [...new Set(after.pending.map(u => u.line))] });
  }
  if (!summary.uncovered) {
    summary.removed = before.claims.size - linked.size;
    summary.added = after.claims.size - used.size;
    for (const [id, a] of before.claims) {
      if (linked.has(id)) continue;
      errors.push(issue('SEMANTIC_CLAIM_REMOVED', '수정본에 대응하는 주장이 없습니다.', a));
      checks.push({ original: id, line: a.line, sentence: a.sentence, finding: 'SEMANTIC_CLAIM_REMOVED' });
    }
    for (const [id, b] of after.claims) {
      if (used.has(id)) continue;
      errors.push(issue('SEMANTIC_CLAIM_ADDED', '원문에 대응하는 근거가 없는 주장이 추가됐습니다.', null, b));
      checks.push({ edited: id, editLine: b.line, editSentence: b.sentence, finding: 'SEMANTIC_CLAIM_ADDED' });
    }
  }
  return finish(errors.length ? 'ERROR' : notices.length ? 'UNCERTAIN' : 'PASS');
}
