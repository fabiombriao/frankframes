// FrankFrames — proprietário. Camada experimental para PCM; não integrada ao Studio.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
type Runner = (helper: string, args: string[], options: { signal?: AbortSignal; windowsHide: boolean; maxBuffer: number }) => Promise<{ stdout: string }>;

async function digest(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function copySnapshot(input: string, output: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  const tap = new Transform({ transform(chunk: Buffer, _encoding, callback) { hash.update(chunk); callback(null, chunk); } });
  await pipeline(createReadStream(input), tap, createWriteStream(output, { flags: "wx" }), { signal });
  return hash.digest("hex");
}

async function pcmPeak(file: string, signal?: AbortSignal): Promise<number> {
  let peak = 0, carry = Buffer.alloc(0);
  for await (const data of createReadStream(file, { signal })) {
    const chunk = carry.length ? Buffer.concat([carry, data as Buffer]) : data as Buffer;
    const aligned = chunk.length - chunk.length % 4;
    for (let i = 0; i < aligned; i += 4) {
      const value = chunk.readFloatLE(i);
      if (!Number.isFinite(value)) throw new Error("E_AUDIO_EQ_OUTPUT: a saída contém amostras não finitas.");
      peak = Math.max(peak, Math.abs(value));
    }
    carry = Buffer.from(chunk.subarray(aligned));
  }
  if (carry.length) throw new Error("E_AUDIO_EQ_OUTPUT: a saída PCM está truncada.");
  return peak;
}

/** Processa PCM estéreo f32le/48 kHz por helper CUDA, publicando sem sobrescrever. */
export async function experimentalCudaAudioEq(options: {
  input: string; output: string; helper: string; gainsDb: readonly [number, number, number]; signal?: AbortSignal;
}, dependencies: { run?: Runner; cleanup?: typeof rm } = {}): Promise<{ frames: number; peak: number; exceedsFullScale: boolean }> {
  const { signal } = options;
  signal?.throwIfAborted();
  if (options.gainsDb.length !== 3 || options.gainsDb.some(value => !Number.isFinite(value) || value < -12 || value > 12)) {
    throw new Error("E_AUDIO_EQ_GAIN: ganhos devem ficar entre -12 e 12 dB.");
  }
  const input = resolve(options.input), output = resolve(options.output), helper = resolve(options.helper);
  if (input.toLowerCase() === output.toLowerCase()) throw new Error("E_AUDIO_EQ_DESTINATION: escolha outro arquivo de saída.");
  const initialReal = await realpath(input);
  const initialStat = await stat(initialReal);
  if (!initialStat.isFile() || initialStat.size <= 0 || initialStat.size % 8 !== 0) throw new Error("E_AUDIO_EQ_SOURCE: espera-se PCM estéreo float32 alinhado.");
  const work = await mkdtemp(join(dirname(output), ".ff-cuda-eq-"));
  const snapshot = join(work, "source.f32"), temporary = join(work, "result.f32");
  let failure: unknown, published = false;
  let result: { frames: number; peak: number; exceedsFullScale: boolean } | undefined;
  try {
    const originalHash = await copySnapshot(initialReal, snapshot, signal);
    if ((await stat(snapshot)).size !== initialStat.size || await realpath(input) !== initialReal || await digest(initialReal, signal) !== originalHash) {
      throw new Error("E_AUDIO_EQ_SOURCE_CHANGED: origem alterada durante a cópia.");
    }
    signal?.throwIfAborted();
    const run = dependencies.run ?? execute;
    const response = await run(helper, [snapshot, temporary, ...options.gainsDb.map(String)], { signal, windowsHide: true, maxBuffer: 1024 * 1024 });
    signal?.throwIfAborted();
    const metrics = JSON.parse(response.stdout) as { frames?: unknown };
    if (metrics.frames !== initialStat.size / 8 || (await stat(temporary)).size !== initialStat.size) throw new Error("E_AUDIO_EQ_OUTPUT: quantidade de amostras divergente.");
    const peak = await pcmPeak(temporary, signal);
    if (await realpath(input) !== initialReal || await digest(initialReal, signal) !== originalHash) throw new Error("E_AUDIO_EQ_SOURCE_CHANGED: origem alterada durante o processamento.");
    signal?.throwIfAborted();
    await link(temporary, output);
    published = true;
    result = { frames: initialStat.size / 8, peak, exceedsFullScale: peak > 1 };
  } catch (error) { failure = error; }
  try { await (dependencies.cleanup ?? rm)(work, { recursive: true, force: true }); }
  catch (error) { throw Object.assign(new AggregateError(failure ? [failure, error] : [error], published ? `E_AUDIO_EQ_CLEANUP: saída publicada em ${output}; limpeza falhou.` : "E_AUDIO_EQ_CLEANUP: limpeza falhou."), { published }); }
  if (failure) throw failure;
  return result!;
}
