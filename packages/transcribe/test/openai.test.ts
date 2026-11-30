// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOpenAiCompatible } from "../src/openai.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("EDT-131 envia apenas texto em lotes e valida cada ID de tradução", async t => {
  const texts = Array.from({ length: 25 }, (_, index) => `fala ${index}`);
  let calls = 0;
  let invalid = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, "https://example.invalid/v1/chat/completions");
    assert.equal(init.redirect, "error");
    const request = JSON.parse(String(init.body));
    assert.equal(request.model, "texto-teste");
    assert.deepEqual(request.response_format, { type: "json_object" });
    const batch = JSON.parse(request.messages[1].content);
    assert.deepEqual(Object.keys(batch).sort(), ["cues", "targetLanguage"]);
    assert.equal(batch.targetLanguage, "en");
    assert.ok(batch.cues.length <= 24);
    const cues = batch.cues.map((cue: { id: number; text: string }) => ({ id: invalid ? 0 : cue.id, text: cue.text.replace("fala", "line") }));
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ cues: cues.reverse() }) } }] });
  });
  const config = { name: "fake", baseUrl: "https://example.invalid/v1/", apiKey: "chave-teste", model: "whisper-test" };
  assert.equal(createOpenAiCompatible(config).translate, undefined);
  const translator = createOpenAiCompatible({ ...config, translationModel: "texto-teste" }).translate!;
  assert.deepEqual(await translator(texts, { to: "en" }), texts.map(text => text.replace("fala", "line")));
  assert.equal(calls, 2);
  invalid = true;
  await assert.rejects(translator(texts, { to: "en" }), { code: "E_TRANSLATION_FAILED" });
});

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

async function readBody(stream: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function withInput<T>(run: (file: string) => Promise<T>): Promise<T> {
  return withTempDir("ff-openai-test-", async (dir) => {
    const file = join(dir, "audio.wav");
    await writeFile(file, Buffer.from("RIFFfake-wave-data"));
    return run(file);
  });
}

test("envia multipart, autorização e converte segments/words", async () => {
  let authorization = "";
  let body = "";
  let url = "";
  const server = createServer(async (request, response) => {
    authorization = request.headers.authorization ?? "";
    url = request.url ?? "";
    body = await readBody(request);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        text: "Olá mundo.",
        segments: [
          { start: 0, end: 1.5, text: "Olá" },
          { start: 1.5, end: 2.75, text: "mundo." },
        ],
        words: [
          { start: 0, end: 0.6, word: "Olá" },
          { start: 0.6, end: 1.5, word: "mundo." },
        ],
      }),
    );
  });
  const port = await listen(server);

  try {
    await withInput(async (file) => {
      const transcriber = createOpenAiCompatible({
        name: "fake",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "segredo",
        model: "whisper-test",
      });
      const result = await transcriber.transcribe(file, { language: "pt" });

      assert.equal(url, "/v1/audio/transcriptions");
      assert.equal(authorization, "Bearer segredo");
      assert.match(body, /name="file"; filename="audio\.wav"/);
      assert.match(body, /name="model"\r\n\r\nwhisper-test/);
      assert.match(body, /name="response_format"\r\n\r\nverbose_json/);
      assert.match(body, /name="language"\r\n\r\npt/);

      assert.equal(result.provider, "fake");
      assert.equal(result.text, "Olá mundo.");
      assert.deepEqual(result.segments, [
        { start: 0, end: 1.5, text: "Olá" },
        { start: 1.5, end: 2.75, text: "mundo." },
      ]);
      assert.deepEqual(result.words, [
        { start: 0, end: 0.6, word: "Olá" },
        { start: 0.6, end: 1.5, word: "mundo." },
      ]);
    });
  } finally {
    await close(server);
  }
});

test("pede tempo por palavra e por segmento: sem isso a legenda nunca sai em karaokê (EDT-93)", async (t) => {
  let sent: FormData | undefined;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    sent = init?.body as FormData;
    return new Response(JSON.stringify({ text: "olá", segments: [] }), { headers: { "content-type": "application/json" } });
  });

  await withInput(async (file) => {
    const transcriber = createOpenAiCompatible({ name: "fake", baseUrl: "http://127.0.0.1:1/v1", apiKey: "segredo", model: "whisper-test" });
    await transcriber.transcribe(file);
  });

  assert.deepEqual(sent?.getAll("timestamp_granularities[]"), ["word", "segment"]);
  assert.equal(sent?.get("response_format"), "verbose_json");
});

test("resposta sem segments mantém text e devolve lista vazia", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ text: "apenas texto" }));
  });
  const port = await listen(server);

  try {
    await withInput(async (file) => {
      const transcriber = createOpenAiCompatible({
        name: "fake",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "segredo",
        model: "whisper-test",
      });
      const result = await transcriber.transcribe(file);
      assert.equal(result.text, "apenas texto");
      assert.deepEqual(result.segments, []);
      assert.equal(result.words, undefined);
    });
  } finally {
    await close(server);
  }
});

test("erro HTTP 401 cita o status e trunca o corpo em 300 caracteres", async () => {
  const longBody = "x".repeat(1000);
  const server = createServer((_request, response) => {
    response.writeHead(401, { "content-type": "text/plain" });
    response.end(longBody);
  });
  const port = await listen(server);

  try {
    await withInput(async (file) => {
      const transcriber = createOpenAiCompatible({
        name: "fake",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "errada",
        model: "whisper-test",
      });
      await assert.rejects(
        () => transcriber.transcribe(file),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.ok("code" in error);
          assert.equal(error.code, "E_OPENAI_HTTP");
          assert.match(error.message, /401/);
          assert.ok(error.message.includes("x".repeat(300)));
          assert.ok(!error.message.includes("x".repeat(301)));
          return true;
        },
      );
    });
  } finally {
    await close(server);
  }
});

test("cancelamento interrompe a requisição ao provedor local de teste", async () => {
  let started!: () => void; const ready = new Promise<void>(r => { started = r; });
  let closed!: () => void; const disconnected = new Promise<void>(r => { closed = r; });
  const server = createServer(async (req, res) => { await readBody(req); res.on("close", closed); started(); });
  const port = await listen(server);
  try {
    await withInput(async file => {
      const controller = new AbortController();
      const request = createOpenAiCompatible({ name: "fake", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test", model: "fake" }).transcribe(file, { signal: controller.signal });
      await ready; controller.abort();
      await assert.rejects(request); await disconnected;
    });
  } finally { await close(server); }
});

test("rejeita tempos ausentes, inválidos ou negativos do provedor", async t => {
  let invalid: unknown;
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ text: "x", words: [{ word: "x", start: invalid, end: 1 }] }), { headers: { "content-type": "application/json" } }));
  await withInput(async file => {
    const provider = createOpenAiCompatible({ name: "fake", baseUrl: "http://127.0.0.1:1", apiKey: "test", model: "test" });
    for (invalid of [null, undefined, "", " ", false, -1, "inválido"]) {
      await assert.rejects(provider.transcribe(file), (error: unknown) => error instanceof Error && "code" in error && error.code === "E_OPENAI_RESPONSE");
    }
  });
});
