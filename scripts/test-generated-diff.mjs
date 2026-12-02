/* Tests for the schedule bot's diff guard (verify-generated-diff.mjs) in a
 * throwaway git repository. Plain Node and git, no dependencies:
 *
 *   node scripts/test-generated-diff.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hunks, regionLines, verify } from './verify-generated-diff.mjs';

let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

test('region lines include both markers', () => {
  const lines = regionLines('a\n<!-- generated:notice:start -->\nb\n<!-- generated:notice:end -->\nc');
  assert.deepEqual([...lines], [2, 3, 4]);
  assert.deepEqual([...regionLines('x <!-- generated:a:start --><!-- generated:a:end --> y\nz')], [1]);
});

test('hunk headers parse with and without counts', () => {
  assert.deepEqual(hunks('@@ -3 +3,2 @@\n@@ -10,0 +11 @@'), [
    { oldStart: 3, oldCount: 1, newStart: 3, newCount: 2 },
    { oldStart: 10, oldCount: 0, newStart: 11, newCount: 1 },
  ]);
});

const repo = mkdtempSync(path.join(tmpdir(), 'ukc-diff-guard-'));
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const page = path.join(repo, 'site', 'index.html');
const data = path.join(repo, 'site', 'bulletins', 'services.json');
const base = [
  '<header>Weekend Masses</header>',
  '<main>',
  '    <!-- generated:notice:start --><!-- generated:notice:end -->',
  '<h1>Welcome home.</h1>',
  '</main>',
  '',
].join('\n');
const reset = () => { git('checkout', '-q', '--', '.'); git('clean', '-qfd'); };

try {
  mkdirSync(path.dirname(data), { recursive: true });
  writeFileSync(page, base);
  writeFileSync(data, '{}\n');
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'base');

  test('filling and emptying a region passes', () => {
    writeFileSync(page, base.replace('<!-- generated:notice:start --><!-- generated:notice:end -->',
      '<!-- generated:notice:start -->\n    <section>Dec 8</section>\n    <!-- generated:notice:end -->'));
    assert.deepEqual(verify({ cwd: repo }).problems, []);
    reset();
  });

  test('a change outside a region fails', () => {
    writeFileSync(page, base.replace('Welcome home.', 'Welcome!'));
    assert.match(verify({ cwd: repo }).problems.join('\n'), /line 4 is outside a generated region/);
    reset();
  });

  test('the bot may not touch services.json', () => {
    writeFileSync(data, '{"services":[]}\n');
    assert.match(verify({ cwd: repo }).problems.join('\n'), /services\.json: not an allowlisted page/);
    reset();
  });

  test('new and deleted files fail', () => {
    writeFileSync(path.join(repo, 'site', 'new.html'), 'x');
    assert.match(verify({ cwd: repo }).problems.join('\n'), /new\.html: new file/);
    reset();
    unlinkSync(page);
    assert.match(verify({ cwd: repo }).problems.join('\n'), /index\.html: deleted/);
    reset();
  });
} finally {
  rmSync(repo, { recursive: true, force: true });
}

console.log(`\ntest-generated-diff: ${passed} passed`);
