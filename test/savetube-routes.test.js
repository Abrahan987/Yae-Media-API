import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { catalogResolver } from '../catalog.js';
import { mediaStore } from '../media.js';
import { resolveSaveTube } from '../savetube.js';
import { makeServer } from '../server.js';

const id = 'a1b2c3d4e5f';
process.env.MEDIA_PROVIDER = 'savetube';
const shortened = encodeURIComponent(`https://youtu.be/${id}?si=shared`);
const canonical = encodeURIComponent(`https://www.youtube.com/watch?v=${id}`);

async function request(server, path, { method = 'GET', headers = {} } = {}) {
  const chunks = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); }
  });
  const req = new IncomingMessage(socket);
  req.url = path;
  req.method = method;
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.headers = headers;
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(socket);
  const finished = once(res, 'finish');
  server.emit('request', req, res);
  await finished;
  const wire = Buffer.concat(chunks);
  return { status: res.statusCode, headers: res.getHeaders(), body: wire.subarray(wire.indexOf('\r\n\r\n') + 4).toString() };
}

test('YouTube usa SaveTube por defecto para MP3 y MP4 sin clave', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 429, headers: { 'Retry-After': '42' }
  }));
  const store = mediaStore();
  t.after(() => store.close());
  const server = makeServer(store, catalogResolver([]));
  for (const path of [`/mp3?url=${shortened}`, `/dl/ytmp4?url=${canonical}`, `/play?q=${shortened}`]) {
    const result = await request(server, path);
    assert.equal(result.status, 429);
    assert.equal(result.headers['retry-after'], '42');
    assert.match(result.headers['server-timing'], /^prepare;dur=\d+\.\d, resolve;dur=\d+\.\d$/);
    assert.equal(JSON.parse(result.body).error, 'savetube_rate_limited');
  }
  assert.equal(upstream.mock.callCount(), 3);
  for (const { arguments: [url, options] } of upstream.mock.calls) {
    assert.equal(String(url), 'https://savetube.online/api/download');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { url: `https://www.youtube.com/watch?v=${id}` });
  }
});

test('Alias de YouTube comparten caché y rangos sin afectar otros orígenes', async t => {
  const produced = [];
  const store = mediaStore({ async produce(source, format, directory) {
    produced.push([source, format]);
    const path = join(directory, `media.${format}`);
    const body = `${source}:${format}`;
    await writeFile(path, body);
    return { path, size: Buffer.byteLength(body) };
  } });
  t.after(() => store.close());
  const server = makeServer(store, catalogResolver(['Yae Prueba.mp3']));
  const [audio, shared] = await Promise.all([
    request(server, `/mp3?url=${shortened}`),
    request(server, `/dl/ytmp3?url=${canonical}`)
  ]);
  assert.equal(audio.status, 200);
  assert.equal(audio.body, `${id}:mp3`);
  assert.equal(audio.headers['x-yae-cache'], 'MISS');
  assert.match(audio.headers['server-timing'], /^prepare;dur=\d+\.\d$/);
  assert.equal(shared.body, audio.body);
  assert.equal(shared.headers['x-yae-cache'], 'SHARED');
  const alias = await request(server, `/dl/ytmp3?url=${canonical}&provider=savetube`, { headers: { range: 'bytes=0-3' } });
  assert.equal(alias.status, 206);
  assert.equal(alias.headers['x-yae-cache'], 'HIT');
  assert.equal(alias.headers['content-range'], `bytes 0-3/${audio.body.length}`);
  assert.equal(alias.body, id.slice(0, 4));
  const video = await request(server, `/mp4?url=${shortened}`, { method: 'HEAD' });
  assert.equal(video.status, 200);
  assert.equal(video.headers['content-type'], 'video/mp4');
  assert.equal(video.body, '');
  assert.equal((await request(server, '/play?q=Tema%20nuevo')).body, 'search:tema nuevo:mp3');
  assert.equal((await request(server, '/play?q=Yae%20Prueba')).body, 'catalog:Yae Prueba.mp3:mp3');
  const direct = 'https://raw.githubusercontent.com/example/project/main/sample.mp4';
  assert.equal((await request(server, '/mp4?url=' + encodeURIComponent(direct + '#alias'))).body, `${direct}:mp4`);
  assert.equal((await request(server, '/mp4?url=https%3A%2F%2Fexample.org%2Fsample.mp4')).status, 400);
  assert.deepEqual(produced, [[id, 'mp3'], [id, 'mp4'], ['search:tema nuevo', 'mp3'],
    ['catalog:Yae Prueba.mp3', 'mp3'], [direct, 'mp4']]);
});

test('una descarga lenta libera su worker y devuelve el límite de preparación', async t => {
  let calls = 0;
  const store = mediaStore({ workers: 1, timeoutMs: 100, async produce(_source, _format, directory, signal) {
    if (++calls === 1) await delay(10_000, undefined, { signal });
    const path = join(directory, 'media.mp3');
    await writeFile(path, 'ID3');
    return { path, size: 3 };
  } });
  t.after(() => store.close());
  const server = makeServer(store, catalogResolver([]));
  const slow = await request(server, `/mp3?url=${shortened}`);
  assert.equal(slow.status, 504);
  assert.equal(JSON.parse(slow.body).error, 'timeout');
  assert.match(slow.headers['server-timing'], /^prepare;dur=\d+\.\d$/);
  const retry = await request(server, `/mp3?url=${shortened}`);
  assert.equal(retry.status, 200);
  assert.equal(retry.headers['x-yae-cache'], 'MISS');
});

test('SaveTube prioriza una pista H.264 que se puede empaquetar sin recodificar', async () => {
  const formats = [
    { ext: 'webm', vcodec: 'vp9', height: 480, hasVideo: true, filesize: 4000, downloadUrl: '/api/file/vp9' },
    { ext: 'mp4', vcodec: 'avc1.4d401e', height: 360, hasVideo: true, filesize: 3500, downloadUrl: '/api/file/h264' },
    { ext: 'm4a', hasAudio: true, filesize: 2000, downloadUrl: '/api/file/aac' }
  ];
  const result = await resolveSaveTube(id, 'mp4', undefined, {
    fetchImpl: async () => Response.json({ ok: true, status: 'ready', formats })
  });
  assert.equal(result.video.url.pathname, '/api/file/h264');
  assert.equal(result.audio.url.pathname, '/api/file/aac');
});

test('SaveTube reduce la transferencia de videos pesados sin bajar de 360p', async () => {
  const mib = 1024 ** 2;
  const formats = [
    { ext: 'mp4', vcodec: 'avc1', height: 480, hasVideo: true, filesize: 26 * mib, downloadUrl: '/api/file/hd' },
    { ext: 'mp4', vcodec: 'avc1', height: 360, hasVideo: true, filesize: 15 * mib, downloadUrl: '/api/file/sd' },
    { ext: 'mp4', vcodec: 'avc1', height: 240, hasVideo: true, filesize: 3 * mib, downloadUrl: '/api/file/low' },
    { ext: 'm4a', hasAudio: true, filesize: 4 * mib, downloadUrl: '/api/file/aac' }
  ];
  const fetchImpl = async () => Response.json({ ok: true, status: 'ready', formats });
  const heavy = await resolveSaveTube(id, 'mp4', undefined, { fetchImpl });
  assert.equal(heavy.video.url.pathname, '/api/file/sd');
  formats[0].filesize = 6 * mib;
  formats[1].filesize = 3 * mib;
  const small = await resolveSaveTube(id, 'mp4', undefined, { fetchImpl });
  assert.equal(small.video.url.pathname, '/api/file/hd');
});

test('SaveTube usa el video combinado más liviano cuando falta audio separado', async () => {
  const formats = [
    { ext: 'mp4', hasAudio: true, hasVideo: true, filesize: 9000, downloadUrl: '/api/file/larger' },
    { ext: 'mp4', hasAudio: true, hasVideo: true, filesize: 3000, downloadUrl: '/api/file/smaller' },
    { ext: 'mp4', hasAudio: true, hasVideo: true, downloadUrl: '/api/file/unknown' }
  ];
  const result = await resolveSaveTube(id, 'mp3', undefined, {
    fetchImpl: async () => Response.json({ ok: true, status: 'ready', formats })
  });
  assert.equal(result.audio.url.pathname, '/api/file/smaller');
});
