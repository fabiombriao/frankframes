import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { tempDir } from "../test-support/temp.ts";

// Aceite deliberadamente separado: requer Linux, GPU NVIDIA e master AV1 longo.
test("SIGINT da CLI durante FFmpeg/NVENC preserva destino e limpa temporários", { timeout: 120000 }, async t => {
  if (process.platform !== "linux") return t.skip("requer Linux: Node no Windows não envia CTRL_BREAK ao grupo de processo");
  const input = process.env.FF_IPHONE_REVIEW_MASTER;
  if (!input) return t.skip("defina FF_IPHONE_REVIEW_MASTER para um master AV1 longo e compatível com CUDA");
  const dir = await tempDir(t, "ff-review-signal-");
  const output = join(dir, "existente.mp4");
  const original = Buffer.from("destino anterior");
  await writeFile(output, original);
  const child = spawn(process.execPath, ["packages/cli/src/cli.ts", "iphone-review", input, "-o", output, "--allow-h264"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "", stdout = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  let encoderPid: number | undefined;
  try {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      const children = (await readFile(`/proc/${child.pid}/task/${child.pid}/children`, "utf8").catch(() => "")).trim().split(/\s+/).filter(Boolean);
      for (const pid of children) {
        const cmd = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
        if (cmd.includes("h264_nvenc") && cmd.includes("scale_cuda")) {
          const dirs = (await readdir(dir)).filter(name => name.startsWith(".ff-review-"));
          if (dirs.length === 1 && await stat(join(dir, dirs[0]!, "review.mp4")).then(() => true, () => false)) encoderPid = Number(pid);
        }
      }
      if (encoderPid) break;
      await delay(20);
    }
    assert.ok(encoderPid, `FFmpeg/NVENC não observado ativo; use um master mais longo. ${stderr}`);
    assert.equal(child.kill("SIGINT"), true);
    const result = await closed;
    assert.deepEqual(result, { code: 130, signal: null });
    assert.doesNotMatch(stderr, /\n\s+at\s|Error:\s*\n/);
    assert.doesNotMatch(stdout, /revisão publicada/);
    assert.deepEqual(await readFile(output), original);
    assert.deepEqual((await readdir(dir)).filter(name => name.startsWith(".ff-review-")), []);
    await assert.rejects(stat(`/proc/${encoderPid}`), { code: "ENOENT" });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGINT");
      await closed;
    }
  }
});
