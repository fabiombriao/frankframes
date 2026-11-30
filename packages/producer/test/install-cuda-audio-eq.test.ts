// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("instala helper com hash correto e não sobrescreve um existente", async t => {
  if (process.platform !== "win32" || process.arch !== "x64") return t.skip("instalação Windows x64");
  const dir = await tempDir(t, "ff-install-eq-"), source = join(dir, "source.exe"), home = join(dir, "home");
  const bytes = Buffer.from("binário de teste"); await writeFile(source, bytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const run = (hash: string) => spawnSync(process.execPath, [resolve("scripts/install-cuda-audio-eq.ts"), source, hash], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, FRANKFRAMES_HOME: home },
  });
  assert.notEqual(run("0".repeat(64)).status, 0);
  const installed = join(home, "audio", "cuda", "win64", "cuda-audio-eq.exe");
  assert.equal(run(digest).status, 0);
  assert.deepEqual(await readFile(installed), bytes);
  assert.notEqual(run(digest).status, 0);
  assert.deepEqual(await readFile(installed), bytes);
  assert.deepEqual(await readdir(join(home, "audio", "cuda", "win64")), ["cuda-audio-eq.exe"]);
});
