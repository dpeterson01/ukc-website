/* Checks site/bulletins/services.json against the shared contract.
 *
 * The contract is written down twice: scripts/services.schema.json for the
 * ukc-bulletin side, and validate() in scripts/schedule.mjs, which the
 * generator runs before it writes any page. This script runs validate() and
 * fails if the schema's lists (churches, kinds, seasons, row limit) have
 * drifted from the code. No dependencies:
 *
 *   node scripts/verify-services.mjs                    horizon counted from today (Pacific)
 *   node scripts/verify-services.mjs --today 2026-12-03
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHURCHES, KINDS, MAX_ROWS, SEASONS, pacificToday, validate } from './schedule.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'site', 'bulletins', 'services.json');
const schema = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'services.schema.json'), 'utf8'));

const args = process.argv.slice(2);
const i = args.indexOf('--today');
const today = i >= 0 ? args[i + 1] : pacificToday();

const problems = [];
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const row = schema.$defs.service.properties;
if (!same(row.church.enum, CHURCHES)) problems.push('schema church enum differs from schedule.mjs CHURCHES');
if (!same(row.kind.enum, KINDS)) problems.push('schema kind enum differs from schedule.mjs KINDS');
if (!same(row.season.enum, SEASONS)) problems.push('schema season enum differs from schedule.mjs SEASONS');
if (schema.properties.services.maxItems !== MAX_ROWS) problems.push('schema maxItems differs from schedule.mjs MAX_ROWS');

let rows = 0;
if (!existsSync(FILE) || !readFileSync(FILE, 'utf8').trim()) {
  console.log('  services.json is absent or empty: no schedule blocks will show');
} else {
  let data;
  try {
    data = JSON.parse(readFileSync(FILE, 'utf8'));
  } catch (err) {
    problems.push(`services.json is not valid JSON: ${err.message}`);
  }
  if (data) {
    problems.push(...validate(data, today));
    rows = Array.isArray(data.services) ? data.services.length : 0;
  }
}

if (problems.length) {
  console.error(`verify-services: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`verify-services: OK (${rows} row(s), horizon from ${today})`);
