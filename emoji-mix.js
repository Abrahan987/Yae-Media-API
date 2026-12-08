import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';
import { MediaError } from './media.js';

const require = createRequire(import.meta.url);
const artwork = join(dirname(require.resolve('openmoji')), 'color', 'svg');
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const emojiPattern = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u;
const selectors = /[\ufe0e\ufe0f]/gu;
const cacheTtl = 10 * 60_000;
const maxCacheEntries = 32;
const maxJobs = 2;
const cache = new Map();
const pending = new Map();
const renderOptions = { font: { loadSystemFonts: false } };

function emojiFrom(values, key) {
  const entries = values.getAll(key);
  const emoji = entries[0];
  if (entries.length !== 1 || !emoji || emoji.length > 64 || !emojiPattern.test(emoji) ||
      [...graphemes.segment(emoji)].length !== 1) {
    throw new MediaError(400, 'INVALID_EMOJI', `Envía un solo emoji en ${key}.`);
  }
  return emoji;
}

function codepoints(emoji) {
  return [...emoji].map(character => character.codePointAt(0).toString(16).padStart(4, '0').toUpperCase()).join('-');
}

async function readEmoji(emoji) {
  const names = new Set([codepoints(emoji), codepoints(emoji.replace(selectors, ''))]);
  for (const name of names) {
    try {
      return await readFile(join(artwork, name + '.svg'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw new MediaError(422, 'EMOJI_NOT_SUPPORTED', 'El catálogo de emojis no contiene esa combinación de caracteres.');
}

function pngText(label, text) {
  const payload = Buffer.from(`tEXt${label}\0${text}`, 'latin1');
  const chunk = Buffer.alloc(payload.length + 8);
  chunk.writeUInt32BE(payload.length - 4);
  payload.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(payload), payload.length + 4);
  return chunk;
}

function creditArtwork(png) {
  const end = png.length - 12;
  const credits = pngText('Copyright', 'Emoji artwork by OpenMoji contributors (https://openmoji.org/).');
  const license = pngText('License', 'Adaptation under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/).');
  return Buffer.concat([png.subarray(0, end), credits, license, png.subarray(end)]);
}

function pngUri(emojiSvg) {
  const data = new Resvg(emojiSvg, { ...renderOptions, fitTo: { mode: 'width', value: 260 } }).render().asPng();
  return 'data:image/png;base64,' + data.toString('base64');
}

async function render(first, second) {
  try {
    const [left, right] = (await Promise.all([readEmoji(first), readEmoji(second)])).map(pngUri);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <path d="M107 189c21-87 110-132 187-90 45 24 62 78 46 130-25 77-87 117-169 89-63-22-81-62-64-129Z" fill="#ffd3e7" opacity=".84"/>
      <path d="M212 306c-5-80 41-132 116-132 91 0 138 83 102 164-30 70-112 100-174 54-26-19-42-49-44-86Z" fill="#c9d8ff" opacity=".85"/>
      <path d="M127 102l7 16 16 7-16 7-7 16-7-16-16-7 16-7Z" fill="#f986ae"/>
      <path d="M415 160l7 19 19 7-19 7-7 19-7-19-19-7 19-7Z" fill="#ae90f4"/>
      <path d="M103 350l5 12 12 5-12 5-5 12-5-12-12-5 12-5Z" fill="#ae90f4"/>
      <circle cx="384" cy="402" r="11" fill="#f986ae"/>
      <circle cx="447" cy="249" r="6" fill="#fdbc58"/>
      <image href="${left}" x="54" y="115" width="240" height="240" transform="rotate(-13 174 235)"/>
      <image href="${right}" x="220" y="169" width="240" height="240" transform="rotate(12 340 289)"/>
    </svg>`;
    return creditArtwork(new Resvg(svg, renderOptions).render().asPng());
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw new MediaError(500, 'EMOJIMIX_FAILED', 'No se pudo generar la combinación de emojis.');
  }
}

export async function getEmojiMix(values) {
  const first = emojiFrom(values, 'emoji1');
  const second = emojiFrom(values, 'emoji2');
  const key = `${codepoints(first)}:${codepoints(second)}`;
  const entry = cache.get(key);
  if (entry) {
    cache.delete(key);
    if (entry.expires > Date.now()) {
      cache.set(key, entry);
      return { data: entry.data, mime: 'image/png', hit: true };
    }
  }
  const shared = pending.get(key);
  if (shared) return { data: await shared, mime: 'image/png', hit: true };
  if (pending.size >= maxJobs) {
    throw new MediaError(503, 'EMOJIMIX_BUSY', 'El generador está ocupado. Inténtalo nuevamente.');
  }

  const job = render(first, second);
  pending.set(key, job);
  try {
    const data = await job;
    if (cache.size >= maxCacheEntries) cache.delete(cache.keys().next().value);
    cache.set(key, { data, expires: Date.now() + cacheTtl });
    return { data, mime: 'image/png', hit: false };
  } finally {
    pending.delete(key);
  }
}
