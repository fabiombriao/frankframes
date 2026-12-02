// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { resolveFfmpeg } from "@frankframes/producer";
import { audioClipsFor } from "../../producer/src/preview-audio.ts";
import { mixAudio } from "../../producer/src/audio.ts";
import { trimClipStart } from "../../producer/src/edit.ts";
import { startStudio } from "../src/studio-server.ts";
import type { StudioServer } from "../src/studio-server.ts";
import { tempDir, withTempDir } from "../../../scripts/test-support/temp.ts";

const HTML = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>teste</title></head>
<body style="margin:0;background:#000">
<div data-composition-id="teste" data-width="640" data-height="360" data-fps="30" data-duration="2">
  <div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>
  <div data-clip-id="b" data-start="1" data-duration="1" class="clip">Segundo</div>
</div>
</body>
</html>
`;

type Reply = { status: number; json: Record<string, unknown> };

async function post(url: string, body: unknown): Promise<Reply> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

async function upload(server: StudioServer, name: string, body: Buffer, start = 0): Promise<Reply> {
  const response = await fetch(`${server.url}api/media?name=${encodeURIComponent(name)}&start=${start}`, { method: "POST", body: new Uint8Array(body) });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

async function withStudio(run: (server: StudioServer, dir: string, entry: string) => Promise<void>): Promise<void> {
  await withTempDir("ff-studio-test-", async (dir) => {
    const entry = join(dir, "comp.html");
    await writeFile(entry, HTML, "utf8");
    let server: StudioServer | undefined;
    try {
      server = await startStudio({ entry });
      await run(server, dir, entry);
    } finally {
      await server?.close();
    }
  });
}

test("estúdio desfaz, refaz, divide e recusa histórico velho", () =>
  withStudio(async (server, _dir, entry) => {
    const empty = (await (await fetch(`${server.url}api/history`)).json()) as { canUndo: boolean };
    assert.equal(empty.canUndo, false);

    const edited = await post(`${server.url}api/clips/a`, { attributes: { "data-duration": "0.5" } });
    assert.equal(edited.status, 200);
    assert.equal((edited.json.history as { undo: string }).undo, "editar a");
    const afterEdit = await readFile(entry, "utf8");

    const undone = await post(`${server.url}api/undo`, {});
    assert.equal(undone.status, 200);
    assert.equal(undone.json.changed, true);
    assert.equal(await readFile(entry, "utf8"), HTML, "desfazer volta ao arquivo original byte a byte");

    const redone = await post(`${server.url}api/redo`, {});
    assert.equal(redone.json.changed, true);
    assert.equal(await readFile(entry, "utf8"), afterEdit);

    const nothing = await post(`${server.url}api/redo`, {});
    assert.equal(nothing.json.changed, false, "refazer sem passo pendente não grava");

    const split = await post(`${server.url}api/clips/b/split`, { at: 1.25 });
    assert.equal(split.status, 200, JSON.stringify(split.json));
    const splitComposition = loadComposition(await readFile(entry, "utf8"));
    assert.equal(splitComposition.ok, true);
    const second = splitComposition.clips.find((clip) => clip.id === split.json.id);
    assert.ok(second !== undefined, "segunda metade existe");
    assert.equal(second.start, 1.25);
    assert.equal(second.end, 2);
    assert.equal(splitComposition.clips.find((clip) => clip.id === "b")?.end, 1.25);

    const outside = await post(`${server.url}api/clips/b/split`, { at: 1.9 });
    assert.equal(outside.status, 400);
    assert.equal(outside.json.code, "E_SPLIT_OUT_OF_RANGE");

    await post(`${server.url}api/undo`, {});
    assert.equal(await readFile(entry, "utf8"), afterEdit, "desfazer o corte devolve o clip inteiro");

    // Mudança feita fora do Studio: desfazer não pode atropelar.
    const external = afterEdit.replace("Segundo", "Editado fora");
    await writeFile(entry, external, "utf8");
    const stale = await post(`${server.url}api/undo`, {});
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, "E_HISTORY_STALE");
    assert.equal(await readFile(entry, "utf8"), external, "arquivo editado fora fica intacto");
    const cleared = (await (await fetch(`${server.url}api/history`)).json()) as { canUndo: boolean; canRedo: boolean };
    assert.deepEqual([cleared.canUndo, cleared.canRedo], [false, false]);
  }));

// PNG 1x1 transparente.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** WAV PCM mono 8 kHz: silêncio, ou um tom de 440 Hz quando `amplitude` > 0. */
function wav(seconds: number, amplitude = 0): Buffer {
  const rate = 8000;
  const samples = Math.round(rate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  if (amplitude > 0) for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * amplitude), 44 + i * 2);
  return buffer;
}

test("estúdio importa imagem para assets/, reaproveita cópia idêntica e serve no preview", () =>
  withStudio(async (server, dir, entry) => {
    await writeFile(join(dir, ".env"), "SEGREDO=1", "utf8");
    const first = await upload(server, "Logo Final ção.PNG", PNG, 0.5);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.src, "assets/Logo-Final-cao.png");
    assert.equal(first.json.kind, "img");
    assert.equal(first.json.duration, 3);
    assert.equal(first.json.reused, false);
    assert.deepEqual(await readFile(join(dir, "assets", "Logo-Final-cao.png")), PNG);

    const composition = loadComposition(await readFile(entry, "utf8"));
    assert.equal(composition.ok, true);
    const clip = composition.clips.find((item) => item.id === first.json.id);
    assert.ok(clip !== undefined);
    assert.equal(clip.start, 0.5);
    assert.equal(clip.mediaSrc, "assets/Logo-Final-cao.png");

    const again = await upload(server, "Logo Final ção.PNG", PNG);
    assert.equal(again.json.reused, true, "mesmo conteúdo reaproveita o arquivo");
    assert.equal(again.json.src, first.json.src);

    const different = await upload(server, "Logo Final ção.PNG", Buffer.concat([PNG, Buffer.from([0])]));
    assert.match(String(different.json.src), /^assets\/Logo-Final-cao-[0-9a-f]{8}\.png$/, "nome igual com conteúdo diferente não sobrescreve");

    const beforeInvalid = await readFile(entry, "utf8");
    const invalid = await upload(server, "invalida.png", Buffer.from("inválida"));
    assert.equal(invalid.json.code, "E_MEDIA_PROBE");
    assert.equal(await readFile(entry, "utf8"), beforeInvalid);
    await assert.rejects(readFile(join(dir, "assets", "invalida.png")));

    const unsupported = await upload(server, "planilha.xlsx", Buffer.from("x"));
    assert.equal(unsupported.status, 400);
    assert.equal(unsupported.json.code, "E_MEDIA_UNSUPPORTED");

    const emptyFile = await upload(server, "vazio.png", Buffer.alloc(0));
    assert.equal(emptyFile.status, 400);
    assert.equal(emptyFile.json.code, "E_MEDIA_EMPTY");

    const previewHtml = await (await fetch(`${server.url}preview`)).text();
    assert.ok(previewHtml.includes('<base href="/__ff_site/">'), "preview resolve caminhos relativos no projeto");
    const asset = await fetch(`${server.url}__ff_site/assets/Logo-Final-cao.png`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("content-type"), "image/png");
    assert.equal((await fetch(`${server.url}__ff_site/.env`)).status, 403, "arquivo oculto nunca é servido");

    const before = loadComposition(await readFile(entry, "utf8")).clips.length;
    const undone = await post(`${server.url}api/undo`, {});
    assert.equal(undone.status, 200);
    assert.equal(loadComposition(await readFile(entry, "utf8")).clips.length, before - 1, "desfazer remove só a última importação");
  }));

test("estúdio importa áudio medindo a duração com ffprobe", async (t) => {
  try {
    await resolveFfmpeg();
  } catch (error) {
    t.skip(`ffprobe indisponível: ${(error as Error).message}`);
    return;
  }
  await withStudio(async (server, dir, entry) => {
    const imported = await upload(server, "trilha.wav", wav(1.5), 0.25);
    assert.equal(imported.status, 200, JSON.stringify(imported.json));
    assert.equal(imported.json.kind, "audio");
    assert.ok(Math.abs(Number(imported.json.duration) - 1.5) < 0.01, `duração medida: ${String(imported.json.duration)}`);
    const clip = loadComposition(await readFile(entry, "utf8")).clips.find((item) => item.id === imported.json.id);
    assert.equal(clip?.tag, "audio");
    assert.equal(clip?.start, 0.25);

    const broken = await upload(server, "quebrado.mp3", Buffer.from("isto não é áudio"));
    assert.equal(broken.status, 400);
    assert.equal(broken.json.code, "E_MEDIA_PROBE");
    await assert.rejects(readFile(join(dir, "assets", "quebrado.mp3")), "arquivo ilegível não fica no projeto");
  });
});

const AUDIO_HTML = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>teste</title></head>
<body style="margin:0;background:#000">
<div data-composition-id="teste-audio" data-width="640" data-height="360" data-fps="30" data-duration="2">
  <audio data-clip-id="musica" src="assets/musica.wav" data-start="0" data-duration="1.5" data-volume="0.5"></audio>
</div>
</body>
</html>
`;

/** Estúdio com cache de áudio próprio: o teste nunca toca o cache do usuário. */
async function withAudioStudio(html: string, run: (server: StudioServer, dir: string) => Promise<void>): Promise<void> {
  await withTempDir("ff-studio-audio-", async (dir) => {
    await mkdir(join(dir, "assets"), { recursive: true });
    await writeFile(join(dir, "assets", "musica.wav"), wav(1.5, 12000)); // tom: loudnorm não mede silêncio
    const entry = join(dir, "comp.html");
    await writeFile(entry, html, "utf8");
    let server: StudioServer | undefined;
    try {
      server = await startStudio({ entry, audioCacheDir: join(dir, "cache-audio") });
      await run(server, dir);
    } finally {
      await server?.close();
    }
  });
}

test("estúdio injeta o mix do preview e serve o WAV pela chave", async (t) => {
  try {
    await resolveFfmpeg();
  } catch (error) {
    t.skip(`ffmpeg indisponível: ${(error as Error).message}`);
    return;
  }
  await withAudioStudio(AUDIO_HTML, async (server) => {
    const html = await (await fetch(`${server.url}preview`)).text();
    const match = /window\.__ffPreviewAudio=(\{[^;]*\});/.exec(html);
    assert.ok(match !== null, "o preview carrega a configuração de áudio");
    const config = JSON.parse(match[1]!.replaceAll("\u003c", "<")) as { src?: string; error?: string };
    assert.equal(config.error, undefined, config.error ?? "sem erro");
    assert.match(config.src ?? "", /^\/__ff_audio\/[0-9a-f]{64}\.wav$/);

    const response = await fetch(`${server.url}${config.src!.slice(1)}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "audio/wav");
    const body = Buffer.from(await response.arrayBuffer());
    assert.equal(body.subarray(0, 4).toString("latin1"), "RIFF");
    assert.equal(body.subarray(8, 12).toString("latin1"), "WAVE");
  });
});

test("estúdio sem faixa de áudio não injeta mix e recusa nomes fora da chave", () =>
  withStudio(async (server) => {
    const html = await (await fetch(`${server.url}preview`)).text();
    assert.ok(!html.includes("__ffPreviewAudio"), "sem áudio, sem runtime");
    for (const name of ["../x.wav", "..%2Fx.wav", "musica.wav", `${"a".repeat(64)}.mp3`, `${"A".repeat(64)}.wav`, `${"a".repeat(64)}.wav`]) {
      const response = await fetch(`${server.url}__ff_audio/${name}`);
      assert.equal(response.status, 404, `${name} → ${response.status}`);
    }
  }));

test("estúdio mostra falha do mix no preview sem derrubar o vídeo", async (t) => {
  try {
    await resolveFfmpeg();
  } catch (error) {
    t.skip(`ffmpeg indisponível: ${(error as Error).message}`);
    return;
  }
  await withAudioStudio(AUDIO_HTML.replace("assets/musica.wav", "assets/falta.wav"), async (server) => {
    const response = await fetch(`${server.url}preview`);
    assert.equal(response.status, 200, "o vídeo carrega mesmo com o áudio quebrado");
    const html = await response.text();
    assert.match(html, /E_PREVIEW_AUDIO: arquivo de áudio não encontrado: assets.{1,2}falta\.wav/); // o separador sai escapado no JSON
  });
});

// EDT-41: excluir clip sem mover o resto.
test("estúdio exclui um clip, não move o resto e desfaz byte a byte", () =>
  withStudio(async (server, _dir, entry) => {
    const chained = HTML.replace('data-clip-id="b" data-start="1"', 'data-clip-id="b" data-start="a"');
    await writeFile(entry, chained, "utf8");
    const before = loadComposition(chained).clips.map((clip) => [clip.id, clip.start]);

    const removed = await post(`${server.url}api/clips/a/delete`, {});
    assert.equal(removed.status, 200, JSON.stringify(removed.json));
    assert.equal(removed.json.id, "a");
    assert.equal((removed.json.history as { undo: string }).undo, "excluir a");
    const after = await readFile(entry, "utf8");
    assert.ok(!after.includes('data-clip-id="a"'), "a saiu do arquivo");
    const composition = loadComposition(after);
    assert.equal(composition.ok, true);
    assert.deepEqual(
      composition.clips.map((clip) => [clip.id, clip.start]),
      before.filter(([id]) => id !== "a"),
      "b continua no mesmo instante",
    );

    const undone = await post(`${server.url}api/undo`, {});
    assert.equal(undone.status, 200);
    assert.equal(await readFile(entry, "utf8"), chained, "desfazer restaura o arquivo byte a byte");

    const missing = await post(`${server.url}api/clips/zzz/delete`, {});
    assert.equal(missing.status, 400);
    assert.equal(missing.json.code, "E_CLIP_NOT_FOUND");
    assert.equal(await readFile(entry, "utf8"), chained, "falha não grava");
  }));

test("estúdio recusa excluir o único clip de uma raiz sem data-duration", async (t) => {
  const dir = await tempDir(t, "ff-studio-test-");
  const entry = join(dir, "solo.html");
  const solo = HTML.replace(' data-duration="2">', ">").replace(/\s*<div data-clip-id="b"[^<]*<\/div>/, "");
  assert.ok(!solo.includes('data-clip-id="b"') && !solo.includes('data-duration="2"'), "fixture preparada");
  await writeFile(entry, solo, "utf8");
  let server: StudioServer | undefined;
  try {
    server = await startStudio({ entry });
    const refused = await post(`${server.url}api/clips/a/delete`, {});
    assert.equal(refused.status, 400, JSON.stringify(refused.json));
    assert.equal(refused.json.code, "E_CONTRACT_INVALID");
    assert.equal(await readFile(entry, "utf8"), solo, "arquivo intacto");
  } finally {
    await server?.close();
  }
});

// EDT-42: aparar pela borda esquerda.
test("transição: aparo da entrada e da saída tem histórico", () =>
  withStudio(async (server, _dir, entry) => {
    const source = HTML.replace('data-duration="2">', 'data-duration="8">').replace(
      '<div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>',
      '<div data-clip-id="a" data-start="0" data-duration="4" class="clip">Primeiro</div>',
    ).replace('data-clip-id="b" data-start="1"', 'data-clip-id="b" data-start="a - 1" data-transition="empurrar"');
    await writeFile(entry, source, "utf8");
    const outgoing = await post(`${server.url}api/clips/a/trim`, { start: 3.5 });
    assert.equal(outgoing.status, 200, JSON.stringify(outgoing.json));
    const outgoingEdited = await readFile(entry, "utf8");
    assert.match(outgoingEdited, /data-transition-partner-trim-offset="0.5"/);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), outgoingEdited);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    const trimmed = await post(`${server.url}api/clips/b/trim`, { start: 3.5 });
    assert.equal(trimmed.status, 200, JSON.stringify(trimmed.json));
    const edited = await readFile(entry, "utf8");
    assert.match(edited, /data-transition-elapsed="0.5"/);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), edited);
  }));

test("estúdio apara o início de um vídeo, mantém o fim e desfaz byte a byte", () =>
  withStudio(async (server, _dir, entry) => {
    const media = HTML.replace(
      '<div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>',
      '<video data-clip-id="v" src="assets/v.mp4" data-start="1" data-duration="4" data-offset="0.5" data-playback-rate="2"></video>',
    ).replace('data-duration="2"', 'data-duration="6"').replace('data-clip-id="b" data-start="1"', 'data-clip-id="b" data-start="v"');
    assert.ok(media.includes('data-clip-id="v"') && media.includes('data-start="v"'), "fixture preparada");
    await writeFile(entry, media, "utf8");
    const before = loadComposition(media).clips;

    const trimmed = await post(`${server.url}api/clips/v/trim`, { start: 2 });
    assert.equal(trimmed.status, 200, JSON.stringify(trimmed.json));
    assert.equal(trimmed.json.id, "v");
    assert.equal(trimmed.json.duration, 6);
    assert.equal((trimmed.json.history as { undo: string }).undo, "aparar v");
    const after = await readFile(entry, "utf8");
    assert.ok(after.includes('data-start="2" data-duration="3" data-offset="2.5"'), after);
    const clips = new Map(loadComposition(after).clips.map((clip) => [clip.id, clip]));
    assert.equal(clips.get("v")!.start, 2);
    assert.equal(clips.get("v")!.end, 5);
    assert.equal(clips.get("b")!.start, before.find((clip) => clip.id === "b")!.start, "b continua onde estava");

    const undone = await post(`${server.url}api/undo`, {});
    assert.equal(undone.status, 200);
    assert.equal(await readFile(entry, "utf8"), media, "desfazer restaura o arquivo byte a byte");

    // Falhas não gravam e não entram no histórico.
    const early = await post(`${server.url}api/clips/v/trim`, { start: 0 });
    assert.equal(early.status, 400);
    assert.equal(early.json.code, "E_TRIM_OUT_OF_RANGE");
    const missing = await post(`${server.url}api/clips/zzz/trim`, { start: 1 });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.code, "E_CLIP_NOT_FOUND");
    const invalid = await post(`${server.url}api/clips/v/trim`, { start: "2" });
    assert.equal(invalid.status, 400);
    assert.equal(await readFile(entry, "utf8"), media, "falha não grava");
  }));

test("Studio apara dentro de fade simples e preserva histórico", () =>
  withStudio(async (server, _dir, entry) => {
    const source = '<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" src="source.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-fade-in="1" data-fade-out="1"></audio></main>';
    await writeFile(entry, source, "utf8");
    const result = await post(`${server.url}api/clips/a/trim`, {start:.75});
    assert.equal(result.status, 200, JSON.stringify(result.json));
    const saved = await readFile(entry, "utf8");
    const clip = loadComposition(saved).clips.find(item => item.id === "a")!;
    assert.deepEqual([clip.start, clip.end, clip.offset, clip.fadeElapsed, clip.fadeDuration, clip.fadeIn, clip.fadeOut], [.75, 4.5, .75, .25, 4, 1, 1]);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), saved);
  }));

test("Studio apara música com velocidade e automação mantendo janela e histórico", () =>
  withStudio(async (server, _dir, entry) => {
    const source = `<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" src="source.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-playback-rate="1.5" data-audio-role="music" data-fade-in="1" data-fade-out="1" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":4,"volume":0.9}]'></audio></main>`;
    await writeFile(entry, source, "utf8");
    const result = await post(`${server.url}api/clips/a/trim`, {start:.75});
    assert.equal(result.status, 200, JSON.stringify(result.json));
    const saved = await readFile(entry, "utf8");
    const clip = loadComposition(saved).clips.find(item => item.id === "a")!;
    assert.deepEqual([clip.start, clip.end, clip.offset, clip.fadeElapsed, clip.fadeDuration, clip.volumeElapsed, clip.volumeWindowDuration], [.75, 4.5, .875, .25, 4, .25, 4]);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200); assert.equal(await readFile(entry, "utf8"), source);
    assert.equal((await post(`${server.url}api/redo`, {})).status, 200); assert.equal(await readFile(entry, "utf8"), saved);
  }));

test("Studio apara fade com curva de velocidade e desfaz", () =>
  withStudio(async (server, _dir, entry) => {
    const source = `<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><audio data-clip-id="a" src="source.wav" data-start="0.5" data-duration="4" data-offset="0.5" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-in="1" data-fade-out="1"></audio></main>`;
    await writeFile(entry,source,"utf8");
    const response=await post(`${server.url}api/clips/a/trim`,{start:.75}); assert.equal(response.status,200,JSON.stringify(response.json));
    const edited=await readFile(entry,"utf8"), clip=loadComposition(edited).clips.find(item=>item.id==="a")!;
    assert.deepEqual([clip.fadeElapsed,clip.fadeDuration,clip.speedCurve?.elapsed,clip.offset],[.25,4,.25,.640625]);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
  }));

test("Studio ancora áudio invertido sem fade ao aparar e permite undo", () =>
  withStudio(async (server, _dir, entry) => {
    const source='<main data-composition-id="c" data-duration="3" data-fps="30"><audio data-clip-id="a" src="source.wav" data-duration="2" data-playback-rate="1.5" data-playback-reverse="true"></audio></main>';
    await writeFile(entry,source,"utf8");
    const result=await post(`${server.url}api/clips/a/trim`,{start:.4});assert.equal(result.status,200,JSON.stringify(result.json));
    const edited=await readFile(entry,"utf8"),clip=loadComposition(edited).clips[0]!;
    assert.deepEqual([clip.fadeElapsed,clip.fadeDuration,clip.offset],[.4,2,0]);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200);assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200);assert.equal(await readFile(entry,"utf8"),edited);
  }));

test("Studio altera papel de áudio acelerado aparado com histórico", () =>
  withStudio(async (server, _dir, entry) => {
    const source='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="3" data-offset="1" data-playback-rate="1.5"></video></main>';
    await writeFile(entry,source,"utf8");
    const trimmed=await post(`${server.url}api/clips/v/trim`,{start:.5}); assert.equal(trimmed.status,200,JSON.stringify(trimmed.json));
    const before=await readFile(entry,"utf8");
    const role=await post(`${server.url}api/clips/v`,{attributes:{"data-audio-role":"voice"}}); assert.equal(role.status,200,JSON.stringify(role.json));
    const edited=await readFile(entry,"utf8"),clip=loadComposition(edited).clips[0]!;
    assert.equal(clip.audioRole,"voice"); assert.deepEqual([clip.fadeElapsed,clip.fadeDuration],[.5,3]);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),before);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    const music=await post(`${server.url}api/clips/v`,{attributes:{"data-audio-role":"music","data-volume":"0.5"}}); assert.equal(music.status,200,JSON.stringify(music.json));
    const musicHtml=await readFile(entry,"utf8"),musicClip=loadComposition(musicHtml).clips[0]!;
    assert.equal(musicClip.audioRole,"music"); assert.equal(musicClip.volume,.5); assert.deepEqual([musicClip.fadeElapsed,musicClip.fadeDuration],[.5,3]);
    const remove=await post(`${server.url}api/clips/v`,{attributes:{"data-audio-role":null}}); assert.equal(remove.status,200,JSON.stringify(remove.json));
    assert.equal(loadComposition(await readFile(entry,"utf8")).clips[0]!.audioRole,undefined);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),musicHtml);
  }));

test("Studio recusa extensão insegura de áudio acelerado sem gravar", () =>
  withStudio(async (server, _dir, entry) => {
    const source='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3"><video data-clip-id="v" src="source.mp4" data-start="1" data-duration="2" data-offset="1" data-playback-rate="1.5"></video></main>';
    await writeFile(entry,source,"utf8");
    const response=await post(`${server.url}api/clips/v/trim`,{start:.5});
    assert.equal(response.status,400); assert.equal(response.json.code,"E_TRIM_UNSUPPORTED");
    assert.equal(await readFile(entry,"utf8"),source);
  }));

test("Studio estende vídeo preservando fase e histórico", () =>
  withStudio(async (server, _dir, entry) => {
    const source='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="3"><video data-clip-id="v" src="source.mp4" data-start="1" data-duration="2" data-offset="0.5" data-has-audio="false"></video></main>';
    await writeFile(entry,source,"utf8");
    const response=await post(`${server.url}api/clips/v/trim`,{start:29/30}); assert.equal(response.status,200,JSON.stringify(response.json));
    const edited=await readFile(entry,"utf8"),phase=loadComposition(edited).clips[0]!.videoPhase;
    assert.ok(phase && Math.abs(phase.elapsed+1/30)<1e-12 && phase.duration===2);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    const restored=await post(`${server.url}api/clips/v/trim`,{start:1}); assert.equal(restored.status,200,JSON.stringify(restored.json));
    assert.equal(loadComposition(await readFile(entry,"utf8")).clips[0]!.videoPhase,undefined);
  }));

test("Studio preserva fase em corte alinhado à timeline e permite undo e redo", () =>
  withStudio(async (server, _dir, entry) => {
    const source='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="2"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="2" data-offset="0.137" data-has-audio="false"></video></main>';
    await writeFile(entry,source,"utf8");
    const trimmed=await post(`${server.url}api/clips/v/trim`,{start:1/30}); assert.equal(trimmed.status,200,JSON.stringify(trimmed.json));
    const edited=await readFile(entry,"utf8"), phase=loadComposition(edited).clips[0]!.videoPhase;
    assert.ok(phase && Math.abs(phase.elapsed-1/30)<1e-12 && phase.duration===2);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200);
    const split=await post(`${server.url}api/clips/v/split`,{at:1/30}); assert.equal(split.status,200,JSON.stringify(split.json));
    const divided=await readFile(entry,"utf8"), clips=loadComposition(divided).clips.filter(clip=>clip.tag==='video');
    assert.equal(clips.length,2); assert.ok(clips.every(clip=>clip.videoPhase?.duration===2));
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),divided);
  }));

test("Studio preserva fase do aparo invertido fracionário com histórico", () =>
  withStudio(async (server, _dir, entry) => {
    const source='<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="4"><video data-clip-id="v" src="source.mp4" data-start="0" data-duration="4" data-offset="0.5" data-playback-rate="1.5" data-playback-reverse="true"></video></main>';
    await writeFile(entry,source,"utf8");
    const allowed=await post(`${server.url}api/clips/v/trim`,{start:.25}); assert.equal(allowed.status,200,JSON.stringify(allowed.json));
    const edited=await readFile(entry,"utf8");
    assert.deepEqual(loadComposition(edited).clips.find(clip=>clip.id==="v")!.videoPhase,{elapsed:.25,duration:4});
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    const endTrim=await post(`${server.url}api/clips/v`,{attributes:{"data-duration":"2.5"}});
    assert.equal(endTrim.status,200,JSON.stringify(endTrim.json));
    const shortened=await readFile(entry,"utf8");
    assert.equal(loadComposition(shortened).clips.find(clip=>clip.id==="v")!.offset,2.375);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),shortened);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    const restoredResponse=await post(`${server.url}api/clips/v/trim`,{start:0});
    assert.equal(restoredResponse.status,200,JSON.stringify(restoredResponse.json));
    const restored=await readFile(entry,"utf8");
    assert.equal(loadComposition(restored).clips.find(clip=>clip.id==="v")!.videoPhase,undefined);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),restored);
    const split=await post(`${server.url}api/clips/v/split`,{at:1}); assert.equal(split.status,200,JSON.stringify(split.json));
  }));

test("Studio apara fade invertido e preserva histórico", () =>
  withStudio(async (server, _dir, entry) => {
    const source=`<main data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="5"><video data-clip-id="v" src="source.mp4" data-start="0.5" data-duration="4" data-offset="0.5" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-playback-reverse="true" data-fade-in="1" data-fade-out="1"></video></main>`;
    await writeFile(entry,source,"utf8");
    const response=await post(`${server.url}api/clips/v/trim`,{start:.75}); assert.equal(response.status,200,JSON.stringify(response.json));
    const edited=await readFile(entry,"utf8"),clip=loadComposition(edited).clips.find(item=>item.id==="v")!;
    assert.deepEqual([clip.fadeElapsed,clip.fadeDuration,clip.offset,clip.reversePlayback],[.25,4,.5,true]);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),source);
    assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(entry,"utf8"),edited);
  }));

test("aparo repetido de keyframes visuais persiste e desfaz cada edição", () =>
  withStudio(async (server, _dir, entry) => {
    const source = HTML.replace('data-duration="2">', 'data-duration="4">').replace(
      '<div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>',
      `<div data-clip-id="a" data-start="0" data-duration="3" class="clip" data-keyframes='[{"time":0,"opacity":0},{"time":3,"opacity":1}]'><span data-keyframes='[{"time":0,"x":0},{"time":3,"x":30}]'>Primeiro</span></div>`,
    );
    await writeFile(entry, source, "utf8");
    assert.equal((await post(`${server.url}api/clips/a/trim`, { start: 0.5 })).status, 200);
    const first = await readFile(entry, "utf8");
    const second = await post(`${server.url}api/clips/a/trim`, { start: 1 });
    assert.equal(second.status, 200, JSON.stringify(second.json));
    const persisted = await readFile(entry, "utf8");
    const view = await (await fetch(`${server.url}api/composition`)).json() as { clips: { id: string; keyframes: { time: number }[]; descendantKeyframeTimes: number[] }[] };
    const visible = view.clips.find(clip => clip.id === "a")!;
    assert.deepEqual(visible.keyframes.map(point => point.time), [2]);
    assert.deepEqual(visible.descendantKeyframeTimes, [2]);
    const added = await post(`${server.url}api/clips/a/keyframes`, { op: "add", time: 0.5, prop: "opacity", value: 0.6 });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    assert.match(await readFile(entry, "utf8"), /"time":1.5,"opacity":0.6/);
    assert.equal((await post(`${server.url}api/clips/a/keyframes`, { op: "move", time: 0.5, to: 1 })).status, 200);
    assert.equal((await post(`${server.url}api/clips/a/keyframes`, { op: "edit", time: 1, prop: "opacity", value: 0.7, curve: "suave" })).status, 200);
    assert.equal((await post(`${server.url}api/clips/a/keyframes`, { op: "remove", time: 1 })).status, 200);
    for (let i = 0; i < 4; i++) assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), persisted);
    const reopened = loadComposition(persisted);
    assert.equal(reopened.ok, true, JSON.stringify(reopened.diagnostics));
    assert.equal(reopened.clips.find(clip => clip.id === "a")!.animationElapsed, 1);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), first);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), source);
  }));

// ---- EDT-43: copiar, colar e duplicar ----

test("estúdio cola no instante pedido, duplica no fim do original e desfaz cada passo", () =>
  withStudio(async (server, _dir, entry) => {
    const source = HTML.replace('data-duration="2">', 'data-duration="10">').replace(
      '<div data-clip-id="b" data-start="1" data-duration="1" class="clip">Segundo</div>',
      '<div data-clip-id="b" data-start="a" data-duration="1" class="clip" id="logo">Segundo</div>',
    );
    await writeFile(entry, source, "utf8");
    const before = new Map(loadComposition(source).clips.map((clip) => [clip.id, clip.start]));

    const pasted = await post(`${server.url}api/clips/a/paste`, { at: 5 });
    assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
    assert.equal(typeof pasted.json.id, "string");
    assert.deepEqual(pasted.json.warnings, []);
    assert.equal((pasted.json.history as { undo: string }).undo, "colar a");
    const afterPaste = await readFile(entry, "utf8");
    const pastedClip = loadComposition(afterPaste).clips.find((clip) => clip.id === pasted.json.id)!;
    assert.equal(pastedClip.start, 5);
    assert.equal(pastedClip.end, 6);

    const duplicated = await post(`${server.url}api/clips/b/duplicate`, {});
    assert.equal(duplicated.status, 200, JSON.stringify(duplicated.json));
    assert.deepEqual(duplicated.json.warnings, ["id HTML duplicado: logo"]);
    assert.equal((duplicated.json.history as { undo: string }).undo, "duplicar b");
    const afterDuplicate = await readFile(entry, "utf8");
    const composition = loadComposition(afterDuplicate);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const copy = composition.clips.find((clip) => clip.id === duplicated.json.id)!;
    assert.equal(copy.start, 2, "começa no fim do original");
    assert.equal(copy.end, 3);
    for (const [id, start] of before) {
      assert.equal(composition.clips.find((clip) => clip.id === id)!.start, start, `${id} não se move`);
    }

    const undoDuplicate = await post(`${server.url}api/undo`, {});
    assert.equal(undoDuplicate.status, 200);
    assert.equal(await readFile(entry, "utf8"), afterPaste, "desfazer duplicar volta ao arquivo anterior byte a byte");
    const undoPaste = await post(`${server.url}api/undo`, {});
    assert.equal(undoPaste.status, 200);
    assert.equal(await readFile(entry, "utf8"), source, "desfazer colar volta ao original byte a byte");
  }));

test("estúdio recusa colar clip que sumiu e início inválido, sem gravar", () =>
  withStudio(async (server, _dir, entry) => {
    const deleted = await post(`${server.url}api/clips/b/delete`, {});
    assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
    const afterDelete = await readFile(entry, "utf8");

    const gone = await post(`${server.url}api/clips/b/paste`, { at: 1 });
    assert.equal(gone.status, 400);
    assert.equal(gone.json.code, "E_CLIP_NOT_FOUND");
    assert.equal(gone.json.message, "o clip copiado não existe mais");

    const negative = await post(`${server.url}api/clips/a/paste`, { at: -1 });
    assert.equal(negative.status, 400);
    assert.equal(negative.json.code, "E_COPY_OUT_OF_RANGE");
    const missingAt = await post(`${server.url}api/clips/a/paste`, {});
    assert.equal(missingAt.status, 400);
    assert.equal(await readFile(entry, "utf8"), afterDelete, "falha não grava");
  }));

// EDT-45: waveform pelo servidor.
test("estúdio entrega a waveform de um clip com som e recusa o que não tem", async (t) => {
  try {
    await resolveFfmpeg();
  } catch (error) {
    t.skip(`ffmpeg indisponível: ${(error as Error).message}`);
    return;
  }
  const dir = await tempDir(t, "ff-studio-wave-");
  const entry = join(dir, "comp.html");
  let server: StudioServer | undefined;
  try {
    await writeFile(entry, HTML, "utf8");
    server = await startStudio({ entry, waveformCacheDir: join(dir, "cache-waveform") });
    const imported = await upload(server, "trilha.wav", wav(1, 12000));
    assert.equal(imported.status, 200, JSON.stringify(imported.json));

    const ok = await fetch(`${server.url}api/waveform/${String(imported.json.id)}`);
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { digest: string; peaksPerSecond: number; peaks: number[]; duration: number };
    assert.equal(body.peaksPerSecond, 100);
    assert.equal(body.peaks.length, 100);
    assert.ok(body.peaks.every((peak) => peak >= 0 && peak <= 255));
    assert.ok(Math.max(...body.peaks) > 80, "o tom aparece nos picos (12000 de 32767 ≈ 93)");
    assert.match(body.digest, /^[0-9a-f]{64}$/);

    const div = await fetch(`${server.url}api/waveform/a`);
    assert.equal(div.status, 400, "um <div> não tem waveform");
    assert.equal(((await div.json()) as { code: string }).code, "E_WAVEFORM_UNSUPPORTED");

    const missing = await fetch(`${server.url}api/waveform/nao-existe`);
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { code: string }).code, "E_CLIP_NOT_FOUND");

    // Caminho que sai da pasta da composição ou passa por segmento oculto nunca chega ao FFmpeg.
    for (const src of ["../fora.wav", ".segredo/trilha.wav", "https://exemplo.com/a.wav"]) {
      const audio = `  <audio data-clip-id="x" src="${src}" data-start="0" data-duration="1"></audio>\n`;
      await writeFile(entry, HTML.replace("</div>\n</body>", `${audio}</div>\n</body>`), "utf8");
      const response: Response = await fetch(`${server.url}api/waveform/x`);
      assert.equal(response.status, 400, `${src} → ${response.status}`);
      assert.equal(((await response.json()) as { code: string }).code, "E_WAVEFORM_UNSUPPORTED", src);
    }
  } finally {
    await server?.close();
  }
});

const LAYERED = HTML.replace(
  '<div data-clip-id="a" data-start="0" data-duration="1" class="clip">Primeiro</div>',
  '<div data-clip-id="a" data-start="0" data-duration="1" data-track="1" class="clip">Primeiro</div>',
);

test("estúdio grava faixa e início num PATCH só: um passo no histórico, um desfazer byte a byte (EDT-44)", () =>
  withStudio(async (server, _dir, entry) => {
    await writeFile(entry, LAYERED, "utf8");
    const moved = await post(`${server.url}api/clips/a`, { attributes: { "data-track": "3", "data-start": "0.5" } });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.equal((moved.json.history as { undo: string }).undo, "editar a");
    const clip = loadComposition(await readFile(entry, "utf8")).clips.find((item) => item.id === "a")!;
    assert.equal(clip.track, 3);
    assert.equal(clip.start, 0.5);

    const undone = await post(`${server.url}api/undo`, {});
    assert.equal(undone.status, 200);
    assert.equal(await readFile(entry, "utf8"), LAYERED, "um desfazer devolve faixa e início juntos");
    const history = (await (await fetch(`${server.url}api/history`)).json()) as { canUndo: boolean };
    assert.equal(history.canUndo, false, "só havia um passo");
  }));

test("clip de título novo nasce na faixa de cima e posicionado (EDT-44)", () =>
  withStudio(async (server, _dir, entry) => {
    await writeFile(entry, LAYERED, "utf8");
    const inserted = await post(`${server.url}api/clips`, { template: "text", start: 0, duration: 1 });
    assert.equal(inserted.status, 200, JSON.stringify(inserted.json));
    const source = await readFile(entry, "utf8");
    const clip = loadComposition(source).clips.find((item) => item.id === inserted.json.id)!;
    assert.equal(clip.track, 2, "uma acima da maior faixa visual (a está na 1)");
    assert.match(source, new RegExp(`data-clip-id="${String(inserted.json.id)}"[^>]*style="position:absolute`), "sem position o z-index não vale");
  }));

test("duplicar e colar mantêm a faixa do original (EDT-44)", () =>
  withStudio(async (server, _dir, entry) => {
    await writeFile(entry, LAYERED.replace('data-duration="2">', 'data-duration="10">'), "utf8");
    const duplicated = await post(`${server.url}api/clips/a/duplicate`, {});
    assert.equal(duplicated.status, 200, JSON.stringify(duplicated.json));
    const pasted = await post(`${server.url}api/clips/a/paste`, { at: 5 });
    assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
    const clips = loadComposition(await readFile(entry, "utf8")).clips;
    assert.equal(clips.find((item) => item.id === duplicated.json.id)!.track, 1);
    assert.equal(clips.find((item) => item.id === pasted.json.id)!.track, 1);
  }));

test("exportar (EDT-46): GET /api/export traz os padrões; contrato quebrado à mão bloqueia sem job", () =>
  withStudio(async (server, _dir, entry) => {
    const state = (await (await fetch(`${server.url}api/export`)).json()) as {
      job: unknown;
      defaults: { output: string; codecs: string[]; presets: string[] };
    };
    assert.equal(state.job, null);
    assert.match(state.defaults.output, /\.mp4$/);
    assert.deepEqual(state.defaults.presets, ["draft", "standard", "high"]);
    assert.ok(state.defaults.codecs.includes("av1") && state.defaults.codecs.includes("vp9"));

    await writeFile(entry, HTML.replace('data-start="0"', 'data-start="abc"'), "utf8");
    const blocked = await post(`${server.url}api/export`, { preset: "draft", output: "saida.mp4" });
    assert.equal(blocked.status, 400, JSON.stringify(blocked.json));
    assert.equal(blocked.json.code, "E_CONTRACT_INVALID");
    assert.ok(Array.isArray(blocked.json.diagnostics) && blocked.json.diagnostics.length > 0);
    const after = (await (await fetch(`${server.url}api/export`)).json()) as { job: unknown };
    assert.equal(after.job, null, "nenhum job nasce de um pedido recusado");

    const idle = await post(`${server.url}api/export/cancel`, {});
    assert.equal(idle.status, 409);
    assert.equal(idle.json.code, "E_EXPORT_IDLE");
  }));

// EDT-84: inspetor de Composição. A raiz é editada pelo motor de edição e entra no histórico.
type CompositionInfo = {
  duration: number | null;
  durationKind: string;
  contentEnd: number | null;
  width: number | null;
  height: number | null;
  fps: { num: number; den: number };
  diagnostics: Array<{ code: string; severity: string; clipId?: string }>;
};

const readComposition = async (server: StudioServer): Promise<CompositionInfo> =>
  (await (await fetch(`${server.url}api/composition`)).json()) as CompositionInfo;

test("POST /api/composition troca duração, largura, altura e fps; desfaz e refaz byte a byte (EDT-84)", () =>
  withStudio(async (server, _dir, entry) => {
    const before = await readComposition(server);
    assert.equal(before.durationKind, "authored");
    assert.equal(before.duration, 2);
    assert.equal(before.contentEnd, 2);
    assert.equal(before.width, 640);
    assert.equal(before.height, 360);

    const edited = await post(`${server.url}api/composition`, { duration: 8, width: 1280, height: 720, fps: "60" });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.equal(edited.json.duration, 8);
    assert.equal((edited.json.history as { undo: string }).undo, "editar composição");
    const afterEdit = await readFile(entry, "utf8");
    assert.ok(afterEdit.includes('data-duration="8"') && afterEdit.includes('data-width="1280"'));
    assert.ok(afterEdit.includes('data-height="720"') && afterEdit.includes('data-fps="60"'));
    assert.equal(loadComposition(afterEdit).ok, true);

    const after = await readComposition(server);
    assert.equal(after.duration, 8, "o preview passa a cobrir a duração nova");
    assert.deepEqual(after.fps, { num: 60, den: 1 });
    assert.equal(after.width, 1280);

    const undone = await post(`${server.url}api/undo`, {});
    assert.equal(undone.json.changed, true);
    assert.equal(await readFile(entry, "utf8"), HTML, "desfazer volta ao arquivo original byte a byte");
    const redone = await post(`${server.url}api/redo`, {});
    assert.equal(redone.json.changed, true);
    assert.equal(await readFile(entry, "utf8"), afterEdit, "refazer reaplica a edição");
  }));

test("POST /api/composition com duration null remove data-duration e a raiz passa a derivada (EDT-84)", () =>
  withStudio(async (server, _dir, entry) => {
    const edited = await post(`${server.url}api/composition`, { duration: null });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    const source = await readFile(entry, "utf8");
    const rootTag = /<div data-composition-id[^>]*>/.exec(source)?.[0] ?? "";
    assert.ok(rootTag !== "" && !rootTag.includes("data-duration"), `atributo deveria sair: ${rootTag}`);
    assert.ok(source.includes('data-clip-id="a" data-start="0" data-duration="1"'), "clips intactos");

    const info = await readComposition(server);
    assert.equal(info.durationKind, "derived");
    assert.equal(info.duration, 2);
    assert.equal(info.contentEnd, 2);

    await post(`${server.url}api/undo`, {});
    assert.equal(await readFile(entry, "utf8"), HTML);
  }));

test("POST /api/composition recusa contrato inválido com E_CONTRACT_INVALID sem gravar (EDT-84)", () =>
  withStudio(async (server, _dir, entry) => {
    for (const body of [{ duration: -3 }, { duration: 0 }, { width: 0 }, { height: 1.5 }, { fps: "abc" }, { fps: "0" }]) {
      const refused = await post(`${server.url}api/composition`, body);
      assert.equal(refused.status, 400, `${JSON.stringify(body)} => ${JSON.stringify(refused.json)}`);
      assert.equal(refused.json.code, "E_CONTRACT_INVALID", JSON.stringify(body));
      assert.ok(Array.isArray(refused.json.diagnostics), "diagnósticos do contrato junto");
      assert.equal(await readFile(entry, "utf8"), HTML, `${JSON.stringify(body)}: arquivo intacto`);
    }
    const history = (await (await fetch(`${server.url}api/history`)).json()) as { canUndo: boolean };
    assert.equal(history.canUndo, false, "recusa não entra no histórico");
  }));

test("POST /api/composition recusa corpo sem campo e tipo errado (EDT-84)", () =>
  withStudio(async (server, _dir, entry) => {
    const empty = await post(`${server.url}api/composition`, {});
    assert.equal(empty.status, 400);
    assert.equal(empty.json.code, "E_ATTRIBUTE_INVALID");
    const text = await post(`${server.url}api/composition`, { duration: "muito" });
    assert.equal(text.status, 400, JSON.stringify(text.json));
    const bool = await post(`${server.url}api/composition`, { fps: true });
    assert.equal(bool.status, 400, JSON.stringify(bool.json));
    assert.equal(bool.json.code, "E_BODY_INVALID");
    assert.equal(await readFile(entry, "utf8"), HTML, "arquivo intacto");
  }));

test("GET /api/composition entrega W_CLIP_PAST_END quando um clip passa do data-duration; subir o fim resolve (EDT-84)", () =>
  withStudio(async (server) => {
    await post(`${server.url}api/clips/b`, { attributes: { "data-duration": "9" } });
    const info = await readComposition(server);
    assert.equal(info.durationKind, "authored");
    assert.equal(info.duration, 2, "a raiz manda: o preview segue em 2 s");
    assert.equal(info.contentEnd, 10);
    const warning = info.diagnostics.find((d) => d.code === "W_CLIP_PAST_END");
    assert.ok(warning, JSON.stringify(info.diagnostics));
    assert.equal(warning.severity, "warning");
    assert.equal(warning.clipId, "b");

    const fixed = await post(`${server.url}api/composition`, { duration: 10 });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.json));
    const resolved = await readComposition(server);
    assert.equal(resolved.duration, 10);
    assert.equal(resolved.diagnostics.some((d) => d.code === "W_CLIP_PAST_END"), false);
  }));

test("o Studio serve composition.js como JavaScript (EDT-84)", () =>
  withStudio(async (server) => {
    const response = await fetch(`${server.url}composition.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/javascript/);
    assert.match(await response.text(), /export function compositionPatch/);
  }));


test("EDT-120: exclusão em lote é indivisível e undo restaura tudo", () =>
  withStudio(async (server, _dir, entry) => {
    const before = await readFile(entry, "utf8");
    const failed = await post(`${server.url}api/clips/delete-batch`, { ids: ["a", "ausente"] });
    assert.equal(failed.status, 400);
    assert.equal(await readFile(entry, "utf8"), before);
    const duplicate = await post(`${server.url}api/clips/delete-batch`, { ids: ["a", "a"] });
    assert.equal(duplicate.status, 400);
    assert.equal(await readFile(entry, "utf8"), before);
    const removed = await post(`${server.url}api/clips/delete-batch`, { ids: ["a", "b"] });
    assert.equal(removed.status, 200);
    const after = await readFile(entry, "utf8");
    assert.doesNotMatch(after, /data-clip-id="[ab]"/);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), before);
    assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), after);
  }));


test("biblioteca lista fontes, diagnostica ausência e desfaz inserção sem copiar", () =>
  withStudio(async (server, dir, entry) => {
    await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "assets", "foto.png"), PNG);
    const original = HTML.replace('</div>\n</body>', '<img data-clip-id="foto" src="assets/foto.png" data-start="0" data-duration="1"><img data-clip-id="ausente" src="assets/falta.png" data-start="0" data-duration="1"></div>\n</body>');
    await writeFile(entry, original);
    const items = await (await fetch(`${server.url}api/library`)).json() as {src:string; available:boolean}[];
    assert.equal(items.find(i => i.src === "assets/foto.png")?.available, true);
    assert.equal(items.find(i => i.src === "assets/falta.png")?.available, false);
    assert.equal((await fetch(`${server.url}api/library/preview?src=assets%2Ffoto.png`)).status, 200);
    const partial = await fetch(`${server.url}api/library/preview?src=assets%2Ffoto.png`, { headers: { range: "bytes=1-3" } });
    assert.equal(partial.status, 206);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), PNG.subarray(1, 4));
    assert.equal((await post(`${server.url}api/library/insert`, {src:"assets/falta.png", start:1})).status, 404);
    const inserted = await post(`${server.url}api/library/insert`, {src:"assets/foto.png", start:1});
    assert.equal(inserted.status, 200);
    assert.match(await readFile(entry, "utf8"), /src="assets\/foto.png" data-start="1" data-duration="3"/);
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.deepEqual(await readFile(join(dir, "assets", "foto.png")), PNG);
  }));

test("biblioteca descobre assets não referenciados e mantém caminhos distintos", () => withStudio(async (server, dir, entry) => {
  await mkdir(join(dir, "assets", "sub"), { recursive: true });
  await writeFile(join(dir, "assets", "foto.png"), "primeira");
  await writeFile(join(dir, "assets", "sub", "foto.png"), PNG);
  await writeFile(join(dir, "assets", "ignorar.txt"), "texto");
  const original = HTML.replace("</div>\n</body>", '<img src="assets/foto.png"><img src="assets/foto.png"></div>\n</body>');
  await writeFile(entry, original);
  const items = await (await fetch(`${server.url}api/library`)).json() as {src:string; available:boolean}[];
  assert.equal(items.filter(i => i.src === "assets/foto.png").length, 1);
  assert.equal(items.find(i => i.src === "assets/sub/foto.png")?.available, true);
  assert.equal(items.some(i => i.src.endsWith(".txt")), false);
  assert.equal((await fetch(`${server.url}api/library/preview?src=assets%2Fsub%2Ffoto.png`, { headers: { Range: "bytes=0-2" } })).status, 206);
  assert.equal((await post(`${server.url}api/library/insert`, {src:"assets/sub/foto.png", start:1})).status, 200);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), original);
}));

test("biblioteca serve intervalos, sufixos e arquivos vazios", () => withStudio(async (server, dir, entry) => {
  await writeFile(join(dir, "sample.png"), Buffer.from("abcdef"));
  await writeFile(join(dir, "empty.png"), Buffer.alloc(0));
  await writeFile(entry, HTML.replace("</div>\n</body>", '<img src="sample.png"><img src="empty.png"></div>\n</body>'));
  const url = `${server.url}api/library/preview?src=sample.png`;
  const suffix = await fetch(url, { headers: { Range: "bytes=-2" } });
  assert.equal(suffix.status, 206); assert.equal(await suffix.text(), "ef");
  assert.equal(suffix.headers.get("content-range"), "bytes 4-5/6");
  const part = await fetch(url, { headers: { Range: "bytes=1-3" } });
  assert.equal(await part.text(), "bcd");
  for (const range of ["bytes=9-", "bytes=3-1", "bytes=-0", "bytes=0-1,3-4"]) assert.equal((await fetch(url, { headers: { Range: range } })).status, 416);
  const empty = `${server.url}api/library/preview?src=empty.png`;
  assert.equal((await fetch(empty)).status, 200);
  assert.equal((await fetch(empty, { headers: { Range: "bytes=-1" } })).status, 416);
}));
import puppeteer from "puppeteer-core";
import { resolveChrome } from "@frankframes/engine";
import { symlink } from "node:fs/promises";
import { execFileSync } from "node:child_process";

test("biblioteca bloqueia caminho externo e symlink externo", async (t) => withStudio(async (server, dir, entry) => {
  const external = join(dir, "..", "ff-outside-library.png");
  await writeFile(external, PNG);
  try {
    try { await symlink(external, join(dir, "link.png"), "file"); } catch (error) { if (!["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; t.skip("sistema não permite criar symlink"); return; }
    await mkdir(join(dir, "assets"));
    await symlink(external, join(dir, "assets", "externo.png"), "file");
    await writeFile(entry, HTML.replace("</div>\n</body>", '<img src="../ff-outside-library.png"><img src="link.png"></div>\n</body>'));
    const items = await (await fetch(`${server.url}api/library`)).json() as {src:string}[];
    assert.equal(items.some(i => i.src === "assets/externo.png"), false);
    for (const src of ["../ff-outside-library.png", "link.png"]) {
      const response = await fetch(`${server.url}api/library/preview?src=${encodeURIComponent(src)}`);
      assert.equal(response.status, 404);
      assert.notEqual((await post(`${server.url}api/library/insert`, {src, start: 0})).status, 200);
    }
  } finally { const { unlink } = await import("node:fs/promises"); await unlink(external); }
}));

test("interface da biblioteca apresenta áudio e vídeo e insere sem copiar", async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  let ffmpeg: Awaited<ReturnType<typeof resolveFfmpeg>>;
  try { chrome = await resolveChrome(); ffmpeg = await resolveFfmpeg(); } catch (error) { t.skip(`dependência indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (server, dir, entry) => {
    execFileSync(ffmpeg.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=2:d=1", "-c:v", "libvpx", "-y", join(dir, "video.webm")]);
    await writeFile(join(dir, "audio.wav"), wav(1.5));
    const original = HTML.replace("</div>\n</body>", '<video src="video.webm" data-has-audio="false" data-start="0" data-duration="1"></video><audio src="audio.wav" data-start="0" data-duration="1"></audio></div>\n</body>');
    await writeFile(entry, original);
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox", "--disable-gpu"] });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(server.url); await page.click("#libraryButton");
      await page.waitForFunction(() => document.querySelectorAll("#librarySelect option").length === 2);
      await page.waitForSelector("#libraryPreview video");
      await page.type("#librarySearch", "AUDIO");
      assert.equal(await page.$$eval("#librarySelect option", options => options.length), 1);
      await page.select("#libraryType", "video");
      assert.equal(await page.$$eval("#librarySelect option", options => options.length), 0);
      assert.equal(await page.$eval("#libraryInsert", button => (button as HTMLButtonElement).disabled), true);
      await page.select("#libraryType", "");
      await page.$eval("#librarySearch", input => { (input as HTMLInputElement).value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.waitForSelector("#libraryPreview audio");
      assert.match(await page.$eval("#librarySelect", select => (select as HTMLSelectElement).selectedOptions[0]?.textContent ?? ""), /audio\.wav/);
      const videoOption = await page.$$eval("#librarySelect option", options => options.find(option => option.textContent?.includes("video.webm"))?.value);
      assert.ok(videoOption);
      await page.select("#librarySelect", videoOption);
      await page.waitForSelector("#libraryPreview video");
      await page.waitForFunction(() => (document.querySelector("#libraryPreview video") as HTMLVideoElement | null)?.readyState! >= 1);
      const videoBytes = await readFile(join(dir, "video.webm"));
      const range = await fetch(`${server.url}api/library/preview?src=video.webm`, { headers: { Range: "bytes=0-31" } });
      assert.equal(range.status, 206);
      assert.equal(range.headers.get("content-range"), `bytes 0-31/${videoBytes.length}`);
      assert.deepEqual(Buffer.from(await range.arrayBuffer()), videoBytes.subarray(0, 32));
      const audioOption = await page.$$eval("#librarySelect option", options => options.find(option => option.textContent?.includes("audio.wav"))?.value);
      assert.ok(audioOption);
      await page.select("#librarySelect", audioOption); await page.waitForSelector("#libraryPreview audio");
      await page.waitForFunction(() => (document.querySelector("#libraryPreview audio") as HTMLAudioElement | null)?.readyState! >= 1);
      await page.$eval("#libraryPreview audio", el => { (el as HTMLAudioElement).currentTime = 0.25; });
      await page.click("#libraryMarkIn");
      await page.$eval("#libraryPreview audio", el => { (el as HTMLAudioElement).currentTime = 1; });
      await page.click("#libraryMarkOut");
      await page.click("#libraryInsert"); await page.waitForFunction(() => document.querySelector("#libraryStatus")?.textContent?.includes("Fonte inserida"));
      assert.match(await readFile(entry, "utf8"), /src="audio.wav" data-start="0" data-duration="0.75" data-offset="0.25"/);
      assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), original);
      assert.deepEqual(await readFile(join(dir, "audio.wav")), wav(1.5));
    } finally { await browser.close(); }
  });
});

test("biblioteca preserva alteração externa durante medição", async () => {
  await withTempDir("ff-library-conflict-", async (dir) => {
    const entry = join(dir, "comp.html");
    const original = HTML.replace("</div>\n</body>", '<audio src="audio.wav" data-start="0" data-duration="1"></audio></div>\n</body>');
    await writeFile(entry, original);
    await writeFile(join(dir, "audio.wav"), wav(1));
    let entered!: () => void;
    let release!: () => void;
    const measuring = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const server = await startStudio({ entry, measureLibraryMedia: async () => { entered(); await gate; return 1; } });
    try {
      const pending = post(`${server.url}api/library/insert`, { src: "audio.wav", start: 1 });
      await measuring;
      const external = original.replace("Segundo", "Editado externamente");
      await writeFile(entry, external);
      release();
      const result = await pending;
      assert.equal(result.status, 409);
      assert.equal(result.json.code, "E_EDIT_CONFLICT");
      assert.equal(await readFile(entry, "utf8"), external);
    } finally { release(); await server.close(); }
  });
});

test("biblioteca recusa fonte alterada durante medição sem criar histórico", async () => {
  await withTempDir("ff-library-media-conflict-", async dir => {
    const entry = join(dir, "comp.html");
    const media = join(dir, "audio.wav");
    const original = HTML.replace("</div>\n</body>", '<audio src="audio.wav" data-start="0" data-duration="1"></audio></div>\n</body>');
    await writeFile(entry, original);
    const originalMedia = wav(1);
    await writeFile(media, originalMedia);
    let entered!: () => void, release!: () => void;
    const measuring = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const server = await startStudio({ entry, measureLibraryMedia: async () => { entered(); await gate; return 1; } });
    try {
      const pending = post(`${server.url}api/library/insert`, { src: "audio.wav", start: 1 });
      await measuring;
      const changed = Buffer.from(originalMedia); changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
      await writeFile(media, changed);
      release();
      const result = await pending;
      assert.equal(result.status, 409);
      assert.equal(result.json.code, "E_EDIT_CONFLICT");
      assert.equal(await readFile(entry, "utf8"), original);
      const history = await (await fetch(`${server.url}api/history`)).json() as { canUndo: boolean };
      assert.equal(history.canUndo, false);
      assert.deepEqual(await readFile(media), changed);
    } finally { release(); await server.close(); }
  });
});

test("relink de mídia preserva a composição, valida revisão e restringe fontes", () => withStudio(async (server, dir, entry) => {
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "assets", "nova.png"), PNG);
  await writeFile(join(dir, "assets", "invalida.png"), "inválida");
  await writeFile(join(dir, "assets", "audio.mp3"), "audio");
  const original = HTML.replace('</div>\n</body>', '<img data-clip-id="foto" src="assets/ausente.png" data-start="0" data-duration="1" class="x"></div>\n</body>');
  await writeFile(entry, original);
  const revision = (await (await fetch(`${server.url}api/composition`)).json() as {revision:string}).revision;
  const relink = (clipId: string, src: string, rev = revision) => post(`${server.url}api/library/relink`, { clipId, src, revision: rev });
  assert.equal((await relink("foto", "assets/nova.png", "antiga")).status, 409);
  for (const src of ["assets/audio.mp3", "assets/ausente.png", "../fora.png", "https://example.com/a.png"]) assert.notEqual((await relink("foto", src)).status, 200);
  assert.notEqual((await relink("a", "assets/nova.png")).status, 200);
  assert.equal((await relink("foto", "assets/invalida.png")).json.code, "E_MEDIA_PROBE");
  assert.equal(await readFile(entry, "utf8"), original);
  assert.equal((await relink("foto", "assets/nova.png")).status, 200);
  const changed = original.replace('src="assets/ausente.png"', 'src="assets/nova.png"');
  assert.equal(await readFile(entry, "utf8"), changed);
  assert.equal((await relink("foto", "assets/nova.png")).status, 409);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), original);
  assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), changed);
}));

test("relink persiste após reabrir e recusa destino por junction externo", () => withStudio(async (server, dir, entry) => {
  await withTempDir("ff-relink-outside-", async (outside) => {
    const { symlink } = await import("node:fs/promises");
    await mkdir(join(dir, "assets"));
    await writeFile(join(dir, "assets", "nova.png"), PNG);
    await writeFile(join(outside, "fora.png"), "fora");
    await symlink(outside, join(dir, "assets", "externo"), process.platform === "win32" ? "junction" : "dir");
    const original = HTML.replace('</div>\n</body>', '<img data-clip-id="foto" src="assets/externo/fora.png" data-start="0" data-duration="1"></div>\n</body>');
    await writeFile(entry, original);
    const revision = (await (await fetch(`${server.url}api/composition`)).json() as { revision: string }).revision;
    assert.notEqual((await post(`${server.url}api/library/relink`, {clipId:"foto", src:"assets/nova.png", revision})).status, 200);
    await writeFile(entry, original.replace('assets/externo/fora.png', 'assets/falta.png'));
    const current = (await (await fetch(`${server.url}api/composition`)).json() as { revision: string }).revision;
    assert.notEqual((await post(`${server.url}api/library/relink`, {clipId:"foto", src:"assets/externo/fora.png", revision:current})).status, 200);
    assert.equal((await post(`${server.url}api/library/relink`, {clipId:"foto", src:"assets/nova.png", revision:current})).status, 200);
    const reopened = await startStudio({ entry });
    try {
      const composition = await (await fetch(`${reopened.url}api/composition`)).json() as { clips: {id:string; mediaSrc:string}[] };
      assert.equal(composition.clips.find(c => c.id === "foto")?.mediaSrc, "assets/nova.png");
    } finally { await reopened.close(); }
  });
}));


test("relink encontra fonte em projeto movido", () => withStudio(async (_server, dir, entry) => {
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "assets", "nova.png"), PNG);
  const original = HTML.replace('</div>\n</body>', '<img data-clip-id="foto" src="assets/ausente.png" data-start="0" data-duration="1"></div>\n</body>');
  await writeFile(entry, original);
  await withTempDir("ff-moved-", async moved => {
    const { cp } = await import("node:fs/promises");
    await cp(dir, moved, { recursive: true });
    // O nome da composição é fornecido pelo fixture, não presumido.
    const { basename } = await import("node:path");
    const target = join(moved, basename(entry));
    const studio = await startStudio({ entry: target });
    try {
      const revision = (await (await fetch(`${studio.url}api/composition`)).json() as { revision: string }).revision;
      assert.equal((await post(`${studio.url}api/library/relink`, { clipId: "foto", src: "assets/nova.png", revision })).status, 200);
      assert.match(await readFile(target, "utf8"), /src="assets\/nova.png"/);
      assert.equal(await readFile(entry, "utf8"), original);
    } finally { await studio.close(); }
  });
}));

test("relink mede cobertura e protege revisão durante a medição", async () => {
  await withTempDir("ff-relink-duration-", async dir => {
    const entry = join(dir, "comp.html");
    await mkdir(join(dir, "assets"));
    for (const name of ["nova.mp4", "nova.mp3"]) await writeFile(join(dir, "assets", name), "media");
    const original = HTML.replace('</div>\n</body>', '<video data-clip-id="v" src="assets/velha.mp4" data-start="0" data-duration="1" data-offset="0.5" data-playback-rate="2"></video><audio data-clip-id="som" src="assets/velha.mp3" data-start="0" data-duration="1" data-offset="0.5" data-playback-rate="2"></audio></div>\n</body>');
    await writeFile(entry, original);
    let measured = 2.49;
    let mode = "normal";
    const server = await startStudio({ entry, measureLibraryMedia: async () => {
      if (mode === "fail") throw new Error("probe falhou");
      if (mode === "conflict") await writeFile(entry, original + "\n<!-- externo -->");
      if (mode === "media") await writeFile(join(dir, "assets", "nova.mp4"), "alterada");
      return measured;
    }});
    try {
      const revision = async () => ((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
      const relink = async (clipId: string, src: string) => post(`${server.url}api/library/relink`, {clipId, src, revision: await revision()});
      for (const [id, src] of [["v", "assets/nova.mp4"], ["som", "assets/nova.mp3"]]) {
        const short = await relink(id!, src!);
        assert.equal(short.json.code, "E_MEDIA_TOO_SHORT");
        assert.match(JSON.stringify(short.json), /2\.5/);
        assert.equal(await readFile(entry, "utf8"), original);
      }
      mode = "fail";
      assert.equal((await relink("v", "assets/nova.mp4")).json.code, "E_MEDIA_PROBE");
      mode = "normal"; measured = NaN;
      assert.equal((await relink("v", "assets/nova.mp4")).json.code, "E_MEDIA_PROBE");
      mode = "media"; measured = 2.5;
      assert.equal((await relink("v", "assets/nova.mp4")).json.code, "E_EDIT_CONFLICT");
      assert.equal(await readFile(entry, "utf8"), original);
      mode = "normal";
      measured = 2.499999;
      assert.equal((await relink("v", "assets/nova.mp4")).json.code, "E_MEDIA_TOO_SHORT");
      measured = 2.4999995;
      assert.equal((await relink("v", "assets/nova.mp4")).status, 200);
      assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
      assert.equal(await readFile(entry, "utf8"), original);
      mode = "conflict";
      assert.equal((await relink("v", "assets/nova.mp4")).json.code, "E_EDIT_CONFLICT");
      assert.equal(await readFile(entry, "utf8"), original + "\n<!-- externo -->");
    } finally { await server.close(); }
  });
});

test("relink recusa mídia curta para janela original de interpolação e estabilização", async () => {
  await withTempDir("ff-relink-window-",async dir=>{
    const entry=join(dir,"comp.html"); await mkdir(join(dir,"assets")); await writeFile(join(dir,"assets","nova.mp4"),"media");
    let measured=1.7;
    await writeFile(entry,'<main data-composition-id="c" data-duration="4"></main>');
    const server=await startStudio({entry,measureLibraryMedia:async()=>measured});
    try {
      for(const [effect,needed] of [['data-frame-interpolation="fast"',2],['data-video-stabilize="60"',2],['data-frame-interpolation="fast" data-playback-reverse="true"',1.75]] as const) {
        const source=`<main data-composition-id="c" data-duration="4"><video data-clip-id="v" src="assets/velha.mp4" data-start="0" data-duration="1" data-offset="1.125" data-playback-rate="0.5" data-fade-elapsed="0.25" data-fade-duration="2" data-has-audio="false" ${effect}></video></main>`;
        await writeFile(entry,source); measured=1.7;
        const revision=async()=>((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
        const relink=async()=>post(`${server.url}api/library/relink`,{clipId:'v',src:'assets/nova.mp4',revision:await revision()});
        const short=await relink(); assert.equal(short.json.code,'E_MEDIA_TOO_SHORT',effect); assert.equal(await readFile(entry,'utf8'),source);
        measured=needed; const accepted=await relink(); assert.equal(accepted.status,200,JSON.stringify(accepted.json));
        assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),source);
      }
    } finally {await server.close();}
  });
});

test("relink recusa mídia curta para janela original de áudio com fade", async () => {
  await withTempDir("ff-relink-audio-window-",async dir=>{
    const entry=join(dir,"comp.html"); await mkdir(join(dir,"assets"));
    for(const name of ['nova.mp3','nova.mp4']) await writeFile(join(dir,'assets',name),'media');
    await writeFile(entry,'<main data-composition-id="c" data-duration="4"></main>');
    let measured=1.7;
    const server=await startStudio({entry,measureLibraryMedia:async()=>measured});
    try {
      for(const [tag,attrs,short,needed] of [
        ['audio','data-offset="1.125" data-playback-rate="0.5" data-fade-elapsed="0.25" data-fade-duration="2"',1.7,2],
        ['video','data-offset="1.125" data-playback-rate="0.5" data-fade-elapsed="0.25" data-fade-duration="2"',1.7,2],
        ['audio','data-offset="1.125" data-playback-rate="0.5" data-fade-elapsed="0.25" data-fade-duration="2" data-playback-reverse="true"',1.7,1.75],
        ['audio','data-offset="0.1" data-fade-elapsed="0.5" data-fade-duration="2" data-fade-source-padding="true"',1.5,1.6],
        ['audio',`data-offset="1" data-speed-curve='{"elapsed":1,"points":[{"time":0,"rate":0.5},{"time":4,"rate":0.5}]}' data-fade-elapsed="0.25" data-fade-duration="2"`,2.4,2.5],
        ['audio',`data-offset="1" data-speed-curve='{"elapsed":1,"points":[{"time":0,"rate":0.5},{"time":4,"rate":0.5}]}' data-fade-elapsed="0.25" data-fade-duration="2" data-playback-reverse="true"`,1.9,2],
        ['audio',`data-offset="1" data-speed-curve='{"elapsed":1,"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-elapsed="0.25" data-fade-duration="2"`,6.2,6.25],
        ['audio',`data-offset="1" data-speed-curve='{"elapsed":1,"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-elapsed="0.25" data-fade-duration="2" data-playback-reverse="true"`,2.9,3],
      ] as const) {
        const ext=tag==='audio'?'mp3':'mp4';
        const source=`<main data-composition-id="c" data-duration="4"><${tag} data-clip-id="v" src="assets/velha.${ext}" data-start="0" data-duration="1" ${attrs}></${tag}></main>`;
        await writeFile(entry,source); measured=short;
        const revision=async()=>((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
        const relink=async()=>post(`${server.url}api/library/relink`,{clipId:'v',src:`assets/nova.${ext}`,revision:await revision()});
        const rejected=await relink(); assert.equal(rejected.json.code,'E_MEDIA_TOO_SHORT',`${tag} ${attrs}`); assert.equal(await readFile(entry,'utf8'),source);
        measured=needed; const accepted=await relink(); assert.equal(accepted.status,200,JSON.stringify(accepted.json));
        assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),source);
      }
    } finally {await server.close();}
  });
});

test("relink de áudio com fade usa medição real e preserva PCM", {timeout:30000}, async () => {
  await withTempDir("ff-relink-audio-real-",async dir=>{
    const entry=join(dir,"comp.html"),assets=join(dir,"assets"),pair=await resolveFfmpeg(); await mkdir(assets);
    await writeFile(join(assets,'antiga.wav'),wav(2,12000)); await writeFile(join(assets,'curta.wav'),wav(1.7,12000));
    const source='<main data-composition-id="c" data-duration="3"><audio data-clip-id="a" src="assets/antiga.wav" data-start="0" data-duration="1" data-offset="1.125" data-playback-rate="0.5" data-fade-in="0.5" data-fade-elapsed="0.25" data-fade-duration="2"></audio></main>';
    await writeFile(entry,source);
    const mix=async(html:string,name:string)=>{
      const composition=loadComposition(html),clips=audioClipsFor({composition,entryDir:dir,seconds:3}),outPath=join(dir,name);
      await mixAudio({ffmpeg:pair.ffmpeg,clips,totalSeconds:1,outPath,format:'wav',loudness:false}); return readFile(outPath);
    };
    const before=await mix(source,'before.wav'); await rename(join(assets,'antiga.wav'),join(assets,'completa.wav'));
    const server=await startStudio({entry,rememberProject:false});
    try {
      const revision=async()=>((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
      const relink=async(src:string)=>post(`${server.url}api/library/relink`,{clipId:'a',src,revision:await revision()});
      const short=await relink('assets/curta.wav'); assert.equal(short.json.code,'E_MEDIA_TOO_SHORT'); assert.equal(await readFile(entry,'utf8'),source);
      const accepted=await relink('assets/completa.wav'); assert.equal(accepted.status,200,JSON.stringify(accepted.json));
      const changed=await readFile(entry,'utf8'); assert.deepEqual(await mix(changed,'after.wav'),before);
      assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),source);
    } finally {await server.close();}
  });
});

test("relink de áudio com curva usa medição real e preserva PCM", {timeout:30000}, async () => {
  await withTempDir("ff-relink-curve-real-",async dir=>{
    const entry=join(dir,"comp.html"),assets=join(dir,"assets"),pair=await resolveFfmpeg(); await mkdir(assets);
    await writeFile(join(assets,'antiga.wav'),wav(6.25,12000)); await writeFile(join(assets,'curta.wav'),wav(6.2,12000));
    const source=`<main data-composition-id="c" data-duration="3"><audio data-clip-id="a" src="assets/antiga.wav" data-start="0" data-duration="1" data-offset="1" data-speed-curve='{"elapsed":1,"points":[{"time":0,"rate":0.5},{"time":4,"rate":2.5}]}' data-fade-elapsed="0.25" data-fade-duration="2"></audio></main>`;
    await writeFile(entry,source);
    const mix=async(html:string,name:string)=>{
      const composition=loadComposition(html),clips=audioClipsFor({composition,entryDir:dir,seconds:3}),outPath=join(dir,name);
      await mixAudio({ffmpeg:pair.ffmpeg,clips,totalSeconds:1,outPath,format:'wav',loudness:false}); return readFile(outPath);
    };
    const before=await mix(source,'before.wav'); await rename(join(assets,'antiga.wav'),join(assets,'completa.wav'));
    const server=await startStudio({entry,rememberProject:false});
    try {
      const revision=async()=>((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
      const relink=async(src:string)=>post(`${server.url}api/library/relink`,{clipId:'a',src,revision:await revision()});
      const short=await relink('assets/curta.wav'); assert.equal(short.json.code,'E_MEDIA_TOO_SHORT'); assert.equal(await readFile(entry,'utf8'),source);
      const accepted=await relink('assets/completa.wav'); assert.equal(accepted.status,200,JSON.stringify(accepted.json));
      assert.deepEqual(await mix(await readFile(entry,'utf8'),'after.wav'),before);
      assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),source);
    } finally {await server.close();}
  });
});

test("relink recusa primeira faixa de áudio curta mesmo com contêiner longo", {timeout:30000}, async () => {
  await withTempDir("ff-relink-multitrack-",async dir=>{
    const entry=join(dir,"comp.html"),assets=join(dir,"assets"),pair=await resolveFfmpeg(); await mkdir(assets);
    for(const [name,first,second] of [['curta.m4a',1,3],['completa.m4a',3,1]] as const) {
      execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i",`sine=frequency=440:duration=${first}`,"-f","lavfi","-i",`sine=frequency=880:duration=${second}`,"-map","0:a:0","-map","1:a:0","-c:a","aac","-y",join(assets,name)]);
    }
    const source='<main data-composition-id="c" data-duration="3"><audio data-clip-id="a" src="assets/antiga.m4a" data-start="0" data-duration="2"></audio></main>'; await writeFile(entry,source);
    const server=await startStudio({entry,rememberProject:false});
    try {
      const revision=async()=>((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
      const relink=async(src:string)=>post(`${server.url}api/library/relink`,{clipId:'a',src,revision:await revision()});
      const short=await relink('assets/curta.m4a'); assert.equal(short.json.code,'E_MEDIA_TOO_SHORT'); assert.equal(await readFile(entry,'utf8'),source);
      const accepted=await relink('assets/completa.m4a'); assert.equal(accepted.status,200,JSON.stringify(accepted.json));
      assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),source);
    } finally {await server.close();}
  });
});

test("fechar Studio espera requisição de mídia desconectada", async () => {
  await withTempDir("ff-studio-close-", async dir => {
    const entry = join(dir, "comp.html");
    await writeFile(entry, HTML.replace("</div>\n</body>", '<audio src="audio.wav" data-start="0" data-duration="1"></audio></div>\n</body>'));
    await writeFile(join(dir, "audio.wav"), wav(1));
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const server = await startStudio({ entry, measureLibraryMedia: async () => { entered.resolve(); await release.promise; return 1; } });
    const abort = new AbortController();
    const request = fetch(`${server.url}api/library/insert`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: "audio.wav", start: 1 }), signal: abort.signal }).catch(() => undefined);
    try {
      await entered.promise;
      abort.abort();
      let closed = false;
      const closing = server.close().then(() => { closed = true; });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(closed, false, "close deve esperar a sondagem iniciada");
      release.resolve();
      await closing;
    } finally { release.resolve(); await request; await server.close(); }
  });
});

test("export: caminho com NUL é recusado pela API sem criar job", () =>
  withStudio(async (server) => {
    const reply = await post(`${server.url}api/export`, { preset: "draft", output: "teste\u0000.mp4" });
    assert.equal(reply.status, 400);
    assert.equal(reply.json.code, "E_EXPORT_OUTPUT_INVALID");
    assert.match(String(reply.json.message), /caractere/i);
    assert.equal(((await (await fetch(`${server.url}api/export`)).json()) as {job: unknown}).job, null);
  }));

test("biblioteca insere trecho de áudio e valida limites", async () => {
  await withTempDir("ff-library-range-", async dir => {
    const entry = join(dir, "comp.html");
    await mkdir(join(dir, "assets")); await writeFile(entry, HTML);
    const audio = wav(2); await writeFile(join(dir, "assets", "audio.wav"), audio);
    const server = await startStudio({ entry, measureLibraryMedia: async () => 2 });
    try {
      for (const range of [{in: -1, out: 1}, {in: 1, out: 1}, {in: 0, out: 2.1}, {in: "0", out: 1}, {in: 1}]) {
        assert.equal((await post(`${server.url}api/library/insert`, {src: "assets/audio.wav", start: 0, ...range})).status, 400);
        assert.equal(await readFile(entry, "utf8"), HTML);
      }
      assert.equal((await post(`${server.url}api/library/insert`, {src: "assets/audio.wav", start: 0, in: 0.5, out: 2})).status, 200);
      const saved = await readFile(entry, "utf8");
      assert.match(saved, /data-duration="1.5"[^>]*data-offset="0.5"/);
      assert.equal((await post(`${server.url}api/undo`, {})).status, 200); assert.equal(await readFile(entry, "utf8"), HTML);
      assert.equal((await post(`${server.url}api/redo`, {})).status, 200); assert.equal(await readFile(entry, "utf8"), saved);
      assert.deepEqual(await readFile(join(dir, "assets", "audio.wav")), audio);
    } finally { await server.close(); }
    const reopened = await startStudio({entry}); try { assert.match(await readFile(entry, "utf8"), /data-offset="0.5"/); } finally { await reopened.close(); }
  });
});


test("separação de áudio respeita revisão e histórico", () => withStudio(async (server, dir, entry) => {
  const pair = await resolveFfmpeg();
  execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=size=32x32:rate=10:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=2[s0];sine=frequency=880:duration=2[s1];[s0][s1]concat=n=2:v=0:a=1", "-c:v", "ffv1", "-c:a", "pcm_s16le", "-y", join(dir, "video.mkv")]);
  execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=size=32x32:rate=10:duration=4", "-c:v", "ffv1", "-y", join(dir, "silent.mkv")]);
  const mediaBefore = await readFile(join(dir, "video.mkv"));
  const original = HTML.replace('<div data-clip-id="b" data-start="1" data-duration="1" class="clip">Segundo</div>', '<video data-clip-id="b" src="video.mkv" data-start="1" data-duration="1" data-offset="2"></video>');
  await writeFile(entry, original);
  const info = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
  const bad = await post(`${server.url}api/clips/b/extract-audio`, { revision: "velha" });
  assert.equal(bad.status, 409); assert.equal(await readFile(entry, "utf8"), original);
  const silent = original.replace("video.mkv", "silent.mkv");
  await writeFile(entry, silent);
  const silentInfo = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
  const noAudio = await post(`${server.url}api/clips/b/extract-audio`, { revision: silentInfo.revision });
  assert.equal(noAudio.status, 400); assert.equal(noAudio.json.code, "E_EXTRACT_AUDIO_NO_STREAM");
  assert.equal(await readFile(entry, "utf8"), silent);
  await writeFile(entry, original);
  const result = await post(`${server.url}api/clips/b/extract-audio`, { revision: info.revision });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  const saved = await readFile(entry, "utf8");
  assert.deepEqual(await readFile(join(dir, "video.mkv")), mediaBefore);
  const renderMix = async (html: string, name: string) => {
    const composition = loadComposition(html);
    const tracks = audioClipsFor({ composition, entryDir: dir, seconds: 2 });
    assert.equal(tracks.length, 1);
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: tracks, totalSeconds: 2, outPath, format: "wav", loudness: false });
    return readFile(outPath);
  };
  const before = await renderMix(original, "before.wav");
  const after = await renderMix(saved, "after.wav");
  assert.deepEqual(after, before, "PCM igual, sem duplicar o áudio");
  assert.notDeepEqual(before, await renderMix(original.replace('data-offset="2"', 'data-offset="0"'), "zero.wav"), "offset altera o áudio ouvido");
  const clips = loadComposition(saved).clips;
  assert.equal(clips.find(c => c.id === "b")?.hasAudio, false);
  assert.equal(clips.find(c => c.id === result.json.id)?.offset, 2);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), original);
  assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), saved);
  const fresh = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
  assert.equal((await post(`${server.url}api/clips/b/extract-audio`, { revision: fresh.revision })).status, 400);
  assert.equal(await readFile(entry, "utf8"), saved);
  for (const [index, attributes] of [
    `data-keyframes='[{"time":0,"volume":0.2,"opacity":0.4},{"time":1,"volume":0.9,"opacity":1}]'`,
    `data-volume-keyframes='[{"time":0,"volume":0.2},{"time":1,"volume":0.9}]'`,
  ].entries()) {
    const animated=original.replace('data-clip-id="b" src=',`data-clip-id="b" ${attributes} src=`);
    await writeFile(entry,animated);
    const revision=((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
    const separated=await post(`${server.url}api/clips/b/extract-audio`,{revision});
    assert.equal(separated.status,200,JSON.stringify(separated.json));
    const edited=await readFile(entry,'utf8');
    assert.deepEqual(await renderMix(edited,`automated-after-${index}.wav`),await renderMix(animated,`automated-before-${index}.wav`),'automação preservada sem voz duplicada');
    assert.deepEqual(loadComposition(edited).motion.b,loadComposition(animated).motion.b);
    assert.equal((await post(`${server.url}api/undo`,{})).status,200);assert.equal(await readFile(entry,'utf8'),animated);
  }
}));

test("relink rejeita contêiner sem faixa de áudio", {timeout: 60000}, async t => {
  const { execFileSync } = await import("node:child_process");
  let pair;
  try { pair = await resolveFfmpeg(); } catch { t.skip("FFmpeg indisponível"); return; }
  await withStudio(async (server, dir, entry) => {
    await mkdir(join(dir, "assets"));
    const file = join(dir, "assets", "sem-audio.mp3");
    execFileSync(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=10:d=2", "-an", "-c:v", "mpeg4", "-f", "mp4", "-y", file]);
    const original = HTML.replace('</div>\n</body>', '<audio data-clip-id="som" src="assets/ausente.mp3" data-start="0" data-duration="1"></audio></div>\n</body>');
    await writeFile(entry, original);
    const revision = ((await (await fetch(`${server.url}api/composition`)).json()) as {revision:string}).revision;
    const result = await post(`${server.url}api/library/relink`, {clipId:"som", src:"assets/sem-audio.mp3", revision});
    assert.equal(result.json.code, "E_MEDIA_PROBE");
    assert.match(String(result.json.message), /áudio/i);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal((await (await fetch(`${server.url}api/history`)).json() as {canUndo:boolean}).canUndo, false);
  });
});


test("EDT-127: SVG no upload, relink, undo e conflito", () => withStudio(async (server, dir, entry) => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
  const uploaded = await upload(server, "figura.svg", svg);
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), HTML);
  assert.deepEqual(await readFile(join(dir, "assets", "figura.svg")), svg);
  const bad = await upload(server, "invalida.svg", Buffer.from('<svg><rect></svg>'));
  assert.equal(bad.json.code, "E_MEDIA_PROBE");
  assert.equal(await readFile(entry, "utf8"), HTML);
  const original = HTML.replace('</div>\n</body>', '<img data-clip-id="foto" src="assets/ausente.svg" data-start="0" data-duration="1"></div>\n</body>');
  await writeFile(entry, original);
  const revision = (await (await fetch(`${server.url}api/composition`)).json() as { revision: string }).revision;
  const relink = (rev = revision) => post(`${server.url}api/library/relink`, { clipId: "foto", src: "assets/figura.svg", revision: rev });
  assert.equal((await relink("antiga")).status, 409);
  assert.equal(await readFile(entry, "utf8"), original);
  const result = await relink();
  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), original);
  assert.deepEqual(await readFile(join(dir, "assets", "figura.svg")), svg);
}));


test("snapshot conserva o clip após edição e exclusão e colagem é reversível", () =>
  withStudio(async (server, _dir, entry) => {
    const source = '<html><body><div data-composition-id="main" data-width="1920" data-height="1080" data-duration="10"><div data-clip-id="a" data-start="0" data-duration="1" style="color:red">Antes</div></div></body></html>';
    await writeFile(entry, source, "utf8");
    const copied = await post(`${server.url}api/clipboard/a/copy`, {});
    assert.equal(copied.status, 200, JSON.stringify(copied.json));
    await writeFile(entry, source.replace("Antes", "Depois"), "utf8");
    const deleted = await post(`${server.url}api/clips/a/delete`, {});
    assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
    const beforePaste = await readFile(entry, "utf8");
    const pasted = await post(`${server.url}api/clipboard/paste`, { at: 4, token: copied.json.token });
    assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
    const after = await readFile(entry, "utf8");
    assert.match(after, />Antes<\/div>/);
    assert.doesNotMatch(after, />Depois<\/div>/);
    assert.notEqual(pasted.json.id, "a");
    assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
    assert.equal(await readFile(entry, "utf8"), beforePaste);
  }));

for (const tag of ['audio','video'] as const) test(`snapshot de ${tag} conserva offset e velocidade anteriores`, () => withStudio(async (server, _dir, entry) => {
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><${tag} data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-playback-rate="1.5" data-volume="0.5" src="source.mp4"></${tag}></main>`;
  await writeFile(entry,source);
  const copy=await post(`${server.url}api/clipboard/a/copy`,{});assert.equal(copy.status,200);assert.equal(copy.json.mode,'snapshot');
  const changed=source.replace('data-offset="1"','data-offset="3"').replace('data-playback-rate="1.5"','data-playback-rate="2"');
  await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copy.json.token});assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const after=await readFile(entry,'utf8'), clips=loadComposition(after).clips;
  const original=clips.find(clip=>clip.id==='a'),duplicated=clips.find(clip=>clip.id===pasted.json.id);
  assert.deepEqual([original?.offset,original?.playbackRate],[3,2]);assert.deepEqual([duplicated?.offset,duplicated?.playbackRate,duplicated?.mediaSrc,duplicated?.start],[1,1.5,'source.mp4',4]);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200);assert.equal(await readFile(entry,'utf8'),changed);
}));

for (const tag of ['audio','video'] as const) test(`snapshot de ${tag} conserva opção de tom ao mudar o original`, () => withStudio(async (server, _dir, entry) => {
  const source=`<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><${tag} data-clip-id="a" data-start="0" data-duration="2" data-playback-rate="1.5" data-preserve-pitch="false" src="source.mp4"></${tag}></main>`;
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('data-preserve-pitch="false"','data-preserve-pitch="true"'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  assert.equal(clips.find(item=>item.id==='a')?.preservePitch,true);
  assert.equal(clips.find(item=>item.id===pasted.json.id)?.preservePitch,false);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

for (const tag of ['audio','video'] as const) test(`snapshot de ${tag} conserva curva de velocidade ao mudar o original`, () => withStudio(async (server, _dir, entry) => {
  const curve='{"points":[{"time":0,"rate":0.5},{"time":2,"rate":2}]}';
  const source=`<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><${tag} data-clip-id="a" data-start="0" data-duration="2" data-speed-curve='${curve}' src="source.mp4"></${tag}></main>`;
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('"rate":0.5','"rate":1'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  assert.equal(clips.find(item=>item.id==='a')?.speedCurve?.points[0]?.rate,1);
  assert.equal(clips.find(item=>item.id===pasted.json.id)?.speedCurve?.points[0]?.rate,0.5);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

for (const tag of ['audio','video'] as const) test(`snapshot de ${tag} conserva reprodução invertida ao mudar o original`, () => withStudio(async (server, _dir, entry) => {
  const source=`<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><${tag} data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-playback-reverse="true" src="source.mp4"></${tag}></main>`;
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace(' data-playback-reverse="true"',''); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  assert.equal(clips.find(item=>item.id==='a')?.reversePlayback,undefined);
  assert.equal(clips.find(item=>item.id===pasted.json.id)?.reversePlayback,true);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

test("snapshot de vídeo invertido aparado conserva fase visual", () => withStudio(async (server, _dir, entry) => {
  const base='<main data-composition-id="c" data-duration="10" data-fps="30"><video data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-playback-reverse="true" data-has-audio="false" src="source.mp4"></video></main>';
  const source=trimClipStart(base,{clipId:'a',start:0.25}); await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('data-video-phase-duration="2"','data-video-phase-duration="2.2"'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  assert.deepEqual(clips.find(item=>item.id==='a')?.videoPhase,{elapsed:0.25,duration:2.2});
  assert.deepEqual(clips.find(item=>item.id===pasted.json.id)?.videoPhase,{elapsed:0.25,duration:2});
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

test("snapshot de vídeo conserva redução de ruído ao mudar o original", () => withStudio(async (server, _dir, entry) => {
  const source='<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-video-denoise="4" src="source.mp4"></video></main>';
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('data-video-denoise="4"','data-video-denoise="0"'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  assert.equal(clips.find(item=>item.id==='a')?.videoDenoise,undefined);
  assert.equal(clips.find(item=>item.id===pasted.json.id)?.videoDenoise,4);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

test("snapshot de vídeo conserva remoção de fundo ao mudar o original", () => withStudio(async (server, _dir, entry) => {
  const source='<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-video-matte="80" src="source.mp4"></video></main>';
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('data-video-matte="80"','data-video-matte="0"'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  assert.equal(clips.find(item=>item.id==='a')?.videoMatte,undefined);
  assert.equal(clips.find(item=>item.id===pasted.json.id)?.videoMatte,80);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

test("snapshot preserva correção de cor interna e recusa LUT ausente ou inválida", () => withStudio(async (server, dir, entry) => {
  const grade='{"contrast":0.3,"temperature":0.2}';
  const source=`<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-video-grade='${grade}' src="source.mp4"></video></main>`;
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('"contrast":0.3','"contrast":0.8'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  assert.equal(clips.find(item=>item.id==='a')?.videoGrade?.contrast,0.8);
  assert.equal(clips.find(item=>item.id===pasted.json.id)?.videoGrade?.contrast,0.3);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
  const withLut=source.replace(grade,'{"lut":{"src":"assets/look.cube"}}'); await writeFile(entry,withLut);
  const lut=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(lut.json.mode,'reference');
  await mkdir(join(dir,'assets')); await writeFile(join(dir,'assets','look.cube'),'LUT_3D_SIZE 2\n0 0 0\n');
  const invalid=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(invalid.json.mode,'reference'); assert.equal(await readFile(entry,'utf8'),withLut);
}));

test("snapshot captura LUT independente com desfazer e refazer", () => withStudio(async (server, dir, entry) => {
  const lut='LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  const modified=lut.replace('1 1 1\n','0.5 0.5 0.5\n');
  await mkdir(join(dir,'assets')); await writeFile(join(dir,'assets','look.cube'),lut);
  const source=`<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-video-grade='{"lut":{"src":"assets/look.cube"}}' src="source.mp4"></video></main>`;
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  await writeFile(join(dir,'assets','look.cube'),modified);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  const path=clips.find(item=>item.id===pasted.json.id)?.videoGrade?.lut?.src;
  assert.ok(path && path!=='assets/look.cube'); assert.equal(await readFile(join(dir,path),'utf8'),lut);
  assert.equal(await readFile(join(dir,'assets','look.cube'),'utf8'),modified);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),source);
  await assert.rejects(readFile(join(dir,path),'utf8'),{code:'ENOENT'});
  assert.equal((await post(`${server.url}api/redo`,{})).status,200); assert.equal(await readFile(join(dir,path),'utf8'),lut);
  const reopened=await startStudio({entry,rememberProject:false});
  try {
    assert.equal((await post(`${reopened.url}api/undo`,{})).status,200);
    assert.equal(await readFile(entry,'utf8'),source); await assert.rejects(readFile(join(dir,path),'utf8'),{code:'ENOENT'});
    assert.equal((await post(`${reopened.url}api/redo`,{})).status,200); assert.equal(await readFile(join(dir,path),'utf8'),lut);
  } finally {await reopened.close();}
}));

test("snapshot de LUT respeita edição externa ao desfazer", () => withStudio(async (server, dir, entry) => {
  const lut='LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  await mkdir(join(dir,'assets')); await writeFile(join(dir,'assets','look.cube'),lut);
  const source=`<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-video-grade='{"lut":{"src":"assets/look.cube"}}' src="source.mp4"></video></main>`; await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const saved=await readFile(entry,'utf8'),path=loadComposition(saved).clips.find(item=>item.id===pasted.json.id)?.videoGrade?.lut?.src; assert.ok(path);
  const changed=lut+'# alterado externamente\n'; await writeFile(join(dir,path),changed);
  const undo=await post(`${server.url}api/undo`,{}); assert.equal(undo.status,409,JSON.stringify(undo.json));
  assert.equal(await readFile(entry,'utf8'),saved); assert.equal(await readFile(join(dir,path),'utf8'),changed);
}));

test("snapshot de grupo preserva LUT capturada em arquivo independente", () => withStudio(async (server, dir, entry) => {
  const lut='LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
  await mkdir(join(dir,'assets')); await writeFile(join(dir,'assets','look.cube'),lut);
  const source=`<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="2" data-video-grade='{"lut":{"src":"assets/look.cube"}}' src="source.mp4"></video><video data-clip-id="b" data-ff-link-group="g" data-start="0" data-duration="2" data-video-grade='{"lut":{"src":"assets/look.cube"}}' src="source.mp4"></video></main>`; await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot'); assert.equal(copied.json.count,2);
  await writeFile(join(dir,'assets','look.cube'),lut+'# alterada\n');
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const ids=pasted.json.ids as string[],clips=loadComposition(await readFile(entry,'utf8')).clips;
  const paths=ids.map(id=>clips.find(item=>item.id===id)?.videoGrade?.lut?.src);
  assert.equal(paths.length,2); assert.ok(paths[0] && paths[0]!=='assets/look.cube'); assert.equal(paths[0],paths[1]);
  assert.equal(await readFile(join(dir,paths[0]!), 'utf8'),lut);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),source);
  await assert.rejects(readFile(join(dir,paths[0]!), 'utf8'),{code:'ENOENT'});
}));

test("snapshot de vídeo estabilizado conserva janela após alteração do original", () => withStudio(async (server, _dir, entry) => {
  const base='<main data-composition-id="c" data-duration="10" data-fps="30"><video data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-video-stabilize="60" src="source.mp4"></video></main>';
  const source=trimClipStart(base,{clipId:'a',start:.25}); await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('data-video-stabilize="60"','data-video-stabilize="0"'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  const original=clips.find(item=>item.id==='a'),duplicate=clips.find(item=>item.id===pasted.json.id);
  assert.equal(original?.videoStabilize,undefined); assert.equal(duplicate?.videoStabilize,60);
  assert.deepEqual([duplicate?.fadeElapsed,duplicate?.fadeDuration,duplicate?.videoPhase],[.25,2,{elapsed:.25,duration:2}]);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

test("snapshot de vídeo interpolado conserva janela após alteração do original", () => withStudio(async (server, _dir, entry) => {
  const base='<main data-composition-id="c" data-duration="10" data-fps="30"><video data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-playback-rate="0.5" data-frame-interpolation="fast" src="source.mp4"></video></main>';
  const source=trimClipStart(base,{clipId:'a',start:.25}); await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace(' data-frame-interpolation="fast"',''); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips;
  const original=clips.find(item=>item.id==='a'),duplicate=clips.find(item=>item.id===pasted.json.id);
  assert.equal(original?.frameInterpolation,undefined); assert.equal(duplicate?.frameInterpolation,'fast');
  assert.deepEqual([duplicate?.offset,duplicate?.playbackRate,duplicate?.fadeElapsed,duplicate?.fadeDuration],[1.125,.5,.25,2]);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

for(const feature of ['congelamento','máscara'] as const) test(`snapshot preserva ${feature} de vídeo`, () => withStudio(async (server, _dir, entry) => {
  const attrs=feature==='congelamento' ? 'data-freeze-frame="true"' : `data-video-overlay='{"rect":[0.2,0.2,0.6,0.6],"opacity":0.7,"mask":{"shape":"ellipse","rect":[0.1,0.1,0.8,0.8],"feather":0.2}}'`;
  const source=`<main data-composition-id="c" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-offset="1" ${attrs} src="source.mp4"></video></main>`;
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace(` ${attrs}`,''); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const clips=loadComposition(await readFile(entry,'utf8')).clips,original=clips.find(item=>item.id==='a'),duplicate=clips.find(item=>item.id===pasted.json.id);
  if(feature==='congelamento'){assert.equal(original?.freezeFrame,undefined);assert.equal(duplicate?.freezeFrame,true);assert.equal(duplicate?.hasAudio,false);}
  else {assert.equal(original?.videoOverlay,undefined);assert.deepEqual(duplicate?.videoOverlay,{rect:[0.2,0.2,0.6,0.6],opacity:0.7,mask:{shape:'ellipse',rect:[0.1,0.1,0.8,0.8],feather:0.2}});}
  assert.equal((await post(`${server.url}api/undo`,{})).status,200); assert.equal(await readFile(entry,'utf8'),changed);
}));

test("snapshot mantém o som ao desativar preservação de tom", () => withStudio(async (server, dir, entry) => {
  const pair=await resolveFfmpeg();
  execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=4","-y",join(dir,"source.wav")]);
  const source='<main data-composition-id="c" data-duration="10"><audio data-clip-id="a" data-start="0" data-duration="2" data-playback-rate="1.5" data-preserve-pitch="false" src="source.wav"></audio></main>';
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('data-preserve-pitch="false"','data-preserve-pitch="true"'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const render=async(html:string,name:string)=>{
    const composition=loadComposition(html),clips=audioClipsFor({composition,entryDir:dir,seconds:10}),outPath=join(dir,name);
    await mixAudio({ffmpeg:pair.ffmpeg,clips,totalSeconds:2,startSeconds:4,fullSeconds:10,outPath,format:'wav',loudness:false});
    return readFile(outPath);
  };
  const actual=await render(await readFile(entry,'utf8'),'copied.wav');
  const expected=await render(source.replace('data-start="0"','data-start="4"'),'expected.wav');
  const control=await render(changed.replace('data-start="0"','data-start="4"'),'control.wav');
  assert.deepEqual(actual,expected); assert.notDeepEqual(actual,control);
}));

test("snapshot mantém o áudio da curva de velocidade", () => withStudio(async (server, dir, entry) => {
  const pair=await resolveFfmpeg();
  execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=4","-y",join(dir,"source.wav")]);
  const source=`<main data-composition-id="c" data-duration="10"><audio data-clip-id="a" data-start="0" data-duration="2" data-speed-curve='{"points":[{"time":0,"rate":0.5},{"time":2,"rate":2}]}' src="source.wav"></audio></main>`;
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('"rate":0.5','"rate":1'); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const render=async(html:string,name:string)=>{
    const composition=loadComposition(html),clips=audioClipsFor({composition,entryDir:dir,seconds:10}),outPath=join(dir,name);
    await mixAudio({ffmpeg:pair.ffmpeg,clips,totalSeconds:2,startSeconds:4,fullSeconds:10,outPath,format:'wav',loudness:false}); return readFile(outPath);
  };
  const actual=await render(await readFile(entry,'utf8'),'copied-curve.wav');
  const expected=await render(source.replace('data-start="0"','data-start="4"'),'expected-curve.wav');
  const control=await render(changed.replace('data-start="0"','data-start="4"'),'control-curve.wav');
  assert.deepEqual(actual,expected); assert.notDeepEqual(actual,control);
}));

test("snapshot mantém o áudio invertido", () => withStudio(async (server, dir, entry) => {
  const pair=await resolveFfmpeg();
  execFileSync(pair.ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=2[a];sine=frequency=880:sample_rate=48000:duration=2[b];[a][b]concat=n=2:v=0:a=1","-y",join(dir,"source.wav")]);
  const source='<main data-composition-id="c" data-duration="10"><audio data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-playback-reverse="true" src="source.wav"></audio></main>';
  await writeFile(entry,source);
  const copied=await post(`${server.url}api/clipboard/a/copy`,{}); assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace(' data-playback-reverse="true"',''); await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token}); assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const render=async(html:string,name:string)=>{
    const composition=loadComposition(html),clips=audioClipsFor({composition,entryDir:dir,seconds:10}),outPath=join(dir,name);
    await mixAudio({ffmpeg:pair.ffmpeg,clips,totalSeconds:2,startSeconds:4,fullSeconds:10,outPath,format:'wav',loudness:false}); return readFile(outPath);
  };
  const actual=await render(await readFile(entry,'utf8'),'copied-reverse.wav');
  const expected=await render(source.replace('data-start="0"','data-start="4"'),'expected-reverse.wav');
  const control=await render(changed.replace('data-start="0"','data-start="4"'),'control-reverse.wav');
  assert.deepEqual(actual,expected); assert.notDeepEqual(actual,control);
}));

test("snapshot de mídia recusa fontes externas e vínculos complexos", () => withStudio(async (server, _dir, entry) => {
  const prefix='<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10">';
  for(const attrs of ['src="https://example.com/a.mp4"','src="../outside.mp4"','src="source.mp4" data-link-group="group"','src="source.mp4" style="background:url(x)"']) {
    const source=prefix+`<video data-clip-id="a" data-start="0" data-duration="2" ${attrs}></video></main>`;await writeFile(entry,source);
    const result=await post(`${server.url}api/clipboard/a/copy`,{});assert.equal(result.status,200);assert.equal(result.json.mode,'reference',attrs);assert.equal(await readFile(entry,'utf8'),source);
  }
}));

test("snapshot de vídeo preserva keyframes visuais e volume originais", () => withStudio(async (server, _dir, entry) => {
  const source=`<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><video data-clip-id="a" data-start="0" data-duration="2" data-offset="1" data-keyframes='[{"time":0,"opacity":0.5,"volume":0.2},{"time":1,"opacity":1,"volume":0.8}]' src="source.mp4"></video></main>`;
  await writeFile(entry,source);const copied=await post(`${server.url}api/clipboard/a/copy`,{});assert.equal(copied.json.mode,'snapshot');
  const changed=source.replace('"opacity":0.5','"opacity":0.9').replace('"volume":0.2','"volume":0.6');await writeFile(entry,changed);
  const pasted=await post(`${server.url}api/clipboard/paste`,{at:4,token:copied.json.token});assert.equal(pasted.status,200,JSON.stringify(pasted.json));
  const after=await readFile(entry,'utf8');assert.match(after, /opacity[^\n]*0\.5/);assert.match(after, /volume[^\n]*0\.2/);
  assert.equal((await post(`${server.url}api/undo`,{})).status,200);assert.equal(await readFile(entry,'utf8'),changed);
}));

test("snapshot preserva motion e janela de animação de texto aparado", () => withStudio(async (server, _dir, entry) => {
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><div data-clip-id="a" data-start="1" data-duration="1" data-enter="surgir dur=1" data-exit="apagar dur=0.5" data-animation-elapsed="0.5" data-animation-duration="2" data-keyframes='[{"time":0,"x":0},{"time":2,"x":100}]' style="position:absolute;color:red">Antes</div></main>`;
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/a/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const changed = source.replace("Antes", "Depois").replace("surgir dur=1", "surgir dur=0.2");
  await writeFile(entry, changed);
  const pasted = await post(`${server.url}api/clipboard/paste`, { at: 4, token: copied.json.token });
  assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
  const saved = await readFile(entry, "utf8");
  const composition = loadComposition(saved);
  const clip = composition.clips.find(item => item.id === pasted.json.id);
  assert.equal(clip?.animationElapsed, 0.5);
  assert.equal(clip?.animationDuration, 2);
  assert.ok(composition.motion[clip!.id]);
  assert.match(saved, /data-enter="surgir dur=1"/);
  assert.match(saved, /data-exit="apagar dur=0.5"/);
  assert.match(saved, />Antes<\/div>/);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), changed);
}));

test("snapshot de imagem preserva origem, estilo e keyframes após alteração e exclusão", () => withStudio(async (server, dir, entry) => {
  await writeFile(join(dir, "image.png"), PNG);
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><img data-clip-id="a" data-start="0" data-duration="2" src="image.png" style="width:80px;opacity:0.7" data-keyframes='[{"time":0,"opacity":0.5},{"time":1,"opacity":1}]'></main>`;
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/a/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const changed = source.replace('src="image.png"', 'src="other.png"').replace('width:80px', 'width:200px');
  await writeFile(entry, changed);
  const pasted = await post(`${server.url}api/clipboard/paste`, { at: 4, token: copied.json.token });
  assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
  const saved = await readFile(entry, "utf8");
  const copy = loadComposition(saved).clips.find(clip => clip.id === pasted.json.id);
  assert.equal(copy?.mediaSrc, "image.png");
  assert.equal(copy?.start, 4);
  assert.match(saved, /width:80px/);
  assert.match(saved, /opacity[^\n]*0\.5/);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), changed);
  assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), saved);
  const empty = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"></main>';
  await writeFile(entry, empty);
  const pastedAfterDelete = await post(`${server.url}api/clipboard/paste`, { at: 6, token: copied.json.token });
  assert.equal(pastedAfterDelete.status, 200, JSON.stringify(pastedAfterDelete.json));
  assert.equal(loadComposition(await readFile(entry, "utf8")).clips.find(clip => clip.id === pastedAfterDelete.json.id)?.mediaSrc, "image.png");
  for (const src of ["https://example.com/image.png", "../image.png", "image.png?x=1"]) {
    await writeFile(entry, source.replace('src="image.png"', `src="${src}"`));
    const refused = await post(`${server.url}api/clipboard/a/copy`, {});
    assert.equal(refused.json.mode, "reference", src);
  }
}));

test("snapshot de grupo vinculado preserva sincronismo, conteúdo e histórico", () => withStudio(async (server, _dir, entry) => {
  const prefix = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="12">';
  const source = prefix + '<video data-clip-id="v" data-ff-link-group="g" data-start="1" data-duration="2" data-offset="1" src="video.mp4"></video><audio data-clip-id="a" data-ff-link-group="g" data-start="1.25" data-duration="1.5" data-volume="0.6" src="audio.wav"></audio></main>';
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/v/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const empty = prefix + '</main>';
  await writeFile(entry, empty);
  const pasted = await post(`${server.url}api/clipboard/paste`, { token: copied.json.token, at: 4 });
  assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
  const saved = await readFile(entry, "utf8");
  const clips = loadComposition(saved).clips;
  assert.equal(clips.length, 2);
  const video = clips.find(clip => clip.tag === "video"), audio = clips.find(clip => clip.tag === "audio");
  assert.deepEqual([video?.start, video?.offset, video?.mediaSrc], [4, 1, "video.mp4"]);
  assert.deepEqual([audio?.start, audio?.volume, audio?.mediaSrc], [4.25, 0.6, "audio.wav"]);
  assert.match(saved, /data-ff-link-group="([^"]+)"[\s\S]*data-ff-link-group="\1"/);
  assert.doesNotMatch(saved, /data-ff-link-group="g"/);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), empty);
  assert.equal((await post(`${server.url}api/redo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), saved);
}));

test("snapshot de grupo recusa posição negativa e preserva vínculo original", () => withStudio(async (server, _dir, entry) => {
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="12"><video data-clip-id="v" data-ff-link-group="g" data-start="1" data-duration="2" src="video.mp4"></video><audio data-clip-id="a" data-ff-link-group="g" data-start="1.25" data-duration="1.5" src="audio.wav"></audio></main>';
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/a/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const invalid = await post(`${server.url}api/clipboard/paste`, { token: copied.json.token, at: 0 });
  assert.equal(invalid.status, 400);
  assert.equal(await readFile(entry, "utf8"), source);
  const pasted = await post(`${server.url}api/clipboard/paste`, { token: copied.json.token, at: 4 });
  assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
  const saved = await readFile(entry, "utf8");
  const clips = loadComposition(saved).clips;
  assert.deepEqual(clips.filter(clip => clip.id === "v" || clip.id === "a").map(clip => clip.start), [1, 1.25]);
  assert.equal((saved.match(/data-ff-link-group="g"/g) ?? []).length, 2);
  const newIds = pasted.json.ids;
  assert.ok(Array.isArray(newIds));
  assert.deepEqual(clips.filter(clip => newIds.includes(clip.id)).map(clip => clip.start), [3.75, 4]);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), source);
}));

test("snapshot de grupo recusa faixa bloqueada sem inserção parcial", () => withStudio(async (server, _dir, entry) => {
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="12"><video data-clip-id="v" data-ff-link-group="g" data-start="1" data-duration="2" src="video.mp4"></video><audio data-clip-id="a" data-ff-link-group="g" data-track="1" data-start="1" data-duration="2" src="audio.wav"></audio></main>';
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/v/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const composition = await (await fetch(`${server.url}api/composition`)).json() as { revision: string; instanceRevision: string };
  const lock = await post(`${server.url}api/tracks/lock`, { kind: "audio", track: 1, locked: true, ...composition });
  assert.equal(lock.status, 200, JSON.stringify(lock.json));
  const before = await readFile(entry, "utf8");
  const pasted = await post(`${server.url}api/clipboard/paste`, { token: copied.json.token, at: 4 });
  assert.equal(pasted.status, 409, JSON.stringify(pasted.json));
  assert.equal(pasted.json.code, "E_TRACK_LOCKED");
  assert.equal(await readFile(entry, "utf8"), before);
}));

test("snapshot de grupo preserva transição e referência ao parceiro copiado", () => withStudio(async (server, _dir, entry) => {
  const prefix = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="12">';
  const source = prefix + '<div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="2" style="background:red">A</div><div data-clip-id="b" data-ff-link-group="g" data-start="a - 1" data-duration="2" data-transition="empurrar" style="background:blue">B</div></main>';
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/b/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const empty = prefix + '</main>';
  await writeFile(entry, empty);
  const pasted = await post(`${server.url}api/clipboard/paste`, { at: 5, token: copied.json.token });
  assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
  const saved = await readFile(entry, "utf8"), composition = loadComposition(saved);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  const a = composition.clips.find(clip => clip.start === 4), b = composition.clips.find(clip => clip.start === 5);
  assert.ok(a && b);
  assert.equal(b.id, pasted.json.id);
  assert.equal(b.startExpr.kind, "reference");
  if (b.startExpr.kind === "reference") assert.equal(b.startExpr.refId, a.id);
  assert.match(saved, /data-transition="empurrar"/);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200);
  assert.equal(await readFile(entry, "utf8"), empty);
}));

test("snapshot de grupo recusa transição com parceiro externo", () => withStudio(async (server, _dir, entry) => {
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="12"><div data-clip-id="outside" data-start="0" data-duration="2">Fora</div><div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="2">A</div><div data-clip-id="b" data-ff-link-group="g" data-start="outside - 1" data-duration="2" data-transition="empurrar">B</div></main>';
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/b/copy`, {});
  assert.equal(copied.status, 200, JSON.stringify(copied.json));
  assert.equal(copied.json.mode, "reference");
  assert.equal(await readFile(entry, "utf8"), source);
}));

test("snapshot preserva janela da transição após aparar membro vinculado", () => withStudio(async (server, _dir, entry) => {
  const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="20"><div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="4">A</div><div data-clip-id="b" data-ff-link-group="g" data-start="a - 1" data-duration="3" data-transition="empurrar">B</div></main>';
  const source = trimClipStart(original, { clipId: "a", start: 3.5 });
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/b/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const pasted = await post(`${server.url}api/clipboard/paste`, { token: copied.json.token, at: 10 });
  assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
  const result = loadComposition(await readFile(entry, "utf8"));
  const b = result.clips.find(clip => clip.id === pasted.json.id)!;
  const ids = pasted.json.ids; assert.ok(Array.isArray(ids));
  const a = result.clips.find(clip => ids.includes(clip.id) && clip.id !== b.id)!;
  assert.equal(b.transitionPartnerTrimOffset, 0.5);
  assert.equal(a.start! - b.start!, 0.5);
  assert.equal(b.start, 10);
}));

test("snapshot de áudio preserva a automação de volume ouvida", () => withStudio(async (server, dir, entry) => {
  const pair = await resolveFfmpeg();
  await writeFile(join(dir, "source.wav"), wav(5, 12000));
  const mix = async (html: string, name: string, startSeconds: number) => {
    const composition = loadComposition(html);
    const clips = audioClipsFor({ composition, entryDir: dir, seconds: 10 });
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 2, startSeconds, fullSeconds: 10, outPath, format: "wav", loudness: false });
    return readFile(outPath);
  };
  for (const [index, attribute] of ["data-keyframes", "data-volume-keyframes"].entries()) {
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><audio data-clip-id="a" data-start="0" data-duration="2" data-offset="1" ${attribute}='[{"time":0,"volume":0.2},{"time":1,"volume":0.8}]' src="source.wav"></audio></main>`;
    await writeFile(entry, source);
    const copied = await post(`${server.url}api/clipboard/a/copy`, {});
    assert.equal(copied.json.mode, "snapshot");
    const changed = source.replace('"volume":0.2', '"volume":0.6');
    await writeFile(entry, changed);
    const pasted = await post(`${server.url}api/clipboard/paste`, { at: 4, token: copied.json.token });
    assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
    const actual = await mix(await readFile(entry, "utf8"), `snapshot-${index}.wav`, 4);
    const expected = await mix(source.replace('data-start="0"', 'data-start="4"'), `original-${index}.wav`, 4);
    const changedAudio = await mix(changed.replace('data-start="0"', 'data-start="4"'), `changed-${index}.wav`, 4);
    assert.deepEqual(actual, expected, `${attribute}: áudio da cópia preservado`);
    assert.notDeepEqual(actual, changedAudio, `${attribute}: alteração do original produz som distinto`);
  }
}));

test("snapshot preserva janelas de volume e fade de áudio aparado", () => withStudio(async (server, dir, entry) => {
  const pair = await resolveFfmpeg();
  await writeFile(join(dir, "source.wav"), wav(5, 12000));
  const variants = [
    `data-volume-elapsed="0.5" data-volume-window-start="0" data-volume-window-duration="2" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":2,"volume":0.9}]'`,
    `data-fade-elapsed="0.5" data-fade-duration="2" data-fade-in="1" data-fade-out="0.5"`,
    `data-volume-elapsed="0.5" data-volume-window-start="0.75" data-volume-window-duration="0.5" data-volume-keyframes='[{"time":0.75,"volume":0.3},{"time":1.25,"volume":0.7}]' data-volume-extension-keyframes='[{"time":0.5,"volume":0.1},{"time":1.75,"volume":0.9}]'`,
  ];
  const mix = async (html: string, name: string) => {
    const composition = loadComposition(html);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const clips = audioClipsFor({ composition, entryDir: dir, seconds: 10 });
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 1.5, startSeconds: 4, fullSeconds: 10, outPath, format: "wav", loudness: false });
    return readFile(outPath);
  };
  for (const [index, attributes] of variants.entries()) {
    const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><audio data-clip-id="a" data-start="0" data-duration="1.5" data-offset="0.5" ${attributes} src="source.wav"></audio></main>`;
    await writeFile(entry, source);
    const copied = await post(`${server.url}api/clipboard/a/copy`, {});
    assert.equal(copied.json.mode, "snapshot");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"></main>');
    const pasted = await post(`${server.url}api/clipboard/paste`, { at: 4, token: copied.json.token });
    assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
    const actual = await mix(await readFile(entry, "utf8"), `anchor-copy-${index}.wav`);
    const expected = source.replace('data-start="0"', 'data-start="4"');
    assert.deepEqual(actual, await mix(expected, `anchor-before-${index}.wav`));
    const withoutAnchors = expected.replace(/\sdata-(?:volume-elapsed|volume-window-start|volume-window-duration|fade-elapsed|fade-duration)="[^"]*"/g, "").replace(/\sdata-volume-extension-keyframes='[^']*'/g, "");
    assert.notDeepEqual(actual, await mix(withoutAnchors, `anchor-control-${index}.wav`), "remover as âncoras precisa mudar o áudio");
  }
}));

test("snapshot de áudio preserva ganhos do EQ após alterar o original", () => withStudio(async (server, _dir, entry) => {
  const source = `<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="10"><audio data-clip-id="a" data-start="0" data-duration="2" data-audio-eq='[6,0,-3]' src="source.wav"></audio></main>`;
  await writeFile(entry, source);
  const copied = await post(`${server.url}api/clipboard/a/copy`, {});
  assert.equal(copied.json.mode, "snapshot");
  const changed = source.replace('[6,0,-3]', '[0,0,0]'); await writeFile(entry, changed);
  const pasted = await post(`${server.url}api/clipboard/paste`, { token: copied.json.token, at: 4 });
  assert.equal(pasted.status, 200, JSON.stringify(pasted.json));
  const saved = await readFile(entry, "utf8"), clips = loadComposition(saved).clips;
  assert.deepEqual(clips.find(clip => clip.id === "a")?.audioEq, [0, 0, 0]);
  assert.deepEqual(clips.find(clip => clip.id === pasted.json.id)?.audioEq, [6, 0, -3]);
  assert.equal((await post(`${server.url}api/undo`, {})).status, 200); assert.equal(await readFile(entry, "utf8"), changed);
}));

test("snapshots têm memória limitada e expiração explícita", () => withStudio(async (server, _dir, entry) => {
  const source = '<main data-composition-id="test" data-width="640" data-height="360" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="1">x</div></main>';
  await writeFile(entry, source);
  const copies = [];
  for (let i = 0; i < 5; i++) copies.push(await post(`${server.url}api/clipboard/a/copy`, {}));
  assert.ok(copies.every(copy => copy.json.mode === "snapshot"));
  const expired = await post(`${server.url}api/clipboard/paste`, { at: 2, token: copies[0]!.json.token });
  assert.equal(expired.status, 400);
  assert.match(String(expired.json.message), /expirada/);
  assert.equal(await readFile(entry, "utf8"), source);
  const current = await post(`${server.url}api/clipboard/paste`, { at: 2, token: copies[4]!.json.token });
  assert.equal(current.status, 200);
  const large = source.replace('>x</div>', '>' + 'x'.repeat(1_000_001) + '</div>');
  await writeFile(entry, large);
  const fallback = await post(`${server.url}api/clipboard/a/copy`, {});
  assert.equal(fallback.status, 200);
  assert.equal(fallback.json.mode, "reference");
}));


test("interface copia snapshot, exclui original, cola e desfaz", async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (server, _dir, entry) => {
    const original = '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="2">Antes</div></main>';
    await writeFile(entry, original);
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(server.url);
      await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.click('.clip-bar[data-clip-id="a"]');
      await page.keyboard.down("Control"); await page.keyboard.press("KeyC"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.body.textContent?.includes("copiado a"));
      await writeFile(entry, original.replace("Antes", "Depois"));
      const deleted = await post(`${server.url}api/clips/a/delete`, {}); assert.equal(deleted.status, 200);
      const beforePaste = await readFile(entry, "utf8");
      await page.keyboard.down("Control"); await page.keyboard.press("KeyV"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.body.textContent?.includes("colado a como"));
      assert.match(await readFile(entry, "utf8"), />Antes<\/div>/);
      await page.keyboard.down("Control"); await page.keyboard.press("KeyZ"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.querySelectorAll('.clip-bar').length === 0);
      assert.equal(await readFile(entry, "utf8"), beforePaste);
    } finally { await browser.close(); }
  });
});

test("interface avisa que imagem copiada compartilha o arquivo", async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (server, dir, entry) => {
    await writeFile(join(dir, "image.png"), PNG);
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><img data-clip-id="a" data-start="0" data-duration="2" src="image.png"></main>');
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(server.url);
      await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.click('.clip-bar[data-clip-id="a"]');
      await page.keyboard.down("Control"); await page.keyboard.press("KeyC"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.body.textContent?.includes("arquivo de mídia continua compartilhado"), { timeout: 5000 });
    } finally { await browser.close(); }
  });
});

test("interface copia e cola grupo vinculado inteiro", async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (server, dir, entry) => {
    await writeFile(join(dir, "image.png"), PNG);
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-ff-link-group="g" data-start="0" data-duration="2">Texto</div><img data-clip-id="b" data-ff-link-group="g" data-start="0" data-duration="2" src="image.png"></main>');
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(server.url);
      await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.click('.clip-bar[data-clip-id="a"]');
      await page.keyboard.down("Control"); await page.keyboard.press("KeyC"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.body.textContent?.includes("grupo de 2 clips") && document.body.textContent?.includes("arquivo de mídia continua compartilhado"));
      await page.keyboard.down("Control"); await page.keyboard.press("KeyV"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.body.textContent?.includes("Grupo colado com 2 clips."));
      assert.equal(loadComposition(await readFile(entry, "utf8")).clips.length, 4);
      await page.keyboard.down("Control"); await page.keyboard.press("KeyZ"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.querySelectorAll('.clip-bar').length === 2);
    } finally { await browser.close(); }
  });
});


test("snapshot recusa dependências e subcomposição sem gravar", () => withStudio(async (server, _dir, entry) => {
  const root = '<main data-composition-id="test" data-width="640" data-height="360" data-duration="5">';
  for (const clip of [
    '<div data-clip-id="a" data-start="0" data-duration="1" class="external">x</div>',
    '<div data-clip-id="a" data-start="0" data-duration="1"><span>x</span></div>',
    '<div data-clip-id="a" data-start="0" data-duration="1" data-composition-src="other.html"></div>',
    '<div data-clip-id="a" data-start="0" data-duration="1" style="background:url(x)">x</div>',
  ]) {
    const source = root + clip + '</main>'; await writeFile(entry, source);
    const result = await post(`${server.url}api/clipboard/a/copy`, {});
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.mode, "reference");
    assert.equal(await readFile(entry, "utf8"), source);
  }
}));

test("cópia por referência mantém composição com style e script e aceita Ctrl+V imediato", async (t) => {
  let chrome: Awaited<ReturnType<typeof resolveChrome>>;
  try { chrome = await resolveChrome(); } catch (error) { t.skip(`Chrome indisponível: ${(error as Error).message}`); return; }
  await withStudio(async (server, _dir, entry) => {
    const source = '<html><head><style>.title{color:red}</style></head><body><main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="5"><div data-clip-id="a" data-start="0" data-duration="1" class="title">Antes</div></main><script>window.example = 1</script></body></html>';
    await writeFile(entry, source);
    const result = await post(`${server.url}api/clipboard/a/copy`, {});
    assert.equal(result.status, 200); assert.equal(result.json.mode, "reference");
    const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 900 } });
    try {
      const page = await browser.newPage(); page.setDefaultTimeout(60_000); await page.goto(server.url);
      await page.waitForSelector('.clip-bar[data-clip-id="a"]'); await page.click('.clip-bar[data-clip-id="a"]');
      await page.keyboard.down("Control"); await page.keyboard.press("KeyC"); await page.keyboard.press("KeyV"); await page.keyboard.up("Control");
      await page.waitForFunction(() => document.body.textContent?.includes("colado a como"));
      const after = await readFile(entry, "utf8");
      assert.equal((after.match(/<script>/g) || []).length, 1);
      assert.equal((after.match(/class="title"/g) || []).length, 2);
      assert.match(after, /<style>\.title\{color:red\}<\/style>/);
    } finally { await browser.close(); }
  });
});


test("composição rejeita revisão antiga e aceita cliente legado", () =>
  withStudio(async (server, _dir, entry) => {
    const info = await (await fetch(`${server.url}api/composition`)).json() as { revision: string };
    const external = HTML.replace("Primeiro", "Externo");
    await writeFile(entry, external);
    const stale = await post(`${server.url}api/composition`, { width: 800, revision: info.revision });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, "E_SOURCE_STALE");
    assert.equal(await readFile(entry, "utf8"), external);
    const legacy = await post(`${server.url}api/composition`, { width: 800 });
    assert.equal(legacy.status, 200);
    assert.match(await readFile(entry, "utf8"), /data-width="800"/);
  }));
