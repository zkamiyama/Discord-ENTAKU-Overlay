const POST_FIXTURE={...DEFAULT_POST,bloom:true,dof:true,motionBlur:true,motionBlurStrength:.7,motionBlurMaxPixels:24};
import {expect,test} from 'bun:test';
import {Group,Matrix4,PerspectiveCamera,Quaternion,Vector3} from 'three';
import {DEFAULT_POST,validatePost,hasMotionBlur,hasPostEffects,resolvePostFocus} from '../../src/studio/post-effects.ts';
import {layoutNameGlyphs,nameGraphemes} from '../../src/geometry/nameplate-text.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {validateStudioScene} from '../../src/studio/manifest.ts';
import type {CameraPlan,CameraPose} from '../../src/contracts/domain.ts';
import {applyCameraSwitch,sampleCameraSwitch} from '../../src/web/overlay/camera-switch.ts';
test('post defaults use selective saturation and contrast, protect display art, and speech glow defaults to four times',()=>{
 expect(validatePost(undefined)).toEqual(DEFAULT_POST);expect(hasPostEffects(DEFAULT_POST)).toBe(true);expect(DEFAULT_POST.excludeAvatars).toBe(true);expect(DEFAULT_POST.speechGlowScale).toBe(4);
 expect(hasPostEffects(POST_FIXTURE)).toBe(true);expect(hasPostEffects({...POST_FIXTURE,enabled:false})).toBe(false);
 for(const bad of [{saturation:NaN},{contrast:0},{maxBlur:17},{focusMode:'centre'},{dof:'yes'},{focusDistance:0},{speechGlowScale:9},{arbitrary:true}])expect(()=>validatePost(bad)).toThrow('STUDIO_POST_INVALID');
});
test('motion blur stays off in legacy settings and validates strength and pixel limits',()=>{
 const {motionBlur,motionBlurStrength,motionBlurMaxPixels,...legacy}={...DEFAULT_POST,saturation:.8,bloom:true,excludeAvatars:false};
 expect({motionBlur,motionBlurStrength,motionBlurMaxPixels}).toEqual({motionBlur:false,motionBlurStrength:.5,motionBlurMaxPixels:16});
 expect(validatePost(legacy)).toEqual({...legacy,motionBlur:false,motionBlurStrength:.5,motionBlurMaxPixels:16});
 expect(validatePost({motionBlur:true,motionBlurStrength:0,motionBlurMaxPixels:0})).toMatchObject({motionBlur:true,motionBlurStrength:0,motionBlurMaxPixels:0});
 expect(validatePost({motionBlur:true,motionBlurStrength:1,motionBlurMaxPixels:64})).toMatchObject({motionBlur:true,motionBlurStrength:1,motionBlurMaxPixels:64});
 for(const bad of [{motionBlur:1},{motionBlur:'true'},{motionBlur:null},{motionBlur:undefined},{motionBlurStrength:-.01},{motionBlurStrength:1.01},{motionBlurStrength:'0.5'},{motionBlurStrength:NaN},{motionBlurStrength:Infinity},{motionBlurStrength:undefined},{motionBlurMaxPixels:-1},{motionBlurMaxPixels:65},{motionBlurMaxPixels:-Infinity},{motionBlurMaxPixels:null},{motionBlurSamples:16}])expect(()=>validatePost(bad)).toThrow('STUDIO_POST_INVALID');
});
test('motion blur alone enables post processing only while its switch and nonzero controls are active',()=>{
 const neutral={...DEFAULT_POST,saturation:1,contrast:1};
 expect(hasPostEffects(neutral)).toBe(false);expect(hasMotionBlur(neutral)).toBe(false);
 const motion={...neutral,motionBlur:true};
 expect(hasPostEffects(motion)).toBe(true);expect(hasMotionBlur(motion)).toBe(true);
 for(const disabled of [{enabled:false},{motionBlur:false},{motionBlurStrength:0},{motionBlurMaxPixels:0}]){
  expect(hasPostEffects({...motion,...disabled})).toBe(false);expect(hasMotionBlur({...motion,...disabled})).toBe(false);
 }
 expect(hasMotionBlur({...motion,excludeAvatars:false})).toBe(true);
});
test('focus covers both subjects in view depth and can extend behind them or be fixed',()=>{
 const pose={position:[0,0,10] as const,target:[0,0,0] as const,fov:45};
 const subjects:[[number,number,number],[number,number,number]]=[[3,0,2],[-3,0,0]];
 expect(resolvePostFocus({...DEFAULT_POST,focusMode:'subject'},pose,subjects)).toEqual({distance:9,range:1});
 expect(resolvePostFocus({...DEFAULT_POST,focusOffset:1},pose,subjects)).toEqual({distance:10,range:2});
 expect(resolvePostFocus({...DEFAULT_POST,focusMode:'manual',focusDistance:3,focusRange:.3},pose,subjects)).toEqual({distance:3,range:.3});
 const m=new Matrix4().makeRotationY(.73).setPosition(8,4,-3),t=(p:readonly number[])=>new Vector3().fromArray(p).applyMatrix4(m).toArray();
 const transformed=resolvePostFocus({...DEFAULT_POST,focusMode:'subject'},{position:t(pose.position),target:t(pose.target),fov:45},subjects.map(t));expect(transformed.distance).toBeCloseTo(9,10);expect(transformed.range).toBeCloseTo(1,10);
 expect(Number.isFinite(resolvePostFocus(DEFAULT_POST,pose,[]).distance)).toBe(true);
});
test('angular entrances keep subject focus on the actual optical axis in single and split views',()=>{
 const stage=new Group();stage.position.set(8,4,-3);stage.rotation.y=.73;stage.updateMatrixWorld(true);
 const inverse=stage.getWorldQuaternion(new Quaternion()).invert();
 const pose:CameraPose={position:[0,1,4],target:[0,1,0],fov:45};
 const subjects:[[number,number,number],[number,number,number]]=[[0,1,0],[1,1,0]];
 const post={...DEFAULT_POST,dof:true,focusMode:'subject' as const,focusRange:.001};
 for(const aspect of [16/9,8/9])for(const style of ['LEFT_IN','RIGHT_IN'] as const)for(const elapsed of [0,100,250,499]){
  const plan:CameraPlan={id:1,shot:{kind:'SINGLE',userIds:['100']},reason:'test',transition:'MOVE',switchStyle:style,from:pose,to:pose,startMs:0,durationMs:500};
  const camera=new PerspectiveCamera(pose.fov,aspect,.15,1000);
  camera.position.copy(stage.localToWorld(new Vector3().fromArray(pose.position)));
  camera.lookAt(stage.localToWorld(new Vector3().fromArray(pose.target)));
  applyCameraSwitch(camera,sampleCameraSwitch(plan,elapsed));camera.updateMatrixWorld(true);
  const forward=camera.getWorldDirection(new Vector3()).applyQuaternion(inverse).toArray();
  const depths=subjects.map(point=>-stage.localToWorld(new Vector3().fromArray(point)).applyMatrix4(camera.matrixWorldInverse).z);
  const focus=resolvePostFocus(post,pose,subjects,forward);
  expect(focus.distance).toBeCloseTo((depths[0]!+depths[1]!)/2,12);
  for(const depth of depths)expect(Math.abs(depth-focus.distance)).toBeLessThanOrEqual(focus.range+1e-12);
  if(elapsed===0){
   const single=resolvePostFocus(post,pose,[subjects[0]],forward);
   expect(single.distance).toBeCloseTo(depths[0]!,12);
   expect(Math.abs(resolvePostFocus(post,pose,[subjects[0]]).distance-depths[0]!)).toBeGreaterThan(post.focusRange);
  }
  expect(resolvePostFocus(post,pose,[],forward)).toEqual(resolvePostFocus(post,pose,[]));
  const manual={...post,focusMode:'manual' as const,focusDistance:3,focusRange:.3};
  expect(resolvePostFocus(manual,pose,subjects,forward)).toEqual({distance:3,range:.3});
 }
});
test('short names use tracking with bounded glyph width; long names never truncate',()=>{
 const short=layoutNameGlyphs([264,264],1480);expect(short.scaleX).toBe(1.1);expect(short.gap).toBeGreaterThan(800);expect(short.positions[1]!+264*short.scaleX).toBeCloseTo(1480,8);
 const long=nameGraphemes('長い表示名'.repeat(30));expect(long).toHaveLength(150);const l=layoutNameGlyphs(long.map(()=>264),1480);expect(l.scaleX).toBeLessThan(.05);expect(l.gap).toBeCloseTo(0);expect(l.positions.at(-1)!+264*l.scaleX).toBeCloseTo(1480,6);
 const one=layoutNameGlyphs([264],1480);expect(one.scaleX).toBe(1.1);expect(one.positions[0]).toBeCloseTo((1480-264*1.1)/2);
 expect(nameGraphemes('👨‍👩‍👧‍👦か\u3099')).toHaveLength(2);
});
test('post-only edits persist without moving seats or resetting a shot',()=>{
 const e=new AppEngine({source:'demo',serverEpoch:'post'});for(const event of demoEvents())e.apply(event);e.tick(3000);
 const old=e.snapshot(),scene=validateStudioScene({...old.studio,post:POST_FIXTURE});e.setStudioScene(scene,old.revision,3100);
 expect(e.snapshot().camera).toEqual(old.camera);expect(e.snapshot().session).toEqual(old.session);expect(e.snapshot().studio.post).toEqual(POST_FIXTURE);
});
