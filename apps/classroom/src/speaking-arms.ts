import type { VRM } from "@pixiv/three-vrm";
import { MathUtils, Quaternion, Vector3, type Object3D } from "three";
import { reachShoulder } from "./body-balance.ts";
import { applyHandPose } from "./motion-retarget.ts";

type Side = "left" | "right";
type Cue = "explain" | "emphasize" | "invite";
const { smoothstep, lerp } = MathUtils;
const position = (bone: Object3D) => bone.getWorldPosition(new Vector3());
const rotation = (bone: Object3D) => bone.getWorldQuaternion(new Quaternion());

/** One stroke per spoken idea. The elbow leads on the way up, the palm
 * opens during extension, then the elbow folds back before the hand drops. */
export function speakingStroke(cue: Cue, age: number, energy: number, secondary = false) {
  const emphasis = cue === "emphasize",
    offer = cue === "invite";
  const time = age - (secondary ? 0.18 : 0);
  const pulse = (a: number, b: number, c: number, d: number) =>
    smoothstep(time, a, b) * (1 - smoothstep(time, c, d));
  const lift = emphasis
    ? pulse(0, 0.64, 1.48, 2.4)
    : offer
      ? pulse(0, 0.82, 1.93, 2.94)
      : pulse(0, 0.83, 2.06, 3.18);
  const bend = emphasis
    ? pulse(0.07, 0.74, 1.65, 2.59)
    : offer
      ? pulse(0.08, 0.9, 2.08, 3.05)
      : pulse(0.08, 0.98, 2.28, 3.36);
  const open = emphasis
    ? pulse(0.31, 0.85, 1.54, 2.22)
    : offer
      ? pulse(0.38, 1.19, 1.94, 2.74)
      : pulse(0.44, 1.34, 2.01, 2.88);
  const extend = emphasis
    ? pulse(0.53, 1.13, 1.42, 2.11)
    : offer
      ? pulse(0.51, 1.37, 1.83, 2.68)
      : pulse(0.57, 1.68, 1.86, 2.93);
  // The hand describes a shallow arc. A stressed word has a small downbeat
  // while the open palm of a question stays offered to the class.
  const accent = emphasis ? pulse(0.72, 1.1, 1.17, 1.63) : 0;
  // Let volume affect the size of the sweep. Keeping the elbow bent
  // for quiet speech avoids turning an open palm into a hanging wrist.
  const scale = secondary ? 0.52 : 1;
  const sweep = extend * lerp(0.72, 1, energy);
  const returning = smoothstep(time, emphasis ? 1.35 : 1.82, emphasis ? 2.06 : 2.65);
  // Settle onto the supporting leg before the hand unfolds. Keep the
  // weight there through the start of the return, independently of lift.
  const support = cue === "explain" ? pulse(0, 0.58, 2.24, 3.35) : lift;
  return {
    support,
    sweep,
    lift: lift * scale,
    bend: bend * scale,
    open: open * scale,
    // Start the explanation in front of the same shoulder. With a long
    // forearm even a small inward angle carries the fingertips across the chest.
    upperOut: offer ? 0.235 + 0.03 * sweep : emphasis ? 0.28 + 0.18 * sweep : 0.28 + 0.12 * sweep,
    upperForward: offer ? 0.035 + 0.46 * sweep : emphasis ? 0.035 + 0.26 * sweep : 0.105 + 0.22 * sweep,
    forearmOut: cue === "explain"
      ? lerp(-0.105 + 0.08 * returning, 0.5, sweep)
      : lerp(-0.42 + 0.29 * returning, offer ? -0.06 : 0.04, sweep),
    forearmUp: emphasis
      ? 0.76 - 0.36 * accent
      : offer
        ? 0.36 - 0.25 * extend
        : 0.43 - 0.26 * sweep + 0.06 * pulse(0.38, 1, 1.05, 1.52) - 0.22 * returning,
    palmUp: emphasis ? 0.46 : offer ? 0.97 : 0.88,
  };
}

/** Direct a bone in world space without changing the lengths of the links. */
function orient(bone: Object3D, child: Object3D, direction: Vector3) {
  const current = position(child).sub(position(bone)).normalize();
  const turn = new Quaternion().setFromUnitVectors(current, direction);
  const parent = rotation(bone.parent!);
  bone.quaternion.premultiply(parent.clone().invert().multiply(turn).multiply(parent));
}

function turnPalm(vrm: VRM, side: Side, lower: Object3D, axis: Vector3, normal: Vector3, amount: number) {
  const index = vrm.humanoid.getNormalizedBoneNode(`${side}IndexProximal`);
  const little = vrm.humanoid.getNormalizedBoneNode(`${side}LittleProximal`);
  if (!index || !little) return;
  // Measure the knuckle line rather than assuming a wrist axis on a VRM0/1 rig.
  const radial = position(index).sub(position(little));
  const palm = radial
    .cross(axis)
    .multiplyScalar(side === "right" ? 1 : -1)
    .normalize();
  normal.addScaledVector(axis, -axis.dot(normal)).normalize();
  const twist = Math.atan2(axis.dot(palm.clone().cross(normal)), palm.dot(normal));
  const localAxis = axis.clone().applyQuaternion(rotation(lower).invert());
  lower.rotateOnAxis(localAxis, MathUtils.clamp(twist, -1.65, 1.65) * amount);
}

/** A retargeted resting arm can sit behind the hip. Bring the elbow
 * underneath the shoulder and leave a little flexion in the forearm
 * before tracing a stroke. A neutral or already forward pose is untouched. */
export function relaxSleeves(vrm: VRM) {
  const left = vrm.humanoid.getNormalizedBoneNode("leftUpperArm");
  const right = vrm.humanoid.getNormalizedBoneNode("rightUpperArm");
  if (!left || !right) return;
  const forward = position(left)
    .sub(position(right))
    .cross(new Vector3(0, 1, 0))
    .normalize();
  for (const side of ["left", "right"] as const) {
    const upper = side === "left" ? left : right;
    const lower = vrm.humanoid.getNormalizedBoneNode(`${side}LowerArm`);
    const hand = vrm.humanoid.getNormalizedBoneNode(`${side}Hand`);
    if (!lower || !hand) continue;
    const arm = position(lower).sub(position(upper)).normalize();
    const forearm = position(hand).sub(position(lower)).normalize();
    const back = -arm.dot(forward);
    const weight = smoothstep(back, 0, 0.28);
    if (weight <= 0 || arm.y > -0.6) continue;
    arm.addScaledVector(forward, weight * (back - 0.055)).normalize();
    forearm.addScaledVector(forward, weight * Math.max(0, 0.27 - forearm.dot(forward))).normalize();
    orient(upper, lower, arm);
    orient(lower, hand, forearm);
    hand.quaternion.slerp(new Quaternion(), 0.68 * weight);
  }
}

export function presentArm(vrm: VRM, side: Side, stroke: ReturnType<typeof speakingStroke>, weight = 1) {
  const lift = stroke.lift * weight,
    bend = stroke.bend * weight,
    open = stroke.open * weight;
  if (lift + bend < 1e-5) return;
  const upper = vrm.humanoid.getNormalizedBoneNode(`${side}UpperArm`);
  const lower = vrm.humanoid.getNormalizedBoneNode(`${side}LowerArm`);
  const hand = vrm.humanoid.getNormalizedBoneNode(`${side}Hand`);
  if (!upper || !lower || !hand || !upper.parent) return;
  const sign = side === "left" ? 1 : -1;
  const opposite = vrm.humanoid.getNormalizedBoneNode(side === "left" ? "rightUpperArm" : "leftUpperArm");
  const up = new Vector3(0, 1, 0);
  const out = opposite
    ? position(upper).sub(position(opposite)).setY(0).normalize()
    : new Vector3(sign, 0, 0).applyQuaternion(rotation(vrm.scene));
  const forward = out.clone().cross(up).multiplyScalar(sign).normalize();
  const armAtRest = upper.quaternion.clone(),
    elbowAtRest = lower.quaternion.clone();
  reachShoulder(vrm, side, lift * 0.86, 0.15);
  const humerus = up
    .clone()
    .negate()
    .addScaledVector(out, stroke.upperOut)
    .addScaledVector(forward, stroke.upperForward)
    .normalize();
  const forearm = forward
    .clone()
    .addScaledVector(out, stroke.forearmOut)
    .addScaledVector(up, stroke.forearmUp)
    .normalize();
  orient(upper, lower, humerus);
  orient(lower, hand, forearm);
  hand.quaternion.slerp(new Quaternion(), bend);
  const normal = up
    .clone()
    .multiplyScalar(stroke.palmUp)
    .addScaledVector(out, stroke.palmUp - 1);
  turnPalm(vrm, side, lower, forearm, normal, 0.25 + 0.75 * open);
  upper.quaternion.slerpQuaternions(armAtRest, upper.quaternion.clone(), lift);
  lower.quaternion.slerpQuaternions(elbowAtRest, lower.quaternion.clone(), bend);
  applyHandPose(vrm, "open", side, open);
}

/** Orient the two links separately when changing from an open palm to
 * pointing. Blending joint rotations alone can turn forearm twist into
 * a downward arc through the jacket, despite both endpoints being high. */
export function raisedArm(vrm: VRM, side: Side) {
  const upper = vrm.humanoid.getNormalizedBoneNode(`${side}UpperArm`);
  const lower = vrm.humanoid.getNormalizedBoneNode(`${side}LowerArm`);
  const hand = vrm.humanoid.getNormalizedBoneNode(`${side}Hand`);
  if (!upper || !lower || !hand) return;
  const a = position(upper),
    b = position(lower),
    c = position(hand);
  if (a.y - c.y > 0.65 * (a.distanceTo(b) + b.distanceTo(c))) return;
  const arm = b.clone().sub(a).normalize();
  const forearm = c.sub(b).normalize();
  return (goal: { shoulder: Vector3; elbow: Vector3; wrist: Vector3 }, progress: number) => {
    const upperGoal = goal.elbow.clone().sub(goal.shoulder).normalize();
    const lowerGoal = goal.wrist.clone().sub(goal.elbow).normalize();
    orient(upper, lower, arm.clone().lerp(upperGoal, progress).normalize());
    orient(lower, hand, forearm.clone().lerp(lowerGoal, progress).normalize());
  };
}
