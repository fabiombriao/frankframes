import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("ajuda de atalhos não aciona comandos enquanto aberta", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-shortcuts-", async dir => {
    const entry = join(dir, "index.html");
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="24" data-duration="2"><div data-clip-id="a" data-start="0" data-duration="2">Teste</div></main>';
    await writeFile(entry, original);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.focus("#shortcutsButton");
      await page.keyboard.press("Space");
      assert.equal(await page.$eval("#shortcutsDialog", el => (el as HTMLDialogElement).open), true);
      await page.keyboard.press("KeyI");
      assert.doesNotMatch((await page.$eval("#rangeStatus", el => el.textContent)) ?? "", /Entrada: 0/);
      await page.keyboard.press("Escape");
      assert.equal(await page.$eval("#shortcutsDialog", el => (el as HTMLDialogElement).open), false);
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await browser.close(); await studio.close(); }
  });
});
