import { MathUtils } from "three";
// Leave shoulder clearance beside the fixed screen cord, including the pull/release.
export const rightStageX = 1.95;
export const sideStepStride = .8;
export const sideStepSeconds = .85;
/** Use the same standing pose for initial display and subsequent stage commands. */
export function stageStandingPose(position: "left" | "center" | "right" | undefined, pointing = false) {
  if (position === "left") return {x:-4.2,yaw:.26};
  if (position === "center" && !pointing) return {x:-.65,yaw:0};
  return {x:rightStageX,yaw:-.26};
}
export interface TravelTurn {
  fromYaw:number;
  toYaw:number;
  progress:number;
}
export interface TurnStep extends TravelTurn {
  startX:number;
  endX?:number;
  departure:number;
}
const departureDistance = 1.55;
export const halfTurnAngle = Math.PI*.75;
export type TravelPhase = "idle" | "turn" | "walk" | "brake";
/** The first stride accelerates through the turn and the final one brakes into stance. */
export class StageLocomotion {
  phase: TravelPhase = "idle";
  x: number; yaw: number; speed = 0;
  turnSign = 1; turnProgress = 0;
  walkBlend = 0;
  sidestepping = false;
  lateralProgress = 0;
  lateralStart = 0;
  lateralGoal = 0;
  private lateralAge = 0;
  private goal: number;
  private elapsed = 0;
  turn:TurnStep|undefined;
  private startX = 0;
  private startYaw = 0;
  private endYaw = 0;
  private duration = 1;
  private turnSegments = 1;
  private reversing = false;
  private turnGoal = 0;
  private turnAngle = 0;
  private afterTurn: TravelPhase = "walk";
  private firstSwing=1;
  private destinationYaw=0;
  private walkStart=0;
  private walkGoal=0;
  private departure:TravelTurn|undefined;
  private get arrival():TravelTurn|undefined {
    // A planted turn is still appropriate for an in-place cue or a tiny
    // correction with too little runway for a braking step.
    const length=Math.abs(this.walkGoal-this.walkStart);
    if(length<.8 || this.phase==="brake")return;
    const fromYaw=this.travelYaw;
    const angle=Math.atan2(Math.sin(this.destinationYaw-fromYaw),Math.cos(this.destinationYaw-fromYaw));
    if(Math.abs(angle)<.25 || Math.abs(angle)>Math.PI*.7)return;
    const runway=Math.min(.94,length*.56);
    // With constant braking, time left is proportional to sqrt(distance).
    const progress=1-Math.sqrt(Math.min(1,Math.abs(this.walkGoal-this.x)/runway));
    return {fromYaw,toYaw:fromYaw+angle,progress};
  }
  get walkPath(){
    if(this.sidestepping || (!this.walkBlend && !this.turn?.departure) || this.walkStart===this.walkGoal)return undefined;
    return {start:this.walkStart,goal:this.walkGoal,x:this.x,firstSwing:this.firstSwing,destinationYaw:this.destinationYaw,speed:this.speed,departure:this.departure,arrival:this.arrival};
  }
  private travelSign = 1;
  private travelYaw = 0;
  constructor(x:number,yaw:number){this.x=x;this.yaw=yaw;this.goal=x;}
  /** Keep facing the class or board while adjusting the standing position. */
  updateSideStep(dt:number,goal:number){
    dt=Math.min(Math.max(dt,0),1/30);
    this.turn=undefined;
    if(this.sidestepping && this.phase==="walk")goal=this.lateralGoal;
    if(!this.sidestepping || Math.abs(goal-this.goal)>.025){
      this.sidestepping=true;this.goal=goal;this.lateralStart=this.x;
      this.lateralGoal=goal;this.lateralAge=0;this.speed=0;
    }
    const distance=this.lateralGoal-this.lateralStart;
    // A teacher who has already arrived at the writing spot should
    // start writing without an extra step in place.
    if(Math.abs(distance)<.001){
      this.phase="idle";this.sidestepping=false;this.walkBlend=0;this.speed=0;
      return this;
    }
    const steps=Math.max(1,Math.ceil(Math.abs(distance)/sideStepStride));
    const seconds=sideStepSeconds*(.68+.32*Math.sqrt(Math.abs(distance)/steps/sideStepStride));
    const duration=steps*seconds;
    this.lateralAge=Math.min(duration,this.lateralAge+dt);
    this.lateralProgress=this.lateralAge===duration?steps:this.lateralAge/seconds;
    const before=this.x;
    const cycle=this.lateralProgress,whole=Math.floor(cycle),fraction=cycle-whole;
    this.x=this.lateralStart+distance/steps*(whole+MathUtils.smootherstep(fraction,0,1));
    this.speed=Math.abs(this.x-before)/Math.max(dt,.00001);
    this.phase=this.lateralAge>=duration?"idle":"walk";
    if(this.phase==="idle"){this.speed=0;this.x=this.lateralGoal;}
    this.walkBlend=0;
    return this;
  }
  update(dt:number,goal:number,standYaw:number,leftDuration:number,rightDuration:number,rotationProgress: (progress:number,sign:number)=>number = progress=>MathUtils.smootherstep(progress,0,1)){
    // Finish a committed side step before redirecting either foot.
    if(this.sidestepping && this.phase==="walk")return this.updateSideStep(dt,this.lateralGoal);
    const offset=goal-this.x;
    const lateral=Math.abs(Math.cos(this.yaw))>.88 && Math.cos(standYaw-this.yaw)>.95;
    if(this.phase==="idle" && lateral && Math.abs(offset)>.025 && Math.abs(offset)<departureDistance){
      return this.updateSideStep(dt,goal);
    }
    this.sidestepping=false;
    // Once the last step is committed, finish the transfer before taking
    // another destination. Replanning under the loaded foot drags it.
    const committed=(this.phase==="walk" && (this.arrival?.progress??0)>0)
      || (this.phase==="turn" && Math.abs(this.turnAngle)>halfTurnAngle);
    if(!committed)this.destinationYaw=standYaw;
    this.turn=undefined;
    dt = Math.min(Math.max(dt, 0), 1 / 30);
    const beginTurn=(yaw:number,after:TravelPhase,turnGoal=this.x)=>{
      this.turnGoal=turnGoal;
      let angle=Math.atan2(Math.sin(yaw-this.yaw),Math.cos(yaw-this.yaw));
      // For an exact half turn choose the open side of the stance.
      if(turnGoal!==this.x && Math.abs(Math.abs(angle)-Math.PI)<1e-5 && Math.abs(Math.cos(this.yaw))>.1){
        angle=Math.sign((turnGoal-this.x)*Math.cos(this.yaw))*Math.PI;
      }
      // Open with the inside leg. Leaving the board reverses the lead foot.
      if(after==="walk")this.travelYaw=this.yaw+angle;
      if(after==="walk")this.firstSwing=Math.abs(angle)<.035 ? this.travelSign : Math.sign(angle);
      this.reversing=after==="walk" && Math.abs(angle)>halfTurnAngle;
      this.turnSegments=this.reversing?2:1;
      this.turnAngle=angle/this.turnSegments;
      this.startX=this.x;this.startYaw=this.yaw;this.endYaw=this.yaw+this.turnAngle;this.elapsed=0;this.turnProgress=0;
      this.turnSign=Math.sign(angle)||1;this.duration=Math.max(.35,(angle>0?leftDuration:rightDuration)*Math.abs(this.turnAngle)/(Math.PI/2));
      if(this.reversing)this.duration=MathUtils.clamp(this.duration,.98,1.06);
      if(Math.abs(this.turnAngle)>halfTurnAngle)this.duration=MathUtils.clamp(this.duration*.7,1.6,1.85);
      // A direct first stride needs room to accelerate, change support
      // and brake again. Keep the planted turns for reversals and short cues.
      this.departure = after==="walk" && Math.abs(this.walkGoal-this.walkStart)>=departureDistance
        && Math.abs(angle)>.4 && Math.abs(angle)<2.15
        ? {fromYaw:this.startYaw,toYaw:this.endYaw,progress:0} : undefined;
      if(this.departure)this.duration=MathUtils.clamp(this.duration,.94,1.06);
      this.walkBlend=0;this.afterTurn=after;this.phase=Math.abs(angle)<.035?after:"turn";this.speed=0;
      if(this.phase==="turn")this.turn={fromYaw:this.startYaw,toYaw:this.endYaw,startX:this.startX,progress:0,
        departure:after==="walk" && this.turnSegments===1 ? this.travelSign : 0};
    };
    const deceleration=1.8;
    const faceDestination=()=>{
      this.walkStart=this.x;this.walkGoal=this.goal;
      this.travelSign=Math.sign(this.goal-this.x)||this.travelSign;
      if(Math.abs(this.goal-this.x)<departureDistance && Math.cos(standYaw-this.yaw)<Math.cos(halfTurnAngle)){
        beginTurn(standYaw,"idle",this.goal);
        return;
      }
      beginTurn(Math.abs(this.goal-this.x)<.001?standYaw:this.travelSign*Math.PI/2,Math.abs(this.goal-this.x)<.001?"idle":"walk");
    };
    if(!committed && Math.abs(goal-this.goal)>.025){
      this.goal=goal;
      if(this.phase==="turn" && this.departure && (goal-this.startX)*this.travelSign>=departureDistance){
        this.walkGoal=goal;
      }else if(this.phase==="turn" && this.speed>.01){
        this.phase="brake";
      }else if(this.phase==="walk" && this.speed>.01){
        // Preserve momentum. A reversal (or a new goal inside stopping distance)
        // must finish braking before a pivot; an extension can keep walking.
        const stoppingDistance=this.speed*this.speed/(2*deceleration)+this.speed*dt;
        if((goal-this.x)*this.travelSign<=stoppingDistance)this.phase="brake";
        else this.walkGoal=goal;
      }else if(this.phase!=="brake")faceDestination();
    }
    if(this.phase==="turn"){
      this.elapsed+=dt;this.turnProgress=Math.min(1,this.elapsed/this.duration);
      // A reversal flows through the side-on position without easing
      // to zero there. Keep the two foot cycles on one rotation curve.
      const segment=2-this.turnSegments;
      const rotation=this.reversing ? 2*MathUtils.smoothstep((segment+this.turnProgress)/2,0,1)-segment
        : rotationProgress(this.turnProgress,this.turnSign);
      this.yaw=MathUtils.lerp(this.startYaw,this.endYaw,rotation);
      if(this.turnGoal!==this.startX){
        const last=this.x;
        this.x=MathUtils.lerp(this.startX,this.turnGoal,MathUtils.smoothstep(this.turnProgress,.12,.86));
        this.speed=dt>0?Math.abs(this.x-last)/dt:0;
      }
      if(this.departure){
        // First unload the leading foot. Then accelerate during the turn,
        // integrating the ramp so the same foot lands at every frame rate.
        this.departure={...this.departure,progress:this.turnProgress};
        this.walkBlend=MathUtils.smoothstep(this.turnProgress,.13,.82);
        const ramp=Math.max(0,(this.turnProgress-.13)/.87);
        this.speed=1.62*ramp;
        // Carry the fraction of the last frame past the end of the ramp.
        const cruise=Math.max(0,this.elapsed-this.duration);
        this.x=this.startX+this.travelSign*this.speed*(.5*ramp*.87*this.duration+cruise);
      }else{
        const departing=this.afterTurn==="walk" && this.turnSegments===1 && Math.abs(this.goal-this.x)>.45;
        this.walkBlend=departing?MathUtils.smootherstep(this.turnProgress,.45,1):0;
        if(departing){
          this.speed=MathUtils.damp(this.speed,.65*this.walkBlend,8,dt);
          this.x+=this.travelSign*Math.min(Math.abs(this.goal-this.x),this.speed*dt);
        }
      }
      // Save the segment before advancing a half turn to its next footfall.
      if(this.turnProgress<1 || this.turnSegments>1) {
        this.turn={fromYaw:this.startYaw,toYaw:this.endYaw,startX:this.startX,endX:this.turnGoal,progress:this.turnProgress,
          departure:this.afterTurn==="walk" && this.turnSegments===1 ? this.travelSign : 0};
      }
      if(this.turnProgress>=1){
        if(this.turnSegments>1){
          this.turnSegments--;this.elapsed=Math.max(0,this.elapsed-this.duration);this.startYaw=this.endYaw;this.endYaw+=this.turnAngle;
          if(Math.abs(this.walkGoal-this.walkStart)>=departureDistance)
            this.departure={fromYaw:this.startYaw,toYaw:this.endYaw,progress:0};
          // Keep the final sample this frame; next frame starts the new cycle
          // through the same persistent whole-body pose transition.
        }else{this.phase=this.afterTurn;if(this.phase!=="walk")this.speed=0;this.walkBlend=this.phase==="walk"?1:0;}
      }
    }else if(this.phase==="brake"){
      this.walkBlend=1;
      const before=this.speed;
      this.speed=Math.max(0,before-deceleration*dt);
      this.x+=this.travelSign*(before+this.speed)*.5*dt;
      if(this.speed===0)faceDestination();
    }else if(this.phase==="walk"){
      this.walkBlend=1;
      const distance=this.goal-this.x;
      const remaining=Math.abs(distance);
      // Reserve this frame's travel as well as the following stopping distance:
      // v * dt + v² / (2a) <= remaining. Rational form avoids cancellation near zero.
      const divisor=Math.sqrt((deceleration*dt)**2+2*deceleration*remaining)+deceleration*dt;
      const wanted=Math.min(1.75,divisor>0?2*deceleration*remaining/divisor:0);
      // Smooth acceleration, but never lag behind the braking envelope.
      // Otherwise the root reaches its goal while the walk still has speed.
      this.speed=Math.min(wanted,MathUtils.damp(this.speed,wanted,6,dt));
      const step=Math.min(Math.abs(distance),this.speed*dt);this.x+=Math.sign(distance)*step;
      if(remaining-step<1e-6)this.x=this.goal;
      const arrival=this.arrival;
      if(arrival){
        this.turnProgress=arrival.progress;
        this.yaw=MathUtils.lerp(arrival.fromYaw,arrival.toYaw,MathUtils.smoothstep(arrival.progress,0,.96));
        if(remaining===0){this.phase="idle";this.walkBlend=0;this.speed=0;}
      }else if(remaining===0)beginTurn(standYaw,"idle");
    }else{this.speed=0;
      const angle=Math.atan2(Math.sin(standYaw-this.yaw),Math.cos(standYaw-this.yaw));
      if(Math.abs(angle)>.035)beginTurn(standYaw,"idle");
    }
    return this;
  }
}
