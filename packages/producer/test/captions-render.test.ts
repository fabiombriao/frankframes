// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { openSession, openSessionFor, resolveChrome, startServer } from "@frankframes/engine";
import { prepare } from "../src/render.ts";
import { buildCaptionComposition, editCaptionText, editCaptionTiming, readCaptionFile } from "../src/captions.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";

const LONG_TEXT = "essa legenda é bem longa e precisa ocupar toda a largura permitida do quadro sem ficar presa na metade da tela";

/** Segmento longo: com palavras com tempo (karaokê, quebra natural) ou só texto (quebra explícita por `<br>`). */
function longSegment(karaoke: boolean): { start: number; end: number; text: string; words?: Array<{ start: number; end: number; word: string }> } {
  const words = LONG_TEXT.split(" ");
  return {
    start: 0,
    end: 2,
    text: LONG_TEXT,
    ...(karaoke ? { words: words.map((word, i) => ({ start: (i * 1.5) / words.length, end: ((i + 1) * 1.5) / words.length, word })) } : {}),
  };
}

// A caixa da legenda cresce até 84% do quadro e fica centrada (antes parava em 50%: `left:50%` + translate).
for (const [width, height] of [[1080, 1920], [1920, 1080]] as const) {
  for (const karaoke of [false, true]) {
    test(`caixa da legenda ${width}x${height} (${karaoke ? "karaokê" : "texto"}): passa de 50% da largura, não passa de 84% e fica centrada`, { timeout: 300_000 }, async (t) => {
      try {
        await resolveChrome();
      } catch {
        return t.skip("Chrome não encontrado");
      }

      const dir = await tempDir(t, "ff-caption-box-");
      const entry = join(dir, "index.html");
      // `maxWords` do tamanho do texto: o teste é da caixa com o texto longo inteiro, sem dividir.
      await writeFile(entry, buildCaptionComposition([longSegment(karaoke)], { width, height, maxWords: LONG_TEXT.split(" ").length }));

      const prepared = await prepare({ entry });
      const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
      const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
      try {
        await session.seekFrame(15, prepared.fps); // 0,5 s: a legenda está no ar
        const box = await session.evaluate<{ left: number; width: number; height: number; lineHeight: number }>(`(() => {
          const el = document.querySelector(".caption");
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return { left: r.left, width: r.width, height: r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom), lineHeight: parseFloat(cs.lineHeight) };
        })()`);
        assert.ok(box.width > width * 0.5, `largura ${box.width}px não passa de 50% de ${width}px (teto antigo: left:50%)`);
        assert.ok(box.width <= width * 0.84 + 0.5, `largura ${box.width}px passa de 84% de ${width}px`);
        assert.ok(Math.abs(box.left + box.width / 2 - width / 2) <= 1, `caixa descentralizada: centro em ${box.left + box.width / 2}px, esperado ${width / 2}px`);
        // Coerência do maxChars: no texto com `<br>`, o navegador não quebra além das linhas que o gerador pediu.
        if (!karaoke) {
          const wanted = (buildCaptionComposition([longSegment(false)], { width, height }).match(/<br>/g) ?? []).length + 1;
          assert.equal(Math.round(box.height / box.lineHeight), wanted, "o texto quebrou em mais linhas do que o gerador pediu");
        }
      } finally {
        await session.close();
        await server.close();
      }
    });
  }
}

const WHITE = "rgb(255, 255, 255)";
const LIT = "rgb(255, 212, 0)"; // #ffd400
/** Com 1000 fps, o número do frame é o instante em milissegundos. */
const MILLISECONDS = { num: 1000, den: 1 };

test("karaokê: só a palavra que está sendo falada fica na cor de destaque, em qualquer ordem de seek (EDT-95)", { timeout: 300_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    return t.skip("Chrome não encontrado");
  }

  const dir = await tempDir(t, "ff-karaoke-");
  const entry = join(dir, "index.html");
  await writeFile(
    entry,
    buildCaptionComposition([
      {
        start: 0,
        end: 2,
        text: "um dois três",
        words: [
          { start: 0.2, end: 0.6, word: "um" },
          { start: 0.7, end: 1.1, word: "dois" },
          { start: 1.2, end: 1.6, word: "três" },
        ],
      },
    ], { width: 640, height: 360, fontSize: 40 }),
  );

  const prepared = await prepare({ entry });
  const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
  const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
  try {
    const colorsAt = async (ms: number): Promise<string[]> => {
      await session.seekFrame(ms, MILLISECONDS);
      return session.evaluate<string[]>(`[...document.querySelectorAll("span.w")].map((span) => getComputedStyle(span).color)`);
    };

    assert.deepEqual(await colorsAt(900), [WHITE, LIT, WHITE], "no meio da 2ª palavra");
    assert.deepEqual(await colorsAt(100), [WHITE, WHITE, WHITE], "antes de alguém falar");
    assert.deepEqual(await colorsAt(650), [LIT, WHITE, WHITE], "entre duas palavras a anterior segue acesa");
    assert.deepEqual(await colorsAt(1850), [WHITE, WHITE, LIT], "a última fica acesa até o fim da legenda");
    // Volta no tempo depois de todas as animações anteriores terem terminado: com fill none isto falha.
    assert.deepEqual(await colorsAt(400), [LIT, WHITE, WHITE], "seek para trás reacende a 1ª");
    assert.deepEqual(await colorsAt(699), [LIT, WHITE, WHITE], "1 ms antes da 2ª");
    assert.deepEqual(await colorsAt(700), [WHITE, LIT, WHITE], "no início exato da 2ª, só ela");
    assert.deepEqual(session.pageErrors(), []);
  } finally {
    await session.close();
    await server.close();
  }
});

test("karaokê: com decimais quebrados, em cada troca de palavra há exatamente uma acesa (EDT-95)", { timeout: 300_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    return t.skip("Chrome não encontrado");
  }

  const words = Array.from({ length: 30 }, (_, i) => {
    const start = 0.1 + i * 0.2137;
    return { word: `p${i}`, start, end: start + 0.2 };
  });
  const dir = await tempDir(t, "ff-karaoke-edges-");
  const entry = join(dir, "index.html");
  await writeFile(entry, buildCaptionComposition([{ start: 0, end: 7, text: "x", words }], { width: 640, height: 360, maxWords: words.length }));

  const prepared = await prepare({ entry });
  const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
  const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
  try {
    const litAt = async (ms: number): Promise<number[]> => {
      await session.seekFrame(ms, MILLISECONDS);
      return session.evaluate<number[]>(
        `[...document.querySelectorAll("span.w")].flatMap((span, i) => getComputedStyle(span).color === "${LIT}" ? [i] : [])`,
      );
    };
    const starts = words.map((word) => Math.round(word.start * 1000));
    const expected: Array<[number, number[]]> = starts.flatMap((ms, i): Array<[number, number[]]> => [
      [ms - 1, i === 0 ? [] : [i - 1]],
      [ms, [i]],
    ]);
    const wrong: string[] = [];
    for (const [ms, lit] of [...expected, ...[...expected].reverse()]) {
      const got = await litAt(ms);
      if (got.join() !== lit.join()) wrong.push(`${ms} ms: acesas [${got}], esperado [${lit}]`);
    }
    assert.deepEqual(wrong, []);
  } finally {
    await session.close();
    await server.close();
  }
});

/** Palavra que contém o instante, numa fala encadeada; vazio antes da primeira e a partir do fim da última. */
const spokenAt = (starts: number[], end: number, ms: number): number[] => (ms < starts[0]! || ms >= end ? [] : [starts.findLastIndex((start) => start <= ms)]);

/** Por legenda, os índices das palavras na cor de destaque. */
const LIT_BY_CAPTION = `[...document.querySelectorAll(".caption")].map((caption) => [...caption.querySelectorAll("span.w")].flatMap((span, i) => getComputedStyle(span).color === "${LIT}" ? [i] : []))`;

test("karaokê: no instante exato de 390 trocas aleatórias acende só a palavra que começa, para frente e para trás (EDT-99)", { timeout: 300_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    return t.skip("Chrome não encontrado");
  }

  // Gerador fixo: com estes instantes, animation-duration acendia duas palavras em 107 das trocas.
  let seed = 7;
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  // Dez legendas no ar ao mesmo tempo, cada uma com 40 palavras: uma sessão só para todas as trocas.
  const blocks = Array.from({ length: 10 }, () => {
    const starts = [100 + random(50)];
    while (starts.length < 40) starts.push(starts.at(-1)! + 60 + random(400));
    return { starts, end: starts.at(-1)! + 500 };
  });
  const segments = blocks.map(({ starts, end }, b) => ({
    start: 0,
    end: end / 1000,
    text: "x",
    words: starts.map((ms, i) => ({ word: `b${b}p${i}`, start: ms / 1000, end: (starts[i + 1] ?? end) / 1000 })),
  }));

  const dir = await tempDir(t, "ff-karaoke-random-");
  const entry = join(dir, "index.html");
  await writeFile(entry, buildCaptionComposition(segments, { width: 640, height: 360, fontSize: 12, maxWords: 40 }));

  const prepared = await prepare({ entry });
  const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
  const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
  try {
    const changes = blocks.flatMap(({ starts }) => starts.slice(1));
    assert.equal(changes.length, 390);
    const wrong: string[] = [];
    for (const ms of [...changes, ...[...changes].reverse()]) {
      await session.seekFrame(ms, MILLISECONDS);
      const got = await session.evaluate<number[][]>(LIT_BY_CAPTION);
      assert.equal(got.length, blocks.length);
      blocks.forEach(({ starts, end }, b) => {
        const lit = spokenAt(starts, end, ms);
        if (got[b]!.join() !== lit.join()) wrong.push(`${ms} ms, legenda ${b}: acesas [${got[b]}], esperado [${lit}]`);
      });
    }
    assert.equal(wrong.length, 0, `${wrong.length} divergências, as primeiras:\n${wrong.slice(0, 10).join("\n")}`);
    assert.deepEqual(session.pageErrors(), []);
  } finally {
    await session.close();
    await server.close();
  }
});

test("karaokê a 24, 25, 30 e 60 fps: em todos os frames acende só a palavra do instante, também voltando no tempo (EDT-99)", { timeout: 300_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    return t.skip("Chrome não encontrado");
  }

  // 717→800 e 933→1000 acendiam duas palavras nos frames que caem em 800 e 1000 ms.
  const starts = [200, 700, 717, 800, 933, 1000];
  const words = starts.map((ms, i) => ({ word: `p${i}`, start: ms / 1000, end: (starts[i + 1] ?? 2000) / 1000 }));
  const dir = await tempDir(t, "ff-karaoke-fps-");
  const entry = join(dir, "index.html");
  await writeFile(entry, buildCaptionComposition([{ start: 0, end: 2, text: "x", words }], { width: 640, height: 360, fontSize: 20, maxWords: words.length }));

  const prepared = await prepare({ entry });
  const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
  const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
  try {
    const wrong: string[] = [];
    for (const fps of [24, 25, 30, 60]) {
      const frames = Array.from({ length: 2 * fps }, (_, frame) => frame);
      // A volta começa no último frame, quando as animações das cinco primeiras palavras já terminaram.
      for (const frame of [...frames, ...[...frames].reverse()]) {
        await session.seekFrame(frame, { num: fps, den: 1 });
        const [got] = await session.evaluate<number[][]>(LIT_BY_CAPTION);
        const lit = spokenAt(starts, 2000, (frame * 1000) / fps);
        if (got!.join() !== lit.join()) wrong.push(`${fps} fps, frame ${frame}: acesas [${got}], esperado [${lit}]`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(session.pageErrors(), []);
  } finally {
    await session.close();
    await server.close();
  }
});

test("karaokê editado com outra quantidade de palavras: continua uma palavra acesa por vez, nos tempos mantidos e repartidos (EDT-97, EDT-98)", { timeout: 300_000 }, async (t) => {
  try {
    await resolveChrome();
  } catch {
    return t.skip("Chrome não encontrado");
  }

  const generated = buildCaptionComposition([
    { start: 0, end: 2, text: "um dois três", words: [{ start: 0.2, end: 0.6, word: "um" }, { start: 0.7, end: 0.9, word: "dois" }, { start: 1, end: 1.6, word: "três" }] },
  ], { width: 640, height: 360, fontSize: 40 });
  const edited = editCaptionText(generated, "cap-0", "um a gente corrigiu isto três");
  const words = readCaptionFile(edited).cues[0]!.words!;
  assert.equal(words.length, 6);
  // A primeira e a última não mudaram: ficam com os tempos que tinham.
  assert.deepEqual([words[0]!, words[5]!].map((word) => [word.start, word.end]), [[0.2, 0.7], [1, 2]]);

  const dir = await tempDir(t, "ff-karaoke-edit-");
  const entry = join(dir, "index.html");
  await writeFile(entry, edited);

  const prepared = await prepare({ entry });
  const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
  const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
  try {
    const litAt = async (ms: number): Promise<number[]> => {
      await session.seekFrame(ms, MILLISECONDS);
      return session.evaluate<number[]>(
        `[...document.querySelectorAll("span.w")].flatMap((span, i) => getComputedStyle(span).color === "${LIT}" ? [i] : [])`,
      );
    };
    const starts = words.map((word) => Math.round(word.start * 1000));
    const expected: Array<[number, number[]]> = starts.flatMap((ms, i): Array<[number, number[]]> => [
      [ms - 1, i === 0 ? [] : [i - 1]],
      [ms, [i]],
    ]);
    const wrong: string[] = [];
    for (const [ms, on] of [...expected, [1999, [5]] as [number, number[]], ...[...expected].reverse()]) {
      const got = await litAt(ms);
      if (got.join() !== on.join()) wrong.push(`${ms} ms: acesas [${got}], esperado [${on}]`);
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(session.pageErrors(), []);
  } finally {
    await session.close();
    await server.close();
  }
});


test("modelos de legenda mantêm estilo, posição, edição e seek em software", { timeout: 300_000 }, async (t) => {
  try { await resolveChrome(); } catch { return t.skip("Chrome não encontrado"); }
  const dir = await tempDir(t, "ff-caption-styles-");
  const entry = join(dir, "index.html");
  const segments = [{ start: 0, end: 2, text: "um dois", words: [{ start: 0.2, end: 0.6, word: "um" }, { start: 0.7, end: 1.2, word: "dois" }] }];
  for (const [width, height] of [[360, 640], [640, 360]] as const) {
    for (const style of ["classic", "box", "karaoke", "outline", "glow"] as const) {
      const html = buildCaptionComposition(segments, { width, height, style, font: "Inter" });
      assert.equal(readCaptionFile(editCaptionText(html, "cap-0", "sim não")).cues[0]!.text, "sim não");
      await writeFile(entry, html);
      const prepared = await prepare({ entry });
      const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
      const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
      try {
        await session.seekFrame(900, MILLISECONDS);
        const actual = await session.evaluate<{bottom: number; font: string; color: string; background: string}>(`(() => { const e = document.querySelector('.caption'); const c = getComputedStyle(e); return {bottom: parseFloat(c.bottom), font: c.fontFamily, color: getComputedStyle(document.querySelectorAll('.w')[1]).color, background: c.backgroundColor}; })()`);
        assert.equal(actual.bottom, Math.round(height * (width < height ? 0.18 : 0.12)));
        assert.match(actual.font, /Inter/);
        assert.equal(actual.color, style === "karaoke" ? "rgb(255, 212, 0)" : "rgb(255, 255, 255)");
        assert.equal(actual.background === "rgba(0, 0, 0, 0)", !["box", "karaoke"].includes(style));
        const first = await session.capture();
        await session.seekFrame(100, MILLISECONDS);
        await session.seekFrame(900, MILLISECONDS);
        assert.equal((await session.capture()).sha256, first.sha256);
      } finally { await session.close(); await server.close(); }
    }
  }
  assert.throws(() => buildCaptionComposition(segments, { style: "invalid" as never }), /E_CAPTIONS/);
});


test("edição de tempos preserva quadros equivalentes de motion e karaokê (EDT-130)", { timeout: 300_000 }, async (t) => {
  try { await resolveChrome(); } catch { return t.skip("Chrome não encontrado"); }
  const dir = await tempDir(t, "ff-caption-retime-visual-");
  const entry = join(dir, "index.html");
  const original = buildCaptionComposition([{ start: 1, end: 3, text: "um dois", words: [
    { start: 1.7, end: 1.8, word: "um" }, { start: 2, end: 2.6, word: "dois" },
  ] }], { width: 640, height: 360, fontSize: 40, motion: { enter: "surgir dur=0.2", exit: "apagar dur=0.2" } })
    .replace('data-clip-id="cap-0"', `data-clip-id="cap-0" data-keyframes='[{"time":0,"x":0},{"time":0.5,"x":20}]'`);
  const edited = editCaptionTiming(original, "cap-0", 0.8, 3.2);
  const samples = [
    ["início", 1000, 800], ["entrada e alpha", 1100, 900],
    ["keyframe", 1250, 1050], ["keyframe final", 1500, 1300],
    ["palavra ativa", 2200, 2200],
  ] as const;
  const capture = async (html: string, times: number[]) => {
    await writeFile(entry, html);
    const prepared = await prepare({ entry });
    const server = await startServer(prepared.entryDir, { page: { path: basename(prepared.entry), html: prepared.compiledHtml } });
    const session = await openSessionFor(server, { url: `${server.url}${basename(entry)}`, viewport: prepared.viewport, gpu: "software" });
    try {
      const frames = [];
      for (const ms of times) { await session.seekFrame(ms, MILLISECONDS); frames.push(await session.capture()); }
      assert.deepEqual(session.pageErrors(), []);
      return frames;
    } finally { await session.close(); await server.close(); }
  };
  const before = await capture(original, samples.map((s) => s[1]));
  const after = await capture(edited, samples.map((s) => s[2]));
  samples.forEach(([name], i) => assert.equal(after[i]!.sha256, before[i]!.sha256, `${name}: PNG divergente`));
  // A última palavra apaga no tempo absoluto original; neutraliza a cor para isolar a saída.
  const neutral = (html: string) => html.replaceAll("#ffd400", "#ffffff");
  const exitBefore = await capture(neutral(original), [2900]);
  const exitAfter = await capture(neutral(edited), [3100]);
  assert.equal(exitAfter[0]!.sha256, exitBefore[0]!.sha256, "saída e alpha: PNG divergente");
});
