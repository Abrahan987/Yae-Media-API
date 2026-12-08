import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { MediaError, withAnonymousYoutubeFallback } from '../media.js';

const videoId = 'HOfdboHvshg';
const active = new AbortController().signal;

test('try yt-dlp after SaveTube fails to deliver a public file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'yae-anonymous-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const recording = join(directory, 'sample.mp3');
  await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.25',
    '-c:a', 'libmp3lame', '-b:a', '128k', recording]);
  const timings = {};
  let calls = 0;
  const download = withAnonymousYoutubeFallback(
    async () => { throw new MediaError(502, 'savetube_download', 'Archivo temporal indisponible'); },
    async args => {
      calls++;
      assert.equal(args.id, videoId);
      assert.equal(args.format, 'mp3');
      assert.equal(args.signal, active);
      assert.equal(args.timings, timings);
      await copyFile(recording, args.output);
    }
  );
  const file = await download(videoId, 'mp3', directory, active, timings);
  assert.equal(calls, 1);
  assert.equal(timings.provider, 'yt-dlp');
  assert.deepEqual(await readFile(file), await readFile(recording));
});

test('do not run yt-dlp for a refusal, upstream limit, or cancelled request', async () => {
  let primaryError;
  const download = withAnonymousYoutubeFallback(
    async () => { throw primaryError; },
    () => assert.fail('The fallback must not be called')
  );
  for (const [status, code] of [[429, 'savetube_download'], [502, 'savetube_file_access'],
    [502, 'prexzy_access'], [413, 'savetube_too_large'], [422, 'savetube_duration']]) {
    primaryError = new MediaError(status, code, 'Error de prueba');
    await assert.rejects(download(videoId, 'mp3', '.', active, {}), error => error === primaryError);
  }
  primaryError = new MediaError(502, 'savetube_download', 'Archivo temporal indisponible');
  const controller = new AbortController();
  const cancelled = new Error('cliente desconectado');
  controller.abort(cancelled);
  await assert.rejects(download(videoId, 'mp3', '.', controller.signal, {}), error => error === cancelled);
});

test('honor yt-dlp rate limits while keeping the primary providers available', async () => {
  let primaryWorks = false;
  let fallbackCalls = 0;
  const download = withAnonymousYoutubeFallback(
    async () => {
      if (primaryWorks) return 'primary.mp3';
      throw new MediaError(502, 'savetube_download', 'Archivo temporal indisponible');
    },
    async () => {
      fallbackCalls++;
      throw Object.assign(Error('limite de YouTube'), { status: 429, code: 'ytdlp_rate_limit', retryAfter: 60 });
    }
  );
  await assert.rejects(download(videoId, 'mp3', '.', active, {}), { status: 429, retryAfter: 60 });
  await assert.rejects(download(videoId, 'mp3', '.', active, {}), { status: 429, code: 'ytdlp_rate_limit' });
  primaryWorks = true;
  assert.equal(await download(videoId, 'mp3', '.', active, {}), 'primary.mp3');
  assert.equal(fallbackCalls, 1);
});
