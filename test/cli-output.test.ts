import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertOutputFilesAvailable, saveOutputFiles } from '../src/cli-output.js';

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; }
  catch { return false; }
}

async function withTempDir(work: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'cli-output-test-'));
  try { await work(dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test('recusa saídas existentes sem --force antes de iniciar a conversão', async () => {
  await withTempDir(async dir => {
    const path = join(dir, 'video.webp');
    await writeFile(path, 'resultado antigo');

    await assert.rejects(assertOutputFilesAvailable([path], false), /--force/);
    await assert.doesNotReject(assertOutputFilesAvailable([path], true));
    assert.equal((await readFile(path)).toString(), 'resultado antigo');
  });
});

test('não deixa figurinha parcial quando o áudio já existe', async () => {
  await withTempDir(async dir => {
    const sticker = join(dir, 'video.webp');
    const audio = join(dir, 'video.ogg');
    await writeFile(audio, 'áudio antigo');

    await assert.rejects(saveOutputFiles([
      { path: sticker, data: Buffer.from('figurinha nova') },
      { path: audio, data: Buffer.from('áudio novo') },
    ], false), /--force/);

    assert.equal(await exists(sticker), false);
    assert.equal((await readFile(audio)).toString(), 'áudio antigo');
  });
});

test('--force substitui deliberadamente as saídas existentes', async () => {
  await withTempDir(async dir => {
    const path = join(dir, 'video.webp');
    await writeFile(path, 'antigo');
    await saveOutputFiles([{ path, data: Buffer.from('novo') }], true);
    assert.equal((await readFile(path)).toString(), 'novo');
  });
});
