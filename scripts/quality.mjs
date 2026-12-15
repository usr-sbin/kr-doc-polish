// Limits apply only to the extent of editing. Fact checks are mode independent.
export const EDIT_LIMITS = {
  light: { words: 0.15, sentences: 0.40 },
  balanced: { words: 0.35, sentences: 0.70 },
  deep: { words: 0.60, sentences: 0.95 },
};

function inventory(lines) {
  const sentences = [];
  const words = new Map();
  let count = 0;
  for (const line of lines) {
    if (!line.cleaned) continue;
    const clean = line.cleaned.replace(/\[(?:확인|근거)\s*필요[^\]]*\]/g, '');
    for (const part of clean.split(/(?<=[.!?])\s+/)) {
      const tokens = part.match(/[\p{L}\p{N}]+/gu);
      if (!tokens) continue;
      for (const word of tokens) words.set(word, (words.get(word) ?? 0) + 1);
      count += tokens.length;
      sentences.push({ text: part.trim(), key: tokens.join(' '), lineNo: line.lineNo });
    }
  }
  return { sentences, words, count };
}

function unmatched(source, target) {
  const counts = new Map();
  for (const { key } of target) counts.set(key, (counts.get(key) ?? 0) + 1);
  return source.filter(({ key }) => {
    if (!counts.get(key)) return true;
    counts.set(key, counts.get(key) - 1);
    return false;
  });
}

const ratio = (n, d) => d ? Number((n / d).toFixed(4)) : 0;
const uniqueLines = sentences => [...new Set(sentences.map(s => s.lineNo))];

function isStatement({ text }) {
  if (/^(?:물론입니다|감사합니다|지금까지|정리하자면|결론적으로|요청하신|다음은|아래는|오늘날 빠르게 변화하는)|(?:살펴보|알아보)겠습니다|도움이 되셨|언제든|추가 질문/.test(text)) return false;
  return /[가-힣]/.test(text) && /(?:니다|[한된했였있없같었인됐이온준간]다|어요|해요)[.!]?$/.test(text);
}

function novelStatements(items, opposite, words) {
  if (items.length <= opposite.length) return [];
  if (!opposite.length) return items.filter(isStatement);
  // A rephrased sentence elsewhere should not hide an unrelated insertion.
  // Avoid treating sentence splits with the same content as additions.
  const known = new Set([...words.keys()].map(w => w.slice(0, 2)));
  return items.filter(item => {
    if (!isStatement(item)) return false;
    const roots = new Set(item.key.split(' ').filter(w => w.length >= 2).map(w => w.slice(0, 2)));
    const novel = [...roots].filter(root => !known.has(root)).length;
    return novel >= 3 && novel / roots.size >= 0.75;
  });
}

export function assessQuality(origLines, editLines, before, after, mode) {
  const a = inventory(origLines);
  const identical = origLines === editLines;
  const b = identical ? a : inventory(editLines);
  const removed = identical ? [] : unmatched(a.sentences, b.sentences);
  const added = identical ? [] : unmatched(b.sentences, a.sentences);
  let common = 0;
  for (const [word, n] of a.words) common += Math.min(n, b.words.get(word) ?? 0);
  const total = Math.max(a.count, b.count);
  const wordChangeRate = ratio(total - common, total);
  const sentenceTouchRate = ratio(removed.length, a.sentences.length);
  const limit = EDIT_LIMITS[mode];
  const notices = [];
  const errors = [];
  // A single word in a short sentence can be 50% of the input.
  const measured = a.count >= 24 && a.sentences.length >= 4;
  if (measured && (wordChangeRate > limit.words || sentenceTouchRate > limit.sentences)) {
    notices.push({
      code: 'OVER_EDIT', lines: uniqueLines(removed), editLines: uniqueLines(added),
      message: mode + ' 모드의 권장 수정 범위를 넘었습니다. 원문과 비교해 불필요한 변경을 줄이세요.',
    });
  }
  // Only flag isolated, unpaired statements. Splits, merges and rephrasings
  // need human interpretation and must not cause automatic sentence deletion.
  const extra = novelStatements(added, removed, a.words);
  const dropped = novelStatements(removed, added, b.words);
  if (extra.length) notices.push({
    code: 'STATEMENT_ADDED', lines: [], editLines: uniqueLines(extra),
    message: '원문에 대응하는 문장이 없는 서술이 추가되었습니다. 근거를 확인하세요.',
  });
  if (dropped.length) notices.push({
    code: 'STATEMENT_REMOVED', lines: uniqueLines(dropped),
    message: '수정본에서 대응 문장을 찾기 어렵습니다. 삭제한 내용이 중복인지 확인하세요.',
  });

  const oldCodes = new Set(before.warnings.map(w => w.code));
  const newCodes = new Set(after.warnings.map(w => w.code));
  const resolved = [...oldCodes].filter(c => !newCodes.has(c));
  const introduced = [...newCodes].filter(c => !oldCodes.has(c));
  const remaining = [...oldCodes].filter(c => newCodes.has(c));
  const introducedStyle = after.warnings.filter(w => w.source === 'style' &&
    w.count > (before.warnings.find(prev => prev.code === w.code)?.count ?? 0));
  if (introducedStyle.length) {
    const severe = introducedStyle.some(w => w.severity === 'high');
    (severe ? errors : notices).push({
      code: 'STYLE_INTRODUCED', lines: [],
      editLines: [...new Set(introducedStyle.flatMap(w => w.lines))].sort((x, y) => x - y),
      message: '윤문 중 새 문체 문제가 생겼습니다. 해당 표현만 원문과 대조하세요.',
    });
  }
  return {
    errors, notices,
    summary: { wordChangeRate, sentenceTouchRate, measured, limit: { ...limit }, resolved, introduced, remaining },
  };
}
