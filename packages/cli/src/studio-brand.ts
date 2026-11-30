// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FONT_CATALOG } from "@frankframes/engine";
import { JournalError, withJournalLock } from "./studio-transaction-journal.ts";

export class BrandKitError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type BrandShape = "rectangle" | "rounded" | "ellipse";
export const brandRaster = /^\.(?:png|jpe?g|webp|gif)$/i;
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const imageRef = /^[\da-f]{64}\.(?:png|jpe?g|webp|gif)$/;
const maxKitBytes = 1024 * 1024;
export const maxStickerBytes = 24 * 1024 * 1024;

type Fields = { id: string; name: string; origin: string };
export type BrandAsset = Fields & (
  | { kind: "color"; color: string }
  | { kind: "font"; family: string }
  | { kind: "shape"; shape: BrandShape; color: string }
  | { kind: "sticker"; file: string; sourceName: string }
  | { kind: "template"; text: string; family: string; shape: BrandShape; color: string; textColor: string }
);
export interface BrandKit { id: string; revision: string; name: string; origin: string; assets: BrandAsset[] }

const invalid = (message: string): never => { throw new BrandKitError(400, "E_BRAND_INVALID", message); };
export function brandObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid("Dados do kit inválidos.");
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, limit: number): string {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result || result.length > limit || /\0/.test(result)) return invalid(label + " precisa ter de 1 a " + limit + " caracteres.");
  return result;
}
const color = (value: unknown): string =>
  typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value) ? value.toLowerCase() : invalid("Informe uma cor hexadecimal (#RRGGBB).");
const shape = (value: unknown): BrandShape =>
  value === "rectangle" || value === "rounded" || value === "ellipse" ? value : invalid("Escolha uma forma da biblioteca.");
const family = (value: unknown): string =>
  typeof value === "string" && FONT_CATALOG.some(font => font.name === value) ? value : invalid("Escolha uma família de fontes do catálogo local.");

export function parseBrandAsset(value: unknown, sticker?: Pick<Extract<BrandAsset, { kind: "sticker" }>, "file" | "sourceName">): BrandAsset {
  const data = brandObject(value);
  const id = data.id ?? randomUUID();
  if (typeof id !== "string" || !uuid.test(id)) return invalid("ID do ativo inválido.");
  const common = { id, name: text(data.name, "Nome do ativo", 100), origin: text(data.origin, "Procedência do ativo", 500) };
  switch (data.kind) {
    case "color": return { ...common, kind: "color", color: color(data.color) };
    case "font": return { ...common, kind: "font", family: family(data.family) };
    case "shape": return { ...common, kind: "shape", shape: shape(data.shape), color: color(data.color) };
    case "template": return { ...common, kind: "template", text: text(data.text, "Texto modelo", 600), family: family(data.family),
      shape: shape(data.shape), color: color(data.color), textColor: color(data.textColor) };
    case "sticker": {
      const file = sticker?.file ?? data.file;
      if (typeof file !== "string" || !imageRef.test(file)) return invalid("Escolha uma imagem local para o adesivo.");
      return { ...common, kind: "sticker", file, sourceName: text(sticker?.sourceName ?? data.sourceName, "Arquivo original", 260) };
    }
    default: return invalid("Escolha uma categoria de ativo.");
  }
}

export function brandMetadata(value: unknown): { name: string; origin: string } {
  const data = brandObject(value);
  return { name: text(data.name, "Nome do kit", 100), origin: text(data.origin, "Procedência do kit", 500) };
}

function kitPath(root: string, id: string): string {
  if (!uuid.test(id)) throw new BrandKitError(404, "E_BRAND_NOT_FOUND", "Kit de marca não encontrado.");
  return join(root, id + ".json");
}
function safeRegular(path: string, maxBytes: number): void {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw new BrandKitError(400, "E_BRAND_INVALID", "Arquivo inválido na biblioteca de identidade.");
}
export function readBrandKit(root: string, id: string): BrandKit {
  const file = kitPath(root, id);
  try { safeRegular(file, maxKitBytes); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new BrandKitError(404, "E_BRAND_NOT_FOUND", "Kit de marca não encontrado.");
    throw error;
  }
  const data = brandObject(JSON.parse(readFileSync(file, "utf8")));
  if (data.id !== id || typeof data.revision !== "string" || !uuid.test(data.revision) || !Array.isArray(data.assets)) {
    throw new BrandKitError(400, "E_BRAND_INVALID", "Metadados do kit estão corrompidos.");
  }
  const assets = data.assets.map(item => {
    if (typeof brandObject(item).id !== "string") return invalid("Ativo sem identificador.");
    return parseBrandAsset(item);
  });
  if (new Set(assets.map(item => item.id)).size !== assets.length) return invalid("Identificador de ativo repetido.");
  return { id, revision: data.revision, ...brandMetadata(data), assets };
}
export function listBrandKits(root: string): BrandKit[] {
  let files: string[];
  try { files = readdirSync(root); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  return files.filter(name => name.endsWith(".json") && uuid.test(name.slice(0, -5)))
    .map(name => readBrandKit(root, name.slice(0, -5))).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

function atomicFile(file: string, content: string | Buffer): void {
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, content, { flag: "wx", flush: true });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}
export function saveBrandKit(
  root: string, expected: { id: string; revision: string } | null, edit: (current: BrandKit | null) => Pick<BrandKit, "name" | "origin" | "assets">,
): BrandKit {
  mkdirSync(root, { recursive: true });
  try {
    return withJournalLock(root, () => {
      const current = expected && readBrandKit(root, expected.id);
      if (current && current.revision !== expected!.revision) throw new BrandKitError(409, "E_BRAND_CONFLICT", "O kit mudou em outra sessão. Atualize antes de salvar.");
      const kit = { ...edit(current), id: current?.id ?? randomUUID(), revision: randomUUID() };
      const content = JSON.stringify(kit, null, 2) + "\n";
      if (Buffer.byteLength(content) > maxKitBytes) return invalid("O cadastro do kit ultrapassa 1 MiB.");
      atomicFile(kitPath(root, kit.id), content);
      return kit;
    });
  } catch (error) {
    if (error instanceof JournalError && error.code === "E_JOURNAL_LOCKED") {
      throw new BrandKitError(409, "E_BRAND_CONFLICT", "A biblioteca está sendo atualizada em outra sessão. Tente de novo.");
    }
    throw error;
  }
}

const hash = (data: Buffer): string => createHash("sha256").update(data).digest("hex");
export function brandStickerRef(data: Buffer, extension: string): string {
  if (!brandRaster.test(extension) || data.length === 0 || data.length > maxStickerBytes) {
    return invalid("O adesivo precisa ser uma imagem PNG, JPEG, WebP ou GIF de até 24 MiB.");
  }
  return hash(data) + extension.toLowerCase();
}

/** Chamado dentro da mesma seção crítica que publica o cadastro. */
export function storeBrandSticker(root: string, file: string, bytes: Buffer): void {
  const folder = join(root, "images");
  mkdirSync(folder, { recursive: true });
  const info = lstatSync(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) return invalid("Diretório de adesivos inválido.");
  const target = join(folder, file);
  try { readBrandSticker(root, file); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  atomicFile(target, bytes);
}
export function readBrandSticker(root: string, file: string): Buffer {
  if (!imageRef.test(file)) return invalid("Referência de adesivo inválida.");
  const folder = join(root, "images");
  const info = lstatSync(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) return invalid("Diretório de adesivos inválido.");
  const target = join(folder, file);
  safeRegular(target, maxStickerBytes);
  const bytes = readFileSync(target);
  if (hash(bytes) !== file.split(".")[0]) throw new BrandKitError(409, "E_BRAND_CONFLICT", "Os bytes do adesivo mudaram desde o cadastro.");
  return bytes;
}

const escape = (value: string): string => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const border = (shape: BrandShape): string => shape === "ellipse" ? "50%" : shape === "rounded" ? "12%" : "0";
/** O título guarda fundo e texto em dois clips independentes. */
export function brandMarkup(
  kit: BrandKit, item: BrandAsset, ids: string[], track: number, start: number, duration: number, width: number, height: number, src?: string,
): string[] {
  const mark = (index: number, label: string) => 'data-clip-id="' + ids[index] + '" data-track="' + (track + index) +
    '" data-start="' + start + '" data-duration="' + duration + '" data-ff-label="' + escape(label) +
    '" data-ff-brand-origin="' + escape(kit.name + " · " + item.origin) + '"';
  const wrap = (tag: string, index: number, label: string, style: string, content = "") =>
    "<" + tag + " " + mark(index, label) + ' style="' + escape(style) + '">' + content + "</" + tag + ">";
  const boxWidth = Math.max(1, Math.round(width * 0.64));
  const boxHeight = Math.max(1, Math.round(height * 0.18));
  const shapeSize = Math.max(1, Math.round(Math.min(width, height) * 0.28));
  const box = (w: number, h: number) => "position:absolute;left:" + Math.round((width - w) / 2) + "px;top:" +
    Math.round((height - h) / 2) + "px;width:" + w + "px;height:" + h + "px;box-sizing:border-box;";
  switch (item.kind) {
    case "color": return [wrap("div", 0, item.name, box(shapeSize, shapeSize) + "background-color:" + item.color + ";")];
    case "shape": return [wrap("div", 0, item.name, box(shapeSize, shapeSize) + "background-color:" + item.color + ";border-radius:" + border(item.shape) + ";")];
    case "font": return [wrap("div", 0, item.name, box(boxWidth, boxHeight) + "font-family:'" + item.family + "';font-size:" +
      Math.max(1, Math.round(height * 0.055)) + "px;color:#ffffff;text-align:center;", escape(item.name))];
    case "sticker": return ['<img ' + mark(0, item.name) + ' src="' + escape(src!) + '" alt="' + escape(item.name) + '" style="' +
      box(shapeSize, shapeSize) + 'object-fit:contain">'];
    case "template": {
      const geometry = box(boxWidth, boxHeight);
      return [
        wrap("div", 0, item.name + " · fundo", geometry + "background-color:" + item.color + ";border-radius:" + border(item.shape) + ";"),
        wrap("div", 1, item.name + " · texto", geometry + "display:grid;place-items:center;padding:" +
          Math.round(boxHeight * 0.10) + "px;font-family:'" +
          item.family + "';font-size:" + Math.max(1, Math.round(height * 0.052)) +
          "px;color:" + item.textColor + ";text-align:center;white-space:pre-wrap;overflow-wrap:anywhere;", escape(item.text)),
      ];
    }
  }
}
