import assert from 'node:assert/strict';
import test from 'node:test';
import { getEmojiMix } from '../emoji-mix.js';

const pair = (emoji1, emoji2) => new URLSearchParams({ emoji1, emoji2 });

test('EmojiMix genera un PNG acreditado y reutiliza la combinación en caché', async () => {
  const values = pair('😺', '❤️');
  const first = await getEmojiMix(values);
  assert.equal(first.mime, 'image/png');
  assert.equal(first.hit, false);
  assert.equal(first.data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(first.data.readUInt32BE(16), 512);
  assert.equal(first.data.readUInt32BE(20), 512);
  assert.ok(first.data.includes('OpenMoji contributors'));
  assert.ok(first.data.includes('CC BY-SA 4.0'));

  const second = await getEmojiMix(values);
  assert.equal(second.hit, true);
  assert.deepEqual(second.data, first.data);
});

test('EmojiMix acepta secuencias emoji completas y rechaza parámetros inválidos', async () => {
  const { data } = await getEmojiMix(pair('👩‍💻', '👍🏽'));
  assert.ok(data.length > 1_000);

  const duplicate = pair('😺', '🎉');
  duplicate.append('emoji1', '😸');
  for (const values of [pair('abc', '🎉'), pair('', '🎉'), pair('😺🎉', '❤️'), duplicate]) {
    await assert.rejects(getEmojiMix(values), { status: 400, code: 'INVALID_EMOJI' });
  }
  await assert.rejects(getEmojiMix(pair('🏳‍⚽', '😺')), { status: 422, code: 'EMOJI_NOT_SUPPORTED' });
});
