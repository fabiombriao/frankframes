// FrankFrames — proprietário. Ver LICENSE na raiz.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadComposition } from "@frankframes/contract";
import { extractClipAudio, splitClip, trimClipStart } from "@frankframes/producer";
import { resolveFfmpeg } from "@frankframes/producer";
import { resolveChrome } from "@frankframes/engine";
import puppeteer from "puppeteer-core";
import { tempDir } from "../../../scripts/test-support/temp.ts";
import { startStudio } from "../src/studio-server.ts";

const html = (tag: string, eq: string) => `<main data-composition-id="x" data-width="640" data-height="360" data-fps="30" data-duration="2"><${tag} data-clip-id="a" src="audio.wav" data-start="0" data-duration="2" ${eq}></${tag}></main>`;

test("contrato valida EQ e preserva ajustes ao dividir ou separar áudio", () => {
  const source = html("video", `data-audio-eq='[6,0,-3]'`);
  assert.deepEqual(loadComposition(source).clips[0]?.audioEq, [6, 0, -3]);
  const split = loadComposition(splitClip(source, { clipId: "a", at: 1, newId: "b" }));
  assert.equal(split.ok, true);
  assert.deepEqual(split.clips.map(clip => clip.audioEq), [[6, 0, -3], [6, 0, -3]]);
  const separated = loadComposition(extractClipAudio(source, { clipId: "a", newId: "audio" }));
  assert.equal(separated.ok, true);
  assert.deepEqual(separated.clips.find(clip => clip.id === "audio")?.audioEq, [6, 0, -3]);
  for (const value of ['[13,0,0]', '[1,2]', '["1",0,0]', '{}', 'not-json']) {
    const invalid = loadComposition(html("audio", `data-audio-eq='${value}'`));
    assert.equal(invalid.ok, false, value);
  }
  assert.equal(loadComposition(html("div", `data-audio-eq='[1,2,3]'`)).ok, false);
});

test("inspetor edita EQ, reabre e desfaz sem afetar a mídia", { timeout: 30000 }, async t => {
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const dir = await tempDir(t, "ff-studio-eq-");
  const entry = join(dir, "index.html"), media = join(dir, "audio.wav");
  const original = html("audio", "");
  await writeFile(entry, original); await writeFile(media, "mídia original");
  const studio = await startStudio({ entry, rememberProject: false });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
  try {
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.setRequestInterception(true);
    page.on("request", request => { if (new URL(request.url()).pathname === "/preview") void request.respond({ status: 200, contentType: "text/html", body: "<!doctype html>" }); else void request.continue(); });
    await page.goto(studio.url);
    await page.locator('.clip-bar[data-clip-id="a"]').click();
    await page.waitForSelector("#audioEqLow", { visible: true });
    await page.$eval("#audioEqLow", field => { (field as HTMLInputElement).value = "6"; field.dispatchEvent(new Event("input", { bubbles: true })); });
    const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/a") && response.request().method() === "POST");
    await page.locator("#applyButton").click();
    assert.equal((await saved).status(), 200);
    assert.deepEqual(loadComposition(await readFile(entry, "utf8")).clips[0]?.audioEq, [6, 0, 0]);
    await page.reload();
    await page.locator('.clip-bar[data-clip-id="a"]').click();
    assert.equal(await page.$eval("#audioEqLow", field => (field as HTMLInputElement).value), "6");
    const undone = page.waitForResponse(response => response.url().endsWith("/api/undo") && response.request().method() === "POST");
    await page.locator("#undoButton").click();
    assert.equal((await undone).status(), 200);
    assert.equal(await readFile(entry, "utf8"), original);
    assert.equal(await readFile(media, "utf8"), "mídia original");
  } finally { await browser.close(); await studio.close(); }
});

test("inspetor altera papel e EQ juntos após aparo e desfaz", {timeout:30000}, async t => {
  const chrome=await resolveChrome().catch(()=>null);if(!chrome)return t.skip("Chrome indisponível");
  const dir=await tempDir(t,"ff-studio-eq-role-trim-"),entry=join(dir,"index.html");
  const source=html("audio",'data-playback-rate="1.5" data-offset="0.5" data-fade-in="1"');
  const original=trimClipStart(source,{clipId:"a",start:0.5});
  await writeFile(entry,original);await writeFile(join(dir,"audio.wav"),"mídia de teste");
  const studio=await startStudio({entry,rememberProject:false});
  const browser=await puppeteer.launch({executablePath:chrome.path,headless:true,args:["--no-sandbox"],defaultViewport:{width:1600,height:1000}});
  try {
    const page=await browser.newPage(); page.setDefaultTimeout(5000);
    await page.setRequestInterception(true);
    page.on("request",request=>{if(new URL(request.url()).pathname==="/preview")void request.respond({status:200,contentType:"text/html",body:"<!doctype html>"});else void request.continue();});
    await page.goto(studio.url);await page.locator('.clip-bar[data-clip-id="a"]').click();
    await page.select("#fieldRole","voice");
    await page.$eval("#audioEqLow",field=>{(field as HTMLInputElement).value="6";field.dispatchEvent(new Event("input",{bubbles:true}));});
    const saved=page.waitForResponse(response=>response.url().endsWith("/api/clips/a")&&response.request().method()==="POST");
    await page.locator("#applyButton").click();assert.equal((await saved).status(),200);
    const edited=loadComposition(await readFile(entry,"utf8")).clips[0]!;
    assert.equal(edited.audioRole,"voice");assert.deepEqual(edited.audioEq,[6,0,0]);
    assert.equal(edited.fadeDuration,2);assert.equal(edited.fadeElapsed,0.5);
    const undone=page.waitForResponse(response=>response.url().endsWith("/api/undo")&&response.request().method()==="POST");
    await page.locator("#undoButton").click();assert.equal((await undone).status(),200);
    assert.equal(await readFile(entry,"utf8"),original);
  } finally {await browser.close();await studio.close();}
});

test("Studio aplica e desfaz EQ CUDA no áudio do preview", { timeout: 60000 }, async t => {
  const helper = process.env.FF_TEST_CUDA_AUDIO_EQ;
  if (!helper) return t.skip("compile o helper CUDA e defina FF_TEST_CUDA_AUDIO_EQ");
  const chrome = await resolveChrome().catch(() => null);
  if (!chrome) return t.skip("Chrome indisponível");
  const { ffmpeg } = await resolveFfmpeg();
  const dir = await tempDir(t, "ff-studio-eq-real-");
  const entry = join(dir, "index.html"), media = join(dir, "audio.wav");
  const frames = 96000, wav = Buffer.alloc(44 + frames * 4);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28); wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) { const s = Math.round(5000 * Math.sin(2 * Math.PI * 100 * i / 48000)); wav.writeInt16LE(s, 44 + 4 * i); wav.writeInt16LE(s, 46 + 4 * i); }
  const original = html("audio", "").replace('data-duration="2"><audio', 'data-duration="2" data-audio-normalization="false"><audio');
  await writeFile(entry, original); await writeFile(media, wav);
  const previous = process.env.FRANKFRAMES_AUDIO_EQ_CUDA;
  process.env.FRANKFRAMES_AUDIO_EQ_CUDA = helper;
  const studio = await startStudio({ entry, rememberProject: false, audioCacheDir: join(dir, "cache") });
  const browser = await puppeteer.launch({ executablePath: chrome.path, headless: true, args: ["--no-sandbox"], defaultViewport: { width: 1600, height: 1000 } });
  try {
    const previewAudio = async () => {
      const response = await fetch(new URL("/preview", studio.url));
      assert.equal(response.status, 200);
      const markup = await response.text();
      const match = /window\.__ffPreviewAudio=(.*?);<\/script>/.exec(markup);
      assert.ok(match, "configuração de áudio ausente");
      const config = JSON.parse(match[1]!) as { src?: string; error?: string };
      assert.ok(config.src, config.error ?? "áudio indisponível");
      const audio = await fetch(new URL(config.src, studio.url));
      assert.equal(audio.status, 200);
      const wavBytes = Buffer.from(await audio.arrayBuffer());
      const child = spawnSync(ffmpeg, ["-v", "error", "-i", "pipe:0", "-ac", "1", "-f", "s16le", "-"], { input: wavBytes, maxBuffer: 1_000_000, windowsHide: true });
      assert.equal(child.status, 0, child.stderr.toString());
      return child.stdout;
    };
    const before = await previewAudio();
    const page = await browser.newPage(); page.setDefaultTimeout(60_000);
    await page.goto(studio.url);
    const decodedSeconds = await page.evaluate(async () => {
      const markup = await (await fetch("/preview")).text();
      const match = /window\.__ffPreviewAudio=(.*?);<\/script>/.exec(markup);
      if (!match) throw new Error("configuração de áudio ausente");
      const config = JSON.parse(match[1]!) as { src: string };
      const data = await (await fetch(config.src)).arrayBuffer();
      const context = new AudioContext();
      try { return (await context.decodeAudioData(data)).duration; }
      finally { await context.close(); }
    });
    assert.ok(Math.abs(decodedSeconds - 2) < 0.01, "navegador decodifica o WAV do cache com avisos");
    await page.locator('.clip-bar[data-clip-id="a"]').click();
    await page.waitForSelector("#audioEqLow", { visible: true });
    await page.$eval("#audioEqLow", field => { (field as HTMLInputElement).value = "6"; field.dispatchEvent(new Event("input", { bubbles: true })); });
    const saved = page.waitForResponse(response => response.url().endsWith("/api/clips/a") && response.request().method() === "POST");
    await page.locator("#applyButton").click();
    assert.equal((await saved).status(), 200);
    const after = await previewAudio();
    const energy = (data: Buffer) => { let sum = 0; for (let i = 4800 * 2; i < 80000 * 2; i += 2) { const x = data.readInt16LE(i); sum += x * x; } return sum; };
    assert.ok(energy(after) > energy(before) * 1.5, "EQ deve alterar o áudio ouvido no preview");
    const undo = await fetch(new URL("/api/undo", studio.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(undo.status, 200);
    assert.deepEqual(await previewAudio(), before);
    assert.deepEqual(await readFile(media), wav);
  } finally {
    await browser.close(); await studio.close();
    if (previous === undefined) delete process.env.FRANKFRAMES_AUDIO_EQ_CUDA; else process.env.FRANKFRAMES_AUDIO_EQ_CUDA = previous;
  }
});
