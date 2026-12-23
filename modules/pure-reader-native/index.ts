import { requireOptionalNativeModule } from 'expo-modules-core'

const MODULE_NAME = 'PureReaderNative'
const EVENT_NAME = 'readerEvent'

/** A notification only: the receiver re-reads persistent state through `invoke`. */
export interface ReaderNativeEvent {
  name: string
}

export interface ReaderNativeSubscription {
  remove(): void
}

export interface ReaderNativeModule {
  /** Opens the reader core under the app sandbox and starts the loopback resource server. */
  initialize(): Promise<{ resourceBaseUrl: string }>
  restartResources?(): Promise<void>
  /** Runs a reader core command; `argsJson` and the returned string are the core's JSON envelope. */
  invoke(command: string, argsJson: string): Promise<string>
  /**
   * System picker for books or one image folder. Resolves with the absolute paths of the copies
   * the app owns; the picked originals are never moved or deleted. Cancel resolves with [].
   */
  pickDocuments(directory: boolean): Promise<string[]>
  /** Same picker, but copy failures are reported per picked item instead of only being omitted. */
  pickDocumentsWithReport(directory: boolean): Promise<{ copied: string[]; failed: { source: string; error: string }[] }>
  setForeground(active: boolean): Promise<void>
  setNavigationBarDarkIcons?(darkIcons: boolean): void
  /**
   * Debug 构建让 /reader、/pdf 静态内容改从开发机取；Release 返回 false。
   * 旧的原生模块没有这一项，所以是可选的。
   */
  configureDevelopmentAssets?(origin: string | null): Promise<boolean>
  addListener(event: typeof EVENT_NAME, handler: (event: ReaderNativeEvent) => void): ReaderNativeSubscription
}

type NativeModuleShape = Omit<ReaderNativeModule, 'addListener' | 'pickDocumentsWithReport' | 'pickDocuments' | 'configureDevelopmentAssets'> & {
  configureDevelopmentAssets?(origin: string | null): Promise<boolean>
  pickDocuments(directory: boolean): Promise<{ copied: string[]; failed: { source: string; error: string }[] }>
  addListener(event: string, handler: (event: ReaderNativeEvent) => void): ReaderNativeSubscription
}

/**
 * Returns the native module, or throws a plain error when this build cannot contain it
 * (web, Expo Go). Never returns a stand-in.
 */
export function getReaderNative(): ReaderNativeModule {
  const native = requireOptionalNativeModule<Partial<NativeModuleShape>>(MODULE_NAME)
  const missing = (['initialize', 'invoke', 'pickDocuments', 'setForeground', 'addListener'] as const)
    .filter(name => typeof native?.[name] !== 'function')
  if (missing.length) {
    throw new Error(
      `Pure Reader 原生模块不可用（PureReaderNative 缺少 ${missing.join('、')}）。` +
        '移动端需要包含 modules/pure-reader-native 的开发构建或安装包，网页和 Expo Go 不提供。',
    )
  }
  // Both picker entry points call the one native `pickDocuments`, which returns the full report.
  const module = native as NativeModuleShape
  return {
    initialize: () => module.initialize(),
    setNavigationBarDarkIcons: darkIcons => module.setNavigationBarDarkIcons?.(darkIcons),
    ...(module.restartResources ? { restartResources: () => module.restartResources!() } : {}),
    invoke: (command, argsJson) => module.invoke(command, argsJson),
    pickDocuments: async directory => (await module.pickDocuments(directory)).copied,
    pickDocumentsWithReport: directory => module.pickDocuments(directory),
    setForeground: async active => {
      await module.setForeground(active)
    },
    ...(typeof module.configureDevelopmentAssets === 'function'
      ? { configureDevelopmentAssets: (origin: string | null) => module.configureDevelopmentAssets!(origin) }
      : {}),
    addListener: (_event, handler) => {
      const subscription = module.addListener(EVENT_NAME, event => handler({ name: event.name }))
      return { remove: () => subscription.remove() }
    },
  }
}
