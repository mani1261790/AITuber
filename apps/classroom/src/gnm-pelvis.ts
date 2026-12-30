import type { VRM } from "@pixiv/three-vrm";
import { Euler, MathUtils, Quaternion, type Object3D } from "three";
import { teacherForwardSign } from "./teacher-attention.ts";

// The build writes this marker on the raw node. Avoid changing motion for
// existing teachers or imported avatars with different bind poses.
export function hasGnmPelvis(vrm: VRM) {
  return vrm.humanoid.getRawBoneNode?.("hips")?.userData?.gnmPelvis === 14;
}

type Angles = [pitch: number, yaw: number, roll: number];

export function pelvicStep(progress: number, envelope: number, leftLoad: number, roll: number): Angles {
  // One sagittal cycle per step. Heel strike occurs at half-integer progress.
  const phase = 2 * Math.PI * (progress - 0.5);
  const load = 2 * leftLoad - 1;
  return [
    -0.029 * Math.cos(phase - 1.02) * envelope,
    0,
    0.014 * load * envelope - 0.007 * roll,
  ];
}

export function pelvicTurn(p: number, angle: number, half: boolean): Angles {
  // Broad support pulses overlap the shorter airborne windows. Fade to
  // double support at both ends. The pelvis leads, then settles over the pivot.
  const pulse = (a: number, b: number) =>
    Math.sin(Math.PI * MathUtils.clamp((p - a) / (b - a), 0, 1)) ** 2;
  const signed = MathUtils.clamp(angle / (Math.PI / 2), -1, 1);
  const shift = half
    ? -0.77 * pulse(0, 0.38) + pulse(0.28, 0.78) - 0.65 * pulse(0.67, 1)
    : pulse(0, 0.55) - pulse(0.45, 1);
  return [
    Math.abs(signed) * (0.027 * pulse(0.02, 0.62) - 0.012 * pulse(0.54, 1)),
    signed * (0.078 * pulse(0, 0.53) - 0.058 * pulse(0.46, 1)),
    signed * 0.052 * shift,
  ];
}

export function rotatePelvis(vrm: VRM, hips: Object3D, pitch: number, yaw: number, roll: number, weight = 1) {
  const sign = teacherForwardSign(vrm);
  const offset = new Quaternion().setFromEuler(new Euler(sign * pitch, yaw, sign * roll, "YXZ"));
  hips.quaternion.multiply(offset);
  // Keep some trunk response, absorb the rest through the lumbar joint.
  const spine = vrm.humanoid.getNormalizedBoneNode("spine");
  spine?.quaternion.premultiply(new Quaternion().slerp(offset.invert(), 0.73 * weight));
}
