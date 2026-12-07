import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { catalogResolver } from '../catalog.js';
import { mediaStore } from '../media.js';
import { makeServer } from '../server.js';

const id = 'a1b2c3d4e5f';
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
  const audio = await request(server, `/mp3?url=${shortened}`);
  assert.equal(audio.status, 200);
  assert.equal(audio.body, `${id}:mp3`);
  const alias = await request(server, `/dl/ytmp3?url=${canonical}&provider=savetube`, { headers: { range: 'bytes=0-3' } });
  assert.equal(alias.status, 206);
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
