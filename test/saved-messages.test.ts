import test from 'node:test';
import assert from 'node:assert/strict';
import type { WASocket, WAMessage } from '@whiskeysockets/baileys';
import { cacheIncomingViewOnce, findQuotedMessage, findSavedMedia, handleSavedMessage, isViewOnceMessage, ReactionMediaCache, ViewOnceCache } from '../src/saved-messages.js';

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
  assert.deepEqual(replies, []);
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


test('.vv aguarda a cópia original enquanto ela está entrando no cache', async () => {
  const key = { id: 'PENDING', remoteJid: 'chat@s.whatsapp.net' };
  const original: WAMessage = { key, message: {
    imageMessage: { viewOnce: true, url: 'https://example.com/media' },
  } };
  const command: WAMessage = { key: { ...key, id: 'COMMAND' }, message: { extendedTextMessage: {
    text: '.vv', contextInfo: { stanzaId: key.id, quotedMessage: { imageMessage: { viewOnce: true } } },
  } } };
  const cache = new ViewOnceCache();
  const originalBuffer = Buffer.from('original');
  let finish!: (buffer: Buffer) => void;
  const saving = cacheIncomingViewOnce(original, cache, () => new Promise(resolve => { finish = resolve; }));
  const sent: unknown[] = [];
  const replies: string[] = [];
  const socket = { sendMessage: async (_jid: string, content: unknown) => {
    sent.push(content);
    return undefined;
  } } as unknown as WASocket;
  const runtime = {
    socket, cache, download: async () => { throw new Error('a citação não tem URL'); },
    reply: async (_message: WAMessage, text: string) => { replies.push(text); },
    react: async () => {},
  };
  const recovering = handleSavedMessage('vv', '.vv', command, runtime);
  await Promise.resolve();
  finish(originalBuffer);
  await Promise.all([saving, recovering]);
  assert.deepEqual(sent, [{ image: originalBuffer }]);
  assert.deepEqual(replies, []);

  await handleSavedMessage('vv', '.vv', command, { ...runtime, cache: new ViewOnceCache() });
  assert.match(replies[0] ?? '', /sem endereço de download/);
});

test('reação 😂 da conta conectada salva no privado uma vez, inclusive quando o alvo é view-once', async () => {
  const sent: { jid: string; content: unknown }[] = [];
  const socket = {
    user: { id: '999:4@s.whatsapp.net' },
    sendMessage: async (jid: string, content: unknown) => { sent.push({ jid, content }); },
  } as unknown as WASocket;
  const original: WAMessage = {
    key: { id: 'REACTION-TARGET', remoteJid: '123@lid', remoteJidAlt: '123@s.whatsapp.net' },
    message: { imageMessage: { viewOnce: true } },
  };
  const cache = new ViewOnceCache();
  const cachedImage = Buffer.from('imagem');
  cache.set(original, cachedImage);
  const recent = new ReactionMediaCache(300_000);
  recent.remember(original);
  const event = {
    key: { id: original.key.id, remoteJid: '123@s.whatsapp.net' },
    reaction: { text: '😂', key: { id: 'REACTION-ID', fromMe: true } },
  };
  const runtime = { socket, cache, download: async () => { throw new Error('deveria usar o cache'); } };
  assert.equal(await recent.handle({ ...event, reaction: { ...event.reaction, key: { id: 'OUTSIDE', fromMe: false } } }, runtime), false);
  assert.equal(await recent.handle({ ...event, reaction: { ...event.reaction, text: '👍' } }, runtime), false);
  assert.deepEqual(await Promise.all([recent.handle(event, runtime), recent.handle(event, runtime)]), [true, false]);
  assert.deepEqual(sent, [{ jid: '999@s.whatsapp.net', content: { image: cachedImage } }]);
});
