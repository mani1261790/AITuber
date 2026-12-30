import { outfitOptions, readOutfitFit } from "./outfit-fit.ts";
import { originalSkin, type SkinTone } from "./anime-look.ts";
import { WholeBodyDynamics } from "./whole-body-dynamics.ts";
import { BoardRehearsal } from "./board-rehearsal.tsx";
import { boardExamples } from "@aituber/contracts";
import type {StagePropAction} from "./stage-prop-motion.ts";
import {motionTrials} from "./motion-trials.ts";
import { createSecondaryMotion } from "./secondary-motion.ts";
import { naturalSkin, lectureTeacher } from "./lecture-teacher.ts";
import { labTeacherUrl, legacyTeacherUrl, teacherNoticeUrl, teacherModelUrl, tailoredTeacherUrl, styledTeacherUrl, outfitTeacherUrl, gnmTeacherUrl } from "./teacher-model.ts";
import {useEffect,useMemo,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import type {LessonDirectionView,StagePosition} from "@aituber/contracts";
import {VrmAvatar} from "./vrm-avatar.tsx";
import type {LessonImage} from "./lesson-texture.tsx";
import {VrmaPreview} from "./vrma-preview.tsx";
import {MotionLibraryPreview} from "./motion-library-preview.tsx";
import {motionPacks,recommendedMotions,motionLabels,type HandPose} from "./motion-catalog.ts";
import {LabSelect,LabGroup,LabToggle} from "./motion-lab-controls.tsx";
import { forceGait, gnmGait, forceGait14, gnmGait14 } from "./gnm-gait.ts";
import "./motion-lab.css";

const gaitOptions = {current: "従来歩行", gnm: "GNM 実験版", forces: "GNM 力学版", whole: "全身力学版"} as const;
type GaitMode = keyof typeof gaitOptions;

const skinPresets = [
  {label:"従来", tone:originalSkin},
  {label:"自然", tone:naturalSkin},
  {label:"小麦色", tone:{depth:86,warmth:43}},
] as const;
const labCameras = {lecture:"講義",body:"全身",face:"表情",profile:"上半身"};
function MotionLab(){
  useEffect(()=>{const previous=document.title;document.title="モーションラボ | AITuber";return()=>{document.title=previous;};},[]);
  const [showDiagnostics,setShowDiagnostics]=useState(false);
  const [boardExample,setBoardExample]=useState<number|null>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const [modelUrl,setModelUrl]=useState(() => {
    const model=new URLSearchParams(location.search).get("model");
    return labTeacherUrl(model);
  });
  const [gaitMode,setGaitMode]=useState<GaitMode>(() => {
    const value = new URLSearchParams(location.search).get("gait");
    if (value === "current" || value === "gnm" || value === "forces" || value === "whole") return value;
    return modelUrl === teacherModelUrl ? "whole" : "current";
  });
  const isGnmRig = modelUrl === gnmTeacherUrl;
  const hasOutfit = isGnmRig || modelUrl === outfitTeacherUrl;
  const styled = modelUrl===styledTeacherUrl || hasOutfit;
  const fitted = modelUrl===tailoredTeacherUrl || styled;
  const supportsDynamics = modelUrl === legacyTeacherUrl || fitted;
  const gait = supportsDynamics ? gaitMode : "current";
  const experimental = gait !== "current";
  const [simulateFabric,setSimulateFabric]=useState(()=>{
    const value=new URLSearchParams(location.search).get("drape");
    return value===null ? styled : value==="on";
  });
  const drape=fitted && simulateFabric;
  const loose = styled && new URLSearchParams(location.search).get("hair")==="loose";
  const [support,setSupport]=useState(() => {
    const setting = new URLSearchParams(location.search).get("support");
    return setting === null ? isGnmRig : setting === "on";
  });
  const canSupport=hasOutfit && gait==="whole" && drape;
  const supported=canSupport && support;
  const [tone,setTone]=useState<SkinTone>(skinPresets[1].tone);
  const skinTone = hasOutfit ? tone : originalSkin;
  const [useFill,setUseFill]=useState(()=>new URLSearchParams(location.search).get("fill")!=="off");
  const fillLight = hasOutfit && useFill;
  const [useFabric,setUseFabric]=useState(()=>new URLSearchParams(location.search).get("fabric")!=="off");
  const fabric = hasOutfit && useFabric;
  const [fit,setFit]=useState(()=>readOutfitFit(new URLSearchParams(location.search).get("fit")));
  const [useSoftHem,setSoftHem]=useState(()=>new URLSearchParams(location.search).get("hem")!=="classic");
  const outfitFit: typeof fit | false = hasOutfit && fit;
  const softHem = !!outfitFit && fit!=="base" && drape && useSoftHem;
  const useLectureDrape = isGnmRig && supported && !loose && softHem && fit === lectureTeacher.outfitFit;
  const secondaryMotion = useMemo(() => useLectureDrape ? lectureTeacher.secondaryMotion : drape
    ? (avatar: Parameters<typeof createSecondaryMotion>[0]) =>
        createSecondaryMotion(avatar, !loose, supported, softHem, outfitFit === "base")
    : undefined, [useLectureDrape,drape,loose,supported,softHem,outfitFit]);
  const motionVariant = {
    skinTone, fillLight, fabric, outfitFit, softHem, secondaryMotion,
    gaitSampler: gait === "forces" || gait === "whole"
      ? (isGnmRig ? forceGait14 : forceGait)
      : experimental ? (isGnmRig ? gnmGait14 : gnmGait) : undefined,
    bodyModel: gait === "whole" ? WholeBodyDynamics : undefined,
  } as const;
  const [testPose,setTestPose] = useState<{id:string; x:number; yaw:number}>();
  const [trialId,setTrialId]=useState("walk-sequence"),[restart,setRestart]=useState(0);
  const [look,setLook]=useState<"anime"|"original">("anime");
  const [speaking,setSpeaking]=useState(false);
  const [propAction,setPropAction]=useState<StagePropAction>();
  const [projecting,setProjecting]=useState(false);
  const [camera,setCamera]=useState<keyof typeof labCameras>("lecture");
  const [mode,setMode]=useState(()=>{const requested=new URLSearchParams(window.location.search).get("mode");return requested==="trials"?"trials":import.meta.env.DEV && requested==="library"?"library":"current";}),[files,setFiles]=useState<File[]>([]),[fileIndex,setFileIndex]=useState(0),[speed,setSpeed]=useState(1),[paused,setPaused]=useState(false);
  const [packId,setPackId]=useState("quaternius"),[clipName,setClipName]=useState("Walk_Loop"),[travel,setTravel]=useState(true),[hand,setHand]=useState<HandPose>("original"),[view,setView]=useState<"body"|"hand">("body"),[tour,setTour]=useState(false);
  const pack=motionPacks.find(p=>p.id===packId)!;
  useEffect(()=>{if(!tour || paused || mode!=="library")return;const timer=setTimeout(()=>{const choices=recommendedMotions[packId]!;setClipName(choices[(choices.indexOf(clipName)+1)%choices.length]!);},8000);return()=>clearTimeout(timer);},[tour,paused,mode,packId,clipName]);
  const [direction,setDirection]=useState<LessonDirectionView>({actionId:"initial",phase:"resting",position:"right",targetId:null,camera:"lecture",source:"reference",reason:null});
  const [telemetry,setTelemetry]=useState<Record<string,string>>({});const [elapsed,setElapsed]=useState<number|null>(null);
  const samples=useRef<object[]>([]),started=useRef(0);
  const image=useMemo<LessonImage>(()=>{
    const canvas=document.createElement("canvas");canvas.width=1280;canvas.height=720;const ctx=canvas.getContext("2d")!;
    ctx.fillStyle="#fffdf5";ctx.fillRect(0,0,1280,720);ctx.fillStyle="#24382e";ctx.font="44px sans-serif";ctx.fillText("動きの検証 — 上・中・下の指差し",70,95);
    const regions=[.25,.5,.75].map((y,i)=>{ctx.fillStyle="#ffe69c";ctx.fillRect(160,y*720,600,60);return {id:`test.${i}`,x:.125,y,width:.47,height:.083,anchorX:.35};});
    const boardCanvas=document.createElement("canvas");boardCanvas.width=1280;boardCanvas.height=720;
    const board=boardCanvas.getContext("2d")!;board.fillStyle="#1d342e";board.fillRect(0,0,1280,720);
    {
      board.fillStyle="#fff";board.font="44px sans-serif";board.fillText("動きの検証 — 上・中・下の指差し",70,95);
      for(const region of regions){board.fillStyle="#ffe69c";board.fillRect(160,region.y*720,600,60);}
    }
    return {canvas,boardCanvas,regions,boardRegions:regions};
  },[]);
  useEffect(()=>{const timer=setInterval(()=>{const canvas=document.querySelector<HTMLCanvasElement>(".motion-stage canvas");if(!canvas)return;const data={...canvas.dataset} as Record<string,string>;if(showDiagnostics)setTelemetry(data);if(samples.current.length<6000)samples.current.push({time:performance.now(),...data});},100);return()=>clearInterval(timer);},[showDiagnostics]);
  const move=(position:StagePosition)=>{setPropAction(undefined);started.current=performance.now();setElapsed(null);setDirection({...direction,actionId:crypto.randomUUID(),phase:"moving",gesture:speaking?"explain":"idle",targetId:null,position});};
  const exportData=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({mode,gait,modelUrl,drape,loose,supported,skinTone,fillLight,fabric,outfitFit,softHem,camera,samples:samples.current},null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="motion-audit.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  const resetModel=(value:string)=>{setPropAction(undefined);if(value!==modelUrl)setSimulateFabric(value===styledTeacherUrl || value===outfitTeacherUrl || value===gnmTeacherUrl);setModelUrl(value);setSpeaking(false);setDirection({actionId:crypto.randomUUID(),phase:"resting",position:"right",targetId:null,camera:"lecture",source:"reference",reason:null});samples.current=[];setElapsed(null);};
  return <main className="motion-lab">
    <header className="lab-header"><div className="lab-brand"><span className="lab-brand-mark" aria-hidden="true">M</span><div><span className="lab-eyebrow">AITUBER / STUDIO</span><h1>モーションラボ</h1></div></div><span className="lab-header-note">動きを試す、見比べる。</span><button className="lab-export" onClick={exportData}><span aria-hidden="true">↓</span> 記録を保存</button></header>
    <div className="lab-workspace">
    <section className="lab-preview" aria-label="3Dプレビュー">
      <div className="lab-preview-bar"><span><i aria-hidden="true"/> {mode==="current"?gaitOptions[gait]:mode==="library"?"モーション比較":"VRMAプレビュー"}</span><span>{mode==="current"?(camera==="lecture"?"講義の画角":labCameras[camera]):paused?"一時停止中":"プレビュー"}</span></div>
      <div className="motion-stage">{boardExample!==null ? <BoardRehearsal motionVariant={{...motionVariant,modelUrl:supportsDynamics?modelUrl:teacherModelUrl}} key={boardExample} index={boardExample}/> : mode==="library" ? <MotionLibraryPreview file={pack.files?.[clipName] ?? pack.file} clipName={clipName} speed={speed} paused={paused} travel={travel} hand={hand} view={view}/> : (mode==="vrma" || mode==="trials") ? <VrmaPreview file={mode==="vrma"?(files[fileIndex] ?? null):null} modelUrl={modelUrl} trial={mode==="trials"?motionTrials.find(t=>t.id===trialId):undefined} view={view} restart={restart} speed={speed} paused={paused}/> : <VrmAvatar {...motionVariant} testPose={testPose?.id===direction.actionId ? testPose : undefined} propAction={propAction} projecting={projecting} key={modelUrl+gait+drape} modelUrl={modelUrl} inspectFace={camera==="face"} inspectFeet={camera==="body"} inspectProfile={camera==="profile"} look={look} state={speaking ? "mouth-open" : "normal"} mouthOpen={speaking} targetId={null} lessonImage={camera==="profile" && !direction.targetId && !propAction ? null : image} direction={direction} onStageComplete={id=>{if(id===direction.actionId){setElapsed((performance.now()-started.current)/1000);setDirection(current=>({...current,phase:"resting"}));}}}/>}</div>
      <div className="lab-preview-footer"><span>{mode==="current"?"先生モデルとモーションを切り替えて比較できます。":"ドラッグで回転 · スクロールでズーム"}</span>{mode==="current" && <span className="lab-timing">移動完了 <strong>{elapsed===null?"—":`${elapsed.toFixed(2)}秒`}</strong></span>}</div>
    </section>
    <aside className="lab-panel" aria-label="モーション操作">
      <LabGroup title="検証対象"><LabSelect label="比較対象" value={mode} onChange={value=>{setMode(value);samples.current=[];setPaused(false);}} options={[...(import.meta.env.DEV?[{value:"library",label:"無料モーションライブラリ"}]:[]),{value:"current",label:"講義での動き"},{value:"trials",label:"追加モーション候補"},{value:"vrma",label:"VRMAファイル"}]}/>
      {mode!=="library" && <LabSelect label="先生モデル" value={modelUrl} onChange={resetModel} options={[
        {value:gnmTeacherUrl,label:"GNM骨格・花柄ワンピース v14（講義）"},
        {value:outfitTeacherUrl,label:"仕立て直し・花柄ワンピース v13（試作）"},
        {value:styledTeacherUrl,label:"編み込み・レイヤー v12（試作）"},
        {value:tailoredTeacherUrl,label:"シルエット・衣装調整 v11（試作）"},{value:legacyTeacherUrl,label:"唇・袖の貫通対策 v10（旧モデル）"},{value:"/models/teacher-floral-v9.vrm",label:"毛流れ調整版 v9"},{value:"/models/teacher-floral-v8.vrm",label:"顔まわり・結び髪調整版 v8"},{value:"/models/teacher-floral-v7.vrm",label:"ハーフアップ・靴調整版 v7"},{value:"/models/teacher-floral-v6.vrm",label:"顔・瞳調整版 v6"},{value:"/models/teacher-floral-v5.vrm",label:"髪・リボン調整版 v5"},{value:"/models/teacher-floral-v4.vrm",label:"質感調整版 v4"},{value:"/models/tutor-refined.vrm?v=proportions-1",label:"体型改訂・元の袖"},{value:"/models/tutor.vrm?v=aituber-teacher-v1",label:"元の先生（保存版）"},
        ...(import.meta.env.DEV?[{value:"/models/candidates/teacher-floral-v3.vrm",label:"上着・髪・体型 調整版（ローカル）"},{value:"/models/candidates/teacher-floral-v2.vrm",label:"衣装リメイク版（ローカル）"},{value:"/models/candidates/cardigan-fitting.vrm",label:"カーディガン移植（試着）"},{value:"/models/candidates/clothing-donor.vrm",label:"衣装提供モデル（原本）"},{value:"/models/candidates/summer-oneesan-original.vrm",label:"夏向けおねえさん（受領原本）"},{value:"/models/candidates/AvatarSample_A.vrm",label:"VRoid公式 A"},{value:"/models/candidates/AvatarSample_B.vrm",label:"VRoid公式 B"}]:[])]}/>}
      {mode==="current" && <p className="lab-help"><a href={isGnmRig?teacherNoticeUrl:modelUrl===outfitTeacherUrl?"/models/teacher-floral-v13-NOTICE.md":modelUrl===styledTeacherUrl?"/models/teacher-floral-v12-NOTICE.md":modelUrl===tailoredTeacherUrl?"/models/teacher-floral-v11-NOTICE.md":"/models/teacher-floral-v10-NOTICE.md"} target="_blank" rel="noreferrer">モデル・衣装の出典</a></p>}
      {mode==="library" && <><LabSelect label="素材集" value={packId} options={motionPacks.map(p=>({value:p.id,label:p.label}))} onChange={id=>{setPackId(id);setClipName(recommendedMotions[id]![0]!);}}/><LabSelect label="モーション" value={clipName} options={recommendedMotions[packId]!.map(value=>({value,label:motionLabels[value]??value}))} onChange={setClipName}/></>}
      {mode==="trials" && <><LabSelect label="候補・連続動作" value={trialId} onChange={setTrialId} options={motionTrials.map(t=>({value:t.id,label:t.label}))}/><p className="lab-help">素材の比較用です。講義側の指差し補正・歩行距離制御は加えていません。<a href="/models/motions/research/NOTICE.md" target="_blank" rel="noreferrer">出典・ライセンス</a></p></>}
      {mode==="vrma" && <><input ref={fileInput} className="lab-file-input" aria-label="VRMAファイルを選ぶ" type="file" accept=".vrma" multiple onChange={event=>{setFiles(Array.from(event.target.files??[]));setFileIndex(0);}}/><button className="lab-upload" onClick={()=>fileInput.current?.click()}><span aria-hidden="true">＋</span> VRMAファイルを選ぶ<small>複数選択可 · 端末内だけで再生</small></button>{files.length>0 && <LabSelect label="再生ファイル" value={String(fileIndex)} onChange={value=>setFileIndex(Number(value))} options={files.map((file,i)=>({value:String(i),label:file.name}))}/>}</>}
      </LabGroup>
      {mode==="current" ? <>
        {supportsDynamics && <LabGroup title="モーション設定">
          <div className="lab-grid two">{(Object.keys(gaitOptions) as GaitMode[]).map(value =>
            <button key={value} aria-pressed={gait===value} onClick={()=>{
              if(gait===value && boardExample===null)return;
              setGaitMode(value);setBoardExample(null);resetModel(modelUrl);
            }}>{gaitOptions[value]}</button>)}</div>
          {gait==="whole" && <p className="lab-help">歩行に加え、旋回・横移動・立ち姿・身振り・教具操作で全身の重心と慣性を計算します。</p>}
          {gait==="forces" && <p className="lab-help">筋群の負担と床反力を推定し、足の持ち上げを抑えた歩行です。</p>}
          <p className="lab-help">切り替えると右の立ち位置に戻ります。講義では v14 と全身力学版を使います。</p>
        </LabGroup>}
        {fitted && <LabGroup title="スカートと髪">
          <div className="lab-grid two">{[false,true].map(value=>
            <button key={String(value)} aria-pressed={drape===value} onClick={()=>{
              if (value===drape) return;
              setSimulateFabric(value);setBoardExample(null);resetModel(modelUrl);
            }}>{value?"物理補正版":"従来版"}</button>)}</div>
        </LabGroup>}
        {canSupport && <LabGroup title="上半身の揺れ">
          <div className="lab-grid two">{[false,true].map(value=>
            <button key={String(value)} aria-pressed={support===value} onClick={()=>{
              if (value===support) return;
              setSupport(value);setBoardExample(null);setTestPose(undefined);resetModel(modelUrl);
            }}>{value?"衣服の支えあり":"VRM 標準"}</button>)}</div>
          <p className="lab-help">体幹の加減速と、腕を上げた側の布の張りを反映します。</p>
        </LabGroup>}
        <LabGroup title="移動"><div className="lab-grid three">{([["left","左へ歩く","←"],["center","中央へ歩く","↔"],["right","右へ歩く","→"]] as const).map(([position,label,icon])=><button key={position} onClick={()=>move(position)}><span className="lab-action-icon" aria-hidden="true">{icon}</span>{label}</button>)}</div></LabGroup>
        <LabGroup title="その場の動き"><div className="lab-grid two">
          {([["90° 旋回",1.95,Math.PI/2],["180° 反転",1.95,Math.PI],["半歩左へ",1.35,0],["元の位置へ",1.95,0]] as const).map(([label,x,angle]) =>
            <button key={label} onClick={()=>{
              const id=crypto.randomUUID();
              setBoardExample(null);setSpeaking(false);setPropAction(undefined);
              setTestPose({id,x,yaw:angle-.26});
              setDirection({...direction,actionId:id,phase:"resting",gesture:"idle",targetId:null});
            }}>{label}</button>)}
        </div></LabGroup>
        <LabGroup title="指差し"><div className="lab-grid three">{["上","中","下"].map((label,i)=><button key={label} onClick={()=>{setPropAction(undefined);setDirection({...direction,actionId:crypto.randomUUID(),phase:"pointing",gesture:speaking?"explain":"idle",targetId:`test.${i}`});}}><span className="lab-point-icon" data-level={i} aria-hidden="true"><i/><i/><i/></span>{label}を指す</button>)}</div></LabGroup>
        <LabGroup title="仕草"><div className="lab-grid two"><button onClick={()=>{setPropAction(undefined);setSpeaking(false);setDirection({...direction,actionId:crypto.randomUUID(),phase:"resting",targetId:null,gesture:"idle"});}}>待機</button><button aria-pressed={speaking && direction.gesture==="explain"} onClick={()=>{setPropAction(undefined);const next=!(speaking && direction.gesture==="explain");setSpeaking(next);setDirection(current=>({...current,actionId:crypto.randomUUID(),phase:"speaking",targetId:null,gesture:next?"explain":"idle"}));}}>説明</button></div><div className="lab-grid two">{([["invite","問いかけ"],["listen","傾聴"],["nod","頷き"],["emphasize","強調"]] as const).map(([gesture,label])=><button key={gesture} onClick={()=>{setPropAction(undefined);setSpeaking(gesture!=="listen");setDirection({...direction,actionId:crypto.randomUUID(),phase:"speaking",targetId:null,gesture});}}>{label}</button>)}</div></LabGroup>
        <LabGroup title="板書・発話の確認"><div className="lab-grid three">{boardExamples.map((example,i)=><button key={example.id} aria-pressed={boardExample===i} onClick={()=>setBoardExample(i)}>{example.title}</button>)}</div>{boardExample!==null && <button onClick={()=>setBoardExample(null)}>モーションに戻る</button>}</LabGroup>
        <LabGroup title="教具の動作（試作）"><div className="lab-grid two">{([["write","黒板に書く"],["screen","スクリーンを引く"]] as const).map(([kind,label])=><button key={kind} onClick={()=>{setSpeaking(false);setProjecting(kind==="screen");setPropAction({id:crypto.randomUUID(),kind});setDirection(current=>({...current,actionId:crypto.randomUUID(),phase:"resting",targetId:null,gesture:"idle"}));}}>{label}</button>)}</div><div className="lab-grid two"><button onClick={()=>{setPropAction(undefined);setProjecting(true);}}>自動で降ろす</button><button onClick={()=>{setSpeaking(false);setProjecting(false);setPropAction({id:crypto.randomUUID(),kind:"screen-up"});}}>スクリーンを戻す</button></div><button onClick={()=>{
          setSpeaking(false);setProjecting(false);setBoardExample(null);
          setPropAction({id:crypto.randomUUID(),kind:"write",eraseFirst:true,eraseArea:{left:490,right:805,top:160,bottom:330}});
          setDirection({...direction,actionId:crypto.randomUUID(),phase:"resting",targetId:null,gesture:"idle"});
        }}>黒板を消して書く</button><button disabled={propAction?.kind!=="write" || propAction.writingComplete} onClick={()=>setPropAction(current=>current?{...current,writingComplete:true}:current)}>書き終える</button><p className="lab-help">書く仕草は「書き終える」まで繰り返します。スクリーンが出ていれば先に戻します。仕草だけでは板書を追加しません。</p></LabGroup>
        {hasOutfit && <LabGroup title="肌の色">
          <div className="lab-segments" role="group" aria-label="肌の色">{skinPresets.map(({label,tone:choice})=>
            <button key={label} aria-pressed={tone.depth===choice.depth && tone.warmth===choice.warmth} onClick={()=>setTone(choice)}>{label}</button>)}</div>
          {([["depth","濃さ"],["warmth","黄み"]] as const).map(([key,label])=>
            <label className="lab-tone" key={key}>{label}
              <input type="range" aria-label={label} min={0} max={100} value={tone[key]}
                onChange={e=>setTone({...tone,[key]:e.currentTarget.valueAsNumber})}/>
              <span>{tone[key]}</span>
            </label>)}
        </LabGroup>}
        {hasOutfit && <LabGroup title="衣装">
          <LabSelect label="仕立て" value={fit} options={[...outfitOptions]} onChange={value=>{setFit(readOutfitFit(value));setTestPose(undefined);resetModel(modelUrl);}}/>
          {fit!=="base" && drape && <LabToggle label="柔らかい裾" checked={useSoftHem} onChange={setSoftHem}/>}
          {fit==="base" && <p className="lab-help">比較用の無地スーツで、同じ素体の輪郭を表示します。</p>}
          {fit!=="base" && <LabToggle label="布の質感" checked={useFabric} onChange={setUseFabric}/>}
        </LabGroup>}
        {hasOutfit && <LabGroup title="照明">
          <LabToggle label="先生の補助光" checked={useFill} onChange={setUseFill}/>
          <p className="lab-help">黒板の前では明るく、窓に近づくと弱くなります。</p>
        </LabGroup>}
        <LabGroup title="表示"><span className="lab-label">画角</span><div className="lab-segments" role="group" aria-label="画角">{(Object.keys(labCameras) as (keyof typeof labCameras)[]).map(value=><button key={value} aria-pressed={value===camera} onClick={()=>setCamera(value)}>{labCameras[value]}</button>)}</div><LabSelect label="描画" value={look} onChange={value=>setLook(value as typeof look)} options={[{value:"anime",label:"アニメ調"},{value:"original",label:"従来の描画"}]}/></LabGroup>
      </> : <LabGroup title="再生"><LabSelect label="再生速度" value={String(speed)} options={[.5,.75,1,1.25].map(value=>({value:String(value),label:`${value}倍`}))} onChange={value=>setSpeed(Number(value))}/><button className="lab-play" onClick={()=>setPaused(!paused)}>{paused?"▶ 再生":"Ⅱ 一時停止"}</button>{(mode==="trials" || mode==="vrma") && <><button onClick={()=>{setRestart(n=>n+1);setPaused(false);}}>もう一度</button><LabSelect label="比較画角" value={view} onChange={v=>setView(v as typeof view)} options={[{value:"body",label:"全身"},{value:"hand",label:"手元"}]}/></>}{mode==="library" && <><LabToggle label="素材の移動を再生" checked={travel} onChange={setTravel}/><LabToggle label="8秒ずつ順番に比較" checked={tour} onChange={setTour}/><LabSelect label="右手の比較" value={hand} onChange={value=>setHand(value as HandPose)} options={[{value:"original",label:"素材の動き"},{value:"point",label:"人差し指で指す"},{value:"relaxed",label:"自然に緩める"},{value:"open",label:"手を開く"}]}/><div className="lab-segments" role="group" aria-label="比較画角"><button aria-pressed={view==="body"} onClick={()=>setView("body")}>全身</button><button aria-pressed={view==="hand"} onClick={()=>setView("hand")}>手元</button></div><p className="lab-help">{pack.license??"CC0"}。移動なしの素材はその場で再生します。</p></>}</LabGroup>}
      <section className="lab-diagnostics"><button aria-expanded={showDiagnostics} aria-controls="lab-diagnostic-data" onClick={()=>setShowDiagnostics(!showDiagnostics)}>診断データ<span aria-hidden="true">{showDiagnostics?"−":"＋"}</span></button>{showDiagnostics && <pre id="lab-diagnostic-data">{JSON.stringify(telemetry,null,2)}</pre>}</section>
      <footer className="lab-resources"><span>モーション素材</span><a href="https://quaternius.com/packs/universalanimationlibrary.html" target="_blank" rel="noreferrer">Quaternius ↗</a><a href="https://www.rokoko.com/resources/rokoko-mocap-10-free-everyday-idle-animations" target="_blank" rel="noreferrer">Rokoko ↗</a></footer>
    </aside></div>
  </main>;
}
export function mountMotionLab(root:HTMLElement){createRoot(root).render(<MotionLab/>);}
