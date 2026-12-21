// Only the authenticated operator performs synthesis. Students receive ordinary WAVs.
export const hosted = location.pathname.startsWith('/operator/');
let worker:Worker|undefined;
let ready:Promise<void>|undefined;
let message='';
const listeners=new Set<(message:string)=>void>();
function update(value:string){message=value;for(const notify of listeners)notify(value);}
export function watchSpeech(notify:(value:string)=>void) {
  listeners.add(notify);
  notify(message);
  return ()=>{listeners.delete(notify);};
}
export function ensureSpeech(): Promise<void> {
  if(!hosted)return Promise.resolve();
  if(ready)return ready;
  update('日本語音声を準備中です。初回はモデルと辞書を読み込みます。');
  ready=new Promise<void>((resolve,reject)=>{
    worker=new Worker('/tts-v1/worker.js',{type:'module'});
    const timeout=setTimeout(()=>fail(),180000);
    function fail(login=false){
      clearTimeout(timeout);
      worker?.terminate();
      worker=undefined;
      ready=undefined;
      const reason=login?'音声を利用するには再ログインしてください。':'音声の準備に失敗しました。通信を確認して画面を再読み込みしてください。';
      update(reason);
      reject(new Error(reason));
    }
    worker.onerror=()=>fail();
    worker.onmessage=event=>{
      if(event.data==='ready'){
        clearTimeout(timeout);
        update('日本語音声の準備ができました。講義中はこの画面を開いたままにしてください。');
        resolve();
      }else if(event.data==='retry')update('音声の接続を再試行しています。');
      else fail(event.data==='login');
    };
  });
  return ready;
}
export async function prepareAudio(courseId:string,progress:(s:string)=>void){
  if(!hosted)return;
  progress('音声を準備中…');
  await ensureSpeech();
  for(let index=0;;index++){
    const response=await fetch('/api/tts/prepare',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({courseId,index})});
    const result=await response.json();
    if(!response.ok || !Number.isSafeInteger(result.count))throw new Error(result.message??'音声を準備できません。再度お試しください。');
    if(index+1>=result.count)break;
    progress('音声を準備中 '+(index+1)+' / '+result.count);
  }
  progress('開始中…');
}
