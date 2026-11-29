import manifest from '../package.json';
/** Package release stage; real Discord/OBS acceptance is tracked separately. */
export const VERSION = manifest.version;
export const RELEASE_STAGE = VERSION.includes('-') ? 'candidate' : 'stable';
export const BUN_VERSION = manifest.packageManager.replace(/^bun@/, '');
