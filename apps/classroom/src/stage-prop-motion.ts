import {eraserHeldTransform,eraserHandOrientation} from "./eraser-grip.ts";
import { createBlackboardEraser, disposeBlackboardEraser } from "./blackboard-eraser.ts";
import { eraserWorldPoint, eraserStandingX, eraseDurationFor, type EraseArea } from "./board-erase.ts";
import { rightStageX, stageStandingPose } from "./stage-locomotion.ts";
import * as THREE from "three";
export type StagePropAction = { id:string; kind:"write"|"screen"|"screen-up"; eraseFirst?:boolean; eraseArea?:EraseArea|undefined; writingDuration?:number; writingComplete?:boolean; writingPaused?:boolean };
export interface StagePropPose {
 kind:"write"|"screen"|"erase"; weight:number; target:THREE.Vector3; side:"left"|"right";
 grip:number; wristRoll:number; writingRelease?:number;
}
// The sheet ends at x=.908; keep the cord and the whole hand outside it,
// with extra depth clearance for fingers when the grip opens on release.
export const screenCordX=1.12;
export const boardWritingX=-1.47;
export const screenGripZ=.48;
const ease=(n:number)=>THREE.MathUtils.clamp(THREE.MathUtils.smootherstep(n,0,1),0,1);

// Short horizontal strokes, vertical strokes and a hook. Each stroke lifts off
// the board before repositioning; these paths animate a hand, never draw ink.
const strokes=[[[0,0],[1,0]],[[.5,.25],[.5,-.8]],[[.1,-.4],[.9,-.4],[.65,-.85]]] as const;
const writingKeys:{time:number;point:THREE.Vector3}[]=[];
let clock=0;
for(let row=0;row<2;row++)for(let letter=0;letter<4;letter++){
 for(const stroke of strokes){
  const point=(p:readonly number[],lift=0)=>new THREE.Vector3(-1.35+(boardWritingX+.6)+letter*.11+p[0]!*.075,2.32-row*.19+p[1]!*.095,.045+lift);
  const first=point(stroke[0],.035);
  if(writingKeys.length){clock+=(row>0 && letter===0 && stroke===strokes[0]) ? .6 : .085;writingKeys.push({time:clock,point:first});}
  else writingKeys.push({time:clock,point:first});
  clock+=.07;writingKeys.push({time:clock,point:point(stroke[0])});
  for(const p of stroke.slice(1)){clock+=.115;writingKeys.push({time:clock,point:point(p)});}
  clock+=.065;writingKeys.push({time:clock,point:point(stroke[stroke.length-1]!, .035)});
 }
}
export const handwritingDuration=clock;
export function handwritingPoint(time:number){
 const t=THREE.MathUtils.clamp(time,0,handwritingDuration);
 const index=writingKeys.findIndex(key=>key.time>=t);
 if(index<=0)return writingKeys[0]!.point.clone();
 const a=writingKeys[index-1]!,b=writingKeys[index]!;
 return a.point.clone().lerp(b.point,ease((t-a.time)/(b.time-a.time)));
}
/** A continuous reset stroke, with the hand lifted off the board. */
export function loopingHandwritingPoint(time:number) {
 const t=Math.max(0,time)%(handwritingDuration+.7);
 if(t<=handwritingDuration)return handwritingPoint(t);
 const p=handwritingPoint(handwritingDuration).lerp(handwritingPoint(0),ease((t-handwritingDuration)/.7));
 p.z+=.08*Math.sin(Math.PI*(t-handwritingDuration)/.7);return p;
}
export class StagePropMotion {
 private id=""; private age=0; private arrived=false;
 private stage:StagePropAction["kind"]|"erase"="write"; private returningFirst=false;
 private stopAge:number|null=null; private alreadyRaised=false; private eraseWeight=0; private eraseHold=0; private eraseTarget:THREE.Vector3|null=null;
 destination(action:StagePropAction,screenVisible=false){
  if(action.id!==this.id){
   this.id=action.id;this.age=0;this.arrived=false;this.stopAge=null;this.eraseWeight=0;this.eraseHold=0;this.eraseTarget=null;
   this.alreadyRaised=action.kind==="screen-up" && !screenVisible;
   this.returningFirst=action.kind==="write" && screenVisible;
   this.stage=this.returningFirst?"screen-up":action.kind==="write" && action.eraseFirst?"erase":action.kind;
  }
  if(this.stage==="erase")return {x:eraserStandingX(this.age,action.eraseArea),yaw:Math.PI};
  return {x:this.stage==="write"?boardWritingX:rightStageX,yaw:this.stage==="write"?Math.PI:-.65};
 }
 update(action:StagePropAction|undefined,ready:boolean,delta:number,screenVisible=false){
  if(!action){this.id="";this.age=0;this.arrived=false;return null;}
  this.destination(action,screenVisible);
  if(this.alreadyRaised)return null;
  if(this.stage==="erase"){
   this.eraseWeight=THREE.MathUtils.damp(this.eraseWeight,ready?1:0,8,delta);
   this.eraseHold=Math.max(this.eraseHold,this.eraseWeight);
   const elapsed=this.age;
   if(ready && this.eraseWeight>.98)this.age+=THREE.MathUtils.clamp(delta,0,1/30);
   const point=eraserWorldPoint(elapsed,action.eraseArea);
   // Release the old contact before acquiring the next panel, never teleport a held hand.
   if(!this.eraseTarget || ready || this.eraseWeight<.05)this.eraseTarget=new THREE.Vector3(point.x,point.y,point.z);
   const target=this.eraseTarget.clone();
   const frame={phase:ready?"erase":"approach",kind:"erase" as const,progress:0,weight:this.eraseWeight,handle:target,done:false,writingElapsed:0,eraseElapsed:elapsed,x:eraserStandingX(elapsed,action.eraseArea),yaw:Math.PI,
    pose:{kind:"erase",weight:this.eraseWeight,target,side:"left",grip:this.eraseHold,wristRoll:0} satisfies StagePropPose};
   if(this.age>=eraseDurationFor(action.eraseArea)){this.stage="write";this.age=0;this.arrived=false;}
   return frame;
  }
  if(ready)this.arrived=true;
  if(this.arrived){
   this.age+=THREE.MathUtils.clamp(delta,0,1/30);
   if(this.stage==="write" && action.writingPaused)this.age=Math.min(this.age,1.22);
  }
  const writing=this.stage==="write",raising=this.stage==="screen-up";
  const writingElapsed=Math.max(0,this.age-1.2);
  if(writing && this.stopAge===null && (action.writingComplete || writingElapsed>=(action.writingDuration??Infinity)))this.stopAge=this.age;
  const duration=writing?(this.stopAge===null?Infinity:this.stopAge+1.1):raising?5.6:7.2;
  const weight=this.arrived?ease(this.age/1.2)*(1-ease((this.age-(duration-1.1))/1.1)):0;
  const pull=ease((this.age-1.8)/(raising?.7:2.4));
  const progress=writing?Math.min(1,writingElapsed/(action.writingDuration??Infinity)):raising?1-ease((this.age-2.8)/1.9):pull;
  const release=ease((this.age-(raising?2.55:4.35))/.4);
  const returnCord=ease((this.age-(raising?2.9:4.8))/(raising?1:1.3));
  const depth=raising?.3:.95;
  const handle=new THREE.Vector3(screenCordX,2.55-pull*depth*(1-returnCord),screenGripZ);
  // Once writing stops, lift off the last stroke before lowering the arm.
  // Keep the reveal clock separate from this physical release.
  const releaseAge=this.stopAge===null?0:this.age-this.stopAge;
  const penTime=Math.max(0,writingElapsed-releaseAge);
  const target=writing?loopingHandwritingPoint(penTime):new THREE.Vector3(screenCordX,2.55-pull*depth,screenGripZ);
  if(writing)target.z+=.15*ease(releaseAge/.46);
  if(!writing)target.lerp(new THREE.Vector3(rightStageX-.22,1.26,.85),ease((this.age-(raising?2.95:4.75))/1.25));
  const grip=writing?weight:ease((this.age-1.3)/.4)*(1-release);
  const wristRoll=writing && this.age>1.2 ? .055*Math.sin(penTime*14)*(1-ease(releaseAge/.4)) : 0;
  const done=this.age>=duration;
  const frame={phase:!this.arrived?"approach":writing?(this.stopAge===null?"write":"settle"):this.age<1.3?"reach":this.age<1.8?"grasp":this.age<(raising?2.5:4.2)?"pull":this.age<(raising?2.95:4.75)?"release":this.age<(raising?4.5:6.1)?"lower":"settle",
    kind:writing?"write" as const:"screen" as const,progress,weight,handle,done:done&&!this.returningFirst,writingElapsed:writing?writingElapsed:0,eraseElapsed:writing && action.eraseFirst?eraseDurationFor(action.eraseArea):0,
    // Start clearing the writing as soon as the hand is down. The server
    // acknowledges the ink first and then waits for this same destination.
    ...(done && !this.returningFirst ? stageStandingPose("right")
      : {x:writing?boardWritingX:rightStageX,yaw:writing?Math.PI:-.65}),
    pose:{kind:writing?"write":"screen",weight,target,side:writing?"left":"right",grip,wristRoll,writingRelease:ease(releaseAge/1.1)} satisfies StagePropPose};
  if(done && this.returningFirst){this.returningFirst=false;this.stage=action.eraseFirst?"erase":"write";this.age=0;this.arrived=false;}
  return frame;
 }
}

/** The cord has its own pulley trajectory. It never chases the hand. */
export class StagePropVisuals {
 private cord:THREE.Line;
 private handle:THREE.Mesh;
 private eraser:THREE.Group;
 private bracket:THREE.Mesh;
 constructor(private scene:THREE.Scene){
  this.eraser=createBlackboardEraser();
  this.eraser.rotation.z=Math.PI/2;
  this.cord=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3()]),new THREE.LineBasicMaterial({color:0xece8dd}));scene.add(this.cord);
  this.handle=new THREE.Mesh(new THREE.TorusGeometry(.055,.012,8,24),new THREE.MeshStandardMaterial({color:0xddd9ce}));scene.add(this.handle);scene.add(this.eraser);
  this.bracket=new THREE.Mesh(new THREE.BoxGeometry(.07,.06,screenGripZ+.06),new THREE.MeshStandardMaterial({color:0x858785,metalness:.6,roughness:.45}));
  this.bracket.position.set(screenCordX,3.47,screenGripZ/2);scene.add(this.bracket);
 }
 update(_action:StagePropAction|undefined,frame:ReturnType<StagePropMotion["update"]>,gripPosition?:THREE.Vector3,handOrientation?:THREE.Quaternion){
  this.eraser.visible=frame?.kind==="erase";
  if(frame?.kind==="erase"){
   if(gripPosition){
    const held=eraserHeldTransform(gripPosition,handOrientation??eraserHandOrientation);
    this.eraser.position.copy(held.position);this.eraser.quaternion.copy(held.quaternion);
   }else this.eraser.position.copy(frame.pose.target);

  }
  // The weighted handle always hangs below its fixed pulley, including at rest.
  // Only the retracting mechanism changes length; arm/finger positions are ignored.
  const bottom=frame?.kind==="screen"?frame.handle:new THREE.Vector3(screenCordX,2.55,screenGripZ);
  const positions=this.cord.geometry.getAttribute("position") as THREE.BufferAttribute;
  positions.setXYZ(0,screenCordX,3.44,screenGripZ);positions.setXYZ(1,bottom.x,bottom.y,bottom.z);positions.needsUpdate=true;
  this.cord.geometry.computeBoundingSphere();this.handle.position.copy(bottom);
 }
 dispose(){disposeBlackboardEraser(this.eraser);for(const object of [this.cord,this.handle,this.bracket]){this.scene.remove(object);object.geometry.dispose();for(const material of Array.isArray(object.material)?object.material:[object.material])material.dispose();}}
}
