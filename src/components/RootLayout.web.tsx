import { useEffect } from 'react';
import { Slot } from 'expo-router';
import { View } from 'react-native';
import { desktopAvailable } from '../adapters/desktop';
import { useReaderStore } from '../store/reader';
import { useDavStore } from '../store/dav';
import { desktopExiting, finishDesktopSession } from '../store/desktop-exit';
import '../theme/global.css';
import { useAppTheme } from '../theme/appearance.web';
export default function RootLayout(){
  const theme=useAppTheme();
  useEffect(()=>{void useReaderStore.getState().initialize();void useDavStore.getState().initialize();},[]);
  useEffect(()=>{if(typeof document!=='undefined')document.documentElement.dataset.theme=theme;},[theme]);
  useEffect(()=>{
    // 应用启动/窗口聚焦时回读同步状态；后台 Rust 亦自行调度，前端不强制联网上传。
    if(!desktopAvailable())return;
    const check=()=>{void useDavStore.getState().checkSync();};
    const onVisible=()=>{if(document.visibilityState==='visible')check();};
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',onVisible);
    return()=>{window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',onVisible);};
  },[]);
  useEffect(()=>{
    if(!desktopAvailable())return;
    let disposed=false;let unlisten:(()=>void)|undefined;
    void import('@tauri-apps/api/webview').then(async({getCurrentWebview})=>{
      const stop=await getCurrentWebview().onDragDropEvent(event=>{
        if(event.payload.type==='drop'&&!desktopExiting())void useReaderStore.getState().importPaths(event.payload.paths);
      });
      if(disposed)stop();else unlisten=stop;
    }).catch(error=>console.error(error));
    let stopClose:(()=>void)|undefined;
    void import('@tauri-apps/api/window').then(async({getCurrentWindow})=>{
      const win=getCurrentWindow();
      const stop=await win.onCloseRequested(async(event)=>{
        event.preventDefault();
        try{await finishDesktopSession(()=>win.destroy());}
        catch(error){useReaderStore.setState({error:`阅读进度未保存：${String(error)}`});}
      });
      if(disposed)stop();else stopClose=stop;
    }).catch(error=>console.error(error));
    const onKey=(event:KeyboardEvent)=>{
      if(event.defaultPrevented||desktopExiting())return;
      if(event.key==='F11'){
        event.preventDefault();
        void import('@tauri-apps/api/window').then(async({getCurrentWindow})=>{const win=getCurrentWindow();await win.setFullscreen(!await win.isFullscreen());}).catch(error=>console.error(error));
      }
    };
    window.addEventListener('keydown',onKey);
    return()=>{disposed=true;unlisten?.();stopClose?.();window.removeEventListener('keydown',onKey);};
  },[]);
  return <View style={{flex:1}}><Slot/></View>;
}
