/* global fetch, URL, navigator, crypto, FileReaderSync, postMessage, crossOriginIsolated, AbortSignal, setTimeout */
import createIrodori from './irodori-mt.js';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function asset(name){
  const r=await fetch(new URL(name,import.meta.url),{mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(120000)});
  if(!r.ok)throw Error('Asset HTTP '+r.status);
  return r;
}
async function hash(bytes){
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

// OPFS survives reloads. Write only verified parts and repair incomplete downloads.
async function loadPart(folder,part){
  let file;
  try{
    file=await folder.getFileHandle(part.hash,{create:true});
    const existing=await file.getFile();
    if(existing.size===part.size && await hash(await existing.arrayBuffer())===part.hash)return existing;
  }catch(error){
    if(error.name!=='QuotaExceededError')throw error;
    file=undefined;
  }
  for(let attempt=0;;attempt++){
    try{
      const bytes=await (await asset(part.hash+'.bin')).arrayBuffer();
      if(bytes.byteLength!==part.size || await hash(bytes)!==part.hash)throw Error('Model checksum');
      // A private browsing profile can cap OPFS below the model size.
      // Keep only overflow parts in memory, without evicting other site data.
      if(!file)return new Uint8Array(bytes);
      try{
        const handle=await file.createSyncAccessHandle();
        try {
          if(handle.write(new Uint8Array(bytes),{at:0})!==part.size)throw Error('Incomplete write');
          handle.truncate(part.size);
          handle.flush();
        }finally{handle.close();}
        return await file.getFile();
      }catch(e){
        if(e.name==='QuotaExceededError')return new Uint8Array(bytes);
        throw e;
      }
    }catch(e){
      if(attempt>=3 || e.name==='QuotaExceededError')throw e;
      await delay(1000*2**attempt);
    }
  }
}

async function modelFile(){
  const {chunks,size}=await (await asset('model.json')).json();
  const root=await navigator.storage.getDirectory();
  const folder=await root.getDirectoryHandle('irodori-pdd4-v2',{create:true});
  let next=0,loaded=0;
  async function load(){
    while(next<chunks.length){
      const part=chunks[next++];
      part.file=await loadPart(folder,part);
      postMessage({loaded:++loaded,total:chunks.length});
    }
  }
  await Promise.all(Array.from({length:4},load));
  const reader=new FileReaderSync();
  return {size,read(offset,n){
    const result=new Uint8Array(n);
    for(let i=0;i<n;){
      const at=offset+i;
      const part=chunks.find(c=>at>=c.offset && at<c.offset+c.size);
      if(!part)throw Error('Unmapped tensor at '+at);
      const start=at-part.offset;
      const bytes=part.file instanceof Uint8Array ? part.file.subarray(start,start+n-i)
        : new Uint8Array(reader.readAsArrayBuffer(part.file.slice(start,start+n-i)));
      if(!bytes.length)throw Error('Truncated model');
      result.set(bytes,i);
      i+=bytes.length;
    }
    return result;
  }};
}

function pcmWav(parts){
  const length=parts.reduce((n,p)=>n+p.length,0);
  const buffer=new ArrayBuffer(44+2*length);
  const data=new DataView(buffer);
  const tag=(at,s)=>{for(let i=0;i<s.length;i++)data.setUint8(at+i,s.charCodeAt(i));};
  tag(0,'RIFF');data.setUint32(4,buffer.byteLength-8,true);tag(8,'WAVEfmt ');
  data.setUint32(16,16,true);data.setUint16(20,1,true);data.setUint16(22,1,true);
  data.setUint32(24,48000,true);data.setUint32(28,96000,true);
  data.setUint16(32,2,true);data.setUint16(34,16,true);
  tag(36,'data');data.setUint32(40,2*length,true);
  let offset=44;
  for(const part of parts)for(const value of part){
    data.setInt16(offset,Math.round(Math.max(-1,Math.min(1,value))*32767),true);
    offset+=2;
  }
  return buffer;
}

export async function initialize(){
  if(!crossOriginIsolated || !navigator.storage?.getDirectory)throw Error('unsupported');
  const threads=Math.max(1,Math.min(6,navigator.hardwareConcurrency||4));
  const file=await modelFile();
  const m=await createIrodori({irodoriPool:threads-1});
  m.irodoriFiles=[file];
  function reply(ptr){
    const result=JSON.parse(m.UTF8ToString(ptr));
    if(!result.ok)throw Error(result.error.code);
    return result;
  }
  function call(text,run){
    const ptr=m.stringToNewUTF8(text);
    try{return reply(run(ptr));}finally{m._irodori_free(ptr);}
  }
  const info=call('int8',p=>m._irodori_open(0,p,threads,384));
  if(info.name!=='Irodori-TTS-v5-Small-PDD-4step'||info.sample_rate!==48000||info.steps!==4)throw Error('Wrong model');
  // The verified GGUF contains one [536,32] float32 reference latent at byte 640.
  const reference=await (await asset('teacher.voice.gguf')).arrayBuffer();
  if(await hash(reference)!=='3d80f94ca88ddfd61f0c98adaa78f927922fd5c37f47c6a76cbe3a5a86713041')throw Error('Wrong teacher');
  const latent=new Uint8Array(reference,640);
  const p=m._irodori_alloc(latent.byteLength);
  if(!p)throw Error('memory');
  let voice;
  try{
    new Uint8Array(m.wasmMemory.buffer,p>>>0,latent.byteLength).set(latent);
    voice=reply(m._irodori_voice_from_latent(p,536)).voice;
  }finally{m._irodori_free(p);}
  if(!voice || voice==='none')throw Error('Missing teacher');
  return text=>{
    const samples=[];
    m.irodoriAudio=part=>samples.push(part);
    try{
      // Prefer a sentence boundary and bound per-call attention memory.
      while(text.length){
        let end=Math.min(text.length,90);
        if(text.length>end){
          const stop=Math.max(...['。','！','？','、'].map(mark=>text.lastIndexOf(mark,end-1)));
          if(stop>=24)end=stop+1;
          if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;
        }
        const line=text.slice(0,end).trim();
        text=text.slice(end);
        if(!/[\p{L}\p{N}]/u.test(line))continue;
        call(JSON.stringify({text:line,voice,language:'ja',seed:42}),p=>m._irodori_synthesize(p));
      }
      if(!samples.some(part=>part.some(x=>Math.abs(x)>0.001)))throw Error('Empty speech');
      return pcmWav(samples);
    }finally{m.irodoriAudio=undefined;}
  };
}
