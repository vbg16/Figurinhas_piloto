import { mkdir, readFile, writeFile } from 'node:fs/promises';

async function transfer() {
  const mode = process.argv[2];
  if (!['fetch', 'save'].includes(mode)) throw new Error();
  const origin = new URL(process.env.SESSION_WORKER_URL);
  if (origin.protocol !== 'https:' || origin.username || origin.password) throw new Error();

  const oidcUrl = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidcUrl.searchParams.set('audience', origin.origin);
  const oidc = await fetch(oidcUrl, {
    headers: { Authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    redirect: 'error',
  });
  if (!oidc.ok) throw new Error();
  const { value } = await oidc.json();
  if (typeof value !== 'string' || !value) throw new Error();
  const headers = { Authorization: 'Bearer ' + value };
  const url = new URL('/session', origin);

  if (mode === 'fetch') {
    const result = await fetch(url, { headers, redirect: 'error' });
    if (!result.ok) return result.status;
    const etag = result.headers.get('ETag');
    if (!/^"[a-f0-9]{40}"$/.test(etag ?? '')) throw new Error();
    await mkdir('auth', { recursive: true });
    await writeFile('auth/session.enc', Buffer.from(await result.arrayBuffer()));
    await writeFile('auth/session.etag', etag);
    return 200;
  }
  const result = await fetch(url, {
    method: 'PUT',
    headers: {
      ...headers,
      'Content-Type': 'application/octet-stream',
      'If-Match': await readFile('auth/session.etag', 'utf8'),
    },
    body: await readFile('auth/session.enc'),
    redirect: 'error',
  });
  return result.status;
}

try {
  const status = await transfer();
  if (![200, 204].includes(status)) {
    console.error('O Worker recusou a operação (HTTP %d).', status);
    process.exitCode = 1;
  }
} catch {
  console.error('Falha ao trocar a sessão com o Worker.');
  process.exitCode = 1;
}
