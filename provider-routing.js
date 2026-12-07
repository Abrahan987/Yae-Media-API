import { mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

const day = 24 * 60 * 60_000;
const outputLimit = 40 * 1024 ** 2;
const retryable = new Set([429, 500, 502, 503, 504]);
const providerFormatErrors = new Set(['savetube_format', 'prexzy_format', 'jere_format', 'missing_track']);
const providerSizeErrors = new Set(['savetube_too_large', 'savetube_invalid_media', 'prexzy_too_large', 'jere_too_large', 'provider_too_large']);

function defaultError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function isAccessRefusal(error) {
  return error?.status === 401 || error?.status === 403 ||
    (typeof error?.code === 'string' && error.code.endsWith('_access'));
}

function canFailOver(error) {
  if (error?.retryable === false || isAccessRefusal(error)) return false;
  return retryable.has(error?.status ?? 502) ||
    (error.status === 422 && providerFormatErrors.has(error.code)) ||
    (error.status === 413 && providerSizeErrors.has(error.code));
}

function retrySilence(error) {
  return Number.isSafeInteger(error.retryAfter) && error.retryAfter > 0 ? error.retryAfter : 60;
}

function abortListener(signal) {
  let onAbort;
  const promise = new Promise(resolve => {
    onAbort = () => resolve({ kind: 'abort' });
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  return { promise, remove: () => signal.removeEventListener('abort', onAbort) };
}

function pruneQuota(provider, now) {
  while (provider.starts.length && provider.starts[0] + day <= now) provider.starts.shift();
}

function nextAvailableTime(provider, now) {
  pruneQuota(provider, now);
  const quota = provider.starts.length >= provider.dailyLimit ? provider.starts[0] + day : 0;
  return Math.max(provider.cooldown, quota);
}

function preference(provider, format) {
  const state = provider.stats.get(format);
  return (state?.average ?? provider.expectedMs) + (state?.failures ?? 0) * 5_000;
}

function updateStats(provider, format, error, elapsed, now) {
  let state = provider.stats.get(format);
  if (!state) {
    state = { failures: 0 };
    provider.stats.set(format, state);
  }
  if (!error) {
    state.average = state.average === undefined ? elapsed : state.average * 0.7 + elapsed * 0.3;
    state.failures = Math.max(0, state.failures - 1);
  } else if (error.status === 429) {
    provider.cooldown = Math.max(provider.cooldown, now + retrySilence(error) * 1000);
  } else if (canFailOver(error)) {
    state.failures = Math.min(state.failures + 1, 4);
  }
}

/**
 * Each adapter produces output in its own directory and must honor its AbortSignal.
 * A rolling daily limit is only a per-process guard. Upstream 429 limits remain authoritative.
 */
export function createProviderRouter(adapters, {
  makeError = defaultError,
  validate,
  now = Date.now,
  hedgeAfterMs = 10_000,
  maxAttempts = 3
} = {}) {
  const seen = new Set();
  const providers = adapters.map((adapter, index) => {
    if (!/^[a-z0-9-]+$/.test(adapter.name) || seen.has(adapter.name) || typeof adapter.download !== 'function') {
      throw new TypeError('Invalid or duplicate provider adapter');
    }
    seen.add(adapter.name);
    const dailyLimit = adapter.dailyLimit ?? Infinity;
    if (dailyLimit !== Infinity && (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1)) {
      throw new RangeError('Invalid daily media provider limit');
    }
    return {
      ...adapter, index, dailyLimit, expectedMs: adapter.expectedMs ?? 12_000,
      formats: new Set(adapter.formats ?? ['mp3', 'mp4']), starts: [], cooldown: 0, stats: new Map()
    };
  });
  let activeHedge = false;

  function unavailable(compatible) {
    const clock = now();
    const retryAt = Math.min(...compatible.map(provider => nextAvailableTime(provider, clock)));
    if (Number.isFinite(retryAt) && retryAt > clock) {
      const error = makeError(429, 'providers_limited', 'Los proveedores disponibles alcanzaron su límite de solicitudes.');
      error.retryAfter = Math.ceil((retryAt - clock) / 1000);
      return error;
    }
    return makeError(503, 'providers_unavailable', 'No hay proveedores de descarga disponibles para este formato.');
  }

  return async function downloadWithProviders(id, format, directory, signal, timings = {}) {
    signal.throwIfAborted();
    const compatible = providers.filter(provider => provider.formats.has(format));
    const tried = new Set();
    const attempts = [];
    const active = new Set();
    const failures = [];
    const outerAbort = abortListener(signal);
    let hedgeTimer;
    let hedge;
    let hedgeRefusal;

    function next() {
      if (hedgeRefusal || tried.size >= maxAttempts) return;
      const clock = now();
      return compatible.filter(provider => !tried.has(provider) && nextAvailableTime(provider, clock) <= clock)
        .sort((a, b) => preference(a, format) - preference(b, format) || a.index - b.index)[0];
    }

    function launch(provider, speculative = false) {
      tried.add(provider);
      if (speculative) activeHedge = true;
      const controller = new AbortController();
      const attempt = { controller, signal: AbortSignal.any([signal, controller.signal]), timings: {}, speculative };
      const started = now();
      attempts.push(attempt);
      active.add(attempt);
      attempt.complete = (async () => {
        try {
          attempt.directory = await mkdtemp(join(directory, 'provider-'));
          attempt.signal.throwIfAborted();
          const clock = now();
          if (nextAvailableTime(provider, clock) > clock) throw unavailable([provider]);
          if (provider.dailyLimit !== Infinity) provider.starts.push(clock);
          const output = join(attempt.directory, 'media.' + format);
          await provider.download({ id, format, directory: attempt.directory, output, signal: attempt.signal, timings: attempt.timings });
          attempt.signal.throwIfAborted();
          const file = await stat(output);
          if (!file.isFile() || !file.size || file.size > outputLimit) {
            throw makeError(502, 'provider_invalid_media', 'Un proveedor no entregó un archivo de tamaño válido.');
          }
          await validate?.(output, format, attempt.signal);
          attempt.signal.throwIfAborted();
          updateStats(provider, format, null, Math.max(0, now() - started), now());
          return { kind: 'ready', attempt, provider, output };
        } catch (cause) {
          const error = Number.isInteger(cause?.status) ? cause :
            makeError(502, 'provider_failed', 'Un proveedor no pudo preparar el archivo solicitado.');
          if (!attempt.signal.aborted && error.code !== 'providers_limited') {
            updateStats(provider, format, error, 0, now());
          }
          return { kind: 'failure', attempt, error };
        } finally {
          if (speculative) activeHedge = false;
        }
      })();
    }

    try {
      const preferred = next();
      if (!preferred) throw unavailable(compatible);
      launch(preferred);
      if (hedgeAfterMs > 0 && next()) {
        hedge = new Promise(resolve => { hedgeTimer = setTimeout(() => resolve({ kind: 'hedge' }), hedgeAfterMs); });
      }
      while (active.size) {
        const waiting = [...active].map(attempt => attempt.complete);
        if (hedge) waiting.push(hedge);
        const result = await Promise.race([outerAbort.promise, ...waiting]);
        signal.throwIfAborted();
        if (result.kind === 'hedge') {
          hedge = undefined;
          const backup = !activeHedge && next();
          if (backup) launch(backup, true);
          continue;
        }
        active.delete(result.attempt);
        if (result.kind === 'ready') {
          for (const other of active) other.controller.abort();
          const output = join(directory, 'media.' + format);
          await rename(result.output, output);
          Object.assign(timings, result.attempt.timings, { provider: result.provider.name });
          return output;
        }
        if (!canFailOver(result.error)) {
          if (result.attempt.speculative && active.size && isAccessRefusal(result.error)) {
            hedgeRefusal = result.error;
            continue;
          }
          throw result.error;
        }
        failures.push(result.error);
        if (!active.size) {
          const backup = next();
          if (backup) launch(backup);
        }
      }
      const failure = hedgeRefusal ?? failures.find(error => error?.status !== 429);
      if (failure) throw failure;
      const limited = unavailable(compatible);
      throw limited.status === 429 ? limited : failures.at(-1) ?? limited;
    } finally {
      clearTimeout(hedgeTimer);
      outerAbort.remove();
      for (const attempt of active) attempt.controller.abort();
      await Promise.all(attempts.map(attempt => attempt.complete));
      await Promise.all(attempts.map(async ({ directory }) => {
        if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }));
      signal.throwIfAborted();
    }
  };
}
