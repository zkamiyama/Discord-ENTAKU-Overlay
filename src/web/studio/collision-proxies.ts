import * as THREE from 'three';
import {MAX_MODEL_COLLISION_BOXES,type StudioCollisionBox} from '../../studio/manifest.ts';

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
const valid=(box:THREE.Box3)=>!box.isEmpty()&&[...box.min.toArray(),...box.max.toArray()].every(n=>Number.isFinite(n)&&Math.abs(n)<=999999);
function mergeToBudget(boxes:THREE.Box3[],limit:number):THREE.Box3[]{
 if(boxes.length<=limit)return boxes;
 if(limit===1)return [boxes.reduce((all,box)=>all.union(box),new THREE.Box3())];
 const centres=new THREE.Box3().setFromPoints(boxes.map(box=>box.getCenter(new THREE.Vector3())));
 const span=centres.getSize(new THREE.Vector3()),axis=span.x>=span.y&&span.x>=span.z?0:span.y>=span.z?1:2;
 boxes.sort((a,b)=>(a.min.getComponent(axis)+a.max.getComponent(axis))-(b.min.getComponent(axis)+b.max.getComponent(axis)));
 const leftLimit=Math.floor(limit/2),split=Math.round(boxes.length*leftLimit/limit);
 return [...mergeToBudget(boxes.slice(0,split),leftLimit),...mergeToBudget(boxes.slice(split),limit-leftLimit)];
}
/** Large room shells are not solid boxes. Group triangle bounds by dominant
 * surface-normal axis and eight slabs along that axis. A merged floor/wall
 * mesh produces thin surface bands rather than an AABB filling the room.
 * Conservative unions may overestimate curved or diagonal surfaces. */
async function surfaceBands(mesh:THREE.Mesh,matrix:THREE.Matrix4,box:THREE.Box3):Promise<THREE.Box3[]>{
 const geometry=mesh.geometry,position=geometry.getAttribute('position'),index=geometry.index;
 if(!position)return [box];
 const count=Math.floor((index?.count??position.count)/3);
 if(!count||count>5_000_000)return [box];
 const triangle=new THREE.Triangle(),normal=new THREE.Vector3(),center=new THREE.Vector3(),size=box.getSize(new THREE.Vector3());
 const bands=new Map<number,THREE.Box3>(),vertices=[triangle.a,triangle.b,triangle.c];
 for(let i=0;i<count;i++){
  for(let offset=0;offset<3;offset++){
   const at=i*3+offset;mesh.getVertexPosition(index?index.getX(at):at,vertices[offset]!).applyMatrix4(matrix);
  }
  triangle.getNormal(normal);triangle.getMidpoint(center);
  const x=Math.abs(normal.x),y=Math.abs(normal.y),z=Math.abs(normal.z),axis=x>=y&&x>=z?0:y>=z?1:2;
  const slab=Math.max(0,Math.min(7,Math.floor(8*(center.getComponent(axis)-box.min.getComponent(axis))/Math.max(1e-8,size.getComponent(axis)))));
  const key=axis*8+slab,bounds=bands.get(key)??new THREE.Box3();
  bounds.expandByPoint(triangle.a).expandByPoint(triangle.b).expandByPoint(triangle.c);bands.set(key,bounds);
  if((i+1)%8192===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
 }
 const result=[...bands.values()];
 if(result.some(b=>!valid(b)))throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
 return result.length?result:[box];
}
/** Use the loaded GLTFLoader geometry in model-local space. Explicit Blender
 * COLLIDER_* meshes override automatic proxies and are hidden in presentation.
 * Bound serialized proxies without dropping any covered geometry. */
export async function collectStudioCollisionBoxes(root:THREE.Object3D,limit=MAX_MODEL_COLLISION_BOXES):Promise<StudioCollisionBox[]>{
 if(!Number.isSafeInteger(limit)||limit<1||limit>MAX_MODEL_COLLISION_BOXES)throw Error('STUDIO_COLLISION_LIMIT');
 root.updateMatrixWorld(true);
 if(!Number.isFinite(root.matrixWorld.determinant())||root.matrixWorld.determinant()===0)throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
 const inverse=root.matrixWorld.clone().invert(),all:THREE.Mesh[]=[],visible:THREE.Mesh[]=[];
 root.traverse(object=>{if(object instanceof THREE.Mesh&&marked(object,root))all.push(object);});
 root.traverseVisible(object=>{if(object instanceof THREE.Mesh)visible.push(object);});
 const explicit=all.length>0,meshes=explicit?all:visible,boxes:THREE.Box3[]=[];
 for(const mesh of meshes){
  const matrix=new THREE.Matrix4().multiplyMatrices(inverse,mesh.matrixWorld);
  let local:THREE.Box3|null;
  if(mesh instanceof THREE.InstancedMesh||mesh instanceof THREE.SkinnedMesh){mesh.computeBoundingBox();local=mesh.boundingBox;}
  else{mesh.geometry.computeBoundingBox();local=mesh.geometry.boundingBox;}
  if(!local||local.isEmpty())continue;
  const box=local.clone().applyMatrix4(matrix);if(!valid(box))throw Error('STUDIO_COLLISION_BOUNDS_INVALID');
  const size=box.getSize(new THREE.Vector3());
  if(!explicit&&size.x>4&&size.z>4&&size.y>1&&!(mesh instanceof THREE.InstancedMesh)&&!(mesh instanceof THREE.SkinnedMesh)&&!mesh.morphTargetInfluences?.some(n=>n!==0)){
   boxes.push(...await surfaceBands(mesh,matrix,box));
  }else boxes.push(box);
 }
 return mergeToBudget(boxes,limit).map(box=>{
  // Triangle/plane bounds can have zero thickness.
  for(let axis=0;axis<3;axis++)if(box.max.getComponent(axis)-box.min.getComponent(axis)<.01){
   const middle=(box.min.getComponent(axis)+box.max.getComponent(axis))/2;
   box.min.setComponent(axis,middle-.005);box.max.setComponent(axis,middle+.005);
  }
  return {min:box.min.toArray(),max:box.max.toArray()};
 });
}
