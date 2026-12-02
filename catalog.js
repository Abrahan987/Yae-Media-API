import { readdirSync } from 'node:fs';
import { MediaError, publicMediaUrl, videoId, tracksDirectory } from './media.js';

function words(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';
}

export function catalogResolver(filenames) {
  const tracks = filenames.filter(name => /\.(mp3|wav)$/i.test(name)).map(name => {
    const title = words(name.replace(/\.[^.]+$/, ''));
    return { name, title, tokens: new Set(title.split(' ')) };
  });

  return function resolvePlay(value) {
    const query = value?.trim().replace(/\s+/gu, ' ');
    if (!query || query.length > 200 || /[\u0000-\u001f\u007f]/u.test(query)) {
      throw new MediaError(400, 'invalid_query', 'Escribí el nombre de la canción en q (hasta 200 caracteres).');
    }
    if (/^https?:\/\//i.test(query)) {
      const id = videoId(query) ?? publicMediaUrl(query);
      if (id) return id;
      throw new MediaError(400, 'invalid_url', 'Enlace de audio o video incompatible.');
    }
    const title = words(query);
    if (!title) throw new MediaError(400, 'invalid_query', 'Escribí un título o artista.');
    const tokens = title.split(' ');
    const exact = tracks.filter(track => track.title === title);
    const matches = exact.length ? exact : tracks.filter(track => tokens.every(word => track.tokens.has(word)));
    if (matches.length > 1) throw new MediaError(409, 'ambiguous_query', 'Hay varias pistas con ese nombre. Agregá el artista o más palabras del título.');
    if (matches.length === 1) return 'catalog:' + matches[0].name;
    return 'search:' + query.normalize('NFC').toLowerCase();
  };
}

export function loadCatalog() {
  const files = readdirSync(tracksDirectory, { withFileTypes: true });
  return catalogResolver(files.filter(file => file.isFile()).map(file => file.name));
}
