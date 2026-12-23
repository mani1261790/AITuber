import { createSpeechCacheKey, type SpeechArtifact, type SpeechRequest, type TextToSpeechProvider } from "./speech.ts";

export const IRODORI_MODEL = "irodori-tts-v5-pdd4:q8:cpu-0.2.1:seed42:pcm48-v1";
export const TEACHER_VOICE = "teacher-mf-anime:498432f0267ffd50";
export type SynthesizeWav = (text: string, signal: AbortSignal) => Promise<Uint8Array>;

/** Duration comes from PCM samples, never from estimated Japanese reading speed. */
export function wavDurationMs(audio: Uint8Array): number {
  const bytes = Buffer.from(audio);
  if (bytes.length < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") throw new Error("Invalid WAV response");
  let byteRate = 0; let dataSize = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4); const start = offset + 8;
    if (start + size > bytes.length) throw new Error("Truncated WAV response");
    const id = bytes.toString("ascii", offset, offset + 4);
    if (id === "fmt ") {
      if (size < 16 || bytes.readUInt16LE(start) !== 1) throw new Error("Expected PCM WAV");
      byteRate = bytes.readUInt32LE(start + 8);
    }
    if (id === "data") dataSize += size;
    offset = start + size + (size % 2);
  }
  if (!byteRate || !dataSize) throw new Error("Empty WAV response");
  return Math.ceil(dataSize / byteRate * 1000);
}

export const BROWSER_TTS = {provider:"irodori-browser", model:"irodori-v5-pdd4:q8:wasm:seed42:pcm48-v2",voiceId:TEACHER_VOICE} as const;

export class WavSpeechProvider implements TextToSpeechProvider {
  readonly provider: string;
  readonly model: string;
  readonly #voice: string;
  readonly #generate: SynthesizeWav;
  constructor(generate: SynthesizeWav, profile: {provider:string;model:string;voiceId:string}) {
    this.#generate = generate;
    this.provider = profile.provider;
    this.model = profile.model;
    this.#voice = profile.voiceId;
  }

  async synthesize(request: SpeechRequest, { signal }: { signal: AbortSignal }): Promise<SpeechArtifact> {
    signal.throwIfAborted();
    if (request.voiceId !== this.#voice) throw new Error("Unknown teacher voice");
    if (!request.text.trim() || request.text.length > 600) throw new Error("Teacher speech must contain 1 to 600 characters");
    const start = performance.now();
    const audio = await this.#generate(request.text, signal);
    signal.throwIfAborted();
    const durationMs = wavDurationMs(audio);
    const elapsed = performance.now() - start;
    return { cacheKey: createSpeechCacheKey({ ...request, provider: this.provider, model: this.model }), provider: this.provider, model: this.model, voiceId: request.voiceId,
      audio, mimeType: "audio/wav", durationMs, firstAudioMs: elapsed, synthesisMs: elapsed,
      // No word alignments. Keep the original caption for the whole measured utterance.
      segments: [{ text: request.text, startMs: 0, endMs: durationMs }] };
  }
}

export class IrodoriTtsProvider extends WavSpeechProvider {
  constructor(generate: SynthesizeWav) {
    super(generate,{provider:"irodori-local",model:IRODORI_MODEL,voiceId:TEACHER_VOICE});
  }
}
