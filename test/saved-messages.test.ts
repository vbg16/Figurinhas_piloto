import test from 'node:test';
import assert from 'node:assert/strict';
import type { WASocket, WAMessage } from '@whiskeysockets/baileys';
import { cacheIncomingViewOnce, findQuotedMessage, findSavedMedia, handleSavedMessage, isViewOnceMessage, ViewOnceCache } from '../src/saved-messages.js';

test('recupera a mensagem respondida a partir do contexto', () => {
  const command = {
    key: { id: 'CMD', remoteJid: 'grupo@g.us' },
    message: { extendedTextMessage: { text: '.save', contextInfo: {
      stanzaId: 'ORIGINAL', participant: '5511999999999@s.whatsapp.net',
      quotedMessage: { conversation: 'texto original' },
    } } },
  } as WAMessage;
  const quoted = findQuotedMessage(command);
  assert.equal(quoted?.key.id, 'ORIGINAL');
  assert.equal(quoted?.key.remoteJid, 'grupo@g.us');
  assert.equal(quoted?.key.participant, '5511999999999@s.whatsapp.net');
  assert.equal(quoted?.message?.conversation, 'texto original');
});

test('identifica mídia e wrappers de visualização única', () => {
  const viewOnce = {
    key: { id: 'VIEW', remoteJid: 'chat@s.whatsapp.net' },
    message: { viewOnceMessageV2: { message: { imageMessage: { viewOnce: true, caption: 'foto' } } } },
  } as WAMessage;
  assert.equal(isViewOnceMessage(viewOnce), true);
  assert.equal(findSavedMedia(viewOnce)?.type, 'image');
  assert.equal(findSavedMedia(viewOnce)?.caption, 'foto');
});

test('cache view-once mantém o limite de bytes e expõe somente a cópia da conversa correspondente', () => {
  const cache = new ViewOnceCache(5, 60_000, 5);
  const first = { key: { id: 'A', remoteJid: 'chat@s.whatsapp.net' }, message: { imageMessage: {} } } as WAMessage;
  const second = { key: { id: 'B', remoteJid: 'chat@s.whatsapp.net' }, message: { videoMessage: {} } } as WAMessage;
  assert.equal(cache.set(first, Buffer.alloc(3, 1)), true);
  assert.equal(cache.get('other@s.whatsapp.net', 'A'), undefined);
  assert.equal(cache.set(second, Buffer.alloc(3, 2)), true);
  assert.equal(cache.get('chat@s.whatsapp.net', 'A'), undefined);
  assert.deepEqual(cache.get('chat@s.whatsapp.net', 'B')?.buffer, Buffer.alloc(3, 2));
});

test('.save envia uma cópia do texto citado ao privado do bot', async () => {
  const sent: Array<{ jid: string; content: Record<string, unknown> }> = [];
  const reactions: string[] = [];
  const socket = {
    user: { id: '999:4@s.whatsapp.net' },
    sendMessage: async (jid: string, content: Record<string, unknown>) => {
      sent.push({ jid, content });
      return { key: { id: `OUT-${sent.length}` } } as WAMessage;
    },
  } as unknown as WASocket;
  const command = {
    key: { id: 'SAVE', remoteJid: 'chat@s.whatsapp.net' },
    message: { extendedTextMessage: { text: '.save', contextInfo: {
      stanzaId: 'TXT', participant: '5511999999999@s.whatsapp.net', quotedMessage: { conversation: 'anotação importante' },
    } } },
  } as WAMessage;

  await handleSavedMessage('save', '.save', command, {
    socket, cache: new ViewOnceCache(), download: async () => Buffer.alloc(0),
    reply: async () => {}, react: async (_message, emoji) => { reactions.push(emoji); },
  });

  assert.equal(sent[0]?.jid, '999@s.whatsapp.net');
  assert.match(String(sent[0]?.content.text), /anotação importante/);
  assert.deepEqual(reactions, ['💾']);
});

test('.vv envia a mídia do cache como mídia normal para o privado quando usado com me', async () => {
  const sent: Array<{ jid: string; content: Record<string, unknown> }> = [];
  const socket = {
    user: { id: '999:4@s.whatsapp.net' },
    sendMessage: async (jid: string, content: Record<string, unknown>) => {
      sent.push({ jid, content });
      return { key: { id: `OUT-${sent.length}` } } as WAMessage;
    },
  } as unknown as WASocket;
  const original = {
    key: { id: 'VO', remoteJid: 'chat@s.whatsapp.net' },
    message: { viewOnceMessageV2: { message: { imageMessage: { caption: 'imagem' } } } },
  } as WAMessage;
  const cache = new ViewOnceCache();
  cache.set(original, Buffer.from('imagem-binary'));
  const command = {
    key: { id: 'VV', remoteJid: 'chat@s.whatsapp.net' },
    message: { extendedTextMessage: { text: '.vv me', contextInfo: {
      stanzaId: 'VO', quotedMessage: { imageMessage: { viewOnce: true } },
    } } },
  } as WAMessage;
  const replies: string[] = [];

  await handleSavedMessage('vv', '.vv me', command, {
    socket, cache, download: async () => Buffer.alloc(0),
    reply: async (_message, text) => { replies.push(text); }, react: async () => {},
  });

  assert.equal(sent[0]?.jid, '999@s.whatsapp.net');
  assert.deepEqual(sent[0]?.content.image, Buffer.from('imagem-binary'));
  assert.equal(sent[0]?.content.caption, 'imagem');
  assert.deepEqual(replies, ['Mídia enviada ao privado do bot.']);
});

test('.vv aguarda a captura já iniciada em vez de baixar de novo uma citação incompleta', async () => {
  const sent: Array<{ jid: string; content: Record<string, unknown> }> = [];
  let resolveCapture!: (buffer: Buffer) => void;
  let captureDownloads = 0;
  let fallbackDownloads = 0;
  const socket = {
    user: { id: '999@s.whatsapp.net' },
    sendMessage: async (jid: string, content: Record<string, unknown>) => {
      sent.push({ jid, content });
      return { key: { id: `OUT-${sent.length}` } } as WAMessage;
    },
  } as unknown as WASocket;
  const original = {
    key: { id: 'VO-RACE', remoteJid: 'chat@g.us', participant: '5511999999999@s.whatsapp.net' },
    message: { viewOnceMessageV2: { message: { imageMessage: { caption: 'foto' } } } },
  } as WAMessage;
  const cache = new ViewOnceCache();
  const capture = cacheIncomingViewOnce(original, cache, async () => {
    captureDownloads++;
    return new Promise<Buffer>(resolve => { resolveCapture = resolve; });
  });
  await Promise.resolve();

  const command = {
    key: { id: 'VV-RACE', remoteJid: 'chat@g.us' },
    message: { extendedTextMessage: { text: '.vv', contextInfo: {
      stanzaId: 'VO-RACE', participant: '5511999999999@s.whatsapp.net',
      quotedMessage: { imageMessage: { viewOnce: true, caption: 'foto' } },
    } } },
  } as WAMessage;
  const handling = handleSavedMessage('vv', '.vv', command, {
    socket, cache,
    download: async () => { fallbackDownloads++; throw new Error('citação sem chave de mídia'); },
    reply: async () => {}, react: async () => {},
  });
  await Promise.resolve();
  resolveCapture(Buffer.from('imagem-capturada'));
  await Promise.all([capture, handling]);

  assert.equal(captureDownloads, 1);
  assert.equal(fallbackDownloads, 0);
  assert.equal(sent[0]?.jid, 'chat@g.us');
  assert.deepEqual(sent[0]?.content.image, Buffer.from('imagem-capturada'));
  assert.equal(sent[0]?.content.caption, 'foto');
});

test('.vv responde genericamente e deixa o erro interno somente para o log', async () => {
  const internalError = new Error('/private/sessao/token-local');
  const socket = {
    user: { id: '999@s.whatsapp.net' },
    sendMessage: async () => { throw internalError; },
  } as unknown as WASocket;
  const original = {
    key: { id: 'VO', remoteJid: 'chat@s.whatsapp.net' },
    message: { viewOnceMessageV2: { message: { imageMessage: {} } } },
  } as WAMessage;
  const cache = new ViewOnceCache();
  cache.set(original, Buffer.from('imagem'));
  const command = {
    key: { id: 'VV', remoteJid: 'chat@s.whatsapp.net' },
    message: { extendedTextMessage: { text: '.vv', contextInfo: {
      stanzaId: 'VO', quotedMessage: { imageMessage: { viewOnce: true } },
    } } },
  } as WAMessage;
  const replies: string[] = [];
  const logged: unknown[] = [];

  await handleSavedMessage('vv', '.vv', command, {
    socket, cache, download: async () => Buffer.alloc(0),
    reply: async (_message, text) => { replies.push(text); }, react: async () => {},
    logError: (_label, error) => { logged.push(error); },
  });

  assert.equal(replies.length, 1);
  assert.doesNotMatch(replies[0]!, /\/private|token-local/);
  assert.deepEqual(logged, [internalError]);
});
