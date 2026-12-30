/** Shared by the classroom, model picker and deployment checks. */
export const legacyTeacherUrl = "/models/teacher-floral-v10.vrm";
export const tailoredTeacherUrl = "/models/teacher-floral-v11.vrm";
export const styledTeacherUrl = "/models/teacher-floral-v12.vrm";
export const outfitTeacherUrl = "/models/teacher-floral-v13.vrm";
export const gnmTeacherUrl = "/models/teacher-floral-v14.vrm";
export const teacherModelUrl = gnmTeacherUrl;
export const teacherNoticeUrl = teacherModelUrl.replace(/\.vrm$/, "-NOTICE.md");

export function labTeacherUrl(model: string | null) {
  switch (model) {
    case "v10": return legacyTeacherUrl;
    case "v11": return tailoredTeacherUrl;
    case "v12": return styledTeacherUrl;
    case "v13": return outfitTeacherUrl;
    case "v14": return gnmTeacherUrl;
    default: return teacherModelUrl;
  }
}
