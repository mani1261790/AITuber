import { expect, it } from "vitest";
import { Bone, Group, Vector3 } from "three";
import { VRMSpringBoneJoint, VRMSpringBoneManager, type VRM } from "@pixiv/three-vrm";
import { createGarmentSupport, SupportedPair } from "./garment-support.ts";
import type { WholeBodyDynamics } from "./whole-body-dynamics.ts";

const slack = { left: 0, right: 0 };
const zero = new Vector3();
it("couples the front panels, restrains the raised sleeve and settles at rest", () => {
  const pair = new SupportedPair();
  const load = new Vector3(2, -2, 1);
  for (let i = 0; i < 60; i++) pair.step(1 / 60, [load, zero], slack);
  expect(pair.offset[1].x).toBeGreaterThan(0);
  expect(pair.offset[1].x).toBeLessThan(pair.offset[0].x);
  for (let i = 0; i < 60; i++) pair.step(1 / 60, [load, load], { left: 1, right: 0 });
  expect(pair.offset[0].length()).toBeLessThan(0.85 * pair.offset[1].length());
  for (let i = 0; i < 120; i++) pair.step(1 / 60, [zero, zero], slack);
  for (const point of pair.offset) expect(point.length()).toBeLessThan(1e-7);
});

it("bounds all axes during a shock and handles low and high frame rates", () => {
  const load = new Vector3(1, -0.75, 0.45);
  const samples = [30, 60, 120].map((fps) => {
    const pair = new SupportedPair();
    for (let i = 0; i < fps / 6; i++) pair.step(1 / fps, [load, load], slack);
    const sample = pair.offset[0].clone();
    expect(sample.distanceTo(pair.offset[1])).toBeLessThan(1e-10);
    const impulse = load.clone().multiplyScalar(5000);
    pair.step(1 / fps, [impulse, impulse], slack);
    expect(pair.offset[0].toArray()).toEqual([0.012, -0.016, 0.009]);
    pair.step(1, [zero, zero], slack);
    expect(pair.offset[0].length()).toEqual(0);
    return sample;
  });
  for (const v of samples) expect(v.distanceTo(samples[0]!)).toBeLessThan(1e-7);
});

function rig() {
  const scene = new Group(),
    trunk = new Bone(),
    other = new Bone();
  scene.add(trunk);
  trunk.add(other);
  const manager = new VRMSpringBoneManager();
  manager.addJoint(new VRMSpringBoneJoint(other, null));
  const roots = ["L", "R"].map((side, i) => {
    const bone = new Bone(),
      tip = new Bone();
    bone.name = "J_Sec_" + side + "_Bust1";
    tip.name = "J_Sec_" + side + "_Bust2";
    trunk.add(bone);
    bone.add(tip);
    bone.position.set(i ? 0.046 : -0.046, 0, -0.061);
    tip.position.set(0, 0, -0.05);
    manager.addJoint(new VRMSpringBoneJoint(bone, tip));
    return bone;
  });
  scene.updateMatrixWorld(true);
  const vrm = { scene, springBoneManager: manager } as unknown as VRM;
  return { scene, manager, vrm, roots };
}

it("keeps default and incomplete rigs intact and only replaces the two target springs", () => {
  const { manager, vrm, roots } = rig();
  createGarmentSupport(vrm, false);
  expect(manager.joints.size).toBe(3);
  roots[1]!.name = "missing";
  expect(createGarmentSupport(vrm, true)).toBeUndefined();
  expect(manager.joints.size).toBe(3);
  roots[1]!.name = "J_Sec_R_Bust1";
  expect(createGarmentSupport(vrm, true)).toBeDefined();
  expect(manager.joints.size).toBe(1);
});

it("responds to whole-body acceleration in the rotated chest frame and resets on teleport", () => {
  const { scene, vrm, roots } = rig();
  const update = createGarmentSupport(vrm, true)!;
  const body = {
    metresPerUnit: 0.5,
    centreAcceleration: new Vector3(3, 0, 0),
    report: {},
    sleeveTension: slack,
  } as unknown as WholeBodyDynamics;
  scene.rotation.y = Math.PI;
  scene.scale.setScalar(2);
  scene.updateMatrixWorld(true);
  const bone = roots[0]!,
    base = bone.position.clone(),
    tip = bone.children[0]!,
    arm = tip.position.length();
  update(1 / 60, body);
  for (let i = 0; i < 15; i++) update(1 / 60, body);
  expect(bone.position.x).toBeGreaterThan(base.x);
  expect(tip.getWorldPosition(new Vector3()).distanceTo(bone.getWorldPosition(new Vector3()))).toBeCloseTo(
    arm * 2,
    6,
  );
  scene.position.x = 10;
  scene.updateMatrixWorld(true);
  update(1 / 60, body);
  expect(bone.position.distanceTo(base)).toBeLessThan(1e-8);
  expect(bone.quaternion.w).toBeCloseTo(1);
});
