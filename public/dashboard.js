'use strict';

const demoVideo = 'https://youtu.be/HOfdboHvshg';
const providerNames = new Map([['savetube', 'SaveTube'], ['prexzy', 'Prexzy'], ['jere', 'Jere-API'],
  ['stellar', 'Stellar'], ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['tiktok', 'TikTok'],
  ['local', 'Catálogo local'], ['direct', 'Archivo directo']]);
const transferIdleTimeout = 30_000;
const mediaTimeout = 180_000;
const stickerTimeout = 85_000;
const jsonTimeout = 70_000;
const categories = {
  media: { title: 'YouTube', icon: '▷' },
  social: { title: 'Redes sociales', icon: '⌁' },
  stickers: { title: 'Stickers', icon: '✳︎' },
  reactions: { title: 'Reacciones', icon: '↻' },
  tools: { title: 'Herramientas', icon: '⊞' },
  service: { title: 'Estado', icon: '≋' },
  nsfw: { title: 'NSFW · +18', icon: '◇' }
};
const endpoints = {
  play: { title: 'Buscar audio', group: 'media', path: '/play', param: 'q', label: 'Canción, enlace o ID', sample: 'Yae Prueba', help: 'Busca por título en el catálogo de Yae o en YouTube.', limit: 200, file: 'yae.mp3', mime: 'audio/mpeg', timeout: mediaTimeout },
  mp3: { title: 'Convertir a MP3', group: 'media', path: '/mp3', param: 'url', label: 'Enlace o ID del video', sample: demoVideo, help: 'Devuelve el audio del enlace en MP3.', limit: 500, file: 'yae.mp3', mime: 'audio/mpeg', timeout: mediaTimeout },
  mp4: { title: 'Descargar MP4', group: 'media', path: '/mp4', param: 'url', label: 'Enlace o ID del video', sample: demoVideo, help: 'Devuelve un MP4 con pista de sonido.', limit: 500, file: 'yae.mp4', mime: 'video/mp4', timeout: mediaTimeout },
  ig: { title: 'Video de Instagram', group: 'social', path: '/ig', param: 'url', label: 'Enlace al video de Instagram', placeholder: 'https://www.instagram.com/reel/…', help: 'Descarga en MP4 un video público de Instagram.', limit: 500, file: 'instagram.mp4', mime: 'video/mp4', timeout: mediaTimeout },
  fb: { title: 'Video de Facebook', group: 'social', path: '/fb', param: 'url', label: 'Enlace al video de Facebook', placeholder: 'https://www.facebook.com/reel/…', help: 'Descarga en MP4 un video público de Facebook.', limit: 500, file: 'facebook.mp4', mime: 'video/mp4', timeout: mediaTimeout },
  tt: { title: 'Video de TikTok', group: 'social', path: '/tt', param: 'url', label: 'Enlace al video de TikTok', placeholder: 'https://www.tiktok.com/@usuario/video/…', help: 'Busca una versión pública en MP4 sin marca de agua identificada.', limit: 500, file: 'tiktok.mp4', mime: 'video/mp4', timeout: mediaTimeout },
  brat: { title: 'Sticker Brat', group: 'stickers', path: '/brat', param: 'text', label: 'Texto del sticker', sample: 'hola Yae', help: 'WebP estático de 512 × 512. Hasta 160 caracteres y 20 palabras.', limit: 160, file: 'brat.webp', mime: 'image/webp', timeout: stickerTimeout },
  bratv: { title: 'Sticker BratV', group: 'stickers', path: '/bratv', param: 'text', label: 'Texto del sticker animado', sample: 'hola soy Yae', help: 'WebP animado en el que aparecen las palabras una a una.', limit: 160, file: 'bratv.webp', mime: 'image/webp', timeout: stickerTimeout },
  bratvideo: { title: 'Brat animado en video', group: 'stickers', path: '/canvas/bratvideo', param: 'text', label: 'Texto de la animación', sample: 'hola soy Yae', help: 'Devuelve la animación Brat en formato MP4.', limit: 160, file: 'bratv.mp4', mime: 'video/mp4', timeout: stickerTimeout },
  emojimix: { title: 'Mezclar emojis', group: 'stickers', path: '/tools/emojimix', param: 'emoji1', secondaryParam: 'emoji2', label: 'Primer emoji', sample: '😺', secondarySample: '✨', help: 'Poné un emoji en cada campo para obtener una imagen PNG.', limit: 32, file: 'emojimix.png', mime: 'image/png', timeout: jsonTimeout },
  interaction: { title: 'Reacción aleatoria', group: 'reactions', path: '/sfw/interaction', param: 'inter', label: 'Acción', sample: 'enojo', placeholder: 'Ej. enojo, alegría o abrazar', help: 'Escribe una acción para recibir un video aleatorio de esa categoría. También se aceptan alias como angry o hug.', limit: 48, file: 'reaccion.mp4', mime: 'video/mp4', acceptsJson: true, timeout: jsonTimeout },
  country: { title: 'Datos de un país', group: 'tools', path: '/tools/country', param: 'country', label: 'País', sample: 'Colombia', help: 'Devuelve información del país en JSON.', limit: 100, timeout: jsonTimeout },
  npmjs: { title: 'Paquete de npm', group: 'tools', path: '/tools/npmjs', param: 'package', label: 'Nombre del paquete', sample: 'axios', help: 'Devuelve los metadatos de un paquete del registro npm.', limit: 214, timeout: jsonTimeout },
  searchYoutube: { title: 'Buscar en YouTube', group: 'media', path: '/search/yt', param: 'query', label: 'Texto de búsqueda', sample: 'Node.js tutorial', help: 'Devuelve hasta cinco resultados de YouTube en JSON.', limit: 200, timeout: jsonTimeout },
  status: { title: 'Estado por servicio', group: 'service', path: '/status', help: 'Incluye tiempo activo y estado de los servicios.', timeout: jsonTimeout },
  health: { title: 'Disponibilidad de Yae', group: 'service', path: '/health', help: 'Comprueba si el servidor responde.', timeout: jsonTimeout },
  nsfw: { title: 'Contenido por categoría', group: 'nsfw', path: '/nsfw', param: 'categoria', optionalParam: true, label: 'Categoría (opcional)', sample: 'tetas', placeholder: 'tetas, coreanas, girls, hentai, tiktoknsfw', help: 'Deja el campo vacío para ver las categorías. Tetas, coreanas, girls y hentai devuelven la imagen. TikTokNSFW devuelve un MP4.', limit: 32, file: 'nsfw', mime: 'image/jpeg', acceptsJson: true, timeout: mediaTimeout }
};
const themes = {
  sakura: { label: 'Marfil', background: '#f7efed' },
  night: { label: 'Noche', background: '#1a171d' },
  jade: { label: 'Jade', background: '#141e1b' }
};
const sizes = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const checkTime = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const byId = id => document.getElementById(id);
const form = byId('request-form');
const input = byId('parameter');
const secondaryInput = byId('secondary-parameter');
const routes = byId('routes');
const routeDialog = byId('route-dialog');
const themeButtons = [...document.querySelectorAll('[data-theme-choice]')];
const themeColor = document.querySelector('meta[name="theme-color"]');
const exampleButton = byId('example');
const sendButton = byId('send-request');
const cancelButton = byId('cancel-request');
const clearButton = byId('reset-request');
const preview = byId('response-preview');
const download = byId('response-download');
const result = byId('result');
const message = byId('response-message');
const responseMeta = byId('response-meta');
const progress = byId('response-progress');
const progressStage = byId('progress-stage');
const progressTime = byId('progress-time');
const progressWaiting = byId('progress-indeterminate');
const progressBar = byId('progress-determinate');
const progressBytes = byId('progress-bytes');
const healthBadge = byId('health-badge');
const healthLabel = byId('health-label');
const healthTime = byId('health-time');
const refreshButton = byId('refresh-health');
const routeSearch = byId('route-search');
let selected;
let launcher;
let pending;
let healthRequest;
let objectUrl;

function setTheme(key) {
  if (!Object.hasOwn(themes, key)) return;
  const theme = themes[key];
  document.documentElement.dataset.theme = key;
  themeColor.content = theme.background;
  byId('theme-name').textContent = theme.label;
  for (const button of themeButtons) button.setAttribute('aria-pressed', String(button.dataset.themeChoice === key));
}
for (const button of themeButtons) {
  button.addEventListener('click', () => {
    const key = button.dataset.themeChoice;
    setTheme(key);
    const picker = button.closest('details');
    picker.open = false;
    picker.querySelector('summary').focus();
    try { localStorage.setItem('yae-dashboard-theme', key); } catch {}
  });
}
try { setTheme(localStorage.getItem('yae-dashboard-theme') ?? 'sakura'); } catch {}

function elapsed(ms) {
  if (ms < 1000) return Math.round(ms) + ' ms';
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? minutes + ' min ' + seconds % 60 + ' s' : seconds + ' s';
}

function fileSize(bytes) {
  return bytes >= 1024 ** 2
    ? sizes.format(bytes / 1024 ** 2) + ' MiB'
    : sizes.format(bytes / 1024) + ' KiB';
}

function setResult(state, description, meta = '') {
  const labels = { empty: 'En espera', loading: 'En curso', cancelled: 'Cancelada', error: 'Error', success: 'Completada' };
  result.dataset.state = state;
  byId('response-badge').textContent = labels[state];
  message.textContent = description;
  responseMeta.textContent = meta;
}

function setBusy(active) {
  sendButton.disabled = active;
  cancelButton.hidden = !active;
  clearButton.hidden = active;
  progress.hidden = !active;
}

function disposePreview() {
  preview.replaceChildren();
  download.hidden = true;
  download.removeAttribute('href');
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
}

function clearPending() {
  const request = pending;
  pending = undefined;
  if (request) request.controller.abort();
  setBusy(false);
}

function resetRequest() {
  clearPending();
  disposePreview();
  setResult('empty', 'Envía una solicitud para ver el resultado.');
}

function openRoute(key, button) {
  selected = key;
  launcher = button;
  const endpoint = endpoints[key];
  form.reset();
  resetRequest();
  byId('route-title').textContent = endpoint.title;
  byId('route-category').textContent = categories[endpoint.group].title;
  const parameters = [endpoint.param, endpoint.secondaryParam].filter(Boolean).map(param => param + '=…');
  byId('current-endpoint').textContent = endpoint.path + (parameters.length ? '?' + parameters.join('&') : '');
  byId('parameter-field').hidden = !endpoint.param;
  byId('parameter-label').textContent = endpoint.label ?? '';
  byId('secondary-parameter-field').hidden = !endpoint.secondaryParam;
  secondaryInput.placeholder = endpoint.secondarySample ?? '';
  byId('parameter-help').textContent = endpoint.help;
  byId('copy-feedback').textContent = '';
  exampleButton.hidden = !endpoint.sample;
  input.placeholder = endpoint.placeholder ?? (endpoint.param === 'url' ? 'https://youtu.be/…' : (endpoint.sample ?? ''));
  input.inputMode = endpoint.param === 'url' ? 'url' : 'text';
  input.maxLength = endpoint.limit ?? 0;
  routeDialog.showModal();
  (endpoint.param ? input : sendButton).focus();
}

function renderRoutes() {
  for (const [group, category] of Object.entries(categories)) {
    const section = document.createElement('section');
    section.className = 'category';
    if (group === 'reactions') section.id = 'reacciones';
    const header = document.createElement('header');
    header.className = 'category-header';
    const icon = document.createElement('span');
    icon.className = 'category-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = category.icon;
    const title = document.createElement('h3');
    title.id = 'category-' + group;
    title.textContent = category.title;
    section.setAttribute('aria-labelledby', title.id);
    header.append(icon, title);
    const categoryTotal = Object.values(endpoints).filter(endpoint => endpoint.group === group).length;
    const count = document.createElement('span');
    count.className = 'category-count';
    count.textContent = String(categoryTotal).padStart(2, '0');
    header.append(count);
    const list = document.createElement('ul');
    list.className = 'category-routes';
    for (const [key, endpoint] of Object.entries(endpoints)) {
      if (endpoint.group !== group) continue;
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'route-button';
      button.dataset.search = [endpoint.title, endpoint.path, category.title, endpoint.help ?? ''].join(' ').toLocaleLowerCase('es');
      button.setAttribute('aria-haspopup', 'dialog');
      const method = document.createElement('span');
      method.className = 'method';
      method.textContent = 'GET';
      const label = document.createElement('span');
      const name = document.createElement('strong');
      name.className = 'route-name';
      name.textContent = endpoint.title;
      const path = document.createElement('code');
      path.className = 'route-path';
      path.textContent = endpoint.path;
      label.append(name, path);
      const arrow = document.createElement('span');
      arrow.className = 'route-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      button.append(method, label, arrow);
      button.addEventListener('click', () => openRoute(key, button));
      row.append(button);
      list.append(row);
    }
    section.append(header, list);
    routes.append(section);
  }
  const total = Object.keys(endpoints).length;
  byId('route-total').textContent = String(total);
  byId('hero-route-total').textContent = String(total);
  filterRoutes();
}

function filterRoutes() {
  const query = routeSearch.value.trim().toLocaleLowerCase('es');
  let visible = 0;
  for (const section of routes.children) {
    let categoryVisible = 0;
    for (const row of section.querySelectorAll('.category-routes li')) {
      const button = row.querySelector('.route-button');
      const matches = button.dataset.search.includes(query);
      row.hidden = !matches;
      if (matches) categoryVisible++;
    }
    section.hidden = categoryVisible === 0;
    visible += categoryVisible;
  }
  byId('route-count').textContent = query
    ? visible + (visible === 1 ? ' endpoint encontrado' : ' endpoints encontrados')
    : visible + ' endpoints disponibles · selecciona una ruta para probarla';
}

function requestUrl(endpoint, value, secondaryValue) {
  const url = new URL(endpoint.path, location.origin);
  if (endpoint.param && !value && !endpoint.optionalParam) throw new Error('Escribí un valor para enviar la solicitud.');
  if (endpoint.param && value) url.searchParams.set(endpoint.param, value);
  if (endpoint.secondaryParam) {
    if (!secondaryValue) throw new Error('Escribí el segundo emoji.');
    url.searchParams.set(endpoint.secondaryParam, secondaryValue);
  }
  return url;
}

function showJson(value) {
  const output = document.createElement('pre');
  output.textContent = JSON.stringify(value, null, 2);
  output.tabIndex = 0;
  output.setAttribute('aria-label', 'Cuerpo de la respuesta JSON');
  preview.replaceChildren(output);
}

function showFile(blob, type, endpoint) {
  objectUrl = URL.createObjectURL(blob);
  if (type.startsWith('image/')) {
    const image = document.createElement('img');
    image.alt = 'Vista previa de la imagen generada';
    image.src = objectUrl;
    preview.append(image);
  } else if (type.startsWith('audio/') || type.startsWith('video/')) {
    const player = document.createElement(type.startsWith('audio/') ? 'audio' : 'video');
    player.controls = true;
    player.preload = 'metadata';
    player.playsInline = true;
    player.src = objectUrl;
    preview.append(player);
  }
  download.href = objectUrl;
  const imageExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
  download.download = endpoint.group === 'nsfw'
    ? type === 'video/mp4' ? 'tiktok-nsfw.mp4' : 'yae-nsfw.' + (imageExtensions[type] || 'img')
    : endpoint.file;
  download.hidden = false;
}

function retrySeconds(response) {
  const value = response.headers.get('retry-after');
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

async function readError(response) {
  const fallback = response.status === 502 || response.status === 503 || response.status === 504
    ? 'El servicio tardó demasiado o no está disponible por ahora.'
    : 'La solicitud devolvió HTTP ' + response.status + '.';
  const body = response.headers.get('content-type')?.includes('json')
    ? await response.json().catch(() => null)
    : null;
  const detail = [body?.message, body?.error?.message, body?.error].find(value => typeof value === 'string' && value.trim());
  const seconds = retrySeconds(response);
  const retry = seconds ? 'Puedes reintentar en ' + elapsed(seconds * 1000) + '.' : '';
  return { message: [detail || fallback, retry].filter(Boolean).join(' '), body };
}

function setDeadline(request, timeout) {
  clearTimeout(request.deadline);
  request.deadline = setTimeout(() => request.controller.abort(new DOMException('Tiempo máximo de espera', 'TimeoutError')), timeout);
}

function waitForRetry(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    function cancel() { clearTimeout(timer); reject(signal.reason); }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

async function fetchEndpoint(path, request) {
  const { signal } = request.controller;
  const options = { signal, cache: 'no-store' };
  const response = await fetch(path, options);
  const seconds = retrySeconds(response);
  if (response.status !== 503 || !seconds || seconds > 4 || !response.headers.get('content-type')?.includes('json')) return response;
  const error = await response.clone().json().catch(() => null);
  if (error?.error !== 'busy') return response;

  await response.body?.cancel();
  request.retrying = true;
  progressStage.textContent = 'Servidor ocupado';
  message.textContent = 'Reintentaremos en ' + elapsed(seconds * 1000) + '.';
  await waitForRetry(seconds * 1000, signal);
  request.retrying = false;
  progressStage.textContent = 'Esperando al servidor';
  message.textContent = 'La API está preparando la respuesta.';
  return fetch(path, options);
}

function metaFor(response, start) {
  const provider = response.headers.get('x-yae-provider');
  const sourceName = providerNames.get(provider) || '';
  const cache = response.headers.get('x-yae-cache');
  const cacheText = cache === 'HIT' ? 'En caché' : cache === 'SHARED' ? 'Solicitud compartida' : '';
  const timing = response.headers.get('server-timing') || '';
  const stages = Object.fromEntries(Array.from(timing.matchAll(/(?:^|,)\s*(prepare|resolve|transfer|encode)\s*;\s*dur=(\d+(?:\.\d+)?)/gi),
    ([, phase, duration]) => [phase.toLowerCase(), Number(duration)]));
  const upstream = (stages.resolve ?? 0) + (stages.transfer ?? 0);
  return [
    'HTTP ' + response.status,
    elapsed(performance.now() - start) + ' total',
    sourceName,
    upstream ? 'Fuente ' + elapsed(upstream) : Number.isFinite(stages.prepare) ? 'Yae ' + elapsed(stages.prepare) : '',
    Number.isFinite(stages.encode) ? 'Conversión ' + elapsed(stages.encode) : '',
    cacheText
  ].filter(Boolean).join(' · ');
}

function showWaiting(request) {
  progressStage.textContent = 'Esperando al servidor';
  progressWaiting.hidden = false;
  progressBar.hidden = true;
  progressBytes.hidden = true;
  function tick() {
    if (pending !== request) return;
    const time = performance.now() - request.start;
    progressTime.textContent = time < 1000 ? '0 s' : elapsed(time);
    if (request.receiving || request.retrying) return;
    const text = time >= 15_000
      ? 'Seguimos esperando. Si el servicio estaba inactivo, reactivarlo puede tardar.'
      : 'La API está preparando la respuesta.';
    if (message.textContent !== text) message.textContent = text;
  }
  tick();
  return setInterval(tick, 1000);
}

async function receiveFile(response, type, request) {
  request.receiving = true;
  setDeadline(request, transferIdleTimeout);
  progressStage.textContent = 'Recibiendo el archivo';
  message.textContent = 'La API respondió. Descargando el archivo…';
  const encoding = response.headers.get('content-encoding');
  const total = encoding && encoding !== 'identity' ? 0 : Number(response.headers.get('content-length'));
  const knownSize = Number.isSafeInteger(total) && total > 0;
  if (!response.body) return response.blob();

  if (knownSize) {
    progressWaiting.hidden = true;
    progressBar.max = total;
    progressBar.value = 0;
    progressBar.hidden = false;
    progressBytes.hidden = false;
    progressBytes.textContent = '0 / ' + fileSize(total);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  let lastPaint = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      request.controller.signal.throwIfAborted();
      setDeadline(request, transferIdleTimeout);
      chunks.push(value);
      received += value.byteLength;
      const now = performance.now();
      if (knownSize && pending === request && (received >= total || now - lastPaint >= 100)) {
        progressBar.value = Math.min(received, total);
        progressBytes.textContent = fileSize(received) + ' / ' + fileSize(total);
        lastPaint = now;
      }
    }
  } finally { reader.releaseLock(); }
  if (knownSize && received !== total) throw new Error('Descarga incompleta');
  return new Blob(chunks, { type });
}

exampleButton.addEventListener('click', () => {
  const endpoint = endpoints[selected];
  input.value = endpoint.sample;
  secondaryInput.value = endpoint.secondarySample ?? '';
  input.focus();
});
clearButton.addEventListener('click', () => {
  form.reset();
  resetRequest();
  byId('copy-feedback').textContent = '';
  (input.closest('[hidden]') ? sendButton : input).focus();
});
byId('copy-request').addEventListener('click', async () => {
  const feedback = byId('copy-feedback');
  const route = selected;
  try {
    const endpoint = endpoints[route];
    const value = input.value.trim() || (endpoint.optionalParam ? '' : endpoint.sample ?? '');
    const url = requestUrl(endpoint, value,
      secondaryInput.value.trim() || endpoint.secondarySample || '');
    await navigator.clipboard.writeText(url.href);
    if (selected === route) feedback.textContent = 'URL copiada.';
  } catch {
    if (selected === route) feedback.textContent = 'No se pudo copiar la URL.';
  }
});
cancelButton.addEventListener('click', () => {
  clearPending();
  setResult('cancelled', 'Solicitud cancelada. Puedes volver a enviarla.');
  sendButton.focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (pending) return;
  const endpoint = endpoints[selected];
  resetRequest();
  let url;
  try { url = requestUrl(endpoint, input.value.trim(), secondaryInput.value.trim()); }
  catch (error) {
    setResult('error', error.message);
    (endpoint.secondaryParam && input.value.trim() ? secondaryInput : input).focus();
    return;
  }
  const request = { controller: new AbortController(), start: performance.now(), receiving: false };
  pending = request;
  setBusy(true);
  setResult('loading', 'La API está preparando la respuesta.');
  const tick = showWaiting(request);
  setDeadline(request, endpoint.timeout);
  try {
    const response = await fetchEndpoint(url, request);
    if (pending !== request) return;
    if (!response.ok) {
      const detail = await readError(response);
      if (pending === request) {
        setResult('error', detail.message, metaFor(response, request.start));
        if (detail.body) showJson(detail.body);
      }
      return;
    }
    const type = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
    if (!endpoint.mime || (endpoint.acceptsJson && type === 'application/json')) {
      if (type !== 'application/json') {
        await response.body?.cancel();
        if (pending === request) setResult('error', 'La API respondió con un formato inesperado.', metaFor(response, request.start));
        return;
      }
      const payload = await response.json();
      if (pending === request) {
        showJson(payload);
        setResult('success', 'Respuesta JSON recibida.', metaFor(response, request.start));
      }
      return;
    }
    if (type.includes('json') || type.startsWith('text/')) {
      await response.body?.cancel();
      if (pending === request) setResult('error', 'El servicio respondió sin devolver el archivo.', metaFor(response, request.start));
      return;
    }
    const previewType = /^(image|audio|video)\//.test(type) ? type : endpoint.mime;
    const blob = await receiveFile(response, previewType, request);
    if (pending !== request) return;
    if (!blob.size) {
      setResult('error', 'El archivo recibido está vacío.', metaFor(response, request.start));
      return;
    }
    showFile(blob.type === previewType ? blob : blob.slice(0, blob.size, previewType), previewType, endpoint);
    setResult('success', 'Archivo listo · ' + fileSize(blob.size), metaFor(response, request.start));
  } catch (error) {
    if (pending !== request) return;
    const timedOut = request.controller.signal.reason?.name === 'TimeoutError' || error.name === 'TimeoutError';
    const text = timedOut
      ? request.receiving ? 'La descarga dejó de recibir datos.' : 'El servidor no respondió dentro del tiempo de espera.'
      : request.receiving ? 'Se interrumpió la descarga del archivo.' : 'No se pudo conectar con la API.';
    setResult('error', text, elapsed(performance.now() - request.start) + ' total');
  } finally {
    clearTimeout(request.deadline);
    clearInterval(tick);
    if (pending === request) {
      pending = undefined;
      setBusy(false);
    }
  }
});

function setHealth(state, label) {
  healthBadge.dataset.state = state;
  healthLabel.textContent = label;
  byId('hero-health').textContent = state === 'ready'
    ? 'Todos los sistemas activos'
    : state === 'offline' ? 'Servicio no disponible' : 'Conectando servicios';
  const status = byId('status-api');
  status.dataset.state = state;
  status.textContent = state === 'ready' ? 'Operativa' : label;
}

function renderServiceStatus(services) {
  const names = { api: 'API HTTP', reacciones: 'Reacciones', stickers: 'Stickers',
    descargas: 'Descargas externas', redes: 'Redes sociales', herramientas: 'Herramientas' };
  const labels = { operativo: 'Operativo', sin_contenido: 'Sin contenido', sin_verificar: 'Sin comprobación activa' };
  const rows = Object.entries(services).map(([key, service]) => {
    const row = document.createElement('div');
    row.className = 'service-row';
    const name = document.createElement('span');
    const status = document.createElement('strong');
    name.textContent = names[key] ?? key;
    status.textContent = labels[service.estado] ?? 'Estado desconocido';
    status.dataset.state = service.estado;
    row.append(name, status);
    return row;
  });
  byId('service-list').replaceChildren(...rows);
}

async function refreshHealth() {
  if (healthRequest) return;
  const controller = new AbortController();
  healthRequest = controller;
  refreshButton.disabled = true;
  setHealth('pending', 'Comprobando…');
  const start = performance.now();
  const checked = byId('health-checked');
  const slow = setTimeout(() => {
    if (healthRequest === controller) checked.textContent = 'Esperando a que responda el servidor…';
  }, 6000);
  const deadline = setTimeout(() => controller.abort(), jsonTimeout);
  try {
    const response = await fetch('/status', { cache: 'no-store', signal: controller.signal });
    const status = await response.json();
    if (!response.ok || status.ok !== true) throw new Error('unavailable');
    if (healthRequest !== controller) return;
    setHealth('ready', 'API operativa');
    healthTime.textContent = elapsed(performance.now() - start);
    checked.textContent = 'Última comprobación a las ' + checkTime.format(new Date());
    byId('status-uptime').textContent = 'Activa hace ' + elapsed(status.uptimeSegundos * 1000);
    byId('status-categories').textContent = sizes.format(status.catalogo.categorias);
    byId('status-clips').textContent = sizes.format(status.catalogo.videos);
    renderServiceStatus(status.servicios);
  } catch {
    if (healthRequest !== controller) return;
    setHealth('offline', 'Sin respuesta');
    healthTime.textContent = '—';
    checked.textContent = 'No se pudo verificar el estado en este momento.';
    byId('status-uptime').textContent = 'Tiempo activo sin verificar';
    byId('service-list').textContent = 'Volvé a intentar para consultar los servicios.';
  } finally {
    clearTimeout(slow);
    clearTimeout(deadline);
    if (healthRequest === controller) {
      healthRequest = undefined;
      refreshButton.disabled = false;
    }
  }
}

function revealStatus() {
  byId('estado').open = true;
}

routeDialog.addEventListener('close', () => {
  resetRequest();
  launcher?.focus();
  launcher = undefined;
});

healthBadge.addEventListener('click', revealStatus);
window.addEventListener('hashchange', () => {
  if (location.hash === '#estado') revealStatus();
});
if (location.hash === '#estado') revealStatus();

refreshButton.addEventListener('click', refreshHealth);
routeSearch.addEventListener('input', filterRoutes);
window.addEventListener('keydown', event => {
  const target = event.target;
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey
    && !routeDialog.open && !(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) {
    event.preventDefault();
    routeSearch.focus();
  }
});
window.addEventListener('pagehide', () => {
  resetRequest();
  healthRequest?.abort();
  healthRequest = undefined;
});
window.addEventListener('pageshow', event => { if (event.persisted) void refreshHealth(); });
renderRoutes();
void refreshHealth();

