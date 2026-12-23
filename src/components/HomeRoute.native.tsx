import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Animated, Keyboard, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LibraryScreen from './LibraryScreen.native';
import SourcesScreen from './SourcesScreen.native';
import { Glass, Icon, IconButton, Segment, useGlassPreferences } from './mobile-ui';
import LibrarySearch from './LibrarySearch.native';
import { nativePalette } from '../theme/native';
import { useAppTheme } from '../theme/appearance.native';
import { layout, motion } from '../../src/shared/design/ios-liquid-glass/ios-liquid-glass-tokens.json';

const tabs = [['library', '书架', 'books.vertical'], ['sources', '书源', 'externaldrive']] as const;
export default function HomeRoute() {
  const { tab, queue } = useLocalSearchParams<{ tab?: string; queue?: string }>();
  const [sources, setSources] = useState(tab === 'sources');
  const [visited, setVisited] = useState(sources);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [full, setFull] = useState(false);
  const [height, setHeight] = useState(layout.tabBarHeight);
  const searchField = useRef<ComponentRef<typeof TextInput>>(null);
  const [expand] = useState(() => new Animated.Value(1));
  const { reduced } = useGlassPreferences();
  const theme = useAppTheme();
  const p = nativePalette(theme);
  const insets = useSafeAreaInsets();
  const showSources = sources && !searching;
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', () => setKeyboard(true));
    const hide = Keyboard.addListener('keyboardWillHide', () => setKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const bottom = (searching && keyboard ? 0 : insets.bottom) + layout.floatingBarBottomOffset;
  const clearance = bottom + height + layout.contentGap;
  function search(open: boolean) {
    if (!open) { Keyboard.dismiss(); setQuery(''); setFull(false); }
    setSearching(open);
    if (!reduced) {
      expand.setValue(0);
      Animated.spring(expand, { ...motion.searchMorph, toValue: 1, useNativeDriver: true }).start();
    }
  }
  return <KeyboardAvoidingView style={{ flex: 1, backgroundColor: p.bg }} enabled={searching} behavior="padding">
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, display: showSources || full ? 'none' : 'flex' }}>
        <LibraryScreen active={!showSources && !full} searching={searching} query={full ? '' : query} bottomClearance={clearance} />
      </View>
      {full && <LibrarySearch p={p} query={query} clearance={clearance} />}
      {visited && <View style={{ flex: 1, display: showSources ? 'flex' : 'none' }}>
        <SourcesScreen bottomClearance={clearance} focusQueue={Number(queue) || 0} onBrowse={id => router.push({ pathname: '/sources', params: { id } })} />
      </View>}
      <Animated.View onLayout={e => setHeight(e.nativeEvent.layout.height)} style={[styles.dock, {
        left: insets.left + layout.floatingBarMarginX, right: insets.right + layout.floatingBarMarginX,
        bottom, opacity: expand, transform: [{ scaleX: expand.interpolate({ inputRange: [0,1], outputRange: [.88,1] }) }],
      }]}>
        {searching ? <View style={{flex:1,maxWidth:460,gap:8}}>
          <Segment p={p} value={full?'body':'title'} items={[{value:'title',label:'书名 / 作者'},{value:'body',label:'全文搜索'}]} onChange={v=>setFull(v==='body')} />
          <Glass p={p} style={{ minHeight:layout.tabBarHeight, paddingHorizontal:14, gap:6 }}>
          <Icon name="magnifyingglass" color={p.textMuted} />
          <TextInput ref={searchField} autoFocus accessibilityLabel={full?'搜索书架正文':'搜索书名或作者'} placeholder={full?'搜索本机书籍正文':'书名或作者'} placeholderTextColor={p.textMuted} returnKeyType="search" autoCorrect={false} keyboardAppearance={theme === 'dark' ? 'dark' : 'light'} value={query} onChangeText={setQuery} onAccessibilityEscape={() => search(false)} style={{ flex: 1, minHeight: 44, fontSize: 16, color: p.text }} />
          {!!query && <IconButton p={p} name="xmark.circle.fill" label="清空搜索" onPress={() => { setQuery(''); searchField.current?.focus(); }} />}
          <Pressable accessibilityRole="button" style={styles.action} onPress={() => search(false)}><Text style={{ color: p.accent, fontSize: 15 }}>取消</Text></Pressable>
        </Glass></View> : <>
          <Glass p={p} style={styles.pill}>{tabs.map(([key, label, symbol]) => {
            const active = (key === 'sources') === sources;
            const color = active ? p.accent : p.textMuted;
            return <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: active }} accessibilityLabel={label} onPress={() => {
              setSources(key === 'sources'); if (key === 'sources') setVisited(true);
            }} style={[styles.action, { flex: 1, paddingVertical: 3, borderRadius: 30, backgroundColor: active ? p.accentSoft : 'transparent' }]}>
              <Icon name={active ? `${symbol}.fill` : symbol} color={color} size={22} />
              <Text style={{ color, fontSize: 11, fontWeight: active ? '600' : '400' }}>{label}</Text>
            </Pressable>;
          })}</Glass>
          <Glass p={p} style={styles.orb}><IconButton p={p} name="magnifyingglass" label="搜索书架" onPress={() => search(true)} /></Glass>
        </>}
      </Animated.View>
    </View>
  </KeyboardAvoidingView>;
}
const styles = StyleSheet.create({
  dock: { position: 'absolute', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: layout.tabToSearchGap },
  pill: { flex: 1, maxWidth: 460, minHeight: layout.tabBarHeight, padding: 5 },
  orb: { width: layout.searchOrbSize, height: layout.searchOrbSize },
  action: { alignItems: 'center', justifyContent: 'center', minHeight: 44, minWidth: 44 },
});
