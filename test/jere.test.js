import assert from 'node:assert/strict';
import test from 'node:test';

const id = 'HOfdboHvshg';
const fixtureKey = 'fixture-key-jere';
process.env.JERE_API_KEY = fixtureKey;
const { isJereFile, resolveJere } = await import('../jere.js');

test('Jere entrega enlaces de MP4 y la clave se usa solo en su endpoint oficial', async t => {
  const link = 'https://redirector.googlevideo.com/videoplayback?id=sample';
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const endpoint = new URL(input);
    assert.equal(endpoint.origin, 'https://api.jerexd.my.id');
    assert.equal(endpoint.pathname, '/api/downloader/ytmp4');
    assert.equal(endpoint.searchParams.get('url'), 'https://www.youtube.com/watch?v=' + id);
    assert.equal(endpoint.searchParams.get('apikey'), fixtureKey);
    assert.equal(options.redirect, 'error');
    return Response.json({ status: true, result: { downloadUrl: link } });
  });
  assert.equal((await resolveJere(id, 'mp4')).video.url.href, link);
  await assert.rejects(resolveJere(id, 'mp3'), { code: 'jere_input' });
  assert.ok(isJereFile(new URL('https://rr3---sn-pmcg-bg0e.googlevideo.com/videoplayback')));
  assert.equal(isJereFile(new URL('https://redirector.googlevideo.com.example.com/videoplayback')), false);
  assert.equal(isJereFile(new URL(link + '&opaque=' + encodeURIComponent(fixtureKey))), false);
  assert.equal(isJereFile(new URL(link + '&api_key=another')), false);
});

test('Jere distingue cuota, credenciales y rechazo de acceso', async t => {
  let reply;
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json(reply.data, reply.options)));
  reply = { data: {}, options: { status: 429, headers: { 'Retry-After': '32' } } };
  await assert.rejects(resolveJere(id, 'mp4'), { status: 429, code: 'jere_rate_limited', retryAfter: 32 });
  reply = { data: { error: 'Invalid API key' }, options: { status: 403 } };
  await assert.rejects(resolveJere(id, 'mp4'), { status: 503, code: 'jere_credentials' });
  reply = { data: { error: 'Forbidden' }, options: { status: 403 } };
  await assert.rejects(resolveJere(id, 'mp4'), { code: 'jere_access' });
});
