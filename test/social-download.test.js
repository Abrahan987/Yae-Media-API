import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { downloadSocialVideo, SocialDownloadError } from '../social-download.js';

const run = promisify(execFile);
const targets = {
  instagram: 'https://www.instagram.com/reel/Synthetic123/',
  facebook: 'https://www.facebook.com/reel/123456789/',
  tiktok: 'https://www.tiktok.com/@synthetic/video/123456789'
};
const video = { index: 0, codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 720, height: 1280 };
const audio = { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2 };

async function job(t, platform = 'instagram') {
  const directory = await mkdtemp(join(tmpdir(), 'yae-social-test-'));
  const output = join(directory, 'media.mp4');
  const source = join(directory, 'social-source.mp4');
  const controller = new AbortController();
  t.after(async () => {
    await rm(output, { force: true });
    await rm(source, { force: true });
    await rmdir(directory);
  });
  return { platform, url: targets[platform], directory, source, output, signal: controller.signal, controller, timings: {} };
}

test('usa únicamente extractores habilitados y remuxa MP4 compatible conservando audio', async t => {
  for (const [platform, key] of [['instagram', '^instagram$'], ['facebook', '^facebook$,^facebook:reel$'], ['tiktok', '^tiktok$']]) {
    const context = await job(t, platform);
    const calls = [];
    const result = await downloadSocialVideo(context, async (binary, args, options) => {
      calls.push(binary);
      assert.ok(options.signal instanceof AbortSignal);
      assert.ok(Object.keys(options.env).every(name => /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP)$/i.test(name)));
      if (binary === 'yt-dlp') {
        assert.equal(options.cwd, context.directory);
        assert.equal(args[args.indexOf('--use-extractors') + 1], key);
        assert.equal(args[args.indexOf('--max-filesize') + 1], String(40 * 1024 ** 2));
        assert.deepEqual(args.slice(-2), ['--', targets[platform]]);
        for (const flag of ['--ignore-config', '--no-plugin-dirs', '--no-remote-components',
          '--no-cookies', '--no-cookies-from-browser', '--no-playlist']) {
          assert.ok(args.includes(flag), flag);
        }
        if (platform === 'tiktok') {
          const format = args[args.indexOf('-f') + 1];
          assert.match(format, /\[format_id\^=play\]\[format_note!\*=\?watermark\]/);
          assert.match(format, /Playback video/);
          assert.match(format, /h264\|bytevc1\|h265/);
          assert.doesNotMatch(format, /download/);
        }
        await writeFile(context.source, 'source file');
      } else if (binary === 'ffprobe') {
        assert.deepEqual(args.slice(-3), ['-of', 'json', context.source]);
        return { stdout: JSON.stringify({ format: { duration: '2' }, streams: [video, audio] }) };
      } else if (binary === 'ffmpeg') {
        assert.equal(args[args.indexOf('-c:v') + 1], 'copy');
        assert.equal(args[args.indexOf('-c:a') + 1], 'copy');
        assert.equal(args[args.indexOf('-map_metadata') + 1], '-1');
        assert.equal(args[args.indexOf('-movflags') + 1], '+faststart');
        assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
        await writeFile(context.output, 'mp4 file');
      }
    });
    assert.deepEqual(calls, ['yt-dlp', 'ffprobe', 'ffmpeg']);
    assert.deepEqual(result, { path: context.output, size: 8 });
    assert.ok(Number.isFinite(context.timings.transfer) && Number.isFinite(context.timings.encode));
  }
});

test('rechaza URL ajena, publicaciones sin video, archivos largos y cancelación', async t => {
  const context = await job(t);
  for (const url of ['http://www.instagram.com/reel/Synthetic123/', 'https://www.instagram.com.evil.example/',
    'https://www.instagram.com@127.0.0.1/reel/', 'https://www.facebook.com/reel/123456789/']) {
    await assert.rejects(downloadSocialVideo({ ...context, url }, () => assert.fail('started')),
      { status: 400, code: 'social_input' });
  }
  await assert.rejects(downloadSocialVideo(context, async () => {}), { status: 422, code: 'social_unavailable' });
  for (const [duration, streams, code] of [
    ['2', [audio], 'social_unavailable'], ['1801', [video], 'social_too_long']
  ]) {
    await assert.rejects(downloadSocialVideo(context, async binary => {
      if (binary === 'yt-dlp') await writeFile(context.source, 'file');
      else if (binary === 'ffprobe') return { stdout: JSON.stringify({ format: { duration }, streams }) };
      else assert.fail('Should not encode rejected media');
    }), { status: 422, code });
  }
  const reason = new Error('client disconnected');
  await assert.rejects(downloadSocialVideo(context, async (_command, _args, { signal }) => {
    context.controller.abort(reason);
    signal.throwIfAborted();
  }), error => error === reason);
});

test('distingue límites de plataforma, acceso privado y formatos TikTok con marca sin filtrar diagnósticos brutos', async t => {
  const context = await job(t, 'tiktok');
  for (const [stderr, status, code] of [
    ['HTTP Error 429: Too Many Requests', 429, 'social_rate_limited'],
    ['This private video requires authentication', 403, 'social_access'],
    ['video not found', 404, 'social_not_found'],
    ['Requested format is not available', 422, 'tiktok_clean_unavailable'],
    ['file size exceeds --max-filesize', 413, 'social_too_large'],
    ['diagnostic error', 502, 'social_upstream']
  ]) {
    await assert.rejects(downloadSocialVideo(context, async () => {
      throw Object.assign(new Error('SYNTHETIC_PRIVATE_DIAGNOSTIC'), { stderr: stderr + ' SYNTHETIC_PRIVATE_DIAGNOSTIC' });
    }), error => {
      assert.ok(error instanceof SocialDownloadError);
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      assert.doesNotMatch(error.message, /SYNTHETIC_PRIVATE_DIAGNOSTIC/);
      assert.equal(error.stderr, undefined);
      if (status === 429) assert.equal(error.retryAfter, 60);
      return true;
    });
  }
});

const toolsAvailable = ['ffmpeg', 'ffprobe'].every(binary => spawnSync(binary, ['-version'], { stdio: 'ignore' }).status === 0);
test('FFmpeg local produce MP4 H.264 reproducible a partir de un video vertical sin audio', { skip: !toolsAvailable }, async t => {
  const context = await job(t);
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x96:r=6', '-t', '1',
    '-c:v', 'mpeg4', '-an', context.source], { windowsHide: true });
  await downloadSocialVideo(context, (binary, args, options) => binary === 'yt-dlp' ? Promise.resolve({}) : run(binary, args, options));
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type,width,height',
    '-of', 'json', context.output], { windowsHide: true });
  assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: 'h264', codec_type: 'video', width: 64, height: 96 }]);
  assert.equal((await readFile(context.output)).toString('ascii', 4, 8), 'ftyp');
});
