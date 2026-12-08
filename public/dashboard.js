'use strict';

const demoVideo = 'https://youtu.be/HOfdboHvshg';
const providerNames = new Map([['savetube', 'SaveTube'], ['prexzy', 'Prexzy'], ['jere', 'Jere-API']]);
const transferIdleTimeout = 30_000;
const endpoints = {
  mp3: { path: '/mp3', param: 'url', label: 'Enlace o ID del video', sample: demoVideo, help: 'Descarga el audio de YouTube en MP3.', limit: 500, file: 'yae.mp3', mime: 'audio/mpeg', timeout: 180_000 },
  mp4: { path: '/mp4', param: 'url', label: 'Enlace o ID del video', sample: demoVideo, help: 'Descarga el video de YouTube con audio.', limit: 500, file: 'yae.mp4', mime: 'video/mp4', timeout: 180_000 },
  play: { path: '/play', param: 'q', label: 'Nombre de la canción o enlace', sample: 'Yae Prueba', help: 'Busca en el catálogo o pega un enlace de YouTube.', limit: 200, file: 'yae.mp3', mime: 'audio/mpeg', timeout: 180_000 },
  brat: { path: '/brat', param: 'text', label: 'Texto del sticker', sample: 'hola Yae', help: 'Hasta 160 caracteres y 20 palabras.', limit: 160, file: 'brat.webp', mime: 'image/webp', timeout: 85_000 },
  bratv: { path: '/bratv', param: 'text', label: 'Texto del sticker animado', sample: 'hola soy Yae', help: 'Las palabras aparecen una a una.', limit: 160, file: 'bratv.webp', mime: 'image/webp', timeout: 85_000 }
};
const themes = {
  night: { label: 'Noche', background: '#100d18' },
  sakura: { label: 'Sakura', background: '#f8eff5' },
  jade: { label: 'Jade', background: '#0e1717' }
};
const sizes = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });

const byId = id => document.getElementById(id);
const form = byId('request-form');
const input = byId('parameter');
const routeButtons = [...document.querySelectorAll('#routes [data-route]')];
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
let selected = 'mp3';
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
    try { localStorage.setItem('yae-dashboard-theme', key); } catch {}
  });
}
try { setTheme(localStorage.getItem('yae-dashboard-theme') ?? 'night'); } catch {}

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
  result.dataset.state = state;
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

function selectRoute(key) {
  if (!Object.hasOwn(endpoints, key)) return;
  const endpoint = endpoints[key];
  const sameParameter = endpoint.param === endpoints[selected].param;
  selected = key;
  resetRequest();
  for (const button of routeButtons) button.setAttribute('aria-pressed', String(button.dataset.route === key));
  byId('current-endpoint').textContent = endpoint.path;
  byId('parameter-label').textContent = endpoint.label;
  byId('parameter-help').textContent = endpoint.help;
  if (!sameParameter) input.value = '';
  input.placeholder = endpoint.param === 'url' ? 'https://youtu.be/…' : endpoint.sample;
  input.inputMode = endpoint.param === 'url' ? 'url' : 'text';
  input.maxLength = endpoint.limit;
}

function showFile(blob, type, endpoint) {
  objectUrl = URL.createObjectURL(blob);
  if (type.startsWith('image/')) {
    const image = document.createElement('img');
    image.alt = 'Vista previa del sticker generado';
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
  download.download = endpoint.file;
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
  return [detail || fallback, retry].filter(Boolean).join(' ');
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

for (const button of routeButtons) button.addEventListener('click', () => selectRoute(button.dataset.route));
exampleButton.addEventListener('click', () => { input.value = endpoints[selected].sample; input.focus(); });
clearButton.addEventListener('click', () => { form.reset(); resetRequest(); input.focus(); });
cancelButton.addEventListener('click', () => {
  clearPending();
  setResult('cancelled', 'Solicitud cancelada. Puedes volver a enviarla.');
  sendButton.focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (pending) return;
  const value = input.value.trim();
  if (!value) { setResult('error', 'Escribe un valor para probar el endpoint.'); return; }
  const endpoint = endpoints[selected];
  resetRequest();
  const request = { controller: new AbortController(), start: performance.now(), receiving: false };
  pending = request;
  setBusy(true);
  setResult('loading', 'La API está preparando la respuesta.');
  const tick = showWaiting(request);
  setDeadline(request, endpoint.timeout);
  try {
    const params = new URLSearchParams({ [endpoint.param]: value });
    const response = await fetchEndpoint(endpoint.path + '?' + params, request);
    if (pending !== request) return;
    if (!response.ok) {
      const detail = await readError(response);
      if (pending === request) setResult('error', detail, metaFor(response, request.start));
      return;
    }
    const type = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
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

async function refreshHealth() {
  if (healthRequest) return;
  const controller = new AbortController();
  healthRequest = controller;
  refreshButton.disabled = true;
  healthBadge.dataset.state = 'pending';
  healthLabel.textContent = 'Comprobando API';
  healthTime.textContent = '';
  const start = performance.now();
  const slow = setTimeout(() => { if (healthRequest === controller) healthLabel.textContent = 'Esperando a la API'; }, 6000);
  const deadline = setTimeout(() => controller.abort(), 70_000);
  try {
    const response = await fetch('/health', { cache: 'no-store', signal: controller.signal });
    const status = await response.json();
    if (!response.ok || status.ok !== true) throw new Error('unavailable');
    if (healthRequest !== controller) return;
    healthBadge.dataset.state = 'ready';
    healthLabel.textContent = 'API operativa';
    healthTime.textContent = elapsed(performance.now() - start);
  } catch {
    if (healthRequest !== controller) return;
    healthBadge.dataset.state = 'offline';
    healthLabel.textContent = 'Sin respuesta';
  } finally {
    clearTimeout(slow);
    clearTimeout(deadline);
    if (healthRequest === controller) {
      healthRequest = undefined;
      refreshButton.disabled = false;
    }
  }
}

async function loadReactionCatalog() {
  const select = byId('reaction-category');
  const links = byId('reaction-links');
  const status = byId('reaction-status');
  const endpoint = byId('reaction-endpoint');
  let generation = 0;

  async function getCatalog(path) {
    const response = await fetch(path, { signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error('No se pudo consultar el catálogo.');
    return response.json();
  }

  async function showCategory() {
    const current = ++generation;
    const path = '/reacciones/' + encodeURIComponent(select.value);
    endpoint.href = path;
    endpoint.querySelector('code').textContent = path;
    links.replaceChildren();
    status.textContent = 'Cargando reacciones…';
    try {
      const { videos } = await getCatalog(path);
      if (current !== generation) return;
      const items = videos.map((value, index) => {
        const url = new URL(value);
        if (url.protocol !== 'https:') throw new Error('Enlace incompatible.');
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.className = 'control secondary';
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Ver video ' + (index + 1);
        item.append(link);
        return item;
      });
      links.append(...items);
      status.textContent = items.length === 1 ? '1 video' : items.length + ' videos';
    } catch {
      if (current === generation) status.textContent = 'No se pudieron cargar los videos. Volvé a cargar la página.';
    }
  }

  try {
    const { categorias } = await getCatalog('/reacciones');
    for (const category of categorias) {
      if (category.total > 0) select.add(new Option(category.nombre, category.id));
    }
    if (!select.options.length) return;
  } catch {
    return;
  }
  byId('reacciones').hidden = false;
  byId('reactions-nav').hidden = false;
  select.addEventListener('change', showCategory);
  await showCategory();
}

refreshButton.addEventListener('click', refreshHealth);
window.addEventListener('pagehide', () => {
  resetRequest();
  healthRequest?.abort();
  healthRequest = undefined;
});
window.addEventListener('pageshow', event => { if (event.persisted) void refreshHealth(); });
selectRoute('mp3');
void refreshHealth();
void loadReactionCatalog();
