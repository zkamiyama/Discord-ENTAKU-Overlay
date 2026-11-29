import {Box3,Matrix4,Vector3} from 'three';
import type {GaussianAxis,GaussianBounds,GaussianAvatarManifest} from '../assets/gaussian-profile.ts';

export const DEFAULT_GAUSSIAN_COORDINATES:Readonly<GaussianAvatarManifest['coordinates']>=Object.freeze({units:'m',up:'+Z',forward:'-X'});
function axis(value:GaussianAxis):Vector3 {
  return new Vector3().setComponent(value[1]==='X'?0:value[1]==='Y'?1:2,value[0]==='-'?-1:1);
}
/** Use the identical right-handed source basis at import and at render. */
export function gaussianSourceAxes(coordinates:Pick<GaussianAvatarManifest['coordinates'],'up'|'forward'>):Matrix4 {
  const up=axis(coordinates.up),forward=axis(coordinates.forward),right=new Vector3().crossVectors(up,forward);
  return new Matrix4().makeBasis(right,up,forward).transpose();
}
export function gaussianCanonicalBounds(bounds:GaussianBounds,coordinates:Pick<GaussianAvatarManifest['coordinates'],'up'|'forward'>):GaussianBounds {
  const box=new Box3(new Vector3().fromArray(bounds.min),new Vector3().fromArray(bounds.max)).applyMatrix4(gaussianSourceAxes(coordinates));
  return {min:box.min.toArray(),max:box.max.toArray()};
}
