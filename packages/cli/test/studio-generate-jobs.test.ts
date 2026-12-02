// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createGenerationJobs } from "../src/studio-generate-jobs.ts";
import { createGenerationInspections } from "../src/studio-generation-inspection.ts";
import { runStudioPrimary } from "../src/studio-proxy.ts";
import type { GenerateOptions, GenerateReport } from "../src/generate.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import type { StudioOptions } from "../src/studio-server.ts";
import type { RenderResult } from "@frankframes/producer";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("cancelar variante preserva origem e variante concluída e permite nova tentativa", async t => {
  const dir = await tempDir(t, "ff-generation-jobs-");
  const entry = join(dir, "index.html");
  await writeFile(entry, "projeto original");
  const started = Promise.withResolvers<void>();
  const run = async (options: GenerateOptions): Promise<GenerateReport> => {
    options.onEvent?.({ kind: "attempt-start", n: 1, total: 3, repair: false });
    if (options.request === "cancelar") {
      started.resolve();
      await new Promise<void>((resolve, reject) => options.signal!.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
    }
    if (options.request === "falhar") throw new Error("geração falhou");
    await writeFile(join(options.outDir, "index.html"), options.request);
    return {} as GenerateReport;
  };
  const jobs = createGenerationJobs({ root: join(dir, "jobs"), run });
  const format = { name: "16:9" as const, width: 640, height: 360, fps: 30 };
  const wait = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const job = jobs.list().find(item => item.id === id)!;
      if (job.status !== "running" && job.status !== "queued") return job;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("tarefa não terminou");
  };
  try {
    const first = jobs.start({ request: "primeira", format });
    assert.equal((await wait(first)).status, "done");
    const canceled = jobs.start({ request: "cancelar", format });
    await started.promise;
    assert.equal(jobs.list().find(item => item.id === canceled)?.event?.kind, "attempt-start");
    await jobs.cancel(canceled);
    assert.equal((await wait(canceled)).status, "canceled");
    assert.equal(await jobs.html(first), "primeira");
    assert.equal(await readFile(entry, "utf8"), "projeto original");
    const failed = jobs.start({ request: "falhar", format });
    assert.equal((await wait(failed)).status, "failed");
    const retry = jobs.start({ request: "segunda", format });
    assert.equal((await wait(retry)).status, "done");
    assert.equal(await jobs.html(retry), "segunda");
    assert.equal(await jobs.html(first), "primeira");
  } finally { await jobs.close(); }
});

test("lote mantém fila ao cancelar uma versão aguardando", async t => {
  const dir = await tempDir(t, "ff-generation-queue-");
  const begun = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  const run = async (options: GenerateOptions): Promise<GenerateReport> => {
    calls.push(options.request);
    if (options.request === "primeira") { begun.resolve(); await release.promise; }
    await writeFile(join(options.outDir, "index.html"), options.request);
    return {} as GenerateReport;
  };
  const jobs = createGenerationJobs({ root: join(dir, "jobs"), run });
  const format = { name: "16:9" as const, width: 640, height: 360, fps: 30 };
  try {
    const first = jobs.start({ request: "primeira", format });
    await begun.promise;
    const second = jobs.start({ request: "segunda", format });
    const third = jobs.start({ request: "terceira", format });
    await jobs.cancel(second);
    assert.deepEqual(calls, ["primeira"]);
    assert.equal(jobs.list().find(job => job.id === second)?.status, "canceled");
    release.resolve();
    const deadline = Date.now() + 5000;
    while (jobs.list().find(job => job.id === third)?.status !== "done") {
      assert.ok(Date.now() < deadline);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(calls, ["primeira", "terceira"]);
    assert.equal(await jobs.html(first), "primeira");
    assert.equal(await jobs.html(third), "terceira");
  } finally { release.resolve(); await jobs.close(); }
});

test("cancelar inspeção na fila não inicia outra antes da tarefa ativa terminar", async () => {
  const begun = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  const inspections = createGenerationInspections({
    entry: "entrada.html", readSource: async () => "",
    policy: async () => "nvidia", pair: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }),
    primary: async task => task(),
    render: async opts => {
      const source = await opts.readSource!("entrada.html");
      calls.push(source);
      if (source === "primeira") { begun.resolve(); await release.promise; }
      return { outPath: opts.outPath, videoRoute: "cef-vulkan" } as RenderResult;
    },
    inspect: (async opts => ({ file: opts.input, durationSeconds: 1, frames: [], processing: { route: "vulkan", analysisReadbackBytes: 0 } })) as NonNullable<StudioOptions["generationInspection"]>["inspect"],
  });
  try {
    inspections.start("um", "primeira");
    await begun.promise;
    const second = inspections.start("dois", "segunda");
    const third = inspections.start("três", "terceira");
    await inspections.cancel(second);
    assert.deepEqual(calls, ["primeira"]);
    assert.equal(inspections.list().find(job => job.id === second)?.status, "canceled");
    release.resolve();
    const deadline = Date.now() + 5000;
    while (inspections.list().find(job => job.id === third)?.status !== "done") {
      assert.ok(Date.now() < deadline);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(calls, ["primeira", "terceira"]);
  } finally { release.resolve(); await inspections.close(); }
});

test("EDT-134: cancelar inspeção aguardando GPU não espera outro trabalho terminar", { timeout: 5000 }, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const holder = runStudioPrimary(async () => { entered.resolve(); await release.promise; });
  await entered.promise;
  const inspections = createGenerationInspections({ entry: "entrada.html", readSource: async () => "" });
  try {
    const id = inspections.start("geração", "conteúdo");
    while (inspections.list().find(job => job.id === id)?.status !== "running") await new Promise(resolve => setTimeout(resolve, 5));
    const canceled = inspections.cancel(id);
    const result = await Promise.race([canceled.then(() => "cancelada"), new Promise<string>(resolve => setTimeout(() => resolve("aguardando"), 400))]);
    assert.equal(result, "cancelada");
    assert.equal(inspections.list().find(job => job.id === id)?.status, "canceled");
  } finally { release.resolve(); await holder; await inspections.close(); }
});

test("API do Studio acompanha e cancela uma geração sem afetar outra", async t => {
  const dir = await tempDir(t, "ff-generation-api-");
  const entry = join(dir, "index.html");
  const source = '<main data-composition-id="original" data-width="640" data-height="360" data-duration="2"></main>';
  await writeFile(entry, source);
  const started = Promise.withResolvers<void>();
  const run = async (options: GenerateOptions): Promise<GenerateReport> => {
    options.onEvent?.({ kind: "attempt-start", n: 1, total: 3, repair: false });
    if (options.request === "cancelar") {
      started.resolve();
      await new Promise<void>((resolve, reject) => options.signal!.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
    }
    await writeFile(join(options.outDir, "index.html"), options.request);
    return {} as GenerateReport;
  };
  const studio = await startStudio({ entry, rememberProject: false, generateRun: run, generateRoot: join(dir, "jobs") });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const list = async () => (await (await fetch(new URL("/api/generation", studio.url))).json() as {
    jobs: Array<{ id: string; status: string; event?: { kind: string } }>;
  }).jobs;
  try {
    const first = await post("/api/generation", { request: "primeira", format: "9:16" });
    assert.equal(first.status, 202);
    const firstId = (await first.json() as { id: string }).id;
    const second = await post("/api/generation", { request: "cancelar", format: "16:9" });
    assert.equal(second.status, 202);
    const secondId = (await second.json() as { id: string }).id;
    await started.promise;
    assert.equal((await list()).find(job => job.id === secondId)?.event?.kind, "attempt-start");
    assert.equal((await post(`/api/generation/${secondId}/cancel`, {})).status, 200);
    const deadline = Date.now() + 5000;
    while ((await list()).find(job => job.id === firstId)?.status !== "done") {
      assert.ok(Date.now() < deadline);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual((await list()).map(job => job.status), ["done", "canceled"]);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post("/api/generation", { request: "", format: "16:9" })).status, 400);
  } finally { await studio.close(); }
});

test("Studio inicia a geração e mostra o andamento no diálogo", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-generation-ui-");
  const entry = join(dir, "index.html");
  await writeFile(entry, '<main data-composition-id="original" data-width="640" data-height="360" data-duration="2"></main>');
  const run = async (options: GenerateOptions): Promise<GenerateReport> => {
    options.onEvent?.({ kind: "attempt-start", n: 1, total: 3, repair: false });
    await new Promise<void>((resolve, reject) => options.signal!.addEventListener("abort", () => reject(options.signal!.reason), { once: true }));
    return {} as GenerateReport;
  };
  const studio = await startStudio({ entry, rememberProject: false, generateRun: run, generateRoot: join(dir, "jobs") });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.click("#generationButton");
    await page.type("#generationRequest", "Um vídeo com uma frase");
    const response = page.waitForResponse(item => item.url().endsWith("/api/generation") && item.request().method() === "POST");
    await page.click('#generationForm button[type="submit"]');
    assert.equal((await response).status(), 202);
    await page.waitForFunction(() => document.querySelector("#generationJobs")?.textContent?.includes("Gerando"));
    await page.waitForSelector("#generationJobs button");
    await page.click("#generationJobs button");
    await page.waitForFunction(() => document.querySelector("#generationJobs")?.textContent?.includes("Cancelada"));
  } finally {
    await browser.close();
    await studio.close();
  }
});

test("Studio revisa variável e aplica geração com desfazer e conflito de revisão", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-generation-apply-");
  const entry = join(dir, "index.html");
  const original = '<main data-composition-id="original" data-width="640" data-height="360" data-fps="30" data-duration="2"></main>';
  const generated = '<main data-composition-id="nova" data-width="640" data-height="360" data-fps="30" data-duration="2"><div data-clip-id="titulo" data-start="0" data-duration="2" data-var="nome">Original</div></main>';
  await writeFile(entry, original);
  const run = async (options: GenerateOptions): Promise<GenerateReport> => {
    await writeFile(join(options.outDir, "index.html"), generated);
    return {} as GenerateReport;
  };
  const studio = await startStudio({ entry, rememberProject: false, generateRun: run, generateRoot: join(dir, "jobs") });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.click("#generationButton");
    await page.type("#generationRequest", "Gerar título");
    await page.click('#generationForm button[type="submit"]');
    await page.waitForFunction(() => document.querySelector("#generationJobs button")?.textContent === "Revisar");
    await page.click("#generationJobs button");
    await page.waitForSelector('[data-variable="nome"]');
    await page.type('[data-variable="nome"]', "Brião");
    const { jobs } = await (await fetch(new URL("/api/generation", studio.url))).json() as { jobs: Array<{ id: string }> };
    const stale = await post(`/api/generation/${jobs[0]!.id}/apply`, { variables: { nome: "Outro" }, revision: "stale" });
    assert.equal(stale.status, 409);
    assert.equal(await readFile(entry, "utf8"), original);
    const preview = page.waitForResponse(response => response.url().endsWith("/preview") && response.url().includes("/api/generation/"));
    await page.click("#generationPreview");
    assert.equal((await preview).status(), 200);
    await page.waitForFunction(() => (document.querySelector("#generationPlayer") as HTMLIFrameElement).srcdoc.includes("Brião"));
    const applied = page.waitForResponse(response => response.url().endsWith("/apply") && response.url().includes("/api/generation/"));
    await page.click("#generationApply");
    assert.equal((await applied).status(), 200);
    assert.match(await readFile(entry, "utf8"), />Brião<\/div>/);
    assert.equal((await post("/api/undo", {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal((await post("/api/redo", {})).status, 200);
    assert.match(await readFile(entry, "utf8"), />Brião<\/div>/);
  } finally { await browser.close(); await studio.close(); }
});

test("Studio cria variantes isoladas e rejeita lote inválido sem alterar o projeto", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-generation-variants-");
  const entry = join(dir, "index.html");
  const original = '<main data-composition-id="original" data-width="640" data-height="360" data-fps="30" data-duration="2"></main>';
  const generated = '<main data-composition-id="nova" data-width="640" data-height="360" data-fps="30" data-duration="2"><div data-clip-id="titulo" data-start="0" data-duration="2" data-var="nome">Original</div></main>';
  await writeFile(entry, original);
  const run = async (options: GenerateOptions): Promise<GenerateReport> => { await writeFile(join(options.outDir, "index.html"), generated); return {} as GenerateReport; };
  const studio = await startStudio({ entry, rememberProject: false, generateRun: run, generateRoot: join(dir, "jobs") });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.click("#generationButton");
    await page.type("#generationRequest", "Gerar título");
    await page.click('#generationForm button[type="submit"]');
    await page.waitForFunction(() => document.querySelector("#generationJobs button")?.textContent === "Revisar");
    await page.click("#generationJobs button");
    await page.waitForSelector('#generationVariables [data-variable="nome"]');
    await page.click("#generationAddVariant");
    await page.type('#generationVariantSets fieldset:nth-child(1) input', "Ana");
    await page.click("#generationAddVariant");
    await page.type('#generationVariantSets fieldset:nth-child(2) input', "Bia");
    const created = page.waitForResponse(response => response.url().endsWith("/variants") && response.request().method() === "POST");
    await page.click("#generationCreateVariants");
    assert.equal((await created).status(), 201);
    await page.waitForFunction(() => document.querySelector("#generationJobs")?.textContent?.includes("Variante 2"));
    const { jobs } = await (await fetch(new URL("/api/generation", studio.url))).json() as { jobs: Array<{ id: string }> };
    assert.equal(jobs.length, 3);
    const bad = await post(`/api/generation/${jobs[0]!.id}/variants`, { sets: [{ nome: "Cris" }, { nome: 42 }] });
    assert.equal(bad.status, 400);
    assert.equal(((await (await fetch(new URL("/api/generation", studio.url))).json()) as { jobs: unknown[] }).jobs.length, 3);
    assert.equal(await readFile(entry, "utf8"), original);
    await page.evaluate(() => (document.querySelectorAll("#generationJobs button")[2] as HTMLButtonElement).click());
    await page.waitForFunction(() => (document.querySelector('#generationVariables [data-variable="nome"]') as HTMLInputElement)?.value === "Bia");
    for (const [id, name] of [[jobs[1]!.id, "Ana"], [jobs[2]!.id, "Bia"]]) {
      const detail = await (await fetch(new URL(`/api/generation/${id}`, studio.url))).json() as { defaults: { nome: string } };
      assert.equal(detail.defaults.nome, name);
      const preview = await post(`/api/generation/${id}/preview`, { variables: detail.defaults });
      assert.equal(preview.status, 200);
      assert.match((await preview.json() as { html: string }).html, new RegExp(`>${name}</div>`));
    }
    assert.equal(await readFile(entry, "utf8"), original);
  } finally { await browser.close(); await studio.close(); }
});

test("inspeção no Studio pode ser cancelada e repetida sem modificar a composição", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-generation-inspection-ui-");
  const entry = join(dir, "index.html");
  const original = '<main data-composition-id="original" data-width="640" data-height="360" data-fps="30" data-duration="2"></main>';
  const generated = '<main data-composition-id="nova" data-width="640" data-height="360" data-fps="30" data-duration="2"><div data-clip-id="titulo" data-start="0" data-duration="2" data-var="nome">Original</div></main>';
  await writeFile(entry, original);
  let calls = 0;
  const begun = Promise.withResolvers<void>();
  const inspection: NonNullable<StudioOptions["generationInspection"]> = {
    policy: async () => "nvidia",
    pair: async () => ({ ffmpeg: "fake", ffprobe: "fake", source: "path", warnings: [] }),
    primary: async task => task(),
    render: async opts => {
      calls++;
      assert.equal(opts.strictVram, true);
      assert.equal(opts.gpu, "hardware");
      assert.match(await opts.readSource!(entry), />Ana<\/div>/);
      if (calls === 1) {
        begun.resolve();
        await new Promise<void>((_resolve, reject) => opts.signal!.addEventListener("abort", () => reject(opts.signal!.reason), { once: true }));
      }
      await writeFile(opts.outPath, "rascunho");
      return { outPath: opts.outPath, videoRoute: "cef-vulkan" } as RenderResult;
    },
    inspect: (async opts => ({ file: opts.input, durationSeconds: 2, frames: [{ t: 0.2, meanLuma: 0, stdLuma: 0, uniform: true }], processing: { route: "vulkan", analysisReadbackBytes: 16 } })) as NonNullable<StudioOptions["generationInspection"]>["inspect"],
  };
  const studio = await startStudio({ entry, rememberProject: false, generateRun: async options => { await writeFile(join(options.outDir, "index.html"), generated); return {} as GenerateReport; }, generationInspection: inspection });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.click("#generationButton");
    await page.type("#generationRequest", "Gerar título");
    await page.click('#generationForm button[type="submit"]');
    await page.waitForFunction(() => document.querySelector("#generationJobs button")?.textContent === "Revisar");
    await page.click("#generationJobs button");
    await page.waitForSelector('#generationVariables [data-variable="nome"]');
    await page.type('#generationVariables [data-variable="nome"]', "Ana");
    await page.click("#generationInspect");
    await begun.promise;
    await page.waitForSelector("#generationInspections button");
    await page.click("#generationInspections button");
    await page.waitForFunction(() => document.querySelector("#generationInspections")?.textContent?.includes("Inspeção cancelada"));
    assert.equal(await readFile(entry, "utf8"), original);
    await page.click("#generationInspect");
    await page.waitForFunction(() => document.querySelector("#generationInspections")?.textContent?.includes("quadro uniforme"));
    assert.match(await page.$eval("#generationInspections", el => el.textContent ?? ""), /cef-vulkan/);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal(calls, 2);
  } finally { await browser.close(); await studio.close(); }
});

test("prévia da geração carrega vídeo e áudio do projeto", { timeout: 120000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  const chrome = await resolveChrome();
  const dir = await tempDir(t, "ff-generation-preview-media-");
  const entry = join(dir, "index.html");
  const original = '<main data-composition-id="original" data-width="640" data-height="360" data-fps="30" data-duration="1"></main>';
  const generated = '<!doctype html><html><head></head><body><main data-composition-id="nova" data-width="640" data-height="360" data-fps="30" data-duration="1"><video data-clip-id="v" data-start="0" data-duration="1" src="video.mp4"></video></main></body></html>';
  await writeFile(entry, original);
  await copyFile(media, join(dir, "video.mp4"));
  const run = async (options: GenerateOptions): Promise<GenerateReport> => {
    await writeFile(join(options.outDir, "index.html"), generated);
    return {} as GenerateReport;
  };
  const studio = await startStudio({ entry, rememberProject: false, generateRun: run, generateRoot: join(dir, "jobs"), audioCacheDir: join(dir, "audio") });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    await page.click("#generationButton");
    await page.type("#generationRequest", "Gerar vídeo");
    await page.click('#generationForm button[type="submit"]');
    await page.waitForFunction(() => document.querySelector("#generationJobs button")?.textContent === "Revisar");
    const preview = page.waitForResponse(response => response.url().includes("/api/generation/") && response.url().endsWith("/preview"));
    await page.click("#generationJobs button");
    const response = await preview;
    assert.equal(response.status(), 200, await response.text());
    const frame = await (await page.waitForSelector("#generationPlayer"))!.contentFrame();
    assert.ok(frame);
    await frame.waitForSelector("[data-ff-media]", { timeout: 30000 });
    await frame.waitForFunction(() => {
      const image = document.querySelector("[data-ff-media]") as HTMLImageElement | null;
      return image?.complete && image.naturalWidth > 0;
    }, { timeout: 30000 });
    assert.ok(await frame.evaluate(() => Boolean((window as unknown as { __ffPreviewAudio?: { src?: string } }).__ffPreviewAudio?.src)));
    assert.equal(await readFile(entry, "utf8"), original);
  } finally { await browser.close(); await studio.close(); }
});

test("inspeção de geração renderiza e analisa vídeo real pela GPU", { timeout: 120000 }, async t => {
  const media = process.env.FRANKFRAMES_GPU_TEST_VIDEO;
  if (!media || process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_TEST_VIDEO e FRANKFRAMES_GPU_ACCEPTANCE");
  const dir = await tempDir(t, "ff-generation-inspection-gpu-");
  const entry = join(dir, "index.html");
  const original = '<main data-composition-id="original" data-width="640" data-height="360" data-fps="30" data-duration="1"></main>';
  const generated = '<!doctype html><html><head></head><body><main data-composition-id="nova" data-width="640" data-height="360" data-fps="30" data-duration="1"><video data-clip-id="v" data-start="0" data-duration="1" src="video.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video></main></body></html>';
  await writeFile(entry, original);
  await copyFile(media, join(dir, "video.mp4"));
  const studio = await startStudio({ entry, rememberProject: false, generateRun: async options => { await writeFile(join(options.outDir, "index.html"), generated); return {} as GenerateReport; } });
  const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const response = await post("/api/generation", { request: "Vídeo", format: "16:9" });
    const { id } = await response.json() as { id: string };
    const deadline = Date.now() + 100000;
    for (;;) {
      const list = await (await fetch(new URL("/api/generation", studio.url))).json() as { jobs: Array<{ id: string; status: string }> };
      if (list.jobs.find(job => job.id === id)?.status === "done") break;
      assert.ok(Date.now() < deadline, "geração não terminou");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const started = await post(`/api/generation/${id}/inspect`, { variables: {} });
    assert.equal(started.status, 202, await started.clone().text());
    const inspectionId = (await started.json() as { id: string }).id;
    for (;;) {
      const list = await (await fetch(new URL("/api/generation-inspections", studio.url))).json() as { jobs: Array<{ id: string; status: string; message?: string; result?: { videoRoute?: string; processing?: { route?: string }; frames: unknown[] } }> };
      const job = list.jobs.find(item => item.id === inspectionId)!;
      if (job.status !== "running" && job.status !== "queued") {
        assert.equal(job.status, "done", job.message ?? "Inspeção falhou");
        assert.equal(job.result?.videoRoute, "cef-vulkan");
        assert.equal(job.result?.processing?.route, "vulkan");
        assert.equal(job.result?.frames.length, 3);
        break;
      }
      assert.ok(Date.now() < deadline, "inspeção não terminou");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(await readFile(entry, "utf8"), original);
  } finally { await studio.close(); }
});
