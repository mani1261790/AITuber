import { isSelectiveReading, type ReadonlyCoursePackage } from "@aituber/contracts";
import { createSpeechCacheKey, BROWSER_TTS, type SpeechRequest } from "@aituber/providers";
import { digest } from "./prepared-artifacts.ts";

export function readingRequest(request: SpeechRequest, prepared: {text:string;parts:readonly {text:string;reading:string}[]}): SpeechRequest {
  const reading = {text:prepared.text,parts:prepared.parts.map(part=>({...part}))};
  return {...request,text:reading.parts.map(part=>part.reading).join(""),dictionaryVersion:digest([request.dictionaryVersion,reading])};
}

/** Use precisely the same dictionary and reading as live narration and MP4 export. */
export function courseSpeechRequests(course: ReadonlyCoursePackage) {
  if(!course.performance) throw new TypeError("先に講義台本を保存してください。");
  const dictionaryVersion = "sha256:"+digest(course.pronunciationDictionary);
  return course.performance.readings.map(item=>{
    if (!isSelectiveReading(item)) throw new TypeError("教材の読みを再準備してください。");
    return readingRequest({text:item.text,dictionaryVersion,language:"ja-JP",voiceId:BROWSER_TTS.voiceId},item);
  });
}

export function teacherKey(request: SpeechRequest) {
  return createSpeechCacheKey({...request,provider:BROWSER_TTS.provider,model:BROWSER_TTS.model});
}
