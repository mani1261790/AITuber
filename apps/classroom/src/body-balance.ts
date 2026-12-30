import { hasGnmPelvis, rotatePelvis } from "./gnm-pelvis.ts";
import type { VRM } from "@pixiv/three-vrm";
import { MathUtils, Quaternion, Vector3, type Object3D } from "three";
import { solveLeg } from "./foot-contact.ts";
import { teacherForwardSign } from "./teacher-attention.ts";

const position = (node: Object3D) => node.getWorldPosition(new Vector3());
const orientation = (node: Object3D) => node.getWorldQuaternion(new Quaternion());
type Limb = { upper: Object3D; lower: Object3D; foot: Object3D; length: number };

/** A horizontal mass estimate in the avatar's facing frame. Weights are
 * animation parameters, distributed over joints (including the knee and
 * elbow) so bending a limb changes its moment even with a fixed endpoint.
 * Missing optional bones leave their share at the pelvis. */
export class BodyBalance {
  private hips: Object3D | null;
  private legs: Limb[] = [];
  private masses: { node: Object3D; weight: number }[] = [];
  private neutral = new Vector3();
  private scale: number;
  private shift = new Vector3();
  constructor(private vrm: VRM) {
    const bone = (name: Parameters<VRM["humanoid"]["getNormalizedBoneNode"]>[0]) =>
      vrm.humanoid.getNormalizedBoneNode(name);
    this.hips = bone("hips");
    this.scale = vrm.scene.getWorldScale(new Vector3()).y;
    const add = (node: Object3D | null, weight: number) => {
      if (node) this.masses.push({ node, weight });
    };
    // .30 pelvis, .28 torso and head, .05 per arm and .16 per leg.
    add(bone("upperChest") ?? bone("chest") ?? bone("spine"), 0.2);
    add(bone("head"), 0.08);
    for (const side of ["left", "right"] as const) {
      add(bone(`${side}UpperArm`), 0.013);
      add(bone(`${side}LowerArm`), 0.022);
      add(bone(`${side}Hand`), 0.015);
      const upper = bone(`${side}UpperLeg`),
        lower = bone(`${side}LowerLeg`),
        foot = bone(`${side}Foot`);
      if (!upper || !lower || !foot) continue;
      add(upper, 0.05);
      add(lower, 0.074);
      add(foot, 0.036);
      const length = position(upper).distanceTo(position(lower)) + position(lower).distanceTo(position(foot));
      if (length > 0.001) this.legs.push({ upper, lower, foot, length });
    }
    this.neutral = this.offset();
  }
  /** Stage units relative to the hip, independent of avatar yaw and VRM version. */
  offset() {
    const sum = new Vector3();
    if (!this.hips) return sum;
    const origin = position(this.hips);
    for (const { node, weight } of this.masses) sum.addScaledVector(position(node).sub(origin), weight);
    return sum.applyQuaternion(orientation(this.vrm.scene).invert()).setY(0);
  }
  /** Mass fractions are shared by the pose controller and the optional
   * whole-body pass. Include pelvis height and the vertical component. */
  centreOfMass() {
    if (!this.hips) return new Vector3();
    const origin = position(this.hips);
    const sum = origin.clone();
    for (const { node, weight } of this.masses) sum.addScaledVector(position(node).sub(origin), weight);
    return sum;
  }

  /** Point-mass polar moment per unit mass in squared stage units. */
  yawInertia(centre: Vector3) {
    if (!this.hips) return 0;
    const radiusSq = (node: Object3D) => position(node).sub(centre).setY(0).lengthSq();
    let sum = 0, remaining = 1;
    for (const { node, weight } of this.masses) {
      sum += weight * radiusSq(node);
      remaining -= weight;
    }
    return sum + remaining * radiusSq(this.hips);
  }

  translateWorld(delta: Vector3) {
    const parent = this.hips?.parent;
    if (!parent || this.legs.length !== 2) return;
    const local = delta.clone().applyQuaternion(orientation(parent).invert());
    const sign = teacherForwardSign(this.vrm);
    this.move(local.x * sign, local.z * sign, local.y, true);
  }

  reset() {
    this.shift.setScalar(0);
  }
  /** A gesture asks for a fraction of the stance width and a modest
   * forward lean. Let the arm and chest contribute before shifting the hips. */
  stand(dt: number, side: number, forward: number, flexion = 0) {
    if (!this.hips || this.legs.length !== 2) return;
    const [a, b] = this.legs as [Limb, Limb];
    const length = (a.length + b.length) / 2;
    const left = position(a.foot), right = position(b.foot);
    const facing = orientation(this.vrm.scene).invert();
    // Fore/aft stagger does not widen the base for a sideways transfer.
    const width = Math.abs(left.clone().sub(right).applyQuaternion(facing).x);
    const half = Math.min(0.09 * length, width * 0.5);
    const target = new Vector3(half * side, -length * flexion, length * forward);
    const contribution = this.offset().sub(this.neutral);
    target.addScaledVector(contribution, -0.85);
    // The idle clip already sways. As support transfers, aim relative to
    // the ankles instead of adding the same displacement to either sway.
    const midpoint = left.lerp(right, 0.5);
    const pelvis = position(this.hips).sub(midpoint).applyQuaternion(facing);
    target.x -= (pelvis.x + this.neutral.x) * MathUtils.smoothstep(Math.abs(side), 0, 0.22);
    target.x = MathUtils.clamp(target.x, -half * 0.75, half * 0.75);
    target.z = MathUtils.clamp(target.z, -0.025 * length, 0.04 * length);
    this.shift.lerp(target, 1 - Math.exp(-dt * 8));
    this.move(this.shift.x, this.shift.z, this.shift.y, false, MathUtils.clamp(this.shift.x / Math.max(half, 1e-5), -1, 1));
  }
  /** Keep the intended path of the whole body as the free leg and arms
   * swing. Limit compensation near heel strike so the rear leg can reach. */
  walk(envelope: number) {
    if (!this.hips || this.legs.length !== 2 || envelope <= 0) return;
    const delta = this.offset().sub(this.neutral);
    const limit = this.legs[0]!.length * 0.016;
    this.move(
      -MathUtils.clamp(delta.x * 0.8, -limit, limit) * envelope,
      -MathUtils.clamp(delta.z * 0.45, -limit, limit) * envelope,
    );
  }
  private move(x: number, z: number, y = 0, preservePlane = false, transfer = 0) {
    if (Math.abs(x) + Math.abs(z) + Math.abs(y) < 1e-7) return;
    const hips = this.hips!,
      root = this.vrm.scene;
    const goals = this.legs.map((leg) => ({ leg, goal: position(leg.foot) }));
    const sign = teacherForwardSign(this.vrm);
    if (transfer && hasGnmPelvis(this.vrm)) {
      rotatePelvis(this.vrm, hips, 0.009 * transfer ** 2, -0.023 * transfer, 0.039 * transfer);
    }
    hips.position.x += (x * sign) / this.scale;
    hips.position.z += (z * sign) / this.scale;
    hips.position.y += y / this.scale;
    let drop = 0;
    for (const { leg, goal } of goals) {
      const d = position(leg.upper).sub(goal);
      const reach = Math.sqrt(Math.max(0, (leg.length * 0.9988) ** 2 - d.x * d.x - d.z * d.z));
      drop = Math.max(drop, d.y - reach);
    }
    hips.position.y -= drop / this.scale;
    // solveLeg preserves shoe orientation, hence the same heel or toe
    // stays on the floor even while the ankle rotates during push-off.
    for (const { leg, goal } of goals) solveLeg(root, leg.upper, leg.lower, leg.foot, goal, 1, undefined, preservePlane);
  }
}

/** Raise and protract the collarbone before the arm IK chooses an elbow.
 * Optional on VRMs without independent shoulder bones. */
export function reachShoulder(vrm: VRM, side: "left" | "right", amount: number, elevation: number) {
  const shoulder = vrm.humanoid.getNormalizedBoneNode(`${side}Shoulder`);
  if (!shoulder) return;
  const lateral = side === "left" ? 1 : -1;
  shoulder.rotateY(-lateral * 0.135 * amount);
  shoulder.rotateZ(teacherForwardSign(vrm) * lateral * (0.055 + 0.14 * elevation) * amount);
}
