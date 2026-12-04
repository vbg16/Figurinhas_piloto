import { downloadMediaMessage, jidNormalizedUser, normalizeMessageContent, type WAMessage } from '@whiskeysockets/baileys';

const MAX_BYTES = 16 * 1024 * 1024;

/** Explicit owner command; media may have been sent by anyone. */
export function ownQuotedMedia(message: WAMessage, ownerJids: string[]): WAMessage | undefined {
  const owners = new Set(ownerJids.filter(Boolean).map(jidNormalizedUser));
  if (!message.key.fromMe) return;
  const context = normalizeMessageContent(message.message)?.extendedTextMessage?.contextInfo;
  if (!context?.stanzaId || !message.key.remoteJid) return;
  const author = context.participant ?? message.key.remoteJid;
  const raw = context.quotedMessage;
  const media = normalizeMessageContent(raw);
  const item = media?.imageMessage ?? media?.videoMessage;
  const wrapped = !!(raw?.viewOnceMessage || raw?.viewOnceMessageV2 || raw?.viewOnceMessageV2Extension);
  if (!item || !(wrapped || item.viewOnce) || !item.fileLength) return;
  const size = Number(item.fileLength);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) return;
  return { key: { remoteJid: message.key.remoteJid, id: context.stanzaId, participant: context.participant ?? undefined, fromMe: owners.has(jidNormalizedUser(author)) }, message: media };
}

export async function collectMedia(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('Arquivo maior que 16 MB.');
    chunks.push(Buffer.from(chunk));
  }
  if (!size) throw new Error('Arquivo vazio.');
  return Buffer.concat(chunks, size);
}

export async function downloadOwnMedia(source: WAMessage, context: NonNullable<Parameters<typeof downloadMediaMessage>[3]>): Promise<Buffer> {
  const stream = await downloadMediaMessage(source, 'stream',
    { options: { signal: AbortSignal.timeout(30_000) } }, context);
  try { return await collectMedia(stream); }
  finally { stream.destroy(); }
}
