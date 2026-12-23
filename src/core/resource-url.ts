/** Entry names are decoded names from the native index; encode each segment exactly once. */
export function resourceUrl(base: string, entry: string, width?: number): string {
  return base + entry.split('/').map(encodeURIComponent).join('/') + (width ? `?width=${Math.round(width)}` : '');
}
