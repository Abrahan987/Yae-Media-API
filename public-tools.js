import countries from 'world-countries';
import { MediaError } from './media.js';

const countrySource = Object.freeze({
  name: 'World Countries by Mohammed Le Doze',
  url: 'https://github.com/mledoze/countries',
  license: 'ODbL-1.0',
  licenseUrl: 'https://opendatacommons.org/licenses/odbl/1.0/'
});
const countryCodes = new Map();
const countryNames = new Map();
const countryAliases = new Map();
const npmRegistry = 'https://registry.npmjs.org/';
const npmPackageName = /^(?:@[a-z\d][a-z\d._~-]*\/)?[a-z\d][a-z\d._~-]*$/i;
const maximumRegistryBytes = 512 * 1024;
const registryTimeout = 7_000;

function normalizeCountryName(name) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/gu, ' ');
}

function indexName(index, name, country) {
  if (!name) return;
  const key = normalizeCountryName(name);
  if (!key) return;
  const current = index.get(key);
  if (current === undefined) index.set(key, country);
  else if (current !== country) index.set(key, null);
}

for (const country of countries) {
  for (const code of [country.cca2, country.cca3, country.ccn3]) {
    if (code) countryCodes.set(code.toLowerCase(), country);
  }
  const spanish = country.translations?.spa;
  for (const name of [country.name.common, country.name.official, spanish?.common, spanish?.official]) {
    indexName(countryNames, name, country);
  }
  for (const name of Object.values(country.name.native ?? {})) {
    indexName(countryAliases, name.common, country);
    indexName(countryAliases, name.official, country);
  }
  for (const alias of country.altSpellings ?? []) indexName(countryAliases, alias, country);
}

export function getCountry(query) {
  if (typeof query !== 'string' || query.length > 120 || !query.trim() || /\p{Cc}/u.test(query)) {
    throw new MediaError(400, 'INVALID_COUNTRY', 'Envía un nombre de país o un código ISO de hasta 120 caracteres.');
  }
  const key = normalizeCountryName(query);
  const country = countryCodes.get(key) ?? (countryNames.has(key) ? countryNames.get(key) : countryAliases.get(key));
  if (!country) throw new MediaError(404, 'COUNTRY_NOT_FOUND', 'No se encontró un país que coincida con ese nombre o código.');

  const spanish = country.translations?.spa;
  return {
    nombre: spanish?.common ?? country.name.common,
    nombreOficial: spanish?.official ?? country.name.official,
    iso2: country.cca2,
    iso3: country.cca3,
    capital: [...(country.capital ?? [])],
    region: country.region,
    subregion: country.subregion,
    monedas: Object.entries(country.currencies ?? {}).map(([codigo, moneda]) => ({
      codigo, nombre: moneda.name, simbolo: moneda.symbol ?? null
    })),
    idiomas: { ...country.languages },
    bandera: country.flag,
    areaKm2: country.area ?? null,
    fuente: countrySource
  };
}

function registryError() {
  return new MediaError(502, 'NPM_REGISTRY_ERROR', 'El registro público de npm devolvió una respuesta no válida.');
}

function textField(value, length) {
  return typeof value === 'string' ? value.replace(/\p{Cc}/gu, ' ').trim().slice(0, length) : '';
}

async function readRegistryJson(response) {
  if (!response.body || Number(response.headers.get('content-length')) > maximumRegistryBytes) {
    await response.body?.cancel().catch(() => {});
    throw registryError();
  }
  let total = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maximumRegistryBytes) throw registryError();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
}

export async function getNpmPackage(query, signal, request = fetch) {
  const name = typeof query === 'string' ? query.trim() : '';
  if (!name || name.length > 214 || !npmPackageName.test(name)) {
    throw new MediaError(400, 'INVALID_NPM_PACKAGE', 'Escribe un nombre exacto de npm, por ejemplo express o @babel/core.');
  }
  const timeout = AbortSignal.timeout(registryTimeout);
  const registrySignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const packagePath = name.split('/').map(encodeURIComponent).join('/');
  try {
    registrySignal.throwIfAborted();
    const response = await request(`${npmRegistry}${encodeURIComponent(name)}/latest`, {
      signal: registrySignal,
      redirect: 'error',
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 404) throw new MediaError(404, 'NPM_PACKAGE_NOT_FOUND', 'No se encontró ese paquete en npm.');
      if (response.status === 429) {
        const error = new MediaError(429, 'NPM_RATE_LIMIT', 'npm limitó las consultas. Intenta nuevamente más tarde.');
        const delay = Number(response.headers.get('retry-after'));
        error.retryAfter = Number.isSafeInteger(delay) && delay > 0 ? Math.min(delay, 3600) : 60;
        throw error;
      }
      throw registryError();
    }

    const metadata = await readRegistryJson(response);
    registrySignal.throwIfAborted();
    const version = textField(metadata?.version, 100);
    if (metadata?.name !== name || !version) throw registryError();
    return {
      name,
      version,
      description: textField(metadata.description, 600),
      license: textField(metadata.license?.type ?? metadata.license, 100),
      keywords: Array.isArray(metadata.keywords) ? metadata.keywords.slice(0, 20).map(value => textField(value, 48)).filter(Boolean) : [],
      url: `https://www.npmjs.com/package/${packagePath}`,
      dependencyCount: Object.keys(metadata.dependencies ?? {}).length
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new MediaError(504, 'NPM_TIMEOUT', 'El registro público de npm tardó demasiado.');
    if (error instanceof MediaError) throw error;
    throw registryError();
  }
}
