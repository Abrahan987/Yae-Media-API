import { execFile } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { MediaError, mediaStore, videoId } from './media.js';

const exec = promisify(execFile);
const tokenPattern = /^[A-Za-z0-9_-]{32,128}$/;
const youtubeDomain = /^(?:\.)?(?:[a-z0-9-]+\.)*youtube\.com$/i;
const youtubeId = /^[\w-]{11}$/;
const maxCookieSize = 256 * 1024;
const outputLimit = { mp3: 20 * 1024 ** 2, mp4: 40 * 1024 ** 2 };
const executableEnvironment = new Set(['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']);
const ytFlags = [
  '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--js-runtimes', 'node',
  '--socket-timeout', '12', '--retries', '0', '--fragment-retries', '0',
  '--extractor-retries', '0', '--abort-on-unavailable-fragments', '--xff', 'never'
];

export function youtubeSessionSource(value, allowSearch) {
  const id = videoId(value);
  if (id) return id;
  const query = value?.trim().replace(/\s+/gu, ' ');
  if (allowSearch && query && query.length <= 200 && /[\p{L}\p{N}]/u.test(query) &&
    !/^[\w+.-]+:\/\//i.test(query) && !/[\u0000-\u001f\u007f]/u.test(query)) {
    return 'search:' + query;
  }
  throw new MediaError(400, 'youtube_session_source', 'Pasá un enlace o ID de YouTube' +
    (allowSearch ? ', o un título de hasta 200 caracteres.' : '.'));
}

export function youtubeCookieJar(text, nowSeconds = Math.floor(Date.now() / 1000)) {
  const [header, ...lines] = text.split(/\r?\n/);
  if (header !== '# Netscape HTTP Cookie File' && header !== '# HTTP Cookie File') {
    throw new MediaError(503, 'youtube_session_cookies', 'El archivo de sesión debe estar en formato Netscape.');
  }
  const cookies = lines.filter(line => {
    const fields = line.split('\t');
    const domain = fields[0].replace(/^#HttpOnly_/, '');
    if (!youtubeDomain.test(domain) || fields.length !== 7) return false;
    const [, includeSubdomains, path, secure, expiry, name, value] = fields;
    return ['TRUE', 'FALSE'].includes(includeSubdomains) && path.startsWith('/') &&
      ['TRUE', 'FALSE'].includes(secure) && /^\d+$/.test(expiry) &&
      (Number(expiry) === 0 || Number(expiry) > nowSeconds) && Boolean(name && value) &&
      !/[\u0000-\u001f\u007f]/u.test(name + value);
  });
  if (!cookies.length) {
    throw new MediaError(503, 'youtube_session_cookies', 'El archivo de sesión no contiene cookies vigentes de YouTube.');
  }
  return ['# Netscape HTTP Cookie File', ...cookies, ''].join('\n');
}

async function readCookieJar(path, signal) {
  let content;
  try {
    const file = await stat(path);
    if (!file.isFile() || file.size === 0 || file.size > maxCookieSize) {
      throw new Error('invalid cookie file');
    }
    content = await readFile(path, { signal });
    if (content.length > maxCookieSize) throw new Error('oversized cookie file');
  } catch {
    signal.throwIfAborted();
    throw new MediaError(503, 'youtube_session_cookies', 'El servidor no puede leer el archivo privado de sesión.');
  }
  return youtubeCookieJar(content.toString('utf8'));
}

function sessionFailure(error, signal) {
  signal.throwIfAborted();
  if (error instanceof MediaError) throw error;
  if (error.code === 'ENOENT') {
    throw new MediaError(503, 'youtube_session_tool', 'La herramienta de descarga de la sesión no está disponible.');
  }
  const details = typeof error.stderr === 'string' ? error.stderr : '';
  if (/\bHTTP(?: Error)? 429\b|too many requests/i.test(details)) {
    const rateLimited = new MediaError(429, 'youtube_session_rate_limit', 'YouTube limitó temporalmente las solicitudes de la sesión.');
    rateLimited.retryAfter = 60;
    throw rateLimited;
  }
  if (/sign in|log in|login required|cookies? (?:are|is) (?:no longer valid|invalid|expired)|confirm you.?re not a bot|\bHTTP(?: Error)? 403\b/i.test(details)) {
    throw new MediaError(422, 'youtube_session_verification', 'YouTube requiere verificar la sesión o no autorizó el acceso al video.');
  }
  if (/private video|video unavailable|not available|requested format/i.test(details)) {
    throw new MediaError(422, 'youtube_session_unavailable', 'YouTube no entregó el video en un formato compatible.');
  }
  throw new MediaError(502, 'youtube_session_upstream', 'No se pudo preparar el archivo con la sesión de YouTube.');
}

function sessionProducer(cookiesFile, run) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => executableEnvironment.has(name.toUpperCase())));
  return async function produce(id, format, directory, signal, timings) {
    const cookieCopy = join(directory, 'session.cookies.txt');
    const path = join(directory, 'session-media.' + format);
    const limit = outputLimit[format];
    try {
      await writeFile(cookieCopy, await readCookieJar(cookiesFile, signal), { mode: 0o600, flag: 'wx' });
      const cookieArgs = [...ytFlags, '--cookies', cookieCopy];
      const options = { signal, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, windowsHide: true, env };
      let video = id;
      if (id.startsWith('search:')) {
        const searchStarted = performance.now();
        const { stdout } = await run('yt-dlp', [...cookieArgs, '--skip-download', '--flat-playlist',
          '--print', '%(id)s', '--', 'ytsearch1:' + id.slice(7)], options);
        video = stdout.trim();
        timings.resolve = performance.now() - searchStarted;
      }
      if (!youtubeId.test(video)) {
        throw new MediaError(404, 'youtube_session_not_found', 'La búsqueda no encontró un video de YouTube.');
      }
      const formatArgs = format === 'mp3' ?
        ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '128K'] :
        ['-f', 'bv[ext=mp4][vcodec^=avc1][height<=720]+ba[ext=m4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<=720]',
          '--merge-output-format', 'mp4', '--remux-video', 'mp4'];
      const start = performance.now();
      await run('yt-dlp', [...cookieArgs, '--no-playlist', '--no-progress', '--quiet',
        '--match-filters', '!is_live & duration > 0 & duration <= 1200', '--max-filesize', String(limit),
        '-o', join(directory, 'session-media.%(ext)s'), ...formatArgs,
        '--', 'https://www.youtube.com/watch?v=' + video], options);
      timings.transfer = performance.now() - start;
      const file = await stat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        throw new MediaError(422, 'youtube_session_limits', 'El archivo no está disponible dentro de los límites de tamaño y duración.');
      });
      if (!file.isFile() || !file.size) {
        throw new MediaError(422, 'youtube_session_empty', 'YouTube no entregó un archivo compatible.');
      }
      if (file.size > limit) {
        throw new MediaError(413, 'youtube_session_too_large', 'El archivo supera el límite de tamaño de la sesión.');
      }
      timings.provider = 'yt-dlp-session';
      return { path, size: file.size };
    } catch (error) {
      sessionFailure(error, signal);
    } finally {
      await rm(cookieCopy, { force: true });
    }
  };
}

export function createYoutubeSession({ cookiesFile, token, run = exec } = {}) {
  if (!cookiesFile || !isAbsolute(cookiesFile) || !tokenPattern.test(token ?? '')) return null;
  const hash = createHash('sha256').update(token).digest();
  return {
    authorize(authorization) {
      const candidate = /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(authorization ?? '')?.[1];
      return Boolean(candidate) && timingSafeEqual(hash, createHash('sha256').update(candidate).digest());
    },
    store: mediaStore({ workers: 1, cacheBytes: 0, ttlMs: 0, timeoutMs: 75_000,
      produce: sessionProducer(cookiesFile, run) })
  };
}
