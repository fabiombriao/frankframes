// FrankFrames — proprietário. Ver LICENSE na raiz.
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchFaceVideoPackets, type FaceVideoPacket } from "../src/face-video-packets.ts";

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
