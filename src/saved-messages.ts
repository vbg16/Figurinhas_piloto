import {
  generateMessageIDV2,
  jidNormalizedUser,
  type BaileysEventMap,
  normalizeMessageContent,
  type proto,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';

export type SavedMediaType = 'image' | 'video' | 'audio' | 'sticker' | 'document';
export type SavedMedia = {
  type: SavedMediaType;
  message: WAMessage;
  caption?: string | null;
  mimetype?: string | null;
  fileName?: string | null;
  ptt?: boolean | null;
};

type ViewOnceEntry = { message: WAMessage; buffer: Buffer; savedAt: number };
type Reply = (message: WAMessage, text: string) => Promise<void>;
type React = (message: WAMessage, emoji: string) => Promise<void>;
export type SavedMessageRuntime = {
  socket: WASocket;
  cache: ViewOnceCache;
  download: (message: WAMessage) => Promise<Buffer>;
  reply: Reply;
  react: React;
  logError?: (label: string, error: unknown) => void;
};

const MEDIA_FIELDS: ReadonlyArray<[keyof proto.IMessage, SavedMediaType]> = [
  ['imageMessage', 'image'],
  ['videoMessage', 'video'],
  ['audioMessage', 'audio'],
  ['stickerMessage', 'sticker'],
  ['documentMessage', 'document'],
];
const generatedMessageIds = new Set<string>();

function normalized(content: proto.IMessage | null | undefined): proto.IMessage | undefined {
  return normalizeMessageContent(content ?? undefined) ?? undefined;
}

function contextInfo(content: proto.IMessage | null | undefined): proto.IContextInfo | undefined {
  const message = normalized(content);
  if (!message) return undefined;
  for (const value of Object.values(message)) {
    if (value && typeof value === 'object' && 'contextInfo' in value) {
      const context = (value as { contextInfo?: proto.IContextInfo }).contextInfo;
      if (context?.quotedMessage) return context;
    }
  }
  return undefined;
}

/** Constrói a mensagem citada a partir do contexto enviado pelo WhatsApp. */
export function findQuotedMessage(message: WAMessage): WAMessage | undefined {
  const context = contextInfo(message.message);
  if (!context?.quotedMessage || !context.stanzaId || !message.key.remoteJid) return undefined;
  return {
    key: {
      remoteJid: message.key.remoteJid,
      id: context.stanzaId,
      participant: context.participant ?? undefined,
      fromMe: false,
    },
    message: context.quotedMessage,
  } as WAMessage;
}

/** Extrai o texto de uma mensagem, incluindo legendas de mídia comuns. */
export function savedMessageText(message: WAMessage): string {
  const content = normalized(message.message);
  return (content?.conversation
    ?? content?.extendedTextMessage?.text
    ?? content?.imageMessage?.caption
    ?? content?.videoMessage?.caption
    ?? content?.documentMessage?.caption
    ?? '').trim();
}

/** Identifica mídias que podem ser copiadas sem passar pelo conversor de figurinhas. */
export function findSavedMedia(message: WAMessage): SavedMedia | undefined {
  const content = normalized(message.message);
  if (!content) return undefined;
  for (const [field, type] of MEDIA_FIELDS) {
    const node = content[field] as ({
      caption?: string | null;
      mimetype?: string | null;
      fileName?: string | null;
      ptt?: boolean | null;
    } | null | undefined);
    if (node) return { type, message, caption: node.caption, mimetype: node.mimetype, fileName: node.fileName, ptt: node.ptt };
  }
  return undefined;
}

/** Reconhece os wrappers view-once do WhatsApp e a flag presente no nó de mídia. */
export function isViewOnceMessage(message: WAMessage | proto.IMessage | null | undefined): boolean {
  if (!message) return false;
  const content = 'message' in message ? message.message : message;
  const containsFlag = (value: unknown, depth = 0): boolean => {
    if (!value || typeof value !== 'object' || depth > 8) return false;
    const record = value as Record<string, unknown>;
    if (record.viewOnceMessage || record.viewOnceMessageV2 || record.viewOnceMessageV2Extension || record.viewOnce === true) return true;
    return Object.values(record).some(child => containsFlag(child, depth + 1));
  };
  return containsFlag(content);
}

/** Cache em memória com expiração e teto de bytes; não persiste conteúdo view-once em disco. */
export class ViewOnceCache {
  private readonly entries = new Map<string, ViewOnceEntry>();
  private readonly pending = new Map<string, Promise<boolean>>();
  private bytes = 0;

  constructor(
    private readonly maxBytes = 32 * 1024 * 1024,
    private readonly maxAgeMs = 24 * 60 * 60 * 1000,
    private readonly maxEntries = 40,
  ) {}

  set(message: WAMessage, buffer: Buffer): boolean {
    const id = message.key.id;
    const chat = message.key.remoteJid;
    if (!id || !chat || !buffer.length || buffer.length > this.maxBytes) return false;
    this.removeExpired();
    const key = this.key(chat, id);
    this.remove(key);
    while (this.entries.size >= this.maxEntries || this.bytes + buffer.length > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (!oldest) return false;
      this.remove(oldest);
    }
    this.entries.set(key, { message, buffer, savedAt: Date.now() });
    this.bytes += buffer.length;
    return true;
  }

  get(chat: string, id: string): ViewOnceEntry | undefined {
    this.removeExpired();
    return this.entries.get(this.key(chat, id));
  }

  async waitFor(chat: string, id: string): Promise<ViewOnceEntry | undefined> {
    const key = this.key(chat, id);
    await this.pending.get(key)?.catch(() => false);
    return this.get(chat, id);
  }

  download(message: WAMessage, download: SavedMessageRuntime['download']): Promise<boolean> {
    const { remoteJid: chat, id } = message.key;
    if (!chat || !id || this.maxEntries <= 0) return Promise.resolve(false);
    const key = this.key(chat, id);
    const current = this.pending.get(key);
    if (current) return current;
    if (this.pending.size >= this.maxEntries) return Promise.resolve(false);
    const work = Promise.resolve().then(() => download(message))
      .then(buffer => this.set(message, buffer))
      .finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  private key(chat: string, id: string): string { return `${jidNormalizedUser(chat)}|${id}`; }

  private removeExpired(): void {
    const cutoff = Date.now() - this.maxAgeMs;
    for (const [key, entry] of this.entries) if (entry.savedAt < cutoff) this.remove(key);
  }

  private remove(key: string): void {
    const old = this.entries.get(key);
    if (old) {
      this.bytes -= old.buffer.length;
      this.entries.delete(key);
    }
  }
}

/** Marca IDs que não devem ser tratados como comandos se o Baileys emitir o eco do envio. */
export function consumeGeneratedSavedMessage(id: string): boolean {
  if (!generatedMessageIds.has(id)) return false;
  generatedMessageIds.delete(id);
  return true;
}

function rememberGenerated(id: string | null | undefined): void {
  if (!id) return;
  generatedMessageIds.add(id);
  if (generatedMessageIds.size > 2000) generatedMessageIds.delete(generatedMessageIds.values().next().value!);
}

function ownJid(socket: WASocket): string | undefined {
  return jidNormalizedUser(socket.user?.id) || undefined;
}

async function sendSavedMedia(socket: WASocket, destination: string, media: SavedMedia, buffer: Buffer): Promise<void> {
  const caption = media.caption ? { caption: media.caption } : {};
  let sent: WAMessage | undefined;
  if (media.type === 'image') sent = await socket.sendMessage(destination, { image: buffer, ...caption });
  else if (media.type === 'video') sent = await socket.sendMessage(destination, { video: buffer, ...caption });
  else if (media.type === 'sticker') sent = await socket.sendMessage(destination, { sticker: buffer });
  else if (media.type === 'document') sent = await socket.sendMessage(destination, {
    document: buffer, mimetype: media.mimetype || 'application/octet-stream', fileName: media.fileName || 'arquivo', ...caption,
  });
  else sent = await socket.sendMessage(destination, {
    audio: buffer, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: !!media.ptt,
  });
  rememberGenerated(sent?.key.id);
}

function sourceLabel(quoted: WAMessage): string {
  const jid = quoted.key.participant || quoted.key.remoteJid || '';
  const number = jid.split('@')[0]?.split(':')[0] || 'desconhecido';
  const location = quoted.key.remoteJid?.endsWith('@g.us') ? 'grupo' : 'conversa';
  return `Mensagem salva de ${number} (${location})`;
}

/** Guarda em memória a mídia view-once ao chegar para permitir um pedido .vv posterior. */
export async function cacheIncomingViewOnce(message: WAMessage, cache: ViewOnceCache, download: (message: WAMessage) => Promise<Buffer>): Promise<boolean> {
  if (message.key.fromMe || !isViewOnceMessage(message) || !findSavedMedia(message)) return false;
  return cache.download(message, download);
}

/** Executa .save ou .vv; as dependências são fornecidas pelo loop principal do bot. */
export async function handleSavedMessage(
  command: 'save' | 'vv',
  text: string,
  message: WAMessage,
  runtime: SavedMessageRuntime,
): Promise<void> {
  const { socket, cache, download, reply, react } = runtime;
  const quoted = findQuotedMessage(message);
  if (!quoted) {
    await reply(message, command === 'vv'
      ? 'Responda a uma mídia de visualização única com *.vv*.'
      : 'Responda à mensagem que quer copiar e envie *.save*.');
    return;
  }

  const chat = message.key.remoteJid;
  const quotedId = quoted.key.id;
  if (!chat || !quotedId) { await reply(message, 'Não consegui localizar a mensagem respondida.'); return; }
  const cached = await cache.waitFor(chat, quotedId);
  const original = cached?.message ?? quoted;
  const media = findSavedMedia(original);

  if (command === 'vv') {
    if (!cached && !isViewOnceMessage(quoted)) {
      await reply(message, 'A mensagem citada não parece ser de visualização única, ou já não está disponível.');
      return;
    }
    if (!media) {
      await reply(message, 'Não encontrei uma foto, vídeo ou áudio recuperável nessa mensagem.');
      return;
    }
    if (!cached) {
      const content = normalized(quoted.message);
      const node = content?.imageMessage ?? content?.videoMessage ?? content?.audioMessage
        ?? content?.stickerMessage ?? content?.documentMessage;
      if (!node?.url && !node?.directPath) {
        await reply(message, 'A citação veio sem endereço de download e o original não está no cache. Peça o reenvio da mídia.');
        return;
      }
    }
    try {
      const buffer = cached?.buffer ?? await download(quoted);
      const toMe = text.trim().split(/\s+/).slice(1).some(arg => arg.toLowerCase() === 'me');
      const destination = toMe ? ownJid(socket) : chat;
      if (!destination) throw new Error('não foi possível identificar o privado do bot');
      await sendSavedMedia(socket, destination, media, buffer);
    } catch (error) {
      runtime.logError?.('Falha ao recuperar mídia com .vv:', error);
      await reply(message, 'Não consegui recuperar essa mídia. O bot precisa estar conectado quando ela chega, e o arquivo pode expirar.');
    }
    return;
  }

  const destination = ownJid(socket);
  if (!destination) { await reply(message, 'Não consegui identificar o privado do bot.'); return; }
  try {
    if (media) {
      const buffer = cached?.buffer ?? await download(original);
      const label = await socket.sendMessage(destination, { text: sourceLabel(quoted) });
      rememberGenerated(label?.key.id);
      await sendSavedMedia(socket, destination, media, buffer);
    } else {
      const body = savedMessageText(original);
      if (body) {
        const sent = await socket.sendMessage(destination, { text: `${sourceLabel(quoted)}:\n\n${body}` });
        rememberGenerated(sent?.key.id);
      } else if (original.message) {
        const id = generateMessageIDV2(socket.user?.id);
        rememberGenerated(id);
        await socket.relayMessage(destination, original.message, { messageId: id });
      } else {
        throw new Error('a mensagem citada não contém texto ou mídia copiável');
      }
    }
    await react(message, '💾');
  } catch (error) {
    runtime.logError?.('Falha ao copiar mensagem com .save:', error);
    await reply(message, 'Não consegui copiar essa mensagem. Verifique se ela ainda está disponível e tente novamente.');
  }
}


type MessageReaction = BaileysEventMap['messages.reaction'][number];

export class ReactionMediaCache {
  private readonly messages = new Map<string, { message: WAMessage; expiresAt: number }>();
  private readonly handled = new Set<string>();

  constructor(private readonly ttlMs: number, private readonly limit = 2000) {}

  remember(message: WAMessage): void {
    const { id, remoteJid, remoteJidAlt } = message.key;
    if (!id || !remoteJid || remoteJid === 'status@broadcast' || !findSavedMedia(message)) return;
    for (const jid of new Set([jidNormalizedUser(remoteJid), jidNormalizedUser(remoteJidAlt)].filter(Boolean))) {
      const key = `${jid}|${id}`;
      this.messages.delete(key);
      this.messages.set(key, { message, expiresAt: Date.now() + this.ttlMs });
    }
    while (this.messages.size > this.limit) this.messages.delete(this.messages.keys().next().value!);
  }

  async handle({ key, reaction }: MessageReaction, runtime: Pick<SavedMessageRuntime, 'socket' | 'cache' | 'download'>): Promise<boolean> {
    if (reaction.key?.fromMe !== true || reaction.text?.replace(/[︎️]/gu, '') !== '😂') return false;
    const { id, remoteJid, remoteJidAlt } = key;
    if (!id || !remoteJid || remoteJid === 'status@broadcast' || generatedMessageIds.has(id)) return false;
    const timestamp = Number(reaction.senderTimestampMs ?? 0);
    if (timestamp && Date.now() - timestamp > this.ttlMs) return false;
    const eventId = reaction.key.id;
    if (!eventId || this.handled.has(eventId)) return false;

    let original: WAMessage | undefined;
    for (const jid of [remoteJid, remoteJidAlt]) {
      if (!jid) continue;
      const entry = this.messages.get(`${jidNormalizedUser(jid)}|${id}`);
      if (entry && entry.expiresAt > Date.now()) {
        original = entry.message;
        break;
      }
    }
    const destination = ownJid(runtime.socket);
    if (!destination) return false;
    this.handled.add(eventId);
    if (this.handled.size > this.limit) this.handled.delete(this.handled.values().next().value!);
    const cached = await runtime.cache.waitFor(original?.key.remoteJid || remoteJid, id);
    const media = findSavedMedia(cached?.message ?? original ?? { key });
    if (!media) return false;
    const buffer = cached?.buffer ?? await runtime.download(media.message);
    await sendSavedMedia(runtime.socket, destination, media, buffer);
    return true;
  }
}
