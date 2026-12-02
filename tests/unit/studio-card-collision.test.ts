import {expect,test} from 'bun:test';
import {Box3,Euler,Matrix3,Matrix4,Quaternion,Vector3} from 'three';
import {OBB} from 'three/addons/math/OBB.js';
import {buildStudioCardColliders,fitStudioCard,studioCardSweepInterval,STUDIO_CARD_CLEARANCE,type StudioCardCollider} from '../../src/studio/card-collision.ts';
import {DEFAULT_STUDIO_SCENE,STUDIO_COLLISION_VERSION,type StudioCollisionBox,type StudioScene} from '../../src/studio/manifest.ts';

const v=(x:number,y:number,z:number)=>new Vector3(x,y,z);
const axes=(x=.5,y=.5,z=.005):[Vector3,Vector3,Vector3]=>[v(x,0,0),v(0,y,0),v(0,0,z)];
const transform={position:[0,0,0] as const,yawDeg:0,scale:[1,1,1] as const};
const proxy=(min:[number,number,number],max:[number,number,number]):StudioCollisionBox=>({min,max});
function scene(boxes:StudioCollisionBox[],overrides:Partial<StudioScene>={}):StudioScene{
 return {...DEFAULT_STUDIO_SCENE,broadcast:{enabled:false,title:'',subtitle:''},objects:[{id:'room',kind:'model',bundleId:'a'.repeat(64),transform,collisionVersion:STUDIO_COLLISION_VERSION,collisionBoxes:boxes}],...overrides};
}
function obstacles(boxes:StudioCollisionBox[]):StudioCardCollider[]{return buildStudioCardColliders(scene(boxes),0);}
function checkClear(position:Vector3,halfAxes:readonly [Vector3,Vector3,Vector3],colliders:readonly StudioCardCollider[]):void{
 expect(colliders.every(collider=>studioCardSweepInterval(position,halfAxes,v(0,0,0),collider)===undefined)).toBe(true);
}

test('continuous outward sweep stops before a thin wall even when the desired endpoint is outside it',()=>{
 const colliders=obstacles([proxy([2,0,-5],[2.001,4,5])]),halfAxes=axes(.45,.5,.005),desired=v(4,1.8,0),inner=v(0,1.8,0);
 const fitted=fitStudioCard({desired,inner,halfAxes,colliders});
 expect(fitted.visible).toBe(true);expect(fitted.position.x).toBeCloseTo(2-.45-STUDIO_CARD_CLEARANCE-.0001,6);
 expect(fitted.position.y).toBe(1.8);expect(fitted.position.z).toBe(0);checkClear(fitted.position,halfAxes,colliders);
 expect(desired.toArray()).toEqual([4,1.8,0]);expect(inner.toArray()).toEqual([0,1.8,0]);
});

test('a rolled card is stopped by a wall touching only its corner, while center stays clear',()=>{
 const colliders=obstacles([proxy([1.6,0,-2],[1.62,4,2])]),rotation=new Matrix4().makeRotationZ(Math.PI/4),halfAxes=axes(.6,1,.005).map(axis=>axis.applyMatrix4(rotation)) as [Vector3,Vector3,Vector3];
 const fitted=fitStudioCard({desired:v(1.3,2,0),inner:v(0,2,0),halfAxes,colliders});
 expect(fitted.visible).toBe(true);expect(fitted.position.x).toBeLessThan(.5);checkClear(fitted.position,halfAxes,colliders);
});

test('a low ceiling lowers the whole card and an initially above-roof endpoint cannot bypass it',()=>{
 const colliders=obstacles([proxy([-5,0,-5],[5,.01,5]),proxy([-5,3,-5],[5,3.01,5])]),halfAxes=axes(.8,.6,.005);
 for(const y of [2.7,3.8]){
  const fitted=fitStudioCard({desired:v(2,y,0),inner:v(0,y,0),halfAxes,colliders});
  expect(fitted.visible).toBe(true);expect(fitted.position.x).toBe(2);expect(fitted.position.y).toBeCloseTo(3-.6-STUDIO_CARD_CLEARANCE,8);checkClear(fitted.position,halfAxes,colliders);
 }
 const unreachable=fitStudioCard({desired:v(2,5,0),inner:v(0,5,0),halfAxes,colliders});expect(unreachable.visible).toBe(false);
});

test('floor correction is bounded and cannot put a card below the reference cavity',()=>{
 const colliders=obstacles([proxy([-5,0,-5],[5,.02,5])]),halfAxes=axes(.5,.75,.005);
 const fitted=fitStudioCard({desired:v(2,.4,0),inner:v(0,.4,0),halfAxes,colliders});
 expect(fitted.visible).toBe(true);expect(fitted.position.y).toBeCloseTo(.02+.75+STUDIO_CARD_CLEARANCE);checkClear(fitted.position,halfAxes,colliders);
 const outside=fitStudioCard({desired:v(2,-2,0),inner:v(0,-2,0),halfAxes,colliders});expect(outside.visible).toBe(false);
});

test('cards larger than the cavity are hidden without changing text size or escaping through the roof',()=>{
 const colliders=obstacles([proxy([-5,0,-5],[5,.01,5]),proxy([-5,2.5,-5],[5,2.51,5])]),halfAxes=axes(.5,1.4,.005),before=halfAxes.map(axis=>axis.toArray());
 const fitted=fitStudioCard({desired:v(2,1.5,0),inner:v(0,1.5,0),halfAxes,colliders});
 expect(fitted.visible).toBe(false);expect(halfAxes.map(axis=>axis.toArray())).toEqual(before);expect(fitted.position.toArray()).toEqual([2,1.5,0]);
});

test('a point reference inside the studio is independent of a tall card center required to clear the floor',()=>{
 const colliders=obstacles([proxy([-5,-.01,-5],[5,0,5]),proxy([-5,5,-5],[5,5.01,5])]),halfAxes=axes(.8,1.5,.005);
 const fitted=fitStudioCard({desired:v(2,1.4,0),inner:v(0,1.4,0),halfAxes,colliders,referenceY:1.25});
 expect(fitted.visible).toBe(true);expect(fitted.position.y).toBeCloseTo(1.5+STUDIO_CARD_CLEARANCE);checkClear(fitted.position,halfAxes,colliders);
});

test('a lower roof encountered outward is fitted before the sweep and conflicting constraints stop at the last safe position',()=>{
 const halfAxes=axes(.25,.5,.005),inner=v(0,3,0),desired=v(4,3,0);
 const roof=obstacles([proxy([2,2.5,-3],[5,2.51,3])]);
 const lowered=fitStudioCard({inner,desired,halfAxes,colliders:roof});expect(lowered.visible).toBe(true);expect(lowered.position.x).toBe(4);expect(lowered.position.y).toBeCloseTo(2.5-.5-STUDIO_CARD_CLEARANCE);
 const blocked=obstacles([proxy([-1,.95,-3],[5,1,3]),proxy([2,1.6,-3],[5,1.61,3])]);
 const retreated=fitStudioCard({inner:v(0,1.8,0),desired:v(4,1.8,0),halfAxes,colliders:blocked});
 expect(retreated.visible).toBe(true);expect(retreated.position.x).toBeLessThan(1.75);expect(retreated.position.x).toBeGreaterThan(1.7);checkClear(retreated.position,halfAxes,blocked);
});

test('an obstructed inner footprint hides the card and never relocates farther inward or sideways',()=>{
 const colliders=obstacles([proxy([-.2,0,-2],[.2,4,2])]);
 const fitted=fitStudioCard({desired:v(4,2,0),inner:v(0,2,0),halfAxes:axes(),colliders});expect(fitted.visible).toBe(false);
});

test('camera shear and pitch keep every corner inside the studio using the actual half-edge vectors',()=>{
 const transform=new Matrix4().makeRotationFromEuler(new Euler(.25,.4,.3)).premultiply(new Matrix4().makeScale(.6,1.3,1.8));
 const halfAxes=axes(.8,.7,.005).map(axis=>axis.applyMatrix4(transform)) as [Vector3,Vector3,Vector3];
 expect(Math.abs(halfAxes[0].dot(halfAxes[1]))).toBeGreaterThan(.01);
 const colliders=obstacles([proxy([2,0,-6],[2.05,4,6]),proxy([-5,3,-6],[5,3.05,6])]);
 const fitted=fitStudioCard({desired:v(3,2.8,.5),inner:v(0,2.8,0),halfAxes,colliders});
 expect(fitted.visible).toBe(true);checkClear(fitted.position,halfAxes,colliders);
 const t=fitted.position.x/3;expect(fitted.position.z).toBeCloseTo(.5*t,8);expect(t).toBeGreaterThanOrEqual(0);expect(t).toBeLessThanOrEqual(1);
 for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1]){
  const corner=fitted.position.clone().addScaledVector(halfAxes[0],x).addScaledVector(halfAxes[1],y).addScaledVector(halfAxes[2],z);
  expect(corner.x).toBeLessThan(2);expect(corner.y).toBeLessThan(3);
 }
});

test('collision fitting is deterministic and independent of collider order, other cameras or earlier frames',()=>{
 const colliders=obstacles([proxy([-5,0,-5],[5,.02,5]),proxy([-5,3,-5],[5,3.01,5]),proxy([2,0,-5],[2.02,4,5])]);
 const input={desired:v(4,2.7,0),inner:v(0,2.7,0),halfAxes:axes(.5,.6,.005),colliders};
 const first=fitStudioCard(input);
 fitStudioCard({...input,halfAxes:axes(1.1,1.8,.005)});fitStudioCard({...input,desired:v(-3,.2,0)});
 expect(fitStudioCard(input)).toEqual(first);expect(fitStudioCard({...input,colliders:[...colliders].reverse()})).toEqual(first);
});

test('model rotation, nonuniform scale and off-origin boxes are transformed once relative to the table',()=>{
 const definition=scene([proxy([1,0,2],[3,2,4])]);definition.tableAnchor={position:[10,2,3],yawDeg:90};
 const model=definition.objects[0]!;if(model.kind!=='model')throw Error('fixture');model.transform={position:[10,2,3],yawDeg:120,scale:[2,1,3]};
 const [result]=buildStudioCardColliders(definition,0);expect(result).toBeDefined();
 const expectedMatrix=new Matrix4().compose(v(0,0,0),new Quaternion().setFromAxisAngle(v(0,1,0),Math.PI/6),v(2,1,3));
 const expectedCenter=v(2,1,3).applyMatrix4(expectedMatrix);expect(result!.obb.center.distanceTo(expectedCenter)).toBeLessThan(1e-10);
  expect(result!.obb.halfSize.distanceTo(v(2,1,3))).toBeLessThan(1e-12);expect(Math.abs(result!.axes[0].z)).toBeCloseTo(.5);
 const outside=result!.bounds.max.clone().add(v(-.001,-.001,-.001));expect(result!.bounds.containsPoint(outside)).toBe(true);expect(result!.obb.containsPoint(outside)).toBe(false);
});

test('explicit card opt-out, hidden studio, legacy proxies and speaker-bound models never supply blockers',()=>{
 const definition=scene([proxy([-1,0,-1],[1,3,1])]);
 expect(buildStudioCardColliders({...definition,cardCollisionEnabled:false},0)).toEqual([]);
 expect(buildStudioCardColliders(definition,17)).toEqual([]);
 expect(buildStudioCardColliders({...definition,tableEnvelope:{maxStraightLength:1,overflow:'warn-only'}},17)).toHaveLength(1);
 const model=definition.objects[0]!;if(model.kind!=='model')throw Error('fixture');
 expect(buildStudioCardColliders({...definition,objects:[{...model,collisionVersion:undefined}]},0)).toEqual([]);
 expect(buildStudioCardColliders({...definition,objects:[{...model,speakerUserId:'123'}]},0)).toEqual([]);
 expect(buildStudioCardColliders({...definition,avatarCollisionEnabled:false},0)).toHaveLength(1);
 const desired=v(3,4,5);expect(fitStudioCard({desired,inner:v(0,0,0),halfAxes:axes(),colliders:[]})).toEqual({position:desired,visible:true});
});

test('primitive box/plane and standard broadcast structural dimensions share the displayed table frame',()=>{
 const definition=scene([],{objects:[{id:'floor',kind:'plane',size:[10,8],color:'#ffffff',transform},{id:'wall',kind:'box',size:[.2,4,5],color:'#ffffff',transform:{...transform,position:[2,2,0]}}]});
 const primitive=buildStudioCardColliders(definition,0);expect(primitive).toHaveLength(2);expect(primitive[0]!.obb.halfSize.toArray()).toEqual([5,.005,4]);
 const broadcast=buildStudioCardColliders({...DEFAULT_STUDIO_SCENE,tableAnchor:{position:[20,3,-10],yawDeg:53}},4,2);
 expect(broadcast).toHaveLength(4);expect(broadcast[0]!.obb.center.toArray()).toEqual([0,3.45,-3.7]);
 expect(broadcast[1]!.bounds.min.x).toBeCloseTo(-7.09);expect(broadcast[2]!.bounds.max.x).toBeCloseTo(7.09);
 expect(broadcast[3]!.bounds.min.z).toBe(-7);expect(broadcast[3]!.bounds.max.z).toBe(11);expect(broadcast[3]!.obb.center.y).toBeCloseTo(-.045);
});

test('continuous SAT agrees with Three OBB for rotated static overlaps and Box3 on axis-aligned pairs',()=>{
 const colliders=obstacles([proxy([-1,-1,-1],[1,1,1])]);
 for(let i=0;i<100;i++){
  const matrix=new Matrix4().makeRotationFromEuler(new Euler(i*.17,i*.31,i*.07)),halfAxes=axes(.6,.8,.3).map(axis=>axis.applyMatrix4(matrix)) as [Vector3,Vector3,Vector3];
  const center=v(Math.sin(i*1.7)*2,Math.sin(i*.3)*2,Math.cos(i*.9)*2),obb=new OBB(center.clone(),v(.6,.8,.3),new Matrix3().setFromMatrix4(matrix));
  expect(studioCardSweepInterval(center,halfAxes,v(0,0,0),colliders[0]!)!==undefined).toBe(obb.intersectsOBB(colliders[0]!.obb));
 }
 for(let x=-2;x<=2;x+=.2){
  const center=v(x,.2,.1),body=new Box3(center.clone().sub(v(.5,.5,.005)),center.clone().add(v(.5,.5,.005)));
  expect(studioCardSweepInterval(center,axes(),v(0,0,0),colliders[0]!)!==undefined).toBe(body.intersectsBox(colliders[0]!.bounds));
 }
 const hit=studioCardSweepInterval(v(-3,0,0),axes(),v(6,0,0),colliders[0]!);expect(hit!.enter).toBeCloseTo(.25);expect(hit!.exit).toBeCloseTo(.75);
});

test('indexed broad phase preserves the same result with 8192 distant and nearby proxies',()=>{
 const many:StudioCollisionBox[]=[proxy([2,0,-5],[2.01,4,5])];
 for(let i=1;i<8192;i++){const x=100+(i%91)*2,z=100+Math.floor(i/91)*2;many.push(proxy([x,0,z],[x+.1,3,z+.1]));}
 const colliders=obstacles(many),input={desired:v(4,1.8,0),inner:v(0,1.8,0),halfAxes:axes()};
 const expected=fitStudioCard({...input,colliders:colliders.slice(0,1)});
 for(let i=0;i<100;i++)expect(fitStudioCard({...input,colliders})).toEqual(expected);
});

test('invalid card input is hidden with a finite fallback position',()=>{
 const colliders=obstacles([proxy([2,0,-3],[2.01,4,3])]);
 const result=fitStudioCard({desired:v(NaN,2,0),inner:v(0,2,0),halfAxes:axes(),colliders});expect(result.visible).toBe(false);expect(result.position.toArray()).toEqual([0,2,0]);
 expect(fitStudioCard({desired:v(0,2,0),inner:v(0,2,0),halfAxes:[v(Infinity,0,0),v(0,.5,0),v(0,0,.005)],colliders}).visible).toBe(false);
});
