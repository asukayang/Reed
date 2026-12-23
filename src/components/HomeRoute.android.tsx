import { useCallback, useEffect, useState } from 'react';
import { BackHandler, Keyboard, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import LibraryScreen from './LibraryScreen.native';
import SourcesScreen from './SourcesScreen.native';
import { Icon, IconButton } from './mobile-ui';
import { getAndroidColors, layout } from '../theme/android';
import { nativePalette } from '../theme/native';
import { useAppTheme } from '../theme/appearance.native';

const tabs = [['library', '书架', 'books.vertical'], ['sources', '书源', 'externaldrive']] as const;
type Tab = (typeof tabs)[number][0];

export default function HomeRoute() {
  const { tab, queue } = useLocalSearchParams<{tab?: string; queue?: string}>();
  const [selected,setSelected] = useState<Tab>(tab === 'sources' ? 'sources' : 'library');
  const [sourceVisited,setSourceVisited] = useState(tab === 'sources');
  const [searching,setSearching] = useState(false);
  const [full,setFull] = useState(false);
  const [query,setQuery] = useState('');
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const theme = useAppTheme();
  const p = nativePalette(theme);
  const colors = getAndroidColors(theme);
  const safeWidth = width - insets.left - insets.right;
  const wide = safeWidth >= layout.windowSizeClasses.compactMax;
  const railWidth = safeWidth >= layout.windowSizeClasses.mediumMax ? 96 : 80;
  const showSources = selected === 'sources' && sourceVisited && !searching;

  const closeSearch = useCallback(() => {
    Keyboard.dismiss();
    setSearching(false);
    setFull(false);
    setQuery('');
  }, []);
  useEffect(() => {
    if (tab !== 'sources') return;
    const restore = requestAnimationFrame(() => {
      setSourceVisited(true);
      setSelected('sources');
      closeSearch();
    });
    return () => cancelAnimationFrame(restore);
  }, [tab,queue,closeSearch]);
  useFocusEffect(useCallback(() => {
    if (!searching) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { closeSearch(); return true; });
    return () => back.remove();
  }, [searching, closeSearch]));
  const visibleTab = (value: Tab) => value === 'sources' ? showSources : !showSources;

  const navigation = <View style={[wide ? styles.rail : styles.bar, {backgroundColor: colors.surfaceContainer,
    paddingBottom: insets.bottom, paddingTop: wide ? insets.top + 12 : 2,
    paddingLeft: insets.left, paddingRight: wide ? 0 : insets.right, width: wide ? railWidth + insets.left : undefined}]}>
    {tabs.map(([value, label, symbol]) => {
      const active = visibleTab(value);
      return <Pressable key={value} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{selected: active}}
        onPress={() => { setSelected(value); if (value === 'sources') setSourceVisited(true); }}
        style={({pressed}) => [styles.tab, !wide && {flex: 1}, {opacity: pressed ? .75 : 1}]}>
        <View style={[styles.marker, {backgroundColor: active ? colors.primaryContainer : 'transparent'}]}>
          <Icon name={active ? symbol + '.fill' : symbol} size={22} color={active ? colors.onPrimaryContainer : p.textMuted}/>
        </View>
        <Text style={{fontSize: 12, lineHeight: 16, fontWeight: active ? '700' : '500', color: active ? p.text : p.textMuted}}>{label}</Text>
      </Pressable>;
    })}
  </View>;

  return <View style={{flex: 1, backgroundColor: p.bg, flexDirection: wide ? 'row' : 'column'}}>
    {wide && !searching && navigation}
    <View style={{flex: 1}}>
      <View style={{flex: 1, display: showSources ? 'none' : 'flex'}}>
        <LibraryScreen active={!showSources} searching={searching} query={query}
          androidWidth={wide && !searching ? safeWidth - railWidth - insets.left : safeWidth}
          androidWindowWidth={safeWidth}
          androidWide={wide}
          onOpenSearch={() => setSearching(true)}
          bottomClearance={searching || wide ? insets.bottom + 24 : 84}
          androidFullText={full} onFullTextChange={setFull}
          androidSearchHeader={searching ? <View style={[styles.search, {backgroundColor: colors.surfaceContainerHigh}]}>
            <IconButton p={p} name="arrow.left" label="退出搜索" onPress={closeSearch}/>
            <TextInput autoFocus value={query} onChangeText={setQuery} accessibilityLabel={full ? '搜索书架正文' : '搜索书名或作者'}
              placeholder={full ? '搜索本机书籍正文' : '搜索书名或作者'} placeholderTextColor={p.textMuted} autoCorrect={false}
              returnKeyType="search" onSubmitEditing={Keyboard.dismiss}
              style={{flex: 1, minHeight: 48, color: p.text, fontSize: 16, paddingVertical: 8}} />
            {!!query && <IconButton p={p} name="xmark" label="清空搜索" onPress={() => setQuery('')}/>}
          </View> : null}
        />
      </View>
      {sourceVisited && <View style={{flex: 1, display: showSources ? 'flex' : 'none'}}>
        <SourcesScreen bottomClearance={wide ? insets.bottom + 24 : 88} focusQueue={Number(queue) || 0} androidWide={wide}
          onBrowse={id => router.push({pathname: '/sources', params: {id}})} />
      </View>}
    </View>
    {!wide && !searching && navigation}
  </View>;
}

const styles = StyleSheet.create({
  bar: {flexDirection: 'row', minHeight: 64, alignItems: 'center'},
  rail: {alignItems: 'center', gap: 8},
  tab: {minWidth: 64, minHeight: 60, alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 6},
  marker: {width: 54, height: 31, borderRadius: 24, alignItems: 'center', justifyContent: 'center'},
  search: {flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, borderRadius: 999},
});
