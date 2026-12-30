import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  MathUtils,
  Mesh,
  SkinnedMesh,
  Vector3,
} from "three";

const edgeKey = (a: number, b: number) => (a < b ? a + ":" + b : b + ":" + a);

/** One Loop refinement of the floral dress. Weld positions for the stencil only.
 * The render mesh must retain distinct UVs and vertex colours across the seam. */
function dressTopology(points: Vector3[], index: BufferAttribute, tailored: boolean) {
  const parents: [number, number][] = points.map((_, i) => [i, i]);
  if (tailored) return { parents, rest: points, triangles: Array.from(index.array), factor: 1 };
  const ids = new Map<string, number>();
  const weld = points.map((p, i) => {
    const key = p
      .toArray()
      .map((x) => Math.round(x * 1e5))
      .join();
    if (!ids.has(key)) ids.set(key, i);
    return ids.get(key)!;
  });
  const adjacent = points.map(() => new Set<number>());
  const opposite = new Map<string, number[]>();
  const edges = new Map<string, number>();
  const triangles: number[] = [];
  function split(i: number, j: number, k: number) {
    const a = weld[i]!,
      b = weld[j]!;
    adjacent[a]!.add(b);
    adjacent[b]!.add(a);
    const pair = edgeKey(a, b);
    if (!opposite.has(pair)) opposite.set(pair, []);
    opposite.get(pair)!.push(weld[k]!);
    const key = edgeKey(i, j);
    if (!edges.has(key)) edges.set(key, parents.push([i, j]) - 1);
    return edges.get(key)!;
  }
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i),
      b = index.getX(i + 1),
      c = index.getX(i + 2);
    const ab = split(a, b, c),
      bc = split(b, c, a),
      ca = split(c, a, b);
    triangles.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  const rest = parents.map(([i, j]) => {
    const a = weld[i]!,
      b = weld[j]!;
    const p = points[a]!.clone().lerp(points[b]!, 0.5);
    if (p.y > 0.81) return p;
    if (a !== b) {
      const across = opposite.get(edgeKey(a, b))!;
      if (across.length === 2)
        p.multiplyScalar(0.75)
          .addScaledVector(points[across[0]!]!, 0.125)
          .addScaledVector(points[across[1]!]!, 0.125);
    } else {
      const near = [...adjacent[a]!];
      const boundary = near.filter((x) => opposite.get(edgeKey(a, x))!.length === 1);
      const neighbors = boundary.length === 2 ? boundary : near;
      const weight = neighbors.length === 2 ? 0.125 : 0.375 / neighbors.length;
      p.multiplyScalar(1 - neighbors.length * weight);
      for (const n of neighbors) p.addScaledVector(points[n]!, weight);
    }
    return p;
  });
  // The hem was cut across staggered triangles. Ease the cut over the bottom
  // rows, keeping a little scallop and a monotone mapping along the fabric.
  for (const p of rest) p.y += (0.369 - p.y) * 0.55 * (1 - MathUtils.smoothstep(p.y, 0.38, 0.455));
  return { parents, rest, triangles, factor: 4 };
}

export function dressSurface(source: SkinnedMesh) {
  const original = source.geometry;
  // v13 already has a dense pleated surface and a turned hem. Preserve its
  // fold radii and avoid quadrupling the simulated vertex count.
  const materials = Array.isArray(source.material) ? source.material : [source.material];
  const tailored = materials.some((m) => m.name.includes("Tailored"));
  const index = original.index!;
  const vertices = original.getAttribute("position");
  const points = Array.from({ length: vertices.count }, (_, i) =>
    new Vector3().fromBufferAttribute(vertices, i),
  );
  const { parents, rest, triangles, factor } = dressTopology(points, index, tailored);
  const geometry = new BufferGeometry();
  geometry.setIndex(triangles);
  for (const group of original.groups)
    geometry.addGroup(group.start * factor, group.count * factor, group.materialIndex);
  for (const name of ["uv", "color"]) {
    const src = original.getAttribute(name);
    if (!src) continue;
    const values = new Float32Array(rest.length * src.itemSize);
    parents.forEach(([a, b], i) => {
      for (let k = 0; k < src.itemSize; k++)
        values[i * src.itemSize + k] = (src.getComponent(a, k) + src.getComponent(b, k)) * 0.5;
    });
    geometry.setAttribute(name, new BufferAttribute(values, src.itemSize));
  }
  const position = new BufferAttribute(new Float32Array(rest.length * 3), 3).setUsage(DynamicDrawUsage);
  geometry.setAttribute("position", position);
  const mesh = new Mesh(geometry, source.material);
  mesh.name = "Floral dress (simulated)";
  mesh.frustumCulled = false;
  mesh.castShadow = source.castShadow;
  mesh.receiveShadow = source.receiveShadow;
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(source.matrix);
  source.parent!.add(mesh);
  source.visible = false;
  const posed = points.map((p) => p.clone());
  const v = new Vector3();
  function render(sample: (index: number, out: Vector3) => void) {
    // Only skin the bodice and the waistband. Skirt vertices are already posed.
    points.forEach((p, i) => {
      if (p.y > 0.6) source.applyBoneTransform(i, posed[i]!.copy(p));
    });
    parents.forEach(([a, b], i) => {
      const amount = 1 - MathUtils.smoothstep(rest[i]!.y, 0.69, 0.795);
      if (amount > 0) sample(i, v);
      if (amount < 1) {
        v.multiplyScalar(amount)
          .addScaledVector(posed[a]!, (1 - amount) * 0.5)
          .addScaledVector(posed[b]!, (1 - amount) * 0.5);
      }
      position.setXYZ(i, v.x, v.y, v.z);
    });
    position.needsUpdate = true;
    geometry.computeVertexNormals();
  }
  return { rest, render };
}
