import {expect,test} from 'bun:test';
import {inspectImage} from '../../src/assets/image.ts';
import {inspectImageSilhouette,rgbaAlphaBounds} from '../../src/assets/image-silhouette.ts';
import {avatarBounds,avatarEnvelopeBounds,avatarFramingBounds,avatarOccupancyBounds,requiredAvatarPitch,validateProfile,type ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
import {rgbaPng,silhouetteWebps} from '../helpers/image-silhouette.ts';
import {pngChunk} from '../helpers/png.ts';

test('alpha bounds use visible pixel edges and the body shader cutoff, including disjoint pixels',()=>{
  const rgba=new Uint8Array(8*4*4);
  rgba[(0*8+0)*4+3]=25;rgba[(1*8+2)*4+3]=26;rgba[(2*8+5)*4+3]=255;
  expect(rgbaAlphaBounds(rgba,8,4)).toEqual([2/8,1/4,4/8,2/4]);
  expect(rgbaAlphaBounds(new Uint8Array(8*4*4),8,4)).toBeNull();
  expect(rgbaAlphaBounds(new Uint8Array(4).fill(255),1,1)).toEqual([0,0,1,1]);
  expect(()=>rgbaAlphaBounds(rgba,8,5)).toThrow('INVALID_IMAGE');
});

test('PNG and lossy/lossless WebP decode to authoritative full-resolution alpha bounds',async()=>{
  const png=rgbaPng(8,8,(x,y)=>x>=2&&x<6&&y>=1&&y<7?255:0);
  for(const bytes of [png,...silhouetteWebps])expect((await inspectImageSilhouette(bytes)).alphaBounds).toEqual([.25,.125,.5,.75]);
  // Indexed 2-bit PNG with tRNS alpha 26 for the rectangle and alpha 25 at (0,0).
  const indexed=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAgMAAAC5YVYYAAAADFBMVEUAAADcoGTcoGQAAACz8SlXAAAAA3RSTlMAGhkuMJbFAAAAFUlEQVR4nGNoYGBk9WZiYEBGDAwMABIaANy9rmgQAAAAAElFTkSuQmCC','base64');
  expect((await inspectImageSilhouette(indexed)).alphaBounds).toEqual([.25,.125,.5,.75]);
  expect((await inspectImageSilhouette(rgbaPng(8,8,()=>25))).alphaBounds).toBeNull();
  expect((await inspectImageSilhouette(rgbaPng(8,8,()=>26))).alphaBounds).toEqual([0,0,1,1]);
  // A valid PNG container with unusable compressed pixel data passes the cheap
  // header gate but must never become a trusted silhouette.
  const header=png.subarray(8,33),broken=Buffer.concat([png.subarray(0,8),header,pngChunk('IDAT',new Uint8Array([1,2,3])),pngChunk('IEND',new Uint8Array())]);
  expect(inspectImage(broken).width).toBe(8);
  await expect(inspectImageSilhouette(broken)).rejects.toThrow('INVALID_IMAGE');
});

const profile:ImageAvatarProfile={userId:'1',assetId:'a'.repeat(64),image:{width:100,height:100,mime:'image/png',alphaBounds:[.1,.1,.5,.8]},faceRect:[.4,.1,.2,.28],scale:1,offsetX:0,offsetY:0};
test('transparent padding changes the quad but not occupied width or automatic framing',()=>{
  const padded:ImageAvatarProfile={...profile,image:{width:400,height:400,mime:'image/png',alphaBounds:[.275,.275,.125,.2]},faceRect:[.35,.275,.05,.07]};
  const original=avatarOccupancyBounds(profile),actual=avatarOccupancyBounds(padded);
  for(const key of ['left','right','top','bottom'] as const)expect(actual[key]).toBeCloseTo(original[key],12);
  expect(requiredAvatarPitch(padded)).toBeCloseTo(requiredAvatarPitch(profile),12);
  expect(avatarFramingBounds(padded)).toEqual(actual);
  expect(avatarBounds(padded).right-avatarBounds(padded).left).toBeCloseTo(4,12);
  expect(avatarEnvelopeBounds(padded)).toEqual(avatarBounds(padded));
  const cropped={...padded,framingRect:[0,0,1,1] as const};
  expect(avatarFramingBounds(cropped).right-avatarFramingBounds(cropped).left).toBeCloseTo(4,12);
});

test('front/back silhouette bounds mirror around each selected face and ignore an empty back',()=>{
  const p={...profile,back:{assetId:'b'.repeat(64),image:{...profile.image,alphaBounds:[0,0,.4,1] as const},faceRect:profile.faceRect}};
  const b=avatarOccupancyBounds(p);expect(b.left).toBeCloseTo(-.4);expect(b.right).toBeCloseTo(.5);expect(b.top).toBeCloseTo(.24);expect(b.bottom).toBeCloseTo(-.76);
  expect(avatarOccupancyBounds({...p,back:{...p.back,image:{...p.back.image,alphaBounds:null}}})).toEqual(avatarOccupancyBounds(profile));
  expect(avatarOccupancyBounds({...profile,image:{...profile.image,alphaBounds:null}})).toEqual({left:0,right:0,top:0,bottom:0});
});

test('profile validation preserves alpha metadata and measures size limits on the visible body',()=>{
  const padded:ImageAvatarProfile={...profile,image:{width:4096,height:4096,mime:'image/png',alphaBounds:[1984/4096,1984/4096,64/4096,128/4096]},faceRect:[2000/4096,2000/4096,32/4096,32/4096]};
  expect(validateProfile(padded).image.alphaBounds).toEqual(padded.image.alphaBounds);
  expect(()=>validateProfile({...padded,image:{...padded.image,alphaBounds:undefined}})).toThrow('AVATAR_TOO_WIDE');
  expect(()=>validateProfile({...padded,faceRect:[0,2000/4096,1,32/4096]})).toThrow('AVATAR_TOO_WIDE');
  for(const alphaBounds of [[0,0,0,1],[.5,0,1,1],[0,0,1,NaN],[0,0,1],false])expect(()=>validateProfile({...profile,image:{...profile.image,alphaBounds}})).toThrow('INVALID_AVATAR_PROFILE');
});
