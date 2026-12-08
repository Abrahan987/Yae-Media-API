import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { reactionCatalog } from '../reactions.js';
import { makeServer } from '../server.js';

test('las herramientas publicadas sirven PNG y JSON y validan parámetros ambiguos', async t => {
  const server = makeServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  const emojiParams = new URLSearchParams({ emoji1: '😺', emoji2: '✨' });
  const result = await fetch(base + '/tools/emojimix?' + emojiParams);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('content-type'), 'image/png');
  assert.equal(result.headers.get('x-yae-attribution'), 'OpenMoji; CC BY-SA 4.0');
  const png = Buffer.from(await result.arrayBuffer());
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
  const head = await fetch(base + '/tools/emojimix?' + emojiParams, { method: 'HEAD' });
  assert.equal(head.headers.get('x-yae-cache'), 'HIT');
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  const country = await fetch(base + '/tools/country?' + new URLSearchParams({ country: 'México' }));
  assert.equal(country.status, 200);
  assert.equal((await country.json()).iso2, 'MX');
  for (const path of ['/tools/country?country=CO&name=MX', '/tools/npmjs', '/search/yt?query=']) {
    const invalid = await fetch(base + path);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error, 'invalid_parameter');
  }
});

test('la ruta de interacciones acepta nombres con tildes y espacios y conserva los alias', async t => {
  const server = makeServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const list = await (await fetch(base + '/sfw/interaction?inter=list')).json();
  assert.ok(list.interacciones.includes('angry'));
  assert.ok(list.interacciones.includes('enojo'));
  for (const [inter, category] of [
    ['  AnGrY  ', 'enojo'], ['Alegría', 'alegria'], ['alegri\u0301a', 'alegria'],
    ['PUÑETAZO', 'punetazo'], ['chocar   los cinco', 'chocar-los-cinco'], ['Hacer puchero', 'puchero']
  ]) {
    const clip = await fetch(base + '/sfw/interaction?' + new URLSearchParams({ inter }), {
      headers: { Range: 'bytes=0-1023' }
    });
    assert.equal(clip.status, 206, inter);
    assert.equal(clip.headers.get('content-type'), 'video/mp4');
    assert.equal(clip.headers.get('cache-control'), 'no-store');
    const filename = clip.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1];
    assert.ok(reactionCatalog.byId.get(category).videos.some(url => new URL(url).pathname.endsWith('/' + filename)), inter);
    assert.equal((await clip.arrayBuffer()).byteLength, 1024);
  }
  const invalid = await fetch(base + '/sfw/interaction?inter=desconocido');
  assert.equal(invalid.status, 404);
  assert.equal((await invalid.json()).error, 'category_not_found');
});
