import {expect,test} from 'bun:test';
import {DEFAULT_SEATING,getSeatingSettings,validateSeatingSettings} from '../../src/studio/seating.ts';
import {DEFAULT_STUDIO_SCENE,validateStudioScene} from '../../src/studio/manifest.ts';

test('saved scenes without silhouette settings retain their shape and use the defaults',()=>{
 expect(validateStudioScene(DEFAULT_STUDIO_SCENE)).toEqual(DEFAULT_STUDIO_SCENE);
 expect(getSeatingSettings(undefined)).toEqual(DEFAULT_SEATING);
 expect(validateSeatingSettings(undefined)).toEqual(DEFAULT_SEATING);
 expect(validateSeatingSettings({imageOverlapRatio:0})).toEqual({...DEFAULT_SEATING,imageOverlapRatio:0});
});

test('silhouette settings survive scene validation and serialization including opt-outs',()=>{
 for(const seating of [{imageOverlapRatio:0,maxImageBackoff:0},{imageOverlapRatio:.5,maxImageBackoff:.6},{imageOverlapRatio:.137,maxImageBackoff:.234}]){
  const scene={...DEFAULT_STUDIO_SCENE,seating};
  expect(validateStudioScene(JSON.parse(JSON.stringify(scene))).seating).toEqual(seating);
 }
});

test('silhouette spacing rejects invalid units, non-finite values and unknown options',()=>{
 for(const value of [null,[],15,{imageOverlapRatio:-.01},{imageOverlapRatio:.50001},{imageOverlapRatio:15},{imageOverlapRatio:'0.15'},{maxImageBackoff:-.01},{maxImageBackoff:.60001},{maxImageBackoff:Infinity},{imageOverlapRatio:NaN},{unknown:1}]){
  expect(()=>validateSeatingSettings(value)).toThrow('STUDIO_SEATING_INVALID');
  expect(()=>validateStudioScene({...DEFAULT_STUDIO_SCENE,seating:value})).toThrow('STUDIO_SEATING_INVALID');
 }
});
