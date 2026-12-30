import { MathUtils, Matrix4, SkinnedMesh, Vector3 } from "three";
import type { VRM } from "@pixiv/three-vrm";
import { skirtCut, type OutfitFit } from "./outfit-fit.ts";
import { dressSurface } from "./dress-surface.ts";

const columns = 24,
  rows = 9,
  top = 0.79,
  bottom = 0.35;
const tau = Math.PI * 2;
const at = (row: number, col: number) => row * columns + ((col + columns) % columns);
const center = (t: number) => -0.004 + 0.037 * t * t;

function section(depth: number, fit: OutfitFit) {
  const y = MathUtils.lerp(top, bottom, depth);
  const cut = skirtCut(y, fit);
  return {y, width: (0.142 + 0.076 * depth ** 1.6) * cut.width,
    radius: (0.114 + 0.048 * depth ** 1.6) * cut.depth};
}

function particle(i: number, fit: OutfitFit) {
  const depth = Math.floor(i / columns) / (rows - 1),
    angle = (tau * (i % columns)) / columns;
  const {y, width, radius} = section(depth, fit);
  const rest = new Vector3(
    width * Math.sin(angle),
    y,
    center(depth) + radius * Math.cos(angle),
  );
  const normal = new Vector3(Math.sin(angle) / width, 0, Math.cos(angle) / radius).normalize();
  return {
    depth,
    rest,
    normal,
    massInv: depth === 0 ? 0 : 1,
    anchor: new Vector3(),
    goal: new Vector3(),
    last: new Vector3(),
    p: new Vector3(),
    previous: new Vector3(),
    velocity: new Vector3(),
    lastNormal: new Vector3(),
    unit: new Vector3(),
    outward: new Vector3(),
    offset: new Vector3(),
  };
}
type Particle = ReturnType<typeof particle>;
type Leg = [Vector3, Vector3, Vector3];

/** Waist attached in the pelvis frame, dynamics in world metres. The cage
 * carries displacements only, so the original fabric pleats survive sampling. */
export class SkirtCage {
  readonly nodes: Particle[];
  private links: { a: Particle; b: Particle; length: number; rest: number; compliance: number; lambda: number }[] = [];
  private ready = false;
  private legFrames: { before: Leg; current: Leg }[] = [];
  private axis = new Vector3();
  private target = new Vector3();
  private contact = new Vector3();
  private lastYaw = 0;
  private twist = 0;
  private spin = 0;
  private lift = 0;
  private rise = 0;
  private previousOrigin = new Vector3();
  private drift = new Vector3();
  constructor(fitted: boolean | OutfitFit = false, private readonly soft = false) {
    const fit = typeof fitted === "string" ? fitted : fitted ? "light" : "relaxed";
    this.nodes = Array.from({ length: rows * columns }, (_, i) => particle(i, fit));
    const link = (i: number, j: number, compliance: number) => {
      const a = this.nodes[i]!,
        b = this.nodes[j]!;
      const rest = a.rest.distanceTo(b.rest);
      this.links.push({ a, b, length: rest, rest, compliance, lambda: 0 });
    };
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < columns; c++) {
        const i = at(r, c);
        // Ease the bias and the fold resistance below the hip. Keep the
        // longitudinal and circumferential lengths constrained.
        const bias = soft ? 1 + 1.4 * this.nodes[i]!.depth ** 2 : 1;
        link(i, at(r, c + 1), 0.000024); // warp / weft
        link(i, at(r, c + 2), 0.00019 * bias); // resistance to folding
        if (r > 0) {
          link(i, at(r - 1, c), 0.000007);
          for (const side of [-1, 1]) link(i, at(r - 1, c + side), 0.00011 * bias);
        }
        if (r > 1) link(i, at(r - 2, c), 0.000068 * bias);
      }
  }

  private project(dt: number) {
    for (const edge of this.links) {
      const { a, b, compliance, length } = edge;
      const d = this.axis.subVectors(a.p, b.p),
        size = d.length();
      if (size < 1e-7) continue;
      const alpha = compliance / (dt * dt);
      const change = (length - size - alpha * edge.lambda) / (a.massInv + b.massInv + alpha);
      edge.lambda += change;
      a.p.addScaledVector(d, (a.massInv * change) / size);
      b.p.addScaledVector(d, (-b.massInv * change) / size);
    }
  }

  /** A torsional spring carries pelvis rotation down the skirt. Work with
   * the shortest yaw increment so crossing ±pi never injects a full turn.
   * Translational drag and rotational speed open the hem, then decay. */
  private updateFlow(frame: Matrix4, dt: number, reset: boolean) {
    const yaw = Math.atan2(frame.elements[8], frame.elements[10]);
    const origin = this.target.setFromMatrixPosition(frame);
    if (reset) {
      this.twist = this.spin = this.lift = this.rise = 0;
      this.drift.setScalar(0);
    } else if (dt > 0) {
      const angle = yaw - this.lastYaw;
      const rate = Math.atan2(Math.sin(angle), Math.cos(angle)) / dt;
      const velocity = this.axis.subVectors(origin, this.previousOrigin).setY(0).divideScalar(dt).clampLength(0, 1.5);
      this.drift.lerp(velocity, 1 - Math.exp(-dt * 10));
      const steps = Math.ceil(dt * 120 - 1e-6);
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        this.twist -= rate * h;
        this.spin += (-144 * this.twist - 15 * this.spin) * h;
        this.twist = MathUtils.clamp(this.twist + h * this.spin, -.46, .46);
        const opening = Math.min(.055, .042 * this.drift.lengthSq() + .0038 * this.spin ** 2);
        this.rise += (168 * (opening - this.lift) - 13 * this.rise) * h;
        this.lift += h * this.rise;
      }
    }
    this.lastYaw = yaw;
    this.previousOrigin.copy(origin);
  }

  update(seconds: number, frame: Matrix4, legs: Leg[]) {
    const dt = MathUtils.clamp(seconds, 0, 1 / 30);
    const waist = this.nodes[0]!;
    const reset = !this.ready || waist.goal.distanceTo(this.target.copy(waist.rest).applyMatrix4(frame)) > .3;
    if (this.soft) this.updateFlow(frame, dt, reset);
    for (const n of this.nodes) {
      n.last.copy(n.goal);
      n.anchor.copy(n.rest).applyMatrix4(frame);
      n.lastNormal.copy(n.outward);
      if (this.soft && n.massInv) {
        const free = n.depth ** 2;
        const angle = free * this.twist;
        const x = Math.cos(angle), z = Math.sin(angle);
        n.outward.set(x*n.normal.x + z*n.normal.z, 0, x*n.normal.z - z*n.normal.x).transformDirection(frame);
        const trailing = -this.drift.dot(n.outward);
        const lift = free * this.lift * (1 + .53 * trailing);
        n.goal.set(x*n.rest.x + z*n.rest.z, n.rest.y + lift, x*n.rest.z - z*n.rest.x)
          .applyMatrix4(frame).addScaledVector(n.outward, .72 * lift)
          .addScaledVector(this.drift, -.052 * free);
      } else {
        n.goal.copy(n.anchor);
        n.outward.copy(n.normal).transformDirection(frame);
      }
    }
    if (this.soft) {
      // The coarse rings span folds. As the pleats open, the chord between
      // neighbouring folds grows, without lengthening the hanging yarns.
      for (const edge of this.links) {
        const {a, b, rest} = edge;
        const span = a.goal.distanceTo(b.goal);
        const allowance = a.depth === b.depth ? .16 : .06;
        edge.length = rest + MathUtils.clamp(span - rest, 0, allowance * rest);
      }
    }
    if (reset) {
      this.legFrames = legs.map(([a, b, c]) => ({
        before: [a.clone(), b.clone(), c.clone()],
        current: [a.clone(), b.clone(), c.clone()],
      }));
      for (const n of this.nodes) {
        n.lastNormal.copy(n.outward);
        n.last.copy(n.goal);
        n.p.copy(n.goal);
        n.velocity.setScalar(0);
      }
      this.ready = true;
    }
    const steps = Math.max(1, Math.ceil(dt * 120 - 1e-6)),
      h = dt / steps;
    for (let step = 1; step <= steps && h > 0; step++) {
      this.legFrames.forEach(({ before, current }, i) => {
        current.forEach((x, j) => x.lerpVectors(before[j]!, legs[i]![j]!, step / steps));
      });
      for (const n of this.nodes) {
        n.unit.lerpVectors(n.lastNormal, n.outward, step / steps).normalize();
        const target = this.target.lerpVectors(n.last, n.goal, step / steps);
        n.previous.copy(n.p);
        if (!n.massInv) {
          n.p.copy(target);
          continue;
        }
        // The upper side seams follow the pelvis more closely than the free panels.
        const free = this.soft ? n.depth ** 2 : 0;
        const spring = (85 + 460 * (1 - n.depth) ** 2 + 80 * Math.abs(n.normal.x)) * (1 - .10 * free);
        n.velocity.addScaledVector(this.axis.subVectors(target, n.p), h * spring);
        n.velocity.y -= 9.81 * h;
        n.velocity.multiplyScalar(Math.exp(-h * (7 + 6 * (1 - n.depth) - 2.5 * free)));
        n.p.addScaledVector(n.velocity, h);
      }
      for (const e of this.links) e.lambda = 0;
      for (let pass = 0; pass < 3; pass++) {
        this.project(h);
        // Supporting planes of two tapered leg capsules. A panel may lift
        // away or slide around a knee, but cannot be pulled inward by it.
        for (const n of this.nodes)
          if (n.massInv)
            for (const { current } of this.legFrames) {
              const [hip, knee, ankle] = current;
              const upper = n.p.y > knee.y;
              const a = upper ? hip : knee,
                b = upper ? knee : ankle;
              const f = MathUtils.clamp((a.y - n.p.y) / Math.max(0.01, a.y - b.y), 0, 1);
              const radius = upper ? 0.08 - 0.018 * f : 0.062 + 0.01 * f;
              const gap = this.contact.lerpVectors(a, b, f).sub(n.p).dot(n.unit) + radius;
              if (gap > 0) n.p.addScaledVector(n.unit, gap);
            }
      }
      for (const n of this.nodes)
        n.velocity
          .subVectors(n.p, n.previous)
          .multiplyScalar(1 / h)
          .clampLength(0, 3);
    }
    this.legFrames.forEach(({ before }, i) => before.forEach((x, j) => x.copy(legs[i]![j]!)));
    for (const n of this.nodes) n.offset.subVectors(n.p, n.anchor);
  }
}

export function createSkirt(vrm: VRM, soft = false) {
  const legs = (["left", "right"] as const).map((side) => [
    vrm.humanoid.getRawBoneNode(`${side}UpperLeg`),
    vrm.humanoid.getRawBoneNode(`${side}LowerLeg`),
    vrm.humanoid.getRawBoneNode(`${side}Foot`),
  ]);
  const dress = vrm.scene.getObjectByName("dress-existing");
  if (!(dress instanceof SkinnedMesh) || !dress.geometry.index || legs.some((leg) => leg.some((b) => !b))) return;
  const surface = dressSurface(dress);
  const fit: OutfitFit = dress.userData.outfitFit ?? "relaxed";
  const cage = new SkirtCage(fit, soft);
  const samples = surface.rest.map((p) => {
    const t = MathUtils.clamp((top - p.y) / (top - bottom), 0, 1);
    const {width, radius} = section(t, fit);
    const u = (Math.atan2(p.x / width, (p.z - center(t)) / radius) / tau + 1) * columns;
    const r = Math.min(rows - 2, Math.floor(t * (rows - 1))),
      c = Math.floor(u);
    const x = u - c,
      y = t * (rows - 1) - r;
    return [at(r, c), at(r, c + 1), at(r + 1, c), at(r + 1, c + 1)].map((i, k) => ({
      node: cage.nodes[i]!,
      weight: (k % 2 ? x : 1 - x) * (k >= 2 ? y : 1 - y),
    }));
  });
  const joints: Leg[] = legs.map(() => [new Vector3(), new Vector3(), new Vector3()]);
  const frame = new Matrix4(),
    toMesh = new Matrix4();
  const origin = new Vector3(),
    up = new Vector3(0, 1, 0),
    right = new Vector3(),
    back = new Vector3();
  return (dt: number) => {
    const scale = vrm.scene.scale.y;
    legs.forEach((leg, s) =>
      leg.forEach((bone, i) => joints[s]![i]!.setFromMatrixPosition(bone!.matrixWorld).divideScalar(scale)),
    );
    const l = joints[0]![0],
      r = joints[1]![0];
    right.subVectors(r, l).setY(0).normalize();
    back.crossVectors(right, up);
    origin.lerpVectors(l, r, 0.5).addScaledVector(up, -0.782);
    frame.makeBasis(right, up, back).setPosition(origin);
    cage.update(dt, frame, joints);
    toMesh.copy(dress.matrixWorld).invert().scale(origin.setScalar(scale));
    surface.render((i, v) => {
      v.copy(surface.rest[i]!).applyMatrix4(frame);
      for (const { node, weight } of samples[i]!) v.addScaledVector(node.offset, weight);
      v.applyMatrix4(toMesh);
    });
    return cage;
  };
}
