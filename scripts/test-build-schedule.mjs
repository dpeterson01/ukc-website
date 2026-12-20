/* Tests for the schedule generator and the services.json contract.
 * Plain Node, no dependencies:
 *
 *   node scripts/test-build-schedule.mjs
 */
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './build-schedule.mjs';
import { clock, easter, holyDays, inWindow, nextHolyDays, notice, scheduleLink, upcoming, validate } from './schedule.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A frozen copy of the December 2026 rows, so the tests do not move when the live data does.
const FIXTURE = path.join(ROOT, 'scripts/fixtures/services-2026-12.json');
const REAL = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const rows = REAL.services;
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };
const clone = (v) => JSON.parse(JSON.stringify(v));
const withRow = (patch) => ({ ...clone(REAL), services: [{ ...clone(rows[0]), ...patch }] });

test('the fixture is valid', () => {
  assert.deepEqual(validate(REAL, '2026-12-01'), []);
});

test('validation rejects each broken rule', () => {
  const cases = [
    [{ church: 'cle-elum' }, /church must be one of/],
    [{ time: '8:00' }, /24-hour HH:MM/],
    [{ time: '24:00' }, /24-hour HH:MM/],
    [{ date: '2026-02-30' }, /real YYYY-MM-DD/],
    [{ date: '2027-04-05', id: 'svc-20270405-sjb-0800' }, /more than 120 days/],
    [{ name: { en: 'Only English' } }, /name\.es is missing/],
    [{ kind: 'cancelled', replaces: '08:00' }, /cancelled row has no time/],
    [{ kind: 'moved' }, /replaces must be/],
    [{ id: 'svc-20261209-sjb-0800' }, /id should be svc-20261208-sjb-0800/],
    [{ source: '' }, /source is missing/],
    [{ colour: 'blue' }, /unknown key "colour"/],
  ];
  for (const [patch, pattern] of cases) {
    const problems = validate(withRow(patch), '2026-12-01');
    assert.ok(problems.some((p) => pattern.test(p)), `${JSON.stringify(patch)} should fail with ${pattern}, got ${problems.join(' | ')}`);
  }
  const many = { ...clone(REAL), services: Array.from({ length: 41 }, (_, i) => ({ ...clone(rows[0]), id: `x${i}` })) };
  assert.ok(validate(many, '2026-12-01').some((p) => /at most 40/.test(p)));
});

test('times print in each language', () => {
  assert.equal(clock('18:00', 'en'), '6:00 p.m.');
  assert.equal(clock('08:00', 'es'), '8:00 a. m.');
  assert.equal(clock('00:30', 'en'), '12:30 a.m.');
  assert.equal(clock('12:00', 'en'), '12:00 p.m.');
});

test('utility link shows only with a row in the next 7 days', () => {
  assert.equal(scheduleLink(rows, '2026-12-01', 'en'), '', 'Dec 8 is eight days after Dec 1');
  assert.match(scheduleLink(rows, '2026-12-02', 'en'), /href="\/mass\/#upcoming">Schedule changes this week/);
  assert.match(scheduleLink(rows, '2026-12-21', 'es'), /href="\/es\/mass\/#upcoming">Cambios de horario esta semana/);
  assert.equal(scheduleLink(rows, '2026-12-13', 'en'), '');
});

test('the notice groups by date, caps at three dates, and links to the rest', () => {
  const html = notice(rows, '2026-12-21', 'en');
  assert.deepEqual([...html.matchAll(/#d-(\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]), ['2026-12-24', '2026-12-25', '2027-01-01']);
  assert.match(html, /Full Mass schedule/);
  const extra = [...rows, { ...clone(rows[2]), id: 'svc-20261222-sjb-1100', date: '2026-12-22' }];
  const capped = notice(extra, '2026-12-21', 'en');
  assert.equal([...capped.matchAll(/svc-notice__day/g)].length, 3);
  assert.match(capped, /href="\/mass\/#upcoming">See all changes/);
  assert.equal(notice(rows, '2027-01-02', 'en'), '', 'nothing left: no notice at all');
});

test('the notice has no heading, so the page still opens on its h1', () => {
  assert.doesNotMatch(notice(rows, '2026-12-03', 'en'), /<h\d/);
});

test('moved and cancelled Masses strike the standing time with a hidden "was"', () => {
  const html = notice(rows, '2026-12-21', 'es', { church: 'sjb' });
  assert.match(html, /<s class="svc__struck"><span class="visually-hidden">antes <\/span>8:00 a\. m\.<\/s> <strong>No hay Misa<\/strong>/);
  const moved = { ...clone(rows[0]), kind: 'moved', time: '09:00', replaces: '08:00', obligation: false };
  assert.match(notice([moved], '2026-12-03', 'en'), /was <\/span>8:00 a\.m\.<\/s> <strong>Moved to 9:00 a\.m\.<\/strong>/);
});

test('parish pages show only their own church, without repeating its name', () => {
  const ic = notice(rows, '2026-12-03', 'en', { church: 'ic' });
  assert.match(ic, /6:00 p\.m\./);
  assert.doesNotMatch(ic, /8:00 a\.m\.|Guadalupe|svc__church/);
  const both = { ...clone(rows[0]), church: 'both', id: 'svc-20261208-both-0800' };
  assert.match(notice([both], '2026-12-03', 'en', { church: 'sjb' }), /Both churches/);
});

test('the patronal feast is tagged automatically and not repeated as a note', () => {
  const html = upcoming(rows, '2026-12-03', 'en');
  assert.equal([...html.matchAll(/Our parish feast day/g)].length, 1);
  assert.match(html, /svc-tag--feast/);
  const sjb = { ...clone(rows[2]), id: 'svc-20270624-sjb-1100', date: '2027-06-24', note: undefined };
  assert.match(upcoming([sjb], '2027-06-01', 'es'), /Fiesta de nuestra parroquia/);
});

test('the Mass page list: 30 days, anchors, seasons, heading levels', () => {
  const html = upcoming(rows, '2026-12-03', 'en');
  assert.match(html, /<!-- schedule as of 2026-12-03 -->/);
  assert.match(html, /id="upcoming"/);
  for (const d of ['2026-12-08', '2026-12-12', '2026-12-24', '2026-12-25', '2027-01-01']) assert.match(html, new RegExp(`id="d-${d}"`));
  assert.match(html, /<div class="svc-season" id="christmas">\s*<h3 class="svc-season__title">Christmas<\/h3>/);
  assert.match(html, /<h3 class="svc-day__date">Tuesday, December 8<\/h3>/);
  assert.match(html, /<h4 class="svc-day__date">Thursday, December 24<\/h4>/);
  assert.equal(inWindow(rows, '2026-12-02', 30).some((r) => r.date === '2027-01-01'), false, 'Jan 1 is day 31');
  assert.equal(upcoming([], '2026-12-03', 'en').includes('<section'), false);
});

test('holy days: Easter, Ascension on Sunday, Saturday/Monday dispensation, Dec 8 on Sunday', () => {
  assert.equal(easter(2027), '2027-03-28');
  assert.equal(easter(2026), '2026-04-05');
  const next = Object.fromEntries(nextHolyDays('2026-12-03').map((h) => [h.key, h]));
  assert.equal(next.ascension.date, '2027-05-09');
  assert.equal(next['11-01'].date, '2027-11-01');
  assert.equal(next['11-01'].note, 'noObligation');
  assert.equal(next['01-01'].note, null);
  const in2030 = Object.fromEntries(nextHolyDays('2030-12-01').map((h) => [h.key, h]));
  assert.equal(in2030['12-08'].date, '2030-12-09');
  assert.match(holyDays(rows, '2026-12-03', 'en'), /Next: Sunday, May 9, 2027, moved to Sunday in our province/);
  assert.match(holyDays(rows, '2026-12-03', 'es'), /Próxima fecha: viernes, 1 de enero de 2027/);
  assert.match(holyDays(rows, '2026-12-03', 'en'), /<a class="holyday-next" href="#d-2026-12-08">/);
});

// ---------------------------------------------------------------- the CLI on a copy of the site

const tmp = mkdtempSync(path.join(tmpdir(), 'ukc-schedule-'));
try {
  const site = path.join(tmp, 'site');
  for (const rel of ['index.html', 'sjb', 'ic', 'mass', 'about',
    'es/index.html', 'es/sjb', 'es/ic', 'es/mass', 'es/about']) {
    cpSync(path.join(ROOT, 'site', rel), path.join(site, rel), { recursive: true });
  }
  const quiet = { siteRoot: site, log: () => {} };
  const read = (rel) => readFileSync(path.join(site, rel), 'utf8');
  const services = path.join(site, 'bulletins/services.json');
  // The copied pages carry whatever the live data last rendered. Empty every block first, so
  // the fixture's first write always changes the pages and restamps them, whatever the live
  // data happens to be. Without this, live rows matching the fixture's window left the old
  // stamp in place and the first test failed (schedule bot, 2026-12-19).
  mkdirSync(path.join(site, 'bulletins'), { recursive: true });
  writeFileSync(services, '');
  run({ ...quiet, today: '2026-12-01' });
  cpSync(FIXTURE, services);

  test('write then --check for the same date passes', () => {
    assert.ok(run({ ...quiet, today: '2026-12-21' }).ok);
    assert.match(read('es/index.html'), /Cambios de horario esta semana/);
    assert.match(read('mass/index.html'), /<!-- schedule as of 2026-12-21 -->/);
    assert.ok(run({ ...quiet, check: true }).ok, 'check reads the stamped date');
  });

  test('a hand edit inside a region fails --check', () => {
    const file = path.join(site, 'sjb/index.html');
    writeFileSync(file, read('sjb/index.html').replace('Mass changes and holy days', 'Mass changes'));
    const result = run({ ...quiet, check: true });
    assert.equal(result.ok, false);
    assert.match(result.message, /sjb\/index\.html/);
    run({ ...quiet, today: '2026-12-21' });
  });

  test('a quiet rebuild on a later day keeps the old stamp', () => {
    run({ ...quiet, today: '2026-12-03' });
    // Dec 4 sees the same rows in every window as Dec 3.
    run({ ...quiet, today: '2026-12-04' });
    assert.match(read('mass/index.html'), /schedule as of 2026-12-03/);
  });

  test('invalid data stops the build before any page changes', () => {
    const before = read('index.html');
    writeFileSync(services, JSON.stringify(withRow({ church: 'nowhere' })));
    const result = run({ ...quiet, today: '2026-12-21' });
    assert.equal(result.ok, false);
    assert.match(result.message, /church must be one of/);
    assert.equal(read('index.html'), before);
  });

  test('an empty services.json removes every block (kill switch)', () => {
    writeFileSync(services, '');
    assert.ok(run({ ...quiet, today: '2026-12-21' }).ok);
    for (const rel of ['index.html', 'sjb/index.html', 'mass/index.html', 'es/mass/index.html', 'about/index.html']) {
      const html = read(rel);
      assert.doesNotMatch(html, /svc-notice|utility-bar__changes|svc-upcoming/, rel);
    }
    assert.match(read('mass/index.html'), /holyday-next/, 'holy-day dates do not depend on the data');
  });

  test('a page missing its markers is an error, not a silent skip', () => {
    writeFileSync(path.join(site, 'ic/index.html'), read('ic/index.html').replace('<!-- generated:notice:start -->', ''));
    assert.throws(() => run({ ...quiet, today: '2026-12-21' }), /ic\/index\.html: missing <!-- generated:notice:start -->/);
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\ntest-build-schedule: ${passed} passed`);
