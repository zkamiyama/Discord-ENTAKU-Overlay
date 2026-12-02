import {test,expect} from 'bun:test';
import {readFile} from 'node:fs/promises';
import {HELP} from '../../src/cli-options.ts';
import {webTemplate} from '../../scripts/web-template.ts';

test('onboarding and consent disclose chat and keep demo separate from live authorization',async()=>{
 const readme=await readFile('README.md','utf8'),live=await readFile('scripts/Start-Live.cmd','utf8');
 expect(HELP).toContain('VC text chat');expect(live).toContain('VC text chat');expect(readme).toContain('VC-CHAT');
 for(const text of [HELP,live,readme])expect(text).toContain('--accept-streamkit-compat');
 expect(HELP).not.toContain('voice metadata only');expect(readme).toContain('Start-Demo.cmd');expect(readme).toContain('data/');
});
test('live launcher starts without input and CLI does not launch a browser',async()=>{
 const live=await readFile('scripts/Start-Live.cmd','utf8'),demo=await readFile('scripts/Start-Demo.cmd','utf8');
 const cli=await readFile('src/cli.ts','utf8');
 const command=live.split(/\r?\n/).find(line=>line.includes('ENTAKU-Overlay.exe'));
 expect(command).toBe('"%~dp0ENTAKU-Overlay.exe" --live --compat-auth --accept-streamkit-compat');
 const startup=live.slice(0,live.indexOf(command!));
 expect(startup).not.toMatch(/^\s*(?:choice\b|pause\b|set\s+\/p\b)/im);
 expect(demo).toContain('"%~dp0ENTAKU-Overlay.exe" --demo');
 expect(HELP).toContain('no browser is opened automatically');
 expect(HELP).not.toContain('--no-open');
 expect(cli).not.toMatch(/openBrowser|rundll32\.exe|xdg-open|BROWSER_OPEN_FAILED/);
});
test('Dock templates contain no duplicate IDs or retired controls',async()=>{
 const html=await webTemplate('src/web/dock/index.html');const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 expect(new Set(ids).size).toBe(ids.length);
 for(const text of ['今回のBlenderモデルとの比較','自然な仕上げ','写真風','@include'])expect(html).not.toContain(text);
 expect(html).toContain('camera-onset');expect(html).toContain('vc-chat-panel');
});
