import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { mediaStore } from '../media.js';
import { makeServer } from '../server.js';
import { parseSocialVideo, resolveSocialVideo, socialMediaKey } from '../social-urls.js';

const links = [
  ['ig', 'instagram', 'https://instagram.com/reel/ABC12345/?igsh=tracking', 'https://www.instagram.com/reel/ABC12345/'],
  ['fb', 'facebook', 'https://m.facebook.com/page/videos/430000012345?mibextid=tracking', 'https://www.facebook.com/watch/?v=430000012345'],
  ['tt', 'tiktok', 'https://m.tiktok.com/@reel.demo/video/7600000012345678900?lang=es', 'https://www.tiktok.com/@reel.demo/video/7600000012345678900']
];

test('normaliza enlaces de videos y rechaza destinos ajenos', () => {
  for (const [, platform, input, expected] of links) {
    assert.deepEqual(parseSocialVideo(platform, input), { url: expected, short: false });
    assert.equal(socialMediaKey(platform, input), 'social:' + platform + ':' + expected);
  }
  for (const input of [
    'http://www.instagram.com/reel/ABC12345/',
    'https://www.instagram.com:8443/reel/ABC12345/',
    'https://account@www.instagram.com/reel/ABC12345/',
    'https://www.instagram.com.example.test/reel/ABC12345/',
    'https://127.0.0.1/reel/ABC12345/',
    'https://www.instagram.com/p/ABC%2f123/',
    'https://www.instagram.com/username/',
    'https://www.tiktok.com/@test/video/7600000012345678900'
  ]) assert.equal(parseSocialVideo('instagram', input), null, input);
  assert.equal(parseSocialVideo('facebook', 'https://www.facebook.com/watch/?v=123456&v=765432'), null);
  assert.equal(parseSocialVideo('facebook', 'https://www.facebook.com/l.php?u=https://example.test/'), null);
  assert.equal(parseSocialVideo('tiktok', 'https://vm.tiktok.com/abc/other/'), null);
});

test('resuelve enlaces compartidos solo hacia videos válidos de la misma plataforma', async () => {
  const signal = new AbortController().signal;
  const first = parseSocialVideo('facebook', 'https://fb.watch/reelShort/?tracking=1');
  const seen = [];
  const url = await resolveSocialVideo('facebook', first, signal, async (address, options) => {
    seen.push(address);
    assert.equal(options.redirect, 'manual');
    const location = seen.length === 1 ? 'https://m.facebook.com/share/v/reelCode/' : '/reel/430000012345/';
    return new Response(null, { status: 302, headers: { location } });
  });
  assert.deepEqual(seen, ['https://fb.watch/reelShort/', 'https://www.facebook.com/share/v/reelCode/']);
  assert.equal(url, 'https://www.facebook.com/reel/430000012345/');

  for (const location of ['https://127.0.0.1/reel/430000012345/', 'https://instagram.com/reel/ABC12345/']) {
    let attempts = 0;
    await assert.rejects(resolveSocialVideo('facebook', first, signal, async () => {
      attempts++;
      return new Response(null, { status: 302, headers: { location } });
    }), { status: 422, code: 'social_link_unresolved' });
    assert.equal(attempts, 1);
  }
  await assert.rejects(resolveSocialVideo('facebook', first, signal, async () =>
    new Response(null, { status: 429, headers: { 'Retry-After': '19' } })
  ), { status: 429, retryAfter: 19 });
  const tt = parseSocialVideo('tiktok', 'https://vm.tiktok.com/ShortClip/');
  assert.equal(await resolveSocialVideo('tiktok', tt, signal, async () =>
    new Response(null, { status: 301, headers: { location: links[2][2] } })
  ), links[2][3]);
});

test('las tres rutas públicas sirven MP4 y conservan los rangos y la caché', async t => {
  const prepared = [];
  const server = makeServer(mediaStore({
    async produce(id, format, directory, _signal, timings) {
      prepared.push(id);
      assert.equal(format, 'mp4');
      timings.provider = id.split(':')[1];
      const file = join(directory, 'media.mp4');
      await writeFile(file, 'test-mp4');
      return { path: file, size: 8 };
    }
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const [route, platform, input, expected] of links) {
    const url = new URL('/' + route, base);
    url.searchParams.set('url', input);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.equal(response.headers.get('x-yae-provider'), platform);
    assert.equal(await response.text(), 'test-mp4');
    assert.equal(prepared.at(-1), 'social:' + platform + ':' + expected);
    url.searchParams.set('url', expected);
    const range = await fetch(url, { headers: { Range: 'bytes=0-3' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('x-yae-cache'), 'HIT');
    assert.equal(await range.text(), 'test');
    url.pathname = '/dl/' + platform;
    const alias = await fetch(url);
    assert.equal(alias.status, 200);
    assert.equal(alias.headers.get('x-yae-cache'), 'HIT');
    assert.equal(await alias.text(), 'test-mp4');
  }
  assert.equal(prepared.length, 3);
  const invalid = await fetch(base + '/ig?' + new URLSearchParams({ url: links[2][2] }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'invalid_social_url');
  const status = await (await fetch(base + '/status')).json();
  assert.deepEqual(status.servicios.redes.rutas, ['/ig', '/fb', '/tt']);
});
