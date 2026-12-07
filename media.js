import { execFile, spawn } from 'node:child_process';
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

export const tracksDirectory = fileURLToPath(new URL('./tracks/', import.meta.url));

export class MediaError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const shortHosts = new Set(['youtu.be', 'www.youtu.be']);
const validId = /^[\w-]{11}$/;

export function videoId(input) {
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

async function saveTubeTrack(track, path, limit, signal) {
  const url = track.url;
  if (!(url instanceof URL) || url.origin !== 'https://savetube.online' || url.username || url.password ||
      !/^\/api\/file\/[\w-]+$/.test(url.pathname)) {
    throw new MediaError(502, 'savetube_invalid_source', 'SaveTube devolvió una dirección de archivo incompatible.');
  }
  // The observed file route streams the media directly. Do not follow redirects to an unvalidated origin.
  const response = await fetch(url, { signal, redirect: 'error', headers: { 'Accept-Encoding': 'identity' } }).catch(() => {
    signal.throwIfAborted();
    throw new MediaError(502, 'savetube_download', 'No se pudo conectar con el archivo de SaveTube.');
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    const error = new MediaError(response.status === 429 ? 429 : 502, 'savetube_download', 'SaveTube no pudo entregar el archivo.');
    if (response.status === 429) {
      const retry = Number(response.headers.get('retry-after'));
      error.retryAfter = Number.isSafeInteger(retry) && retry > 0 ? Math.min(retry, 3600) : 60;
    }
    throw error;
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > limit || (type && !/^(?:audio\/|video\/|application\/octet-stream$)/.test(type))) {
    await response.body.cancel();
    throw new MediaError(declared > limit ? 413 : 502, 'savetube_invalid_media', 'El archivo es demasiado grande o su formato no es compatible.');
  }
  let bytes = 0;
  const meter = new Transform({ transform(chunk, _encoding, done) {
    bytes += chunk.length;
    if (bytes > limit) return done(new MediaError(413, 'savetube_too_large', 'El archivo de SaveTube supera el límite de tamaño.'));
    done(null, chunk);
  } });
  try {
    await pipeline(response.body, meter, createWriteStream(path, { flags: 'wx' }), { signal });
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof TypeError)) throw error;
    throw new MediaError(502, 'savetube_incomplete', 'Se interrumpió la descarga desde SaveTube.');
  }
  if (!bytes || (declared && bytes !== declared)) {
    throw new MediaError(502, 'savetube_incomplete', 'SaveTube entregó un archivo incompleto.');
  }
}

async function saveTubeTracks(path, signal) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', ...localMediaReader, '-show_entries',
    'stream=codec_type,codec_name,height,width,pix_fmt:format=duration', '-of', 'json', path],
  { signal, maxBuffer: 128 * 1024, killSignal: 'SIGKILL' });
  const data = JSON.parse(stdout);
  const duration = Number(data.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 30 * 60) {
    throw new MediaError(422, 'savetube_duration', 'SaveTube admite archivos de hasta 30 minutos con duración conocida.');
  }
  return data.streams ?? [];
}

async function downloadSaveTube(id, format, directory, output, signal) {
  if (id.startsWith('search:')) id = await saveTubeSearch(id.slice(7), signal);
  const { audio, video } = await resolveSaveTube(id, format, signal);
  const inputVideo = join(directory, 'source-video.bin');
  const inputAudio = join(directory, 'source-audio.bin');
  const cancel = new AbortController();
  const transfer = AbortSignal.any([signal, cancel.signal, AbortSignal.timeout(90_000)]);
  const jobs = [];
  if (video) jobs.push(saveTubeTrack(video, inputVideo, SAVETUBE_VIDEO_LIMIT, transfer));
  if (audio) jobs.push(saveTubeTrack(audio, inputAudio, SAVETUBE_AUDIO_LIMIT, transfer));
  try {
    await Promise.all(jobs).catch(async error => {
      cancel.abort(error);
      await Promise.allSettled(jobs);
      throw error;
    });
    const encode = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    const firstInput = video ? inputVideo : inputAudio;
    const first = await saveTubeTracks(firstInput, encode);
    const second = video && audio ? await saveTubeTracks(inputAudio, encode) : undefined;
    const audioStream = (second ?? first).find(stream => stream.codec_type === 'audio');
    const videoStream = first.find(stream => stream.codec_type === 'video');
    if (!audioStream || (format === 'mp4' && !videoStream)) {
      throw new MediaError(422, 'missing_track', 'No se encontraron las pistas necesarias en la respuesta de SaveTube.');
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
    await exec('ffmpeg', [...args, '-map_metadata', '-1', output], { signal: encode, killSignal: 'SIGKILL' });
    if ((await stat(output)).size > saveTubeOutputLimit) {
      throw new MediaError(413, 'savetube_too_large', 'El archivo final supera los 40 MiB permitidos para Yae.');
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MediaError) throw error;
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new MediaError(504, 'savetube_timeout', 'La descarga o conversión de SaveTube tardó demasiado.');
    }
    if (error.code === 'ENOSPC' || /no space left/i.test(error.stderr ?? '')) {
      throw new MediaError(503, 'storage_busy', 'El almacenamiento está ocupado.');
    }
    throw new MediaError(502, 'savetube_invalid_media', 'No se pudo preparar un archivo compatible con Yae.');
  } finally {
    await Promise.allSettled([rm(inputAudio, { force: true }), rm(inputVideo, { force: true })]);
  }
}

export function downloadArgs(format, directory) {
  const args = [
    '--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-progress',
    '--no-cache-dir', '--no-simulate', '--quiet', '--js-runtimes', 'node',
    '--socket-timeout', '15', '--retries', '2', '--fragment-retries', '2',
    '--abort-on-unavailable-fragments', '--match-filters', '!is_live',
    '--paths', directory, '--output', 'media.%(ext)s'
  ];
  if (format === 'mp3') {
    return [...args, '-f', 'bestaudio/best', '--extract-audio', '--audio-format', 'mp3', '--audio-quality', '128K'];
  }
  const combined = 'b[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<=720]';
  const separate = 'bv[ext=mp4][vcodec^=avc1][height<=720]+ba[ext=m4a][acodec^=mp4a]';
  return [...args, '-f', combined + '/' + separate, '--merge-output-format', 'mp4'];
}

function runDownloader(args, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const group = process.platform !== 'win32';
    const child = spawn('yt-dlp', args, {
      shell: false, windowsHide: true, detached: group, stdio: ['ignore', 'ignore', 'pipe']
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    function stop() {
      if (!child.pid) return;
      try {
        if (group) process.kill(-child.pid, 'SIGKILL');
        else child.kill();
      } catch (error) { if (error.code !== 'ESRCH') console.error('worker-stop', error.code); }
    }
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', () => reject(new MediaError(500, 'worker_unavailable', 'No se pudo iniciar el descargador.')));
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      if (code === 0) return resolve();
      if (/confirm you.{0,6}re not a bot|confirm (?:that )?you are not a bot/i.test(stderr)) {
        return reject(new MediaError(502, 'source_verification', 'YouTube exige verificación a este servidor para entregar el video.'));
      }
      if (/private video|video (?:is )?unavailable|removed|members.only|requested format is not available|age.restricted/i.test(stderr)) {
        return reject(new MediaError(422, 'unavailable', 'El video o formato solicitado no está disponible para descarga pública.'));
      }
      if (/no space left/i.test(stderr)) return reject(new MediaError(503, 'storage_busy', 'El almacenamiento está ocupado.'));
      console.error('yt-dlp', code, stderr.replace(/https?:\/\/\S+/g, '[URL]').slice(-550));
      reject(new MediaError(502, 'upstream_error', 'YouTube no entregó el contenido. Probá más tarde.'));
    });
  });
}

export async function download(id, format, directory, signal) {
  let path = join(directory, 'media.' + format);
  if (id.startsWith('savetube:')) {
    await downloadSaveTube(id.slice('savetube:'.length), format, directory, path, signal);
  } else if (id.startsWith('catalog:')) {
    const name = id.slice('catalog:'.length);
    const input = join(tracksDirectory, name);
    if (format !== 'mp3') throw new MediaError(422, 'missing_track', 'La pista del catálogo contiene solo audio.');
    if (/\.mp3$/i.test(name)) path = input;
    else await exec('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', 'wav',
      '-i', input, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', path],
      { signal, killSignal: 'SIGKILL' });
  } else if (id.startsWith('https:')) {
    await convertPublicFile(id, format, directory, signal);
  } else {
    const source = id.startsWith('search:') ? 'ytsearch1:' + id.slice(7) : 'https://www.youtube.com/watch?v=' + id;
    await runDownloader([...downloadArgs(format, directory), '--', source], signal);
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
  ttlMs = 10 * 60_000, timeoutMs = 8 * 60_000 } = {}) {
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
      new MediaError(504, 'timeout', 'La preparación del archivo agotó el tiempo disponible.')
    ), timeoutMs);
    try {
      entry.directory = await mkdtemp(join(tmpdir(), 'yae-media-'));
      entry.controller.signal.throwIfAborted();
      entry.file = await produce(id, format, entry.directory, entry.controller.signal);
      entry.used = Date.now();
      trim();
      return entry.file;
    } catch (error) {
      evict(entry);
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
      if (!entry) {
        if (active >= workers) throw new MediaError(503, 'busy', 'El servidor está ocupado. Reintentá en unos segundos.');
        entry = { key, used: Date.now(), users: 0, controller: new AbortController() };
        entries.set(key, entry);
        active++;
        entry.ready = prepare(entry, id, format);
      }
      entry.users++;
      let released = false;
      return {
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
