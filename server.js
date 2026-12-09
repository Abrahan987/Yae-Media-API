import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { mediaStore, MediaError, videoId, publicMediaUrl, fileLabel } from './media.js';
import { createYoutubeSession, youtubeSessionSource } from './youtube-session.js';
import { socialMediaKey } from './social-urls.js';

import { loadCatalog } from './catalog.js';
import { getBrat } from './brat.js';
import { getEmojiMix } from './emoji-mix.js';
import { getCountry, getNpmPackage } from './public-tools.js';
import { findReactionAction, reactionCatalog } from './reactions.js';
import { loadNsfwCatalog, nsfwCategoryId } from './nsfw.js';
import { searchYoutube } from './search-youtube.js';
import { createStatus } from './status.js';

const routes = new Map([
  ['/play', 'mp3'], ['/mp3', 'mp3'], ['/mp4', 'mp4'], ['/dl/ytmp3', 'mp3'], ['/dl/ytmp4', 'mp4']
]);
const socialRoutes = new Map([
  ['/ig', 'instagram'], ['/dl/instagram', 'instagram'],
  ['/fb', 'facebook'], ['/dl/facebook', 'facebook'],
  ['/tt', 'tiktok'], ['/dl/tiktok', 'tiktok']
]);
const sessionRoutes = new Map([['/sesion/play', 'mp3'], ['/sesion/mp3', 'mp3'], ['/sesion/mp4', 'mp4']]);
const jsonTools = new Map([
  ['/tools/country', { params: ['country', 'name', 'q'], run: getCountry }],
  ['/tools/npmjs', { params: ['package', 'query', 'q'], run: getNpmPackage }],
  ['/search/yt', { params: ['query', 'q'], async run(value, signal) {
    return { resultados: await searchYoutube(value, signal) };
  } }]
]);
const types = { mp3: 'audio/mpeg', mp4: 'video/mp4' };
const reactionFile = /^\/reacciones\/archivos\/([a-f0-9]{64}\.mp4)$/;
const staticBrat = { format: 'static', type: 'image/webp', filename: 'brat.webp' };
const stickerRoutes = new Map([
  ['/brat', staticBrat],
  ['/canvas/brat', staticBrat],
  ['/tools/brat', staticBrat],
  ['/bratv', { format: 'animated', type: 'image/webp', filename: 'bratv.webp' }],
  ['/canvas/bratvideo', { format: 'mp4', type: 'video/mp4', filename: 'bratv.mp4' }]
]);
const dashboardFiles = new Map([
  ['/dashboard', ['dashboard.html', 'text/html; charset=utf-8']],
  ['/dashboard/', ['dashboard.html', 'text/html; charset=utf-8']],
  ['/dashboard.css', ['dashboard.css', 'text/css; charset=utf-8']],
  ['/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']],
  ['/yae-cover.webp', ['yae-cover.webp', 'image/webp']],
  ['/yae-detail.webp', ['yae-detail.webp', 'image/webp']],
  ['/yae-miku-avatar.webp', ['yae-miku-avatar.webp', 'image/webp']],
  ['/yae-miku-portrait.webp', ['yae-miku-portrait.webp', 'image/webp']]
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

async function serveMediaFile(req, res, { path, size }, headers, allowRanges = true) {
  let range;
  try { range = byteRange(allowRanges ? req.headers.range : undefined, size); }
  catch (error) { res.setHeader('Content-Range', 'bytes */' + size); throw error; }
  if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'Accept-Ranges': allowRanges ? 'bytes' : 'none',
    'Content-Length': range ? range.end - range.start + 1 : size
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(path, range ?? {}), res);
}

async function serveReactionFile(req, res, filename, cacheControl) {
  const path = new URL('./reaction-clips/' + filename, import.meta.url);
  const info = await lstat(path).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (!info?.isFile() || info.size === 0) {
    throw new MediaError(404, 'reaction_clip_not_found', 'No existe ese video de reacción.');
  }
  if (res.destroyed) return;
  return serveMediaFile(req, res, { path, size: info.size }, {
    'Content-Type': 'video/mp4',
    'Content-Disposition': 'inline; filename="' + filename + '"',
    'Cache-Control': cacheControl
  });
}

async function serveNsfwImage(req, res, entry, category) {
  const target = URL.parse(entry.imagen);
  if (!target || target.protocol !== 'https:' || target.hostname !== 'files.catbox.moe' ||
    target.username || target.password || target.port) {
    throw new MediaError(502, 'nsfw_source', 'La imagen debe alojarse en files.catbox.moe.');
  }
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
  const disconnect = () => controller.abort();
  res.once('close', disconnect);
  let upstream;
  try {
    upstream = await fetch(target, { redirect: 'error', signal, headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif' } });
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel().catch(() => {});
      throw new MediaError(502, 'nsfw_upstream', 'Catbox no pudo entregar la imagen.');
    }
    const contentType = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const extensions = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'],
      ['image/gif', 'gif'], ['image/avif', 'avif']]);
    const extension = extensions.get(contentType);
    if (!extension) {
      await upstream.body.cancel().catch(() => {});
      throw new MediaError(502, 'nsfw_image_type', 'Catbox no devolvió un formato de imagen compatible.');
    }
    const maxBytes = 8 * 1024 * 1024;
    const advertisedSize = Number(upstream.headers.get('content-length') || 0);
    if (advertisedSize > maxBytes) {
      await upstream.body.cancel().catch(() => {});
      throw new MediaError(413, 'nsfw_image_size', 'La imagen supera el límite de 8 MiB.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of upstream.body) {
      size += chunk.length;
      if (size > maxBytes) {
        controller.abort();
        throw new MediaError(413, 'nsfw_image_size', 'La imagen supera el límite de 8 MiB.');
      }
      chunks.push(Buffer.from(chunk));
    }
    if (res.destroyed) return;
    if (!size) throw new MediaError(502, 'nsfw_upstream', 'Catbox devolvió una imagen vacía.');
    const data = Buffer.concat(chunks, size);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.length,
      'Content-Disposition': `inline; filename="yae-${category}.${extension}"`,
      'Cache-Control': 'public, max-age=300',
      'X-Yae-Category': category
    });
    return res.end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof MediaError) throw error;
    if (signal.aborted) throw new MediaError(504, 'nsfw_image_timeout', 'Catbox tardó demasiado en responder.');
    throw new MediaError(502, 'nsfw_upstream', 'No se pudo obtener la imagen desde Catbox.');
  } finally {
    res.off('close', disconnect);
  }
}

function singleParameter(searchParams, names) {
  const values = names.flatMap(name => searchParams.getAll(name));
  if (values.length !== 1 || !values[0].trim()) {
    throw new MediaError(400, 'invalid_parameter', 'Pasá un solo valor en el parámetro ' + names[0] + '.');
  }
  return values[0];
}

async function serveJsonTool(req, res, tool, searchParams) {
  const value = singleParameter(searchParams, tool.params);
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  res.once('close', disconnect);
  try {
    const payload = await tool.run(value, controller.signal);
    if (res.destroyed) return;
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return json(res, 200, payload);
  } finally {
    res.off('close', disconnect);
  }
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

export function makeServer(store = mediaStore(), resolvePlay = loadCatalog(), reactions = reactionCatalog,
  youtubeSession = null, nsfwCatalog = loadNsfwCatalog()) {
  const status = createStatus(reactions);
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Disposition, Content-Range, Accept-Ranges, Retry-After, Server-Timing, X-Yae-Cache, X-Yae-Provider, X-Yae-Attribution');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let lease;
    let prepareStarted;
    try {
      const url = new URL(req.url, 'http://localhost');
      const sessionFormat = sessionRoutes.get(url.pathname);
      if (!sessionFormat) res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Range' });
        return res.end();
      }
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD, OPTIONS');
        throw new MediaError(405, 'method', 'Usá GET o HEAD.');
      }
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname === '/status') return json(res, 200, status());
      if (url.pathname === '/') {
        res.setHeader('Vary', 'Accept');
        if (url.searchParams.get('format') !== 'json' && /(?:^|,)\s*text\/html(?:\s*[,;]|$)/i.test(req.headers.accept || '')) {
          return await serveDashboard(req, res, dashboardFiles.get('/dashboard'));
        }
        return json(res, 200, {
          name: 'Yae Media API',
          play: '/play?q=NOMBRE', mp3: '/mp3?url=URL', mp4: '/mp4?url=URL',
          ig: '/ig?url=URL', fb: '/fb?url=URL', tt: '/tt?url=URL',
          brat: '/brat?text=TEXTO', bratv: '/bratv?text=TEXTO',
          emojimix: '/tools/emojimix?emoji1=EMOJI&emoji2=EMOJI',
          pais: '/tools/country?country=PAIS', npm: '/tools/npmjs?package=PAQUETE',
          buscarYouTube: '/search/yt?query=TEXTO',
          reacciones: '/reacciones', reaccionAleatoria: '/reacciones/:id/aleatoria',
          interaccion: '/sfw/interaction?inter=TIPO',
          nsfw: '/nsfw', imagenNsfw: '/nsfw?categoria=TIPO',
          status: '/status', dashboard: '/dashboard', docs: 'https://github.com/Abrahan987/Yae-Media-API'
        });
      }
      const dashboard = dashboardFiles.get(url.pathname);
      if (dashboard) return await serveDashboard(req, res, dashboard);
      let catalogVideo;
      if (url.pathname === '/nsfw') {
        if (!url.searchParams.has('categoria')) {
          const categorias = [...nsfwCatalog.values()].map(({ id, nombre, imagenes, tiktoks }) =>
            ({ id, nombre, total: (tiktoks ?? imagenes).length, ...(tiktoks && { tipo: 'video' }) }));
          return json(res, 200, { categorias });
        }
        const id = nsfwCategoryId(singleParameter(url.searchParams, ['categoria']));
        const category = nsfwCatalog.get(id);
        if (!category) throw new MediaError(404, 'nsfw_category', 'Esa categoría +18 no existe.');
        const entries = category.tiktoks ?? category.imagenes;
        if (!entries.length) {
          const unavailable = category.tiktoks ? 'videos configurados' : 'imágenes configuradas';
          throw new MediaError(404, 'nsfw_empty', 'Esa categoría todavía no tiene ' + unavailable + '.');
        }
        const entry = entries[randomInt(entries.length)];
        if (!category.tiktoks) return await serveNsfwImage(req, res, entry, id);
        catalogVideo = entry.url;
      }
      const tool = jsonTools.get(url.pathname);
      if (tool) return await serveJsonTool(req, res, tool, url.searchParams);
      if (url.pathname === '/tools/emojimix') {
        const { data, mime, hit } = await getEmojiMix(url.searchParams);
        if (res.destroyed) return;
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': data.length,
          'Content-Disposition': 'inline; filename="emojimix.png"',
          'Cache-Control': 'public, max-age=3600',
          'X-Yae-Cache': hit ? 'HIT' : 'MISS',
          'X-Yae-Attribution': 'OpenMoji; CC BY-SA 4.0'
        });
        return res.end(req.method === 'HEAD' ? undefined : data);
      }
      const reactionClip = reactionFile.exec(url.pathname);
      if (reactionClip) {
        return await serveReactionFile(req, res, reactionClip[1], 'public, max-age=31536000, immutable');
      }
      if (url.pathname === '/sfw/interaction') {
        const inter = singleParameter(url.searchParams, ['inter']).trim().toLowerCase();
        if (inter === 'list') {
          const interacciones = [...reactions.byId].filter(([, category]) => category.videos.length).map(([id]) => id);
          return json(res, 200, { interacciones });
        }
        const category = findReactionAction(reactions, inter);
        if (!category) throw new MediaError(404, 'category_not_found', 'No existe esa categoría de reacciones.');
        if (!category.videos.length) throw new MediaError(404, 'empty_category', 'Esta categoría todavía no tiene videos.');
        const target = new URL(category.videos[randomInt(category.videos.length)]);
        const local = reactionFile.exec(target.pathname);
        if (local) return await serveReactionFile(req, res, local[1], 'no-store');
        res.writeHead(302, { Location: target.href, 'Cache-Control': 'no-store' });
        return res.end();
      }
      const reaction = /^\/reacciones(?:\/(?<id>[a-z0-9-]+)(?:\/(?<selection>aleatoria))?)?\/?$/.exec(url.pathname);
      if (reaction) {
        const { id, selection } = reaction.groups;
        if (!id) return json(res, 200, { categorias: reactions.categorias });
        const category = reactions.byId.get(id);
        if (!category) throw new MediaError(404, 'category_not_found', 'No existe esa categoría de reacciones.');
        if (selection) {
          const { categoria, nombre, videos } = category;
          if (videos.length === 0) throw new MediaError(404, 'empty_category', 'Esta categoría todavía no tiene videos.');
          return json(res, 200, { categoria, nombre, video: videos[randomInt(videos.length)] });
        }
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
      const social = catalogVideo ? 'tiktok' : socialRoutes.get(url.pathname);
      const format = sessionFormat ?? (social ? 'mp4' : routes.get(url.pathname));
      if (!format) throw new MediaError(404, 'not_found', 'Ruta desconocida.');
      let id;
      let media = store;
      if (sessionFormat) {
        if (!youtubeSession) {
          throw new MediaError(503, 'youtube_session_disabled', 'El modo de sesión de YouTube no está configurado.');
        }
        if (!youtubeSession.authorize(req.headers.authorization)) {
          res.setHeader('WWW-Authenticate', 'Bearer');
          throw new MediaError(401, 'youtube_session_unauthorized', 'Se requiere una clave privada para solicitar descargas de sesión.');
        }
        const isSearch = url.pathname === '/sesion/play';
        id = youtubeSessionSource(url.searchParams.get(isSearch ? 'q' : 'url'), isSearch);
        media = youtubeSession.store;
      } else if (social) {
        const inputs = catalogVideo ? [catalogVideo] : url.searchParams.getAll('url');
        id = inputs.length === 1 ? socialMediaKey(social, inputs[0]) : null;
        if (!id) throw new MediaError(400, 'invalid_social_url', 'Pasá el enlace público a un video de la plataforma indicada.');
      } else {
        const input = url.searchParams.get('url');
        id = url.pathname === '/play' ? resolvePlay(url.searchParams.get('q')) : (videoId(input) ?? publicMediaUrl(input));
      }
      if (!id) throw new MediaError(400, 'invalid_url', 'Pasá un enlace o ID de YouTube, o un archivo público de un origen compatible.');
      prepareStarted = performance.now();
      lease = media.acquire(id, format);
      res.once('close', lease.release);
      const file = await lease.ready;
      if (res.destroyed) return;
      res.setHeader('Server-Timing', preparationTiming(prepareStarted, lease));
      if (lease.cache) res.setHeader('X-Yae-Cache', lease.cache);
      if (lease.timings?.provider) res.setHeader('X-Yae-Provider', lease.timings.provider);
      return await serveMediaFile(req, res, file, {
        'Content-Type': types[format],
        'Content-Disposition': 'attachment; filename="' + fileLabel(id) + '.' + format + '"',
        'Cache-Control': sessionFormat || catalogVideo ? 'private, no-store' : 'public, max-age=600'
      }, !catalogVideo);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (prepareStarted !== undefined && !res.hasHeader('Server-Timing')) {
        res.setHeader('Server-Timing', preparationTiming(prepareStarted, lease));
      }
      if (error.status === 429 && Number.isSafeInteger(error.retryAfter)) {
        res.setHeader('Retry-After', String(error.retryAfter));
      } else if ((error.status === 503 && error.code !== 'youtube_session_disabled') || (error.status === 429 && error.code === 'BUSY')) {
        res.setHeader('Retry-After', '3');
      }
      if (!(error instanceof MediaError)) console.error('request', error.code ?? error.name);
      json(res, error.status ?? 500, { error: error.code && error instanceof MediaError ? error.code : 'internal_error', message: error instanceof MediaError ? error.message : 'No se pudo preparar la descarga.' });
    } finally {
      lease?.release();
    }
  });
  server.once('close', () => {
    store.close();
    youtubeSession?.store.close();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 10000);
  const workers = Number(process.env.MEDIA_WORKERS || 2);
  if (!Number.isInteger(workers) || workers < 1) throw new Error('MEDIA_WORKERS debe ser un entero positivo.');
  const session = createYoutubeSession({
    cookiesFile: process.env.YOUTUBE_COOKIES_FILE, token: process.env.YOUTUBE_SESSION_TOKEN
  });
  const server = makeServer(mediaStore({ workers }), undefined, undefined, session);
  server.listen(port, '0.0.0.0', () => console.log('Yae Media API escuchando en ' + port));
  process.once('SIGTERM', () => { server.close(); server.closeAllConnections(); });
}

