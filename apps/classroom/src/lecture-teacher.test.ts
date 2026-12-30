import { readFileSync, statSync } from "node:fs";
import { expect, it } from "vitest";
import { forceGait14 } from "./gnm-gait.ts";
import { lectureTeacher } from "./lecture-teacher.ts";
import { labTeacherUrl, teacherModelUrl, teacherNoticeUrl } from "./teacher-model.ts";
import { WholeBodyDynamics } from "./whole-body-dynamics.ts";

it("uses the dressed v14 with its own gait and material settings in class", () => {
  expect(lectureTeacher.modelUrl).toBe("/models/teacher-floral-v14.vrm");
  expect(lectureTeacher.gaitSampler).toBe(forceGait14);
  expect(lectureTeacher.bodyModel).toBe(WholeBodyDynamics);
  expect(lectureTeacher.secondaryMotion).toBeTypeOf("function");
  expect(lectureTeacher).toMatchObject({
    outfitFit: "light", softHem: true, fabric: true, fillLight: true,
    skinTone: { depth: 48, warmth: 29 },
  });
});

it("defaults to the lecture model and keeps explicit comparisons available", () => {
  expect(labTeacherUrl(null)).toBe(teacherModelUrl);
  for (const version of ["v10", "v11", "v12", "v13", "v14"]) {
    expect(labTeacherUrl(version)).toBe(`/models/teacher-floral-${version}.vrm`);
  }
});

it("ships a GNM rig and its attribution within the asset size limit", () => {
  const asset = (path: string) => new URL("../public" + path, import.meta.url);
  expect(statSync(asset(teacherModelUrl)).size).toBeLessThanOrEqual(25 * 1024 * 1024);
  const glb = readFileSync(asset(teacherModelUrl));
  const doc = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
  const hips = doc.extensions.VRM.humanoid.humanBones.find((entry: { bone: string }) => entry.bone === "hips");
  expect(doc.nodes[hips.node].extras.gnmPelvis).toBe(14);
  expect(readFileSync(asset(teacherNoticeUrl), "utf8")).toContain("google/gnm-v4");
});
