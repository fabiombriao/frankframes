import { test } from "node:test";
import assert from "node:assert/strict";
import { cefStatus } from "../src/cef-status.ts";
import { spawnSync } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../../scripts/test-support/temp.ts";

test("doctor distingue helper CEF ausente, atualizado, antigo e falha de verificação", async () => {
  assert.match(await cefStatus(undefined, async () => { throw new Error("não deve executar"); }), /não instalado/);
  assert.match(await cefStatus("helper", async () => true), /cache isolado.*GPU.*não verificada/);
  assert.match(await cefStatus("helper", async () => false), /desatualizado.*reconstrua/i);
  assert.match(await cefStatus("helper", async () => { throw new Error("falha de teste"); }), /não foi possível verificar.*falha de teste/);
});

test("doctor e setup avisam quando o helper CEF não isola cache", {timeout:30000}, async t => {
  if (process.platform !== "win32" || process.arch !== "x64") return t.skip("helper CEF integrado apenas no Windows x64");
  const dir=await tempDir(t,"ff-cef-status-"), helper=join(dir,"helper.cjs");
  await copyFile(process.execPath,join(dir,"ff-cef-supervisor.exe"));
  await writeFile(helper,"process.stdout.write('FF_CEF_MARKER_RGB24_V1\\n');\n");
  const cli=fileURLToPath(new URL("../src/cli.ts",import.meta.url));
  for(const args of [["doctor"],["setup","--check"]]) {
    const result=spawnSync(process.execPath,[cli,...args],{env:{...process.env,FRANKFRAMES_CEF_EXE:helper},encoding:"utf8",timeout:20000,windowsHide:true});
    assert.equal(result.error,undefined,String(result.error));
    assert.match(result.stdout,/cef\s+desatualizado[^\n]*reconstrua/i,`${result.stdout}\n${result.stderr}`);
  }
});
