import {expect,test} from 'bun:test';
import {MathUtils,PerspectiveCamera,Vector3} from 'three';
import type {CameraPlan,CameraPose,SeatTransform,Vec3} from '../../src/contracts/domain.ts';
import {samplePlan,wideFaces,widePose,type AvatarExtent} from '../../src/domain/camera-planner.ts';
import {TABLE} from '../../src/domain/defaults.ts';
import {AUTO_WIDE_DWELL_MS,AUTO_WIDE_ENTRY_MS,AUTO_WIDE_SWEEP_MS,planWideMotion} from '../../src/domain/wide-motion-planner.ts';
import {makeLayout,perimeter,pointAtDistance} from '../../src/geometry/capsule.ts';
import {plateFramePoints} from '../../src/geometry/desk-props.ts';
import {DEFAULT_DIRECTION,type DirectionSettings} from '../../src/studio/direction.ts';

function setup(capacity:number,extent?:AvatarExtent,offsetZ=0,settings:DirectionSettings=DEFAULT_DIRECTION){
 const layout=makeLayout(capacity),seats=new Map(layout.seats.map((seat,i)=>[String(i),{...seat,position:[seat.position[0],seat.position[1],seat.position[2]+offsetZ],faceAnchor:[seat.faceAnchor[0],seat.faceAnchor[1],seat.faceAnchor[2]+offsetZ]} as SeatTransform]));
 const extents=new Map([...seats.keys()].flatMap(id=>extent?[[id,extent] as const]:[]));
 const pose=widePose(layout.straightLength,extents.values(),offsetZ,settings.wideHeightRatio,wideFaces(seats,extents),settings.nearClip);
 const previous:CameraPlan={id:7,shot:{kind:'WIDE',userIds:[]},reason:'IDLE',transition:'CUT',from:pose,to:pose,startMs:0,durationMs:0};
 return {layout,seats,extents,previous};
}

/** Project explicit avatar corners, nameplates and a denser table perimeter than
 * the planner uses, including low GS faces below the body's tabletop crop. */
function framePoints(seats:ReadonlyMap<string,SeatTransform>,extents:ReadonlyMap<string,AvatarExtent>,straightLength:number,offsetZ:number):Vec3[]{
 const points:Vec3[]=[];
 for(const [id,seat] of seats){
  const extent=extents.get(id)??{halfWidth:.28,topY:1.53,bottomY:.97};
  const tangent=new Vector3(seat.inward[2],0,-seat.inward[0]);
  for(const x of [-extent.halfWidth,extent.halfWidth])for(const y of [Math.max(TABLE.topY+.05,extent.bottomY),extent.topY])for(const z of [extent.back??-extent.halfWidth*.5,extent.front??extent.halfWidth*.5]){
   const point=new Vector3().fromArray(seat.faceAnchor).addScaledVector(tangent,x).addScaledVector(new Vector3().fromArray(seat.inward),z);point.y=y;points.push(point.toArray() as Vec3);
  }
  if(extent.faceBack!==undefined&&extent.faceFront!==undefined)for(const x of [-(extent.faceHalfWidth??.28),extent.faceHalfWidth??.28])for(const y of [-(extent.faceHalfHeight??.28),extent.faceHalfHeight??.28])for(const z of [extent.faceBack,extent.faceFront]){
   points.push(new Vector3().fromArray(seat.faceAnchor).addScaledVector(tangent,x).addScaledVector(new Vector3().fromArray(seat.inward),z).add(new Vector3(0,y,0)).toArray() as Vec3);
  }
  points.push(...plateFramePoints(seat));
 }
 const radius=TABLE.innerRadius+TABLE.ringWidth+.04,total=perimeter(radius,straightLength);
 for(let i=0;i<360;i++){
  const p=pointAtDistance(radius,straightLength,total*i/360);
  for(const y of [TABLE.topY-TABLE.thickness-.005,TABLE.topY])points.push([p.x,y,p.z+offsetZ]);
 }
 return points;
}
function expectFramed(pose:CameraPose,points:readonly Vec3[],near:number){
 const camera=new PerspectiveCamera(pose.fov,16/9,near,1000);camera.position.fromArray(pose.position);camera.lookAt(...pose.target);camera.updateMatrixWorld(true);
 const projected=new Vector3();
 expect([...pose.position,...pose.target,pose.fov].every(Number.isFinite)).toBe(true);
 for(const point of points){
  projected.fromArray(point).project(camera);
  expect(projected.z).toBeGreaterThanOrEqual(-1);expect(projected.z).toBeLessThan(1);
  expect(Math.abs(projected.x)).toBeLessThanOrEqual(.94);expect(Math.abs(projected.y)).toBeLessThanOrEqual(.94);
 }
}

for(const capacity of [4,8,16,32])test(`idle wide keeps the table, avatars and nameplates framed for ${capacity} seats`,()=>{
 const {layout,seats,extents,previous}=setup(capacity),motion=planWideMotion(previous,seats,layout.straightLength,30_000,extents);
 expect(motion).not.toBeNull();
 const {entry,sweep}=motion!,points=framePoints(seats,extents,layout.straightLength,0);
 expect(AUTO_WIDE_DWELL_MS).toBe(30_000);expect(entry.durationMs).toBe(AUTO_WIDE_ENTRY_MS);expect(sweep.durationMs).toBe(AUTO_WIDE_SWEEP_MS);
 expect(entry.from).toEqual(samplePlan(previous,30_000));expect(sweep.from).toEqual(entry.to);
 expect(entry.transition).toBe('MOVE');expect(sweep.transition).toBe('MOVE');expect(sweep.reason).toBe('AUTO_WIDE_MOTION');
 expect(sweep.from.position[0]).toBeLessThan(0);expect(sweep.to.position[0]).toBeGreaterThan(0);
 expect(sweep.from.target).toEqual(sweep.to.target);expect(sweep.to.position[1]).toBeGreaterThanOrEqual(previous.to.position[1]);
 for(const plan of [entry,sweep]){
  expect(samplePlan(plan,plan.startMs)).toEqual(plan.from);expect(samplePlan(plan,plan.startMs+plan.durationMs)).toEqual(plan.to);
  for(let i=0;i<=100;i++)expectFramed(samplePlan(plan,plan.startMs+plan.durationMs*i/100),points,DEFAULT_DIRECTION.nearClip);
 }
 const reverse:CameraPlan={...sweep,from:sweep.to,to:sweep.from,startMs:sweep.startMs+sweep.durationMs};
 for(let i=0;i<=20;i++){
  const forward=samplePlan(sweep,sweep.startMs+sweep.durationMs*i/20),backward=samplePlan(reverse,reverse.startMs+reverse.durationMs*(1-i/20));
  for(let axis=0;axis<3;axis++)expect(backward.position[axis]!).toBeCloseTo(forward.position[axis]!,9);
 }
 const inclination=Math.atan2(sweep.to.position[1]-sweep.to.target[1],Math.hypot(sweep.to.position[0]-sweep.to.target[0],sweep.to.position[2]-sweep.to.target[2]));
 expect(MathUtils.radToDeg(inclination)).toBeGreaterThanOrEqual(19.9);
});

test('tall and deep avatars, lowered GS faces, table offsets and near clip remain framed',()=>{
 const settings={...DEFAULT_DIRECTION,nearClip:1},offsetZ=9,extent:AvatarExtent={halfWidth:.85,topY:3.8,bottomY:.15,back:-1.1,front:1.1,faceHalfWidth:.4,faceHalfHeight:1.0,faceBack:-1.2,faceFront:1.2};
 for(const capacity of [4,8,16,32]){
  const {layout,seats,extents,previous}=setup(capacity,extent,offsetZ,settings),motion=planWideMotion(previous,seats,layout.straightLength,40_000,extents,offsetZ,settings);
  expect(motion).not.toBeNull();
  const points=framePoints(seats,extents,layout.straightLength,offsetZ);
  for(const plan of [motion!.entry,motion!.sweep])for(let i=0;i<=100;i++)expectFramed(samplePlan(plan,plan.startMs+plan.durationMs*i/100),points,settings.nearClip);
 }
});

test('an already high configured wide is never lowered by its loop',()=>{
 const settings={...DEFAULT_DIRECTION,wideHeightRatio:1},scene=setup(16,undefined,-7,settings);
 const motion=planWideMotion(scene.previous,scene.seats,scene.layout.straightLength,30_000,scene.extents,-7,settings)!;
 expect(motion).not.toBeNull();
 for(const plan of [motion.entry,motion.sweep])for(let i=0;i<=100;i++)expect(samplePlan(plan,plan.startMs+plan.durationMs*i/100).position[1]).toBeGreaterThanOrEqual(scene.previous.to.position[1]-1e-9);
});

test('cannot start from an unframed pose or produce nonfinite and unbounded paths',()=>{
 const scene=setup(8),unframed={position:[0,1,0],target:[0,1,-1],fov:45} as CameraPose;
 expect(planWideMotion({...scene.previous,from:unframed,to:unframed},scene.seats,scene.layout.straightLength,30_000)).toBeNull();
 expect(planWideMotion(scene.previous,scene.seats,scene.layout.straightLength,NaN)).toBeNull();
 const invalid=new Map([['0',{halfWidth:Infinity,topY:2,bottomY:1}]]);
 expect(planWideMotion(scene.previous,scene.seats,scene.layout.straightLength,30_000,invalid)).toBeNull();
 const far={...scene.previous.to,position:[0,2,2000] as Vec3};
 expect(planWideMotion({...scene.previous,from:far,to:far},scene.seats,scene.layout.straightLength,30_000)).toBeNull();
});
