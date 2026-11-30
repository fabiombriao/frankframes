import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCefExecutable } from "../src/cef-render.ts";
import { probeVram } from "../src/render.ts";

test("helper antigo sem supervisor não anuncia CEF disponível", async (t) => {
  if (process.platform !== "win32" || process.arch !== "x64") return t.skip("helper CEF disponível apenas no Windows x64");
  const dir = await mkdtemp(join(tmpdir(), "ff-cef-discovery-"));
  const previous = process.env.FRANKFRAMES_CEF_EXE;
  try {
    const helper = join(dir, "ff-cef-probe.exe");
    const entry = join(dir, "index.html");
    await writeFile(helper, "fixture");
    await writeFile(entry, '<main data-composition-id="cef-discovery" data-width="64" data-height="64" data-fps="12" data-duration="1"></main>');
    process.env.FRANKFRAMES_CEF_EXE = helper;
    await assert.rejects(resolveCefExecutable(), /ff-cef-supervisor\.exe/);
    const result = await probeVram({ entry });
    assert.equal(result.available, false);
    assert.equal(result.cef, false);
    assert.match(result.reason!, /ff-cef-supervisor\.exe/);
    await writeFile(join(dir, "ff-cef-supervisor.exe"), "fixture");
    assert.equal(await resolveCefExecutable(), helper);
  } finally {
    if (previous === undefined) delete process.env.FRANKFRAMES_CEF_EXE; else process.env.FRANKFRAMES_CEF_EXE = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
