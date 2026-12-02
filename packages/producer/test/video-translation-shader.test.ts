// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { experimentalVideoTranslationShader, experimentalVideoTranslationSequenceShader } from "../src/video-translation-shader.ts";

test("translação Vulkan recorta e deixa transparente fora da imagem", async (t) => {
  const pair = await resolveFfmpeg();
  if (pair.source !== "vendor") { t.skip("FFmpeg vendor indisponível"); return; }
  const ffmpeg = pair.ffmpeg;
  try { execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=red:s=16x16", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" }); }
  catch { t.skip("FFmpeg ou Vulkan NVIDIA indisponível"); return; }
  const dir = mkdtempSync(join(tmpdir(), "ff-translation-"));
  try {
    for (const [x, y] of [[0, 0], [4, 3], [-5, -2], [16, 0], [0, -16]]) {
      writeFileSync(join(dir, "translation.hook"), experimentalVideoTranslationShader(x!, y!));
      const pixels = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-f", "lavfi", "-i", "color=red:s=16x16,format=rgba", "-vf", "hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:custom_shader_path=translation.hook,hwdownload,format=rgba", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { cwd: dir });
      assert.equal(pixels.length, 1024);
      for (let row = 0; row < 16; row++) for (let col = 0; col < 16; col++) {
        const inside = col - x! >= 0 && col - x! < 16 && row - y! >= 0 && row - y! < 16;
        const offset = (row * 16 + col) * 4;
        assert.ok(Math.abs(pixels[offset + 3]! - (inside ? 255 : 0)) <= 2, `alfa em ${col},${row}, deslocamento ${x},${y}: ${pixels[offset + 3]}`);
        if (inside) assert.ok(pixels[offset]! > 240 && pixels[offset + 1]! < 15 && pixels[offset + 2]! < 15);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => experimentalVideoTranslationShader(NaN, 0), /E_VIDEO_TRANSLATION/);
});

test("duas fontes transladadas Vulkan respeitam recorte e ordem", async (t) => {
  const pair = await resolveFfmpeg();
  if (pair.source !== "vendor") { t.skip("FFmpeg vendor indisponível"); return; }
  const ffmpeg = pair.ffmpeg;
  try { execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=red:s=16x16", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" }); }
  catch { t.skip("FFmpeg ou Vulkan NVIDIA indisponível"); return; }
  const dir = mkdtempSync(join(tmpdir(), "ff-translation-blend-"));
  try {
    for (const [ax, ay, bx, by] of [[4, 0, -4, 0], [-6, 3, 5, -4], [20, 0, 20, 0], [0, 0, 0, 0]]) {
      writeFileSync(join(dir, "a.hook"), experimentalVideoTranslationShader(ax!, ay!));
      writeFileSync(join(dir, "b.hook"), experimentalVideoTranslationShader(bx!, by!));
      const graph = "[0:v]hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:custom_shader_path=a.hook[a];[1:v]hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:custom_shader_path=b.hook[b];[a][b]libplacebo=inputs=2:format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none,hwdownload,format=rgba";
      const pixels = execFileSync(ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-f", "lavfi", "-i", "color=red:s=16x16,format=rgba", "-f", "lavfi", "-i", "color=blue:s=16x16,format=rgba", "-filter_complex", graph, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { cwd: dir });
      for (let row = 0; row < 16; row++) for (let col = 0; col < 16; col++) {
        const contains = (x: number, y: number) => col - x >= 0 && col - x < 16 && row - y >= 0 && row - y < 16;
        const expected = contains(bx!, by!) ? [0, 0, 255, 255] : contains(ax!, ay!) ? [255, 0, 0, 255] : [0, 0, 0, 0];
        const offset = (row * 16 + col) * 4;
        for (let channel = expected[3] ? 0 : 3; channel < 4; channel++) assert.ok(Math.abs(pixels[offset + channel]! - expected[channel]!) <= 5, `posição ${col},${row}: ${[...pixels.subarray(offset, offset + 4)]}, esperado ${expected}`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test("quadros fracionários e opacidade seguem referência independente", async (t) => {
  const pair = await resolveFfmpeg();
  if (pair.source !== "vendor") { t.skip("FFmpeg vendor indisponível"); return; }
  try { execFileSync(pair.ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=red:s=16x16", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" }); }
  catch { t.skip("Vulkan NVIDIA indisponível"); return; }
  const dir = mkdtempSync(join(tmpdir(), "ff-translation-fraction-"));
  try {
    // Padrão linear permite calcular interpolação bilinear sem compartilhar código com o shader.
    const input = Buffer.alloc(16 * 16 * 4);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const i = (y * 16 + x) * 4; input[i] = x * 12; input[i + 1] = y * 12; input[i + 2] = 80; input[i + 3] = 255;
    }
    writeFileSync(join(dir, "input.rgba"), input);
    for (const [x, y, opacity] of [[0, 0, 1], [0.5, -0.25, 0.5], [-1.25, 0.5, 0.25]] as const) {
      writeFileSync(join(dir, "translation.hook"), experimentalVideoTranslationShader(x, y, opacity));
      const pixels = execFileSync(pair.ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16", "-i", "input.rgba", "-vf", "hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none:custom_shader_path=translation.hook,hwdownload,format=rgba", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { cwd: dir });
      // Margem de 4 níveis cobre quantização e interpolação da GPU; bordas são verificadas separadamente nos testes de recorte.
      for (let row = 3; row < 13; row++) for (let col = 3; col < 13; col++) {
        const expected = [(col - x) * 12, (row - y) * 12, 80, 255 * opacity];
        for (let c = 0; c < 4; c++) assert.ok(Math.abs(pixels[(row * 16 + col) * 4 + c]! - expected[c]!) <= 4, `quadro ${x},${y},${opacity} pixel ${col},${row} canal ${c}`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  for (const opacity of [-1, 2, NaN, Infinity]) assert.throws(() => experimentalVideoTranslationShader(0, 0, opacity), /E_VIDEO_TRANSLATION/);
});


test("sequência Vulkan combina duas fontes em quadros consecutivos e intervalo parcial", async (t) => {
  const pair = await resolveFfmpeg();
  if (pair.source !== "vendor") { t.skip("FFmpeg vendor indisponível"); return; }
  try { execFileSync(pair.ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-f", "lavfi", "-i", "color=red:s=16x16", "-frames:v", "1", "-f", "null", "-"], { stdio: "pipe" }); }
  catch { t.skip("Vulkan NVIDIA indisponível"); return; }
  const dir = mkdtempSync(join(tmpdir(), "ff-sequence-"));
  const a = [{x: 2, y: -1, opacity: 1}, {x: .5, y: -.25, opacity: 1}, {x: -1.25, y: .5, opacity: 1}];
  const b = [{x: -1, y: 2, opacity: .25}, {x: -.5, y: .25, opacity: .5}, {x: 1.25, y: -.5, opacity: .75}];
  try {
    const sources: Buffer[] = [];
    for (const [name, invert] of [["a", false], ["b", true]] as const) {
      const input = Buffer.alloc(16 * 16 * 4);
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const i = (y * 16 + x) * 4;
        input[i] = invert ? 240 - x * 12 : x * 12;
        input[i + 1] = invert ? y * 12 : 240 - y * 12;
        input[i + 2] = (x * 7 + y * 5) % 256;
        input[i + 3] = 255;
      }
      sources.push(input);
      writeFileSync(join(dir, `${name}.rgba`), Buffer.concat([input, input, input]));
    }
    const render = (start: number, disabled: boolean, staticFrame = false) => {
      for (const [name, values] of [["a", a], ["b", b]] as const)
        writeFileSync(join(dir, `${name}.hook`), staticFrame ? experimentalVideoTranslationShader(values[start]!.x, values[start]!.y, values[start]!.opacity) : experimentalVideoTranslationSequenceShader(disabled ? values.map(v => ({...v, x: 0, y: 0})) : values, start));
      const graph = "[0:v]hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none:custom_shader_path=a.hook[a];[1:v]hwupload,libplacebo=format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none:custom_shader_path=b.hook[b];[a][b]libplacebo=inputs=2:format=rgba:colorspace=gbr:range=pc:disable_linear=1:dithering=none,hwdownload,format=rgba";
      const input = (name: string) => ["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16", "-framerate", "1", "-i", `${name}.rgba`];
      return execFileSync(pair.ffmpeg, ["-v", "error", "-init_hw_device", "vulkan=vk:NVIDIA", "-filter_hw_device", "vk", ...input("a"), ...input("b"), "-filter_complex", graph, "-frames:v", String(staticFrame ? 1 : 3-start), "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { cwd: dir });
    };
    const full = render(0, false);
    const partial = render(1, false);
    const negative = render(0, true);
    const reference = Buffer.concat([0, 1, 2].map(n => render(n, false, true)));
    assert.equal(full.length, 3 * 1024);
    // Coordenadas referem-se ao centro do pixel. Fora do retângulo geométrico é
    // transparente; dentro dele a amostragem bilinear prende nas bordas.
    const sample = (input: Buffer, col: number, row: number, v: {x: number; y: number; opacity: number}) => {
      const sx = col - v.x, sy = row - v.y;
      if (sx < -.5 || sx >= 15.5 || sy < -.5 || sy >= 15.5) return [0, 0, 0, 0];
      const px = Math.max(0, Math.min(15, sx)), py = Math.max(0, Math.min(15, sy));
      const x0 = Math.floor(px), y0 = Math.floor(py), x1 = Math.min(15, x0 + 1), y1 = Math.min(15, y0 + 1);
      const fx = px - x0, fy = py - y0;
      return [0, 1, 2, 3].map(c => {
        const at = (x: number, y: number) => input[(y * 16 + x) * 4 + c]!;
        const value = (at(x0,y0)*(1-fx)+at(x1,y0)*fx)*(1-fy)+(at(x0,y1)*(1-fx)+at(x1,y1)*fx)*fy;
        return c === 3 ? value * v.opacity : value;
      });
    };
    for (let n = 0; n < 3; n++) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const bottom = sample(sources[0]!, x, y, a[n]!); const top = sample(sources[1]!, x, y, b[n]!);
      const ba = bottom[3]! / 255, ta = top[3]! / 255, alpha = ta + ba * (1-ta);
      const expected = [0,1,2].map(c => alpha ? (top[c]! * ta + bottom[c]! * ba * (1-ta)) : 0).concat(alpha * 255);
      const offset = n * 1024 + (y * 16 + x) * 4;
      for (let c = 0; c < 4; c++) assert.ok(Math.abs(full[offset+c]! - Math.round(expected[c]!)) <= 5, `quadro ${n} pixel ${x},${y} canal ${c}: ${full[offset+c]} esperado ${expected[c]}`);
    }
    assert.deepEqual(full, reference, "sequência deve coincidir com execução estática");
    assert.deepEqual(partial, full.subarray(1024), "intervalo parcial deve reproduzir todos os pixels e bordas");
    for (let n = 0; n < 3; n++)
      assert.throws(() => assert.deepEqual(negative.subarray(n * 1024, (n + 1) * 1024), reference.subarray(n * 1024, (n + 1) * 1024)), `controle negativo no quadro ${n}`);

  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("sequência rejeita quadros e índices inválidos", () => {
  const valid = [{x: 0, y: 0, opacity: 1}];
  assert.match(experimentalVideoTranslationSequenceShader(valid), /vec4 values\[2\]/, "o libplacebo exige vetor com mais de uma entrada");
  for (const frames of [[], [{x: NaN, y: 0, opacity: 1}], [{x: 0, y: 0, opacity: -1}], [{x: 0, y: 0, opacity: 2}]])
    assert.throws(() => experimentalVideoTranslationSequenceShader(frames), /E_VIDEO_TRANSLATION/);
  for (const start of [-1, 1, .5, NaN]) assert.throws(() => experimentalVideoTranslationSequenceShader(valid, start), /E_VIDEO_TRANSLATION/);
});

test("deslocamentos fora do limite seguro são rejeitados", () => {
  for (const x of [1e100, -1e100, 1000001]) {
    assert.throws(() => experimentalVideoTranslationShader(x, 0), /E_VIDEO_TRANSLATION/);
    assert.throws(() => experimentalVideoTranslationSequenceShader([{ x, y: 0, opacity: 1 }]), /E_VIDEO_TRANSLATION/);
  }
});
