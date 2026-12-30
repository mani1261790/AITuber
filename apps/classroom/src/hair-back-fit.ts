import { MathUtils, Matrix4, SkinnedMesh, Vector3 } from "three";
import type { VRM } from "@pixiv/three-vrm";

const smooth = MathUtils.smoothstep;
type HairPoint = {
  i: number;
  rest: Vector3;
  blend: number;
  bias: number;
  influences: { frame: Matrix4; weight: number }[];
};

// The middle of each row is the back of the knit, not the spine centre.
// Measured in rig metres on the fitted cardigan, bottom to collar.
const heights = [0.85, 0.895, 0.926, 0.95, 0.977, 1.005, 1.04, 1.07, 1.1, 1.14, 1.17];

/** Ease v12's flared rest cut against the animated sweater. Run after the
 * guides, so the tangential swing and the spring state remain independent. */
export function createHairBackFit(vrm: VRM) {
  const hair = vrm.scene.getObjectByName("Hair");
  const coat = vrm.scene
    .getObjectByName("donor-cardigan-and-blouse")
    ?.children.find((o) => o instanceof SkinnedMesh);
  const chest = vrm.humanoid.getRawBoneNode("upperChest");
  if (!(hair instanceof SkinnedMesh) || !(coat instanceof SkinnedMesh) || !chest) return;
  const index = hair.skeleton.bones.findIndex((b) => b === chest);
  if (index < 0 || !hair.skeleton.bones.some((b) => b.name === "J_Sec_Hair1_19")) return;

  // Select rear-facing points on the centre seam once, excluding sleeves.
  const knit = coat.geometry.getAttribute("position");
  const profile = heights.map((height) => {
    let best = Infinity,
      id = -1;
    for (let i = 0; i < knit.count; i++) {
      const x = knit.getX(i),
        y = knit.getY(i),
        z = knit.getZ(i);
      if (z < 0.04 || Math.abs(x) > 0.04) continue;
      const score = Math.abs(y - height) + 0.06 * Math.abs(x) - 0.1 * z;
      if (score < best) {
        best = score;
        id = i;
      }
    }
    return { id, y: height, z: 0 };
  });
  if (profile.some((p) => p.id < 0)) return;

  const geom = hair.geometry,
    pos = geom.getAttribute("position");
  const joints = geom.getAttribute("skinIndex"),
    weights = geom.getAttribute("skinWeight");
  const matrices = new Map<number, Matrix4>();
  const points: HairPoint[] = [];
  for (let i = 0; i < pos.count; i++) {
    const rest = new Vector3().fromBufferAttribute(pos, i);
    const blend = (1 - smooth(rest.y, 1.155, 1.245)) * smooth(rest.z, 0.02, 0.06);
    if (blend === 0) continue;
    const influences = [];
    for (let k = 0; k < 4; k++) {
      const weight = weights.getComponent(i, k);
      if (weight <= 0) continue;
      const j = joints.getComponent(i, k);
      if (!matrices.has(j)) matrices.set(j, new Matrix4());
      influences.push({ weight, frame: matrices.get(j)! });
    }
    // Remove most of the baked-in flare below the shoulder blades. The
    // shorter side pieces and turned-in ends need less correction.
    const flare = smooth(1.15 - rest.y, 0, 0.155) * (1 - 0.64 * smooth(0.975 - rest.y, 0, 0.096));
    const bias = 0.022 + 0.067 * flare * (1 - 0.65 * smooth(Math.abs(rest.x), 0.04, 0.125));
    points.push({ i, rest, blend, bias, influences });
  }
  const toChest = new Matrix4(),
    p = new Vector3();
  return () => {
    toChest.multiplyMatrices(chest.matrixWorld, hair.skeleton.boneInverses[index]!).invert();
    for (const row of profile) {
      coat.getVertexPosition(row.id, p).applyMatrix4(coat.matrixWorld).applyMatrix4(toChest);
      row.y = p.y;
      row.z = p.z;
    }
    for (const [id, frame] of matrices) {
      frame
        .multiplyMatrices(toChest, hair.skeleton.bones[id]!.matrixWorld)
        .multiply(hair.skeleton.boneInverses[id]!)
        .multiply(hair.bindMatrix);
    }
    // Both the outline and original look use the same immutable bind points.
    const position = hair.geometry.getAttribute("position");
    for (const point of points) {
      const { i, rest, blend, bias, influences } = point;
      // Only the chest-space depth changes. Blend the three affine rows
      // and solve for that single direction, avoiding a 4x4 inverse per vertex.
      let xx = 0,
        xy = 0,
        xz = 0,
        tx = 0,
        yx = 0,
        yy = 0,
        yz = 0,
        ty = 0,
        zx = 0,
        zy = 0,
        zz = 0,
        tz = 0;
      for (let n = 0; n < influences.length; n++) {
        const inf = influences[n]!,
          m = inf.frame.elements,
          w = inf.weight;
        xx += w * m[0];
        xy += w * m[4];
        xz += w * m[8];
        tx += w * m[12];
        yx += w * m[1];
        yy += w * m[5];
        yz += w * m[9];
        ty += w * m[13];
        zx += w * m[2];
        zy += w * m[6];
        zz += w * m[10];
        tz += w * m[14];
      }
      const x = rest.x,
        y = rest.y,
        z = rest.z;
      p.x = xx * x + xy * y + xz * z + tx;
      p.y = yx * x + yy * y + yz * z + ty;
      p.z = zx * x + zy * y + zz * z + tz;
      let k = 1;
      while (k < profile.length - 1 && profile[k]!.y < p.y) k++;
      const a = profile[k - 1]!,
        b = profile[k]!;
      const t = MathUtils.clamp((p.y - a.y) / Math.max(0.001, b.y - a.y), 0, 1);
      const surface = MathUtils.lerp(a.z, b.z, t) - 0.012 * smooth(Math.abs(p.x), 0.035, 0.115);
      const gap = p.z - surface;
      // Smooth one-sided contact: a small buffer near the knit, with
      // increasing freedom for strands swinging away from it.
      const loose = (gap - bias) * 0.78;
      const target = 0.005 + 0.5 * (loose + Math.sqrt(loose * loose + 0.013 * 0.013));
      // The cross product of the first two rows preserves both lateral
      // coordinates. Its dot product with row three gives the depth scale.
      const dx = xy * yz - xz * yy,
        dy = xz * yx - xx * yz,
        dz = xx * yy - xy * yx;
      const det = zx * dx + zy * dy + zz * dz;
      const move = Math.abs(det) > 1e-7 ? (blend * (target - gap)) / det : 0;
      position.setXYZ(i, x + move * dx, y + move * dy, z + move * dz);
    }
    position.needsUpdate = true;
  };
}
