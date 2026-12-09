import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const mode = process.argv[2];
const authDir = path.resolve(process.env.AUTH_DIR || './sessao');
const vaultFile = path.resolve(process.env.AUTH_VAULT_FILE || './auth/session.enc');
const password = process.env.WA_SESSION_PASSWORD;
const header = Buffer.from('WAS1');
const MAX_VAULT_BYTES = 4 * 1024 * 1024;

if (!['encrypt', 'decrypt'].includes(mode)) {
  console.error('Uso: node scripts/session-vault.mjs encrypt|decrypt');
  process.exit(2);
}
if (!password || password.length < 16) {
  console.error('Defina WA_SESSION_PASSWORD com uma senha de pelo menos 16 caracteres.');
  process.exit(2);
}

async function collect(dir, base = dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...await collect(full, base));
    else if (entry.isFile()) {
      result.push({ path: path.relative(base, full).split(path.sep).join('/'), data: (await readFile(full)).toString('base64') });
    }
  }
  return result;
}

if (mode === 'encrypt') {
  const files = await collect(authDir);
  if (!files.length) {
    console.error(`Nenhum arquivo de sessão encontrado em ${authDir}`);
    process.exit(1);
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(password, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ version: 1, files })), cipher.final()]);
  const vault = Buffer.concat([header, salt, iv, cipher.getAuthTag(), encrypted]);
  if (vault.length > MAX_VAULT_BYTES) {
    console.error(`O cofre cifrado tem ${vault.length} bytes; o Worker aceita no máximo ${MAX_VAULT_BYTES.toLocaleString('pt-BR')} bytes.`);
    process.exit(1);
  }
  await mkdir(path.dirname(vaultFile), { recursive: true });
  await writeFile(vaultFile, vault);
  console.log(`Sessão criptografada em ${vaultFile} (${files.length} arquivo(s)).`);
} else {
  const blob = await readFile(vaultFile);
  if (blob.length < 48 || blob.length > MAX_VAULT_BYTES || !blob.subarray(0, 4).equals(header)) {
    console.error(`Arquivo de sessão criptografado inválido: ${vaultFile}`);
    process.exit(1);
  }
  const salt = blob.subarray(4, 20);
  const iv = blob.subarray(20, 32);
  const tag = blob.subarray(32, 48);
  const key = scryptSync(password, salt, 32);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(blob.subarray(48)), decipher.final()]);
  const session = JSON.parse(plaintext.toString('utf8'));
  if (session.version !== 1 || !Array.isArray(session.files)) throw new Error('Formato de sessão não reconhecido.');
  for (const file of session.files) {
    const relative = file.path.replaceAll('\\', '/');
    if (!relative || relative.startsWith('/') || relative.split('/').some(part => part === '..')) {
      throw new Error('Caminho inválido dentro do arquivo de sessão.');
    }
    const destination = path.resolve(authDir, relative);
    if (!destination.startsWith(authDir + path.sep)) throw new Error('Caminho de sessão fora da pasta permitida.');
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, Buffer.from(file.data, 'base64'));
  }
  console.log(`Sessão restaurada em ${authDir} (${session.files.length} arquivo(s)).`);
}
