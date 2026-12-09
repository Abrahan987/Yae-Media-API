import { parseSocialVideo } from './social-urls.js';
import { readFileSync } from 'node:fs';

const defaultCatalog = readFileSync(new URL('./nsfw-catalog.json', import.meta.url), 'utf8');

const categories = new Map([
  ['tts', 'Tetas'],
  ['coreanas', 'Coreanas'],
  ['hentai', 'Hentai'],
  ['tiktoknsfw', 'TikTok NSFW'],
  ['girls', 'Girls']
]);

const aliases = new Map([
  ['tetas', 'tts'], ['boobs', 'tts'],
  ['corean', 'coreanas'], ['korean', 'coreanas'],
  ['tiktok', 'tiktoknsfw'],
  ['chicas', 'girls']
]);

const configAliases = new Map([['tts', 'tetas'], ['tiktoknsfw', 'tiktok']]);

function imageUrl(input) {
  const url = typeof input === 'string' && input.length <= 2048 ? URL.parse(input) : null;
  return url?.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}

export function loadNsfwCatalog(raw) {
  let configured = {};
  if (raw === undefined) {
    try { configured = JSON.parse(defaultCatalog); } catch {}
    raw = process.env.NSFW_CATALOG_JSON;
  }
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError();
      for (const [key, entries] of Object.entries(value)) {
        if (Array.isArray(entries) && Array.isArray(configured[key])) {
          configured[key] = [...configured[key], ...entries];
        } else {
          configured[key] = entries;
        }
      }
    } catch {
      console.warn('NSFW_CATALOG_JSON no contiene un objeto JSON válido.');
    }
  }

  return new Map([...categories].map(([id, nombre]) => {
    const isTikTok = id === 'tiktoknsfw';
    const linkKey = isTikTok ? 'url' : 'imagen';
    const links = new Map();
    const alias = configAliases.get(id);
    const lists = [alias ? configured[alias] : undefined, configured[id]];
    for (const entries of lists) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const input = typeof entry === 'string' ? entry : entry?.[linkKey];
        const url = isTikTok ? parseSocialVideo('tiktok', input)?.url : imageUrl(input);
        if (!url) continue;
        const credito = typeof entry?.credito === 'string' ? entry.credito.trim().slice(0, 300) : '';
        links.set(url, { [linkKey]: url, ...(credito && { credito }) });
      }
    }
    const entries = [...links.values()];
    return [id, isTikTok ? { id, nombre, imagenes: [], tiktoks: entries } : { id, nombre, imagenes: entries }];
  }));
}

export function nsfwCategoryId(value) {
  const name = value.trim().toLowerCase();
  return aliases.get(name) ?? name;
}

