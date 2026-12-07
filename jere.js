import { MediaError } from './media.js';

const endpoint = 'https://api.jerexd.my.id/api/downloader/ytmp4';
const jsonLimit = 256 * 1024;
const resolveTimeout = 20_000;
const mediaHost = /^rr?\d+---sn-[a-z0-9-]+\.googlevideo\.com$/;

export function isJereFile(url) {
  if (!(url instanceof URL) || url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.hash || url.pathname !== '/videoplayback' || url.href.length > 16_384 ||
      (url.hostname !== 'redirector.googlevideo.com' && !mediaHost.test(url.hostname))) return false;

  const key = process.env.JERE_API_KEY?.trim();
  if (key && url.href.includes(key)) return false;
  for (const [name, value] of url.searchParams) {
    if (name.toLowerCase().replace(/[-_]/g, '') === 'apikey' ||
        (key && (name.includes(key) || value.includes(key)))) return false;
  }
  return true;
}

async function readMetadata(response) {
  if (!response.body) return null;
  const tooLarge = () => new MediaError(502, 'jere_bad_response', 'La respuesta de Jere excedió el límite.');
  if (Number(response.headers.get('content-length')) > jsonLimit) {
    await response.body.cancel().catch(() => {});
    throw tooLarge();
  }

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  let done = false;
  try {
    while (!done) {
      const next = await reader.read();
      done = next.done;
      if (done) break;
      size += next.value.byteLength;
      if (size > jsonLimit) throw tooLarge();
      chunks.push(next.value);
    }
    try { return JSON.parse(Buffer.concat(chunks, size).toString('utf8')); } catch { return null; }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function providerError(response, metadata) {
  const status = response.ok ? Number(metadata?.statusCode) : response.status;
  const detail = [metadata?.code, metadata?.message, metadata?.error, metadata?.error?.code, metadata?.error?.message]
    .filter(value => typeof value === 'string').join(' ').toLowerCase().replace(/[_-]/g, ' ');
  const quotaExceeded = /\b(?:quota|kuota)\b.{0,40}\b(?:exceeded|exhausted|reached|habis)\b|\b(?:daily|rate) limit\b.{0,30}\b(?:exceeded|reached|habis)\b/.test(detail);
  if (status === 429 || quotaExceeded) {
    const error = new MediaError(429, 'jere_rate_limited', 'Jere limitó las solicitudes. Intentalo más tarde.');
    const header = response.headers.get('retry-after');
    const seconds = /^\d+$/.test(header ?? '') ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
    if (Number.isSafeInteger(seconds) && seconds > 0) error.retryAfter = seconds;
    return error;
  }

  const invalidKey = /\b(?:invalid|incorrect|expired|missing)\s+api\s*key\b|\bapi\s*key\s+(?:is\s+)?(?:invalid|incorrect|expired|missing|required|tidak valid|salah)\b/.test(detail);
  if (status === 401 || (status === 403 && invalidKey)) {
    return new MediaError(503, 'jere_credentials', 'Jere no aceptó la clave configurada.');
  }
  if (status === 403) return new MediaError(502, 'jere_access', 'Jere rechazó el acceso a esta solicitud.');
  if (status === 404 || status === 410) return new MediaError(422, 'jere_format', 'El vídeo no está disponible en Jere.');
  if (status === 503) return new MediaError(503, 'jere_busy', 'Jere está temporalmente ocupado.');
  return new MediaError(502, 'jere_upstream', 'Jere no pudo resolver el vídeo.');
}

export async function resolveJere(id, format, signal) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(id) || format !== 'mp4') {
    throw new MediaError(400, 'jere_input', 'El vídeo o formato de Jere es inválido.');
  }
  const key = process.env.JERE_API_KEY?.trim();
  if (!key) throw new MediaError(503, 'jere_credentials', 'Falta configurar la clave de Jere.');

  const timeout = AbortSignal.timeout(resolveTimeout);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const url = new URL(endpoint);
  url.searchParams.set('url', 'https://www.youtube.com/watch?v=' + id);
  url.searchParams.set('apikey', key);

  try {
    requestSignal.throwIfAborted();
    const response = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' }, signal: requestSignal, redirect: 'error' });
    if (response.status === 429 || response.status === 401) {
      await response.body?.cancel().catch(() => {});
      throw providerError(response);
    }
    const metadata = await readMetadata(response);
    if (!response.ok || metadata?.status !== true) throw providerError(response, metadata);
    const location = metadata.result?.downloadUrl;
    let download;
    if (typeof location === 'string' && location.length <= 16_384) {
      try { download = new URL(location); } catch {}
    }
    if (!isJereFile(download)) throw new MediaError(502, 'jere_bad_response', 'Jere devolvió una dirección de descarga inválida.');
    return { video: { url: download, size: 0 } };
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new MediaError(504, 'jere_timeout', 'Jere tardó demasiado en responder.');
    if (error instanceof MediaError) throw error;
    throw new MediaError(502, 'jere_upstream', 'No se pudo conectar con Jere.');
  }
}
