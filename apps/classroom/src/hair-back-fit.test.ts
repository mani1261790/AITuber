import { expect, it } from "vitest";
import { Bone, BufferGeometry, Float32BufferAttribute, Group, Skeleton, SkinnedMesh, Vector3 } from "three";
import type { VRM } from "@pixiv/three-vrm";
import { createHairBackFit } from "./hair-back-fit.ts";

function rig() {
  const scene = new Group(),
    torso = new Bone(),
    lock = new Bone();
  lock.name = "J_Sec_Hair1_19";
  scene.add(torso);
  torso.add(lock);
  function skinned(points: number[][], weight: number) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(points.flat(), 3));
    geometry.setAttribute(
      "skinIndex",
      new Float32BufferAttribute(
        points.flatMap(() => [0, 1, 0, 0]),
        4,
      ),
    );
    geometry.setAttribute(
      "skinWeight",
      new Float32BufferAttribute(
        points.flatMap(() => [1 - weight, weight, 0, 0]),
        4,
      ),
    );
    const mesh = new SkinnedMesh(geometry);
    mesh.bind(new Skeleton([torso, lock]));
    return mesh;
  }
  const cardigan = new Group();
  cardigan.name = "donor-cardigan-and-blouse";
  const knit = skinned(
    Array.from({ length: 36 }, (_, i) => [0, 0.85 + 0.01 * i, 0.07]),
    0,
  );
  cardigan.add(knit);
  const hair = skinned(
    [
      [0, 1, 0.21],
      [0, 1, 0.065],
      [0, 1.3, 0.2],
      [0, 1.11, -0.12],
    ],
    0.7,
  );
  hair.name = "Hair";
  scene.add(cardigan, hair);
  const vrm = { scene, humanoid: { getRawBoneNode: () => torso } } as unknown as VRM;
  const get = (i: number) => hair.getVertexPosition(i, new Vector3());
  return { vrm, scene, hair, lock, knit, get };
}

it("fits the back layers to the knit while leaving the fringe, ribbon area and lateral swing alone", () => {
  const { vrm, scene, lock, hair, knit, get } = rig();
  const update = createHairBackFit(vrm)!;
  const top = get(2),
    front = get(3);
  update();
  expect(get(0).z).toBeLessThan(0.14);
  expect(get(1).z).toBeGreaterThan(0.07);
  expect(get(2)).toEqual(top);
  expect(get(3)).toEqual(front);
  const first = get(0);
  for (let i = 0; i < 20; i++) update();
  expect(get(0)).toEqual(first);
  const positions = knit.geometry.getAttribute("position");
  for (let i = 0; i < positions.count; i++) positions.setZ(i, 0.09);
  update();
  expect(get(0).z).toBeGreaterThan(first.z);
  lock.position.x = 0.04;
  scene.rotation.y = 1.4;
  scene.scale.setScalar(2.4);
  scene.updateMatrixWorld(true);
  hair.geometry = hair.geometry.clone();
  update();
  expect(get(0).x).toBeCloseTo(0.028, 5);
  expect(get(1).z).toBeGreaterThan(0.09);
});

it("leaves the earlier model without the extra guide layer alone", () => {
  const { vrm, lock } = rig();
  lock.name = "J_Sec_Hair1_09";
  expect(createHairBackFit(vrm)).toBeUndefined();
});

it("corrects only depth under a rotated, multi-bone skin transform", () => {
  const { vrm, scene, lock, get } = rig();
  const update = createHairBackFit(vrm)!;
  lock.rotation.set(0.04, 0.26, -0.02);
  scene.updateMatrixWorld(true);
  const before = get(0);
  update();
  const after = get(0);
  expect(after.x).toBeCloseTo(before.x, 6);
  expect(after.y).toBeCloseTo(before.y, 6);
  expect(after.z).toBeLessThan(before.z - 0.05);
  expect(after.z).toBeGreaterThan(0.07);
});
