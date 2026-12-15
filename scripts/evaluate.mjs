// Fixed, local regression set. Labels describe editing needs, not authorship.
import { analyzeDocument } from './analyze_doc.mjs';
import { verifyEdit } from './verify_edit.mjs';
import { readDocument } from './cli.mjs';

const read = name => readDocument(new URL('../tests/fixtures/' + name + '.md', import.meta.url));
const groups = [
  ['needs_polish', [
    '01_ai_draft_proposal', '02_ai_draft_blog', '06_mixed_register_doc',
    '09_real_gpt_proposal', '10_real_gemini_proposal', '11_real_gpt_blog', '12_real_gemini_blog',
  ]],
  ['pass', [
    '03_human_clean_report', '04_human_tech_spec', '05_short_pr_memo',
    '08_edited_good_proposal', '13_real_gpt_api_spec', '14_real_gemini_api_spec',
  ]],
];
for (const [expected, names] of groups) {
  const missed = names.filter(name => analyzeDocument(read(name)).status !== expected);
  console.log(expected, names.length - missed.length, '/', names.length);
  if (missed.length) {
    console.error('Unexpected diagnostics', missed);
    process.exitCode = 1;
  }
}
const original = read('01_ai_draft_proposal');
for (const [name, valid] of [['07_edited_bad_drift', false], ['08_edited_good_proposal', true]]) {
  const { passed, verdict, summary, errors, notices } = verifyEdit(original, read(name), { mode: 'auto' });
  console.log(name, verdict, JSON.stringify({
    errors: errors.map(e => e.code), notices: notices.map(n => n.code), quality: summary.quality,
  }));
  if (passed !== valid) process.exitCode = 1;
}
