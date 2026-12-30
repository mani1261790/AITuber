import { MeshStandardMaterial, SkinnedMesh, type BufferAttribute, type Object3D } from "three";

/** v13 retains the uncut index buffer (accessor 1) from before the sleeve
 * cutout. Reuse the current positions, joint weights and skeleton as-is. */
export function showBodyReference(root: Object3D, complete: BufferAttribute) {
  if (complete.itemSize !== 1 || complete.count !== 30066) throw new Error("Unexpected v13 body topology");
  let found = false;
  root.traverse(mesh => {
    if (!(mesh instanceof SkinnedMesh)) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of materials) {
      if (m.name.includes("Tailored")) m.visible = false;
    }
    const skin = materials.find(m => m.name.includes("Body_00_SKIN"));
    if (!skin) return;
    const geometry = mesh.geometry;
    const p = geometry.getAttribute("position");
    if (p.count !== 5870) throw new Error("Unexpected v13 vertex count");
    const suit: number[] = [], exposed: number[] = [];
    for (let i = 0; i < complete.count; i += 3) {
      const face = [complete.getX(i), complete.getX(i+1), complete.getX(i+2)];
      // End the opaque fabric at the collar, wrists and socks.
      const uncovered = face.every(j => p.getY(j) > 1.203 || Math.abs(p.getX(j)) > .44 || p.getY(j) < .135);
      (uncovered ? exposed : suit).push(...face);
    }
    const matte = new MeshStandardMaterial({color:0x576380, emissive:0x262e41, roughness:1});
    matte.name = "Body reference suit";
    mesh.material = [matte, skin];
    geometry.setIndex(suit.concat(exposed));
    geometry.clearGroups();
    geometry.addGroup(0, suit.length, 0);
    geometry.addGroup(suit.length, exposed.length, 1);
    found = true;
  });
  if (!found) throw new Error("Missing v13 body");
}
