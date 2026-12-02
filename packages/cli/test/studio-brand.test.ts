// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveChrome } from "@frankframes/engine";
import puppeteer from "puppeteer-core";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";
import type { BrandAsset, BrandKit } from "../src/studio-brand.ts";

type Studio = Awaited<ReturnType<typeof startStudio>>;
type Clip = { id: string; label: string; brandOrigin: string; start: number; track: number; text: string };
type Composition = { revision: string; clips: Clip[] };
const html = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="8"><div data-clip-id="original" data-start="0" data-duration="8" data-track="0"></div></main>';
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

function request(studio: Studio, path: string, body?: unknown): Promise<Response> {
  return fetch(new URL(path, studio.url), body === undefined ? undefined : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  const body = await response.text();
  assert.equal(response.status, status, body);
  return JSON.parse(body) as T;
}

const composition = async (studio: Studio) => json<Composition>(await request(studio, "/api/composition"));

test("EDT-154: kit local reutilizável com fonte, procedência, camadas e cópias independentes", { timeout: 90_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-brand-", async dir => {
    const projectA = join(dir, "a"), projectB = join(dir, "b");
    const entryA = join(projectA, "index.html"), entryB = join(projectB, "index.html");
    const brandKitDir = join(dir, "brand");
    await mkdir(projectA);
    await mkdir(projectB);
    await Promise.all([writeFile(entryA, html), writeFile(entryB, html)]);
    let a = await startStudio({ entry: entryA, brandKitDir });
    const b = await startStudio({ entry: entryB, brandKitDir });
    try {
      const base = "/api/brand/kits";
      const catalog = async (studio: Studio) => json<{ kits: BrandKit[]; fonts: { name: string; available: boolean }[] }>(await request(studio, base));
      const family = (await catalog(a)).fonts.find(font => font.name === "Inter" && font.available)?.name;
      if (!family) return t.skip("Inter indisponível no catálogo local");

      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 960 } });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        page.setDefaultTimeout(12_000);
        await page.goto(a.url);
        await page.click("#brandButton");
        await page.waitForFunction(() => !(document.getElementById("brandSaveKit") as HTMLButtonElement).disabled);
        await page.type("#brandKitName", "Brião");
        await page.type("#brandKitOrigin", "Manual de marca");
        await page.click("#brandSaveKit");
        await page.waitForFunction(() => Boolean((document.getElementById("brandKitSelect") as HTMLSelectElement).value));
        let kit = (await catalog(a)).kits[0]!;
        const endpoint = base + "/" + kit.id;
        const assets = endpoint + "/assets";
        const add = async (body: Record<string, unknown>, studio = a) => {
          const result = await json<{ kit: BrandKit; asset: BrandAsset }>(await request(studio, assets, { revision: kit.revision, asset: body }));
          kit = result.kit;
          return result.asset;
        };
        const insert = async (studio: Studio, asset: BrandAsset, start: number) => json<{ id: string; clips: string[]; src?: string }>(
          await request(studio, assets + "/" + asset.id + "/insert", {
            start, revision: kit.revision, compositionRevision: (await composition(studio)).revision,
          }),
        );

        const navy = await add({ kind: "color", name: "Azul", color: "#0f1b2d" });
        const type = await add({ kind: "font", name: "Inter da marca", family });
        const shape = await add({ kind: "shape", name: "Círculo", shape: "ellipse", color: "#f2c66e" });
        const upload = async () => json<{ src: string; reused: boolean }>(await fetch(
          new URL("/api/media?libraryOnly=1&name=logo.png", a.url), { method: "POST", body: new Uint8Array(png) },
        ));
        const uploaded = await upload();
        assert.equal(uploaded.reused, false);
        assert.deepEqual(await upload(), { ...uploaded, reused: true });
        assert.equal((await composition(a)).clips.length, 1);
        const sticker = await add({ kind: "sticker", name: "Logo", source: uploaded.src });
        const titleText = 'Folha & <dados>';
        const template = await add({ kind: "template", name: "Cartão", origin: "Guia editorial", family, shape: "rounded", color: "#0f1b2d", textColor: "#ffffff", text: titleText });
        assert.equal((await catalog(b)).kits[0]!.revision, kit.revision);
        assert.equal(sticker.origin, "Manual de marca");
        assert.deepEqual(Buffer.from(await (await request(b, assets + "/" + sticker.id + "/image")).arrayBuffer()), png);
        await Promise.all([insert(a, navy, 0), insert(b, type, 1)]);
        await insert(a, shape, 0);
        const aImage = await insert(a, sticker, 1);
        assert.deepEqual(await readFile(join(projectA, aImage.src!)), png);

        await page.click("#brandReload");
        await page.waitForFunction(id => Array.from((document.getElementById("brandAssetSelect") as HTMLSelectElement).options).some(option => option.value === id), {}, template.id);
        await page.waitForFunction(() => !(document.getElementById("brandAssetSelect") as HTMLSelectElement).disabled);
        await page.waitForFunction(count => document.querySelectorAll(".clip-bar").length === count, {}, (await composition(a)).clips.length);
        await page.select("#brandAssetSelect", template.id);
        const [inserted] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === assets + "/" + template.id + "/insert"),
          page.click("#brandInsert"),
        ]);
        assert.equal(inserted.status(), 200, await inserted.text());
        await page.waitForFunction(() => document.getElementById("brandDiagnostics")?.textContent?.includes("Ativo inserido"));
        await page.click("#brandClose");
        const aInfo = await composition(a);
        const aBox = aInfo.clips.find(clip => clip.label === "Cartão · fundo")!;
        const aText = aInfo.clips.find(clip => clip.label === "Cartão · texto")!;
        assert.ok(aBox && aText);
        assert.equal(aBox.start, aText.start);
        assert.equal(aText.track, aBox.track + 1);
        assert.equal(aText.text, titleText);
        assert.equal(aText.brandOrigin, "Brião · Guia editorial");
        assert.equal(await page.$eval("#clipBrandOrigin", element => element.textContent), "Procedência · Brião · Guia editorial");
        const preview = await browser.newPage(); preview.setDefaultTimeout(60_000);
        await preview.goto(new URL("/preview", a.url).href);
        const font = await preview.evaluate(async id => {
          const title = document.querySelector<HTMLElement>('[data-clip-id="' + id + '"]')!;
          const family = getComputedStyle(title).fontFamily;
          const faces = await document.fonts.load("16px " + family);
          return { family, statuses: faces.map(face => face.status) };
        }, aText.id);
        assert.match(font.family, /Inter/);
        assert.ok(font.statuses.length > 0 && font.statuses.every(status => status === "loaded"), JSON.stringify(font));
        const visualBefore = await preview.evaluate(({textId,boxId}) => {
          const title=document.querySelector<HTMLElement>('[data-clip-id="'+textId+'"]')!;
          const box=document.querySelector<HTMLElement>('[data-clip-id="'+boxId+'"]')!;
          const css=getComputedStyle(title),background=getComputedStyle(box);
          const rect=title.getBoundingClientRect();
          return {text:title.textContent,family:css.fontFamily,color:css.color,background:background.backgroundColor,rect:[rect.x,rect.y,rect.width,rect.height]};
        },{textId:aText.id,boxId:aBox.id});

        const savedA = await readFile(entryA, "utf8");
        const oldKit = kit;
        kit = (await json<{ kit: BrandKit }>(await request(b, endpoint, { revision: kit.revision, name: "Brião 2", origin: "Manual revisado" }))).kit;
        const revised = await add({ ...template, text: "Outra edição", color: "#123456" }, b);
        await json(await request(a, endpoint, { revision: oldKit.revision, name: "Obsoleto", origin: "Obsoleto" }), 409);
        await json(await request(b, assets + "/" + template.id + "/insert", { revision: kit.revision, start: 2, compositionRevision: "obsoleta" }), 409);
        const bTemplate = await insert(b, revised, 2);
        const bImage = await insert(b, sticker, 4);
        const bInfo = await composition(b);
        assert.equal(bInfo.clips.find(clip => clip.id === bTemplate.clips[1])?.brandOrigin, "Brião 2 · Guia editorial");
        const beforeEdit = await readFile(entryB, "utf8");
        await json(await request(b, "/api/clips/" + bTemplate.clips[1], { revision: bInfo.revision, text: "Só no projeto B" }));
        const edited = await readFile(entryB, "utf8");
        assert.equal(edited, beforeEdit.replace("Outra edição", "Só no projeto B"));
        await json(await request(b, "/api/undo", {}));
        assert.equal(await readFile(entryB, "utf8"), beforeEdit);
        await json(await request(b, "/api/redo", {}));
        assert.equal(await readFile(entryB, "utf8"), edited);

        kit = (await json<{ kit: BrandKit }>(await request(b, assets + "/" + sticker.id + "/delete", { revision: kit.revision }))).kit;
        assert.ok(!kit.assets.some(asset => asset.id === sticker.id));
        await writeFile(join(projectA, uploaded.src), "fonte original modificada");
        await a.close();
        a = await startStudio({ entry: entryA, brandKitDir });
        assert.equal(await readFile(entryA, "utf8"), savedA);
        assert.equal((await composition(a)).clips.find(clip => clip.id === aText.id)?.text, titleText);
        assert.deepEqual(await readFile(join(projectA, aImage.src!)), png);
        assert.deepEqual(await readFile(join(projectB, bImage.src!)), png);
        await preview.goto(new URL('/preview',a.url).href);
        const visualAfter=await preview.evaluate(async ({textId,boxId})=>{
          const title=document.querySelector<HTMLElement>('[data-clip-id="'+textId+'"]')!;
          const box=document.querySelector<HTMLElement>('[data-clip-id="'+boxId+'"]')!;
          const css=getComputedStyle(title),background=getComputedStyle(box);
          const faces=await document.fonts.load('16px '+css.fontFamily);
          const rect=title.getBoundingClientRect();
          return {visual:{text:title.textContent,family:css.fontFamily,color:css.color,background:background.backgroundColor,rect:[rect.x,rect.y,rect.width,rect.height]},statuses:faces.map(face=>face.status)};
        },{textId:aText.id,boxId:aBox.id});
        assert.deepEqual(visualAfter.visual,visualBefore);
        assert.ok(visualAfter.statuses.length>0 && visualAfter.statuses.every(status=>status==='loaded'),JSON.stringify(visualAfter.statuses));
      } finally { await browser.close(); }
    } finally { await Promise.all([a.close(), b.close()]); }
  });
});
