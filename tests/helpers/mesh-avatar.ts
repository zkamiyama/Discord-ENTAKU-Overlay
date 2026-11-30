import {BoxGeometry,Matrix4} from 'three';
import {deflateSync} from 'node:zlib';
import {pngChunk} from './png.ts';

function pixel(r:number,g:number,b:number,a=255):Buffer{
 const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(Buffer.from([0,r,g,b,a]))),pngChunk('IEND',Buffer.alloc(0))]);
}

/** Original synthetic glTF fixture: transformed nodes, metallic/rough PBR,
 * all core texture channels, a skin and a default morph weight. No remote data. */
export function meshAvatarFixture(glb=false){
 const chunks:Buffer[]=[],views:Array<Record<string,number>>=[],accessors:Array<Record<string,unknown>>=[];
 let length=0;
 const view=(bytes:Uint8Array):number=>{
  const padding=(4-length%4)%4;if(padding){chunks.push(Buffer.alloc(padding));length+=padding;}
  const index=views.length;views.push({buffer:0,byteOffset:length,byteLength:bytes.byteLength});
  chunks.push(Buffer.from(bytes));length+=bytes.byteLength;return index;
 };
 const accessor=(array:Float32Array|Uint16Array,itemSize:number,type:string,min?:number[],max?:number[]):number=>{
  const index=accessors.length;
  accessors.push({bufferView:view(new Uint8Array(array.buffer,array.byteOffset,array.byteLength)),componentType:array instanceof Uint16Array?5123:5126,
   count:array.length/itemSize,type,...(min?{min,max}:{})});return index;
 };
 const primitive=(width:number,height:number,depth:number,y:number,material:number,skin=false,morph=false)=>{
  const geometry=new BoxGeometry(width,height,depth).translate(0,y,0);geometry.computeBoundingBox();
  const bounds=geometry.boundingBox!,position=geometry.getAttribute('position');
  const attributes:Record<string,number>={POSITION:accessor(position.array as Float32Array,3,'VEC3',bounds.min.toArray(),bounds.max.toArray()),
   NORMAL:accessor(geometry.getAttribute('normal').array as Float32Array,3,'VEC3'),TEXCOORD_0:accessor(geometry.getAttribute('uv').array as Float32Array,2,'VEC2')};
  if(skin){
   attributes.JOINTS_0=accessor(new Uint16Array(position.count*4),4,'VEC4');
   const weights=new Float32Array(position.count*4);for(let i=0;i<position.count;i++)weights[i*4]=1;
   attributes.WEIGHTS_0=accessor(weights,4,'VEC4');
  }
  const indices=accessor(new Uint16Array(geometry.index!.array),1,'SCALAR');
  const targets=morph?[{POSITION:accessor(new Float32Array(position.count*3).map((_,i)=>i%3===2?.04:0),3,'VEC3',[0,0,.04],[0,0,.04])}]:undefined;
  geometry.dispose();return {attributes,indices,material,...(targets?{targets}:{})};
 };
 const meshes=[{name:'PBR torso',primitives:[primitive(.6,1.1,.3,.65,0,false,true)],weights:[.5]},
  {name:'Skinned head',primitives:[primitive(.42,.42,.42,1.46,1,true)]}];
 const inverse=accessor(new Float32Array(new Matrix4().elements),16,'MAT4');
 const images=[pixel(255,255,255),pixel(255,180,220),pixel(128,128,255),pixel(160,80,30)];
 const paths=['color','orm','normal','emissive'];
 const imageEntries=glb?images.map(bytes=>({bufferView:view(bytes),mimeType:'image/png'})):paths.map(path=>({uri:`../textures/${path}.png`}));
 const document={asset:{version:'2.0',generator:'ENTAKU synthetic regression fixture'},scene:0,scenes:[{nodes:[0]}],
  nodes:[{name:'Authored root transform',translation:[1,0,-.5],children:[1,2,3]},
   {mesh:0},{mesh:1,skin:0},{name:'Root joint'}],skins:[{joints:[3],skeleton:3,inverseBindMatrices:inverse}],
  buffers:[{byteLength:length,...(glb?{}:{uri:'../shared/avatar.bin'})}],bufferViews:views,accessors,
  samplers:[{magFilter:9728,minFilter:9728,wrapS:10497,wrapT:10497}],images:imageEntries,textures:images.map((_,source)=>({source,sampler:0})),
  materials:[{name:'Red metal',doubleSided:true,alphaMode:'OPAQUE',pbrMetallicRoughness:{baseColorFactor:[.85,.04,.025,1],baseColorTexture:{index:0},metallicFactor:1,roughnessFactor:.45,metallicRoughnessTexture:{index:1}},normalTexture:{index:2},occlusionTexture:{index:1,strength:.7},emissiveTexture:{index:3},emissiveFactor:[.05,.01,0]},
   {name:'Orange skin',alphaMode:'MASK',alphaCutoff:.4,doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[1,.25,.035,1],baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:.8}}],meshes};
 const binary=Buffer.concat(chunks);
 if(glb){
  const json=Buffer.from(JSON.stringify(document)),jsonLength=Math.ceil(json.length/4)*4,binLength=Math.ceil(binary.length/4)*4;
  const bytes=Buffer.alloc(12+8+jsonLength+8+binLength);bytes.writeUInt32LE(0x46546c67,0);bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(bytes.length,8);
  bytes.writeUInt32LE(jsonLength,12);bytes.writeUInt32LE(0x4e4f534a,16);bytes.fill(0x20,20,20+jsonLength);json.copy(bytes,20);
  bytes.writeUInt32LE(binLength,20+jsonLength);bytes.writeUInt32LE(0x004e4942,24+jsonLength);binary.copy(bytes,28+jsonLength);
  return {entry:'avatar.glb',files:{'avatar.glb':bytes} as Record<string,Buffer>};
 }
 return {entry:'models/avatar.gltf',files:{'models/avatar.gltf':Buffer.from(JSON.stringify(document)),'shared/avatar.bin':binary,
  ...Object.fromEntries(paths.map((path,i)=>[`textures/${path}.png`,images[i]!]))} as Record<string,Buffer>};
}
