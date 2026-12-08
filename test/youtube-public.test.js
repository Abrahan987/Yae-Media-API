import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { downloadPublicYoutube } from '../youtube-public.js';

const id = 'BaW_jenozKc';

async function context(t, format = 'mp3') {
  const directory = await mkdtemp(join(tmpdir(), 'yae-test-public-youtube-'));
  const output = join(directory, 'media.' + format);
  t.after(async () => {
    await rm(output, { force: true });
    await rm(join(directory, 'youtube.' + format), { force: true });
    await rmdir(directory);
  });
  const controller = new AbortController();
  return { id, format, directory, output, signal: controller.signal, controller, timings: {} };
}

test('yt-dlp usa exclusivamente la URL canónica de YouTube sin configuración ni sesión', async t => {
  for (const format of ['mp3', 'mp4']) {
    const job = await context(t, format);
    const media = 'archivo-' + format;
    const result = await downloadPublicYoutube(job, async (binary, args, options) => {
      assert.equal(binary, 'yt-dlp');
      assert.equal(options.cwd, job.directory);
      assert.ok(options.signal instanceof AbortSignal);
      assert.ok(options.maxBuffer <= 128 * 1024);
      assert.ok(Object.keys(options.env).every(name => /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP)$/i.test(name)));
      assert.deepEqual(args.slice(-2), ['--', 'https://www.youtube.com/watch?v=' + id]);
      for (const flag of ['--ignore-config', '--no-plugin-dirs', '--no-cookies', '--no-cookies-from-browser',
        '--no-remote-components', '--no-playlist', '--abort-on-unavailable-fragments']) {
        assert.ok(args.includes(flag), flag);
      }
      for (const flag of ['--cookies', '--cookies-from-browser', '--proxy', '--config-locations', '--username', '--password']) {
        assert.ok(!args.includes(flag), flag);
      }
      assert.equal(args[args.indexOf('--max-filesize') + 1], String((format === 'mp3' ? 20 : 40) * 1024 ** 2));
      assert.equal(args[args.indexOf('-o') + 1], 'youtube.%(ext)s');
      if (format === 'mp3') assert.equal(args[args.indexOf('--audio-format') + 1], 'mp3');
      else {
        assert.equal(args[args.indexOf('--merge-output-format') + 1], 'mp4');
        assert.match(args[args.indexOf('-f') + 1], /avc1.*720/);
      }
      await writeFile(join(options.cwd, 'youtube.' + format), media);
    });
    assert.deepEqual(result, { path: job.output, size: media.length });
    assert.equal(await readFile(job.output, 'utf8'), media);
    assert.ok(Number.isFinite(job.timings.transfer));
  }
});

test('rechaza IDs no canónicos, archivos faltantes y cancelación del cliente', async t => {
  const job = await context(t);
  for (const invalid of ['https://example.com/watch?v=' + id, id + '\n', '--input-file', 'a;example.com']) {
    await assert.rejects(downloadPublicYoutube({ ...job, id: invalid }, () => assert.fail('spawn')),
      { status: 400, code: 'ytdlp_input' });
  }
  await assert.rejects(downloadPublicYoutube({ ...job, format: 'avi' }, () => assert.fail('spawn')),
    { status: 400, code: 'ytdlp_input' });
  await assert.rejects(downloadPublicYoutube(job, async () => {}), { status: 422, code: 'ytdlp_unavailable' });
  const reason = new Error('client closed');
  await assert.rejects(downloadPublicYoutube(job, async (_binary, _args, { signal }) => {
    job.controller.abort(reason);
    signal.throwIfAborted();
  }), error => error === reason);
});

test('devuelve diagnósticos públicos sin copiar el texto del subprocess', async t => {
  const job = await context(t);
  for (const [stderr, errno, status, code] of [
    ['Sign in to confirm you’re not a bot', undefined, 403, 'ytdlp_access'],
    ['HTTP Error 429: Too Many Requests', undefined, 429, 'ytdlp_rate_limit'],
    ['Requested format is not available', undefined, 422, 'ytdlp_unavailable'],
    ['file size exceeds --max-filesize', undefined, 413, 'ytdlp_size'],
    ['', 'ENOENT', 503, 'ytdlp_tool'],
    ['Unknown source problem', undefined, 502, 'ytdlp_upstream']
  ]) {
    await assert.rejects(downloadPublicYoutube(job, async () => {
      throw Object.assign(new Error('SYNTHETIC_RAW_STDERR'), { stderr: stderr + ' SYNTHETIC_RAW_STDERR', code: errno });
    }), error => {
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message, /SYNTHETIC_RAW_STDERR/);
      assert.equal(error.stderr, undefined);
      if (status === 429) assert.equal(error.retryAfter, 60);
      return true;
    });
  }
});
