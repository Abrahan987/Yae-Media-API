import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { mediaStore, MediaError } from '../media.js';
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
    { id: 'tts', nombre: 'Tetas', total: 1 },
    { id: 'coreanas', nombre: 'Coreanas', total: 0 },
    { id: 'hentai', nombre: 'Hentai', total: 0 },
    { id: 'tiktoknsfw', nombre: 'TikTok NSFW', total: 0, tipo: 'video' },
    { id: 'girls', nombre: 'Girls', total: 0 }
  ] });

  for (const category of ['tts', 'TETAS', 'boobs']) {
    const response = await fetch(base + '/nsfw?categoria=' + category);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { categoria: 'tts', ...licensed });
  }

  for (const [query, status, error] of [
    ['COREAN', 404, 'nsfw_empty'],
    ['tiktok', 404, 'nsfw_empty'],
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

test('descarga el video configurado con la lógica de /tt y devuelve el MP4 o su error', async t => {
  const canonical = 'https://www.tiktok.com/@example/video/7700000000000000001';
  const unavailable = 'https://www.tiktok.com/@example/video/7700000000000000002';
  const seen = [];
  const fixture = Buffer.from('contenido mp4 de prueba');
  const store = mediaStore({ async produce(id, format, directory) {
    seen.push([id, format]);
    if (id.endsWith(unavailable)) {
      throw new MediaError(422, 'tiktok_clean_unavailable', 'Formato sin marca no disponible.');
    }
    assert.equal(id, 'social:tiktok:' + canonical);
    const path = join(directory, 'fixture.mp4');
    await writeFile(path, fixture);
    return { path, size: fixture.length };
  } });
  const catalog = loadNsfwCatalog(JSON.stringify({ tiktoknsfw: [canonical + '?lang=es'] }));
  const server = makeServer(store, undefined, undefined, undefined, catalog);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const endpoint = base + '/nsfw?categoria=tiktoknsfw&url=' + encodeURIComponent(unavailable);

  const response = await fetch(endpoint, { headers: { Range: 'bytes=0-3' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'video/mp4');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('accept-ranges'), 'none');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), fixture);

  const publicVideo = await fetch(base + '/tt?url=' + encodeURIComponent(canonical));
  assert.equal(publicVideo.status, 200);
  assert.equal(publicVideo.headers.get('x-yae-cache'), 'HIT');
  await publicVideo.arrayBuffer();
  assert.deepEqual(seen, [['social:tiktok:' + canonical, 'mp4']]);

  catalog.get('tiktoknsfw').tiktoks = [{ url: unavailable }];
  const error = await fetch(endpoint);
  assert.equal(error.status, 422);
  assert.equal((await error.json()).error, 'tiktok_clean_unavailable');
});
