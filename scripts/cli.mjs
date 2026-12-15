import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

export const MAX_BYTES = 1024 * 1024;
export const MAX_CELLS = 8_000_000;

export function parseCli(args, fileCount) {
  const choices = { profile: ['auto', 'tech-spec', 'business-doc', 'tech-blog', 'academic', 'column', 'general'] };
  if (fileCount === 2) {
    choices.mode = ['light', 'balanced', 'deep', 'auto'];
    choices.format = ['json', 'markdown', 'diff'];
  }
  const options = { redact: { type: 'boolean' }, 'semantic-template': { type: 'boolean' } };
  if (fileCount === 2) {
    options.protect = { type: 'string', multiple: true };
    options.restore = { type: 'boolean' };
    options['semantic-review'] = { type: 'string' };
    options['require-semantic'] = { type: 'boolean' };
  }
  for (const [key, values] of Object.entries(choices)) {
    options[key] = { type: 'string', default: values[0] };
  }
  try {
    const parsed = parseArgs({ args, options, allowPositionals: true });
    const { restore, format, 'semantic-template': template, 'semantic-review': review,
      'require-semantic': required } = parsed.values;
    if ((review !== undefined && !review.trim()) ||
        (template && fileCount === 2 && (format !== 'json' || review || required || restore)) ||
        (restore && (review || required))) throw new Error();
    if (parsed.values.restore && parsed.values.format !== 'json') throw new Error();
    const terms = parsed.values.protect ?? [];
    if (terms.length > 32 || terms.some(t => !t.trim() || t.length > 100 || /[\r\n]/.test(t))) throw new Error();
    if (parsed.positionals.length === fileCount &&
        Object.entries(choices).every(([key, values]) => values.includes(parsed.values[key]))) {
      return { positional: parsed.positionals, values: parsed.values };
    }
  } catch {
    // Do not echo invalid arguments.
  }
  throw new Error('INVALID_ARGUMENTS');
}

export function checkSize(text) {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new RangeError('FILE_TOO_LARGE');
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n' && ++lines > 20_000) throw new RangeError('TOO_MANY_LINES');
  }
}

export function readDocument(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('INVALID_FILE');
    if (stat.size > MAX_BYTES) throw new RangeError('FILE_TOO_LARGE');
    // Bound reads even if the file grows after fstat.
    const buf = Buffer.alloc(MAX_BYTES + 1);
    let offset = 0;
    while (offset < buf.length) {
      const count = fs.readSync(fd, buf, offset, buf.length - offset, null);
      if (!count) break;
      offset += count;
    }
    if (offset > MAX_BYTES) throw new RangeError('FILE_TOO_LARGE');
    return buf.toString('utf8', 0, offset);
  } finally {
    fs.closeSync(fd);
  }
}

export function redactFindings(items) {
  return items.map(({ code, lines, editLines }) => ({
    code, lines: Array.isArray(lines) ? lines.filter(Number.isSafeInteger) : [],
    ...(Array.isArray(editLines) ? { editLines: editLines.filter(Number.isSafeInteger) } : {}),
  }));
}

const safeErrors = new Set(['FILE_TOO_LARGE', 'TOO_MANY_LINES', 'DIFF_TOO_LARGE', 'INVALID_FILE', 'INVALID_ARGUMENTS', 'INVALID_SEMANTIC_JSON']);
const workerName = 'kr-doc-polish-worker';

// Keep partial output, file paths and runtime stack traces out of logs.
export function runLimited(script, args, { timeout = 15_000, maxBuffer = 8 * MAX_BYTES } = {}) {
  const child = spawnSync(process.execPath, ['--max-old-space-size=256', script, ...args], {
    argv0: workerName,
    timeout, killSignal: 'SIGKILL', maxBuffer,
    encoding: 'utf8', windowsHide: true,
  });
  if (child.error || child.signal || ![0, 2].includes(child.status)) {
    const reason = child.error?.code === 'ETIMEDOUT' ? 'TIME_LIMIT'
      : child.error?.code === 'ENOBUFS' ? 'OUTPUT_LIMIT'
      : safeErrors.has(child.stderr?.trim()) ? child.stderr.trim() : 'PROCESSING_FAILED';
    return { status: 1, error: reason };
  }
  return { status: child.status, output: child.stdout };
}

export function runCli(main) {
  if (process.argv0 === workerName) {
    try {
      main(process.argv.slice(2));
    } catch (err) {
      console.error(safeErrors.has(err.message) ? err.message : 'PROCESSING_FAILED');
      process.exitCode = 1;
    }
    return;
  }
  const result = runLimited(process.argv[1], process.argv.slice(2));
  if (result.error) console.error(result.error);
  else process.stdout.write(result.output);
  process.exitCode = result.status;
}
