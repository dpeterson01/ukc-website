/* Guardrail 9: after a deploy, the live Home and Mass pages carry the same
 * generated regions as the commit that was deployed.
 *
 * GitHub Pages sits behind a CDN that caches for up to ten minutes, so the
 * check retries before it gives up. Each request carries a unique query string
 * to step past the cache where it can.
 *
 *   node scripts/verify-live-schedule.mjs                         https://ukccatholic.org
 *   node scripts/verify-live-schedule.mjs https://example.test --tries 1
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = ['index.html', 'mass/index.html', 'es/index.html', 'es/mass/index.html'];
const REGION = /<!-- generated:([a-z-]+):start -->[\s\S]*?<!-- generated:\1:end -->/g;

const args = process.argv.slice(2);
const origin = (args.find((a) => /^https?:\/\//.test(a)) ?? 'https://ukccatholic.org').replace(/\/$/, '');
const t = args.indexOf('--tries');
const tries = t >= 0 ? Number(args[t + 1]) : 12;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const regions = (html) => [...html.matchAll(REGION)].map((m) => m[0]);

async function mismatches() {
  const out = [];
  for (const rel of PAGES) {
    const want = regions(readFileSync(path.join(ROOT, 'site', rel), 'utf8'));
    const url = `${origin}/${rel.replace(/index\.html$/, '')}?v=${Date.now()}`;
    let got;
    try {
      const res = await fetch(url, { headers: { 'cache-control': 'no-cache' } });
      if (!res.ok) { out.push(`${url}: HTTP ${res.status}`); continue; }
      got = regions(await res.text());
    } catch (err) {
      out.push(`${url}: ${err.message}`);
      continue;
    }
    if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${url}: generated regions differ from the commit`);
  }
  return out;
}

let last = [];
for (let i = 1; i <= tries; i += 1) {
  last = await mismatches();
  if (!last.length) {
    console.log(`verify-live-schedule: OK (${PAGES.length} pages on ${origin} match the commit)`);
    process.exit(0);
  }
  if (i < tries) await wait(60_000);
}
console.error(`verify-live-schedule: live pages do not match after ${tries} tries`);
for (const m of last) console.error(`  - ${m}`);
process.exit(1);
