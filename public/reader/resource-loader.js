// Both the indexer and the reader load foliate in separate WebViews.
export function ensureGrouping() {
    Object.groupBy ??= (items, key) => {
        const groups = Object.create(null)
        let index = 0
        for (const item of items) (groups[key(item, index++)] ??= []).push(item)
        return groups
    }
    Map.groupBy ??= (items, key) => {
        const groups = new Map()
        let index = 0
        for (const item of items) {
            const id = key(item, index++)
            if (!groups.has(id)) groups.set(id, [])
            groups.get(id).push(item)
        }
        return groups
    }
}

// Response.text() always uses UTF-8, even for UTF-16 XML and legacy HTML.
function decodeEntry(bytes) {
    const [a, b, c] = bytes
    if (a === 0xff && b === 0xfe || a === 60 && b === 0)
        return new TextDecoder('utf-16le').decode(bytes)
    if (a === 0xfe && b === 0xff || a === 0 && b === 60)
        return new TextDecoder('utf-16be').decode(bytes)
    const utf8 = new TextDecoder()
    if (a === 0xef && b === 0xbb && c === 0xbf) return utf8.decode(bytes)
    const header = utf8.decode(bytes.subarray(0, 4096)).split(/<body\b/i, 1)[0]
    const label = header.match(/^\s*<\?xml\s[^>]*?\bencoding\s*=\s*["']([\w.-]+)/i)?.[1]
        ?? header.match(/<meta\s[^>]*?\bcharset\s*=\s*["']?([\w.-]+)/i)?.[1]
        ?? header.match(/^@charset\s+["']([\w.-]+)/i)?.[1]
    if (label && !/^utf-?(8|16(le|be)?)$/i.test(label)) {
        try { return new TextDecoder(label, { fatal: true }).decode(bytes) }
        catch { /* Unknown or incorrect declaration: retain previous UTF-8 fallback. */ }
    }
    return utf8.decode(bytes)
}

export function resourceLoader(manifest, signal) {
    const entries = new Map((manifest.entries ?? []).map(entry => [entry.name, entry]))
    const resolveEntry = name => {
        if (entries.has(name)) return entries.get(name)
        // OPF hrefs may escape reserved #/% while the ZIP directory contains raw names.
        try { return entries.get(name.split('/').map(decodeURIComponent).join('/')) }
        catch { return undefined }
    }
    const fetchEntry = async name => {
        const entry = resolveEntry(name)
        if (!entry) return null
        const path = entry.name.split('/').map(encodeURIComponent).join('/')
        const response = await fetch(manifest.resourceBaseUrl + path, { signal })
        if (!response.ok) throw new Error(`EPUB 资源读取失败 (${response.status}): ${name}`)
        return response
    }
    return {
        loadText: async name => {
            const response = await fetchEntry(name)
            return response ? decodeEntry(new Uint8Array(await response.arrayBuffer())) : null
        },
        loadBlob: async name => (await fetchEntry(name))?.blob() ?? null,
        getSize: name => resolveEntry(name)?.size ?? 0,
    }
}
