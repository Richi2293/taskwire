import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readClaims, writeClaims } from '../src/state.ts';
import { tempDir } from './helpers.ts';

const claim = { project: '/p/shop', name: 'Add a discount', worktree: '/wt/t1', startedAt: '2026-10-10T09:00:00.000Z' };

test('claims are saved in the same format as before, with no temporary file left', () => {
  const home = tempDir('home');
  writeClaims(home, { t1: claim });
  assert.equal(readFileSync(join(home, 'claims.json'), 'utf8'), `${JSON.stringify({ t1: claim }, null, 2)}\n`);
  assert.deepEqual(readClaims(home), { t1: claim });
  assert.ok(!existsSync(join(home, 'claims.json.tmp')));
});

test('a write that fails before the file is replaced throws, and the previous claims stay readable', () => {
  const home = tempDir('home');
  writeClaims(home, { t1: claim });
  // A folder where the temporary file goes makes the write fail.
  mkdirSync(join(home, 'claims.json.tmp'));
  assert.throws(() => writeClaims(home, { t1: claim, t2: { ...claim, name: 'Fix the cart' } }), /claims\.json\.tmp/);
  assert.deepEqual(readClaims(home), { t1: claim });
});
