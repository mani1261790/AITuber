import type { MToonMaterial } from "@pixiv/three-vrm";
import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping } from "three";

// One linear, tileable detail map for both fabrics. Mipmaps average the yarns
// together at lecture distance, including along foreshortened sleeve edges.
function yarnTexture() {
  const size = 256;
  const data = new Uint8ClampedArray(size * size * 4);
  let seed = 123;
  const noise = () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296 - .5);
  const yarn = Array.from({length:size}, noise);
  const tau = 2 * Math.PI;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // Stockinette: two sloping strands tuck under the next course.
      const u = (x + .5) / 16, v = (y + .5) / 16;
      const row = Math.floor(v), col = Math.floor(u);
      const t = v - row - .5;
      const dye = yarn[row * 16 + col]!;
      const d = Math.abs(u - col - .5) - .23 + .28 * t + .04 * dye;
      const loop = Math.max(0, 1 - 21 * d * d) * (1 - 2.65 * t * t);
      data[i] = 55 + 179 * loop + 44 * dye + 36 * noise();
      // Plain weave: crossing warp and weft alternate on top.
      const warp = Math.cos(tau * u), weft = Math.cos(tau * v);
      data[i+1] = 128 + 64 * (warp * weft) + 29 * Math.cos(2 * tau * (warp > 0 ? v : u));
      data[i+2] = 128 + 94 * (yarn[x]! + yarn[y]!);
      data[i+3] = 128 + 255 * noise();
    }
  }
  const map = new DataTexture(new Uint8Array(data.buffer), size, size);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.anisotropy = 4;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

const materials = new Map<string, keyof typeof coords>([
  ["N00_007_01_Tops_01_CLOTH_01 (Instance).001 Tailored", "knit"],
  ["N00_007_01_Tops_01_CLOTH_01 (Instance) Tailored", "cotton"],
  ["N00_007_02_Accessory_Tie_01_CLOTH (Instance) Tailored", "ribbon"],
  ["Tailored cardigan and blouse fittings", "band"],
]);

// Garment UV islands in v13. The sleeves lie across the top of the knit atlas.
// The separate plackets have vertex colours but no UVs. Anchor their stitches
// in the rest pose so they follow the skinned vertices as the teacher moves.
const coords = {
  knit: `
      // The atlas compresses rows at the chest. Blend in physical course
      // spacing there, and run both sleeves from shoulder to cuff.
      vec2 body = vec2(mapUv.x, mix(mapUv.y, 1.40 - fabricRest.y, 0.68));
      vec2 sleeve = vec2(mapUv.y, abs(mapUv.x - 0.5));
      vec2 clothUV = (mapUv.y < 0.205 ? sleeve : body) * vec2(17.5, 23.0);`,
  cotton: "vec2 clothUV = mapUv * vec2(16.0, 22.0);",
  ribbon: "vec2 clothUV = mapUv * vec2(4.0, 2.4);",
  band: `
      vec2 placket = vec2(abs(fabricRest.x) + 0.65 * fabricRest.z, -fabricRest.y);
      vec2 cuff = vec2(fabricRest.y, abs(fabricRest.x));
      vec2 clothUV = (abs(fabricRest.x) > 0.4 ? cuff : placket) * vec2(19.0, 25.0);`,
};

// The skirt atlas already contains painted light on every fold. Roll off
// only the palest areas, leaving the printed stems and hem stitching intact.
// The two elongated samples break up the uniform stripes along the grain.
const washedCotton = `
      float skirt = smoothstep(0.455, 0.485, mapUv.y);
      vec2 panel = mapUv - vec2(0.50, 0.562);
      vec4 warp = texture2D(yarnMap, panel * vec2(4.2, 0.67)) - 0.5;
      vec4 weft = texture2D(yarnMap, panel * vec2(0.91, 3.2)) - 0.5;
      float slub = 0.134 * warp.a + 0.080 * weft.a + 0.068 * nap.b;
      float lightness = dot(cloth, vec3(0.213, 0.715, 0.072));
      float highlight = smoothstep(0.46, 1.03, lightness);
      vec3 cotton = cloth * (1.0 - 0.158 * highlight);
      cotton *= vec3(0.975, 0.950, 0.923) * (1.0 + slub);
      cloth = mix(cloth, cotton, skirt);`;

export class FabricShading {
  private map?: DataTexture;

  apply(material: MToonMaterial, original: MToonMaterial) {
    const kind = materials.get(original.name);
    const rim = "col += rimMix * rim;";
    if (!kind || (kind !== "band" && !material.map) || material.isOutline || !material.fragmentShader.includes(rim)) return;
    const band = kind === "band";
    if (band || kind === "knit") {
      const main = "void main() {";
      if (!material.vertexShader.includes(main)) return;
      const varying = "varying vec3 fabricRest;\n";
      material.vertexShader = varying + material.vertexShader.replace(main, main + "\n  fabricRest = position;");
      material.fragmentShader = varying + material.fragmentShader;
    }
    if (!band) {
      material.shadingToonyFactor = .24;
      material.shadingShiftFactor = -.14;
      material.shadeColorFactor.copy(original.shadeColorFactor).multiplyScalar(.76);
    }
    // The bow's burgundy is already baked into its map. Keep more of the
    // woven detail above the tone mapper's black point.
    if (kind === "ribbon") {
      material.color.lerp(new Color(1,1,1), .44);
      material.shadeColorFactor.lerp(material.color, .42);
    }
    this.map ??= yarnTexture();
    Object.assign(material.uniforms, { yarnMap: { value: this.map } });
    // Preserve the original rim for the gold, pearl and ivory fittings. Only
    // the rose yarn and piping have more blue than green in this vertex palette.
    material.fragmentShader = "uniform sampler2D yarnMap;\n" + material.fragmentShader.replace(rim, `
      ${coords[kind]}
      vec4 thread = texture2D(yarnMap, clothUV) - 0.5;
      vec4 nap = texture2D(yarnMap, clothUV * 0.23) - 0.5;
      float relief = ${kind === "cotton"
        ? "0.09 * thread.g + 0.11 * nap.b + 0.072 * nap.a"
        : kind === "ribbon"
          ? "0.18 * thread.g + 0.26 * nap.b"
          : "0.34 * thread.r + 0.11 * nap.b + 0.13 * nap.a"};
      // Broad, dyed grazing scatter instead of an additive white rim/matcap.
      float grazing = 1.0 - clamp(dot(viewDir,normal), 0.0, 1.0);
      vec3 cloth = col * (0.865 + 0.055 * grazing * grazing) * (1.0 + relief);
      ${kind === "cotton" && original.userData.outfitFit ? washedCotton : ""}
      ${band ? "col = mix(col + rimMix * rim, cloth, smoothstep(0.0, 0.014, diffuseColor.b - diffuseColor.g));" : "col = cloth;"}
    `);
  }

  dispose() { this.map?.dispose(); }
}
