// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DELIVERY_LOUDNESS, measureLoudness } from "../src/audio.ts";
import { renderComposition } from "../src/render.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const run = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

async function ffmpegAvailable(): Promise<boolean> {
  try {
    await run(FFMPEG, ["-hide_banner", "-version"], { timeout: 15_000 });
    await run(FFPROBE, ["-hide_banner", "-version"], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const COMPOSITION = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:#0b0b0f;color:#fff}
  #stage{position:relative;width:640px;height:360px;font-family:"FF Inter"}
  .title{position:absolute;left:40px;top:60px;font-size:44px;font-weight:700}
  .bar{position:absolute;left:40px;top:150px;height:10px;background:#ff2d55;animation:grow 1.5s linear forwards}
  @keyframes grow{from{width:0}to{width:560px}}
  .mono{position:absolute;left:40px;top:200px;font-family:"FF Mono";font-size:20px}
</style></head><body>
<div id="stage" data-composition-id="e2e" data-root="true" data-width="640" data-height="360" data-fps="30">
  <div class="title">FrankFrames</div>
  <div class="bar"></div>
  <div class="mono">render ponta a ponta</div>
  <audio data-clip-id="beep" data-start="0" data-duration="1.5" data-volume="0.4" src="beep.wav"></audio>
</div></body></html>`;

test("render ponta a ponta: HTML -> MP4 com áudio, 45 frames, dois renders idênticos", { timeout: 900_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const workspace = await tempDir(t, "ff-e2e-");
  const entry = join(workspace, "index.html");
  await writeFile(entry, COMPOSITION);
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
    "-ac", "2", "-y", join(workspace, "beep.wav"),
  ]);

  const first = await renderComposition({
    entry,
    outPath: join(workspace, "a.mp4"),
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    codec: "av1",
    preset: "draft",
    workers: 2,
  });

  assert.equal(first.frames, 45, `1,5 s a 30 fps = 45 frames, obtido ${first.frames}`);
  assert.equal(first.hasAudio, true, "o áudio da composição precisa entrar no MP4");
  assert.equal(first.hashes.size, 45);
  const info = await stat(first.outPath);
  assert.ok(info.size > 5_000, `MP4 pequeno demais: ${info.size} bytes`);

  const probe = await run(FFPROBE, [
    "-v", "error",
    "-show_entries", "stream=codec_name,nb_frames,channels:format=duration",
    "-of", "default=nw=1",
    first.outPath,
  ]);
  assert.match(probe.stdout, /codec_name=av1/);
  assert.match(probe.stdout, /nb_frames=45/);
  assert.match(probe.stdout, /channels=2/);
  const duration = Number(/duration=([\d.]+)/.exec(probe.stdout)?.[1]);
  assert.ok(duration > 1.45 && duration < 1.55, `duração inesperada: ${duration}`);

  const second = await renderComposition({
    entry,
    outPath: join(workspace, "b.mp4"),
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    codec: "av1",
    preset: "draft",
    workers: 3,
  });
  const divergent = [...first.hashes.keys()].filter((frame) => first.hashes.get(frame) !== second.hashes.get(frame));
  assert.deepEqual(divergent.slice(0, 10), [], "dois renders do mesmo HTML produziram frames diferentes");

  await stat(join(workspace, "b.mp4"));
  assert.ok((await readFile(entry, "utf8")).length > 0);
});

test("vp9 com áudio gera WebM com Opus", { timeout: 600_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const workspace = await tempDir(t, "ff-e2e-vp9-");
  const entry = join(workspace, "index.html");
  await writeFile(entry, COMPOSITION);
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
    "-ac", "2", "-y", join(workspace, "beep.wav"),
  ]);

  const outPath = join(workspace, "a.webm");
  const result = await renderComposition({
    entry,
    outPath,
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    codec: "vp9",
    preset: "draft",
    workers: 1,
  });
  assert.equal(result.hasAudio, true);

  const probe = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=codec_name", "-of", "default=nw=1", outPath]);
  assert.match(probe.stdout, /codec_name=vp9/);
  assert.match(probe.stdout, /codec_name=opus/, "WebM não aceita AAC; o áudio precisa ser Opus");
});

test("WebM com picos entre amostras: o Opus entregue mede ≤ −1 dBTP e o render avisa a correção (EDT-90)", { timeout: 600_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const workspace = await tempDir(t, "ff-e2e-peak-");
  const entry = join(workspace, "index.html");
  await writeFile(entry, COMPOSITION.replace('data-duration="1.5" data-volume="0.4"', 'data-duration="3" data-volume="1"'));
  // Cliques sobre um tom: o Opus sobe o pico entre amostras e estoura −1 dBTP sem a correção (ver audio.test.ts).
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "aevalsrc='0.26*sin(2*PI*440*t)+0.9*lt(mod(t,0.1),0.00003)':s=48000:d=3",
    "-ac", "2", "-ar", "48000", "-y", join(workspace, "beep.wav"),
  ]);

  const outPath = join(workspace, "picos.webm");
  const result = await renderComposition({ entry, outPath, ffmpeg: FFMPEG, ffprobe: FFPROBE, codec: "vp9", preset: "draft", workers: 1 });
  assert.ok(result.warnings.some((warning) => /true peak do arquivo codificado .* ganho de -\d+\.\d{2} dB aplicado/.test(warning)), JSON.stringify(result.warnings));

  const probe = await run(FFPROBE, ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name", "-of", "default=nw=1", outPath]);
  assert.match(probe.stdout, /codec_name=opus/);
  const measured = await measureLoudness(FFMPEG, outPath);
  assert.ok(measured !== null);
  assert.ok(Number(measured.tp) <= DELIVERY_LOUDNESS.truePeakDbtp, `WebM entregue mede ${measured.tp} dBTP, limite ${DELIVERY_LOUDNESS.truePeakDbtp}`);
});

test("faixa em silêncio digital: o render termina com áudio e avisa que o loudnorm não foi aplicado", { timeout: 600_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const workspace = await tempDir(t, "ff-e2e-silence-");
  const entry = join(workspace, "index.html");
  await writeFile(entry, COMPOSITION);
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "2", "-y", join(workspace, "beep.wav"),
  ]);

  const result = await renderComposition({
    entry,
    outPath: join(workspace, "mudo.mp4"),
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    codec: "av1",
    preset: "draft",
    workers: 1,
  });
  assert.equal(result.frames, 45);
  assert.equal(result.hasAudio, true, "o MP4 mantém a trilha, mesmo muda");
  assert.ok(result.warnings.some((warning) => /áudio silencioso: loudnorm não aplicado/.test(warning)), JSON.stringify(result.warnings));
});

async function renderDirs(): Promise<string[]> {
  return (await readdir(tmpdir())).filter((name) => name.startsWith("ff-render-")).sort();
}

async function cancelWorkspace(t: TestContext, prefix: string): Promise<{ workspace: string; entry: string }> {
  const workspace = await tempDir(t, prefix);
  const entry = join(workspace, "index.html");
  await writeFile(entry, COMPOSITION);
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
    "-ac", "2", "-y", join(workspace, "beep.wav"),
  ]);
  return { workspace, entry };
}

test("cancelar no começo da captura: E_CANCELED, sem temporários, sem .partial e arquivo antigo intacto", { timeout: 300_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const { workspace, entry } = await cancelWorkspace(t, "ff-e2e-cancel-");
  const outPath = join(workspace, "saida.mp4");
  await writeFile(outPath, "x");
  const before = await renderDirs();

  const controller = new AbortController();
  await assert.rejects(
    renderComposition({
      entry,
      outPath,
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      codec: "av1",
      preset: "draft",
      workers: 2,
      signal: controller.signal,
      onProgress: (stage) => {
        if (stage === "capture") controller.abort();
      },
    }),
    (error: unknown) => {
      const failure = error as { code?: string; stage?: string };
      assert.equal(failure.code, "E_CANCELED");
      assert.equal(failure.stage, "capture");
      return true;
    },
  );

  assert.deepEqual(await renderDirs(), before, "os diretórios ff-render-* voltam ao de antes");
  assert.equal(await readFile(outPath, "utf8"), "x", "o destino antigo não foi tocado");
  const leftovers = (await readdir(workspace)).filter((name) => name.includes(".partial"));
  assert.deepEqual(leftovers, [], "nenhum .partial sobra");
});

test("cancelar no meio da captura (workers abertos): E_CANCELED e nada sobra", { timeout: 300_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const { workspace, entry } = await cancelWorkspace(t, "ff-e2e-cancel-mid-");
  const outPath = join(workspace, "saida.mp4");
  const before = await renderDirs();

  const controller = new AbortController();
  await assert.rejects(
    renderComposition({
      entry,
      outPath,
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      codec: "av1",
      preset: "draft",
      workers: 2,
      signal: controller.signal,
      onProgress: (stage) => {
        // O Chrome precisa estar aberto e capturando quando o abort chega.
        if (stage === "capture") setTimeout(() => controller.abort(), 700);
      },
    }),
    (error: unknown) => (error as { code?: string }).code === "E_CANCELED",
  );

  assert.deepEqual(await renderDirs(), before, "os diretórios ff-render-* voltam ao de antes");
  await assert.rejects(stat(outPath), { code: "ENOENT" });
  const leftovers = (await readdir(workspace)).filter((name) => name.includes(".partial"));
  assert.deepEqual(leftovers, []);
});

test("workers padrão com pouca memória livre: 1 worker, aviso no resultado e escolha no log; workers pedido não mede nada (EDT-91)", { timeout: 600_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const { workspace, entry } = await cancelWorkspace(t, "ff-e2e-mem-");
  const freemem = t.mock.method(os, "freemem", () => 500 * 1024 * 1024);
  // `import { freemem } from "node:os"` só enxerga a troca depois de sincronizar os exports ESM.
  syncBuiltinESMExports();
  t.after(() => {
    freemem.mock.restore();
    syncBuiltinESMExports();
  });
  const render = async (name: string, workers?: number) => {
    const captureLog: string[] = [];
    const result = await renderComposition({
      entry,
      outPath: join(workspace, name),
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      codec: "av1",
      preset: "draft",
      ...(workers !== undefined ? { workers } : {}),
      onProgress: (stage, _percent, message) => {
        if (stage === "capture" && message !== undefined) captureLog.push(message);
      },
    });
    return { result, captureLog };
  };
  const warning = "memória livre baixa (500 MB): render com 1 worker; feche programas se o seek estourar o prazo";

  const automatic = await render("padrao.mp4");
  assert.equal(automatic.result.frames, 45, "com memória baixa o render segue, não falha");
  assert.deepEqual(automatic.result.warnings.filter((item) => item.startsWith("memória livre baixa")), [warning]);
  assert.match(automatic.captureLog[0] ?? "", /^1 worker\(s\) de captura, limite de memória \(\d+ CPUs, 500 MB livres\)$/);
  assert.equal(freemem.mock.callCount(), 1, "a memória livre é medida uma vez por render");

  const requested = await render("pedido.mp4", 2);
  assert.ok(!requested.result.warnings.includes(warning), "workers pedido: sem aviso");
  assert.ok(!requested.captureLog.some((line) => line.includes("worker(s) de captura")), "workers pedido: sem escolha no log");
  assert.equal(freemem.mock.callCount(), 1, "workers pedido: nada é medido");
});

test("sem --keep nenhum PNG vai para o disco; com keepWorkDir os frames também são gravados (EDT-62)", { timeout: 600_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const { workspace, entry } = await cancelWorkspace(t, "ff-e2e-keep-");
  const before = new Set(await renderDirs());

  // Sem keep: no fim da captura, com o diretório de trabalho ainda existindo, não há frames/ nem PNG nele.
  const seen: string[][] = [];
  const plain = await renderComposition({
    entry,
    outPath: join(workspace, "sem-keep.mp4"),
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    codec: "av1",
    preset: "draft",
    workers: 2,
    onProgress: (stage) => {
      if (stage !== "encode") return;
      for (const name of readdirSync(tmpdir())) {
        if (name.startsWith("ff-render-") && !before.has(name)) seen.push(readdirSync(join(tmpdir(), name)));
      }
    },
  });
  assert.equal(plain.frames, 45);
  assert.ok(seen.length > 0, "o teste não enxergou o diretório de trabalho durante o render");
  for (const entries of seen) assert.ok(!entries.includes("frames"), `frames/ criado sem --keep: ${entries.join(", ")}`);
  const probe = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=nb_frames", "-of", "default=nw=1", plain.outPath]);
  assert.match(probe.stdout, /nb_frames=45/, "o encode por pipe tem que fechar com todos os frames");

  // Com keep: o vídeo é o mesmo caminho (pipe) e os PNGs também ficam, um por frame.
  const kept = await renderComposition({
    entry,
    outPath: join(workspace, "com-keep.mp4"),
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    codec: "av1",
    preset: "draft",
    workers: 2,
    keepWorkDir: true,
  });
  try {
    const pngs = (await readdir(join(kept.workDir, "frames"))).filter((name) => /^frame_\d{6}\.png$/.test(name));
    assert.equal(pngs.length, 45, "um PNG por frame com --keep");
    assert.ok(pngs.includes("frame_000001.png") && pngs.includes("frame_000045.png"));
    const keptProbe = await run(FFPROBE, ["-v", "error", "-show_entries", "stream=nb_frames", "-of", "default=nw=1", kept.outPath]);
    assert.match(keptProbe.stdout, /nb_frames=45/);
  } finally {
    await rm(kept.workDir, { recursive: true, force: false });
  }
});

test("--keep guarda a pasta de trabalho também depois que o processo sai (o handler de exit não a apaga)", { timeout: 600_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");

  const { workspace, entry } = await cancelWorkspace(t, "ff-e2e-keep-exit-");
  const renderUrl = new URL("../src/render.ts", import.meta.url).href;
  // Processo separado: o handler de `exit` só dispara quando ele termina.
  const script = `
    import { renderComposition } from ${JSON.stringify(renderUrl)};
    const r = await renderComposition({ entry: ${JSON.stringify(entry)}, outPath: ${JSON.stringify(join(workspace, "keep-exit.mp4"))},
      ffmpeg: ${JSON.stringify(FFMPEG)}, ffprobe: ${JSON.stringify(FFPROBE)}, codec: "av1", preset: "draft", workers: 1, keepWorkDir: true });
    console.log("WORKDIR=" + r.workDir);
  `;
  const child = await run(process.execPath, ["--input-type=module", "-e", script], { timeout: 300_000 });
  const workDir = /^WORKDIR=(.+)$/m.exec(child.stdout)?.[1]?.trim();
  assert.ok(workDir !== undefined, `o processo filho não informou o workDir: ${child.stdout}${child.stderr}`);
  try {
    assert.ok((await stat(join(workDir, "frames"))).isDirectory(), "a pasta guardada com --keep sumiu quando o processo saiu");
  } finally {
    await rm(workDir, { recursive: true, force: false });
  }
});


test("normalização do projeto controla áudio integral e seleção EDT-146", { timeout: 300_000 }, async (t) => {
  if (!(await ffmpegAvailable())) return t.skip("ffmpeg/ffprobe não encontrados");
  const dir = await tempDir(t, "ff-normalizacao-render-");
  const entry = join(dir, "index.html");
  const html = `<html><body><main data-composition-id="c" data-width="256" data-height="256" data-fps="10" data-duration="2"><audio data-clip-id="a" src="tone.wav" data-duration="2"></audio></main></body></html>`;
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-y", join(dir, "tone.wav")]);
  const render = async (name: string, frameRange?: {startFrame: number; endFrame: number}) => {
    const outPath = join(dir, name + ".mp4");
    await renderComposition({ entry, outPath, ffmpeg: FFMPEG, ffprobe: FFPROBE, codec: "av1", preset: "draft", workers: 1, ...(frameRange ? { frameRange } : {}) });
    const measured = await measureLoudness(FFMPEG, outPath);
    assert.ok(measured);
    return Number(measured.i);
  };
  await writeFile(entry, html);
  const normalized = await render("normalized");
  const normalizedRange = await render("normalized-range", { startFrame: 5, endFrame: 15 });
  await writeFile(entry, html.replace('data-composition-id="c"', 'data-composition-id="c" data-audio-normalization="false"'));
  const raw = await render("raw");
  const range = await render("range", { startFrame: 5, endFrame: 15 });
  assert.ok(Math.abs(normalized - normalizedRange) < 1, `${normalized} vs ${normalizedRange}`);
  assert.ok(normalized > raw + 3, `${normalized} vs ${raw}`);
  assert.ok(Math.abs(raw - range) < 1, `${raw} vs ${range}`);
});
