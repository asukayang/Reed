import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { WebDavBrowserScreen } from './SourcesScreen.native';

export default function SourceRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  if (!id) return <Redirect href="/?tab=sources" />;
  return <WebDavBrowserScreen id={id}
    onBack={() => router.canGoBack() ? router.back() : router.replace('/?tab=sources')}
    onQueue={() => router.dismissTo({ pathname: '/', params: { tab: 'sources', queue: String(Date.now()) } })} />;
}
