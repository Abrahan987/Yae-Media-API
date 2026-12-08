import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { loadNsfwCatalog } from '../nsfw.js';
import { makeServer } from '../server.js';

test('lista las categorías +18 y devuelve un enlace autorizado de la categoría solicitada', async t => {
  const licensed = { imagen: 'https://example.com/licensed.webp', credito: 'Colección de prueba' };
  const catalog = loadNsfwCatalog(JSON.stringify({
    tts: [licensed.imagen, 'http://example.com/insecure.webp', 'https://user:pass@example.com/private.webp', licensed],
    coreanas: [],
    girls: []
  }));
  const server = makeServer(undefined, undefined, undefined, undefined, catalog);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  const list = await fetch(base + '/nsfw');
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await list.json(), { categorias: [
    { id: 'tts', nombre: 'TTS', total: 1 },
    { id: 'coreanas', nombre: 'Coreanas', total: 0 },
    { id: 'girls', nombre: 'Girls', total: 0 }
  ] });

  for (const category of ['tts', 'TETAS', 'boobs']) {
    const response = await fetch(base + '/nsfw?categoria=' + category);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { categoria: 'tts', ...licensed });
  }

  for (const [query, status, error] of [
    ['COREAN', 404, 'nsfw_empty'],
    ['desconocida', 404, 'nsfw_category'],
    ['', 400, 'invalid_parameter'],
    ['girls&categoria=tts', 400, 'invalid_parameter']
  ]) {
    const response = await fetch(base + '/nsfw?categoria=' + query);
    assert.equal(response.status, status);
    assert.equal((await response.json()).error, error);
  }

  const manifest = await (await fetch(base + '/?format=json')).json();
  assert.equal(manifest.nsfw, '/nsfw');
});
