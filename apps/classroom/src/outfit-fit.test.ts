import { BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial } from "three";
import { expect, it } from "vitest";
import { fitTeacherOutfit, skirtCut } from "./outfit-fit.ts";
import { SkirtCage } from "./skirt-dynamics.ts";

it("takes in the knit and its edging together without moving the body, buckle, wrist or shoes", () => {
  const root = new Group();
  const positions = new Float32BufferAttribute([
    .124,.89,-.115, .32,1.18,.016, .016,.929,-.106, .47,1.14,.036, .09,.05,.03,
  ], 3);
  function add(name: string) {
    const material = new MeshBasicMaterial();
    material.name = name;
    const mesh = new Mesh(new BufferGeometry().setAttribute("position",positions), material);
    root.add(mesh);
    return mesh;
  }
  const cardigan = add("N00_007_01_Tops_01_CLOTH_01 (Instance).001 Tailored");
  const edging = add("Tailored cardigan and blouse fittings");
  const body = add("Body_00_SKIN");
  fitTeacherOutfit(root);
  const cut = cardigan.geometry.getAttribute("position");
  expect(cut.getX(0)).toBeLessThan(.115);
  expect(cut.getY(1)).toBeLessThan(1.18);
  expect(cut.array.slice(6)).toEqual(positions.array.slice(6));
  expect(edging.geometry.getAttribute("position").array).toEqual(cut.array);
  expect(body.geometry.getAttribute("position")).toBe(positions);
  fitTeacherOutfit(root);
  expect(cardigan.geometry.getAttribute("position")).toBe(cut);
  for (const mesh of [cardigan, edging, body]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});

it("keeps the waistband, releases the hem and matches the rest width of each simulation ring", () => {
  expect(skirtCut(.84)).toEqual({width:1,depth:1});
  expect(skirtCut(.37).width).toBeGreaterThan(skirtCut(.6).width);
  const before = new SkirtCage();
  const after = new SkirtCage(true);
  before.nodes.forEach(({rest}, i) => {
    const cut = skirtCut(rest.y);
    expect(after.nodes[i]!.rest.x).toBeCloseTo(rest.x * cut.width, 7);
    expect(after.nodes[i]!.rest.y).toBe(rest.y);
  });
});

it("reduces the hem gradually while preserving the belt and taking in the inner side seam", () => {
  const widths: number[] = [];
  for (const cut of ["relaxed", "light", "shaped", "close"] as const) {
    const material = new MeshBasicMaterial();
    material.name = "N00_007_01_Tops_01_CLOTH_01 (Instance) Tailored";
    const points = new Float32BufferAttribute([.021,.93,-.10, .09,.94,-.01, .225,.37,.03], 3);
    const dress = new Mesh(new BufferGeometry().setAttribute("position",points),material);
    fitTeacherOutfit(dress, cut);
    const current = dress.geometry.getAttribute("position");
    expect(current.getX(0)).toBe(points.getX(0));
    if (cut === "shaped" || cut === "close") expect(current.getX(1)).toBeLessThan(.086);
    expect(current.getX(2)).toBeCloseTo(.225 * skirtCut(.37,cut).width);
    widths.push(current.getX(2));
    dress.geometry.dispose();
    material.dispose();
  }
  for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeLessThan(widths[i-1]!);
});
