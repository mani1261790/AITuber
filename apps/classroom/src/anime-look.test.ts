import {expect,it,vi} from "vitest";
import * as THREE from "three";
import {MToonMaterial} from "@pixiv/three-vrm";
import {AnimeLook} from "./anime-look.ts";

it("restores authored character and room materials after comparison",()=>{
  const root=new THREE.Group(),mtoon=new MToonMaterial(),roomMaterial=new THREE.MeshStandardMaterial({transparent:true,opacity:.4,alphaTest:.2});
  mtoon.shadingToonyFactor=.4;
  const character=new THREE.Mesh(new THREE.BoxGeometry(),mtoon),room=new THREE.Mesh(new THREE.BoxGeometry(),roomMaterial);root.add(character,room);
  const look=new AnimeLook();look.registerCharacter(character);look.registerRoom(room);look.apply("anime");
  expect(mtoon.shadingToonyFactor).toBe(1);expect(room.material).toBeInstanceOf(THREE.MeshToonMaterial);
  expect(room.material.opacity).toBe(.4);expect(room.material.alphaTest).toBe(.2);
  look.apply("original");expect(mtoon.shadingToonyFactor).toBe(.4);expect(room.material).toBe(roomMaterial);
  look.apply("anime");look.dispose();expect(room.material).toBe(roomMaterial);
  root.traverse(node=>{if(node instanceof THREE.Mesh)node.geometry.dispose();});mtoon.dispose();roomMaterial.dispose();
});

it("preserves eye shading while keeping the authored warm skin shadow",()=>{
 const eye=new MToonMaterial(),skin=new MToonMaterial();eye.name="EyeIris";skin.name="Face_SKIN";eye.shadingShiftFactor=.71;eye.shadeColorFactor.setRGB(1,1,1);skin.shadeColorFactor.setRGB(.93,.62,.71);
 const root=new THREE.Group();root.add(new THREE.Mesh(new THREE.BoxGeometry(),eye),new THREE.Mesh(new THREE.BoxGeometry(),skin));
 const look=new AnimeLook();look.registerCharacter(root);look.apply("anime");expect(eye.shadingShiftFactor).toBe(.71);expect(eye.shadeColorFactor.r).toBe(1);expect(skin.shadeColorFactor.r).toBe(.93);expect(skin.shadeColorFactor.g).toBe(.62);
 look.dispose();root.traverse(n=>{if(n instanceof THREE.Mesh)n.geometry.dispose();});eye.dispose();skin.dispose();
});

it("adds the missing hair outline draw pass without changing skinning or shared geometry",()=>{
 const material=new MToonMaterial();material.name="Teacher_HAIR";
 const geometry=new THREE.PlaneGeometry(),mesh=new THREE.SkinnedMesh<THREE.BufferGeometry,MToonMaterial|MToonMaterial[]>(geometry,material),root=new THREE.Group();root.add(mesh);
 const skeleton=new THREE.Skeleton([new THREE.Bone()]);mesh.bind(skeleton);
 const originalGroups=structuredClone(geometry.groups),look=new AnimeLook();
 look.registerCharacter(root);look.apply("anime");
 expect(mesh.material).toHaveLength(2);
 const outline=(mesh.material as MToonMaterial[])[1]!;
 expect(outline.isOutline).toBe(true);expect(outline.side).toBe(THREE.BackSide);
 expect(mesh.geometry.groups.map(g=>g.materialIndex)).toEqual([0,1]);
 expect(mesh.skeleton).toBe(skeleton);expect(geometry.groups).toEqual(originalGroups);
 look.apply("original");expect(mesh.material).toBe(material);expect(mesh.geometry).toBe(geometry);
 look.apply("anime");const dispose=vi.spyOn(mesh.geometry,"dispose");look.dispose();
 expect(dispose).toHaveBeenCalledOnce();expect(mesh.geometry).toBe(geometry);expect(mesh.material).toBe(material);
 geometry.dispose();material.dispose();skeleton.dispose();
});

it("uploads authored cutout thresholds and UV animation instead of drawing transparent cloth black",()=>{
 const material=new MToonMaterial();material.name="Teacher_CLOTH";material.alphaTest=.5;
 material.uvAnimationScrollXSpeedFactor=.2;
 const geometry=new THREE.PlaneGeometry(),mesh=new THREE.Mesh(geometry,material),look=new AnimeLook();
 look.registerCharacter(mesh);look.apply("anime");
 expect(material.uniforms.alphaTest!.value).toBe(.5);
 const start=material.uniforms.uvAnimationScrollXOffset!.value as number;
 look.update(.25);
 expect(material.uniforms.uvAnimationScrollXOffset!.value).toBeCloseTo(start+.05);
 look.apply("original");expect(material.uniforms.alphaTest!.value).toBe(.5);
 look.dispose();geometry.dispose();material.dispose();
});

it("adjusts face and body together without accumulating colour or tinting clothes and eyes", () => {
  const root = new THREE.Group();
  const materials = ["Face_00_SKIN", "Body_00_SKIN", "EyeWhite", "FaceMouth_00_FACE", "Tops_01_CLOTH"].map(name => {
    const material = new MToonMaterial();
    material.name = "N00_000_00_" + name + " (Instance)";
    root.add(new THREE.Mesh(new THREE.PlaneGeometry(), material));
    return material;
  });
  const look = new AnimeLook();
  look.registerCharacter(root);
  const sample = () => materials.map(m => [m.color.getHex(), m.shadeColorFactor.getHex(), m.shadingToonyFactor]);
  for (const mode of ["anime", "original"] as const) {
    look.apply(mode);
    const start = sample();
    look.setSkinTone(mode, { depth: 48, warmth: 29 });
    const natural = sample();
    expect(natural[0]).toEqual(natural[1]);
    expect(natural[0]).not.toEqual(start[0]);
    expect(natural.slice(2)).toEqual(start.slice(2));
    look.setSkinTone(mode, { depth: 86, warmth: 43 });
    expect(sample()[0]).not.toEqual(natural[0]);
    look.setSkinTone(mode, { depth: 48, warmth: 29 });
    expect(sample()).toEqual(natural);
    look.setSkinTone(mode, { depth: 0, warmth: 0 });
    expect(sample()).toEqual(start);
  }
  look.dispose();
  root.children.forEach(node => { if (node instanceof THREE.Mesh) node.geometry.dispose(); });
  materials.forEach(m => m.dispose());
});

it("adds reversible diffuse fill only to the avatar and preserves the natural tint", () => {
  const skin = new MToonMaterial();
  skin.name = "N00_000_00_Face_00_SKIN (Instance)";
  const originalShader = skin.fragmentShader;
  const room = new MToonMaterial();
  const geometry = new THREE.PlaneGeometry();
  const look = new AnimeLook();
  look.registerCharacter(new THREE.Mesh(geometry, skin));
  look.registerRoom(new THREE.Mesh(geometry, room));
  const tone = {depth:48, warmth:29};
  for (const mode of ["anime","original"] as const) {
    look.apply(mode);
    look.setSkinTone(mode, tone);
    const base = skin.color.clone(), shade = skin.shadeColorFactor.clone();
    for (const enabled of [true, true, false]) {
      look.apply(mode, enabled);
      look.setSkinTone(mode, tone);
      expect(skin.color.equals(base)).toBe(true);
      expect(skin.shadeColorFactor.equals(shade)).toBe(true);
      expect(room.fragmentShader).toBe(originalShader);
      if (!enabled) {
        expect(skin.fragmentShader).toBe(originalShader);
        continue;
      }
      expect(skin.fragmentShader.match(/float fill = clamp/g)).toHaveLength(1);
      expect(skin.fragmentShader.indexOf("float fill =")).toBeGreaterThan(skin.fragmentShader.indexOf("#include <lights_fragment_end>"));
      expect(skin.fragmentShader.indexOf("float fill =")).toBeLessThan(skin.fragmentShader.indexOf("#include <aomap_fragment>"));
    }
  }
  look.dispose();
  skin.dispose();
  room.dispose();
  geometry.dispose();
});

it("layers v13 yarn over the fill, leaves other materials alone and restores both shaders", () => {
  const root = new THREE.Group();
  const geometry = new THREE.PlaneGeometry();
  const baseMap = new THREE.Texture();
  const look = new AnimeLook();
  function add(name: string, mapped = true) {
    const m = new MToonMaterial();
    m.name = name;
    if (mapped) m.map = baseMap;
    root.add(new THREE.Mesh(geometry, m));
    return m;
  }
  const knit = add("N00_007_01_Tops_01_CLOTH_01 (Instance).001 Tailored");
  const dress = add("N00_007_01_Tops_01_CLOTH_01 (Instance) Tailored");
  const bow = add("N00_007_02_Accessory_Tie_01_CLOTH (Instance) Tailored");
  const band = add("Tailored cardigan and blouse fittings", false);
  const skin = add("Face_00_SKIN");
  const other = add("Other_CLOTH Tailored");
  const outline = add(knit.name);
  outline.isOutline = true;
  const all = [knit, dress, bow, band, skin, other, outline];
  const snapshot = () => all.map(m => [m.vertexShader, m.fragmentShader, m.shadingToonyFactor,
    m.shadingShiftFactor, m.color.getHex(), m.shadeColorFactor.getHex()]);
  look.registerCharacter(root);
  const boundUniforms: THREE.ShaderMaterial["uniforms"] = knit.uniforms;
  const shadow = boundUniforms.directionalLightShadows;
  expect(shadow).toBeDefined();
  const yarn = (m: THREE.ShaderMaterial) => m.uniforms.yarnMap?.value as THREE.DataTexture | undefined;
  let tile: THREE.DataTexture | undefined;
  for (const mode of ["anime", "original"] as const) {
    look.apply(mode, true);
    const start = snapshot();
    for (const fill of [true, false, true]) {
      look.apply(mode, fill, true);
      expect(knit.uniforms).toBe(boundUniforms);
      expect(boundUniforms.directionalLightShadows).toBe(shadow);
      tile ??= yarn(knit)!;
      expect(tile.generateMipmaps).toBe(true);
      for (const m of [knit, dress, bow, band]) {
        expect(yarn(m)).toBe(tile);
        expect(m.fragmentShader.match(/uniform sampler2D yarnMap/g)).toHaveLength(1);
        expect(m.fragmentShader.includes("float fill =")).toBe(fill);
      }
      expect(dress.vertexShader).not.toContain("fabricRest");
      expect(band.vertexShader).toContain("fabricRest = position");
      expect(band.fragmentShader).not.toContain("clothUV = mapUv");
      expect(knit.fragmentShader).toContain("vec2 sleeve");
      if (fill) expect(snapshot().slice(4)).toEqual(start.slice(4));
    }
    look.apply(mode, true, false);
    expect(snapshot()).toEqual(start);
    expect(yarn(knit)).toBeUndefined();
  }
  const dispose = vi.spyOn(tile!, "dispose");
  look.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  all.forEach(m => m.dispose());
  geometry.dispose();
  baseMap.dispose();
});
