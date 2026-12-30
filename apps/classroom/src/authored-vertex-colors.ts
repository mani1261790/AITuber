import * as THREE from "three";
import { MToonMaterial, type VRM } from "@pixiv/three-vrm";

/** MToon defaults to ignoring vertex colors. Keep authored lip color, and enable
 * cloth, hair and calf shading only on the fitted floral teacher.
 */
export function applyAuthoredVertexColors(vrm: VRM, tailored = false) {
  let count = 0;
  vrm.scene.traverse(node => {
    if (!(node instanceof THREE.Mesh) || !node.geometry.hasAttribute("color")) return;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!(material instanceof MToonMaterial)) continue;
      const fabricOrBody = tailored && /Body_00_SKIN|Tops_01_CLOTH|_HAIR_|Tailored cardigan and blouse fittings/.test(material.name);
      if (!fabricOrBody && !material.name.includes("Face_00_SKIN")) continue;
      // Current Three.js can supply RGBA vertex colors. MToon's RGB factors
      // must explicitly take RGB, valid for either three- or four-channel input.
      material.fragmentShader = material.fragmentShader.replaceAll("*= vColor;", "*= vColor.rgb;");
      material.vertexColors = true;
      material.ignoreVertexColor = false;
      material.needsUpdate = true;
      count++;
    }
  });
  return count;
}
