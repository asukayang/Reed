import { BOOK_CSP } from './content-security.js'
import { chapterAt, clamp, matchesTextIndex, paragraphs, safeUtf16Offset } from './text-position.mjs'

export function rangeFromOffset(doc, offset) {
    const elements = [...doc.querySelectorAll('p[data-offset]')]
    let paragraph = elements[0]
    for (const p of elements) {
        if (Number(p.dataset.offset) > offset) break
        paragraph = p
    }
    const node = paragraph?.firstChild
    if (!node) return doc.body
    const local = safeUtf16Offset(node.data, offset - Number(paragraph.dataset.offset))
    const range = doc.createRange()
    range.setStart(node, local)
    range.collapse(true)
    return range
}

export function offsetFromRange(range, chapter) {
    if (!range) return chapter.utf16Start
    const doc = range.startContainer.ownerDocument
    const prefix = doc.createRange()
    prefix.selectNodeContents(doc.body)
    let offset = range.startOffset
    if (range.startContainer.nodeType === 3)
        offset = safeUtf16Offset(range.startContainer.data, offset)
    prefix.setEnd(range.startContainer, offset)
    return clamp(chapter.utf16Start + prefix.toString().length,
        chapter.utf16Start, chapter.utf16End)
}

export function makeTextBook(manifest, signal) {
    const index = manifest.textIndex
    if (!index || index.textVersion !== 1 || !index.chapters.length)
        throw new Error('TXT 索引缺失或版本不支持')
    const urls = new Map()
    let disposed = false
    const createDocument = text => {
        const doc = document.implementation.createHTMLDocument(manifest.book.title)
        doc.documentElement.lang = 'zh-CN'
        const csp = doc.createElement('meta')
        csp.httpEquiv = 'Content-Security-Policy'
        csp.content = BOOK_CSP
        doc.head.prepend(csp)
        return doc
    }
    const readDocument = async i => {
        const chapter = index.chapters[i]
        const response = await fetch(`${manifest.resourceBaseUrl}_text/${index.encoding}/${i}`, { signal })
        if (!response.ok) throw new Error(`TXT 章节读取失败 (${response.status})`)
        const text = await response.text()
        if (text.length !== chapter.utf16End - chapter.utf16Start)
            throw new Error('TXT 章节与 UTF-16 索引不一致')
        const doc = createDocument(text)
        for (const { text: value, offset } of paragraphs(text, chapter.utf16Start)) {
            const p = doc.createElement('p')
            p.dataset.offset = String(offset)
            p.append(doc.createTextNode(value))
            doc.body.append(p)
        }
        return doc
    }
    const sections = index.chapters.map((chapter, i) => ({
        id: String(i), size: Math.max(1, chapter.utf16End - chapter.utf16Start),
        linear: 'yes',
        async load() {
            if (urls.has(i)) return urls.get(i)
            const doc = await readDocument(i)
            if (disposed || signal.aborted) throw new DOMException('Closed', 'AbortError')
            const url = URL.createObjectURL(new Blob([doc.documentElement.outerHTML], { type: 'text/html' }))
            urls.set(i, url)
            return url
        },
        unload() { URL.revokeObjectURL(urls.get(i)); urls.delete(i) },
        createDocument: () => readDocument(i),
    }))
    const book = {
        sections, metadata: { title: manifest.book.title, language: 'zh-CN' },
        rendition: { layout: 'reflowable' }, dir: 'ltr',
        toc: index.chapters.map((chapter, i) => ({ label: chapter.title, href: String(i) })),
        splitTOCHref: href => [href, null],
        getTOCFragment: doc => doc.body,
        resolveHref: href => ({ index: Number(href), anchor: () => 0 }),
        isExternal: () => false,
        resolveLocator(locator) {
            if (!matchesTextIndex(locator, index)) throw new Error('TXT 定位的编码与当前索引不一致，请先切换为该定位的编码')
            const offset = clamp(locator.utf16Offset, 0, index.totalUtf16Units)
            const sectionIndex = chapterAt(index.chapters, offset)
            return { index: sectionIndex, anchor: doc => rangeFromOffset(doc, offset) }
        },
        locatorFromRange(range, sectionIndex) {
            return { kind: 'txt', utf16Offset: offsetFromRange(range, index.chapters[sectionIndex]),
                encoding: index.encoding, textVersion: 1 }
        },
        destroy() {
            disposed = true
            for (const url of urls.values()) URL.revokeObjectURL(url)
            urls.clear()
        },
    }
    return book
}
