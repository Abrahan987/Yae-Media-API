import assert from 'node:assert/strict';
import { once } from 'node:events';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { createReactionCatalog } from '../reactions.js';
import { makeServer } from '../server.js';
import { createStatus } from '../status.js';

async function request(server, path) {
  const chunks = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); }
  });
  const req = new IncomingMessage(socket);
  req.url = path;
  req.method = 'GET';
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.headers = {};
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(socket);
  const finished = once(res, 'finish');
  server.emit('request', req, res);
  await finished;
  const wire = Buffer.concat(chunks);
  const body = JSON.parse(wire.subarray(wire.indexOf('\r\n\r\n') + 4));
  return { status: res.statusCode, headers: res.getHeaders(), body };
}

test('publica el estado local y devuelve una reacción válida por categoría o alias', async () => {
  const videos = ['https://example.com/a.mp4', 'https://example.com/b.mp4'];
  const reactions = createReactionCatalog({
    enojo: { nombre: 'Enojo', inter: 'angry', videos: [...videos, videos[0]] },
    alegria: { nombre: 'Alegría', inter: 'happy', videos: [] }
  });
  const server = makeServer({ close() {} }, () => null, reactions);

  const statusResponse = await request(server, '/status');
  assert.equal(statusResponse.status, 200);
  assert.equal(statusResponse.headers['cache-control'], 'no-store');
  const status = statusResponse.body;
  assert.equal(status.estado, 'operativo');
  assert.ok(Number.isSafeInteger(status.uptimeSegundos) && status.uptimeSegundos >= 0);
  assert.equal(new Date(status.verificadoEn).toISOString(), status.verificadoEn);
  assert.deepEqual(status.catalogo, { categorias: 2, videos: 2 });
  assert.equal(status.servicios.descargas.estado, 'sin_verificar');
  assert.equal(status.servicios.reacciones.estado, 'operativo');
  assert.deepEqual((await request(server, '/health')).body, { ok: true });
  assert.deepEqual((await request(server, '/reacciones/angry')).body, { categoria: 'enojo', nombre: 'Enojo', videos });

  for (const id of ['enojo', 'angry']) {
    const selection = await request(server, `/reacciones/${id}/aleatoria`);
    assert.equal(selection.status, 200);
    assert.equal(selection.headers['cache-control'], 'no-store');
    const reaction = selection.body;
    assert.equal(reaction.categoria, 'enojo');
    assert.equal(reaction.nombre, 'Enojo');
    assert.ok(videos.includes(reaction.video));
  }
  for (const [id, code] of [['happy', 'empty_category'], ['desconocida', 'category_not_found']]) {
    const response = await request(server, `/reacciones/${id}/aleatoria`);
    assert.equal(response.status, 404);
    assert.equal(response.body.error, code);
  }
});

test('un catálogo sin clips se distingue de un fallo del servidor', () => {
  const status = createStatus(createReactionCatalog({}))();
  assert.deepEqual(status.catalogo, { categorias: 0, videos: 0 });
  assert.equal(status.servicios.reacciones.estado, 'sin_contenido');
  assert.equal(status.servicios.api.estado, 'operativo');
});
