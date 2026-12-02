/** 2D silhouette spacing. Distances are metres in the stage. */
export interface SeatingSettings {
 /** Allowed intersection as a fraction of the narrower adjacent silhouette. */
 imageOverlapRatio:number;
 /** Maximum automatic movement away from the table; zero disables it. */
 maxImageBackoff:number;
}
export const DEFAULT_SEATING:SeatingSettings={imageOverlapRatio:.15,maxImageBackoff:.25};
export const SEATING_LIMITS={imageOverlapRatio:[0,.5],maxImageBackoff:[0,.6]} as const;
export function getSeatingSettings(value?:SeatingSettings):SeatingSettings {return value??DEFAULT_SEATING;}
export function validateSeatingSettings(value:unknown):SeatingSettings {
 if(value===undefined)return {...DEFAULT_SEATING};
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('STUDIO_SEATING_INVALID');
 const raw=value as Record<string,unknown>;
 if(Object.keys(raw).some(key=>!Object.hasOwn(DEFAULT_SEATING,key)))throw new Error('STUDIO_SEATING_INVALID');
 const settings={...DEFAULT_SEATING,...raw} as SeatingSettings;
 for(const key of Object.keys(SEATING_LIMITS) as Array<keyof typeof SEATING_LIMITS>){
  const [lo,hi]=SEATING_LIMITS[key],v=settings[key];
  if(typeof v!=='number'||!Number.isFinite(v)||v<lo||v>hi)throw new Error('STUDIO_SEATING_INVALID');
 }
 return settings;
}
