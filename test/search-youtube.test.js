import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaError } from '../media.js';
import { searchYoutube } from '../search-youtube.js';

const id = 'BaW_jenozKc';

test('busca sin cookies y devuelve cinco videos con URLs canónicas y datos acotados', async () => {
  const results = await searchYoutube('  Cafe\u0301    東京　🎵  ', new AbortController().signal, async (binary, args, options) => {
    assert.equal(binary, 'yt-dlp');
    assert.deepEqual(args.slice(-2), ['--', 'ytsearch5:Café 東京 🎵']);
    assert.equal(args[args.indexOf('--use-extractors') + 1], 'youtube:search');
    for (const flag of ['--ignore-config', '--no-plugin-dirs', '--no-remote-components', '--no-cookies',
      '--no-cookies-from-browser', '--flat-playlist', '--skip-download', '--dump-single-json']) {
      assert.ok(args.includes(flag), flag);
    }
    assert.ok(Object.keys(options.env).every(name => /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP)$/i.test(name)));
    const entries = [
      null,
      { id: id + '\n', title: 'invalid ID' },
      { id: 'aaaaaaaaaaa', ie_key: 'YoutubeTab', title: 'not a video' },
      { id, title: '  Una\n prueba  ', uploader: 'Canal', url: 'https://example.invalid', duration: 12.1 },
      { id, title: 'duplicate' },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: ('a' + index).padEnd(11, 'x'), title: '🎬'.repeat(250),
        channel: 'Canal ' + index, duration: null
      }))
    ];
    return { stdout: JSON.stringify({ entries }) };
  });
  assert.equal(results.length, 5);
  assert.deepEqual(results[0], {
    id, title: 'Una prueba', duration: 12, channel: 'Canal', url: 'https://www.youtube.com/watch?v=' + id
  });
  assert.equal([...results[1].title].length, 200);
  assert.equal(results[1].duration, null);
});

test('rechaza consultas inválidas y admite una lista vacía', async () => {
  const signal = new AbortController().signal;
  for (const query of [null, '  ', 'fu\0ego', 'a\nb', '🎸'.repeat(161), '\ud800']) {
    await assert.rejects(searchYoutube(query, signal, () => assert.fail('unexpected execution')),
      { status: 400, code: 'youtube_search_query' });
  }
  assert.deepEqual(await searchYoutube('guitarra', signal, async () => ({ stdout: '{"entries":[]}' })), []);
});

test('limita búsquedas en paralelo y libera la capacidad después de cancelar', async () => {
  const controller = new AbortController();
  const gate = Promise.withResolvers();
  const run = async (_binary, _args, { signal }) => {
    await gate.promise;
    signal.throwIfAborted();
    return { stdout: '{"entries":[]}' };
  };
  const first = searchYoutube('guitarra', controller.signal, run);
  const second = searchYoutube('piano', new AbortController().signal, run);
  await assert.rejects(searchYoutube('batería', new AbortController().signal, run),
    { status: 503, code: 'youtube_search_busy', retryAfter: 3 });
  const reason = new Error('client disconnected');
  const cancelled = assert.rejects(first, error => error === reason);
  controller.abort(reason);
  gate.resolve();
  await cancelled;
  assert.deepEqual(await second, []);
  assert.deepEqual(await searchYoutube('batería', new AbortController().signal, run), []);
});

test('traduce errores upstream a estados seguros sin devolver stderr', async () => {
  const signal = new AbortController().signal;
  for (const [stderr, errno, status, code] of [
    ['HTTP Error 429: Too Many Requests', undefined, 429, 'youtube_search_rate_limit'],
    ['Sign in to confirm you’re not a bot', undefined, 403, 'youtube_search_access'],
    ['', 'ENOENT', 503, 'youtube_search_tool'],
    ['Unexpected media diagnostics', undefined, 502, 'youtube_search_upstream']
  ]) {
    await assert.rejects(searchYoutube('guitarra', signal, async () => {
      throw Object.assign(new Error('SYNTHETIC_DIAGNOSTICS'), { stderr: stderr + ' SYNTHETIC_DIAGNOSTICS', code: errno });
    }), error => {
      assert.ok(error instanceof MediaError);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /SYNTHETIC_DIAGNOSTICS/);
      assert.equal(error.stderr, undefined);
      if (status === 429) assert.equal(error.retryAfter, 60);
      return true;
    });
  }
  await assert.rejects(searchYoutube('guitarra', signal, async () => ({ stdout: '{"entries":null}' })),
    { status: 502, code: 'youtube_search_upstream' });
});
