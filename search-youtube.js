import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MediaError } from './media.js';

const exec = promisify(execFile);
const limit = 5;
const concurrency = 2;
const youtubeId = /^[\w-]{11}$/;
const childVariables = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']);
let searching = 0;

function normalizeQuery(input) {
  const query = typeof input === 'string' && input.length <= 480 && !/[\p{Cc}\p{Cs}]/u.test(input) ?
    input.trim().normalize('NFC').replace(/\s+/gu, ' ') : '';
  if (!query || [...query].length > 160) {
    throw new MediaError(400, 'youtube_search_query', 'Escribí una búsqueda de YouTube de hasta 160 caracteres.');
  }
  return query;
}

function boundedText(value, length) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\p{Cc}\p{Cs}]+/gu, ' ').replace(/\s+/gu, ' ').trim().normalize('NFC');
  return [...text].slice(0, length).join('') || null;
}

function parseResults(stdout) {
  const { entries } = JSON.parse(stdout);
  if (!Array.isArray(entries)) throw new TypeError('invalid YouTube search response');
  const items = [];
  const seen = new Set();
  for (const item of entries) {
    const id = item?.id;
    if (typeof id !== 'string' || id.length !== 11 || !youtubeId.test(id) || seen.has(id) ||
      (item.ie_key && item.ie_key !== 'Youtube')) continue;
    const title = boundedText(item.title, 200);
    if (!title) continue;
    seen.add(id);
    const duration = typeof item.duration === 'number' && Number.isSafeInteger(Math.round(item.duration)) && item.duration >= 0 ?
      Math.round(item.duration) : null;
    items.push({
      id, title, duration,
      channel: boundedText(item.channel, 120) ?? boundedText(item.uploader, 120),
      url: 'https://www.youtube.com/watch?v=' + id
    });
    if (items.length === limit) break;
  }
  return items;
}

function searchFailure(error) {
  const details = typeof error?.stderr === 'string' ? error.stderr : '';
  if (error?.code === 'ENOENT') {
    return new MediaError(503, 'youtube_search_tool', 'La herramienta de búsqueda de YouTube no está disponible.');
  }
  if (/\bHTTP(?: Error)? 429\b|too many requests|rate.limit(?:ed|ing)/i.test(details)) {
    return Object.assign(new MediaError(429, 'youtube_search_rate_limit', 'YouTube limitó temporalmente las búsquedas.'), { retryAfter: 60 });
  }
  if (/\bHTTP(?: Error)? (?:401|403)\b|sign in|log in|not a bot|verification required/i.test(details)) {
    return new MediaError(403, 'youtube_search_access', 'YouTube restringió temporalmente el acceso público a la búsqueda.');
  }
  return new MediaError(502, 'youtube_search_upstream', 'No se pudo obtener una respuesta válida de YouTube.');
}

export async function searchYoutube(input, signal, run = exec) {
  signal.throwIfAborted();
  const query = normalizeQuery(input);
  if (searching >= concurrency) {
    throw Object.assign(new MediaError(503, 'youtube_search_busy', 'La búsqueda está ocupada. Volvé a intentar en unos segundos.'), { retryAfter: 3 });
  }
  const timeout = AbortSignal.timeout(15_000);
  const attempt = AbortSignal.any([signal, timeout]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => childVariables.has(name.toUpperCase())));
  searching++;
  try {
    const { stdout } = await run('yt-dlp', [
      '--ignore-config', '--no-plugin-dirs', '--no-remote-components', '--no-cache-dir',
      '--no-cookies', '--no-cookies-from-browser', '--use-extractors', 'youtube:search',
      '--xff', 'never', '--flat-playlist', '--skip-download', '--dump-single-json', '--encoding', 'utf-8',
      '--socket-timeout', '9', '--retries', '0', '--extractor-retries', '0', '--', `ytsearch${limit}:${query}`
    ], { signal: attempt, env, killSignal: 'SIGKILL', maxBuffer: 384 * 1024, windowsHide: true });
    attempt.throwIfAborted();
    return parseResults(stdout);
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) {
      throw new MediaError(504, 'youtube_search_timeout', 'La búsqueda de YouTube tardó demasiado.');
    }
    throw searchFailure(error);
  } finally {
    searching--;
  }
}
