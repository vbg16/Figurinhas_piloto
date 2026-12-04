import test from 'node:test';
import assert from 'node:assert/strict';
import type { WAMessage } from '@whiskeysockets/baileys';
import { ownQuotedMedia, collectMedia } from '../src/own-media.js';

function request(fromMe = true): WAMessage {
  return { key: { fromMe, remoteJid: 'friend@s.whatsapp.net' }, message: {
    extendedTextMessage: { text: '!recuperar', contextInfo: { stanzaId: 'MEDIA', participant: 'friend@s.whatsapp.net',
      quotedMessage: { viewOnceMessageV2: { message: { imageMessage: { fileLength: 20, viewOnce: true } } } } } } } } as WAMessage;
}
const owners = ['owner:1@s.whatsapp.net'];
test('qualquer remetente pode enviar, mas só o dono pode executar', () => {
  const source = ownQuotedMedia(request(), owners);
  assert.ok(source);
  assert.equal(source.key.fromMe, false);
  assert.equal(source.key.participant, 'friend@s.whatsapp.net');
  assert.equal(ownQuotedMedia(request(false), owners), undefined);
});
test('recusa texto, mídia normal e arquivo anunciado grande ou sem tamanho', () => {
  const m = request();
  const q = m.message!.extendedTextMessage!.contextInfo!.quotedMessage!;
  q.viewOnceMessageV2!.message!.imageMessage!.fileLength = 17 * 1024 * 1024;
  assert.equal(ownQuotedMedia(m, owners), undefined);
  q.viewOnceMessageV2!.message!.imageMessage!.fileLength = 0;
  assert.equal(ownQuotedMedia(m, owners), undefined);
  m.message!.extendedTextMessage!.contextInfo!.quotedMessage = { imageMessage: { fileLength: 100 } };
  assert.equal(ownQuotedMedia(m, owners), undefined);
  assert.equal(ownQuotedMedia({ key: { fromMe: true }, message: { conversation: '!recuperar' } }, owners), undefined);
});
test('reconhece remetente dono com ID de dispositivo e preserva chave do grupo', () => {
  const m = request();
  m.key.remoteJid = 'group@g.us';
  m.message!.extendedTextMessage!.contextInfo!.participant = 'owner@s.whatsapp.net';
  const source = ownQuotedMedia(m, owners)!;
  assert.equal(source.key.fromMe, true);
  assert.equal(source.key.remoteJid, 'group@g.us');
});
test('download aplica limite real mesmo que o tamanho anunciado seja falso e fecha stream', async () => {
  let closed = false;
  async function* bytes() {
    try { yield Buffer.alloc(16 * 1024 * 1024); yield Buffer.alloc(1); }
    finally { closed = true; }
  }
  await assert.rejects(collectMedia(bytes()), /16 MB/);
  assert.ok(closed);
});
test('download vazio é recusado; dados válidos são preservados', async () => {
  async function* empty() {}
  await assert.rejects(collectMedia(empty()), /vazio/);
  async function* bytes() { yield Buffer.from('abc'); yield Buffer.from('def'); }
  assert.equal((await collectMedia(bytes())).toString(), 'abcdef');
});
