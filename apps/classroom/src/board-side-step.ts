import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { sideStepStride } from "./stage-locomotion.ts";
import { solveLeg } from "./foot-contact.ts";
import { teacherForwardSign } from "./teacher-attention.ts";
export interface SideStep {
  progress: number;
  start: number;
  goal: number;
}
const { smoothstep, clamp } = THREE.MathUtils;
const position = (bone: THREE.Object3D) => bone.getWorldPosition(new THREE.Vector3());

/** Unload, open, transfer across the wider base, then close. */
export function sideStepOffset(step: SideStep, leading: boolean) {
  const count = Math.max(1, Math.ceil(Math.abs(step.goal - step.start) / sideStepStride));
  const cycle = clamp(step.progress, 0, count);
  const whole = Math.floor(cycle),
    phase = cycle - whole;
  const stride = (step.goal - step.start) / count;
  // The leading shoe clears the floor early and settles gradually. After
  // double support the other shoe skims the floor for a longer interval.
  const swing = leading ? clamp((phase - 0.08) / 0.36, 0, 1) : clamp((phase - 0.53) / 0.41, 0, 1);
  const share =
    0.5 * (1 - smoothstep(phase, 0, 0.08)) + smoothstep(phase, 0.44, 0.53) - 0.5 * smoothstep(phase, 0.94, 1);
  const clearance = Math.min(0.028, Math.abs(stride) * 0.05);
  const lift = leading
    ? smoothstep(swing, 0, 0.38) * (1 - THREE.MathUtils.smootherstep(swing, 0.38, 1))
    : 0.14 * smoothstep(swing, 0, 0.3) * (1 - smoothstep(swing, 0.6, 1));
  return {
    x: stride * (whole + smoothstep(swing, 0, 1)),
    lift: clearance * lift,
    planted: swing === 0 || swing === 1,
    weight: leading ? share : 1 - share,
  };
}

export class BoardSideStep {
  private key = "";
  private feet: {
    upper: THREE.Object3D;
    lower: THREE.Object3D;
    foot: THREE.Object3D;
    origin: THREE.Vector3;
    orientation: THREE.Quaternion;
    leading: boolean;
    length: number;
  }[] = [];
  support: { reason: string; planted: boolean; weight: number }[] = [];
  constructor(private vrm: VRM) {}
  apply(step: SideStep | undefined) {
    this.support = [];
    if (!step) {
      this.key = "";
      return;
    }
    const root = this.vrm.scene,
      base = position(root);
    const key = `${step.start}:${step.goal}`;
    if (key !== this.key) {
      this.key = key;
      root.updateMatrixWorld(true);
      this.feet = (["left", "right"] as const).flatMap((side) => {
        const upper = this.vrm.humanoid.getNormalizedBoneNode(`${side}UpperLeg`),
          lower = this.vrm.humanoid.getNormalizedBoneNode(`${side}LowerLeg`),
          foot = this.vrm.humanoid.getNormalizedBoneNode(`${side}Foot`);
        if (!upper || !lower || !foot) return [];
        const origin = position(foot);
        // The stage root has already moved one frame. Undo that translation
        // before anchoring the support foot. Grounding controls the height.
        origin.x += step.start - base.x;
        origin.y -= base.y;
        const length =
          position(upper).distanceTo(position(lower)) + position(lower).distanceTo(position(foot));
        return [
          {
            upper,
            lower,
            foot,
            origin,
            length,
            orientation: foot.getWorldQuaternion(new THREE.Quaternion()),
            leading: false,
          },
        ];
      });
      const sorted = [...this.feet].sort(
        (a, b) => (b.origin.x - a.origin.x) * Math.sign(step.goal - step.start),
      );
      if (sorted[0]) sorted[0].leading = true;
    }
    const targets = this.feet.map((leg) => {
      const offset = sideStepOffset(step, leg.leading);
      this.support.push({ reason: "sideStep", planted: offset.planted, weight: offset.weight });
      return { ...leg, goal: leg.origin.clone().add(new THREE.Vector3(offset.x, offset.lift + base.y, 0)) };
    });
    const hips = this.vrm.humanoid.getNormalizedBoneNode("hips");
    if (hips && targets.length === 2) {
      const phase = step.progress % 1;
      const stride =
        (step.goal - step.start) / Math.max(1, Math.ceil(Math.abs(step.goal - step.start) / sideStepStride));
      const scale = Math.abs(root.getWorldScale(new THREE.Vector3()).x);
      const sign = teacherForwardSign(this.vrm);
      // Lean into the support hip before either shoe lifts. During double
      // support the pelvis crosses between the feet, without a second stop.
      const load =
        smoothstep(phase, 0, 0.14) - 2 * smoothstep(phase, 0.23, 0.77) + smoothstep(phase, 0.77, 1);
      const shift = new THREE.Vector3(
        -Math.sign(stride) * Math.min(0.04, 0.08 * Math.abs(stride)) * load,
        0,
        0,
      );
      hips.position.addScaledVector(
        shift.applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()).invert()),
        sign / scale,
      );
      // Anticipate knee flexion as the stance widens instead of dipping
      // abruptly at the limit of the trailing leg's reach.
      let drop = ((0.17 * stride ** 2) / targets[0]!.length) * Math.sin(Math.PI * phase) ** 2;
      for (const { upper, goal, length } of targets) {
        const d = position(upper).sub(goal);
        const vertical = Math.sqrt(Math.max(0, (0.998 * length) ** 2 - d.x * d.x - d.z * d.z));
        drop = Math.max(drop, d.y - vertical);
      }
      hips.position.y -= drop / scale;
    }
    for (const { upper, lower, foot, goal, orientation } of targets) {
      solveLeg(root, upper, lower, foot, goal, 0.75);
      foot.quaternion.copy(
        foot.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(orientation),
      );
    }
  }
}
