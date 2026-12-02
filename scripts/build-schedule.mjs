/* Writes the Mass schedule exceptions from site/bulletins/services.json into
 * the static pages. Everything it writes sits between a pair of markers,
 *
 *   <!-- generated:NAME:start --> ... <!-- generated:NAME:end -->
 *
 * and nothing outside them is touched. The regions:
 *
 *   schedule-link  every page with a utility bar: "Schedule changes this week"
 *                  when a row falls in the next 7 days (decision D2)
 *   notice         Home, /sjb/, /ic/, /mass/: rows in the next 14 days (S1)
 *   upcoming       /mass/: rows in the next 30 days, by date and season (M1)
 *   holy-days      /mass/: the next date of each holy day of obligation (M2)
 *
 * Every page exists in English and Spanish and both are written.
 *
 *   node scripts/build-schedule.mjs                    write, "today" in Pacific time
 *   node scripts/build-schedule.mjs --today 2026-12-03 write as if it were that day
 *   node scripts/build-schedule.mjs --summary FILE     also write a plain-text list of what
 *                                                      changed on the pages (for the bot's
 *                                                      commit message and notification)
 *   node scripts/build-schedule.mjs --check            exit 1 if the pages do not match
 *                                                      services.json as of the date they
 *                                                      were built for
 *
 * The date the pages were built for is stamped in the Mass page's upcoming
 * region. A rerun on a later day keeps the old stamp when nothing visible would
 * change, so a quiet day produces no diff. --check rebuilds for the stamped date,
 * so CI checks that the pages match the data, and prints a note (not a failure)
 * when a rebuild today would change them.
 *
 * services.json missing or holding no rows removes every block and leaves the
 * standing schedule, which is always correct on its own. A file that fails
 * validation stops the build before any page is written.
 *
 * No dependencies. Dates are formatted in schedule.mjs, not with Intl, so the
 * output is the same on every machine.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { holyDays, isRealDate, notice, pacificToday, scheduleLink, upcoming, validate } from './schedule.mjs';

const defaultSiteRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const STAMP = /<!-- schedule as of (\d{4}-\d{2}-\d{2}) -->/;
const REGIONS = ['schedule-link', 'notice', 'upcoming', 'holy-days'];
const NOTICE_PAGES = { 'index.html': {}, 'sjb/index.html': { church: 'sjb' }, 'ic/index.html': { church: 'ic' }, 'mass/index.html': { onMassPage: true } };

const marker = (name, end) => `<!-- generated:${name}:${end ? 'end' : 'start'} -->`;

function listHtml(dir, root = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listHtml(full, root, out);
    else if (entry.name.endsWith('.html')) out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function replaceRegion(html, name, content, file) {
  const start = marker(name, false);
  const end = marker(name, true);
  const a = html.indexOf(start);
  const b = html.indexOf(end);
  if (a < 0 || b < 0 || b < a) throw new Error(`${file}: missing ${start} ... ${end}`);
  if (html.indexOf(start, a + 1) >= 0 || html.indexOf(end, b + 1) >= 0) throw new Error(`${file}: ${start} appears more than once`);
  return html.slice(0, a + start.length) + content + html.slice(b);
}

/** Which regions a page must carry, by its path under site/. */
function regionsFor(rel, html) {
  const lang = rel.startsWith('es/') ? 'es' : 'en';
  const page = lang === 'es' ? rel.slice(3) : rel;
  const want = [];
  if (html.includes('<div class="utility-bar__times">')) want.push('schedule-link');
  if (page in NOTICE_PAGES) want.push('notice');
  if (page === 'mass/index.html') want.push('upcoming', 'holy-days');
  return { lang, page, want };
}

export function loadServices(siteRoot) {
  const file = path.join(siteRoot, 'bulletins', 'services.json');
  const none = { absent: true, services: [] };
  if (!existsSync(file)) return none;
  const text = readFileSync(file, 'utf8');
  if (!text.trim()) return none;
  return JSON.parse(text);
}

/** Returns Map(rel -> html) for every page the build would change, given a date. */
export function render(siteRoot, data, today) {
  const rows = data.services;
  const out = new Map();
  for (const rel of listHtml(siteRoot)) {
    const before = readFileSync(path.join(siteRoot, rel), 'utf8');
    const { lang, page, want } = regionsFor(rel, before);
    for (const name of REGIONS) {
      if (!want.includes(name) && before.includes(marker(name, false))) {
        throw new Error(`${rel}: carries ${marker(name, false)} but is not a page that region belongs on`);
      }
    }
    if (!want.length) continue;
    let html = before;
    for (const name of want) {
      const content = {
        'schedule-link': () => scheduleLink(rows, today, lang),
        notice: () => notice(rows, today, lang, NOTICE_PAGES[page]),
        upcoming: () => upcoming(rows, today, lang),
        'holy-days': () => holyDays(rows, today, lang),
      }[name]();
      html = replaceRegion(html, name, content, rel);
    }
    out.set(rel, { before, after: html });
  }
  return out;
}

export function builtFor(siteRoot) {
  const file = path.join(siteRoot, 'mass', 'index.html');
  return (readFileSync(file, 'utf8').match(STAMP) || [])[1] ?? null;
}

const withoutStamp = (html) => html.replace(STAMP, '');

const region = (html, name) => {
  const a = html.indexOf(marker(name, false));
  const b = html.indexOf(marker(name, true));
  return a < 0 || b < 0 ? '' : html.slice(a, b);
};
const text = (html) => html.replace(/<span class="visually-hidden">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** Each service on the English Mass page, as "Tuesday, December 8: St. John ... 8:00 a.m. · ...". */
function massLines(html) {
  const out = [];
  for (const day of region(html, 'upcoming').split('<div class="svc-day"').slice(1)) {
    const date = text((day.match(/class="svc-day__date">([^<]+)</) || [])[1] ?? '');
    for (const m of day.matchAll(/<p class="svc">([\s\S]*?)<\/p>/g)) {
      const line = m[1].replace(/(<span class="svc__church[^>]*>[^<]*<\/span>)/, '$1, ').replace(/<span class="(svc-tag|svc__note)/g, ' · <span class="$1');
      out.push(`${date}: ${text(line).replace(/ ,/g, ',')}`);
    }
  }
  return out;
}

/**
 * What a visitor would see change, in plain words, from the English pages.
 * @param pages Map(rel -> { before, after }) from render()
 */
export function describe(pages) {
  const lines = [];
  const mass = pages.get('mass/index.html');
  if (mass) {
    const before = new Set(massLines(mass.before));
    const after = new Set(massLines(mass.after));
    for (const l of after) if (!before.has(l)) lines.push(`Added to the Mass page: ${l}`);
    for (const l of before) if (!after.has(l)) lines.push(`Removed from the Mass page: ${l}`);
  }
  for (const [rel, label] of [['index.html', 'Home'], ['sjb/index.html', 'St. John the Baptist page'], ['ic/index.html', 'Immaculate Conception page']]) {
    const p = pages.get(rel);
    if (!p) continue;
    const dates = (html) => [...region(html, 'notice').matchAll(/class="svc-notice__date"[^>]*>([^<]+)</g)].map((m) => m[1]);
    const [b, a] = [dates(p.before), dates(p.after)];
    if (b.join() !== a.join()) lines.push(`${label} notice: ${a.length ? a.join('; ') : 'removed'}${b.length ? ` (was ${b.join('; ')})` : ''}`);
  }
  const home = pages.get('index.html');
  if (home) {
    const has = (html) => region(html, 'schedule-link').includes('utility-bar__changes');
    if (has(home.before) !== has(home.after)) lines.push(`"Schedule changes this week" link in the top bar: ${has(home.after) ? 'shown' : 'removed'}`);
  }
  if (mass && region(mass.before, 'holy-days') !== region(mass.after, 'holy-days')) lines.push('Holy-day dates on the Mass page: updated');
  return lines;
}

export function run({ siteRoot = defaultSiteRoot, check = false, today = null, summaryFile = null, log = console.log } = {}) {
  const data = loadServices(siteRoot);
  const stamped = builtFor(siteRoot);
  const now = today ?? pacificToday();
  const target = check && !today ? (stamped ?? now) : now;

  const problems = data.absent ? [] : validate(data, target);
  if (problems.length) {
    return { ok: false, message: `services.json is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}` };
  }

  if (check) {
    const pages = render(siteRoot, data, target);
    const stale = [...pages].filter(([, p]) => p.before !== p.after).map(([rel]) => rel);
    if (stale.length) {
      return { ok: false, message: `build-schedule: ${stale.length} page(s) do not match services.json as of ${target}. Run node scripts/build-schedule.mjs.\n${stale.map((f) => `  - ${f}`).join('\n')}` };
    }
    if (!today && stamped && stamped !== now) {
      const fresh = render(siteRoot, data, now);
      const behind = [...fresh].filter(([, p]) => withoutStamp(p.before) !== withoutStamp(p.after)).length;
      if (behind) log(`  note: pages are built for ${stamped}; a rebuild for ${now} would change ${behind} page(s)`);
    }
    return { ok: true, message: `build-schedule --check: OK (${pages.size} pages, as of ${target}, ${data.services.length} row(s))` };
  }

  // Keep the old stamp when a rebuild today would change nothing a visitor sees.
  let pages = render(siteRoot, data, now);
  if (stamped && stamped !== now && stamped <= now) {
    const old = render(siteRoot, data, stamped);
    const same = [...pages].every(([rel, p]) => withoutStamp(p.after) === withoutStamp(old.get(rel).after));
    if (same) pages = old;
  }
  if (summaryFile) {
    const lines = describe(pages);
    writeFileSync(summaryFile, lines.length ? `${lines.join('\n')}\n` : '');
  }
  let written = 0;
  for (const [rel, p] of pages) {
    if (p.before === p.after) continue;
    writeFileSync(path.join(siteRoot, rel), p.after);
    written += 1;
  }
  return { ok: true, message: `build-schedule: ${written} of ${pages.size} page(s) updated, as of ${builtFor(siteRoot)}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--today');
  const today = i >= 0 ? args[i + 1] : null;
  if (i >= 0 && !isRealDate(today)) {
    console.error('--today needs a YYYY-MM-DD date');
    process.exit(2);
  }
  try {
    const s = args.indexOf('--summary');
    const result = run({ check: args.includes('--check'), today, summaryFile: s >= 0 ? args[s + 1] : null });
    (result.ok ? console.log : console.error)(result.message);
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`build-schedule: ${err.message}`);
    process.exit(1);
  }
}
