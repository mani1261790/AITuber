import { expect, it } from "vitest";
import type { VRM } from "@pixiv/three-vrm";
import { Group, Bone, Quaternion, Vector3 } from "three";
import { BodyBalance } from "./body-balance.ts";
import { WholeBodyDynamics } from "./whole-body-dynamics.ts";

const pos = (bone: Bone) => bone.getWorldPosition(new Vector3());
function model(version: "0" | "1", scale: number) {
  const scene = new Group(),
    wrapper = new Group();
  scene.scale.setScalar(scale);
  scene.add(wrapper);
  wrapper.rotation.y = version === "0" ? Math.PI : 0;
  const bones: Record<string, Bone> = {};
  function add(parent: Group | Bone, name: string, x: number, y: number, z = 0) {
    const b = new Bone();
    parent.add(b);
    bones[name] = b;
    b.position.set(x, y, z);
    return b;
  }
  const hips = add(wrapper, "hips", 0, 1, 0);
  const spine = add(hips, "spine", 0, 0.21);
  add(spine, "head", 0, 0.4);
  for (const side of ["left", "right"]) {
    const sign = (side === "left" ? 1 : -1) * (version === "0" ? -1 : 1);
    const thigh = add(hips, side + "UpperLeg", sign * 0.095, 0);
    const knee = add(thigh, side + "LowerLeg", 0, -0.44, 0.05);
    add(knee, side + "Foot", 0, -0.49, -0.05);
    const upper = add(spine, side + "UpperArm", sign * 0.18, 0.24);
    const elbow = add(upper, side + "LowerArm", 0.06 * sign, -0.28);
    add(elbow, side + "Hand", 0, -0.16, 0.2);
  }
  const reset = Object.values(bones).map((b) => ({ b, p: b.position.clone() }));
  const vrm = {
    scene,
    meta: { metaVersion: version },
    humanoid: { getNormalizedBoneNode: (name: string) => bones[name] ?? null },
  } as unknown as VRM;
  const balance = new BodyBalance(vrm);
  const body = new WholeBodyDynamics(vrm, balance);
  const restore = () =>
    reset.forEach(({ b, p }) => {
      b.position.copy(p);
      b.quaternion.identity();
    });
  return { scene, bones, body, restore, hips };
}

const still = { moving: false, lateral: false, speaking: false, contacts: [] };
it("transfers support without translating or rotating the sole across a yaw wrap", () => {
  for (const version of ["0", "1"] as const)
    for (const fps of [30, 60, 120]) {
      const { scene, bones, body, restore } = model(version, version === "0" ? 1.7 : 1);
      const foot = bones.leftFoot!;
      let maxMoment = 0, previousMoment = Infinity;
      for (let i = 0; i <= fps; i++) {
        restore();
        const angle = Math.PI - 0.45 + i / fps;
        scene.rotation.y = Math.atan2(Math.sin(angle), Math.cos(angle));
        const origin = pos(foot),
          rotation = foot.getWorldQuaternion(new Quaternion());
        body.apply(1 / fps, {
          ...still,
          moving: true,
          turning: true,
          contacts: [
            { weight: 1, planted: true },
            { weight: 0, planted: false },
          ],
        });
        const report = body.report!;
        maxMoment = Math.max(maxMoment, Math.abs(report.yawNm));
        expect(report.rightN).toBe(0);
        expect(report.leftN).toBeGreaterThan(0);
        expect(pos(foot).distanceTo(origin)).toBeLessThan(1e-6);
        expect(foot.getWorldQuaternion(new Quaternion()).angleTo(rotation)).toBeLessThan(1e-6);
        expect(report.footError).toBeLessThan(1e-6);
        // Constant angular speed across the ±π boundary must only show
        // the decaying start transient, never a second torque impulse.
        const moment = Math.abs(report.yawNm);
        if (i > .3 * fps) expect(moment).toBeLessThanOrEqual(previousMoment + 1e-6);
        previousMoment = moment;
      }
      expect(maxMoment).toBeGreaterThan(0.01);
      expect(previousMoment).toBeLessThan(.001);
    }
});

it("preserves a chalk grip as the trunk yields and unloads after release", () => {
  const { bones, body, restore } = model("1", 1);
  const hand = bones.leftHand!;
  const target = new Vector3(0, 1.1, 0.045);
  for (let i = 0; i < 60; i++) {
    restore();
    const wrist = pos(hand);
    body.apply(1 / 60, {
      ...still,
      prop: { kind: "write", target, side: "left", grip: 1, weight: 1, wristRoll: 0 },
    });
    expect(pos(hand).distanceTo(wrist)).toBeLessThan(1e-6);
  }
  expect(body.report!.toolN).toBeCloseTo(5, 3);
  expect(body.report!.shift[2]).toBeLessThan(0);
  for (let i = 0; i < 60; i++) {
    restore();
    body.apply(1 / 60, still);
  }
  expect(body.report!.toolN).toBeLessThan(0.001);
  expect(body.report!.leftN + body.report!.rightN).toBeCloseTo(55 * 9.81);
});

it("damps a free arm under load and leaves a constrained pointing arm in place", () => {
  const { body, bones, restore } = model("1", 1);
  body.apply(1 / 30, still);
  const arm = bones.rightUpperArm!;
  restore();
  arm.rotateX(-0.3);
  const desired = arm.quaternion.clone();
  body.apply(1 / 30, { ...still, speaking: true });
  expect(arm.quaternion.angleTo(desired)).toBeGreaterThan(0.01);
  expect(body.report!.shoulderNm[1]).toBeGreaterThan(0);
  restore();
  arm.quaternion.copy(desired);
  body.apply(1 / 30, { ...still, pointing: "right" });
  expect(arm.quaternion.angleTo(desired)).toBeLessThan(1e-6);
});
