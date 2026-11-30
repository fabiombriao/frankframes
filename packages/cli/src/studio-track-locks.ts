// FrankFrames — proprietário. Ver LICENSE na raiz.
import { parse } from "parse5";
import { findRoot, isHost, isTimed, loadComposition } from "@frankframes/contract";
import type { ResolvedClip } from "@frankframes/contract";

/** Tipo de linha da timeline. Imagem e subcomposição ocupam linha de vídeo. */
export function clipKind(clip: ResolvedClip): "audio" | "video" | "text" {
  if (clip.tag === "audio") return "audio";
  if (clip.tag === "video" || clip.tag === "img" || clip.isSubComposition) return "video";
  return "text";
}

export function clipTrackKey(clip: ResolvedClip): string {
  return `${clipKind(clip)}:${clip.track}`;
}

type Node = Parameters<typeof findRoot>[0] & {
  childNodes?: Node[];
  sourceCodeLocation?: { startOffset: number; endOffset: number } | null;
};

function trackSnapshot(source: string, keys: ReadonlySet<string>) {
  const doc = parse(source, { sourceCodeLocationInfo: true }) as unknown as Node;
  const root = findRoot(doc) as Node | undefined;
  const nodes: Node[] = [];
  const visit = (node: Node): void => {
    if (isTimed(node) || isHost(node)) nodes.push(node);
    else for (const child of node.childNodes ?? []) visit(child);
  };
  for (const child of root?.childNodes ?? []) visit(child);
  const composition = loadComposition(source);
  if (!composition.ok || nodes.length !== composition.clips.length) return null;
  return composition.clips.flatMap((clip, index) => {
    const key = clipTrackKey(clip);
    if (!keys.has(key)) return [];
    const loc = nodes[index]!.sourceCodeLocation;
    return [{ key, start: clip.start, end: clip.end, markup: loc && source.slice(loc.startOffset, loc.endOffset) }];
  });
}

/** Confronta ordem, conteúdo autoral e tempos resolvidos de cada clipe nas faixas travadas. */
export function changedLockedTrack(before: string, after: string, locks: ReadonlySet<string>): boolean {
  const previous = trackSnapshot(before, locks);
  const next = trackSnapshot(after, locks);
  return previous === null || next === null || JSON.stringify(previous) !== JSON.stringify(next);
}
