import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { resolveFfmpeg } from "@frankframes/producer";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { measureMedia } from "../src/studio-media.ts";
import { hashMedia } from "../src/studio-server.ts";

test("sondagem de áudio e vídeo respeita cancelamento já solicitado", async t => {
  const dir = await tempDir(t, "ff-media-abort-");
  const source = join(dir, "fonte-inexistente.mp4");
  const pair = await resolveFfmpeg();
  for (const kind of ["audio", "video"] as const) {
    await assert.rejects(measureMedia(pair.ffprobe, source, kind, AbortSignal.abort()), { name: "AbortError" });
  }
});

test("leitura de integridade não continua após cancelamento", async t => {
  const dir = await tempDir(t, "ff-hash-abort-");
  const source = join(dir, "fonte.bin");
  await writeFile(source, "conteúdo de teste");
  await assert.rejects(hashMedia(source, AbortSignal.abort()), { name: "AbortError" });
});
