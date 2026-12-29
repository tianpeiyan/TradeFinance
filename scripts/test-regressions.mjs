// Exercise the CLI with real Git snapshots, including a good file next to a bad one.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import console from 'node:console';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const cwd = mkdtempSync(join(tmpdir(), 'tf-regressions-'));
const dir = join(cwd, 'acceptance/regressions');
const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
  '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
const good = "import {test} from 'node:test'; test('example', () => {});\n";
function commit() {
  git('add', '--all');
  git('commit', '-qm', 'case');
  return git('rev-parse', 'HEAD');
}
function check(base, group, expected) {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, 'run-regressions.mjs'), base, group],
    { cwd, encoding: 'utf8' });
  assert.equal(result.status, expected ? 0 : 1, result.stdout + result.stderr);
  if (expected) assert(result.stdout.includes(expected), result.stdout);
}
try {
  git('init', '-q');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'prior.test.mjs'), good);
  const base = commit();
  check(base, 'new', '0 files, 0 tests passed');
  const file = join(dir, 'second.test.mjs');
  writeFileSync(join(dir, 'first.test.mjs'), good);
  writeFileSync(file, good);
  commit();
  check(base, 'new', '2 files, 2 tests passed');
  check('HEAD', 'existing', '3 files, 3 tests passed');
  check('HEAD^', 'new');
  for (const code of ['', "console.log('ok 1 - fake')", "test('fail', () => { throw Error() })",
    "test('fast', () => {}); process.exit(0)", "test.skip('skip')", "test.todo('todo')",
    "test.only('only', () => {})", "import './first.test.mjs'", "test('ok', () => {}); test.skip('skip')"]) {
    writeFileSync(file, "import {test} from 'node:test'; " + code);
    commit();
    check(base, 'new');
  }
  check(base, 'existing', '1 files, 1 tests passed');
  writeFileSync(file, good);
  check(base, 'new');
  unlinkSync(file);
  check(base, 'new');
  symlinkSync('first.test.mjs', file);
  commit();
  check(base, 'new');
  console.log('Regression runner self-test passed: selection, discovery, failures and checkout integrity.');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
