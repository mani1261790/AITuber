import {BROWSER_TTS} from "@aituber/providers";
import { courseSpeechRequests } from "../../server/src/course-speech.ts";
import type {PreparedCourseImport} from '../../server/src/course-authoring-service.ts';
import {purgeLegacyCatalog,legacyCourseIds} from '../../server/src/catalog-cleanup';
import {storedPdfResponse} from "./source-response";
import { storageQuotaError } from "./storage-error";
import { LlmProviderError } from '@aituber/providers';
import { ChatGptAuthError } from "../../server/src/chatgpt-connection.ts";
import { lessonPdfSource } from "../../server/src/lesson-pdf-source";
import { previewBoard } from "../../server/src/board-preview";
import { audioResponse } from './audio-response';
import { DurableObject } from 'cloudflare:workers';
import type { AppEnv } from './index';
import { runtimeContext } from './platform/context';
import {StorageBudget,StorageSafetyLimit} from './platform/storage-budget';
import { initializeFiles, existsSync, readFileSync, writeFileSync, unlinkSync, flushSourceFiles } from './platform/files';
import { createServices } from './platform/services';
import { ClassroomAccessError, ClassroomCapacityError, ClassroomRegistry } from '../../server/src/classroom-registry';
import type { ClassroomStreamMessage, CreateSessionRequest, SessionCommandRequest, UpdateLlmSettingsRequest, CreateAuthoringRequest, ResumeAuthoringRequest, SubmitQuestionRequest, SubmitLearningEvidenceRequest, SubmitAfterClassSurveyRequest } from '@aituber/contracts';

export class LectureRoom extends DurableObject<AppEnv> {
  private initialized = false;
  private services!: ReturnType<typeof createServices>;
  private classrooms = new ClassroomRegistry();
  private needsResume = false;
  private context;
  private budget:StorageBudget;
  private savedLecture = "";
  private savedRooms = "";
  private lastRequestError: { stage: string; name: string; message: string } | null = null;
  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    this.budget=new StorageBudget(ctx.storage.kv,()=>Date.now(),()=>this.services?.lecture.close());
    this.context = { storage: this.budget.wrap(ctx.storage), bucket: env.STATE, assets: env.ASSETS };
  }
  private initialize() {
    if(this.initialized)return;
    this.services?.lecture.close();
    const ctx=this.ctx,env=this.env;
    runtimeContext.run(this.context, () => {
      initializeFiles();
      this.services = createServices({
        AITUBER_TTS_TEST_MODE:env.AITUBER_TTS_TEST_MODE,
        CHATGPT_CLIENT_ID:env.CHATGPT_CLIENT_ID, CHATGPT_CLIENT_SECRET:env.CHATGPT_CLIENT_SECRET, CHATGPT_REDIRECT_URI:env.CHATGPT_REDIRECT_URI, CHATGPT_PLAN_USAGE_ENABLED:env.CHATGPT_PLAN_USAGE_ENABLED,
        AITUBER_LLM_MODEL:env.LLM_MODEL, AITUBER_LLM_BASE_URL:'https://api.openai.com/v1', AITUBER_LLM_API_KEY:env.OPENAI_API_KEY ?? '',
        AITUBER_LLM_INPUT_USD_PER_MILLION_TOKENS:env.LLM_INPUT_PRICE, AITUBER_LLM_OUTPUT_USD_PER_MILLION_TOKENS:env.LLM_OUTPUT_PRICE,
        AITUBER_AUTHORING_DAILY_BUDGET_USD:'2', AITUBER_RUNTIME_DAILY_BUDGET_USD:'2',
      }, () => this.schedule(1000));
      if(existsSync('/data/rooms.json')) this.classrooms.restoreState(JSON.parse(readFileSync('/data/rooms.json','utf8')));
      if(existsSync('/data/lecture.json')) this.savedLecture=readFileSync('/data/lecture.json','utf8');
      if(this.savedLecture) this.needsResume=this.services.lecture.restoreCheckpoint(JSON.parse(readFileSync('/data/lecture.json','utf8'))) || ctx.storage.kv.get<boolean>('resumeNeeded')===true;
      this.recoverSafetyStop();
      if(this.needsResume)ctx.storage.kv.put('resumeNeeded',true);
      this.services.lecture.subscribe((id)=>this.publish(id));
      this.services.questions.subscribe((id)=>this.publish(id));
      // Interrupted classifiers must not leave questions permanently pending.
      this.context.storage.sql.exec("UPDATE question_threads SET status='accepted' WHERE status='answering'");
      const restored=this.services.lecture.getCurrentSession();
      if(restored) { this.services.supplements.recover(restored.id); this.services.questions.recoverClassifications(restored.id); }
      if(this.services.packages.pending || this.needsResume || this.services.lecture.getCurrentSession()?.status==='FINISHED' || this.services.authoring.list().some(job=>job.status==='running')) this.schedule(1000);
      this.initialized=true;
    });
  }
  private schedule(delay:number) {
    this.ctx.waitUntil((async()=>{ const at=Date.now()+delay; const previous=await this.ctx.storage.getAlarm(); if(previous===null || previous>at) await this.ctx.storage.setAlarm(at); })());
  }
  private recoverSafetyStop(){
    if(!this.budget.needsRecovery())return;
    this.needsResume=false;this.ctx.storage.kv.delete('resumeNeeded');
    const session=this.services.lecture.getCurrentSession();
    if(session && !['PAUSED','FINISHED'].includes(session.status))this.services.lecture.command(session.id,{command:'pause'});
    this.services.packages.stopAll();
    for(const job of this.services.authoring.list())if(job.status==='running')this.services.authoring.stop(job.id);
    this.persist();this.budget.recovered();
  }
  private persist() {
    const checkpoint=this.services.lecture.exportCheckpoint();
    const serialized = checkpoint ? JSON.stringify(checkpoint) : '';
    if(serialized!==this.savedLecture){if(serialized)writeFileSync('/data/lecture.json',serialized);else unlinkSync('/data/lecture.json');this.savedLecture=serialized;}
    const rooms=JSON.stringify(this.classrooms.exportState());
    if(rooms!==this.savedRooms){writeFileSync('/data/rooms.json',rooms);this.savedRooms=rooms;}
  }
  private publish(id:string) {
    this.persist();
    const current=this.services.lecture.getSession(id);
    if(['TEACHING','RECOVERING'].includes(current.status)) this.schedule(15000);
    let room; try {room=this.classrooms.getBySession(id);} catch {return;}
    const message:ClassroomStreamMessage={type:'snapshot',snapshot:this.services.lecture.getSnapshot(id),room,questions:this.services.questions.list(id)};
    for(const socket of this.ctx.getWebSockets(id)) {try{socket.send(JSON.stringify(message));}catch{/* Closed clients reconnect using their persisted token. */}}
  }
  override async alarm() {
    try{this.budget.request();}catch(error){if(error instanceof StorageSafetyLimit)return;throw error;}
    return runtimeContext.run(this.context,async()=>{
      this.initialize();
      this.recoverSafetyStop();
      // Schedule a watchdog before external calls, so an interrupted alarm can recover.
      await this.ctx.storage.setAlarm(Date.now()+60000);
      if(this.needsResume) {this.needsResume=false;const current=this.services.lecture.getCurrentSession();if(current?.status==='PAUSED')this.services.lecture.command(current.id,{command:'resume'});this.ctx.storage.kv.delete('resumeNeeded');}
      await this.services.authoring.runPendingStep();
      await this.services.packages.runPendingStep();
      const live=this.services.lecture.getCurrentSession();
      if(live && live.status!=='FINISHED') {
        await this.services.questions.drain(live.id);
        await this.services.supplements.drain(live.id);
      }
      const lastPurge=await this.ctx.storage.get<number>('lastPurge')??0;
      if(Date.now()-lastPurge>86400000){await this.services.dataRetention.purgeNow();
        const ids=new Set(this.context.storage.sql.exec<{id:string}>('SELECT id FROM lecture_sessions').toArray().map(row=>row.id));
        this.services.lecture.forgetSessionsExcept(ids);this.classrooms.forgetSessionsExcept(ids);
        await this.ctx.storage.put('lastPurge',Date.now());}
      await flushSourceFiles(); this.persist();
      const current=this.services.lecture.getCurrentSession();
      if(current?.status==='FINISHED'){this.services.afterClass.consider(current.id);await this.services.afterClass.drain(current.id);}
      if(this.services.packages.pending || this.services.authoring.list().some(job=>job.status==='running') || current && ['TEACHING','RECOVERING'].includes(current.status)) await this.ctx.storage.setAlarm(Date.now()+15000);
      else {const alarm=await this.ctx.storage.getAlarm();if(alarm===null || alarm>Date.now()+30000)await this.ctx.storage.setAlarm(Date.now()+86400000);}
    }).finally(()=>this.budget.flush());
  }
  override async fetch(request:Request):Promise<Response> {
    return runtimeContext.run(this.context,async()=>{
      if(new URL(request.url).pathname==='/api/diagnostics/storage-budget' && request.method==='GET' && request.headers.get('x-aituber-surface')==='operator') return json(200,this.budget.snapshot());
      if(new URL(request.url).pathname==='/api/diagnostics/last-error' && request.method==='GET' && request.headers.get('x-aituber-surface')==='operator') return json(200,{failure:this.lastRequestError,providerErrorFormat:2});
      let stage='route';
      let admitted=false;
      try {
        this.budget.request();
        admitted=true;
        this.initialize();
        this.recoverSafetyStop();
        const response=await this.route(request);
        stage='source-flush'; if(request.method!=='GET' && request.method!=='HEAD') await flushSourceFiles();
        stage='checkpoint'; this.persist();return response;
      } catch(error) {
        const quota=storageQuotaError(error); if(quota)return json(503,quota);
        if(error instanceof ClassroomCapacityError)return json(409,{error:'classroom_full',message:'この教室は参加上限の5人に達しています。'});
        if(error instanceof ClassroomAccessError)return json(401,{error:'invalid_participant',message:'教室コードから入り直してください。'});
        if(error instanceof LlmProviderError)return json(502,{error:error.code,message:error.message});
        if(error instanceof RangeError)return json(404,{error:'not_found',message:error.message});
        if(error instanceof TypeError || error instanceof SyntaxError)return json(400,{error:'invalid_request',message:error.message});
        this.lastRequestError={stage,name:error instanceof Error?error.name:'Unknown',message:error instanceof Error?error.message:'unknown'};
        console.error('lecture_request_failed',stage,this.lastRequestError.message);
        return json(500,{error:'internal_error'});
      } finally {if(admitted)this.budget.flush();}
    });
  }
  private async route(request:Request):Promise<Response> {
    const url=new URL(request.url), path=url.pathname;
    const {lecture,settings,authoring,questions,pedagogy,afterClass}=this.services;
    if(path.startsWith('/api/tts/')) {
      if(request.headers.get('x-aituber-surface')!=='operator')return json(403,{error:'forbidden'});
      const {bridge,rawSpeech}=this.services;
      if(path==='/api/tts/next' && request.method==='POST'){
        const ready=url.searchParams.has('ready');
        // A tab from the old release must never supply a different voice to this cache.
        if(!ready && url.searchParams.get('voice')!=='teacher-v2')return json(426,{error:'reload_operator'});
        return bridge.poll(request.signal,ready);
      }
      const result=path.match(/^\/api\/tts\/jobs\/([a-f0-9-]{36})$/);
      if(result && ['PUT','DELETE'].includes(request.method))return bridge.complete(result[1],request);
      if(path==='/api/tts/check' && request.method==='POST'){
        const sample=await rawSpeech.synthesize({text:'こんにちは。今日は平方完成を一緒に見ていきましょう。',dictionaryVersion:'check-v1',language:'ja-JP',voiceId:BROWSER_TTS.voiceId},{signal:request.signal});
        return audioResponse(request,sample.audio,sample.mimeType);
      }
      if(path==='/api/tts/prepare' && request.method==='POST'){
        const {courseId,index}=await readJson<{courseId:string;index:number}>(request,4096);
        const items=courseSpeechRequests(lecture.getCourse(courseId));
        if(!Number.isSafeInteger(index)||!items[index])return json(400,{error:'invalid_index'});
        const artifact=await rawSpeech.synthesize(items[index],{signal:request.signal});
        return json(200,{count:items.length,durationMs:artifact.durationMs});
      }
      return json(404,{error:'not_found'});
    }
    if(path==='/api/operator/snapshot' && request.method==='GET') {
      const session=lecture.getCurrentSession();
      return json(200,{catalog:this.services.packages.getCatalog(),courses:lecture.listCourses(),session,classroom:session?this.classrooms.create(session.id):null,jobs:authoring.list(),mediaPlaybackRevision:2,storageAccountingVersion:2,authoringRevision:5,assessmentRevision:1,supplementRevision:38,authoringFailure:authoring.failure,settings:settings.get()});
    }
    if(path==='/api/material-catalog'){
      if(request.headers.get('x-aituber-surface')!=='operator')return json(403,{error:'forbidden'});
      if(request.method==='GET')return json(200,{catalog:this.services.packages.getCatalog()});
      if(request.method==='PUT')return json(200,{catalog:this.services.packages.saveCatalog(await readJson(request,256*1024))});
    }
    const retryQuestion=path.match(/^\/api\/operator\/questions\/(question\.[a-f0-9-]+)\/retry$/);
    if(retryQuestion && request.method==='POST') {
      if(request.headers.get('x-aituber-surface')!=='operator') return json(403,{error:'forbidden'});
      const session=lecture.getCurrentSession();
      if(!session)throw new RangeError('授業がありません。');
      const updated=await questions.retryClassification(session.id,retryQuestion[1]!);
      this.schedule(1000);
      return json(200,{questions:updated});
    }
    const read=<T>()=>readJson<T>(request,path==='/api/authoring/jobs'?36*1024*1024:64*1024);
    if(path==='/api/settings/llm/chatgpt/import' && request.method==='POST') {
      await this.services.chatgpt.importLocal(await read<{clientId:string;nonce:string;tokens:Record<string,unknown>;savedAt:number}>());
      return json(200,{settings:settings.get()});
    }
    if(path==='/api/settings/llm/chatgpt/start' && request.method==='POST') {
      const attempt = await this.services.chatgpt.start(url.origin);
      return Response.json({url:attempt.url},{headers:{'cache-control':'no-store','set-cookie':`__Host-aituber-oauth=${attempt.browserToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`}});
    }
    if(path==='/api/settings/llm/chatgpt/disconnect' && request.method==='POST') {
      const revoked = await this.services.chatgpt.disconnect();
      return json(200,{settings:settings.get(),revoked});
    }
    if(path==='/api/settings/llm/chatgpt/check' && request.method==='POST') {
      const models=await this.services.chatgpt.checkModel(await this.services.chatgpt.accessToken(true));
      const result = await settings.createProvider('authoring').createContext({purpose:'generation',systemInstruction:'日本語で答えてください。'}).generate({prompt:'接続確認です。messageに「接続できました」と記載してください。',schemaName:'connection_check',schema:{type:'object',properties:{message:{type:'string'}},required:['message'],additionalProperties:false}});
      return json(200,{model:result.model,models,latencyMs:result.latencyMs,settings:settings.get()});
    }
    if(path==='/auth/chatgpt/callback' && request.method==='GET') {
      let message='ChatGPTに接続しました。管理画面から教材を作成できます。';
      try {
        const token=request.headers.get('cookie')?.split(';').map(value=>value.trim()).find(value=>value.startsWith('__Host-aituber-oauth='))?.slice('__Host-aituber-oauth='.length) ?? '';
        await this.services.chatgpt.complete(url,token);
      } catch(error) { message=error instanceof ChatGptAuthError ? error.message : 'ChatGPT認証を完了できませんでした。接続をやり直してください。'; }
      const safe=message.replace(/[&<>"]/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[character]!));
      // End the cross-site redirect chain before returning to the Strict-cookie operator UI.
      return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ChatGPT接続 | AITuber</title><body><main><h1>ChatGPT接続</h1><p>${safe}</p><a href="/operator/">管理画面へ戻る</a></main></body></html>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",'set-cookie':'__Host-aituber-oauth=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'}});
    }
    if(path==='/api/settings/llm/board-preview' && request.method==='POST') {
      const body=await read<{example:number}>();
      return json(200,await previewBoard(settings.createProvider("runtime"),body.example));
    }
    if(path==='/api/settings/llm') {
      if(request.method==='GET')return json(200,{settings:settings.get()});
      if(request.method==='PUT')return json(200,{settings:settings.save(await read<UpdateLlmSettingsRequest>())});
    }
    if(path==='/api/authoring/import'&&request.method==='POST'){const body=await readJson<PreparedCourseImport>(request,36*1024*1024);if(lecture.listCourses().some(course=>course.id===body.course?.id))throw new TypeError('登録済み教材と同じIDは使えません');return json(202,{job:await authoring.beginPrepared(body)});}
    if(path==='/api/authoring/jobs'){
      if(request.method==='GET')return json(200,{jobs:authoring.list()});
      if(request.method==='POST')return json(202,{job:await authoring.begin(await read<CreateAuthoringRequest>())});
    }
    const job=path.match(/^\/api\/authoring\/jobs\/(authoring\.[a-f0-9-]+)(?:\/(resume|restart|stop))?$/);
    if(job){
      if(request.method==='GET'&&!job[2])return json(200,{job:authoring.get(job[1])});
      if(request.method==='POST'&&job[2]==='stop'){await readJson(request,64*1024,true);return json(200,{job:authoring.stop(job[1])});}
      if(request.method==='POST'&&job[2]==='restart'){await readJson(request,64*1024,true);return json(202,{job:authoring.beginRestart(job[1])});}
      if(request.method==='POST'&&job[2]==='resume'){return json(202,{job:authoring.beginResume(job[1],await readJson<ResumeAuthoringRequest>(request,64*1024,true))});}
    }
    const packageSource=path.match(/^\/api\/packages\/([^/]+)\/source$/);
    if(packageSource&&request.method==='GET'){
      const source=this.services.packages.get(decodeURIComponent(packageSource[1])).course.sources.find(source=>source.id===url.searchParams.get('sourceId')&&source.kind==='pdf');
      if(!source)throw new RangeError('PDFがありません');await flushSourceFiles();return storedPdfResponse(()=>this.env.STATE.get(`sources/${source.contentHash.slice(7)}`));
    }
    const replacement=path.match(/^\/api\/packages\/([^/]+)\/replace-reviewed-source$/);
    if(replacement&&request.method==='POST'){
      const id=decodeURIComponent(replacement[1]);
      const body=await read<{revision:string;authoringJobId:string}>();
      const candidate=authoring.get(body.authoringJobId);
      if(candidate.status!=='available'||!candidate.course||!candidate.review||!candidate.review.gates.every(g=>g.passed&&g.evaluated!==false))throw new TypeError('審査を通過した教材が必要です');
      const active=lecture.getCurrentSession();
      if(active&&active.course.id===id&&active.status!=='FINISHED')throw new TypeError('授業を終了してから資料を差し替えてください');
      return json(200,{draft:this.services.packages.replaceReviewed(id,body.revision,candidate.course)});
    }
    const packageMatch=path.match(/^\/api\/packages\/([^/]+)(?:\/(publish|stop|readings))?$/);
    if(packageMatch){
      const id=decodeURIComponent(packageMatch[1]);const packages=this.services.packages;
      if(request.method==='GET'&&!packageMatch[2])return json(200,{draft:packages.get(id)});
      if(request.method==='PUT'&&!packageMatch[2])return json(200,{draft:packages.save(id,await readJson(request,4*1024*1024))});
      if(request.method==='POST'&&packageMatch[2]==='publish'){const body=await read<{revision:string}>();return json(202,{draft:packages.begin(id,body.revision)});}
      if(request.method==='POST'&&packageMatch[2]==='readings')return json(200,{readings:await packages.previewReadings(id,await readJson(request,64*1024))});
      if(request.method==='POST'&&packageMatch[2]==='stop')return json(200,{draft:packages.stop(id)});
    }
    if(path==='/api/courses/purge-legacy' && request.method==='POST'){
      const body=await read<{confirm:string}>();
      if(body.confirm!=='delete-non-ollama-2026-10-25')throw new TypeError('削除対象の確認が必要です。');
      if(lecture.listCourses().some(course=>course.id!=='local-llm-ollama-intro'&&!legacyCourseIds.includes(course.id as typeof legacyCourseIds[number])))throw new TypeError('新しい教材が追加されています。削除対象を再確認してください。');
      const current=lecture.getCurrentSession();
      if(current&&current.course.id!=='local-llm-ollama-intro')throw new TypeError('削除対象の授業が残っています。先に終了・整理してください。');
      if(this.services.packages.pending||authoring.list().some(job=>job.status==='running'))throw new TypeError('教材の生成・編集が終了してから削除してください。');
      const result=await purgeLegacyCatalog('/data',hashes=>hashes.length?this.env.STATE.delete(hashes.map(hash=>'sources/'+hash)):Promise.resolve());
      this.services.lecture.close();this.initialized=false;this.initialize();
      return json(200,{...result,courses:this.services.lecture.listCourses()});
    }
    const renderPackage=path.match(/^\/api\/render-package\/([^/]+)$/);if(renderPackage&&request.method==='GET')return json(200,{course:lecture.getCourse(decodeURIComponent(renderPackage[1]))});
    if(path==='/api/courses' &&request.method==='GET')return json(200,{courses:lecture.listCourses()});
    if(path==='/api/sessions/current'&&request.method==='GET'){const session=lecture.getCurrentSession();return json(200,{session,classroom:session?this.classrooms.create(session.id):null});}
    if(path==='/api/sessions'&&request.method==='POST'){const session=lecture.createSession(await read<CreateSessionRequest>());return json(201,{session,classroom:this.classrooms.create(session.id)});}
    const sessionMatch=path.match(/^\/api\/sessions\/([^/]+)(?:\/(commands|speech\/([a-f0-9]{64})))?$/);
    if(sessionMatch){
      const id=decodeURIComponent(sessionMatch[1]);
      if(sessionMatch[3]&&['GET','HEAD'].includes(request.method)){
        const epoch=Number(url.searchParams.get('epoch'));if(!Number.isSafeInteger(epoch)||epoch<1)throw new TypeError('A valid speech epoch is required');
        const audio=lecture.getSpeechAudio(id,epoch,sessionMatch[3]);return audioResponse(request,audio.audio,audio.mimeType);
      }
      if(!sessionMatch[2]&&request.method==='GET'){const session=lecture.getSession(id);return json(200,{session,classroom:this.classrooms.create(id)});}
      if(sessionMatch[2]==='commands'&&request.method==='POST'){const session=lecture.command(id,await read<SessionCommandRequest>());return json(200,{session,classroom:this.classrooms.create(id)});}
    }
    if(path==='/api/classrooms/join'&&request.method==='POST'){
      const access=this.classrooms.join((await read<{code:string}>()).code);this.publish(access.sessionId);
      return json(201,{participant:access.participant,room:access.room,snapshot:lecture.getSnapshot(access.sessionId),questions:questions.list(access.sessionId)});
    }
    const sourceMatch=path.match(/^\/api\/classrooms\/([^/]+)\/source$/);
    if(sourceMatch && request.method==='POST') {
      const body=await read<{accessToken:string;sourceId:string}>();
      const access=this.classrooms.authenticate(sourceMatch[1],body.accessToken);
      const source=lessonPdfSource(lecture.getSession(access.sessionId).course,body.sourceId);
      await flushSourceFiles();
      return storedPdfResponse(()=>this.env.STATE.get(`sources/${source.contentHash.slice(7)}`));
    }
    const roomMatch=path.match(/^\/api\/classrooms\/([^/]+)\/(reconnect|stream|ready|playback|stage-complete|stage-progress|questions|answer|evidence|survey)$/);
    if(roomMatch){
      const operation=roomMatch[2];
      if(operation==='stream'&&request.headers.get('upgrade')?.toLowerCase()==='websocket'){
        const access=this.classrooms.authenticate(roomMatch[1],url.searchParams.get('token')??'');
        const pair=new WebSocketPair();this.ctx.acceptWebSocket(pair[1],[access.sessionId]);
        pair[1].serializeAttachment({sessionId:access.sessionId});this.publish(access.sessionId);
        return new Response(null,{status:101,webSocket:pair[0]});
      }
      if(request.method!=='POST')return json(405,{error:'method_not_allowed'});
      const body=await read<SubmitQuestionRequest & SubmitLearningEvidenceRequest & SubmitAfterClassSurveyRequest & {accessToken:string;epoch:number;audioUrl:string;remainingMs:number;playbackState?:string;startedAt?:string;actionId:string;writingStarted?:boolean;answer:string}>();
      const access=this.classrooms.authenticate(roomMatch[1],body.accessToken),id=access.sessionId;
      if(operation==='reconnect')return json(200,{participant:access.participant,room:access.room,snapshot:lecture.getSnapshot(id),questions:questions.list(id)});
      if(operation==='ready'){lecture.classroomReady(id,body.epoch,access.participant.id);return json(200,{snapshot:lecture.getSnapshot(id)});}
      if(operation==='playback')lecture.reportPlayback(id,body.epoch,body.audioUrl,body.remainingMs,access.participant.id,body.playbackState,body.startedAt);
      if(operation==='stage-complete')lecture.completeStageAction(id,body.epoch,body.actionId,access.participant.id);
      if(operation==='stage-progress')lecture.reportStageProgress(id,body.epoch,body.actionId,access.participant.id,body.writingStarted === true);
      if(operation==='questions'){const result=questions.submit({sessionId:id,participantId:access.participant.id,request:body});this.schedule(1000);return json(201,{...result,snapshot:lecture.getSnapshot(id)});}
      if(operation==='answer'){await pedagogy.answer({sessionId:id,participantId:access.participant.id,answer:body.answer});return json(200,{snapshot:lecture.getSnapshot(id)});}
      if(operation==='evidence'){pedagogy.submitEvidence({sessionId:id,participantId:access.participant.id,request:body});return json(201,{snapshot:lecture.getSnapshot(id)});}
      if(operation==='survey')return json(201,{survey:afterClass.submitSurvey({sessionId:id,participantId:access.participant.id,request:body})});
      return json(200,{ok:true});
    }
    return json(404,{error:'not_found'});
  }
  override webSocketClose(socket:WebSocket,code:number,reason:string) {socket.close(code===1005||code===1006?1000:code,reason);}
  override webSocketError(socket:WebSocket) {socket.close(1011,'Connection error');}
}
function json(status:number,value:unknown){return Response.json(value,{status,headers:{'cache-control':'no-store'}});}
async function readJson<T>(request:Request,limit:number,allowEmpty=false):Promise<T>{
  if(Number(request.headers.get('content-length'))>limit)throw new TypeError('request body is too large');
  const reader=request.body?.getReader();if(!reader){if(allowEmpty)return {} as T;throw new TypeError('JSON request body is required');}
  const chunks:Uint8Array[]=[];let length=0;
  for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>limit){await reader.cancel();throw new TypeError('request body is too large');}chunks.push(value);}
  if(length===0&&allowEmpty)return {} as T;
  const buffer=new Uint8Array(length);let offset=0;for(const chunk of chunks){buffer.set(chunk,offset);offset+=chunk.length;}return JSON.parse(new TextDecoder().decode(buffer)) as T;
}
