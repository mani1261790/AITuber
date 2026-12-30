import { expect, it } from "vitest";
import { sideStepOffset } from "./board-side-step.ts";
import { StageLocomotion } from "./stage-locomotion.ts";
it("moves laterally without changing board-facing yaw or overshooting", () => {
  for (const goal of [-1.4, 1.4]) {
    const motion = new StageLocomotion(0, Math.PI);
    let previous = 0;
    for (let i = 0; i < 300; i++) {
      motion.updateSideStep(1 / 60, goal);
      expect(motion.yaw).toBe(Math.PI);
      expect(motion.phase).not.toBe("turn");
      expect(Math.abs(motion.x - previous)).toBeLessThan(0.028);
      previous = motion.x;
    }
    expect(motion.x).toBeCloseTo(goal);
    expect(motion.phase).toBe("idle");
  }
});
it("plants the support foot and lifts only the swinging foot", () => {
  const base = { start: 0, goal: 1.4 };
  for (let p = 0; p < 3; p += 0.01) {
    const lead = sideStepOffset({ ...base, progress: p }, true),
      trail = sideStepOffset({ ...base, progress: p }, false);
    expect(Math.min(lead.lift, trail.lift)).toBeCloseTo(0);
    expect(Math.max(lead.lift, trail.lift)).toBeLessThanOrEqual(0.066);
  }
  expect(sideStepOffset({ ...base, progress: 3 }, true).x).toBe(1.4);
  expect(sideStepOffset({ ...base, progress: 3 }, false).x).toBe(1.4);
});

it("keeps grounding translation independent of the foot-placement constraint", async () => {
  const THREE = await import("three"),
    { BoardSideStep } = await import("./board-side-step.ts");
  const scene = new THREE.Group(),
    bones = new Map<string, import("three").Object3D>();
  for (const side of ["left", "right"]) {
    const upper = new THREE.Group(),
      lower = new THREE.Group(),
      foot = new THREE.Group();
    upper.position.set(side === "left" ? -0.12 : 0.12, 1, 0);
    lower.position.set(0, -0.45, 0.02);
    foot.position.set(0, -0.45, -0.02);
    scene.add(upper);
    upper.add(lower);
    lower.add(foot);
    bones.set(`${side}UpperLeg`, upper);
    bones.set(`${side}LowerLeg`, lower);
    bones.set(`${side}Foot`, foot);
  }
  const vrm = {
    scene,
    humanoid: { getNormalizedBoneNode: (name: string) => bones.get(name) },
  } as unknown as import("@pixiv/three-vrm").VRM;
  const motion = new BoardSideStep(vrm),
    step = { start: 0, goal: 0.4, progress: 0 };
  motion.apply(step);
  const before = bones.get("leftFoot")!.getWorldPosition(new THREE.Vector3());
  scene.position.y = 2;
  motion.apply(step);
  const after = bones.get("leftFoot")!.getWorldPosition(new THREE.Vector3());
  expect(after.y - before.y).toBeCloseTo(2, 3);
  expect(after.x).toBeCloseTo(before.x, 3);
});

it("takes two full side steps for a 1.4 metre reposition", () => {
  const motion = new StageLocomotion(0, Math.PI);
  for (let i = 0; i < 120; i++) motion.updateSideStep(1 / 60, 1.4);
  expect(motion.lateralProgress).toBe(2);
  expect(sideStepOffset({ start: 0, goal: 1.4, progress: 1 }, true).x).toBeCloseTo(0.7);
});

it("shifts toward the supporting leg and transfers load only with both soles down", () => {
  for (const sign of [-1, 1])
    for (const distance of [0.1, 0.56, 0.8, 1.4]) {
      const goal = sign * distance;
      const stage = new StageLocomotion(0, 0);
      let open = false,
        transfer = false,
        close = false;
      for (let i = 0; i < 300; i++) {
        stage.update(1 / 120, goal, 0, 1, 1);
        expect(stage.yaw).toBe(0);
        expect(stage.walkPath).toBeUndefined();
        const step = { start: 0, goal, progress: stage.lateralProgress };
        const lead = sideStepOffset(step, true),
          trail = sideStepOffset(step, false);
        expect(lead.weight + trail.weight).toBeCloseTo(1);
        expect(lead.planted || trail.planted).toBe(true);
        if (!lead.planted) {
          open = true;
          expect(trail.weight).toBeCloseTo(1);
        }
        if (open && lead.planted && trail.planted && lead.weight > 0.2 && lead.weight < 0.8) transfer = true;
        if (!trail.planted) {
          expect(transfer).toBe(true);
          close = true;
          expect(lead.weight).toBeCloseTo(1);
        }
        if (stage.phase === "idle") break;
      }
      expect(close).toBe(true);
      expect(stage.x).toBe(goal);
      expect(stage.speed).toBe(0);
    }
});

it("keeps a committed lateral footprint if the next cue arrives early", () => {
  const motion = new StageLocomotion(0, 0);
  for (let i = 0; i < 17; i++) motion.update(1 / 60, 0.55, 0, 1, 1);
  motion.update(1 / 60, -0.45, 0, 1, 1);
  expect(motion.lateralGoal).toBe(0.55);
  for (let i = 0; i < 200; i++) motion.update(1 / 60, -0.45, 0, 1, 1);
  expect(motion.x).toBe(-0.45);
  expect(motion.phase).toBe("idle");
});

it("settles the lead shoe first and draws the unloaded shoe in just above the floor", () => {
  for (const goal of [-1.4, -0.6, -0.1, 0.1, 0.6, 1.4]) {
    let leadPeak = 0,
      trailPeak = 0,
      openFrames = 0,
      closeFrames = 0;
    for (let i = 0; i < 120; i++) {
      const step = { start: 0, goal, progress: i / 120 };
      const lead = sideStepOffset(step, true),
        trail = sideStepOffset(step, false);
      if (!lead.planted) {
        expect(Math.abs(trail.x)).toBe(0);
        openFrames++;
      }
      if (!trail.planted) {
        expect(lead.lift).toBe(0);
        expect(lead.weight).toBe(1);
        expect(trail.lift).toBeGreaterThan(0);
        closeFrames++;
      }
      leadPeak = Math.max(leadPeak, lead.lift);
      trailPeak = Math.max(trailPeak, trail.lift);
    }
    expect(leadPeak).toBeLessThanOrEqual(0.028);
    expect(trailPeak).toBeLessThan(leadPeak * 0.15);
    expect(closeFrames).toBeGreaterThan(openFrames);
  }
});
