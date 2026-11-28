import {NoteIntroductionOverlay} from '../../src/web/overlay/note-introduction.ts';
import {StudioClient} from '../../src/web/shared/client.ts';

const probe=window as unknown as {introductionOverlay:NoteIntroductionOverlay;introductionClient?:StudioClient};
const overlay=probe.introductionOverlay=new NoteIntroductionOverlay(document.querySelector<HTMLElement>('#note-introduction-layer')!);
if(new URL(location.href).searchParams.get('live')==='1'){
 const client=probe.introductionClient=new StudioClient();
 client.onNoteIntroduction=state=>overlay.update(state);client.watchNoteIntroduction();client.connect();
}
