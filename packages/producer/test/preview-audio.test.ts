// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { loadComposition, sourceTimeAt } from "@frankframes/contract";
import { buildAudioGraph, codecArgs, mixAudio, DEFAULT_DUCK, DELIVERY_LOUDNESS } from "../src/audio.ts";
import type { AudioClip } from "../src/audio.ts";
import { resolveFfmpeg } from "../src/ffmpeg.ts";
import {
  PREVIEW_AUDIO_MAX_SECONDS,
  PreviewAudioError,
  audioClipsFor,
  previewAudioKey,
  renderPreviewAudio,
} from "../src/preview-audio.ts";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { fadeAudioTrack, setPlaybackDirection, trimClipStart, splitClip, splitLinkedClips } from "../src/edit.ts";
import { editKeyframes } from "../src/keyframes-edit.ts";

const run = promisify(execFile);

test("EDT-142 o mixer retima a fonte pela curva nos dois modos de tom e preserva a divisão", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-speed-audio-");
  const sampleRate = 48_000;
  const file = join(dir, "tone.wav");
  await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i",
    "aevalsrc='0.3*sin(2*PI*if(lt(t,1.25),440,if(lt(t,4.25),660,880))*t)':s=48000:d=7", file]);
  const points = [{ time: 0, rate: 0.5 }, { time: 4, rate: 2.5 }];
  const audio: AudioClip = { clipId: "a", file, start: 0, duration: 4, offset: 0.5, playbackRate: 1,
    speedCurve: { points, elapsed: 0 }, volume: 1, fadeIn: 0.3, fadeOut: 0.3 };
  const pcm = async (name: string, clips: AudioClip[]) => {
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 4, outPath, format: "wav", loudness: false });
    const { stdout } = await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-ac", "1", "-f", "s16le", "pipe:1"], { encoding: "buffer", maxBuffer: 1_000_000 });
    assert.equal(stdout.length, 4 * sampleRate * 2);
    return stdout;
  };
  const frequency = (samples: Buffer, center: number) => {
    const half = 0.025;
    let crossings = 0;
    for (let i = Math.round((center - half) * sampleRate); i < Math.round((center + half) * sampleRate); i++) {
      if (samples.readInt16LE((i - 1) * 2) < 0 && samples.readInt16LE(i * 2) >= 0) crossings++;
    }
    return crossings / (2 * half);
  };
  const [fixed, shifted, reverse] = await Promise.all([
    pcm("fixed.wav", [audio]), pcm("shifted.wav", [{ ...audio, preservePitch: false }]),
    pcm("reverse.wav", [{ ...audio, reversePlayback: true }]),
  ]);
  for (const [time, expected] of [[0.93, 440], [1.07, 660], [2.93, 660], [3.07, 880]] as const)
    assert.ok(Math.abs(frequency(fixed, time) - expected) <= 40, `tom preservado em ${time}s = ${frequency(fixed, time)}`);
  for (const [time, original, changed] of [[1, 440, 660], [3, 660, 880]] as const) {
    const halfFrame = 1 / 60;
    assert.ok(Math.abs(frequency(fixed, time - halfFrame - 0.025) - original) <= 40);
    assert.ok(Math.abs(frequency(fixed, time + halfFrame + 0.025) - changed) <= 40);
  }
  for (const [time, original] of [[0.55, 440], [2.45, 660], [3.65, 880]] as const) {
    const expected = original * (0.5 + 0.5 * time);
    assert.ok(Math.abs(frequency(shifted, time) - expected) <= 65, `tom variável em ${time}s = ${frequency(shifted, time)} (esperado ${expected})`);
  }
  for (const [time, expected] of [[0.6, 880], [2.6, 660], [3.84, 440]] as const)
    assert.ok(Math.abs(frequency(reverse, time) - expected) <= 40, `tom em reversão em ${time}s = ${frequency(reverse, time)}`);
  const cut = 1.75;
  const split = await pcm("split.wav", [
    { ...audio, duration: cut, fadeDuration: 4, fadeElapsed: 0 },
    { ...audio, clipId: "b", start: cut, duration: 4 - cut, offset: audio.offset + sourceTimeAt(cut, 1, points),
      speedCurve: { points, elapsed: cut }, fadeDuration: 4, fadeElapsed: cut },
  ]);
  assert.deepEqual(split, fixed);
});

test("EDT-142 divisão de áudio invertido preserva PCM com fades, automação e taxa alterada", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-reverse-split-");
  await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc='0.2*sin(2*PI*(220*t+60*t*t))':s=48000:d=6", join(dir, "tone.wav")]);
  const source = `<main data-composition-id="c" data-duration="2.5"><audio data-clip-id="a" src="tone.wav" data-start="0.25" data-duration="2" data-offset="0.5" data-playback-rate="1.5" data-playback-reverse="true" data-audio-role="voice" data-fade-in="0.8" data-fade-out="0.8" data-volume-keyframes='[{"time":0,"volume":0.5},{"time":2,"volume":1}]'></audio></main>`;
  const split = splitClip(source, { clipId: "a", at: 0.75, newId: "b" });
  const pcm = async (html: string, file: string) => {
    const composition = loadComposition(html);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, file);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 2.5 }),
      totalSeconds: 2.5, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1"], { encoding: "buffer", maxBuffer: 1_000_000 })).stdout;
  };
  const [before, after] = await Promise.all([pcm(source, "antes.wav"), pcm(split, "depois.wav")]);
  assert.equal(before.length, after.length);
  for (let i = 0; i < before.length; i += 2) {
    assert.ok(Math.abs(before.readInt16LE(i) - after.readInt16LE(i)) <= 2, `PCM diferente na amostra ${i / 2}`);
  }
  const forward = setPlaybackDirection(split, "b", false);
  const parsed = loadComposition(forward);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.diagnostics));
  assert.equal(parsed.clips.find(clip => clip.id === "b")?.fadeSourcePadding, true);
  const changed = await pcm(forward, "frente.wav");
  assert.equal(changed.length, after.length);
  assert.deepEqual(changed.subarray(0, 0.75 * 48000 * 2), after.subarray(0, 0.75 * 48000 * 2));
  assert.notDeepEqual(changed.subarray(0.76 * 48000 * 2), after.subarray(0.76 * 48000 * 2));
});

test("EDT-142 preview e exportação mantêm a duração com tom fixo ou proporcional à velocidade", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-pitch-preview-");
  const sampleRate = 48_000;
  await run(pair.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=4", join(dir, "tone.wav")]);
  const pcm = async (file: string) => (await run(pair.ffmpeg, ["-v", "error", "-i", file, "-f", "s16le", "-ac", "1", "-ar", String(sampleRate), "pipe:1"], { encoding: "buffer", maxBuffer: 1_000_000 })).stdout;
  const keys = new Set<string>();
  for (const rate of [0.5, 2]) for (const preserve of [true, false]) {
    const html = `<main data-composition-id="x" data-duration="1.5" data-audio-normalization="false"><audio data-clip-id="a" src="tone.wav" data-start="0.25" data-duration="1" data-offset="0.5" data-playback-rate="${rate}"${preserve ? "" : ' data-preserve-pitch="false"'}></audio></main>`;
    const composition = loadComposition(html);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const prepared = { composition, entryDir: dir, seconds: 1.5 };
    const clips = audioClipsFor(prepared);
    assert.equal(clips[0]?.preservePitch, preserve ? undefined : false);
    const preview = await renderPreviewAudio({ prepared, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") });
    assert.ok(preview && "key" in preview);
    assert.equal(preview.cached, false);
    keys.add(preview.key);
    const output = join(dir, `output-${rate}-${preserve}.wav`);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 1.5, outPath: output, format: "wav", loudness: false });
    const [previewPcm, exportPcm] = await Promise.all([pcm(preview.file), pcm(output)]);
    assert.deepEqual(previewPcm, exportPcm);
    assert.equal(exportPcm.length, 1.5 * sampleRate * 2);
    assert.ok(exportPcm.subarray(0, 0.24 * sampleRate * 2).every(value => value === 0));
    assert.ok(exportPcm.subarray(1.26 * sampleRate * 2).every(value => value === 0));
    let rising = 0;
    for (let sample = 0.5 * sampleRate; sample < sampleRate; sample++) {
      if (exportPcm.readInt16LE(sample * 2 - 2) < 0 && exportPcm.readInt16LE(sample * 2) >= 0) rising++;
    }
    const measuredHz = rising * 2;
    const expectedHz = 440 * (preserve ? 1 : rate);
    assert.ok(Math.abs(measuredHz - expectedHz) < 8, `${measuredHz} Hz para taxa ${rate}, preservar=${preserve}`);
  }
  assert.equal(keys.size, 4);
  const invalid = loadComposition('<main data-composition-id="x" data-duration="1"><div data-clip-id="a" data-start="0" data-duration="1" data-preserve-pitch="false"></div></main>');
  assert.ok(invalid.diagnostics.some(item => item.code === "E_AUDIO_PITCH_INVALID"));
});

test("cortes com velocidade alterada preservam áudio, fade e ducking", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-speed-split-audio-");
  const wav = tone(6);
  for (let i = 0; i < 48000; i++) wav.writeInt16LE(Math.round(11000 * Math.sin(2 * Math.PI * (140 * i / 8000 + 55 * (i / 8000) ** 2))), 44 + i * 2);
  await writeFile(join(dir, "tone.wav"), wav);
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 3 }), totalSeconds: 3, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  for (const rate of [0.5, 1.5, 2]) for (const role of ["music", "voice", "sfx"]) {
    const source = `<main data-composition-id="c" data-duration="3"><audio data-clip-id="a" src="tone.wav" data-start="0.25" data-offset="0.3" data-duration="2" data-playback-rate="${rate}" data-audio-role="${role}" data-fade-in="0.8" data-fade-out="0.8" data-volume-keyframes='[{"time":0,"volume":0.4},{"time":2,"volume":0.9}]'></audio><audio data-clip-id="v" src="tone.wav" data-start="0.5" data-duration="1.5" data-audio-role="voice" data-volume="0.25"></audio></main>`;
    let split = splitClip(source, { clipId: "a", at: 0.75, newId: "b" });
    split = splitClip(split, { clipId: "b", at: 1.75, newId: "c" });
    const before = await pcm(source, `before-${rate}-${role}.wav`), after = await pcm(split, `after-${rate}-${role}.wav`);
    assert.equal(after.length, before.length);
    for (let i = 0; i < before.length; i += 2) assert.ok(Math.abs(before.readInt16LE(i) - after.readInt16LE(i)) <= 2, `rate=${rate} papel=${role} amostra=${i / 2}`);
  }
  const linked = `<main data-composition-id="c" data-duration="3"><audio data-clip-id="m" data-ff-link-group="g" src="tone.wav" data-start="0.25" data-offset="0.3" data-duration="2" data-playback-rate="1.5" data-audio-role="music" data-fade-in="0.8" data-fade-out="0.8"></audio><audio data-clip-id="v" data-ff-link-group="g" src="tone.wav" data-start="0.5" data-duration="1.5" data-playback-rate="0.5" data-audio-role="voice" data-volume="0.25"></audio></main>`;
  let cut = splitLinkedClips(linked, { groupId: "g", at: 1, newGroupId: "g2", newIds: { m: "m2", v: "v2" } });
  cut = splitLinkedClips(cut, { groupId: "g2", at: 1.75, newGroupId: "g3", newIds: { m2: "m3", v2: "v3" } });
  const before = await pcm(linked, "linked-before.wav"), after = await pcm(cut, "linked-after.wav");
  assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i += 2) assert.ok(Math.abs(before.readInt16LE(i) - after.readInt16LE(i)) <= 2, `vinculados amostra=${i / 2}`);
  const fractional = '<main data-composition-id="c" data-duration="3"><audio data-clip-id="a" src="tone.wav" data-start="0" data-duration="2" data-playback-rate="1.25" data-audio-role="voice" data-fade-in="0.8"></audio></main>';
  let fractionalCut = splitClip(fractional, { clipId: "a", at: 0.333333, newId: "b" });
  fractionalCut = splitClip(fractionalCut, { clipId: "b", at: 1.234567, newId: "c" });
  const fractionalBefore = await pcm(fractional, "fractional-before.wav"), fractionalAfter = await pcm(fractionalCut, "fractional-after.wav");
  assert.equal(fractionalAfter.length, fractionalBefore.length);
  for (let i = 2 * 48000 * 2; i < fractionalBefore.length; i += 2) assert.equal(fractionalBefore.readInt16LE(i), 0, `áudio após fim, amostra=${i / 2}`);
  for (let i = 0; i < fractionalBefore.length; i += 2) {
    const sample = i / 2;
    if ([0.333333, 1.234567].some(time => Math.abs(sample - time * 48000) <= 2)) continue;
    assert.ok(Math.abs(fractionalBefore.readInt16LE(i) - fractionalAfter.readInt16LE(i)) <= 2, `fracionário amostra=${sample}`);
  }
});

test("edição de volume em fade dividido preserva a outra metade", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-split-fade-keyframe-"); await writeFile(join(dir, "tone.wav"), tone(4));
  const source = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="m" src="tone.wav" data-start="0" data-duration="4" data-audio-role="music" data-fade-in="2" data-fade-out="2" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio><audio data-clip-id="v" src="tone.wav" data-start="0.5" data-duration="3" data-audio-role="voice" data-volume="0.3"></audio></main>`;
  const split = splitClip(source, { clipId: "m", at: 2, newId: "m2" });
  const edited = editKeyframes(split, { clipId: "m2", op: "add", time: 1, prop: "volume", value: 0.1 });
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name); await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 4 }), totalSeconds: 4, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  const reference = source.replace('[{"time":0,"volume":0.2},{"time":4,"volume":1}]', '[{"time":0,"volume":0.2},{"time":3,"volume":0.1},{"time":4,"volume":1}]');
  const before = await pcm(split, "before.wav"), after = await pcm(edited, "after.wav"), expected = await pcm(reference, "expected.wav"); assert.equal(after.length, before.length); assert.equal(expected.length, before.length);
  let changed = false;
  for (let i = 0; i < before.length; i += 2) {
    const diff = Math.abs(before.readInt16LE(i) - after.readInt16LE(i));
    if (i < 2 * 48000 * 2) assert.ok(diff <= 2, `primeira metade, amostra ${i / 2}`);
    else { assert.ok(Math.abs(expected.readInt16LE(i) - after.readInt16LE(i)) <= 2, `referência, amostra ${i / 2}`); if (diff > 10) changed = true; }
  }
  assert.ok(changed, "a segunda metade não mudou");
});

test("primeiro keyframe neutro mantém música dividida e ducking", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-split-new-volume-"); await writeFile(join(dir, "tone.wav"), tone(4));
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 4 }), totalSeconds: 4, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  for (const fade of ["", ' data-fade-in="2" data-fade-out="2"']) {
    const source = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="m" src="tone.wav" data-start="0" data-duration="4" data-audio-role="music" data-volume="0.3"${fade}></audio><audio data-clip-id="v" src="tone.wav" data-start="0.5" data-duration="3" data-audio-role="voice" data-volume="0.7"></audio></main>`;
    const split = splitClip(source, { clipId: "m", at: 2, newId: "m2" });
    const neutral = editKeyframes(split, { clipId: "m2", op: "add", time: 1, prop: "volume" });
    const edited = editKeyframes(split, { clipId: "m2", op: "add", time: 1, prop: "volume", value: 0.1 });
    const before = await pcm(split, "before.wav"), same = await pcm(neutral, "neutral.wav"), after = await pcm(edited, "edited.wav");
    assert.equal(same.length, before.length); assert.equal(after.length, before.length);
    let changed = false;
    for (let i = 0; i < before.length; i += 2) {
      assert.ok(Math.abs(before.readInt16LE(i) - same.readInt16LE(i)) <= 2, `ponto neutro, amostra ${i / 2}`);
      const diff = Math.abs(before.readInt16LE(i) - after.readInt16LE(i));
      if (i < 2 * 48000 * 2) assert.ok(diff <= 2, `primeira metade, amostra ${i / 2}`); else if (diff > 10) changed = true;
    }
    assert.ok(changed, "a segunda metade não mudou");
  }
});

test("edição de keyframe em música dividida altera apenas a segunda metade", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-split-music-keyframe-"); await writeFile(join(dir, "tone.wav"), tone(4));
  const source = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="m" src="tone.wav" data-start="0" data-duration="4" data-audio-role="music" data-volume-keyframes='[{"time":0,"volume":0.2},{"time":4,"volume":1}]'></audio><audio data-clip-id="v" src="tone.wav" data-start="0.5" data-duration="3" data-audio-role="voice" data-volume="0.3"></audio></main>`;
  const split = splitClip(source, { clipId: "m", at: 2, newId: "m2" });
  const edited = editKeyframes(split, { clipId: "m2", op: "add", time: 1, prop: "volume", value: 0.1 });
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 4 }), totalSeconds: 4, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "48000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  const before = await pcm(split, "before.wav"), after = await pcm(edited, "after.wav"); assert.equal(after.length, before.length);
  let changed = false;
  for (let i = 0; i < before.length; i += 2) {
    const diff = Math.abs(before.readInt16LE(i) - after.readInt16LE(i));
    if (i < 2 * 48000 * 2) assert.ok(diff <= 2, `primeira metade, amostra ${i / 2}`);
    else if (diff > 10) changed = true;
  }
  assert.ok(changed, "o novo ponto não alterou a segunda metade");
});

test("divisão de música sem fade preserva PCM com ducking de voz", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-music-split-duck-");
  await writeFile(join(dir, "tone.wav"), tone(4));
  const source = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="m" src="tone.wav" data-start="0" data-duration="4" data-audio-role="music" data-volume="0.3"></audio><audio data-clip-id="v" src="tone.wav" data-start="0.5" data-duration="3" data-audio-role="voice" data-volume="0.7"></audio></main>`;
  const split = splitClip(source, { clipId: "m", at: 2, newId: "m2" });
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 4 }), totalSeconds: 4, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  const before = await pcm(source, "before.wav"), after = await pcm(split, "after.wav");
  assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i += 2) assert.ok(Math.abs(before.readInt16LE(i) - after.readInt16LE(i)) <= 2, `amostra ${i / 2}`);
});

test("divisão vinculada de voz e música preserva PCM com ducking", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-linked-music-voice-"); await writeFile(join(dir, "tone.wav"), tone(4));
  const source = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="m" data-ff-link-group="g" src="tone.wav" data-start="0" data-duration="4" data-audio-role="music" data-volume="0.3"></audio><audio data-clip-id="v" data-ff-link-group="g" src="tone.wav" data-start="0.5" data-duration="3" data-audio-role="voice" data-volume="0.7"></audio></main>`;
  const split = splitLinkedClips(source, { groupId: "g", at: 2, newGroupId: "g2", newIds: { m: "m2", v: "v2" } });
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 4 }), totalSeconds: 4, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  const before = await pcm(source, "before.wav"), after = await pcm(split, "after.wav"); assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i += 2) assert.ok(Math.abs(before.readInt16LE(i) - after.readInt16LE(i)) <= 2, `amostra ${i / 2}`);
});

test("divisão vinculada dentro de fades preserva PCM das faixas", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-linked-fade-");
  await writeFile(join(dir, "tone.wav"), tone(2));
  const source = `<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" data-ff-link-group="g" src="tone.wav" data-start="0" data-duration="2" data-fade-in="0.8" data-fade-out="0.8" data-volume-keyframes='[{"time":0,"volume":0.3},{"time":2,"volume":0.9}]'></audio><audio data-clip-id="b" data-ff-link-group="g" src="tone.wav" data-start="0" data-duration="2" data-volume="0.3" data-fade-in="0.6" data-fade-out="0.6"></audio></main>`;
  let edited = splitLinkedClips(source, { groupId: "g", at: 0.4, newGroupId: "g2", newIds: { a: "a2", b: "b2" } });
  edited = splitLinkedClips(edited, { groupId: "g2", at: 1.6, newGroupId: "g3", newIds: { a2: "a3", b2: "b3" } });
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 2 }), totalSeconds: 2, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  assert.deepEqual(await pcm(edited, "split.wav"), await pcm(source, "whole.wav"));
});

test("divisão dentro de fades preserva PCM variável em cortes sucessivos", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const { ffmpeg } = pair;
  const dir = await tempDir(t, "ff-split-fade-");
  const wav = tone(2);
  for (let i = 0; i < 16000; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * (180 * i / 8000 + 200 * (i / 8000) ** 2))), 44 + i * 2);
  await writeFile(join(dir, "tone.wav"), wav);
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg, clips: audioClipsFor({ composition, entryDir: dir, seconds: 2 }), totalSeconds: 2, outPath, format: "wav", loudness: false });
    return (await run(ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  for (const attrs of ['data-fade-in="0.8"', 'data-fade-out="0.8"', 'data-fade-in="0.8" data-fade-out="0.8"']) {
    const source = `<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="tone.wav" data-duration="2" ${attrs}></audio></main>`;
    let split = splitClip(source, { clipId: "a", at: 0.4, newId: "b" });
    split = splitClip(split, { clipId: "b", at: 1.6, newId: "c" });
    assert.deepEqual(await pcm(split, "split.wav"), await pcm(source, "whole.wav"));
  }
});

test("aparo de entrada em transição preserva áudio sintético restante", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-transition-audio-");
  await writeFile(join(dir, "tone.wav"), tone(5));
  const source = '<main data-composition-id="c" data-duration="6"><div data-clip-id="a" data-start="0" data-duration="4"></div><video data-clip-id="b" src="tone.wav" data-start="a - 1" data-duration="2" data-offset="1" data-transition="empurrar"></video></main>';
  const edited = trimClipStart(source, { clipId: "b", start: 3.5 });
  const pcm = async (html: string, name: string) => {
    const composition = loadComposition(html);
    assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
    const clips = audioClipsFor({ composition, entryDir: dir, seconds: 6 });
    const outPath = join(dir, name);
    await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 6, outPath, format: "wav", loudness: false });
    return (await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
  };
  const before = await pcm(source, "before.wav"), after = await pcm(edited, "after.wav");
  assert.ok(before.subarray(3.6 * 8000 * 2, 4.8 * 8000 * 2).equals(after.subarray(3.6 * 8000 * 2, 4.8 * 8000 * 2)));
  assert.ok(after.subarray(3.6 * 8000 * 2, 4.8 * 8000 * 2).some(byte => byte !== 0));
});

test("fades em lote alteram as extremidades do áudio sintético", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-track-fade-"); await writeFile(join(dir, "tone.wav"), tone(1));
  const html = '<main data-composition-id="c" data-duration="1"><audio data-clip-id="a" src="tone.wav" data-duration="1"></audio></main>';
  const edited = fadeAudioTrack(html, 0, 0.4, 0.4);
  const clips = audioClipsFor({ composition: loadComposition(edited), entryDir: dir, seconds: 1 });
  const outPath = join(dir, "out.wav");
  await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 1, outPath, format: "wav", loudness: false });
  const { stdout } = await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 });
  const level = (start: number, end: number) => { let sum = 0; for (let i = start * 2; i < end * 2; i += 2) sum += Math.abs(stdout.readInt16LE(i)); return sum; };
  const middle = level(3600, 4000);
  assert.ok(level(0, 400) < middle * 0.2); assert.ok(level(7600, 8000) < middle * 0.2);
});

test("fades em lote de vídeo alteram PCM sintético", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-video-fade-"); await writeFile(join(dir, "tone.wav"), tone(1));
  const html = '<main data-composition-id="c" data-duration="1"><video data-clip-id="v" src="tone.wav" data-duration="1"></video></main>';
  assert.throws(() => fadeAudioTrack(html.replace('data-duration="1"></video>', `data-duration="1" data-keyframes='[{"time":0,"volume":1}]'></video>`), 0, 0.4, 0.4, new Set(["v"])));
  assert.throws(() => fadeAudioTrack(html.replace('data-duration="1"></video>', 'data-duration="1" data-fade-in="0.1"></video>'), 0, 0.4, 0.4, new Set(["v"])));
  const existing = html.replace('data-duration="1"></video>', 'data-duration="1" data-fade-in="0.1"></video>');
  assert.throws(() => fadeAudioTrack(existing.replace('</video>', `<span data-keyframes='[]'></span></video>`), 0, 0.4, 0.4, new Set(["v"]), true));
  assert.throws(() => fadeAudioTrack(existing.replace('data-fade-in="0.1"', `data-fade-in="0.1" data-keyframes='[{"time":0,"volume":1}]'`), 0, 0.4, 0.4, new Set(["v"]), true));
  const edited = fadeAudioTrack(existing, 0, 0.4, 0.4, new Set(["v"]), true);
  const clips = audioClipsFor({ composition: loadComposition(edited), entryDir: dir, seconds: 1 });
  const outPath = join(dir, "out.wav");
  await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 1, outPath, format: "wav", loudness: false });
  const { stdout } = await run(pair.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 });
  const level = (start: number, end: number) => { let sum = 0; for (let i = start * 2; i < end * 2; i += 2) sum += Math.abs(stdout.readInt16LE(i)); return sum; };
  const middle = level(3600, 4000); assert.ok(middle > 0); assert.ok(level(0, 400) < middle * 0.2); assert.ok(level(7600, 8000) < middle * 0.2);
});

test("fades em lote recusam tempos referenciais e automação", () => {
  const source = '<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="1"></audio><audio data-clip-id="b" src="b.wav" data-start="a" data-duration="1"></audio></main>';
  assert.throws(() => fadeAudioTrack(source, 0, 0.2, 0.2));
  assert.throws(() => fadeAudioTrack(source.replace('data-start="a"', 'data-start="1" data-keyframes=\'[{"time":0,"volume":1}]\''), 0, 0.2, 0.2));
  assert.throws(() => fadeAudioTrack(source.replace('data-start="a"', 'data-start="1" data-ff-link-group="g"').replace('data-clip-id="a"', 'data-clip-id="a" data-ff-link-group="g"'), 0, 0.2, 0.2));
  assert.throws(() => fadeAudioTrack(source.replace('</main>', '<div data-composition-src="child.html" data-duration="1"></div></main>'), 0, 0.2, 0.2));
});

function compositionOf(body: string, duration = 3) {
  const html = `<!doctype html><html><body>
  <div data-composition-id="c" data-width="640" data-height="360" data-fps="30" data-duration="${duration}">${body}</div>
  </body></html>`;
  const parsed = loadComposition(html);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.diagnostics));
  return parsed;
}

/** WAV PCM mono 8 kHz com um tom de 440 Hz (silêncio quebraria a medição do loudnorm). */
function tone(seconds: number): Buffer {
  const rate = 8000;
  const samples = Math.round(rate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), 44 + i * 2);
  return buffer;
}

const FULL_CLIP = `<audio data-clip-id="m" src="a.wav" data-start="0.5" data-duration="1" data-volume="0.5"
  data-fade-in="0.2" data-fade-out="0.3" data-audio-role="music" data-keyframes='[{"time":0,"volume":1},{"time":1,"volume":0.2}]'
  data-offset="1" data-playback-rate="1.5"></audio>
  <div data-clip-id="t" data-start="0" data-duration="1">texto</div>`;

test("audioClipsFor traz todos os campos do mix e ignora clips sem som", () => {
  const parsed = compositionOf(FULL_CLIP);
  const clips = audioClipsFor({ composition: parsed, entryDir: resolve("C:/proj"), seconds: 3 });
  assert.equal(clips.length, 1, "só o <audio> entra no mix");
  const [clip] = clips;
  assert.equal(clip?.clipId, "m");
  assert.equal(clip?.file, resolve("C:/proj", "a.wav"));
  assert.equal(clip?.start, 0.5);
  assert.equal(clip?.duration, 1);
  assert.equal(clip?.offset, 1);
  assert.equal(clip?.playbackRate, 1.5);
  assert.equal(clip?.volume, 0.5);
  assert.equal(clip?.role, "music");
  assert.equal(clip?.fadeIn, 0.2);
  assert.equal(clip?.fadeOut, 0.3);
  assert.equal(clip?.keyframes?.length, 2);
});

test("audioClipsFor usa volume 1 e o resto da composição como duração quando o autor não informa", () => {
  const parsed = compositionOf(`<audio data-clip-id="v" src="v.wav" data-start="1"></audio>`, 4);
  const [clip] = audioClipsFor({ composition: parsed, entryDir: resolve("C:/proj"), seconds: 4 });
  assert.equal(clip?.volume, 1);
  assert.equal(clip?.duration, 3);
});

const BASE: AudioClip = { clipId: "m", file: "C:/x/a.wav", start: 0, duration: 1, offset: 0, playbackRate: 1, volume: 1 };
const STATS = { "C:/x/a.wav": { size: 10, mtimeMs: 1000 } };

test("previewAudioKey: mesma entrada, mesma chave; o que entra no mix muda a chave", () => {
  const key = previewAudioKey([BASE], 2, STATS);
  const old = createHash("sha256").update(JSON.stringify({v:7,clips:[BASE],totalSeconds:2,stats:STATS,duck:DEFAULT_DUCK,loudness:DELIVERY_LOUDNESS})).digest("hex");
  assert.notEqual(key,old,"não reutiliza mix gerado antes da correção do áudio invertido");
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.notEqual(previewAudioKey([BASE], 2, STATS, false), key);
  assert.equal(previewAudioKey([{ ...BASE }], 2, { ...STATS }), key);
  assert.notEqual(previewAudioKey([{ ...BASE, fadeIn: 0.2 }], 2, STATS), key);
  assert.notEqual(previewAudioKey([{ ...BASE, fadeOut: 0.3 }], 2, STATS), key);
  assert.notEqual(previewAudioKey([{ ...BASE, volume: 0.5 }], 2, STATS), key, "volume");
  assert.notEqual(previewAudioKey([{ ...BASE, playbackRate: 1.5 }], 2, STATS), key, "rate");
  assert.notEqual(previewAudioKey([BASE], 3, STATS), key, "duração total");
  assert.notEqual(previewAudioKey([BASE], 2, { "C:/x/a.wav": { size: 10, mtimeMs: 2000 } }), key, "mtime do arquivo");
  assert.notEqual(previewAudioKey([BASE], 2, { "C:/x/a.wav": { size: 11, mtimeMs: 1000 } }), key, "tamanho do arquivo");
});

test("codecArgs: aac (MP4) e opus (WebM) para o render, pcm_s16le para o preview", () => {
  assert.deepEqual(codecArgs("aac"), ["-c:a", "aac", "-b:a", "192k"]);
  assert.deepEqual(codecArgs("wav"), ["-c:a", "pcm_s16le"]);
  assert.deepEqual(codecArgs("opus"), ["-c:a", "libopus", "-b:a", "128k"]);
});

test("renderPreviewAudio sem clips de áudio devolve null", async () => {
  const parsed = compositionOf(`<div data-clip-id="t" data-start="0" data-duration="1">texto</div>`);
  const result = await renderPreviewAudio({
    prepared: { composition: parsed, entryDir: tmpdir(), seconds: 3 },
    ffmpeg: "ffmpeg-nunca-chamado",
    cacheDir: join(tmpdir(), "ff-preview-audio-nao-criado"),
  });
  assert.equal(result, null);
});

test("renderPreviewAudio falha alto com E_PREVIEW_AUDIO quando o arquivo de mídia não existe", async (t) => {
  const dir = await tempDir(t, "ff-preview-audio-");
  const parsed = compositionOf(`<audio data-clip-id="m" src="falta.wav" data-start="0" data-duration="1"></audio>`);
  await assert.rejects(
    renderPreviewAudio({
      prepared: { composition: parsed, entryDir: dir, seconds: 3 },
      ffmpeg: "ffmpeg-nunca-chamado",
      cacheDir: join(dir, "cache"),
    }),
    (error: unknown) => {
      assert.ok(error instanceof PreviewAudioError);
      assert.equal(error.code, "E_PREVIEW_AUDIO");
      assert.match(error.message, /falta\.wav/);
      assert.ok(error.hint.length > 0, "erro com dica acionável");
      return true;
    },
  );
});

test("acima de 20 min o mix do preview fica desligado, com aviso, sem chamar o FFmpeg", async (t) => {
  const dir = await tempDir(t, "ff-preview-audio-");
  const seconds = PREVIEW_AUDIO_MAX_SECONDS + 1;
  const parsed = compositionOf(`<audio data-clip-id="m" src="longo.wav" data-start="0" data-duration="5"></audio>`, seconds);
  const result = await renderPreviewAudio({
    prepared: { composition: parsed, entryDir: dir, seconds },
    ffmpeg: "ffmpeg-nunca-chamado",
    cacheDir: join(dir, "cache"),
  });
  assert.ok(result !== null && "disabled" in result, "devolve { disabled }");
  assert.match(result.disabled, /20 min/);
});

async function ffmpegPair(t: { skip: (reason: string) => void }) {
  try {
    return await resolveFfmpeg();
  } catch (error) {
    t.skip(`FFmpeg indisponível: ${(error as Error).message}`);
    return null;
  }
}

async function probe(ffprobe: string, file: string, entry: string): Promise<string> {
  const { stdout } = await run(ffprobe, ["-v", "error", "-select_streams", "a:0", "-show_entries", entry, "-of", "default=nw=1:nk=1", file]);
  return stdout.trim();
}

test("renderPreviewAudio gera o WAV com a duração da composição e reaproveita o cache", async (t) => {
  const pair = await ffmpegPair(t);
  if (pair === null) return;
  const dir = await tempDir(t, "ff-preview-audio-");
  await writeFile(join(dir, "tom.wav"), tone(1));
  const parsed = compositionOf(`<audio data-clip-id="m" src="tom.wav" data-start="0.5" data-duration="1"></audio>`, 2);
  const options = { prepared: { composition: parsed, entryDir: dir, seconds: 2 }, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") };

  const first = await renderPreviewAudio(options);
  assert.ok(first !== null && "key" in first, "devolve a chave do mix");
  assert.equal(first.file, join(dir, "cache", `${first.key}.wav`));
  const duration = Number(await probe(pair.ffprobe, first.file, "format=duration"));
  assert.ok(Math.abs(duration - 2) <= 1 / 30, `duração do mix ${duration}s, esperado 2s`);
  assert.equal(await probe(pair.ffprobe, first.file, "stream=codec_name"), "pcm_s16le");

  const mtime = (await stat(first.file)).mtimeMs;
  const second = await renderPreviewAudio(options);
  assert.ok(second !== null && "key" in second);
  assert.equal(second.key, first.key, "mesma composição, mesma chave");
  assert.equal(first.cached, false, "primeira vez mixa");
  assert.equal(second.cached, true, "segunda vez vem do cache");
  assert.equal((await stat(first.file)).mtimeMs, mtime, "cache hit não reescreve o arquivo");

  await writeFile(first.file, "cache corrompido");
  await assert.rejects(renderPreviewAudio(options), /cache de áudio inválido/);

  // Trocar o conteúdo do arquivo (mtime/tamanho) invalida a chave.
  await writeFile(join(dir, "tom.wav"), tone(1.5));
  const third = await renderPreviewAudio(options);
  assert.ok(third !== null && "key" in third);
  assert.notEqual(third.key, first.key, "arquivo de mídia mudou");
});

test("pedidos simultâneos do mesmo preview compartilham o mix publicado", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-preview-audio-concurrent-");
  await writeFile(join(dir, "tom.wav"), tone(2));
  const composition = compositionOf(`<audio data-clip-id="m" src="tom.wav" data-start="0" data-duration="2"></audio>`, 2);
  const options = { prepared: { composition, entryDir: dir, seconds: 2 }, ffmpeg: pair.ffmpeg, cacheDir: join(dir, "cache") };
  const [first, second] = await Promise.all([renderPreviewAudio(options), renderPreviewAudio(options)]);
  assert.ok(first && second && "file" in first && "file" in second);
  assert.equal(first.file, second.file);
  assert.deepEqual([first.cached, second.cached].sort(), [false, true]);
  assert.deepEqual(await readdir(options.cacheDir), [`${first.key}.wav`]);
});

test("avisos da mixagem persistem em consultas ao cache", async t => {
  const dir = await tempDir(t, "ff-preview-warnings-");
  await writeFile(join(dir, "tom.wav"), tone(1));
  const composition = compositionOf(`<audio data-clip-id="m" src="tom.wav" data-start="0" data-duration="1"></audio>`, 1);
  const mixImpl: typeof mixAudio = async options => {
    await writeFile(options.outPath, tone(1));
    return { outPath: options.outPath, warnings: ["EQ do clip produziu pico acima de 1"] };
  };
  const options = { prepared: { composition, entryDir: dir, seconds: 1 }, ffmpeg: "não usado", cacheDir: join(dir, "cache"), mixImpl };
  const first = await renderPreviewAudio(options);
  const second = await renderPreviewAudio(options);
  assert.ok(first && second && "warnings" in first && "warnings" in second);
  assert.deepEqual(second.warnings, first.warnings);
  assert.deepEqual(second.warnings, ["EQ do clip produziu pico acima de 1"]);
  assert.equal(second.cached, true);
});

test("cancelar preview na fila não libera o próximo antes da publicação ativa", async t => {
  const dir = await tempDir(t, "ff-preview-audio-queue-");
  await writeFile(join(dir, "tom.wav"), tone(1));
  const composition = compositionOf(`<audio data-clip-id="m" src="tom.wav" data-start="0" data-duration="1"></audio>`, 1);
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0;
  const mixImpl: typeof mixAudio = async options => {
    calls++;
    started.resolve();
    await release.promise;
    await writeFile(options.outPath, tone(1));
    return { outPath: options.outPath, warnings: [] };
  };
  const options = { prepared: { composition, entryDir: dir, seconds: 1 }, ffmpeg: "não utilizado", cacheDir: join(dir, "cache"), mixImpl };
  const first = renderPreviewAudio(options);
  await started.promise;
  const controller = new AbortController();
  const second = renderPreviewAudio({ ...options, signal: controller.signal });
  await new Promise(resolve => setTimeout(resolve, 20));
  const third = renderPreviewAudio(options);
  controller.abort();
  await assert.rejects(second, /mix cancelado/);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 1);
  release.resolve();
  const [published, cached] = await Promise.all([first, third]);
  assert.ok(published && cached && "file" in published && "file" in cached);
  assert.equal(published.cached, false);
  assert.equal(cached.cached, true);
  assert.equal(calls, 1);
});

test("renderPreviewAudio com sinal já cancelado falha com E_PREVIEW_AUDIO e não deixa arquivo no cache", async (t) => {
  const pair = await ffmpegPair(t);
  if (pair === null) return;
  const dir = await tempDir(t, "ff-preview-audio-");
  await writeFile(join(dir, "tom.wav"), tone(1));
  const parsed = compositionOf(`<audio data-clip-id="m" src="tom.wav" data-start="0" data-duration="1"></audio>`, 2);
  await assert.rejects(
    renderPreviewAudio({
      prepared: { composition: parsed, entryDir: dir, seconds: 2 },
      ffmpeg: pair.ffmpeg,
      cacheDir: join(dir, "cache"),
      signal: AbortSignal.abort(),
    }),
    (error: unknown) => error instanceof PreviewAudioError && error.code === "E_PREVIEW_AUDIO",
  );
  assert.deepEqual(await readdir(join(dir, "cache")), [], "cache sem arquivo parcial");
});

test("preview de EQ já cancelado informa cancelamento em vez de falha CUDA", async t => {
  const dir = await tempDir(t, "ff-preview-eq-cancel-");
  const media = join(dir, "tom.wav"), helper = join(dir, "helper.bin");
  await writeFile(media, tone(1)); await writeFile(helper, "helper");
  const composition = compositionOf(`<audio data-clip-id="m" src="tom.wav" data-start="0" data-duration="1" data-audio-eq='[6,0,0]'></audio>`, 1);
  const old = process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  process.env.FRANKFRAMES_AUDIO_EQ_CUDA = helper;
  try {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(renderPreviewAudio({ prepared: { composition, entryDir: dir, seconds: 1 }, ffmpeg: "não usado", cacheDir: join(dir, "cache"), signal: controller.signal }), /mix cancelado/);
  } finally { if (old === undefined) delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA; else process.env.FRANKFRAMES_AUDIO_EQ_CUDA = old; }
});

test("mixAudio com format wav entrega pcm_s16le; o padrão continua aac", async (t) => {
  const pair = await ffmpegPair(t);
  if (pair === null) return;
  const dir = await tempDir(t, "ff-preview-audio-");
  await writeFile(join(dir, "tom.wav"), tone(1));
  const clips: AudioClip[] = [{ ...BASE, file: join(dir, "tom.wav") }];
  await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 1, outPath: join(dir, "out.wav"), format: "wav", loudness: false });
  await mixAudio({ ffmpeg: pair.ffmpeg, clips, totalSeconds: 1, outPath: join(dir, "out.m4a"), loudness: false });
  assert.equal(await probe(pair.ffprobe, join(dir, "out.wav"), "stream=codec_name"), "pcm_s16le");
  assert.equal(await probe(pair.ffprobe, join(dir, "out.m4a"), "stream=codec_name"), "aac");
});


test("EDT-137: mixer aplica ganho por faixa, mute e preserva volume e automação", () => {
  const html = `<main data-composition-id="c" data-duration="2" data-audio-mixer='[{"group":"audio","track":1,"gain":0.5,"mute":false},{"group":"audio","track":2,"gain":3,"mute":true}]'>
    <audio data-clip-id="a" src="a.wav" data-duration="1" data-track="1" data-volume="0.4" data-keyframes='[{"time":0,"volume":0.8}]'></audio>
    <audio data-clip-id="b" src="b.wav" data-duration="1" data-track="2"></audio>
    <audio data-clip-id="c" src="c.wav" data-duration="1"></audio></main>`;
  const composition = loadComposition(html);
  assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics));
  const clips = audioClipsFor({ composition, entryDir: ".", seconds: 2 });
  assert.deepEqual(clips.map((clip) => clip.volume), [0.2, 0, 1]);
  assert.equal(clips[0]?.keyframes?.[0]?.volume, 0.8);
  const changed = loadComposition(html.replace('"gain":0.5', '"gain":0.75'));
  assert.notEqual(previewAudioKey(clips, 2, {}), previewAudioKey(audioClipsFor({ composition: changed, entryDir: ".", seconds: 2 }), 2, {}));
  const mutedChanged = loadComposition(html.replace('"gain":3', '"gain":4'));
  assert.notEqual(previewAudioKey(clips, 2, {}), previewAudioKey(audioClipsFor({ composition: mutedChanged, entryDir: ".", seconds: 2 }), 2, {}));
  assert.equal(composition.clips[0]?.volume, 0.4);
});

test("EDT-137: mixer inválido bloqueia a composição", () => {
  for (const value of ['{}', '[{"group":"audio","track":0,"gain":-1,"mute":false}]', '[{"group":"audio","track":0,"gain":1,"mute":false},{"group":"audio","track":0,"gain":1,"mute":true}]', '[{"group":"audio","track":0,"gain":1,"mute":"false"}]', 'null']) {
    const result = loadComposition(`<main data-composition-id="c" data-duration="1" data-audio-mixer='${value}'></main>`);
    assert.equal(result.ok, false, value);
    assert.ok(result.diagnostics.some((d) => d.code === "E_AUDIO_MIXER_INVALID"));
  }
});

test("EDT-137: áudio sintético reflete ganho e mute no mix", async (t) => {
  const pair = await ffmpegPair(t);
  if (!pair) return;
  const dir = await tempDir(t, "ff-mixer-");
  await writeFile(join(dir, "tone.wav"), tone(1));
  async function mix(gain: number, mute: boolean) {
    const html = `<main data-composition-id="c" data-duration="1" data-audio-mixer='[{"group":"audio","track":1,"gain":${gain},"mute":${mute}}]'><audio data-clip-id="a" src="tone.wav" data-duration="1" data-track="1" data-volume="0.5"></audio></main>`;
    const clips = audioClipsFor({ composition: loadComposition(html), entryDir: dir, seconds: 1 });
    const outPath = join(dir, `${gain}-${mute}.wav`);
    await mixAudio({ ffmpeg: pair!.ffmpeg, clips, totalSeconds: 1, outPath, format: "wav", loudness: false });
    const { stdout } = await run(pair!.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 });
    let sum = 0; for (let i = 0; i < stdout.length; i += 2) sum += Math.abs(stdout.readInt16LE(i));
    return sum;
  }
  const full = await mix(1, false), half = await mix(0.5, false), muted = await mix(1, true);
  assert.ok(half / full > 0.48 && half / full < 0.52);
  assert.equal(muted, 0);
});


test("EDT-137: V0 e A0 têm controles independentes e cache próprio", () => {
  const html = `<main data-composition-id="c" data-duration="2" data-audio-mixer='[{"group":"visual","track":0,"gain":0.5,"mute":false},{"group":"audio","track":0,"gain":0.25,"mute":false}]'>
    <video data-clip-id="v" src="v.mp4" data-duration="1" data-volume="0.8" data-keyframes='[{"time":0,"volume":0.5}]'></video>
    <audio data-clip-id="a" src="a.wav" data-duration="1" data-volume="0.8"></audio></main>`;
  const get = (source: string) => { const composition = loadComposition(source); assert.equal(composition.ok, true, JSON.stringify(composition.diagnostics)); return audioClipsFor({ composition, entryDir: ".", seconds: 2 }); };
  const clips = get(html);
  assert.deepEqual(clips.map(c => c.volume), [0.4, 0.2]);
  assert.equal(clips[0]?.keyframes?.[0]?.volume, 0.5);
  const changed = get(html.replace('"gain":0.25', '"gain":0.75'));
  assert.equal(changed[0]?.volume, clips[0]?.volume);
  assert.notEqual(previewAudioKey(clips, 2, {}), previewAudioKey(changed, 2, {}));
  const absent = get(html.replace(/ data-audio-mixer='[^']*'/, ''));
  assert.deepEqual(absent.map(c => c.volume), [0.8, 0.8]);
});

test("EDT-137: mixer aceita subcomposição visual e recusa áudio em outro escopo", async () => {
  const { mergeSubCompositions } = await import("../src/compile.ts");
  const dir = resolve(".");
  const parent = `<main data-composition-id="p" data-duration="2" data-audio-mixer='[{"group":"audio","track":0,"gain":0,"mute":false}]'><div data-composition-src="child.html" data-duration="1"></div></main>`;
  const child = `<main data-composition-id="child" data-duration="1"><audio src="a.wav" data-duration="1"></audio></main>`;
  const files = new Map([[resolve(dir, "child.html"), child]]);
  const merged = await mergeSubCompositions(parent, dir, undefined, files);
  assert.ok(loadComposition(merged.html).diagnostics.some(d => d.code === "E_AUDIO_MIXER_INVALID"));
  const childMixer = child.replace('data-duration="1"', `data-duration="1" data-audio-mixer='[]'`);
  const mergedChild = await mergeSubCompositions(parent.replace(/ data-audio-mixer='[^']*'/, ''), dir, undefined, new Map([[resolve(dir, "child.html"), childMixer]]));
  assert.ok(loadComposition(mergedChild.html).diagnostics.some(d => d.code === "E_AUDIO_MIXER_INVALID"));
  assert.equal(loadComposition((await mergeSubCompositions(parent.replace(/ data-audio-mixer='[^']*'/, ''), dir, undefined, files)).html).diagnostics.some(d => d.code === "E_AUDIO_MIXER_INVALID"), false);
  const silent = child.replace('<audio src="a.wav"', '<video src="b.mp4" data-has-audio="false"').replace('</audio>', '</video>');
  const withVoice = parent.replace('</main>', '<audio data-clip-id="voz" src="voice.wav" data-duration="2"></audio></main>');
  const visuals = await mergeSubCompositions(withVoice, dir, undefined, new Map([[resolve(dir, "child.html"), silent]]));
  const compiled = loadComposition(visuals.html, { trustedCompiled: true });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
  assert.deepEqual(audioClipsFor({ composition: compiled, entryDir: dir, seconds: 2 }).map(clip => [clip.clipId, clip.volume]), [["voz", 0]]);
});


test("EDT-136: fades no preview e no mix de exportação preservam curva e silêncio", { timeout: 120_000 }, async (t) => {
  const pair = await ffmpegPair(t);
  if (!pair) return;
  const dir = await tempDir(t, "ff-fade-signal-");
  const silent = tone(2); silent.fill(0, 44);
  await writeFile(join(dir, "tone.wav"), tone(2));
  await writeFile(join(dir, "silent.wav"), silent);
  async function check(file: string) {
    const composition = compositionOf(`<audio data-clip-id="m" src="${file}" data-start="0.5" data-duration="2" data-fade-in="0.5" data-fade-out="0.5"></audio>`, 3);
    const prepared = { composition, entryDir: dir, seconds: 3 };
    const preview = await renderPreviewAudio({ prepared, ffmpeg: pair!.ffmpeg, cacheDir: join(dir, "cache") });
    assert.ok(preview && "file" in preview);
    const output = join(dir, `export-${file}`);
    await mixAudio({ ffmpeg: pair!.ffmpeg, clips: audioClipsFor(prepared), totalSeconds: 3, outPath: output, format: "wav" });
    async function decode(path: string) {
      return (await run(pair!.ffmpeg, ["-v", "error", "-i", path, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { encoding: "buffer", maxBuffer: 1000000 })).stdout;
    }
    const a = await decode(preview.file), b = await decode(output);
    assert.deepEqual(a, b, "preview e exportação usam o mesmo mix");
    function level(start: number, end: number) {
      let sum = 0; for (let i = start * 8000; i < end * 8000; i++) sum += Math.abs(a.readInt16LE(i * 2));
      return sum / ((end - start) * 8000);
    }
    if (file === "silent.wav") assert.equal(level(0, 3), 0);
    else {
      const middle = level(1.2, 1.8);
      assert.ok(middle > 100);
      assert.equal(level(0, 0.4), 0);
      assert.ok(level(0.5, 0.6) < middle * 0.3);
      assert.ok(level(2.4, 2.5) < middle * 0.3);
      assert.equal(level(2.6, 3), 0);
    }
  }
  await check("tone.wav");
  await check("silent.wav");
});


test("normalização na raiz aceita booleanos explícitos e rejeita valores inválidos", () => {
  const html = (attribute: string) => `<main data-composition-id="c" data-duration="1" ${attribute}></main>`;
  assert.equal(loadComposition(html("")).audioNormalization, undefined);
  assert.equal(loadComposition(html('data-audio-normalization="false"')).audioNormalization, false);
  assert.equal(loadComposition(html('data-audio-normalization="true"')).audioNormalization, true);
  assert.equal(loadComposition(html('data-audio-normalization="0"')).ok, false);
});

test("solo de vídeo e música controla o mix e as janelas de voz", () => {
  const html = `<main data-composition-id="c" data-duration="1" data-audio-mixer='[{"group":"audio","track":1,"gain":0.5,"mute":false,"solo":true},{"group":"visual","track":2,"gain":0.8,"mute":false}]'><audio data-clip-id="m" src="m.wav" data-duration="1" data-track="1" data-audio-role="music"></audio><video data-clip-id="v" src="v.mp4" data-duration="1" data-track="2" data-audio-role="voice"></video></main>`;
  const get = (x: string) => audioClipsFor({ composition: loadComposition(x), entryDir: ".", seconds: 1 });
  const music = get(html); assert.deepEqual(music.map(c => c.volume), [0.5, 0]);
  assert.doesNotMatch(buildAudioGraph(music, 1).filter, /eval=frame/);
  const voice = get(html.replace('"solo":true', '"solo":false').replace('"gain":0.8,"mute":false', '"gain":0.8,"mute":false,"solo":true'));
  assert.deepEqual(voice.map(c => c.volume), [0, 0.8]);
  const both = get(html.replace('"gain":0.8,"mute":false', '"gain":0.8,"mute":false,"solo":true'));
  assert.match(buildAudioGraph(both, 1).filter, /eval=frame/);
  assert.notEqual(previewAudioKey(music, 1, {}), previewAudioKey(voice, 1, {}));
  assert.equal(loadComposition(html.replace('"solo":true', '"solo":"true"')).ok, false);
});

test("solo de duas faixas sintéticas altera as amostras", async t => {
  const pair = await ffmpegPair(t); if (!pair) return;
  const dir = await tempDir(t, "ff-solo-"); await writeFile(join(dir, "tone.wav"), tone(1));
  const html = `<main data-composition-id="c" data-duration="1" data-audio-mixer='[{"group":"audio","track":1,"gain":0.5,"mute":false,SOLO}]'><audio data-clip-id="a" src="tone.wav" data-duration="1" data-track="1"></audio><audio data-clip-id="b" src="tone.wav" data-duration="1" data-track="2"></audio></main>`;
  async function level(solo: boolean) {
    const clips = audioClipsFor({composition: loadComposition(html.replace('SOLO', `"solo":${solo}`)), entryDir: dir, seconds: 1});
    const outPath = join(dir, `${solo}.wav`);
    await mixAudio({ffmpeg: pair!.ffmpeg, clips, totalSeconds: 1, outPath, format: "wav", loudness: false});
    const {stdout} = await run(pair!.ffmpeg, ["-v", "error", "-i", outPath, "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], {encoding: "buffer", maxBuffer: 1000000});
    let sum = 0; for (let i = 0; i < stdout.length; i += 2) sum += Math.abs(stdout.readInt16LE(i)); return sum;
  }
  const full = await level(false), solo = await level(true); assert.ok(solo / full > 0.32 && solo / full < 0.35);
});


test("relógio de volume passa do HTML ao mixer e à chave do preview", () => {
  const html = `<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="a.wav" data-duration="1" data-volume-keyframes='[{"time":0,"volume":0},{"time":2,"volume":1}]'></audio></main>`;
  const get = (source: string) => audioClipsFor({ composition: loadComposition(source), entryDir: ".", seconds: 2 });
  const base = get(html);
  const shifted = get(html.replace('src="a.wav"', 'src="a.wav" data-volume-elapsed="0.5"'));
  assert.equal(base[0]?.volumeElapsed ?? 0, 0);
  assert.equal(shifted[0]?.volumeElapsed, 0.5);
  assert.notEqual(previewAudioKey(base, 2, {}), previewAudioKey(shifted, 2, {}));
  for (const value of ["-1", "", "NaN", "Infinity"]) {
    const parsed = loadComposition(html.replace('src="a.wav"', `src="a.wav" data-volume-elapsed="${value}"`));
    assert.equal(parsed.ok, false, value);
    assert.ok(parsed.diagnostics.some(d => d.code === "E_NUMBER_INVALID"), value);
  }
});

 test("janela de volume exige par numérico válido e chega ao preview", () => {
  const html = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="a.wav" data-start="0" data-duration="4" data-volume-window-start="0.5" data-volume-window-duration="4"></audio></main>`;
  const parsed = loadComposition(html);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.clips[0]!.volumeWindowStart, 0.5);
  assert.equal(parsed.clips[0]!.volumeWindowDuration, 4);
  for (const invalid of [html.replace(' data-volume-window-duration="4"', ''), html.replace('start="0.5"', 'start="-1"'), html.replace('duration="4"></audio>', 'duration="0"></audio>'), html.replace('start="0.5"', 'start="Infinity"')]) assert.equal(loadComposition(invalid).ok, false);
});

test("extensão de volume valida conflitos e altera a chave do preview", () => {
  const base = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='[{"time":1,"volume":0.2},{"time":3,"volume":0.8}]'></audio></main>`;
  const withPoints = (value: string) => base.replace('<audio ', `<audio data-volume-extension-keyframes='${value}' `);
  const html = withPoints('[{"time":0,"volume":0},{"time":4,"volume":1}]');
  const parsed = loadComposition(html);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.clips[0]!.volumeExtensionKeyframes, [{time:0, volume:0}, {time:4, volume:1}]);
  const get = (source: string) => audioClipsFor({composition: loadComposition(source), entryDir: ".", seconds: 4});
  assert.deepEqual(get(html)[0]!.volumeExtensionKeyframes, parsed.clips[0]!.volumeExtensionKeyframes);
  assert.notEqual(previewAudioKey(get(html), 4, {}), previewAudioKey(get(base), 4, {}));
  for (const value of ['bad', '[{"time":1,"volume":0}]', '[{"time":2,"volume":0}]', '[{"time":4,"volume":1},{"time":4,"volume":0}]', '[{"time":"4","volume":1}]', '[{"time":4,"volume":1,"x":0}]', JSON.stringify(Array.from({length:33}, (_, i) => ({time:4+i, volume:1})))]) assert.equal(loadComposition(withPoints(value)).ok, false, value);
  assert.equal(loadComposition(html.replace(' data-volume-window-duration="2"', '')).ok, false);
  assert.equal(loadComposition(html.replace(/ data-volume-keyframes='[^']*'/, '')).ok, false);
});


test("extensão aceita curva original densa", () => {
  const original = Array.from({ length: 40 }, (_, i) => ({ time: 1 + i / 40, volume: 0.5 }));
  const html = `<main data-composition-id="c" data-duration="4"><audio data-clip-id="a" src="a.wav" data-duration="4" data-volume-window-start="1" data-volume-window-duration="2" data-volume-keyframes='${JSON.stringify(original)}' data-volume-extension-keyframes='[{"time":0,"volume":0}]'></audio></main>`;
  const composition = loadComposition(html);
  assert.equal(composition.ok, true);
});

test("preview e render preservam limites próximos da extensão no grafo", () => {
  const composition = compositionOf(`<audio data-clip-id="a" src="a.wav" data-duration="3" data-volume-window-start="1" data-volume-window-duration="1" data-volume-keyframes='[{"time":1,"volume":0.5},{"time":2,"volume":1}]' data-volume-extension-keyframes='[{"time":0.1000001,"volume":0.1},{"time":0.1000002,"volume":0.9}]'></audio>`, 3);
  const clips = audioClipsFor({composition, entryDir: resolve("."), seconds: 3});
  const graph = buildAudioGraph(clips, 3).filter;
  assert.match(graph, /-0\.8999999/);
  assert.match(graph, /-0\.8999998/);
});


test("preview e render recusam inclinação de volume não representável", () => {
  const composition = compositionOf(`<audio data-clip-id="a" src="a.wav" data-duration="3" data-volume-keyframes='[{"time":0,"volume":0},{"time":1e-310,"volume":1}]'></audio>`, 3);
  const clips = audioClipsFor({composition, entryDir: resolve("."), seconds:3});
  assert.throws(() => buildAudioGraph(clips, 3), /E_AUDIO_KEYFRAME_RANGE/);
});

test("fades em lote recusam janela ancorada", () => {
  const source = '<main data-composition-id="c" data-duration="2"><audio data-clip-id="a" src="x.wav" data-duration="1" data-fade-in="0.8" data-fade-elapsed="0" data-fade-duration="2"></audio></main>';
  assert.throws(() => fadeAudioTrack(source, 0, 0.5, 0), /incompatível/);
});

test("keyframe visual em vídeo ancorado permite mixagem", () => {
  const html = `<main data-composition-id="c" data-duration="2"><video data-clip-id="v" src="x.mp4" data-duration="1" data-fade-in="1" data-fade-elapsed="0" data-fade-duration="2" data-keyframes='[{"time":0.5,"opacity":0.5}]'></video></main>`;
  const composition = loadComposition(html);
  assert.equal(composition.ok, true);
  assert.doesNotThrow(() => buildAudioGraph(audioClipsFor({composition, entryDir:'.', seconds:2}), 2));
});
