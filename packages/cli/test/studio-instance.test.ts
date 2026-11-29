import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { resolveFfmpeg } from "@frankframes/producer";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

test("identifica instâncias de uma subcomposição compartilhada", async () => {
  await withTempDir("ff-instance-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="root" data-duration="10"><div data-clip-id="a" data-composition-id="sub" data-composition-src="sub.html" data-start="1" data-duration="3"></div><div data-clip-id="b" data-composition-src="sub.html" data-start="5" data-duration="3"></div></main>');
    await writeFile(join(dir, "sub.html"), '<main data-composition-id="sub"><video data-clip-id="v" data-start="0.5" data-duration="1" src="v.mp4"></video></main>');
    const studio = await startStudio({ entry });
    try {
      const data = await (await fetch(new URL('/api/composition', studio.url))).json() as { instances: Array<{ id: string; instanceId: string; origin: string; absoluteStart: number }> };
      const clips = data.instances.filter(c => c.id === 'v');
      assert.equal(clips.length, 2);
      assert.notEqual(clips[0]!.instanceId, clips[1]!.instanceId);
      assert.deepEqual(clips.map(c => c.absoluteStart), [1.5, 5.5]);
      assert.deepEqual(clips.map(c => c.origin), ['sub.html', 'sub.html']);
      const again = await (await fetch(new URL('/api/composition', studio.url))).json() as typeof data;
      assert.deepEqual(again.instances, data.instances);
    } finally { await studio.close(); }
  });
});

test("resolve caminhos pela entrada e soma offsets de hosts aninhados", async () => {
  await withTempDir("ff-instance-nested-", async dir => {
    await mkdir(join(dir, "sub"));
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="root" data-duration="20"><div data-clip-id="a/b" data-composition-id="outer" data-composition-src="sub/outer.html" data-start="2" data-duration="10"></div></main>');
    await writeFile(join(dir, "sub", "outer.html"), '<main data-composition-id="outer"><div data-clip-id="host" data-composition-id="inner" data-composition-src="inner.html" data-start="3" data-duration="5"></div></main>');
    await writeFile(join(dir, "inner.html"), '<main data-composition-id="inner"><div data-clip-id="leaf" data-start="1" data-duration="2"></div></main>');
    const studio = await startStudio({ entry });
    try {
      const response = await fetch(new URL("/api/composition", studio.url));
      assert.equal(response.status, 200);
      const data = await response.json() as { instances: Array<{ id: string; instanceId: string; parentInstanceId: string | null; origin: string; absoluteStart: number | null; absoluteEnd: number | null }> };
      assert.deepEqual(data.instances.find(c => c.id === "leaf"), { id: "leaf", instanceId: "a%2Fb/host/leaf", parentInstanceId: "a%2Fb/host", origin: "inner.html", absoluteStart: 6, absoluteEnd: 8 });
    } finally { await studio.close(); }
  });
});

test("não expande além da profundidade aceita pelo compilador", async () => {
  await withTempDir("ff-instance-depth-", async dir => {
    const entry = join(dir, "index.html");
    const host = (id: number) => `<div data-clip-id="c${id}" data-composition-id="s${id}" data-composition-src="s${id}.html" data-start="0" data-duration="1"></div>`;
    await writeFile(entry, `<main data-composition-id="root" data-duration="1">${host(1)}</main>`);
    for (let i = 1; i <= 21; i++) await writeFile(join(dir, `s${i}.html`), `<main data-composition-id="s${i}">${host(i + 1)}</main>`);
    const studio = await startStudio({ entry });
    try {
      const response = await fetch(new URL("/api/composition", studio.url));
      assert.equal(response.status, 200);
      const data = await response.json() as { instances: Array<{ id: string }> };
      assert.equal(data.instances.at(-1)?.id, "c21");
      assert.equal(data.instances.some(c => c.id === "c22"), false);
    } finally { await studio.close(); }
  });
});


test("recusa IDs duplicados na mesma composição", async () => {
  await withTempDir("ff-instance-ambiguous-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="root" data-duration="10"><div data-clip-id="a" data-composition-id="sub" data-composition-src="sub.html" data-start="1" data-duration="3"></div><div data-clip-id="a" data-composition-id="sub" data-composition-src="sub.html" data-start="5" data-duration="3"></div></main>');
    await writeFile(join(dir, "sub.html"), '<main data-composition-id="sub"><video data-clip-id="v" data-start="0" data-duration="1" src="v.mp4"></video></main>');
    const studio = await startStudio({ entry });
    try {
      const response = await fetch(new URL("/api/composition", studio.url));
      assert.notEqual(response.status, 200);
    } finally { await studio.close(); }
  });
});
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";

test("timeline destaca somente a instância escolhida no preview e bloqueia edição legada", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-instance-browser-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-composition-src="sub.html" data-start="0" data-duration="10"></div><div data-clip-id="b" data-composition-id="sub" data-composition-src="sub.html" data-start="5" data-duration="5"></div></main>');
    await writeFile(join(dir, "sub.html"), `<main data-composition-id="sub"><style>[data-clip-id="v"] { width:40px }</style><div data-start="0" data-duration="1"></div><div data-clip-id="" data-start="0" data-duration="1"></div><div data-clip-id="   " data-start="0" data-duration="1"></div><div data-clip-id=" spaced " data-start="0" data-duration="1"></div><video data-clip-id="v" data-start="0" data-duration="2" src="v.mp4"></video><div data-clip-id="next" data-start="v + 1" data-duration="2" data-keyframes='[ { "time": 0, "opacity": 0 }, { "time": 1, "opacity": 1 } ]'></div></main>`);
    const { ffmpeg } = await resolveFfmpeg();
    execFileSync(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "color=red:s=32x32:d=2", "-c:v", "mpeg4", "-y", join(dir, "v.mp4")]);
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage();
      const preview = await fetch(new URL('/preview', studio.url));
      const previewHtml = await preview.text();
      assert.equal(preview.status, 200, previewHtml);
      assert.equal((previewHtml.match(/data-clip-id="v"/g) ?? []).length >= 2, true);
      assert.match(previewHtml, /data-ff-start-ref=/);
      assert.match(previewHtml, /data-start="v \+ 1"/);
      await page.goto(studio.url);
      await page.waitForSelector('[data-instance-id="a/v"]');
      const compiledClips = await page.evaluate(async () => {
        const html = await (await fetch('/preview')).text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return Array.from(doc.querySelectorAll('[data-clip-id="next"]')).map(el => ({ id: el.getAttribute('data-ff-instance-id'), start: el.getAttribute('data-ff-start'), authored: el.getAttribute('data-start'), motion: el.hasAttribute('data-ff-motion') }));
      });
      assert.equal(compiledClips.length, 2);
      assert.notEqual(compiledClips[0]!.id, compiledClips[1]!.id);
      assert.deepEqual(compiledClips.map(c => [c.start, c.authored, c.motion]), [['3000', 'v + 1', true], ['8000', 'v + 1', true]]);
      assert.deepEqual(await page.evaluate(async () => {
        const html = await (await fetch('/preview')).text();
        return Array.from(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('[data-clip-id="next"]')).map(el => el.getAttribute('data-ff-instance-id'));
      }), compiledClips.map(c => c.id));
      await page.waitForFunction(() => !!document.querySelector<HTMLIFrameElement>('#player')?.contentDocument?.querySelector('[data-clip-id="v"]'));
      assert.deepEqual(await page.evaluate(() => Array.from(document.querySelector<HTMLIFrameElement>('#player')!.contentDocument!.querySelectorAll('[data-clip-id="v"]')).map(el => getComputedStyle(el).width)), ['40px', '40px']);
      for (const id of ['a/div%230', 'b/div%230']) {
        await page.$eval(`[data-instance-id="${id}"]`, el => (el as HTMLElement).click());
        const selected = await page.evaluate(() => Array.from(document.querySelector<HTMLIFrameElement>('#player')!.contentDocument!.querySelectorAll('[data-ff-studio-selected]')).map(el => [el.parentElement?.closest('[data-clip-id]')?.getAttribute('data-clip-id'), el.getAttribute('data-clip-id')]));
        assert.deepEqual(selected, [[id[0], 'div#0']]);
      }
      for (const [local, authored] of [['div%231', ''], ['div%232', '   '], ['spaced', ' spaced ']]) {
        for (const host of ['a', 'b']) {
          await page.$eval(`[data-instance-id="${host}/${local}"]`, el => (el as HTMLElement).click());
          const selected = await page.evaluate(() => Array.from(document.querySelector<HTMLIFrameElement>('#player')!.contentDocument!.querySelectorAll('[data-ff-studio-selected]')).map(el => [el.parentElement?.closest('[data-clip-id]')?.getAttribute('data-clip-id'), el.getAttribute('data-clip-id'), el.getAttribute('data-ff-start')]));
          assert.deepEqual(selected, [[host, authored, host === 'a' ? '0' : '5000']]);
        }
      }
      for (const id of ['a/v', 'b/v']) {
        await page.evaluate(async (ms) => { await (document.querySelector<HTMLIFrameElement>('#player')!.contentWindow as any).__ff.seek(ms); }, id[0] === 'a' ? 500 : 5500);
        await page.$eval(`[data-instance-id="${id}"]`, el => (el as HTMLElement).click());
        const selected = await page.evaluate(() => {
          const doc = document.querySelector<HTMLIFrameElement>('#player')!.contentDocument!;
          return Array.from(doc.querySelectorAll('[data-ff-studio-selected]')).map(el => [el.parentElement?.closest('[data-clip-id]')?.getAttribute('data-clip-id'), el.tagName, getComputedStyle(el).visibility, getComputedStyle(el).outlineStyle]);
        });
        assert.deepEqual(selected, [[id[0], 'IMG', 'visible', 'solid']]);
        assert.equal(await page.$eval('#deleteButton', el => (el as HTMLButtonElement).disabled), true);
      }
    } finally { await browser.close(); await studio.close(); }
  });
});


test("destaca hosts identificados por composição e seus descendentes", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-instance-host-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-composition-id="outer" data-composition-src="outer.html" data-duration="10"></div></main>');
    await writeFile(join(dir, "outer.html"), '<main data-composition-id="outer"><div data-composition-id="inner" data-composition-src="inner.html" data-duration="5"></div></main>');
    await writeFile(join(dir, "inner.html"), '<main data-composition-id="inner"><div data-clip-id="leaf" data-start="1" data-duration="1"></div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.waitForSelector('[data-instance-id="outer/inner/leaf"]');
      await page.waitForFunction(() => !!document.querySelector<HTMLIFrameElement>('#player')?.contentDocument?.querySelector('[data-clip-id="leaf"]'));
      for (const [id, expected] of [['outer/inner', 'inner'], ['outer/inner/leaf', 'leaf']]) {
        await page.$eval(`[data-instance-id="${id}"]`, el => (el as HTMLElement).click());
        const selected = await page.evaluate(() => Array.from(document.querySelector<HTMLIFrameElement>('#player')!.contentDocument!.querySelectorAll('[data-ff-studio-selected]')).map(el => el.getAttribute('data-clip-id') ?? el.getAttribute('data-composition-id')));
        assert.deepEqual(selected, [expected]);
      }
    } finally { await browser.close(); await studio.close(); }
  });
});


test("instâncias repetidas preservam IDs dentro de raiz de template", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-template-instance-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-composition-id="sub" data-composition-src="sub.html" data-duration="10"></div><div data-clip-id="b" data-composition-id="sub" data-composition-src="sub.html" data-duration="10"></div></main>');
    await writeFile(join(dir, "sub.html"), '<main data-composition-id="sub"><div data-clip-id="host" data-composition-id="nested" data-duration="5"><template><section data-composition-id="template-root"><div data-start="0" data-duration="2"></div><div data-start="1" data-duration="2"></div></section></template></div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      for (const id of ['a/host/div%231', 'a/host/div%232', 'b/host/div%231', 'b/host/div%232']) {
        await page.waitForSelector(`[data-instance-id="${id}"]`);
        await page.$eval(`[data-instance-id="${id}"]`, el => (el as HTMLElement).click());
        const selected = await page.evaluate(() => Array.from(document.querySelector<HTMLIFrameElement>('#player')!.contentDocument!.querySelectorAll('[data-ff-studio-selected]')).map(el => [el.getAttribute('data-clip-id'), el.getAttribute('data-ff-start')]));
        assert.deepEqual(selected, [[decodeURIComponent(id.split('/').at(-1)!), id.endsWith('%231') ? '0' : '1000']]);
      }
    } finally { await browser.close(); await studio.close(); }
  });
});
