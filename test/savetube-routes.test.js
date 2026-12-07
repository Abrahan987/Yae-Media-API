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

test('SaveTube protege la selección y aísla caché y respuestas de Yae', async t => {
  const produced = [];
  const store = mediaStore({ async produce(id, format, directory) {
    produced.push([id, format]);
    const path = join(directory, `media.${format}`);
    const body = `${id}:${format}`;
    await writeFile(path, body);
    return { path, size: Buffer.byteLength(body) };
  } });
  t.after(() => store.close());

  const resolve = catalogResolver(['Yae Prueba.mp3']);
  const key = 'local-test-key-save-tube-only';
  const previous = process.env.SAVETUBE_ACCESS_KEY;
  let disabled;
  let enabled;
  try {
    delete process.env.SAVETUBE_ACCESS_KEY;
    disabled = makeServer(store, resolve);
    process.env.SAVETUBE_ACCESS_KEY = key;
    enabled = makeServer(store, resolve);
  } finally {
    if (previous === undefined) delete process.env.SAVETUBE_ACCESS_KEY;
    else process.env.SAVETUBE_ACCESS_KEY = previous;
  }

  const id = 'a1b2c3d4e5f';
  const video = encodeURIComponent(`https://youtu.be/${id}`);
  const selected = `/mp3?url=${video}&provider=savetube`;
  const headers = { 'x-yae-savetube-key': key };
  const unavailable = await request(disabled, selected, { headers });
  assert.equal(unavailable.status, 503);
  assert.equal(JSON.parse(unavailable.body).error, 'savetube_disabled');
  for (const incorrect of [{}, { 'x-yae-savetube-key': 'wrong' }]) {
    const denied = await request(enabled, selected, { headers: incorrect });
    assert.equal(denied.status, 401);
    assert.equal(JSON.parse(denied.body).error, 'savetube_unauthorized');
  }
  assert.deepEqual(produced, []);

  const normal = await request(enabled, `/mp3?url=${video}`);
  assert.equal(normal.status, 200);
  assert.equal(normal.headers['cache-control'], 'public, max-age=600');
  assert.equal(normal.body, `${id}:mp3`);
  const protectedAudio = await request(enabled, `/dl/ytmp3?url=${video}&provider=savetube`, { headers });
  assert.equal(protectedAudio.status, 200);
  assert.equal(protectedAudio.headers['cache-control'], 'private, no-store');
  assert.equal(protectedAudio.body, `savetube:${id}:mp3`);

  const range = await request(enabled, selected, { headers: { ...headers, range: 'bytes=0-7' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers['cache-control'], 'private, no-store');
  assert.equal(range.headers['content-range'], `bytes 0-7/${protectedAudio.body.length}`);
  assert.equal(range.body, 'savetube');
  const videoHead = await request(enabled, `/dl/ytmp4?url=${video}&provider=savetube`, { method: 'HEAD', headers });
  assert.equal(videoHead.status, 200);
  assert.equal(videoHead.headers['cache-control'], 'private, no-store');
  assert.equal(videoHead.headers['content-type'], 'video/mp4');
  assert.equal(videoHead.body, '');

  const play = q => request(enabled, `/play?q=${encodeURIComponent(q)}&provider=savetube`, { headers });
  assert.equal((await play(`https://youtu.be/${id}`)).body, `savetube:${id}:mp3`);
  assert.equal((await play('Tema nuevo')).body, 'savetube:search:tema nuevo:mp3');
  assert.equal((await play('Yae Prueba')).body, 'catalog:Yae Prueba.mp3:mp3');
  assert.deepEqual(produced, [
    [id, 'mp3'], [`savetube:${id}`, 'mp3'], [`savetube:${id}`, 'mp4'],
    ['savetube:search:tema nuevo', 'mp3'], ['catalog:Yae Prueba.mp3', 'mp3']
  ]);
});
