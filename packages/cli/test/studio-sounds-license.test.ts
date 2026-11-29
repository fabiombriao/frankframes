import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("painel de efeitos informa origem e limites da licença", async () => {
  const html = await readFile(new URL("../src/studio/index.html", import.meta.url), "utf8");
  const license = html.match(/<p id="soundLicense">([^<]+)<\/p>/)?.[1];
  assert.ok(license);
  assert.match(license, /sintetizados para FrankFrames/);
  assert.match(license, /uso livre, inclusive comercial, em vídeos produzidos com FrankFrames/i);
  assert.match(license, /nenhuma atribuição é exigida/);
  assert.match(license, /não ao código proprietário/);
});
