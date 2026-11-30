import {expect,test,type Page} from './fixtures.ts';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {meshAvatarFixture} from '../tests/helpers/mesh-avatar.ts';

let script='';
test.beforeAll(()=>{
  execFileSync('bun',['build','tests/helpers/mesh-avatar-probe.ts','--target=browser','--outfile=.work/mesh-avatar-probe.js']);
  script=readFileSync('.work/mesh-avatar-probe.js','utf8');
});
async function open(page:Page){
  const errors:string[]=[],external:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  page.on('request',request=>{if(/^https?:/.test(request.url())&&!request.url().startsWith('http://127.0.0.1:31339/'))external.push(request.url());});
  await page.route('**/mesh-avatar-probe',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><link rel="icon" href="data:,"></head><body><canvas></canvas><script type="module" src="/static/mesh-avatar-probe.js"></script></body></html>'}));
  await page.route('**/static/mesh-avatar-probe.js',route=>route.fulfill({contentType:'text/javascript',body:script}));
  await page.goto('/mesh-avatar-probe');
  await page.waitForFunction(()=>!!(window as any).meshAvatarProbe);
  return {errors,external};
}

for(const glb of [false,true])test(`mesh avatar ${glb?'GLB embedded':'glTF external'} renders PBR and preserves skin/morph transforms with shared ownership`,async({page})=>{
  const {errors,external}=await open(page),fixture=meshAvatarFixture(glb);
  const imported=await page.evaluate(async fixture=>{
    const form=new FormData();form.set('entry',fixture.entry);
    for(const [path,base64] of fixture.files){
      const bytes=Uint8Array.from(atob(base64),character=>character.charCodeAt(0));
      form.append('file:'+path,new Blob([bytes]),path.split('/').at(-1)!);
    }
    const response=await fetch('/api/studio/import',{method:'POST',body:form});
    return {status:response.status,body:await response.json()};
  },{entry:fixture.entry,files:Object.entries(fixture.files).map(([path,bytes])=>[path,bytes.toString('base64')] as [string,string])});
  expect(imported.status,JSON.stringify(imported.body)).toBe(201);
  const result=await page.evaluate(async id=>(window as any).meshAvatarProbe.exercise(id),imported.body.bundleId);
  expect(result.details.loads).toBe(1);expect(result.details.meshes).toBe(2);
  const expectedBounds={min:[.7,.1,-.71],max:[1.3,1.67,-.29]};
  for(const side of ['min','max'] as const)for(let axis=0;axis<3;axis++){
    expect(result.details.bounds[side][axis],JSON.stringify(result.details.inspection)).toBeCloseTo(expectedBounds[side][axis]!,6);
  }
  expect(result.details.inspection.after).toEqual(result.details.inspection.source);
  expect(result.details.pbr).toMatchObject({standard:true,metalness:1,roughness:.45,maps:true,sharedOrm:true,aoIntensity:.7,side:2,envMap:true,sourceEnvironment:true,
    baseColorSpace:'srgb',emissiveColorSpace:'srgb',normalColorSpace:'',roughnessColorSpace:'',metalnessColorSpace:'',occlusionColorSpace:''});
  expect(result.details.pbr.color[0]).toBeCloseTo(.85);expect(result.details.pbr.color[1]).toBeCloseTo(.04);
  expect(result.details.skin).toEqual({type:true,bones:1,independentBones:true,alphaTest:.4});
  expect(result.details.morph.weight).toBe(.5);expect(result.details.morph.delta[2]).toBeCloseTo(.02,6);
  expect(result.details.authored).toEqual({translation:[1,0,-.5],unchanged:true});
  expect(result.details.shared).toEqual({geometry:true,texture:true,independentMaterial:true,references:2});
  expect(result.lit[0]).toBeGreaterThan(result.unlitMetal[0]+20);
  expect(result.lit[0]).toBeGreaterThan(result.lit[1]+20);
  expect(result.faded).toMatchObject({left:.35,right:1,source:1});
  expect(result.faded.pixel[0]).toBeLessThan(result.lit[0]-10);
  expect(result.faded.otherPixel).toEqual(result.otherLit);
  expect(result.halo).toEqual({left:true,right:false});
  expect(result.afterLeft.released).toEqual({geometry:0,material:0,texture:0});expect(result.afterLeft.references).toBe(1);
  expect(result.afterLeft.otherPixel).toEqual(result.otherLit);
  expect(result.afterRight.entries).toBe(0);
  expect(result.afterRight.released).toEqual({geometry:result.afterRight.geometryExpected,material:result.afterRight.materialExpected,texture:result.afterRight.textureExpected});
  expect(result.afterRight.imageCount).toBeGreaterThan(0);expect(result.afterRight.imagesClosed).toBe(true);
  expect(result.afterEnvironment.textures).toBeLessThan(result.afterRight.textures);expect(result.afterEnvironment.glError).toBe(0);
  expect(external).toEqual([]);expect(errors).toEqual([]);
});
