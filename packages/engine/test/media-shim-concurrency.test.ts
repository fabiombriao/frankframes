import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { MEDIA_SHIM_SOURCE } from "../src/media-shim.ts";

function fixture(count = 1, seekError?: Error) {
  const pending: { url: string; resolve: () => void; reject: (error: Error) => void }[] = [];
  const style = { cssText: "", setProperty() {}, getPropertyValue() { return ""; }, getPropertyPriority() { return ""; }, removeProperty() {} };
  const video = { style, parentElement: null, parentNode: { insertBefore() {} }, nextSibling: null,
    getAttribute(name: string) { return name === "data-clip-id" ? "v" : null; }, hasAttribute() { return false; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1, height: 1 }; } };
  const img = { src: "", style: { ...style }, setAttribute() {}, hasAttribute() { return false; },
    decode() { const url = this.src; return new Promise<void>((resolve, reject) => pending.push({ url, resolve, reject })); } };
  let time = 0;
  const clock = { get time() { return time; }, seek(ms: number) { if (seekError) throw seekError; time = ms; return ms; }, stage() {}, syncAnimations() {}, syncVisibility() {}, liveHooks: [] as ((ms: number) => void)[], transportHooks: [] as ((event: { type: string; ms: number }) => void)[], liveErrors: [] as string[] };
  const videos = Array.from({ length: count }, (_, i) => ({ ...video, getAttribute(name: string) { return name === "data-clip-id" ? "v" + i : null; } }));
  const window = { __ff: clock, __ffMedia: { fps: { num: 1, den: 1 }, clips: videos.map((_, i) => ({ clipId: "v" + i, dir: "v" + i, start: 0, playbackRate: 1, frameCount: 5 })) } };
  runInNewContext(MEDIA_SHIM_SOURCE, { window, document: { querySelectorAll: () => videos, createElement: () => count === 1 ? img : { ...img, style: { ...style } } },
    getComputedStyle: () => ({ getPropertyValue: () => "", display: "block", position: "static", zIndex: "auto", visibility: "visible", opacity: "1" }) });
  return { clock, img, pending };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("captura sequencial espera cada quadro solicitado", async () => {
  const { clock, pending } = fixture();
  for (const ms of [1000, 2000, 1000]) {
    const seek = clock.seek(ms) as unknown as Promise<number>;
    await tick();
    const decode = pending.at(-1)!;
    assert.match(decode.url, new RegExp(String(ms / 1000).padStart(6, "0") + "\\.jpg$"));
    decode.resolve();
    assert.equal(await seek, ms);
  }
  assert.equal(pending.length, 3);
});

test("seeks concorrentes aguardam cada quadro e terminam em ordem", async () => {
  const { clock, img, pending } = fixture();
  const a = clock.seek(1000) as unknown as Promise<number>;
  await tick();
  const b = clock.seek(2000) as unknown as Promise<number>;
  await tick();
  assert.equal(pending.length, 1);
  assert.match(img.src, /000001.jpg$/);
  pending[0]!.resolve();
  await assert.rejects(a, /E_SEEK_SUPERSEDED/);
  await tick();
  assert.match(img.src, /000002.jpg$/);
  pending[1]!.resolve();
  assert.equal(await b, 2000);
});

test("ticks lentos coalescem e pausa preserva o quadro pendente", async () => {
  const { clock, pending } = fixture();
  clock.liveHooks[0]!(1000);
  await tick();
  clock.liveHooks[0]!(2000);
  clock.liveHooks[0]!(3000);
  pending[0]!.resolve();
  await tick();
  assert.equal(pending.length, 2);
  assert.match(pending[1]!.url, /000003.jpg$/);
  clock.liveHooks[0]!(4000);
  clock.transportHooks[0]!({ type: "stop", ms: 4000 });
  pending[1]!.resolve();
  await tick();
  assert.equal(pending.length, 3);
  assert.match(pending[2]!.url, /000004.jpg$/);
  pending[2]!.resolve();
});

test("seek atualiza relógio imediatamente e invalida ticks anteriores", async () => {
  const { clock, pending } = fixture();
  clock.liveHooks[0]!(1000);
  await tick();
  clock.liveHooks[0]!(2000);
  const seek = clock.seek(3000) as unknown as Promise<number>;
  assert.equal(clock.time, 3000);
  pending[0]!.resolve();
  await tick();
  assert.equal(pending.length, 2);
  assert.match(pending[1]!.url, /000003.jpg$/);
  pending[1]!.resolve();
  assert.equal(await seek, 3000);
});

test("erro de decode ao vivo chega a liveErrors", async () => {
  const { clock, pending } = fixture();
  clock.liveHooks[0]!(1000);
  await tick();
  pending[0]!.reject(new Error("imagem inválida"));
  await tick();
  assert.match(clock.liveErrors[0]!, /000001.jpg/);
});

test("falha de decode informa a URL pedida e permite tentar novamente", async () => {
  const { clock, pending } = fixture();
  const first = clock.seek(1000) as unknown as Promise<number>;
  await tick();
  pending[0]!.reject(new Error("imagem inválida"));
  await assert.rejects(first, /000001\.jpg/);
  const retry = clock.seek(1000) as unknown as Promise<number>;
  await tick();
  assert.equal(pending.length, 2);
  pending[1]!.resolve();
  assert.equal(await retry, 1000);
});


test("falha parcial espera todos os decodes antes do próximo seek", async () => {
  const { clock, pending } = fixture(2);
  const first = clock.seek(1000) as unknown as Promise<number>;
  await tick();
  pending[0]!.reject(new Error("falha"));
  const next = clock.seek(2000) as unknown as Promise<number>;
  await tick();
  assert.equal(pending.length, 2);
  pending[1]!.resolve();
  await assert.rejects(first, /frame de mídia não carregou/);
  await tick();
  assert.equal(pending.length, 4);
  pending[2]!.resolve(); pending[3]!.resolve();
  assert.equal(await next, 2000);
});

test("último tick seguido imediatamente de stop preserva o último frame", async () => {
  const { clock, pending } = fixture();
  clock.liveHooks[0]!(4000);
  clock.transportHooks[0]!({ type: "stop", ms: 4000 });
  await tick();
  assert.match(pending[0]!.url, /000004.jpg$/);
  pending[0]!.resolve();
});


test("erro síncrono do seek base rejeita e é registrado uma vez", async () => {
  const error = new Error("falha no relógio");
  const { clock, pending } = fixture(1, error);
  const result = clock.seek(1000) as unknown as Promise<number>;
  await assert.rejects(result, (actual) => actual === error);
  assert.deepEqual(clock.liveErrors, ["falha no relógio"]);
  assert.equal(pending.length, 0);
});
