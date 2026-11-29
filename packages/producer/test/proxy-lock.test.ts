import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { acquireProxyPublicationLock, ProxyError } from "../src/proxy.ts";

const moduleUrl = new URL("../src/proxy.ts", import.meta.url).href;
function holder(dir: string) {
  const script = `import { acquireProxyPublicationLock } from ${JSON.stringify(moduleUrl)};
const release = await acquireProxyPublicationLock(process.argv[1]);
console.log('locked');
process.stdin.resume();
process.stdin.on('end', () => { release(); });`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir], { stdio: ["pipe", "pipe", "pipe"] });
  return child;
}
async function started(child: ReturnType<typeof holder>) {
  const [data] = await once(child.stdout, "data");
  assert.match(String(data), /locked/);
}

test("lock de publicação entre processos resiste a cancelamento e crash", { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy-lock-"));
  const first = holder(dir);
  let second: ReturnType<typeof holder> | undefined;
  try {
    await started(first);
    second = holder(dir);
    let acquired = false;
    second.stdout.once("data", () => { acquired = true; });
    const controller = new AbortController();
    const waiting = acquireProxyPublicationLock(dir, controller.signal);
    setTimeout(() => controller.abort(), 250);
    await assert.rejects(waiting, (e: unknown) => e instanceof ProxyError && e.code === "E_PROXY_CANCELED");
    assert.equal(acquired, false);
    const secondStarted = started(second);
    first.kill();
    await once(first, "exit");
    await secondStarted;
    const controller2 = new AbortController();
    const waiting2 = acquireProxyPublicationLock(dir, controller2.signal);
    setTimeout(() => controller2.abort(), 250);
    await assert.rejects(waiting2, (e: unknown) => e instanceof ProxyError && e.code === "E_PROXY_CANCELED");
    second.stdin.end();
    await once(second, "exit");
    const release = await acquireProxyPublicationLock(dir);
    release();
  } finally {
    first.kill(); second?.kill();
    await rm(dir, { recursive: true, force: true });
  }
});

test("lock antigo sem identidade não é removido", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxy-legacy-"));
  try {
    await mkdir(join(dir, ".publish-lock"));
    await assert.rejects(acquireProxyPublicationLock(dir), (e: unknown) => e instanceof ProxyError && e.code === "E_PROXY_BUSY" && e.hint.includes("manualmente"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
