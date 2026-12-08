const categories = new Map([
  ['tts', 'TTS'],
  ['coreanas', 'Coreanas'],
  ['girls', 'Girls']
]);

const aliases = new Map([
  ['tetas', 'tts'], ['boobs', 'tts'],
  ['corean', 'coreanas'], ['korean', 'coreanas'],
  ['chicas', 'girls']
]);

export function loadNsfwCatalog(raw = process.env.NSFW_CATALOG_JSON) {
  let configured = {};
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError();
      configured = value;
    } catch {
      console.warn('NSFW_CATALOG_JSON no contiene un objeto JSON válido.');
    }
  }

  return new Map([...categories].map(([id, nombre]) => {
    const images = new Map();
    const entries = configured[id];
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        const input = typeof entry === 'string' ? entry : entry?.imagen;
        const url = typeof input === 'string' && input.length <= 2048 ? URL.parse(input) : null;
        if (url?.protocol !== 'https:' || url.username || url.password) continue;
        const credito = typeof entry?.credito === 'string' ? entry.credito.trim().slice(0, 300) : '';
        images.set(url.href, { imagen: url.href, ...(credito && { credito }) });
      }
    }
    return [id, { id, nombre, imagenes: [...images.values()] }];
  }));
}

export function nsfwCategoryId(value) {
  const name = value.trim().toLowerCase();
  return aliases.get(name) ?? name;
}
