import { describe, expect, it, vi } from "vitest";
import { IrodoriTtsProvider, TEACHER_VOICE, wavDurationMs } from "./irodori-speech.ts";

function wav() {
  const b = Buffer.alloc(44 + 96000); b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(96000, 40); return b;
}
describe("Irodori local speech", () => {
  const request = { text: "平方完成です。", language: "ja-JP", voiceId: TEACHER_VOICE, dictionaryVersion: "1" };
  const signal = new AbortController().signal;
  it("uses measured PCM time and separates dictionary revisions", async () => {
    const generate = vi.fn(async () => wav());
    const provider = new IrodoriTtsProvider(generate);
    const a = await provider.synthesize(request, {signal});
    const b = await provider.synthesize({...request,dictionaryVersion:"2"}, {signal});
    expect(a.durationMs).toBe(1000);
    expect(a.segments).toEqual([{ text: request.text, startMs: 0, endMs: 1000 }]);
    expect(a.cacheKey).not.toBe(b.cacheKey);
    expect(generate).toHaveBeenCalledWith(request.text,signal);
  });
  it("rejects mismatched voice, aborted calls and incomplete WAVs", async () => {
    const generate=vi.fn(async()=>wav().subarray(0,100));
    const provider=new IrodoriTtsProvider(generate);
    await expect(provider.synthesize({...request,voiceId:"old"}, {signal})).rejects.toThrow("voice");
    await expect(provider.synthesize(request, {signal:AbortSignal.abort()})).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
    await expect(provider.synthesize(request, {signal})).rejects.toThrow("Truncated");
    expect(()=>wavDurationMs(Buffer.alloc(0))).toThrow("Invalid WAV");
  });
});
