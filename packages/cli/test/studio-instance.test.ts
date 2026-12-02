import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { resolveFfmpeg } from "@frankframes/producer";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.evaluateOnNewDocument(() => {
        const NativeEventSource = window.EventSource;
        window.EventSource = class extends NativeEventSource {
          constructor(url: string | URL, options?: EventSourceInit) {
            super(url, options);
            this.addEventListener('message', event => {
              if (String((event as MessageEvent).data).trim() === 'change') (window as any).__testWatcherChange = true;
            });
          }
        };
      });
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
      await page.$eval('[data-instance-id="a/next"]', el => (el as HTMLElement).click());
      assert.equal(await page.$eval('#instanceColorForm', el => (el as HTMLElement).hidden), false);
      await page.evaluate(() => {
        (window as any).__testWatcherChange = false;
        document.querySelector<HTMLIFrameElement>('#player')!.addEventListener('load', () => {
          if ((window as any).__testWatcherChange && document.querySelector('#instanceColorStatus')?.textContent === 'Cor salva.') {
            (window as any).__testFinalPreview = true;
          }
        });
      });
      await page.$eval('#instanceColor', el => { (el as HTMLInputElement).value = '#ff0000'; });
      await page.$eval('#instanceColorForm', el => (el as HTMLFormElement).requestSubmit());
      await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent === 'Cor salva.');
      await page.waitForFunction(() => {
        const doc = document.querySelector<HTMLIFrameElement>('#player')?.contentDocument;
        const selected = doc?.querySelectorAll('[data-ff-studio-selected]');
        return (window as any).__testFinalPreview && doc?.readyState === 'complete' && selected?.length === 1 && selected[0]?.getAttribute('data-ff-public-instance-id') === 'a/next';
      });
      assert.match(await readFile(entry, 'utf8'), /#ff0000/);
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
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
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
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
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
import { prepare } from "@frankframes/producer";
import { parse } from "parse5";

test("IDs públicos identificam exatamente os elementos compilados no preview e render", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-public-binding-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, `<main data-composition-id="root" data-duration="10"><div data-clip-id="a/b &amp; %" data-var-attr="data-clip-id:host" data-composition-src="outer.html" data-duration="5"></div><div data-clip-id="second" data-composition-src="outer.html" data-duration="5"></div><aside data-ff-public-instance-id="forged"></aside></main>`);
    await writeFile(join(dir, "outer.html"), `<main data-composition-id="outer"><div data-composition-src="inner.html" data-duration="3"></div></main>`);
    await writeFile(join(dir, "inner.html"), `<main data-composition-id="inner"><style>[data-clip-id=" special & value "], [data-clip-id="new"] { color: red }</style><div data-clip-id=" special &amp; value " data-var-attr="data-clip-id:id" data-ff-public-instance-id="forged" data-start="0" data-duration="1"></div><div data-start="1" data-duration="1"></div></main>`);
    const sources = await Promise.all([entry, join(dir, "outer.html"), join(dir, "inner.html")].map(file => readFile(file)));
    const studio = await startStudio({ entry });
    try {
      const data = await (await fetch(new URL("/api/composition", studio.url))).json() as { instances: { instanceId: string }[] };
      const response = await fetch(new URL("/preview", studio.url));
      assert.equal(response.status, 200);
      const preview = await response.text();
      const render = (await prepare({ entry, vars: { id: "new", host: "newhost" } })).compiledHtml;
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
      try { for (const html of [preview, render]) {
        const nodes: any[] = [];
        const walk = (n: any) => { if (n.attrs) nodes.push(n); for (const c of n.childNodes ?? []) walk(c); if (n.content) walk(n.content); };
        walk(parse(html));
        const values = nodes.flatMap(n => n.attrs.filter((a: any) => a.name === "data-ff-public-instance-id").map((a: any) => a.value));
        assert.deepEqual(values.sort(), data.instances.map(i => i.instanceId).sort());
        assert.equal(values.includes("forged"), false);
        for (const host of ["a%2Fb%20%26%20%25", "second"]) {
          const expectedHost = host === "second" ? "second" : html === render ? "newhost" : "a/b & %";
          for (const [suffix, expected] of [["", expectedHost], ["/div%230", "div#0"], ["/div%230/div%231", "div#1"]]) {
            const id = host + suffix;
            const element = nodes.find(n => n.attrs.some((a: any) => a.name === "data-ff-public-instance-id" && a.value === id));
            assert.ok(element, id);
            assert.equal(element.attrs.find((a: any) => a.name === "data-clip-id")?.value, expected, id);
            if (suffix) {
              let parent = element.parentNode;
              while (parent && !parent.attrs?.some((a: any) => a.name === "data-ff-public-instance-id" && a.value === host)) parent = parent.parentNode;
              assert.ok(parent, `host de ${id}`);
            }
          }
          const id = `${host}/div%230/special%20%26%20value`;
          assert.ok(data.instances.some(i => i.instanceId === id));
          const element = nodes.find(n => n.attrs.some((a: any) => a.name === "data-ff-public-instance-id" && a.value === id));
          assert.ok(element, id);
          assert.equal(element.attrs.find((a: any) => a.name === "data-clip-id")?.value, html === render ? "new" : " special & value ");
          assert.equal(element.parentNode.attrs.find((a: any) => a.name === "data-ff-public-instance-id")?.value, `${host}/div%230`);
        }
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        await page.setContent(html);
        for (const host of ["a%2Fb%20%26%20%25", "second"]) {
          const id = `${host}/div%230/special%20%26%20value`;
          const color = await page.evaluate(value => {
            const element = Array.from(document.querySelectorAll("[data-ff-public-instance-id]")).find(el => el.getAttribute("data-ff-public-instance-id") === value)!;
            return getComputedStyle(element).color;
          }, id);
          assert.equal(color, "rgb(255, 0, 0)");
        }
        await page.close();
      } } finally { await browser.close(); }
      assert.deepEqual(await Promise.all([entry, join(dir, "outer.html"), join(dir, "inner.html")].map(file => readFile(file))), sources);
    } finally { await studio.close(); }
  });
});

test("recusa edição quando a fonte compartilhada muda o alvo de ID automático", async () => {
  await withTempDir("ff-instance-stale-", async dir => {
    const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
    const root = '<main data-composition-id="root" data-duration="3"><div data-clip-id="a" data-composition-src="sub.html" data-duration="3"></div></main>';
    await writeFile(entry, root);
    await writeFile(sub, '<main data-composition-id="sub"><div data-start="1" data-duration="1">alvo</div></main>');
    const studio = await startStudio({ entry });
    try {
      const data = await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string; instanceRevision: string; instances: { instanceId: string }[] };
      const id = data.instances.find(item => item.instanceId.startsWith('a/'))!.instanceId;
      await writeFile(sub, '<main data-composition-id="sub"><div data-start="0" data-duration="1">novo</div><div data-start="1" data-duration="1">alvo</div></main>');
      const response = await fetch(new URL('/api/instances/color', studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ instanceId: id, color: '#ff0000', revision: data.revision, instanceRevision: data.instanceRevision }) });
      assert.equal(response.status, 409);
      assert.equal((await response.json() as { code: string }).code, 'E_SOURCE_STALE');
      assert.equal(await readFile(entry, 'utf8'), root);
    } finally { await studio.close(); }
  });
});

test("formulário mostra conflito e erro de rede sem anunciar sucesso", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-instance-errors-", async dir => {
    const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
    await writeFile(entry, '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="3"><div data-clip-id="a" data-composition-src="sub.html" data-duration="3"></div></main>');
    await writeFile(sub, '<main data-composition-id="sub"><div data-clip-id="text" data-start="0" data-duration="1">alvo</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      await page.waitForSelector('[data-instance-id="a/text"]');
      await page.$eval('[data-instance-id="a/text"]', el => (el as HTMLElement).click());
      await writeFile(sub, '<main data-composition-id="sub"><div data-clip-id="text" data-start="0" data-duration="1">mudou</div></main>');
      await page.$eval('#instanceColorForm', el => (el as HTMLFormElement).requestSubmit());
      await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent?.includes('mudaram'));
      await page.setRequestInterception(true);
      page.on('request', request => { if (request.url().endsWith('/api/instances/color')) void request.abort(); else void request.continue(); });
      await page.$eval('#instanceColorForm', el => (el as HTMLFormElement).requestSubmit());
      await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent?.includes('Falha de rede'));
      assert.doesNotMatch(await page.$eval('#instanceColorStatus', el => el.textContent || ''), /Cor salva/);
    } finally { await browser.close(); await studio.close(); }
  });
});

test("EDT-115: duas abas preservam o HTML legado e a edição confirmada após conflito", { timeout: 45000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-instance-conflict-", async dir => {
    const entry = join(dir, "index.html");
    const sub = join(dir, "sub.html");
    const legacy = Buffer.from([
      "<!doctype html>",
      '<main data-composition-id="root" data-width="640" data-height="360" data-fps="30" data-duration="3">',
      '  <div data-clip-id="a" data-composition-src="sub.html" data-start="0" data-duration="1"></div>',
      '  <div data-clip-id="b" data-composition-src="sub.html" data-start="1" data-duration="1"></div>',
      "</main>",
      "",
    ].join("\r\n"));
    const shared = Buffer.from('<main data-composition-id="sub">\r\n <p data-clip-id="title" data-start="0" data-duration="1">Definição compartilhada</p>\r\n</main>\r\n');
    await writeFile(entry, legacy);
    await writeFile(sub, shared);
    const studio = await startStudio({ entry, rememberProject: false });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    const observed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const route = "/api/instances/color";
    const selection = '[data-instance-id="a/title"]';
    try {
      const [first, second] = await Promise.all([browser.newPage(), browser.newPage()]);
      await Promise.all([first, second].map(async page => {
        await page.goto(studio.url);
        await page.waitForSelector(selection);
        await page.waitForFunction(() => (document.querySelector("#player") as HTMLIFrameElement)
          .contentDocument?.querySelector('[data-ff-public-instance-id="b/title"]'));
        await page.$eval(selection, el => (el as HTMLElement).click());
      }));
      assert.deepEqual(await readFile(entry), legacy);
      assert.deepEqual(await readFile(sub), shared);

      await second.setRequestInterception(true);
      second.on("request", request => {
        if (!request.url().endsWith(route) || request.method() !== "POST") { void request.continue(); return; }
        observed.resolve();
        void release.promise.then(() => request.continue());
      });
      const save = (page: typeof first, value: string) => page.$eval("#instanceColorForm", (form, color) => {
        (form.querySelector("#instanceColor") as HTMLInputElement).value = color;
        (form as HTMLFormElement).requestSubmit();
      }, value);
      const rejected = second.waitForResponse(response => response.url().endsWith(route));
      await save(second, "#0000ff");
      await observed.promise;
      const accepted = first.waitForResponse(response => response.url().endsWith(route));
      await save(first, "#ff0000");
      assert.equal((await accepted).status(), 200);
      const latest = await readFile(entry);
      assert.match(latest.toString(), /#ff0000/);
      release.resolve();
      assert.equal((await rejected).status(), 409);
      await second.waitForFunction(() => /mudou|mudaram/.test(document.querySelector("#instanceColorStatus")?.textContent || ""));
      assert.deepEqual(await readFile(entry), latest);
      assert.deepEqual(await readFile(sub), shared);

      await second.reload();
      await second.waitForSelector(selection);
      await second.$eval(selection, el => (el as HTMLElement).click());
      assert.equal(await second.$eval("#instanceColor", el => (el as HTMLInputElement).value), "#ff0000");
      const undo = second.waitForResponse(response => response.url().endsWith("/api/undo"));
      await second.locator("#undoButton:not([disabled])").click();
      assert.equal((await undo).status(), 200);
      await second.waitForSelector("#undoButton[disabled]");
      assert.deepEqual(await readFile(entry), legacy);
      assert.deepEqual(await readFile(sub), shared);
    } finally {
      release.resolve();
      await browser.close();
      await studio.close();
    }
  });
});

test("cor de instância persiste e participa do histórico sem alterar a fonte", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-instance-color-", async dir => {
    const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
    const source = '<main data-composition-id="sub"><div data-clip-id="text" data-start="0" data-duration="1">Texto</div></main>';
    await writeFile(entry, '<main data-composition-id="root" data-duration="2"><div data-clip-id="a" data-composition-src="sub.html" data-duration="1"></div><div data-clip-id="b" data-composition-src="sub.html" data-duration="1"></div></main>');
    await writeFile(sub, source);
    const studio = await startStudio({ entry });
    try {
      const data = await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string; instanceRevision: string };
      const post = (path: string, body: object = {}) => fetch(new URL(path, studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await post('/api/instances/color', { instanceId: 'a/text', color: '#ff0000', revision: data.revision, instanceRevision: data.instanceRevision })).status, 200);
      const html = (await prepare({ entry })).compiledHtml;
      assert.match(html, /data-ff-public-instance-id="a\/text"/);
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000);
        await page.setContent(html);
        const colors = await page.evaluate(() => ["a/text", "b/text"].map(id => getComputedStyle(Array.from(document.querySelectorAll("[data-ff-public-instance-id]")).find(el => el.getAttribute("data-ff-public-instance-id") === id)!).color));
        assert.deepEqual(colors, ["rgb(255, 0, 0)", "rgb(0, 0, 0)"]);
      } finally { await browser.close(); }
      assert.match(await readFile(entry, 'utf8'), /#ff0000/);
      assert.equal(await readFile(sub, 'utf8'), source);
      assert.equal((await post('/api/undo')).status, 200);
      assert.doesNotMatch(await readFile(entry, 'utf8'), /#ff0000/);
      assert.equal((await post('/api/redo')).status, 200);
      assert.match(await readFile(entry, 'utf8'), /#ff0000/);
      const stale = await post('/api/instances/color', { instanceId: 'a/text', color: '#00ff00', revision: data.revision, instanceRevision: data.instanceRevision });
      assert.equal(stale.status, 409);
    } finally { await studio.close(); }
    const reopened = await startStudio({ entry });
    try {
      const preview = await (await fetch(new URL('/preview', reopened.url))).text();
      assert.match(preview, /#ff0000/);
      assert.equal(await readFile(sub, 'utf8'), source);
    } finally { await reopened.close(); }
  });
});

test("interface mantém cor e histórico coerentes durante salvamento de ID especial", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-instance-ui-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="root" data-duration="5"><div data-clip-id="a/b" data-composition-src="sub.html" data-start="0" data-duration="5"></div></main>');
    await writeFile(join(dir, "sub.html"), '<main data-composition-id="sub"><div data-clip-id="x &amp; y" data-start="0" data-duration="2">texto</div></main>');
    const studio = await startStudio({ entry });
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000);
      await page.goto(studio.url);
      const selector = '[data-instance-id="a%2Fb/x%20%26%20y"]';
      await page.waitForSelector(selector);
      await page.$eval(selector, el => (el as HTMLElement).click());
      await page.$eval('.clip-bar[data-clip-id="a/b"]', el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      assert.equal(await page.$eval('#instanceColorForm', el => (el as HTMLElement).hidden), true);
      await page.$eval(selector, el => (el as HTMLElement).click());
      await page.$eval('#instanceColor', el => { (el as HTMLInputElement).value = '#123456'; });
      await page.setRequestInterception(true);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let observed!: () => void;
      const requested = new Promise<void>(resolve => { observed = resolve; });
      page.on('request', request => { if (request.url().endsWith('/api/instances/color')) { observed(); void held.then(() => request.continue()); } else void request.continue(); });
      await page.$eval('#instanceColorForm', el => (el as HTMLFormElement).requestSubmit());
      await requested;
      assert.equal(await page.$eval('#instanceColor', el => (el as HTMLInputElement).disabled), true);
      release();
      await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent === 'Cor salva.');
      assert.equal(await page.$eval('#undoButton', el => (el as HTMLButtonElement).disabled), false);
      const preview = await (await fetch(new URL('/preview', studio.url))).text();
      const check = await browser.newPage(); check.setDefaultTimeout(60_000);
      await check.setContent(preview);
      assert.equal(await check.evaluate(() => getComputedStyle(Array.from(document.querySelectorAll('[data-ff-public-instance-id]')).find(el => el.getAttribute('data-ff-public-instance-id') === 'a%2Fb/x%20%26%20y')!).color), 'rgb(18, 52, 86)');
      await check.close();
      const enabled = (selector: string) => page.waitForFunction(sel => !(document.querySelector(sel) as HTMLButtonElement | null)?.disabled, {}, selector);
      const clickUntil = async (selector: string, expected: string) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          await enabled(selector);
          await page.$eval(selector, el => (el as HTMLElement).click());
          try {
            await page.waitForFunction((exp) => (document.querySelector<HTMLInputElement>('#instanceColor')?.value === exp), { timeout: 5000 }, expected);
            return;
          } catch (error) { if (attempt === 2) throw error; }
        }
      };
      await enabled('#undoButton');
      await page.$eval('#undoButton', el => (el as HTMLElement).click());
      await page.waitForFunction(() => !(document.querySelector<HTMLButtonElement>('#redoButton')?.disabled));
      assert.doesNotMatch(await readFile(entry, 'utf8'), /#123456/);
      await page.waitForFunction(() => (document.querySelector<HTMLInputElement>('#instanceColor')?.value === '#000000'));
      await clickUntil('#redoButton', '#123456');
      await clickUntil('#undoButton', '#000000');
      await page.$eval('#instanceColor', el => { (el as HTMLInputElement).value = '#abcdef'; });
      await page.$eval('#instanceColorForm', el => (el as HTMLFormElement).requestSubmit());
      await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent === 'Cor salva.');
      assert.match(await readFile(entry, 'utf8'), /#abcdef/);
      assert.equal(await page.$eval('#redoButton', el => (el as HTMLButtonElement).disabled), true);
      await clickUntil('#undoButton', '#000000');
      await clickUntil('#redoButton', '#abcdef');
      assert.match(await readFile(entry, 'utf8'), /#abcdef/);
      await writeFile(join(dir, 'sub.html'), '<main data-composition-id="sub"><div data-clip-id="x &amp; y" data-start="0" data-duration="2">externo</div></main>');
      await enabled('#undoButton');
      await page.$eval('#undoButton', el => (el as HTMLElement).click());
      await page.waitForFunction(() => !(document.querySelector<HTMLButtonElement>('#redoButton')?.disabled));
      await page.$eval('#instanceColor', el => { (el as HTMLInputElement).value = '#111111'; });
      await page.$eval('#instanceColorForm', el => (el as HTMLFormElement).requestSubmit());
      await page.waitForFunction(() => /mudou|mudaram/.test(document.querySelector('#instanceColorStatus')?.textContent || ''));
      assert.doesNotMatch(await readFile(entry, 'utf8'), /#111111/);
    } finally { await browser.close(); await studio.close(); }
  });
});


test("instância restaura cor, tamanho e opacidade da cascata com histórico", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  await withTempDir("ff-instance-reset-", async dir => {
    const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
    const source = '<main data-composition-id="sub"><style>.base { color:rgb(20,30,40);font-size:31px;opacity:0.8 }</style><div class="base" data-clip-id="text" data-start="0" data-duration="1">Texto</div></main>';
    await writeFile(entry, '<main data-composition-id="root" data-duration="2"><div data-clip-id="a" data-composition-src="sub.html" data-duration="1"></div><div data-clip-id="b" data-composition-src="sub.html" data-duration="1"></div></main>');
    await writeFile(sub, source);
    const studio = await startStudio({ entry });
    const post = (path: string, body: object = {}) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const revisions = async () => await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string; instanceRevision: string };
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
    try {
      for (const [property, value] of [['color', '#ff0000'], ['font-size', '24px'], ['opacity', '0.5']]) {
        assert.equal((await post('/api/instances/property', { instanceId: 'a/text', property, value, ...(await revisions()) })).status, 200);
      }
      const originalOverrides = await readFile(entry, 'utf8');
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setViewport({ width: 1600, height: 900 });
      const visual = async () => {
        await page.setContent((await prepare({ entry })).compiledHtml);
        return page.evaluate(() => ['a/text', 'b/text'].map(id => {
          const el = Array.from(document.querySelectorAll('[data-ff-public-instance-id]')).find(node => node.getAttribute('data-ff-public-instance-id') === id)!;
          const style = getComputedStyle(el); return [style.color, style.fontSize, style.opacity];
        }));
      };
      assert.deepEqual(await visual(), [['rgb(255, 0, 0)', '24px', '0.5'], ['rgb(20, 30, 40)', '31px', '0.8']]);
      await page.goto(studio.url);
      await page.waitForSelector('[data-instance-id="a/text"]');
      await page.$eval('[data-instance-id="a/text"]', el => (el as HTMLElement).click());
      assert.match(await page.$eval('#instanceColorState', el => el.textContent || ''), /Cor definida/);
      for (const id of ['instanceColorReset', 'instanceFontSizeReset', 'instanceOpacityReset']) {
        const response = page.waitForResponse(r => r.url().endsWith('/api/instances/property') && r.request().method() === 'POST');
        await page.click('#' + id); assert.equal((await response).status(), 200);
        await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent?.includes('Propriedade salva'));
      }
      const reset = await readFile(entry, 'utf8');
      assert.match(await page.$eval('#instanceColorState', el => el.textContent || ''), /Sem cor/);
      assert.doesNotMatch(reset, /data-ff-instance-(color|font-size|opacity)-/);
      assert.equal(await readFile(sub, 'utf8'), source);
      const historyBefore = await (await fetch(new URL('/api/history', studio.url))).json();
      assert.equal((await post('/api/instances/property', { instanceId: 'a/text', property: 'opacity', value: null, ...(await revisions()) })).status, 200);
      assert.equal(await readFile(entry, 'utf8'), reset);
      assert.deepEqual(await (await fetch(new URL('/api/history', studio.url))).json(), historyBefore);
      assert.deepEqual(await visual(), [['rgb(20, 30, 40)', '31px', '0.8'], ['rgb(20, 30, 40)', '31px', '0.8']]);
      for (let i = 0; i < 3; i++) assert.equal((await post('/api/undo')).status, 200);
      assert.equal(await readFile(entry, 'utf8'), originalOverrides);
      for (let i = 0; i < 3; i++) assert.equal((await post('/api/redo')).status, 200);
      assert.equal(await readFile(entry, 'utf8'), reset);
      await studio.close();
      const reopened = await startStudio({ entry });
      try {
        const data = await (await fetch(new URL('/api/composition', reopened.url))).json() as { instanceProperties: object; instanceColors: object };
        assert.deepEqual(data.instanceColors, {}); assert.deepEqual(data.instanceProperties, {});
        assert.equal(await readFile(sub, 'utf8'), source);
      } finally { await reopened.close(); }
    } finally { await browser.close(); await studio.close(); }
  });
});

test("propriedades independentes preservam instâncias compartilhadas e cascata", async t => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withTempDir("ff-instance-properties-", async dir => {
    const entry = join(dir, "index.html"), sub = join(dir, "sub.html");
    const source = '<main data-composition-id="sub"><style>#specific { font-size: 31px }</style><div id="specific" data-clip-id="text" data-start="0" data-duration="1">Texto</div></main>';
    await writeFile(entry, '<main data-composition-id="root" data-duration="2"><div data-clip-id="a" data-composition-src="sub.html" data-duration="1"></div><div data-clip-id="b" data-composition-src="sub.html" data-duration="1"></div></main>');
    await writeFile(sub, source);
    const studio = await startStudio({ entry });
    const post = (path: string, body: object = {}) => fetch(new URL(path, studio.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const initial = await (await fetch(new URL('/api/composition', studio.url))).json() as { revision: string; instanceRevision: string };
      for (const [property, value] of [['font-size', '24px'], ['background-color', '#123456'], ['opacity', '0.5']]) {
        const revisions = await (await fetch(new URL('/api/composition', studio.url))).json() as typeof initial;
        assert.equal((await post('/api/instances/property', { instanceId: 'a/text', property, value, ...revisions })).status, 200);
      }
      assert.equal((await post('/api/instances/property', { instanceId: 'a/text', property: 'opacity', value: '0.2', ...initial })).status, 409);
      const html = (await prepare({ entry })).compiledHtml;
      const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
      try {
        const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.setContent(html);
        const styles = await page.evaluate(() => ['a/text', 'b/text'].map(id => { const s = getComputedStyle(Array.from(document.querySelectorAll('[data-ff-public-instance-id]')).find(el => el.getAttribute('data-ff-public-instance-id') === id)!); return [s.fontSize, s.backgroundColor, s.opacity]; }));
        assert.deepEqual(styles, [['31px', 'rgb(18, 52, 86)', '0.5'], ['31px', 'rgba(0, 0, 0, 0)', '1']]);
        await page.goto(studio.url);
        await page.waitForSelector('[data-instance-id="a/text"]');
        await page.$eval('[data-instance-id="a/text"]', el => (el as HTMLElement).click());
        assert.equal(await page.$eval('#instanceOpacity', el => (el as HTMLInputElement).value), '0.5');
        await page.$eval('#instanceOpacity', el => { (el as HTMLInputElement).value = '0.7'; });
        await page.$eval('[data-instance-property="opacity"]', el => (el as HTMLElement).click());
        await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent?.includes('Propriedade salva'));
        assert.match(await readFile(entry, 'utf8'), /opacity:0.7/);
        assert.match(await readFile(entry, 'utf8'), /background-color:#123456/);
        let release!: () => void, observed!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const seen = new Promise<void>(resolve => { observed = resolve; });
        await page.setRequestInterception(true);
        const intercept = (request: import('puppeteer-core').HTTPRequest) => {
          if (request.url().endsWith('/api/instances/property')) { observed(); void held.then(() => request.continue()); }
          else void request.continue();
        };
        page.on('request', intercept);
        await page.$eval('#instanceBackgroundReset', el => (el as HTMLElement).click());
        await seen;
        await page.$eval('[data-instance-id="b/text"]', el => (el as HTMLElement).click());
        assert.match(await page.$eval('#instanceColorStatus', el => el.textContent || ''), /Aguarde/);
        assert.equal(await page.$eval('#instanceColorId', el => el.textContent), 'a/text');
        release();
        await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent?.includes('Propriedade salva'));
        page.off('request', intercept); await page.setRequestInterception(false);
        assert.doesNotMatch(await readFile(entry, 'utf8'), /background-color:#123456/);
        await page.click('#undoButton');
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>('#instanceBackground')?.value === '#123456');
        await page.click('#redoButton');
        await page.waitForFunction(() => document.querySelector('#instanceBackgroundState')?.textContent?.includes('Sem fundo'));
        await page.reload(); await page.waitForSelector('[data-instance-id="a/text"]');
        await page.$eval('[data-instance-id="a/text"]', el => (el as HTMLElement).click());
        assert.match(await page.$eval('#instanceBackgroundState', el => el.textContent || ''), /Sem fundo/);
        await page.setRequestInterception(true);
        const failNetwork = (request: import('puppeteer-core').HTTPRequest) => { if (request.url().endsWith('/api/instances/property')) void request.abort(); else void request.continue(); };
        page.on('request', failNetwork);
        await page.$eval('[data-instance-property="opacity"]', el => (el as HTMLElement).click());
        await page.waitForFunction(() => document.querySelector('#instanceColorStatus')?.textContent?.includes('Falha de rede'));
        page.off('request', failNetwork); await page.setRequestInterception(false);
        await writeFile(sub, source + '<!-- alteração externa -->');
        await page.$eval('[data-instance-property="opacity"]', el => (el as HTMLElement).click());
        await page.waitForFunction(() => /mudou|mudaram/.test(document.querySelector('#instanceColorStatus')?.textContent || ''));
        await writeFile(sub, source);
        const restored = await prepare({ entry });
        await page.setContent(restored.compiledHtml);
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-ff-public-instance-id="a/text"]')!).backgroundColor), 'rgba(0, 0, 0, 0)');
      } finally { await browser.close(); }
      assert.equal(await readFile(sub, 'utf8'), source);
      assert.equal((await post('/api/undo')).status, 200);
      assert.match(await readFile(entry, 'utf8'), /background-color:#123456/);
      assert.equal((await post('/api/redo')).status, 200);
      assert.doesNotMatch(await readFile(entry, 'utf8'), /background-color:#123456/);
    } finally { await studio.close(); }
  });
});
