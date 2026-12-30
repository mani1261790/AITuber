import { createGarmentSupport } from "./garment-support.ts";
import type { WholeBodyDynamics } from "./whole-body-dynamics.ts";
import { createHairBackFit } from "./hair-back-fit.ts";
import type { VRM } from "@pixiv/three-vrm";
import { createHairGuides } from "./hair-guides.ts";
import { createSkirt } from "./skirt-dynamics.ts";

/** Install before SpringSimulation takes its snapshot of the remaining joints. */
export function createSecondaryMotion(avatar: VRM, fitBack = true, support = false, softHem = false, bodyOnly = false) {
  const skirt = bodyOnly ? undefined : createSkirt(avatar, softHem);
  const hair = createHairGuides(avatar);
  const fit = fitBack ? createHairBackFit(avatar) : undefined;
  const garment = support || import.meta.env.DEV ? createGarmentSupport(avatar, support) : undefined;
  return (delta: number, canvas: HTMLCanvasElement, body?: WholeBodyDynamics) => {
    avatar.scene.updateMatrixWorld(true);
    // Update the shared bones before the simulated dress skins its bodice.
    const load = garment?.(delta, body);
    const cage = skirt?.(delta);
    const locks = hair?.(delta);
    fit?.();
    if (import.meta.env.DEV) {
      if (load) canvas.dataset.garmentSupport = JSON.stringify(load);
      canvas.dataset.drape = JSON.stringify({
        locks: locks?.map((l) => [l.root.name, l.links.at(-1)!.p.toArray()]),
        nodes: cage?.nodes.length,
        hem: cage?.nodes.slice(-24).map((n) => n.p.toArray()),
      });
    }
  };
}
