// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, link, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { EncodePolicyError } from "@frankframes/encode";
import type { FfmpegPair, RenderOptions, RenderResult } from "@frankframes/producer";
import { resolveFfmpeg } from "@frankframes/producer";
import { startStudio } from "../src/studio-server.ts";
import { ExportError, createExporter } from "../src/studio-export.ts";
import type { ExportJob, ExporterOptions } from "../src/studio-export.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

const HTML = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>teste</title></head>
<body style="margin:0;background:#000">
<div data-composition-id="teste" data-width="640" data-height="360" data-fps="30" data-duration="2">
  <div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>
</div>
</body>
</html>
`;

const PAIR: FfmpegPair = { ffmpeg: "ffmpeg-falso", ffprobe: "ffprobe-falso", source: "path", warnings: [] };
const RESULT: RenderResult = { outPath: "", frames: 60, durationSeconds: 2, codec: "av1", preset: "draft", hasAudio: false, warnings: [], hashes: new Map(), workDir: "" };

/** Render falso que só termina quando o sinal aborta (e então rejeita, como o pipeline real). */
function holdUntilAbort(seen: { signal?: AbortSignal; calls: number }): (options: RenderOptions) => Promise<RenderResult> {
  return (options) => {
    seen.calls += 1;
    seen.signal = options.signal;
    return new Promise<RenderResult>((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(new DOMException("render cancelado", "AbortError")), { once: true });
    });
  };
}

async function withExporter(
  overrides: Partial<ExporterOptions>,
  run: (exporter: ReturnType<typeof createExporter>, dir: string, events: ExportJob[]) => Promise<void>,
): Promise<void> {
  await withTempDir("ff-export-test-", async (dir) => {
    const entry = join(dir, "comp.html");
    await writeFile(entry, HTML, "utf8");
    const events: ExportJob[] = [];
    const exporter = createExporter({
      entry,
      resolveFfmpeg: async () => PAIR,
      detectGpu: async () => "nvidia",
      guard: async () => {},
      reveal: async () => {},
      onEvent: (job) => events.push(job),
      ...overrides,
    });
    try {
      await run(exporter, dir, events);
    } finally {
      await exporter.close();
    }
  });
}

async function rejection(promise: Promise<unknown>): Promise<ExportError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ExportError, `esperava ExportError, veio ${String(error)}`);
    return error;
  }
  assert.fail("esperava rejeição");
}

test("Studio verifica fonte curta antes de iniciar exportação e recusa revisão antiga", async () => {
  await withTempDir("ff-export-coverage-",async dir=>{
    const entry=join(dir,"index.html"),pair=await resolveFfmpeg();
    execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:duration=1","-y",join(dir,"a.wav")],{windowsHide:true});
    await writeFile(entry,'<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="2"></audio></main>');
    const studio=await startStudio({entry,rememberProject:false});
    try{
      const revision=((await (await fetch(new URL("/api/composition",studio.url))).json()) as {revision:string}).revision;
      const post=(value:string)=>fetch(new URL("/api/export/coverage",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision:value})});
      const stale=await post("antiga");assert.equal(stale.status,409);
      const response=await post(revision);assert.equal(response.status,200,await response.clone().text());
      const result=await response.json() as {revision:string;warnings:string[]};assert.equal(result.revision,revision);
      assert.ok(result.warnings.some(w=>w.includes('"a"')&&w.includes('faixa tem 1 s')),JSON.stringify(result));
      const selected=await fetch(new URL("/api/export/coverage",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision,frameRange:{startFrame:0,endFrame:1}})});
      assert.equal(selected.status,200,await selected.clone().text());
      assert.ok(((await selected.json()) as {warnings:string[]}).warnings.some(w=>w.includes('faixa tem 1 s')));
      const cover=await fetch(new URL("/api/export/coverage",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision,cover:true,frameRange:{startFrame:0,endFrame:1}})});
      assert.equal(cover.status,200,await cover.clone().text());
      assert.ok(!((await cover.json()) as {warnings:string[]}).warnings.some(w=>w.includes('áudio')));
      const invalid=await fetch(new URL("/api/export/coverage",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision,frameRange:{startFrame:0,endFrame:10000}})});
      assert.equal(invalid.status,400);assert.equal(((await invalid.json()) as {code:string}).code,'E_FRAME_RANGE');
      const jobs=await (await fetch(new URL("/api/export",studio.url))).json() as {jobs:unknown[]};assert.deepEqual(jobs.jobs,[]);
      await mkdir(join(dir,"sequences"));await copyFile(join(dir,"a.wav"),join(dir,"sequences","a.wav"));
      await writeFile(join(dir,"sequences","outra.html"),'<main data-composition-id="outra" data-width="640" data-height="360" data-duration="2"><audio data-clip-id="b" src="a.wav" data-duration="2"></audio></main>');
      const sequences=await (await fetch(new URL("/api/export/sequences",studio.url))).json() as {sequences:Array<{id:string;revision:string}>};
      const other=sequences.sequences.find(item=>item.id==='sequences/outra.html')!;assert.ok(other);
      const batch=await fetch(new URL("/api/export/coverage",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sequence:other.id,revision:other.revision})});
      assert.equal(batch.status,200,await batch.clone().text());assert.ok(((await batch.json()) as {warnings:string[]}).warnings.some(w=>w.includes('"b"')));
      const outside=await fetch(new URL("/api/export/coverage",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sequence:"../outside.html",revision:other.revision})});assert.equal(outside.status,404);
    }finally{await studio.close();}
  });
});

test("export: aviso de fonte curta aparece durante o job e permanece no resultado", async () => {
  const warning='O clipe "v" solicita vídeo até 3 s, mas a fonte tem 2.8 s.';
  await withExporter({render:async options=>{options.onWarning?.(warning);options.onWarning?.(warning);return {...RESULT,warnings:[warning]};}},async (exporter,_dir,events)=>{
    await exporter.start({preset:"draft",output:"a.mp4"});await exporter.idle();
    assert.ok(events.some(job=>job.status==="running" && job.warnings.includes(warning)),JSON.stringify(events));
    assert.equal(exporter.job()!.warnings.filter(item=>item===warning).length,1);
  });
});

test("export: pedido de VRAM chega ao produtor e parâmetros inválidos são recusados", async () => {
  const calls: RenderOptions[] = [];
  await withExporter({ render: async (options) => { calls.push(options); return RESULT; } }, async (exporter) => {
    const invalid = await rejection(exporter.start({ preset: "draft", output: "a.mp4", vram: "sim" }));
    assert.equal(invalid.code, "E_BODY_INVALID");
    assert.equal(calls.length, 0);
    await exporter.start({ preset: "draft", output: "a.mp4", vram: true });
    await exporter.idle();
    assert.equal(calls[0]?.vram, true);
    assert.equal(calls[0]?.gpu, "hardware");
  });
});

test("Studio força rota estrita com GPU e só permite CPU com ausência comprovada", async () => {
  const calls: RenderOptions[] = [];
  await withExporter({ detectGpu: async () => "nvidia", render: async options => { calls.push(options); return RESULT; } }, async exporter => {
    await exporter.start({ preset: "draft", output: "a.mp4", vram: false, strictVram: false }); await exporter.idle();
    assert.deepEqual([calls[0]?.gpu, calls[0]?.vram, calls[0]?.strictVram], ["hardware", true, true]);
    assert.equal((await rejection(exporter.start({ preset: "draft", output: "b.webm", codec: "vp9" }))).code, "E_EXPORT_GPU_CODEC");
  });
  await withExporter({ detectGpu: async () => "cpu", render: async options => { calls.push(options); return RESULT; } }, async exporter => {
    await exporter.start({ preset: "draft", output: "cpu.mp4", vram: true, strictVram: true }); await exporter.idle();
    assert.deepEqual([calls.at(-1)?.vram, calls.at(-1)?.strictVram], [false, false]);
  });
  await withExporter({ detectGpu: async () => { throw new Error("sondagem inconclusiva"); } }, async exporter => {
    await assert.rejects(exporter.start({ preset: "draft", output: "x.mp4" }), /sondagem inconclusiva/);
    assert.equal(exporter.jobs().length, 0);
  });
});

test("API do Studio informa GPU inconclusiva sem iniciar render", async () => {
  await withTempDir("ff-studio-gpu-error-", async dir => {
    const entry=join(dir,"index.html");await writeFile(entry,HTML);
    let calls=0;
    const studio=await startStudio({entry,exportOptions:{detectGpu:async()=>{throw new Error("sonda inconclusiva");},render:async()=>{calls++;return RESULT;}}});
    try {
      const response=await fetch(new URL("/api/export",studio.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({preset:"draft",output:"x.mp4"})});
      assert.equal(response.status,503);
      const body=await response.json() as {code:string;message:string};assert.equal(body.code,"E_GPU_POLICY");assert.match(body.message,/sonda inconclusiva/);
      const state=await(await fetch(new URL("/api/export",studio.url))).json() as {jobs:unknown[]};assert.equal(state.jobs.length,0);assert.equal(calls,0);
    } finally {await studio.close();}
  });
});

test("export: rota estrita valida e repassa os parâmetros", async () => {
  const calls: RenderOptions[] = [];
  await withExporter({ render: async (options) => { calls.push(options); return RESULT; } }, async (exporter) => {
    assert.equal((await rejection(exporter.start({ preset: "draft", output: "a.mp4", strictVram: "sim" }))).code, "E_BODY_INVALID");
    assert.equal((await rejection(exporter.start({ preset: "draft", output: "a.mp4", strictVram: true }))).code, "E_BODY_INVALID");
    await exporter.start({ preset: "draft", output: "a.mp4", vram: true, strictVram: true });
    await exporter.idle();
    assert.equal(calls[0]?.strictVram, true);
    assert.equal(calls[0]?.vram, true);
    assert.equal(calls[0]?.gpu, "hardware");
  });
});

test("export: rota efetiva de vídeo permanece disponível no job concluído", async () => {
  await withExporter({ render: async () => ({ ...RESULT, videoRoute: "cef-vulkan" }) }, async (exporter) => {
    await exporter.start({ preset: "draft", output: "a.mp4", vram: true });
    await exporter.idle();
    assert.equal(exporter.job()?.result?.videoRoute, "cef-vulkan");
  });
});

test("export: segundo pedido com um em andamento é E_EXPORT_BUSY", async () => {
  const seen = { calls: 0 } as { signal?: AbortSignal; calls: number };
  const started = Promise.withResolvers<void>(), hold = holdUntilAbort(seen);
  await withExporter({ render: options => { started.resolve(); return hold(options); } }, async (exporter) => {
    await exporter.start({ preset: "draft", output: "a.mp4" });
    await started.promise;
    const error = await rejection(exporter.start({ preset: "draft", output: "b.mp4" }));
    assert.equal(error.code, "E_EXPORT_BUSY");
    assert.equal(error.status, 409);
    assert.equal(seen.calls, 1, "o segundo pedido não chega ao render");
  });
});

test("fila preserva parâmetros e cancela só o item escolhido", async () => {
  const release = Promise.withResolvers<void>();
  const calls: RenderOptions[] = [];
  const opened: string[] = [];
  await withExporter({
    open: async file => { opened.push(file); },
    render: async options => {
      calls.push(options);
      if (calls.length === 1) await release.promise;
      await writeFile(options.outPath, "resultado");
      return RESULT;
    },
  }, async (exporter, dir, events) => {
    try {
      const first = await exporter.start({ preset: "draft", output: "a.mp4" });
      const second = await exporter.start({ preset: "standard", output: "b.mp4", enqueue: true });
      const third = await exporter.start({ preset: "high", output: "c.mp4", strictVram: true, vram: true, enqueue: true, omitCaptions: true, targetVideoBitrate: 1_850_000, frameRange: { startFrame: 4, endFrame: 10 } });
      assert.equal((await rejection(exporter.start({ preset: "draft", output: "c.mp4", enqueue: true, overwrite: true }))).code, "E_EXPORT_DESTINATION_RESERVED");
      assert.deepEqual(exporter.jobs().map(job => job.status), ["running", "queued", "queued"]);
      await exporter.cancel(second.id);
      assert.equal(calls[0]?.signal?.aborted, false);
      release.resolve();
      await exporter.idle();
      assert.deepEqual(exporter.jobs().map(job => job.status), ["done", "canceled", "done"]);
      assert.deepEqual(calls.map(call => call.outPath), [join(dir, "a.mp4"), join(dir, "c.mp4")]);
      assert.equal(calls[1]?.preset, "high");
      assert.equal(calls[1]?.gpu, "hardware");
      assert.equal(calls[1]?.strictVram, true);
      assert.equal(calls[1]?.omitCaptions, true);
      assert.equal(calls[1]?.targetVideoBitrate, 1_850_000);
      assert.equal(exporter.jobs()[2]?.targetVideoBitrate, 1_850_000);
      assert.equal(calls[1]?.overwrite, false);
      assert.deepEqual(calls[1]?.frameRange, { startFrame: 4, endFrame: 10 });
      assert.ok(events.findIndex(e => e.id === first.id && e.status === "done") < events.findIndex(e => e.id === third.id && e.status === "running"));
      await exporter.open(first.id);
      assert.deepEqual(opened, [join(dir, "a.mp4")]);
    } finally { release.resolve(); }
  });
});

test("fila verifica subcomposição e destino antes de iniciar e segue após falhas isoladas", async () => {
  const release = Promise.withResolvers<void>();
  const calls: RenderOptions[] = [];
  await withExporter({ render: async options => {
    calls.push(options);
    if (calls.length === 1) await release.promise;
    return RESULT;
  } }, async (exporter, dir) => {
    try {
      const composition = HTML.replace('class="clip">Primeiro', 'class="clip" data-composition-src="legenda.html">');
      const caption = HTML.replace("Primeiro", "Legenda");
      await writeFile(join(dir, "comp.html"), composition);
      await writeFile(join(dir, "legenda.html"), caption);
      await exporter.start({ preset: "draft", output: "ativo.mp4" });
      const stale = await exporter.start({ preset: "draft", output: "antigo.mp4", enqueue: true });
      await writeFile(join(dir, "legenda.html"), caption.replace("Legenda", "Nova legenda"));
      await exporter.start({ preset: "draft", output: "ocupado.mp4", enqueue: true });
      await writeFile(join(dir, "ocupado.mp4"), "arquivo externo");
      await exporter.start({ preset: "draft", output: "novo.mp4", enqueue: true });
      release.resolve();
      await exporter.idle();
      const [, changed, occupied, last] = exporter.jobs();
      assert.equal(changed?.id, stale.id);
      assert.equal(changed?.error?.code, "E_EXPORT_STALE");
      assert.match(changed?.error?.message ?? "", /legenda\.html/);
      assert.equal(occupied?.error?.code, "E_EXPORT_EXISTS");
      assert.equal(await readFile(join(dir, "ocupado.mp4"), "utf8"), "arquivo externo");
      assert.equal(last?.status, "done");
      assert.equal(calls.length, 2);
      const readSource = calls[1]?.readSource;
      assert.ok(readSource);
      await writeFile(join(dir, "legenda.html"), caption);
      assert.match(await readSource(join(dir, "legenda.html")), /Nova legenda/);
    } finally { release.resolve(); }
  });
});

test("fila avança após limpeza do item cancelado e cancela os restantes ao fechar", async () => {
  const cleanup = Promise.withResolvers<void>(), secondEntered = Promise.withResolvers<void>();
  const calls: RenderOptions[] = [];
  await withExporter({ render: options => {
    calls.push(options);
    return new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => {
        (calls.length === 1 ? cleanup.promise : Promise.resolve()).then(() => reject(new DOMException("cancelado", "AbortError")));
      }, { once: true });
      if (calls.length === 2) secondEntered.resolve();
    });
  } }, async (exporter) => {
    try {
      const first = await exporter.start({ preset: "draft", output: "a.mp4" });
      await exporter.start({ preset: "draft", output: "b.mp4", enqueue: true });
      await exporter.start({ preset: "draft", output: "c.mp4", enqueue: true });
      const canceled = exporter.cancel(first.id);
      assert.equal(calls[0]?.signal?.aborted, true);
      assert.equal(calls.length, 1);
      cleanup.resolve();
      await canceled;
      await secondEntered.promise;
      await exporter.close();
      assert.deepEqual(exporter.jobs().map(job => job.status), ["canceled", "canceled", "canceled"]);
      assert.equal(calls.length, 2);
    } finally { cleanup.resolve(); }
  });
});

test("fila evita novo render quando o encerramento CEF não pôde ser confirmado", async () => {
  const calls: RenderOptions[] = [];
  await withExporter({ render: options => {
    calls.push(options);
    return new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("CEF não confirmou o encerramento"), { code: "E_CEF_TERMINATION" })), { once: true });
    });
  } }, async exporter => {
    const first = await exporter.start({ preset: "draft", output: "a.mp4" });
    await exporter.start({ preset: "draft", output: "b.mp4", enqueue: true });
    await exporter.cancel(first.id);
    await exporter.idle();
    assert.equal(calls.length, 1);
    assert.deepEqual(exporter.jobs().map(job => job.error?.code), ["E_CEF_TERMINATION", "E_EXPORT_RENDER_BLOCKED"]);
    assert.equal((await rejection(exporter.start({ preset: "draft", output: "c.mp4" }))).code, "E_EXPORT_RENDER_BLOCKED");
  });
});

test("export: cancelar aborta o render e o job termina canceled", async () => {
  const seen = { calls: 0 } as { signal?: AbortSignal; calls: number };
  const started = Promise.withResolvers<void>();
  await withExporter({ render: options => { const pending = holdUntilAbort(seen)(options); started.resolve(); return pending; } }, async (exporter, _dir, events) => {
    await exporter.start({ preset: "draft", output: "a.mp4" });
    await started.promise;
    await exporter.cancel();
    assert.equal(seen.signal?.aborted, true);
    assert.equal(exporter.job()?.status, "canceled");
    assert.equal(events.at(-1)?.status, "canceled");
  });
});

test("export: cancelar sem export em andamento é E_EXPORT_IDLE", async () => {
  await withExporter({}, async (exporter) => {
    const error = await rejection(exporter.cancel());
    assert.equal(error.code, "E_EXPORT_IDLE");
    assert.equal(error.status, 409);
  });
});

test("export: extensão incompatível com o codec é E_EXPORT_OUTPUT_INVALID", async () => {
  const seen = { calls: 0 } as { signal?: AbortSignal; calls: number };
  await withExporter({ render: holdUntilAbort(seen) }, async (exporter) => {
    const error = await rejection(exporter.start({ preset: "draft", codec: "av1", output: "video.webm" }));
    assert.equal(error.code, "E_EXPORT_OUTPUT_INVALID");
    assert.equal(error.status, 400);
    assert.equal(seen.calls, 0);
  });
});

test("export: contrato inválido bloqueia com diagnósticos e não chama o render", async () => {
  const seen = { calls: 0 } as { signal?: AbortSignal; calls: number };
  await withExporter({ render: holdUntilAbort(seen) }, async (exporter, dir) => {
    await writeFile(join(dir, "comp.html"), HTML.replace('data-start="0"', 'data-start="abc"'), "utf8");
    const error = await rejection(exporter.start({ preset: "draft", output: "a.mp4" }));
    assert.equal(error.code, "E_CONTRACT_INVALID");
    assert.equal(error.status, 400);
    assert.ok(Array.isArray(error.diagnostics) && error.diagnostics.length > 0, "traz os diagnósticos do contrato");
    assert.equal(seen.calls, 0);
    assert.equal(exporter.job(), null, "nenhum job é criado");
  });
});

test("export: h264 sem opt-in falha com o erro da guarda de licença", async () => {
  const seen = { calls: 0 } as { signal?: AbortSignal; calls: number };
  await withExporter(
    {
      detectGpu: async () => "cpu",
      render: holdUntilAbort(seen),
      guard: async () => {
        throw new EncodePolicyError("E_H264_NOT_OPTED_IN", "H.264 exige FRANKFRAMES_ALLOW_H264=1");
      },
    },
    async (exporter) => {
      const error = await rejection(exporter.start({ preset: "draft", codec: "h264", output: "a.mp4" }));
      assert.equal(error.code, "E_H264_NOT_OPTED_IN");
      assert.equal(error.status, 400);
      assert.equal(seen.calls, 0);
    },
  );
});

test("export: o progresso do render vira evento com estágio e percentual", async () => {
  await withExporter(
    {
      render: async (options) => {
        options.onProgress?.("capture", 50);
        return RESULT;
      },
    },
    async (exporter, _dir, events) => {
      await exporter.start({ preset: "draft", output: "a.mp4" });
      await exporter.idle();
      const progress = events.find((job) => job.stage === "capture" && job.percent === 50);
      assert.ok(progress, JSON.stringify(events));
      assert.equal(progress.status, "running");
      assert.equal(exporter.job()?.status, "done");
      assert.equal(exporter.job()?.result?.frames, 60);
    },
  );
});

test("export: falha do render vira failed com o payload de erro", async () => {
  await withExporter(
    {
      render: async () => {
        throw new Error("quebrou");
      },
    },
    async (exporter) => {
      await exporter.start({ preset: "draft", output: "a.mp4" });
      await exporter.idle();
      const job = exporter.job();
      assert.equal(job?.status, "failed");
      assert.ok(job?.error, "failed carrega o payload do erro");
    },
  );
});

test("export: abrir a pasta só vale com o job concluído e usa o caminho absoluto", async () => {
  const revealed: string[] = [];
  await withExporter(
    {
      render: async () => RESULT,
      reveal: async (file) => {
        revealed.push(file);
      },
    },
    async (exporter) => {
      const before = await rejection(exporter.reveal());
      assert.equal(before.code, "E_EXPORT_NOT_DONE");
      await exporter.start({ preset: "draft", output: "a.mp4" });
      await exporter.idle();
      await exporter.reveal();
      assert.equal(revealed.length, 1);
      assert.ok(isAbsolute(revealed[0] ?? ""));
      assert.match(revealed[0] ?? "", /a\.mp4$/);
    },
  );
});

test("export: destino existente sem overwrite é E_EXPORT_EXISTS; com overwrite segue", async () => {
  await withExporter({ render: async () => RESULT }, async (exporter, dir) => {
    await writeFile(join(dir, "a.mp4"), "x");
    const error = await rejection(exporter.start({ preset: "draft", output: "a.mp4" }));
    assert.equal(error.code, "E_EXPORT_EXISTS");
    assert.equal(error.status, 409);
    await exporter.start({ preset: "draft", output: "a.mp4", overwrite: true });
    await exporter.idle();
    assert.equal(exporter.job()?.status, "done");
  });
});

test("export: não substitui a mídia usada pela composição", async () => {
  let calls = 0;
  await withExporter({ render: async () => { calls++; return RESULT; } }, async (exporter, dir) => {
    const source = HTML.replace('<div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>', '<video data-clip-id="a" data-start="0" data-duration="1" src="origem.mp4"></video>');
    await writeFile(join(dir, "comp.html"), source);
    await writeFile(join(dir, "origem.mp4"), "mídia original");
    const error = await rejection(exporter.start({ preset: "draft", output: "origem.mp4", overwrite: true }));
    assert.equal(error.code, "E_EXPORT_OUTPUT_INVALID");
    await link(join(dir, "origem.mp4"), join(dir, "alias.mp4"));
    assert.equal((await rejection(exporter.start({ preset: "draft", output: "alias.mp4", overwrite: true }))).code, "E_EXPORT_OUTPUT_INVALID");
    const parent = HTML.replace('class="clip">Primeiro', 'class="clip" data-composition-src="filho.html">');
    await writeFile(join(dir, "filho.html"), source);
    await writeFile(join(dir, "comp.html"), parent);
    assert.equal((await rejection(exporter.start({ preset: "draft", output: "origem.mp4", overwrite: true }))).code, "E_EXPORT_OUTPUT_INVALID");
    assert.equal(calls, 0);
    assert.equal(await readFile(join(dir, "origem.mp4"), "utf8"), "mídia original");
    assert.equal(await readFile(join(dir, "comp.html"), "utf8"), parent);
  });
});

test("export: intervalo validado chega ao produtor e VRAM parcial é estrita", async () => {
  const calls: RenderOptions[] = [];
  await withExporter({ render: async (options) => { calls.push(options); return RESULT; } }, async (exporter) => {
    for (const frameRange of [null, { startFrame: -1, endFrame: 2 }, { startFrame: 2, endFrame: 2 }, { startFrame: 0.5, endFrame: 2 }]) {
      assert.equal((await rejection(exporter.start({ preset: "draft", output: "a.mp4", frameRange }))).code, "E_BODY_INVALID");
    }
    await exporter.start({ preset: "draft", output: "a.mp4", vram: true, frameRange: { startFrame: 3, endFrame: 8 } });
    await exporter.idle();
    assert.deepEqual(calls[0]?.frameRange, { startFrame: 3, endFrame: 8 });
    assert.equal(calls[0]?.strictVram, true);
    await exporter.start({ preset: "draft", output: "b.mp4", vram: true });
    await exporter.idle();
    assert.equal(calls[1]?.frameRange, undefined);
    assert.equal(calls[1]?.strictVram, true);
  });
});

test("export: informa o tamanho real do arquivo concluído", async () => {
  await withExporter({ render: async (options) => { await writeFile(options.outPath, Buffer.alloc(1234)); return RESULT; } }, async (exporter) => {
    await exporter.start({ preset: "draft", output: "tamanho.mp4" });
    await exporter.idle();
    assert.equal(exporter.job()?.result?.sizeBytes, 1234);
  });
});

test("export: leitura indisponível não inventa tamanho e gera aviso", async () => {
  await withExporter({ render: async () => RESULT }, async (exporter) => {
    await exporter.start({ preset: "draft", output: "ausente.mp4" });
    await exporter.idle();
    assert.equal(exporter.job()?.status, "done");
    assert.equal(exporter.job()?.result?.sizeBytes, null);
    assert.ok(exporter.job()?.warnings.some(w => w.includes("Não foi possível medir")));
  });
});

test("export: encerramento CEF não confirmado após cancelamento permanece failed", async () => {
  const started = Promise.withResolvers<void>();
  await withExporter({ render: (options) => new Promise((_resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("encerramento não confirmado; diretório de trabalho: C:\\temp\\work dir"), { code: "E_CEF_TERMINATION", workDir: "C:\\temp\\work dir" })), { once: true });
    started.resolve();
  }) }, async (exporter, _dir, events) => {
    await exporter.start({ preset: "draft", output: "a.mp4" });
    await started.promise;
    await exporter.cancel();
    assert.equal(exporter.job()?.status, "failed");
    assert.equal(exporter.job()?.error?.code, "E_CEF_TERMINATION");
    assert.equal(exporter.job()?.error?.workDir, "C:\\temp\\work dir");
    assert.equal(events.at(-1)?.status, "failed");
  });
});


test("API: cancelamento com encerramento CEF não confirmado informa diretório preservado", async () => {
  await withTempDir("ff-export-api-", async dir => {
    const entry = join(dir, "comp.html"), workDir = join(dir, "work dir");
    await mkdir(workDir); await writeFile(join(workDir, "marker"), "preservado"); await writeFile(entry, HTML);
    const studio = await startStudio({ entry, exportOptions: { resolveFfmpeg: async () => PAIR, guard: async () => {}, render: options => new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("encerramento não confirmado"), { code: "E_CEF_TERMINATION", workDir })), { once: true });
    }) } });
    try {
      const post = (path: string, body: unknown) => fetch(new URL(path, studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal((await post("api/export", { preset: "draft", output: "a.mp4" })).status, 202);
      assert.equal((await post("api/export/cancel", {})).status, 200);
      const { job } = await (await fetch(new URL("api/export", studio.url))).json() as { job: ExportJob };
      assert.equal(job.status, "failed"); assert.equal(job.error?.code, "E_CEF_TERMINATION");
      assert.match(job.error?.message ?? "", /encerramento não confirmado/); assert.equal(job.error?.workDir, workDir);
      assert.equal(await readFile(join(workDir, "marker"), "utf8"), "preservado");
    } finally { await studio.close(); }
  });
});


test("export: erro comum após cancelamento não é mascarado", async () => {
  const started = Promise.withResolvers<void>();
  await withExporter({ render: options => new Promise((_resolve, reject) => { options.signal?.addEventListener("abort", () => reject(new Error("falha real")), { once: true }); started.resolve(); }) }, async exporter => {
    await exporter.start({ preset: "draft", output: "a.mp4" }); await started.promise; await exporter.cancel();
    assert.equal(exporter.job()?.status, "failed"); assert.match(exporter.job()?.error?.message ?? "", /falha real/);
  });
});

test("export: abre somente arquivo concluído e informa quando foi removido", async () => {
  const opened: string[] = [];
  await withExporter({ render: async options => { await writeFile(options.outPath, "resultado"); return RESULT; }, open: async file => { opened.push(file); } }, async (exporter, dir) => {
    assert.equal((await rejection(exporter.open())).code, "E_EXPORT_NOT_DONE");
    await exporter.start({ preset: "draft", output: "revisão.mp4", vram: true, strictVram: true });
    await exporter.idle();
    await exporter.open();
    assert.deepEqual(opened, [join(dir, "revisão.mp4")]);
    const { unlink } = await import("node:fs/promises");
    await unlink(join(dir, "revisão.mp4"));
    assert.equal((await rejection(exporter.open())).code, "E_EXPORT_FILE_MISSING");
    assert.equal(opened.length, 1);
  });
});


test("revisão iPhone: exige aceite, compartilha reserva e cancela", async () => {
  let called = 0;
  const started = Promise.withResolvers<void>();
  await withExporter({ review: async options => { called++; started.resolve(); await new Promise<void>((_resolve, reject) => options.signal?.addEventListener("abort", () => reject(new DOMException("cancelado", "AbortError")), { once: true })); } }, async exporter => {
    assert.equal((await rejection(exporter.startReview({ input: "master.mp4", output: "copia.mp4", allowH264: false }))).code, "E_H264_NOT_OPTED_IN");
    assert.equal((await rejection(exporter.startReview({ input: "master.mp4", output: "master.mp4", allowH264: true }))).code, "E_REVIEW_DESTINATION");
    assert.equal(called, 0);
    await exporter.startReview({ input: "master.mp4", output: "copia.mp4", allowH264: true });
    await started.promise;
    assert.equal(exporter.job()?.kind, "review");
    assert.equal((await rejection(exporter.start({ preset: "draft", output: "out.mp4" }))).code, "E_EXPORT_BUSY");
    await exporter.cancel();
    assert.equal(exporter.job()?.status, "canceled");
    assert.equal(called, 1);
  });
});

test("API revisão iPhone: repassa caminhos e opt-in ao produtor simulado", async () => {
  await withTempDir("ff-review-api-", async dir => {
    const entry = join(dir, "comp.html"); await writeFile(entry, HTML);
    let received: Parameters<NonNullable<ExporterOptions["review"]>>[0] | undefined;
    const started = Promise.withResolvers<void>();
    const studio = await startStudio({ entry, exportOptions: { resolveFfmpeg: async () => PAIR, review: async options => { received = options; started.resolve(); } } });
    try {
      const post = (body: unknown) => fetch(new URL("api/export/iphone-review", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal((await post({ input: "master.mp4", output: "review.mp4" })).status, 400);
      assert.equal((await post({ input: "master.mp4", output: "review.mp4", allowH264: true })).status, 202);
      await started.promise;
      assert.equal(received?.input, join(dir, "master.mp4"));
      assert.equal(received?.output, join(dir, "review.mp4"));
      assert.equal(received?.allowH264, true);
    } finally { await studio.close(); }
  });
});

test("revisão: publicação vence cancelamento e close aguarda limpeza simulada", async () => {
  const published = Promise.withResolvers<void>(), cleanup = Promise.withResolvers<void>();
  await withExporter({ review: async options => {
    await writeFile(options.output, "publicado"); published.resolve(); await cleanup.promise;
  } }, async (exporter, dir, events) => {
    await exporter.startReview({ input: "master.mp4", output: "copia.mp4", allowH264: true });
    await published.promise;
    const cancel = exporter.cancel(); let closed = false;
    const close = exporter.close().then(() => { closed = true; });
    await Promise.resolve(); assert.equal(closed, false); assert.equal(exporter.job()?.status, "running");
    cleanup.resolve(); await Promise.all([cancel, close]);
    assert.equal(exporter.job()?.status, "done");
    assert.equal(await readFile(join(dir, "copia.mp4"), "utf8"), "publicado");
    assert.equal(events.some(job => job.status === "canceled"), false);
  });
});

test("revisão: limpeza falha após publicação mesmo com cancelamento", async () => {
  const published = Promise.withResolvers<void>(), cleanup = Promise.withResolvers<void>();
  await withExporter({ review: async options => {
    await writeFile(options.output, "publicado"); published.resolve(); await cleanup.promise;
    throw Object.assign(new AggregateError([new Error("limpeza")], "E_REVIEW_CLEANUP: limpeza falhou"), { published: true });
  } }, async (exporter, dir) => {
    await exporter.startReview({ input: "master.mp4", output: "copia.mp4", allowH264: true });
    await published.promise; const cancel = exporter.cancel(); cleanup.resolve(); await cancel;
    assert.equal(exporter.job()?.status, "failed"); assert.equal(exporter.job()?.published, true);
    assert.equal(exporter.job()?.output, join(dir, "copia.mp4"));
    assert.match(exporter.job()?.error?.message ?? "", /limpeza falhou/);
    assert.equal(await readFile(join(dir, "copia.mp4"), "utf8"), "publicado");
  });
});

test("revisão: valida caminhos antes de iniciar", async () => {
  await withExporter({ review: async () => assert.fail("não deve iniciar") }, async exporter => {
    for (const request of [{ input: "", output: "a.mp4" }, { input: "a\0.mp4", output: "b.mp4" }, { input: "a.mp4", output: "b\0.mp4" }])
      assert.equal((await rejection(exporter.startReview({ ...request, allowH264: true }))).code, "E_BODY_INVALID");
    for (const output of ["master.mp4", "comp.html", "saida.webm"])
      assert.equal((await rejection(exporter.startReview({ input: "master.mp4", output, allowH264: true }))).code, "E_REVIEW_DESTINATION");
  });
});
