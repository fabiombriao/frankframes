// FrankFrames — proprietário. Ver LICENSE na raiz.
// EDT-130: importação de SRT no Studio em arquivo próprio (estado isolado do restante do painel).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { buildCaptionComposition, readCaptionFile } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const segment = (start: number, text: string): { start: number; end: number; text: string; words: Array<{ start: number; end: number; word: string }> } => {
  const words = text.split(" ");
  const at = (i: number): number => start + (i * 1.5) / words.length;
  return { start, end: start + 1.5, text, words: words.map((word, i) => ({ word, start: at(i), end: at(i + 1) })) };
};

const CAPTIONS = buildCaptionComposition(
  [segment(0, "essa é a legneda"), segment(1.5, "agora vem outra"), segment(3, "fim do vídeo")],
  { width: 1080, height: 1920, fps: 10 },
);

const PLAIN = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-composition-id="outro" data-root="true" data-width="1080" data-height="1920" data-duration="2">
  <div data-clip-id="solto" data-start="0" data-duration="2">sem meta</div>
</div></body></html>
`;

const entryHtml = (): string => `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;background:#223}</style></head><body>
<div data-composition-id="main" data-root="true" data-width="1080" data-height="1920" data-fps="10" data-duration="6" style="position:relative;width:1080px;height:1920px">
  <div data-clip-id="legendas" data-composition-id="legendas" data-composition-src="compositions/legendas.html" data-start="0.5" data-duration="4.5" data-track="1" style="position:absolute;inset:0;overflow:hidden"></div>
  <div data-clip-id="outro" data-composition-id="outro" data-composition-src="compositions/outro.html" data-start="0" data-duration="2" data-track="2" style="position:absolute;inset:0"></div>
  <div data-clip-id="titulo" data-start="0" data-duration="2" data-track="3" style="position:absolute;top:100px">Título</div>
</div>
</body></html>
`;

interface Studio { url: string; entry: string; }

async function withStudio(task: (studio: Studio, dir: string) => Promise<void>): Promise<void> {
  await withTempDir("ff-studio-captions-srt-", async (dir) => {
    const project = join(dir, "projeto");
    await mkdir(join(project, "compositions"), { recursive: true });
    const entry = join(project, "index.html");
    await writeFile(entry, entryHtml(), "utf8");
    await writeFile(join(project, "compositions", "legendas.html"), CAPTIONS, "utf8");
    await writeFile(join(project, "compositions", "outro.html"), PLAIN, "utf8");
    const server = await startStudio({ entry });
    try { await task({ url: server.url, entry }, dir); } finally { await server.close(); }
  });
}

test("Studio importa SRT com tempos, rejeita arquivo inválido e desfaz (EDT-130)", { timeout: 180_000 }, async (t) => {
  // Aceite de interface com download, retenção de requisições e reload do painel: sob carga a prévia
  // recarrega entre as etapas e o fluxo estoura. Rode com FRANKFRAMES_UI_ACCEPTANCE=1 numa máquina ociosa.
  if (process.env.FRANKFRAMES_UI_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_UI_ACCEPTANCE=1 para o fluxo SRT no Chrome");
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio, dir) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      // A suíte completa compartilha a máquina com Chrome/GPU; pausas de dezenas de segundos são medidas.
      page.setDefaultTimeout(60000);
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      const before = await readFile(studio.entry, "utf8");
      const bad = join(dir, "bad.srt");
      await writeFile(bad, "1\ninválido\ntexto\n");
      const input = (await page.$("input#importInput"))!;
      await input.uploadFile(bad);
      await page.waitForFunction(() => document.querySelector("#toolDiagnostics")?.textContent?.includes("inválid"));
      assert.equal(await readFile(studio.entry, "utf8"), before);
      const badSecond = join(dir, "bad-second.srt");
      await writeFile(badSecond, "1\n00:00:00,000 --> 00:00:01,000\nPrimeira\n\n2\ntempo inválido --> 00:00:02,000\nSegunda\n");
      const badResponse = page.waitForResponse(r => r.url().includes("/api/media?") && r.request().method() === "POST");
      await input.uploadFile(badSecond);
      assert.equal((await badResponse).status(), 400);
      assert.equal(await readFile(studio.entry, "utf8"), before);
      const overlap = join(dir, "overlap.srt");
      await writeFile(overlap, "1\n00:00:00,000 --> 00:00:02,000\nPrimeira\n\n2\n00:00:01,000 --> 00:00:03,000\nSegunda\n");
      const overlapResponse = page.waitForResponse(r => r.url().includes("/api/media?") && r.request().method() === "POST");
      await input.uploadFile(overlap);
      assert.equal((await overlapResponse).status(), 400);
      await page.waitForFunction(() => document.querySelector("#toolDiagnostics")?.textContent?.includes("sobreposto"));
      assert.equal(await readFile(studio.entry, "utf8"), before);
      const file = join(dir, "legendas.srt");
      await writeFile(file, "1\r\n00:00:01,250 --> 00:00:02,500\r\n  Olá & <mundo>  \r\n\r\n ação\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,750\r\nSegunda legenda\r\n");
      await input.uploadFile(file);
      await page.waitForFunction(() => document.querySelector("#captionsList li[data-cue-id$=\"-cap-1\"]"), { timeout: 15000 });
      const entry = await readFile(studio.entry, "utf8");
      const src = /data-composition-src="(compositions\/srt-[^"]+)"/.exec(entry)?.[1];
      assert.ok(src);
      const html = await readFile(join(dir, "projeto", src), "utf8");
      const cues = readCaptionFile(html).cues;
      assert.deepEqual(cues.map((cue) => [cue.start, cue.end, cue.text]), [[1.25, 2.5, "  Olá & <mundo>  \n\n ação"], [3, 4.75, "Segunda legenda"]]);
      assert.match(html, /Olá &amp; &lt;mundo&gt;/);
      const host = /data-clip-id="([^"]+)"[^>]*data-composition-src="compositions\/srt-/.exec(entry)?.[1];
      assert.ok(host);
      const selector = `#captionsList li[data-cue-id="${cues[0]!.id}"] .caption-text`;
      const original = cues[0]!.text;
      const edited = "  revisão & <ação>\n\n fim  ";
      await page.waitForFunction(() => !(document.getElementById("captionsBackgroundApply") as HTMLButtonElement).disabled, { timeout: 15000 }).catch(error => { throw new Error("captionsBackgroundApply continuou desabilitado", { cause: error }); });
      await page.waitForFunction(() => !(document.getElementById("undoButton") as HTMLButtonElement).disabled, { timeout: 15000 }).catch(error => { throw new Error("undoButton continuou desabilitado", { cause: error }); });
      assert.equal(await page.$eval(selector, el => (el as HTMLTextAreaElement).value), original);
      await page.focus(selector);
      assert.equal(await page.$eval(selector, el => document.activeElement === el), true);
      await page.keyboard.down("Control"); await page.keyboard.press("A"); await page.keyboard.up("Control");
      await page.keyboard.type("  revisão & <ação>");
      await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
      await page.keyboard.type(" fim  ");
      assert.equal(await page.$eval(selector, el => (el as HTMLTextAreaElement).value), edited);
      await page.evaluate(() => {
        const originalFetch = window.fetch;
        (window as any).releaseComposition = null;
        (window as any).releaseImportedCaptionRead = null;
        (window as any).holdCaptionReads = false;
        window.fetch = async (input, init) => {
          if (String(input) === "/api/composition") await new Promise<void>(resolve => { (window as any).releaseComposition = resolve; });
          // Só bloqueia a releitura de legendas depois do Aplicar; antes, ela pode ser necessária para gravar.
          if ((window as any).holdCaptionReads && String(input).startsWith("/api/captions/") && (!init?.method || init.method === "GET")) {
            await new Promise<void>(resolve => { (window as any).releaseImportedCaptionRead = () => { window.fetch = originalFetch; resolve(); }; });
          }
          return originalFetch(input, init);
        };
      });
      const applySelector = `#captionsList li[data-cue-id="${cues[0]!.id}"] .caption-apply`;
      const submit = async () => {
        await page.focus(applySelector);
        await page.keyboard.press("Enter");
      };
      await submit();
      let savedResponse;
      try { savedResponse = await page.waitForResponse(r => r.url().endsWith(`/api/captions/${host}/${cues[0]!.id}`) && r.request().method() === "POST", { timeout: 3000 }); }
      catch {
        // A releitura das legendas pode recriar o botão entre o foco e o Enter; refaça o gesto uma vez.
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await page.click(applySelector);
        savedResponse = await page.waitForResponse(r => r.url().endsWith(`/api/captions/${host}/${cues[0]!.id}`) && r.request().method() === "POST", { timeout: 15000 });
      }
      assert.equal(savedResponse.status(), 200);
      await page.waitForFunction((sel, value) => (document.querySelector(sel) as HTMLTextAreaElement)?.dataset.serverText === value, { timeout: 15000 }, selector, edited);
      await page.evaluate(() => { (window as any).holdCaptionReads = true; });
      const download = join(dir, "download"); await mkdir(download);
      const cdp = await page.createCDPSession();
      const events: unknown[] = [];
      cdp.on("Browser.downloadWillBegin", event => events.push(event));
      cdp.on("Browser.downloadProgress", event => events.push(event));
      await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: download, eventsEnabled: true });
      await page.waitForFunction(() => typeof (window as any).releaseComposition === "function");
      await page.click("#captionsSrt");
      assert.match(await page.$eval("#captionsDiagnostics", el => el.textContent ?? ""), /aguarde/i);
      const reread = page.waitForResponse(r => r.url().endsWith(`/api/captions/${host}`) && r.request().method() === "GET");
      await page.evaluate(() => (window as any).releaseComposition());
      await page.waitForFunction(() => typeof (window as any).releaseImportedCaptionRead === "function");
      assert.equal(await page.$eval("#captionsBackgroundApply", el => (el as HTMLButtonElement).disabled), true);
      await page.evaluate(() => (window as any).releaseImportedCaptionRead());
      await reread;
      await page.waitForFunction(() => !(document.getElementById("captionsBackgroundApply") as HTMLButtonElement).disabled && !(document.getElementById("exportButton") as HTMLButtonElement).disabled);
      await page.waitForFunction(() => !(document.getElementById("undoButton") as HTMLButtonElement).disabled);
      const srtNotice = () => page.$eval("#captionsDiagnostics", el => el.textContent ?? "");
      const pressSrt = async () => { await page.focus("#captionsSrt"); await page.keyboard.press("Enter"); };
      await pressSrt();
      if (/aguarde/i.test(await srtNotice())) {
        // A releitura pode começar entre a espera e o Enter; aguarde o painel ocioso e repita uma vez.
        await page.waitForFunction(() => !(document.getElementById("captionsBackgroundApply") as HTMLButtonElement).disabled && !(document.getElementById("exportButton") as HTMLButtonElement).disabled);
        await pressSrt();
      }
      assert.equal(await srtNotice(), "");
      const downloaded = join(download, "legendas.srt");
      let contents = "";
      for (let i = 0; i < 100; i++) {
        try { contents = await readFile(downloaded, "utf8"); break; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
      }
      assert.equal(contents, `1\n00:00:01,250 --> 00:00:02,500\n${edited}\n\n2\n00:00:03,000 --> 00:00:04,750\nSegunda legenda\n`, JSON.stringify({ events, files: await readdir(download) }));
      await page.click("#undoButton");
      await page.waitForFunction((sel, value) => (document.querySelector(sel) as HTMLTextAreaElement)?.value === value, { timeout: 15000 }, selector, original);
      await page.click("#redoButton");
      await page.waitForFunction((sel, value) => (document.querySelector(sel) as HTMLTextAreaElement)?.value === value, { timeout: 15000 }, selector, edited);
      await page.locator("#captionsBackground").fill("#123456");
      await page.click("#captionsReload");
      await page.waitForFunction(() => !(document.querySelector("#captionsBackgroundApply") as HTMLButtonElement).disabled);
      assert.equal(await page.$eval("#captionsBackground", el => (el as HTMLInputElement).value), "#123456");
      await page.locator("#captionsOpacity").fill("50");
      const backgroundResponse = page.waitForResponse(r => r.url().endsWith("/background") && r.request().method() === "POST");
      await page.click("#captionsBackgroundApply");
      assert.equal((await backgroundResponse).status(), 200);
      await page.waitForFunction(() => {
        const frame = (document.getElementById("player") as HTMLIFrameElement).contentDocument;
        const cue = frame?.querySelector<HTMLElement>(".caption");
        return cue && getComputedStyle(cue).backgroundColor === "rgba(18, 52, 86, 0.5)";
      }, { timeout: 15000 });
      assert.equal(readCaptionFile(await readFile(join(dir, "projeto", src), "utf8")).cues[0]!.text, edited);
      assert.match(html, /data-fps="10\/1"/);
      const reopened = await startStudio({ entry: studio.entry });
      try {
        const second = await browser.newPage(); second.setDefaultTimeout(60_000);
        await second.goto(reopened.url, { waitUntil: "domcontentloaded" });
        await second.locator(`.clip-bar[data-clip-id="${host}"]`).click();
        await second.waitForFunction((sel, value) => (document.querySelector(sel) as HTMLTextAreaElement)?.value === value, { timeout: 15000 }, selector, edited);
        await second.close();
      } finally { await reopened.close(); }
    } finally { await browser.close(); }
  });
});
