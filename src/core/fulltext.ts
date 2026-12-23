export type Section = { section:number; label:string; raw:string; bookId?:string };
export type Group = Section & { offsets:number[]; term:string };
export type Hit = { section:number; start:number; term:string };
export const fold = (s:string) => s.replace(/[\s\u00ad\u200b]+/gu,'').replace(/[A-Z]/g,c=>c.toLowerCase());
// Triples: normalized start for navigation, original start/end for the excerpt.
export function matchSection(part:Section,term:string):Group|null {
  const text=fold(part.raw);
  if(!term || !text.includes(term))return null;
  const offsets:number[]=[];
  let i=0,pos=0;
  const advance=(end:number)=>{
    while(i<part.raw.length && pos<end){if(!/[\s\u00ad\u200b]/u.test(part.raw[i]))pos++;i++;}
    return i;
  };
  for(let start=text.indexOf(term);start>=0;start=text.indexOf(term,start+term.length)){
    advance(start);
    while(i<part.raw.length && /[\s\u00ad\u200b]/u.test(part.raw[i]))i++;
    const from=i;
    offsets.push(start,from,advance(start+term.length));
  }
  return {...part,term,offsets};
}
export const count=(group:Group)=>group.offsets.length/3;
export const total=(groups:Group[])=>groups.reduce((n,g)=>n+count(g),0);
export const hitAt=(g:Group,i:number):Hit=>({section:g.section,term:g.term,start:g.offsets[3*i]});
export const handoff:{target:null|{bookId:string;query:string;hit:Hit}}={target:null};
