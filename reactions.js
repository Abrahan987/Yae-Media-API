import reactionData from './reactions.json' with { type: 'json' };

const categoryId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function createReactionCatalog(data) {
  const byId = new Map();
  const categorias = [];

  for (const [id, category] of Object.entries(data)) {
    if (!categoryId.test(id) || typeof category?.nombre !== 'string' ||
        !category.nombre.trim() || !Array.isArray(category.videos)) {
      throw new Error(`Categoría de reacciones inválida: ${id}`);
    }
    const alias = category.inter;
    if (alias !== undefined && (typeof alias !== 'string' || !categoryId.test(alias))) {
      throw new Error(`Alias de reacción inválido en la categoría ${id}`);
    }

    const urls = new Set();
    for (const value of category.videos) {
      const url = typeof value === 'string' && /^https:\/\//i.test(value) ? URL.parse(value) : null;
      if (!url || url.protocol !== 'https:' || url.username || url.password) {
        throw new Error(`Enlace de reacción inválido en la categoría ${id}`);
      }
      urls.add(url.href);
    }

    const nombre = category.nombre.trim();
    const entry = { categoria: id, nombre, videos: [...urls] };
    for (const key of new Set([id, alias ?? id])) {
      if (byId.has(key)) throw new Error(`Identificador de reacción duplicado: ${key}`);
      byId.set(key, entry);
    }
    categorias.push({ id, nombre, total: urls.size });
  }

  return { categorias, byId };
}

function normalizeAction(value) {
  return value.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s_-]+/g, '-');
}

export function findReactionAction(catalog, value) {
  const action = normalizeAction(value);
  const direct = catalog.byId.get(action);
  if (direct) return direct;
  const named = catalog.categorias.find(({ nombre }) => normalizeAction(nombre) === action);
  return named && catalog.byId.get(named.id);
}

export const reactionCatalog = createReactionCatalog(reactionData);
