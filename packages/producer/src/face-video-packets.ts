// FrankFrames — proprietário. Ver LICENSE na raiz.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_INDEX_BYTES = 64 * 1024 * 1024;

export interface FaceVideoPacket {
  offset: number;
  size: number;
  timestamp: number;
  type: "key" | "delta";
}

export interface FaceVideoPackets {
  config: VideoDecoderConfig;
  duration: number;
  firstTimestamp: number;
  packets: FaceVideoPacket[];
}

interface FaceVideoBatch {
  offset: number;
  end: number;
  packets: FaceVideoPacket[];
}

/** Agrupa somente bytes vizinhos e conserva a ordem de decodificação. */
export function batchFaceVideoPackets(packets: readonly FaceVideoPacket[]): FaceVideoBatch[] {
  const batches: FaceVideoBatch[] = [];
  for (const packet of packets) {
    const end = packet.offset + packet.size;
    const batch = batches.at(-1);
    if (batch && packet.offset >= batch.end && packet.offset - batch.end <= 64 * 1024 &&
        end - batch.offset <= 2 * 1024 * 1024 && batch.packets.length < 32) {
      batch.end = end;
      batch.packets.push(packet);
    } else {
      batches.push({ offset: packet.offset, end, packets: [packet] });
    }
  }
  return batches;
}

function parseExtraData(value: unknown): Uint8Array {
  if (typeof value !== "string") throw new Error("vídeo sem configuração do codec");
  const rows = value.trim().split("\n").map(line => /^\s*[\da-f]+: ([\da-f ]+?)(?: {2,}|$)/i.exec(line)?.[1]?.replaceAll(" ", ""));
  if (rows.some(row => !row || row.length % 2 !== 0)) throw new Error("configuração do codec inválida");
  return new Uint8Array(Buffer.from(rows.join(""), "hex"));
}

function codecConfig(stream: Record<string, unknown>): Pick<VideoDecoderConfig, "codec" | "description"> {
  const description = parseExtraData(stream.extradata);
  if (stream.codec_name === "h264" && ["avc1", "avc3"].includes(String(stream.codec_tag_string)) &&
      description.length >= 7 && description[0] === 1) {
    const profile = Buffer.from(description.subarray(1, 4)).toString("hex");
    return { codec: `${stream.codec_tag_string}.${profile}`, description };
  }
  if (stream.codec_name === "av1" && stream.codec_tag_string === "av01" && description.length >= 4 && description[0] === 0x81) {
    const profile = description[1]! >>> 5;
    const level = String(description[1]! & 31).padStart(2, "0");
    const flags = description[2]!;
    const depth = (flags & 0x20) !== 0 ? "12" : (flags & 0x40) !== 0 ? "10" : "08";
    const tier = (flags & 0x80) !== 0 ? "H" : "M";
    return { codec: `av01.${profile}.${level}${tier}.${depth}` };
  }
  throw new Error("rastreio acelerado aceita AVC ou AV1 em MP4/MOV");
}

/** FFprobe lê contêiner e tabelas de pacotes, sem inicializar um decoder de vídeo. */
export async function indexFaceVideo(ffprobe: string, input: string, start: number, duration?: number, signal?: AbortSignal, allowPortrait = false): Promise<FaceVideoPackets> {
  signal?.throwIfAborted();
  if (!Number.isFinite(start) || start < 0 || (duration !== undefined && (!Number.isFinite(duration) || duration <= 0))) {
    throw new Error("intervalo inválido para rastreio");
  }
  const base = ["-v", "error", "-nofind_stream_info", "-select_streams", "v:0"];
  const options = { signal, windowsHide: true, maxBuffer: MAX_INDEX_BYTES };
  const metadata = await run(ffprobe, [...base, "-show_data", "-show_entries",
    "stream=codec_name,codec_tag_string,extradata,width,height,start_time,duration:stream_side_data=rotation:format=format_name", "-of", "json", input], options);
  const { streams, format } = JSON.parse(metadata.stdout) as {
    streams?: Array<Record<string, unknown>>;
    format?: { format_name?: string };
  };
  const stream = streams?.[0];
  if (!stream || !format?.format_name?.split(",").includes("mov")) throw new Error("rastreio acelerado exige um vídeo MP4/MOV");
  const width = Number(stream.width);
  const height = Number(stream.height);
  const sideData = stream.side_data_list as Array<{ rotation?: unknown }> | undefined;
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 || (!allowPortrait && width <= height) ||
      sideData?.some(data => data.rotation !== undefined && Number(data.rotation) !== 0)) {
    throw new Error("rastreio acelerado exige vídeo horizontal sem rotação no contêiner");
  }
  const origin = Number(stream.start_time ?? 0);
  const available = Number(stream.duration) - start;
  if (!Number.isFinite(origin) || !Number.isFinite(available) || available <= 0 || (duration !== undefined && duration > available + 0.001)) {
    throw new Error("o trecho de rastreio ultrapassa a duração do vídeo");
  }
  const length = Math.min(available, duration ?? available);
  const config: VideoDecoderConfig = {
    ...codecConfig(stream), codedWidth: width, codedHeight: height, hardwareAcceleration: "prefer-hardware",
  };
  const { size: fileSize } = await stat(input);
  const response = await run(ffprobe, [...base, "-show_entries", "packet=pts_time,size,pos,flags", "-of", "compact=p=0", input], options);
  const from = Math.round((origin + start) * 1e6);
  const to = Math.round((origin + start + length) * 1e6);
  const packets: FaceVideoPacket[] = [];
  let trailingGroup = false;
  for (const line of response.stdout.trim().split(/\r?\n/)) {
    const fields = Object.fromEntries(line.split("|").map(item => item.split("=", 2)));
    const size = Number(fields.size);
    const offset = Number(fields.pos);
    const pts = Number(fields.pts_time);
    const timestamp = Math.round(pts * 1e6);
    if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(offset) || offset < 0 ||
        offset + size > fileSize || !Number.isSafeInteger(timestamp) || !fields.flags) {
      throw new Error("pacote de vídeo sem posição ou tempo válido");
    }
    const type = fields.flags.includes("K") ? "key" : "delta";
    if (type === "key") {
      if (timestamp >= to && packets.length > 0) {
        if (trailingGroup) break;
        trailingGroup = true;
      }
      if (timestamp <= from) packets.length = 0;
    }
    if (packets.length > 0 || type === "key") packets.push({ offset, size, timestamp, type });
  }
  if (packets.length === 0 || !packets.some(packet => packet.timestamp < to)) throw new Error("nenhum pacote decodificável no trecho");
  return { config, duration: length, firstTimestamp: from, packets };
}
