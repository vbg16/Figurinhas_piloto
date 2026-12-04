/**
 * Teste local sem WhatsApp: gera a figurinha e o áudio em ./saida
 *   npm run converter -- video.mp4 [--inteiro] [--force]
 */
import { mkdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { assertOutputFilesAvailable, saveOutputFiles } from './cli-output.js';
import { createAnimatedSticker } from './convert.js';
import { checkTools } from './ffmpeg.js';

const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('--'));
const force = args.includes('--force');
if (!file) {
  console.error('Uso: npm run converter -- caminho/do/video.mp4 [--inteiro] [--force]');
  process.exit(1);
}

const name = basename(file, extname(file));
const stickerPath = join('saida', `${name}.webp`);
const audioPath = join('saida', `${name}.ogg`);
await mkdir('saida', { recursive: true });
await assertOutputFilesAvailable([stickerPath], force);

const problems = await checkTools();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }

const started = performance.now();
const result = await createAnimatedSticker(await readFile(file), {
  withAudio: true,
  fit: args.includes('--inteiro') ? 'inteiro' : 'cortar',
  meta: { packName: process.env.STICKER_PACK_NAME ?? 'Criada por Dexter' },
});
const outputs = [{ path: stickerPath, data: result.sticker }];
if (result.audio) outputs.push({ path: audioPath, data: result.audio });
await assertOutputFilesAvailable(outputs.map(output => output.path), force);
await saveOutputFiles(outputs, force);

console.log(`Figurinha: ${stickerPath} — ${(result.sticker.length / 1024).toFixed(0)} KB, ${(result.durationMs / 1000).toFixed(2)} s${result.trimmed ? ' (cortada em 10 s)' : ''}`);
if (result.audio) {
  console.log(`Áudio:     ${audioPath} — ${(result.audio.length / 1024).toFixed(0)} KB${result.audioSilent ? ' (mudo)' : ''}`);
} else console.log(result.hasAudio ? `Áudio falhou: ${result.audioError?.message}` : 'O vídeo não tem áudio.');
console.log(`Pronto em ${((performance.now() - started) / 1000).toFixed(1)} s.`);
