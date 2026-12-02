// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { annotateStudioLayers, separateStudioBackground, editStudioLayer } from "../src/edit.ts";
import { StudioHistory } from "../../cli/src/studio-history.ts";

const original = `<!doctype html><div data-composition-id="main" data-root="true"><div class="title" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:#de4255;color:#fff;font-size:24px;animation:fade 2s">Olá <strong>mundo</strong></div></div>`;

test("edição combinada de nome, estilo e trava preserva elementos vizinhos", () => {
  const source = '<div data-composition-id="main" data-root="true"><div>Texto</div><p>Vizinho</p></div>';
  const changed = editStudioLayer(source, 0, { name: "Título", style: "color: red", positionLocked: true });
  const layers = annotateStudioLayers(changed).layers;
  assert.equal(layers[0]!.name, "Título");
  assert.equal(layers[0]!.style, "color: red");
  assert.equal(layers[0]!.positionLocked, true);
  assert.match(changed, /<p>Vizinho<\/p>/);
});

test("separa pintura, permite mover e dimensionar sem mover texto e desfaz a transformação", async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch { return t.skip("Chrome não encontrado"); }
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 300, height: 180, deviceScaleFactor: 1 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const snapshot = async (html: string) => {
      await page.setContent(html);
      const boxes = await page.evaluate(() => {
        const el = document.querySelector(".title")!;
        const range = document.createRange(); range.selectNodeContents(el.lastChild!);
        const rect = (r: DOMRect) => [r.x, r.y, r.width, r.height];
        return { container: rect(el.getBoundingClientRect()), text: rect(range.getBoundingClientRect()), animation: getComputedStyle(el).animationName };
      });
      return { boxes, pixels: Buffer.from(await page.screenshot()) };
    };
    const before = await snapshot(original);
    const separated = separateStudioBackground(original, 0);
    const after = await snapshot(separated);
    assert.deepEqual(after, before);
    const changed = editStudioLayer(separated, 1, { style: "position:absolute;left:15px;top:10px;width:80px;height:40px;z-index:-1;background-color:#de4255" });
    const moved = await snapshot(changed);
    const backgroundBox = await page.$eval("[data-ff-background]", (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    assert.deepEqual(backgroundBox, [35, 40, 80, 40]);
    assert.deepEqual(moved.boxes, before.boxes);
    assert.notDeepEqual(moved.pixels, before.pixels);
    const history = new StudioHistory(); history.record("transformar fundo", "index.html", separated, changed);
    assert.deepEqual(await snapshot(history.undo(changed)!), before);
    assert.equal(original.includes("data-ff-background"), false);
  } finally { await browser.close(); }
});

test("recusa CSS ou conteúdo fora do subconjunto", () => {
  for (const source of [original.replace("background-color:#de4255", "background:linear-gradient(red,blue)"), original.replace("<strong>", "<strong class='x'>"), original.replace("<!doctype html>", "<!doctype html><style>.title{padding:2px}</style>"), original.replace("font-size:24px", "padding:5px")]) {
    assert.throws(() => separateStudioBackground(source, 0), { code: "E_BACKGROUND_UNSUPPORTED" });
  }
});


test("card de classe com filhos e irmão preserva pixels e permite mover fundo", async (t) => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const source = `<!doctype html><style>.card{position:absolute;z-index:0;left:20.5px;top:20.5px;width:150px;height:70px;padding:5px;background-color:#de4255;border:2px solid #112233;border-radius:12px;box-shadow:3px 4px 5px #000000;color:#ffffff;opacity:0.8}.label{font-size:20px}.sibling{position:absolute;left:210px;top:30px;background-color:#00ff00}</style><main data-composition-id="c"><div class="card"><span class="label">Gestão</span><b> do Vídeo</b></div><div class="sibling">irmão</div></main>`;
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: { width: 320, height: 180 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const snapshot = async (html: string) => { await page.setContent(html); return { pixels: Buffer.from(await page.screenshot()), boxes: await page.$$eval('.card,.label,.sibling', els => els.map(el => { const r = el.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; })) }; };
    const before = await snapshot(source);
    const separated = separateStudioBackground(source, 0);
    assert.deepEqual(await snapshot(separated), before);
    const paint = await page.$eval('[data-ff-background]', el => ({ border: getComputedStyle(el).borderTopStyle, shadow: getComputedStyle(el).boxShadow, parentBorder: getComputedStyle(el.parentElement!).borderTopColor, parentShadow: getComputedStyle(el.parentElement!).boxShadow }));
    assert.equal(paint.border, 'solid');
    assert.notEqual(paint.shadow, 'none');
    assert.equal(paint.parentBorder, 'rgba(0, 0, 0, 0)');
    assert.equal(paint.parentShadow, 'none');
    const moved = editStudioLayer(separated, 1, { style: 'position:absolute;left:15px;top:10px;width:100px;height:50px;box-sizing:border-box;z-index:-1;background-color:#de4255;border:2px solid #112233;box-shadow:3px 4px 5px #000000' });
    const afterMove = await snapshot(moved);
    assert.deepEqual(afterMove.boxes, before.boxes);
    assert.notDeepEqual(afterMove.pixels, before.pixels);
    assert.deepEqual(await page.$eval('[data-ff-background]', el => [getComputedStyle(el).borderTopStyle, getComputedStyle(el).boxShadow === 'none']), ['solid', false]);
    const history = new StudioHistory(); history.record('mover', 'index.html', separated, moved);
    assert.deepEqual(await snapshot(history.undo(moved)!), before);
    assert.throws(() => separateStudioBackground(source.replace('.label{', '.card span{'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
    for (const css of ["border-radius:12%", "border-radius:12.5px", "border-radius:12px 4px", "border-radius:12px;transform:translateX(0px)", "border-radius:12px;animation:slide 2s"]) assert.throws(() => separateStudioBackground(source.replace("border-radius:12px", css), 0), { code: "E_BACKGROUND_UNSUPPORTED" });
    assert.throws(() => separateStudioBackground(source.replace('2px solid', '1.5px solid'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
    assert.throws(() => separateStudioBackground(source.replace('3px 4px 5px #000000', 'inset 3px 4px 5px #000000'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
  } finally { await browser.close(); }
});

test("cartão com duas classes, borda translúcida e sombra preserva pixels e textos", async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const source = `<!doctype html><style>
  body{margin:0;background:linear-gradient(120deg,#8496aa,#dfc49f)}
  .panel{position:absolute;left:30px;top:30px;width:260px;box-sizing:border-box;padding:28px 36px 32px;border:1px solid rgba(242,198,110,.30);border-radius:14px;background:rgba(15,27,45,.92);box-shadow:inset 5px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42);color:white}
  .cost{box-shadow:inset 8px 0 0 #F2C66E,0 16px 42px rgba(15,27,45,.42)}
  .panel small::before{content:"—"}.panel p{margin:12px 0 0}.unused{animation:appear 1s}@keyframes appear{from{opacity:0}to{opacity:1}}
  </style><main data-composition-id="c"><div class="panel cost" data-clip-id="folha"><small>Folha de pagamento</small><p><em>+</em> custo fixo</p></div></main>`;
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 360, height: 220 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const snapshot = async (html: string) => {
      await page.setContent(html);
      return { pixels: Buffer.from(await page.screenshot()), boxes: await page.$$eval('.panel small,.panel em,.panel p', elements => elements.map(el => { const r = el.getBoundingClientRect(); return [r.x,r.y,r.width,r.height]; })) };
    };
    const before = await snapshot(source);
    const separated = separateStudioBackground(source, 0);
    assert.deepEqual(await snapshot(separated), before);
    const layers = annotateStudioLayers(separated).layers;
    const bg = layers.find(layer => layer.label === 'Fundo' || layer.style.includes('data-ff-background'));
    assert.ok(bg, JSON.stringify(layers));
    const moved = editStudioLayer(separated, bg.ordinal, { style: bg.style + ';transform:translateX(10px)!important' });
    const after = await snapshot(moved);
    assert.deepEqual(after.boxes, before.boxes);
    assert.notDeepEqual(after.pixels, before.pixels);
  } finally { await browser.close(); }
});

test("cartão com múltiplas classes recusa cascata que pode mudar após inserir fundo", () => {
  const base = '<style>.panel{position:absolute;background:#123456}.cost{color:white}REPLACE</style><main data-composition-id="c"><div class="panel cost"><small>Folha</small><p>custo</p></div></main>';
  for (const rule of [
    '.panel small:first-child{color:red}',
    '.panel small{mix-blend-mode:multiply}',
    '.panel p{filter:blur(2px)}',
    '.outer .panel{background:red}',
    'div::before{content:"novo"}',
    '.panel{background:var(--cor)}',
    '.panel{animation:fade 1s}',
    '@media (max-width:500px){.panel{background:red}}',
  ]) assert.throws(() => separateStudioBackground(base.replace('REPLACE', rule), 0), { code: 'E_BACKGROUND_UNSUPPORTED' }, rule);
});

test("painel sintético com vidro sobre imagem é recusado sem alterar a entrada", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./fixtures/panel-video-3.html", import.meta.url), "utf8");
  assert.throws(() => separateStudioBackground(source, 0), { code: "E_BACKGROUND_UNSUPPORTED" });
  assert.ok(!source.includes("data-ff-background"));
});

test("separa vidro e preserva texto e pintura dentro de um nível RGB", async t => {
    const source='<!doctype html><style>.scene{position:relative;width:320px;height:200px;background:repeating-linear-gradient(45deg,#ffe000 0px,#ffe000 10px,#003fff 10px,#003fff 20px)}.panel.card{position:absolute;left:30px;top:30px;width:220px;height:110px;background:rgba(15,27,45,.6);backdrop-filter:blur(8px);border-radius:12px}.label{color:white;font-size:24px}</style><main data-composition-id="main" class="scene"><div class="panel card"><span class="label">Folha de pagamento</span></div></main>';
    const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip("Chrome indisponível");
    const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox"],defaultViewport:{width:320,height:200}});
    try {
      const page=await browser.newPage(); page.setDefaultTimeout(60_000);
      const snapshot=async (html:string)=>{await page.setContent(html);return {png:Buffer.from(await page.screenshot()).toString('base64'),box:await page.$eval('.label',el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})}};
      const before=await snapshot(source),separated=separateStudioBackground(source,0),after=await snapshot(separated);
      for (const css of ['opacity:.5;backdrop-filter:blur(8px)','transform:scale(1.2);backdrop-filter:blur(8px)','backdrop-filter:brightness(2)']) assert.throws(()=>separateStudioBackground(source.replace('backdrop-filter:blur(8px)',css),0),{code:'E_BACKGROUND_UNSUPPORTED'});
      assert.deepEqual(after.box,before.box);
      const diff=await page.evaluate(async images=>{const pixels=[];for(const b of images){const blob=await(await fetch('data:image/png;base64,'+b)).blob(),bitmap=await createImageBitmap(blob),canvas=document.createElement('canvas');canvas.width=320;canvas.height=200;const ctx=canvas.getContext('2d')!;ctx.drawImage(bitmap,0,0);pixels.push(ctx.getImageData(0,0,320,200).data);}let max=0,sum=0;for(let i=0;i<pixels[0]!.length;i+=4)for(let c=0;c<3;c++){const d=Math.abs(pixels[0]![i+c]!-pixels[1]![i+c]!);max=Math.max(max,d);sum+=d;}return {max,mean:sum/(320*200*3)};},[before.png,after.png]);
      assert.ok(diff.max<=1,JSON.stringify(diff));
      const layers=annotateStudioLayers(separated).layers,background=layers.find(layer=>layer.label==='Fundo');assert.ok(background);
      const moved=editStudioLayer(separated,background.ordinal,{style:background.style.replace('left:-0px','left:20px')});
      const changed=await snapshot(moved);assert.deepEqual(changed.box,before.box);assert.notEqual(changed.png,before.png);
    } finally {await browser.close();}
});

test("separa vidro com translação estática preservando pixels e texto", async t => {
  const source = '<!doctype html><style>.scene{position:relative;width:320px;height:200px;background:repeating-linear-gradient(45deg,#ffe000 0px,#ffe000 10px,#003fff 10px,#003fff 20px)}.panel.card{position:absolute;left:30px;top:30px;width:220px;height:110px;background:rgba(15,27,45,.6);backdrop-filter:blur(8px);border-radius:12px;transform:translateX(5px)}.label{color:white;font-size:24px}</style><main data-composition-id="main" class="scene"><div class="panel card"><span class="label">Folha de pagamento</span></div></main>';
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 320, height: 200 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const capture = async (html: string) => { await page.setContent(html); return { png: Buffer.from(await page.screenshot()).toString('base64'), box: await page.$eval('.label', el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }) }; };
    for (const translation of ['translateX(5px)', 'translateX(-5px)', 'translateY(5px)', 'translateY(-5px)', 'translate(5px,-5px)', 'translate(-5px,5px)']) {
      const input = source.replace('translateX(5px)', translation);
      const before = await capture(input), separated = separateStudioBackground(input, 0), after = await capture(separated);
      assert.deepEqual(after.box, before.box);
      const diff = await page.evaluate(async images => { const pixels = []; for (const image of images) { const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + image)).blob()); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200; const ctx = canvas.getContext('2d')!; ctx.drawImage(bitmap, 0, 0); pixels.push(ctx.getImageData(0, 0, 320, 200).data); } let max = 0, sum = 0; for (let i = 0; i < pixels[0]!.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(pixels[0]![i+c]! - pixels[1]![i+c]!); max = Math.max(max, d); sum += d; } return { max, mean: sum / (320 * 200 * 3) }; }, [before.png, after.png]);
      t.diagnostic(JSON.stringify({ translation, ...diff })); assert.ok(diff.max <= 1, JSON.stringify(diff));
      const background = annotateStudioLayers(separated).layers.find(layer => layer.label === 'Fundo'); assert.ok(background);
      const moved = editStudioLayer(separated, background.ordinal, { style: background.style.replace('left:-0px', 'left:20px') });
      const changed = await capture(moved); assert.deepEqual(changed.box, before.box); assert.notEqual(changed.png, before.png);
    }
  } finally { await browser.close(); }
});

test("separa vidro com opacidade total explícita preservando pixels e texto", async t => {
  const source = '<!doctype html><style>.scene{position:relative;width:320px;height:200px;background:repeating-linear-gradient(45deg,#ffe000 0px,#ffe000 10px,#003fff 10px,#003fff 20px)}.panel.card{position:absolute;left:30px;top:30px;width:220px;height:110px;background:rgba(15,27,45,.6);backdrop-filter:blur(8px);border-radius:12px;opacity:OPACITY}.label{color:white;font-size:24px}</style><main data-composition-id="main" class="scene"><div class="panel card"><span class="label">Folha de pagamento</span></div></main>';
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 320, height: 200 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const capture = async (html: string) => { await page.setContent(html); return { png: Buffer.from(await page.screenshot()).toString('base64'), box: await page.$eval('.label', el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }) }; };
    for (const opacity of ["1", "1.0", "1.00", "100%", "100.0%"]) {
      const input = source.replace('OPACITY', opacity);
      const before = await capture(input), separated = separateStudioBackground(input, 0), after = await capture(separated);
      assert.deepEqual(after.box, before.box);
      const diff = await page.evaluate(async images => { const pixels = []; for (const image of images) { const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + image)).blob()); const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200; const ctx = canvas.getContext('2d')!; ctx.drawImage(bitmap, 0, 0); pixels.push(ctx.getImageData(0, 0, 320, 200).data); } let max = 0, sum = 0; for (let i = 0; i < pixels[0]!.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(pixels[0]![i+c]! - pixels[1]![i+c]!); max = Math.max(max, d); sum += d; } return { max, mean: sum / (320 * 200 * 3) }; }, [before.png, after.png]);
      t.diagnostic(JSON.stringify({ opacity, ...diff })); assert.ok(diff.max <= 1, JSON.stringify(diff));
      const background = annotateStudioLayers(separated).layers.find(layer => layer.label === 'Fundo'); assert.ok(background);
      const moved = editStudioLayer(separated, background.ordinal, { style: background.style.replace('left:-0px', 'left:20px') });
      assert.deepEqual((await capture(moved)).box, before.box);
    }
    for (const opacity of ["0.25", "0.5", "0.8", "var(--opacity)"]) assert.throws(() => separateStudioBackground(source.replace('OPACITY', opacity), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
  } finally { await browser.close(); }
});

test("separa fundo inline de texto com marcação simples e recusa filhos estilizados", () => {
  const source = original;
  const result = separateStudioBackground(source, 0);
  assert.match(result, /data-ff-background/);
  assert.match(result, /Olá <strong>mundo<\/strong>/);
  assert.throws(() => separateStudioBackground(source.replace('<strong>', '<strong style="position:relative;z-index:-2">'), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
});

test("fundos separados recebem nome legível na lista de camadas", () => {
  const inline = '<main data-composition-id="main"><div style="position:absolute;width:150px;height:70px;background-color:#de4255">Texto</div></main>';
  const singleClass = '<style>.card{position:absolute;width:150px;height:70px;z-index:0;background-color:#de4255}</style><main data-composition-id="main"><div class="card">Texto</div></main>';
  for (const source of [inline, singleClass]) {
    const separated = separateStudioBackground(source, 0);
    assert.ok(annotateStudioLayers(separated).layers.some(layer => layer.label === 'Fundo'));
  }
});

test("fundo inline RGBA separado preserva pixels sobre o vídeo e permite mover só a pintura", async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const source = '<!doctype html><main data-composition-id="c" style="background-color:#71a9ca;width:320px;height:180px"><div style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:rgba(15,27,45,0.92);color:#ffffff;font-size:24px">Folha <strong>pagamento</strong></div></main>';
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 320, height: 180 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    const capture = async (html: string) => {
      await page.setContent(html);
      const text = await page.$eval('strong', el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
      return { text, pixels: Buffer.from(await page.screenshot()) };
    };
    const before = await capture(source);
    const separated = separateStudioBackground(source, 0);
    assert.deepEqual(await capture(separated), before);
    const moved = editStudioLayer(separated, 1, { style: 'position:absolute;left:10px;top:0;width:150px;height:70px;z-index:-1;background-color:rgba(15,27,45,0.92)' });
    const after = await capture(moved);
    assert.deepEqual(after.text, before.text);
    assert.notDeepEqual(after.pixels, before.pixels);
  } finally { await browser.close(); }
});

test("validação de RGB e RGBA inline recusa componentes fora do intervalo", () => {
  const base = original.replace('#de4255', 'rgba(0,127,255,.5)');
  for (const color of ['rgb(0,127,255)', 'rgba(0,127,255,0)', 'rgba(0,127,255,1.0)', 'rgba(15,27,45,.92)']) {
    assert.match(separateStudioBackground(base.replace('rgba(0,127,255,.5)', color), 0), /data-ff-background/);
  }
  for (const color of ['rgb(256,0,0)', 'rgba(0,0,0,1.1)', 'rgba(0,0,0,)', 'rgba(0,0,0)', 'rgb(0,0,0,.5)', 'rgba(-1,0,0,.5)']) {
    assert.throws(() => separateStudioBackground(base.replace('rgba(0,127,255,.5)', color), 0), { code: 'E_BACKGROUND_UNSUPPORTED' });
  }
});

test("aceite GPU: fundo RGBA separado preserva vídeo e exportação", { timeout: 180_000 }, async t => {
  const project = process.env.FRANKFRAMES_FOLHA_MEDIA_DIR;
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1" || !project) return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE=1 e FRANKFRAMES_FOLHA_MEDIA_DIR");
  const { copyFile, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tempDir } = await import("../../../scripts/test-support/temp.ts");
  const { renderComposition } = await import("../src/render.ts");
  const { resolveFfmpeg } = await import("../src/ffmpeg.ts");
  const { compareA001Quality } = await import("../../../scripts/bench/a001-quality.ts");
  const dir = await tempDir(t, "ff-rgba-video-gpu-");
  await copyFile(join(project, "assets", "fala.mp4"), join(dir, "fala.mp4"));
  const entry = join(dir, "index.html");
  const source = '<!doctype html><main data-composition-id="c" data-width="320" data-height="180" data-fps="30" data-duration="2"><video data-clip-id="v" src="fala.mp4" data-start="0" data-duration="2" data-offset="10" data-has-audio="false" style="position:absolute;inset:0;width:320px;height:180px;object-fit:cover"></video><div data-clip-id="card" data-start="0" data-duration="2" style="position:absolute;left:20px;top:30px;width:150px;height:70px;background-color:rgba(15,27,45,0.92);color:#ffffff;font-size:24px">Folha <strong>pagamento</strong></div></main>';
  const layer = annotateStudioLayers(source).layers.find(item => item.clipId === "card"); assert.ok(layer);
  const separated = separateStudioBackground(source, layer.ordinal);
  const pair = await resolveFfmpeg();
  const render = async (html: string, name: string) => {
    await writeFile(entry, html);
    const output = join(dir, `${name}.mp4`), messages: string[] = [];
    const result = await renderComposition({ entry, ...pair, outPath: output, gpu: "hardware", vram: true, strictVram: true, codec: "av1", preset: "draft", workers: 1,
      frameRange: { startFrame: 0, endFrame: 6 }, onProgress: (_stage, _percent, message) => { if (message) messages.push(message); } });
    assert.equal(result.videoRoute, "cef-vulkan"); assert.equal(result.frames, 6);
    assert.ok(messages.some(message => /CEF em VRAM:.*0 software/.test(message)), messages.join("\n"));
    return output;
  };
  const before = await render(source, "before");
  const after = await render(separated, "after");
  const audit = await compareA001Quality({ candidate: after, comparison: before, sceneStarts: [0] }, pair);
  assert.equal(audit.frames, 6); assert.deepEqual(audit.scenes.map(scene => scene.minimumFrameDb), ["inf"]);
});

 test("gradiente complexo e keyframes de pintura são recusados", () => {
  const base = `<style>@keyframes slide{from{transform:translateX(0px)}to{transform:translateX(20px)}}.card{position:absolute;z-index:0;background:linear-gradient(90deg,#ff0000,#0000ff);animation:slide 2s}</style><main data-composition-id="c"><div class="card">Texto</div></main>`;
  assert.match(separateStudioBackground(base, 0), /data-ff-background/);
  for (const source of [base.replace("#ff0000", "rgba(255,0,0,0.5)"), base.replace("transform:translateX(20px)", "background:red"), base.replace("#0000ff)", "#0000ff,#ffffff)")]) {
    assert.throws(() => separateStudioBackground(source, 0), { code: "E_BACKGROUND_UNSUPPORTED" });
  }
});
