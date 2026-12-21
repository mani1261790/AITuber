import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { SynthesizeWav } from "@aituber/providers";

const directory = fileURLToPath(new URL("../../../.data/irodori-v5/", import.meta.url));
const files = ["irodori-cpu", "pdd4-q8.gguf", "teacher.voice.gguf"];
export function checkLocalTts() {
  if (files.some(name => !existsSync(join(directory, name)))) {
    throw new Error("先生の音声モデルが未準備です。pnpm configure:tts を実行してください。");
  }
}

function pcmWav(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(pcm.length + 36, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(48000, 24); header.writeUInt32LE(96000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** A private JSON Lines worker. No listening socket, external API, or service credentials. */
export class LocalTts {
  #child: ChildProcessWithoutNullStreams | undefined;
  #pending: { id: string; chunks: Buffer[]; resolve: (data: Buffer) => void; reject: (error: Error) => void } | undefined;
  #tail: Promise<void> = Promise.resolve();
  #counter = 0;
  #closed = false;

  #start() {
    checkLocalTts();
    const child = spawn(join(directory,"irodori-cpu"), ["worker","pdd4-q8.gguf","--add-voice","teacher=teacher.voice.gguf"], {
      cwd: directory, env: { PATH: "/usr/bin:/bin" }, stdio: "pipe"
    });
    this.#child = child;
    child.stderr.resume();
    const fail = () => {
      if (this.#child === child) this.#reset(new Error("音声合成が停止しました。pnpm verify:tts で確認してください。"));
    };
    child.once("error", fail);
    child.once("exit", fail);
    child.stdin.on("error", fail);
    const lines = createInterface({input: child.stdout});
    lines.on("line", line => {
      if (this.#child !== child) return;
      try {
        const message = JSON.parse(line);
        if (message.type === "ready" && message.protocol === 4 && message.model.sample_rate === 48000 && message.model.voices.includes("teacher")) return;
        const pending = this.#pending;
        if (!pending || message.id !== pending.id) return fail();
        if (message.type === "chunk" && message.seq === pending.chunks.length && message.seq < 400) {
          pending.chunks.push(Buffer.from(message.pcm, "base64"));
        } else if (message.type === "end" && message.stop === "complete") {
          const pcm = Buffer.concat(pending.chunks);
          if (!pcm.length || pcm.length !== message.samples * 2) return fail();
          this.#pending = undefined;
          pending.resolve(pcmWav(pcm));
        } else fail();
      } catch { fail(); }
    });
    return child;
  }

  #reset(error: Error) {
    const child = this.#child;
    this.#child = undefined;
    child?.kill("SIGKILL");
    this.#pending?.reject(error);
    this.#pending = undefined;
  }

  close() {
    this.#closed = true;
    this.#reset(new Error("音声合成を終了しました。"));
  }

  #once(text: string, signal: AbortSignal) {
    const child = this.#child ?? this.#start();
    const id = String(++this.#counter);
    const abort = () => this.#reset(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    return new Promise<Buffer>((resolve, reject) => {
      this.#pending = { id, chunks: [], resolve, reject };
      // Neutralize inline delivery tags in untrusted lecture and question text.
      const plain = text.replace(/[[\]<>]/g, c => ({"[":"（","]":"）","<":"小なり",">":"大なり"}[c] ?? c));
      child.stdin.write(JSON.stringify({ type:"synthesize", id, voice:"teacher", text:plain, seed:42, language:"ja" }) + "\n");
    }).finally(() => signal.removeEventListener("abort", abort));
  }

  readonly generate: SynthesizeWav = (text, signal) => {
    if (!text.trim() || text.length > 600) return Promise.reject(new Error("音声合成の入力は1〜600文字です。"));
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    const run = async () => {
      deadline.throwIfAborted();
      if (this.#closed) throw new Error("音声合成を終了しました。");
      try { return await this.#once(text, deadline); }
      catch (error) {
        deadline.throwIfAborted();
        if (this.#closed) throw error;
        // Recover once if the native worker died between utterances.
        return this.#once(text, deadline);
      }
    };
    const job = this.#tail.then(run);
    this.#tail = job.then(() => {}, () => {});
    return new Promise((resolve, reject) => {
      const abort = () => reject(deadline.reason);
      deadline.addEventListener("abort", abort, {once:true});
      job.then(resolve,reject).finally(() => deadline.removeEventListener("abort",abort));
    });
  };
}
