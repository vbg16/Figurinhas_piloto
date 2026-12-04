import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnimatedSticker, createStaticSticker } from '../src/convert.js';
import { inspectWebp, readStickerMetadata } from '../src/webp.js';
import { syntheticImage, syntheticVideo } from './helpers.js';

const META = { packName: 'Criada por Dexter', publisher: '' };

function checkMetadata(webp: Buffer) {
  const vp8x = webp.indexOf('VP8X', 12, 'ascii');
  assert.equal(vp8x, 12, 'VP8X precisa ser o primeiro bloco');
  assert.ok(webp[20]! & 0x08, 'flag EXIF ligada no VP8X');
  const info = inspectWebp(webp); // RIFF e blocos consistentes
  assert.equal(info.width, 512);
  assert.equal(info.height, 512);
  const meta = readStickerMetadata(webp);
  assert.equal(meta?.['sticker-pack-name'], 'Criada por Dexter');
  assert.equal(meta?.['sticker-pack-publisher'], '');
  assert.equal(typeof meta?.['sticker-pack-id'], 'string');
  const exif = webp.indexOf('EXIF', 12, 'ascii');
  const tiff = webp.subarray(exif + 8, exif + 8 + webp.readUInt32LE(exif + 4));
  assert.equal(tiff.readUInt32LE(18), 26, 'o JSON deve ficar depois do IFD completo');
  assert.equal(tiff.readUInt32LE(22), 0, 'o ponteiro para o próximo IFD deve ser nulo');
}

function webpWithChunk(type: string, payload: Buffer): Buffer {
  const chunk = Buffer.alloc(8 + payload.length + (payload.length % 2));
  chunk.write(type, 0, 'ascii');
  chunk.writeUInt32LE(payload.length, 4);
  payload.copy(chunk, 8);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test('figurinha animada leva o nome do pacote no EXIF', async () => {
  const result = await createAnimatedSticker(await syntheticVideo(2, false), { meta: META });
  checkMetadata(result.sticker);
  assert.equal(inspectWebp(result.sticker).animated, true);
});

test('figurinha estática leva o nome do pacote no EXIF', async () => {
  const result = await createStaticSticker(await syntheticImage(), 'cortar', META);
  checkMetadata(result.sticker);
});

test('sem metadados o arquivo não ganha EXIF', async () => {
  const result = await createStaticSticker(await syntheticImage());
  assert.equal(readStickerMetadata(result.sticker), undefined);
});

test('rejeita WEBP sem bloco de imagem em vez de aceitar dimensões zeradas', () => {
  assert.throws(() => inspectWebp(webpWithChunk('JUNK', Buffer.alloc(4))), /imagem/i);
});

test('rejeita cabeçalho VP8X truncado', () => {
  assert.throws(() => inspectWebp(webpWithChunk('VP8X', Buffer.alloc(9))), /VP8X/i);
});
