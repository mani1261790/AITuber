import { BROWSER_TTS, wavDurationMs, type SynthesizeWav } from "@aituber/providers";

interface Pending {
  text: string;
  claimed: number;
  finish: (value: Uint8Array | Error) => void;
}

const json = (value: unknown, status = 200) => Response.json(value, {status,headers:{"cache-control":"no-store"}});

/** One room, one operator agent. Never persist pending questions or expose them to viewers. */
export class TtsBridge {
  #jobs = new Map<string,Pending>();
  #wake: (() => void) | undefined;
  #lastPoll = -Infinity;

  readonly generate: SynthesizeWav = async (text, signal) => {
    signal.throwIfAborted();
    if (!this.#wake && !this.#jobs.size && Date.now() - this.#lastPoll > 4000) {
      throw new Error("未生成の音声があります。運営画面で音声の準備が完了してから再開してください。");
    }
    if (this.#jobs.size >= 24) throw new Error("音声合成が混み合っています。");
    const id = crypto.randomUUID();
    return new Promise<Uint8Array>((resolve, reject) => {
      const finish = (value: Uint8Array | Error) => {
        this.#jobs.delete(id);
        clearTimeout(timer);
        signal.removeEventListener("abort",abort);
        if (value instanceof Error) reject(value);
        else resolve(value);
      };
      const abort = () => finish(new Error("音声合成を中止しました。"));
      const timer = setTimeout(() => finish(new Error("運営画面から音声が届きません。接続を確認してください。")), 300_000);
      signal.addEventListener("abort",abort,{once:true});
      this.#jobs.set(id,{text,claimed:0,finish});
      this.#wake?.();
    });
  };

  async poll(signal: AbortSignal, ready=false) {
    if (ready) {this.#lastPoll=Date.now();return json({model:BROWSER_TTS.model});}
    if (this.#wake) return json({error:"already_polling"},409);
    this.#lastPoll=Date.now();
    const next = () => [...this.#jobs.entries()].find(([,job])=>!job.claimed || Date.now()-job.claimed>120_000);
    if (!next()) await new Promise<void>(resolve=>{
      const wake = () => {
        clearTimeout(timer);
        this.#wake=undefined;
        signal.removeEventListener("abort",wake);
        resolve();
      };
      const timer=setTimeout(wake,15_000);
      this.#wake=wake;
      signal.addEventListener("abort",wake,{once:true});
    });
    if(!signal.aborted)this.#lastPoll=Date.now();
    const entry=next();
    if (!entry || signal.aborted) return json(null);
    const [id,job]=entry;
    job.claimed=Date.now();
    return json({id,text:job.text,model:BROWSER_TTS.model,voice:BROWSER_TTS.voiceId});
  }

  async complete(id:string, request:Request) {
    const job=this.#jobs.get(id);
    if(!job?.claimed) return json({error:"expired"},410);
    const size=Number(request.headers.get("content-length"));
    if (request.method==="DELETE") {
      job.finish(new Error("運営画面で音声を生成できませんでした。"));
      return json({ok:true});
    }
    if(!Number.isSafeInteger(size)||size<45||size>32_000_000||request.headers.get("content-type")!=="audio/wav") return json({error:"invalid_audio"},400);
    const bytes=new Uint8Array(await request.arrayBuffer());
    if(!this.#jobs.has(id))return json({error:"expired"},410);
    try {
      if(bytes.length!==size||!wavDurationMs(bytes))throw new Error();
    }catch{
      job.finish(new Error("音声データが壊れています。"));
      return json({error:"invalid_audio"},400);
    }
    this.#lastPoll=Date.now();
    job.finish(bytes);
    return json({ok:true});
  }
}
