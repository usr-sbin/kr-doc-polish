import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDiffHunks, verifyEdit } from '../scripts/verify_edit.mjs';

// Independent, deliberately small full-matrix reference. Deletions win ties.
function referenceEdits(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i][j + 1], dp[i + 1][j]);
    }
  }
  const edits = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (j === b.length || (i < a.length && dp[i + 1][j] >= dp[i][j + 1])) {
      edits.push(['-', i + 1, a[i++]]);
    } else {
      edits.push(['+', j + 1, b[j++]]);
    }
  }
  return edits;
}

test('bounded diff keeps exact line choices for repeated lines, shifts and ties', () => {
  const inputs = Array.from({ length: 62 }, (_, i) => (i + 2).toString(2).slice(1).split(''));
  for (const a of inputs) {
    for (const b of inputs) {
      const edits = computeDiffHunks(a.join('\n'), b.join('\n')).flatMap(h => [
        ...h.removed.map((s, i) => ['-', h.origStart + i, s]),
        ...h.added.map((s, i) => ['+', h.editStart + i, s]),
      ]);
      assert.deepEqual(edits, referenceEdits(a, b));
    }
  }
});

test('sparse long-document edits retain distant line numbers', () => {
  const a = Array.from({ length: 2500 }, (_, i) => '문장 ' + i);
  const b = a.slice();
  b[1] = '앞 문장';
  b[2498] = '뒤 문장';
  assert.deepEqual(computeDiffHunks(a.join('\n'), b.join('\n')).map(h => h.origStart), [2, 2499]);
});

test('many links in one hunk retain precise errors without cross-request state', () => {
  const lines = Array.from({ length: 200 }, (_, i) => `[문서 ${i}](/docs/${i}) 참고`);
  const before = lines.join('\n');
  const after = before.replaceAll('참고', '참조');
  const changed = after.replace('/docs/180)', '/docs/new)');
  const report = verifyEdit(before, changed);
  assert.deepEqual(report.errors.find(e => e.code === 'LINK_TARGET_CHANGED').lines, [181]);
  assert.equal(verifyEdit(before, after).passed, true);
});
