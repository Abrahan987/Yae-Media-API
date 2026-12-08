import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { download } from '../media.js';

const exec = promisify(execFile);
const id = 'HOfdboHvshg';
const publicVideo = 'https://www.youtube.com/watch?v=' + id;

function useDefaultProvider(t) {
  const saved = process.env.MEDIA_PROVIDER;
  delete process.env.MEDIA_PROVIDER;
  t.after(() => {
    if (saved === undefined) delete process.env.MEDIA_PROVIDER;
    else process.env.MEDIA_PROVIDER = saved;
  });
}

test('Stellar entrega el MP4 y Yae convierte a MP3 real incluso si el origen envía AAC', async t => {
  useDefaultProvider(t);
  const folder = await mkdtemp(join(tmpdir(), 'yae-stellar-media-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const fixture = join(folder, 'stellar.mp4');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x90:r=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '0.5', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', fixture], { windowsHide: true });
  const bytes = await readFile(fixture);
  const hits = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://stellarwa.xyz');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Referer, 'https://stellarwa.xyz/youtube');
    assert.equal(options.headers['User-Agent'], 'Mozilla/5.0');
    assert.equal(options.headers.Cookie, undefined);
    assert.equal(options.headers.Authorization, undefined);
    hits.push(url.pathname === '/youtube/search' ? 'search' : url.searchParams.get('format'));
    if (url.pathname === '/youtube/search') {
      assert.equal(url.searchParams.get('query'), 'Blender Sintel');
      return Response.json({ status: true, result: [{ title: 'Sintel Trailer', url: publicVideo }] });
    }
    assert.equal(url.pathname, '/youtube');
    assert.equal(url.searchParams.get('url'), publicVideo);
    const type = url.searchParams.get('format') === 'mp3' ? 'audio/mp4' : 'video/mp4';
    return new Response(bytes, { headers: { 'Content-Type': type, 'Content-Length': String(bytes.length) } });
  });
  const audioTiming = {};
  const audio = await download('search:Blender Sintel', 'mp3', folder, new AbortController().signal, audioTiming);
  assert.equal(audioTiming.provider, 'stellar');
  const videoTiming = {};
  const video = await download(id, 'mp4', folder, new AbortController().signal, videoTiming);
  assert.equal(videoTiming.provider, 'stellar');
  assert.deepEqual(hits, ['search', 'mp3', 'mp4']);
  for (const [file, expected] of [[audio, ['mp3']], [video, ['h264', 'aac']]]) {
    const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries',
      'stream=codec_name', '-of', 'json', file.path]);
    assert.deepEqual(JSON.parse(stdout).streams.map(stream => stream.codec_name), expected);
  }
});

test('un rechazo de Stellar o un 429 se devuelve sin llamar a otro proveedor', async t => {
  useDefaultProvider(t);
  const folder = await mkdtemp(join(tmpdir(), 'yae-stellar-errors-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  t.mock.method(console, 'warn', () => {});
  let status;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', input => {
    calls++;
    assert.equal(new URL(input).origin, 'https://stellarwa.xyz');
    return Promise.resolve(Response.json({ status: false }, { status, headers: { 'Retry-After': '17' } }));
  });
  status = 403;
  await assert.rejects(download(id, 'mp3', folder, new AbortController().signal), { code: 'stellar_file_access' });
  status = 429;
  await assert.rejects(download(id, 'mp4', folder, new AbortController().signal), { status: 429, retryAfter: 17 });
  await assert.rejects(download(id, 'mp4', folder, new AbortController().signal), { status: 429, code: 'stellar_rate_limited' });
  assert.equal(calls, 2);
});
