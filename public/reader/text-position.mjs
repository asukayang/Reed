// Pure UTF-16 helpers shared by the TXT Book adapter and its Node tests.
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export function safeUtf16Offset(text, offset) {
    const at = clamp(Math.trunc(offset), 0, text.length)
    if (at > 0 && at < text.length
        && text.charCodeAt(at - 1) >= 0xD800 && text.charCodeAt(at - 1) <= 0xDBFF
        && text.charCodeAt(at) >= 0xDC00 && text.charCodeAt(at) <= 0xDFFF) return at - 1
    return at
}

export function paragraphs(text, globalStart) {
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? ['']
    let offset = globalStart
    return lines.map(value => {
        const paragraph = { text: value, offset }
        offset += value.length
        return paragraph
    })
}

export function chapterAt(chapters, offset) {
    if (!chapters.length) throw new Error('TXT 没有可读取章节')
    let low = 0, high = chapters.length - 1
    while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        if (chapters[mid].utf16Start <= offset) low = mid
        else high = mid - 1
    }
    return low
}

export function matchesTextIndex(locator, index) {
    return locator?.kind === 'txt' && locator.textVersion === index.textVersion
        && locator.encoding === index.encoding && Number.isFinite(locator.utf16Offset)
}
