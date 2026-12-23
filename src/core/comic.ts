import type { ComicPageMeta, ReaderSettings } from './types';
export function comicSettingsForBook(settings:ReaderSettings,bookId:string,sourceDirection?:'rtl'|'ltr'):ReaderSettings{
  const direction=settings.comicDirectionOverrides?.[bookId]??sourceDirection??settings.comicDirection;
  return direction===settings.comicDirection?settings:{...settings,comicDirection:direction};
}
export function comicDirectionPatch(settings:ReaderSettings,bookId:string,direction:'rtl'|'ltr'):Partial<ReaderSettings>{
  return {comicDirection:direction,comicDirectionOverrides:{...settings.comicDirectionOverrides,[bookId]:direction}};
}
export function comicGroups(pages:ComicPageMeta[],shift=false):number[][]{
  const groups:number[][]=[];
  let i=0;
  while(i<pages.length){
    const page=pages[i];const wide=(page.width??0)>(page.height??Infinity);
    if(i===0 || (shift && i===1) || wide || i+1>=pages.length){groups.push([i]);i++;continue;}
    const next=pages[i+1];
    if((next.width??0)>(next.height??Infinity)){groups.push([i]);i++;continue;}
    groups.push([i,i+1]);i+=2;
  }
  return groups;
}
export function groupContaining(groups:number[][],page:number){return Math.max(0,groups.findIndex(group=>group.includes(page)));}
export function comicOffsets(pages:ComicPageMeta[],width:number){
  const heights=pages.map(page=>width*(page.height??1500)/(page.width??1000));
  const tops:number[]=[];let total=0;for(const height of heights){tops.push(total);total+=height;}
  return {heights,tops,total};
}
export function pageAtOffset(tops:number[],offset:number){
  let low=0,high=tops.length-1;
  while(low<=high){const mid=(low+high)>>1;if(tops[mid]<=offset)low=mid+1;else high=mid-1;}
  return Math.max(0,Math.min(tops.length-1,high));
}
export const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
