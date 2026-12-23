import {expect,it,vi} from "vitest";
import {TtsBridge} from "./tts-bridge";
import {TestToneSpeechProvider} from "@aituber/providers";

it("refuses disconnected requests, discards stale audio and accepts the next job",async()=>{
  const bridge=new TtsBridge();
  const signal=new AbortController().signal;
  await expect(bridge.generate("未接続",signal)).rejects.toThrow("運営画面");
  const controller=new AbortController();
  const next=bridge.poll(signal);
  const old=bridge.generate("停止",controller.signal);
  const {id}=await (await next).json() as {id:string};
  controller.abort();
  await expect(old).rejects.toThrow("中止");
  const {audio}=await new TestToneSpeechProvider().synthesize({text:"確認",language:"ja",dictionaryVersion:"1",voiceId:"test"},{signal});
  const reply=()=>new Request("https://example.com",{method:"PUT",headers:{"content-length":String(audio.length),"content-type":"audio/wav"},body:new Uint8Array(audio)});
  expect((await bridge.complete(id,reply())).status).toBe(410);
  const fresh=bridge.generate("再開",signal);
  const job=await (await bridge.poll(signal)).json() as {id:string;text:string};
  expect(job.text).toBe("再開");
  expect((await bridge.complete(job.id,reply())).status).toBe(200);
  expect(Buffer.compare(await fresh,audio)).toBe(0);
});

it("keeps the operator connected between an idle timeout and the next poll", async()=>{
  vi.useFakeTimers();
  try{
    const bridge=new TtsBridge(),controller=new AbortController();
    const idle=bridge.poll(controller.signal);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await (await idle).json()).toBeNull();
    const speech=bridge.generate("授業を再開します",controller.signal);
    const job=await (await bridge.poll(controller.signal)).json() as {model:string};
    expect(job.model).toContain("irodori-v5-pdd4");
    controller.abort();
    await expect(speech).rejects.toThrow("中止");
  }finally{vi.useRealTimers();}
});
