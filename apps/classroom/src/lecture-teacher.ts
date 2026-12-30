import { forceGait14 } from "./gnm-gait.ts";
import { createSecondaryMotion } from "./secondary-motion.ts";
import { teacherModelUrl } from "./teacher-model.ts";
import { WholeBodyDynamics } from "./whole-body-dynamics.ts";
import type { MotionVariant } from "./vrm-avatar.tsx";

export const naturalSkin = { depth: 48, warmth: 29 } as const;

// Keep the factory stable across speech and slide updates. Per-avatar
// simulation state is created only when the VRM has finished loading.
export const lectureTeacher = {
  modelUrl: teacherModelUrl,
  skinTone: naturalSkin,
  fillLight: true,
  fabric: true,
  outfitFit: "light",
  softHem: true,
  gaitSampler: forceGait14,
  bodyModel: WholeBodyDynamics,
  secondaryMotion: avatar => createSecondaryMotion(avatar, true, true, true),
} satisfies MotionVariant;
