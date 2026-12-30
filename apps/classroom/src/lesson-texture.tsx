import {createPdfMediaSurface,type MediaMoment} from "./pdf-media.ts";
import {spokenSlideTarget} from "./slide-pointing.ts";
import { renderPdfSlide, type SlideAccess } from "./pdf-slide.ts";
import { measureBoardReveal, type BoardReveal } from "./board-reveal.ts";
import type { BlackboardDrawing, LessonDirectionView } from "@aituber/contracts";
import { useEffect, useRef, useState } from "react";
import { toCanvas } from "html-to-image";
import { rasterFontCss } from "./raster-fonts.ts";
import type { StageScene, StageTarget } from "@aituber/presentation";
import { BoardMarkdown, fitBoardMarkdown } from "./board-markdown.tsx";
import { RichText } from "./rich-text.tsx";
import { TargetView } from "./target-view.tsx";
import { VrmAvatar, type MotionVariant } from "./vrm-avatar.tsx";
import type { MascotPresentation } from "@aituber/presentation";

export interface LessonImage { mediaSurface?: ReturnType<typeof createPdfMediaSurface>; contentKey?: string; canvas: HTMLCanvasElement; boardCanvas: HTMLCanvasElement; regions: ImageRegion[]; boardRegions: ImageRegion[]; drawingId?: string; boardReveal?: BoardReveal }
interface ImageRegion { id: string; text?: string; x: number; y: number; width: number; height: number; anchorX: number }

export function LessonStage({motionVariant,frameDriver,onImage,readMediaMoment,readPointTarget, spokenText = "", slideAccess, listening = false, speaking, readSpeechClock, readSpeechLevel, scene, notes = [], noteText, presentation, projecting, onSelect, direction, onStageComplete, onStageProgress, onReady }: { motionVariant?: MotionVariant | undefined; frameDriver?: import("./vrm-avatar.tsx").FrameDriver | undefined; onImage?: ((image:LessonImage)=>void)|undefined; readMediaMoment?: (()=>MediaMoment|null)|undefined; readPointTarget?: (()=>string|null|undefined)|undefined; slideAccess?: SlideAccess | undefined; listening?: boolean; speaking?: boolean | undefined; spokenText?: string; readSpeechClock?: (()=>{elapsed:number;duration:number}|null)|undefined; readSpeechLevel?: (()=>number|undefined)|undefined; direction?: LessonDirectionView | null | undefined; onReady?: (()=>void)|undefined; onStageComplete?: ((actionId: string) => void) | undefined; onStageProgress?: ((actionId: string, writingStarted?: boolean) => void) | undefined; scene: StageScene; notes?: StageTarget[]; noteText?: string | undefined; presentation: MascotPresentation; projecting: boolean; onSelect(id: string): void }) {
  const mediaReader=useRef(readMediaMoment);mediaReader.current=readMediaMoment;
  const [mediaError,setMediaError]=useState("");
  const pdfCache = useRef<{ key: string; result: Awaited<ReturnType<typeof renderPdfSlide>> } | null>(null);
  const source = useRef<HTMLDivElement>(null);
  const boardSource = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<LessonImage | null>(null);
  const [error, setError] = useState(false);
  const drawing = direction?.drawing;
  const contentKey = JSON.stringify({ slide:scene.slide, slideAccess, title: scene.title, targets: scene.targets.filter(t => t.visible).map(t => ({ ...t, focused: false })), notes, noteText, drawing:drawing??null });
  useEffect(() => {
    let active = true;
    let mediaSurface:ReturnType<typeof createPdfMediaSurface>|undefined;
    const controller = new AbortController();
    if (!source.current || !boardSource.current) return;
    // Freeze this revision while fonts and image resources are loaded asynchronously.
    const node = source.current.cloneNode(true) as HTMLDivElement;
    const boardNode = boardSource.current.cloneNode(true) as HTMLDivElement;
    document.body.append(node);
    document.body.append(boardNode);
    setError(false);setMediaError("");
    void (async () => {
      await document.fonts.ready;
      if (!active) return;
      // Preserve SVG presentation when embedded in the rasterizer's foreignObject.
      for (const element of [...node.querySelectorAll<SVGElement>("svg, svg *"), ...boardNode.querySelectorAll<SVGElement>("svg, svg *")]) {
        const computed = getComputedStyle(element);
        for (const property of ["fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap", "font-size", "font-family", "font-weight"]) {
          element.setAttribute(property, computed.getPropertyValue(property));
        }
        element.style.animation = "none";
        element.style.strokeDashoffset = "0";
      }
      const options = { pixelRatio: 1, width: 1280, height: 720, preferredFontFormat: "woff2", style: { position: "static", left: "0", top: "0" } };
      const fontEmbedCSS = scene.slide ? "" : await rasterFontCss(node);
      if (!active) return;
      if (scene.slide && !slideAccess) throw new Error("PDF閲覧権限がありません");
      const pdfKey=JSON.stringify({slide:scene.slide,slideAccess,targets:scene.targets.map(t=>({id:t.id,visible:t.visible,region:t.pageRegion}))});
      const pdfSlide = scene.slide ? pdfCache.current?.key === pdfKey ? pdfCache.current.result : await renderPdfSlide(scene,slideAccess!,controller.signal) : null;
      if (!active) return;
      if(pdfSlide)pdfCache.current={key:pdfKey,result:pdfSlide};
      else pdfCache.current=null;
      if(pdfSlide?.media.length){mediaSurface=createPdfMediaSurface(pdfSlide.canvas,pdfSlide.media,()=>mediaReader.current?.()??null,setMediaError,Boolean(frameDriver));}
      const canvas = mediaSurface?.canvas ?? pdfSlide?.canvas ?? await toCanvas(node, { ...options, fontEmbedCSS });
      if (!active) return;
      let boardCanvas: HTMLCanvasElement;
      if (drawing?.svg || (!drawing?.markdown && !notes.length && !noteText)) {
        // Empty boards need no DOM/font rasterization. Specialist SVGs replace
        // the whole surface below, so their temporary background is unused.
        boardCanvas = document.createElement("canvas");
        boardCanvas.width = options.width; boardCanvas.height = options.height;
        const context = boardCanvas.getContext("2d");
        if (!context) throw new Error("Canvas unavailable");
        context.fillStyle = getComputedStyle(boardNode).backgroundColor;
        context.fillRect(0, 0, boardCanvas.width, boardCanvas.height);
      } else {
        const boardFonts = await rasterFontCss(boardNode);
        if (!active) return;
        fitBoardMarkdown(boardNode);
        boardCanvas = await toCanvas(boardNode, { ...options, fontEmbedCSS: boardFonts });
      }
      if (!active) return;
      const measure = (root: HTMLElement) => { const parent = root.getBoundingClientRect();
      return [...root.querySelectorAll<HTMLElement>("[data-semantic-id]")].map(element => {
        const rect = element.getBoundingClientRect();
        const content = element.querySelector(".katex, svg, img")?.getBoundingClientRect();
        const anchorX = content ? (content.x+content.width/2-parent.x)/1280 : (rect.x-parent.x)/1280+.15;
        return { id: element.dataset.semanticId!, x: (rect.x-parent.x)/1280, y: (rect.y-parent.y)/720, width: rect.width/1280, height: rect.height/720, anchorX };
      }); };
      const svgRegion = drawing?.svg ? await paintBlackboardSvg(drawing,boardCanvas) : null;
      const boardReveal=measureBoardReveal(boardNode);
      if (active) {const next={contentKey,...(mediaSurface?{mediaSurface}:{}), ...(boardReveal ? {boardReveal} : {}), canvas, boardCanvas, regions: pdfSlide?.regions ?? measure(node), boardRegions: svgRegion ? [svgRegion] : measure(boardNode), ...(drawing ? {drawingId:drawing.id} : {}) };setImage(next);onImage?.(next);}
    })().catch(() => { if (active) setError(true); }).finally(() => { node.remove(); boardNode.remove(); });
    return () => { active = false; controller.abort();mediaSurface?.dispose(); };
  }, [contentKey]);
  return <>
    <div className="lesson-image-source" aria-hidden="true" inert ref={source}><h2>{scene.title}</h2><div className="image-targets">{scene.targets.filter(t => t.visible).map(target => <TargetView key={target.id} target={{...target, focused:false}} onSelect={() => {}} />)}</div></div>
    <div className="lesson-image-source lesson-image-source--board" aria-hidden="true" inert ref={boardSource}>{drawing?.markdown ? <BoardMarkdown text={drawing.markdown} id={drawing.id}/> : (notes.length > 0 || noteText) && <><h2>補足メモ</h2><div className="image-targets">{notes.map(target => <TargetView key={target.id} target={{...target, focused:false}} onSelect={() => {}} />)}{noteText && <RichText text={noteText} />}</div></>}</div>
    <VrmAvatar {...motionVariant} frameDriver={frameDriver} readPointTarget={readPointTarget} autoPointTarget={projecting && speaking && direction?.position !== "center" && image?.contentKey === contentKey ? spokenSlideTarget(spokenText,scene.targets,image?.regions??[]) : null} materialReady={Boolean(image && image.contentKey === contentKey)} listening={listening} speaking={speaking} readSpeechClock={readSpeechClock} readSpeechLevel={readSpeechLevel} state={presentation.state} mouthOpen={presentation.mouthOpen} targetId={presentation.targetId} lessonImage={image} projecting={projecting} onSelect={onSelect} direction={direction} onReady={onReady} onStageComplete={onStageComplete} onStageProgress={onStageProgress} />
    <div className="sr-only" aria-label="教材の内容"><h2>{scene.title}</h2>{scene.targets.filter(t => t.visible).map(target => <p key={target.id}>{target.label}: {target.content}</p>)}</div>
    {mediaError && <span role="alert">{mediaError}</span>}
    {!image && <span className="stage-loading" role="status">{error ? "教材画像を作成できません。再読み込みしてください。" : "教材を準備中…"}</span>}
    {image && direction?.phase === "planning" && <span className="stage-loading director-planning" role="status">次の説明を準備中…</span>}
    <details className="stage-credits"><summary>素材</summary><p>Classroom by <a href="https://www.blender.org/download/demo-files/" target="_blank" rel="noreferrer">Christophe Seux</a> · <a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">CC0</a><br />配置・縮尺・質感を調整しています。</p></details>
  </>;
}

/** Measure the specialist's actual SVG, then rasterize without changing its layout. */
export async function paintBlackboardSvg(drawing: BlackboardDrawing, canvas: HTMLCanvasElement): Promise<ImageRegion> {
  if (!drawing.svg) throw new Error("Legacy SVG missing");
  const doc = new DOMParser().parseFromString(drawing.svg,"image/svg+xml");
  if (doc.querySelector("parsererror")) throw new Error("Invalid SVG");
  const svg = document.importNode(doc.documentElement,true) as unknown as SVGSVGElement;
  svg.style.position="fixed"; svg.style.left="-10000px"; svg.style.top="0";
  document.body.append(svg);
  let bounds: DOMRect;
  try {
    await document.fonts.ready;
    bounds=svg.getBBox();
    if (![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0 || bounds.x < 80 || bounds.y < 80 || bounds.x+bounds.width > 1520 || bounds.y+bounds.height > 820) throw new Error("SVG exceeds the blackboard safe area");
    const labels=[...svg.querySelectorAll<SVGGraphicsElement>("text")];
    for (let i=0;i<labels.length;i++) {
      const a=labels[i]!.getBoundingClientRect();
      for (const other of labels.slice(i+1)) {
        const b=other.getBoundingClientRect();
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) throw new Error("SVG labels overlap");
      }
    }
    for (const text of svg.querySelectorAll<SVGGraphicsElement>("text,tspan")) {
      const matrix=text.getCTM();
      if (!matrix || Number.parseFloat(getComputedStyle(text).fontSize)*Math.min(Math.hypot(matrix.a,matrix.b),Math.hypot(matrix.c,matrix.d)) < 48) throw new Error("SVG text too small");
    }
  } finally { svg.remove(); }
  const url=URL.createObjectURL(new Blob([drawing.svg],{type:"image/svg+xml"}));
  try {
    const image=new Image(); image.src=url; await image.decode();
    const ctx=canvas.getContext("2d"); if (!ctx) throw new Error("Canvas unavailable");
    ctx.clearRect(0,0,canvas.width,canvas.height); ctx.fillStyle="#1d342e"; ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
  } finally { URL.revokeObjectURL(url); }
  return {id:drawing.id,x:bounds.x/1600,y:bounds.y/900,width:bounds.width/1600,height:bounds.height/900,anchorX:(bounds.x+bounds.width/2)/1600};
}
