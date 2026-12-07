import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { mediaStore, MediaError, videoId, publicMediaUrl, fileLabel } from './media.js';

import { loadCatalog } from './catalog.js';
import { getBrat } from './brat.js';

const routes = new Map([
  ['/play', 'mp3'], ['/mp3', 'mp3'], ['/mp4', 'mp4'], ['/dl/ytmp3', 'mp3'], ['/dl/ytmp4', 'mp4']
]);
const types = { mp3: 'audio/mpeg', mp4: 'video/mp4' };
const stickerRoutes = new Map([
  ['/brat', { format: 'static', type: 'image/webp', filename: 'brat.webp' }],
  ['/canvas/brat', { format: 'static', type: 'image/webp', filename: 'brat.webp' }],
  ['/bratv', { format: 'animated', type: 'image/webp', filename: 'bratv.webp' }],
  ['/canvas/bratvideo', { format: 'mp4', type: 'video/mp4', filename: 'bratv.mp4' }]
]);
const dashboardFiles = new Map([
  ['/dashboard', ['dashboard.html', 'text/html; charset=utf-8']],
  ['/dashboard/', ['dashboard.html', 'text/html; charset=utf-8']],
  ['/dashboard.css', ['dashboard.css', 'text/css; charset=utf-8']],
  ['/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']]
]);
const dashboardCsp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

async function serveDashboard(req, res, [filename, type]) {
  const data = await readFile(new URL('./public/' + filename, import.meta.url));
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': data.length,
    'Content-Security-Policy': dashboardCsp,
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': filename.endsWith('.html') ? 'no-cache' : 'public, max-age=300'
  });
  return res.end(req.method === 'HEAD' ? undefined : data);
}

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

function hashAccessKey(key) {
  return createHash('sha256').update(key, 'utf8').digest();
}

function authorizeSaveTube(req, accessKeyHash) {
  if (!accessKeyHash) throw new MediaError(503, 'savetube_disabled', 'SaveTube no está configurado para Yae.');
  const candidate = req.headers['x-yae-savetube-key'];
  if (typeof candidate !== 'string' || !timingSafeEqual(accessKeyHash, hashAccessKey(candidate))) {
    throw new MediaError(401, 'savetube_unauthorized', 'Se requiere la clave de SaveTube de Yae.');
  }
}

export function makeServer(store = mediaStore(), resolvePlay = loadCatalog()) {
  const accessKey = process.env.SAVETUBE_ACCESS_KEY;
  const accessKeyHash = accessKey?.length >= 24 ? hashAccessKey(accessKey) : null;
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Disposition, Content-Range, Accept-Ranges, Retry-After, X-Yae-Cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let lease;
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Range, X-Yae-SaveTube-Key' });
        return res.end();
      }
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD, OPTIONS');
        throw new MediaError(405, 'method', 'Usá GET o HEAD.');
      }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname === '/') {
        res.setHeader('Vary', 'Accept');
        if (url.searchParams.get('format') !== 'json' && /(?:^|,)\s*text\/html(?:\s*[,;]|$)/i.test(req.headers.accept || '')) {
          return await serveDashboard(req, res, dashboardFiles.get('/dashboard'));
        }
        return json(res, 200, { name: 'Yae Media API', play: '/play?q=NOMBRE', mp3: '/mp3?url=URL', mp4: '/mp4?url=URL', brat: '/brat?text=TEXTO', bratv: '/bratv?text=TEXTO', dashboard: '/dashboard', docs: 'https://github.com/Abrahan987/Yae-Media-API' });
      }
      const dashboard = dashboardFiles.get(url.pathname);
      if (dashboard) return await serveDashboard(req, res, dashboard);
      const sticker = stickerRoutes.get(url.pathname);
      if (sticker) {
        const texts = url.searchParams.getAll('text');
        const { data, hit } = await getBrat(texts.length === 1 ? texts[0] : undefined, sticker.format);
        if (res.destroyed) return;
        res.writeHead(200, {
          'Content-Type': sticker.type,
          'Content-Length': data.length,
          'Content-Disposition': `inline; filename="${sticker.filename}"`,
          'Cache-Control': 'no-store',
          'X-Yae-Cache': hit ? 'HIT' : 'MISS'
        });
        return res.end(req.method === 'HEAD' ? undefined : data);
      }
      const format = routes.get(url.pathname);
      if (!format) throw new MediaError(404, 'not_found', 'Ruta desconocida.');
      const useSaveTube = url.searchParams.get('provider') === 'savetube';
      if (useSaveTube) authorizeSaveTube(req, accessKeyHash);
      const input = url.searchParams.get('url');
      const id = url.pathname === '/play' ? resolvePlay(url.searchParams.get('q')) : (videoId(input) ?? publicMediaUrl(input));
      if (!id) throw new MediaError(400, 'invalid_url', 'Pasá un enlace de YouTube o un archivo público de un origen compatible en el parámetro url.');
      const saveTubeMedia = useSaveTube && (/^[\w-]{11}$/.test(id) || id.startsWith('search:'));
      lease = store.acquire(saveTubeMedia ? 'savetube:' + id : id, format);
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
        'Cache-Control': useSaveTube ? 'private, no-store' : 'public, max-age=600'
      });
      if (req.method === 'HEAD') return res.end();
      await pipeline(createReadStream(file.path, range ?? {}), res);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error.status === 429 && Number.isSafeInteger(error.retryAfter)) {
        res.setHeader('Retry-After', String(error.retryAfter));
      } else if (error.status === 503 || (error.status === 429 && error.code === 'BUSY')) {
        res.setHeader('Retry-After', '3');
      }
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
