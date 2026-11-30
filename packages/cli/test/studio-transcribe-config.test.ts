import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile, mkdir } from "node:fs/promises";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { studioTranscribeConfig } from "../src/studio-transcribe-config.ts";
import { discoverFasterWhisper } from "../src/studio-faster-discovery.ts";

test("configuração de transcrição lê somente o provedor selecionado e respeita o ambiente", async t => {
  const dir = await tempDir(t, "ff-transcribe-config-");
  const file = join(dir, ".env");
  await writeFile(file, 'GROQ_API_KEY="groq-fake"\nOPENAI_API_KEY=openai-fake\nOPENAI_BASE_URL=https://example.invalid/v1\nJIRA_API_TOKEN=other-secret\n');
  assert.deepEqual(await studioTranscribeConfig("local", {}, file), {});
  assert.deepEqual(await studioTranscribeConfig("groq", {}, file), { apiKey: "groq-fake" });
  assert.deepEqual(await studioTranscribeConfig("openai-compatible", {}, file), { apiKey: "openai-fake", baseUrl: "https://example.invalid/v1" });
  assert.deepEqual(await studioTranscribeConfig("groq", { GROQ_API_KEY: "process-key" }, file), { apiKey: "process-key" });
  assert.deepEqual(await studioTranscribeConfig("openai-compatible", { OPENAI_API_KEY: "process-key", OPENAI_BASE_URL: "https://process.invalid" }, file), { apiKey: "process-key", baseUrl: "https://process.invalid" });
  assert.deepEqual(await studioTranscribeConfig("groq", {}, join(dir, "missing")), {});
});

test("EDT-131 o modelo de tradução vem da configuração do provedor selecionado", async t => {
  const dir = await tempDir(t, "ff-translation-config-");
  const file = join(dir, ".env");
  await writeFile(file, "GROQ_API_KEY=groq\nFRANKFRAMES_GROQ_TRANSLATION_MODEL=modelo-groq\nOPENAI_API_KEY=openai\nOPENAI_BASE_URL=https://example.invalid/v1\nFRANKFRAMES_OPENAI_TRANSLATION_MODEL=modelo-local\n");
  assert.deepEqual(await studioTranscribeConfig("local", {}, file), {});
  assert.deepEqual(await studioTranscribeConfig("groq", { GROQ_API_KEY: "ambiente" }, file), { apiKey: "ambiente", translationModel: "modelo-groq" });
  assert.deepEqual(await studioTranscribeConfig("openai-compatible", { FRANKFRAMES_OPENAI_TRANSLATION_MODEL: "modelo-env" }, file), {
    apiKey: "openai", baseUrl: "https://example.invalid/v1", translationModel: "modelo-env",
  });
});

test("descobre ambiente instalado sem executar candidatos e recusa instalação incompleta", async t => {
  const home = await tempDir(t, "ff-discovery-");
  const root = join(home, ".frankframes", "faster-whisper");
  const site = join(root, "Lib", "site-packages");
  const put = async (path: string) => { await mkdir(join(path, ".."), { recursive: true }); await writeFile(path, "mock"); };
  assert.deepEqual(await discoverFasterWhisper(home, "win32", join(home, "absent")), { python: "", cudaPaths: [] });
  await put(join(root, "Scripts", "python.exe"));
  await put(join(site, "faster_whisper", "__init__.py"));
  await put(join(site, "nvidia", "cublas", "bin", "cublas64_12.dll"));
  assert.equal((await discoverFasterWhisper(home, "win32", join(home, "absent"))).python, "");
  await put(join(site, "nvidia", "cudnn", "bin", "cudnn64_9.dll"));
  assert.deepEqual(await discoverFasterWhisper(home, "win32", join(home, "absent")), { python: join(root, "Scripts", "python.exe"), cudaPaths: [join(site, "nvidia", "cublas", "bin"), join(site, "nvidia", "cudnn", "bin")] });
});

test("descobre bibliotecas pip NVIDIA no Linux", async t => {
  const home = await tempDir(t, "ff-discovery-linux-");
  const root = join(home, ".frankframes", "faster-whisper"), site = join(root, "lib", "python3.12", "site-packages");
  for (const file of [join(root, "bin", "python"), join(site, "faster_whisper", "__init__.py"), join(site, "nvidia", "cublas", "lib", "libcublas.so.12"), join(site, "nvidia", "cudnn", "lib", "libcudnn.so.9")]) {
    await mkdir(join(file, ".."), { recursive: true }); await writeFile(file, "mock");
  }
  assert.equal((await discoverFasterWhisper(home, "linux", undefined)).python, join(root, "bin", "python"));
});


test("Faster Whisper lê caminhos locais e prioriza o ambiente", async t => {
  const dir = await tempDir(t, "ff-faster-config-");
  const file = join(dir, ".env");
  await writeFile(file, 'FRANKFRAMES_FASTER_WHISPER_PYTHON=python-local\nFRANKFRAMES_FASTER_WHISPER_MODEL=/modelo\nFRANKFRAMES_FASTER_WHISPER_CUDA_PATHS=/cuda\n');
  assert.deepEqual(await studioTranscribeConfig("faster-whisper", { FRANKFRAMES_FASTER_WHISPER_PYTHON: "python-env" }, file), { fasterWhisper: { python: "python-env", modelPath: "/modelo", cudaPaths: ["/cuda"] } });
});
