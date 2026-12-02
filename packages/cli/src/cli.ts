#!/usr/bin/env node
// FrankFrames — proprietário. Ver LICENSE na raiz.
import { readFileSync } from "node:fs";
import { watch } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { BrowserPlatformError, assetPath, checkPinnedBrowser, pinnedBrowser, startServer } from "@frankframes/engine";
import type { BrowserPin } from "@frankframes/engine";
import type { Preset, VideoCodec } from "@frankframes/encode";
import {
  CAPTION_STYLES,
  createIphoneReview,
  PreviewAudioError,
  RenderError,
  buildCaptionComposition,
  countKaraokeWords,
  prepare,
  renderComposition,
  renderPreviewAudio,
  resolveFfmpeg,
  toErrorPayload,
} from "@frankframes/producer";
import type { PreviewAudioConfig } from "@frankframes/engine";
import { installLocalModel, resolveProvider } from "@frankframes/transcribe";
import type { ProviderConfig, Transcriber } from "@frankframes/transcribe";
import { UnknownBlockError, installBlock, installBlockFromUrl, listBlocks, readBlock } from "@frankframes/catalog";
import { runBatchCommand } from "./batch-command.ts";
import { buildCatalogIndex, publishCatalog, serveCatalog } from "./catalog-server.ts";
import { runFramesCommand } from "./frames-command.ts";
import { runReframeCommand } from "./reframe-command.ts";
import { runGenerateCommand } from "./generate-command.ts";
import { startGallery } from "./gallery.ts";
import { openBrowser } from "./open-browser.ts";
import { lintReport } from "./lint-report.ts";
import { HELP, isCommand, wantsHelp } from "./help.ts";
import { runDoctor, runInit, runSkillInstall } from "./onboarding.ts";
import { defaultOutput, guardEncoder } from "./render-guard.ts";
import { cliRenderPolicy } from "./render-policy.ts";
import { ensureBrowser, runSetup } from "./setup.ts";
import { runUpgrade } from "./upgrade.ts";
import { startStudio } from "./studio-server.ts";
import { withStudioGpuSlot } from "./studio-gpu-slot.ts";
import { studioTranscribeConfig } from "./studio-transcribe-config.ts";
import { assertCaptionOutputDistinct, publishCaption } from "./caption-output.ts";
import type { RenderStage } from "@frankframes/producer";
import type { CliCode } from "./cli-errors.ts";

interface Cli {
  command: string;
  file?: string;
  /** Todos os argumentos posicionais depois do comando (`render a.html b.html`). */
  files: string[];
  json: boolean;
  out?: string;
  codec: VideoCodec;
  preset: Preset;
  workers?: number;
  /** `render --batch <arquivo>`: lote descrito em JSON (docs/batch.md). */
  batch?: string;
  /** `render` em lote: jobs ao mesmo tempo. */
  concurrency?: number;
  /** Opções de render escritas na linha de comando (o lote em arquivo não as aceita). */
  given: string[];
  keep: boolean;
  provider?: string;
  language?: string;
  size?: { width: number; height: number };
  /** `captions --motion`: preset de entrada por palavra (§7b.8). */
  motion?: string;
  captionStyle?: string;
  /** `captions --max-words`: palavras por legenda, no karaokê. */
  maxWords?: number;
  port?: number;
  root?: string;
  gpu?: "auto" | "software" | "hardware";
  /** Flags booleanas reconhecidas por comando (`--open`, `--check`, `--cursor`…). */
  flags: string[];
}

function parseCli(argv: string[]): Cli {
  const cli: Cli = { command: "help", files: [], given: [], json: false, codec: "av1", preset: "standard", keep: false, flags: [] };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") cli.json = true;
    else if (arg === "--keep") cli.keep = true;
    else if (arg === "-o" || arg === "--out") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error(`${arg} precisa do caminho de saída`);
      cli.out = value;
      cli.given.push("-o");
    }
    else if (arg === "--size") {
      const value = argv[++i];
      const match = value && /^(\d+)x(\d+)$/i.exec(value);
      const width = Number(match?.[1]), height = Number(match?.[2]);
      if (!match || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
        throw new Error("--size precisa de largura x altura em inteiros positivos, por exemplo 1080x1920");
      cli.size = { width, height };
    }
    else if (arg === "--codec") {
      cli.codec = (argv[++i] ?? "av1") as VideoCodec;
      cli.given.push("--codec");
    }
    else if (arg === "--preset") {
      cli.preset = (argv[++i] ?? "standard") as Preset;
      cli.given.push("--preset");
    }
    else if (arg === "--batch") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("-")) throw new Error("--batch precisa do arquivo do lote, por exemplo --batch lote.json");
      cli.batch = value;
    }
    else if (arg === "--concurrency") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1) throw new Error("--concurrency precisa de um inteiro maior ou igual a 1");
      cli.concurrency = value;
    }
    else if (arg === "--workers") cli.workers = Number(argv[++i]);
    else if (arg === "--provider") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error("--provider precisa do nome do provedor");
      cli.provider = value;
    }
    else if (arg === "--language") cli.language = argv[++i];
    else if (arg === "--caption-style") {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error("--caption-style precisa de um modelo");
      if (!Object.hasOwn(CAPTION_STYLES, value)) throw new Error(`E_CAPTIONS: estilo desconhecido ${JSON.stringify(value)}`);
      cli.captionStyle = value;
    }
    else if (arg === "--motion") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("-")) throw new Error('--motion precisa de um preset de entrada, por exemplo --motion "subir"');
      cli.motion = value;
    }
    else if (arg === "--max-words") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1) throw new Error("E_CAPTIONS: --max-words precisa de um inteiro maior ou igual a 1, por exemplo --max-words 4");
      cli.maxWords = value;
    }
    else if (arg === "--port") cli.port = Number(argv[++i]);
    else if (arg === "--root") cli.root = argv[++i];
    else if (arg === "--gpu") {
      cli.gpu = (argv[++i] ?? "auto") as "auto" | "software" | "hardware";
      cli.given.push("--gpu");
    }
    else if (arg.startsWith("-")) {
      const known = ["--open", "--check", "--fonts-only", "--cursor", "--apply", "--no-loudness", "--layered", "--vram"];
      if (!known.includes(arg)) throw new Error(`opção desconhecida: ${arg}`);
      cli.flags.push(arg);
    }
    else positional.push(arg);
  }
  if (positional.length > 0) cli.command = positional[0]!;
  if (positional.length > 1) cli.file = positional[1]!;
  cli.files = positional.slice(1);
  return cli;
}

// Devolve o código de saída; quem chama grava em `process.exitCode` e deixa o loop drenar
// (`process.exit()` logo após I/O de processo filho pode abortar com UV_HANDLE_CLOSING no Node 24/Windows).
async function browserCommand(action: string): Promise<number> {
  // Plataforma sem shell pinado: erro com código e hint (E_BROWSER_PLATFORM_UNSUPPORTED), nunca o pin de outra.
  let pinned: BrowserPin;
  try {
    pinned = pinnedBrowser();
  } catch (error) {
    if (!(error instanceof BrowserPlatformError)) throw error;
    process.stderr.write(`${error.message}
`);
    return 1;
  }

  if (action === "check") {
    const pin = await checkPinnedBrowser();
    if (!pin.present) {
      process.stderr.write("shell pinado ausente: rode `frankframes browser install`\n");
      return 1;
    }
    if (!pin.matches) {
      process.stderr.write(`digest não confere em ${pin.path}\nesperado ${pinned.sha256}\nobtido   ${pin.digest}\n`);
      return 1;
    }
    process.stdout.write(`ok ${pinned.version} · ${pin.path}\n`);
    return 0;
  }

  if (action !== "install") {
    process.stderr.write(`ação desconhecida: ${action}\n\n${HELP}\n`);
    return 2;
  }

  const step = await ensureBrowser();
  if (step.state === "falhou") {
    process.stderr.write(`falha ao instalar o Chrome: ${step.detail}\n`);
    return 1;
  }
  process.stdout.write(`ok ${step.detail}\n`);
  return 0;
}

const CLI_VERSION_ERROR: CliCode = "E_VERSION_UNREADABLE";

async function resolveCliTranscriber(provider: string | undefined, language: string | undefined): Promise<Transcriber> {
  if (provider !== undefined && !["local", "faster-whisper", "groq", "openai-compatible"].includes(provider))
    throw new Error(`Provedor de transcrição inválido: ${provider}`);
  const config = provider === undefined ? {} : await studioTranscribeConfig(provider as NonNullable<ProviderConfig["provider"]>);
  return resolveProvider({ provider: provider as ProviderConfig["provider"], language, ...config });
}

async function transcribeForCli(transcriber: Transcriber, file: string, language: string | undefined, signal: AbortSignal) {
  const run = () => transcriber.transcribe(file, { language, signal });
  if (transcriber.name !== "local" && transcriber.name !== "faster-whisper") return run();
  process.stderr.write("Aguardando recursos de vídeo, se ocupados…\n");
  return withStudioGpuSlot(run, signal);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // Ajuda antes de tudo (inclusive dos parsers próprios de `frames`/`generate`): nada é lido, criado ou iniciado.
  if (wantsHelp(argv)) {
    process.stdout.write(`${HELP}\n`);
    process.exitCode = 0;
    return;
  }
  // `--version` antes de tudo: lê o `package.json` do pacote cli (no tarball do release ele fica ao lado de `src/`).
  if (argv[0] === "--version" || argv[0] === "-v") {
    try {
      const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
      if (typeof manifest.version !== "string") throw new Error("package.json sem campo version");
      process.stdout.write(`${manifest.version}\n`);
    } catch (error) {
      process.stderr.write(`${CLI_VERSION_ERROR}: ${(error as Error).message}\n  dica: reinstale o pacote (npm i -g @frankframes/cli) ou rode a partir de um clone completo\n`);
      process.exitCode = 1;
    }
    return;
  }
  if (argv[0] === "iphone-review") {
    const args = argv.slice(1);
    if (args.length !== 4 || args[1] !== "-o" || args[3] !== "--allow-h264" || !args[0] || !args[2] || args[0].startsWith("-") || args[2].startsWith("-")) {
      process.stderr.write("erro: uso: frankframes iphone-review <master> -o <revisão.mp4> --allow-h264\n");
      process.exitCode = 1;
      return;
    }
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.stderr.write("aviso: H.264/AVC pode estar sujeito a patentes e licenças; o opt-in não concede direitos.\n");
    try {
      const pair = await resolveFfmpeg();
      process.stderr.write("Aguardando recursos de vídeo, se ocupados…\n");
      await withStudioGpuSlot(() => createIphoneReview({ input: args[0]!, output: args[2]!, ...pair, allowH264: true, signal: controller.signal }), controller.signal);
      process.stdout.write(`revisão publicada: ${args[2]}\n`);
    } catch (error) {
      process.stderr.write(`erro: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = controller.signal.aborted ? 130 : 1;
    } finally { process.off("SIGINT", stop); }
    return;
  }
  if (argv[0] === "reframe") {
    process.exitCode = await runReframeCommand(argv.slice(1));
    return;
  }

  // `frames` tem parser próprio (`--at`): não passa por `parseCli`.
  if (argv[0] === "frames") {
    process.exitCode = await runFramesCommand(argv.slice(1));
    return;
  }
  // `generate` também: pedido em texto e flags próprias (`--format`, `--attempts`…).
  if (argv[0] === "generate") {
    process.exitCode = await runGenerateCommand(argv.slice(1));
    return;
  }
  let cli: Cli;
  try {
    cli = parseCli(argv);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n\n${HELP}\n`);
    process.exit(2);
  }

  if (cli.command === "help" || cli.command === "") {
    process.stdout.write(`${HELP}\n`);
    process.exit(0);
  }

  if (!isCommand(cli.command)) {
    process.stderr.write(`comando desconhecido: ${cli.command}\n\n${HELP}\n`);
    process.exit(2);
  }

  if (cli.command === "browser") {
    process.exitCode = await browserCommand(cli.file ?? "check");
    return;
  }

  if (cli.command === "setup") {
    // `process.exit()` logo após fetch pode abortar com UV_HANDLE_CLOSING no Node 24/Windows.
    process.exitCode = await runSetup({ check: cli.flags.includes("--check"), fontsOnly: cli.flags.includes("--fonts-only") });
    return;
  }

  if (cli.command === "upgrade") {
    try {
      process.exitCode = await runUpgrade({ apply: cli.flags.includes("--apply") });
      return;
    } catch (error) {
      process.stderr.write(`erro ao verificar atualização: ${(error as Error).message}\n`);
      process.exitCode = 1;
      return;
    }
  }

  if (cli.command === "doctor") {
    process.exitCode = await runDoctor();
    return;
  }

  if (cli.command === "init") {
    await runInit(cli.file ?? ".");
    process.exit(0);
  }

  if (cli.command === "skill") {
    if (cli.file !== "install") {
      process.stderr.write("uso: frankframes skill install [--cursor] [diretório]\n");
      process.exit(2);
    }
    const cursor = cli.flags.includes("--cursor");
    const destination = process.argv.filter((arg) => !arg.startsWith("-"))[3] ?? ".";
    await runSkillInstall(cursor ? "cursor" : "claude", destination);
    process.exit(0);
  }

  if (cli.command === "gallery") {
    const port = cli.port ?? 0;
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      process.stderr.write(`porta inválida: ${cli.port}\n`);
      process.exit(2);
    }
    const server = await startGallery({ ...(cli.root !== undefined ? { root: resolve(cli.root) } : {}), port });
    process.stdout.write(`galeria ${server.url}/\nCtrl+C encerra\n`);
    const stopped = Promise.withResolvers<void>();
    const stop = (): void => {
      server.close().then(stopped.resolve, stopped.reject);
    };
    process.once("SIGINT", stop);
    try {
      await stopped.promise;
    } finally {
      process.off("SIGINT", stop);
    }
    process.exitCode = 0;
    return;
  }

  const layeredFlag = cli.flags.find((flag) => flag === "--layered" || flag === "--vram");
  if (layeredFlag !== undefined && (cli.command !== "render" || cli.batch !== undefined || cli.files.length > 1)) {
    process.stderr.write(`${layeredFlag} vale no render de um único arquivo HTML\n`);
    process.exit(2);
  }
  if (cli.command === "render" && (cli.batch !== undefined || cli.files.length > 1)) {
    const conflict = cli.batch !== undefined
      ? [...cli.files.map(() => "um HTML"), ...cli.given, ...(cli.flags.includes("--no-loudness") ? ["--no-loudness"] : []), ...(cli.keep ? ["--keep"] : [])]
      : cli.keep ? ["--keep"] : [];
    if (conflict.length > 0) {
      process.stderr.write(
        cli.batch !== undefined
          ? `--batch já traz entradas e opções no arquivo do lote; remova: ${[...new Set(conflict)].join(", ")}\n`
          : "--keep não vale em lote (cada job apaga a própria pasta de trabalho)\n",
      );
      process.exit(2);
    }
    process.exitCode = await runBatchCommand({
      files: cli.files,
      ...(cli.batch !== undefined ? { batchFile: cli.batch } : {}),
      ...(cli.out !== undefined ? { out: cli.out } : {}),
      codec: cli.codec,
      preset: cli.preset,
      ...(cli.gpu !== undefined ? { gpu: cli.gpu } : {}),
      ...(cli.workers !== undefined ? { workers: cli.workers } : {}),
      ...(cli.concurrency !== undefined ? { concurrency: cli.concurrency } : {}),
      noLoudness: cli.flags.includes("--no-loudness"),
      json: cli.json,
    });
    return;
  }
  if (cli.concurrency !== undefined) {
    process.stderr.write("--concurrency só vale em lote (várias entradas ou --batch)\n");
    process.exit(2);
  }

  const entry = cli.file;
  if (entry === undefined) {
    process.stderr.write(`arquivo ausente\n\n${HELP}\n`);
    process.exit(2);
  }

  if (cli.command === "lint") {
    const html = readFileSync(entry, "utf8");
    const composition = loadComposition(html);
    if (cli.json) {
      process.stdout.write(`${JSON.stringify(lintReport(html, entry), null, 2)}\n`);
    } else {
      const { duration } = composition;
      const seconds = duration.kind === "unresolved" ? "não resolvida" : `${duration.seconds.toFixed(3)}s`;
      process.stdout.write(`${entry}: ${composition.id || "(sem id)"} · ${composition.fps.num}/${composition.fps.den} fps · ${seconds}\n`);
      for (const clip of composition.clips) {
        process.stdout.write(`  ${clip.id.padEnd(20)} start=${clip.start ?? "?"} end=${clip.end ?? "?"}\n`);
      }
      for (const d of composition.diagnostics) {
        process.stdout.write(`${d.severity === "error" ? "erro" : "aviso"} ${d.code}${d.clipId ? ` [${d.clipId}]` : ""}: ${d.message}\n`);
        if (d.hint) process.stdout.write(`  → ${d.hint}\n`);
      }
    }
    process.exit(composition.ok ? 0 : 1);
  }

  if (cli.command === "transcribe") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    try {
      const transcriber = await resolveCliTranscriber(cli.provider, cli.language);
      const result = await transcribeForCli(transcriber, entry, cli.language, controller.signal);
      controller.signal.throwIfAborted();
      if (cli.json) {
        process.stdout.write(`${JSON.stringify({ provider: result.provider, text: result.text, segments: result.segments, words: result.words }, null, 2)}\n`);
      } else {
        process.stdout.write(`${result.provider}: ${result.segments.length} segmento(s)\n${result.text}\n`);
      }
      process.exitCode = 0;
      return;
    } catch (error) {
      const err = error as { code?: string; message: string };
      process.stderr.write(`erro ${err.code ?? "E_TRANSCRIBE"}: ${err.message}\n`);
      process.exitCode = controller.signal.aborted ? 130 : 1;
      return;
    } finally { process.off("SIGINT", stop); }
  }

  if (cli.command === "captions") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    const outPath = resolve(cli.out ?? "legenda.html");
    const { width, height } = cli.size ?? { width: 1920, height: 1080 };
    try {
      await assertCaptionOutputDistinct(entry, outPath);
      const transcriber = await resolveCliTranscriber(cli.provider, cli.language);
      const result = await transcribeForCli(transcriber, entry, cli.language, controller.signal);
      controller.signal.throwIfAborted();
      const segments = result.segments.map((segment) => ({
        ...segment,
        words: (result.words ?? []).filter((word) => word.start >= segment.start - 0.01 && word.start < segment.end),
      }));
      const html = buildCaptionComposition(segments, {
        ...(Number.isFinite(width) ? { width } : {}),
        ...(Number.isFinite(height) ? { height } : {}),
        ...(cli.captionStyle !== undefined ? { style: cli.captionStyle as import("@frankframes/producer").CaptionStyle } : {}),
        ...(cli.motion !== undefined ? { motion: { enter: cli.motion } } : {}),
        ...(cli.maxWords !== undefined ? { maxWords: cli.maxWords } : {}),
      });
      await publishCaption(entry, outPath, html, { signal: controller.signal });
      const spoken = countKaraokeWords(segments);
      const mode = spoken > 0 ? `karaokê (${spoken} palavras)` : "por frase: o provedor não devolveu tempo por palavra";
      process.stdout.write(`${outPath} · ${result.segments.length} segmento(s) · ${result.provider} · ${mode}\n`);
      process.exitCode = 0;
      return;
    } catch (error) {
      const err = error as { code?: string; message: string };
      process.stderr.write(`erro ${err.code ?? "E_CAPTIONS"}: ${err.message}\n`);
      process.exitCode = controller.signal.aborted ? 130 : 1;
      return;
    } finally { process.off("SIGINT", stop); }
  }

  if (cli.command === "models") {
    if (cli.file !== "install") {
      process.stderr.write(`uso: frankframes models install whisper-large-v3-turbo\n`);
      process.exit(2);
    }
    const dest = resolve("vendor", "models", "ggml-large-v3-turbo.bin");
    process.stderr.write("baixando ggml-large-v3-turbo (~1.5 GB) — só acontece por este comando\n");
    const installed = await installLocalModel({
      modelUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
      destPath: dest,
    });
    process.stdout.write(`${installed.path} · ${(installed.bytes / 1e9).toFixed(2)} GB\n`);
    process.exitCode = 0;
    return;
  }

  if (cli.command === "blocks") {
    const action = entry;
    if (action === "list") {
      for (const block of listBlocks()) {
        process.stdout.write(`${block.slug.padEnd(16)} ${block.durationSeconds}s  ${block.name} — ${block.summary}\n`);
      }
      process.exit(0);
    }
    if (action === "index") {
      const index = await buildCatalogIndex();
      if (cli.json) {
        process.stdout.write(`${JSON.stringify(index, null, 2)}\n`);
      } else {
        for (const block of index) {
          process.stdout.write(
            `${block.slug.padEnd(20)} ${block.durationSeconds}s  ${block.width}x${block.height}  ${(block.sizeBytes / 1024).toFixed(1)} KiB  ${block.sha256.slice(0, 12)}…  ${block.name}\n`,
          );
        }
        const bytes = index.reduce((total, block) => total + block.sizeBytes, 0);
        process.stdout.write(`${index.length} bloco(s) · ${(bytes / 1024 / 1024).toFixed(2)} MiB de HTML\n`);
      }
      process.exit(0);
    }
    if (action === "publish") {
      const destination = process.argv[4];
      if (destination === undefined || destination.startsWith("-")) {
        process.stderr.write("uso: frankframes blocks publish <destino>\n");
        process.exit(2);
      }
      const published = await publishCatalog(destination);
      process.stdout.write(
        `${resolve(destination)} · ${published.files} arquivo(s) · ${(published.bytes / 1024 / 1024).toFixed(2)} MiB (${published.bytes} bytes)\n`,
      );
      process.exit(0);
    }
    if (action === "serve") {
      const root = process.argv[4] === undefined || process.argv[4]!.startsWith("-") ? resolve("out", "catalog") : process.argv[4]!;
      const port = cli.port ?? 0;
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        process.stderr.write(`porta inválida: ${cli.port}\n`);
        process.exit(2);
      }
      const server = await serveCatalog(root, port);
      process.stdout.write(`servindo ${resolve(root)} em ${server.url}\nCtrl+C encerra\n`);
      const stopped = Promise.withResolvers<void>();
      const stop = (): void => {
        server.close().then(stopped.resolve, stopped.reject);
      };
      process.once("SIGINT", stop);
      try {
        await stopped.promise;
      } finally {
        process.off("SIGINT", stop);
      }
      process.exitCode = 0;
      return;
    }
    if (action === "add") {
      const slug = process.argv[4];
      if (slug === undefined) {
        process.stderr.write("uso: frankframes blocks add <slug> [destino]\n");
        process.exit(2);
      }
      const target = resolve(process.argv[5] ?? "bloco");
      if (/^https?:\/\//.test(slug)) {
        try {
          const installed = await installBlockFromUrl(slug, target);
          process.stdout.write(`${installed.destination} · ${installed.bytes} bytes · sha256 ${installed.sha256.slice(0, 12)}…\n`);
          // `process.exit()` logo após fetch aborta no Node 24/Windows.
          process.exitCode = 0;
          return;
        } catch (error) {
          process.stderr.write(`falha ao instalar: ${(error as Error).message}\n`);
          process.exitCode = 1;
          return;
        }
      }
      try {
        await installBlock(slug, target);
      } catch (error) {
        if (!(error instanceof UnknownBlockError)) throw error;
        process.stderr.write(`${error.code}: ${error.message} (passe um slug local ou uma URL; ${error.hint})\n`);
        process.exit(2);
      }
      process.stdout.write(`${target} (${readBlock(slug).length} bytes de HTML)\n`);
      process.exit(0);
    }
    process.stderr.write("uso: frankframes blocks list|add|index|publish|serve\n");
    process.exit(2);
  }

  if (cli.command === "preview") {
    const pair = await resolveFfmpeg();
    let prepared = await prepare({ entry, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe });

    // Mix do preview = mesmo grafo do render. Falha vira aviso na barra, nunca derruba o vídeo.
    const audioDir = resolve(assetPath("cache", "preview-audio"));
    const mixPreviewAudio = async (source: typeof prepared): Promise<PreviewAudioConfig | undefined> => {
      const mixStarted = Date.now();
      try {
        const result = await renderPreviewAudio({ prepared: source, ffmpeg: pair.ffmpeg, cacheDir: audioDir });
        if (result === null) return undefined;
        if ("disabled" in result) return { disabled: result.disabled };
        process.stdout.write(`áudio do preview ${result.cached ? "do cache" : "mixado"} em ${Date.now() - mixStarted} ms\n`);
        for (const warning of result.warnings) process.stderr.write(`áudio: ${warning}\n`);
        return { src: `/__ff_audio/${result.key}.wav`, warnings: result.warnings };
      } catch (error) {
        const text =
          error instanceof PreviewAudioError
            ? `${error.code}: ${error.message} (${error.hint})`
            : `E_PREVIEW_AUDIO: ${(error as Error).message}`;
        process.stderr.write(`${text}\n`);
        return { error: text };
      }
    };
    const firstAudio = await mixPreviewAudio(prepared);

    // O servidor lê `page`/`manifest` a cada request: mutar o objeto já recarrega.
    const page = { path: basename(entry), html: prepared.compiledHtml };
    const serverOptions: Parameters<typeof startServer>[1] = {
      page,
      live: true,
      preview: { fps: prepared.fps, frames: prepared.totalFrames, id: prepared.composition.id },
      audioDir,
      ...(firstAudio !== undefined ? { audio: firstAudio } : {}),
      ...(prepared.manifest !== undefined ? { manifest: prepared.manifest } : {}),
      ...(prepared.mediaDir !== undefined ? { mediaRoot: prepared.mediaDir } : {}),
    };
    const server = await startServer(prepared.entryDir, serverOptions);

    const url = `${server.url}${basename(entry)}`;
    process.stdout.write(`preview ${url}\n${prepared.totalFrames} frames · ${prepared.seconds.toFixed(3)}s · Ctrl+C encerra\n`);
    if (cli.flags.includes("--open")) {
      openBrowser(url);
    }

    let recompiling = false;
    let pending = false;
    const recompile = async (): Promise<void> => {
      if (recompiling) {
        pending = true;
        return;
      }
      recompiling = true;
      const started = Date.now();
      try {
        const next = await prepare({ entry, ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe });
        page.html = next.compiledHtml;
        serverOptions.manifest = next.manifest;
        serverOptions.preview = { fps: next.fps, frames: next.totalFrames, id: next.composition.id };
        const nextAudio = await mixPreviewAudio(next);
        if (nextAudio !== undefined) serverOptions.audio = nextAudio;
        else delete serverOptions.audio;
        prepared = next;
        server.notify();
        process.stdout.write(`recompilado em ${Date.now() - started} ms · ${next.totalFrames} frames\n`);
      } catch (error) {
        process.stderr.write(`erro ao recompilar: ${(error as Error).message}\n`);
      } finally {
        recompiling = false;
        if (pending) {
          pending = false;
          void recompile();
        }
      }
    };

    const timer: { handle?: NodeJS.Timeout } = {};
    const watcher = watch(prepared.entryDir, { recursive: true }, (_event, file) => {
      if (typeof file === "string" && /(^|[\\/])(node_modules|\.git|out)([\\/]|$)/.test(file)) return;
      if (timer.handle) clearTimeout(timer.handle);
      timer.handle = setTimeout(() => void recompile(), 120);
    });
    watcher.on("error", (error) => process.stderr.write(`watcher: ${error.message}\n`));

    // Encerramento sem `process.exit()`: fecha watcher, timer e servidor e deixa o loop drenar.
    const stop = Promise.withResolvers<number>();
    let closing = false;
    const shutdown = (code: number): void => {
      if (closing) return;
      closing = true;
      watcher.close();
      if (timer.handle) clearTimeout(timer.handle);
      void server
        .close()
        .catch((error: unknown) => {
          // Falha ao fechar não impede o encerramento, mas aparece.
          process.stderr.write(`[frankframes] falha ao fechar o servidor: ${error instanceof Error ? error.message : String(error)}\n`);
        })
        .finally(() => stop.resolve(code));
    };
    process.on("SIGINT", () => shutdown(0));
    process.on("SIGTERM", () => shutdown(0));
    process.exitCode = await stop.promise;
    return;
  }

  if (cli.command === "studio") {
    if (cli.file === undefined) {
      process.stderr.write("uso: frankframes studio <arquivo.html> [--port N]\n");
      process.exit(2);
    }
    const server = await startStudio({ entry: resolve(cli.file), rememberProject: true, ...(cli.port !== undefined ? { port: cli.port } : {}) });
    process.stdout.write(`studio ${server.url}\n`);
    const stopped = Promise.withResolvers<void>();
    const stop = (): void => {
      server.close().then(stopped.resolve, stopped.reject);
    };
    process.once("SIGINT", stop);
    try {
      await stopped.promise;
    } finally {
      process.off("SIGINT", stop);
    }
    process.exitCode = 0;
    return;
  }

  if (cli.command !== "render") {
    process.stderr.write(`comando desconhecido: ${cli.command}\n\n${HELP}\n`);
    process.exit(2);
  }

  const pair = await resolveFfmpeg();
  for (const warning of pair.warnings) process.stderr.write(`aviso: ${warning}\n`);
  const ffmpeg = pair.ffmpeg;
  const ffprobe = pair.ffprobe;
  const outPath = cli.out !== undefined ? resolve(cli.out) : defaultOutput(entry, cli.codec);

  try {
    const route = await cliRenderPolicy({ codec: cli.codec, ...(cli.gpu === undefined ? {} : { gpu: cli.gpu }), vram: cli.flags.includes("--vram") });
    await guardEncoder({
      pair,
      codec: cli.codec,
      onWarning: (warning) => process.stderr.write(`aviso licença: ${warning}\n`),
    });

    process.stderr.write("Aguardando recursos de vídeo, se ocupados…\n");
    const result = await withStudioGpuSlot(() => renderComposition({
      entry,
      outPath,
      ffmpeg,
      ffprobe,
      codec: cli.codec,
      preset: cli.preset,
      ...(cli.workers !== undefined ? { workers: cli.workers } : {}),
      keepWorkDir: cli.keep,
      ...(cli.flags.includes("--layered") ? { layered: true } : {}),
      ...route,
      ...(cli.flags.includes("--no-loudness") ? { loudness: false } : {}),
      onProgress: (stage: RenderStage, percent: number, message?: string) => {
        if (cli.json) return;
        process.stderr.write(`[${stage}] ${percent}%${message ? ` ${message}` : ""}\n`);
      },
    }));

    if (cli.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            outPath: result.outPath,
            frames: result.frames,
            durationSeconds: result.durationSeconds,
            codec: result.codec,
            preset: result.preset,
            hasAudio: result.hasAudio,
            videoRoute: result.videoRoute ?? null,
            warnings: result.warnings,
            frameHashes: result.hashes.size,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      process.stdout.write(`${result.outPath} · ${result.frames} frames · ${result.durationSeconds.toFixed(3)}s · ${result.codec}/${result.preset} · rota ${result.videoRoute ?? "não informada"}\n`);
    }
    process.exitCode = 0;
  } catch (error) {
    process.exitCode = 1;
    if (cli.json) {
      process.stdout.write(`${JSON.stringify(toErrorPayload(error), null, 2)}\n`);
      return;
    }
    if (error instanceof RenderError) {
      process.stderr.write(`erro ${error.code} no estágio ${error.stage}: ${error.message}\n`);
      for (const d of error.diagnostics.filter((x) => x.severity === "error")) {
        process.stderr.write(`  ${d.code}${d.clipId ? ` [${d.clipId}]` : ""}: ${d.message}\n`);
        if (d.hint) process.stderr.write(`  → ${d.hint}\n`);
      }
    } else {
      process.stderr.write(`erro: ${(error as Error).message}\n`);
    }
  }
}

await main();
