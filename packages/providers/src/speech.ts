import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "@aituber/runtime-platform/files-async";
import { join } from "node:path";

export interface SpeechRequest {
  readonly text: string;
  readonly language: string;
  readonly voiceId: string;
  readonly dictionaryVersion: string;
}

export interface SpeechAlignmentSegment {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface SpeechArtifact {
  readonly transcriptFormat?: "original";
  readonly cacheKey: string;
  readonly provider: string;
  readonly model: string;
  readonly voiceId: string;
  readonly mimeType: string;
  readonly audio: Uint8Array;
  readonly segments: readonly SpeechAlignmentSegment[];
  readonly durationMs: number;
  readonly firstAudioMs: number;
  readonly synthesisMs: number;
}

export interface TextToSpeechProvider {
  readonly transcriptFormat?: "original";
  readonly provider: string;
  readonly model: string;
  synthesize(request: SpeechRequest, options: { signal: AbortSignal }): Promise<SpeechArtifact>;
}

export function createSpeechCacheKey(input: {
  provider: string; model: string; voiceId: string; dictionaryVersion: string; language: string; text: string;
}): string {
  return createHash("sha256").update(JSON.stringify([
    input.provider, input.model, input.voiceId, input.dictionaryVersion, input.language, input.text,
  ])).digest("hex");
}

export class CachedSpeechProvider implements TextToSpeechProvider {
  readonly provider: string;
  readonly model: string;
  readonly #backing: TextToSpeechProvider;
  readonly #directory: string;

  constructor(backing: TextToSpeechProvider, directory: string) {
    this.#backing = backing;
    this.#directory = directory;
    this.provider = backing.provider;
    this.model = backing.model;
  }

  async synthesize(request: SpeechRequest, options: { signal: AbortSignal }): Promise<SpeechArtifact> {
    options.signal.throwIfAborted();
    const key = createSpeechCacheKey({ provider: this.provider, model: this.model, voiceId: request.voiceId, dictionaryVersion: request.dictionaryVersion, language: request.language, text: request.text });
    const cached = await this.#read(key);
    options.signal.throwIfAborted();
    if (cached) return cached;
    const artifact = await this.#backing.synthesize(request, options);
    if (artifact.cacheKey !== key) throw new TypeError("Speech provider returned an unexpected cache key");
    if (options.signal.aborted) throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
    try {
      await mkdir(this.#directory, { recursive: true });
      const writes = await Promise.allSettled([
        writeFile(join(this.#directory, `${key}.audio`), artifact.audio),
        writeFile(join(this.#directory, `${key}.json`), JSON.stringify({ ...artifact, audio: undefined })),
      ]);
      if (writes.some((result) => result.status === "rejected")) console.warn("Speech cache write unavailable; using generated audio.");
    } catch { console.warn("Speech cache unavailable; using generated audio."); }
    options.signal.throwIfAborted();
    return artifact;
  }

  async #read(key: string): Promise<SpeechArtifact | null> {
    try {
      const [metadata, audio] = await Promise.all([
        readFile(join(this.#directory, `${key}.json`), "utf8"),
        readFile(join(this.#directory, `${key}.audio`)),
      ]);
      const parsed = JSON.parse(metadata) as Omit<SpeechArtifact, "audio"> & { synthesisMs?: number };
      if (parsed.cacheKey !== key || !audio.length) return null;
      if (["irodori-local","irodori-browser"].includes(parsed.provider) && (audio.length < 45 || audio.readUInt32LE(4) + 8 !== audio.length || audio.readUInt32LE(40) + 44 !== audio.length)) return null;
      return { ...parsed, durationMs: Math.max(parsed.durationMs, opusDurationMs(audio) ?? 0), synthesisMs: parsed.synthesisMs ?? parsed.firstAudioMs, audio };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Speech cache read unavailable; generating audio.");
      return null;
    }
  }
}

// RFC 7845 section 4.3: Opus granule positions count 48 kHz samples.
export function opusDurationMs(audio: Uint8Array): number | null {
  const bytes = Buffer.from(audio);
  const streams = new Map<number, { skip: number; end: bigint }>();
  for (let offset = 0; offset + 27 <= bytes.length;) {
    if (bytes.toString("ascii", offset, offset + 4) !== "OggS") return null;
    const count = bytes[offset + 26]!;
    const body = offset + 27 + count;
    if (body > bytes.length) return null;
    let length = 0;
    for (let i = offset + 27; i < body; i++) length += bytes[i]!;
    if (body + length > bytes.length) return null;
    const serial = bytes.readUInt32LE(offset + 14);
    if (length >= 19 && bytes.toString("ascii", body, body + 8) === "OpusHead") streams.set(serial, { skip: bytes.readUInt16LE(body + 10), end: 0n });
    const stream = streams.get(serial);
    const granule = bytes.readBigInt64LE(offset + 6);
    if (stream && granule >= 0n && granule > stream.end) stream.end = granule;
    offset = body + length;
  }
  if (!streams.size) return null;
  return Math.ceil([...streams.values()].reduce((total, stream) => total + Math.max(0, Number(stream.end) - stream.skip) / 48, 0));
}

export class TestToneSpeechProvider implements TextToSpeechProvider {
  readonly provider = "test-tone";
  readonly model = "sine-wave-v1";
  readonly durationMs: number;
  constructor(durationMs = 1_000) { this.durationMs = durationMs; }

  async synthesize(request: SpeechRequest, options: { signal: AbortSignal }): Promise<SpeechArtifact> {
    if (options.signal.aborted) throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
    const cacheKey = createSpeechCacheKey({ provider: this.provider, model: this.model, voiceId: request.voiceId, dictionaryVersion: request.dictionaryVersion, language: request.language, text: request.text });
    return {
      cacheKey, provider: this.provider, model: this.model, voiceId: request.voiceId, mimeType: "audio/wav",
      audio: createToneWav(this.durationMs), segments: [{ text: request.text, startMs: 0, endMs: this.durationMs }],
      durationMs: this.durationMs, firstAudioMs: 0, synthesisMs: 0,
    };
  }
}

function createToneWav(durationMs: number): Uint8Array {
  const sampleRate = 16_000;
  const sampleCount = Math.round(sampleRate * durationMs / 1_000);
  const bytes = new Uint8Array(44 + sampleCount * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  ascii(0, "RIFF"); view.setUint32(4, 36 + sampleCount * 2, true); ascii(8, "WAVE"); ascii(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, "data"); view.setUint32(40, sampleCount * 2, true);
  for (let index = 0; index < sampleCount; index += 1) {
    const envelope = Math.min(1, index / 400, (sampleCount - index) / 400);
    view.setInt16(44 + index * 2, Math.round(Math.sin(2 * Math.PI * 440 * index / sampleRate) * 2_500 * envelope), true);
  }
  return bytes;
}
