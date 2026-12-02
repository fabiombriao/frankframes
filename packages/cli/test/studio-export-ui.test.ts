import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import type { RenderResult } from "@frankframes/producer";
import { resolveFfmpeg } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("lote avisa fonte curta de cada sequência selecionada antes da fila", {timeout:60000}, async t => {
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip("Chrome indisponível");
  await withTempDir("ff-batch-coverage-ui-",async dir=>{
    const entry=join(dir,"index.html"),pair=await resolveFfmpeg();await mkdir(join(dir,"sequences"));
    execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:duration=1","-y",join(dir,"sequences","a.wav")],{windowsHide:true});
    await writeFile(entry,'<main data-composition-id="principal" data-width="640" data-height="360" data-duration="2"></main>');
    await writeFile(join(dir,"sequences","curta.html"),'<main data-composition-id="curta" data-width="640" data-height="360" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="2"></audio></main>');
    const studio=await startStudio({entry,rememberProject:false});
    const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox"]});
    try{
      const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url);
      await page.waitForFunction(()=>(document.querySelector("#exportButton") as HTMLButtonElement)?.disabled===false);
      await page.click("#exportButton");await page.select("#exportKind","batch");
      await page.waitForFunction(()=>Array.from(document.querySelectorAll(".export-batch-item")).some(el=>el.textContent?.includes("curta")));
      const rows=await page.$$(".export-batch-item");
      for(const row of rows) if((await row.evaluate(el=>el.textContent))?.includes("curta")) await (await row.$('input[type="checkbox"]'))!.click();
      await page.waitForFunction(()=>Array.from(document.querySelectorAll(".export-batch-item")).some(el=>el.textContent?.includes("curta")&&el.textContent?.includes("faixa tem 1 s")),{timeout:20000});
      const jobs=await (await fetch(new URL("/api/export",studio.url))).json() as {jobs:unknown[]};assert.deepEqual(jobs.jobs,[]);
    }finally{await browser.close();await studio.close();}
  });
});

test("diálogo avisa fonte curta antes de iniciar exportação", {timeout:60000}, async t => {
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip("Chrome indisponível");
  await withTempDir("ff-export-pre-warning-ui-",async dir=>{
    const entry=join(dir,"index.html"),pair=await resolveFfmpeg();
    execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:duration=1","-y",join(dir,"a.wav")],{windowsHide:true});
    await writeFile(entry,'<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="2"></audio></main>');
    const studio=await startStudio({entry,rememberProject:false});
    const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox"]});
    try{
      const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url);
      await page.waitForFunction(()=>(document.querySelector("#exportButton") as HTMLButtonElement)?.disabled===false);
      await page.click("#exportButton");
      await page.waitForFunction(()=>document.querySelector("#exportCoverage")?.textContent?.includes("faixa tem 1 s"),{timeout:20000});
      assert.equal(await page.$eval("#exportStart",el=>(el as HTMLElement).hidden),false);
      const jobs=await (await fetch(new URL("/api/export",studio.url))).json() as {jobs:unknown[]};assert.deepEqual(jobs.jobs,[]);
    }finally{await browser.close();await studio.close();}
  });
});

test("diálogo mostra aviso de fonte curta durante a exportação", {timeout:60000}, async t => {
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip("Chrome indisponível");
  await withTempDir("ff-export-warning-ui-",async dir=>{
    const entry=join(dir,"index.html");await writeFile(entry,'<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const release=Promise.withResolvers<void>(),warning='O clipe "v" solicita vídeo até 3 s, mas a fonte tem 2.8 s.';
    const studio=await startStudio({entry,exportOptions:{resolveFfmpeg:async()=>({ffmpeg:"fake",ffprobe:"fake",source:"path",warnings:[]}),guard:async()=>{},render:async options=>{
      options.onWarning?.(warning);await release.promise;await writeFile(options.outPath,"resultado");
      return {outPath:options.outPath,frames:150,durationSeconds:5,codec:"av1",preset:"standard",hasAudio:false,warnings:[warning],hashes:new Map(),workDir:"",videoRoute:"cef-vulkan"};
    }}});
    const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox"]});
    try{
      const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.goto(studio.url);
      await page.waitForFunction(()=>(document.querySelector("#exportButton") as HTMLButtonElement)?.disabled===false);
      await page.click("#exportButton");await page.select("#exportAcceleration","standard");
      await page.$eval("#exportOutput",input=>{(input as HTMLInputElement).value="warning.mp4";});
      await page.waitForFunction(()=>(document.querySelector("#exportStart") as HTMLButtonElement)?.disabled===false);
      await page.click("#exportStart");
      try { await page.waitForFunction(text=>document.querySelector("#exportDiagnostics")?.textContent?.includes(text),{timeout:10000},warning); }
      catch(error){t.diagnostic(JSON.stringify(await page.evaluate(()=>({message:document.querySelector("#exportMessage")?.textContent,diagnostics:document.querySelector("#exportDiagnostics")?.textContent,body:document.querySelector("#exportDialog")?.textContent}))));throw error;}
      assert.equal(await page.$eval("#exportCancel",el=>(el as HTMLElement).hidden),false);
      release.resolve();await page.waitForFunction(()=>document.querySelector("#exportMessage")?.textContent?.includes("CEF e Vulkan"));
      assert.match((await page.$eval("#exportDiagnostics",el=>el.textContent))??"",/fonte tem 2\.8 s/);
    }finally{release.resolve();await browser.close();await studio.close();}
  });
});

test("diálogo enfileira, cancela um item e abre o resultado selecionado", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-queue-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const release = Promise.withResolvers<void>();
    const opened: string[] = [];
    const studio = await startStudio({ entry, exportOptions: {
      resolveFfmpeg: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }),
      guard: async () => {},
      open: async file => { opened.push(file); },
      render: async options => {
        await release.promise;
        await writeFile(options.outPath, "resultado");
        const result: RenderResult = { outPath: options.outPath, frames: 150, durationSeconds: 5, codec: "av1", preset: "standard", hasAudio: false, warnings: [], hashes: new Map(), workDir: "", videoRoute: "cef-vulkan" };
        return result;
      },
    } });
    try {
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
        await page.waitForFunction(() => !(document.querySelector("#exportButton") as HTMLButtonElement).disabled);
        await page.click("#exportButton");
        await page.select("#exportAcceleration", "standard");
        const setOutput = (file: string) => page.$eval("#exportOutput", (input, value) => { (input as HTMLInputElement).value = value; }, file);
        await setOutput("master.mp4");
        await page.click("#exportStart");
        await page.waitForFunction(() => !(document.querySelector("#exportAgain") as HTMLElement).hidden);
        await page.click("#exportAgain");
        assert.equal(await page.$eval("#exportStart", el => el.textContent), "Adicionar à fila");
        await page.select("#exportAcceleration", "strict");
        await setOutput("trecho.mp4");
        await page.click("#exportStart");
        await page.waitForFunction(() => document.querySelector("#exportMessage")?.textContent === "Na fila · posição 1");
        await page.click("#exportCancel");
        await page.waitForFunction(() => document.querySelector("#exportMessage")?.textContent === "Export cancelado.");
        assert.match((await page.$eval("#exportButton", el => el.textContent)) ?? "", /Exportando/);
        const master = await page.$eval("#exportQueue", el => Array.from((el as HTMLSelectElement).options).find(option => option.text.endsWith("master.mp4"))?.value);
        assert.ok(master);
        await page.select("#exportQueue", master);
        release.resolve();
        await page.waitForFunction(() => document.querySelector("#exportMessage")?.textContent?.includes("master.mp4"));
        const response = page.waitForResponse(r => r.url().endsWith("/api/export/open"));
        await page.click("#exportOpen");
        assert.equal((await response).status(), 200);
        assert.deepEqual(opened, [join(dir, "master.mp4")]);
        assert.match((await page.$eval("#exportQueue", el => el.textContent)) ?? "", /Cancelado · trecho\.mp4/);
      } finally { await browser.close(); }
    } finally { release.resolve(); await studio.close(); }
  });
});

test("diálogo da capa exporta um AVIF com o quadro escolhido", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-cover-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio = await startStudio({ entry, exportOptions: {
      resolveFfmpeg: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }),
      guard: async () => {},
      render: async options => {
        assert.equal(options.cover, true);
        assert.equal(options.strictVram, true);
        assert.deepEqual(options.frameRange, { startFrame: 7, endFrame: 8 });
        await writeFile(options.outPath, "imagem de teste");
        return { outPath: options.outPath, frames: 1, durationSeconds: 1 / 30, codec: "av1", preset: "standard", hasAudio: false, warnings: [], hashes: new Map(), workDir: "", videoRoute: "cef-vulkan" };
      },
    } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (request.url().endsWith("/api/export/preflight")) void request.respond({ status: 200, contentType: "application/json", body: '{"available":true}' });
        else void request.continue();
      });
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector("#exportButton") as HTMLButtonElement).disabled);
      await page.click("#exportButton");
      await page.select("#exportKind", "cover");
      assert.equal(await page.$eval("#exportCoverFrame", el => (el as HTMLInputElement).valueAsNumber), 0);
      assert.equal(await page.$eval("#exportCoverFrame", el => (el as HTMLInputElement).max), "149");
      assert.match(await page.$eval("#exportOutput", el => (el as HTMLInputElement).value), /\.avif$/);
      await page.$eval("#exportOutput", el => { (el as HTMLInputElement).value = "capa-teste.avif"; });
      const coverage = page.waitForRequest(r => r.url().endsWith('/api/export/coverage') && r.postData()?.includes('"startFrame":7') === true);
      const preflight = page.waitForRequest(r => r.url().endsWith('/api/export/preflight') && r.postData()?.includes('"startFrame":7') === true, {timeout:5000});
      await page.$eval("#exportCoverFrame", el => { (el as HTMLInputElement).value = "7"; el.dispatchEvent(new Event('input', {bubbles:true})); });
      assert.equal(JSON.parse((await coverage).postData()!).cover, true);
      assert.deepEqual(JSON.parse((await preflight).postData()!).frameRange, {startFrame:7,endFrame:8});
      await page.waitForFunction(() => !(document.querySelector("#exportStart") as HTMLButtonElement).disabled);
      const response = page.waitForResponse(r => r.url().endsWith("/api/export") && r.request().method() === "POST");
      await page.click("#exportStart");
      assert.equal((await response).status(), 202);
      await page.waitForFunction(() => /Capa exportada.*Quadro 7/.test(document.querySelector("#exportMessage")?.textContent ?? ""));
      assert.equal(await page.$eval("#exportOpen", el => el.textContent), "Abrir imagem");
    } finally { await browser.close(); await studio.close(); }
  });
});

test("exportação inicia com GPU estrita selecionada", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-strict-default-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      let body: Record<string, unknown> | undefined;
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (request.url().endsWith("/api/export/preflight")) void request.respond({ status: 200, contentType: "application/json", body: '{"available":true}' });
        else if (request.url().endsWith("/api/export") && request.method() === "POST") {
          body = JSON.parse(request.postData()!);
          void request.respond({ status: 400, contentType: "application/json", body: '{"code":"E_TEST","message":"teste"}' });
        } else void request.continue();
      });
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      await page.waitForFunction(() => document.querySelector('#exportCapability')?.textContent?.includes('aprovados'));
      assert.equal(await page.$eval('#exportAcceleration', el => (el as HTMLSelectElement).value), 'strict');
      await page.type("#exportBitrate", "2");
      assert.match((await page.$eval("#exportSizeEstimate", el => el.textContent)) ?? "", /1,37 MB/);
      await page.click("#exportResize");
      assert.equal(await page.$eval("#exportWidth", el => (el as HTMLInputElement).valueAsNumber), 640);
      await page.$eval("#exportWidth", el => { (el as HTMLInputElement).value = "320"; });
      await page.$eval("#exportHeight", el => { (el as HTMLInputElement).value = "180"; });
      await page.select("#exportFps", "30000/1001");
      await page.select("#exportColorProfile", "rec709");
      await page.waitForFunction(() => document.querySelector('#exportCapability')?.textContent?.includes('aprovados'));
      await page.$eval('#exportOutput', el => { (el as HTMLInputElement).value = 'teste.mp4'; });
      const response = page.waitForResponse(r => r.url().endsWith('/api/export') && r.request().method() === 'POST');
      await page.click('#exportStart'); await response;
      assert.equal(body?.vram, true);
      assert.equal(body?.strictVram, true);
      assert.equal(body?.targetVideoBitrate, 2_000_000);
      assert.deepEqual(body?.outputSize, { width: 320, height: 180 });
      assert.deepEqual(body?.outputFps, { num: 30000, den: 1001 });
      assert.equal(body?.outputColorProfile, "rec709");
    } finally { await browser.close(); await studio.close(); }
  });
});

test("exportação exibe erro para destino escolhido com extensão incompatível", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-ui-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      await page.select('#exportAcceleration', 'standard');
      await page.$eval('#exportOutput', el => { (el as HTMLInputElement).value = 'pasta/meu-video.webm'; });
      const response = page.waitForResponse(r => r.url().endsWith('/api/export') && r.request().method() === 'POST');
      await page.click('#exportStart');
      assert.equal((await response).status(), 400);
      await page.waitForFunction(() => /precisa terminar em .mp4/i.test(document.querySelector('#exportDiagnostics')?.textContent || ''));
      assert.equal(await page.$eval('#exportOutput', el => (el as HTMLInputElement).value), 'pasta/meu-video.webm');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("exportação da seleção envia limites I/O com fim exclusivo", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-range-ui-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.keyboard.press('i');
      await page.keyboard.press('o');
      await page.waitForFunction(() => document.querySelector('#rangeStatus')?.textContent?.includes('Entrada: 0 · Saída: 0'));
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      await page.select('#exportAcceleration', 'standard');
      await page.select('#exportRange', 'selection');
      await page.setRequestInterception(true);
      let body: any;
      page.on('request', request => {
        if (request.url().endsWith('/api/export') && request.method() === 'POST') {
          body = JSON.parse(request.postData()!);
          void request.respond({ status: 400, contentType: 'application/json', body: '{"code":"E_TEST","message":"teste"}' });
        } else void request.continue();
      });
      await page.click('#exportStart');
      await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('teste'));
      assert.deepEqual(body.frameRange, { startFrame: 0, endFrame: 1 });
    } finally { await browser.close(); await studio.close(); }
  });
});

test("relatório acessível mostra tamanho medido apenas quando disponível", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-size-ui-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      let started = false;
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (request.url().endsWith("/api/export") && request.method() === "POST") {
          started = true;
          void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "test", output: "x.mp4" }) });
        } else if (started && request.url().endsWith("/api/export") && request.method() === "GET") {
          void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ defaults: { presets: ["draft"], codecs: ["av1"], output: "x.mp4" }, job: { id: "test", status: "done", stage: "assemble", percent: 100, output: "x.mp4", warnings: [], result: { sizeBytes: 1234, frames: 150, durationSeconds: 5, hasAudio: true } } }) });
        } else void request.continue();
      });
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      await page.select('#exportAcceleration', 'standard');
      assert.doesNotMatch(await page.$eval('#exportMessage', el => el.textContent || ''), /1.234/);
      await page.click('#exportStart');
      await page.waitForFunction(() => /1\.234 bytes/.test(document.querySelector('#exportMessage')?.textContent || ''));
      assert.equal(await page.$eval('#exportMessage', el => el.getAttribute('role')), 'status');
      const report = await page.$eval('#exportMessage', el => el.textContent || '');
      assert.match(report, /150 quadros/);
      assert.match(report, /5 s/);
      assert.match(report, /Com áudio/);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("cópia do caminho concluído informa sucesso e falhas sem manter estado antigo", { timeout: 60000 }, async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-copy-", async (dir) => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      let started = false;
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (request.url().endsWith("/api/export") && request.method() === "POST") {
          started = true;
          void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "test" }) });
        } else if (started && request.url().endsWith("/api/export") && request.method() === "GET") {
          void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ defaults: { presets: ["draft"], codecs: ["av1"], output: "x.mp4" }, job: { id: "test", status: "done", stage: "assemble", percent: 100, output: "C:\\vídeos\\final.mp4", warnings: [], result: {} } }) });
        } else void request.continue();
      });
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      assert.equal(await page.$eval('#exportCopy', el => (el as HTMLElement).hidden), true);
      await page.select('#exportAcceleration', 'standard');
      await page.click('#exportStart');
      await page.waitForFunction(() => !(document.querySelector('#exportCopy') as HTMLElement).hidden);
      await page.click('#exportClose');
      await page.click('#exportButton');
      await page.click('#exportLast');
      assert.equal(await page.$eval('#exportCopy', el => (el as HTMLElement).hidden), false);
      assert.match(await page.$eval('#exportMessage', el => el.textContent || ''), /final\.mp4/);
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { (window as any).copiedPath = value; } } }));
      await page.click('#exportCopy');
      await page.waitForFunction(() => document.querySelector('#exportCopyStatus')?.textContent?.includes('copiado'));
      assert.equal(await page.evaluate(() => (window as any).copiedPath), 'C:\\vídeos\\final.mp4');
      assert.equal(await page.$eval('#exportCopyStatus', el => el.getAttribute('role')), 'status');
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('negado'); } } }));
      await page.click('#exportCopy');
      await page.waitForFunction(() => document.querySelector('#exportCopyStatus')?.textContent?.includes('Não foi possível'));
      await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
      await page.click('#exportCopy');
      await page.waitForFunction(() => document.querySelector('#exportCopyStatus')?.textContent?.includes('indisponível'));
      await page.click('#exportAgain');
      assert.equal(await page.$eval('#exportCopy', el => (el as HTMLElement).hidden), true);
      assert.equal(await page.$eval('#exportCopyStatus', el => el.textContent), '');
    } finally { await browser.close(); await studio.close(); }
  });
});


test("interface exibe erro CEF e diretório preservado", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-error-ui-", async dir => {
    const entry = join(dir, "index.html"), workDir = join(dir, "work dir");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const started = Promise.withResolvers<void>();
    const studio = await startStudio({ entry, exportOptions: { resolveFfmpeg: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }), guard: async () => {}, render: options => new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("encerramento não confirmado"), { code: "E_CEF_TERMINATION", workDir })), { once: true });
      started.resolve();
    }) } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton'); await page.select('#exportAcceleration', 'standard'); await page.click('#exportStart');
      await started.promise;
      await page.waitForFunction(() => { const button = document.querySelector('#exportCancel') as HTMLButtonElement | null; return !!button && !button.disabled && button.getClientRects().length > 0; });
      await page.click('#exportCancel');
      await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('E_CEF_TERMINATION'));
      const text = await page.$eval('#exportDiagnostics', el => el.textContent || '');
      assert.match(text, /encerramento não confirmado/); assert.ok(text.includes(workDir));
    } finally { await browser.close(); await studio.close(); }
  });
});

test("último relatório pode ser reaberto após fechar, inclusive em falha", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-review-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      let started = false;
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (request.url().endsWith("/api/export") && request.method() === "POST") {
          started = true;
          void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "test" }) });
        } else if (started && request.url().endsWith("/api/export") && request.method() === "GET") {
          void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ defaults: { presets: ["draft"], codecs: ["av1"], output: "x.mp4" }, job: { id: "test", status: "failed", stage: "encode", percent: 50, output: "x.mp4", warnings: [], error: { code: "E_TEST", message: "falha de teste" }, result: null } }) });
        } else void request.continue();
      });
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      assert.equal(await page.$eval('#exportLast', el => (el as HTMLElement).hidden), true);
      await page.select('#exportAcceleration', 'standard'); await page.click('#exportStart');
      await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('falha de teste'));
      await page.click('#exportClose'); await page.click('#exportButton');
      assert.equal(await page.$eval('#exportSetup', el => (el as HTMLElement).hidden), false);
      await page.click('#exportLast');
      await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('falha de teste'));
      await page.click('#exportAgain');
      assert.equal(await page.$eval('#exportSetup', el => (el as HTMLElement).hidden), false);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("revisão abre o último arquivo concluído e mostra erro se removido", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-export-open-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const opened: string[] = [];
    const studio = await startStudio({ entry, exportOptions: { resolveFfmpeg: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }), guard: async () => {}, open: async file => { opened.push(file); }, render: async options => { await writeFile(options.outPath, "fake"); return { outPath: options.outPath, frames: 150, durationSeconds: 5, codec: "av1", preset: "draft", hasAudio: false, warnings: [], hashes: new Map(), workDir: "" }; } } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton');
      assert.equal(await page.$eval('#exportOpen', el => (el as HTMLElement).hidden), true);
      await page.select('#exportAcceleration', 'standard'); await page.$eval('#exportOutput', el => { (el as HTMLInputElement).value = 'revisao.mp4'; }); await page.click('#exportStart');
      await page.waitForFunction(() => !(document.querySelector('#exportOpen') as HTMLElement).hidden);
      const response = page.waitForResponse(r => r.url().endsWith('/api/export/open'));
      await page.click('#exportOpen'); assert.equal((await response).status(), 200);
      assert.equal(opened.length, 1);
      const { unlink } = await import('node:fs/promises'); await unlink(opened[0]!);
      await page.click('#exportOpen');
      await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('arquivo exportado não foi encontrado'));
      assert.equal(opened.length, 1);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("sondagem acompanha seleção e retorna à composição inteira", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-probe-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      const bodies: any[] = [];
      const coverageBodies: any[] = [];
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (request.url().endsWith("/api/export/preflight")) {
          bodies.push(JSON.parse(request.postData()!));
          void request.respond({ status: 200, contentType: "application/json", body: '{"available":true}' });
        } else if (request.url().endsWith("/api/export/coverage")) {
          const body = JSON.parse(request.postData()!);
          coverageBodies.push(body);
          void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({revision:body.revision,warnings:[]}) });
        } else void request.continue();
      });
      await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.keyboard.press('i'); await page.keyboard.press('o');
      await page.waitForFunction(() => document.querySelector('#rangeStatus')?.textContent?.includes('Entrada: 0 · Saída: 0'));
      await page.click('#exportButton');
      await page.waitForFunction(() => document.querySelector('#exportCapability')?.textContent?.includes('aprovados'));
      assert.equal(bodies.at(-1).frameRange, undefined);
      await page.select('#exportRange', 'selection');
      await page.waitForFunction(() => document.querySelector('#exportCapability')?.textContent?.includes('aprovados'));
      assert.deepEqual(bodies.at(-1).frameRange, { startFrame: 0, endFrame: 1 });
      assert.deepEqual(coverageBodies.at(-1).frameRange, { startFrame: 0, endFrame: 1 });
      await page.select('#exportRange', 'full');
      await page.waitForFunction(() => document.querySelector('#exportCapability')?.textContent?.includes('aprovados'));
      assert.equal(bodies.at(-1).frameRange, undefined);
      assert.equal(coverageBodies.at(-1).frameRange, undefined);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("API de sondagem valida intervalo", async () => {
  await withTempDir("ff-probe-api-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio = await startStudio({ entry });
    try {
      const post = (frameRange?: unknown) => fetch(new URL('/api/export/preflight', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codec: 'av1', preset: 'draft', ...(frameRange === undefined ? {} : { frameRange }) }) });
      for (const range of [null, { startFrame: -1, endFrame: 2 }, { startFrame: 0, endFrame: 0 }, { startFrame: 0.5, endFrame: 1 }]) {
        const response = await post(range); assert.equal(response.status, 400); assert.equal(((await response.json()) as any).code, 'E_BODY_INVALID');
      }
      const invalid = await post({ startFrame: 0, endFrame: 151 });
      assert.equal(invalid.status, 400); assert.equal(((await invalid.json()) as any).code, 'E_FRAME_RANGE');
      assert.equal((await post({ startFrame: 0, endFrame: 1 })).status, 200);
      assert.equal((await post()).status, 200);
    } finally { await studio.close(); }
  });
});

test("sondagem informa CPU somente quando inventário comprova ausência de GPU", async () => {
  await withTempDir("ff-probe-no-gpu-", async dir => {
    const entry=join(dir,"index.html");await writeFile(entry,'<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio=await startStudio({entry,exportOptions:{detectGpu:async()=>"cpu"}});
    try {
      const post=(frameRange?:unknown)=>fetch(new URL('/api/export/preflight',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({codec:'av1',preset:'draft',...(frameRange===undefined?{}:{frameRange})})});
      const response=await post();assert.equal(response.status,200);const body=await response.json() as {route?:string;available:boolean};assert.equal(body.route,'cpu');assert.equal(body.available,true);
      const invalid=await post({startFrame:0,endFrame:151});assert.equal(invalid.status,400);assert.equal(((await invalid.json()) as {code:string}).code,'E_FRAME_RANGE');
      const gpuOnly=await fetch(new URL('/api/export/preflight',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({codec:'av1',preset:'draft',outputSize:{width:320,height:180}})});
      assert.equal(gpuOnly.status,200);const unsupported=await gpuOnly.json() as {route:string;available:boolean};assert.equal(unsupported.route,'cpu');assert.equal(unsupported.available,false);
      const cover=await fetch(new URL('/api/export/preflight',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({codec:'av1',preset:'draft',cover:true,frameRange:{startFrame:0,endFrame:1}})});
      assert.equal(cover.status,200);assert.equal(((await cover.json()) as {available:boolean}).available,false);
    } finally {await studio.close();}
  });
});

test("sondagem não presume CPU quando a detecção de GPU falha", async () => {
  await withTempDir("ff-probe-unknown-gpu-", async dir => {
    const entry=join(dir,"index.html");await writeFile(entry,'<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio=await startStudio({entry,exportOptions:{detectGpu:async()=>{throw new Error('inventário indisponível')}}});
    try {
      const response=await fetch(new URL('/api/export/preflight',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({codec:'av1',preset:'draft'})});
      assert.equal(response.status,503);assert.equal(((await response.json()) as {code:string}).code,'E_GPU_POLICY');
    } finally {await studio.close();}
  });
});

test("interface explica rota CPU quando ausência de GPU é confirmada", {timeout:30000}, async t => {
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip('Chrome indisponível');
  await withTempDir('ff-probe-cpu-ui-',async dir=>{
    const entry=join(dir,'index.html');await writeFile(entry,'<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio=await startStudio({entry});const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:['--no-sandbox']});
    try {
      const page=await browser.newPage(); page.setDefaultTimeout(60_000);await page.setRequestInterception(true);
      page.on('request',request=>{if(request.url().endsWith('/api/export/preflight'))void request.respond({status:200,contentType:'application/json',body:'{"available":true,"route":"cpu"}'});else void request.continue();});
      await page.goto(studio.url);await page.waitForFunction(()=>!(document.querySelector('#exportButton') as HTMLButtonElement).disabled);await page.click('#exportButton');
      await page.waitForFunction(()=>document.querySelector('#exportCapability')?.textContent?.includes('Nenhuma GPU física detectada'));
      assert.match(await page.$eval('#exportCapability',el=>el.textContent||''),/CPU/);
    } finally {await browser.close();await studio.close();}
  });
});


test("revisão sugere último master AV1 sem sobrescrever caminho escolhido", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-review-suggest-", async dir => {
    const entry = join(dir, "index.html"); await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const studio = await startStudio({ entry, exportOptions: { resolveFfmpeg: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }), guard: async () => {}, render: async options => { await writeFile(options.outPath, "fake"); return { outPath: options.outPath, frames: 150, durationSeconds: 5, codec: "av1", preset: "draft", hasAudio: false, warnings: [], hashes: new Map(), workDir: "" }; } } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url); await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton'); await page.select('#exportAcceleration', 'standard');
      await page.$eval('#exportOutput', e => { (e as HTMLInputElement).value = 'master.mp4'; }); await page.click('#exportStart');
      await page.waitForFunction(() => /Exportado:/.test(document.querySelector('#exportMessage')?.textContent || ''));
      await page.click('#exportAgain'); await page.select('#exportKind', 'review');
      assert.equal(await page.$eval('#reviewInput', e => (e as HTMLInputElement).value), join(dir, 'master.mp4'));
      assert.equal(await page.$eval('#exportOutput', e => (e as HTMLInputElement).value), join(dir, 'master-iphone.mp4'));
      await page.$eval('#reviewInput', e => { (e as HTMLInputElement).value = 'escolhido.mp4'; });
      await page.$eval('#exportOutput', e => { (e as HTMLInputElement).value = 'copia.mp4'; });
      await page.select('#exportKind', 'render'); await page.select('#exportKind', 'review');
      assert.equal(await page.$eval('#reviewInput', e => (e as HTMLInputElement).value), 'escolhido.mp4');
      assert.equal(await page.$eval('#exportOutput', e => (e as HTMLInputElement).value), 'copia.mp4');
    } finally { await browser.close(); await studio.close(); }
  });
});

test("revisão iPhone mostra aviso e envia consentimento explícito", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-review-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">teste</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton'); await page.select('#exportKind', 'review');
      assert.match(await page.$eval('#reviewFields', e => e.textContent || ''), /patentes/);
      await page.type('#reviewInput', 'master.mp4');
      await page.$eval('#exportOutput', e => { (e as HTMLInputElement).value = 'copia.mp4'; });
      let body: any;
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (request.url().endsWith('/api/export/iphone-review')) { body = JSON.parse(request.postData()!); void request.respond({ status: 400, contentType: 'application/json', body: '{"code":"E_TEST","message":"teste"}' }); }
        else void request.continue();
      });
      await page.click('#exportStart'); await page.waitForFunction(() => document.querySelector('#exportDiagnostics')?.textContent?.includes('teste'));
      assert.equal(body.allowH264, false); assert.equal(body.input, 'master.mp4'); assert.equal(body.output, 'copia.mp4');
      await page.click('#reviewConsent'); await page.click('#exportStart');
      await page.waitForFunction(() => !(document.querySelector('#exportStart') as HTMLButtonElement).disabled);
      assert.equal(body.allowH264, true);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("revisão: interface mostra publicação após corrida e falha de limpeza", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-review-race-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>');
    const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let fail = false;
    const studio = await startStudio({ entry, exportOptions: { resolveFfmpeg: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }), review: async options => {
      await writeFile(options.output, "publicado"); ready.resolve(); await release.promise;
      if (fail) throw Object.assign(new AggregateError([], "E_REVIEW_CLEANUP: limpeza falhou"), { published: true });
    } } });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(studio.url);
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      await page.click('#exportButton'); await page.select('#exportKind', 'review'); await page.type('#reviewInput', 'master.mp4');
      await page.$eval('#exportOutput', e => { (e as HTMLInputElement).value = 'copia.mp4'; });
      await page.click('#reviewConsent'); await page.click('#exportStart'); await ready.promise;
      await page.waitForFunction(() => !(document.querySelector('#exportCancel') as HTMLElement).hidden);
      const response = page.waitForResponse(r => r.url().endsWith('/api/export/cancel'));
      await page.click('#exportCancel'); release.resolve(); await response;
      await page.waitForFunction(() => document.querySelector('#exportMessage')?.textContent?.includes('Exportado:'));
      assert.doesNotMatch((await page.$eval('#exportProgress', e => e.textContent)) ?? '', /nenhum arquivo foi gravado/);
      // Mostra também o caminho quando a limpeza falha após a publicação.
      fail = true;
      await page.click('#exportAgain'); await page.click('#reviewConsent'); await page.click('#exportStart');
      await page.waitForFunction(() => document.querySelector('#exportMessage')?.textContent?.includes('a limpeza falhou'));
      assert.match((await page.$eval('#exportMessage', e => e.textContent)) ?? '', /copia\.mp4/);
      assert.match((await page.$eval('#exportDiagnostics', e => e.textContent)) ?? '', /limpeza falhou/);
    } finally { await browser.close(); await studio.close(); }
  });
});
