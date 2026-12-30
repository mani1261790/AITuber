import { MathUtils, Vector3, type Mesh, type PlaneGeometry } from "three";

/** Critically damped target tracking retains velocity when the focus changes. */
export class PointTarget {
  readonly position = new Vector3();
  private velocity = new Vector3();
  reset(target: Vector3) { this.position.copy(target); this.velocity.set(0,0,0); }
  update(target: Vector3, delta: number) {
    const dt=Math.max(0,Math.min(delta,1/30)),omega=8,decay=Math.exp(-omega*dt);
    const error=this.position.clone().sub(target);
    const impulse=this.velocity.clone().addScaledVector(error,omega);
    this.position.copy(target).add(error.addScaledVector(impulse,dt).multiplyScalar(decay));
    this.velocity.addScaledVector(impulse,-omega*dt).multiplyScalar(decay);
    return this.position;
  }
}

/** Map the same top-left image coordinates used for hit testing onto the
 * actual blackboard or screen. A partially lowered screen shows only the
 * top of its texture, so hidden labels must not pull the gaze onto the rail. */
export function lessonPoint(surface: Mesh<PlaneGeometry>, region: {
  x: number; width: number; y: number; height: number; anchorX: number;
}) {
  const {width,height}=surface.geometry.parameters;
  const uv=surface.geometry.attributes.uv!;
  const visible=uv.getY(0)-uv.getY(2);
  const y=region.y+region.height/2;
  if(!surface.visible || visible<=0 || y>visible+1e-6)return null;
  const x=MathUtils.clamp(region.anchorX,region.x,region.x+region.width);
  return surface.localToWorld(new Vector3((x-.5)*width,(.5-y/visible)*height,0));
}
