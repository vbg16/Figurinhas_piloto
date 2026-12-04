import { randomUUID } from 'node:crypto';

export type StickerMetadata = { packName: string; publisher?: string; emojis?: string[] };

function chunk(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(type, 0, 'ascii');
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload, payload.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/**
 * Grava nome do pacote e autor no bloco EXIF do WebP, no formato que o WhatsApp lê
 * (um JSON dentro de um TIFF mínimo, na tag 0x5741). É o texto mostrado ao tocar na figurinha.
 */
export function addStickerMetadata(webp: Buffer, meta: StickerMetadata): Buffer {
  const info = inspectWebp(webp);
  const json = Buffer.from(JSON.stringify({
    'sticker-pack-id': randomUUID(),
    'sticker-pack-name': meta.packName,
    'sticker-pack-publisher': meta.publisher ?? '',
    emojis: meta.emojis ?? [''],
  }), 'utf8');
  // TIFF little-endian; o IFD termina no byte 26, seguido pelo JSON e pelo ponteiro nulo do próximo IFD.
  const tiff = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x1a, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00,
  ]);
  tiff.writeUInt32LE(json.length, 14);
  const exif = chunk('EXIF', Buffer.concat([tiff, json]));

  const chunks: Buffer[] = [];
  let offset = 12, hasVp8x = false, hasAlpha = false;
  while (offset < webp.length) {
    const type = webp.toString('ascii', offset, offset + 4), size = webp.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (type === 'ALPH' || type === 'VP8L') hasAlpha = true;
    if (type !== 'EXIF') chunks.push(Buffer.from(webp.subarray(offset, end)));
    if (type === 'VP8X') hasVp8x = true;
    offset = end;
  }
  if (!hasVp8x) {
    // WebP simples não tem cabeçalho estendido; cria um para poder anunciar o EXIF.
    const vp8x = Buffer.alloc(10);
    vp8x[0] = hasAlpha ? 0x10 : 0;
    vp8x.writeUIntLE(info.width - 1, 4, 3);
    vp8x.writeUIntLE(info.height - 1, 7, 3);
    chunks.unshift(chunk('VP8X', vp8x));
  }
  chunks[0]![8] = chunks[0]![8]! | 0x08; // VP8X: flag "tem EXIF"
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks, exif]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function readTiffMetadata(payload: Buffer): Record<string, unknown> | undefined {
  if (payload.length < 8) throw new Error('Bloco EXIF WebP truncado.');
  const order = payload.toString('ascii', 0, 2);
  if (order !== 'II' && order !== 'MM') return undefined;
  const littleEndian = order === 'II';
  const read16 = (offset: number) => littleEndian ? payload.readUInt16LE(offset) : payload.readUInt16BE(offset);
  const read32 = (offset: number) => littleEndian ? payload.readUInt32LE(offset) : payload.readUInt32BE(offset);
  if (read16(2) !== 42) return undefined;

  const ifd = read32(4);
  if (ifd + 2 > payload.length) throw new Error('Diretório TIFF fora do bloco EXIF.');
  const entries = read16(ifd);
  const entriesStart = ifd + 2;
  const nextIfdOffset = entriesStart + entries * 12;
  if (nextIfdOffset + 4 > payload.length) throw new Error('Diretório TIFF truncado.');

  for (let index = 0; index < entries; index++) {
    const entry = entriesStart + index * 12;
    if (read16(entry) !== 0x5741) continue;
    const type = read16(entry + 2), count = read32(entry + 4);
    if (type !== 7 || !count) return undefined;
    const dataOffset = count <= 4 ? entry + 8 : read32(entry + 8);
    if (dataOffset + count > payload.length) throw new Error('Metadados de figurinha fora do bloco EXIF.');
    let value: unknown;
    try { value = JSON.parse(payload.subarray(dataOffset, dataOffset + count).toString('utf8')); }
    catch { throw new Error('JSON de metadados de figurinha inválido.'); }
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined;
  }
  return undefined;
}

/** Lê de volta o JSON do EXIF (para testes e conferência). */
export function readStickerMetadata(webp: Buffer): Record<string, unknown> | undefined {
  inspectWebp(webp);
  let offset = 12;
  while (offset < webp.length) {
    const type = webp.toString('ascii', offset, offset + 4);
    const size = webp.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (type === 'EXIF') return readTiffMetadata(webp.subarray(body, body + size));
    offset = body + size + (size % 2);
  }
  return undefined;
}

export type WebpInfo = { width: number; height: number; animated: boolean; frames: number; durationMs: number };

/** Lê os blocos RIFF de um WebP sem decodificar imagens. Lança erro se o arquivo estiver malformado. */
export function inspectWebp(data: Buffer): WebpInfo {
  if (data.length < 20 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP')
    throw new Error('Não é um arquivo WebP.');
  if (data.readUInt32LE(4) + 8 !== data.length) throw new Error('Tamanho RIFF inconsistente.');

  let offset = 12, width = 0, height = 0, animated = false, frames = 0, durationMs = 0;
  let hasImage = false, hasVp8x = false;
  while (offset < data.length) {
    if (offset + 8 > data.length) throw new Error('Cabeçalho de bloco WebP truncado.');
    const type = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const body = offset + 8;
    const end = body + size;
    const paddedEnd = end + (size % 2);
    if (paddedEnd > data.length) throw new Error('Bloco WebP truncado.');

    if (type === 'VP8X') {
      if (offset !== 12 || hasVp8x || size !== 10) throw new Error('Cabeçalho VP8X inválido.');
      hasVp8x = true;
      animated = (data[body]! & 0x02) !== 0;
      width = data.readUIntLE(body + 4, 3) + 1;
      height = data.readUIntLE(body + 7, 3) + 1;
    } else if (type === 'ANMF') {
      if (!hasVp8x || size < 24) throw new Error('Quadro ANMF inválido.');
      frames++;
      durationMs += data.readUIntLE(body + 12, 3);
      hasImage = true;
    } else if (type === 'VP8L') {
      if (size < 5 || data[body] !== 0x2f) throw new Error('Payload VP8L inválido.');
      if (!width) {
        const bits = data.readUInt32LE(body + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >> 14) & 0x3fff) + 1;
      }
      frames = 1;
      hasImage = true;
    } else if (type === 'VP8 ') {
      if (size < 10 || data[body + 3] !== 0x9d || data[body + 4] !== 0x01 || data[body + 5] !== 0x2a)
        throw new Error('Payload VP8 inválido.');
      if (!width) {
        width = data.readUInt16LE(body + 6) & 0x3fff;
        height = data.readUInt16LE(body + 8) & 0x3fff;
      }
      frames = 1;
      hasImage = true;
    }
    offset = paddedEnd;
  }

  if (offset !== data.length) throw new Error('Final do WebP inconsistente.');
  if (!hasImage || width < 1 || height < 1) throw new Error('WebP sem imagem ou dimensões válidas.');
  if (animated && frames < 1) throw new Error('WebP animado sem quadros.');
  if (!animated && frames > 1) throw new Error('Quadros animados sem flag de animação.');
  return { width, height, animated, frames, durationMs };
}
