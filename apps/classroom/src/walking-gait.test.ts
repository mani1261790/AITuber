import type { VRM } from "@pixiv/three-vrm";
import { Bone, Group, Vector3 } from "three";
import { expect, it } from "vitest";
import { forceGait, gnmGait } from "./gnm-gait.ts";
import { BodyBalance, reachShoulder } from "./body-balance.ts";
import { WalkingGait, footStep, walkFrame, supportTransfer } from "./walking-gait.ts";
import { TurningStance, turnProgress } from "./turning-stance.ts";
import { StageLocomotion } from "./stage-locomotion.ts";

it("alternates heel strike, flat support and toe-off half a cycle apart", () => {
  const path = { start: 0, goal: 5.6, x: 0 };
  const { marks } = walkFrame(path, 1);
  const frame = (step: number) => {
    const index = Math.floor(step);
    const x = marks[index]! + (step - index) * (marks[index + 1]! - marks[index]!);
    return walkFrame({ ...path, x }, 1);
  };
  const left = (step: number) => footStep(frame(step), 1);
  expect(left(2.5).pitch).toBeLessThan(0);
  expect(left(3).pitch).toBe(0);
  expect(left(3.5).pitch).toBeGreaterThan(0);
  expect(left(2.68).flexion).toBeGreaterThan(left(2.5).flexion);
  for (let i = 0; i < 200; i++) {
    const step = 2 + i / 100,
      a = left(step),
      b = footStep(frame(step + 1), -1);
    expect(a.pitch).toBeCloseTo(b.pitch, 8);
    expect(a.forward).toBeCloseTo(b.forward, 8);
    expect(a.clearance).toBeCloseTo(b.clearance, 8);
    if (a.planted) expect(a.forward + frame(step).distance).toBeCloseTo(marks[3]!, 8);
    else expect(footStep(frame(step), -1).planted).toBe(true);
  }
});

it("lengthens the middle steps, then turns attention back to the class before stopping", () => {
  for (const [start, goal] of [
    [1.95, -4.2],
    [-4.2, 1.95],
  ] as const) {
    const path = { start, goal, x: start };
    const { marks, count } = walkFrame(path, 1.64);
    const strides = marks.slice(1).map((mark, i) => mark - marks[i]!);
    expect(count).toBe(6);
    expect(strides[0]).toBeLessThan(strides[1]!);
    expect(strides.at(-1)).toBeCloseTo(strides[0]!);
    expect(strides[2]).toBeGreaterThan(1);
    expect(marks[count]).toBeCloseTo(Math.abs(goal - start));
    const attention = (t: number) => walkFrame({ ...path, x: start + (goal - start) * t }, 1.64).lookAhead;
    expect(attention(0.5)).toBe(1);
    expect(attention(0.9)).toBeGreaterThan(0);
    expect(attention(0.9)).toBeLessThan(1);
    expect(attention(1)).toBe(0);
  }
});

it("limits the longest step on a short trip to the centre or board", () => {
  for (const goal of [0.3, 1.4, 2.6, 3.42, 3.55]) {
    for (const length of [1.2, 1.64, 2]) {
      const { marks } = walkFrame({ start: 0, goal, x: 0 }, length);
      for (let i = 1; i < marks.length; i++) {
        expect(marks[i]! - marks[i - 1]!).toBeLessThanOrEqual(0.74 * length + 1e-8);
      }
      expect(marks.at(-1)).toBeCloseTo(goal);
    }
  }
});

it("keeps the current support and swing when the destination moves farther away", () => {
  const path = { start: 1.95, goal: -0.65, x: 0.8 };
  const before = walkFrame(path, 1.64);
  const after = walkFrame({ ...path, goal: -4.2 }, 1.64, before);
  for (const side of [1, -1]) expect(footStep(after, side)).toEqual(footStep(before, side));
  expect(after.marks.at(-1)).toBeCloseTo(6.15);
});

it("ends full strides balanced and facing the requested direction", () => {
  for (const fps of [30, 60, 120])
    for (const goal of [-6.15, 2.6, 3.42]) {
      const stage = new StageLocomotion(0, 0);
      let last;
      for (let i = 0; i < fps * 10; i++) {
        stage.update(1 / fps, goal, 0, 1.4, 1.4);
        if (stage.walkPath) last = walkFrame(stage.walkPath, 1.64);
        else if (last) break;
      }
      expect(stage.phase).toBe("idle");
      expect(last?.path.x).toBe(goal);
      for (const side of [1, -1]) {
        const foot = footStep(last!, side);
        expect(foot.load).toBeCloseTo(0.5);
        expect(foot.forward).toBeCloseTo(0);
        expect(foot.pitch).toBeCloseTo(0);
        expect(foot.clearance).toBeCloseTo(0);
        expect(foot.planted).toBe(true);
      }
    }
});

function rig(version: "0" | "1", scale: number, heading: number) {
  const scene = new Group(),
    wrapper = new Group(),
    hips = new Bone();
  const sign = version === "0" ? -1 : 1;
  scene.scale.setScalar(scale);
  scene.rotation.y = (heading * Math.PI) / 2;
  wrapper.rotation.y = version === "0" ? Math.PI : 0;
  scene.add(wrapper);
  wrapper.add(hips);
  hips.position.y = 1.1;
  const nodes: Record<string, Bone> = { hips };
  const legs = ["left", "right"].map((side, i) => {
    const upper = new Bone(),
      lower = new Bone(),
      foot = new Bone();
    hips.add(upper);
    upper.add(lower);
    lower.add(foot);
    upper.position.set((i === 0 ? 1 : -1) * sign * 0.1, 0, 0);
    lower.position.y = -0.46;
    foot.position.y = -0.54;
    nodes[`${side}UpperLeg`] = upper;
    nodes[`${side}LowerLeg`] = lower;
    nodes[`${side}Foot`] = foot;
    const contacts = () => [-0.06, 0.15].map((z) => foot.localToWorld(new Vector3(0, -0.1, z * sign)));
    return { upper, lower, foot, contacts };
  });
  const vrm = {
    scene,
    meta: { metaVersion: version },
    humanoid: { getNormalizedBoneNode: (name: string) => nodes[name] ?? null },
  } as unknown as VRM;
  return { gait: new WalkingGait(vrm), legs, scene, hips, vrm, nodes };
}

it("changes mid-swing while preserving the footprint plan and contact schedule", () => {
  for (const direction of [-1, 1]) {
    let delta = 0;
    for (let i = 0; i <= 300; i++) {
      const path = { start: 0, goal: direction * 6.15, x: direction * 6.15 * i / 300 };
      const base = walkFrame(path, 1.64);
      const trial = walkFrame(path, 1.64, undefined, gnmGait);
      expect(trial.marks).toEqual(base.marks);
      expect(trial.leftLoad).toBe(base.leftLoad);
      for (const side of [-1, 1]) {
        const a = footStep(base, side), b = footStep(trial, side);
        expect(b.planted).toBe(a.planted);
        if (b.planted) expect(b.forward).toBeCloseTo(a.forward, 7);
        if (i === 0 || i === 300) expect(b).toEqual(a);
        delta = Math.max(delta, Math.abs(a.clearance - b.clearance));
      }
    }
    expect(delta).toBeGreaterThan(0.005);
  }
});

it("keeps the GNM pelvis continuous at heel strike and alternates sides", () => {
  for (const stride of [0.35, 0.42, 0.5, 0.56, 0.61, 0.68, 0.74]) {
    for (let i = 0; i < 40; i++) {
      const phase = 1.5 + i / 40;
      const a = gnmGait(stride, phase, 1);
      const b = gnmGait(stride, phase + 1, 1);
      expect(b.sway).toBeCloseTo(-a.sway, 6);
      expect(b.height).toBeCloseTo(a.height, 6);
      expect(Math.abs(a.height - gnmGait(stride, phase - 1 / 40, 1).height)).toBeLessThan(0.005);
    }
  }
});

it("lowers the swing, keeps the same strikes and transfers load only on planted shoes", () => {
  for (const direction of [-1, 1]) {
    let peak = 0, basePeak = 0, loadDelta = 0;
    for (let i = 0; i <= 400; i++) {
      const path = { start: 0, goal: direction * 6.15, x: direction * 6.15 * i / 400 };
      const a = walkFrame(path, 1.64, undefined, gnmGait);
      const b = walkFrame(path, 1.64, undefined, forceGait);
      expect(b.marks).toEqual(a.marks);
      expect(b.leftLoad).toBeGreaterThanOrEqual(0);
      expect(b.leftLoad).toBeLessThanOrEqual(1);
      loadDelta = Math.max(loadDelta, Math.abs(a.leftLoad - b.leftLoad));
      for (const side of [-1, 1]) {
        const old = footStep(a, side), foot = footStep(b, side);
        expect(foot.planted).toBe(old.planted);
        if (foot.planted) expect(foot.forward).toBeCloseTo(old.forward, 7);
        if (!foot.planted && b.cycleWeight === 1) expect(foot.load).toBeCloseTo(0, 6);
        if (b.cycleWeight === 0) expect(foot).toEqual(old);
        expect(foot.clearance).toBeGreaterThanOrEqual(0);
        peak = Math.max(peak, foot.clearance);
        basePeak = Math.max(basePeak, old.clearance);
      }
    }
    expect(peak / basePeak).toBeGreaterThan(.74);
    expect(peak / basePeak).toBeLessThan(.86);
    expect(loadDelta).toBeGreaterThan(.01);
  }
});

it.each(["current", "gnm", "forces"])("holds the same shoe point through heel and forefoot rolls on scaled VRM0 and VRM1 rigs (%s)", (mode) => {
  for (const version of ["0", "1"] as const)
    for (const direction of [-1, 1]) {
      const scale = version === "0" ? 1.65 : 1;
      const { gait: current, vrm, legs, scene } = rig(version, scale, direction);
      const gait = mode === "current" ? current : new WalkingGait(vrm, mode === "gnm" ? gnmGait : forceGait);
      const path = { start: 0, goal: direction * 3.36 * scale, x: 0 };
      expect(gait.frame(path)).toBeNull();
      gait.calibrate(legs.map((l) => l.contacts()));
      let previous: Vector3[][] = [];
      let samples = 0;
      for (let i = 0; i <= 180; i++) {
        scene.position.x = (path.goal * i) / 180;
        const frame = gait.frame({ ...path, x: scene.position.x })!;
        gait.apply(frame, 1);
        const contacts = legs.map((l) => l.contacts());
        expect(Math.min(...contacts.flat().map((p) => p.y))).toBeCloseTo(0, 6);
        contacts.forEach((points, index) => {
          for (const [j, p] of points.entries()) {
            const old = previous[index]?.[j];
            if (old && Math.max(old.y, p.y) < 1e-6) {
              expect(p.distanceTo(old)).toBeLessThan(1e-6);
              samples++;
            }
          }
          const { upper, lower, foot } = legs[index]!;
          const knee = lower.getWorldPosition(new Vector3());
          expect(knee.distanceTo(upper.getWorldPosition(new Vector3()))).toBeCloseTo(0.46 * scale);
          expect(knee.distanceTo(foot.getWorldPosition(new Vector3()))).toBeCloseTo(0.54 * scale);
        });
        previous = contacts;
      }
      expect(samples).toBeGreaterThan(180);
    }
});

it("swivels over a fixed forefoot as the opposite shoe clears the floor on either approach", () => {
  for (const version of ["0", "1"] as const)
    for (const fps of [30, 60, 120])
      for (const direction of [-1, 1])
        for (const yaw of [-direction * 0.26, Math.PI]) {
          const { gait, legs, scene } = rig(version, 1.65, 0);
          gait.calibrate(legs.map((l) => l.contacts()));
          const stage = new StageLocomotion(0, 0);
          let fixed: Vector3 | undefined, firstHeel: Vector3 | undefined;
          let samples = 0,
            heelTravel = 0;
          for (let i = 0; i < fps * 8; i++) {
            stage.update(1 / fps, direction * 4, yaw, 1.22, 1.22);
            if (stage.phase === "idle") break;
            if (stage.phase !== "walk") continue;
            const path = stage.walkPath!;
            scene.position.x = stage.x;
            scene.rotation.y = stage.yaw;
            const frame = gait.frame(path)!;
            gait.apply(frame, 1);
            const turn = path.arrival!;
            const index = turn.toYaw > turn.fromYaw ? 0 : 1;
            const [heel, toe] = legs[index]!.contacts() as [Vector3, Vector3];
            const other = legs[1 - index]!.contacts();
            expect(gait.support[0]!.load + gait.support[1]!.load).toBeCloseTo(1);
            if (turn.progress < 0.25 || Math.min(...other.map((p) => p.y)) < 0.001 || heel.y < 0.008)
              continue;
            expect(gait.support[index]!.load).toBeCloseTo(1);
            expect(toe.y).toBeCloseTo(0, 6);
            fixed ??= toe;
            firstHeel ??= heel;
            expect(toe.distanceTo(fixed)).toBeLessThan(1e-5);
            heelTravel = Math.max(heelTravel, heel.distanceTo(firstHeel));
            samples++;
          }
          expect(samples).toBeGreaterThan(fps * 0.2);
          expect(heelTravel).toBeGreaterThan(0.18);
        }
});

it("steps out with the inside leg while the opposite forefoot stays fixed", () => {
  for (const version of ["0", "1"] as const)
    for (const fps of [30, 60, 120])
      for (const sign of [-1, 1])
        for (const yaw of [0, Math.PI]) {
          const { scene, gait, legs } = rig(version, 1.65, 0);
          gait.calibrate(legs.map((l) => l.contacts()));
          const stage = new StageLocomotion(0, yaw);
          scene.rotation.y = yaw;
          const lead = sign * Math.cos(yaw) > 0 ? 0 : 1;
          const rear = 1 - lead;
          const toe = legs[rear]!.contacts()[1]!;
          let previous = legs[lead]!.foot.getWorldPosition(new Vector3());
          let rotating = 0,
            landed = false,
            pushed = false;
          for (let i = 0; i < fps * 2; i++) {
            stage.update(1 / fps, sign * 4, -sign * 0.26, 1.22, 1.22, turnProgress);
            scene.position.x = stage.x;
            scene.rotation.y = stage.yaw;
            const frame = gait.frame(stage.walkPath)!;
            if (frame.progress > 1.2) break;
            gait.apply(frame, 1);
            const foot = legs[lead]!.foot.getWorldPosition(new Vector3());
            const [heel, front] = legs[rear]!.contacts() as [Vector3, Vector3];
            const back = gait.support[rear]!,
              step = gait.support[lead]!;
            expect(step.load + back.load).toBeCloseTo(1);
            if (!step.planted) {
              expect(back.planted).toBe(true);
              expect(step.load).toBeCloseTo(0);
              expect(sign * (foot.x - previous.x)).toBeGreaterThan(-0.002);
              if (Math.abs(stage.yaw - yaw) < 1.18 && stage.speed > 0.25) rotating++;
              if (heel.y > 0.02) pushed = true;
            }
            if (back.planted) {
              expect(front.distanceTo(toe)).toBeLessThan(1e-5);
            } else {
              expect(step.planted).toBe(true);
              expect(back.load).toBeCloseTo(0);
              expect(sign * foot.x).toBeGreaterThan(0.5);
              landed = true;
            }
            previous = foot;
          }
          expect(rotating).toBeGreaterThan(fps * 0.22);
          expect(pushed).toBe(true);
          expect(landed).toBe(true);
        }
});

it("steps back, swivels on the rear forefoot, then closes with a lateral transfer", () => {
  for (const version of ["0", "1"] as const)
    for (const fps of [30, 60, 120])
      for (const sign of [-1, 1]) {
        const { vrm, scene, hips, legs, gait } = rig(version, 1.65, 0);
        hips.position.z = version === "0" ? 0.04 : -0.04;
        const rest = hips.position.clone();
        const turner = new TurningStance(vrm);
        turner.calibrate(legs.map((l) => l.contacts()));
        const inside = sign === 1 ? 0 : 1;
        let pivotFrames = 0;
        const sway: number[] = [];
        gait.calibrate(legs.map((l) => l.contacts()));
        const stage = new StageLocomotion(0, Math.PI);
        scene.rotation.y = stage.yaw;
        let previous = legs.map((l) => l.contacts());
        const initial = previous[inside]!;
        const swingsByFoot: number[] = [];
        let airborne = -1;
        let lastProgress = 1,
          turns = 0,
          swings = 0;
        for (let i = 0; i < fps * 10; i++) {
          stage.update(1 / fps, 0, Math.PI + sign * Math.PI, 1.22, 1.22, turnProgress);
          scene.position.x = stage.x;
          scene.rotation.y = stage.yaw;
          if (stage.turn && stage.turn.progress < lastProgress) {
            turner.begin();
            turns++;
          }
          hips.position.copy(rest);
          hips.quaternion.identity();
          const frame = gait.frame(stage.walkPath);
          if (frame) gait.apply(frame, 1);
          if (stage.turn) {
            expect(frame).toBeNull();
            turner.apply(stage.turn, false);
            lastProgress = stage.turn.progress;
            const support = turner.support;
            expect(support[0]!.weight + support[1]!.weight).toBeCloseTo(1);
            const free = support.findIndex((s) => !s.planted);
            if (free !== -1) {
              expect(support[free]!.weight).toBeCloseTo(0);
              if (free !== airborne) swingsByFoot.push(free);
            }
            airborne = free;
            const contact = legs.map((l) => l.contacts());
            const fixed = contact.map((points, j) =>
              points.every((p, k) => p.distanceTo(previous[j]![k]!) < 0.00001),
            );
            const [heel, toe] = contact[inside]!;
            if (free === 1 - inside) {
              // At yaw π the back step travels toward positive world Z.
              expect(toe!.z).toBeGreaterThan(initial[1]!.z + 0.2);
              expect(toe!.distanceTo(previous[inside]![1]!)).toBeLessThan(1e-5);
              expect(Math.abs(toe!.y)).toBeLessThan(1e-5);
              if (heel!.y > 0.015 && !fixed[inside]) pivotFrames++;
            } else {
              // During the transfer the heel may still rotate, but at
              // least one contact must stay at the same floor point.
              expect(fixed[1 - inside] || toe!.distanceTo(previous[inside]![1]!) < 1e-5).toBe(true);
            }
            if (free !== -1) {
              const amount = sign * (version === "0" ? -1 : 1) * hips.position.x;
              const step = swingsByFoot.length - 1;
              if (Math.abs(amount) > Math.abs(sway[step] ?? 0)) sway[step] = amount;
            }
            if (fixed.includes(false)) swings++;
            const ankles = legs.map((l) => l.foot.getWorldPosition(new Vector3()));
            expect(ankles[0]!.distanceTo(ankles[1]!)).toBeGreaterThan(0.2);
          } else lastProgress = 1;
          previous = legs.map((l) => l.contacts());
          if (stage.phase === "idle") break;
        }
        expect(stage.phase).toBe("idle");
        expect(turns).toBe(1);
        expect(swingsByFoot).toEqual([inside, 1 - inside, inside]);
        expect(pivotFrames).toBeGreaterThan(fps * 0.3);
        expect(sway[0]).toBeLessThan(-0.03);
        expect(sway[1]).toBeGreaterThan(0.06);
        expect(sway[2]).toBeLessThan(-0.04);
        expect(swings).toBeGreaterThan(fps * 0.4);
      }
});

it("transfers support only between heel strike and rear toe-off, with a balanced stop", () => {
  for (const lead of [-1, 1]) {
    const path = { start: 0, goal: 4, x: 0, firstSwing: lead };
    const { count, marks } = walkFrame(path, 1);
    expect(supportTransfer(0, count, lead)).toBe(0.5);
    expect(supportTransfer(count, count, lead)).toBe(0.5);
    for (let i = 0; i < count; i++) {
      const load = (fraction: number) => supportTransfer(i + fraction, count, lead);
      expect(load(0.59)).toBeCloseTo(0.5);
      expect(load(0.68)).toBeCloseTo(1 - load(0.5));
      expect(Math.abs(load(0.68) - load(0.5))).toBeCloseTo(1);
      for (let j = 0; j < 100; j++) {
        const x = marks[i]! + ((marks[i + 1]! - marks[i]!) * j) / 100;
        const frame = walkFrame({ ...path, x }, 1);
        const a = footStep(frame, 1),
          b = footStep(frame, -1);
        expect(a.load + b.load).toBeCloseTo(1);
        if (!a.planted) expect(a.load).toBeCloseTo(0);
        if (!b.planted) expect(b.load).toBeCloseTo(0);
      }
    }
  }
});

it("reduces lateral travel at higher cadence and keeps momentum through double support", () => {
  const path = { start: 0, goal: 4, x: 0 };
  const { marks } = walkFrame(path, 1);
  const at = (t: number, speed: number) =>
    walkFrame({ ...path, x: marks[2]! + (marks[3]! - marks[2]!) * t, speed }, 1);
  expect(Math.abs(at(0.1, 1.5).sway)).toBeLessThan(Math.abs(at(0.1, 0.9).sway));
  expect(at(0.52, 1).advance).toBeLessThan(0);
  expect(at(0.66, 1).advance).toBeGreaterThan(0);
  expect(at(0.59, 1).sway).toBeCloseTo(0);
});

it("loads the same side from either idle sway and ignores fore/aft foot stagger", () => {
  for (const version of ["0", "1"] as const) {
    const sign = version === "0" ? -1 : 1;
    for (const side of [-1, 1]) {
      for (const sway of [-0.012, 0.012]) {
        const { vrm, legs, hips } = rig(version, 1.65, side);
        const balance = new BodyBalance(vrm);
        // Keep both ankles in place as the idle pose moves the pelvis.
        hips.position.x = sway;
        legs.forEach(({ upper, foot }, i) => {
          upper.position.x -= sway;
          foot.position.x = (i === 0 ? -1 : 1) * sign * 0.04;
          foot.position.z = (i === 0 ? -1 : 1) * 0.06;
        });
        const before = legs.map((l) => l.contacts());
        balance.stand(1, 0.29 * side, 0, 0.006);
        expect(hips.position.y).toBeCloseTo(1.1 - 0.006, 4);
        // Width is 0.12 even though the diagonal ankle distance is longer.
        expect(hips.position.x * sign * side).toBeCloseTo(0.29 * 0.06, 2);
        legs.forEach((l, i) =>
          l.contacts().forEach((p, j) => expect(p.distanceTo(before[i]![j]!)).toBeLessThan(1e-6)),
        );
      }
    }
  }
});

it("accounts for reaching mass on both VRM axes and preserves heel and toe during a weight shift", () => {
  for (const version of ["0", "1"] as const)
    for (const side of [-1, 1]) {
      const { vrm, legs, hips, nodes } = rig(version, 1.65, side);
      const name = side === 1 ? "left" : "right";
      const sign = version === "0" ? -1 : 1;
      const shoulder = new Bone(),
        arm = new Bone(),
        hand = new Bone();
      hips.add(shoulder);
      shoulder.add(arm);
      arm.add(hand);
      arm.position.x = sign * side * 0.2;
      hand.position.y = -0.45;
      nodes[name + "Shoulder"] = shoulder;
      nodes[name + "UpperArm"] = arm;
      nodes[name + "Hand"] = hand;
      const balance = new BodyBalance(vrm);
      const before = legs.map((l) => l.contacts());
      const rest = balance.offset();
      const origin = arm.getWorldPosition(new Vector3());
      reachShoulder(vrm, name, 1, 1);
      expect(arm.getWorldPosition(new Vector3()).y).toBeGreaterThan(origin.y);
      hand.position.set(sign * side * 0.45, 0, sign * 0.15);
      const delta = balance.offset().sub(rest);
      expect(delta.x * side).toBeGreaterThan(0);
      expect(delta.z).toBeGreaterThan(0);
      balance.stand(1 / 30, side * 0.65, 0.02);
      expect(hips.position.x * sign * side).toBeGreaterThan(0);
      expect(hips.position.z * sign).toBeGreaterThan(0);
      legs.forEach((l, i) =>
        l.contacts().forEach((p, j) => expect(p.distanceTo(before[i]![j]!)).toBeLessThan(0.000001)),
      );
    }
});

it("keeps the shoulders in counter-swing and softens the wrist arc at low speed", () => {
  for (const version of ["0", "1"] as const) {
    const { hips, nodes, gait } = rig(version, 1, 0);
    const arms = (["left", "right"] as const).map((side) => {
      const axis = (version === "0" ? -1 : 1) * (side === "left" ? 1 : -1);
      const shoulder = new Bone(), upper = new Bone(), lower = new Bone(), hand = new Bone();
      hips.add(shoulder);
      shoulder.add(upper);
      upper.add(lower);
      lower.add(hand);
      upper.position.x = 0.15 * axis;
      lower.position.x = hand.position.x = 0.3 * axis;
      Object.assign(nodes, {
        [side + "Shoulder"]: shoulder, [side + "UpperArm"]: upper,
        [side + "LowerArm"]: lower, [side + "Hand"]: hand,
      });
      return { shoulder, upper, lower, hand };
    });
    const path = { start: 0, goal: 5, x: 0 };
    const { marks } = walkFrame(path, 1);
    const sample = (index: number, speed: number) => {
      for (const arm of arms) for (const bone of Object.values(arm)) bone.quaternion.identity();
      const x = (marks[index]! + marks[index + 1]!) / 2;
      gait.upperBody(walkFrame({ ...path, x, speed }, 1), 1);
      return arms.map(({ upper, hand }) => {
        const reach = hand.getWorldPosition(new Vector3()).sub(upper.getWorldPosition(new Vector3()));
        return Math.atan2(reach.z, -reach.y);
      });
    };
    const range = (speed: number) => {
      const a = sample(2, speed), b = sample(3, speed);
      return a.map((angle, i) => angle - b[i]!);
    };
    const cruise = range(1.75), slow = range(0.5);
    expect(cruise[0]! * cruise[1]!).toBeLessThan(0);
    for (const [i, angle] of cruise.entries()) {
      expect(Math.abs(angle)).toBeGreaterThan(0.18);
      expect(Math.abs(angle)).toBeLessThan(0.38);
      expect(Math.abs(slow[i]!)).toBeLessThan(Math.abs(angle) / 2);
    }
  }
});
