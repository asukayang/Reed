import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { FlatList, Keyboard, Pressable, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import WebView from 'react-native-webview';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ensureReaderResources, getReaderAssetUrl, invoke, readerPlatform } from '../adapters/platform.native';
import { fold, handoff, type Section } from '../core/fulltext';
import { useReaderStore } from '../store/reader';
import { isAndroid, type NativePalette } from '../theme/native';

type Sample = Omit<Section,'raw'> & {start:number; before:string; matched:string; after:string};
type Results = Record<string,{count:number; samples:Sample[]}>;
type Batch = {parts:Section[]; done:boolean};

// Keep the indexer out of the reading session; pull the next chunk only after committing this one.
function Indexer({ids, progress}:{ids:string; progress:(left:number, failed:number)=>void}) {
  const ref = useRef<ComponentRef<typeof WebView> | null>(null);
  const [url, setUrl] = useState('');
  const reply = useRef<(message:Batch|null)=>void>(() => {});
  useEffect(() => {
    let cancelled = false, failed = 0;
    function wait(script?:string) {
      return new Promise<Batch|null>(resolve => {
        const timer = setTimeout(() => resolve(null), 45000);
        reply.current = value => { clearTimeout(timer); resolve(value); };
        if (script) ref.current?.injectJavaScript(script);
      });
    }
    async function build() {
      await ensureReaderResources();
      if (cancelled) return;
      const plan = await invoke<Record<string,string>>('search_plan',{ids:JSON.parse(ids)});
      if (cancelled) return;
      const todo = Object.entries(plan);
      let left = todo.length;
      progress(left,0);
      if (!left) return;
      setUrl(getReaderAssetUrl('reader/indexer.html'));
      if (!await wait()) throw Error('索引页无法打开');
      for (const [book,stamp] of todo) {
        if (cancelled) return;
        try {
          const manifest = await readerPlatform.manifest(book);
          if (manifest.book.mediaType !== 'ebook') throw Error('非文字书籍');
          let param = JSON.stringify(manifest);
          while (!cancelled) {
            const batch = await wait(`window.pullIndex(${param});true;`);
            if (cancelled) return;
            if (!batch) { progress(0,failed+left); return; }
            if (!Array.isArray(batch.parts)) throw Error('正文读取失败');
            await invoke('search_append',{book,stamp,parts:batch.parts,done:batch.done});
            if (batch.done) break;
            param = '';
          }
        } catch { failed++; }
        if (!cancelled) progress(--left,failed);
      }
    }
    void build().catch(() => { if (!cancelled) progress(0,-1); }).finally(() => { if (!cancelled) setUrl(''); });
    return () => { cancelled = true; reply.current(null); };
  }, [ids,progress]);
  if (!url) return null;
  return <View pointerEvents="none" accessibilityElementsHidden style={{position:'absolute',width:1,height:1,opacity:0}}>
    <WebView ref={ref} source={{uri:url}} onShouldStartLoadWithRequest={r => r.url === url || r.url === 'about:blank'}
      onError={() => reply.current(null)} onContentProcessDidTerminate={() => reply.current(null)}
      onMessage={e => { try { reply.current(JSON.parse(e.nativeEvent.data)); } catch { reply.current(null); } }} />
  </View>;
}

export default function LibrarySearch({query,p,clearance}:{query:string;p:NativePalette;clearance:number}) {
  const ready = useReaderStore(s=>s.ready);
  const books = useReaderStore(s=>s.books).filter(b=>b.mediaType==='ebook' && ['epub','txt','pdf'].includes(b.format) && !b.id.startsWith('cloud:') && b.cloud?.localAvailable!==false);
  const ids = JSON.stringify(books.map(b=>b.id).sort());
  const [focused,focus] = useState(false);
  useFocusEffect(useCallback(()=>{handoff.target=null;focus(true);return ()=>focus(false);},[]));
  const [index,setIndex] = useState({left:-1,failed:0,revision:0});
  const progress = useCallback((left:number,failed:number) => {
    // Don't postpone the first results indefinitely on a shelf of many short books.
    const now = Date.now();
    setIndex(old=>({left,failed,revision:!left || now-old.revision>1200 ? now : old.revision}));
  },[]);
  const [response,show] = useState<{term:string;results:Results;error?:boolean}>();
  const term = fold(query);
  useEffect(()=>{
    if (!term || !focused || !index.revision) return;
    let live=true;
    const timer=setTimeout(()=>{
      void invoke<Results>('search_library',{query:term}).then(results=>{if(live)show({term,results});})
        .catch(()=>{if(live)show({term,results:{},error:true});});
    },180);
    return ()=>{live=false;clearTimeout(timer);};
  },[focused,term,index.revision]);
  const results = response?.term===term ? response.results : {};
  const matches = books.filter(b=>results[b.id]);
  const insets = useSafeAreaInsets();
  return <View style={isAndroid ? {flex:1,paddingHorizontal:16} : {flex:1,paddingTop:insets.top+12,paddingLeft:insets.left+18,paddingRight:insets.right+18}}>
    {ready && focused && <Indexer key={ids} ids={ids} progress={progress} />}
    {!isAndroid && <Text accessibilityRole="header" style={{fontSize:26,fontWeight:'600',color:p.text}}>全文搜索</Text>}
    <Text style={{color:p.textMuted,marginVertical:12}}>
      {!term?'搜索本机 EPUB、TXT 和 PDF 正文':response?.term!==term?'搜索中…':response.error?'搜索失败':`找到 ${matches.length} 本书 · ${matches.reduce((sum,b)=>sum+results[b.id].count,0)} 处匹配`}
      {index.left>0?` · 正在索引，还剩 ${index.left} 本`:index.failed<0?' · 索引不可用':index.failed?` · ${index.failed} 本未完成索引`:''}
    </Text>
    <FlatList key={term} data={matches} keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom:clearance}}
      renderItem={({item})=>{
        const {count,samples}=results[item.id];
        function open({section,start}:Sample) {
          Keyboard.dismiss();
          handoff.target={bookId:item.id,query,hit:{section,start,term}};
          router.push({pathname:'/reader/ebook/[id]',params:{id:item.id}});
        }
        return <View style={{backgroundColor:p.card,borderRadius:20,padding:16,marginBottom:12}}>
          <Text style={{color:p.text,fontWeight:'600',fontSize:17}}>{item.title} · {count} 处</Text>
          {samples.map(s=><Pressable accessibilityRole="button" key={`${s.section}:${s.start}`} onPress={()=>open(s)} style={{paddingTop:12}}>
            <Text style={{color:p.textMuted,fontSize:12}}>{s.label}</Text>
            <Text style={{color:p.text,lineHeight:22}}>{s.before}<Text style={{color:p.accent,backgroundColor:p.accentSoft,fontWeight:'600'}}>{s.matched}</Text>{s.after}</Text>
          </Pressable>)}
          {count>samples.length && <Pressable onPress={()=>open(samples[0])}><Text style={{color:p.accent,paddingTop:14}}>查看全部 {count} 处匹配 ›</Text></Pressable>}
        </View>;
      }} />
  </View>;
}
