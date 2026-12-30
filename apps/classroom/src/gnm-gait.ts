import { MathUtils } from "three";
import cycles14 from "./gnm-v14-cycle.json";
import forces14 from "./gnm-v14-forces.json";
import cycles from "./gnm-cycle.json";
import forceCycles from "./gnm-forces.json";
import { doubleSupport, type GaitSampler } from "./walking-gait.ts";

// The lecture uses the v14 force curves. All lengths are fractions of
// hip-to-ankle length. The stance and swing tables include both endpoints.
function sample(data: number[], phase: number, periodic = false) {
  const index = MathUtils.clamp(phase, 0, 1) * (data.length - (periodic ? 0 : 1));
  const i = Math.floor(index);
  return MathUtils.lerp(data[i % data.length]!, data[(i + 1) % data.length]!, index - i);
}

type Cycle = (typeof cycles)[number] | (typeof forceCycles)[number];

function sampler(table: Cycle[]): GaitSampler {
  return (stride, progress, lead) => {
    const i = stride < table[1]!.stride ? 0 : 1;
    const lo = table[i]!, hi = table[i + 1]!;
    const mix = MathUtils.clamp((stride - lo.stride) / (hi.stride - lo.stride), 0, 1);
    const blend = (a: number[], b: number[], phase: number, periodic = false) =>
      MathUtils.lerp(sample(a, phase, periodic), sample(b, phase, periodic), mix);
    const read = (channel: Exclude<keyof Cycle, "stride">, phase: number) =>
      blend(lo[channel], hi[channel], phase, channel === "height");

    // The gait clock crosses zero at midstance; baked data starts at heel strike.
    const strike = Math.floor(progress + 0.5);
    const t = progress + 0.5 - strike;
    const side = strike % 2 ? lead : -lead;
    const dynamics: { advance?: number; leftLoad?: number } = {};
    if ("load" in lo && "load" in hi) {
      const front = blend(lo.load, hi.load, t / doubleSupport);
      dynamics.leftLoad = side === 1 ? front : 1 - front;
      dynamics.advance = blend(lo.advance, hi.advance, t, true);
    }
    return {
      ...dynamics,
      height: read("height", t),
      sway: side * read("sway", t),
      foot: (contact, flight) => ({
        pitch: flight > 0 && flight < 1 ? read("pitch", flight) : read("plantPitch", contact),
        flexion: read("bend", contact),
        swing: read("swing", flight),
        clearance: read("clearance", flight),
      }),
    };
  };
}

export const gnmGait = sampler(cycles);
export const forceGait = sampler(forceCycles);
export const gnmGait14 = sampler(cycles14);
export const forceGait14 = sampler(forces14);
