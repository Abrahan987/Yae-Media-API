import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaError } from '../media.js';
import { searchYoutube } from '../search-youtube.js';

const id = 'BaW_jenozKc';
const endpoint = 'https://stellarwa.xyz/youtube/search';
const empty = () => Response.json({ status: true, result: [] });

test('consulta Stellar sin credenciales y devuelve cinco videos con URLs canónicas y datos acotados', async () => {
  const results = await searchYoutube('  Cafe\u0301 &  東京　🎵  ', new AbortController().signal, async (url, options) => {
    assert.equal(url.origin + url.pathname, endpoint);
    assert.deepEqual([...url.searchParams], [['query', 'Café & 東京 🎵']]);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    const headers = new Headers(options.headers);
    assert.equal(headers.get('referer'), 'https://stellarwa.xyz/youtube');
    assert.equal(headers.get('user-agent'), 'Mozilla/5.0');
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('cookie'), null);
    const result = [
      null,
      { url: 'https://evil.invalid/?v=' + id, title: 'foreign host' },
      { url: 'https://www.youtube.com/watch?v=' + id + '%0A', title: 'invalid ID' },
      { url: 'https://www.youtube.com/playlist?list=aaaaaaaaaaa', title: 'not a video' },
      { url: 'https://youtu.be/' + id + '?t=2', title: '  Una\n prueba  ', autor: 'Canal', duration: '14:48',
        banner: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg?sqp=fixture', views: 23, uploaded: 'hoy' },
      { url: id, title: 'duplicate' },
      ...Array.from({ length: 6 }, (_, index) => ({
        url: 'https://www.youtube.com/shorts/' + ('a' + index).padEnd(11, 'x'), title: '🎬'.repeat(250),
        autor: 'Canal ' + index, duration: index === 1 ? '1:02:03' : 'LIVE',
        banner: 'https://i.ytimg.com.evil.invalid/vi/' + id + '/hqdefault.jpg'
      }))
    ];
    return Response.json({ creator: 'fixture', status: true, result });
  });
  assert.equal(results.length, 5);
  assert.deepEqual(results[0], {
    id, title: 'Una prueba', duration: 888, channel: 'Canal', url: 'https://www.youtube.com/watch?v=' + id,
    thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg'
  });
  assert.equal([...results[1].title].length, 200);
  assert.equal(results[1].duration, null);
  assert.equal(results[1].thumbnail, undefined);
  assert.equal(results[2].duration, 3723);
});

test('rechaza consultas inválidas y admite una lista vacía', async () => {
  const signal = new AbortController().signal;
  for (const query of [null, '  ', 'fu\0ego', 'a\nb', '🎸'.repeat(201), '\ud800']) {
    await assert.rejects(searchYoutube(query, signal, () => assert.fail('unexpected execution')),
      { status: 400, code: 'youtube_search_query' });
  }
  assert.deepEqual(await searchYoutube('🎸'.repeat(200), signal, async () => empty()), []);
});

test('limita búsquedas en paralelo y libera la capacidad después de cancelar', async () => {
  const controller = new AbortController();
  const gate = Promise.withResolvers();
  const request = async (_url, { signal }) => {
    await gate.promise;
    signal.throwIfAborted();
    return empty();
  };
  const first = searchYoutube('guitarra', controller.signal, request);
  const second = searchYoutube('piano', new AbortController().signal, request);
  await assert.rejects(searchYoutube('batería', new AbortController().signal, request),
    { status: 503, code: 'youtube_search_busy', retryAfter: 3 });
  const reason = new Error('client disconnected');
  const cancelled = assert.rejects(first, error => error === reason);
  controller.abort(reason);
  gate.resolve();
  await cancelled;
  assert.deepEqual(await second, []);
  assert.deepEqual(await searchYoutube('batería', new AbortController().signal, request), []);
});

test('traduce errores HTTP y de red sin devolver el cuerpo upstream', async () => {
  const signal = new AbortController().signal;
  for (const [upstream, status, code] of [
    [429, 429, 'youtube_search_rate_limit'],
    [401, 403, 'youtube_search_access'],
    [403, 403, 'youtube_search_access'],
    [500, 502, 'youtube_search_upstream']
  ]) {
    await assert.rejects(searchYoutube('guitarra', signal, async () => new Response('SYNTHETIC_DIAGNOSTICS',
      { status: upstream, headers: { 'Retry-After': '23' } })), error => {
      assert.ok(error instanceof MediaError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /SYNTHETIC_DIAGNOSTICS/);
      assert.equal(error.stderr, undefined);
      if (status === 429) assert.equal(error.retryAfter, 23);
      return true;
    });
  }
  await assert.rejects(searchYoutube('guitarra', signal, async () => { throw new TypeError('SYNTHETIC_DIAGNOSTICS'); }),
    { status: 502, code: 'youtube_search_upstream' });
});

test('rechaza redirecciones, contenido ajeno, respuestas inválidas y cuerpos demasiado grandes', async () => {
  const signal = new AbortController().signal;
  const foreign = empty();
  Object.defineProperty(foreign, 'url', { value: 'https://evil.invalid/youtube/search' });
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(192 * 1024 + 1));
      controller.close();
    }
  });
  const bytes = new Response(stream, { headers: { 'content-type': 'application/json' } });
  for (const response of [foreign, new Response('<html>'), Response.json({ status: false, result: [] }),
    Response.json({ status: true, result: null }), bytes, new Response('{}', {
      headers: { 'content-length': String(193 * 1024), 'content-type': 'application/json' }
    })]) {
    await assert.rejects(searchYoutube('guitarra', signal, async () => response),
      { status: 502, code: 'youtube_search_upstream' });
  }
});
