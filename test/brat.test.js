import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { makeServer } from '../server.js';

const server = makeServer({ close() {} }, () => null);

async function request(path, { method = 'GET', headers = {} } = {}) {
  const chunks = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); }
  });
  const req = new IncomingMessage(socket);
  req.url = path;
  req.method = method;
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.headers = headers;
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(socket);
  const done = once(res, 'finish');
  server.emit('request', req, res);
  await done;
  const wire = Buffer.concat(chunks);
  const body = wire.subarray(wire.indexOf('\r\n\r\n') + 4);
  return { status: res.statusCode, headers: res.getHeaders(), body };
}

test('dashboard y recursos, con índice JSON para clientes de la API', async () => {
  const manifest = await request('/');
  assert.equal(manifest.status, 200);
  assert.equal(JSON.parse(manifest.body).play, '/play?q=NOMBRE');
  assert.equal(JSON.parse(manifest.body).dashboard, '/dashboard');
  const dashboard = await request('/dashboard');
  assert.equal(dashboard.status, 200);
  assert.match(dashboard.headers['content-type'], /^text\/html/);
  assert.match(dashboard.body.toString('utf8'), /dashboard\.js/);
  const home = await request('/', { headers: { accept: 'text/html,application/xhtml+xml' } });
  assert.equal(home.headers.vary, 'Accept');
  assert.deepEqual(home.body, dashboard.body);
  assert.match(dashboard.body.toString('utf8'), /href="\/\?format=json"/);
  const reference = await request('/?format=json', { headers: { accept: 'text/html' } });
  assert.deepEqual(JSON.parse(reference.body), JSON.parse(manifest.body));
  assert.match(home.headers['content-security-policy'], /media-src[^;]+blob:/);
  assert.match((await request('/dashboard.css')).headers['content-type'], /^text\/css/);
  const script = await request('/dashboard.js', { method: 'HEAD' });
  assert.match(script.headers['content-type'], /javascript/);
  assert.equal(script.body.length, 0);
  for (const path of ['/yae-cover.webp', '/yae-detail.webp', '/yae-miku-avatar.webp', '/yae-miku-portrait.webp']) {
    const art = await request(path);
    assert.equal(art.status, 200);
    assert.equal(art.headers['content-type'], 'image/webp');
    assert.equal(art.body.toString('ascii', 8, 12), 'WEBP');
  }
  assert.deepEqual(JSON.parse((await request('/health')).body), { ok: true });
});

test('rechaza texto vacío, demasiado largo o repetido', async () => {
  for (const path of ['/brat', '/bratv?text=%20', '/canvas/brat?text=uno&text=dos', '/brat?text=' + 'a'.repeat(161)]) {
    const response = await request(path);
    assert.equal(response.status, 400);
    assert.equal(JSON.parse(response.body).error, 'INVALID_TEXT');
  }
});

const binary = process.env.FFMPEG_BIN || 'ffmpeg';
const ffmpegAvailable = spawnSync(binary, ['-version'], { stdio: 'ignore' }).status === 0;
test('Brat y BratV generan WebP y el alias de Yae genera MP4', {
  skip: !ffmpegAvailable && process.env.REQUIRE_MEDIA_TOOLS !== '1'
}, async () => {
  const text = '?text=' + encodeURIComponent('Yae café 100%');
  const sticker = await request('/brat' + text);
  assert.equal(sticker.status, 200);
  assert.equal(sticker.headers['content-type'], 'image/webp');
  assert.equal(sticker.headers['x-yae-cache'], 'MISS');
  assert.equal(sticker.body.toString('ascii', 8, 12), 'WEBP');
  assert.ok(sticker.body.length <= 100_000);
  const cached = await request('/canvas/brat' + text);
  assert.equal(cached.headers['x-yae-cache'], 'HIT');
  assert.deepEqual(cached.body, sticker.body);
  const animation = await request('/bratv' + text);
  assert.equal(animation.status, 200);
  assert.equal(animation.headers['content-type'], 'image/webp');
  assert.ok(animation.body.includes('ANMF'));
  assert.ok(animation.body.length <= 500_000);
  const video = await request('/canvas/bratvideo' + text);
  assert.equal(video.status, 200);
  assert.equal(video.headers['content-type'], 'video/mp4');
  assert.equal(video.body.toString('ascii', 4, 8), 'ftyp');
});
