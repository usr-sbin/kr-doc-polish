import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { analyzeDocument } from './analyze_doc.mjs';
import { computeDiffHunks, verifyEdit, formatComparisonMarkdown } from './verify_edit.mjs';

const cases = [
  ['short', 40, 10],
  ['sparse', 500, 50],
  ['long', 2000, 100],
  ['unchanged', 2000, 0],
  ['many edits', 500, 2],
  ['rewrite', 500, 1],
  ['numbers', 400, 1],
  ['links', 200, 1],
  ['conditions', 400, 1],
  ['mixed', 500, 10],
];

function measure(fn) {
  const result = fn();
  const samples = [];
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  return [result, Number(samples.sort((a, b) => a - b)[3].toFixed(3))];
}

console.log(process.version, process.platform, 'median ms (7 runs after warmup)');
for (const [name, count, step] of cases) {
  const lines = Array.from({ length: count }, (_, i) => {
    if (name === 'links') return `[항목 ${i}](https://example.org/docs/${i}) 요청 기록을 저장합니다.`;
    if (name === 'conditions') return `조건 ${i}에 따라 요청 기록을 보관할 수 있습니다.`;
    if (name === 'mixed') return [
      '요청 기록을 확인합니다.', '', `## 작업 ${i}`, '| 항목 | 기간 |', '| --- | --- |',
      `| 기록 | ${i}일 |`, '', '```js', 'const enabled = true;', '```',
    ][i % 10];
    return `항목 ${i + 1}번의 처리 시간은 ${i + 10}초입니다. 요청 기록을 저장합니다.`;
  });
  const before = lines.join('\n');
  const after = lines.map((line, i) => !step || i % step ? line :
    name === 'numbers' ? line.replace(`${i + 10}초`, `${i + 1010}초`) :
      line.replace('요청 기록을', '처리 기록을')).join('\n');
  const [analysis, analyze] = measure(() => analyzeDocument(before));
  const [hunks, diff] = measure(() => computeDiffHunks(before, after));
  const [report, verify] = measure(() => verifyEdit(before, after));
  const [markdown, render] = measure(() => formatComparisonMarkdown(before, after, report));
  const digest = createHash('sha256').update(JSON.stringify([analysis, hunks, report, markdown])).digest('hex').slice(0, 16);
  console.log(JSON.stringify({ name, count, analyze, diff, verify, render, digest }));
}
