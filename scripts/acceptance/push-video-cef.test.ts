import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "../test-support/temp.ts";
import { resolveFfmpeg } from "../../packages/producer/src/ffmpeg.ts";
import { renderComposition } from "../../packages/producer/src/render.ts";
import { planVideoFrames } from "../../packages/producer/src/video-timing.ts";

const run = promisify(execFile);
test("CEF compara cada quadro de recortes com integral em taxas racionais", { timeout: 900000 }, async t => {
  if (process.env.FF_ACCEPT_BLEND_CEF !== "1") return t.skip("ative FF_ACCEPT_BLEND_CEF=1");
  const { ffmpeg, ffprobe } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-push-cef-");
  const pixels = async (file: string) => (await run(ffmpeg, ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer", maxBuffer: 40_000_000 })).stdout;
  const stride = 256 * 256 * 3;
  for (const [fps, total] of [["30000/1001", 90], ["24000/1001", 72]] as const) {
    await t.test(fps, async () => {
      // A fonte segue a grade de saída: N corresponde ao índice usado pelo plano.
      for (const [name, sourceId] of [["a", 0], ["b", 1]] as const) {
        const lum = `if(lt(Y,28),${sourceId ? 192 : 64},if(mod(floor(N/pow(2,floor((Y-28)/28))),2),192,64))`;
        await run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `nullsrc=size=256x256:rate=${fps}:duration=5,geq=lum='${lum}':cb=128:cr=128`, "-c:v", "h264_nvenc", "-pix_fmt", "yuv420p", "-y", join(dir, `${name}.mp4`)]);
      }
      const entry = join(dir, "index.html");
      await writeFile(entry, `<!doctype html><style>html,body{margin:0}video{position:absolute;inset:0;width:100%;height:100%;object-fit:fill}</style><main data-composition-id="main" data-root="true" data-width="256" data-height="256" data-fps="${fps}" data-duration="3"><video data-clip-id="a" src="a.mp4" data-start="0" data-duration="2" data-offset="0.5" data-playback-rate="1.25" data-has-audio="false"></video><video data-clip-id="b" src="b.mp4" data-start="a - 1" data-duration="2" data-offset="0.25" data-playback-rate="0.75" data-transition="empurrar" data-has-audio="false"></video></main>`);
      const render = async (file: string, frameRange?: { startFrame: number; endFrame: number }) => renderComposition({ entry, outPath: file, ffmpeg, ffprobe, gpu: "hardware", vram: true, strictVram: true, workers: 1, preset: "high", frameRange });
      const full = join(dir, "full.mp4");
      assert.equal((await render(full)).videoRoute, "cef-vulkan");
      const expected = await pixels(full);
      assert.equal(expected.length, total * stride);
      const rational = fps === "30000/1001" ? { num: 30000, den: 1001 } : { num: 24000, den: 1001 };
      const plans = [
        planVideoFrames({ start: 0, offset: .5, duration: 2, playbackRate: 1.25 }, rational, 0, total, 0),
        planVideoFrames({ start: 1, offset: .25, duration: 2, playbackRate: .75 }, rational, 0, total, 0),
      ];
      const checkSources = (buffer: Buffer, base: number, frame: number) => {
        const found = new Set<number>();
        for (let x = 8; x < 248; x += 8) {
          const sample = (band: number) => buffer[base + ((band * 28 + 14) * 256 + x) * 3]!;
          const marker = sample(0);
          if (marker < 40) continue;
          const id = marker >= 128 ? 1 : 0;
          let index = 0;
          for (let bit = 0; bit < 8; bit++) if (sample(bit + 1) >= 128) index |= 1 << bit;
          const plan = plans[id]!;
          const requested = plan.requested.filter(item => item.output <= frame).at(-1)!;
          assert.equal(index, plan.seekFrame + requested.raw, `${fps} quadro ${frame}, fonte ${id}, x=${x}`);
          found.add(id);
        }
        assert.equal(found.size, 2, `${fps} quadro ${frame}: ambas as fontes devem estar visíveis`);
      };
      // Região central da transição evita as bordas e garante área para ambas.
      for (let frame = Math.ceil(1.35 * rational.num / rational.den); frame < 1.65 * rational.num / rational.den; frame++) checkSources(expected, frame * stride, frame);
      const frameInOverlap = (frame: number, rate: { num: number; den: number }) => frame >= Math.ceil(1.35 * rate.num / rate.den) && frame < 1.65 * rate.num / rate.den;
      const ranges = [[0, Math.floor(total / 3)], [Math.floor(total / 4), Math.floor(total * 3 / 4)], [Math.floor(total * 2 / 3), total]];
      for (const [startFrame, endFrame] of ranges) {
        const path = join(dir, `part-${startFrame}.mp4`);
        assert.equal((await render(path, { startFrame: startFrame!, endFrame: endFrame! })).videoRoute, "cef-vulkan");
        const actual = await pixels(path);
        assert.equal(actual.length, (endFrame! - startFrame!) * stride);
        for (let f = 0; f < endFrame! - startFrame!; f++) {
          if (frameInOverlap(startFrame! + f, rational)) checkSources(actual, f * stride, startFrame! + f);
          let difference = 0;
          for (let i = 0; i < stride; i++) difference += Math.abs(actual[f * stride + i]! - expected[(startFrame! + f) * stride + i]!);
          const frame = startFrame! + f;
          // Amostras no centro das faixas: classificação discreta, sem tolerância
          // para troca de identidade. Preto representa área fora do vídeo.
          for (const x of [32, 96, 160, 224]) for (let bit = 0; bit < 9; bit++) {
            const y = bit * 28 + 14;
            const index = (y * 256 + x) * 3;
            const classify = (buffer: Buffer, base: number) => {
              const value = (buffer[base + index]! + buffer[base + index + 1]! + buffer[base + index + 2]!) / 3;
              return value < 30 ? -1 : value < 128 ? 0 : 1;
            };
            assert.equal(classify(actual, f * stride), classify(expected, frame * stride), `${fps} quadro ${frame}, x=${x}, faixa=${bit}`);
          }
          const neighborDifferences = [-1, 1].filter(offset => frame + offset >= 0 && frame + offset < total).map(offset => {
            let sum = 0;
            for (let i = 0; i < stride; i++) sum += Math.abs(actual[f * stride + i]! - expected[(frame + offset) * stride + i]!);
            return `${offset > 0 ? "+" : ""}${offset}: ${sum / stride}`;
          });
          assert.ok(difference / stride < 3, `${fps} quadro ${frame}: diferença média ${difference / stride}; vizinhos ${neighborDifferences.join(", ")}`);
        }
      }
    });
  }
});
