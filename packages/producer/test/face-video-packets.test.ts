// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchFaceVideoPackets, readSelectedPackets, type FaceVideoPacket } from "../src/face-video-packets.ts";
import * as facePackets from "../src/face-video-packets.ts";

test("EDT-133: índice em fluxo preserva keyframes e para após o trecho", async () => {
  const select = (facePackets as unknown as { selectFacePackets?: (lines: AsyncIterable<string>, size: number, from: number, to: number) => Promise<FaceVideoPacket[]> }).selectFacePackets;
  assert.equal(typeof select, "function", "seleção incremental indisponível");
  const input = ["0|K", "0.5|_", "0.25|_", "1|K", "0.75|_", "2|K", "1.75|_", "3|K"];
  let read = 0;
  async function* lines() {
    for (const [index, value] of input.entries()) {
      const [pts, flags] = value.split("|"); read++;
      yield `pts_time=${pts}|size=10|pos=${index * 10}|flags=${flags}`;
    }
    throw new Error("leu além do necessário");
  }
  const result = await select!(lines(), 1000, 400000, 1200000);
  assert.equal(read, 8);
  assert.deepEqual(result.map(packet => packet.timestamp), [0, 500000, 250000, 1000000, 750000, 2000000, 1750000]);
  assert.deepEqual(result.filter(packet => packet.type === "key").map(packet => packet.timestamp), [0, 1000000, 2000000]);
});

test("EDT-133: sondagem em fluxo respeita cancelamento e falha do subprocesso", { timeout: 5000 }, async () => {
  const signal = AbortSignal.timeout(200);
  await assert.rejects(readSelectedPackets(process.execPath, ["-e", "setInterval(() => {}, 1000)"], 1000, 0, 1000000, signal), { name: "TimeoutError" });
  const code = "process.stdout.write('pts_time=0|size=10|pos=0|flags=K\\n'); process.stderr.write('falha simulada'); process.exitCode=9";
  await assert.rejects(readSelectedPackets(process.execPath, ["-e", code], 1000, 0, 1000000), /ffprobe falhou ao ler pacotes \(9\).*falha simulada/);
  await assert.rejects(readSelectedPackets(process.execPath, ["-e", "process.stderr.write('sem saída'); process.exitCode=9"], 1000, 0, 1000000), /ffprobe falhou ao ler pacotes \(9\).*sem saída/);
});

test("EDT-133: índice selecionado excessivo falha antes de crescer sem limite", async () => {
  async function* lines() {
    yield "pts_time=0|size=10|pos=0|flags=K";
    yield "pts_time=0.1|size=10|pos=10|flags=_";
    yield "pts_time=0.2|size=10|pos=20|flags=_";
  }
  await assert.rejects(facePackets.selectFacePackets(lines(), 100, 0, 1000000, undefined, 2), /índice.*limite/i);
});

test("leituras agrupadas recuperam os mesmos pacotes em ordem, inclusive com lacunas", () => {
  const original = Uint8Array.from({ length: 180_000 }, (_, index) => index % 251);
  const packets: FaceVideoPacket[] = [
    { offset: 200, size: 10, timestamp: 0, type: "key" },
    { offset: 300, size: 20, timestamp: 66_000, type: "delta" },
    { offset: 170_000, size: 33, timestamp: 33_000, type: "delta" },
    { offset: 100, size: 15, timestamp: 99_000, type: "key" },
  ];
  const batches = batchFaceVideoPackets(packets);
  assert.deepEqual(batches.map(({ offset, end }) => [offset, end]), [[200, 320], [170_000, 170_033], [100, 115]]);
  const reconstructed = batches.flatMap(batch => {
    const range = original.slice(batch.offset, batch.end);
    return batch.packets.map(packet => ({
      timestamp: packet.timestamp, type: packet.type,
      bytes: range.slice(packet.offset - batch.offset, packet.offset - batch.offset + packet.size),
    }));
  });
  assert.deepEqual(reconstructed, packets.map(packet => ({
    timestamp: packet.timestamp, type: packet.type, bytes: original.slice(packet.offset, packet.offset + packet.size),
  })));
});

test("leituras agrupadas limitam tamanho e quantidade sem dividir um pacote", () => {
  const mebibyte = 1024 * 1024;
  const sizes = [mebibyte, mebibyte, 10, 3 * mebibyte, ...Array<number>(33).fill(1)];
  let offset = 0;
  const packets = sizes.map((size, timestamp): FaceVideoPacket => {
    const packet = { offset, size, timestamp, type: "delta" } as const;
    offset += size;
    return packet;
  });
  const batches = batchFaceVideoPackets(packets);
  assert.deepEqual(batches.map(batch => batch.packets.length), [2, 1, 1, 32, 1]);
  assert.deepEqual(batches.flatMap(batch => batch.packets), packets);
});
