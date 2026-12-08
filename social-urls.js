const instagramHosts = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);
const facebookHosts = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com']);
const tiktokHosts = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com']);
const tiktokShortHosts = new Set(['vm.tiktok.com', 'vt.tiktok.com']);
const numericId = /^\d{5,25}$/;
const shortCode = /^[A-Za-z0-9_-]{3,64}$/;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function direct(url) {
  return { url, short: false };
}

function short(url) {
  return { url, short: true };
}

function instagram(url) {
  if (!instagramHosts.has(url.hostname)) return null;
  const post = /^\/(?:[\w.]{1,30}\/)?(p|tv|reels?)\/([\w-]{3,32})\/?$/.exec(url.pathname);
  if (post) {
    const type = post[1] === 'reels' ? 'reel' : post[1];
    return direct('https://www.instagram.com/' + type + '/' + post[2] + '/');
  }
  const share = /^\/share\/(reel|p)\/([\w-]{3,64})\/?$/.exec(url.pathname);
  if (share) return short('https://www.instagram.com/share/' + share[1] + '/' + share[2] + '/');
  return null;
}

function facebook(url) {
  const path = url.pathname;
  if (url.hostname === 'fb.watch') {
    const code = path.replace(/^\/|\/$/g, '');
    return shortCode.test(code) ? short('https://fb.watch/' + code + '/') : null;
  }
  if (!facebookHosts.has(url.hostname)) return null;
  const reel = /^\/reel\/(\d{5,25})\/?$/.exec(path);
  if (reel) return direct('https://www.facebook.com/reel/' + reel[1] + '/');
  const share = /^\/share\/(r|v)\/([\w-]{3,64})\/?$/.exec(path);
  if (share) return short('https://www.facebook.com/share/' + share[1] + '/' + share[2] + '/');
  const video = /^\/(?:[\w.-]{1,80}\/)?videos\/(\d{5,25})\/?$/.exec(path);
  const watch = /^\/(?:watch\/?|video\.php)$/.test(path) && url.searchParams.getAll('v').length === 1
    ? url.searchParams.get('v')
    : null;
  const id = video?.[1] ?? watch;
  return numericId.test(id ?? '') ? direct('https://www.facebook.com/watch/?v=' + id) : null;
}

function tiktok(url) {
  const path = url.pathname;
  if (tiktokShortHosts.has(url.hostname)) {
    const code = path.replace(/^\/|\/$/g, '');
    return shortCode.test(code) ? short('https://' + url.hostname + '/' + code + '/') : null;
  }
  if (!tiktokHosts.has(url.hostname)) return null;
  const video = /^\/@([\w.-]{1,32})\/video\/(\d{5,25})\/?$/.exec(path);
  if (video) return direct('https://www.tiktok.com/@' + video[1] + '/video/' + video[2]);
  const embed = /^\/embed(?:\/v2)?\/(\d{5,25})\/?$/.exec(path);
  if (embed) return direct('https://www.tiktok.com/embed/' + embed[1]);
  const share = /^\/t\/([\w-]{3,64})\/?$/.exec(path);
  return share ? short('https://www.tiktok.com/t/' + share[1] + '/') : null;
}

const parsers = new Map([['instagram', instagram], ['facebook', facebook], ['tiktok', tiktok]]);

export function parseSocialVideo(platform, input) {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (!value || value.length > 1200 || /[\\\u0000-\u0020\u007f]/u.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return parsers.get(platform)?.(url) ?? null;
}

export function socialMediaKey(platform, input) {
  const link = parseSocialVideo(platform, input);
  return link ? 'social:' + platform + ':' + link.url : null;
}

function rejection(status, code, message) {
  return Object.assign(Error(message), { status, code });
}

function redirectTarget(location, from) {
  if (!location) return null;
  try { return new URL(location, from); } catch { return null; }
}

export async function resolveSocialVideo(platform, link, signal, request = fetch) {
  if (!link.short) return link.url;
  const expiration = AbortSignal.timeout(10_000);
  const lookup = AbortSignal.any([signal, expiration]);
  let current = link;
  for (let i = 0; i < 4; i++) {
    let reply;
    try {
      reply = await request(current.url, { redirect: 'manual', signal: lookup });
    } catch {
      signal.throwIfAborted();
      if (expiration.aborted) throw rejection(504, 'social_timeout', 'La plataforma tardó demasiado en abrir el enlace.');
      throw rejection(502, 'social_upstream', 'No se pudo abrir el enlace compartido.');
    }
    await reply.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if (reply.status === 401 || reply.status === 403) {
      throw rejection(403, 'social_access', 'La plataforma requiere iniciar sesión o restringe el acceso a ese video.');
    }
    if (reply.status === 429) {
      const error = rejection(429, 'social_rate_limited', 'La plataforma limitó temporalmente las solicitudes.');
      const delay = Number(reply.headers.get('retry-after'));
      error.retryAfter = Number.isSafeInteger(delay) && delay > 0 ? Math.min(delay, 3600) : 60;
      throw error;
    }
    if (!redirectStatuses.has(reply.status)) break;
    const target = redirectTarget(reply.headers.get('location'), current.url);
    const next = parseSocialVideo(platform, target?.href);
    if (!next) break;
    if (!next.short) return next.url;
    current = next;
  }
  throw rejection(422, 'social_link_unresolved', 'No se pudo abrir el enlace compartido. Pegá el enlace directo al video.');
}
