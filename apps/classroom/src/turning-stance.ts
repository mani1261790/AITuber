import { hasGnmPelvis, pelvicTurn, rotatePelvis } from "./gnm-pelvis.ts";
import { MathUtils, Quaternion, Vector3, type Object3D } from "three";
import type { VRM } from "@pixiv/three-vrm";
import { halfTurnAngle, type TurnStep } from "./stage-locomotion.ts";
import { solveLeg } from "./foot-contact.ts";
import { teacherForwardSign } from "./teacher-attention.ts";

const up = new Vector3(0, 1, 0);
const yaw = (angle: number) => new Quaternion().setFromAxisAngle(up, angle);
const position = (bone: Object3D) => bone.getWorldPosition(new Vector3());
const orientation = (bone: Object3D) => bone.getWorldQuaternion(new Quaternion());

// The eyes get a head start before the pelvis rotates. Each foot gets its
// own airborne interval with a brief two-foot transfer between them.
export const turnProgress = (p: number) => MathUtils.smoothstep(p, 0.1, 0.93);
function turnTiming(turn: TurnStep, side: number) {
  // Step out before closing the stance. The inside ankle would otherwise
  // land directly on the other shoe partway through a quarter turn.
  const first = -Math.sign(turn.toYaw - turn.fromYaw);
  const t =
    first === side
      ? MathUtils.smoothstep(turn.progress, 0.07, 0.48)
      : MathUtils.smoothstep(turn.progress, 0.52, 0.96);
  const support = first * (MathUtils.smoothstep(turn.progress, 0.28, 0.68) * 2 - 1);
  const firstLoad =
    0.5 * (1 - MathUtils.smoothstep(turn.progress, 0, 0.07)) +
    MathUtils.smoothstep(turn.progress, 0.48, 0.52) -
    0.5 * MathUtils.smoothstep(turn.progress, 0.96, 1);
  return {
    t,
    weight: first === side ? firstLoad : 1 - firstLoad,
    shift: support * Math.sin(Math.PI * turn.progress),
    lift: Math.sin(Math.PI * t),
  };
}

interface FootPose {
  offset: Vector3;
  rotation: Quaternion;
}
interface Leg {
  side: number;
  upper: Object3D;
  lower: Object3D;
  foot: Object3D;
  start: FootPose;
  stance: FootPose;
  length: number;
  toe: Vector3;
}

// Pull the inside foot back, turn over its ball while the free leg passes
// in front, then bring the pivot foot in. Load changes only in double support.
function halfTurnFoot(turn: TurnStep, leg: Leg, root: Object3D) {
  const p = turn.progress,
    angle = turn.toYaw - turn.fromYaw;
  const inside = leg.side === Math.sign(angle);
  const { smoothstep, clamp } = MathUtils;
  const move = (a: number, b: number) => clamp((p - a) / (b - a), 0, 1);
  const back = move(0.09, 0.3),
    across = move(0.38, 0.68),
    close = move(0.76, 0.94);
  const swing = inside ? (back < 1 ? back : close) : across;
  const innerLoad =
    0.5 * (1 - smoothstep(p, 0, 0.09)) +
    smoothstep(p, 0.3, 0.38) -
    smoothstep(p, 0.68, 0.76) +
    0.5 * smoothstep(p, 0.94, 1);
  const from = yaw(turn.fromYaw),
    to = yaw(turn.toYaw);
  const travel = (turn.endX ?? turn.startX) - turn.startX;
  const goal = leg.start.offset.clone().applyQuaternion(from);
  const end = leg.stance.offset.clone().applyQuaternion(to);
  end.x += travel;
  const heading = from.clone();
  const rotation = from.clone().multiply(leg.start.rotation);
  const finish = to.clone().multiply(leg.stance.rotation);
  const arc = Math.sin(Math.PI * swing) ** 2;
  if (inside) {
    // The contact is fixed in stage space. Recover the ankle from that
    // point even as the heel rises, swivels and rolls back down.
    const pivot = new Vector3(
      -leg.side * 0.018 * leg.length,
      leg.stance.offset.y + leg.toe.y,
      -0.197 * leg.length,
    ).applyQuaternion(from);
    pivot.x += travel * 0.64;
    const swivel = smoothstep(p, 0.32, 0.74);
    const facing = yaw(turn.fromYaw + angle * (0.17 + 0.56 * swivel));
    const roll = 0.15 * smoothstep(p, 0.18, 0.33) * (1 - smoothstep(p, 0.63, 0.76));
    const shoe = facing.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), roll));
    const ankle = pivot.sub(leg.toe.clone().applyQuaternion(shoe));
    const t = smoothstep(back, 0, 1),
      u = smoothstep(close, 0, 1);
    goal.lerp(ankle, t).lerp(end, u);
    if (back < 1)
      goal.addScaledVector(new Vector3(leg.side, 0, 0).applyQuaternion(from), 0.09 * leg.length * arc);
    goal.y += leg.length * (back < 1 ? 0.028 : 0.015) * arc;
    heading.slerp(facing, t).slerp(to, u);
    rotation.slerp(shoe.multiply(leg.stance.rotation), t).slerp(finish, u);
  } else {
    const t = smoothstep(across, 0, 1);
    // Interpolate the signed angle explicitly. At exactly 180 degrees a
    // quaternion shortest-path interpolation can take the opposite arc.
    heading.copy(yaw(turn.fromYaw + angle * t));
    rotation.copy(heading).multiply(leg.start.rotation.clone().slerp(leg.stance.rotation, t));
    goal.lerp(end, t).addScaledVector(new Vector3(0, 0, 1).applyQuaternion(from), arc * 0.115 * leg.length);
    goal.y += leg.length * 0.03 * arc;
  }
  goal.x += turn.startX - root.position.x;
  goal.add(position(root));
  const kneeHeading = orientation(root).slerp(heading, 0.54);
  const weight = inside ? innerLoad : 1 - innerLoad;
  return { leg, goal, rotation, kneeHeading, planted: swing === 0 || swing === 1, weight };
}

/** Capture the authored standing pose once. During a pivot interpolate the
 * two footprints in stage space, independent of the turning parent. */
export class TurningStance {
  private legs: Leg[] = [];
  support: { reason: string; planted: boolean; weight: number }[] = [];
  private hips: Object3D | null;
  private startHips = new Vector3();
  private height = 0;
  private scale: number;
  constructor(private vrm: VRM) {
    this.hips = vrm.humanoid.getNormalizedBoneNode("hips");
    this.scale = vrm.scene.getWorldScale(new Vector3()).y;
    this.height = this.hips?.position.y ?? 0;
    for (const side of ["left", "right"] as const) {
      const upper = vrm.humanoid.getNormalizedBoneNode(`${side}UpperLeg`);
      const lower = vrm.humanoid.getNormalizedBoneNode(`${side}LowerLeg`);
      const foot = vrm.humanoid.getNormalizedBoneNode(`${side}Foot`);
      if (!upper || !lower || !foot) continue;
      const stance = this.pose(foot);
      const length = position(upper).distanceTo(position(lower)) + position(lower).distanceTo(position(foot));
      this.legs.push({
        side: side === "left" ? 1 : -1,
        upper,
        lower,
        foot,
        stance,
        start: stance,
        length,
        toe: new Vector3(0, -0.1 * length, 0.15 * length),
      });
    }
  }
  calibrate(points: Vector3[][]) {
    const inverse = orientation(this.vrm.scene).invert();
    this.legs.forEach((leg, i) => {
      const ankle = position(leg.foot);
      const sole = points[i]?.map((point) => point.clone().sub(ankle).applyQuaternion(inverse));
      if (sole?.length) leg.toe = sole.reduce((a, b) => (a.y - 0.15 * a.z < b.y - 0.15 * b.z ? a : b));
    });
  }
  get ready() {
    return !!this.hips && this.legs.length === 2 && this.legs.every((l) => l.length > 0.001);
  }
  private pose(foot: Object3D): FootPose {
    const root = this.vrm.scene;
    return {
      offset: root.worldToLocal(position(foot)).multiplyScalar(this.scale),
      rotation: orientation(root).invert().multiply(orientation(foot)),
    };
  }
  // Called before the mixer overwrites the last rendered pose. The root
  // has already advanced one frame, so retain the relative pose here.
  begin() {
    if (this.hips) this.startHips.copy(this.hips.position);
    for (const leg of this.legs) leg.start = this.pose(leg.foot);
  }
  apply(turn: TurnStep, walking: boolean) {
    if (!this.ready) return;
    const hips = this.hips!,
      root = this.vrm.scene;
    const from = yaw(turn.fromYaw),
      to = yaw(turn.toYaw);
    const magnitude = Math.min(1, Math.abs(turn.toYaw - turn.fromYaw) / (Math.PI / 2));
    this.support = [];
    const half = Math.abs(turn.toYaw - turn.fromYaw) > halfTurnAngle;
    let lateralShift = 0;
    const targets = this.legs.map((leg) => {
      if (half) {
        const foot = halfTurnFoot(turn, leg, root);
        this.support.push({ reason: "turn", planted: foot.planted, weight: foot.weight });
        return foot;
      }
      const { t, shift, lift, weight } = turnTiming(turn, leg.side);
      lateralShift = shift;
      const planted = t === 0 || (t === 1 && !(walking && leg.side === Math.sign(turn.toYaw - turn.fromYaw)));
      this.support.push({ reason: "pivot", planted, weight: walking ? Number(planted) : weight });
      const finish = walking ? this.pose(leg.foot) : leg.stance;
      const start = leg.start.offset.clone().applyQuaternion(from);
      start.x += turn.startX - root.position.x;
      const goal = start.lerp(finish.offset.clone().applyQuaternion(to), t);
      goal.y += leg.length * 0.032 * lift * magnitude;
      goal.add(position(root));
      const rotation = from
        .clone()
        .multiply(leg.start.rotation)
        .slerp(to.clone().multiply(finish.rotation), t);
      return { leg, goal, rotation, kneeHeading: undefined };
    });
    const length = this.legs[0]!.length;
    const amount = Math.sin(Math.PI * turn.progress) * magnitude;
    const sign = teacherForwardSign(this.vrm);
    if (!half) hips.position.x += (sign * lateralShift * 0.035 * length * magnitude) / this.scale;
    // Reserve knee flexion while transferring weight. The planted ankle
    // must remain reachable even when it is behind the turning hip.
    hips.position.y =
      MathUtils.lerp(hips.position.y, this.height, amount) - (0.014 * length * amount) / this.scale;
    // Begin from the previous weight shift, including a point interrupted
    // by a trip to the board. The gait solver otherwise resets the pelvis.
    hips.position.lerp(this.startHips, 1 - MathUtils.smoothstep(turn.progress, 0, 0.37));
    if (half) {
      // Follow the supporting hip, not the swinging ankle. In the middle
      // of the turn the local lateral axis points towards the rear foot.
      const p = turn.progress;
      const sway =
        -0.043 * MathUtils.smoothstep(p, 0, 0.16) +
        0.126 * MathUtils.smoothstep(p, 0.17, 0.5) -
        0.137 * MathUtils.smoothstep(p, 0.53, 0.84) +
        0.054 * MathUtils.smoothstep(p, 0.84, 1);
      const retreat = MathUtils.smoothstep(p, 0.11, 0.36) * (1 - MathUtils.smoothstep(p, 0.36, 0.58));
      // Soften the bottom of the arc before the extended leg reaches
      // its limit. A travelling pivot also needs room for the return step.
      const distance = Math.abs((turn.endX ?? turn.startX) - turn.startX);
      const settle = MathUtils.smoothstep(p, 0.48, 0.73) * (1 - MathUtils.smoothstep(p, 0.73, 0.94));
      hips.position.y -= (length * 0.014 * retreat + 0.06 * distance * settle) / this.scale;
      hips.position.z -= (sign * 0.065 * length * retreat) / this.scale;
      hips.position.x += (sign * Math.sign(turn.toYaw - turn.fromYaw) * length * sway) / this.scale;
    }
    // Rotate before the reach check so each ankle stays on its own target.
    if (hasGnmPelvis(this.vrm)) {
      const angles = pelvicTurn(turn.progress, turn.toYaw - turn.fromYaw, half);
      rotatePelvis(this.vrm, hips, ...angles);
    }
    let drop = 0;
    for (const { leg, goal } of targets) {
      const hip = position(leg.upper);
      const vertical = Math.sqrt(
        Math.max(0, (leg.length * 0.998) ** 2 - (hip.x - goal.x) ** 2 - (hip.z - goal.z) ** 2),
      );
      drop = Math.max(drop, hip.y - goal.y - vertical);
    }
    hips.position.y -= drop / this.scale;
    for (const { leg, goal, rotation, kneeHeading } of targets) {
      solveLeg(root, leg.upper, leg.lower, leg.foot, goal, 0, kneeHeading);
      leg.foot.quaternion.copy(orientation(leg.foot.parent!).invert().multiply(rotation));
    }
  }
}
