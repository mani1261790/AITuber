import { expect, it } from "vitest";
import { BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, SkinnedMesh } from "three";
import { dressSurface } from "./dress-surface.ts";

it.each([
  ["Tops_01_CLOTH Tailored", 3, 3],
  ["Tops_01_CLOTH", 6, 12],
] as const)("preserves the rolled edge on v13 and refines the older hem on %s", (name, vertices, indices) => {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new Float32BufferAttribute([0, 0.365, 0, 0.02, 0.365, 0, 0.02, 0.37, 0.004], 3),
  );
  geometry.setAttribute("uv", new Float32BufferAttribute([0, 0.91, 1, 0.91, 1, 0.9], 2));
  geometry.setIndex([0, 1, 2]);
  geometry.addGroup(0, 3, 0);
  const material = new MeshBasicMaterial();
  material.name = name;
  const source = new SkinnedMesh(geometry, [material]);
  const root = new Group();
  root.add(source);
  const { rest, render } = dressSurface(source);
  render((i, out) => out.copy(rest[i]!));
  const mesh = root.children[1] as Mesh;
  expect(mesh.geometry.getAttribute("uv").count).toBe(vertices);
  expect(mesh.geometry.index?.count).toBe(indices);
  expect(mesh.geometry.groups[0]?.count).toBe(indices);
  if (vertices === 3) {
    for (const key of ["position", "uv"]) {
      expect(mesh.geometry.getAttribute(key).array).toEqual(geometry.getAttribute(key).array);
    }
  } else {
    expect(rest[0]!.y).toBeGreaterThan(0.365);
  }
});
