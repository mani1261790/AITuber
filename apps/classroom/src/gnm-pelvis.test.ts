import { expect, it } from "vitest";
import { pelvicStep, pelvicTurn } from "./gnm-pelvis.ts";
import { forceGait, forceGait14, gnmGait, gnmGait14 } from "./gnm-gait.ts";

it("returns to neutral at both ends and mirrors both pivots", () => {
  for (const half of [true, false]) {
    const angle = half ? Math.PI : Math.PI / 2;
    for (let n = 0; n <= 100; n++) {
      const [x, y, z] = pelvicTurn(n / 100, angle, half);
      const [a, b, c] = pelvicTurn(n / 100, -angle, half);
      expect(x).toBeCloseTo(a);
      expect(y).toBeCloseTo(-b);
      expect(z).toBeCloseTo(-c);
      if (n === 0 || n === 100) expect(Math.hypot(x, y, z)).toBeLessThan(1e-8);
    }
  }
  const shift = [0.19, 0.53, 0.82].map(p => Math.sign(pelvicTurn(p, Math.PI, true)[2]));
  expect(shift).toEqual([-1, 1, -1]);
});

it("cycles pitch per step and mirrors pelvic drop across legs", () => {
  for (let n = 0; n <= 100; n++) {
    const t = n / 100;
    const a = pelvicStep(t, 1, 0.9, t);
    const b = pelvicStep(t + 1, 1, 0.1, -t);
    expect(a[0]).toBeCloseTo(b[0], 7);
    expect(a[2]).toBeCloseTo(-b[2], 7);
  }
  expect(Math.abs(pelvicStep(0.16, 1, 1, 0)[0])).toBeGreaterThan(0.028);
});

it("uses separately baked v14 curves with alternating support", () => {
  for (const step of [0.42, 0.56, 0.68]) {
    for (const [sample, previous] of [[forceGait14, forceGait], [gnmGait14, gnmGait]] as const) {
      const a = sample(step, 0.32, 1);
      const b = sample(step, 1.32, 1);
      expect(a.sway).toBeCloseTo(-b.sway, 5);
      expect(a.height).toBeCloseTo(b.height, 5);
      expect(a.foot(0.4, 0.3)).not.toEqual(previous(step, 0.32, 1).foot(0.4, 0.3));
    }
  }
});
