import type {MisskeySocket,MisskeyStreamDependencies} from '../../src/misskey/stream.ts';

/** The browser suite uses the production stream/feed with only its remote
 * transport replaced. No public Misskey instance or user data is contacted. */
class FixtureSocket extends EventTarget implements MisskeySocket {
  readyState=0;
  constructor(){super();queueMicrotask(()=>{if(this.readyState===0){this.readyState=1;this.dispatchEvent(new Event('open'));}});}
  send(value:string):void {
    const message=JSON.parse(value);
    if(message.type==='connect')queueMicrotask(()=>{
      if(this.readyState===1)this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'connected',body:{id:message.body.id}})}));
    });
  }
  ping():void {if(this.readyState===1)this.dispatchEvent(new Event('pong'));}
  terminate():void {this.readyState=3;}
}

export class MisskeyStreamFixture {
  notes:Array<{id:string;createdAt:string;[key:string]:unknown}>=[];
  readonly requests:Array<{body:Record<string,unknown>;at:number}>=[];
  readonly dependencies:Partial<MisskeyStreamDependencies>={
    createSocket:()=>new FixtureSocket(),
    fetch:async(url,options)=>{
      if(url!=='https://otomad.site/api/notes/search-by-tag')throw new Error('FIXTURE_UNEXPECTED_MISSKEY_URL');
      const body=JSON.parse(String(options.body)) as Record<string,unknown>;
      this.requests.push({body,at:Date.now()});
      const notes=this.notes.filter(note=>(typeof body.sinceId!=='string'||note.id>body.sinceId)&&
        (typeof body.untilId!=='string'||note.id<body.untilId)&&
        (typeof body.sinceDate!=='number'||Date.parse(note.createdAt)>body.sinceDate));
      const ascending=typeof body.sinceId==='string'||typeof body.sinceDate==='number';
      notes.sort((a,b)=>(a.id<b.id?-1:a.id>b.id?1:0)*(ascending?1:-1));
      return Response.json(notes.slice(0,Number(body.limit)));
    },
  };
}
