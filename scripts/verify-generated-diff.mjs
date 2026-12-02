/* Guardrail 2 for the schedule bot: every changed line must sit inside a
 * generated region of an allowlisted page.
 *
 * Compares the working tree with a git ref (default HEAD). Fails when
 *   - any file outside site/**\/*.html changed, was added or was deleted
 *     (so the bot can never touch services.json, scripts or workflows), or
 *   - any changed or removed line falls outside
 *     <!-- generated:NAME:start --> ... <!-- generated:NAME:end -->.
 * Marker lines count as inside, so an empty region (both markers on one line)
 * can fill and empty again.
 *
 *   node scripts/verify-generated-diff.mjs          against HEAD
 *   node scripts/verify-generated-diff.mjs HEAD~1   e.g. to check the bot's own commit
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED = /^site\/(?!_ds\/).+\.html$/;
const START = /<!-- generated:[a-z-]+:start -->/;
const END = /<!-- generated:[a-z-]+:end -->/;

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** 1-based line numbers inside a generated region, markers included. */
export function regionLines(text) {
  const inside = new Set();
  let open = false;
  text.split('\n').forEach((line, i) => {
    const starts = START.test(line);
    const ends = END.test(line);
    if (starts) open = true;
    if (open) inside.add(i + 1);
    if (ends) open = false;
  });
  return inside;
}

/** Parses `git diff -U0` hunk headers into old and new line ranges. */
export function hunks(diff) {
  const out = [];
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    out.push({ oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newCount: m[4] === undefined ? 1 : Number(m[4]) });
  }
  return out;
}

export function verify({ ref = 'HEAD', cwd = ROOT } = {}) {
  const problems = [];
  const status = git(['status', '--porcelain', '--untracked-files=all'], cwd).split('\n').filter(Boolean);
  for (const line of status) {
    if (/^\?\?/.test(line)) problems.push(`${line.slice(3)}: new file; the bot only edits existing pages`);
  }
  const changed = git(['diff', '--name-status', ref], cwd).split('\n').filter(Boolean);
  for (const row of changed) {
    const [kind, file] = row.split('\t');
    if (kind !== 'M') { problems.push(`${file}: ${kind === 'D' ? 'deleted' : 'added or renamed'}; the bot only edits existing pages`); continue; }
    if (!ALLOWED.test(file)) { problems.push(`${file}: not an allowlisted page`); continue; }
    const before = regionLines(git(['show', `${ref}:${file}`], cwd));
    const after = regionLines(readFileSync(path.join(cwd, file), 'utf8'));
    for (const h of hunks(git(['diff', '-U0', ref, '--', file], cwd))) {
      for (let n = h.oldStart; n < h.oldStart + h.oldCount; n += 1) {
        if (!before.has(n)) { problems.push(`${file}: removed line ${n} is outside a generated region`); break; }
      }
      for (let n = h.newStart; n < h.newStart + h.newCount; n += 1) {
        if (!after.has(n)) { problems.push(`${file}: line ${n} is outside a generated region`); break; }
      }
    }
  }
  return { problems, files: changed.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { problems, files } = verify({ ref: process.argv[2] ?? 'HEAD' });
  if (problems.length) {
    console.error(`verify-generated-diff: ${problems.length} problem(s)`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`verify-generated-diff: OK (${files} file(s), every change inside a generated region)`);
}
