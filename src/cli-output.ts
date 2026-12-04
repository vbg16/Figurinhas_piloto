import { access, rm, writeFile } from 'node:fs/promises';

export type OutputFile = { path: string; data: Uint8Array };

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined;
}

function existsError(path: string): Error {
  return new Error(`A saída "${path}" já existe. Use --force para sobrescrever.`);
}

/** Evita começar uma conversão longa quando o resultado será recusado por já existir. */
export async function assertOutputFilesAvailable(paths: string[], force: boolean): Promise<void> {
  if (force) return;
  for (const path of paths) {
    try {
      await access(path);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue;
      throw error;
    }
    throw existsError(path);
  }
}

/** Sem --force, cria os arquivos exclusivamente e desfaz a gravação parcial em caso de colisão. */
export async function saveOutputFiles(files: OutputFile[], force: boolean): Promise<void> {
  if (force) {
    for (const file of files) await writeFile(file.path, file.data);
    return;
  }

  const created: string[] = [];
  try {
    for (const file of files) {
      try {
        await writeFile(file.path, file.data, { flag: 'wx' });
      } catch (error) {
        if (errorCode(error) === 'EEXIST') throw existsError(file.path);
        throw error;
      }
      created.push(file.path);
    }
  } catch (error) {
    await Promise.all(created.map(path => rm(path, { force: true })));
    throw error;
  }
}
