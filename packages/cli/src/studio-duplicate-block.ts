// FrankFrames — proprietário. Ver LICENSE na raiz.
import { posix } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { applyPatches, duplicateClip, topLevelClip } from "@frankframes/producer";
import { parseChangeManifest, type ChangeManifest } from "./studio-change-manifest.ts";

/** Planeja cópia independente sem gravar arquivos; caminhos são relativos ao projeto. */
export function planIndependentBlockCopy(input: {
  entryPath: string; entry: string; block: string; copyPath: string;
  clipId: string; newId: string; at: number;
}): { manifest: ChangeManifest; warnings: string[] } {
  const composition = loadComposition(input.entry);
  if (!composition.ok) throw new Error("composição principal inválida");
  const clip = topLevelClip(composition, input.clipId, "E_COPY_UNSUPPORTED");
  if (!clip.isSubComposition || !clip.src) throw new Error("clip não aponta para subcomposição");
  const src = clip.src;
  // A cópia fica ao lado do original para conservar referências relativas a mídias e estilos.
  if (src.includes("\\") || src.startsWith("/") || src.includes("?") || src.includes("#") ||
      /^[a-z][a-z0-9+.-]*:/i.test(src) || posix.dirname(src) !== posix.dirname(input.copyPath) ||
      src.toLowerCase() === input.copyPath.toLowerCase() || input.entryPath.toLowerCase() === input.copyPath.toLowerCase())
    throw new Error("caminho de cópia incompatível com a subcomposição");
  const block = loadComposition(input.block);
  if (!block.ok) throw new Error("subcomposição inválida");
  const copied = duplicateClip(input.entry, { clipId: input.clipId, newId: input.newId, at: input.at });
  const entry = applyPatches(copied.source, [{ clipId: input.newId, attributes: { "data-composition-src": input.copyPath, "data-ff-independent-scope": "true" } }]);
  if (!loadComposition(entry).ok) throw new Error("cópia deixaria composição inválida");
  return {
    manifest: parseChangeManifest({ version: 1, changes: [
      { path: input.copyPath, before: null, after: input.block },
      { path: input.entryPath, before: input.entry, after: entry },
    ] }),
    warnings: copied.warnings,
  };
}
