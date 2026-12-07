import { MediaError } from './media.js';
import { SAVETUBE_AUDIO_LIMIT, SAVETUBE_VIDEO_LIMIT } from './savetube.js';

const endpoint = 'https://prexzyapis.com/download/ytdlv3';
const fileOrigin = 'https://garden-proxy.su27.net';
const jsonLimit = 256 * 1024;
const resolveTimeout = 20_000;

export function isPrexzyFile(url) {
  return url instanceof URL && url.origin === fileOrigin && !url.username && !url.password &&
    url.href.length <= 16_384 && url.pathname === '/proxy' && !url.hash && url.searchParams.size === 1 &&
    Boolean(url.searchParams.get('payload')?.trim());
}

function fileTrack(value, bytes, limit) {
  if (typeof value !== 'string' || value.length > 16_384) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!isPrexzyFile(url)) return null;

  const size = bytes == null || bytes === '' ? 0 : Number(bytes);
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) return null;
  return { url, size };
}

function videoRank(variant) {
  return (variant.height >= 360 && variant.height <= 480 ? 0 : variant.height < 360 ? 2 : 4) +
    (variant.compatible ? 0 : 1);
}

function selectTracks(medias, format) {
  const sources = medias.filter(item => item && typeof item === 'object');
  if (sources.some(source => Number(source.duration) > 30 * 60)) {
    throw new MediaError(422, 'prexzy_duration', 'El vídeo supera el límite de 30 minutos.');
  }
  if (format === 'mp3') {
    for (const source of sources) {
      if (source.media_type !== 'audio') continue;
      const audio = fileTrack(source.resource_proxy_url, null, SAVETUBE_AUDIO_LIMIT);
      if (audio) return { audio };
    }
    throw new MediaError(422, 'prexzy_format', 'Prexzy no entregó una pista de audio disponible.');
  }

  const variants = sources
    .filter(source => source.media_type === 'video' && Array.isArray(source.variants))
    .flatMap(source => source.variants)
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      height: Number(item.quality),
      compatible: item.video_ext === 'mp4' && typeof item.video_codec === 'string' && /^(avc1|h264)/i.test(item.video_codec),
      video: fileTrack(item.video_proxy_url, item.video_filesize, SAVETUBE_VIDEO_LIMIT),
      audio: fileTrack(item.audio_proxy_url, item.audio_filesize, SAVETUBE_AUDIO_LIMIT)
    }))
    .filter(item => Number.isInteger(item.height) && item.height > 0 && item.height <= 1080 &&
      item.video && item.audio && item.video.url.href !== item.audio.url.href)
    .sort((a, b) => videoRank(a) - videoRank(b) || Math.abs(a.height - 360) - Math.abs(b.height - 360) ||
      Number(!a.video.size) - Number(!b.video.size) || a.video.size - b.video.size);
  if (!variants.length) {
    throw new MediaError(422, 'prexzy_format', 'Prexzy no entregó un par de pistas de vídeo y audio disponible.');
  }
  const { video, audio } = variants[0];
  return { video, audio };
}

async function readMetadata(response) {
  if (!response.body) return null;
  if (Number(response.headers.get('content-length')) > jsonLimit) {
    await response.body.cancel().catch(() => {});
    throw new MediaError(502, 'prexzy_bad_response', 'La respuesta de Prexzy excedió el límite.');
  }

  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  let done = false;
  try {
    while (!done) {
      const next = await reader.read();
      done = next.done;
      if (done) break;
      length += next.value.byteLength;
      if (length > jsonLimit) throw new MediaError(502, 'prexzy_bad_response', 'La respuesta de Prexzy excedió el límite.');
      chunks.push(next.value);
    }
    try { return JSON.parse(Buffer.concat(chunks, length).toString('utf8')); } catch { return null; }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function retryAfter(response) {
  const value = response.headers.get('retry-after');
  const seconds = /^\d+$/.test(value ?? '') ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 15;
}

function providerError(response) {
  if (response.status === 429) {
    const error = new MediaError(429, 'prexzy_rate_limited', 'Prexzy limitó las solicitudes. Intentalo más tarde.');
    error.retryAfter = retryAfter(response);
    return error;
  }
  if (response.status === 401 || response.status === 403) {
    return new MediaError(502, 'prexzy_access', 'Prexzy rechazó el acceso a esta solicitud.');
  }
  if (response.status === 404 || response.status === 410) {
    return new MediaError(422, 'prexzy_format', 'El vídeo o formato no está disponible en Prexzy.');
  }
  if (response.status === 503) {
    return new MediaError(503, 'prexzy_busy', 'Prexzy está temporalmente ocupado.');
  }
  return new MediaError(502, 'prexzy_upstream', 'Prexzy no pudo resolver el vídeo.');
}

export async function resolvePrexzy(id, format, signal) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(id) || !['mp3', 'mp4'].includes(format)) {
    throw new MediaError(400, 'prexzy_input', 'El vídeo o formato de Prexzy es inválido.');
  }
  const timeout = AbortSignal.timeout(resolveTimeout);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const url = new URL(endpoint);
  url.searchParams.set('url', 'https://www.youtube.com/watch?v=' + id);

  try {
    requestSignal.throwIfAborted();
    const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: requestSignal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw providerError(response);
    }
    const result = await readMetadata(response);
    if (result?.status !== true) throw providerError(response);
    if (result.data?.id !== id || !Array.isArray(result.data.medias)) {
      throw new MediaError(502, 'prexzy_bad_response', 'Prexzy devolvió datos que no corresponden al vídeo solicitado.');
    }
    return selectTracks(result.data.medias, format);
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new MediaError(504, 'prexzy_timeout', 'Prexzy tardó demasiado en responder.');
    if (error instanceof MediaError) throw error;
    throw new MediaError(502, 'prexzy_upstream', 'No se pudo conectar con Prexzy.');
  }
}
