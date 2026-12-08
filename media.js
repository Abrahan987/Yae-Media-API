import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSaveTube, SAVETUBE_AUDIO_LIMIT, SAVETUBE_VIDEO_LIMIT } from './savetube.js';
import { isPrexzyFile, resolvePrexzy } from './prexzy.js';
import { isJereFile, resolveJere } from './jere.js';
import { createProviderRouter } from './provider-routing.js';
import { downloadPublicYoutube } from './youtube-public.js';
import { downloadSocialVideo } from './social-download.js';
import { parseSocialVideo, resolveSocialVideo } from './social-urls.js';

export const tracksDirectory = fileURLToPath(new URL('./tracks/', import.meta.url));

export class MediaError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function asMediaError(cause) {
  if (cause instanceof MediaError || !Number.isInteger(cause?.status)) return cause;
  const error = new MediaError(cause.status, cause.code, cause.message);
  if (cause.status === 429 && Number.isSafeInteger(cause.retryAfter) && cause.retryAfter > 0) {
    error.retryAfter = cause.retryAfter;
  }
  return error;
}

const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const shortHosts = new Set(['youtu.be', 'www.youtu.be']);
const validId = /^[\w-]{11}$/;

export function videoId(input) {
  if (typeof input !== 'string') return null;
  input = input.trim();
  if (validId.test(input)) return input;
  let url;
  try { url = new URL(input); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const parts = url.pathname.split('/');
  let id;
  if (shortHosts.has(url.hostname) && parts.length === 2) id = parts[1];
  if (youtubeHosts.has(url.hostname)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else if (parts.length === 3 && ['shorts', 'live', 'embed'].includes(parts[1])) id = parts[2];
  }
  return id && validId.test(id) ? id : null;
}

const exec = promisify(execFile);
const fileHosts = new Set(['raw.githubusercontent.com', 'upload.wikimedia.org', 'storage.googleapis.com', 'media.w3.org']);
const filePath = /\.(?:mp[34]|m4[av]|webm|mov|mkv|wav|ogg|ogv|oga|flac)$/i;
const localMediaReader = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp3,matroska,webm,wav,ogg,flac,aac'];
const saveTubeOutputLimit = 40 * 1024 ** 2;
const sources = {
  savetube: {
    name: 'savetube', label: 'SaveTube', resolve: resolveSaveTube,
    accepts: url => url.origin === 'https://savetube.online' && !url.search && /^\/api\/file\/[\w-]+$/.test(url.pathname)
  },
  prexzy: { name: 'prexzy', label: 'Prexzy', resolve: resolvePrexzy, accepts: isPrexzyFile }
};
if (process.env.JERE_API_KEY?.trim()) {
  sources.jere = {
    name: 'jere', label: 'Jere-API', resolve: resolveJere, accepts: isJereFile,
    formats: ['mp4'], dailyLimit: 200, redirects: 4, expectedMs: 22_000
  };
}

function trackError(source, status, code, message) {
  return new MediaError(status, source.name + '_' + code, message.replace('SaveTube', source.label));
}

export function publicMediaUrl(input) {
  let url;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !filePath.test(url.pathname)) return null;
  const r2 = /^pub-[a-f0-9]{32}\.r2\.dev$/.test(url.hostname);
  if (!r2 && !fileHosts.has(url.hostname)) return null;
  url.hash = '';
  return url.href;
}

export function fileLabel(id) {
  return validId.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 20);
}

async function convertPublicFile(url, format, directory, signal) {
  const input = join(directory, 'input.bin');
  const output = join(directory, 'media.' + format);
  let response;
  try {
    response = await fetch(url, { signal, redirect: 'error' });
  } catch (error) {
    signal.throwIfAborted();
    throw new MediaError(502, 'source_fetch', 'No se pudo abrir el archivo público.');
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new MediaError([401, 403, 404, 410].includes(response.status) ? 422 : 502, 'source_fetch', 'El origen respondió HTTP ' + response.status + ' al pedir el archivo.');
  }
  try {
    await pipeline(response.body, createWriteStream(input, { flags: 'wx' }), { signal });
    const reader = localMediaReader;
    const { stdout } = await exec('ffprobe', ['-v', 'error', ...reader, '-show_entries', 'stream=codec_type,codec_name,height,width,pix_fmt', '-of', 'json', input], { signal });
    const streams = JSON.parse(stdout).streams;
    const audio = streams.find(s => s.codec_type === 'audio');
    const video = streams.find(s => s.codec_type === 'video');
    if (!audio || (format === 'mp4' && !video)) throw new MediaError(422, 'missing_track', 'El archivo carece de una pista necesaria para ese formato.');
    let options = ['-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k'];
    if (format === 'mp4') {
      const copy = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' && video.height <= 720 && video.width <= 1280;
      const encode = ['-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-pix_fmt', 'yuv420p',
        '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"];
      options = ['-map', '0:v:0', '-map', '0:a:0', ...(copy ? ['-c:v', 'copy'] : encode),
        '-c:a', audio.codec_name === 'aac' ? 'copy' : 'aac', '-movflags', '+faststart'];
    }
    await exec('ffmpeg', ['-nostdin', '-v', 'error', ...reader, '-threads', '2', '-i', input,
      '-map_metadata', '-1', ...options, output], { signal, killSignal: 'SIGKILL' });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MediaError) throw error;
    if (error.code === 'ENOSPC' || /no space left/i.test(error.stderr ?? '')) throw new MediaError(503, 'storage_busy', 'El almacenamiento está ocupado.');
    if (typeof error.code !== 'number') throw error;
    throw new MediaError(422, 'invalid_media', 'El archivo no contiene audio o video compatible.');
  } finally {
    await rm(input, { force: true });
  }
}

async function saveTubeSearch(query, signal) {
  const lookup = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  try {
    const { stdout } = await exec('yt-dlp', ['--ignore-config', '--no-plugin-dirs', '--skip-download',
      '--flat-playlist', '--dump-single-json', '--no-cache-dir', '--js-runtimes', 'node',
      '--socket-timeout', '10', '--retries', '0', '--', 'ytsearch1:' + query],
    { signal: lookup, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, windowsHide: true });
    const id = JSON.parse(stdout).entries?.[0]?.id;
    if (typeof id === 'string' && validId.test(id)) return id;
    throw new MediaError(404, 'track_not_found', 'La búsqueda no encontró un video.');
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MediaError) throw error;
    if (lookup.aborted) throw new MediaError(504, 'search_timeout', 'La búsqueda tardó demasiado. También podés pasar un enlace de YouTube.');
    throw new MediaError(502, 'search_unavailable', 'La búsqueda no está disponible. Probá con un enlace de YouTube.');
  }
}

function fullFileSize(header, offset = 0) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header ?? '');
  if (!match) return null;
  const size = Number(match[3]);
  return Number.isSafeInteger(size) && size > offset && Number(match[1]) === offset && Number(match[2]) === size - 1 ? size : null;
}

async function fetchProviderFile(source, url, signal, rangeHeaders = {}) {
  const headers = { 'Accept-Encoding': 'identity', ...rangeHeaders };
  try {
    if (!source.redirects) return await fetch(url, { signal, redirect: 'error', headers });
    // Jere's signed media uses a Googlevideo redirector. Validate every hop before sending a request.
    for (let hops = 0; ; hops++) {
      const response = await fetch(url, { signal, redirect: 'manual', headers });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location || hops >= source.redirects) {
        throw trackError(source, 502, 'download', 'El proveedor no devolvió un enlace de archivo válido.');
      }
      url = new URL(location, url);
      if (!source.accepts(url)) {
        throw trackError(source, 502, 'invalid_source', 'El proveedor redirigió el archivo a un origen incompatible.');
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MediaError) throw error;
    const code = error.cause?.code;
    if (typeof code === 'string' && /^[A-Z0-9_]{2,32}$/.test(code)) console.warn(source.name + '-file-network', code);
    throw trackError(source, 502, 'download', 'No se pudo conectar con el archivo de SaveTube.');
  }
}

async function rejectProviderFile(source, response) {
  await response.body?.cancel().catch(() => {});
  console.warn(source.name + '-file-status', response.status);
  if (response.status === 401 || response.status === 403) {
    throw trackError(source, 502, 'file_access', 'SaveTube no autorizó la entrega del archivo desde este servidor.');
  }
  if (response.status === 404 || response.status === 410) {
    throw trackError(source, 502, 'file_unavailable', 'El archivo temporal de SaveTube ya no está disponible. Reintentá en unos segundos.');
  }
  if (response.ok) {
    throw trackError(source, 502, 'incomplete', 'SaveTube no entregó el rango completo del archivo.');
  }
  const error = trackError(source, response.status === 429 ? 429 : 502, 'download', 'SaveTube no pudo entregar el archivo.');
  if (response.status === 429) {
    const retry = Number(response.headers.get('retry-after'));
    error.retryAfter = Number.isSafeInteger(retry) && retry > 0 ? Math.min(retry, 3600) : 60;
  }
  throw error;
}

function startTrackAttempt(source, parentSignal) {
  const controller = new AbortController();
  let timer;
  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(trackError(source, 504, 'transfer_idle',
      'SaveTube dejó de enviar el archivo. Probá de nuevo o elegí un video más corto.')), 30_000);
    timer.unref?.();
  }
  refresh();
  return {
    signal: AbortSignal.any([parentSignal, controller.signal]),
    get idle() { return controller.signal.aborted; },
    refresh,
    close() { clearTimeout(timer); }
  };
}

async function writeProviderBody(source, body, path, limit, attempt, offset = 0) {
  let bytes = offset;
  const meter = new Transform({ transform(chunk, _encoding, done) {
    bytes += chunk.length;
    if (bytes > limit) return done(trackError(source, 413, 'too_large', 'El archivo de SaveTube supera el límite de tamaño.'));
    if (chunk.length) attempt.refresh();
    done(null, chunk);
  } });
  await pipeline(body, meter, createWriteStream(path, { flags: offset ? 'a' : 'wx' }), { signal: attempt.signal });
  return bytes;
}

const mediaContentType = response => response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
const identityEncoding = response => (response.headers.get('content-encoding') ?? 'identity').toLowerCase() === 'identity';

async function downloadTrack(source, track, path, limit, signal) {
  const url = track.url;
  if (!(url instanceof URL) || url.protocol !== 'https:' || url.username || url.password || url.port || !source.accepts(url)) {
    throw trackError(source, 502, 'invalid_source', 'SaveTube devolvió una dirección de archivo incompatible.');
  }
  let attempt = startTrackAttempt(source, signal);
  try {
    const response = await fetchProviderFile(source, url, attempt.signal);
    attempt.refresh();
    const rangeSize = response.status === 206 ? fullFileSize(response.headers.get('content-range')) : null;
    if ((response.status !== 200 && !rangeSize) || !response.body) {
      await rejectProviderFile(source, response);
    }
    const type = mediaContentType(response);
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (rangeSize && contentLength && rangeSize !== contentLength) {
      await response.body.cancel().catch(() => {});
      throw trackError(source, 502, 'incomplete', 'SaveTube entregó un archivo con un tamaño inconsistente.');
    }
    const declared = rangeSize ?? contentLength;
    if (declared > limit || (type && !/^(?:audio\/|video\/|application\/octet-stream$)/.test(type))) {
      await response.body.cancel();
      throw trackError(source, declared > limit ? 413 : 502, 'invalid_media', 'El archivo es demasiado grande o su formato no es compatible.');
    }
    let bytes;
    try {
      bytes = await writeProviderBody(source, response.body, path, limit, attempt);
    } catch (error) {
      signal.throwIfAborted();
      if (!attempt.idle && !(error instanceof TypeError)) throw error;
      const interrupted = attempt.idle ? attempt.signal.reason :
        trackError(source, 502, 'incomplete', 'Se interrumpió la descarga desde SaveTube.');
      attempt.close();
      if (!Number.isSafeInteger(declared) || declared <= 0 || !identityEncoding(response) ||
          response.headers.get('accept-ranges')?.toLowerCase() === 'none') throw interrupted;
      const partial = await stat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      const offset = partial?.size ?? 0;
      if (!partial?.isFile() || !offset || offset >= declared) throw interrupted;
      const etag = response.headers.get('etag');
      const validator = /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag ?? '') ? etag : null;
      attempt = startTrackAttempt(source, signal);
      const resumed = await fetchProviderFile(source, url, attempt.signal, {
        Range: `bytes=${offset}-`,
        ...(validator ? { 'If-Range': validator } : {})
      });
      attempt.refresh();
      if (resumed.status !== 206 || !resumed.body) await rejectProviderFile(source, resumed);
      const resumedLength = resumed.headers.get('content-length');
      const resumedType = mediaContentType(resumed);
      if (!identityEncoding(resumed) || fullFileSize(resumed.headers.get('content-range'), offset) !== declared ||
          (resumedLength !== null && Number(resumedLength) !== declared - offset) ||
          (resumedType && resumedType !== type && resumedType !== 'application/octet-stream') ||
          (validator && resumed.headers.has('etag') && resumed.headers.get('etag') !== validator)) {
        await resumed.body.cancel().catch(() => {});
        throw interrupted;
      }
      try {
        await writeProviderBody(source, resumed.body, path, declared, attempt, offset);
        bytes = (await stat(path)).size;
      } catch (error) {
        attempt.signal.throwIfAborted();
        if (error instanceof TypeError) throw interrupted;
        throw error;
      }
    }
    if (!bytes || (declared && bytes !== declared)) {
      throw trackError(source, 502, 'incomplete', 'SaveTube entregó un archivo incompleto.');
    }
  } finally {
    attempt.close();
  }
}

async function inspectTracks(path, signal, source = sources.savetube) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', ...localMediaReader, '-show_entries',
    'stream=codec_type,codec_name,height,width,pix_fmt:format=duration', '-of', 'json', path],
  { signal, maxBuffer: 128 * 1024, killSignal: 'SIGKILL' });
  const data = JSON.parse(stdout);
  const duration = Number(data.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 30 * 60) {
    throw trackError(source, 422, 'duration', 'SaveTube admite archivos de hasta 30 minutos con duración conocida.');
  }
  return data.streams ?? [];
}

async function downloadProvider(source, {id, format, directory, output, signal, timings}) {
  const resolveStarted = performance.now();
  let tracks;
  try {
    tracks = await source.resolve(id, format, signal);
  } finally {
    timings.resolve = performance.now() - resolveStarted;
  }
  const { audio, video } = tracks;
  const inputVideo = join(directory, 'source-video.bin');
  const inputAudio = join(directory, 'source-audio.bin');
  const cancel = new AbortController();
  let phaseStarted = performance.now();
  const transferDeadline = AbortSignal.timeout(75_000);
  const transfer = AbortSignal.any([signal, cancel.signal, transferDeadline]);
  const jobs = [];
  if (video) jobs.push(downloadTrack(source, video, inputVideo, SAVETUBE_VIDEO_LIMIT, transfer));
  if (audio) jobs.push(downloadTrack(source, audio, inputAudio, SAVETUBE_AUDIO_LIMIT, transfer));
  let conversionDeadline;
  let probes = [];
  try {
    await Promise.all(jobs).catch(async error => {
      cancel.abort(error);
      await Promise.allSettled(jobs);
      throw error;
    });
    timings.transfer = performance.now() - phaseStarted;
    phaseStarted = performance.now();
    conversionDeadline = AbortSignal.timeout(40_000);
    const encode = AbortSignal.any([signal, cancel.signal, conversionDeadline]);
    const firstInput = video ? inputVideo : inputAudio;
    const inputs = video && audio ? [firstInput, inputAudio] : [firstInput];
    probes = inputs.map(path => inspectTracks(path, encode, source));
    const [first, second] = await Promise.all(probes);
    const audioStream = (second ?? first).find(stream => stream.codec_type === 'audio');
    const videoStream = first.find(stream => stream.codec_type === 'video');
    if (!audioStream || (format === 'mp4' && !videoStream)) {
      throw new MediaError(422, 'missing_track', `No se encontraron las pistas necesarias en la respuesta de ${source.label}.`);
    }
    const args = ['-nostdin', '-v', 'error', ...localMediaReader, '-threads', '2', '-i', firstInput];
    if (second) args.push(...localMediaReader, '-threads', '2', '-i', inputAudio);
    if (format === 'mp3') args.push('-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k');
    else {
      const copy = videoStream.codec_name === 'h264' && videoStream.pix_fmt === 'yuv420p' &&
        videoStream.height <= 720 && videoStream.width <= 1280;
      args.push('-map', '0:v:0', '-map', second ? '1:a:0' : '0:a:0');
      if (copy) args.push('-c:v', 'copy');
      else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-pix_fmt', 'yuv420p',
        '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2");
      args.push('-c:a', audioStream.codec_name === 'aac' ? 'copy' : 'aac', '-movflags', '+faststart', '-shortest');
    }
    // Stop oversized encodes early. A file exceeding the public cap is still rejected below.
    await exec('ffmpeg', [...args, '-map_metadata', '-1', '-fs', String(saveTubeOutputLimit + 1024 ** 2), output],
      { signal: encode, killSignal: 'SIGKILL' });
    if ((await stat(output)).size > saveTubeOutputLimit) {
      throw trackError(source, 413, 'too_large', 'El archivo final supera los 40 MiB permitidos para Yae.');
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MediaError) throw error;
    if (conversionDeadline?.aborted) {
      throw trackError(source, 504, 'encode_timeout', 'La conversión tardó demasiado. Probá con un video más corto.');
    }
    if (!conversionDeadline && transferDeadline.aborted) {
      throw trackError(source, 504, 'transfer_timeout', 'SaveTube tardó demasiado en entregar el archivo. Probá de nuevo.');
    }
    if (error.code === 'ENOSPC' || /no space left/i.test(error.stderr ?? '')) {
      throw new MediaError(503, 'storage_busy', 'El almacenamiento está ocupado.');
    }
    throw trackError(source, 502, 'invalid_media', 'No se pudo preparar un archivo compatible con Yae.');
  } finally {
    timings[conversionDeadline ? 'encode' : 'transfer'] = performance.now() - phaseStarted;
    cancel.abort();
    await Promise.allSettled(probes);
    await Promise.allSettled([rm(inputAudio, { force: true }), rm(inputVideo, { force: true })]);
  }
}

async function validateProviderMedia(path, format, signal) {
  const tracks = await inspectTracks(path, signal);
  const audio = tracks.find(track => track.codec_type === 'audio');
  const video = tracks.find(track => track.codec_type === 'video');
  if (format === 'mp3' ? audio?.codec_name !== 'mp3' : audio?.codec_name !== 'aac' || video?.codec_name !== 'h264') {
    throw new MediaError(502, 'provider_invalid_media', 'El proveedor no entregó un archivo compatible con Yae.');
  }
}

const routeDownload = createProviderRouter(Object.values(sources).map(source => ({
  name: source.name,
  formats: source.formats,
  dailyLimit: source.dailyLimit,
  expectedMs: source.expectedMs,
  download: args => downloadProvider(source, args)
})), {
  hedgeAfterMs: 8_000,
  maxAttempts: 3,
  makeError: (status, code, message) => new MediaError(status, code, message),
  validate: validateProviderMedia
});

const providerFileFailure = /^(savetube|prexzy|jere)_(download|file_unavailable|incomplete|upstream)$/;
const providerTimeout = /^(savetube|prexzy|jere)_(timeout|transfer_idle|transfer_timeout)$/;

export function withAnonymousYoutubeFallback(primary, fallback = downloadPublicYoutube) {
  let cooldownUntil = 0;
  return async function downloadYoutube(id, format, directory, signal, timings) {
    try {
      return await primary(id, format, directory, signal, timings);
    } catch (error) {
      signal.throwIfAborted();
      const failedTransfer = error.status === 502 && providerFileFailure.test(error.code);
      const timedOut = error.status === 504 && providerTimeout.test(error.code);
      if (!failedTransfer && !timedOut) throw error;
    }
    const retry = Math.ceil((cooldownUntil - Date.now()) / 1000);
    if (retry > 0) {
      const error = new MediaError(429, 'ytdlp_rate_limit', 'YouTube limitó temporalmente las descargas directas.');
      error.retryAfter = retry;
      throw error;
    }
    const output = join(directory, 'media.' + format);
    try {
      await fallback({ id, format, directory, output, signal, timings });
      await validateProviderMedia(output, format, signal);
    } catch (cause) {
      signal.throwIfAborted();
      const error = asMediaError(cause);
      if (error?.status === 429 && Number.isSafeInteger(error.retryAfter) && error.retryAfter > 0) {
        cooldownUntil = Date.now() + error.retryAfter * 1000;
      }
      throw error;
    }
    timings.provider = 'yt-dlp';
    return output;
  };
}

const downloadYoutube = withAnonymousYoutubeFallback(routeDownload);

async function downloadSocial(id, format, directory, output, signal, timings) {
  const [, platform, input] = /^social:(instagram|facebook|tiktok):(.+)$/.exec(id) ?? [];
  const link = parseSocialVideo(platform, input);
  if (!link || format !== 'mp4') {
    throw new MediaError(400, 'invalid_social_url', 'Pasá el enlace público a un video de la plataforma indicada.');
  }
  try {
    const started = performance.now();
    const url = await resolveSocialVideo(platform, link, signal);
    if (link.short) timings.resolve = performance.now() - started;
    await downloadSocialVideo({ platform, url, directory, output, signal, timings });
    timings.provider = platform;
  } catch (cause) {
    signal.throwIfAborted();
    throw asMediaError(cause);
  }
}

export async function download(id, format, directory, signal, timings = {}) {
  let path = join(directory, 'media.' + format);
  if (id.startsWith('catalog:')) {
    const name = id.slice('catalog:'.length);
    const input = join(tracksDirectory, name);
    if (format !== 'mp3') throw new MediaError(422, 'missing_track', 'La pista del catálogo contiene solo audio.');
    if (/\.mp3$/i.test(name)) path = input;
    else await exec('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'wav',
      '-i', input, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', path],
      { signal, killSignal: 'SIGKILL' });
  } else if (id.startsWith('social:')) {
    await downloadSocial(id, format, directory, path, signal, timings);
  } else if (id.startsWith('https:')) {
    await convertPublicFile(id, format, directory, signal);
  } else if (validId.test(id) || id.startsWith('search:')) {
    const video = id.startsWith('search:') ? await saveTubeSearch(id.slice(7), signal) : id;
    const provider = process.env.MEDIA_PROVIDER;
    if (Object.hasOwn(sources, provider) && !sources[provider].dailyLimit) {
      await downloadProvider(sources[provider], { id: video, format, directory, output: path, signal, timings });
      timings.provider = provider;
    } else {
      path = await downloadYoutube(video, format, directory, signal, timings);
    }
  } else {
    throw new MediaError(400, 'invalid_url', 'No se reconoció el origen del archivo.');
  }
  const file = await stat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    if (id.startsWith('search:')) throw new MediaError(404, 'track_not_found', 'La búsqueda no produjo una pista descargable.');
    throw new MediaError(422, 'unavailable', 'El video no produjo un archivo descargable. Los directos en curso no son compatibles.');
  });
  if (!file.isFile() || !file.size) throw new MediaError(502, 'empty_media', 'El proveedor entregó un archivo vacío.');
  return { path, size: file.size };
}

export function mediaStore({ produce = download, workers = 2, cacheBytes = 256 * 1024 ** 2,
  ttlMs = 10 * 60_000, timeoutMs = 110_000 } = {}) {
  const entries = new Map();
  let active = 0;

  function evict(entry) {
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
    if (entry.directory) void rm(entry.directory, { recursive: true, force: true, maxRetries: 3 })
      .catch(error => console.error('cache-cleanup', error.code));
  }

  function trim() {
    const finished = [...entries.values()].filter(entry => entry.file);
    let bytes = finished.reduce((sum, entry) => sum + entry.file.size, 0);
    for (const entry of finished.sort((a, b) => a.used - b.used)) {
      if (entry.users) continue;
      if (bytes > cacheBytes || Date.now() - entry.used >= ttlMs) {
        bytes -= entry.file.size;
        evict(entry);
      }
    }
  }

  async function prepare(entry, id, format) {
    const timer = setTimeout(() => entry.controller.abort(
      new MediaError(504, 'timeout', 'La preparación del archivo agotó el tiempo disponible. Probá con un video más corto o reintentá en unos minutos.')
    ), timeoutMs);
    try {
      entry.directory = await mkdtemp(join(tmpdir(), 'yae-media-'));
      entry.controller.signal.throwIfAborted();
      const file = await produce(id, format, entry.directory, entry.controller.signal, entry.timings);
      entry.controller.signal.throwIfAborted();
      entry.file = file;
      entry.used = Date.now();
      trim();
      return entry.file;
    } catch (error) {
      evict(entry);
      entry.controller.signal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(timer);
      active--;
    }
  }

  const sweep = setInterval(trim, Math.max(1000, Math.min(ttlMs, 60_000))).unref();
  return {
    acquire(id, format) {
      const key = id + '.' + format;
      let entry = entries.get(key);
      if (entry?.file && !entry.users && Date.now() - entry.used >= ttlMs) {
        evict(entry);
        entry = undefined;
      }
      const cache = entry ? (entry.file ? 'HIT' : 'SHARED') : 'MISS';
      if (!entry) {
        if (active >= workers) throw new MediaError(503, 'busy', 'El servidor está ocupado. Reintentá en unos segundos.');
        entry = { key, used: Date.now(), users: 0, controller: new AbortController(), timings: {} };
        entries.set(key, entry);
        active++;
        entry.ready = prepare(entry, id, format);
      }
      entry.users++;
      let released = false;
      return {
        cache,
        timings: entry.timings,
        ready: entry.ready,
        release() {
          if (released) return;
          released = true;
          entry.users--;
          entry.used = Date.now();
          if (!entry.users && !entry.file) {
            if (entries.get(key) === entry) entries.delete(key);
            entry.controller.abort(new MediaError(499, 'cancelled', 'El cliente cerró la conexión.'));
          }
          trim();
        }
      };
    },
    close() {
      clearInterval(sweep);
      for (const entry of entries.values()) {
        if (entry.file) evict(entry);
        else entry.controller.abort(new Error('Servidor detenido.'));
      }
    }
  };
}
