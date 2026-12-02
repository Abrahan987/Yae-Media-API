import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { mediaStore, MediaError, videoId, publicMediaUrl, fileLabel } from './media.js';

import { loadCatalog } from './catalog.js';

const routes = new Map([
  ['/play', 'mp3'], ['/mp3', 'mp3'], ['/mp4', 'mp4'], ['/dl/ytmp3', 'mp3'], ['/dl/ytmp4', 'mp4']
]);
const types = { mp3: 'audio/mpeg', mp4: 'video/mp4' };

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function byteRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (match && (match[1] || match[2])) {
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (Number.isSafeInteger(start) && start < size && end >= start) return { start, end };
  }
  throw new MediaError(416, 'invalid_range', 'El rango solicitado está fuera del archivo.');
}

export function makeServer(store = mediaStore(), resolvePlay = loadCatalog()) {
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Disposition, Content-Range, Accept-Ranges, Retry-After');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let lease;
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Range' });
        return res.end();
      }
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD, OPTIONS');
        throw new MediaError(405, 'method', 'Usá GET o HEAD.');
      }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname === '/') return json(res, 200, { name: 'Yae Media API', play: '/play?q=NOMBRE', mp3: '/mp3?url=URL', mp4: '/mp4?url=URL', docs: 'https://github.com/Abrahan987/Yae-Media-API' });
      const format = routes.get(url.pathname);
      if (!format) throw new MediaError(404, 'not_found', 'Ruta desconocida.');
      const input = url.searchParams.get('url');
      const id = url.pathname === '/play' ? resolvePlay(url.searchParams.get('q')) : (videoId(input) ?? publicMediaUrl(input));
      if (!id) throw new MediaError(400, 'invalid_url', 'Pasá un enlace de YouTube o un archivo público de un origen compatible en el parámetro url.');
      lease = store.acquire(id, format);
      res.once('close', lease.release);
      const file = await lease.ready;
      if (res.destroyed) return;
      let range;
      try { range = byteRange(req.headers.range, file.size); }
      catch (error) { res.setHeader('Content-Range', 'bytes */' + file.size); throw error; }
      if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + file.size);
      res.writeHead(range ? 206 : 200, {
        'Content-Type': types[format], 'Accept-Ranges': 'bytes',
        'Content-Disposition': 'attachment; filename="' + fileLabel(id) + '.' + format + '"',
        'Content-Length': range ? range.end - range.start + 1 : file.size,
        'Cache-Control': 'public, max-age=600'
      });
      if (req.method === 'HEAD') return res.end();
      await pipeline(createReadStream(file.path, range ?? {}), res);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error.status === 503) res.setHeader('Retry-After', '3');
      if (!(error instanceof MediaError)) console.error('request', error.code ?? error.name);
      json(res, error.status ?? 500, { error: error.code && error instanceof MediaError ? error.code : 'internal_error', message: error instanceof MediaError ? error.message : 'No se pudo preparar la descarga.' });
    } finally {
      lease?.release();
    }
  });
  server.once('close', () => store.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 10000);
  const workers = Number(process.env.MEDIA_WORKERS || 2);
  if (!Number.isInteger(workers) || workers < 1) throw new Error('MEDIA_WORKERS debe ser un entero positivo.');
  const server = makeServer(mediaStore({ workers }));
  server.listen(port, '0.0.0.0', () => console.log('Yae Media API escuchando en ' + port));
  process.once('SIGTERM', () => { server.close(); server.closeAllConnections(); });
}
