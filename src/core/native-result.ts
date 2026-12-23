/** Decode the native ABI envelope, never convert an error or an absent payload into a successful call. */
export function decodeNativeResult<T>(json: string): T {
  const result: unknown = JSON.parse(json);
  if (typeof result !== 'object' || result === null || !('ok' in result)) throw new Error('原生阅读模块返回了无效结果');
  if (result.ok === false) {
    throw new Error('error' in result && typeof result.error === 'string' ? result.error : '原生阅读操作失败');
  }
  if (result.ok !== true || !('value' in result)) throw new Error('原生阅读模块缺少操作结果');
  return result.value as T;
}

const DESKTOP_RESOURCE = 'http://reader.localhost/';
const RESOURCE_KEYS = new Set(['resourceBaseUrl', 'coverPath']);

/** Only resource DTO fields are translated. Titles, text, remote URLs and locators stay byte-for-byte unchanged. */
export function nativeResourceUrls<T>(value: T, resourceBaseUrl: string): T {
  function visit(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(visit);
    if (!item || typeof item !== 'object') return item;
    return Object.fromEntries(Object.entries(item).map(([key, entry]) => [
      key,
      RESOURCE_KEYS.has(key) && typeof entry === 'string' && entry.startsWith(DESKTOP_RESOURCE)
        ? resourceBaseUrl + entry.slice(DESKTOP_RESOURCE.length)
        : visit(entry),
    ]));
  }
  return visit(value) as T;
}
