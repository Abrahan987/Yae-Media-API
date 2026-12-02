import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { catalogResolver } from '../catalog.js';
import { makeServer } from '../server.js';
import { mediaStore } from '../media.js';

test('coincidencias del catálogo, ambigüedad, URLs y búsqueda por título', () => {
  const resolve = catalogResolver(['Yae - Prueba.wav', 'Otra banda - Prueba.mp3']);
  assert.equal(resolve('pruéba YAE'), 'catalog:Yae - Prueba.wav');
  assert.throws(() => resolve('prueba'), { code: 'ambiguous_query' });
  assert.throws(() => resolve('  '), { code: 'invalid_query' });
  assert.equal(resolve(' Kaleth   Morales De Millón a Cero '), 'search:kaleth morales de millón a cero');
  assert.equal(resolve('https://youtu.be/a3mPFsYMqcU'), 'a3mPFsYMqcU');
});

test('el endpoint entrega binario por nombre y mantiene el nombre solicitado', async t => {
  const requests = [];
  const store = mediaStore({ async produce(id, format, directory) {
    requests.push([id, format]);
    const path = join(directory, 'test.mp3');
    await writeFile(path, 'ID3abc');
    return { path, size: 6 };
  } });
  const server = makeServer(store, catalogResolver(['Yae - Prueba.wav']));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const q of ['Yae Prueba', 'Una canción distinta']) {
    const res = await fetch(base + '/play?q=' + encodeURIComponent(q));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'audio/mpeg');
    assert.equal(await res.text(), 'ID3abc');
  }
  assert.equal((await fetch(base + '/play')).status, 400);
  assert.deepEqual(requests, [['catalog:Yae - Prueba.wav', 'mp3'], ['search:una canción distinta', 'mp3']]);
});
