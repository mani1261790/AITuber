import type { VRM } from "@pixiv/three-vrm";
import { MathUtils, Quaternion, Vector3 } from "three";
import type { WholeBodyDynamics } from "./whole-body-dynamics.ts";

const sides = ["left", "right"] as const;
const axes = ["x", "y", "z"] as const;
// v13 bind-space metres. These are animation tuning parameters, not measurements.
// The inner layer provides support even when the outer layer is slack. The
// fitted dress resists normal motion most; its front panel links the two sides.
const support = {
  x: { rate: 17, damping: 0.48, slack: 0.0045, limit: 0.012, link: 67 },
  y: { rate: 15, damping: 0.45, slack: 0.006, limit: 0.016, link: 49 },
  z: { rate: 22, damping: 0.56, slack: 0.003, limit: 0.009, link: 85 },
};

export class SupportedPair {
  readonly offset = [new Vector3(), new Vector3()] as const;
  private speed = [new Vector3(), new Vector3()] as const;

  reset() {
    for (const v of [...this.offset, ...this.speed]) v.set(0, 0, 0);
  }

  // Relative motion about the already supported, dressed rest pose. The
  // common band resists differential displacement, never a shared translation.
  step(dt: number, drive: readonly [Vector3, Vector3], tension: Readonly<Record<"left" | "right", number>>) {
    const count = Math.ceil(dt * 240);
    if (dt <= 0 || dt > 0.1) return this.reset();
    const h = dt / count;
    for (let k = 0; k < count; k++) {
      for (const axis of axes) {
        const { rate, damping, slack, limit, link } = support[axis];
        const cross =
          link * (this.offset[1][axis] - this.offset[0][axis]) +
          3 * (this.speed[1][axis] - this.speed[0][axis]);
        for (const i of [0, 1] as const) {
          const x = this.offset[i][axis],
            v = this.speed[i][axis];
          const pull = tension[sides[i]];
          const ease = slack * (1 - 0.45 * pull);
          const stretch = Math.max(0, Math.abs(x) - ease);
          const taut = MathUtils.smoothstep(stretch, 0, limit - ease);
          // Stretching a panel progressively loads its seam. Extra resistance
          // and dissipation also build on the side of a raised sleeve.
          const restoring = rate ** 2 * (x * (1 + 0.43 * pull) + 3.4 * taut * Math.sign(x) * stretch);
          const drag = 2 * rate * (damping + 0.21 * pull + 0.31 * taut);
          const acceleration = drive[i][axis] + (i === 0 ? cross : -cross) - restoring - drag * v;
          const speed = v + h * acceleration;
          const next = x + h * speed;
          this.offset[i][axis] = MathUtils.clamp(next, -limit, limit);
          this.speed[i][axis] = Math.abs(next) > limit ? 0 : speed;
        }
      }
    }
  }
}

function attachment(avatar: VRM, side: "L" | "R") {
  const bone = avatar.scene.getObjectByName("J_Sec_" + side + "_Bust1");
  const tip = bone?.children.find((n) => n.name === "J_Sec_" + side + "_Bust2");
  if (!bone?.parent || !tip || tip.position.lengthSq() < 1e-8) return;
  const parent = bone.parent;
  const base = bone.position.clone(),
    rotation = bone.quaternion.clone();
  const arm = tip.position.clone().applyQuaternion(rotation);
  const rest = base.clone().add(arm);
  const from = arm.clone().normalize();
  const goal = new Vector3(),
    turn = new Quaternion();
  const previous = new Vector3(),
    velocity = new Vector3(),
    filtered = new Vector3();
  const point = new Vector3(),
    dv = new Vector3(),
    inverse = new Quaternion();
  let ready = false;

  return {
    bone,
    tip,
    parent,
    drive: new Vector3(),
    sample(dt: number, body: WholeBodyDynamics | undefined) {
      // Differentiate a fixed point on the rib cage, never the moving result.
      point.copy(rest).applyMatrix4(parent.matrixWorld);
      dv.subVectors(point, previous);
      previous.copy(point);
      if (!body?.report || dt <= 0 || dt > 0.1 || !ready || dv.length() * body.metresPerUnit > 0.22) {
        ready = !!body?.report;
        velocity.set(0, 0, 0);
        filtered.set(0, 0, 0);
        this.drive.set(0, 0, 0);
        return false;
      }
      const gain = 1 - Math.exp(-32 * dt);
      dv.multiplyScalar(body.metresPerUnit / dt)
        .sub(velocity)
        .multiplyScalar(gain);
      velocity.add(dv);
      filtered.lerp(dv.divideScalar(dt).clampLength(0, 12), gain);
      parent.getWorldQuaternion(inverse).invert();
      // Blend the filtered whole-body load with the local acceleration
      // (including pitch and rotation about the spine). Subtract upright gravity.
      this.drive.copy(filtered).lerp(body.centreAcceleration, 0.32).negate();
      this.drive.y -= 9.81;
      this.drive.applyQuaternion(inverse);
      this.drive.y += 9.81;
      return true;
    },
    pose(delta: Vector3) {
      // Share motion between translation and rotation. Preserve the segment
      // length and place its end exactly at rest + delta without stretching it.
      goal.copy(arm).addScaledVector(delta, 0.58).normalize();
      turn.setFromUnitVectors(from, goal);
      bone.quaternion.multiplyQuaternions(turn, rotation);
      bone.position.copy(rest).add(delta).addScaledVector(goal, -arm.length());
      bone.updateMatrix();
      bone.updateMatrixWorld(true);
    },
    readMM() {
      return goal
        .copy(tip.position)
        .applyQuaternion(bone.quaternion)
        .add(bone.position)
        .sub(rest)
        .multiplyScalar(1000)
        .toArray();
    },
  };
}

/** Install before the VRM spring snapshot. The control only observes the
 * original joints. Never take over a partial rig or run two solvers on it. */
export function createGarmentSupport(avatar: VRM, enabled: boolean) {
  const manager = avatar.springBoneManager;
  if (!manager) return;
  const left = attachment(avatar, "L"),
    right = attachment(avatar, "R");
  if (!left || !right || left.parent !== right.parent) return;
  const joints = [...manager.joints].filter((j) =>
    [left.bone, left.tip, right.bone, right.tip].includes(j.bone),
  );
  if (!joints.some((j) => j.bone === left.bone) || !joints.some((j) => j.bone === right.bone)) return;
  if (enabled) for (const j of joints) manager.deleteJoint(j);
  const pair = new SupportedPair();
  const drive = [left.drive, right.drive] as const;
  return (dt: number, body?: WholeBodyDynamics) => {
    if (enabled) {
      const a = left.sample(dt, body),
        b = right.sample(dt, body);
      if (a && b && body) pair.step(dt, drive, body.sleeveTension);
      else pair.reset();
      left.pose(pair.offset[0]);
      right.pose(pair.offset[1]);
    }
    if (import.meta.env.DEV)
      return {
        mode: enabled ? "supported" : "vrm",
        mm: [left.readMM(), right.readMM()],
        tension: body?.sleeveTension,
      };
  };
}
