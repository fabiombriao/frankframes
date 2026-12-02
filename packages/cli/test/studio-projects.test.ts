// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { withTempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

const original = '<main data-composition-id="existente" data-width="640" data-height="360" data-fps="30" data-duration="5"></main>';
function post(url: string, route: string, body: unknown, origin?: string): Promise<Response> {
  return fetch(new URL(route, url), {
    method: "POST", headers: { "content-type": "application/json", ...(origin && { origin }) }, body: JSON.stringify(body),
  });
}

type Project = { entry: string; url: string };
type Catalog = { current: string; recent: Array<{ entry: string; available: boolean }> };
const catalog = async (url: string) => await (await fetch(new URL("/api/projects", url))).json() as Catalog;

test("EDT-125: projeto renomeado recupera journal pendente e cópia é recusada", {timeout:30000}, async () => {
  await withTempDir("ff-project-moved-pending-",async dir=>{
    const project=join(dir,"original"),moved=join(dir,"movido"),copy=join(dir,"copia"),entry=join(project,"index.html");
    await mkdir(project);const source=original.replace("</main>",'<div data-clip-id="a" data-duration="1"></div></main>');await writeFile(entry,source);
    const studio=await startStudio({entry,rememberProject:false});
    try{assert.equal((await post(studio.url,"/api/clips/a",{attributes:{"data-duration":"2"}})).status,200);}finally{await studio.close();}
    const previous=await readFile(entry,"utf8"),canonical=await realpath(project);
    const journal=join(tmpdir(),"frankframes-studio-transactions",createHash("sha256").update(canonical).digest("hex"),"journal.json");
    const module=new URL("../src/studio-server.ts",import.meta.url).href;
    const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {basename} from 'node:path';
      const entry=process.argv[1],rename=fs.renameSync;fs.renameSync=(from,to)=>{rename(from,to);if(to===entry&&basename(from).startsWith('.ff-transaction-'))process.exit(23)};
      syncBuiltinESMExports();const {startStudio}=await import(${JSON.stringify(module)});const studio=await startStudio({entry,rememberProject:false});
      await fetch(new URL('/api/clips/a',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({attributes:{'data-duration':'3'}})});`;
    const crashed=spawnSync(process.execPath,["--input-type=module","-e",code,entry],{encoding:"utf8",windowsHide:true,timeout:10000});assert.equal(crashed.status,23,crashed.stderr);
    const edited=await readFile(entry,"utf8");assert.match(edited,/data-duration="3"/);await cp(project,copy,{recursive:true});
    await assert.rejects(startStudio({entry:join(copy,"index.html"),rememberProject:false}),{code:"E_JOURNAL_PROJECT"});
    assert.equal(await readFile(join(copy,"index.html"),"utf8"),edited);await rename(project,moved);
    const recovered=await startStudio({entry:join(moved,"index.html"),rememberProject:false});
    try{
      await assert.rejects(stat(journal),{code:"ENOENT"});assert.equal(await readFile(join(moved,"index.html"),"utf8"),edited);
      assert.equal((await post(recovered.url,"/api/undo",{})).status,200);assert.equal(await readFile(join(moved,"index.html"),"utf8"),previous);
      assert.equal((await post(recovered.url,"/api/redo",{})).status,200);assert.equal(await readFile(join(moved,"index.html"),"utf8"),edited);
      assert.equal(await readFile(join(copy,"index.html"),"utf8"),edited);
    }finally{await recovered.close();}
  });
});

for (const relocated of [false,true]) test(`EDT-125: Studio recupera identificador parcial após queda (renomeado=${relocated})`, {timeout:30000}, async () => {
  await withTempDir("ff-project-partial-marker-",async dir=>{
    const project=join(dir,"original"),moved=join(dir,"movido"),copy=join(dir,"copia");await mkdir(project);
    const entry=join(project,"index.html"),source=original.replace("</main>",'<div data-clip-id="a" data-duration="1"></div></main>');await writeFile(entry,source);
    const module=new URL("../src/studio-server.ts",import.meta.url).href;
    const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const write=fs.writeFileSync;fs.writeFileSync=(fd,data,...args)=>{if(typeof data==='string'&&data.includes('"journal":')&&data.includes('"transactionId":')){fs.writeSync(fd,Buffer.from(data).subarray(0,35));process.exit(23)}return write(fd,data,...args)};syncBuiltinESMExports();const {startStudio}=await import(${JSON.stringify(module)});const studio=await startStudio({entry:process.argv[1],rememberProject:false});await fetch(new URL('/api/clips/a',studio.url),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({attributes:{'data-duration':'2'}})});`;
    const child=spawnSync(process.execPath,["--input-type=module","-e",code,entry],{encoding:"utf8",windowsHide:true,timeout:10000});assert.equal(child.status,23,child.stderr);
    assert.equal(await readFile(entry,"utf8"),source);
    if(relocated){await cp(project,copy,{recursive:true});await assert.rejects(startStudio({entry:join(copy,"index.html"),rememberProject:false}));await rename(project,moved);}
    const active=relocated?join(moved,"index.html"):entry,studio=await startStudio({entry:active,rememberProject:false});
    try{assert.match(await readFile(active,"utf8"),/data-duration="2"/);assert.equal((await post(studio.url,"/api/undo",{})).status,200);assert.equal(await readFile(active,"utf8"),source);}finally{await studio.close();}
  });
});

test("EDT-125: Projetos reabre um salvamento interrompido com mídia e histórico íntegros", { timeout: 30000 }, async () => {
  await withTempDir("ff-studio-restart-", async dir => {
    const project = join(dir, "Edição");
    const assets = join(project, "assets");
    await mkdir(assets, { recursive: true });
    const entry = join(project, "index.html");
    const home = join(dir, "home.html");
    const projectStoreDir = join(dir, "registry");
    const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+i0foAAAAASUVORK5CYII=", "base64");
    const media = join(assets, "quadro.png");
    await writeFile(media, image);
    const before = original.replace("</main>", '<img data-clip-id="foto" data-start="0" data-duration="1" src="assets/quadro.png"></main>');
    await writeFile(entry, before);
    await writeFile(home, original);
    const started = await startStudio({ entry, projectStoreDir, rememberProject: true });
    try {
      const edited = await post(started.url, "/api/clips/foto", { attributes: { "data-duration": "2" } });
      assert.equal(edited.status, 200, await edited.text());
    } finally { await started.close(); }
    const previous = await readFile(entry, "utf8");
    assert.match(previous, /data-duration="2"/);

    const histories = join(project, ".ff-studio-history");
    const [slot] = await readdir(histories);
    const history = join(histories, slot!, "index.json");
    const previousIndex = await readFile(history, "utf8");
    const canonical = await realpath(project);
    const journal = join(tmpdir(), "frankframes-studio-transactions", createHash("sha256").update(canonical).digest("hex"), "journal.json");
    const module = new URL("../src/studio-server.ts", import.meta.url).href;
    const code = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { basename } from "node:path";
      const [entry, projectStoreDir] = process.argv.slice(1);
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (to === entry && basename(from).startsWith(".ff-transaction-")) process.exit(23);
      };
      syncBuiltinESMExports();
      const { startStudio } = await import(${JSON.stringify(module)});
      const studio = await startStudio({ entry, projectStoreDir });
      try {
        const reply = await fetch(new URL("/api/clips/foto", studio.url), {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ attributes: { "data-duration": "3" } }),
        });
        console.error(reply.status, await reply.text());
      } finally { await studio.close(); }
    `;
    const crashed = spawnSync(process.execPath, ["--input-type=module", "-e", code, entry, projectStoreDir], {
      encoding: "utf8", windowsHide: true, timeout: 10000,
    });
    assert.equal(crashed.status, 23, crashed.stderr || String(crashed.error ?? ""));
    const recovered = await readFile(entry, "utf8");
    assert.match(recovered, /data-duration="3"/);
    assert.equal(await readFile(history, "utf8"), previousIndex);
    assert.equal((JSON.parse(await readFile(journal, "utf8")) as { completed: number }).completed, 0);

    const parent = await startStudio({ entry: home, projectStoreDir, rememberProject: false });
    const assertMedia = async (url: string) => {
      const list = await (await fetch(new URL("/api/library", url))).json();
      assert.deepEqual(list, [{ src: "assets/quadro.png", kind: "img", available: true }]);
      const layer = await fetch(new URL("/__ff_site/assets/quadro.png", url));
      assert.equal(layer.status, 200);
      assert.deepEqual(Buffer.from(await layer.arrayBuffer()), image);
      assert.equal((await fetch(new URL("/preview", url))).status, 200);
    };
    try {
      const reply = await post(parent.url, "/api/projects/open", { path: project });
      assert.equal(reply.status, 200, await reply.clone().text());
      const reopened = await reply.json() as Project;
      await assert.rejects(stat(journal), { code: "ENOENT" });
      assert.notEqual(await readFile(history, "utf8"), previousIndex);
      await assertMedia(reopened.url);
      const undo = await post(reopened.url, "/api/undo", {});
      assert.equal(undo.status, 200, await undo.text());
      assert.equal(await readFile(entry, "utf8"), previous);
      const redo = await post(reopened.url, "/api/redo", {});
      assert.equal(redo.status, 200, await redo.text());
      assert.equal(await readFile(entry, "utf8"), recovered);
    } finally { await parent.close(); }

    const moved = join(dir, "Edição movida");
    await rename(project, moved);
    const launcher = await startStudio({ entry: home, projectStoreDir, rememberProject: false });
    try {
      assert.ok((await catalog(launcher.url)).recent.some(item => item.entry === entry && !item.available));
      const response = await post(launcher.url, "/api/projects/open", { path: moved });
      assert.equal(response.status, 200, await response.clone().text());
      const reopened = await response.json() as Project;
      assert.equal(await readFile(reopened.entry, "utf8"), recovered);
      await assertMedia(reopened.url);
      const undo = await post(reopened.url, "/api/undo", {});
      assert.equal(undo.status, 200, await undo.text());
      assert.equal(await readFile(reopened.entry, "utf8"), previous);
      assert.deepEqual(await readFile(join(moved, "assets", "quadro.png")), image);
    } finally { await launcher.close(); }
  });
});

test("EDT-125: Projetos cria três proporções, abre sessões existentes e reencontra edição movida", { timeout: 55_000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-studio-projects-", async dir => {
    const projectStoreDir = join(dir, "registry");
    const existing = join(dir, "Existente");
    await mkdir(existing);
    const entry = join(existing, "index.html");
    await writeFile(entry, original);
    let studio = await startStudio({ entry, projectStoreDir, rememberProject: true });
    const opened: Project[] = [];
    try {
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1500, height: 940 } });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        page.setDefaultTimeout(12_000);
        await page.goto(studio.url);
        await page.click("#projectsButton");
        await page.waitForFunction(() => document.getElementById("projectRecentList")?.textContent?.includes("Atual"));
        const verticalFolder = join(dir, "Vídeo vertical");
        await page.type("#projectCreatePath", verticalFolder);
        await page.select("#projectFormat", "9:16");
        await page.click("#projectCreate");
        const link = await page.waitForSelector("#projectSessionLink:not([hidden])");
        const url = await link!.evaluate(anchor => (anchor as HTMLAnchorElement).href);
        const vertical = { url, entry: join(verticalFolder, "index.html") };
        opened.push(vertical);
        await page.goto(url);
        await page.waitForSelector("#insertTextButton:not([disabled])");
        const [inserted] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === "/api/clips" && response.request().method() === "POST"),
          page.click("#insertTextButton"),
        ]);
        assert.equal(inserted.status(), 200, await inserted.text());
        await page.waitForSelector(".clip-bar");
        assert.equal((await fetch(new URL("/preview", vertical.url))).status, 200);
        const layout = await (await fetch(new URL("/api/composition", vertical.url))).json() as { width: number; height: number; clips: unknown[] };
        assert.deepEqual([layout.width, layout.height, layout.clips.length], [1080, 1920, 1]);
      } finally { await browser.close(); }

      for (const [format, width, height] of [["16:9", 1920, 1080], ["1:1", 1080, 1080]] as const) {
        const path = join(dir, format.replace(":", "-"));
        const response = await post(studio.url, "/api/projects/create", { path, format });
        assert.equal(response.status, 201, await response.clone().text());
        const project = await response.json() as Project;
        opened.push(project);
        assert.equal(project.entry, join(path, "index.html"));
        const output = await (await fetch(new URL("/api/composition", project.url))).json() as { width: number; height: number; clips: unknown[] };
        assert.deepEqual([output.width, output.height, output.clips.length], [width, height, 0]);
        const reopened = await post(studio.url, "/api/projects/open", { path: project.entry });
        assert.deepEqual(await reopened.json(), project);
        assert.equal((await post(studio.url, "/api/projects/create", { path, format })).status, 409);
      }
      const forbidden = join(dir, "Origem externa");
      assert.equal((await post(studio.url, "/api/projects/create", { path: forbidden, format: "9:16" }, "https://example.invalid")).status, 403);
      await assert.rejects(stat(forbidden), { code: "ENOENT" });
      assert.equal(await readFile(entry, "utf8"), original);
      await studio.close();
      await assert.rejects(fetch(opened[0]!.url));

      const oldVertical = opened[0]!.entry;
      const moved = join(dir, "Vertical final");
      await rename(join(dir, "Vídeo vertical"), moved);
      studio = await startStudio({ entry, projectStoreDir });
      assert.ok((await catalog(studio.url)).recent.some(item => item.entry === oldVertical && !item.available));
      const response = await post(studio.url, "/api/projects/open", { path: moved });
      assert.equal(response.status, 200, await response.clone().text());
      const movedProject = await response.json() as Project;
      assert.ok((await catalog(studio.url)).recent.some(item => item.entry === movedProject.entry && item.available));
      assert.equal((await catalog(studio.url)).recent[0]?.entry, movedProject.entry);
      const undo = await post(movedProject.url, "/api/undo", {});
      assert.equal(undo.status, 200, await undo.clone().text());
      assert.equal((await undo.json() as { changed: boolean }).changed, true);
      assert.doesNotMatch(await readFile(movedProject.entry, "utf8"), /data-clip-id=/);
      assert.equal((await fetch(new URL("/preview", movedProject.url))).status, 200);
    } finally { await studio.close(); }
  });
});
