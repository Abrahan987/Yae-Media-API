'use strict';

const demoVideo = 'https://raw.githubusercontent.com/mdn/learning-area/main/javascript/apis/video-audio/finished/video/sintel-short.mp4';
const endpoints = {
  brat: { path: '/brat', param: 'text', label: 'Texto del sticker', sample: 'hola Yae', help: 'Escribe el texto que aparecerá en el sticker.', limit: 160, file: 'brat.webp', mime: 'image/webp' },
  bratv: { path: '/bratv', param: 'text', label: 'Texto del sticker animado', sample: 'hola soy Yae', help: 'Las palabras aparecen una a una.', limit: 160, file: 'bratv.webp', mime: 'image/webp' },
  play: { path: '/play', param: 'q', label: 'Nombre de la canción', sample: 'Yae Prueba', help: 'Busca en el catálogo y recibe el audio MP3.', limit: 300, file: 'yae.mp3', mime: 'audio/mpeg' },
  mp3: { path: '/mp3', param: 'url', label: 'Enlace o ID del vídeo', sample: demoVideo, help: 'Usa un enlace directo a un archivo multimedia o prueba el vídeo de ejemplo.', limit: 500, file: 'yae.mp3', mime: 'audio/mpeg' },
  mp4: { path: '/mp4', param: 'url', label: 'Enlace o ID del vídeo', sample: demoVideo, help: 'Usa un enlace directo a un archivo multimedia o prueba el vídeo de ejemplo.', limit: 500, file: 'yae.mp4', mime: 'video/mp4' }
};

const byId = id => document.getElementById(id);
const form = byId('request-form');
const input = byId('parameter');
const routeButtons = [...document.querySelectorAll('#routes [data-route]')];
const exampleButton = byId('example');
const sendButton = byId('send-request');
const preview = byId('response-preview');
const download = byId('response-download');
const result = byId('result');
const message = byId('response-message');
const responseMeta = byId('response-meta');
let selected = 'brat';
let pending;
let objectUrl;

function setResult(state, description, meta = '') {
  result.dataset.state = state;
  message.textContent = description;
  responseMeta.textContent = meta;
}

function disposePreview() {
  preview.replaceChildren();
  download.hidden = true;
  download.removeAttribute('href');
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
}

function resetRequest() {
  if (pending) pending.abort();
  pending = undefined;
  sendButton.disabled = false;
  result.removeAttribute('aria-busy');
  disposePreview();
  setResult('empty', 'Envía una solicitud para ver el resultado.');
}

function selectRoute(key) {
  const endpoint = endpoints[key];
  if (!endpoint) return;
  selected = key;
  resetRequest();
  for (const button of routeButtons) button.setAttribute('aria-pressed', String(button.dataset.route === key));
  byId('current-endpoint').textContent = endpoint.path;
  byId('parameter-label').textContent = endpoint.label;
  byId('parameter-help').textContent = endpoint.help;
  input.value = '';
  input.placeholder = endpoint.param === 'url' ? 'https://ejemplo.com/video.mp4' : endpoint.sample;
  input.maxLength = endpoint.limit;
  exampleButton.hidden = !endpoint.sample;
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
    player.src = objectUrl;
    preview.append(player);
  }
  download.href = objectUrl;
  download.download = endpoint.file;
  download.hidden = false;
}

async function readError(response) {
  const fallback = `La solicitud devolvió HTTP ${response.status}.`;
  if (!response.headers.get('content-type')?.includes('json')) return fallback;
  const body = await response.json().catch(() => null);
  const detail = [body?.message, body?.error, body?.error?.message].find(value => typeof value === 'string' && value.trim());
  return detail || fallback;
}

function metaFor(response, start) {
  const time = Math.round(performance.now() - start);
  const cache = response.headers.get('x-yae-cache') || response.headers.get('x-cache');
  return [`HTTP ${response.status}`, `${time} ms`, cache === 'HIT' ? 'En caché' : ''].filter(Boolean).join(' · ');
}

for (const button of routeButtons) button.addEventListener('click', () => selectRoute(button.dataset.route));
exampleButton.addEventListener('click', () => { input.value = endpoints[selected].sample; input.focus(); });
byId('reset-request').addEventListener('click', () => { form.reset(); resetRequest(); input.focus(); });

form.addEventListener('submit', async event => {
  event.preventDefault();
  const value = input.value.trim();
  if (!value) { setResult('error', 'Escribe un valor para probar el endpoint.'); return; }
  const endpoint = endpoints[selected];
  resetRequest();
  const request = new AbortController();
  pending = request;
  const timer = setTimeout(() => request.abort(), 90_000);
  sendButton.disabled = true;
  result.setAttribute('aria-busy', 'true');
  setResult('loading', 'Esperando la respuesta de Yae…');
  const start = performance.now();
  try {
    const params = new URLSearchParams({ [endpoint.param]: value });
    const response = await fetch(`${endpoint.path}?${params}`, { signal: request.signal, cache: 'no-store' });
    if (!response.ok) {
      const detail = await readError(response);
      if (pending === request) setResult('error', detail, metaFor(response, start));
      return;
    }
    const type = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
    const blob = await response.blob();
    if (pending !== request) return;
    if (!blob.size || type.includes('json') || type.startsWith('text/')) {
      setResult('error', 'El servicio respondió sin devolver el archivo.', metaFor(response, start));
      return;
    }
    const previewType = /^(image|audio|video)\//.test(type) ? type : endpoint.mime;
    showFile(blob.type === previewType ? blob : blob.slice(0, blob.size, previewType), previewType, endpoint);
    const size = new Intl.NumberFormat('es', { maximumFractionDigits: 1 }).format(blob.size / 1024);
    setResult('success', `Archivo listo para descargar · ${size} KB`, metaFor(response, start));
  } catch (error) {
    if (pending !== request) return;
    setResult('error', error.name === 'AbortError' ? 'La solicitud tardó demasiado. Intenta otra vez.' : 'No se pudo conectar con la API.');
  } finally {
    clearTimeout(timer);
    if (pending === request) {
      pending = undefined;
      result.removeAttribute('aria-busy');
      sendButton.disabled = false;
    }
  }
});

async function refreshHealth() {
  const trigger = byId('refresh-health');
  const badge = byId('health-badge');
  const label = byId('health-label');
  const info = byId('health-time');
  trigger.disabled = true;
  badge.dataset.state = 'pending';
  label.textContent = 'Comprobando estado';
  const start = performance.now();
  try {
    const response = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
    const status = await response.json();
    if (!response.ok || status.ok !== true) throw new Error('unavailable');
    badge.dataset.state = 'ready';
    label.textContent = 'API operativa';
    info.textContent = `/health · ${Math.round(performance.now() - start)} ms`;
  } catch {
    badge.dataset.state = 'offline';
    label.textContent = 'Estado no disponible';
    info.textContent = 'Consulta a /health';
  } finally { trigger.disabled = false; }
}

byId('refresh-health').addEventListener('click', refreshHealth);
window.addEventListener('pagehide', resetRequest);
selectRoute('brat');
void refreshHealth();
