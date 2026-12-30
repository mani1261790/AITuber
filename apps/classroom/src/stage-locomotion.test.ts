import {expect,it} from "vitest";
import {StageLocomotion,stageStandingPose} from "./stage-locomotion.ts";
it("keeps the first half-turn step planted and merges the last step into travel without a yaw jump",()=>{
 for(const fps of [30,60,120]) for(const sign of [-1,1]){
  const motion=new StageLocomotion(0,-sign*Math.PI/2);
  let cycles=0,previousProgress=0,through=false;
  for(let i=0;i<fps*5;i++){
   const yaw=motion.yaw;
   motion.update(1/fps,sign*3,0,2,2);
   if(motion.turnProgress<previousProgress)cycles++;
   previousProgress=motion.turnProgress;
   expect(Math.abs(motion.yaw-yaw)*fps).toBeLessThan(4.9);
   if(Math.abs(yaw)<.23 && Math.abs(motion.yaw)<.23 && (sign*(motion.yaw-yaw)*fps)>1.6)through=true;
   if(cycles===0)expect(motion.x).toBe(0);
   else expect(Math.abs(motion.x)).toBeLessThan(.82);
   if(motion.phase==="walk")break;
  }
  expect(cycles).toBe(1);expect(through).toBe(true);expect(motion.speed).toBeGreaterThan(1.5);
  expect(motion.phase).toBe("walk");
  expect(Math.sin(motion.yaw)).toBeCloseTo(sign);
 }
});
it("overlaps departure with translation and finishes facing the class without a second turn",()=>{
 const motion=new StageLocomotion(2.35,0);let sawWalk=false,sawArrivalTurn=false;
 for(let i=0;i<1200;i++){
  const oldX=motion.x,oldPhase=motion.phase;
  motion.update(1/60,-.65,0,1.4,1.2);
  if(oldPhase==="turn" && motion.walkBlend===0)expect(motion.x).toBe(oldX);
  expect(Math.abs(motion.x-oldX)).toBeLessThanOrEqual(1.75/60+1e-9);
  if(motion.phase==="walk")sawWalk=true;
  if(sawWalk&&motion.phase==="turn")sawArrivalTurn=true;
 }
 expect(sawWalk).toBe(true);expect(sawArrivalTurn).toBe(false);
 expect(motion.x).toBe(-.65);expect(motion.yaw).toBeCloseTo(0);expect(motion.phase).toBe("idle");
});
it("can redirect an interrupted journey without teleporting",()=>{
 const motion=new StageLocomotion(2.35,0);
 for(let i=0;i<160;i++)motion.update(1/60,-4.2,.26,1,1);
 const before=motion.x,speed=motion.speed;
 motion.update(1/60,2.35,-.26,1,1);
 expect(motion.phase).toBe("brake");
 expect(motion.x).toBeLessThan(before);
 expect(speed-motion.speed).toBeCloseTo(1.8/60);
 for(let i=0;i<900;i++)motion.update(1/60,2.35,-.26,1,1);
 expect(motion.x).toBe(2.35);expect(motion.yaw).toBeCloseTo(-.26);expect(motion.phase).toBe("idle");
});
it("keeps momentum for an extension and brakes before an interrupted pivot at different frame rates",()=>{
 for(const fps of [30,60,120]){
  const motion=new StageLocomotion(2.35,0),dt=1/fps;
  for(let i=0;i<fps*3;i++){
   motion.update(dt,-.65,0,1,1);
   if(motion.phase==="walk" && motion.speed>=.8)break;
  }
  expect(motion.phase).toBe("walk");
  const speed=motion.speed;
  motion.update(dt,-4.2,.26,1,1);
  expect(motion.phase).toBe("walk");expect(motion.speed).toBeGreaterThanOrEqual(speed);
  const yaw=motion.yaw;
  let sawBrake=false;
  for(let i=0;i<fps;i++){
   const phase=motion.phase,before=motion.speed;
   motion.update(dt,2.35,-.26,1,1);
   if(motion.phase==="brake"){
    sawBrake=true;expect(motion.yaw).toBe(yaw);
    expect(before-motion.speed).toBeLessThanOrEqual(1.8*dt+1e-9);
   }
   if(phase==="brake"&&motion.phase==="turn"){
    expect(before).toBeLessThanOrEqual(1.8*dt+1e-9);break;
   }
  }
  expect(sawBrake).toBe(true);expect(motion.phase).toBe("turn");
 }
});
it("does not snap the last centimetre or jump after a delayed frame",()=>{
 const motion=new StageLocomotion(2.35,0);
 for(let i=0;i<1600;i++){
  const before=motion.x;
  const dt=i===400?3:1/120;
  motion.update(dt,-4.2,.26,1,1);
  expect(Math.abs(motion.x-before)).toBeLessThanOrEqual(1.75*Math.min(dt,1/30)+1e-10);
 }
 expect(motion.x).toBe(-4.2);
 expect(motion.phase).toBe("idle");
});
it("rotates through the final stride while braking toward the audience or board",()=>{
 for(const fps of [30,60,120]) for(const sign of [-1,1]) for(const yaw of [-sign*.26,Math.PI]){
  const motion=new StageLocomotion(0,0);
  let overlap=false,walking=false;
  for(let i=0;i<fps*8;i++){
   const previous=motion.yaw, speed=motion.speed;
   motion.update(1/fps,sign*3,yaw,1,1);
   if(walking){
    expect(motion.phase).not.toBe("turn");
    expect(Math.abs(motion.yaw-previous)*fps).toBeLessThan(3.5);
    if(motion.speed>.5 && motion.speed<speed && Math.abs(motion.yaw-previous)*fps>1)overlap=true;
   }
   if(motion.phase==="walk")walking=true;
   if(motion.phase==="idle")break;
  }
  expect(overlap).toBe(true);
  expect(motion.phase).toBe("idle");
  expect(motion.x).toBe(sign*3);
  expect(Math.cos(motion.yaw-yaw)).toBeCloseTo(1);
 }
});

it("finishes a loaded arrival before redirecting to a new cue",()=>{
 const motion=new StageLocomotion(0,0);
 for(let i=0;i<360 && (motion.walkPath?.arrival?.progress??0)<.42;i++)motion.update(1/60,3,0,1,1);
 expect(motion.walkPath?.arrival?.progress).toBeGreaterThanOrEqual(.42);
 for(let i=0;i<60 && motion.phase!=="idle";i++){
  motion.update(1/60,-2,Math.PI,1,1);
  expect(motion.phase).not.toBe("brake");
 }
 expect(motion.x).toBe(3);expect(motion.yaw).toBeCloseTo(0);
 for(let i=0;i<600;i++)motion.update(1/60,-2,Math.PI,1,1);
 expect(motion.x).toBe(-2);expect(Math.cos(motion.yaw)).toBeCloseTo(-1);
});

it("starts a joined central explanation already facing the audience without an entrance walk",()=>{
 const pose=stageStandingPose("center"),motion=new StageLocomotion(pose.x,pose.yaw);
 for(let i=0;i<120;i++){
  motion.update(1/60,stageStandingPose("center").x,0,1.5,1.5);
  expect(motion.phase).toBe("idle");expect(motion.x).toBe(-.65);expect(motion.yaw).toBe(0);
 }
 // A central cue with a pointing target still uses the side reserved for clear projection.
 expect(stageStandingPose("center",true)).toEqual(stageStandingPose("right"));
});


it("uses the matching authored rotation clock while the departure overlaps a first step", () => {
 for(const sign of [-1,1]) {
  const motion=new StageLocomotion(0,0);
  const observed: number[]=[];
  const timing=(progress:number,direction:number)=>{observed.push(direction);return progress*progress;};
  for(let i=0;i<30;i++) {
   motion.update(1/60,sign*3,0,1,1,timing);
   expect(motion.phase).toBe("turn");
   if(motion.turnProgress<=.13)expect(motion.x).toBe(0);
   if(motion.turnProgress>.4)expect(sign*motion.x).toBeGreaterThan(.05);
   expect(motion.yaw).toBeCloseTo(sign*Math.PI/2*motion.turnProgress**2);
  }
  expect(observed.every(direction=>direction===sign)).toBe(true);
 }
});

it("accelerates through the first step and crosses into steady travel continuously at 30, 60 and 120 fps",()=>{
 for(const fps of [30,60,120])for(const sign of [-1,1]){
  const motion=new StageLocomotion(0,0);let overlap=false,arrival=false;
  for(let i=0;i<fps*12;i++){
   const before=motion.x,oldSpeed=motion.speed,oldPhase=motion.phase;
   motion.update(1/fps,sign*3,0,1.4,1.4);
   if(motion.phase==="turn" && motion.turnProgress<=.13)expect(motion.x).toBe(before);
   if(motion.phase==="turn" && Math.abs(motion.x-before)>1e-6){
    overlap ||= Math.abs(motion.yaw)<Math.PI/3 && motion.speed>.65 && sign*motion.x>.12;
    expect(motion.walkBlend).toBeGreaterThan(0);
    expect(motion.speed).toBeGreaterThanOrEqual(oldSpeed);
    expect(Math.abs(motion.yaw)).toBeLessThanOrEqual(Math.PI/2);
   }
   if(oldPhase==="turn" && motion.phase==="walk"){
    expect(motion.speed).toBeGreaterThanOrEqual(oldSpeed);
    expect(sign*(motion.x-before)*fps).toBeGreaterThan(1.5);
   }
   if(motion.phase==="idle"){arrival=true;break;}
  }
  expect(overlap).toBe(true);expect(arrival).toBe(true);expect(motion.x).toBe(sign*3);
 }
});

it("brakes continuously if a new command interrupts the overlapping departure step",()=>{
 const motion=new StageLocomotion(0,0);
 for(let i=0;i<100;i++){
  motion.update(1/60,3,0,1.4,1.4);
  if(motion.phase==="turn" && motion.speed>.15)break;
 }
 expect(motion.phase).toBe("turn");const before=motion.speed,x=motion.x;
 motion.update(1/60,-3,0,1.4,1.4);
 expect(motion.phase).toBe("brake");expect(motion.speed).toBeCloseTo(before-1.8/60);expect(motion.x).toBeGreaterThan(x);
 for(let i=0;i<1200;i++)motion.update(1/60,-3,0,1.4,1.4);
 expect(motion.phase).toBe("idle");expect(motion.x).toBe(-3);
});

it("turns toward the board and back without changing standing position",()=>{
 const motion=new StageLocomotion(-.6,0);
 for(const target of [Math.PI,0]){
  for(let i=0;i<600;i++)motion.update(1/60,-.6,target,1.4,1.4);
  expect(motion.x).toBe(-.6);expect(motion.phase).toBe("idle");
  expect(Math.atan2(Math.sin(motion.yaw-target),Math.cos(motion.yaw-target))).toBeCloseTo(0);
 }
});

it("does not lift the feet to start writing when already in position",()=>{
 const stage=new StageLocomotion(-1.47,Math.PI);
 for(let i=0;i<60;i++){
  stage.updateSideStep(1/60,-1.47);
  expect(stage.phase).toBe("idle");
  expect(stage.sidestepping).toBe(false);
 }
 stage.updateSideStep(1/60,-.67);
 expect(stage.sidestepping).toBe(true);
});


it("extends an opening stride without restarting the turn or losing speed",()=>{
 const stage=new StageLocomotion(0,0);
 for(let i=0;i<30;i++)stage.update(1/60,2.6,0,1,1);
 const {speed,x,turnProgress}=stage;
 stage.update(1/60,6,-.26,1,1);
 expect(stage.phase).toBe("turn");
 expect(stage.turnProgress).toBeGreaterThan(turnProgress);
 expect(stage.x).toBeGreaterThan(x);
 expect(stage.speed).toBeGreaterThan(speed);
 expect(stage.walkPath?.goal).toBe(6);
});

it("turns through the midpoint with no pause on the short trip between centre and board",()=>{
 for(const fps of [30,60,120])for(const sign of [-1,1]){
  const motion=new StageLocomotion(0,0);
  let moving=0;
  for(let i=0;i<fps*4;i++){
   const {yaw,x}=motion;
   motion.update(1/fps,sign*.82,Math.PI,1.22,1.22);
   if(motion.phase==="idle")break;
   expect(motion.phase).toBe("turn");
   expect(sign*(motion.x-x)).toBeGreaterThanOrEqual(-1e-8);
   if(Math.abs(yaw)>1.2 && Math.abs(yaw)<1.9){
    expect(sign*(motion.yaw-yaw)*fps).toBeGreaterThan(1.5);
    expect(motion.speed).toBeGreaterThan(.45);
    moving++;
   }
  }
  expect(moving).toBeGreaterThan(fps*.15);
  expect(motion.x).toBeCloseTo(sign*.82);
  expect(motion.phase).toBe("idle");
 }
});
