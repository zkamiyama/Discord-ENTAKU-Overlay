import * as THREE from 'three';
import {MAX_MODEL_COLLISION_BOXES,type StudioCollisionBox} from '../../studio/manifest.ts';

const CELL_SIZE=.25,MIN_THICKNESS=.01,PRECISION=1e-6;
const MAX_WORK=4_000_000,MAX_CELLS=131_072,MAX_NODES=65_536,YIELD_INTERVAL=4096;
const marker=(object:THREE.Object3D)=>/^COLLIDER(?:_|$)/i.test(object.name);
function marked(object:THREE.Object3D,root:THREE.Object3D):boolean{
 for(let node:THREE.Object3D|null=object;node;node=node.parent){
  if(marker(node))return true;if(node===root)break;
 }
 return false;
}
export function hideStudioCollisionMarkers(root:THREE.Object3D):void{
 root.traverse(object=>{if(object!==root&&marker(object))object.visible=false;});
}
const validPoint=(point:THREE.Vector3)=>Number.isFinite(point.x)&&Number.isFinite(point.y)&&Number.isFinite(point.z)&&Math.max(Math.abs(point.x),Math.abs(point.y),Math.abs(point.z))<=999999;
const valid=(box:THREE.Box3)=>!box.isEmpty()&&validPoint(box.min)&&validPoint(box.max);
const complexity=()=>{throw Error('STUDIO_COLLISION_COMPLEXITY_LIMIT');};

/** Shared across every mesh/instance and the compaction pass. Small meshes must
 * not individually reset the CPU or memory budget of an imported scene. */
class WorkBudget{
 private used=0;
 private nextYield=YIELD_INTERVAL;
 constructor(private readonly signal?:AbortSignal){}
 check(cost=0):void{
  this.signal?.throwIfAborted();
  if(!Number.isSafeInteger(cost)||cost<0||cost>MAX_WORK-this.used)complexity();
 }
 step():boolean{
  this.used++;if(this.used>MAX_WORK)complexity();
  if(this.used<this.nextYield)return false;
  this.nextYield=this.used+YIELD_INTERVAL;return true;
 }
 async yield():Promise<void>{
  this.check();await new Promise<void>(resolve=>setTimeout(resolve,0));this.check();
 }
}

/** Only merge boxes whose union is itself a box. In particular, reducing the
 * count must never bridge an unoccupied cell between separate room surfaces. */
async function compactRectangles(input:THREE.Box3[],budget:WorkBudget):Promise<THREE.Box3[]>{
 let boxes=input;
 for(let pass=0;pass<3;pass++){
  const previous=boxes.length;
  for(const axis of [0,2,1]){
   const a=(axis+1)%3,b=(axis+2)%3,groups=new Map<string,THREE.Box3[]>();
   for(const box of boxes){
    const key=[box.min.getComponent(a),box.max.getComponent(a),box.min.getComponent(b),box.max.getComponent(b)].join(',');
    const group=groups.get(key);if(group)group.push(box);else groups.set(key,[box]);
    if(budget.step())await budget.yield();
   }
   const merged:THREE.Box3[]=[];
   for(const group of groups.values()){
    group.sort((left,right)=>left.min.getComponent(axis)-right.min.getComponent(axis)||left.max.getComponent(axis)-right.max.getComponent(axis));
    let current:THREE.Box3|undefined;
    for(const box of group){
     if(current&&box.min.getComponent(axis)<=current.max.getComponent(axis))current.union(box);
     else{current=box;merged.push(box);}
     if(budget.step())await budget.yield();
    }
   }
   boxes=merged;budget.check();
  }
  if(boxes.length===previous)break;
 }
 return boxes;
}

/** Round outwards, not to the nearest value. This retains the covered surface
 * while giving coplanar triangles stable bounds despite floating point noise. */
function snapOutwards(box:THREE.Box3):void{
 for(let axis=0;axis<3;axis++){
  box.min.setComponent(axis,Math.floor(box.min.getComponent(axis)/PRECISION)*PRECISION);
  box.max.setComponent(axis,Math.ceil(box.max.getComponent(axis)/PRECISION)*PRECISION);
 }
}

function vertex(mesh:THREE.Mesh,at:number,target:THREE.Vector3,matrix:THREE.Matrix4):void{
 const geometry=mesh.geometry,index=geometry.index,position=geometry.getAttribute('position');
 const id=index?index.getX(at):at;
 if(!Number.isSafeInteger(id)||id<0||id>=position.count)throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
 mesh.getVertexPosition(id,target).applyMatrix4(matrix);
 if(!validPoint(target))throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
}

function drawRange(geometry:THREE.BufferGeometry):[number,number]|undefined{
 const position=geometry.getAttribute('position');if(!position)return;
 const total=geometry.index?.count??position.count,{start,count}=geometry.drawRange;
 if(!Number.isSafeInteger(total)||total<0||!Number.isSafeInteger(start)||start<0||count!==Infinity&&(!Number.isSafeInteger(count)||count<0))throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
 return [Math.min(start,total),Math.min(total,start+count)];
}

/** Classify actual triangles with Three.js' SAT test, then intersect the cell
 * with the triangle's bounds. Horizontal floors/ceilings retain their real Y
 * extent instead of becoming a full-height voxel. Other surfaces overestimate
 * by at most one cell; an empty cell is never occupied by a mesh-level AABB. */
async function collectSurfaceCells(mesh:THREE.Mesh,matrix:THREE.Matrix4,cells:Map<string,THREE.Box3>,budget:WorkBudget):Promise<void>{
 const range=drawRange(mesh.geometry);if(!range)return;
 const [start,end]=range,count=Math.floor((end-start)/3);
 budget.check(count);
 const triangle=new THREE.Triangle(),bounds=new THREE.Box3(),cell=new THREE.Box3(),fragment=new THREE.Box3(),normal=new THREE.Vector3();
 for(let at=start;at+2<end;at+=3){
  if(budget.step())await budget.yield();
  vertex(mesh,at,triangle.a,matrix);vertex(mesh,at+1,triangle.b,matrix);vertex(mesh,at+2,triangle.c,matrix);
  if(triangle.getNormal(normal).lengthSq()===0)continue;
  bounds.makeEmpty().expandByPoint(triangle.a).expandByPoint(triangle.b).expandByPoint(triangle.c);
  const minX=Math.floor(bounds.min.x/CELL_SIZE),minY=Math.floor(bounds.min.y/CELL_SIZE),minZ=Math.floor(bounds.min.z/CELL_SIZE);
  const maxX=Math.max(minX,Math.ceil(bounds.max.x/CELL_SIZE)-1),maxY=Math.max(minY,Math.ceil(bounds.max.y/CELL_SIZE)-1),maxZ=Math.max(minZ,Math.ceil(bounds.max.z/CELL_SIZE)-1);
  budget.check((maxX-minX+1)*(maxY-minY+1)*(maxZ-minZ+1));
  for(let x=minX;x<=maxX;x++)for(let y=minY;y<=maxY;y++)for(let z=minZ;z<=maxZ;z++){
   if(budget.step())await budget.yield();
   cell.min.set(x*CELL_SIZE,y*CELL_SIZE,z*CELL_SIZE);cell.max.set((x+1)*CELL_SIZE,(y+1)*CELL_SIZE,(z+1)*CELL_SIZE);
   if(!cell.intersectsTriangle(triangle))continue;
   fragment.copy(bounds).intersect(cell);
   const key=x+','+y+','+z,existing=cells.get(key);
   if(existing)existing.union(fragment);
   else{
    if(cells.size>=MAX_CELLS)complexity();
    cells.set(key,fragment.clone());
   }
  }
 }
}

/** A COLLIDER_* is deliberately an authored solid box. Compute each instance's
 * own bounds; an InstancedMesh's aggregate bounds would fill the gaps between
 * its instances, even when the user supplied separate collision markers. */
async function explicitBounds(mesh:THREE.Mesh,matrix:THREE.Matrix4,budget:WorkBudget):Promise<THREE.Box3|undefined>{
 const range=drawRange(mesh.geometry);if(!range)return;
 const [start,end]=range;
 budget.check(end-start);
 const box=new THREE.Box3(),point=new THREE.Vector3();
 for(let at=start;at<end;at++){
  if(budget.step())await budget.yield();
  vertex(mesh,at,point,matrix);box.expandByPoint(point);
 }
 return box.isEmpty()?undefined:box;
}

/** Use loaded GLTFLoader geometry in model-local space. Automatic proxies cover
 * mesh surfaces, including small/combined room shells. Explicit COLLIDER_*
 * meshes keep their solid-box meaning. A scene that cannot fit the bounded
 * surface representation fails rather than replacing empty space by a box. */
export async function collectStudioCollisionBoxes(root:THREE.Object3D,limit=MAX_MODEL_COLLISION_BOXES,signal?:AbortSignal):Promise<StudioCollisionBox[]>{
 if(!Number.isSafeInteger(limit)||limit<1||limit>MAX_MODEL_COLLISION_BOXES)throw Error('STUDIO_COLLISION_LIMIT');
 const budget=new WorkBudget(signal);budget.check();
 const all:THREE.Mesh[]=[],visible:THREE.Mesh[]=[];let nodes=0;
 root.traverse(object=>{if(++nodes>MAX_NODES)complexity();if(object instanceof THREE.Mesh&&marked(object,root))all.push(object);});
 root.traverseVisible(object=>{if(object instanceof THREE.Mesh)visible.push(object);});
 root.updateWorldMatrix(true,true);
 if(!Number.isFinite(root.matrixWorld.determinant())||root.matrixWorld.determinant()===0)throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
 const inverse=root.matrixWorld.clone().invert(),explicit=all.length>0,meshes=explicit?all:visible;
 const cells=new Map<string,THREE.Box3>(),boxes:THREE.Box3[]=[];
 for(const mesh of meshes){
  budget.check();
  const base=new THREE.Matrix4().multiplyMatrices(inverse,mesh.matrixWorld);
  if(mesh instanceof THREE.SkinnedMesh)mesh.skeleton.update();
  const instanced=mesh instanceof THREE.InstancedMesh,instances=instanced?mesh.count:1;
  budget.check(instances);
  const source=instanced?new THREE.Mesh(mesh.geometry,mesh.material):mesh,instance=new THREE.Matrix4(),matrix=new THREE.Matrix4();
  for(let i=0;i<instances;i++){
   if(budget.step())await budget.yield();budget.check();
   matrix.copy(base);
   if(instanced){mesh.getMatrixAt(i,instance);matrix.multiply(instance);if(mesh.morphTexture)mesh.getMorphAt(i,source);}
   if(explicit){const box=await explicitBounds(source,matrix,budget);if(box)boxes.push(box);if(boxes.length>MAX_CELLS)complexity();}
   else await collectSurfaceCells(source,matrix,cells,budget);
  }
 }
 if(!explicit)for(const box of cells.values())boxes.push(box);
 for(const box of boxes){snapOutwards(box);if(budget.step())await budget.yield();}
 const compact=await compactRectangles(boxes,budget);
 if(compact.length>limit)complexity();
 budget.check();
 return compact.map(box=>{
  // A triangle may have zero thickness. Add only the small collision skin.
  for(let axis=0;axis<3;axis++)if(box.max.getComponent(axis)-box.min.getComponent(axis)<MIN_THICKNESS){
   const middle=(box.min.getComponent(axis)+box.max.getComponent(axis))/2;
   box.min.setComponent(axis,middle-MIN_THICKNESS/2);box.max.setComponent(axis,middle+MIN_THICKNESS/2);
  }
  if(!valid(box))throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
  return {min:box.min.toArray(),max:box.max.toArray()};
 });
}
