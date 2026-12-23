/* global fetch, postMessage, setTimeout, AbortSignal */
import { initialize } from './engine.js';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function request(path,method='POST',body) {
  const response=await fetch('/api/tts/'+path,{
    method,body,headers:body?{'content-type':'audio/wav'}:{},
    mode:'same-origin',cache:'no-store',signal:AbortSignal.timeout(30000)
  });
  if(response.status===401||response.status===403) throw new Error('login');
  return response;
}
async function run() {
  const generate=await initialize();
  const handshake=await request('next?ready=1');
  if(!handshake.ok || (await handshake.json()).model!=='irodori-v5-pdd4:q8:wasm:seed42:pcm48-v2')throw new Error('version');
  postMessage('ready');
  let disconnected=false;
  for(;;) {
    try {
      const next=await request('next?voice=teacher-v2');
      if(next.status===409){await delay(2500);continue;}
      if(!next.ok)throw new Error('poll');
      if(disconnected){postMessage('ready');disconnected=false;}
      const job=await next.json();
      if(job && job.model!=='irodori-v5-pdd4:q8:wasm:seed42:pcm48-v2')throw Error('version');
      if(!job)continue;
      const path='jobs/'+encodeURIComponent(job.id);
      let wav;
      try {wav=await generate(job.text);}
      catch {await request(path,'DELETE');continue;}
      const result=await request(path,'PUT',wav);
      if(!result.ok && result.status!==410) throw new Error('upload');
    } catch(error) {
      if(['login','version'].includes(error.message))throw error;
      disconnected=true;
      postMessage('retry');
      await delay(2000);
    }
  }
}
run().catch(error=>postMessage(error.name==='QuotaExceededError'?'storage':['login','unsupported','version'].includes(error.message)?error.message:'failed'));
