// FrankFrames — proprietário. Ver LICENSE na raiz.
// Instala um helper já compilado e verificado; não baixa executáveis.
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, link, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { assetPath } from "@frankframes/engine";

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function main(): Promise<void> {
  const [source, expected, ...extra] = process.argv.slice(2);
  if (!source || !expected || extra.length || !/^[a-f0-9]{64}$/i.test(expected)) {
    throw new Error("uso: node scripts/install-cuda-audio-eq.ts <executável compilado> <sha256>");
  }
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("instalação disponível somente em Windows x64");
  const input = resolve(source), target = assetPath("audio", "cuda", "win64", "cuda-audio-eq.exe");
  if ((await hashFile(input)) !== expected.toLowerCase()) throw new Error("SHA-256 da origem não confere");
  await mkdir(dirname(target), { recursive: true });
  const partial = `${target}.tmp-${process.pid}-${randomUUID()}`;
  let copied = false, published = false;
  try {
    await copyFile(input, partial, constants.COPYFILE_EXCL); copied = true;
    if ((await hashFile(partial)) !== expected.toLowerCase() || (await hashFile(input)) !== expected.toLowerCase()) {
      throw new Error("origem ou cópia mudou durante a instalação");
    }
    await link(partial, target); published = true; // nunca substitui outro executável
  } finally {
    if (copied) try { await rm(partial); }
    catch (error) { throw new Error(`${published ? `helper instalado em ${target}, mas ` : ""}não foi possível remover ${partial}`, { cause: error }); }
  }
  process.stdout.write(`Helper CUDA instalado em ${target}\n`);
}

main().catch(error => { process.stderr.write(`${(error as Error).message}\n`); process.exitCode = 1; });
