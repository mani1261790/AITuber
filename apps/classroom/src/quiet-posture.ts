import type { VRM } from "@pixiv/three-vrm";
import { MathUtils, Quaternion, Vector3 } from "three";
import { teacherForwardSign } from "./teacher-attention.ts";

const { smoothstep } = MathUtils;
const rollAxis = new Vector3(0, 0, 1);
const yawAxis = new Vector3(0, 1, 0);

// Times in seconds, load as a fraction of half the ankle spacing.
// A small correction on the same leg need not end in a full transfer.
const rests = [
  [0, 0], [2.1, 0.47], [4.6, 0.35], [6.9, -0.52], [9.4, -0.43],
  [11.3, -0.09], [12.9, -0.18], [15.2, 0.54], [18.6, 0.39],
  [21, -0.28], [22.7, -0.49], [26, -0.4], [28.1, 0.22],
  [31.6, 0.14], [34.3, -0.32], [37, 0],
] as const;

function supportAt(time: number) {
  const t = time % rests[rests.length - 1]![0];
  const i = rests.findIndex(([end]) => end > t);
  const [start, from] = rests[i - 1]!;
  const [end, to] = rests[i]!;
  return MathUtils.lerp(from, to, smoothstep(t, start, end));
}

/** The breathing clock survives changes of cue. Settling and listening have
 * their own onset, independent of the phase of the short standing clip. */
export class QuietPosture {
  private time = 0;
  private restAge = 0;
  private standingTime = 0;
  private load = 0;
  private following = 0;
  private listeningAge = 0;

  update(dt: number, resting: boolean, listening: boolean) {
    this.time += dt;
    this.restAge = resting ? this.restAge + dt : 0;
    this.listeningAge = listening ? this.listeningAge + dt : 0;
    if (!resting && !listening) {
      this.load = this.following = 0;
      return;
    }
    // Resume the sequence between cues instead of always settling left.
    this.standingTime += dt;
    const amount = listening ? 0.45 * smoothstep(this.listeningAge, 2, 4) : smoothstep(this.restAge, 0, 1.25);
    const drift = 0.038 * Math.sin(1.83 * this.time) + 0.022 * Math.sin(0.91 * this.time);
    this.load = (supportAt(this.standingTime) + drift) * amount;
    this.following = MathUtils.damp(this.following, this.load, 5, dt);
  }

  // The free hand softens a little as weight settles on the other leg.
  handGather(side: "left" | "right") {
    const unloading = (side === "left" ? -1 : 1) * this.following;
    return 1 - 0.17 * smoothstep(unloading, 0, 0.55);
  }

  apply(vrm: VRM) {
    const t = this.listeningAge;
    const forward = teacherForwardSign(vrm);
    const bone = vrm.humanoid.getNormalizedBoneNode.bind(vrm.humanoid);
    const spine = bone("spine"), chest = bone("chest"), head = bone("head");
    // A short intake and a longer release. Keep the shoulders independent
    // of the leg clip and let the head compensate for the opening chest.
    const phase = this.time * 1.41 + 0.28 * Math.sin(this.time * 0.63);
    const breath = (Math.sin(phase) - 0.14 * Math.sin(2 * phase)) *
      smoothstep(Math.max(t, this.restAge), 0, 0.7);
    if (chest) {
      chest.rotateX(-forward * 0.012 * breath);
      head?.rotateX(forward * 0.008 * breath);
    }
    for (const side of ["left", "right"] as const) {
      const shoulder = bone(`${side}Shoulder`);
      const arm = bone(`${side}UpperArm`);
      if (!shoulder) continue;
      const rise = (side === "left" ? 1 : -1) * forward * 0.016 * breath;
      shoulder.rotateZ(rise);
      // Let the arm hang under the rising clavicle, not swing out with it.
      if (arm?.parent === shoulder) {
        arm.quaternion.premultiply(new Quaternion().setFromAxisAngle(rollAxis, -rise));
      }
    }

    // Let the pelvis lead the shoulders. The head counters part of the
    // tilt so attention stays level while weight passes between the shoes.
    const lateral = this.load;
    const follow = this.following;
    const lag = lateral - follow;
    spine?.rotateZ(forward * 0.044 * follow);
    chest?.rotateY(0.085 * follow);
    if (chest) head?.rotateY(-0.053 * follow);
    if (spine) head?.rotateZ(-forward * 0.032 * follow);
    if (this.restAge > 0) {
      const ease = smoothstep(this.restAge, 0, 0.85);
      for (const side of ["left", "right"] as const) {
        const sign = side === "left" ? 1 : -1;
        const arm = bone(`${side}UpperArm`);
        const elbow = bone(`${side}LowerArm`);
        const hand = bone(`${side}Hand`);
        if (arm && elbow) {
          // Ease a flared elbow in, retaining space for the sleeve. Measure
          // the outgoing arm axis so a narrow stance isn't squeezed further.
          const axis = elbow.position.clone().normalize().applyQuaternion(arm.quaternion);
          if (axis.y >= -0.7) continue;
          const flare = MathUtils.clamp(sign * forward * axis.x - 0.29, 0, 0.06);
          const roll = -forward * (sign * flare * ease + 0.17 * lag + 0.025 * follow);
          arm.quaternion.premultiply(new Quaternion().setFromAxisAngle(rollAxis, roll));
          // The unloaded arm relaxes a fraction later than the chest.
          const soften = 1 - this.handGather(side);
          elbow.rotateY(-0.062 * follow - sign * (0.014 * breath + 0.35 * soften));
        }
        hand?.quaternion.slerp(new Quaternion().setFromAxisAngle(
          yawAxis, sign * 0.09 - 0.08 * follow,
        ), 0.76 * ease);
      }
    }

    // Stay oriented toward the student. A small inclination precedes a
    // single acknowledgement; leave the rest of the answer undisturbed.
    const lean = smoothstep(t, 0, 0.68) * (1 - smoothstep(t, 1.55, 3.4));
    const dip = smoothstep(t, 0.39, 0.8) * (1 - smoothstep(t, 0.86, 1.46));
    const tilt = smoothstep(t, 0.12, 0.91) * (1 - smoothstep(t, 1.18, 2.65));
    chest?.rotateX(forward * 0.036 * lean);
    nod(vrm, 0.104 * dip);
    head?.rotateZ(forward * 0.043 * tilt);
    const rock = 0.009 * Math.sin(1.09 * this.time) + 0.005 * Math.sin(0.46 * this.time);
    const forwardShift = 0.021 * lean + rock * smoothstep(this.restAge, 0, 1.5);
    // Give the knees a little slack through the transfer.
    const flexion = 0.009 * Math.abs(follow) + 0.036 * Math.abs(lag);
    return { lateral, forwardShift, flexion };
  }
}

/** Spread the turn along the cervical chain even on partial skeletons. */
export function nod(vrm: VRM, angle: number) {
  const head = vrm.humanoid.getNormalizedBoneNode("head");
  if (!head || !angle) return;
  const neck = vrm.humanoid.getNormalizedBoneNode("neck");
  const pitch = teacherForwardSign(vrm) * angle;
  neck?.rotateX(0.32 * pitch);
  head.rotateX(neck ? 0.68 * pitch : pitch);
}
