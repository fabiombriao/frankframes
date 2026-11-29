import { test } from "node:test";
import assert from "node:assert/strict";
import { experimentalVideoFrameGraph, planExperimentalVideoBlend } from "../src/video-blend-plan.ts";

const fps = { num: 4, den: 1 };
const clips = [
  { clipId: "a", start: 0, duration: 3, offset: 1, playbackRate: 1 },
  { clipId: "b", start: 1, duration: 2, offset: .5, playbackRate: .5 },
];
const video = (clipId: string) => ({ clipId, fit: "fill", position: [.5, .5], zoom: 1, fx: .5, fy: .5, filter: "none" });
const sources = [{ clipId: "a", path: "a.mp4", alpha: "opaque", width: 320, height: 180 }, { clipId: "b", path: "b.mp4", alpha: "straight", width: 320, height: 180 }] as const;
const viewport = { width: 320, height: 180 };
const session = (samples: unknown) => ({ evaluate: async () => samples }) as any;

test("experimento planeja fontes e quadros independentes a partir da inspeção", async () => {
  const plan = await planExperimentalVideoBlend(session([{ video: video("a"), opacity: 1 }, { video: video("b"), opacity: .5 }]), clips, fps, 5, sources, viewport, true);
  assert.deepEqual(plan.inputs.map(({ path, sourceFrame }) => [path, sourceFrame]), [["a.mp4", 9], ["b.mp4", 2]]);
  assert.match(plan.graph, /\[base\]\[foreground\]/);
  assert.match(plan.shader, /0\.500000000/);
});

test("experimento rejeita alfa, geometria e fontes não comprovados", async () => {
  const samples = [{ video: video("a"), opacity: 1 }, { video: video("b"), opacity: .5 }];
  await assert.rejects(() => planExperimentalVideoBlend(session(samples), clips, fps, 5, [{ ...sources[0], alpha: "unknown" }, sources[1]], viewport, true), /ALPHA/);
  await assert.rejects(() => planExperimentalVideoBlend(session([{ ...samples[0], opacity: .5 }, samples[1]]), clips, fps, 5, sources, viewport, true), /ALPHA/);
  await assert.rejects(() => planExperimentalVideoBlend(session([samples[0], { ...samples[1], video: { ...video("b"), zoom: 2 } }]), clips, fps, 5, sources, viewport, true), /GEOMETRY/);
  await assert.rejects(() => planExperimentalVideoBlend(session(samples), clips, fps, 5, [sources[0]], viewport, true), /SOURCE/);
  await assert.rejects(() => planExperimentalVideoBlend(session(samples), clips, fps, 5, sources, viewport, false), /GEOMETRY/);
});

test("grafo seleciona quadros independentes e rejeita índices inválidos", async () => {
  const plan = await planExperimentalVideoBlend(session([{ video: video("a"), opacity: 1 }, { video: video("b"), opacity: .5 }]), clips, fps, 5, sources, viewport, true);
  const graph = experimentalVideoFrameGraph(plan);
  assert.match(graph, /\[0:v\]trim=start_frame=9:end_frame=10,setpts=PTS-STARTPTS\[base\]/);
  assert.match(graph, /\[1:v\]trim=start_frame=2:end_frame=3,setpts=PTS-STARTPTS\[top\]/);
  assert.throws(() => experimentalVideoFrameGraph({ inputs: [{ sourceFrame: -1 }, { sourceFrame: 0 }], graph: "" }), /E_VIDEO_BLEND_SOURCE/);
});
