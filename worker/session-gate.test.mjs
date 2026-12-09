import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import worker from './session-gate.mjs';

test('autoriza somente a versão aprovada e protege a atualização concorrente', async t => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const approved = 'a'.repeat(40);
  let current = 'b'.repeat(40);
  const oldVersion = current;
  let vault = Buffer.concat([Buffer.from('WAS1'), Buffer.alloc(50, 1)]);
  const env = {
    OIDC_AUDIENCE: 'https://example.workers.dev',
    PUBLIC_REPOSITORY: 'example/publico',
    PUBLIC_REPOSITORY_ID: '10',
    PUBLIC_OWNER_ID: '20',
    APPROVED_SHAS: approved,
    STORAGE_REPOSITORY: 'example/teste-privado',
    STORAGE_TOKEN: 'ficticio',
  };
  let storageCalls = 0;
  let isPrivate = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://token.actions.githubusercontent.com/.well-known/jwks') {
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
    }
    storageCalls++;
    if (url === 'https://api.github.com/repos/example/teste-privado') {
      return Response.json({ private: isPrivate });
    }
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      if (body.sha !== current) return new Response(null, { status: 409 });
      vault = Buffer.from(body.content, 'base64');
      current = 'c'.repeat(40);
      return new Response(null, { status: 200 });
    }
    if (vault.length > 1024 * 1024 && url.endsWith('/contents/auth/session.enc?ref=main')) {
      return Response.json({ encoding: 'none', content: '', size: vault.length, sha: current });
    }
    assert.ok(url.endsWith('/contents/auth/session.enc?ref=main') || url.endsWith('/git/blobs/' + current));
    return Response.json({ encoding: 'base64', content: vault.toString('base64'),
      size: vault.length, sha: current });
  });

  const now = Math.floor(Date.now() / 1000);
  function token(overrides) {
    const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
    const claims = {
      iss: 'https://token.actions.githubusercontent.com', aud: env.OIDC_AUDIENCE,
      nbf: now - 1, exp: now + 300, repository: env.PUBLIC_REPOSITORY,
      repository_id: '10', repository_owner_id: '20', ref: 'refs/heads/main', ref_type: 'branch',
      workflow_ref: 'example/publico/.github/workflows/bot-aprovado.yml@refs/heads/main',
      environment: 'bot-teste', event_name: 'workflow_dispatch', sha: approved, workflow_sha: approved,
      ...overrides,
    };
    const input = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode(claims);
    return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
  }

  const request = (bearer, options = {}) => worker.fetch(new Request(env.OIDC_AUDIENCE + '/session', {
    ...options, headers: { Authorization: 'Bearer ' + bearer, ...options.headers },
  }), env);

  for (const overrides of [
    { exp: now - 1 }, { aud: 'wrong' }, { iss: 'wrong' }, { sha: 'd'.repeat(40) },
    { workflow_sha: 'd'.repeat(40) }, { repository_id: '11' }, { repository_owner_id: '21' },
    { event_name: 'pull_request' }, { ref: 'refs/heads/dev' }, { workflow_ref: 'wrong' },
    { environment: 'wrong' },
  ]) assert.equal((await request(token(overrides))).status, 403);
  assert.equal((await request(token({}) + 'invalid')).status, 403);
  assert.equal(storageCalls, 0);

  const read = await request(token({}));
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('ETag'), '"' + oldVersion + '"');
  assert.deepEqual(Buffer.from(await read.arrayBuffer()), vault);

  const put = body => request(token({}), {
    method: 'PUT', headers: { 'If-Match': '"' + oldVersion + '"' }, body,
  });
  assert.equal((await put('invalid')).status, 400);
  assert.equal((await put(vault)).status, 204);
  assert.equal((await put(vault)).status, 409);
  vault = Buffer.concat([Buffer.from('WAS1'), Buffer.alloc(1_450_000, 1)]);
  const largeRead = await request(token({}));
  assert.equal(largeRead.status, 200);
  assert.equal(largeRead.headers.get('ETag'), '"' + current + '"');
  assert.deepEqual(Buffer.from(await largeRead.arrayBuffer()), vault);
  const writeLarge = await request(token({}), {
    method: 'PUT', headers: { 'If-Match': '"' + current + '"' }, body: vault,
  });
  assert.equal(writeLarge.status, 204);
  isPrivate = false;
  assert.equal((await request(token({}))).status, 503);
});
