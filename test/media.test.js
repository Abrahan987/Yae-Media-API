import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile, readFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { makeServer } from '../server.js';
import { videoId, publicMediaUrl, mediaStore, MediaError, download } from '../media.js';

const run = promisify(execFile);
const id = 'BaW_jenozKc';
process.env.MEDIA_PROVIDER = 'savetube';
const address = 'https://youtu.be/' + id;

function interruptedBody(prefix, path, onIdle) {
  return new ReadableStream({ start(controller) {
    controller.enqueue(prefix);
    void (async () => {
      const end = performance.now() + 2_000;
      while ((await stat(path).catch(() => null))?.size !== prefix.length) {
        assert.ok(performance.now() < end, 'la pista parcial no llegó al disco');
        await new Promise(setImmediate);
      }
      if (onIdle) onIdle(controller);
      else controller.error(new TypeError('test source socket closed'));
    })().catch(error => controller.error(error));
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

test('interrumpe una pista inactiva antes de las cabeceras sin reenviarla', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'yae-headers-idle-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (new URL(input).pathname === '/api/download') {
      return Response.json({ ok: true, status: 'ready', formats: [
        { ext: 'm4a', hasAudio: true, filesize: 3, downloadUrl: '/api/file/test-audio' }
      ] });
    }
    requests++;
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      started.resolve(options.signal);
    });
  });
  const result = assert.rejects(download(id, 'mp3', dir, new AbortController().signal), { status: 504, code: 'savetube_transfer_idle' });
  const signal = await started.promise;
  t.mock.timers.tick(29_999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await result;
  assert.equal(requests, 1);
});

test('convierte pistas de SaveTube y de Prexzy a MP3 y MP4 con audio', async t => {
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
  let useBackup = false;

  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.origin === 'https://stellarwa.xyz') {
      assert.ok(useBackup);
      assert.equal(url.pathname, '/youtube');
      return new Response(null, { status: 503 });
    }
    if (url.origin === 'https://prexzyapis.com') {
      assert.ok(useBackup);
      assert.equal(url.pathname, '/download/ytdlv3');
      assert.equal(url.searchParams.get('url'), 'https://www.youtube.com/watch?v=' + id);
      return Response.json({ status: true, data: { id, medias: [
        { media_type: 'audio', duration: 1, resource_proxy_url: 'https://garden-proxy.su27.net/proxy?payload=audio' },
        { media_type: 'video', duration: 1, variants: [{ quality: 360, video_ext: 'mp4', video_codec: 'h264',
          video_proxy_url: 'https://garden-proxy.su27.net/proxy?payload=video', video_filesize: videoBytes.length,
          audio_proxy_url: 'https://garden-proxy.su27.net/proxy?payload=audio', audio_filesize: audioBytes.length }] }
      ] } });
    }
    if (url.origin === 'https://garden-proxy.su27.net') {
      assert.ok(useBackup);
      assert.equal(options.redirect, 'error');
      const isVideo = url.searchParams.get('payload') === 'video';
      const file = isVideo ? videoBytes : audioBytes;
      return new Response(file, { headers: { 'Content-Type': isVideo ? 'video/mp4' : 'audio/mp4', 'Content-Length': String(file.length) } });
    }
    assert.equal(url.origin, 'https://savetube.online');
    assert.equal(options.redirect, 'error');
    calls.push(url.pathname);
    if (url.pathname === '/api/download') {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { url: 'https://www.youtube.com/watch?v=' + id });
      if (useBackup) return Response.json({ ok: false, code: 'upstream_error' }, { status: 502 });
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
        const broken = interruptedBody(bytes.subarray(0, audioOffset), join(dir, 'source-audio.bin'),
          interruptAudio === 'idle' ? controller => {
            options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
            t.mock.timers.tick(30_000);
            assert.equal(options.signal.aborted, true);
          } : null);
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

  for (const [format, mode] of [['mp3', 'socket'], ['mp3', 'idle'], ['mp4', null], ['mp3', 'backup'], ['mp4', 'backup']]) {
    useBackup = mode === 'backup';
    process.env.MEDIA_PROVIDER = useBackup ? '' : 'savetube';
    interruptAudio = mode;
    calls.length = 0;
    const timings = {};
    if (mode === 'idle') t.mock.timers.enable({ apis: ['setTimeout'] });
    let media;
    try {
      media = await download(id, format, dir, new AbortController().signal, timings);
    } finally {
      process.env.MEDIA_PROVIDER = 'savetube';
      if (mode === 'idle') t.mock.timers.reset();
    }
    assert.ok(media.size > 0);
    assert.equal(timings.provider, useBackup ? 'prexzy' : 'savetube');
    for (const phase of ['resolve', 'transfer', 'encode']) assert.ok(Number.isFinite(timings[phase]) && timings[phase] >= 0);
    assert.equal(calls[0], '/api/download');
    assert.deepEqual(calls.slice(1).sort(), useBackup ? [] : format === 'mp3' ? [audioRoute, audioRoute] : [audioRoute, videoRoute]);
    const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', media.path]);
    const codecs = JSON.parse(probe.stdout).streams.map(stream => stream.codec_name);
    assert.deepEqual(codecs.sort(), format === 'mp3' ? ['mp3'] : ['aac', 'h264']);
    await rm(media.path, { force: true });
  }
});
