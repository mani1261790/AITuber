import type { VRM } from "@pixiv/three-vrm";
import { MathUtils, Quaternion, Vector3, type Object3D } from "three";
import type { BodyBalance } from "./body-balance.ts";
import { solveLeg } from "./foot-contact.ts";
import type { StagePropPose } from "./stage-prop-motion.ts";

const { clamp, damp, smoothstep } = MathUtils;
const world = (b: Object3D) => b.getWorldPosition(new Vector3());
const gravity = 9.81;
const mass = 55;
const legMetres = 0.8004; // v10 fitted GNM hip-to-ankle distance
const up = new Vector3(0, 1, 0);
type Side = "left" | "right";
type Contact = { planted: boolean; weight: number };
interface Action {
  moving: boolean;
  turning?: boolean | undefined;
  lateral: boolean;
  pointing?: Side | undefined;
  speaking: boolean;
  prop?: StagePropPose | undefined;
  contacts: Contact[];
}

// A critically damped displacement, integrated analytically for a constant
// target over the frame. This keeps the support response stable at low FPS.
class Response {
  value = new Vector3();
  speed = new Vector3();
  step(target: Vector3, rate: number, dt: number) {
    const decay = Math.exp(-rate * dt);
    const error = this.value.clone().sub(target);
    const c = this.speed.clone().addScaledVector(error, rate);
    this.value.copy(target).addScaledVector(error.addScaledVector(c, dt), decay);
    this.speed.addScaledVector(c, -rate * dt).multiplyScalar(decay);
    return this.value;
  }
}

/** A reduced feedback pass on the prepared pose, including the GNM walk.
 * Forces are estimated from the uncorrected trajectory, never differentiated
 * through last frame's corrections. Positions are world space, forces in N. */
export class WholeBodyDynamics {
  private readonly arms: { side: Side; upper: Object3D; lower: Object3D; hand: Object3D }[] = [];
  private readonly feet: Object3D[] = [];
  private readonly lag = new Map<Object3D, Quaternion>();
  private readonly pelvis = new Response();
  private readonly lean = new Response();
  private last?: Vector3;
  private lastYaw = 0;
  private yawSpeed = 0;
  private yawAccel = 0;
  private velocity = new Vector3();
  private acceleration = new Vector3();
  private pressure = 0;
  private lastTarget: Vector3 | undefined;
  private left = 0.5;
  private readonly leg: number;
  private readonly metre: number;
  get centreAcceleration(): Readonly<Vector3> {
    return this.acceleration;
  }
  get metresPerUnit() {
    return this.metre;
  }
  readonly sleeveTension = { left: 0, right: 0 };
  report?: {
    leftN: number;
    rightN: number;
    shearN: number;
    yawNm: number;
    toolN: number;
    shoulderNm: number[];
    shift: number[];
    lean: number[];
    footError: number;
  };

  constructor(
    private vrm: VRM,
    private balance: BodyBalance,
  ) {
    const node = (name: Parameters<VRM["humanoid"]["getNormalizedBoneNode"]>[0]) =>
      vrm.humanoid.getNormalizedBoneNode(name);
    let length = 0;
    for (const side of ["left", "right"] as const) {
      const upper = node(`${side}UpperArm`),
        lower = node(`${side}LowerArm`),
        hand = node(`${side}Hand`);
      if (upper && lower && hand) this.arms.push({ side, upper, lower, hand });
      const hip = node(`${side}UpperLeg`),
        knee = node(`${side}LowerLeg`),
        foot = node(`${side}Foot`);
      if (hip && knee && foot) {
        this.feet.push(foot);
        length += world(hip).distanceTo(world(knee)) + world(knee).distanceTo(world(foot));
      }
    }
    this.leg = length / 2;
    this.metre = legMetres / Math.max(0.001, this.leg);
  }

  apply(dt: number, action: Action) {
    const [left, right] = this.feet;
    if (!left || !right || this.leg < 0.001 || dt < 0.00001) return;
    const root = this.vrm.scene;
    const a = world(left),
      b = world(right);
    const centre = this.balance.centreOfMass();
    const heading = root.getWorldQuaternion(new Quaternion());
    const front = new Vector3(0, 0, 1).applyQuaternion(heading);
    const yaw = Math.atan2(front.x, front.z);
    const alpha = 1 - Math.exp(-12 * dt);
    if (this.last) {
      const velocity = centre
        .clone()
        .sub(this.last)
        .multiplyScalar(this.metre / dt);
      const dv = velocity.sub(this.velocity).multiplyScalar(alpha);
      this.velocity.add(dv);
      this.acceleration.lerp(dv.multiplyScalar(1 / dt).clampLength(0, 6), alpha);
      const angle = yaw - this.lastYaw;
      const speed = Math.atan2(Math.sin(angle), Math.cos(angle)) / dt;
      const change = alpha * (speed - this.yawSpeed);
      this.yawSpeed += change;
      this.yawAccel = damp(this.yawAccel, clamp(change / dt, -30, 30), 12, dt);
    }
    this.last = centre;
    this.lastYaw = yaw;

    // The board pushes back along +Z. The sliding component opposes the
    // stroke. Release the normal force as the chalk lifts between strokes.
    const prop = action.prop;
    const tool = new Vector3();
    const touching =
      prop && prop.kind !== "screen" ? prop.weight * (1 - smoothstep(prop.target.z, 0.05, 0.082)) : 0;
    this.pressure = damp(this.pressure, touching * (prop?.kind === "erase" ? 12 : 5), 16, dt);
    if (prop && this.lastTarget) {
      tool
        .copy(this.lastTarget)
        .sub(prop.target)
        .setZ(0)
        .multiplyScalar(this.metre / dt)
        .clampLength(0, 0.35)
        .multiplyScalar(this.pressure);
    }
    this.lastTarget = prop?.target.clone();
    tool.z = this.pressure;
    if (prop?.kind === "screen") tool.y = 9 * prop.grip;
    const normal = clamp(
      mass * (gravity + this.acceleration.y) - tool.y,
      0.55 * mass * gravity,
      1.5 * mass * gravity,
    );
    const shear = this.acceleration
      .clone()
      .multiplyScalar(mass)
      .sub(tool)
      .setY(0)
      .clampLength(0, 0.65 * normal);
    const height = Math.max(0.5 * this.leg, centre.y - (a.y + b.y) / 2);
    // Project the required pressure centre onto the line between the shoes.
    const supportLine = a.clone().sub(b).setY(0);
    const cop = centre.clone().addScaledVector(shear, -height / normal);
    if (prop) cop.addScaledVector(tool, (prop.target.y - centre.y) / normal);
    const fraction = clamp(cop.sub(b).dot(supportLine) / Math.max(0.0001, supportLine.lengthSq()), 0, 1);
    const [l, r] = action.contacts;
    const stepping = action.lateral || action.turning || action.moving;
    const single = stepping && l && r && l.planted !== r.planted;
    const planned = l && r && l.weight + r.weight > 0.001 ? l.weight / (l.weight + r.weight) : fraction;
    this.left = single
      ? Number(l.planted)
      : damp(this.left, stepping ? 0.8 * planned + 0.2 * fraction : fraction, 18, dt);
    const support = b.clone().lerp(a, this.left);
    const turn = Math.max(Number(!!action.turning), smoothstep(Math.abs(this.yawSpeed), 0.25, 2));
    const walk = action.moving && !action.lateral && !action.turning;
    const target = support.sub(centre).setY(0);
    // The authored step already moves the root from shoe to shoe. Transfer
    // gradually as the pressure centre changes, rather than pushing the
    // torso all the way back over the trailing ankle during single support.
    // Let the body travel past a planted foot. In particular never chase a
    // walking ankle forward/backward. Focus on lateral balance in free stance.
    if (walk) target.addScaledVector(front, -front.dot(target));
    target.multiplyScalar(action.lateral ? 0.15 : turn ? 0.24 : walk ? 0.045 : 0.16);
    target.addScaledVector(shear, (height / normal) * (stepping ? 0.035 : 0.04));
    target.addScaledVector(tool, (-0.85 * height) / normal).setY(0);
    if (!stepping) {
      const transfer = (this.left - 0.5) * 2;
      target.addScaledVector(supportLine, 0.16 * transfer);
    }
    const limit = this.leg * (action.lateral ? 0.028 : turn ? 0.041 : walk ? 0.01 : 0.03);
    target.clampLength(0, limit);
    const effort = Math.max(0, normal / (gravity * mass) - 1);
    target.y =
      -this.leg *
      (0.033 * effort +
        0.009 * turn * Math.abs(this.left - 0.5) * 2 +
        0.007 * (action.lateral ? 1 : 0) +
        (0.004 * this.pressure) / 12);
    const shift = this.pelvis.step(target, action.lateral ? 10 : stepping ? 13 : 10, dt);
    const yawMoment = this.balance.yawInertia(centre) * this.metre ** 2 * mass * this.yawAccel;
    const local = shift.clone().applyQuaternion(heading.clone().invert()).divideScalar(this.leg);
    // Approximate the torsional grip available at the supporting soles.
    // A pivot over one forefoot transmits less torque than two flat shoes.
    const gripRadius = 0.025 + 0.055 * 4 * this.left * (1 - this.left);
    const grip = 0.65 * normal * gripRadius;
    const twist = clamp(-clamp(yawMoment, -grip, grip) / 85 - this.yawSpeed * 0.021, -0.16, 0.16);
    const angles = new Vector3(
      clamp(local.z * (stepping ? 0.35 : 0.85) + this.pressure * 0.003, -0.075, 0.075),
      twist,
      clamp(-local.x * (stepping ? -0.38 : 1.45), -0.075, 0.075),
    );
    const lean = this.lean.step(angles, 15, dt);
    const spine = this.vrm.humanoid.getNormalizedBoneNode("spine");
    const head = this.vrm.humanoid.getNormalizedBoneNode("head");
    const writingArm = prop?.kind === "write" ? this.arms.find((arm) => arm.side === prop.side) : undefined;
    const anchor = writingArm && world(writingArm.hand);
    this.balance.translateWorld(shift);
    if (spine && spine.parent) {
      // Apply in the stage frame even on VRM0 rigs whose local Z points back.
      const rotation = new Quaternion()
        .setFromAxisAngle(up, lean.y)
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), lean.x))
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), lean.z));
      const frame = spine.parent.getWorldQuaternion(new Quaternion()).invert().multiply(heading);
      spine.quaternion.premultiply(frame.clone().multiply(rotation).multiply(frame.invert()));
      head?.rotateY(-lean.y * 0.72);
      head?.rotateZ(-lean.z * 0.55);
    }
    const shoulderNm: number[] = [];
    const trunkUp = spine ? up.clone().applyQuaternion(spine.getWorldQuaternion(new Quaternion())) : up;
    for (const { side, upper, lower, hand } of this.arms) {
      const origin = world(upper);
      const forearm = world(lower).sub(origin);
      // Estimate fabric take-up from upper-arm elevation relative to the trunk.
      // A bent elbow alone does not pull the shoulder seam taut.
      const raised = 1 + forearm.dot(trunkUp) / Math.max(1e-6, forearm.length());
      this.sleeveTension[side] = damp(this.sleeveTension[side], smoothstep(raised, 0.03, 0.92), 16, dt);
      const wrist = world(hand).sub(origin);
      const lever = forearm
        .multiplyScalar(0.022)
        .addScaledVector(wrist, 0.015)
        .multiplyScalar(this.metre * mass);
      const torque = lever.cross(this.acceleration.clone().addScaledVector(up, gravity));
      if (prop?.side === side) torque.sub(wrist.clone().multiplyScalar(this.metre).cross(tool));
      shoulderNm.push(torque.length());
      const pinned = side === action.pointing || prop?.side === side;
      const load = clamp(torque.length() / 24, 0, 1);
      // Heavier reaches take longer to settle. The wrist trails the elbow.
      for (const [i, bone] of [upper, lower, hand].entries()) {
        const last = this.lag.get(bone);
        if (last && !pinned) {
          const rate = (stepping ? 23 : action.speaking ? 14 : 18) / (1 + 0.42 * load + 0.14 * i);
          const distance = bone.quaternion.angleTo(last);
          bone.quaternion.slerp(last, Math.min(Math.exp(-rate * dt), 0.19 / Math.max(0.001, distance)));
        }
        this.lag.set(bone, bone.quaternion.clone());
      }
    }
    // The same two-segment IK used for legs also conserves the wrist's
    // world orientation. Keep the chalk tip on the original writing path.
    if (anchor && writingArm && prop && prop.weight > 0.01) {
      const { upper, lower, hand } = writingArm;
      solveLeg(root, upper, lower, hand, world(hand).lerp(anchor, prop.weight), 1, undefined, true);
    }
    this.report = {
      leftN: normal * this.left,
      rightN: normal * (1 - this.left),
      shearN: shear.length(),
      yawNm: yawMoment,
      toolN: tool.length(),
      shoulderNm,
      shift: shift.toArray(),
      lean: lean.toArray(),
      footError: Math.max(a.distanceTo(world(left)), b.distanceTo(world(right))),
    };
  }
}
