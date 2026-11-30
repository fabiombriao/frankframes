// FrankFrames — proprietário. Ver LICENSE na raiz.
// EDT-97: editar no Studio o texto das legendas geradas por `frankframes captions` (API e interface no Chrome).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import puppeteer from "puppeteer-core";
import { openSessionFor, resolveChrome, startServer } from "@frankframes/engine";
import { prepare } from "../../producer/src/render.ts";
import { buildCaptionComposition, readCaptionFile } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

/** Segmento com as palavras repartidas por igual, sem pausa que o divida. */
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

const entryHtml = (titleId = "titulo", src = "compositions/legendas.html"): string => `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body{margin:0;background:#223}</style></head><body>
<div data-composition-id="main" data-root="true" data-width="1080" data-height="1920" data-fps="10" data-duration="6" style="position:relative;width:1080px;height:1920px">
  <div data-clip-id="legendas" data-composition-id="legendas" data-composition-src="${src}" data-start="0.5" data-duration="4.5" data-track="1" style="position:absolute;inset:0;overflow:hidden"></div>
  <div data-clip-id="outro" data-composition-id="outro" data-composition-src="compositions/outro.html" data-start="0" data-duration="2" data-track="2" style="position:absolute;inset:0"></div>
  <div data-clip-id="${titleId}" data-start="0" data-duration="2" data-track="3" style="position:absolute;top:100px">Título</div>
</div>
</body></html>
`;

interface Studio {
  url: string;
  entry: string;
  captions: string;
}

async function withStudio(task: (studio: Studio, dir: string) => Promise<void>, entrySource = entryHtml()): Promise<void> {
  await withTempDir("ff-studio-captions-", async (dir) => {
    const project = join(dir, "projeto");
    await mkdir(join(project, "compositions"), { recursive: true });
    const entry = join(project, "index.html");
    const captions = join(project, "compositions", "legendas.html");
    await writeFile(entry, entrySource, "utf8");
    await writeFile(captions, CAPTIONS, "utf8");
    await writeFile(join(project, "compositions", "outro.html"), PLAIN, "utf8");
    const server = await startStudio({ entry });
    try {
      await task({ url: server.url, entry, captions }, dir);
    } finally {
      await server.close();
    }
  });
}

type Reply = { status: number; json: Record<string, any> };

async function get(url: string): Promise<Reply> {
  const response = await fetch(url);
  return { status: response.status, json: (await response.json()) as Record<string, any> };
}

async function send(url: string, body: unknown): Promise<Reply> {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, json: (await response.json()) as Record<string, any> };
}

const SRT_CUT = "1\n00:00:00,000 --> 00:00:01,000\nessa é a legneda\n\n2\n00:00:01,000 --> 00:00:01,500\nagora vem outra\n";

test("SRT de exportação usa o tempo do host, recorta a seleção e respeita a revisão", async () => {
  await withStudio(async studio => {
    const entry = await readFile(studio.entry, "utf8");
    const captions = await readFile(studio.captions, "utf8");
    const revision = (await get(studio.url + "api/composition")).json.revision;
    const options = { hostId: "legendas", revision };
    const srt = studio.url + "api/export/srt";
    const full = await send(srt, options);
    assert.equal(full.status, 200, JSON.stringify(full.json));
    assert.match(full.json.srt, /00:00:00,500 --> 00:00:02,000/);
    assert.match(full.json.srt, /00:00:03,500 --> 00:00:04,500/);
    const partial = await send(srt, { ...options, frameRange: { startFrame: 10, endFrame: 25 } });
    assert.equal(partial.status, 200, JSON.stringify(partial.json));
    assert.deepEqual(partial.json, { srt: SRT_CUT, reimportable: true });
    assert.equal((await send(srt, { ...options, frameRange: { startFrame: 49, endFrame: 54 } })).json.code, "E_CAPTIONS_EMPTY_RANGE");
    assert.equal((await send(srt, { ...options, frameRange: { startFrame: 10, endFrame: 61 } })).json.code, "E_FRAME_RANGE");
    assert.equal((await send(srt, { ...options, frameRange: { startFrame: 10, endFrame: 10 } })).json.code, "E_BODY_INVALID");
    assert.equal((await send(srt, { ...options, hostId: "outro" })).status, 400);
    assert.equal((await send(srt, { ...options, revision: "antiga" })).status, 409);
    assert.equal((await get(studio.url + "api/export")).json.jobs.length, 0);
    assert.equal(await readFile(studio.entry, "utf8"), entry);
    assert.equal(await readFile(studio.captions, "utf8"), captions);
    await writeFile(studio.entry, entry.replace(/^  <div data-clip-id="legendas"[^>]*><\/div>\r?\n/m, ""));
    await writeFile(join(studio.entry, "..", "compositions", "outro.html"), PLAIN.replace('sem meta</div>', 'sem meta</div><div data-clip-id="legendas-aninhadas" data-composition-src="compositions/legendas.html" data-start="0" data-duration="2"></div>'));
    const nested = (await get(studio.url + "api/composition")).json;
    assert.equal(nested.exportHasCaptions, true);
    assert.equal(nested.clips.some((clip: { captions?: boolean }) => clip.captions), false);
  }, entryHtml().replace('data-duration="4.5" data-track="1"', 'data-duration="4" data-track="1"'));
});

test("SRT de exportação pode ser baixado no diálogo com as marcas I/O", { timeout: 60000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const entry = entryHtml().replace('data-duration="6"', `data-duration="6" data-ff-frame-range='{"in":10,"out":24}'`);
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => {
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          if (!this.download.endsWith(".srt")) { click.call(this); return; }
          void fetch(this.href).then(response => response.text()).then(srt => {
            document.body.dataset.testDownload = JSON.stringify({ name: this.download, srt });
          });
        };
      });
      await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.waitForFunction(() => !(document.querySelector("#exportButton") as HTMLButtonElement).disabled);
      await page.click("#exportButton");
      await page.select("#exportAcceleration", "standard");
      await page.select("#exportRange", "selection");
      await page.$eval("#exportOutput", input => { (input as HTMLInputElement).value = "out/corte.mp4"; });
      await page.click("#exportCaptionDelivery summary");
      assert.equal(await page.$eval("#exportCaptionTrack", el => (el as HTMLSelectElement).value), "legendas");
      await page.click("#exportCaptionDownload");
      await page.waitForFunction(() => Boolean(document.body.dataset.testDownload));
      assert.deepEqual(await page.evaluate(() => JSON.parse(document.body.dataset.testDownload!)), { name: "corte.srt", srt: SRT_CUT });
      assert.equal((await get(studio.url + "api/export")).json.jobs.length, 0);
      assert.equal(await page.$eval("#exportBurnCaptions", el => (el as HTMLInputElement).checked), true);
      await page.setRequestInterception(true);
      page.on("request", request => {
        if (request.url().endsWith("/api/export") && request.method() === "POST") {
          void request.respond({ status: 400, contentType: "application/json", body: '{"message":"render interceptado"}' });
        } else void request.continue();
      });
      await page.click("#exportBurnCaptions");
      const posted = page.waitForRequest(request => request.url().endsWith("/api/export") && request.method() === "POST");
      await page.click("#exportStart");
      const body = JSON.parse((await posted).postData()!);
      assert.equal(body.omitCaptions, true);
      assert.deepEqual(body.frameRange, { startFrame: 10, endFrame: 25 });
    } finally { await browser.close(); }
  }, entry);
});

const editCue = async (studio: Studio, host: string, cue: string, text: unknown): Promise<Reply> => {
  const info = await get(`${studio.url}api/captions/${host}`);
  return send(`${studio.url}api/captions/${host}/${cue}`, { text, revision: info.json.revision, compositionRevision: info.json.compositionRevision });
};

const preview = async (studio: Studio): Promise<string> => (await fetch(`${studio.url}preview`)).text();

const textsOf = async (file: string): Promise<string[]> => readCaptionFile(await readFile(file, "utf8")).cues.map((cue) => cue.text);

function refused(reply: Reply, status: number, code: string): void {
  assert.equal(reply.status, status, JSON.stringify(reply.json));
  assert.equal(reply.json.code, code, JSON.stringify(reply.json));
  assert.ok(
    reply.json.diagnostics.some((item: { code?: string; hint?: string }) => item.code === code && (item.hint ?? "") !== ""),
    `${code} sem hint: ${JSON.stringify(reply.json)}`,
  );
}

/** Espera o próximo `data: change` de `/api/events`, disparado por `action`. */
async function changeAfter<T>(studio: Studio, action: () => Promise<T>): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("sem evento de mudança em 5 s")), 5_000);
  try {
    const response = await fetch(`${studio.url}api/events`, { signal: abort.signal });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const result = await action();
    let seen = "";
    while (!seen.includes("data: change")) {
      const { value, done } = await reader.read();
      assert.equal(done, false, "o canal de eventos fechou");
      seen += value;
    }
    return result;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

test("API: a composição marca o host de legendas e GET devolve as legendas com tempos locais (EDT-97)", () =>
  withStudio(async (studio) => {
    const composition = await get(`${studio.url}api/composition`);
    const flags = Object.fromEntries(composition.json.clips.map((clip: { id: string; captions: boolean }) => [clip.id, clip.captions]));
    assert.equal(flags["legendas"], true);
    assert.equal(flags["outro"], false, "sub-composição sem a meta não é legenda");
    assert.equal(flags["titulo"], false);

    const listed = await get(`${studio.url}api/captions/legendas`);
    assert.equal(listed.status, 200, JSON.stringify(listed.json));
    assert.equal(listed.json.src, "compositions/legendas.html");
    assert.deepEqual(
      listed.json.cues.map((cue: { id: string; start: number; end: number; text: string }) => [cue.id, cue.start, cue.end, cue.text]),
      [["cap-0", 0, 1.5, "essa é a legneda"], ["cap-1", 1.5, 3, "agora vem outra"], ["cap-2", 3, 4.5, "fim do vídeo"]],
    );
    assert.deepEqual(
      listed.json.cues[0].words.map((word: { start: number; end: number }) => [word.start, word.end]),
      [[0, 0.375], [0.375, 0.75], [0.75, 1.125], [1.125, 1.5]],
    );
  }));

test("API: POST grava só o arquivo das legendas, registra no histórico e recarrega o preview (EDT-97)", () =>
  withStudio(async (studio) => {
    const entryBefore = await readFile(studio.entry, "utf8");
    // O preview fica em cache pelo mtime da entrada, que a edição da legenda não muda.
    assert.match(await preview(studio), />legneda</);

    const edited = await changeAfter(studio, () => editCue(studio, "legendas", "cap-0", "essa é a legenda"));
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.deepEqual(
      { ok: edited.json.ok, id: edited.json.id, changed: edited.json.changed, duration: edited.json.duration },
      { ok: true, id: "cap-0", changed: true, duration: 6 },
    );
    assert.deepEqual(edited.json.history, { canUndo: true, canRedo: false, undo: "editar legenda cap-0", redo: null });
    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS.replace(">legneda<", ">legenda<"));
    assert.equal(await readFile(studio.entry, "utf8"), entryBefore, "a entrada não muda");
    const after = await preview(studio);
    assert.match(after, />legenda</);
    assert.doesNotMatch(after, />legneda</);

    // Mesmo texto: não grava nem cria passo.
    const same = await editCue(studio, "legendas", "cap-0", "essa é a legenda");
    assert.equal(same.json.changed, false);
    const undone = await changeAfter(studio, () => send(`${studio.url}api/undo`, {}));
    assert.equal(undone.status, 200, JSON.stringify(undone.json));
    assert.equal(undone.json.history.canUndo, false, "a reaplicação não criou passo");
    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
    assert.match(await preview(studio), />legneda</, "o desfazer também recarrega o preview");
  }));

test("API: desfazer e refazer restauram o arquivo certo, entre a entrada e as legendas (EDT-97)", () =>
  withStudio(async (studio) => {
    const entry0 = await readFile(studio.entry, "utf8");
    const moved = await send(`${studio.url}api/clips/titulo`, { attributes: { "data-start": "1" } });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    const entry1 = await readFile(studio.entry, "utf8");
    assert.notEqual(entry1, entry0);
    const edited = await editCue(studio, "legendas", "cap-1", "agora vem mais uma frase");
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    const captions1 = await readFile(studio.captions, "utf8");
    assert.deepEqual(await textsOf(studio.captions), ["essa é a legneda", "agora vem mais uma frase", "fim do vídeo"]);

    const step = async (direction: "undo" | "redo", entry: string, captions: string): Promise<void> => {
      const reply = await send(`${studio.url}api/${direction}`, {});
      assert.equal(reply.status, 200, JSON.stringify(reply.json));
      assert.equal(reply.json.duration, 6, "a duração é sempre a da entrada");
      assert.equal(await readFile(studio.entry, "utf8"), entry, `${direction}: entrada`);
      assert.equal(await readFile(studio.captions, "utf8"), captions, `${direction}: legendas`);
    };
    await step("undo", entry1, CAPTIONS);
    await step("undo", entry0, CAPTIONS);
    await step("redo", entry1, CAPTIONS);
    await step("redo", entry1, captions1);
  }));

test("API: legendas mudadas ou apagadas fora do Studio barram o desfazer (E_HISTORY_STALE) (EDT-97)", () =>
  withStudio(async (studio) => {
    assert.equal((await editCue(studio, "legendas", "cap-0", "essa é a legenda")).status, 200);
    const outside = (await readFile(studio.captions, "utf8")).replace("</title>", " mexido por fora</title>");
    await writeFile(studio.captions, outside, "utf8");
    const stale = await send(`${studio.url}api/undo`, {});
    assert.equal(stale.status, 409, JSON.stringify(stale.json));
    assert.equal(stale.json.code, "E_HISTORY_STALE");
    assert.equal(await readFile(studio.captions, "utf8"), outside, "a edição de fora fica");
    assert.equal((await get(`${studio.url}api/history`)).json.canUndo, false);

    assert.equal((await editCue(studio, "legendas", "cap-0", "essa é a frase")).status, 200);
    await rm(studio.captions);
    const gone = await send(`${studio.url}api/undo`, {});
    assert.equal(gone.status, 409, JSON.stringify(gone.json));
    assert.equal(gone.json.code, "E_HISTORY_STALE");
  }));

test("API: host que não é legenda, legenda inexistente, texto vazio e arquivo legado falham com código e hint (EDT-97)", () =>
  withStudio(async (studio) => {
    refused(await get(`${studio.url}api/captions/nao-existe`), 404, "E_CLIP_NOT_FOUND");
    refused(await editCue(studio, "nao-existe", "cap-0", "x"), 404, "E_CLIP_NOT_FOUND");
    refused(await get(`${studio.url}api/captions/titulo`), 400, "E_CAPTIONS_HOST");
    refused(await editCue(studio, "titulo", "cap-0", "x"), 400, "E_CAPTIONS_HOST");
    refused(await get(`${studio.url}api/captions/outro`), 400, "E_CAPTIONS_LEGACY");
    refused(await editCue(studio, "outro", "solto", "x"), 400, "E_CAPTIONS_LEGACY");
    refused(await editCue(studio, "legendas", "cap-9", "x"), 404, "E_CAPTIONS_CUE_NOT_FOUND");
    refused(await editCue(studio, "legendas", "cap-0", "   "), 400, "E_ATTRIBUTE_INVALID");
    refused(await editCue(studio, "legendas", "cap-0", 7), 400, "E_BODY_INVALID");
    refused(await send(`${studio.url}api/captions/legendas/cap-0`, {}), 400, "E_BODY_INVALID");

    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
    assert.equal(await readFile(join(studio.entry, "..", "compositions", "outro.html"), "utf8"), PLAIN);
    assert.equal((await get(`${studio.url}api/history`)).json.canUndo, false);
  }));

test("API: data-composition-src fora da pasta da composição não é lido nem gravado (EDT-97)", () =>
  withStudio(async (studio, dir) => {
    const outside = join(dir, "fora.html");
    await writeFile(outside, CAPTIONS, "utf8");
    const composition = await get(`${studio.url}api/composition`);
    assert.equal(composition.json.clips.find((clip: { id: string }) => clip.id === "legendas").captions, false);
    refused(await get(`${studio.url}api/captions/legendas`), 400, "E_CAPTIONS_HOST");
    refused(await editCue(studio, "legendas", "cap-0", "invadido"), 400, "E_CAPTIONS_HOST");
    assert.equal(await readFile(outside, "utf8"), CAPTIONS);
  }, entryHtml("titulo", "../fora.html")));

test("API: contrato inválido na árvore não grava (E_CONTRACT_INVALID) (EDT-97)", () =>
  // `cap-1` na entrada colide com a legenda: só a validação da árvore inteira vê.
  withStudio(async (studio) => {
    const reply = await editCue(studio, "legendas", "cap-0", "essa é a legenda");
    assert.equal(reply.status, 400, JSON.stringify(reply.json));
    assert.equal(reply.json.code, "E_CONTRACT_INVALID");
    assert.ok(reply.json.diagnostics.some((item: { code?: string }) => item.code === "E_DUPLICATE_ID"), JSON.stringify(reply.json));
    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
    assert.equal((await get(`${studio.url}api/history`)).json.canUndo, false);
  }, entryHtml("cap-1")));

test("API: o que se valida é o arquivo como vai ficar, não o que está no disco (EDT-97)", () =>
  // Um atributo inválido posto à mão numa legenda some quando ela é redesenhada: só validando o texto novo passa.
  withStudio(async (studio) => {
    const broken = CAPTIONS.replace('data-clip-id="cap-0"', 'data-clip-id="cap-0" data-volume="abc"');
    await writeFile(studio.captions, broken, "utf8");
    const other = await editCue(studio, "legendas", "cap-1", "agora vem a outra");
    assert.equal(other.status, 400, JSON.stringify(other.json));
    assert.equal(other.json.code, "E_CONTRACT_INVALID");
    assert.equal(await readFile(studio.captions, "utf8"), broken);

    const fixed = await editCue(studio, "legendas", "cap-0", "essa é a legenda");
    assert.equal(fixed.status, 200, JSON.stringify(fixed.json));
    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS.replace(">legneda<", ">legenda<"));
  }));

test("busca de legendas acessível e rascunho no viewport estreito (EDT-130)", { timeout: 60_000 }, async (t) => {
  let chrome;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 320, height: 700 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.click('[data-panel="timeline"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.click('[data-panel="inspector"]');
      await page.waitForSelector('#captionsList li[data-cue-id="cap-0"]');
      const row = '#captionsList li[data-cue-id="cap-0"] .caption-text';
      await page.click(row, { count: 3 });
      await page.keyboard.type('rascunho video');
      const before = await readFile(studio.captions, 'utf8');
      const history = (await get(`${studio.url}api/history`)).json;
      await page.type('#captionsSearch', 'video');
      const controls = await page.evaluate(() => {
        const search = document.querySelector('#captionsSearch') as HTMLInputElement;
        const clear = document.querySelector('#captionsClearSearch') as HTMLButtonElement;
        const panel = document.querySelector('.inspector-panel')!.getBoundingClientRect();
        return [search, clear].map(el => {
          const rect = el.getBoundingClientRect();
          return { name: el === search ? search.labels?.[0]?.textContent : el.textContent, left: rect.left, right: rect.right, height: rect.height, panelLeft: panel.left, panelRight: panel.right };
        });
      });
      assert.deepEqual(controls.map(c => c.name?.trim()), ['Buscar legendas', 'Limpar busca']);
      for (const c of controls) {
        assert.ok(c.left >= c.panelLeft && c.right <= c.panelRight, JSON.stringify(c));
        assert.ok(c.height >= 44, JSON.stringify(c));
      }
      await page.focus('#captionsSearch');
      await page.keyboard.press('Tab');
      assert.equal(await page.$eval('#captionsClearSearch', el => document.activeElement === el), true);
      await page.keyboard.press('Enter');
      assert.equal(await page.$eval('#captionsSearch', el => document.activeElement === el && (el as HTMLInputElement).value === ''), true);
      assert.equal(await page.$eval(row, el => (el as HTMLInputElement).value), 'rascunho video');
      assert.equal(await page.$eval('#captionsList li[data-cue-id="cap-1"]', el => (el as HTMLElement).hidden), false);
      assert.equal(await readFile(studio.captions, 'utf8'), before);
      assert.deepEqual((await get(`${studio.url}api/history`)).json, history);
    } finally { await browser.close(); }
  });
});

test("pelo Studio no Chrome: corrigir uma letra, ver no preview, desfazer; trocar palavras e navegar pela lista (EDT-97)", { timeout: 180_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch (error) {
    t.skip(`Chrome indisponível: ${(error as Error).message}`);
    return;
  }
  await withStudio(async (studio) => {
    const chrome = await resolveChrome();
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });

      const row = (cue: string): string => `#captionsList li[data-cue-id="${cue}"]`;
      const inPreview = (cue: string, expected: string): Promise<unknown> =>
        page.waitForFunction(
          (id, text) => {
            const doc = (document.getElementById("player") as HTMLIFrameElement).contentDocument;
            return doc?.querySelector(`[data-clip-id="${id}"]`)?.textContent === text;
          },
          { timeout: 20_000 },
          cue,
          expected,
        );
      const inputValue = (cue: string): Promise<string> => page.$eval(`${row(cue)} .caption-text`, (el) => (el as HTMLInputElement).value);
      const retype = async (cue: string, text: string): Promise<void> => {
        await page.focus(`${row(cue)} .caption-text`);
        assert.equal(await page.$eval(`${row(cue)} .caption-text`, el => document.activeElement === el), true, `foco em ${cue}`);
        await page.keyboard.down("Control"); await page.keyboard.press("A"); await page.keyboard.up("Control");
        await page.keyboard.type(text);
      };
      const disabled = (selector: string): Promise<boolean> => page.$eval(selector, (el) => (el as HTMLButtonElement).disabled);

      await inPreview("cap-0", "essa é a legneda");
      // Outro host: sem a seção.
      await page.click('.clip-bar[data-clip-id="titulo"]');
      assert.equal(await page.$eval("#captionsSection", (el) => (el as HTMLElement).hidden), true);

      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector(row("cap-2"), { timeout: 15_000 });
      assert.deepEqual(
        await page.$$eval("#captionsList .caption-time", (els) => els.map((el) => el.textContent)),
        ["0.5s – 2s", "2s – 3.5s", "3.5s – 5s"],
        "tempos da timeline: início do host mais o da legenda",
      );

      // Busca e navegação não gravam nem descartam rascunhos, inclusive tempos locais.
      const historyBefore = (await get(`${studio.url}api/history`)).json;
      const fileBefore = await readFile(studio.captions, "utf8");
      await page.focus(`${row("cap-0")} .caption-text`);
      await page.keyboard.down("Control"); await page.keyboard.press("KeyA"); await page.keyboard.up("Control");
      await page.keyboard.type("vídeo rascunho");
      await page.click(`${row("cap-0")} input[aria-label^="Início"]`, { count: 3 });
      await page.keyboard.press("Backspace");
      await page.keyboard.type("0.2");
      await page.type("#captionsSearch", "video");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector('#captionsList li[data-cue-id="cap-0"]')?.classList.contains("is-current"));
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector('#captionsList li[data-cue-id="cap-2"]')?.classList.contains("is-current"));
      await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
      await page.waitForFunction(() => document.querySelector('#captionsList li[data-cue-id="cap-0"]')?.classList.contains("is-current"));
      assert.equal(await inputValue("cap-0"), "vídeo rascunho");
      assert.equal(await page.$eval(`${row("cap-0")} input[aria-label^="Início"]`, el => (el as HTMLInputElement).value), "0.2");
      assert.equal(await readFile(studio.captions, "utf8"), fileBefore);
      assert.deepEqual((await get(`${studio.url}api/history`)).json, historyBefore);
      await page.click("#captionsClearSearch");
      assert.equal(await page.$eval("#captionsSearch", el => (el as HTMLInputElement).value), "");
      assert.equal(await page.$eval("#captionsSearch", el => document.activeElement === el), true);
      assert.equal(await page.$eval(row("cap-0"), el => el.classList.contains("is-current")), true);
      assert.equal(await disabled("#captionsNext"), true);
      assert.equal(await page.$eval(row("cap-1"), el => (el as HTMLElement).hidden), false);
      assert.equal(await inputValue("cap-0"), "vídeo rascunho");
      assert.equal(await page.$eval(`${row("cap-0")} input[aria-label^="Início"]`, el => (el as HTMLInputElement).value), "0.2");
      assert.equal(await readFile(studio.captions, "utf8"), fileBefore);
      assert.deepEqual((await get(`${studio.url}api/history`)).json, historyBefore);
      await retype("cap-0", "essa é a legneda");
      await page.click(`${row("cap-0")} input[aria-label^="Início"]`, { count: 3 });
      await page.keyboard.press("Backspace"); await page.keyboard.type("0");

      // Editar os dois limites e percorrer o histórico pelo Studio.
      const timingRow = row("cap-1");
      const setTime = async (label: string, value: string): Promise<void> => {
        const selector = `${timingRow} input[aria-label^="${label}"]`;
        await page.click(selector, { count: 3 });
        await page.keyboard.press("Backspace");
        await page.type(selector, value);
      };
      const waitTime = (label: string, value: string): Promise<unknown> => page.waitForFunction(
        (selector, expected) => (document.querySelector(selector) as HTMLInputElement | null)?.value === expected,
        { timeout: 15000 }, `${timingRow} input[aria-label^="${label}"]`, value);
      await setTime("Início", "1.4");
      await setTime("Fim", "3.1");
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        (window as any).releaseCaptionRead = release;
        window.fetch = async (input, init) => {
          if (typeof input === "string" && input.startsWith("/api/captions/") && (!init?.method || init.method === "GET")) {
            await gate;
            const response = await original(input, init);
            (window as any).captionReadDone = true;
            return response;
          }
          return original(input, init);
        };
      });
      await page.click(`${timingRow} button.caption-timing-apply`);
      await page.waitForFunction(() => (document.querySelector('#captionsList li[data-cue-id="cap-1"] input[aria-label^="Fim"]') as HTMLInputElement)?.dataset.saved === "3.1", { timeout: 15000 });
      assert.equal(await disabled("#undoButton"), true, "histórico deve aguardar releitura após salvar tempos");
      assert.equal(readCaptionFile(await readFile(studio.captions, "utf8")).cues[1]!.start, 1.4);
      assert.equal(await page.$eval(`${timingRow} .caption-time`, el => el.textContent), "1.9s – 3.6s");
      await page.click("#captionsSrt");
      assert.match(await page.$eval("#captionsDiagnostics", (el) => el.textContent ?? ""), /aguarde/i);
      await page.evaluate(() => (window as any).releaseCaptionRead());
      await page.waitForFunction(() => (window as any).captionReadDone === true);
      await page.waitForFunction(() => !(document.getElementById("captionsBackgroundApply") as HTMLButtonElement).disabled && !(document.getElementById("exportButton") as HTMLButtonElement).disabled);
      await page.waitForFunction(() => !(document.getElementById("undoButton") as HTMLButtonElement).disabled);
      assert.match(await page.$eval("#captionsDiagnostics", el => el.textContent ?? ""), /tente novamente/);
      await page.waitForFunction(() => {
        if ((document.getElementById("undoButton") as HTMLButtonElement).disabled || (document.getElementById("captionsBackgroundApply") as HTMLButtonElement).disabled) return false;
        (document.getElementById("captionsSrt") as HTMLButtonElement).click();
        return true;
      });
      assert.match(await page.$eval("#captionsDiagnostics", el => el.textContent ?? ""), /SRT exportado/);
      const reread = page.waitForResponse(response => response.url().endsWith('/api/captions/legendas') && response.request().method() === 'GET');
      await page.click("#captionsReload");
      assert.equal((await reread).status(), 200);
      await page.waitForFunction(() => !(document.getElementById("captionsBackgroundApply") as HTMLButtonElement).disabled);
      assert.match(await page.$eval("#captionsDiagnostics", (el) => el.textContent ?? ""), /SRT exportado.*sobrepostas/);
      await page.click("#undoButton");
      await waitTime("Início", "1.5");
      await waitTime("Fim", "3");
      await page.click("#redoButton");
      await waitTime("Início", "1.4");
      await waitTime("Fim", "3.1");
      await page.click("#undoButton");
      await waitTime("Início", "1.5");
      await waitTime("Fim", "3");

      // Busca filtra sem remover os cues, e rascunho impede baixar SRT desatualizado.
      await page.type("#captionsSearch", "VÍDEO");
      assert.equal(await page.$eval(row("cap-0"), (el) => (el as HTMLElement).hidden), true);
      assert.equal(await page.$eval(row("cap-2"), (el) => (el as HTMLElement).hidden), false);
      await page.click("#captionsSearch", { count: 3 });
      await page.keyboard.press("Backspace");
      await retype("cap-0", "rascunho");
      await page.click("#captionsSrt");
      assert.match(await page.$eval("#captionsDiagnostics", (el) => el.textContent ?? ""), /aplique os textos/);
      await retype("cap-0", "essa é a legneda");

      // 1) Corrigir uma letra e aplicar com Enter.
      await page.waitForFunction(() => !(document.getElementById("exportButton") as HTMLButtonElement).disabled, { timeout: 15_000 });
      await retype("cap-0", "essa é a legenda");
      assert.equal(await disabled("#exportButton"), true, "texto não aplicado segura o Exportar");
      await page.keyboard.press("Enter");
      await inPreview("cap-0", "essa é a legenda");
      assert.match(await readFile(studio.captions, "utf8"), />legenda<\/span>/);
      await page.waitForFunction(() => !(document.getElementById("exportButton") as HTMLButtonElement).disabled, { timeout: 15_000 });
      assert.equal(await inputValue("cap-0"), "essa é a legenda");

      // 2) Desfazer volta o arquivo, o preview e o campo.
      await page.click("#undoButton");
      await inPreview("cap-0", "essa é a legneda");
      await page.waitForFunction(
        (selector) => (document.querySelector(selector) as HTMLInputElement | null)?.value === "essa é a legneda",
        { timeout: 15_000 },
        `${row("cap-0")} .caption-text`,
      );
      assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);

      // 3) Mudar a quantidade de palavras, pelo botão da linha.
      await retype("cap-1", "agora vem mais uma frase");
      await page.click(`${row("cap-1")} .caption-apply`);
      await inPreview("cap-1", "agora vem mais uma frase");
      assert.equal(readCaptionFile(await readFile(studio.captions, "utf8")).cues[1]!.words!.length, 5);

      // 4) Recusa aparece na linha, com código e hint, e o arquivo fica como estava.
      const saved = await readFile(studio.captions, "utf8");
      await retype("cap-2", "   ");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        (selector) => (document.querySelector(selector)?.textContent ?? "").includes("E_ATTRIBUTE_INVALID"),
        { timeout: 15_000 },
        `${row("cap-2")} .diagnostics`,
      );
      assert.match(await page.$eval(`${row("cap-2")} .diagnostics`, (el) => el.textContent ?? ""), /escreva o texto da legenda/);
      assert.equal(await readFile(studio.captions, "utf8"), saved);
      await retype("cap-2", "fim do vídeo");

      // 5) O tempo leva o playhead ao início da legenda, e a linha sob o playhead fica marcada.
      const currentRow = (): Promise<string[]> =>
        page.$$eval("#captionsList li.is-current", (els) => els.map((el) => (el as HTMLElement).dataset["cueId"] ?? ""));
      for (const [cue, ms] of [["cap-2", 3500], ["cap-1", 2000], ["cap-0", 500]] as const) {
        await page.click(`${row(cue)} .caption-time`);
        await page.waitForFunction(
          (id) => document.querySelector("#captionsList li.is-current")?.getAttribute("data-cue-id") === id,
          { timeout: 15_000 },
          cue,
        );
        const now = await page.evaluate(() => {
          const view = (document.getElementById("player") as HTMLIFrameElement).contentWindow as unknown as { __ff: { now(): number; playing(): boolean } };
          return { now: view.__ff.now(), playing: view.__ff.playing() };
        });
        assert.deepEqual(now, { now: ms, playing: false }, cue);
        assert.deepEqual(await currentRow(), [cue]);
      }

      // 6) Tela de celular: campo e botões grandes, sem estourar a largura do painel.
      await page.setViewport({ width: 375, height: 812 });
      await page.click('.panel-switcher [data-panel="inspector"]');
      const sizes = await page.evaluate(() => {
        const section = document.getElementById("captionsSection")!;
        const list = document.getElementById("captionsList")!;
        return {
          heights: Array.from(list.querySelector("li")!.querySelectorAll("button, input, textarea"), (el) => el.getBoundingClientRect().height),
          words: list.querySelector("li")!.querySelectorAll(".caption-word").length,
          font: parseFloat(getComputedStyle(list.querySelector("input")!).fontSize),
          scroll: getComputedStyle(list).overflowY,
          overflow: section.scrollWidth - section.clientWidth,
        };
      });
      assert.ok(sizes.words > 0, JSON.stringify(sizes));
      assert.equal(sizes.heights.length, 11 + 2 * sizes.words, JSON.stringify(sizes));
      assert.ok(sizes.heights.every((height) => height >= 44), JSON.stringify(sizes));
      assert.ok(sizes.font >= 16, "abaixo de 16px o celular dá zoom ao focar");
      assert.equal(sizes.scroll, "auto");
      assert.ok(sizes.overflow <= 0, JSON.stringify(sizes));
    } finally {
      await browser.close();
    }
  });
});


test("Studio: substituição literal em duas legendas preserva rascunhos e histórico", { timeout: 180_000 }, async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const source = buildCaptionComposition(
      [segment(0, "café café"), segment(1.5, "outro café"), segment(3, "CAFE café")],
      { width: 1080, height: 1920, fps: 10 },
    );
    await writeFile(studio.captions, source, "utf8");
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const remote: string[] = [];
      await page.setRequestInterception(true);
      page.on("request", request => {
        const url = request.url();
        if (/^https?:/.test(url) && !url.startsWith(studio.url)) { remote.push(url); void request.abort(); }
        else void request.continue();
      });
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const row = (id: number) => `#captionsList li[data-cue-id="cap-${id}"]`;
      await page.waitForSelector(row(2));
      const value = (id: number) => page.$eval(`${row(id)} .caption-text`, el => (el as HTMLTextAreaElement).value);
      const waitSaved = (id: number, text: string) => page.waitForFunction((selector, expected) => (document.querySelector(selector) as HTMLElement | null)?.dataset.serverText === expected, { timeout: 15000 }, `${row(id)} .caption-text`, text);
      const beforeHistory = (await get(`${studio.url}api/history`)).json;
      // A segunda correspondência existe apenas no rascunho digitado.
      await page.click(`${row(1)} .caption-text`, { count: 3 });
      await page.keyboard.type("outro café café");
      await page.type("#captionsSearch", "café café");
      await page.type("#captionsReplace", "chá");
      await page.click("#captionsReplaceAll");
      assert.equal(await value(0), "chá");
      assert.equal(await value(1), "outro chá");
      assert.equal(await value(2), "CAFE café");
      assert.equal(await readFile(studio.captions, "utf8"), source);
      assert.deepEqual((await get(`${studio.url}api/history`)).json, beforeHistory);
      await page.click(`${row(0)} .caption-apply`);
      await waitSaved(0, "chá");
      assert.equal(await value(1), "outro chá");
      assert.deepEqual(await textsOf(studio.captions), ["chá", "outro café", "CAFE café"]);
      await page.click(`${row(1)} .caption-apply`);
      await waitSaved(1, "outro chá");
      assert.deepEqual(await textsOf(studio.captions), ["chá", "outro chá", "CAFE café"]);
      const start = `${row(1)} input[aria-label^="Início"]`;
      await page.click(start, { count: 3 }); await page.keyboard.press("Backspace"); await page.type(start, "1.4");
      await page.click(`${row(1)} .caption-timing-apply`);
      await page.waitForFunction(selector => (document.querySelector(selector) as HTMLElement | null)?.dataset.saved === "1.4", { timeout: 15000 }, start);
      await page.waitForFunction(() => !(document.getElementById("exportButton") as HTMLButtonElement).disabled, { timeout: 15000 });
      await page.click("#undoButton");
      await page.waitForFunction(selector => (document.querySelector(selector) as HTMLInputElement | null)?.value === "1.5", { timeout: 15000 }, start);
      assert.deepEqual(await textsOf(studio.captions), ["chá", "outro chá", "CAFE café"]);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector(row(1));
      assert.equal(await value(0), "chá"); assert.equal(await value(1), "outro chá");
      assert.equal(await page.$eval(start, el => (el as HTMLInputElement).value), "1.5");
      assert.deepEqual(remote, []);
    } finally { await browser.close(); }
  });
});

test("API SRT valida intervalos sem alterar o projeto", async () => {
  await withStudio(async (studio) => {
    const before = await readFile(studio.entry, "utf8");
    const cue = (a: string, b: string, text = "texto") => `1\n${a} --> ${b}\n${text}\n`;
    const cases = [
      cue("00:00:00,000", "00:00:03,000") + "\n2\n00:00:02,000 --> 00:00:04,000\ntexto\n",
      cue("-00:00:01,000", "00:00:02,000"),
      cue("00:60:00,000", "00:00:02,000"),
      cue("00:00:02,000", "00:00:01,000"),
      cue("00:00:04,000", "00:00:05,000") + "\n2\n00:00:01,000 --> 00:00:02,000\ntexto\n",
      cue("00:00:05,000", "00:00:06,001"),
    ];
    for (const body of cases) {
      const response = await fetch(`${studio.url}api/media?name=teste.srt`, { method: "POST", body });
      const json = await response.json() as any;
      refused({ status: response.status, json }, 400, "E_SRT_INVALID");
      assert.equal(await readFile(studio.entry, "utf8"), before);
    }
    const invalidUtf8 = Buffer.concat([Buffer.from(cue("00:00:00,000", "00:00:01,000")), Buffer.from([0xff])]);
    const invalidResponse = await fetch(`${studio.url}api/media?name=teste.srt`, { method: "POST", body: invalidUtf8 });
    const invalidPayload = await invalidResponse.json() as any;
    refused({ status: invalidResponse.status, json: invalidPayload }, 400, "E_SRT_INVALID");
    assert.match(String(invalidPayload.message), /UTF-8/);
    assert.equal(await readFile(studio.entry, "utf8"), before);
    const valid = cue("00:00:00,001", "00:00:03,000", "linha 1\nlinha 2") + "\n2\n00:00:03,000 --> 00:00:06,000\nfim\n";
    const response = await fetch(`${studio.url}api/media?name=teste.srt`, { method: "POST", body: valid });
    assert.equal(response.status, 200, await response.text());
  }, entryHtml().replace('data-fps="10"', 'data-fps="30000/1001"'));
  await withStudio(async (studio) => {
    const before = await readFile(studio.entry, "utf8");
    const outside = await fetch(`${studio.url}api/media?name=teste.srt`, { method: "POST", body: "1\n00:00:00,000 --> 00:00:05,001\ntexto\n" });
    refused({ status: outside.status, json: await outside.json() }, 400, "E_SRT_INVALID");
    assert.equal(await readFile(studio.entry, "utf8"), before);
    const response = await fetch(`${studio.url}api/media?name=teste.srt`, { method: "POST", body: "1\n00:00:00,000 --> 00:00:01,000\ntexto\n" });
    assert.equal(response.status, 200, await response.text());
  }, entryHtml().replace(' data-duration="6"', ''));
});

test("Studio importa SRT com tempos, rejeita arquivo inválido e desfaz (EDT-130)", { timeout: 180_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio, dir) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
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
      await page.waitForFunction(() => !(document.getElementById("captionsBackgroundApply") as HTMLButtonElement).disabled && !(document.getElementById("undoButton") as HTMLButtonElement).disabled);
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
        window.fetch = async (input, init) => {
          if (String(input) === "/api/composition") await new Promise<void>(resolve => { (window as any).releaseComposition = resolve; });
          if (String(input).startsWith("/api/captions/") && (!init?.method || init.method === "GET")) {
            await new Promise<void>(resolve => { (window as any).releaseImportedCaptionRead = () => { window.fetch = originalFetch; resolve(); }; });
          }
          return originalFetch(input, init);
        };
      });
      const savedResponse = page.waitForResponse(r => r.url().endsWith(`/api/captions/${host}/${cues[0]!.id}`) && r.request().method() === "POST");
      const applySelector = `#captionsList li[data-cue-id="${cues[0]!.id}"] .caption-apply`;
      await page.focus(applySelector);
      assert.equal(await page.$eval(applySelector, el => document.activeElement === el), true);
      await page.keyboard.press("Enter");
      assert.equal((await savedResponse).status(), 200);
      await page.waitForFunction((sel, value) => (document.querySelector(sel) as HTMLTextAreaElement)?.dataset.serverText === value, { timeout: 15000 }, selector, edited);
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
      await page.focus("#captionsSrt");
      assert.equal(await page.$eval("#captionsSrt", el => document.activeElement === el), true);
      await page.keyboard.press("Enter");
      assert.equal(await page.$eval("#captionsDiagnostics", el => el.textContent ?? ""), "");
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
        const second = await browser.newPage();
        await second.goto(reopened.url, { waitUntil: "domcontentloaded" });
        await second.locator(`.clip-bar[data-clip-id="${host}"]`).click();
        await second.waitForFunction((sel, value) => (document.querySelector(sel) as HTMLTextAreaElement)?.value === value, { timeout: 15000 }, selector, edited);
        await second.close();
      } finally { await reopened.close(); }
    } finally { await browser.close(); }
  });
});


test("API preset: persiste, preserva cues, desfaz, refaz e rejeita revisões antigas", () =>
  withStudio(async (studio) => {
    const initial = await get(`${studio.url}api/captions/legendas`);
    const payload = { preset: "box", revision: initial.json.revision, compositionRevision: initial.json.compositionRevision };
    const changed = await send(`${studio.url}api/captions/legendas/preset`, payload);
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    const saved = await readFile(studio.captions, "utf8");
    assert.notEqual(saved, CAPTIONS);
    assert.deepEqual(readCaptionFile(saved).cues, readCaptionFile(CAPTIONS).cues);
    assert.deepEqual((await get(`${studio.url}api/captions/legendas`)).json.cues, initial.json.cues);
    assert.equal((await send(`${studio.url}api/captions/legendas/preset`, payload)).status, 409);
    assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
    assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), saved);
    await writeFile(studio.entry, (await readFile(studio.entry, "utf8")) + "\n");
    assert.equal((await send(`${studio.url}api/captions/legendas/preset`, { ...payload, revision: changed.json.revision })).status, 409);
  }));

test("API preset: recusa compartilhamento e CSS manual", () =>
  withStudio(async (studio) => {
    const request = async () => {
      const info = await get(`${studio.url}api/captions/legendas`);
      return send(`${studio.url}api/captions/legendas/preset`, { preset: "box", revision: info.json.revision, compositionRevision: info.json.compositionRevision });
    };
    const entry = await readFile(studio.entry, "utf8");
    await writeFile(studio.entry, entry.replace('data-clip-id="outro" data-composition-id="outro" data-composition-src="compositions/outro.html"', 'data-clip-id="outro" data-composition-id="outro" data-composition-src="compositions/legendas.html"'));
    refused(await request(), 400, "E_CAPTIONS_SHARED");
    await writeFile(studio.entry, entry);
    await writeFile(studio.captions, CAPTIONS.replace("background:", "background: red; /* manual */ background:"));
    refused(await request(), 400, "E_CAPTIONS_LEGACY");
    await writeFile(studio.captions, CAPTIONS.replace(/\s*<meta name="frankframes:caption-css"[^>]*>/, ""));
    refused(await request(), 400, "E_CAPTIONS_LEGACY");
  }));


test("API preset: reabertura e referência aninhada compartilhada", () =>
  withStudio(async (studio) => {
    const info = await get(`${studio.url}api/captions/legendas`);
    const body = { preset: "glow", revision: info.json.revision, compositionRevision: info.json.compositionRevision };
    assert.equal((await send(`${studio.url}api/captions/legendas/preset`, body)).status, 200);
    const reopened = await startStudio({ entry: studio.entry });
    try {
      const actual = await get(`${reopened.url}api/captions/legendas`);
      assert.deepEqual(actual.json.cues, info.json.cues);
      assert.notEqual(actual.json.revision, info.json.revision);
    } finally { await reopened.close(); }
    const other = join(studio.entry, "..", "compositions", "outro.html");
    await writeFile(other, PLAIN.replace('sem meta</div>', 'sem meta</div><div data-composition-src="compositions/legendas.html"></div>'));
    const current = await get(`${studio.url}api/captions/legendas`);
    refused(await send(`${studio.url}api/captions/legendas/preset`, { preset: "box", revision: current.json.revision, compositionRevision: current.json.compositionRevision }), 400, "E_CAPTIONS_SHARED");
  }));

test("API preset: recusa symlink para fora do projeto", () =>
  withStudio(async (studio, dir) => {
    const info = await get(`${studio.url}api/captions/legendas`);
    const outside = join(dir, "fora.html");
    await writeFile(outside, CAPTIONS);
    await rm(studio.captions);
    await symlink(outside, studio.captions, "file");
    const response = await send(`${studio.url}api/captions/legendas/preset`, { preset: "box", revision: info.json.revision, compositionRevision: info.json.compositionRevision });
    assert.equal(response.status, 400);
    assert.equal(await readFile(outside, "utf8"), CAPTIONS);
  }));

test("Studio troca modelo preservando cues e permite desfazer e refazer", { timeout: 180_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForFunction(() => !(document.getElementById("captionsPreset") as HTMLSelectElement).disabled);
      const initial = await readFile(studio.captions, "utf8");
      const cues = readCaptionFile(initial).cues;
      const initialColor = await page.$eval("#captionsColor", el => (el as HTMLInputElement).value);
      await page.select("#captionsPreset", "box");
      await page.click("#captionsPresetApply");
      await page.waitForFunction(() => !(document.getElementById("undoButton") as HTMLButtonElement).disabled);
      const changed = await readFile(studio.captions, "utf8");
      assert.notEqual(changed, initial);
      assert.deepEqual(readCaptionFile(changed).cues, cues);
      const changedColor = readCaptionFile(changed).options.textColor ?? "#ffffff";
      await page.waitForFunction(value => (document.getElementById("captionsColor") as HTMLInputElement).value === value, {}, changedColor);
      await page.click("#undoButton");
      await page.waitForFunction(() => !(document.getElementById("redoButton") as HTMLButtonElement).disabled);
      assert.equal(await readFile(studio.captions, "utf8"), initial);
      await page.waitForFunction(value => (document.getElementById("captionsColor") as HTMLInputElement).value === value, {}, initialColor);
      const redo = page.waitForResponse((response) => response.url().endsWith("/api/redo") && response.request().method() === "POST");
      await page.click("#redoButton");
      assert.equal((await redo).status(), 200);
      assert.equal(await readFile(studio.captions, "utf8"), changed);
      await page.waitForFunction(value => (document.getElementById("captionsColor") as HTMLInputElement).value === value, {}, changedColor);
      assert.deepEqual(readCaptionFile(changed).cues, cues);
    } finally { await browser.close(); }
  });
});


test("Studio mostra recusa de CSS manual e mantém as legendas", { timeout: 180_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const manual = (await readFile(studio.captions, "utf8")).replace("background: transparent", "background: red");
    await writeFile(studio.captions, manual, "utf8");
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForFunction(() => !(document.getElementById("captionsPreset") as HTMLSelectElement).disabled);
      await page.select("#captionsPreset", "box");
      await page.click("#captionsPresetApply");
      await page.waitForFunction(() => (document.getElementById("captionsDiagnostics")!.textContent ?? "").includes("E_CAPTIONS"));
      assert.match(await page.$eval("#captionsDiagnostics", (el) => el.textContent!), /CSS|alterad/i);
      assert.equal(await readFile(studio.captions, "utf8"), manual);
    } finally { await browser.close(); }
  });
});


test("EDT-130: intervalos preservam palavras, recusam cortes e exigem revisão atual", () =>
  withStudio(async (studio) => {
    const url = `${studio.url}api/captions/legendas/cap-1`;
    const before = await get(`${studio.url}api/captions/legendas`);
    const original = await readFile(studio.captions, "utf8");
    const revisions = { revision: before.json.revision, compositionRevision: before.json.compositionRevision };
    const rejected = await send(url, { ...revisions, start: 2, end: 3 });
    refused(rejected, 400, "E_CAPTION_WORD_OUTSIDE");
    assert.equal(await readFile(studio.captions, "utf8"), original);
    const changed = await send(url, { ...revisions, start: 1.4, end: 3.1 });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    const after = await get(`${studio.url}api/captions/legendas`);
    assert.deepEqual(after.json.cues[1].words, before.json.cues[1].words);
    assert.equal(after.json.cues[1].start, 1.4);
    assert.equal(after.json.cues[1].end, 3.1);
    assert.equal((await send(url, { ...revisions, start: 1.3, end: 3.1 })).status, 409);
    assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), original);
    assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
    const reopened = await startStudio({ entry: studio.entry });
    try { assert.deepEqual((await get(`${reopened.url}api/captions/legendas`)).json.cues, after.json.cues); }
    finally { await reopened.close(); }
  }));


test("EDT-130: motion de legenda preserva palavras no histórico", () =>
  withStudio(async (studio) => {
    const original = buildCaptionComposition([segment(0, "essa é a legneda"), segment(1.5, "agora vem outra"), segment(3, "fim do vídeo")],
      { width: 1080, height: 1920, fps: 10, motion: { enter: "surgir dur=0.1", exit: "apagar dur=0.1" } });
    await writeFile(studio.captions, original);
    const before = await get(`${studio.url}api/captions/legendas`);
    const changed = await send(`${studio.url}api/captions/legendas/cap-1`, { revision: before.json.revision, compositionRevision: before.json.compositionRevision, start: 1.4, end: 3.1 });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    const edited = await readFile(studio.captions, "utf8");
    assert.deepEqual(readCaptionFile(edited).cues[1]!.words, readCaptionFile(original).cues[1]!.words);
    assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), original);
    assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), edited);
  }));

test("Studio edita tempo com motion e restaura pelo histórico", { timeout: 180_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const original = buildCaptionComposition([segment(0, "essa é a legneda"), segment(1.5, "agora vem outra"), segment(3, "fim do vídeo")],
      { width: 1080, height: 1920, fps: 10, motion: { enter: "surgir dur=0.1", exit: "apagar dur=0.1" } });
    await writeFile(studio.captions, original);
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const row = '#captionsList li[data-cue-id="cap-1"]';
      await page.waitForSelector(row);
      for (const [label, value] of [["Início", "1.4"], ["Fim", "3.1"]] as const) {
        const selector = `${row} input[aria-label^="${label}"]`;
        await page.click(selector, { count: 3 }); await page.keyboard.press("Backspace"); await page.type(selector, value);
      }
      const saved = page.waitForResponse(r => r.url().endsWith('/api/captions/legendas/cap-1') && r.request().method() === 'POST');
      await page.click(`${row} button.caption-timing-apply`);
      assert.equal((await saved).status(), 200);
      const edited = await readFile(studio.captions, "utf8");
      assert.equal(readCaptionFile(edited).cues[1]!.start, 1.4);
      await page.waitForSelector('#undoButton:not([disabled])');
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton'); assert.equal((await undo).status(), 200); assert.equal(await readFile(studio.captions, "utf8"), original);
      await page.waitForSelector('#redoButton:not([disabled])');
      const redo = page.waitForResponse(r => r.url().endsWith('/api/redo') && r.request().method() === 'POST');
      await page.click('#redoButton'); assert.equal((await redo).status(), 200); assert.equal(await readFile(studio.captions, "utf8"), edited);
      await page.waitForSelector('#undoButton:not([disabled])');
      const invalidStart = `${row} input[aria-label^="Início"]`;
      await page.click(invalidStart, { count: 3 }); await page.keyboard.press("Backspace"); await page.type(invalidStart, "2.9");
      const rejected = page.waitForResponse(r => r.url().endsWith('/api/captions/legendas/cap-1') && r.request().method() === 'POST');
      await page.click(`${row} button.caption-timing-apply`);
      assert.equal((await rejected).status(), 400);
      await page.waitForSelector('#undoButton:not([disabled])');
      assert.equal(await readFile(studio.captions, "utf8"), edited, "recusa não altera a legenda");
    } finally { await browser.close(); }
  });
});

test("texto recusa revisão antiga e preserva o arquivo", () =>
  withStudio(async (studio) => {
    const info = await get(`${studio.url}api/captions/legendas`);
    const revisions = { revision: info.json.revision, compositionRevision: info.json.compositionRevision };
    const url = `${studio.url}api/captions/legendas/cap-0`;
    assert.equal((await send(url, { ...revisions, text: "essa é a legenda" })).status, 200);
    const saved = await readFile(studio.captions, "utf8");
    assert.equal((await send(url, { ...revisions, text: "texto obsoleto" })).status, 409);
    assert.equal(await readFile(studio.captions, "utf8"), saved);
  }));

test("texto recusa arquivo compartilhado", () =>
  withStudio(async (studio) => {
    const entry = await readFile(studio.entry, "utf8");
    await writeFile(studio.entry, entry.replace('</div>\n</body>', '<div data-clip-id="copia" data-composition-id="legendas" data-composition-src="compositions/legendas.html" data-start="0" data-duration="4.5"></div></div>\n</body>'));
    const before = await readFile(studio.captions, "utf8");
    refused(await editCue(studio, "legendas", "cap-0", "alterado"), 400, "E_CAPTIONS_SHARED");
    assert.equal(await readFile(studio.captions, "utf8"), before);
  }));

test("Studio enfileira duas edições de legenda antes da primeira resposta", { timeout: 180_000 }, () =>
  withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector('#captionsList li[data-cue-id="cap-1"]');
      const original = await readFile(studio.captions, "utf8");
      await page.setRequestInterception(true);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let first = true;
      page.on("request", request => {
        if (first && request.method() === "POST" && request.url().endsWith("/api/captions/legendas/cap-0")) {
          first = false;
          void held.then(() => request.continue());
        } else void request.continue();
      });
      const responses: number[] = [];
      page.on("response", response => { if (response.request().method() === "POST" && /\/api\/captions\/legendas\/cap-[01]$/.test(response.url())) responses.push(response.status()); });
      await page.evaluate(() => {
        for (const [id, text] of [["cap-0", "primeira edição"], ["cap-1", "segunda edição"]]) {
          const row = document.querySelector(`li[data-cue-id="${id}"]`)!;
          (row.querySelector(".caption-text") as HTMLInputElement).value = text!;
          row.querySelector("form")!.requestSubmit();
        }
      });
      release();
      await page.waitForFunction(() => (document.querySelector('li[data-cue-id="cap-1"] .caption-text') as HTMLInputElement).dataset.serverText === "segunda edição", { timeout: 10000 });
      assert.deepEqual(responses, [200, 200]);
      assert.deepEqual((await textsOf(studio.captions)).slice(0, 2), ["primeira edição", "segunda edição"]);
      await send(`${studio.url}api/undo`, {});
      await send(`${studio.url}api/undo`, {});
      assert.equal(await readFile(studio.captions, "utf8"), original);
    } finally { await browser.close(); }
  }));

test("Studio recusa alteração externa entre edições enfileiradas", { timeout: 180_000 }, () =>
  withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector('#captionsList li[data-cue-id="cap-1"]');
      await page.setRequestInterception(true);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      page.on("request", request => {
        if (request.method() === "POST" && request.url().endsWith("/api/captions/legendas/cap-0")) void held.then(() => request.continue());
        else if (request.method() === "POST" && request.url().endsWith("/api/captions/legendas/cap-1")) {
          void (async () => { await writeFile(studio.captions, (await readFile(studio.captions, "utf8")) + "\n<!-- alteração externa -->\n"); await request.continue(); })();
        } else void request.continue();
      });
      await page.evaluate(() => {
        for (const [id, text] of [["cap-0", "primeira edição"], ["cap-1", "segunda edição"]]) {
          const row = document.querySelector(`li[data-cue-id="${id}"]`)!;
          (row.querySelector(".caption-text") as HTMLInputElement).value = text!;
          row.querySelector("form")!.requestSubmit();
        }
      });
      release();
      await page.waitForFunction(() => document.querySelector('li[data-cue-id="cap-1"] .diagnostics')!.textContent!.includes("E_SOURCE_STALE"));
      assert.match(await readFile(studio.captions, "utf8"), /alteração externa/);
      assert.equal((await textsOf(studio.captions))[1], "agora vem outra");
      assert.equal(await page.$eval('li[data-cue-id="cap-1"] .caption-text', el => (el as HTMLInputElement).value), "segunda edição");
    } finally { await browser.close(); }
  }));

test("API estrutural: conflito, divisão, histórico e reabertura", () => withStudio(async (studio) => {
  const url = `${studio.url}api/captions/legendas/structure`;
  const info = (await get(`${studio.url}api/captions/legendas`)).json;
  const body = { op: "split", id: "cap-0", wordCount: 2, revision: info.revision, compositionRevision: info.compositionRevision };
  assert.equal((await send(url, { ...body, wordCount: 0 })).status, 400);
  assert.equal((await send(url, { ...body, op: "merge", secondId: "cap-2" })).status, 400);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(url, body)).status, 200);
  const split = await readFile(studio.captions, "utf8");
  assert.deepEqual(readCaptionFile(split).cues.slice(0, 2).flatMap(c => c.words!), readCaptionFile(CAPTIONS).cues[0]!.words);
  assert.equal((await send(url, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), split);
  const reopened = await startStudio({ entry: studio.entry });
  try {
    const saved = (await get(`${reopened.url}api/captions/legendas`)).json;
    assert.equal(saved.cues[1].id, "cap-0-2");
    const merged = await send(`${reopened.url}api/captions/legendas/structure`, { op: "merge", id: "cap-0", secondId: "cap-0-2", revision: saved.revision, compositionRevision: saved.compositionRevision });
    assert.equal(merged.status, 200, JSON.stringify(merged.json));
    assert.deepEqual(readCaptionFile(await readFile(studio.captions, "utf8")).cues, readCaptionFile(CAPTIONS).cues);
  } finally { await reopened.close(); }
}));

test("divisão pendente bloqueia histórico e SRT até a releitura", { timeout: 60000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const info = (await get(`${studio.url}api/captions/legendas`)).json;
    assert.equal((await send(`${studio.url}api/captions/legendas/cap-0`, { text: "essa é a legenda", revision: info.revision, compositionRevision: info.compositionRevision })).status, 200);
    const before = await readFile(studio.captions, "utf8");
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); await page.goto(studio.url);
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const row = '#captionsList li[data-cue-id="cap-0"]';
      await page.waitForSelector(row); await page.waitForSelector('#undoButton:not([disabled])');
      await page.type(`${row} input[aria-label^="Dividir após"]`, "2");
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
        (window as any).releaseStructure = release;
        window.fetch = async (input, init) => {
          if (typeof input === "string" && input.endsWith("/structure") && init?.method === "POST") {
            (window as any).structureStarted = true; await gate;
          }
          return original(input, init);
        };
      });
      await page.click(`${row} .caption-split`);
      await page.waitForFunction(() => (window as any).structureStarted === true);
      assert.equal(await page.$eval('#undoButton', el => (el as HTMLButtonElement).disabled), true);
      await page.click('#captionsSrt');
      assert.match(await page.$eval('#captionsDiagnostics', el => el.textContent ?? ''), /aguarde/i);
      (await page.evaluate(() => (window as any).releaseStructure()));
      await page.waitForSelector('#captionsList li[data-cue-id="cap-0-2"]');
      await page.waitForSelector('#undoButton:not([disabled])');
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
      await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      assert.equal(await readFile(studio.captions, 'utf8'), before);
    } finally { await browser.close(); }
  });
});

test("Studio divide legenda e desfaz pela interface", { timeout: 60000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const row = '#captionsList li[data-cue-id="cap-0"]';
      await page.waitForSelector(row);
      await page.type(`${row} input[aria-label^="Dividir após"]`, "2");
      await page.$eval(`${row} form`, el => el.addEventListener("submit", () => el.setAttribute("data-submitted", "yes")));
      await page.keyboard.press("Enter");
      assert.equal(await page.$eval(`${row} form`, el => el.hasAttribute("data-submitted")), false);
      assert.equal(await page.$eval(`${row} input[aria-label^="Dividir após"]`, el => document.activeElement === el), true);
      assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
      const response = page.waitForResponse(r => r.url().endsWith('/structure') && r.request().method() === 'POST');
      await page.click(`${row} .caption-split`);
      assert.equal((await response).status(), 200);
      await page.waitForSelector('#captionsList li[data-cue-id="cap-0-2"]');
      await page.waitForSelector('#undoButton:not([disabled])');
      const undo = page.waitForResponse(r => r.url().endsWith('/api/undo'));
      await page.click('#undoButton'); assert.equal((await undo).status(), 200);
      await page.waitForFunction(() => !document.querySelector('#captionsList li[data-cue-id="cap-0-2"]'));
      assert.equal(await readFile(studio.captions, 'utf8'), CAPTIONS);
    } finally { await browser.close(); }
  });
});


test("Studio aplica texto durante releitura de legendas", { timeout: 60000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const input = '#captionsList li[data-cue-id="cap-1"] .caption-text';
      await page.waitForSelector(input);
      await page.setRequestInterception(true);
      let release!: () => void;
      let captured!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      const started = new Promise<void>(resolve => { captured = resolve; });
      let first = true;
      page.on("request", request => {
        if (first && request.method() === "GET" && request.url().endsWith("/api/captions/legendas")) {
          first = false; captured(); void held.then(() => request.continue());
        } else void request.continue();
      });
      await page.click('#captionsReload');
      await started;
      await page.click(input, { count: 3 });
      assert.equal(await page.$eval(input, el => document.activeElement === el), true);
      await page.keyboard.type("texto durante leitura");
      await page.keyboard.press("Enter");
      release();
      await page.waitForFunction(() => (document.querySelector('li[data-cue-id="cap-1"] .caption-text') as HTMLInputElement)?.dataset.serverText === "texto durante leitura", { timeout: 15000 });
      assert.equal((await textsOf(studio.captions))[1], "texto durante leitura");
    } finally { await browser.close(); }
  });
});

test("API posição: grava, desfaz, refaz e recusa revisões ou valores inseguros", () =>
  withStudio(async (studio) => {
    const info = await get(`${studio.url}api/captions/legendas`);
    const body = { bottom: 100, revision: info.json.revision, compositionRevision: info.json.compositionRevision };
    assert.equal((await send(`${studio.url}api/captions/legendas/position`, { ...body, bottom: -1 })).status, 400);
    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
    assert.equal((await send(`${studio.url}api/captions/legendas/position`, body)).status, 200);
    const saved = await readFile(studio.captions, "utf8");
    assert.equal(readCaptionFile(saved).options.bottom, 100);
    assert.equal((await send(`${studio.url}api/captions/legendas/position`, body)).status, 409);
    assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
    assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), saved);
    assert.equal((await get(`${studio.url}api/captions/legendas`)).json.options.bottom, 100);
  }));

test("Studio aplica posição e mostra o valor ao reabrir a página", { timeout: 180_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => {
        await page.goto(studio.url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
        await page.locator('.clip-bar[data-clip-id="legendas"]').click();
        await page.waitForFunction(() => !(document.getElementById("captionsBottom") as HTMLInputElement).disabled);
      };
      await open();
      await page.locator("#captionsBottom").fill("150");
      const response = page.waitForResponse(r => r.url().endsWith("/position") && r.request().method() === "POST");
      await page.click("#captionsBottomApply");
      assert.equal((await response).status(), 200);
      assert.equal(readCaptionFile(await readFile(studio.captions, "utf8")).options.bottom, 150);
      await open();
      assert.equal(await page.$eval("#captionsBottom", el => (el as HTMLInputElement).value), "150");
    } finally { await browser.close(); }
  });
});


test("API tamanho da fonte: valida, persiste, recusa conflito e desfaz", () => withStudio(async studio => {
  const initial = await get(`${studio.url}api/captions/legendas`);
  const body = { fontSize: 90, revision: initial.json.revision, compositionRevision: initial.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/font-size`, { ...body, fontSize: 0 })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/font-size`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  assert.equal(readCaptionFile(saved).options.fontSize, 90);
  assert.equal((await send(`${studio.url}api/captions/legendas/font-size`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
  assert.equal((await get(`${studio.url}api/captions/legendas`)).json.options.fontSize, 90);
}));


test("Studio tamanho da fonte persiste ao reabrir e desfaz", { timeout: 180_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => {
        await page.goto(studio.url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
        for (let attempt = 0; attempt < 3; attempt++) {
          try { await page.click('.clip-bar[data-clip-id="legendas"]'); break; }
          catch (error) { if (attempt === 2) throw error; }
        }
        await page.waitForFunction(() => !(document.getElementById("captionsFontSize") as HTMLInputElement).disabled);
      };
      await open();
      await page.$eval("#captionsFontSize", el => { (el as HTMLInputElement).value = "90"; });
      const response = page.waitForResponse(r => r.url().endsWith("/font-size") && r.request().method() === "POST");
      await page.click("#captionsFontSizeApply");
      assert.equal((await response).status(), 200);
      await page.waitForFunction(() => {
        const frame = (document.getElementById("player") as HTMLIFrameElement).contentDocument;
        return frame?.querySelector<HTMLElement>('[data-clip-id="cap-0"]')?.style.fontSize === "90px";
      });
      await open();
      assert.equal(await page.$eval("#captionsFontSize", el => (el as HTMLInputElement).value), "90");
      assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
      await open();
      assert.equal(Number(await page.$eval("#captionsFontSize", el => (el as HTMLInputElement).value)), readCaptionFile(CAPTIONS).options.fontSize);
    } finally { await browser.close(); }
  });
});


test("API cor de texto valida revisão e desfaz e refaz", () => withStudio(async studio => {
  const initial = await get(`${studio.url}api/captions/legendas`);
  const body = { color: "#123456", revision: initial.json.revision, compositionRevision: initial.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/color`, { ...body, color: "red" })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/color`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  assert.equal(readCaptionFile(saved).options.textColor, "#123456");
  assert.equal((await send(`${studio.url}api/captions/legendas/color`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
}));

test("Studio aplica cor de texto e reabre", { timeout: 180_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => {
        await page.goto(studio.url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
        await page.locator('.clip-bar[data-clip-id="legendas"]').click();
        await page.waitForFunction(() => !(document.getElementById("captionsColor") as HTMLInputElement).disabled);
      };
      await open();
      await page.locator("#captionsColor").fill("#123456");
      const response = page.waitForResponse(r => r.url().endsWith("/color") && r.request().method() === "POST");
      await page.click("#captionsColorApply");
      assert.equal((await response).status(), 200);
      assert.equal(readCaptionFile(await readFile(studio.captions, "utf8")).options.textColor, "#123456");
      await open();
      assert.equal(await page.$eval("#captionsColor", el => (el as HTMLInputElement).value), "#123456");
    } finally { await browser.close(); }
  });
});

test("API destaque preserva palavras, verifica revisão e histórico", () => withStudio(async studio => {
  const initial = await get(`${studio.url}api/captions/legendas`);
  const body = { color: "#123456", revision: initial.json.revision, compositionRevision: initial.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/highlight`, { ...body, color: "red" })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/highlight`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  assert.equal(readCaptionFile(saved).options.highlight, "#123456");
  assert.deepEqual(readCaptionFile(saved).cues, readCaptionFile(CAPTIONS).cues);
  assert.equal((await send(`${studio.url}api/captions/legendas/highlight`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
}));

test("Studio aplica cor de destaque", { timeout: 180_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForFunction(() => !(document.getElementById("captionsHighlight") as HTMLInputElement).disabled);
      await page.$eval("#captionsHighlight", el => { (el as HTMLInputElement).value = "#abcdef"; });
      const response = page.waitForResponse(r => r.url().endsWith("/highlight") && r.request().method() === "POST");
      await page.click("#captionsHighlightApply");
      assert.equal((await response).status(), 200);
      assert.equal(readCaptionFile(await readFile(studio.captions, "utf8")).options.highlight, "#abcdef");
    } finally { await browser.close(); }
  });
});


test("API fonte local: valida disponibilidade, conflito e histórico", async t => withStudio(async studio => {
  const initial = await get(`${studio.url}api/captions/legendas`);
  const revisions = { revision: initial.json.revision, compositionRevision: initial.json.compositionRevision };
  const refusedFont = await send(`${studio.url}api/captions/legendas/font`, { ...revisions, font: "arquivo.woff2" });
  assert.equal(refusedFont.status, 400);
  assert.equal(refusedFont.json.code, "E_FONT_UNAVAILABLE");
  const family = initial.json.fonts.find((f: any) => f.available && f.name !== "Inter");
  if (!family) { t.skip("fontes locais alternativas indisponíveis"); return; }
  const body = { ...revisions, font: family.name };
  assert.equal((await send(`${studio.url}api/captions/legendas/font`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  assert.equal(readCaptionFile(saved).options.font, family.name);
  assert.equal((await send(`${studio.url}api/captions/legendas/font`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
  assert.equal((await get(`${studio.url}api/captions/legendas`)).json.currentFont, family.name);
}));

test("Studio reabre seleção de fonte local", { timeout: 180_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const info = await get(`${studio.url}api/captions/legendas`);
    const family = info.json.fonts.find((f: any) => f.available && f.name !== "Inter");
    if (!family) { t.skip("fontes locais alternativas indisponíveis"); return; }
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => {
        await page.goto(studio.url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
        await page.click('.clip-bar[data-clip-id="legendas"]');
        await page.waitForFunction(() => !(document.getElementById("captionsFont") as HTMLSelectElement).disabled);
      };
      await open();
      await page.select("#captionsFont", family.name);
      const response = page.waitForResponse(r => r.url().endsWith("/font") && r.request().method() === "POST");
      await page.click("#captionsFontApply");
      assert.equal((await response).status(), 200);
      const previewPage = await browser.newPage();
      await previewPage.goto(`${studio.url}preview`, { waitUntil: "networkidle2" });
      const actual = await previewPage.evaluate(async (font) => {
        await document.fonts.ready;
        let loaded = false;
        document.fonts.forEach(face => { if (face.family === font && face.status === "loaded") loaded = true; });
        return { family: getComputedStyle(document.querySelector(".caption")!).fontFamily, loaded };
      }, family.name);
      assert.equal(actual.family.split(",")[0]!.replaceAll('"', "").trim(), family.name);
      assert.equal(actual.loaded, true);
      await previewPage.close();
      await open();
      assert.equal(await page.$eval("#captionsFont", el => (el as HTMLSelectElement).value), family.name);
    } finally { await browser.close(); }
  });
});


test("API fundo valida revisão e histórico", () => withStudio(async studio => {
  const initial = await get(`${studio.url}api/captions/legendas`);
  const body = { color: "#123456", opacity: 0, revision: initial.json.revision, compositionRevision: initial.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/background`, { ...body, opacity: 101 })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/background`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  assert.equal(readCaptionFile(saved).options.backgroundOpacity, 0);
  assert.deepEqual(readCaptionFile(saved).cues, readCaptionFile(CAPTIONS).cues);
  assert.equal((await send(`${studio.url}api/captions/legendas/background`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
}));

test("Studio aplica fundo e reabre", { timeout: 180_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => { await page.goto(studio.url, { waitUntil: "domcontentloaded" }); await page.locator('.clip-bar[data-clip-id="legendas"]').click(); await page.waitForFunction(() => !(document.getElementById("captionsBackground") as HTMLInputElement).disabled); };
      await open();
      await page.locator("#captionsBackground").fill("#123456");
      await page.locator("#captionsOpacity").fill("0");
      const response = page.waitForResponse(r => r.url().endsWith("/background") && r.request().method() === "POST");
      await page.click("#captionsBackgroundApply");
      assert.equal((await response).status(), 200);
      await open();
      assert.equal(await page.$eval("#captionsOpacity", el => (el as HTMLInputElement).value), "0");
      assert.equal(await page.$eval("#captionsBackground", el => (el as HTMLInputElement).value), "#123456");
    } finally { await browser.close(); }
  });
});


test("alinhamento revisionado preserva SRT, desfaz e protege CSS", () => withStudio(async studio => {
  const { captionsSrt } = await import("../src/studio/inspector.js");
  const before = await get(`${studio.url}api/captions/legendas`);
  const srt = captionsSrt(before.json.cues, 0.5, 4.5);
  const body = { align: "left", revision: before.json.revision, compositionRevision: before.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/align`, { ...body, align: "bad" })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/align`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  const after = await get(`${studio.url}api/captions/legendas`);
  assert.equal(captionsSrt(after.json.cues, 0.5, 4.5), srt);
  assert.equal(after.json.options.align, "left");
  assert.equal((await send(`${studio.url}api/captions/legendas/align`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
  await writeFile(studio.captions, saved.replace("margin-inline: 0 auto", "margin-inline: 2px"));
  const custom = await get(`${studio.url}api/captions/legendas`);
  assert.equal((await send(`${studio.url}api/captions/legendas/align`, { align: "right", revision: custom.json.revision, compositionRevision: custom.json.compositionRevision })).status, 400);
}));

test("Studio alinha a caixa e reabre a seleção", { timeout: 180000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.locator('.clip-bar[data-clip-id="legendas"]').click();
      await page.waitForFunction(() => !(document.getElementById("captionsAlign") as HTMLSelectElement).disabled);
      const positions: number[] = [];
      for (const align of ["left", "center", "right"]) {
        await page.select("#captionsAlign", align);
        const response = page.waitForResponse(r => r.url().endsWith("/align") && r.request().method() === "POST");
        await page.click("#captionsAlignApply");
        const reply = await response;
        assert.equal(reply.status(), 200);
        await reply.text();
        await page.waitForFunction(value => !(document.getElementById("captionsAlignApply") as HTMLButtonElement).disabled && (document.getElementById("captionsAlign") as HTMLSelectElement).value === value, {}, align);
        const html = await readFile(studio.captions, "utf8");
        const probe = await browser.newPage();
        await probe.setContent(html);
        positions.push(await probe.$eval(".caption", el => el.getBoundingClientRect().left));
        await probe.close();
        await page.waitForFunction(() => !(document.getElementById("captionsAlignApply") as HTMLButtonElement).disabled);
      }
      assert.ok(positions[0]! < positions[1]! && positions[1]! < positions[2]!, JSON.stringify(positions));
      await page.reload();
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.locator('.clip-bar[data-clip-id="legendas"]').click();
      await page.waitForFunction(() => !(document.getElementById("captionsAlign") as HTMLSelectElement).disabled);
      assert.equal(await page.$eval("#captionsAlign", el => (el as HTMLSelectElement).value), "right");
    } finally { await browser.close(); }
  });
});


test("alinhamento interno revisionado preserva SRT e histórico", () => withStudio(async studio => {
  const { captionsSrt } = await import("../src/studio/inspector.js");
  const before = await get(`${studio.url}api/captions/legendas`);
  const body = { align: "left", revision: before.json.revision, compositionRevision: before.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/text-align`, { ...body, align: "bad" })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/text-align`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  const after = await get(`${studio.url}api/captions/legendas`);
  assert.equal(after.json.options.textAlign, "left");
  assert.equal(captionsSrt(after.json.cues, 0.5, 4.5), captionsSrt(before.json.cues, 0.5, 4.5));
  assert.equal((await send(`${studio.url}api/captions/legendas/text-align`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
  await writeFile(studio.captions, saved.replace("text-align: left", "text-align: right"));
  const custom = await get(`${studio.url}api/captions/legendas`);
  assert.equal ( (await send(`${studio.url}api/captions/legendas/text-align`, { align: "right", revision: custom.json.revision, compositionRevision: custom.json.compositionRevision })).status, 400);
}));

test("Studio alinha texto multilinha sem mover a caixa e reabre", { timeout: 180000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => { await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="legendas"]'); await page.click('.clip-bar[data-clip-id="legendas"]'); await page.waitForFunction(() => !(document.getElementById("captionsTextAlign") as HTMLSelectElement).disabled); };
      await open();
      let box: unknown;
      for (const align of ["left", "center", "right"]) {
        await page.select("#captionsTextAlign", align);
        const response = page.waitForResponse(r => r.url().endsWith("/text-align") && r.request().method() === "POST");
        await page.click("#captionsTextAlignApply");
        assert.equal((await response).status(), 200);
        await page.waitForFunction(() => !(document.getElementById("captionsTextAlignApply") as HTMLButtonElement).disabled);
        const probe = await browser.newPage();
        await probe.setContent(await readFile(studio.captions, "utf8"));
        const result = await probe.$eval(".caption", el => { el.innerHTML = "Primeira linha longa<br>Segunda"; const r = el.getBoundingClientRect(); return { align: getComputedStyle(el).textAlign, box: [r.x, r.y, r.width, r.height] }; });
        assert.equal(result.align, align);
        if (box) assert.deepEqual(result.box, box); else box = result.box;
        await probe.close();
      }
      await open();
      assert.equal(await page.$eval("#captionsTextAlign", el => (el as HTMLSelectElement).value), "right");
    } finally { await browser.close(); }
  });
});


test("API contorno valida entrada e revisão, desfaz e refaz", () => withStudio(async studio => {
  const initial = await get(`${studio.url}api/captions/legendas`);
  const body = { color: "#123456", width: 0, revision: initial.json.revision, compositionRevision: initial.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/stroke`, { ...body, width: -1 })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/stroke`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  assert.equal(readCaptionFile(saved).options.strokeWidth, 0);
  assert.equal((await send(`${studio.url}api/captions/legendas/stroke`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
}));

test("Studio aplica contorno no preview e reabre", { timeout: 180_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => {
        await page.goto(studio.url, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
        await page.locator('.clip-bar[data-clip-id="legendas"]').click();
        await page.waitForFunction(() => !(document.getElementById("captionsStrokeWidth") as HTMLInputElement).disabled);
      };
      await open();
      await page.locator("#captionsStrokeColor").fill("#123456");
      await page.locator("#captionsStrokeWidth").fill("3");
      const response = page.waitForResponse(r => r.url().endsWith("/stroke") && r.request().method() === "POST");
      await page.click("#captionsStrokeApply");
      assert.equal((await response).status(), 200);
      await page.waitForFunction(() => {
        const frame = (document.getElementById("player") as HTMLIFrameElement).contentDocument;
        const el = frame?.querySelector<HTMLElement>('.caption');
        return el && getComputedStyle(el).webkitTextStrokeWidth === "3px";
      });
      await open();
      assert.equal(await page.$eval("#captionsStrokeColor", el => (el as HTMLInputElement).value), "#123456");
      assert.equal(await page.$eval("#captionsStrokeWidth", el => (el as HTMLInputElement).value), "3");
    } finally { await browser.close(); }
  });
});


test("API sombra protege revisão e histórico", () => withStudio(async studio => {
  const before = await get(`${studio.url}api/captions/legendas`);
  const body = { color: "#123456", opacity: 35, blur: 7, revision: before.json.revision, compositionRevision: before.json.compositionRevision };
  assert.equal((await send(`${studio.url}api/captions/legendas/shadow`, { ...body, blur: 51 })).status, 400);
  assert.equal((await send(`${studio.url}api/captions/legendas/shadow`, body)).status, 200);
  const saved = await readFile(studio.captions, "utf8");
  assert.deepEqual((await get(`${studio.url}api/captions/legendas`)).json.options.shadow, { color: "#123456", opacity: 35, blur: 7 });
  assert.equal((await send(`${studio.url}api/captions/legendas/shadow`, body)).status, 409);
  assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), CAPTIONS);
  assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(studio.captions, "utf8"), saved);
}));

test("Studio aplica sombra e reabre", { timeout: 180_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      const open = async () => { await page.goto(studio.url); await page.waitForSelector('.clip-bar[data-clip-id="legendas"]'); await page.click('.clip-bar[data-clip-id="legendas"]'); await page.waitForFunction(() => !(document.getElementById("captionsShadowApply") as HTMLButtonElement).disabled); };
      await open();
      assert.match(await page.$eval("#captionsShadowStatus", el => el.textContent!), /modelo original/);
      await page.locator("#captionsShadowColor").fill("#123456");
      await page.locator("#captionsShadowOpacity").fill("35");
      await page.locator("#captionsShadowBlur").fill("7");
      const response = page.waitForResponse(r => r.url().endsWith("/shadow") && r.request().method() === "POST");
      await page.click("#captionsShadowApply");
      assert.equal((await response).status(), 200);
      await open();
      assert.match(await page.$eval("#captionsShadowStatus", el => el.textContent!), /personalizada/);
      assert.equal(await page.$eval("#captionsShadowBlur", el => (el as HTMLInputElement).value), "7");
    } finally { await browser.close(); }
  });
});

test("Studio preserva rascunhos visuais de legenda na releitura e descarta ao trocar clip", { timeout: 60000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForFunction(() => !(document.getElementById("captionsFont") as HTMLSelectElement).disabled);
      const drafts = await page.evaluate(() => {
        const values: Record<string, string> = { captionsColor: "#123456", captionsHighlight: "#123456", captionsFontSize: "90", captionsAlign: "left", captionsTextAlign: "left", captionsBottom: "100", captionsStrokeColor: "#123456", captionsStrokeWidth: "3", captionsShadowColor: "#123456", captionsShadowOpacity: "35", captionsShadowBlur: "7" };
        const font = document.getElementById("captionsFont") as HTMLSelectElement;
        const other = Array.from(font.options).find(option => !option.disabled && option.value && option.value !== font.value);
        if (other) values.captionsFont = other.value;
        for (const [id, value] of Object.entries(values)) (document.getElementById(id) as HTMLInputElement).value = value;
        return values;
      });
      await page.click("#captionsReload");
      await page.waitForFunction(() => !(document.getElementById("captionsFont") as HTMLSelectElement).disabled);
      for (const [id, value] of Object.entries(drafts)) assert.equal(await page.$eval(`#${id}`, el => (el as HTMLInputElement).value), value, id);
      await page.click('.clip-bar[data-clip-id="titulo"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForFunction(() => !(document.getElementById("captionsFont") as HTMLSelectElement).disabled);
      assert.notEqual(await page.$eval("#captionsColor", el => (el as HTMLInputElement).value), drafts.captionsColor);
      await page.reload();
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForFunction(() => !(document.getElementById("captionsFont") as HTMLSelectElement).disabled);
      assert.notEqual(await page.$eval("#captionsColor", el => (el as HTMLInputElement).value), drafts.captionsColor);
    } finally { await browser.close(); }
  });
});

test("Studio descarta rascunho de legenda sem alterar histórico e reabre o salvo", { timeout: 60000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const row = '#captionsList li[data-cue-id="cap-0"]';
      await page.waitForSelector(`${row} .caption-text`);
      const original = await readFile(studio.captions, "utf8");
      const info = (await get(`${studio.url}api/captions/legendas`)).json;
      const result = await send(`${studio.url}api/captions/legendas/cap-0`, { text: "essa é a legenda", revision: info.revision, compositionRevision: info.compositionRevision });
      assert.equal(result.status, 200);
      await page.click('#captionsReload');
      await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement)?.value === 'essa é a legenda', {}, `${row} .caption-text`);
      const saved = await readFile(studio.captions, "utf8");
      const history = (await get(`${studio.url}api/history`)).json;
      await page.$eval(row, el => {
        const text = el.querySelector('.caption-text') as HTMLTextAreaElement;
        const start = el.querySelector('input[aria-label^="Início"]') as HTMLInputElement;
        const end = el.querySelector('input[aria-label^="Fim"]') as HTMLInputElement;
        text.value = 'rascunho'; start.value = '0.1'; end.value = '1.4';
        for (const field of [text, start, end]) field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.click(`${row} .caption-discard`);
      assert.deepEqual(await page.$eval(row, el => [
        (el.querySelector('.caption-text') as HTMLTextAreaElement).value,
        (el.querySelector('input[aria-label^="Início"]') as HTMLInputElement).value,
        (el.querySelector('input[aria-label^="Fim"]') as HTMLInputElement).value,
      ]), ['essa é a legenda', '0', '1.5']);
      assert.equal(await readFile(studio.captions, 'utf8'), saved);
      assert.deepEqual((await get(`${studio.url}api/history`)).json, history);
      assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
      assert.equal(await readFile(studio.captions, 'utf8'), original);
      assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
      assert.equal(await readFile(studio.captions, 'utf8'), saved);
      const reopened = await startStudio({ entry: studio.entry });
      try {
        const actual = (await get(`${reopened.url}api/captions/legendas`)).json;
        assert.deepEqual(actual.cues, readCaptionFile(saved).cues);
        assert.deepEqual(actual.options, readCaptionFile(saved).options);
      } finally { await reopened.close(); }
    } finally { await browser.close(); }
  });
});


test("atalho percorre textos visíveis sem gravar rascunhos", { timeout: 60_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (studio) => {
    const chrome = await resolveChrome();
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector('#captionsList li[data-cue-id="cap-2"]');
      const field = (id: string): string => `#captionsList li[data-cue-id="${id}"] .caption-text`;
      const before = await readFile(studio.captions, "utf8");
      const history = (await get(`${studio.url}api/history`)).json;
      await page.focus(field("cap-0"));
      await page.keyboard.type(" rascunho");
      await page.keyboard.down("Alt"); await page.keyboard.press("ArrowDown"); await page.keyboard.up("Alt");
      assert.equal(await page.$eval(field("cap-1"), el => document.activeElement === el), true);
      await page.keyboard.down("Alt"); await page.keyboard.press("ArrowUp"); await page.keyboard.up("Alt");
      assert.equal(await page.$eval(field("cap-0"), el => document.activeElement === el), true);
      assert.match(await page.$eval(field("cap-0"), el => (el as HTMLTextAreaElement).value), /rascunho/);
      await page.type("#captionsSearch", "video");
      await page.focus(field("cap-2"));
      await page.keyboard.down("Alt"); await page.keyboard.press("ArrowUp"); await page.keyboard.up("Alt");
      assert.equal(await page.$eval(field("cap-2"), el => document.activeElement === el), true);
      assert.equal(await readFile(studio.captions, "utf8"), before);
      assert.deepEqual((await get(`${studio.url}api/history`)).json, history);
    } finally { await browser.close(); }
  });
});


test("deslocamento em lote valida limites e revisões e é um passo de histórico", async () => {
  await withStudio(async studio => {
    const plain = buildCaptionComposition([{ start: 0.5, end: 1, text: "Olá & mundo" }, { start: 1.5, end: 2, text: "segunda" }], { width: 1080, height: 1920, fps: 10 });
    await writeFile(studio.captions, plain);
    const info = (await get(`${studio.url}api/captions/legendas`)).json;
    const body = { delta: 0.5, revision: info.revision, compositionRevision: info.compositionRevision };
    const shifted = await send(`${studio.url}api/captions/legendas/shift`, body);
    assert.equal(shifted.status, 200, JSON.stringify(shifted.json));
    const changed = await readFile(studio.captions, "utf8");
    assert.deepEqual(readCaptionFile(changed).cues.map(c => c.start), [1, 2]);
    assert.equal(changed.replace('data-start="1"', 'data-start="0.500"').replace('data-start="2"', 'data-start="1.500"'), plain);
    assert.equal((await send(`${studio.url}api/captions/legendas/shift`, body)).status, 409);
    const fresh = (await get(`${studio.url}api/captions/legendas`)).json;
    assert.equal((await send(`${studio.url}api/captions/legendas/shift`, { ...body, revision: fresh.revision, delta: 4 })).status, 400);
    assert.equal((await send(`${studio.url}api/captions/legendas/shift`, { ...body, revision: fresh.revision, delta: -2 })).status, 400);
    assert.equal(await readFile(studio.captions, "utf8"), changed);
    assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), plain);
    assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), changed);
    assert.deepEqual((await get(`${studio.url}api/captions/legendas`)).json.cues.map((c: any) => c.start), [1, 2]);
    await writeFile(studio.captions, plain.replace('class="caption"', 'class="caption" data-enter="fade"'));
    const motion = (await get(`${studio.url}api/captions/legendas`)).json;
    assert.equal((await send(`${studio.url}api/captions/legendas/shift`, { delta: 0.1, revision: motion.revision, compositionRevision: motion.compositionRevision })).status, 400);
    const karaokeSource = buildCaptionComposition([segment(0.5, "essa é a legenda"), segment(2, "outra frase")], { width: 1080, height: 1920, fps: 10 });
    await writeFile(studio.captions, karaokeSource);
    const karaoke = (await get(`${studio.url}api/captions/legendas`)).json;
    assert.equal((await send(`${studio.url}api/captions/legendas/shift`, { delta: -1, revision: karaoke.revision, compositionRevision: karaoke.compositionRevision })).status, 400);
    const moved = await send(`${studio.url}api/captions/legendas/shift`, { delta: 0.1, revision: karaoke.revision, compositionRevision: karaoke.compositionRevision });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    const saved = await readFile(studio.captions, "utf8");
    const beforeWords = readCaptionFile(karaokeSource).cues.flatMap(c => c.words ?? []);
    const afterWords = readCaptionFile(saved).cues.flatMap(c => c.words ?? []);
    assert.deepEqual(afterWords, beforeWords.map(w => ({ ...w, start: (Math.round(w.start * 1000) + 100) / 1000, end: (Math.round(w.end * 1000) + 100) / 1000 })));
    assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), karaokeSource);
    assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(studio.captions, "utf8"), saved);
    const reopened = await startStudio({ entry: studio.entry });
    try { assert.deepEqual((await get(`${reopened.url}api/captions/legendas`)).json.cues, readCaptionFile(saved).cues); } finally { await reopened.close(); }
    const ambiguous = karaokeSource.replace('animation-delay:0.500s', 'animation-delay:0.100s');
    await writeFile(studio.captions, ambiguous);
    const invalid = (await get(`${studio.url}api/captions/legendas`)).json;
    const rejected = await send(`${studio.url}api/captions/legendas/shift`, { delta: 0.1, revision: invalid.revision, compositionRevision: invalid.compositionRevision });
    assert.equal(rejected.status, 400);
    assert.ok(rejected.json.code);
    assert.equal(await readFile(studio.captions, "utf8"), ambiguous);
  });
});


test("Studio aplica deslocamento de legendas karaoke", { timeout: 60000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    await writeFile(studio.captions, buildCaptionComposition([segment(0.5, "Olá mundo")], { width: 1080, height: 1920, fps: 10 }));
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector('#captionsList li[data-cue-id="cap-0"]');
      await page.$eval('#captionsShift', el => { (el as HTMLInputElement).value = '0.25'; });
      await page.click('#captionsShiftApply');
      await page.waitForFunction(async url => (await (await fetch(url)).json()).cues[0].start === 0.75, {}, `${studio.url}api/captions/legendas`);
      assert.equal((await get(`${studio.url}api/captions/legendas`)).json.cues[0].words[0].start, 0.75);
      await page.reload();
      assert.equal((await get(`${studio.url}api/captions/legendas`)).json.cues[0].start, 0.75);
    } finally { await browser.close(); }
  });
});


test("deslocamento de karaokê preserva quadros equivalentes, undo e reabertura", { timeout: 120_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const original = buildCaptionComposition([segment(0.5, "Olá mundo")], { width: 640, height: 360, fps: 10 });
    await writeFile(studio.captions, original);
    const frames = async (times: number[]) => {
      const prepared = await prepare({ entry: studio.captions });
      const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
      const session = await openSessionFor(server, { url: `${server.url}${basename(prepared.entry)}`, viewport: prepared.viewport, gpu: "software" });
      try {
        const result = [];
        for (const ms of times) {
          await session.seekFrame(ms, { num: 1000, den: 1 });
          const colors = await session.evaluate<string[]>(`[...document.querySelectorAll("span.w")].map(el => getComputedStyle(el).color)`);
          result.push({ colors, hash: (await session.capture()).sha256 });
        }
        assert.deepEqual(session.pageErrors(), []);
        return result;
      } finally { await session.close(); await server.close(); }
    };
    const times = [600, 1249, 1250, 1600, 1900];
    const before = await frames(times);
    assert.deepEqual(before[0]!.colors, ["rgb(255, 212, 0)", "rgb(255, 255, 255)"]);
    assert.deepEqual(before[2]!.colors, ["rgb(255, 255, 255)", "rgb(255, 212, 0)"]);
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('.clip-bar[data-clip-id="legendas"]');
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector('#captionsList li[data-cue-id="cap-0"]');
      await page.$eval('#captionsShift', el => { (el as HTMLInputElement).value = '0.25'; });
      await page.click('#captionsShiftApply');
      await page.waitForFunction(async url => (await (await fetch(url)).json()).cues[0].start === 0.75, {}, `${studio.url}api/captions/legendas`);
      assert.deepEqual(await frames(times.map(ms => ms + 250)), before, "quadros após deslocamento");
      assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
      assert.deepEqual(await frames(times), before, "quadros após undo");
      assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
      const reopened = await startStudio({ entry: studio.entry });
      try {
        assert.equal((await get(`${reopened.url}api/captions/legendas`)).json.cues[0].start, 0.75);
        assert.deepEqual(await frames(times.map(ms => ms + 250)), before, "quadros após reabrir");
      } finally { await reopened.close(); }
    } finally { await browser.close(); }
  });
});

test("substituição literal em rascunhos permite revisão e desfazer", { timeout: 60_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const original = await readFile(studio.captions, "utf8");
    const before = readCaptionFile(original).cues;
    const history = (await get(`${studio.url}api/history`)).json;
    const chrome = await resolveChrome();
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.locator('.clip-bar[data-clip-id="legendas"]').click();
      const row = '#captionsList li[data-cue-id="cap-0"]';
      await page.waitForSelector(row + ' .caption-text');
      const word = before[0]!.text;
      await page.type('#captionsSearch', word);
      await page.type('#captionsReplace', 'corrigida');
      await page.click('#captionsReplaceAll');
      assert.match(await page.$eval(row + ' .caption-text', el => (el as HTMLTextAreaElement).value), /corrigida/);
      assert.equal(await readFile(studio.captions, 'utf8'), original);
      assert.deepEqual((await get(`${studio.url}api/history`)).json, history);
      await page.click('#captionsSrt');
      assert.match(await page.$eval('#captionsDiagnostics', el => el.textContent ?? ''), /aplique os textos/);
      await page.$eval('#captionsSearch', el => { (el as HTMLInputElement).value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.click(row + ' .caption-apply');
      await page.waitForFunction((selector) => (document.querySelector(selector) as HTMLTextAreaElement)?.dataset.serverText?.includes('corrigida'), { timeout: 15000 }, row + ' .caption-text');
      const saved = await readFile(studio.captions, 'utf8');
      const after = readCaptionFile(saved).cues;
      assert.match(after[0]!.text, /corrigida/);
      assert.deepEqual(after.map(c => [c.start, c.end]), before.map(c => [c.start, c.end]));
      assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
      assert.equal(await readFile(studio.captions, 'utf8'), original);
    } finally { await browser.close(); }
  });
});


test("histórico aguarda gravação de legenda e preserva rascunho", { timeout: 60_000 }, async (t) => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    assert.equal((await editCue(studio, "legendas", "cap-2", "edição anterior")).status, 200);
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => {
        const original = window.fetch;
        window.fetch = async (...args) => {
          const response = await original(...args);
          if (String(args[0]).endsWith('/api/captions/legendas/cap-0') && args[1]?.method === 'POST') {
            (window as any).captionResponseHeld = true;
            await new Promise<void>(resolve => { (window as any).releaseCaptionResponse = resolve; });
          }
          return response;
        };
      });
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const row = '#captionsList li[data-cue-id="cap-0"]';
      await page.waitForSelector(row + ' .caption-text');
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement).disabled);
      await page.$eval(row + ' .caption-text', el => { (el as HTMLTextAreaElement).value = 'salvo novo'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.click(row + ' .caption-apply');
      await page.waitForFunction(() => (window as any).captionResponseHeld === true);
      await page.$eval('#captionsList li[data-cue-id="cap-1"] .caption-text', el => { (el as HTMLTextAreaElement).value = 'rascunho preservado'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      assert.equal(await page.$eval('#undoButton', el => (el as HTMLButtonElement).disabled), true);
      await page.focus('body');
      await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
      assert.equal((await get(`${studio.url}api/history`)).json.undo, 'editar legenda cap-0');
      await page.evaluate(() => (window as any).releaseCaptionResponse());
      await page.waitForFunction(() => (document.querySelector('#redoButton') as HTMLButtonElement).disabled === false, { timeout: 5000 });
      assert.deepEqual(await textsOf(studio.captions), ['essa é a legneda', 'agora vem outra', 'edição anterior']);
      await page.click('#redoButton');
      await page.waitForFunction(() => !(document.querySelector('#undoButton') as HTMLButtonElement).disabled);
      assert.equal((await textsOf(studio.captions))[0], 'salvo novo');
      assert.equal(await page.$eval('#captionsList li[data-cue-id="cap-1"] .caption-text', el => (el as HTMLTextAreaElement).value), 'rascunho preservado');
    } finally { await browser.close(); }
  });
});

for (const previous of [false, true]) {
  test(`atalho após falha de legenda com ${previous ? "histórico anterior" : "histórico vazio"}`, { timeout: 60_000 }, async (t) => {
    try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
    await withStudio(async studio => {
      if (previous) assert.equal((await editCue(studio, "legendas", "cap-2", "edição anterior")).status, 200);
      const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
      try {
        const page = await browser.newPage();
        await page.evaluateOnNewDocument(() => {
          const original = window.fetch;
          window.fetch = async (...args) => {
            if (String(args[0]).endsWith('/api/captions/legendas/cap-0') && args[1]?.method === 'POST') {
              (window as any).captionResponseHeld = true;
              await new Promise<void>(resolve => { (window as any).releaseCaptionResponse = resolve; });
              return new Response(JSON.stringify({ message: 'falha simulada' }), { status: 500, headers: { 'content-type': 'application/json' } });
            }
            return original(...args);
          };
        });
        await page.goto(studio.url);
        await page.click('.clip-bar[data-clip-id="legendas"]');
        const row = '#captionsList li[data-cue-id="cap-0"]';
        await page.waitForSelector(row + ' .caption-text');
        await page.$eval(row + ' .caption-text', el => { (el as HTMLTextAreaElement).value = 'rascunho falho'; el.dispatchEvent(new Event('input', { bubbles: true })); });
        await page.click(row + ' .caption-apply');
        await page.waitForFunction(() => (window as any).captionResponseHeld);
        assert.match(await page.$eval('#undoButton', el => (el as HTMLButtonElement).title), /Aguarde/);
        await page.focus('body');
        await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
        const undo = page.waitForResponse(r => r.url().endsWith('/api/undo') && r.request().method() === 'POST');
        await page.evaluate(() => (window as any).releaseCaptionResponse());
        assert.equal((await undo).status(), 200);
        if (previous) await page.waitForFunction(() => !(document.querySelector('#redoButton') as HTMLButtonElement).disabled);
        assert.equal((await textsOf(studio.captions))[2], 'fim do vídeo');
        assert.equal(await page.$eval(row + ' .caption-text', el => (el as HTMLTextAreaElement).value), 'rascunho falho');
      } finally { await browser.close(); }
    });
  });
}


test("aplicar textos em lote é atômico, reversível e persiste", { timeout: 60_000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const original = await readFile(studio.captions, "utf8");
    const before = readCaptionFile(original).cues;
    const info = (await get(`${studio.url}api/captions/legendas`)).json;
    const invalid = await send(`${studio.url}api/captions/legendas/batch-text`, { revision: info.revision, compositionRevision: info.compositionRevision, edits: [{ id: "cap-0", text: "corrigida" }, { id: "cap-1", text: " " }] });
    assert.equal(invalid.status, 400);
    assert.equal(await readFile(studio.captions, "utf8"), original);
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url, { waitUntil: "domcontentloaded" });
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector('#captionsList li[data-cue-id="cap-0"] .caption-text');
      for (const [id, text] of [["cap-0", "essa é a legenda"], ["cap-1", "agora vem outra!"]]) {
        await page.$eval(`#captionsList li[data-cue-id="${id}"] .caption-text`, (el, value) => { (el as HTMLTextAreaElement).value = value; el.dispatchEvent(new Event("input", { bubbles: true })); }, text!);
      }
      await page.click("#captionsApplyDrafts");
      await page.waitForFunction(async url => (await (await fetch(url)).json()).cues[1].text === "agora vem outra!", { timeout: 15000 }, `${studio.url}api/captions/legendas`);
      const saved = await readFile(studio.captions, "utf8");
      const after = readCaptionFile(saved).cues;
      assert.deepEqual(after.map(c => [c.start, c.end]), before.map(c => [c.start, c.end]));
      assert.deepEqual(after.map(c => c.words?.map(w => [w.start, w.end])), before.map(c => c.words?.map(w => [w.start, w.end])));
      assert.equal((await send(`${studio.url}api/captions/legendas/batch-text`, { revision: info.revision, compositionRevision: info.compositionRevision, edits: [{ id: "cap-0", text: "velho" }] })).status, 409);
      assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
      assert.equal(await readFile(studio.captions, "utf8"), original);
      assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
      const reopened = await startStudio({ entry: studio.entry });
      try { assert.equal((await get(`${reopened.url}api/captions/legendas`)).json.cues[0].text, "essa é a legenda"); } finally { await reopened.close(); }
    } finally { await browser.close(); }
  });
});


test("edição de palavra pela transcrição persiste e é reversível (EDT-131)", { timeout: 60000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const original = await readFile(studio.captions, "utf8");
    const before = readCaptionFile(original).cues;
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.locator('.clip-bar[data-clip-id="legendas"]').click();
      const row = '#captionsList li[data-cue-id="cap-0"]';
      await page.waitForSelector(row + ' .caption-word');
      await page.$$eval(row + ' .caption-word', fields => { (fields[3] as HTMLInputElement).value = 'legenda'; });
      const response = page.waitForResponse(r => r.url().endsWith('/api/captions/legendas/cap-0') && r.request().method() === 'POST');
      await page.click(row + ' .caption-words button:nth-child(8)');
      assert.equal((await response).status(), 200);
      const saved = await readFile(studio.captions, "utf8");
      const after = readCaptionFile(saved).cues;
      assert.equal(after[0]!.text, 'essa é a legenda');
      assert.deepEqual(after[0]!.words!.map(w => [w.start, w.end]), before[0]!.words!.map(w => [w.start, w.end]));
      const prepared = await prepare({ entry: studio.captions });
      const preview = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
      const session = await openSessionFor(preview, { url: `${preview.url}${basename(prepared.entry)}`, viewport: prepared.viewport, gpu: "auto" });
      try {
        for (const [time, expected] of [[1100, "a"], [1125, "legenda"], [1200, "legenda"]] as const) {
          await session.seekFrame(time, { num: 1000, den: 1 });
          const active = await session.evaluate<string[]>(`Array.from(document.querySelectorAll("span.w"))
            .filter(el => getComputedStyle(el).visibility === "visible" && getComputedStyle(el).color === "rgb(255, 212, 0)")
            .map(el => el.textContent.trim())`);
          assert.deepEqual(active, [expected], `destaque em ${time} ms`);
        }
        assert.deepEqual(session.pageErrors(), []);
      } finally { await session.close(); await preview.close(); }
      assert.equal((await send(`${studio.url}api/undo`, {})).status, 200);
      assert.equal(await readFile(studio.captions, "utf8"), original);
      assert.equal((await send(`${studio.url}api/redo`, {})).status, 200);
      assert.equal(await readFile(studio.captions, "utf8"), saved);
      const reopened = await startStudio({ entry: studio.entry });
      try { assert.equal((await get(`${reopened.url}api/captions/legendas`)).json.cues[0].text, 'essa é a legenda'); } finally { await reopened.close(); }
    } finally { await browser.close(); }
  });
});


test("rascunhos de palavras sobrevivem à releitura e troca de seleção e bloqueiam exportação", { timeout: 60000 }, async t => {
  try { await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async studio => {
    const browser = await puppeteer.launch({ executablePath: (await resolveChrome()).path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage();
      await page.goto(studio.url);
      await page.click('.clip-bar[data-clip-id="legendas"]');
      const row = '#captionsList li[data-cue-id="cap-0"]';
      await page.waitForSelector(row + ' .caption-word');
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
      const fields = await page.$$(row + ' .caption-word');
      await fields[0]!.click({count: 3}); await fields[0]!.type('aquela');
      await fields[3]!.click({count: 3}); await fields[3]!.type('legenda');
      assert.equal(await page.$eval('#exportButton', el => (el as HTMLButtonElement).disabled), true);
      await page.click('#captionsReload');
      await page.waitForFunction(() => !(document.querySelector('#captionsBackgroundApply') as HTMLButtonElement).disabled);
      assert.deepEqual(await page.$$eval(row + ' .caption-word', els => els.map(el => (el as HTMLInputElement).value)), ['aquela', 'é', 'a', 'legenda']);
      await page.click('.clip-bar[data-clip-id="titulo"]');
      assert.equal(await page.$eval('#exportButton', el => (el as HTMLButtonElement).disabled), true);
      await page.click('.clip-bar[data-clip-id="legendas"]');
      await page.waitForSelector(row + ' .caption-word');
      assert.equal(await page.$eval(row + ' .caption-word', el => (el as HTMLInputElement).value), 'aquela');
      await page.waitForFunction(() => !(document.querySelector('#captionsBackgroundApply') as HTMLButtonElement).disabled);
      const response = page.waitForResponse(r => r.url().endsWith('/api/captions/legendas/cap-0') && r.request().method() === 'POST');
      await page.click(row + ' .caption-words button:nth-child(8)');
      assert.equal((await response).status(), 200);
      await page.waitForFunction(() => (document.querySelector('#captionsList li[data-cue-id="cap-0"] .caption-text') as HTMLTextAreaElement).dataset.serverText === 'essa é a legenda');
      assert.equal(await page.$eval(row + ' .caption-word', el => (el as HTMLInputElement).value), 'aquela');
      assert.equal(await page.$eval('#exportButton', el => (el as HTMLButtonElement).disabled), true);
      const info = await get(`${studio.url}api/captions/legendas`);
      assert.equal((await send(`${studio.url}api/captions/legendas/cap-0`, { text: 'outra é a legenda', revision: info.json.revision, compositionRevision: info.json.compositionRevision })).status, 200);
      await page.click('#captionsReload');
      await page.waitForFunction(() => (document.querySelector('#captionsList .caption-word') as HTMLInputElement)?.dataset.conflict === 'true');
      assert.match(await page.$eval(row + ' .diagnostics', el => el.textContent ?? ''), /origem mudou/);
      await page.click(row + ' .caption-discard');
      await page.waitForFunction(() => !(document.querySelector('#exportButton') as HTMLButtonElement).disabled);
    } finally { await browser.close(); }
  });
});
