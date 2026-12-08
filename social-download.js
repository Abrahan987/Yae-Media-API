import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const maximumSize = 40 * 1024 ** 2;
const maximumDuration = 30 * 60;
const extractors = { instagram: '^instagram$', facebook: '^facebook$,^facebook:reel$', tiktok: '^tiktok$' };
const labels = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok' };
const hosts = {
  instagram: new Set(['www.instagram.com', 'instagram.com']),
  facebook: new Set(['www.facebook.com', 'facebook.com', 'm.facebook.com']),
  tiktok: new Set(['www.tiktok.com', 'tiktok.com'])
};
const childVariables = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']);
const knownPlayback = '[format_id^=play][format_note!*=?watermark]';
const appPlayback = '[format_note="Playback video"]';
const webPlayback = '[format_id~="^(h264|bytevc1|h265)_[0-9]+p_[0-9]+(-[0-9]+)?$"][format_note!*=?watermark]';
const playbackFilters = [knownPlayback, appPlayback, webPlayback];
const tiktokFormats = [
  ...playbackFilters.flatMap(filter => ['b' + filter, 'bv' + filter + '+ba']),
  ...playbackFilters.map(filter => 'bv' + filter)
].join('/');
const ordinaryFormats = 'b[ext=mp4]/bv[ext=mp4]+ba[ext=m4a]/b/bv+ba/bv';
const localMedia = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov'];
const resize = "scale=w='min(iw,if(gte(iw,ih),1280,720))':h='min(ih,if(gte(iw,ih),720,1280))':force_original_aspect_ratio=decrease:force_divisible_by=2";

export class SocialDownloadError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function downloadFailure(error, platform, binary) {
  if (error instanceof SocialDownloadError) return error;
  if (error?.code === 'ENOENT') {
    return new SocialDownloadError(503, 'social_tool', 'El servidor no tiene disponible una herramienta de video.');
  }
  const details = typeof error?.stderr === 'string' ? error.stderr : '';
  if (error?.code === 'ENOSPC' || /no space left/i.test(details)) {
    return new SocialDownloadError(503, 'social_storage', 'No hay espacio temporal disponible para preparar el video.');
  }
  if (binary === 'ffprobe' || binary === 'ffmpeg') {
    return new SocialDownloadError(422, 'social_unavailable', 'El archivo recibido no se pudo preparar como video compatible.');
  }
  const name = labels[platform];
  if (/\bHTTP(?: Error)? 429\b|too many requests|rate.limit(?:ed|ing)/i.test(details)) {
    const limited = new SocialDownloadError(429, 'social_rate_limited', `${name} limitó temporalmente las solicitudes.`);
    limited.retryAfter = 60;
    return limited;
  }
  if (/\bHTTP(?: Error)? (?:401|403)\b|\b(?:login required|log in|sign in|private (?:video|post|account)|authentication|permission denied)\b|cookies? (?:are )?(?:required|needed)/i.test(details)) {
    return new SocialDownloadError(403, 'social_access', `${name} restringió el acceso público a esta publicación.`);
  }
  if (/\bHTTP(?: Error)? (?:404|410)\b|has been removed|(?:video|post) not found/i.test(details)) {
    return new SocialDownloadError(404, 'social_not_found', 'La publicación ya no está disponible.');
  }
  if (/max.filesize|file (?:size )?is too large/i.test(details)) return sizeError();
  if (platform === 'tiktok' && /requested format|no video formats/i.test(details)) {
    return new SocialDownloadError(422, 'tiktok_clean_unavailable', 'TikTok no ofreció una versión de reproducción identificada como sin marca.');
  }
  if (/unsupported url|no video|no (?:media|formats)|not available/i.test(details)) {
    return new SocialDownloadError(422, 'social_unavailable', 'La publicación no ofreció un video compatible.');
  }
  return new SocialDownloadError(502, 'social_upstream', `No se pudo obtener el video público de ${name}.`);
}

function sizeError() {
  return new SocialDownloadError(413, 'social_too_large', 'El video supera el límite de 40 MiB.');
}

async function mediaFile(path) {
  const file = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!file?.isFile() || !file.size) {
    throw new SocialDownloadError(422, 'social_unavailable', 'La publicación no ofreció un video compatible dentro de los límites.');
  }
  if (file.size > maximumSize) throw sizeError();
  return file;
}

function mediaTracks(raw) {
  let data;
  try { data = JSON.parse(raw); } catch {
    throw new SocialDownloadError(422, 'social_unavailable', 'No se pudieron leer las pistas de video.');
  }
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const video = streams.find(stream => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1);
  const audio = streams.find(stream => stream.codec_type === 'audio');
  const duration = Number(data?.format?.duration);
  if (!Number.isSafeInteger(video?.index) || (audio && !Number.isSafeInteger(audio.index)) ||
    !Number.isFinite(duration) || duration <= 0) {
    throw new SocialDownloadError(422, 'social_unavailable', 'La publicación no contiene una pista de video válida.');
  }
  if (duration > maximumDuration) {
    throw new SocialDownloadError(422, 'social_too_long', 'El video supera el límite de 30 minutos.');
  }
  return { video, audio };
}

function encodingArgs({ video, audio }) {
  const { width, height } = video;
  const copyVideo = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' && width > 0 && height > 0 &&
    width % 2 === 0 && height % 2 === 0 && Math.max(width, height) <= 1280 && Math.min(width, height) <= 720;
  const videoCodec = copyVideo ? ['-c:v', 'copy'] :
    ['-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-crf', '24', '-pix_fmt', 'yuv420p', '-vf', resize];
  const audioCodec = audio?.codec_name === 'aac' && audio.channels > 0 && audio.channels <= 2 ?
    ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '128k'];
  return ['-map', '0:' + video.index, ...videoCodec,
    ...(audio ? ['-map', '0:' + audio.index, ...audioCodec] : ['-an'])];
}

export async function downloadSocialVideo({ platform, url, directory, output, signal, timings = {} }, run = exec) {
  signal.throwIfAborted();
  const target = typeof url === 'string' ? URL.parse(url) : null;
  if (!Object.hasOwn(extractors, platform) || !target || target.protocol !== 'https:' ||
    target.username || target.password || target.port || !hosts[platform].has(target.hostname)) {
    throw new SocialDownloadError(400, 'social_input', 'Se requiere un enlace público de video de la plataforma indicada.');
  }
  const deadline = AbortSignal.timeout(65_000);
  const attempt = AbortSignal.any([signal, deadline]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => childVariables.has(name.toUpperCase())));
  const options = { cwd: directory, env, signal: attempt, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, windowsHide: true };
  async function execute(binary, args) {
    signal.throwIfAborted();
    try {
      attempt.throwIfAborted();
      const result = await run(binary, args, options);
      attempt.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (deadline.aborted) {
        throw new SocialDownloadError(504, 'social_timeout', 'La preparación del video tardó demasiado.');
      }
      throw downloadFailure(error, platform, binary);
    }
  }

  const source = join(directory, 'social-source.mp4');
  const started = performance.now();
  await execute('yt-dlp', [
    '--ignore-config', '--no-plugin-dirs', '--no-remote-components', '--no-cookies', '--no-cookies-from-browser',
    '--no-cache-dir', '--use-extractors', extractors[platform], '--xff', 'never',
    '--socket-timeout', '10', '--retries', '0', '--fragment-retries', '0', '--extractor-retries', '0',
    '--downloader', 'native', '--abort-on-unavailable-fragments', '--no-playlist', '--playlist-items', '1',
    '--no-progress', '--quiet', '--match-filters', '!is_live & duration<=?1800', '--max-filesize', String(maximumSize),
    '-S', 'res:720,vcodec:h264,acodec:aac', '-f', platform === 'tiktok' ? tiktokFormats : ordinaryFormats,
    '--merge-output-format', 'mp4', '--remux-video', 'mp4', '--postprocessor-args', 'ffmpeg_i:-protocol_whitelist file',
    '-o', 'social-source.%(ext)s', '--', target.href
  ]);
  timings.transfer = performance.now() - started;
  await mediaFile(source);

  const encodeStarted = performance.now();
  const { stdout } = await execute('ffprobe', ['-v', 'error', ...localMedia, '-show_entries',
    'format=duration:stream=index,codec_type,codec_name,pix_fmt,width,height,channels:stream_disposition=attached_pic',
    '-of', 'json', source]);
  await execute('ffmpeg', [
    '-nostdin', '-v', 'error', ...localMedia, '-threads', '2', '-i', source, '-filter_threads', '1',
    ...encodingArgs(mediaTracks(stdout)), '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart',
    '-fs', String(maximumSize + 1024 ** 2), '-f', 'mp4', output
  ]);
  timings.encode = performance.now() - encodeStarted;
  const file = await mediaFile(output);
  signal.throwIfAborted();
  return { path: output, size: file.size };
}
