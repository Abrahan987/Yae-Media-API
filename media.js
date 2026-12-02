import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
      if (/private video|video unavailable|removed|members.only|requested format is not available|age.restricted/i.test(stderr)) {
        return reject(new MediaError(422, 'unavailable', 'El video o formato solicitado no está disponible para descarga pública.'));
      }
      if (/no space left/i.test(stderr)) return reject(new MediaError(503, 'storage_busy', 'El almacenamiento está ocupado.'));
      console.error('yt-dlp', code, stderr.replace(/https?:\/\/\S+/g, '[URL]').slice(-550));
      reject(new MediaError(502, 'upstream_error', 'YouTube no entregó el contenido. Probá más tarde.'));
    });
  });
}

export async function download(id, format, directory, signal) {
  const url = 'https://www.youtube.com/watch?v=' + id;
  await runDownloader([...downloadArgs(format, directory), '--', url], signal);
  const path = join(directory, 'media.' + format);
  const file = await stat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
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
