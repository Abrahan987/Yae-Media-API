import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { mediaStore, MediaError, videoId, publicMediaUrl, fileLabel } from './media.js';

import { loadCatalog } from './catalog.js';
import { getBrat } from './brat.js';
import { reactionCatalog } from './reactions.js';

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
  ['/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']],
  ['/yae-cover.webp', ['yae-cover.webp', 'image/webp']],
  ['/yae-detail.webp', ['yae-detail.webp', 'image/webp']]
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

async function serveMediaFile(req, res, { path, size }, headers) {
  let range;
  try { range = byteRange(req.headers.range, size); }
  catch (error) { res.setHeader('Content-Range', 'bytes */' + size); throw error; }
  if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'Accept-Ranges': 'bytes',
    'Content-Length': range ? range.end - range.start + 1 : size
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(path, range ?? {}), res);
}

function preparationTiming(start, lease) {
  const elapsed = ['prepare;dur=' + (performance.now() - start).toFixed(1)];
  if (lease?.cache !== 'HIT') {
    for (const phase of ['resolve', 'transfer', 'encode']) {
      const duration = lease?.timings?.[phase];
      if (Number.isFinite(duration)) elapsed.push(phase + ';dur=' + duration.toFixed(1));
    }
  }
  return elapsed.join(', ');
}

export function makeServer(store = mediaStore(), resolvePlay = loadCatalog(), reactions = reactionCatalog) {
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Disposition, Content-Range, Accept-Ranges, Retry-After, Server-Timing, X-Yae-Cache, X-Yae-Provider');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let lease;
    let prepareStarted;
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
      if (url.pathname === '/') {
        res.setHeader('Vary', 'Accept');
        if (url.searchParams.get('format') !== 'json' && /(?:^|,)\s*text\/html(?:\s*[,;]|$)/i.test(req.headers.accept || '')) {
          return await serveDashboard(req, res, dashboardFiles.get('/dashboard'));
        }
        return json(res, 200, { name: 'Yae Media API', play: '/play?q=NOMBRE', mp3: '/mp3?url=URL', mp4: '/mp4?url=URL', brat: '/brat?text=TEXTO', bratv: '/bratv?text=TEXTO', reacciones: '/reacciones', dashboard: '/dashboard', docs: 'https://github.com/Abrahan987/Yae-Media-API' });
      }
      const dashboard = dashboardFiles.get(url.pathname);
      if (dashboard) return await serveDashboard(req, res, dashboard);
      const reactionClip = /^\/reacciones\/archivos\/([a-f0-9]{64}\.mp4)$/.exec(url.pathname);
      if (reactionClip) {
        const filename = reactionClip[1];
        const path = new URL('./reaction-clips/' + filename, import.meta.url);
        const info = await lstat(path).catch(error => {
          if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
          throw error;
        });
        if (!info?.isFile() || info.size === 0) throw new MediaError(404, 'reaction_clip_not_found', 'No existe ese video de reacción.');
        if (res.destroyed) return;
        return await serveMediaFile(req, res, { path, size: info.size }, {
          'Content-Type': 'video/mp4',
          'Content-Disposition': 'inline; filename="' + filename + '"',
          'Cache-Control': 'public, max-age=31536000, immutable'
        });
      }
      const reaction = /^\/reacciones(?:\/([a-z0-9-]+))?\/?$/.exec(url.pathname);
      if (reaction) {
        const id = reaction[1];
        if (!id) return json(res, 200, { categorias: reactions.categorias });
        const category = reactions.byId.get(id);
        if (!category) throw new MediaError(404, 'category_not_found', 'No existe esa categoría de reacciones.');
        return json(res, 200, category);
      }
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
      const input = url.searchParams.get('url');
      const id = url.pathname === '/play' ? resolvePlay(url.searchParams.get('q')) : (videoId(input) ?? publicMediaUrl(input));
      if (!id) throw new MediaError(400, 'invalid_url', 'Pasá un enlace o ID de YouTube, o un archivo público de un origen compatible.');
      prepareStarted = performance.now();
      lease = store.acquire(id, format);
      res.once('close', lease.release);
      const file = await lease.ready;
      if (res.destroyed) return;
      res.setHeader('Server-Timing', preparationTiming(prepareStarted, lease));
      if (lease.cache) res.setHeader('X-Yae-Cache', lease.cache);
      if (lease.timings?.provider) res.setHeader('X-Yae-Provider', lease.timings.provider);
      return await serveMediaFile(req, res, file, {
        'Content-Type': types[format],
        'Content-Disposition': 'attachment; filename="' + fileLabel(id) + '.' + format + '"',
        'Cache-Control': 'public, max-age=600'
      });
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (prepareStarted !== undefined && !res.hasHeader('Server-Timing')) {
        res.setHeader('Server-Timing', preparationTiming(prepareStarted, lease));
      }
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
