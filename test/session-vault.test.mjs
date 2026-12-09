import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(repository, 'scripts/session-vault.mjs');
const password = 'senha-temporaria-teste-123';

async function fixture() {
  const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'session-vault-test-'));
  const authDir = join(root, 'session');
  const vaultFile = join(root, 'auth', 'session.enc');
  await mkdir(authDir, { recursive: true });
  const run = (mode, pass = password) => spawnSync(process.execPath, [script, mode], {
    cwd: repository,
    encoding: 'utf8',
    env: { ...process.env, AUTH_DIR: authDir, AUTH_VAULT_FILE: vaultFile, WA_SESSION_PASSWORD: pass },
  });
  return { root, authDir, vaultFile, run };
}

async function exists(path) {
  try { await access(path); return true; }
  catch { return false; }
}

test('cofre de sessão restaura os arquivos cifrados sem alterá-los', async () => {
  const testFiles = await fixture();
  try {
    const credentials = Buffer.from('{"creds":{"registered":true}}');
    const stateKey = Buffer.from([0, 1, 2, 255]);
    await mkdir(join(testFiles.authDir, 'app-state-sync-key'), { recursive: true });
    await writeFile(join(testFiles.authDir, 'creds.json'), credentials);
    await writeFile(join(testFiles.authDir, 'app-state-sync-key', 'key-1'), stateKey);

    assert.equal(testFiles.run('encrypt').status, 0);
    await rm(testFiles.authDir, { recursive: true });
    assert.equal(testFiles.run('decrypt').status, 0);

    assert.deepEqual(await readFile(join(testFiles.authDir, 'creds.json')), credentials);
    assert.deepEqual(await readFile(join(testFiles.authDir, 'app-state-sync-key', 'key-1')), stateKey);
  } finally {
    await rm(testFiles.root, { recursive: true, force: true });
  }
});

test('senha incorreta falha sem criar arquivos de sessão', async () => {
  const testFiles = await fixture();
  try {
    await writeFile(join(testFiles.authDir, 'creds.json'), 'credencial');
    assert.equal(testFiles.run('encrypt').status, 0);
    await rm(testFiles.authDir, { recursive: true });

    assert.notEqual(testFiles.run('decrypt', 'senha-incorreta-tambem-123').status, 0);
    assert.equal(await exists(testFiles.authDir), false);
  } finally {
    await rm(testFiles.root, { recursive: true, force: true });
  }
});

test('recusa cofre acima do limite aceito pelo Worker antes de gravá-lo', async () => {
  const testFiles = await fixture();
  try {
    await writeFile(join(testFiles.authDir, 'grande.bin'), Buffer.alloc(4 * 1024 * 1024, 7));
    const result = testFiles.run('encrypt');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /4\.194\.304 bytes/);
    assert.equal(await exists(testFiles.vaultFile), false);
  } finally {
    await rm(testFiles.root, { recursive: true, force: true });
  }
});
