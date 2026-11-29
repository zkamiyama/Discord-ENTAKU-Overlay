import {defineConfig} from '@playwright/test';
import base from './playwright.config.ts';
// Live public data must never be captured in traces, screenshots or uploaded artifacts.
export default defineConfig({...base,testMatch:'misskey-avatar.spec.ts',use:{...base.use,trace:'off',screenshot:'off',video:'off'}});
