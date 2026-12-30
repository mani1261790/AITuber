import { MathUtils, Mesh, type Object3D } from "three";

export const outfitOptions = [
  {value:"relaxed", label:"ゆったり"},
  {value:"light", label:"軽め（講義）"},
  {value:"shaped", label:"ウエストシェイプ"},
  {value:"close", label:"細身"},
  {value:"base", label:"素体（無地スーツ）"},
] as const;
export type OutfitFit = typeof outfitOptions[number]["value"];
export function readOutfitFit(value: string | null): OutfitFit {
  if (value === "off") return "relaxed";
  return outfitOptions.find(o => o.value === value)?.value ?? "light";
}

const smooth = MathUtils.smoothstep;
const knit = "N00_007_01_Tops_01_CLOTH_01 (Instance).001 Tailored";
const dress = "N00_007_01_Tops_01_CLOTH_01 (Instance) Tailored";
const trim = "Tailored cardigan and blouse fittings";

// Share the cut between the actual skirt and its collision cage. Take most
// of the ease out below the hip and release it towards the turned hem.
export function skirtCut(y: number, fit: OutfitFit = "light") {
  const fall = smooth(.815 - y, 0, .20);
  const release = smooth(.60 - y, 0, .23);
  const extra = fit === "close" ? .215 : fit === "shaped" ? .075 : 0;
  const lower = smooth(.745 - y, 0, .30);
  const ease = fit === "relaxed" || fit === "base" ? 0 : fall;
  return {
    width: 1 - ease * (.122 - .046 * release + lower * extra),
    depth: 1 - ease * (.108 - .041 * release + lower * extra * .74),
  };
}

/** v13, metres in the garment's T pose. Apply once before sampling cloth rest
 * positions. Keep the binding, plackets and turn-backs on the same pattern. */
export function fitTeacherOutfit(root: Object3D, fit: OutfitFit = "light") {
  if (fit === "base") return;
  const strength = fit === "close" ? 1.62 : fit === "shaped" ? 1.35 : 1;
  root.traverse(mesh => {
    if (!(mesh instanceof Mesh) || mesh.userData.outfitFit) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (!materials.some(m => [knit, dress, trim].includes(m.name))) return;
    const skirt = materials.some(m => m.name === dress);
    mesh.userData.outfitFit = fit;
    if (skirt) {
      for (const m of materials) if (m.name === dress) m.userData.outfitFit = true;
    }
    if (fit === "relaxed") return;
    const geometry = mesh.geometry;
    const position = geometry.getAttribute("position").clone();
    geometry.setAttribute("position", position);
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
      const side = Math.abs(x);
      if (skirt && y < .815) {
        const cut = skirtCut(y, fit);
        const axis = -.014 + .047 * MathUtils.clamp((.842 - y) / .473, 0, 1);
        position.setXYZ(i, x * cut.width, y, axis + (z - axis) * cut.depth);
      } else if (skirt && strength > 1 && y > .845 && y < 1.055) {
        // The blouse shares the dress mesh. Take in its hidden side seam
        // with the cardigan while keeping the centre placket and belt fixed.
        const waist = smooth(y, .845, .918) * (1 - smooth(y, .97, 1.055));
        const dart = .155 * (strength - 1) * waist * smooth(side, .036, .076);
        position.setX(i, x * (1 - dart));
      } else if (!skirt && y > 1.03 && side > .14) {
        // Leave the shoulder seam alone. Preserve the elbow
        // gathers and cable direction by taking in the sleeve radially.
        const cuff = fit === "close" ? .105 : fit === "shaped" ? .05 : 0;
        const ease = smooth(side, .14, .24) * MathUtils.lerp(.155 * strength, cuff, smooth(side, .39, .46));
        position.setXYZ(i, x, y + (1.14 - y) * ease, z + (.016 - z) * ease);
      } else if (!skirt && y > .82 && y < 1.05) {
        // Centre-front clearance keeps the fastenings above the blouse.
        const tuck = smooth(y, .82, .87) * (1 - smooth(y, .94, 1.05));
        // Leave room over the hip and through the blouse. Most of the extra
        // suppression belongs at the natural waist above the belt.
        const waist = 1 + (strength - 1) * (.38 + .62 * smooth(y, .88, .95));
        const front = 1 - smooth(z, -.09, -.02);
        const hem = 1 - smooth(y, .884, .916);
        position.setXYZ(i, x * (1 - .106 * waist * tuck * smooth(side, .037, .09)), y,
          z + tuck * (.007 * front * hem - .011 * waist * smooth(z, .01, .08)));
      }
    }
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  });
}
