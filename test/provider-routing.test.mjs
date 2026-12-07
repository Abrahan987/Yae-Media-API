import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createProviderRouter } from '../provider-routing.js';

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'yae-provider-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  let counter = 0;
  return async () => {
    const directory = join(root, String(++counter));
    await mkdir(directory);
    return directory;
  };
}

const signal = new AbortController().signal;
const id = 'HOfdboHvshg';

test('a slow primary opens one hedge and timing selects the fast provider on the next job', async t => {
  const directory = await workspace(t);
  const calls = [];
  const route = createProviderRouter([
    { name: 'primary', async download(context) {
      calls.push('primary');
      try { await delay(2_000, undefined, { signal: context.signal }); }
      catch (error) { calls.push('aborted'); throw error; }
      await writeFile(context.output, 'slow');
    } },
    { name: 'backup', async download({ output, timings }) {
      calls.push('backup');
      timings.transfer = 1;
      await writeFile(output, 'fast');
    } },
    { name: 'third', async download() { assert.fail('Only one hedge is admitted'); } }
  ], { hedgeAfterMs: 30 });
  const firstDir = await directory();
  const timing = {};
  assert.equal(await readFile(await route(id, 'mp3', firstDir, signal, timing), 'utf8'), 'fast');
  assert.deepEqual(calls, ['primary', 'backup', 'aborted']);
  assert.deepEqual(timing, { provider: 'backup', transfer: 1 });
  assert.deepEqual(await readdir(firstDir), ['media.mp3']);
  assert.equal(await readFile(await route(id, 'mp3', await directory(), signal), 'utf8'), 'fast');
  assert.deepEqual(calls, ['primary', 'backup', 'aborted', 'backup']);
});

test('a fast primary avoids the hedge and invalid output does not win', async t => {
  const directory = await workspace(t);
  let failValidation = false;
  const calls = [];
  const route = createProviderRouter([
    { name: 'primary', async download({ output }) {
      calls.push('primary');
      await writeFile(output, failValidation ? 'bad' : 'valid');
    } },
    { name: 'backup', async download({ output }) {
      calls.push('backup');
      await writeFile(output, 'valid');
    } }
  ], {
    hedgeAfterMs: 100,
    async validate(path, format) {
      assert.equal(format, 'mp4');
      if (await readFile(path, 'utf8') !== 'valid') throw Error('Invalid media signature');
    }
  });
  await route(id, 'mp4', await directory(), signal);
  assert.deepEqual(calls, ['primary']);
  failValidation = true;
  const timing = {};
  await route(id, 'mp4', await directory(), signal, timing);
  assert.deepEqual(calls, ['primary', 'primary', 'backup']);
  assert.equal(timing.provider, 'backup');
});

test('a provider-specific missing track can fall back to another provider', async t => {
  const directory = await workspace(t);
  for (const code of ['savetube_format', 'prexzy_format', 'missing_track']) {
    const route = createProviderRouter([
      { name: 'primary', async download() { throw Object.assign(Error('Tracks unavailable'), { status: 422, code }); } },
      { name: 'backup', async download({ output }) { await writeFile(output, 'valid'); } }
    ], { hedgeAfterMs: 0 });
    const timing = {};
    await route(id, 'mp4', await directory(), signal, timing);
    assert.equal(timing.provider, 'backup');
  }
});

test('a provider-specific oversized or malformed file leaves a running backup in play', async t => {
  const directory = await workspace(t);
  for (const [status, code] of [[413, 'savetube_too_large'], [413, 'prexzy_too_large'], [422, 'missing_track']]) {
    const backupStarted = Promise.withResolvers();
    const route = createProviderRouter([
      { name: 'primary', async download() {
        await backupStarted.promise;
        throw Object.assign(Error('Rejected media'), { status, code });
      } },
      { name: 'backup', async download({ output, signal }) {
        backupStarted.resolve();
        await delay(25, undefined, { signal });
        await writeFile(output, 'valid');
      } }
    ], { hedgeAfterMs: 10 });
    const timing = {};
    await route(id, 'mp4', await directory(), signal, timing);
    assert.equal(timing.provider, 'backup');
  }
});

test('concurrent jobs share a single speculative provider slot', async t => {
  const directory = await workspace(t);
  const firstBackup = Promise.withResolvers();
  const attempts = [];
  const route = createProviderRouter([
    { name: 'primary', async download({ signal }) {
      await delay(2_000, undefined, { signal });
    } },
    { name: 'backup', async download({ id, signal }) {
      attempts.push(id);
      firstBackup.resolve();
      await delay(2_000, undefined, { signal });
    } }
  ], { hedgeAfterMs: 15 });
  const first = new AbortController();
  const second = new AbortController();
  const firstDir = await directory();
  const one = route(id, 'mp4', firstDir, first.signal);
  await firstBackup.promise;
  const secondDir = await directory();
  const two = route('WhWc3b3KhnY', 'mp4', secondDir, second.signal);
  await delay(40);
  const expectOne = assert.rejects(one, /Cancelled/);
  const expectTwo = assert.rejects(two, /Cancelled/);
  first.abort(Error('Cancelled'));
  second.abort(Error('Cancelled'));
  await Promise.all([expectOne, expectTwo]);
  assert.deepEqual(attempts, [id]);
  assert.deepEqual(await Promise.all([readdir(firstDir), readdir(secondDir)]), [[], []]);
});

test('a speculative access refusal leaves only the running primary eligible', async t => {
  const directory = await workspace(t);
  for (const primarySucceeds of [true, false]) {
    const accessReturned = Promise.withResolvers();
    const refusal = Object.assign(Error('Access denied'), primarySucceeds ? { status: 403 } : { status: 502, code: 'prexzy_access' });
    const calls = [];
    const route = createProviderRouter([
      { name: 'primary', async download({ output, signal }) {
        calls.push('primary');
        await accessReturned.promise;
        await delay(20, undefined, { signal });
        if (!primarySucceeds) throw Object.assign(Error('Unavailable'), { status: 502 });
        await writeFile(output, 'valid');
      } },
      { name: 'hedge', async download() {
        calls.push('hedge');
        accessReturned.resolve();
        throw refusal;
      } },
      { name: 'third', async download() { calls.push('third'); } }
    ], { hedgeAfterMs: 10 });
    const attempt = route(id, 'mp4', await directory(), signal);
    if (primarySucceeds) assert.equal(await readFile(await attempt, 'utf8'), 'valid');
    else await assert.rejects(attempt, refusal);
    assert.deepEqual(calls, ['primary', 'hedge']);
  }
});

test('a global duration limit still ends the whole request', async t => {
  const directory = await workspace(t);
  const tooLong = Object.assign(Error('Too long'), { status: 422, code: 'savetube_duration' });
  let cancelled = false;
  const route = createProviderRouter([
    { name: 'primary', async download({ signal }) {
      try { await delay(2_000, undefined, { signal }); }
      catch (error) { cancelled = signal.aborted; throw error; }
    } },
    { name: 'hedge', async download() { throw tooLong; } }
  ], { hedgeAfterMs: 10 });
  await assert.rejects(route(id, 'mp4', await directory(), signal), tooLong);
  assert.equal(cancelled, true);
});

test('a rate-limited provider honors Retry-After and is never retried during the same job', async t => {
  const directory = await workspace(t);
  let clock = 5_000;
  let primaryCalls = 0;
  let backupCalls = 0;
  const route = createProviderRouter([
    { name: 'primary', expectedMs: 0, async download({ output }) {
      primaryCalls++;
      if (primaryCalls === 1) throw Object.assign(Error('Limited'), { status: 429, retryAfter: 17 });
      await writeFile(output, 'primary');
    } },
    { name: 'backup', async download({ output }) { backupCalls++; await writeFile(output, 'backup'); } }
  ], { now: () => clock, hedgeAfterMs: 0 });
  assert.equal(await readFile(await route(id, 'mp3', await directory(), signal), 'utf8'), 'backup');
  clock += 16_999;
  await route(id, 'mp3', await directory(), signal);
  assert.deepEqual([primaryCalls, backupCalls], [1, 2]);
  clock++;
  assert.equal(await readFile(await route(id, 'mp3', await directory(), signal), 'utf8'), 'primary');
  assert.deepEqual([primaryCalls, backupCalls], [2, 2]);
});

test('the rolling quota counts admitted attempts and reports the time until another is allowed', async t => {
  const directory = await workspace(t);
  let clock = 5_000;
  let calls = 0;
  const route = createProviderRouter([{ name: 'limited', dailyLimit: 1, formats: ['mp3'], async download({ output }) {
    calls++;
    await writeFile(output, 'valid');
  } }], { now: () => clock });
  await route(id, 'mp3', await directory(), signal);
  await assert.rejects(route(id, 'mp3', await directory(), signal), { status: 429, retryAfter: 86400 });
  await assert.rejects(route(id, 'mp4', await directory(), signal), { status: 503 });
  assert.equal(calls, 1);
  clock += 86_400_000;
  await route(id, 'mp3', await directory(), signal);
  assert.equal(calls, 2);
});

test('an access refusal is terminal, and a cancelled job removes all temporary files', async t => {
  const directory = await workspace(t);
  let refusal = Object.assign(Error('Access denied'), { status: 502, code: 'savetube_access' });
  const ready = Promise.withResolvers();
  let cancelCase = false;
  let calls = 0;
  const route = createProviderRouter([
    { name: 'primary', async download({ output, signal }) {
      if (!cancelCase) throw refusal;
      await writeFile(output, 'partial');
      ready.resolve();
      await delay(2_000, undefined, { signal });
    } },
    { name: 'backup', async download() { calls++; } }
  ], { hedgeAfterMs: 0 });
  await assert.rejects(route(id, 'mp3', await directory(), signal), refusal);
  refusal = Object.assign(Error('Access denied'), { status: 502, code: 'prexzy_file_access' });
  await assert.rejects(route(id, 'mp3', await directory(), signal), refusal);
  refusal = Object.assign(Error('Too long'), { status: 422, code: 'savetube_duration' });
  await assert.rejects(route(id, 'mp3', await directory(), signal), refusal);
  refusal = Object.assign(Error('Too large'), { status: 413, code: 'payload_too_large' });
  await assert.rejects(route(id, 'mp3', await directory(), signal), refusal);
  assert.equal(calls, 0);
  cancelCase = true;
  const controller = new AbortController();
  const cancelDir = await directory();
  const pending = route(id, 'mp3', cancelDir, controller.signal);
  await ready.promise;
  controller.abort(Error('User cancelled'));
  await assert.rejects(pending, /User cancelled/);
  assert.deepEqual(await readdir(cancelDir), []);
  assert.equal(calls, 0);
});

