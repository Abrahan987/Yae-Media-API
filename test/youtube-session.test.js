import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { mediaStore } from '../media.js';
import { makeServer } from '../server.js';
import { createYoutubeSession, youtubeCookieJar } from '../youtube-session.js';

const id = 'BaW_jenozKc';
const token = 'abcdefghijklmnopqrstuvwxyzABCDEF0123456789_-';
const cookie = '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t4102444800\tLOGIN_INFO\tSYNTHETIC_YOUTUBE_COOKIE';
const unrelated = '.example.com\tTRUE\t/\tTRUE\t4102444800\tSID\tSYNTHETIC_OTHER_COOKIE';
const expired = '.youtube.com\tTRUE\t/\tTRUE\t1\tSID\tSYNTHETIC_EXPIRED_COOKIE';
const jar = ['# Netscape HTTP Cookie File', cookie, unrelated, expired, ''].join('\r\n');

async function setup(t, run, contents = jar) {
  const directory = await mkdtemp(join(tmpdir(), 'yae-test-cookies-'));
  const cookiesFile = join(directory, 'youtube-cookies.txt');
  await writeFile(cookiesFile, contents);
  t.after(async () => { await rm(cookiesFile, { force: true }); await rmdir(directory); });
  return createYoutubeSession({ cookiesFile, token, run });
}

function testClient(t, server) {
  t.after(() => server.emit('close'));
  return async function request(path, headers = {}) {
    const chunks = [];
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); }
    });
    const req = new IncomingMessage(socket);
    req.url = path;
    req.method = 'GET';
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;
    req.headers = headers;
    const res = new ServerResponse(req);
    res.useChunkedEncodingByDefault = false;
    res.assignSocket(socket);
    const finished = once(res, 'finish');
    server.emit('request', req, res);
    await finished;
    const wire = Buffer.concat(chunks);
    return { status: res.statusCode, headers: res.getHeaders(), body: wire.subarray(wire.indexOf('\r\n\r\n') + 4).toString() };
  };
}

test('conserva solo filas Netscape vigentes para YouTube', () => {
  assert.equal(youtubeCookieJar(jar), ['# Netscape HTTP Cookie File', cookie, ''].join('\n'));
  const deceptive = unrelated.replace('example.com', 'youtube.com.example.com');
  for (const input of ['documento ajeno', '# Netscape HTTP Cookie File\n' + deceptive,
    '# Netscape HTTP Cookie File\n' + expired]) {
    assert.throws(() => youtubeCookieJar(input), { status: 503, code: 'youtube_session_cookies' });
  }
});

test('mantiene el acceso y el archivo de sesión separados de los endpoints públicos', async t => {
  const calls = [];
  const cookieCopies = new Set();
  const session = await setup(t, async (binary, args, options) => {
    assert.equal(binary, 'yt-dlp');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.env.YOUTUBE_SESSION_TOKEN, undefined);
    assert.equal(options.env.JERE_API_KEY, undefined);
    assert.ok(args.includes('--no-plugin-dirs'));
    const cookieFile = args[args.indexOf('--cookies') + 1];
    cookieCopies.add(cookieFile);
    assert.equal(await readFile(cookieFile, 'utf8'), youtubeCookieJar(jar));
    calls.push(args.at(-1));
    if (args.at(-1).startsWith('ytsearch1:')) return { stdout: id + '\n' };
    const extension = args.includes('128K') ? 'mp3' : 'mp4';
    const path = join(dirname(cookieFile), 'session-media.' + extension);
    await writeFile(path, 'private-' + extension);
    return {};
  });
  const publicStore = mediaStore({ async produce(publicId, format, directory) {
    assert.equal(publicId, id);
    const path = join(directory, 'media.' + format);
    await writeFile(path, 'public');
    return { path, size: 6 };
  } });
  const request = testClient(t, makeServer(publicStore, undefined, undefined, session));
  const query = '?url=' + id;
  const headers = { authorization: 'Bearer ' + token };
  for (const headers of [{}, { authorization: 'Bearer ' + 'a'.repeat(42) }]) {
    const response = await request('/sesion/mp3' + query, headers);
    assert.equal(response.status, 401);
    assert.equal(response.headers['access-control-allow-origin'], undefined);
  }
  assert.equal((await request('/sesion/mp3' + query + '&key=' + token)).status, 401);
  const foreignSource = await request('/sesion/mp4?url=https%3A%2F%2Fexample.com%2Fa.mp4', headers);
  assert.equal(foreignSource.status, 400);
  assert.deepEqual(calls, []);

  const privateAudio = await request('/sesion/mp3' + query, headers);
  assert.equal(privateAudio.status, 200);
  assert.equal(privateAudio.headers['x-yae-provider'], 'yt-dlp-session');
  assert.equal(privateAudio.headers['cache-control'], 'private, no-store');
  assert.equal(privateAudio.headers['access-control-allow-origin'], undefined);
  assert.equal(privateAudio.body, 'private-mp3');
  const publicAudio = await request('/mp3' + query, headers);
  assert.equal(publicAudio.status, 200);
  assert.equal(publicAudio.headers['access-control-allow-origin'], '*');
  assert.equal(publicAudio.body, 'public');
  assert.equal((await request('/sesion/mp3' + query, headers)).body, 'private-mp3');
  const privateVideo = await request('/sesion/mp4' + query, headers);
  assert.equal(privateVideo.headers['content-type'], 'video/mp4');
  assert.equal(privateVideo.body, 'private-mp4');
  assert.equal((await request('/sesion/play?q=Tema%20de%20prueba', headers)).body, 'private-mp3');
  const watch = 'https://www.youtube.com/watch?v=' + id;
  assert.deepEqual(calls, [watch, watch, watch, 'ytsearch1:Tema de prueba', watch]);
  for (const cookieCopy of cookieCopies) await assert.rejects(readFile(cookieCopy), { code: 'ENOENT' });
});

test('muestra un estado seguro cuando la sesión está desactivada o YouTube exige verificación', async t => {
  assert.equal(createYoutubeSession({ cookiesFile: 'relative.txt', token }), null);
  assert.equal(createYoutubeSession({ cookiesFile: join(tmpdir(), 'example.txt'), token: 'short' }), null);
  const headers = { authorization: 'Bearer ' + token };
  const path = '/sesion/mp3?url=' + id;
  const offline = testClient(t, makeServer());
  const disabled = await offline(path, headers);
  assert.equal(disabled.status, 503);
  assert.deepEqual(JSON.parse(disabled.body), {
    error: 'youtube_session_disabled', message: 'El modo de sesión de YouTube no está configurado.'
  });
  const configured = await setup(t, async () => {
    throw Object.assign(new Error('raw error'), { stderr: 'Sign in to confirm you’re not a bot SYNTHETIC_SHOULD_NOT_LEAK' });
  });
  const online = testClient(t, makeServer(undefined, undefined, undefined, configured));
  const blocked = await online(path, headers);
  assert.equal(blocked.status, 422);
  assert.deepEqual(JSON.parse(blocked.body), {
    error: 'youtube_session_verification', message: 'YouTube requiere verificar la sesión o no autorizó el acceso al video.'
  });
});
