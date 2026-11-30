// FrankFrames — proprietário. Ver LICENSE na raiz.
// Protótipos locais de descoberta, fora das rotas de produção do Studio.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadComposition } from "@frankframes/contract";
import { resolveChrome } from "@frankframes/engine";
import { withTempDir } from "../test-support/temp.ts";
import { startStudio } from "../../packages/cli/src/studio-server.ts";

const original = '<main data-composition-id="review" data-width="1920" data-height="1080" data-duration="10" data-fps="30"></main>';

function reviewPrototype(revision, startFrame, frameCount, fps) {
  const shares = new Map();
  const comments = [];
  const grant = role => {
    const token = randomUUID();
    shares.set(token, role);
    return token;
  };
  const requireAccess = token => {
    const role = shares.get(token);
    if (!role) throw new Error("acesso revogado ou desconhecido");
    return role;
  };
  return {
    grant,
    revoke: token => shares.delete(token),
    list(token) {
      requireAccess(token);
      return structuredClone(comments);
    },
    comment(token, frame, text) {
      if (requireAccess(token) !== "reviewer") throw new Error("sem permissão de comentário");
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= frameCount) throw new Error("quadro fora do trecho");
      comments.push({ revision, frame: startFrame + frame, fps, text });
    },
  };
}

test("EDT-155: autorização, revisão fixada por quadro, revogação e reabertura offline", async () => {
  await withTempDir("ff-review-spike-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, original);
    const review = reviewPrototype("versão-exportada", 270, 75, 30);
    const reviewer = review.grant("reviewer");
    const reader = review.grant("viewer");
    const secondReview = reviewPrototype("outra-versão", 0, 75, 30);
    assert.throws(() => secondReview.list(reviewer), /desconhecido/);
    assert.throws(() => review.comment(reader, 24, "Somente leitura"), /sem permissão/);
    assert.throws(() => review.comment(reviewer, 75, "Após o fim"), /fora do trecho/);
    review.comment(reviewer, 24, "Conferir a entrada da legenda");
    assert.deepEqual(review.list(reader), [{ revision: "versão-exportada", frame: 294, fps: 30, text: "Conferir a entrada da legenda" }]);
    review.revoke(reviewer);
    assert.throws(() => review.list(reviewer), /revogado/);
    assert.throws(() => review.comment(reviewer, 25, "Comentário tardio"), /revogado/);
    assert.equal(review.list(reader).length, 1);
    const offline = await readFile(entry, "utf8");
    assert.equal(offline, original);
    assert.equal(loadComposition(offline).id, "review");
  });
});

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const consent = { reference: "fixture-original-de-teste", use: "composição local" };
const result = { state: "complete", image, provider: "simulador-local", job: "teste-01" };

async function requestGeneration(provider, authorization, signal) {
  signal.throwIfAborted();
  if (authorization?.reference !== consent.reference || authorization?.use !== consent.use) {
    throw new Error("autorização da amostra ausente");
  }
  const result = await provider({ signal });
  signal.throwIfAborted();
  if (result.state !== "complete" || !(result.image instanceof Uint8Array) || !result.image.length) {
    throw new Error("resultado incompleto");
  }
  return { image: result.image, provenance: { provider: result.provider, job: result.job, consent: authorization.reference } };
}

test("EDT-156: falha, resultado parcial e resposta após cancelamento deixam o projeto intacto", async () => {
  await withTempDir("ff-generation-spike-", async dir => {
    const entry = join(dir, "index.html");
    const assets = join(dir, "assets");
    await mkdir(assets);
    await writeFile(entry, original);
    const abort = new AbortController();
    await assert.rejects(requestGeneration(() => assert.fail("provedor recebeu material sem autorização"), null, abort.signal), /autorização/);
    await assert.rejects(requestGeneration(() => { throw new Error("HTTP 503 simulado"); }, consent, abort.signal), /503/);
    await assert.rejects(requestGeneration(() => ({ ...result, state: "partial" }), consent, abort.signal), /incompleto/);
    const waiting = Promise.withResolvers();
    const pending = requestGeneration(({ signal }) => {
      assert.equal(signal, abort.signal);
      return waiting.promise;
    }, consent, abort.signal);
    abort.abort();
    waiting.resolve(result);
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(await readFile(entry, "utf8"), original);
    assert.deepEqual(await readdir(assets), []);
  });
});

test("EDT-156: amostra autorizada fica em revisão e entra como novo clipe com desfazer", async t => {
  if (!await resolveChrome().catch(() => null)) return t.skip("Chrome indisponível");
  await withTempDir("ff-generation-apply-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, original);
    const candidate = await requestGeneration(() => result, consent, new AbortController().signal);
    assert.deepEqual(candidate.provenance, { provider: "simulador-local", job: "teste-01", consent: consent.reference });
    assert.equal(await readFile(entry, "utf8"), original);
    const studio = await startStudio({ entry });
    try {
      const saved = await fetch(new URL("/api/media?name=proposta.png&start=1", studio.url), {
        method: "POST", body: candidate.image,
      });
      const response = await saved.json();
      assert.equal(saved.status, 200, JSON.stringify(response));
      assert.deepEqual(await readFile(join(dir, response.src)), image);
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips.length, 1);
      const undo = await fetch(new URL("/api/undo", studio.url), {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      assert.equal(undo.status, 200, await undo.text());
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await studio.close(); }
  });
});
