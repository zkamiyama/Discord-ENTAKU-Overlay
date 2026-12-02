import {SettingForm} from './setting-form.ts';
import {DEFAULT_SEATING,getSeatingSettings,validateSeatingSettings} from '../../studio/seating.ts';
import type {AppSnapshot} from '../../contracts/domain.ts';
import type {StudioClient} from '../shared/client.ts';
import {numericEditing,syncNumericControls} from './numeric-controls.ts';
const input=(id:string)=>document.getElementById(id) as HTMLInputElement;
export class SeatingPanel {
 private form:SettingForm<'seating'>;
 constructor(client:StudioClient){
  this.form=new SettingForm(client,'seating',validateSeatingSettings,'#seating-settings input,#seating-settings button','seating-message',state=>this.update(state));
  for(const id of ['seating-image-overlap','seating-image-backoff'])input(id).addEventListener('change',()=>void this.save());
  input('seating-reset').onclick=()=>void this.form.save(DEFAULT_SEATING);
 }
 update(state:AppSnapshot):void {
  if(this.form.busy)return;
  const settings=getSeatingSettings(state.studio.seating);
  const values={'seating-image-overlap':Number((settings.imageOverlapRatio*100).toPrecision(12)),'seating-image-backoff':settings.maxImageBackoff};
  for(const [id,value] of Object.entries(values))if(!numericEditing(input(id)))input(id).value=String(value);
  syncNumericControls();
 }
 private save():Promise<void>{
  return this.form.save({imageOverlapRatio:input('seating-image-overlap').valueAsNumber/100,maxImageBackoff:input('seating-image-backoff').valueAsNumber});
 }
}
