import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { resolveFfmpeg } from "@frankframes/producer";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { measureMedia } from "../src/studio-media.ts";

test("sondagem de áudio e vídeo respeita cancelamento já solicitado", async t => {
  const dir = await tempDir(t, "ff-media-abort-");
  const source = join(dir, "fonte-inexistente.mp4");
  const pair = await resolveFfmpeg();
  for (const kind of ["audio", "video"] as const) {
    await assert.rejects(measureMedia(pair.ffprobe, source, kind, AbortSignal.abort()), { name: "AbortError" });
  }
});
