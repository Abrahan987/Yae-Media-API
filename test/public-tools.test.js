import assert from 'node:assert/strict';
import test from 'node:test';
import { getCountry, getNpmPackage } from '../public-tools.js';

test('Country busca códigos ISO y nombres españoles, ingleses o locales sin conectarse a Internet', () => {
  for (const query of ['España', 'espana', 'ES', 'ESP', '724', 'Spain']) {
    const country = getCountry(query);
    assert.equal(country.iso2, 'ES');
    assert.equal(country.nombre, 'España');
    assert.deepEqual(country.capital, ['Madrid']);
    assert.deepEqual(country.monedas.map(currency => currency.codigo), ['EUR']);
    assert.equal(country.fuente.license, 'ODbL-1.0');
  }
  assert.equal(getCountry('Deutschland').nombre, 'Alemania');
  assert.throws(() => getCountry(''), { status: 400, code: 'INVALID_COUNTRY' });
  assert.throws(() => getCountry('País Imaginario'), { status: 404, code: 'COUNTRY_NOT_FOUND' });
});

test('npm usa únicamente el registro oficial y devuelve metadatos acotados', async () => {
  const name = '@babel/core';
  const result = await getNpmPackage(name, undefined, async (url, options) => {
    assert.equal(url, 'https://registry.npmjs.org/%40babel%2Fcore/latest');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Accept, 'application/json');
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json({
      name, version: '1.2.3', description: 'Paquete\npublicado', license: 'MIT', keywords: ['babel'],
      dependencies: { lodash: 'latest' }, scripts: { install: 'not returned' },
      repository: 'https://example.com', dist: { tarball: 'https://example.com' }
    });
  });
  assert.deepEqual(result, {
    name, version: '1.2.3', description: 'Paquete publicado', license: 'MIT',
    keywords: ['babel'], dependencyCount: 1, url: 'https://www.npmjs.com/package/%40babel/core'
  });
  const noRequest = () => assert.fail('no se esperaba una consulta');
  for (const invalid of ['https://example.com', '../express', 'express@latest', '@babel/core/extra']) {
    await assert.rejects(getNpmPackage(invalid, undefined, noRequest), { status: 400, code: 'INVALID_NPM_PACKAGE' });
  }
  const controller = new AbortController();
  const aborted = new Error('cliente desconectado');
  controller.abort(aborted);
  await assert.rejects(getNpmPackage('express', controller.signal, noRequest), error => error === aborted);
});

test('npm distingue paquetes ausentes, límites del registro y respuestas demasiado grandes', async () => {
  const requestReturning = response => async () => response;
  await assert.rejects(getNpmPackage('express', undefined, requestReturning(new Response(null, { status: 404 }))),
    { status: 404, code: 'NPM_PACKAGE_NOT_FOUND' });
  const limited = new Response(null, { status: 429, headers: { 'Retry-After': '11' } });
  await assert.rejects(getNpmPackage('express', undefined, requestReturning(limited)),
    { status: 429, code: 'NPM_RATE_LIMIT', retryAfter: 11 });
  const large = new Response(new Uint8Array(512 * 1024 + 1));
  await assert.rejects(getNpmPackage('express', undefined, requestReturning(large)),
    { status: 502, code: 'NPM_REGISTRY_ERROR' });
  const unexpected = Response.json({ name: 'other', version: '1.2.3' });
  await assert.rejects(getNpmPackage('express', undefined, requestReturning(unexpected)),
    { status: 502, code: 'NPM_REGISTRY_ERROR' });
});
