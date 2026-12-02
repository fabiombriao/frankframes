// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { injectClock } from "../src/clock.ts";
import { injectionScript } from "../src/inject.ts";
import puppeteer from "puppeteer-core";
import { resolveChrome } from "../src/launch.ts";

test("o relógio entra antes de qualquer script da composição", () => {
  const html = `<html><head><script src="autor.js"></script></head><body><script>autor()</script></body></html>`;
  const output = injectClock(html);
  const clockAt = output.indexOf("__ff");
  assert.ok(clockAt > 0);
  assert.ok(clockAt < output.indexOf("autor.js"), "clock precisa rodar antes do script do autor");
  assert.equal(output.split("window.__ff =").length, 2, "clock injetado uma vez só");
});

test("injeta sem <head> e sem <html>", () => {
  assert.ok(injectClock("<div>x</div>").startsWith("<script>"));
  const noHead = injectClock('<html><body><script src="a.js"></script></body></html>');
  assert.ok(noHead.indexOf("__ff") < noHead.indexOf("a.js"));
});

const META = { fps: { num: 30, den: 1 }, frames: 3 };

test("relógio troca clipes adjacentes na borda fracionária sem sobreposição", {timeout:30000}, async t => {
  const chrome=await resolveChrome().catch(()=>null); if(!chrome) return t.skip("Chrome indisponível");
  const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox"]});
  try {
    const page=await browser.newPage();
    await page.setContent(injectClock('<html><head></head><body><div id="a" data-ff-start="0" data-ff-end="1034.366666667"></div><div id="b" data-ff-start="1034.366666667" data-ff-end="2000"></div></body></html>'));
    const states=await page.evaluate(async()=>{
      const clock=(window as any).__ff; await clock.ready; const result=[];
      for(const time of [1034.356666667,31*1001/30,1034.376666667]){
        await clock.seek(time);
        result.push(["a","b"].map(id=>getComputedStyle(document.getElementById(id)!).visibility));
      }
      return result;
    });
    assert.deepEqual(states,[["visible","hidden"],["hidden","visible"],["hidden","visible"]]);
  } finally {await browser.close();}
});

test("a barra do preview abre /__ff_reload por padrão e não abre com reload:false", () => {
  assert.ok(injectionScript({ preview: META }).includes("__ff_reload"), "padrão recarrega por SSE");
  assert.ok(!injectionScript({ preview: { ...META, reload: false } }).includes("__ff_reload"), "o Studio recarrega pelo próprio canal");
});

test("a UI do preview é registrada como listener, sem chamar o retorno de addEventListener", () => {
  for (const reload of [undefined, false]) {
    const block = injectionScript({ preview: { ...META, reload } });
    // Último <script> é o da barra; o do relógio termina em `})();` legitimamente.
    const ui = block.slice(block.lastIndexOf("<script>"));
    assert.ok(ui.includes("DOMContentLoaded"), "o último script é o da barra");
    assert.ok(!/\}\)\(\);<\/script>$/.test(ui), "`})();` chama undefined e lança TypeError ao carregar");
    assert.ok(/\}\);<\/script>$/.test(ui));
  }
});

test("relógio retorna a animação CSS finita sem fill após avançar além do fim", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null); if (!chrome) return t.skip("Chrome indisponível");
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.setContent(injectClock('<html><head><style>@keyframes order{from{z-index:1}to{z-index:99}}#moving{position:absolute;z-index:0;animation:order 1s linear 1}</style></head><body><div id="moving"></div></body></html>'));
    const result = await page.evaluate(async () => {
      const ff = (window as any).__ff; await ff.ready;
      const values = [];
      for (const time of [500,1500,500]) { await ff.seek(time); values.push(getComputedStyle(document.querySelector('#moving')!).zIndex); }
      const element = document.querySelector<HTMLElement>('#moving')!;
      element.style.animation = 'none';
      await ff.seek(500); values.push(getComputedStyle(element).zIndex);
      element.style.animation = 'order 1s linear 1';
      await ff.seek(500); values.push(getComputedStyle(element).zIndex);
      return values;
    });
    assert.deepEqual(result, ['50', '0', '50', '0', '50']);
  } finally { await browser.close(); }
});
