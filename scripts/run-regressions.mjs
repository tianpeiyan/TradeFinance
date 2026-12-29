// Run with Node 24 in a clean checkout. Use separate CI runners for new and existing files.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { run } from 'node:test';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const [, , base, group] = process.argv;
assert(process.argv.length === 4 && /^(HEAD|[a-f0-9]{40})$/.test(base) && ['new', 'existing'].includes(group),
  'Usage: node scripts/run-regressions.mjs BASE_SHA|HEAD existing|new');
assert.equal(git('rev-parse', '--show-prefix').trim(), '', 'Run from repository root');
git('merge-base', '--is-ancestor', base, 'HEAD');

function inventory(ref) {
  const files = new Map();
  for (const row of git('ls-tree', '-rz', ref, '--', 'acceptance/regressions').split('\0').filter(Boolean)) {
    const match = /^100644 blob ([0-9a-f]{40})\t(acceptance\/regressions\/[a-z0-9][a-z0-9-]{0,79}\.test\.mjs)$/.exec(row);
    assert(match, 'Unexpected regression file name or mode: ' + JSON.stringify(row));
    files.set(match[2], match[1]);
  }
  return files;
}

async function check(file, blob) {
  const stat = lstatSync(file);
  assert(stat.isFile() && !(stat.mode & 0o111) && realpathSync(file) === resolve(file), 'Invalid checkout: ' + file);
  assert.equal(git('hash-object', '--no-filters', '--', file).trim(), blob, 'Changed checkout: ' + file);

  // Node treats an empty file or an early exit(0) as a passing file. Require a
  // per-file test summary and actual named test events originating in this file.
  let passed = 0, summary, complete;
  for await (const { type, data } of run({ files: [file], isolation: 'process' })) {
    if (type === 'test:stderr') console.error(file, data.message);
    if (type === 'test:fail') throw data.details.error;
    if (type === 'test:diagnostic') assert(!data.message.includes('--test-only'), 'Focused test: ' + file);
    if (type === 'test:pass') {
      assert(!('skip' in data || 'todo' in data), 'Skipped or pending: ' + file);
      if (data.details.type === 'test' && data.file === resolve(file)) passed++;
    }
    if (type === 'test:summary') {
      if (data.file === resolve(file)) summary = data;
      if (!data.file) complete = data;
    }
  }
  assert(passed && summary?.success && complete?.success && summary.counts.tests === passed &&
    complete.counts.passed === passed, 'Missing or incomplete test run: ' + file);
  console.log(file, passed, 'passed');
  return passed;
}

const current = inventory('HEAD');
const prior = inventory(base);
for (const file of prior.keys()) assert(current.has(file), 'Missing regression: ' + file);
const files = [...current].filter(([file]) => prior.has(file) === (group === 'existing'));
let total = 0;
for (const [file, blob] of files) total += await check(file, blob);
console.log(group, 'regressions:', files.length, 'files,', total, 'tests passed');
