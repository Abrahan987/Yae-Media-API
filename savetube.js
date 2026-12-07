import { setTimeout as delay } from 'node:timers/promises';
import { MediaError } from './media.js';

const base = 'https://savetube.online';
const jsonLimit = 128 * 1024;
const maxPolls = 9;
const resolveTimeout = 45_000;
const pending = new Set(['queued', 'processing']);
const audioFormats = new Set(['m4a', 'aac', 'mp3', 'webm', 'opus', 'ogg', 'wav']);
const videoFormats = new Set(['mp4', 'webm']);
const sleep = (ms, signal) => delay(ms, undefined, { signal });

export const SAVETUBE_AUDIO_LIMIT = 20 * 1024 ** 2;
export const SAVETUBE_VIDEO_LIMIT = 56 * 1024 ** 2;
const remuxBudget = 38 * 1024 ** 2;
const heavyVideo = 12 * 1024 ** 2;

function signedFile(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  let url;
  try { url = new URL(value, base); }
  catch { return null; }
  if (url.origin !== base || url.username || url.password || url.search || url.hash ||
      !/^\/api\/file\/[A-Za-z0-9_-]{1,4000}$/.test(url.pathname)) return null;
  return url;
}

function sizeOf(format) {
  if (format.filesize == null || format.filesize === 0 || format.filesize === '') return 0;
  const size = Number(format.filesize);
  return Number.isSafeInteger(size) && size > 0 ? size : Infinity;
}

function selectTracks(formats, format) {
  const candidates = formats
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      url: signedFile(item.downloadUrl),
      size: sizeOf(item),
      ext: item.ext,
      height: Number(item.height),
      codec: typeof item.vcodec === 'string' ? item.vcodec : '',
      hasAudio: item.hasAudio === true,
      hasVideo: item.hasVideo === true
    }))
    .filter(item => item.url);
  const audioRank = item => item.ext === 'm4a' ? 0 : item.ext === 'mp3' ? 1 : 2;
  const smallAudio = candidates
    .filter(item => item.hasAudio && !item.hasVideo && audioFormats.has(item.ext) && item.size <= SAVETUBE_AUDIO_LIMIT)
    .sort((a, b) => audioRank(a) - audioRank(b) || Number(!a.size) - Number(!b.size) || a.size - b.size);
  const audioOnly = smallAudio[0];
  if (format === 'mp3') {
    const combined = candidates.filter(item => item.hasAudio && item.hasVideo &&
      videoFormats.has(item.ext) && item.size <= SAVETUBE_AUDIO_LIMIT)
      .sort((a, b) => Number(!a.size) - Number(!b.size) || a.size - b.size)[0];
    const audio = audioOnly ?? combined;
    if (!audio) throw new MediaError(422, 'savetube_format', 'SaveTube no entregó una pista de audio dentro del límite.');
    return { audio: { url: audio.url, size: audio.size } };
  }

  const videoRank = item => item.ext === 'mp4' ? (/^(avc1|h264)/i.test(item.codec) ? 0 : 1) : 2;
  const videoChoices = candidates.filter(item => item.hasVideo && videoFormats.has(item.ext) &&
    Number.isInteger(item.height) && item.height > 0 && item.height <= 1080 &&
    item.size <= remuxBudget)
    .map(item => ({
      ...item,
      audio: item.hasAudio ? undefined : smallAudio.find(track =>
        track.size === 0 || item.size === 0 || item.size + track.size <= remuxBudget)
    }))
    .filter(item => item.hasAudio || item.audio);
  const preferred = videoChoices.filter(item => item.height <= 480);
  const bestHeight = preferred.reduce((height, item) => Math.max(height, item.height), 0);
  const compatible = preferred.filter(item => item.height >= Math.min(bestHeight, 360) && videoRank(item) === 0);
  const quality = compatible.length ? compatible : preferred.length ? preferred : videoChoices;
  const direction = preferred.length ? -1 : 1;
  const videoByQuality = quality.sort((a, b) => direction * (a.height - b.height) ||
    videoRank(a) - videoRank(b) || Number(b.hasAudio) - Number(a.hasAudio) ||
    Number(!a.size) - Number(!b.size) || a.size - b.size)[0];
  if (!videoByQuality) throw new MediaError(422, 'savetube_format', 'SaveTube no entregó un vídeo con audio dentro del límite.');
  const transferSize = item => item.size > 0 && (!item.audio || item.audio.size > 0)
    ? item.size + (item.audio?.size ?? 0) : 0;
  const selectedBytes = transferSize(videoByQuality);
  const lighter = selectedBytes > heavyVideo && quality.find(item => {
    const bytes = transferSize(item);
    return item.height >= 360 && item.height < videoByQuality.height &&
      videoRank(item) <= videoRank(videoByQuality) && bytes > 0 && bytes <= selectedBytes * 0.8;
  });
  const video = lighter || videoByQuality;
  const result = { video: { url: video.url, size: video.size } };
  if (video.audio) result.audio = { url: video.audio.url, size: video.audio.size };
  return result;
}

async function responseJson(response) {
  if (!response.body) return null;
  if (Number(response.headers.get('content-length')) > jsonLimit) {
    await response.body.cancel().catch(() => {});
    throw new MediaError(502, 'savetube_bad_response', 'La respuesta de SaveTube excedió el límite.');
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
      if (length > jsonLimit) {
        throw new MediaError(502, 'savetube_bad_response', 'La respuesta de SaveTube excedió el límite.');
      }
      chunks.push(next.value);
    }
    try { return JSON.parse(Buffer.concat(chunks, length).toString('utf8')); }
    catch { return null; }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function retrySeconds(response) {
  const value = response.headers.get('retry-after');
  if (!value) return 10;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(10, Math.min(seconds, 3600)) : 10;
}

function providerError(response, data) {
  if (response.status === 429 || ['rate_limited', 'youtube_rate_limited'].includes(data?.code)) {
    const error = new MediaError(429, 'savetube_rate_limited', 'SaveTube limitó las solicitudes. Probá más tarde.');
    error.retryAfter = retrySeconds(response);
    return error;
  }
  if (response.status === 401 || response.status === 403 || data?.code === 'youtube_bot_check') {
    return new MediaError(502, 'savetube_access', 'SaveTube rechazó esta solicitud o el origen pidió verificación.');
  }
  if (response.status === 404 || ['format_unavailable', 'invalid_url'].includes(data?.code)) {
    return new MediaError(422, 'savetube_format', 'El vídeo o formato no está disponible en SaveTube.');
  }
  if (['busy', 'service_paused', 'queue_unavailable'].includes(data?.code)) {
    return new MediaError(503, 'savetube_busy', 'SaveTube está temporalmente ocupado.');
  }
  return new MediaError(502, 'savetube_upstream', 'SaveTube no pudo resolver el vídeo.');
}

export async function resolveSaveTube(id, format, signal, { fetchImpl = fetch, wait = sleep } = {}) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(id) || !['mp3', 'mp4'].includes(format)) {
    throw new MediaError(400, 'savetube_input', 'El vídeo o formato de SaveTube es inválido.');
  }
  const timeout = AbortSignal.timeout(resolveTimeout);
  const end = performance.now() + resolveTimeout;
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const request = async (url, body) => {
    const headers = { Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetchImpl(url, {
      ...(body ? { method: 'POST', body } : {}),
      headers, signal: requestSignal, redirect: 'error'
    });
    if (response.status === 429) {
      await response.body?.cancel().catch(() => {});
      return { response, data: null };
    }
    const data = await responseJson(response);
    return { response, data };
  };

  try {
    requestSignal.throwIfAborted();
    const body = JSON.stringify({ url: 'https://www.youtube.com/watch?v=' + id });
    let { response, data } = await request(base + '/api/download', body);
    const accepted = () => response.status === 202 || pending.has(data?.status);
    if (!response.ok || (!accepted() && data?.ok !== true)) throw providerError(response, data);

    const job = data?.jobId;
    if (accepted()) {
      if (typeof job !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(job)) {
        throw new MediaError(502, 'savetube_bad_response', 'SaveTube no devolvió un identificador de trabajo válido.');
      }
      const jobUrl = base + '/api/jobs/' + job;
      let pause = 2_000;
      let limited = false;
      for (let attempt = 0; attempt < maxPolls; attempt++) {
        if (performance.now() + pause >= end) break;
        await wait(pause, requestSignal);
        ({ response, data } = await request(jobUrl));
        if (response.status === 429 || data?.code === 'rate_limited') {
          const retry = retrySeconds(response) * 1000;
          if (limited || performance.now() + retry >= end) throw providerError(response, data);
          limited = true;
          pause = retry;
          continue;
        }
        if (!response.ok || (!accepted() && data?.ok !== true)) throw providerError(response, data);
        if (!accepted()) break;
        pause = Math.min(5_000, pause + 1_000);
      }
    }
    if (accepted()) {
      throw new MediaError(504, 'savetube_timeout', 'SaveTube tardó demasiado en responder.');
    }
    if ((data.status && data.status !== 'ready') || !Array.isArray(data.formats)) {
      throw providerError(response, data);
    }
    return selectTracks(data.formats, format);
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new MediaError(504, 'savetube_timeout', 'SaveTube tardó demasiado en responder.');
    if (error instanceof MediaError) throw error;
    throw new MediaError(502, 'savetube_upstream', 'No se pudo conectar con SaveTube.');
  }
}
