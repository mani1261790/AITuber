import {it,expect} from 'vitest';
import {renderExports} from './render-exports';
import type {AppEnv} from './index';
function setup(dispatch=async()=>new Response(null,{status:204})){
 let serial=0;const store=new Map<string,{text:string;etag:string;customMetadata?:Record<string,string>}>();
 const bucket={async head(key:string){return key.startsWith('tts-cache/')?{size:100}:null;},async get(key:string){const row=store.get(key);return row?{...row,json:async()=>JSON.parse(row.text),text:async()=>row.text,body:row.text,size:row.text.length}:null;},async put(key:string,text:string,options?:{onlyIf?:{etagMatches?:string;etagDoesNotMatch?:string};customMetadata?:Record<string,string>}){const previous=store.get(key);if(options?.onlyIf?.etagMatches&&previous?.etag!==options.onlyIf.etagMatches||options?.onlyIf?.etagDoesNotMatch==='*'&&previous)return null;const row={text,etag:String(++serial),customMetadata:options?.customMetadata};store.set(key,row);return row;},async list(){return {objects:[...store].filter(([key])=>key.startsWith('render/jobs/')).map(([key,row])=>({key,...row}))};}};
 const env={STATE:bucket,RENDER_DISPATCH_TOKEN:'dispatch-test',RENDER_AGENT_TOKEN:'private-agent',ROOM:{getByName:()=>({fetch:async()=>Response.json({course:{id:'course',title:'test',durationMinutes:1,pronunciationDictionary:[],performance:{units:[],readings:[{text:'授業です。',parts:[{text:'授業です。',reading:'授業です。'}]}]},sources:[{id:'pdf',kind:'pdf',contentHash:'sha256:hash'}]}})})}} as unknown as AppEnv;
 const call=(path:string,method='GET',body?:unknown,agent=false)=>renderExports(new Request('https://example.com/api/'+path,{method,headers:agent?{authorization:'Bearer private-agent'}:{},...(body?{body:JSON.stringify(body)}:{})}),env,agent,dispatch);
 return {store,env,call};
}
it('rejects agent credentials before accessing storage',async()=>{const env={RENDER_AGENT_TOKEN:'secret'} as AppEnv;expect((await renderExports(new Request('https://example.com/api/render-agent/poll',{method:'POST'}),env,true)).status).toBe(401);});
it('dispatches without a heartbeat and serializes start; cancellation prevents upload',async()=>{
 const {call}=setup();expect((await call('video-exports')).status).toBe(200);
 const start=await call('video-exports','POST',{courseId:'course'});expect(start.status).toBe(202);const {job}=await start.json() as {job:{id:string}};
 expect((await call('video-exports','POST',{courseId:'course'})).status).toBe(409);
 const claim=await call(`render-agent/${job.id}/claim`,'POST',undefined,true);expect((await claim.json() as {job:{status:string}}).job.status).toBe('preparing');expect((await call(`render-agent/${job.id}/claim`,'POST',undefined,true)).status).toBe(409);
 expect((await call(`render-agent/${job.id}/source?id=other`,'GET',undefined,true)).status).toBe(404);
 await call(`video-exports/${job.id}/cancel`,'POST');expect((await call(`render-agent/${job.id}/file`,'PUT',{},true)).status).toBe(409);expect((await call(`video-exports/${job.id}/file`)).status).toBe(409);
});
it('limits worker status updates and does not allow completion without a file',async()=>{const {call}=setup();const {job}=await(await call('video-exports','POST',{courseId:'course'})).json() as {job:{id:string}};expect((await call(`render-agent/${job.id}/status`,'PUT',{status:'complete',frames:30},true)).status).toBe(400);expect((await call(`render-agent/${job.id}/status`,'PUT',{status:'rendering',frames:-1},true)).status).toBe(400);});

it('marks dispatch failure terminal so the operator can start again',async()=>{
 const {call}=setup(async()=>new Response(null,{status:403}));expect((await call('video-exports','POST',{courseId:'course'})).status).toBe(502);
 const {jobs}=await(await call('video-exports')).json() as {jobs:{status:string}[]};expect(jobs[0].status).toBe('failed');
});

it('requires prepared narration before dispatch and limits audio reads to the active course',async()=>{
 const {env,call,store}=setup();
 let key='';
 Object.assign(env.STATE,{head:async (path:string)=>{key=path;return null;}});
 expect((await call('video-exports','POST',{courseId:'course'})).status).toBe(409);
 expect(key).toMatch(/^tts-cache\/[a-f0-9]{64}\.audio$/);
 expect(store.has('render/active')).toBe(false);
 store.set(key,{text:'wave-data',etag:'1'});
 Object.assign(env.STATE,{head:async (path:string)=>store.get(path)});
 const {job}=await(await call('video-exports','POST',{courseId:'course'})).json() as {job:{id:string}};
 const url='render-agent/'+job.id+'/speech?key=';
 expect((await call(url+'0'.repeat(64),'GET',undefined,true)).status).toBe(404);
 const response=await call(url+key.slice(10,-6),'GET',undefined,true);
 expect(response.status).toBe(200);
 expect(await response.text()).toBe('wave-data');
});
