// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createLocal, installLocalModel } from "../src/local.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

function listen(server: Server): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address === "object") resolve(address.port);
    else reject(new Error("porta indisponível"));
  });
  return promise;
}

function close(server: Server): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.close((error) => (error ? reject(error) : resolve()));
  return promise;
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

const PAYLOAD = "ABCDEFGH";
const PAYLOAD_SHA256 = createHash("sha256").update(PAYLOAD).digest("hex");

test("installLocalModel grava os bytes e cria diretórios", async (t) => {
  const dir = await tempDir(t, "ff-model-test-");
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-length": String(PAYLOAD.length) });
    response.end(PAYLOAD);
  });
  const port = await listen(server);

  try {
    const destPath = join(dir, "nested", "models", "ggml-test.bin");
    const result = await installLocalModel({
      modelUrl: `http://127.0.0.1:${port}/model.bin`,
      destPath,
      expectedSha256: PAYLOAD_SHA256,
    });

    assert.equal(result.path, destPath);
    assert.equal(result.bytes, 8);
    assert.equal((await readFile(destPath, "utf8")), PAYLOAD);
    assert.equal((await stat(destPath)).size, 8);
  } finally {
    await close(server);
  }
});

test("installLocalModel com SHA-256 errado apaga o temporário e não cria o destino", async (t) => {
  const dir = await tempDir(t, "ff-model-bad-");
  const server = createServer((_request, response) => {
    response.writeHead(200);
    response.end(PAYLOAD);
  });
  const port = await listen(server);

  try {
    const destPath = join(dir, "models", "ggml-test.bin");
    await assert.rejects(
      () =>
        installLocalModel({
          modelUrl: `http://127.0.0.1:${port}/model.bin`,
          destPath,
          expectedSha256: "0".repeat(64),
        }),
      (error: unknown) => hasErrorCode(error, "E_MODEL_HASH"),
    );
    await assert.rejects(() => stat(destPath));
    assert.deepEqual(await readdir(dirname(destPath)), []);
  } finally {
    await close(server);
  }
});

test("createLocal sem binário lança E_WHISPER_MISSING", async (t) => {
  const dir = await tempDir(t, "ff-whisper-missing-");
  const file = join(dir, "audio.wav");
  await writeFile(file, "RIFF");
  const transcriber = createLocal({
    whisperBin: join(dir, "nao-existe", "whisper-cli.exe"),
    modelPath: join(dir, "nao-existe.bin"),
  });
  await assert.rejects(
    () => transcriber.transcribe(file),
    (error: unknown) => hasErrorCode(error, "E_WHISPER_MISSING"),
  );
});

test("prepara áudio com FFmpeg antes de iniciar o Whisper", async (t) => {
  const ffmpeg = join(process.cwd(), "vendor", "ffmpeg", "bin", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  if (!await stat(ffmpeg).then(() => true, () => false)) return t.skip("FFmpeg do projeto indisponível");
  const dir = await tempDir(t, "ff-whisper-conversion-");
  const transcriber = createLocal({ ffmpeg, whisperBin: join(dir, "ausente"), modelPath: join(dir, "modelo") });
  const source = join(process.cwd(), "packages", "cli", "src", "studio", "sounds", "clique-suave.wav");
  await assert.rejects(() => transcriber.transcribe(source), error => hasErrorCode(error, "E_WHISPER_MISSING"));
});

test("cancelar o Whisper encerra o processo e remove temporários", { timeout: 15000 }, async (t) => {
  if (process.platform !== "win32") return t.skip("fixture de processo disponível no Windows");
  const { execFileSync } = await import("node:child_process");
  const dir = await tempDir(t, "ff-cancel-child-");
  const source = join(dir, "fake.cs"), bin = join(dir, "fake.exe"), marker = join(dir, "marker");
  await writeFile(source, `using System; using System.IO; using System.Threading; class P { static void Main(string[] a) { File.WriteAllText(a[1], System.Diagnostics.Process.GetCurrentProcess().Id + "\\n" + a[Array.IndexOf(a, "-of")+1]); Thread.Sleep(60000); } }`);
  const compiler = join(process.env.WINDIR!, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  if (!await stat(compiler).then(() => true, () => false)) return t.skip("compilador de fixture indisponível");
  execFileSync(compiler, ["/nologo", `/out:${bin}`, source]);
  const controller = new AbortController();
  const promise = createLocal({ whisperBin: bin, modelPath: marker }).transcribe(join(dir, "fake.wav"), { signal: controller.signal });
  let info = "";
  for (let i = 0; i < 200 && !info; i++) { info = await readFile(marker, "utf8").catch(() => ""); if (!info) await new Promise(r => setTimeout(r, 20)); }
  assert.ok(info, "processo não iniciou");
  const [pid, output] = info.split(/\r?\n/); controller.abort(); await assert.rejects(promise);
  assert.throws(() => process.kill(Number(pid), 0));
  assert.ok(output, "processo não informou o caminho temporário");
  await assert.rejects(() => stat(dirname(output)));
});
