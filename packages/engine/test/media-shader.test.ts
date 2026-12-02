// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runUntilExit } from "../src/media.ts";

test("extração com shader distingue erro real de zero erros", async () => {
  const run=(message:string,customShader=true)=>runUntilExit(process.execPath,["-e",`process.stderr.write(${JSON.stringify(message)})`],{maxBuffer:1024*1024},customShader);
  await assert.doesNotReject(run("shaderc compile status success (0 errors, 0 warnings)\n"));
  await assert.rejects(run("shaderc compile status 'error' (2 errors)\n"),/correção de cor falhou/);
  await assert.rejects(run("Failed executing hook, disabling\n"),/correção de cor falhou/);
  await assert.doesNotReject(run("Failed executing hook, disabling\n",false));
});
