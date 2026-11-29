import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { studioTranscribeConfig } from "../src/studio-transcribe-config.ts";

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


test("Faster Whisper lê caminhos locais e prioriza o ambiente", async t => {
  const dir = await tempDir(t, "ff-faster-config-");
  const file = join(dir, ".env");
  await writeFile(file, 'FRANKFRAMES_FASTER_WHISPER_PYTHON=python-local\nFRANKFRAMES_FASTER_WHISPER_MODEL=/modelo\nFRANKFRAMES_FASTER_WHISPER_CUDA_PATHS=/cuda\n');
  assert.deepEqual(await studioTranscribeConfig("faster-whisper", { FRANKFRAMES_FASTER_WHISPER_PYTHON: "python-env" }, file), { fasterWhisper: { python: "python-env", modelPath: "/modelo", cudaPaths: ["/cuda"] } });
});
