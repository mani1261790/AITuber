import { hasGnmPelvis, pelvicStep, rotatePelvis } from "./gnm-pelvis.ts";
import { MathUtils, Quaternion, Vector3, type Object3D } from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { TravelTurn } from "./stage-locomotion.ts";
import { solveLeg } from "./foot-contact.ts";
import { teacherForwardSign } from "./teacher-attention.ts";

const { smoothstep, lerp, clamp } = MathUtils;
const pitchAxis = new Vector3(1, 0, 0);
const yawAxis = new Vector3(0, 1, 0);
const rollAxis = new Vector3(0, 0, 1);

const position = (bone: Object3D) => bone.getWorldPosition(new Vector3());
const rotation = (bone: Object3D) => bone.getWorldQuaternion(new Quaternion());

/** Distances are in stage units. One step is half a cycle. */
export interface WalkPath {
  start: number;
  goal: number;
  x: number;
  firstSwing?: number;
  destinationYaw?: number;
  speed?: number;
  departure?: TravelTurn | undefined;
  arrival?: TravelTurn | undefined;
}

/** Keep already committed footprints when a lecture cue extends the journey. */
function footprints(path: WalkPath, legLength: number, previous?: Frame) {
  const distance = Math.abs(path.goal - path.start);
  const sameTrip =
    previous?.path.start === path.start &&
    Math.sign(path.goal - path.start) === Math.sign(previous.path.goal - previous.path.start);
  const turnSide = (p: WalkPath) => (p.arrival ? Math.sign(p.arrival.toYaw - p.arrival.fromYaw) : 0);
  if (sameTrip && previous.path.goal === path.goal && turnSide(path) === turnSide(previous.path))
    return previous.marks;
  const marks = sameTrip
    ? previous.marks.slice(0, Math.ceil(previous.progress + 0.5) + 1).filter((mark) => mark < distance)
    : [0];
  const start = marks.at(-1)!;
  // A moving departure needs a landing for each foot.
  const minSteps = path.departure && start === 0 ? 2 : 1;
  // Fit whole steps to the trip. Reserve shorter steps for accelerating
  // and braking so the middle of a crossing has a longer, unhurried stride.
  const turn = path.arrival;
  // The pelvis travels past the braking foot as the heel swings around.
  // Reserve this distance without making the reaching step itself longer.
  const reserve = turn ? Math.min(0.105 * legLength, 0.18 * (distance - start)) : 0;
  const remaining = distance - start - reserve;
  // Rounding a short trip down to two steps can force a lunge. Bound both
  // the initial count and the redistribution to the middle steps.
  const maxStride = legLength * 0.74;
  let count = Math.max(
    minSteps,
    Math.ceil(remaining / maxStride),
    Math.round(remaining / (legLength * 0.65)),
  );
  if (turn) {
    const inside = Math.sign(turn.toYaw - turn.fromYaw);
    const lead = path.firstSwing ?? Math.sign(path.goal - path.start);
    // Preserve the departure foot and alternate all the way to the pivot.
    if (((marks.length - 1 + count) % 2 === 1 ? lead : -lead) !== inside)
      count += count > minSteps && remaining / (count - 1) <= maxStride ? -1 : 1;
  }
  const ends = start === 0 ? 2 : 1;
  const reduction = count >= 3 ? Math.min(0.17, (count - remaining / maxStride) / ends) : 0;
  const departure = start === 0 ? reduction : 0;
  const stride = remaining / (count - ends * reduction);
  for (let i = 1; i < count; i++) marks.push(start + stride * (i - departure));
  marks.push(distance);
  return marks;
}

export type GaitSampler = (stride: number, progress: number, lead: number) => {
  height: number;
  advance?: number;
  leftLoad?: number;
  sway: number;
  foot: (contact: number, flight: number) => {
    pitch: number;
    flexion: number;
    swing: number;
    clearance: number;
  };
};

interface Frame {
  cycle?: ReturnType<GaitSampler>;
  cycleWeight: number;
  path: WalkPath;
  marks: number[];
  distance: number;
  progress: number;
  count: number;
  stride: number;
  amplitude: number;
  legLength: number;
  lead: number;
  direction: number;
  sway: number;
  advance: number;
  envelope: number;
  leftLoad: number;
  roll: number;
  twist: number;
  elbowSwing: number;
  wristSwing: number;
  lookAhead: number;
}

// Heel strike is half a step before the hip passes that foot. The rear
// shoe leaves .18 steps later. Load shares are a model, not measured forces.
export const doubleSupport = 0.18;
// Both feet are flat for a short interval at either end of a trip.
const endSupport = 0.05;
// Under acceleration the first few centimetres take longer than they
// would at cruising speed. Start the swing once weight is on the other leg.
const firstLift = 0.018;
const firstTransfer = 0.1;
export function supportTransfer(progress: number, count: number, lead: number) {
  const landing = Math.floor(progress + 0.5);
  const front = landing % 2 === 1 ? lead : -lead;
  const load = smoothstep(progress, landing - 0.5, landing - 0.5 + doubleSupport);
  const settle = smoothstep(progress, 0, endSupport) * smoothstep(count - progress, 0, endSupport);
  return 0.5 + 0.5 * front * (2 * load - 1) * settle;
}

export function walkFrame(path: WalkPath, legLength: number, previous?: Frame, sample?: GaitSampler): Frame {
  const marks = footprints(path, legLength, previous);
  const count = marks.length - 1;
  const distance = clamp(Math.abs(path.x - path.start), 0, marks[count]!);
  const index = Math.max(0, marks.findIndex((mark) => mark >= distance) - 1);
  const stride = marks[index + 1]! - marks[index]!;
  const progress = stride > 0 ? index + (distance - marks[index]!) / stride : 0;
  const previousStride = index > 0 ? marks[index]! - marks[index - 1]! : stride;
  const localStride = lerp(previousStride, stride, smoothstep(progress - index, 0, 1));
  const amplitude = Math.min(1, localStride / (legLength * 0.54));
  const envelope = amplitude * smoothstep(progress, 0, 0.45) * smoothstep(count - progress, 0, 0.5);
  // The inside leg leads out of the turn.
  const lead = path.firstSwing ?? Math.sign(path.goal - path.start);
  // Retain the authored first plant and the terminal forefoot pivot.
  const cycle = sample?.(localStride / legLength, progress, lead);
  const cycleWeight = cycle ? smoothstep(progress, 0.5, 1.35) * smoothstep(count - progress, 0.5, 1.35) : 0;
  // Approximate the lateral response to alternating foot pressure with
  // the first and third harmonics of a linear inverted pendulum. Express
  // gravity in leg lengths per second squared, independent of stage scale.
  const period = clamp(
    lerp(previousStride, stride, smoothstep(progress - index, 0, 1)) / Math.max(0.01, path.speed ?? 1.75),
    0.42,
    0.74,
  );
  const ratio = (Math.PI / period) ** 2 / 11.5;
  const phase = Math.PI * (progress - 0.5 - doubleSupport / 2);
  const sway = (4 / Math.PI) * (Math.sin(phase) / (1 + ratio) + Math.sin(3 * phase) / (3 * (1 + 9 * ratio)));
  // A small forward pulse across double support. Velocity peaks as
  // the rear foot finishes pushing and the new foot takes over braking.
  const advance = 0.008 * Math.sin(2 * phase) * envelope;
  const leftLoad = supportTransfer(progress, count, lead);
  const wave = (offset: number) => lead * Math.sin(Math.PI * (progress - offset)) * envelope;
  return {
    path,
    marks,
    distance,
    progress,
    count,
    stride,
    amplitude,
    legLength,
    lead,
    direction: Math.sign(path.goal - path.start),
    envelope,
    leftLoad: cycle?.leftLoad === undefined ? leftLoad : lerp(leftLoad, cycle.leftLoad, cycleWeight),
    ...(cycle && { cycle }),
    cycleWeight,
    sway: (cycle ? lerp(lead * sway, cycle.sway, cycleWeight) : lead * sway) * envelope,
    advance: cycle?.advance === undefined ? advance : lerp(advance, cycle.advance * envelope, cycleWeight),
    roll: wave(0.5),
    twist: wave(-0.04),
    elbowSwing: wave(0.07),
    wristSwing: wave(0.16),
    lookAhead: smoothstep(count - progress, 0.12, 1.55),
  };
}

/** Each footprint stays fixed from heel strike through toe-off. The first
 * and final swings cover only one step, from/to a two-foot stance. */
export function footStep(frame: Frame, side: number) {
  const { progress, count, marks, amplitude, lead } = frame;
  const parity = side === lead ? 1 : 0;
  // Plant number k lands when the pelvis is half a step behind it.
  // The opposite foot remains down for a further .18 steps.
  const previous = 2 * Math.floor((progress + 0.5 - parity) / 2) + parity;
  const next = previous + 2;
  const opening = !!frame.path.departure && previous === 0;
  const reach = opening ? smoothstep(marks[1]! / frame.legLength, 0.49, 0.73) : 0;
  const start = Math.max(
    frame.path.departure ? firstLift : endSupport,
    previous + 0.5 + (opening ? firstTransfer : doubleSupport),
  );
  const end = Math.min(count - endSupport, next - 0.5);
  const first = previous < 0,
    last = next > count;
  const closing = last && previous !== count && !!frame.path.arrival;
  const flight =
    previous === count
      ? 0
      : first && frame.path.departure
        ? clamp((Math.sqrt(progress) - Math.sqrt(start)) / (Math.sqrt(end) - Math.sqrt(start)), 0, 1)
        : closing
          ? clamp((arrivalTime(frame) - toeOff(frame)) / (0.92 - toeOff(frame)), 0, 1)
          : clamp((progress - start) / (end - start), 0, 1);
  const profile = frame.cycleWeight ? frame.cycle?.foot((progress - previous + 0.5) / (1 + doubleSupport), flight) : undefined;
  const swing = profile ? lerp(smoothstep(flight, 0, 1), profile.swing, frame.cycleWeight) : smoothstep(flight, 0, 1);
  const anchor = lerp(marks[Math.max(previous, 0)]!, marks[Math.min(next, count)]!, swing);
  const sinceStrike = progress - (previous - 0.5);
  const untilStrike = end - progress;
  const heel = previous > 0 ? 1 - smoothstep(sinceStrike, 0, 0.19) : 0;
  const landing = last ? 0 : smoothstep(-untilStrike, -0.32, 0);
  const push =
    // A long first step needs more plantar flexion to keep the trailing
    // knee from locking out as the pelvis moves past the loaded forefoot.
    opening
      ? smoothstep(progress, 0.055, lerp(0.56, 0.51, reach)) * (1 - smoothstep(swing, 0.04, 0.65))
      : closing && !first
        ? smoothstep(sinceStrike, 0.68, 1.08) * (1 - smoothstep(swing, 0.08, 0.6))
        : first
          ? 0
          : smoothstep(sinceStrike, 0.76, 1.27) * (1 - smoothstep(swing, 0.04, 0.65)) * (last ? 0.7 : 1);
  // Lift as the heel leaves the ground, before the horizontal swing
  // reaches speed. Do not ease the vertical motion a second time.
  const lift = Math.sin(Math.PI * flight) ** 1.4 * (first || last ? 0.7 : 1);
  const loading = smoothstep(sinceStrike, 0, 0.18) * (1 - smoothstep(sinceStrike, 0.18, 0.56));
  let load = side === 1 ? frame.leftLoad : 1 - frame.leftLoad;
  if (frame.path.departure && progress < 0.68) {
    const leadWeight =
      0.5 * (1 - smoothstep(progress, 0, firstLift)) + smoothstep(progress, 0.5, 0.5 + firstTransfer);
    load = side === lead ? leadWeight : 1 - leadWeight;
  }
  if (frame.path.arrival && progress >= count - 0.5) {
    const time = arrivalTime(frame);
    const support = smoothstep(time, 0, toeOff(frame)) - 0.5 * smoothstep(time, 0.92, 1);
    load = previous === count ? support : 1 - support;
  }
  const flexion = 8 + 12 * loading * load + 4 * (1 - smoothstep(sinceStrike, 0, 0.18)) + 4 * landing;
  const pitch = (opening ? lerp(0.48, 0.705, reach) : 0.48) * push - 0.15 * (heel + landing);
  const bend = MathUtils.degToRad(flexion);
  return {
    load,
    pivot: (!!frame.path.arrival && previous === count) || (!!opening && flight === 0),
    forward: anchor - frame.distance,
    pitch: amplitude * (profile ? lerp(pitch, profile.pitch, frame.cycleWeight) : pitch),
    clearance: profile ? lerp(amplitude * 0.043 * lift, amplitude * profile.clearance, frame.cycleWeight) : amplitude * 0.043 * lift,
    planted: flight === 0 || flight === 1,
    swing,
    flexion: profile ? lerp(bend, profile.flexion, frame.cycleWeight) : bend,
  };
}

// Zero at the last heel strike, one when both feet are in stance.
function arrivalTime(frame: Frame) {
  return 1 - Math.sqrt(Math.max(0, 2 * (frame.count - frame.progress)));
}

// On a long braking step the back leg reaches its extension limit sooner.
function toeOff(frame: Frame) {
  return lerp(0.12, 0.055, smoothstep(frame.stride / frame.legLength, 0.58, 0.8));
}

type Leg = {
  upper: Object3D;
  lower: Object3D;
  foot: Object3D;
  side: number;
  thigh: number;
  shin: number;
  rest: Quaternion;
  ankle: Vector3;
  sole: Vector3[];
  forefoot: Vector3;
  stance: Vector3;
  stanceRotation: Quaternion;
};

/** Use the avatar's measured sole in the stage frame, including the VRM0
 * orientation wrapper. Roll about the rear or front contact, not the ankle. */
function ankleOffset(sole: Vector3[], pitch: number) {
  const sin = Math.sin(pitch),
    cos = Math.cos(pitch);
  let height = Infinity,
    pivot = sole[0]!;
  for (const p of sole) {
    height = Math.min(height, p.y * cos - p.z * sin);
    if (p.y - p.z * Math.sign(pitch) * 0.25 < pivot.y - pivot.z * Math.sign(pitch) * 0.25) pivot = p;
  }
  return { height: -height, forward: pivot.z * (1 - cos) - pivot.y * sin };
}

/** The hip sockets, leg segment lengths and neutral shoe orientations must be
 * captured in the reference pose, before the idle clip narrows the stance. */
export class WalkingGait {
  private legs: Leg[] = [];
  private hips: Object3D | null;
  private restHips: Vector3;
  private startHips = new Vector3();
  private legLength = 0;
  private floor = 0;
  private scale: number;
  private previous: Frame | undefined;
  support: ReturnType<typeof footStep>[] = [];
  constructor(private vrm: VRM, private sample?: GaitSampler) {
    const root = vrm.scene;
    root.updateMatrixWorld(true);
    this.scale = Math.abs(root.getWorldScale(new Vector3()).x);
    this.hips = vrm.humanoid.getNormalizedBoneNode("hips");
    this.restHips = this.hips?.position.clone() ?? new Vector3();
    for (const side of ["left", "right"] as const) {
      const upper = vrm.humanoid.getNormalizedBoneNode(`${side}UpperLeg`);
      const lower = vrm.humanoid.getNormalizedBoneNode(`${side}LowerLeg`);
      const foot = vrm.humanoid.getNormalizedBoneNode(`${side}Foot`);
      if (!upper || !lower || !foot) continue;
      const thigh = position(upper).distanceTo(position(lower));
      const shin = position(lower).distanceTo(position(foot));
      const ankle = root.worldToLocal(position(foot)).multiplyScalar(this.scale);
      const rest = rotation(root).invert().multiply(rotation(foot));
      this.legs.push({
        upper,
        lower,
        foot,
        side: side === "left" ? 1 : -1,
        thigh,
        shin,
        ankle,
        rest,
        sole: [],
        forefoot: new Vector3(),
        stance: ankle.clone(),
        stanceRotation: new Quaternion(),
      });
      this.legLength += (thigh + shin) / 2;
    }
  }

  calibrate(points: Vector3[][]) {
    this.legs.forEach((leg, i) => {
      // Calibration is after the idle clip narrows the stance. Recover
      // the actual ankle placement and shoe toe-in for the end of the arc.
      const root = this.vrm.scene;
      leg.stance = root.worldToLocal(position(leg.foot)).multiplyScalar(this.scale);
      leg.stanceRotation = rotation(root)
        .invert()
        .multiply(rotation(leg.foot))
        .multiply(leg.rest.clone().invert());
      leg.sole = (points[i] ?? []).map((p) =>
        leg.foot.worldToLocal(p.clone()).multiplyScalar(this.scale).applyQuaternion(leg.rest),
      );
    });
    if (this.legs.length !== 2 || this.legs.some((leg) => !leg.sole.length)) return;
    // Cache the contact under the forefoot for both push-off and arrival.
    for (const leg of this.legs)
      leg.forefoot = leg.sole.reduce((a, b) => (a.y - 0.22 * a.z < b.y - 0.22 * b.z ? a : b));
    this.floor = Math.min(...this.legs.map((leg) => leg.ankle.y - ankleOffset(leg.sole, 0).height));
  }

  frame(path?: WalkPath) {
    this.support = [];
    if (
      !path ||
      !this.hips ||
      this.legs.length !== 2 ||
      this.legs.some((l) => !l.sole.length) ||
      this.legLength < 0.001 ||
      Math.abs(path.goal - path.start) < 0.001
    ) {
      this.previous = undefined;
      return null;
    }
    // Sample before the mixer runs. A teacher may have been leaning
    // towards a point or standing on one leg when the cue arrived.
    if (path.departure && (!this.previous?.path.departure || path.start !== this.previous.path.start)) {
      this.startHips.copy(this.hips.position);
    }
    this.previous = walkFrame(path, this.legLength, this.previous, this.sample);
    return this.previous;
  }

  // Work backwards from the ordinary first two footprints. The inside
  // leg steps directly from stance. The other foot pushes through its
  // forefoot, then catches up during the second swing.
  private depart(
    frame: Frame,
    turn: TravelTurn,
    target: {
      leg: Leg;
      step: ReturnType<typeof footStep>;
      goal: Vector3;
      orientation: Quaternion;
      kneeHeading: Quaternion | undefined;
    },
  ) {
    const { leg, step } = target;
    const leading = leg.side === frame.lead;
    if (frame.progress >= (leading ? 0.5 : 1.5)) return;
    const from = new Quaternion().setFromAxisAngle(yawAxis, turn.fromYaw);
    const to = new Quaternion().setFromAxisAngle(yawAxis, turn.toYaw);
    const start = leg.stance.clone().applyQuaternion(from);
    const shoe = from.multiply(leg.stanceRotation);
    const foot = shoe.clone();
    if (!leading) {
      // Open the supporting shoe partially before leaving the floor.
      const toe = leg.forefoot;
      foot.slerp(to, 0.46 * smoothstep(frame.progress, 0.075, 0.55));
      foot.multiply(new Quaternion().setFromAxisAngle(pitchAxis, step.pitch));
      start.add(toe.clone().applyQuaternion(shoe)).sub(toe.clone().applyQuaternion(foot));
    }
    // The ordinary ankle target already contains the swing interpolation
    // and clearance. Replace just its initial footprint in world space.
    const regular = new Vector3(
      0.67 * leg.ankle.x,
      0,
      leg.ankle.z + ankleOffset(leg.sole, step.pitch).forward,
    ).applyQuaternion(to);
    const delta = start.sub(regular);
    delta.y = 0;
    target.goal.addScaledVector(delta, 1 - step.swing);
    const facing = foot.clone().slerp(to, step.swing);
    target.kneeHeading = rotation(this.vrm.scene).slerp(facing, 0.56 * (1 - smoothstep(step.swing, 0.8, 1)));
    target.orientation.copy(foot.multiply(leg.rest).slerp(target.orientation, step.swing));
  }

  private arrivalShoe(frame: Frame, leg: Leg, step: ReturnType<typeof footStep>, turn: TravelTurn) {
    const inside = Math.sign(turn.toYaw - turn.fromYaw);
    const pivot = inside === leg.side;
    const time = arrivalTime(frame);
    const from =
      turn.progress === 0 && !frame.path.departure
        ? rotation(this.vrm.scene)
        : new Quaternion().setFromAxisAngle(yawAxis, turn.fromYaw);
    const to = new Quaternion().setFromAxisAngle(yawAxis, turn.toYaw);
    const finish = to.clone().multiply(leg.stanceRotation);
    const final = leg.stance.clone().applyQuaternion(to);
    final.x += frame.path.goal - frame.path.x;
    const start = new Vector3(0.67 * leg.ankle.x, 0, leg.ankle.z + step.forward).applyQuaternion(from);
    // step.forward already includes the swing interpolation. Only add
    // the difference between the old and new landing places.
    const oldEnd = new Vector3(0.67 * leg.ankle.x, 0, leg.ankle.z).applyQuaternion(from);
    oldEnd.x += frame.path.goal - frame.path.x;
    const heading = from.clone();
    let pitch = step.pitch;
    if (pivot && frame.progress >= frame.count - 1.32) {
      const plant = frame.progress >= frame.count - 0.5 ? 1 : step.swing;
      const swivel = smoothstep(time, 0.22, 0.86);
      // Open the leading foot in flight, then unload the heel and keep
      // the forefoot fixed in world space. The ankle travels on an arc.
      heading.slerp(finish, plant * (0.37 + 0.63 * swivel));
      const toe = leg.forefoot;
      const lift = 0.155 * smoothstep(time, 0.18, 0.36) * (1 - smoothstep(time, 0.68, 0.94));
      const rolled = toe.clone().applyAxisAngle(pitchAxis, lift).applyQuaternion(heading);
      const ankle = final.add(toe.clone().applyQuaternion(finish)).sub(rolled);
      start.addScaledVector(ankle.sub(oldEnd), plant);
      pitch += lift;
    } else if (!pivot && time >= toeOff(frame)) {
      const swing = step.swing;
      heading.slerp(finish, smoothstep(swing, 0.34, 1));
      // Round the supporting shoe, keeping the trailing toe clear of it.
      start.addScaledVector(final.sub(oldEnd), swing);
      const arc = smoothstep(swing, 0.02, 0.55) * (1 - smoothstep(swing, 0.65, 1));
      start.z += frame.direction * inside * this.legLength * 0.235 * arc;
      start.x +=
        frame.direction *
        frame.stride *
        0.25 *
        smoothstep(swing, 0.18, 0.73) *
        (1 - smoothstep(swing, 0.73, 1));
    }
    // Heel contact during landing and rear-foot push-off are rolls,
    // separate from the fixed forefoot used by the swivel above.
    const shoe = ankleOffset(leg.sole, pitch);
    start.add(new Vector3(0, 0, ankleOffset(leg.sole, step.pitch).forward).applyQuaternion(heading));
    start.y = this.floor + shoe.height + this.legLength * step.clearance;
    // Let the knee follow the shoe as it opens. The unloaded leg can
    // trail the pelvis, while the loaded knee stays closer to the toes.
    const kneeHeading = rotation(this.vrm.scene).slerp(heading, lerp(0.32, 0.72, step.load));
    return {
      goal: start.add(position(this.vrm.scene)),
      kneeHeading,
      orientation: heading.multiply(new Quaternion().setFromAxisAngle(pitchAxis, pitch)).multiply(leg.rest),
    };
  }

  upperBody(frame: Frame, weight: number) {
    const sign = teacherForwardSign(this.vrm);
    if (frame.path.arrival) weight *= 1 - smoothstep(arrivalTime(frame), 0.25, 1);
    // Oppose the pelvis gradually up the spine. Leave audience gaze independent.
    for (const [name, share] of [
      ["spine", 0.4],
      ["chest", 0.4],
      ["upperChest", 0.2],
    ] as const) {
      const bone = this.vrm.humanoid.getNormalizedBoneNode(name);
      bone?.rotateY(0.145 * frame.twist * weight * share);
      bone?.rotateZ(-sign * 0.027 * frame.roll * weight * share);
    }
    // Short accelerating and braking strides need less counter-swing.
    // Retain the chest rotation that keeps the class in view.
    const drive = smoothstep(frame.path.speed ?? 1.75, 0.1, 1.7);
    for (const side of ["left", "right"] as const) {
      const lateral = side === "left" ? 1 : -1;
      const swing = frame.twist * lateral * drive;
      const shoulder = this.vrm.humanoid.getNormalizedBoneNode(`${side}Shoulder`);
      shoulder?.rotateY(0.035 * frame.twist * drive * weight);
      const upper = this.vrm.humanoid.getNormalizedBoneNode(`${side}UpperArm`);
      const lower = this.vrm.humanoid.getNormalizedBoneNode(`${side}LowerArm`);
      // Swing from the shoulder, letting the elbow open on the backswing.
      // Leave room for the sleeves and keep a trace of the resting pose.
      // The chest turns towards the class, setting the nearer shoulder back.
      const shoulderBias = 0.13 * lateral * frame.direction * (1 - 0.55 * frame.lookAhead);
      const arm = new Quaternion()
        .setFromAxisAngle(pitchAxis, sign * (0.035 + 0.14 * swing + shoulderBias))
        .multiply(new Quaternion().setFromAxisAngle(rollAxis, -sign * lateral * 1.32));
      const elbow = new Quaternion().setFromAxisAngle(
        yawAxis,
        -lateral * (0.32 - 0.075 * lateral * frame.elbowSwing * drive),
      );
      upper?.quaternion.slerp(arm, 0.88 * weight);
      lower?.quaternion.slerp(elbow, 0.88 * weight);
      // Let the hanging hand trail the elbow a little at each reversal.
      const hand = this.vrm.humanoid.getNormalizedBoneNode(`${side}Hand`);
      const wrist = new Quaternion().setFromAxisAngle(yawAxis, lateral * 0.09 - 0.045 * frame.wristSwing);
      hand?.quaternion.slerp(wrist, 0.8 * weight * drive);
    }
  }

  apply(frame: Frame, weight: number) {
    const hips = this.hips!;
    const root = this.vrm.scene;
    const sign = teacherForwardSign(this.vrm);
    const saved =
      weight < 1
        ? [hips, ...this.legs.flatMap((l) => [l.upper, l.lower, l.foot])].map((bone) => ({
            bone,
            q: bone.quaternion.clone(),
            p: bone.position.clone(),
          }))
        : [];
    hips.position.copy(this.restHips);
    if (frame.path.departure)
      hips.position.lerp(this.startHips, 1 - smoothstep(frame.path.departure.progress, 0, 0.34));
    const halfWidth = (Math.abs(this.legs[0]!.ankle.x - this.legs[1]!.ankle.x) * 0.67) / 2;
    hips.position.x += (sign * Math.min(halfWidth, 0.09 * this.legLength) * frame.sway) / this.scale;
    hips.position.z += (sign * this.legLength * frame.advance) / this.scale;
    hips.rotation.set(0, -0.079 * frame.twist, sign * 0.051 * frame.roll, "YXZ");
    if (hasGnmPelvis(this.vrm)) {
      const [pitch, yaw, roll] = pelvicStep(frame.progress, frame.envelope, frame.leftLoad, frame.roll);
      rotatePelvis(this.vrm, hips, pitch, yaw, roll, weight);
    }
    const heading = rotation(root);
    if (frame.path.arrival) {
      // Shift into the turn as the rear shoe unloads, then centre the
      // pelvis between the ankles as double support resumes.
      const time = arrivalTime(frame);
      const inside = Math.sign(frame.path.arrival.toYaw - frame.path.arrival.fromYaw);
      const shift = smoothstep(time, 0, 0.42) * (1 - smoothstep(time, 0.55, 0.97));
      const lateral = new Vector3(0, 0, -inside * frame.direction * halfWidth * 0.52 * shift);
      hips.position.addScaledVector(lateral.applyQuaternion(heading.clone().invert()), sign / this.scale);
    }
    const departure = frame.path.departure;
    const travel =
      departure && departure.progress < 1
        ? new Quaternion().setFromAxisAngle(yawAxis, departure.toYaw)
        : heading;
    if (departure) {
      const transfer =
        smoothstep(departure.progress, 0, 0.29) * (1 - smoothstep(frame.progress, 0.035, 0.39));
      const shift = new Vector3(-frame.direction * halfWidth * 0.44 * transfer, 0, 0);
      hips.position.addScaledVector(shift.applyQuaternion(heading.clone().invert()), sign / this.scale);
    }
    const targets = this.legs
      .map((leg) => {
        const step = footStep(frame, leg.side);
        this.support.push(step);
        if (frame.path.arrival && (frame.path.arrival.progress > 0 || frame.progress >= frame.count - 1.32)) {
          return { leg, step, ...this.arrivalShoe(frame, leg, step, frame.path.arrival) };
        }
        const shoe = ankleOffset(leg.sole, step.pitch);
        const goal = new Vector3(
          leg.ankle.x * 0.67,
          this.floor + shoe.height + this.legLength * step.clearance,
          leg.ankle.z + step.forward + shoe.forward,
        );
        goal.applyQuaternion(travel).add(position(root));
        const orientation = travel
          .clone()
          .multiply(new Quaternion().setFromAxisAngle(pitchAxis, step.pitch))
          .multiply(leg.rest);
        return { leg, goal, orientation, step, kneeHeading: undefined };
      })
      .map((target) => {
        if (departure) this.depart(frame, departure, target);
        const { leg, goal, orientation, step, kneeHeading } = target;
        // Limit the height by both legs, including double support. Solve after
        // rotating the pelvis, since the hip centres have already moved.
        const hip = position(leg.upper);
        const { thigh: a, shin: b } = leg;
        const reachSq = a * a + b * b + 2 * a * b * Math.cos(step.flexion);
        const vertical = Math.sqrt(Math.max(0, reachSq - (hip.x - goal.x) ** 2 - (hip.z - goal.z) ** 2));
        return { leg, goal, orientation, kneeHeading, dy: goal.y + vertical - hip.y };
      });
    // A rounded minimum avoids a sharp change in vertical speed as the
    // incoming heel takes over from the other foot. Never exceed either reach.
    const left = targets[0]!.dy,
      right = targets[1]!.dy;
    const reachLimit = (left + right - Math.hypot(left - right, 0.012 * this.legLength)) * 0.5;
    // Carry the pelvis through double support on one continuous arc. Using
    // the reach limit alone produces a second dip as the front shoe flattens.
    const transfer = Math.sin(Math.PI * (frame.progress - doubleSupport / 2)) ** 2 * frame.envelope;
    const depth =
      0.03 *
      (frame.stride / (this.legLength * 0.67)) ** 2 *
      (frame.path.arrival ? 1 - 0.47 * smoothstep(frame.progress, frame.count - 1, frame.count - 0.55) : 1);
    const settle = frame.path.arrival ? smoothstep(arrivalTime(frame), 0.72, 1) : 0;
    const lower = departure ? smoothstep(departure.progress, 0, 0.38) : 1;
    const baseArc = -this.legLength * (0.006 * (lower - settle) + depth * transfer);
    const arc = frame.cycle ? lerp(baseArc, this.legLength * frame.cycle.height, frame.cycleWeight) : baseArc;
    const dy = (reachLimit + arc - Math.hypot(reachLimit - arc, 0.009 * this.legLength)) * 0.5;
    hips.position.y += dy / this.scale;
    for (const { leg, goal, orientation, kneeHeading } of targets) {
      leg.upper.quaternion.identity();
      leg.lower.quaternion.identity();
      solveLeg(root, leg.upper, leg.lower, leg.foot, goal, 0, kneeHeading);
      leg.foot.quaternion.copy(rotation(leg.foot.parent!).invert().multiply(orientation));
    }
    for (const { bone, q, p } of saved) {
      bone.quaternion.slerp(q, 1 - weight);
      bone.position.lerp(p, 1 - weight);
    }
  }
}
