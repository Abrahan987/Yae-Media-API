import { MediaError, videoId } from './media.js';

const searchEndpoint = 'https://stellarwa.xyz/youtube/search';
const thumbnailHosts = new Set(['i.ytimg.com', 'img.youtube.com']);
const maxResponseBytes = 192 * 1024;
const limit = 5;
const concurrency = 2;
let searching = 0;

function normalizeQuery(input) {
  const query = typeof input === 'string' && input.length <= 480 && !/[\p{Cc}\p{Cs}]/u.test(input) ?
    input.trim().normalize('NFC').replace(/\s+/gu, ' ') : '';
  if (!query || [...query].length > 200) {
    throw new MediaError(400, 'youtube_search_query', 'Escribí una búsqueda de YouTube de hasta 200 caracteres.');
  }
  return query;
}

function boundedText(value, length) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\p{Cc}\p{Cs}]+/gu, ' ').replace(/\s+/gu, ' ').trim().normalize('NFC');
  return [...text].slice(0, length).join('') || null;
}

function parseDuration(value) {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value !== 'string' || !/^\d{1,6}(?::[0-5]\d){1,2}$/.test(value)) return null;
  return value.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

function safeThumbnail(value, id) {
  const url = typeof value === 'string' && value.length <= 2048 ? URL.parse(value) : null;
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
    !thumbnailHosts.has(url.hostname)) return undefined;
  const match = /^\/(?:vi|vi_webp)\/([\w-]{11})\/[\w-]+\.(?:jpg|jpeg|webp|png)$/i.exec(url.pathname);
  if (!match || match[1] !== id) return undefined;
  url.search = '';
  url.hash = '';
  return url.href;
}

function parseResults(payload) {
  if (payload?.status === false || !Array.isArray(payload?.result)) throw unavailable();
  const items = [];
  const seen = new Set();
  for (const item of payload.result) {
    const id = videoId(item?.url);
    if (!id || id.length !== 11 || seen.has(id)) continue;
    const title = boundedText(item.title, 200);
    if (!title) continue;
    seen.add(id);
    const result = {
      id, title, duration: parseDuration(item.duration),
      channel: boundedText(item.autor, 120),
      url: 'https://www.youtube.com/watch?v=' + id
    };
    const thumbnail = safeThumbnail(item.banner, id);
    if (thumbnail) result.thumbnail = thumbnail;
    items.push(result);
    if (items.length === limit) break;
  }
  return items;
}

function unavailable() {
  return new MediaError(502, 'youtube_search_upstream', 'La búsqueda de YouTube no recibió una respuesta válida del proveedor.');
}

function responseFailure(response) {
  if (response.status === 429) {
    const after = Number(response.headers.get('retry-after'));
    return Object.assign(new MediaError(429, 'youtube_search_rate_limit', 'El proveedor limitó temporalmente las búsquedas.'), {
      retryAfter: Number.isSafeInteger(after) && after > 0 ? after : 60
    });
  }
  if (response.status === 401 || response.status === 403) {
    return new MediaError(403, 'youtube_search_access', 'El proveedor restringió temporalmente el acceso a la búsqueda.');
  }
  return unavailable();
}

async function verifiedJson(response, signal) {
  const mediaType = response.headers.get('content-type')?.trim() ?? '';
  const finalEndpoint = response.url ? URL.parse(response.url) : null;
  if (response.redirected || (response.url && (!finalEndpoint ||
    finalEndpoint.origin + finalEndpoint.pathname !== searchEndpoint))) {
    await response.body?.cancel();
    throw unavailable();
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw responseFailure(response);
  }
  if (!response.body || !/^application\/(?:[\w.-]+\+)?json(?:;|$)/i.test(mediaType) ||
    Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel();
    throw unavailable();
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    length += chunk.byteLength;
    if (length > maxResponseBytes) throw unavailable();
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
}

export async function searchYoutube(input, signal, request = fetch) {
  signal.throwIfAborted();
  const query = normalizeQuery(input);
  if (searching >= concurrency) {
    throw Object.assign(new MediaError(503, 'youtube_search_busy', 'La búsqueda está ocupada. Volvé a intentar en unos segundos.'), { retryAfter: 3 });
  }
  const timeout = AbortSignal.timeout(15_000);
  const attempt = AbortSignal.any([signal, timeout]);
  const endpoint = new URL(searchEndpoint);
  endpoint.searchParams.set('query', query);
  searching++;
  try {
    const response = await request(endpoint, {
      method: 'GET', redirect: 'error', signal: attempt,
      headers: { Accept: 'application/json', Referer: 'https://stellarwa.xyz/youtube', 'User-Agent': 'Mozilla/5.0' }
    });
    attempt.throwIfAborted();
    return parseResults(await verifiedJson(response, attempt));
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) {
      throw new MediaError(504, 'youtube_search_timeout', 'La búsqueda de YouTube tardó demasiado.');
    }
    if (error instanceof MediaError) throw error;
    throw unavailable();
  } finally {
    searching--;
  }
}
