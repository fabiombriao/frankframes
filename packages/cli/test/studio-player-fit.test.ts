// FrankFrames — proprietário. Ver LICENSE na raiz.
// Player do Studio segue a raiz (EDT-87): o viewport do iframe é `data-width` × `data-height`, escalado sem cortar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { startStudio } from "../src/studio-server.ts";
import { runInit } from "../src/onboarding.ts";
import { fitPlayerBox, playerViewport } from "../src/studio/player-fit.js";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

test("EDT-87: playerViewport lê a raiz e cai no padrão do render só no que falta", () => {
  assert.deepEqual(playerViewport({ width: 1080, height: 1920 }), { width: 1080, height: 1920 });
  assert.deepEqual(playerViewport({ width: 1080 }), { width: 1080, height: 1080 });
  assert.deepEqual(playerViewport({}), { width: 1920, height: 1080 });
  assert.deepEqual(playerViewport(null), { width: 1920, height: 1080 });
  assert.deepEqual(playerViewport({ width: 0, height: -5 }), { width: 1920, height: 1080 });
});

test("EDT-87: fitPlayerBox usa uma escala só, centraliza e não corta nem estica", () => {
  // Bloco vertical num painel largo: a altura manda; sobra espaço dos lados (era o defeito: quadro fixo em 16:9).
  const vertical = fitPlayerBox({ width: 700, height: 540 }, { width: 1080, height: 1920 });
  assert.equal(vertical.scale, 540 / 1920);
  assert.equal(vertical.frameHeight, 540);
  assert.ok(Math.abs(vertical.frameWidth / vertical.frameHeight - 9 / 16) < 1e-9, "proporção da raiz");
  assert.equal(vertical.top, 0);
  assert.ok(Math.abs(vertical.left - (700 - vertical.frameWidth) / 2) < 1e-9);

  // Horizontal num painel alto: a largura manda.
  const wide = fitPlayerBox({ width: 400, height: 900 }, { width: 1920, height: 1080 });
  assert.equal(wide.scale, 400 / 1920);
  assert.equal(wide.frameWidth, 400);
  assert.ok(Math.abs(wide.top - (900 - wide.frameHeight) / 2) < 1e-9);

  // Nunca passa do espaço livre.
  for (const [w, h] of [[1920, 1080], [1080, 1920], [1080, 1080], [3840, 2160]] as const) {
    const box = fitPlayerBox({ width: 733, height: 417 }, { width: w, height: h });
    assert.ok(box.frameWidth <= 733 + 1e-9 && box.frameHeight <= 417 + 1e-9, `${w}x${h} cabe`);
    assert.ok(box.left >= -1e-9 && box.top >= -1e-9);
  }

  assert.throws(() => fitPlayerBox({ width: 0, height: 100 }, { width: 1920, height: 1080 }), /espaço do player inválido/);
  assert.throws(() => fitPlayerBox({ width: 100, height: 100 }, { width: 0, height: 1080 }), /viewport do player inválido/);
});

test("EDT-87: o servidor do Studio serve /player-fit.js e o app o importa", () =>
  withTempDir("ff-studio-fit-serve-", async (dir) => {
    await runInit(dir);
    const server = await startStudio({ entry: join(dir, "index.html") });
    try {
      const served = await fetch(`${server.url}player-fit.js`);
      assert.equal(served.status, 200);
      assert.match(served.headers.get("content-type") ?? "", /javascript/);
      assert.match(await served.text(), /export function fitPlayerBox/);
      assert.match(await (await fetch(`${server.url}app.js`)).text(), /from "\/player-fit\.js"/);
    } finally {
      await server.close();
    }
  }));

test("EDT-87: o init não fixa o #stage em CSS: o tamanho vem da raiz", () =>
  withTempDir("ff-init-stage-", async (dir) => {
    const target = join(dir, "novo");
    await runInit(target);
    const html = await readFile(join(target, "index.html"), "utf8");
    const rule = /#stage\s*\{([^}]*)\}/.exec(html);
    assert.ok(rule, "o starter define #stage");
    assert.doesNotMatch(rule[1] as string, /\b(width|height)\s*:\s*\d+px/, "largura/altura em px criaria uma segunda fonte de tamanho");
    assert.match(rule[1] as string, /width:\s*100vw/);
    assert.match(rule[1] as string, /height:\s*100vh/);
  }));

test("EDT-87: com um bloco vertical o iframe tem o viewport 1080x1920 e o quadro, a proporção da raiz", async (t) => {
  try {
    await resolveChrome();
  } catch (error) {
    t.skip(`Chrome indisponível: ${(error as Error).message}`);
    return;
  }
  await withTempDir("ff-studio-fit-", async (dir) => {
    const blockDir = join(ROOT, "catalog", "blocks", "vertical-lower-third");
    const entry = join(dir, "index.html");
    await mkdir(dir, { recursive: true });
    await copyFile(join(blockDir, "index.html"), entry);
    const server = await startStudio({ entry });
    const chrome = await resolveChrome();
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url, { waitUntil: "domcontentloaded" });
      const read = (): Promise<{ iframeW: number; iframeH: number; frameW: number; frameH: number; panelW: number; panelH: number; left: number; top: number }> =>
        page.evaluate(() => {
          const frame = document.getElementById("playerFrame") as HTMLElement;
          const iframe = document.getElementById("player") as HTMLIFrameElement;
          const panel = document.getElementById("playerPanel") as HTMLElement;
          const f = frame.getBoundingClientRect();
          const p = panel.getBoundingClientRect();
          return {
            iframeW: iframe.offsetWidth,
            iframeH: iframe.offsetHeight,
            frameW: f.width,
            frameH: f.height,
            panelW: p.width,
            panelH: p.height,
            left: f.left - p.left,
            top: f.top - p.top,
          };
        });
      await page.waitForFunction(() => (document.getElementById("player") as HTMLIFrameElement).offsetWidth === 1080, { timeout: 15_000 });
      const vertical = await read();
      assert.equal(vertical.iframeW, 1080, "viewport do iframe = data-width");
      assert.equal(vertical.iframeH, 1920, "viewport do iframe = data-height");
      assert.ok(Math.abs(vertical.frameW / vertical.frameH - 1080 / 1920) < 0.01, `quadro na proporção da raiz: ${vertical.frameW}x${vertical.frameH}`);
      assert.ok(vertical.frameW <= vertical.panelW && vertical.frameH <= vertical.panelH, "cabe no painel sem corte");
      assert.ok(vertical.left >= 0 && vertical.top >= 0);

      // Editar a raiz pelo inspetor de Composição muda o player na hora, sem recarregar a página.
      assert.match(await readFile(entry, "utf8"), /data-width="1080" data-height="1920"/);
      await page.click("#compositionButton");
      await page.$eval("#compWidth", (input) => {
        (input as HTMLInputElement).value = "1920";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.$eval("#compHeight", (input) => {
        (input as HTMLInputElement).value = "1080";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.click("#compositionApply");
      await page.waitForFunction(() => (document.getElementById("player") as HTMLIFrameElement).offsetWidth === 1920, { timeout: 15_000 });
      const wide = await read();
      assert.equal(wide.iframeH, 1080);
      assert.ok(Math.abs(wide.frameW / wide.frameH - 16 / 9) < 0.01, `quadro 16:9: ${wide.frameW}x${wide.frameH}`);
    } finally {
      await browser.close();
      await server.close();
    }
  });
});

test("Studio: clique busca o quadro, preview alterna play e texto autoral mantém o HTML", { timeout: 60_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (chrome === null) {
    t.skip("Chrome indisponível");
    return;
  }
  await withTempDir("ff-studio-interactions-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = '<!doctype html><html lang="pt-BR"><body style="margin:0">' +
      '<main data-composition-id="interacoes" data-width="1080" data-height="1920" data-fps="30" data-duration="12">' +
      '<h1 data-clip-id="gancho" data-start="1" data-duration="4" style="position:absolute">' +
      'Antes de<br><em data-clip-id="destaque">contratar alguém…</em></h1></main></body></html>';
    await writeFile(entry, original);
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url);
      const frame = await (await page.waitForSelector("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForSelector("[data-ff-scrub]");
      await page.waitForSelector('.clip-bar[data-clip-id="gancho"]');
      const clickAt = async (seconds: number, selector: string) => {
        const { x, y, frameIndex } = await page.evaluate((time, target) => {
          const ruler = document.getElementById("ruler")!.getBoundingClientRect();
          const box = document.querySelector(target)!.getBoundingClientRect();
          const x = Math.round(ruler.left + (time / 12) * ruler.width);
          return { x, y: box.top + box.height / 2, frameIndex: Math.round((x - ruler.left) * 360 / ruler.width) };
        }, seconds, selector);
        await page.mouse.click(x, y);
        await frame.waitForFunction((index) =>
          (document.querySelector("[data-ff-scrub]") as HTMLInputElement).value === String(index), {}, frameIndex);
        await page.waitForFunction((index) => {
          const ruler = document.getElementById("ruler")!.getBoundingClientRect();
          const playhead = document.getElementById("playhead")!;
          return Math.abs(parseFloat(playhead.style.left) - ruler.width * index / 360) < 0.1;
        }, {}, frameIndex);
      };
      await clickAt(8, "#ruler");
      await clickAt(7, ".timeline-row .lane");
      await page.click("#zoomIn");
      await page.click("#zoomIn");
      await page.$eval("#timelineScroll", (element) => { element.scrollLeft = 210; });
      assert.ok(await page.$eval("#timelineScroll", (element) => element.scrollLeft) > 0);
      await clickAt(3, '.clip-bar[data-clip-id="gancho"]');
      assert.equal(await page.$eval("#clipId", (element) => element.textContent), "gancho");

      const frameBox = await (await page.$("#playerFrame"))!.boundingBox();
      assert.ok(frameBox);
      const toggleOnImage = () => page.mouse.click(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
      await toggleOnImage();
      await frame.waitForFunction(() => document.querySelector("[data-ff-play]")?.textContent === "pause");
      await toggleOnImage();
      await frame.waitForFunction(() => document.querySelector("[data-ff-play]")?.textContent === "play");

      const values = await page.$$eval("#clipTextFields textarea", (fields) => fields.map((field) => field.value));
      assert.deepEqual(values, ["Antes de", "contratar alguém…"]);
      await page.$eval('[data-text-part="1"]', (field) => {
        (field as HTMLTextAreaElement).value = "montar uma equipe & crescer <agora>";
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.click("#applyButton");
      await frame.waitForFunction(() =>
        document.querySelector('[data-clip-id="gancho"] em')?.textContent === "montar uma equipe & crescer <agora>");
      assert.equal(await readFile(entry, "utf8"), original.replace("contratar alguém…", "montar uma equipe &amp; crescer &lt;agora&gt;"));
      await page.locator("#undoButton").click();
      await frame.waitForFunction(() => document.querySelector('[data-clip-id="gancho"] em')?.textContent === "contratar alguém…");
      assert.equal(await readFile(entry, "utf8"), original);
    } finally {
      await browser.close();
      await server.close();
    }
  });
});


test("EDT-128: painéis e avanço por quadro em telas estreitas", { timeout: 60_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) { t.skip("Chrome indisponível"); return; }
  await withTempDir("ff-responsive-", async (dir) => {
    await runInit(dir);
    const server = await startStudio({ entry: join(dir, "index.html") });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      for (const width of [1440, 980, 430]) {
        await page.setViewport({ width, height: 900 });
        await page.goto(server.url);
        const frame = await (await page.waitForSelector("#player"))!.contentFrame();
        assert.ok(frame);
        await frame.waitForSelector("[data-ff-scrub]");
        await page.click("#frameNext");
        await frame.waitForFunction(() => (document.querySelector("[data-ff-scrub]") as HTMLInputElement).value === "1");
        await page.waitForFunction(() => (document.getElementById("timecode") as HTMLInputElement).value === "00:00:00:01");
        await page.click("#framePrev");
        await frame.waitForFunction(() => (document.querySelector("[data-ff-scrub]") as HTMLInputElement).value === "0");
        await page.keyboard.press("ArrowRight");
        await frame.waitForFunction(() => (document.querySelector("[data-ff-scrub]") as HTMLInputElement).value === "1");
        await page.keyboard.press("ArrowLeft");
        await frame.waitForFunction(() => (document.querySelector("[data-ff-scrub]") as HTMLInputElement).value === "0");
        await page.click("#libraryButton");
        await page.waitForSelector("#libraryPanel", { visible: true });
        assert.ok(await page.$eval("#libraryPanel", (el) => el.getBoundingClientRect().right <= innerWidth));
        await page.click("#libraryButton");
        for (const [panel, selector] of [["inspector", ".inspector-panel"], ["blocks", ".blocks-panel"], ["timeline", ".timeline-panel"]]) {
          if (width <= 1120) await page.click(`[data-panel="${panel}"]`);
          assert.ok(await page.$eval(selector!, (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth && r.height > 0; }));
        }
      }
    } finally { await browser.close(); await server.close(); }
  });
});


test("EDT-128: busca exata após zoom e rolagem em três larguras", { timeout: 60_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) { t.skip("Chrome indisponível"); return; }
  await withTempDir("ff-responsive-seek-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = `<!doctype html><html><body><main data-composition-id="antigo" data-width="1080" data-height="1920" data-fps="30" data-duration="12">
      <div data-clip-id="clip" data-start="1" data-duration="4">Antigo</div>
      <output id="quadro">0</output><script>
        function showFrame(ms) { document.getElementById("quadro").textContent = String(Math.round(ms * 30 / 1000)); requestAnimationFrame(showFrame); }
        requestAnimationFrame(showFrame);
      </script>
    </main></body></html>`;
    await writeFile(entry, original);
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      for (const width of [1440, 980, 430]) {
        await page.setViewport({ width, height: 900 });
        await page.goto(server.url);
        const frame = await (await page.waitForSelector("#player"))!.contentFrame();
        assert.ok(frame);
        await frame.waitForSelector("[data-ff-scrub]");
        await page.waitForSelector('.clip-bar[data-clip-id="clip"]');
        if (width <= 1120) await page.click('[data-panel="timeline"]');
        await page.waitForFunction(() => document.querySelector("#timelineScroll")!.clientWidth > 0);
        await page.click("#zoomIn");
        await page.click("#zoomIn");
        const geometry = await page.$eval("#timelineScroll", (el) => {
          el.scrollLeft = el.scrollWidth;
          const scroll = el.scrollLeft;
          const r = document.getElementById("ruler")!.getBoundingClientRect();
          const viewport = el.getBoundingClientRect();
          const x = Math.round((Math.max(r.left, viewport.left + 125) + Math.min(r.right, viewport.right)) / 2);
          return { scroll, x, y: r.top + r.height / 2, expected: Math.round((x - r.left) * 360 / r.width) };
        });
        assert.ok(geometry.scroll > 0, `rolagem em ${width}px`);
        await page.mouse.click(geometry.x, geometry.y);
        // O iframe oculto pode limitar requestAnimationFrame; consulte por tempo, não por pintura.
        await frame.waitForFunction((index) => (document.querySelector("[data-ff-scrub]") as HTMLInputElement).value === String(index), { timeout: 5000, polling: 50 }, geometry.expected);
        assert.equal(await frame.$eval("#quadro", (output) => output.textContent), String(geometry.expected));
        await page.waitForFunction((index) => Math.abs(parseFloat(document.getElementById("playhead")!.style.left) - document.getElementById("ruler")!.getBoundingClientRect().width * index / 360) < 0.1, { timeout: 5000 }, geometry.expected);
        assert.equal(await page.$eval("#timelineScroll", (el) => el.scrollLeft), geometry.scroll);
      }
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await browser.close(); await server.close(); }
  });
});

test("EDT-128: clique no clipe busca quadro fracionário após zoom e rolagem", {timeout:60000}, async t=>{
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip("Chrome indisponível");
  await withTempDir("ff-clip-seek-fractional-",async dir=>{
    const entry=join(dir,"index.html"),original='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30000/1001" data-duration="12"><div data-clip-id="clip" data-start="1" data-duration="10">Teste</div><output id="quadro">0</output><script>function showFrame(ms){document.getElementById("quadro").textContent=String(Math.round(ms*30000/1001/1000));requestAnimationFrame(showFrame)}requestAnimationFrame(showFrame)</script></main>';
    await writeFile(entry,original);const server=await startStudio({entry,rememberProject:false});
    const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox"]});
    try{
      const page=await browser.newPage(); page.setDefaultTimeout(60_000);
      for(const width of [1440,980,430]){
        await page.setViewport({width,height:900});await page.goto(server.url);
        const frame=await (await page.waitForSelector("#player"))!.contentFrame();assert.ok(frame);await frame.waitForSelector("[data-ff-scrub]");
        await page.waitForSelector('.clip-bar[data-clip-id="clip"]');if(width<=1120)await page.click('[data-panel="timeline"]');
        await page.click("#zoomIn");await page.click("#zoomIn");
        const geometry=await page.$eval("#timelineScroll",el=>{
          el.scrollLeft=(el.scrollWidth-el.clientWidth)*0.4;
          const view=el.getBoundingClientRect(),r=document.getElementById("ruler")!.getBoundingClientRect(),bar=document.querySelector('.clip-bar[data-clip-id="clip"]')!.getBoundingClientRect();
          const left=Math.max(bar.left+12,view.left+125),right=Math.min(bar.right-12,view.right-5);
          const points=[0.3,0.7].map(p=>{const x=Math.round(left+(right-left)*p);return {x,expected:Math.round((x-r.left)/r.width*12*30000/1001)};});
          return {scroll:el.scrollLeft,y:bar.top+bar.height/2,left,right,points};
        });
        assert.ok(geometry.scroll>0&&geometry.right>geometry.left,JSON.stringify({width,...geometry}));
        for(const point of geometry.points){
          await page.mouse.click(point.x,geometry.y);
          await frame.waitForFunction(index=>(document.querySelector('[data-ff-scrub]') as HTMLInputElement).value===String(index),{timeout:5000,polling:50},point.expected);
          await frame.waitForFunction(index=>document.getElementById('quadro')?.textContent===String(index),{timeout:5000,polling:50},point.expected);
          await page.waitForFunction(index=>Math.abs(parseFloat(document.getElementById('playhead')!.style.left)-document.getElementById('ruler')!.getBoundingClientRect().width*index/(12*30000/1001))<0.2,{timeout:5000},point.expected);
        }
        assert.equal(await page.$eval("#timelineScroll",el=>el.scrollLeft),geometry.scroll);
      }
      assert.equal(await readFile(entry,"utf8"),original);
    }finally{await browser.close();await server.close();}
  });
});

test("EDT-136: ganho em dB e papel são gravados pelo inspetor real", async (t) => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-studio-gain-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<!doctype html><html><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><div data-clip-id="clip" data-start="0" data-duration="3" data-volume="0.3333333">Teste</div></main></body></html>');
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="clip"]');
      await page.click('.clip-bar[data-clip-id="clip"]');
      await page.waitForSelector('#fieldGainDb', { visible: true });
      await page.click('#fieldGainDb');
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.type('#fieldGainDb', '-6');
      await page.select('#fieldRole', 'music');
      assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#inspector input')).filter((e) => !(e as HTMLInputElement).validity.valid).map((e) => [e.id, (e as HTMLInputElement).value])), []);
      const response = page.waitForResponse((r) => r.url().includes('/api/clips/clip') && r.request().method() === 'POST');
      await page.click('#applyButton');
      assert.equal((await response).status(), 200);
      await page.waitForFunction(() => !document.querySelector('#applyButton')?.hasAttribute('disabled'));
      const html = await readFile(entry, 'utf8');
      assert.match(html, /data-audio-role="music"/);
      const gain = Number(/data-volume="([^"]+)"/.exec(html)?.[1]);
      assert.ok(Math.abs(gain - 10 ** (-6 / 20)) < 1e-12);
    } finally { await browser.close(); await server.close(); }
  });
});

test("EDT-120: exclusão múltipla preserva demais clips e Ctrl+Z restaura", { timeout: 60_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) { t.skip("Chrome indisponível"); return; }
  await withTempDir("ff-studio-multiselect-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<!doctype html><html><body><main data-composition-id="teste" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="2">A</div><div data-clip-id="b" data-start="4" data-duration="2">B</div><div data-clip-id="c" data-start="7" data-duration="2">C</div></main></body></html>');
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1280, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url);
      await page.waitForSelector('.clip-bar[data-clip-id="b"]');
      const selected = () => page.$$eval('.clip-bar.is-selected', bars => bars.map(bar => (bar as HTMLElement).dataset.clipId).sort());
      await page.click('.clip-bar[data-clip-id="a"]');
      assert.deepEqual(await selected(), ["a"]);
      await page.keyboard.down("Control");
      await page.click('.clip-bar[data-clip-id="b"]');
      await page.keyboard.up("Control");
      assert.deepEqual(await selected(), ["a", "b"]);
      const frame = await (await page.$("#player"))!.contentFrame();
      assert.ok(frame);
      await frame.waitForFunction(() => Number((document.querySelector('[data-ff-scrub]') as HTMLInputElement)?.value) >= 120);
      await page.keyboard.down("Control");
      await page.click('.clip-bar[data-clip-id="a"]');
      await page.keyboard.up("Control");
      assert.deepEqual(await selected(), ["b"]);
      await page.click('.clip-bar[data-clip-id="a"]');
      await page.keyboard.down("Control");
      await page.click('.clip-bar[data-clip-id="b"]');
      await page.keyboard.up("Control");
      await page.keyboard.press("Escape");
      assert.deepEqual(await selected(), []);
      await page.click('.clip-bar[data-clip-id="a"]');
      await page.keyboard.down("Control");
      await page.click('.clip-bar[data-clip-id="b"]');
      await page.keyboard.up("Control");
      await page.keyboard.press("Delete");
      await page.waitForFunction(() => !document.querySelector('.clip-bar[data-clip-id="b"]'));
      assert.equal(await page.$('.clip-bar[data-clip-id="a"]'), null);
      assert.ok(await page.$('.clip-bar[data-clip-id="c"]'));
      await page.keyboard.down("Control");
      await page.keyboard.press("z");
      await page.keyboard.up("Control");
      await page.waitForSelector('.clip-bar[data-clip-id="a"]');
      assert.ok(await page.$('.clip-bar[data-clip-id="b"]'));
    } finally { await browser.close(); await server.close(); }
  });
});


test("EDT-136: fades no inspetor, validação, histórico e reabertura", { timeout: 60_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) { t.skip("Chrome indisponível"); return; }
  await withTempDir("ff-fade-ui-", async (dir) => {
    const entry = join(dir, "index.html");
    const original = '<!doctype html><html><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="clip" src="a.wav" data-start="0" data-duration="3" data-fade-in="0.2"></audio></main></body></html>';
    await writeFile(entry, original);
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(server.url);
      await page.waitForSelector('.clip-bar[data-clip-id="clip"]');
      await page.click('.clip-bar[data-clip-id="clip"]');
      assert.match(await page.$eval("label:has(#fieldFadeIn)", el => el.textContent ?? ""), /entrada do áudio/);
      assert.match(await page.$eval("label:has(#fieldFadeOut)", el => el.textContent ?? ""), /saída do áudio/);
      const set = async (id: string, value: string) => { await page.$eval(id, (el, v) => { const input = el as HTMLInputElement; input.value = v; input.dispatchEvent(new Event("input", { bubbles: true })); }, value); };
      await set("#fieldFadeOut", "-1");
      assert.equal(await page.$eval("#fieldFadeOut", el => (el as HTMLInputElement).validity.valid), false);
      await set("#fieldFadeOut", "4");
      assert.equal(await page.$eval("#fadeWarning", el => (el as HTMLElement).hidden), false);
      const saved = page.waitForResponse(r => r.url().includes('/api/clips/clip') && r.request().method() === 'POST');
      await page.click("#applyButton");
      assert.equal((await saved).status(), 200);
      await page.waitForFunction(() => !document.querySelector('#applyButton')?.hasAttribute('disabled'));
      assert.match(await readFile(entry, "utf8"), /data-fade-out="4"/);
      await page.reload();
      await page.waitForSelector('.clip-bar[data-clip-id="clip"]');
      await page.click('.clip-bar[data-clip-id="clip"]');
      assert.equal(await page.$eval("#fieldFadeOut", el => (el as HTMLInputElement).value), "4");
      assert.equal(await page.$eval("#fadeWarning", el => (el as HTMLElement).hidden), false);
      await page.waitForSelector("#undoButton:not([disabled])");
      await page.click("#undoButton");
      await page.waitForFunction(() => (document.querySelector('#fieldFadeOut') as HTMLInputElement)?.value === "");
      assert.doesNotMatch(await readFile(entry, "utf8"), /data-fade-out=/);
    } finally { await browser.close(); await server.close(); }
  });
});


test("Studio descarta composição antiga que chega depois de desfazer fade", { timeout: 60_000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) { t.skip("Chrome indisponível"); return; }
  await withTempDir("ff-fade-race-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<!doctype html><html><body><main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><audio data-clip-id="clip" src="a.wav" data-start="0" data-duration="3"></audio></main></body></html>');
    const server = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.evaluateOnNewDocument(() => {
        const w = window as any;
        const originalFetch = window.fetch;
        w.holdComposition = false;
        w.compositionHeld = new Promise<void>(resolve => { w.notifyHeld = resolve; });
        w.releaseComposition = new Promise<void>(resolve => { w.releaseHeld = resolve; });
        w.compositionDelivered = new Promise<void>(resolve => { w.notifyDelivered = resolve; });
        window.fetch = async (...args) => {
          const response = await originalFetch(...args);
          if (w.holdComposition && String(args[0]) === "/api/composition") {
            w.holdComposition = false;
            w.notifyHeld();
            await w.releaseComposition;
            const text = response.text.bind(response);
            response.text = async () => { const value = await text(); w.notifyDelivered(); return value; };
          }
          return response;
        };
        const OriginalEventSource = window.EventSource;
        window.EventSource = class extends OriginalEventSource {
          constructor(url: string | URL, options?: EventSourceInit) { super(url, options); w.studioEvents = this; }
        } as typeof EventSource;
      });
      await page.goto(server.url);
      await page.waitForSelector('.clip-bar[data-clip-id="clip"]');
      await page.click('.clip-bar[data-clip-id="clip"]');
      await page.$eval("#fieldFadeOut", el => { const input = el as HTMLInputElement; input.value = "1"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      const saved = page.waitForResponse(r => r.url().includes("/api/clips/clip") && r.request().method() === "POST");
      await page.click("#applyButton");
      await saved;
      await page.waitForSelector("#applyButton:not([disabled])");
      await page.waitForSelector("#undoButton:not([disabled])");
      await page.evaluate(() => { const w = window as any; w.holdComposition = true; w.studioEvents.dispatchEvent(new Event("change")); });
      await page.evaluate(() => (window as any).compositionHeld);
      await page.waitForSelector("#undoButton:not([disabled])");
      const undone = page.waitForResponse(r => r.url().endsWith("/api/undo") && r.request().method() === "POST");
      await page.click("#undoButton");
      assert.equal((await undone).status(), 200);
      await page.waitForFunction(() => (document.querySelector('#fieldFadeOut') as HTMLInputElement)?.value === "");
      await page.evaluate(async () => { const w = window as any; w.releaseHeld(); await w.compositionDelivered; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
      assert.equal(await page.$eval("#fieldFadeOut", el => (el as HTMLInputElement).value), "");
      assert.doesNotMatch(await readFile(entry, "utf8"), /data-fade-out=/);
    } finally { await browser.close(); await server.close(); }
  });
});
