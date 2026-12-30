import { it, expect } from "vitest";
import { Bone, Group, Matrix4, Vector3 } from "three";
import { VRMSpringBoneJoint, VRMSpringBoneManager, type VRM } from "@pixiv/three-vrm";
import { SkirtCage } from "./skirt-dynamics.ts";
import { createHairGuides } from "./hair-guides.ts";

function cloth(fps: number, fitted = false) {
  const cage = new SkirtCage(fitted);
  const frame = new Matrix4();
  const hip = new Vector3(-0.068, 0.782, 0),
    knee = new Vector3(-0.068, 0.47, 0),
    ankle = new Vector3(-0.068, 0.075, 0);
  for (let i = 0; i <= fps / 2; i++) {
    knee.z = (-0.27 * i) / fps;
    ankle.z = (-0.36 * i) / fps;
    cage.update(i === 0 ? 0 : 1 / fps, frame, [[hip, knee, ankle]]);
  }
  return cage;
}

it.each([false, true])("transmits knee contact and holds the waist at 30, 60 and 120 Hz (fit %s)", (fitted) => {
  const reference = cloth(120, fitted);
  for (const fps of [30, 60]) {
    const cage = cloth(fps, fitted);
    cage.nodes.forEach((n, i) => {
      if (n.depth === 0) expect(n.offset.length()).toBeLessThan(1e-8);
      expect(n.p.distanceTo(reference.nodes[i]!.p)).toBeLessThan(0.0001);
    });
    const hem = cage.nodes.filter((n) => n.depth === 1);
    expect(Math.min(...hem.map((n) => n.p.z))).toBeLessThan(-0.2);
    hem.forEach((n, i) => {
      const next = hem[(i + 1) % hem.length]!;
      expect(Math.abs(n.p.distanceTo(next.p) / n.rest.distanceTo(next.rest) - 1)).toBeLessThan(0.1);
    });
  }
});

it("discards accumulated cloth travel when the avatar is repositioned", () => {
  const cage = cloth(30);
  cage.update(0, new Matrix4().makeTranslation(5, 0, 0), []);
  for (const n of cage.nodes) {
    expect(n.p.x - n.rest.x).toBeCloseTo(5);
    expect(n.velocity.length()).toBe(0);
  }
});

it("rotates only selected guides and preserves length through a half turn at stage scale", () => {
  const scene = new Group(),
    head = new Bone(),
    root = new Bone(),
    mid = new Bone(),
    end = new Bone(),
    bang = new Bone();
  scene.scale.setScalar(2.4);
  scene.add(head);
  head.add(root, bang);
  root.add(mid);
  mid.add(end);
  root.name = "J_Sec_Hair1_11";
  mid.name = "J_Sec_Hair2_11";
  bang.name = "J_Sec_Hair1_03";
  root.position.set(0.02, 1.2, 0.13);
  mid.position.set(0, -0.08, 0.02);
  end.position.set(0.01, -0.08, 0);
  const manager = new VRMSpringBoneManager();
  manager.addJoint(new VRMSpringBoneJoint(root, mid));
  manager.addJoint(new VRMSpringBoneJoint(mid, end));
  manager.addJoint(new VRMSpringBoneJoint(bang, null));
  scene.updateMatrixWorld(true);
  manager.setInitState();
  const run = createHairGuides({
    scene,
    springBoneManager: manager,
    humanoid: { getRawBoneNode: () => null },
  } as unknown as VRM)!;
  expect([...manager.joints].map((j) => j.bone.name)).toEqual([bang.name]);
  let drift = 0;
  for (let i = 0; i < 90; i++) {
    head.rotation.y = Math.PI * Math.min(i / 30, 1);
    scene.updateMatrixWorld(true);
    const chain = run(1 / 30)[0]!;
    const tip = chain.links[1]!;
    expect(tip.p.distanceTo(chain.links[0]!.p)).toBeCloseTo(end.position.length(), 7);
    expect(end.getWorldPosition(new Vector3()).divideScalar(2.4).distanceTo(tip.p)).toBeLessThan(1e-6);
    drift = Math.max(drift, tip.p.distanceTo(tip.goal));
    if (i === 89) expect(tip.velocity.length()).toBeLessThan(0.01);
  }
  expect(drift).toBeGreaterThan(0.02);
});

it("lets the v12 outer layer trail its companion, then settle at both render rates", () => {
  function response(fps: number) {
    const scene = new Group(),
      head = new Bone();
    scene.add(head);
    const manager = new VRMSpringBoneManager();
    const tips = ["09", "19"].map((id) => {
      const bones = Array.from({ length: 6 }, (_, i) => {
        const bone = new Bone();
        bone.name = `J_Sec_Hair${i + 1}_${id}`;
        if (!i) bone.position.set(-0.09, 1.25, 0.06);
        else bone.position.set(0, -0.072, 0.012);
        return bone;
      });
      head.add(bones[0]!);
      bones.slice(1).forEach((bone, i) => {
        bones[i]!.add(bone);
        manager.addJoint(new VRMSpringBoneJoint(bones[i]!, bone));
      });
      return bones.at(-1)!;
    });
    scene.updateMatrixWorld(true);
    manager.setInitState();
    const run = createHairGuides({
      scene,
      springBoneManager: manager,
      humanoid: { getRawBoneNode: () => null },
    } as unknown as VRM)!;
    let peak = 0;
    for (let i = 0; i <= fps * 4; i++) {
      head.rotation.y = Math.PI * Math.min(i / fps, 1);
      scene.updateMatrixWorld(true);
      const chains = run(i === 0 ? 0 : 1 / fps);
      expect(chains).toHaveLength(2);
      const [inner, outer] = tips.map((t) => t.getWorldPosition(new Vector3()));
      peak = Math.max(peak, inner!.distanceTo(outer!));
      if (i === fps * 4) {
        for (const chain of chains) expect(chain.links.at(-1)!.velocity.length()).toBeLessThan(0.01);
      }
    }
    return peak;
  }
  const a = response(30),
    b = response(60);
  expect(a).toBeGreaterThan(0.015);
  expect(Math.abs(a - b)).toBeLessThan(0.01);
});

it("lets a soft hem trail rapid rotation across the yaw wrap, then settle without sliding the waist", () => {
  const frame = new Matrix4();
  const classic = new SkirtCage("light", false);
  const soft = new SkirtCage("light", true);
  function spin(yaw: number) {
    frame.makeRotationY(yaw);
    for (const cage of [classic, soft]) cage.update(1 / 60, frame, []);
    expect(soft.nodes[0]!.offset.length()).toBeLessThan(1e-7);
  }
  for (let i = 0; i < 45; i++) spin(2.4);
  for (let i = 1; i <= 22; i++) spin(2.4 + i * .055);
  const point = soft.nodes.at(-24)!;
  const previous = classic.nodes.at(-24)!;
  const lag = (p: Vector3) => -p.clone().applyMatrix4(frame.clone().invert()).x;
  expect(lag(point.p)).toBeGreaterThan(lag(previous.p) + .01);
  expect(point.p.distanceTo(previous.p)).toBeLessThan(.16);
  for (let i = 0; i < 120; i++) spin(2.4 + 22 * .055);
  expect(Math.abs(lag(point.p))).toBeLessThan(.015);
  soft.update(0, new Matrix4().makeTranslation(4, 0, 0), []);
  for (const n of soft.nodes) {
    expect(n.offset.length()).toBeLessThan(1e-7);
    expect(n.velocity.length()).toBe(0);
  }
});
