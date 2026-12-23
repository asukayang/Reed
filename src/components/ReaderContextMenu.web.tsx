import { useLayoutEffect, useRef } from 'react';
import './ReaderContextMenu.css';

export type ReaderMenuItem = { label: string; run: () => void; disabled?: boolean; checked?: boolean };
export type ReaderMenuAnchor = { x: number; y: number };

export default function ReaderContextMenu({anchor, groups, onClose}: {
  anchor: ReaderMenuAnchor; groups: ReaderMenuItem[][]; onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const element = list.current;
    if(!element)return;
    const position=()=>{
      const {width,height}=element.getBoundingClientRect();
      const fit=(at:number,size:number,limit:number)=>Math.max(6,Math.min(at+size+6>limit?at-size:at,limit-size-6));
      element.style.left=`${fit(anchor.x,width,window.innerWidth)}px`;
      element.style.top=`${fit(anchor.y,height,window.innerHeight)}px`;
    };
    position();element.focus({preventScroll:true});
    window.addEventListener('resize',position);
    return ()=>window.removeEventListener('resize',position);
  },[anchor]);

  return <div className="reader-context-backdrop" onContextMenu={event=>{event.preventDefault();event.stopPropagation();onClose();}}
    onPointerDown={event=>{if(event.target===event.currentTarget){event.preventDefault();onClose();}}}>
    <div ref={list} className="reader-context-menu" role="menu" tabIndex={-1} aria-label="阅读快捷菜单" onKeyDown={event=>{
      if(event.key==='Escape'||event.key==='Tab'){event.preventDefault();event.stopPropagation();onClose();return;}
      if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      if(!items.length)return;
      const at=items.indexOf(document.activeElement as HTMLButtonElement);
      const next=event.key==='Home'?0:event.key==='End'?items.length-1:
        at<0?(event.key==='ArrowDown'?0:items.length-1):(at+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
      items[next].focus();
    }}>
      {groups.map((group,index)=><div role="group" key={index}>{group.map(item=><button key={item.label} type="button"
        role={item.checked===undefined?'menuitem':'menuitemradio'} aria-checked={item.checked} tabIndex={-1} disabled={item.disabled}
        onClick={()=>{onClose();item.run();}}>{item.label}{item.checked?<span aria-hidden="true">✓</span>:null}</button>)}</div>)}
    </div>
  </div>;
}
