
export const validMisskeyAvatarKey=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const MISSKEY_AVATAR_MAX_BYTES=512*1024;
export const MISSKEY_AVATAR_MAX_SIDE=1024;
