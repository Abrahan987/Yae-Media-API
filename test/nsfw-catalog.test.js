import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadNsfwCatalog, nsfwCategoryId } from '../nsfw.js';

test('conserva el identificador tts y admite imágenes en ambas claves de configuración', () => {
  const image = 'https://example.com/authorized.webp';
  const other = 'https://example.com/fixture.png';
  const catalog = loadNsfwCatalog(JSON.stringify({
    tetas: [image, 'http://example.com/insecure.webp'],
    tts: [{ imagen: image, credito: ' Colección de prueba ' }, 'https://user:pass@example.com/hidden.webp'],
    coreanas: [other],
    hentai: [image],
    girls: [other]
  }));

  assert.deepEqual([...catalog.keys()], ['tts', 'coreanas', 'hentai', 'tiktoknsfw', 'girls']);
  for (const alias of ['tts', ' TETAS ', 'boobs']) assert.equal(nsfwCategoryId(alias), 'tts');
  assert.equal(nsfwCategoryId('corean'), 'coreanas');
  assert.equal(nsfwCategoryId('chicas'), 'girls');
  assert.deepEqual(catalog.get('tts'), { id: 'tts', nombre: 'Tetas', imagenes: [
    { imagen: image, credito: 'Colección de prueba' }
  ] });
  assert.deepEqual(catalog.get('coreanas').imagenes, [{ imagen: other }]);
  assert.deepEqual(catalog.get('hentai').imagenes, [{ imagen: image }]);
  assert.deepEqual(catalog.get('girls').imagenes, [{ imagen: other }]);
});

test('normaliza los enlaces de TikTok en la configuración sin resolverlos por red', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('La carga del catálogo no debe consultar la red.');
  });
  const video = 'https://www.tiktok.com/@fixture/video/123456789012345';
  const short = 'https://vm.tiktok.com/ZTestCode/';
  const catalog = loadNsfwCatalog(JSON.stringify({
    tiktok: [video + '?from=example', 'https://www.tiktok.com.evil.example/@fixture/video/123456789012345'],
    tiktoknsfw: [
      { url: video.replace('www.', 'm.'), credito: ' Colección de prueba ' },
      short + '?from=example',
      'http://www.tiktok.com/@fixture/video/123456789012345',
      'https://user:pass@www.tiktok.com/@fixture/video/123456789012345',
      'https://www.tiktok.com:8080/@fixture/video/123456789012345',
      'https://www.tiktok.com/@fixture',
      'https://example.com/not-a-tiktok.mp4',
      { imagen: 'https://example.com/not-an-image.webp' }
    ]
  }));

  assert.equal(nsfwCategoryId(' TIKTOK '), 'tiktoknsfw');
  assert.deepEqual(catalog.get('tiktoknsfw'), {
    id: 'tiktoknsfw', nombre: 'TikTok NSFW', imagenes: [],
    tiktoks: [{ url: video, credito: 'Colección de prueba' }, { url: short }]
  });
  assert.deepEqual(loadNsfwCatalog('{}').get('tiktoknsfw').tiktoks, []);
  assert.equal(fetch.mock.callCount(), 0);
});
