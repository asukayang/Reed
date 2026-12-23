import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { count, fold, handoff, hitAt, matchSection, total, type Group, type Hit } from '../../core/fulltext';
import type { NativePalette } from '../../theme/native';
import { Glass, IconButton, Sheet } from '../mobile-ui';
import type { ReaderLocator } from './EbookTypes.native';

type Send = (type: string, payload?: Record<string, unknown>) => void;
type State = { origin: ReaderLocator; query: string; selected: Hit | null; expanded: boolean };
export function useBookSearch(bookId: string, ready: boolean, current: ReaderLocator | null, send: Send) {
  const [state, set] = useState<State | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const request = useRef(0);
  const term = state && fold(state.query);
  const receive = useCallback((msg: Record<string, unknown>) => {
    if (msg.type === 'find-error') { setError(String(msg.message)); return; }
    if (msg.id !== request.current || !Array.isArray(msg.batch) || !term) return;
    const next: Group[] = [];
    for (const part of msg.batch) {
      if (!part || typeof part.raw !== 'string' || !Number.isInteger(part.section) || typeof part.label !== 'string') continue;
      const group = matchSection(part, term);
      if (group) next.push(group);
    }
    if (next.length) setGroups(old => old.concat(next));
    if (msg.done) setStatus(msg.error ? String(msg.error) : msg.any ? '' : '没有可搜索的文字');
  }, [term]);
  const acceptTarget = useCallback((origin:ReaderLocator) => {
    if (handoff.target?.bookId !== bookId) return;
    const {query, hit} = handoff.target;
    handoff.target = null;
    set({origin, query, selected: hit, expanded: false});
    setStatus('搜索中…');
    send('find-hit', {hit});
  }, [bookId, send]);
  useEffect(() => {
    if (!ready || !term) return;
    const id = ++request.current;
    const timer = setTimeout(() => {
      setGroups([]);
      send('find-scan', {id, term});
    }, 200);
    return () => { clearTimeout(timer); send('find-clear'); };
  }, [term, ready, send]);
  function change(query:string) {
    if (!state) return;
    if (term === fold(query)) { set({...state,query}); return; }
    request.current++;
    setGroups([]); setError(''); setStatus(fold(query) ? '搜索中…' : '');
    set({...state, query, selected:null});
  }
  function open() {
    if (current) set({origin:current, query:'', selected:null, expanded:true});
  }
  function close(restore = false) {
    request.current++;
    setGroups([]); setError(''); setStatus('');
    set(null);
    if (restore && state) send('goTo', {locator:state.origin});
  }
  function pick(hit: Hit) {
    if (!state) return;
    setError(''); set({...state, selected:hit, expanded:false}); send('find-hit', {hit});
  }
  return {state, set, change, open, close, pick, groups, status, error, receive, acceptTarget};
}

export function BookSearch({search, p, bottom, dark}: {search:ReturnType<typeof useBookSearch>; p:NativePalette; bottom:number; dark:boolean}) {
  const {state, groups, set, pick, close, status, error} = search;
  if (!state) return null;
  const {query, selected} = state;
  const n = total(groups);
  let current = -1, base = 0;
  for (const g of groups) {
    if (selected?.section === g.section) {
      const at = g.offsets.findIndex((v,i) => i%3 === 0 && v === selected.start);
      if (at >= 0) current = base + at / 3;
      break;
    }
    base += count(g);
  }
  function step(delta:number) {
    let index = current < 0 ? (delta > 0 ? 0 : n-1) : (current + delta + n) % n;
    for (const g of groups) {
      if (index < count(g)) return pick(hitAt(g,index));
      index -= count(g);
    }
  }
  const arrows = <>
    <IconButton p={p} name="chevron.up" label="上一个匹配" disabled={!n} onPress={() => step(-1)} />
    <IconButton p={p} name="chevron.down" label="下一个匹配" disabled={!n} onPress={() => step(1)} />
  </>;
  const back = <IconButton p={p} name="arrow.uturn.left" label="返回原位置" onPress={() => close(true)} />;
  if (!state.expanded) return <View style={{position:'absolute', zIndex:35, bottom, left:14, right:14, alignItems:'center'}}>
    <Glass p={p} style={{width:'100%', maxWidth:500, paddingHorizontal:5}}>
      {back}
      <Pressable accessibilityRole="button" accessibilityLabel="查看搜索结果" onPress={() => set({...state, expanded:true})} style={{flex:1, minHeight:44, justifyContent:'center'}}>
        <Text numberOfLines={1} style={{color:p.text,fontSize:14}}>{error || query}</Text>
        <Text numberOfLines={1} style={{color:p.textMuted,fontSize:12}}>{current < 0 ? status || `${n} 处` : `${current+1} / ${n}`}</Text>
      </Pressable>
      {arrows}<IconButton p={p} name="xmark" label="结束搜索" onPress={() => close()} />
    </Glass>
  </View>;
  return <Sheet p={p} title="全文搜索" fraction={.72} scroll={false} onClose={() => close()}>
    <View style={{flexDirection:'row',alignItems:'center'}}>
      <TextInput autoFocus clearButtonMode="while-editing" autoCorrect={false} keyboardAppearance={dark?'dark':'light'} returnKeyType="search"
        accessibilityLabel="搜索本书正文" placeholder="搜索本书正文" placeholderTextColor={p.textMuted} value={query}
        style={{flex:1, minHeight:44, color:p.text, backgroundColor:p.card, borderRadius:16, paddingHorizontal:12,fontSize:16}}
        onChangeText={search.change} />
      {arrows}{selected && back}
    </View>
    <Text style={{color:p.textMuted, paddingVertical:8}}>{error || (fold(query) ? `${n} 处匹配  ${status}` : '')}</Text>
    <FlatList key={fold(query)} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" data={groups} keyExtractor={g => String(g.section)}
      renderItem={({item}) => <Chapter group={item} p={p} pick={pick} />} />
  </Sheet>;
}

function Chapter({group:g, p, pick}:{group:Group; p:NativePalette; pick:(h:Hit)=>void}) {
  const [limit, more] = useState(20);
  return <View style={{marginBottom:14}}>
    <Text style={{color:p.text,fontWeight:'600',marginVertical:6}}>{g.label} · {count(g)} 处</Text>
    {Array.from({length:Math.min(limit,count(g))}, (_,i) => {
      const a=g.offsets[i*3+1], b=g.offsets[i*3+2];
      return <Pressable key={i} accessibilityRole="button" onPress={() => pick(hitAt(g,i))} style={{paddingVertical:10,minHeight:44}}>
        <Text style={{color:p.text,lineHeight:22}}>{g.raw.slice(Math.max(0,a-32),a)}<Text style={{color:p.accent,backgroundColor:p.accentSoft,fontWeight:'600'}}>{g.raw.slice(a,b)}</Text>{g.raw.slice(b,b+42)}</Text>
      </Pressable>;
    })}
    {limit<count(g) && <Pressable onPress={() => more(limit+20)}><Text style={{color:p.accent,paddingVertical:12}}>更多匹配</Text></Pressable>}
  </View>;
}
