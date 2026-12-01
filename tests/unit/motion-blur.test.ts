import {expect,test} from 'bun:test';
import {PerspectiveCamera,Vector3,Vector4} from 'three';
import {MotionBlurHistory} from '../../src/web/studio/motion-blur.ts';

function camera(){const c=new PerspectiveCamera(45,16/9,.1,100);c.position.set(0,0,5);c.updateMatrixWorld();return c;}
const frame=(timeMs:number,resetKey='view')=>({timeMs,resetKey});
test('camera reprojection maps current pixels back to the actual previous projection',()=>{
 for(const move of ['pan','rotate','zoom'] as const){
  const c=camera(),history=new MotionBlurHistory(),point=new Vector3(.8,.3,0),before=point.clone().project(c);
  expect(history.update(c,640,360,frame(0),.5)).toBe(0);
  if(move==='pan')c.position.x=.2;else if(move==='rotate')c.rotation.y=.08;else{c.zoom=1.12;c.updateProjectionMatrix();}
  c.updateMatrixWorld();const current=point.clone().project(c);
  expect(history.update(c,640,360,frame(1000/60),.5)).toBeCloseTo(.5,10);
  const previous=new Vector4(current.x,current.y,current.z,1).applyMatrix4(history.reprojection);
  expect(previous.x/previous.w).toBeCloseTo(before.x,10);expect(previous.y/previous.w).toBeCloseTo(before.y,10);
 }
});
test('motion exposure remains consistent at 30, 60 and 120 fps',()=>{
 const lengths:number[]=[];
 for(const fps of [30,60,120]){
  const c=camera(),history=new MotionBlurHistory();history.update(c,640,360,frame(0),.5);
  c.position.x=6/fps;c.updateMatrixWorld();const point=new Vector3(0,0,0).project(c);
  const scale=history.update(c,640,360,frame(1000/fps),.5);
  const previous=new Vector4(point.x,point.y,point.z,1).applyMatrix4(history.reprojection);
  lengths.push(Math.abs(previous.x/previous.w-point.x)*scale);
 }
 expect(lengths[0]).toBeCloseTo(lengths[1]!,10);expect(lengths[1]).toBeCloseTo(lengths[2]!,10);
});
test('stationary frames, cuts, resize and long or invalid frame gaps do not blur',()=>{
 const c=camera(),h=new MotionBlurHistory();h.update(c,640,360,frame(0),.5);
 expect(h.update(c,640,360,frame(16),.5)).toBe(0);
 c.position.x=.1;expect(h.update(c,640,360,frame(32),.5)).toBeGreaterThan(0);
 c.position.x=.2;expect(h.update(c,640,360,frame(48,'cut'),.5)).toBe(0);
 c.position.x=.3;expect(h.update(c,800,450,frame(64,'cut'),.5)).toBe(0);
 c.position.x=.4;expect(h.update(c,800,450,frame(400,'cut'),.5)).toBe(0);
 c.position.x=.5;expect(h.update(c,800,450,frame(400,'cut'),.5)).toBe(0);
 c.position.x=.6;expect(h.update(c,800,450,frame(NaN,'cut'),.5)).toBe(0);
 expect(h.update(c,800,450,frame(416,'cut'),.5)).toBe(0);
 c.position.x=.7;expect(h.update(c,800,450,frame(432,'cut'),.5)).toBeGreaterThan(0);
 h.reset();c.position.x=.8;expect(h.update(c,800,450,frame(448,'cut'),.5)).toBe(0);
});
test('independent view histories cannot borrow another camera motion',()=>{
 const a=camera(),b=camera(),ha=new MotionBlurHistory(),hb=new MotionBlurHistory();
 ha.update(a,320,360,frame(0),.5);hb.update(b,320,360,frame(0),.5);
 a.position.x=.2;expect(ha.update(a,320,360,frame(16),.5)).toBeGreaterThan(0);
 expect(hb.update(b,320,360,frame(16),.5)).toBe(0);
 b.zoom=1.2;b.updateProjectionMatrix();expect(hb.update(b,320,360,frame(32),.5)).toBeGreaterThan(0);
 expect(ha.update(a,320,360,frame(32),.5)).toBe(0);
});
