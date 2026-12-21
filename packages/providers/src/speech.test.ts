import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { opusDurationMs, CachedSpeechProvider, createSpeechCacheKey, TestToneSpeechProvider, type SpeechArtifact, type SpeechRequest, type TextToSpeechProvider } from "./speech.ts";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

const request: SpeechRequest = { text: "頂点は x イコール2です。", language: "ja-JP", voiceId: "voice.standard", dictionaryVersion: "dict.v1" };

describe("speech cache", () => {
  it("includes every synthesis input in the key", () => {
    const base = { provider: "irodori-local", model: "pdd4", ...request };
    const original = createSpeechCacheKey(base);
    for (const changed of [
      { ...base, provider: "other" }, { ...base, model: "s1" }, { ...base, voiceId: "voice.other" },
      { ...base, dictionaryVersion: "dict.v2" }, { ...base, language: "en-US" }, { ...base, text: "別の文章" },
    ]) expect(createSpeechCacheKey(changed)).not.toBe(original);
  });

  it("plays generated audio when the cache cannot read or write, without retrying synthesis", async () => {
    const root = await mkdtemp(join(tmpdir(), "aituber-speech-")); directories.push(root);
    const blocked = join(root, "not-a-directory"); await writeFile(blocked, "blocked");
    const backing = new TestToneSpeechProvider(100);
    const synthesize = vi.spyOn(backing, "synthesize");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const result = await new CachedSpeechProvider(backing, blocked).synthesize(request, { signal: new AbortController().signal });
      expect(result.audio.length).toBeGreaterThan(0);
      expect(synthesize).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalled();
    } finally { warning.mockRestore(); }
  });

  it("keeps audio usable when an individual cache write fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "aituber-speech-")); directories.push(root);
    const backing = new TestToneSpeechProvider(100);
    const key = createSpeechCacheKey({ provider: backing.provider, model: backing.model, ...request });
    await mkdir(join(root, `${key}.audio`));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const result = await new CachedSpeechProvider(backing, root).synthesize(request, { signal: new AbortController().signal });
      expect(result.audio.length).toBeGreaterThan(0);
      expect(warning).toHaveBeenCalledWith("Speech cache write unavailable; using generated audio.");
    } finally { warning.mockRestore(); }
  });

  it("persists an artifact and avoids a second provider call", async () => {
    const directory = await mkdtemp(join(tmpdir(), "aituber-speech-")); directories.push(directory);
    const key = createSpeechCacheKey({ provider: "fake", model: "fixed", ...request });
    const artifact: SpeechArtifact = { cacheKey: key, provider: "fake", model: "fixed", voiceId: request.voiceId, mimeType: "audio/ogg", audio: Uint8Array.from([1, 2, 3]), segments: [{ text: request.text, startMs: 0, endMs: 500 }], durationMs: 500, firstAudioMs: 25, synthesisMs: 40 };
    const backing: TextToSpeechProvider = { provider: "fake", model: "fixed", synthesize: vi.fn(async () => artifact) };
    const cached = new CachedSpeechProvider(backing, directory);

    await cached.synthesize(request, { signal: new AbortController().signal });
    const second = await cached.synthesize(request, { signal: new AbortController().signal });

    expect(backing.synthesize).toHaveBeenCalledTimes(1);
    expect([...second.audio]).toEqual([1, 2, 3]);
    expect(await readFile(join(directory, `${key}.audio`))).toEqual(Buffer.from([1, 2, 3]));
  });
});

describe("legacy Opus cache", () => {
  it("measures the audio tail from Opus samples rather than subtitle timestamps", () => {
    const header = Buffer.alloc(47); header.write("OggS"); header[26] = 1; header[27] = 19; header.write("OpusHead",28); header.writeUInt16LE(312,38);
    const end = Buffer.alloc(28); end.write("OggS"); end[5] = 4; end[26] = 1; end.writeBigInt64LE(96312n,6);
    expect(opusDurationMs(Buffer.concat([header,end]))).toBe(2_000);
    expect(opusDurationMs(Buffer.from([1,2,3]))).toBeNull();
  });
});

describe("TestToneSpeechProvider", () => {
  it("creates a valid bounded WAV fixture with a matching timeline", async () => {
    const result = await new TestToneSpeechProvider(250).synthesize(request, { signal: new AbortController().signal });
    expect(new TextDecoder().decode(result.audio.slice(0, 4))).toBe("RIFF");
    expect(result.mimeType).toBe("audio/wav");
    expect(result.durationMs).toBe(250);
    expect(result.synthesisMs).toBe(0);
    expect(result.segments).toEqual([{ text: request.text, startMs: 0, endMs: 250 }]);
  });
});
