import { execFile } from 'node:child_process';
import { lstat, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const idPattern = /^[\w-]{11}$/;
const childVariables = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']);
const limits = { mp3: 20 * 1024 ** 2, mp4: 40 * 1024 ** 2 };
const formats = {
  mp3: ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '128K'],
  mp4: [
    '-f', 'bv[ext=mp4][vcodec^=avc1][height<=720]+ba[ext=m4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<=720]',
    '--merge-output-format', 'mp4', '--remux-video', 'mp4'
  ]
};
const ytFlags = [
  '--ignore-config', '--no-plugin-dirs', '--no-remote-components',
  '--no-cookies', '--no-cookies-from-browser', '--no-cache-dir', '--use-extractors', 'youtube',
  '--js-runtimes', 'node', '--xff', 'never', '--socket-timeout', '10',
  '--retries', '0', '--fragment-retries', '0', '--extractor-retries', '0',
  '--abort-on-unavailable-fragments', '--no-playlist', '--no-progress', '--quiet',
  '--match-filters', '!is_live & duration > 0 & duration <= 1200'
];

export class PublicYoutubeError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function downloadFailure(error) {
  if (error.code === 'ENOENT') {
    return new PublicYoutubeError(503, 'ytdlp_tool', 'yt-dlp no está disponible en el servidor.');
  }
  const details = typeof error.stderr === 'string' ? error.stderr : '';
  if (/\bHTTP(?: Error)? 429\b|too many requests|rate.limit(?:ed|ing)/i.test(details)) {
    const limited = new PublicYoutubeError(429, 'ytdlp_rate_limit', 'YouTube limitó temporalmente las solicitudes.');
    limited.retryAfter = 60;
    return limited;
  }
  if (/\bHTTP(?: Error)? (?:401|403)\b|sign in|log in|not a bot|private video|members.only|available in your (?:country|region)/i.test(details)) {
    return new PublicYoutubeError(403, 'ytdlp_access', 'YouTube requiere verificación o restringe el acceso a ese video.');
  }
  if (/max.filesize|file (?:size )?is too large/i.test(details)) {
    return new PublicYoutubeError(413, 'ytdlp_size', 'El archivo de YouTube supera el límite de tamaño.');
  }
  if (/video unavailable|not available|has been removed|requested format/i.test(details)) {
    return new PublicYoutubeError(422, 'ytdlp_unavailable', 'YouTube no entregó un archivo compatible.');
  }
  return new PublicYoutubeError(502, 'ytdlp_upstream', 'No se pudo preparar el archivo público de YouTube.');
}

export async function downloadPublicYoutube({ id, format, directory, output, signal, timings = {} }, run = exec) {
  signal.throwIfAborted();
  if (typeof id !== 'string' || id.length !== 11 || !idPattern.test(id) || !Object.hasOwn(formats, format)) {
    throw new PublicYoutubeError(400, 'ytdlp_input', 'Se requiere un ID válido de YouTube y un formato MP3 o MP4.');
  }
  const maximum = limits[format];
  const timeout = AbortSignal.timeout(45_000);
  const attempt = AbortSignal.any([signal, timeout]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => childVariables.has(name.toUpperCase())));
  const started = performance.now();
  try {
    await run('yt-dlp', [...ytFlags, '--max-filesize', String(maximum), '-o', 'youtube.%(ext)s',
      ...formats[format], '--', 'https://www.youtube.com/watch?v=' + id],
    { cwd: directory, env, signal: attempt, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, windowsHide: true });
    attempt.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) {
      throw new PublicYoutubeError(504, 'ytdlp_timeout', 'La descarga pública de YouTube tardó demasiado.');
    }
    throw downloadFailure(error);
  }
  const path = join(directory, 'youtube.' + format);
  const file = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!file?.isFile() || file.size === 0) {
    throw new PublicYoutubeError(422, 'ytdlp_unavailable', 'YouTube no entregó un archivo compatible dentro de los límites.');
  }
  if (file.size > maximum) {
    throw new PublicYoutubeError(413, 'ytdlp_size', 'El archivo de YouTube supera el límite de tamaño.');
  }
  signal.throwIfAborted();
  await rename(path, output);
  timings.transfer = performance.now() - started;
  return { path: output, size: file.size };
}
