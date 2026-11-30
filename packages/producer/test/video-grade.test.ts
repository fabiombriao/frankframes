// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { loadComposition, parseVideoGrade } from "@frankframes/contract";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import { rgbVulkan, uploadRgba, vulkanDeviceArgs } from "../src/layered-vram.ts";
import { makeGradeShader, parseCubeLut, readProjectCube } from "../src/video-grade.ts";
import { makeSoftwareGrade, softwareGradeColor } from "../src/video-grade-software.ts";
import { writeCefRenderPlan } from "../src/layered-encode.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);
const swap = `TITLE "Swap R/B"\nLUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n`;
const shaper = `LUT_1D_SIZE 2\nLUT_1D_INPUT_RANGE 0.0 1.0\n0 0 0\n0.5 1 1\n`;
const combined = `LUT_1D_SIZE 2\nLUT_3D_SIZE 2\nLUT_3D_INPUT_RANGE 0.0 1.0\n0 0 0\n0.5 1 1\n${swap.split("\n").slice(2).join("\n")}`;

test("EDT-143 valida o contrato de cor, a ordem da LUT e o desligamento sem ler arquivo", async t => {
  const grade = { contrast: 0.3, exposure: 0.75, hsl: { red: { hue: 120 } }, wheels: { shadows: [0, 0.2, 0] },
    curves: { rgb: [[0, 0], [0.5, 0.65], [1, 1]] }, lut: { src: "assets/swap.cube", strength: 0.5 } };
  const parsedGrade = parseVideoGrade(grade);
  assert.deepEqual(parsedGrade, grade);
  assert.equal(makeGradeShader({ lut: { src: "lost.cube", strength: 0 } }), undefined);
  assert.equal(makeGradeShader({ exposure: 1, strength: 0 }), undefined);
  for (const invalid of [{ exposure: 4 }, { hsl: { sepia: 1 } }, { wheels: { shadows: [1, -1, 1.1] } },
    { curves: { rgb: [[0, 0], [0.5, 0.6], [0.5, 0.2], [1, 1]] } }, { lut: { src: "../outside.cube" } }]) {
    assert.equal(parseVideoGrade(invalid), undefined, JSON.stringify(invalid));
  }
  const comp = (tag: string) => loadComposition(`<main data-composition-id="c" data-duration="1"><${tag} data-start="0" data-duration="1" src="v.mp4" data-video-grade='${JSON.stringify(grade)}'></${tag}></main>`);
  assert.deepEqual(comp("video").clips[0]?.videoGrade, grade);
  assert.ok(comp("audio").diagnostics.some(diagnostic => diagnostic.code === "E_VIDEO_GRADE_INVALID"));
  const lut = parseCubeLut(swap);
  assert.deepEqual([lut.data.readFloatLE(16), lut.data.readFloatLE(20), lut.data.readFloatLE(24)], [0, 0, 1]);
  assert.throws(() => parseCubeLut(swap + "1 1 1"));
  assert.throws(() => parseCubeLut(swap.replace("LUT_3D_SIZE 2", "LUT_1D_SIZE 2")));
  assert.throws(() => parseCubeLut(swap.replace("0 0 1", "NaN 0 1")));
  const dir = await tempDir(t, "ff-cube-");
  await writeFile(join(dir, "swap.cube"), swap);
  assert.deepEqual(await readProjectCube(dir, "swap.cube"), lut);
  const on = makeGradeShader(parsedGrade!, lut)!;
  assert.notEqual(on.key, makeGradeShader({ ...parsedGrade, lut: { src: "assets/swap.cube", strength: 0 } })?.key);
  assert.notEqual(on.key, makeGradeShader(parsedGrade!, parseCubeLut(swap.replace("0 0 1", "0 0.5 1")))?.key);
});

test("EDT-143 aplica ajustes distintos à mesma fonte na timeline sem introduzir cópia ao host", async t => {
  const directory = await tempDir(t, "ff-grade-plan-");
  const video = { clipId: "a", fit: "cover" as const, position: [0.5, 0.5] as [number, number], zoom: 1, fx: 0.5, fy: 0.5, filter: "none" };
  const first = makeGradeShader({ contrast: 0.4 })!, second = makeGradeShader({ exposure: 0.25 })!;
  const orientation = { rotation: 0 as const, mirrored: false, displayWidth: 256, displayHeight: 256 };
  const makeSource = (clipId: string, start: number, videoGrade: typeof first) => ({ input: "same.mp4", timing: { clipId, start, offset: start, duration: 0.5, playbackRate: 1, orientation }, videoGrade });
  await writeCefRenderPlan({ capture: { frames: [video, video, { ...video, clipId: "b" }, { ...video, clipId: "b" }].map(video => ({ video, glass: [] })),
    hashes: new Map(), rgbFrames: new Set(), background: false }, sources: [makeSource("a", 0, first), makeSource("b", 0.5, second)],
    viewport: { width: 256, height: 256 }, fps: { num: 4, den: 1 }, directory, outPath: join(directory, "out.mp4"), codec: "av1", preset: "draft", warnings: [] });
  const plan = await readFile(join(directory, "cef.plan"), "utf8");
  assert.ok(plan.includes(`custom_shader_path=grade-${first.key}.hook`));
  assert.ok(plan.includes(`custom_shader_path=grade-${second.key}.hook`));
  assert.match(plan, /concat=n=2/);
  assert.doesNotMatch(plan, /hwdownload|hwupload/);
});

test("EDT-143 gera tabela de fallback com ordem RGB e interpreta faixas e LUTs encadeadas", () => {
  const grade = { lut: { src: "combined.cube", strength: 0.5 } };
  const lut = parseCubeLut(combined);
  assert.deepEqual([lut.shaper?.dimensions, lut.dimensions], [1, 3]);
  assert.deepEqual(parseCubeLut(shaper).max, [1, 1, 1]);
  assert.deepEqual(parseCubeLut(shaper.replace("0.0 1.0", "0.125 0.875")).min, [0.125, 0.125, 0.125]);
  assert.deepEqual(softwareGradeColor([0.75, 0.25, 0.25], grade, lut), [0.5, 0.25, 0.3125]);
  const compiled = parseCubeLut(makeSoftwareGrade(grade, lut).text);
  assert.equal(compiled.size, 33);
  const entry = 16 * (24 + 33 * (8 + 33 * 8));
  assert.deepEqual([0, 4, 8].map(offset => compiled.data.readFloatLE(entry + offset)), [0.5, 0.25, 0.3125]);
});

test("EDT-143 calcula cor, HSL, curvas e mistura da LUT na RTX", { timeout: 60_000 }, async t => {
  if (process.env.FRANKFRAMES_GPU_ACCEPTANCE !== "1") return t.skip("defina FRANKFRAMES_GPU_ACCEPTANCE para validar com NVIDIA Vulkan");
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-grade-vulkan-");
  const input = [192, 64, 64, 255];
  const frame = Buffer.alloc(256 * 4);
  frame.fill(Buffer.from(input));
  await writeFile(join(dir, "input.rgba"), frame);
  const gpu = async (grade: Parameters<typeof makeGradeShader>[0], lut = swap) => {
    const cube = parseCubeLut(lut);
    const shader = makeGradeShader(grade, cube);
    assert.ok(shader);
    await writeFile(join(dir, "grade.hook"), shader.text);
    const { stdout, stderr } = await run(ffmpeg, ["-v", "warning", "-xerror", ...vulkanDeviceArgs, "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16", "-i", "input.rgba",
      "-vf", `${uploadRgba},libplacebo=${rgbVulkan}:custom_shader_path=grade.hook,hwdownload,format=rgba`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"],
    { cwd: dir, encoding: "buffer" });
    assert.equal(stdout.length, frame.length);
    assert.doesNotMatch(stderr.toString(), /shader|texture|hook|GLSL/i);
    const actual = [...stdout.subarray(0, 4)];
    const software = softwareGradeColor([input[0]! / 255, input[1]! / 255, input[2]! / 255], grade, cube);
    assert.ok(software.every((v, c) => Math.abs(255 * v - actual[c]!) <= 2), JSON.stringify({ software, actual }));
    return actual;
  };
  const expect = (actual: number[], expected: number[]) => assert.ok(actual.every((channel, i) => Math.abs(channel - expected[i]!) <= 2), JSON.stringify({ actual, expected }));
  expect(await gpu({ hsl: { red: { hue: 120 } } }), [64, 192, 64, 255]);
  expect(await gpu({ curves: { red: [[0, 0], [1, 0.5]] } }), [96, 64, 64, 255]);
  expect(await gpu({ contrast: -1 }), [128, 128, 128, 255]);
  expect(await gpu({ exposure: 1 }), [255, 90, 90, 255]);
  expect(await gpu({ wheels: { shadows: [0, 0.5, 0] } }), [192, 73, 64, 255]);
  expect(await gpu({ lut: { src: "swap.cube" } }), [64, 64, 192, 255]);
  expect(await gpu({ lut: { src: "swap.cube", strength: 0.5 } }), [128, 64, 128, 255]);
  expect(await gpu({ contrast: -1, lut: { src: "missing.cube", strength: 0 } }), [128, 128, 128, 255]);
  expect(await gpu({ lut: { src: "shaper.cube" } }, shaper), [96, 64, 64, 255]);
  expect(await gpu({ lut: { src: "combined.cube" } }, combined), [64, 64, 96, 255]);
});
