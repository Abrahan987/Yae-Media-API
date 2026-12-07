import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile, readFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { makeServer } from '../server.js';
import { videoId, publicMediaUrl, mediaStore, MediaError, download } from '../media.js';

const run = promisify(execFile);
const id = 'BaW_jenozKc';
const address = 'https://youtu.be/' + id;

function interruptedBody(prefix, path) {
  return new ReadableStream({ async start(controller) {
    controller.enqueue(prefix);
    for (let attempt = 0; attempt < 100; attempt++) {
      const size = (await stat(path).catch(() => null))?.size;
      if (size === prefix.length) break;
      await delay(10);
    }
    controller.error(new TypeError('test source socket closed'));
  } });
}

async function serve(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('normaliza enlaces de videos y rechaza destinos ajenos', () => {
  for (const url of [address, 'https://music.youtube.com/watch?v=' + id, 'https://youtube.com/shorts/' + id]) {
    assert.equal(videoId(url), id);
  }
  for (const url of [null, 'https://example.org/watch?v=' + id, 'https://youtube.com@localhost/' + id, 'https://www.youtube.com/playlist?list=123', 'file:///watch?v=' + id]) {
    assert.equal(videoId(url), null);
  }
});

test('acepta archivos públicos de los hosts admitidos', () => {
  const file = 'https://raw.githubusercontent.com/example/project/main/clip.mp4';
  assert.equal(publicMediaUrl(file + '#ejemplo'), file);
  for (const url of ['http://raw.githubusercontent.com/a.mp4', 'https://localhost/clip.mp4', file + '.html', 'https://raw.githubusercontent.com.ejemplo.com/a.mp4']) {
    assert.equal(publicMediaUrl(url), null);
  }
});

test('archivos binarios, caché compartida, capacidad, rangos y errores', async t => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const bytes = Buffer.from([0x49, 0x44, 0x33, 0, 1, 2, 3, 4]);
  let calls = 0;
  const store = mediaStore({ workers: 1, async produce(video, format, dir) {
    calls++;
    started.resolve();
    await gate.promise;
    if (video !== id) throw new MediaError(502, 'upstream_error', 'Origen no disponible.');
    const path = join(dir, 'media.' + format);
    await writeFile(path, bytes);
    return { path, size: bytes.length };
  } });
  const base = await serve(t, makeServer(store));
  const query = '?url=' + encodeURIComponent(address);
  assert.equal((await fetch(base + '/health')).status, 200);
  assert.equal((await fetch(base + '/mp3?url=no')).status, 400);
  const pending = fetch(base + '/mp3' + query);
  await started.promise;
  const duplicate = fetch(base + '/dl/ytmp3' + query);
  const busy = await fetch(base + '/mp4' + query);
  assert.equal(busy.status, 503);
  assert.ok(busy.headers.get('retry-after'));
  gate.resolve();
  for (const result of await Promise.all([pending, duplicate])) {
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-type'), 'audio/mpeg');
    assert.match(result.headers.get('content-disposition'), /\.mp3"/);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
  }
  const range = await fetch(base + '/mp3' + query, { headers: { Range: 'bytes=1-3' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 1-3/8');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(1, 4));
  assert.equal((await fetch(base + '/mp3' + query, { headers: { Range: 'bytes=100-' } })).status, 416);
  assert.equal(calls, 1);
  const head = await fetch(base + '/dl/ytmp4' + query, { method: 'HEAD' });
  assert.equal(head.headers.get('content-type'), 'video/mp4');
  assert.equal(await head.text(), '');
  assert.equal(calls, 2);
  const failed = await fetch(base + '/mp3?url=https://youtu.be/xxxxxxxxxxx');
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).error, 'upstream_error');
  await fetch(base + '/mp3?url=https://youtu.be/xxxxxxxxxxx');
  assert.equal(calls, 4);
});

test('distingue rechazos, archivos temporales y rangos parciales de SaveTube', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'yae-status-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const warnings = t.mock.method(console, 'warn', () => {});
  const cases = [
    [401, 502, 'savetube_file_access'],
    [403, 502, 'savetube_file_access'],
    [404, 502, 'savetube_file_unavailable'],
    [410, 502, 'savetube_file_unavailable'],
    [429, 429, 'savetube_download', { 'Retry-After': '27' }],
    [502, 502, 'savetube_download'],
    [206, 502, 'savetube_incomplete', { 'Content-Range': 'bytes 0-2/6', 'Content-Length': '3' }],
    [206, 502, 'savetube_incomplete', { 'Content-Range': 'bytes 0-2/3', 'Content-Length': '4' }]
  ];
  let status;
  let headers;
  t.mock.method(globalThis, 'fetch', async input => {
    if (new URL(input).pathname === '/api/download') {
      return Response.json({ ok: true, status: 'ready', formats: [
        { ext: 'm4a', hasAudio: true, filesize: 3, downloadUrl: '/api/file/test-audio' }
      ] });
    }
    return new Response('abc', { status, headers });
  });
  for (const [upstream, expectedStatus, code, responseHeaders] of cases) {
    status = upstream;
    headers = responseHeaders;
    await assert.rejects(download(id, 'mp3', dir, new AbortController().signal), error =>
      error.status === expectedStatus && error.code === code && (status !== 429 || error.retryAfter === 27));
  }
  const logged = warnings.mock.calls.map(call => call.arguments);
  assert.deepEqual(logged, cases.slice(0, -1).map(([upstream]) => ['savetube-file-status', upstream]));
});

test('convierte audio de SaveTube a MP3 y reúne pistas separadas en un MP4', async t => {
  for (const binary of ['ffmpeg', 'ffprobe']) {
    try { await run(binary, ['-version']); }
    catch (error) {
      if (error.code !== 'ENOENT' || process.env.REQUIRE_MEDIA_TOOLS) throw error;
      return t.skip('Requiere ' + binary);
    }
  }
  const dir = await mkdtemp(join(tmpdir(), 'yae-prueba-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const videoPath = join(dir, 'video-only.mp4');
  const audioPath = join(dir, 'audio-only.m4a');
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=160x90:r=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-map', '0:v:0', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath,
    '-map', '1:a:0', '-t', '1', '-c:a', 'aac', audioPath]);
  const [videoBytes, audioBytes] = await Promise.all([readFile(videoPath), readFile(audioPath)]);
  const videoRoute = '/api/file/test-video';
  const audioRoute = '/api/file/test-audio';
  const calls = [];
  const audioOffset = Math.floor(audioBytes.length / 2);
  const audioTag = '"test-immutable-track"';
  let interruptAudio;

  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://savetube.online');
    assert.equal(options.redirect, 'error');
    calls.push(url.pathname);
    if (url.pathname === '/api/download') {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { url: 'https://www.youtube.com/watch?v=' + id });
      return Response.json({ ok: true, status: 'ready', formats: [
        { ext: 'mp4', vcodec: 'avc1', height: 90, hasVideo: true, hasAudio: false,
          filesize: videoBytes.length, downloadUrl: videoRoute },
        { ext: 'm4a', hasVideo: false, hasAudio: true, filesize: audioBytes.length, downloadUrl: audioRoute }
      ] });
    }
    assert.ok(url.pathname === videoRoute || url.pathname === audioRoute, 'ruta de medios inesperada');
    const video = url.pathname === videoRoute;
    const bytes = video ? videoBytes : audioBytes;
    const headers = { 'Content-Type': video ? 'video/mp4' : 'audio/mp4', 'Content-Length': String(bytes.length) };
    if (!video && interruptAudio) {
      headers.ETag = audioTag;
      if (!options.headers.Range) {
        const broken = interruptedBody(bytes.subarray(0, audioOffset), join(dir, 'source-audio.bin'));
        return new Response(broken, { headers });
      }
      assert.equal(options.headers.Range, `bytes=${audioOffset}-`);
      assert.equal(options.headers['If-Range'], audioTag);
      assert.equal(options.headers['Accept-Encoding'], 'identity');
      headers['Content-Range'] = `bytes ${audioOffset}-${bytes.length - 1}/${bytes.length}`;
      headers['Content-Length'] = String(bytes.length - audioOffset);
      return new Response(bytes.subarray(audioOffset), { status: 206, headers });
    }
    if (!video) headers['Content-Range'] = `bytes 0-${bytes.length - 1}/${bytes.length}`;
    return new Response(bytes, { status: video ? 200 : 206, headers });
  });

  for (const format of ['mp3', 'mp4']) {
    interruptAudio = format === 'mp3';
    calls.length = 0;
    const timings = {};
    const media = await download(id, format, dir, new AbortController().signal, timings);
    assert.ok(media.size > 0);
    assert.deepEqual(Object.keys(timings), ['resolve', 'transfer', 'encode']);
    for (const duration of Object.values(timings)) assert.ok(Number.isFinite(duration) && duration >= 0);
    assert.equal(calls[0], '/api/download');
    assert.deepEqual(calls.slice(1).sort(), format === 'mp3' ? [audioRoute, audioRoute] : [audioRoute, videoRoute]);
    const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', media.path]);
    const codecs = JSON.parse(probe.stdout).streams.map(stream => stream.codec_name);
    assert.deepEqual(codecs.sort(), format === 'mp3' ? ['mp3'] : ['aac', 'h264']);
  }
});
