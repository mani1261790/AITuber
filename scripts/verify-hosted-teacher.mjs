// Run only against the deployment. Use the real operator origin and production
// engine, without consuming a queued job or starting a class.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const {chromium}=createRequire(new URL('../apps/server/package.json',import.meta.url))('playwright-core');
const origin='https://aituber.mani1261790.workers.dev';
const line='今日は、二次関数の頂点を、式から読み取ってみましょう。';
const sha=data=>createHash('sha256').update(data).digest('hex');
assert.ok(process.env.OPERATOR_PASSWORD);
const browser=await chromium.launch({channel:'chrome',args:['--autoplay-policy=no-user-gesture-required']});
try {
  const context=await browser.newContext();
  const api=context.request;
  const login=await api.post(origin+'/login',{form:{password:process.env.OPERATOR_PASSWORD},headers:{origin},maxRedirects:0});
  assert.equal(login.status(),303);
  for(const [file,path] of Object.entries({
    'engine.js':'scripts/browser-tts/engine.js',
    'worker.js':'scripts/browser-tts/worker.js',
    'irodori-mt.js':'assets/voice/irodori-web/irodori-mt.js.txt',
    'irodori-mt.wasm':'assets/voice/irodori-web/irodori-mt.wasm',
    'teacher.voice.gguf':'assets/voice/irodori-web/teacher.voice.gguf'
  })){
    const asset=await api.get(origin+'/operator/voice-v2/'+file,{maxRedirects:0});
    assert.equal(asset.status(),200);
    assert.equal(sha(await asset.body()),sha(readFileSync(path)),file);
  }
  console.log('Production engine, worker, WASM and teacher latent match main.');
  const page=await context.newPage();
  await page.goto(origin+'/operator/',{waitUntil:'domcontentloaded'});
  assert.equal(await page.evaluate(()=>crossOriginIsolated),true);
  const result=await page.evaluate(async text=>{
    const code=`
      import { initialize } from '${location.origin}/operator/voice-v2/engine.js';
      try {
        const generate=await initialize();
        onmessage=e=>{
          const audio=generate(e.data);
          postMessage(audio,[audio]);
        };
        postMessage('ready');
      } catch(e){postMessage({failure:e.message});}
    `;
    const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    const worker=new Worker(url,{type:'module'});
    try {
      const wav=await new Promise((resolve,reject)=>{
        worker.onerror=e=>reject(new Error(e.message));
        worker.onmessage=({data})=>{
          if(data==='ready')worker.postMessage(text);
          else if(data.failure)reject(new Error(data.failure));
          else if(data instanceof ArrayBuffer)resolve(data);
        };
      });
      const view=new DataView(wav);
      if(view.getUint32(0)!==0x52494646||view.getUint32(24,true)!==48000||wav.byteLength<96044)throw Error('Invalid speech');
      const audio=new Audio(URL.createObjectURL(new Blob([wav],{type:'audio/wav'})));
      await new Promise((resolve,reject)=>{
        audio.onended=resolve;
        audio.onerror=()=>reject(Error('Playback failed'));
        audio.play().catch(reject);
      });
      const hash=await crypto.subtle.digest('SHA-256',wav);
      return {duration:audio.duration,ended:audio.ended,sha256:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')};
    } finally {worker.terminate();URL.revokeObjectURL(url);}
  },line);
  assert.ok(result.ended);
  console.log('Fresh Irodori synthesis and playback',result);
  // Exercise the existing, cached teacher greeting on a separate request.
  const preview=async()=>{
    const response=await api.post(origin+'/api/tts/check',{headers:{origin},timeout:90000});
    assert.equal(response.status(),200);
    const wav=await response.body();
    assert.equal(wav.toString('ascii',0,4),'RIFF');
    assert.equal(wav.readUInt32LE(24),48000);
    return sha(wav);
  };
  assert.equal(await preview(),await preview());
  console.log('Repeated production teacher preview matches at 48 kHz.');
} finally {await browser.close();}
