import { Buffer } from 'node:buffer';

const issuer = 'https://token.actions.githubusercontent.com';
const maxBytes = 4 * 1024 * 1024;
const workflow = '.github/workflows/bot-aprovado.yml';

function decode(value) {
  return Buffer.from(value, 'base64');
}

async function authorize(request, env) {
  const token = request.headers.get('Authorization')?.match(/^Bearer ([\w.-]{1,8192})$/)?.[1];
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [encodedHeader, encodedPayload, signature] = parts;
  const decoder = new TextDecoder();
  const header = JSON.parse(decoder.decode(decode(encodedHeader)));
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return false;

  const response = await fetch(issuer + '/.well-known/jwks', { redirect: 'manual' });
  if (!response.ok) return false;
  const { keys } = await response.json();
  const jwk = keys.find(key => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) return false;
  const key = await crypto.subtle.importKey('jwk', jwk, {
    name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256',
  }, false, ['verify']);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(signature),
    new TextEncoder().encode(encodedHeader + '.' + encodedPayload));
  if (!valid) return false;

  const claims = JSON.parse(decoder.decode(decode(encodedPayload)));
  const now = Math.floor(Date.now() / 1000);
  return claims.iss === issuer && Boolean(env.OIDC_AUDIENCE) && claims.aud === env.OIDC_AUDIENCE &&
    Number.isInteger(claims.exp) && claims.exp > now &&
    Number.isInteger(claims.nbf) && claims.nbf <= now + 30 &&
    claims.repository === env.PUBLIC_REPOSITORY &&
    claims.repository_id === env.PUBLIC_REPOSITORY_ID &&
    claims.repository_owner_id === env.PUBLIC_OWNER_ID &&
    claims.ref === 'refs/heads/main' && claims.ref_type === 'branch' &&
    claims.workflow_ref === env.PUBLIC_REPOSITORY + '/' + workflow + '@refs/heads/main' &&
    claims.environment === 'bot-teste' && claims.event_name === 'workflow_dispatch' &&
    /^[a-f0-9]{40}$/.test(claims.sha) && claims.workflow_sha === claims.sha &&
    (env.APPROVED_SHAS ?? '').split(/[\s,]+/).includes(claims.sha);
}

function reply(status, body = null, headers = {}) {
  return new Response(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

async function readLimited(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > maxBytes) return null;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(maxBytes);
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return buffer.subarray(0, offset);
    if (offset + value.length > maxBytes) {
      await reader.cancel();
      return null;
    }
    buffer.set(value, offset);
    offset += value.length;
  }
}

function isVault(bytes) {
  return bytes.length > 48 && bytes.length <= maxBytes &&
    bytes[0] === 87 && bytes[1] === 65 && bytes[2] === 83 && bytes[3] === 49;
}

async function storageRequest(env, request) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.STORAGE_REPOSITORY ?? '') || !env.STORAGE_TOKEN ||
      env.STORAGE_REPOSITORY === env.PUBLIC_REPOSITORY) return reply(503);
  const repoUrl = 'https://api.github.com/repos/' + env.STORAGE_REPOSITORY;
  const headers = {
    Authorization: 'Bearer ' + env.STORAGE_TOKEN,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'figurinhas-session-gate',
  };
  const repository = await fetch(repoUrl, { headers, redirect: 'manual' });
  if (!repository.ok || (await repository.json()).private !== true) return reply(503);
  const url = repoUrl + '/contents/auth/session.enc';

  if (request.method === 'GET') {
    const result = await fetch(url + '?ref=main', { headers, redirect: 'manual' });
    if (!result.ok) return reply(502);
    const file = await result.json();
    if (!Number.isInteger(file.size) || file.size <= 48 || file.size > maxBytes || !/^[a-f0-9]{40}$/.test(file.sha)) {
      return reply(502);
    }
    let blob = file;
    // The Contents API omits the contents of files larger than 1 MB.
    if (file.encoding === 'none') {
      const result = await fetch(repoUrl + '/git/blobs/' + file.sha, { headers, redirect: 'manual' });
      if (!result.ok) return reply(502);
      blob = await result.json();
      if (blob.sha !== file.sha || blob.size !== file.size) return reply(502);
    }
    if (blob.encoding !== 'base64' || typeof blob.content !== 'string') return reply(502);
    const bytes = decode(blob.content.replace(/\s/g, ''));
    if (bytes.length !== file.size || !isVault(bytes)) return reply(502);
    return reply(200, bytes, { 'Content-Type': 'application/octet-stream', ETag: '"' + file.sha + '"' });
  }

  const sha = request.headers.get('If-Match')?.match(/^"([a-f0-9]{40})"$/)?.[1];
  if (!sha) return reply(428);
  const bytes = await readLimited(request);
  if (!bytes || !isVault(bytes)) return reply(400);
  // GitHub keeps the previous ciphertext in Git history and checks the blob SHA on update.
  const result = await fetch(url, {
    method: 'PUT', headers, redirect: 'manual',
    body: JSON.stringify({
      message: 'Atualiza sessão cifrada do bot', branch: 'main', sha,
      content: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
    }),
  });
  if (result.ok) return reply(204);
  if (result.status === 409 || result.status === 422) return reply(409);
  return reply(502);
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/session') return reply(404);
    if (!['GET', 'PUT'].includes(request.method)) return reply(405);
    try {
      if (!await authorize(request, env)) return reply(403);
    } catch {
      return reply(403);
    }
    try {
      return await storageRequest(env, request);
    } catch {
      return reply(502);
    }
  },
};
