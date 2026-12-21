/* global fetch, URL, Blob, Response, DecompressionStream */
import * as ort from './ort.wasm.bundle.min.mjs';
import * as wasm from './piper_plus_wasm.js';
import {PiperPlus,AudioResult} from './src/index.js';

async function parts(name,count) {
  const files=await Promise.all(Array.from({length:count},async(_,i)=>{
    const response=await fetch(new URL(name+i+'.bin',import.meta.url));
    if(!response.ok) throw new Error('Failed to load '+name);
    return response.arrayBuffer();
  }));
  return new Uint8Array(await new Response(new Blob(files).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

export async function initialize() {
  ort.env.wasm.numThreads=1;
  ort.env.wasm.wasmPaths=new URL('./',import.meta.url).href;
  const [model]=await Promise.all([parts('model',2),parts('dict',2).then(bytes=>wasm.default({module_or_path:bytes}))]);
  const piper=await PiperPlus.initialize({
    model:new URL('model.onnx',import.meta.url).href,
    ort:{...ort,InferenceSession:{create:(_url,options)=>ort.InferenceSession.create(model,options)}},
    wasmLoader:async()=>wasm
  });
  return async text=>{
    const results=[];
    // Keep adjacent short phrases in context. Bound peak WASM memory on long replies.
    const chunks=[];
    for(const sentence of text.match(/[^。！？!?]{1,85}[。！？!?]?|[。！？!?]/gu)??[]){
      if(chunks.length && chunks.at(-1).length+sentence.length<=86) chunks[chunks.length-1]+=sentence;
      else chunks.push(sentence);
    }
    for(const part of chunks){
      if(!/[\p{L}\p{N}]/u.test(part))continue;
      const result=await piper.synthesize(part,{language:'ja',ssml:false,noiseScale:0.32,noiseW:0.18,lengthScale:1.22});
      if(!result.samples.some(x=>Math.abs(x)>0.001))throw new Error('Silent audio');
      results.push(result.samples,new Float32Array(4410));
    }
    if(!results.length)throw new Error('Empty speech');
    const samples=new Float32Array(results.reduce((sum,item)=>sum+item.length,2205));
    let offset=2205;
    for(const item of results){samples.set(item,offset);offset+=item.length;}
    return new AudioResult(samples,22050).toWav();
  };
}
