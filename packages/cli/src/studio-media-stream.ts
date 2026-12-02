// FrankFrames — proprietário. Ver LICENSE na raiz.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Serve somente um arquivo já autorizado pelo chamador, sem carregá-lo inteiro na RAM. */
export async function streamStudioMedia(req: IncomingMessage, res: ServerResponse, file: string, type: string, streams: Set<Promise<void>>, noStore = false): Promise<void> {
  const size = (await stat(file)).size;
  const range = req.headers.range;
  let start = 0, end = size - 1;
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const first = match?.[1] ?? "", last = match?.[2] ?? "";
    const n = Number(first), m = Number(last);
    if (!match || size === 0 || (!first && !last) || (first && (!Number.isSafeInteger(n) || n >= size)) || (last && !Number.isSafeInteger(m)) || (!first && m === 0) || (first && last && m < n)) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }); res.end(); return;
    }
    if (!first) start = Math.max(0, size - m);
    else { start = n; if (last) end = Math.min(end, m); }
  }
  res.writeHead(range ? 206 : 200, {
    "Content-Type": type, "Content-Length": Math.max(0, end - start + 1), "Accept-Ranges": "bytes",
    ...(noStore ? { "Cache-Control": "no-store" } : {}),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
  });
  if (size === 0) { res.end(); return; }
  const stream = createReadStream(file, { start, end });
  const closed = new Promise<void>((resolve) => stream.once("close", resolve));
  streams.add(closed);
  void closed.then(() => streams.delete(closed));
  stream.on("error", (error) => res.destroy(error));
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}
