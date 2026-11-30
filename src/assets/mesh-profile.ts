/** glTF 2.0 geometry is right-handed, +Y up and +Z forward. Bounds and
 * faceAnchor retain the asset's coordinates; scale converts them to metres. */
export type MeshVec3 = readonly [number, number, number];
export interface MeshBounds { min: MeshVec3; max: MeshVec3 }
export interface MeshAvatarProfile {
  kind: 'mesh';
  userId: string;
  /** Content-addressed StudioBundle ID; mesh avatars share the model store. */
  assetId: string;
  bounds: MeshBounds;
  faceAnchor: MeshVec3;
  scale: number;
  yawRad: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  image?: never; faceRect?: never; back?: never; framingRect?: never;
}

const position = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) throw new Error('MESH_TRANSFORM_INVALID');
  return value;
};
const vector = (value: unknown): MeshVec3 => {
  if (!Array.isArray(value) || value.length !== 3) throw new Error('MESH_TRANSFORM_INVALID');
  return [position(value[0]), position(value[1]), position(value[2])];
};
function validateBounds(value: unknown): MeshBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => k !== 'min' && k !== 'max')) throw new Error('MESH_BOUNDS_INVALID');
  const input = value as MeshBounds, min = vector(input.min), max = vector(input.max);
  if (min.some((v, i) => v > max[i]!) || max[1] <= min[1]) throw new Error('MESH_BOUNDS_INVALID');
  return { min, max };
}

/** Conservative body envelope relative to the face anchor after avatar yaw. */
export function meshBounds(profile: MeshAvatarProfile) {
  const { min, max } = profile.bounds, a = profile.faceAnchor;
  const c = Math.cos(profile.yawRad), s = Math.sin(profile.yawRad), xs: number[] = [], zs: number[] = [];
  for (const x of [min[0], max[0]]) for (const z of [min[2], max[2]]) {
    const localX = (x - a[0]) * profile.scale, localZ = (z - a[2]) * profile.scale;
    xs.push(localX * c + localZ * s);
    zs.push(-localX * s + localZ * c);
  }
  return { left: Math.min(...xs), right: Math.max(...xs), bottom: (min[1] - a[1]) * profile.scale,
    top: (max[1] - a[1]) * profile.scale, back: Math.min(...zs), front: Math.max(...zs) };
}

export function validateMeshProfile(value: unknown): MeshAvatarProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_AVATAR_PROFILE');
  const p = value as MeshAvatarProfile;
  const keys = ['kind', 'userId', 'assetId', 'bounds', 'faceAnchor', 'scale', 'yawRad', 'offsetX', 'offsetY', 'offsetZ'];
  if (Object.keys(p).some(k => !keys.includes(k)) || p.kind !== 'mesh' || typeof p.userId !== 'string' || !/^\d{1,20}$/.test(p.userId) || typeof p.assetId !== 'string' || !/^[a-f0-9]{64}$/.test(p.assetId)) throw new Error('INVALID_AVATAR_PROFILE');
  const scale = position(p.scale);
  if (scale <= 0 || Math.fround(scale) <= 0) throw new Error('MESH_TRANSFORM_INVALID');
  const clean: MeshAvatarProfile = { kind: 'mesh', userId: p.userId, assetId: p.assetId, bounds: validateBounds(p.bounds), faceAnchor: vector(p.faceAnchor),
    scale, yawRad: position(p.yawRad), offsetX: position(p.offsetX), offsetY: position(p.offsetY), offsetZ: position(p.offsetZ) };
  const b = meshBounds(clean);
  for (const n of Object.values(b)) position(n);
  for (const n of [b.left + clean.offsetX, b.right + clean.offsetX, b.bottom + clean.offsetY, b.top + clean.offsetY, b.back + clean.offsetZ, b.front + clean.offsetZ]) position(n);
  if (2 * Math.max(-b.left, b.right) > 2.8 + 1e-9) throw new Error('AVATAR_TOO_WIDE');
  if (b.top - b.bottom > 4) throw new Error('AVATAR_TOO_TALL');
  if (Math.fround(b.top - b.bottom) <= 0) throw new Error('MESH_BOUNDS_INVALID');
  return clean;
}

export function defaultMeshProfile(userId: string, assetId: string, bounds: MeshBounds): MeshAvatarProfile {
  const b = validateBounds(bounds), height = b.max[1] - b.min[1], width = b.max[0] - b.min[0];
  return validateMeshProfile({ kind: 'mesh', userId, assetId, bounds: b,
    faceAnchor: [b.min[0] / 2 + b.max[0] / 2, b.min[1] + height * .88, b.min[2] / 2 + b.max[2] / 2],
    scale: Math.min(1.6 / height, width > 0 ? 2.8 / width : Infinity), yawRad: 0, offsetX: 0, offsetY: 0, offsetZ: 0 });
}
