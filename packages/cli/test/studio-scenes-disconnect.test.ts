import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { get, type ServerResponse } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStudio } from "../src/studio-server.ts";
import { withTempDir } from "../../../scripts/test-support/temp.ts";

for (const early of [false, true]) test(`cenas cancela cliente desconectado ${early ? "antes do listener" : "durante o processo"}`, { timeout: 10000 }, async () => {
  await withTempDir("ff-scenes-disconnect-", async dir => {
    const entry = join(dir, "index.html");
    await writeFile(entry, '<main data-composition-id="test" data-width="640" data-height="360" data-fps="30" data-duration="2"><video data-clip-id="v" data-start="0" data-duration="2" src="source.mp4"></video></main>');
    await writeFile(join(dir, "source.mp4"), "fixture");
    const ready = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    let writes = 0;
    let started = false;
    const observe = (res: ServerResponse) => {
      const original = res.writeHead;
      res.writeHead = function (this: ServerResponse, ...args: Parameters<ServerResponse["writeHead"]>) { writes++; return original.apply(this, args); } as typeof res.writeHead;
    };
    const studio = await startStudio({ entry, sceneTestHooks: {
      beforeListener: async res => {
        observe(res);
        if (early) { ready.resolve(); await new Promise<void>(resolve => res.once("close", resolve)); }
      },
      policy: async () => "nvidia",
      detect: signal => new Promise((resolve, reject) => {
        started = true;
        if (early) { reject(new Error("processo não deveria iniciar")); return; }
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { signal });
        child.once("spawn", () => ready.resolve());
        child.once("error", reject);
        child.once("close", () => closed.resolve());
      }),
    } });
    try {
      const request = get(new URL("/api/scenes/v", studio.url));
      request.on("error", () => {});
      await ready.promise;
      request.destroy();
      if (!early) await closed.promise;
    } finally { await studio.close(); }
    assert.equal(started, !early);
    assert.equal(writes, 0);
  });
});

