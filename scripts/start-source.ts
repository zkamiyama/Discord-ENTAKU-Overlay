import {buildWeb} from './build-web.ts';
import {entry} from '../src/cli.ts';

// Build only after CLI argument validation. Supply the current assets directly,
// without reading or overwriting a generated bundle left by another process.
await entry(()=>buildWeb(false));
