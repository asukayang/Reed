// Search offsets refer to the whitespace-free UTF-16 stream of one spine item / PDF page.
// Resolve them against the live text nodes, without inserting elements that invalidate CFIs.
export const fold = text => text.replace(/[\s\u00ad\u200b]+/gu, '').replace(/[A-Z]/g, c => c.toLowerCase())

function nodes(root) {
    const walker = root.ownerDocument.createTreeWalker(root, 4)
    const list = []
    while (walker.nextNode()) {
        const node = walker.currentNode
        if (!node.parentElement?.closest('script,style,noscript,template,iframe,object,form,rt,[hidden],[aria-hidden="true"]')) list.push(node)
    }
    return list
}
function textOf(doc) {
    const root = doc.body ?? doc.querySelector('body')
    if (!root) return ''
    return nodes(root).map(node => {
        const el = node.parentElement
        return (el.firstChild === node && el.matches('p,li,h1,h2,h3,h4,h5,h6,div') ? '\n' : '') + node.data
    }).join('')
}
export async function* extract({ book, pdf, sections, disposed }) {
    if (pdf) {
        for (let i = 0; i < pdf.numPages; i++) {
            if (disposed?.()) return
            const page = await pdf.getPage(i + 1)
            const content = await page.getTextContent()
            const raw = content.items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('')
            yield { section: i, label: `第 ${i+1} 页`, raw }
        }
        return
    }
    const labels = new Map(sections?.map(s => [s.index, s.label]))
    const visit = items => {
        for (const item of items ?? []) {
            try {
                const index = book.resolveHref(item.href)?.index
                if (index != null && !labels.has(index)) labels.set(index, item.label)
            } catch { /* ignore broken TOC references */ }
            visit(item.subitems)
        }
    }
    if (!sections) visit(book.toc)
    for (const [section, entry] of book.sections.entries()) {
        if (disposed?.()) return
        if (!entry.createDocument || entry.linear === 'no') continue
        const doc = await entry.createDocument()
        const label = labels.get(section) || doc.querySelector('h1,h2,title')?.textContent || `第 ${section+1} 节`
        yield { section, label, raw: textOf(doc) }
    }
}
// Stream matching sections only. An updated request invalidates the previous scan.
export async function scanBook(session, request, send) {
    const { term, id } = request
    const disposed = () => session.disposed || session.findRequest !== request
    if (!term || disposed()) return
    let any = false, batch = [], size = 0, last = performance.now()
    try {
        for await (const part of extract({book:session.book, pdf:session.pdf, sections:session.sections, disposed})) {
            if (disposed()) return
            const body = fold(part.raw)
            any ||= !!body
            if (body.includes(term)) { batch.push(part); size += part.raw.length }
            if (size > 64000 || performance.now() - last > 100) {
                if (batch.length) send('find-results', {id, batch})
                batch = []; size = 0; last = performance.now()
                await new Promise(resolve => setTimeout(resolve, 0))
            }
        }
        if (!disposed()) send('find-results', {id, batch, done:true, any})
    } catch {
        if (!disposed()) send('find-results', {id, batch, done:true, error:'部分正文读取失败'})
    }
}

export function rangeAt(root, { start, term }) {
    const doc = root.ownerDocument
    const range = doc.createRange()
    let pos = 0
    for (const node of nodes(root)) {
        const length = fold(node.data).length
        if (pos + length <= start) { pos += length; continue }
        for (let i = 0; i < node.length; i++) {
            if (/[\s\u00ad\u200b]/u.test(node.data[i])) continue
            if (pos === start) range.setStart(node, i)
            if (++pos === start + term.length) {
                range.setEnd(node, i + 1)
                return fold(range.toString()) === term ? range : null
            }
        }
    }
    return null
}
export function paint(range, pdf=false) {
    const doc = range.startContainer.ownerDocument
    const win = doc.defaultView
    if (!doc.querySelector('style[data-pr-find]')) {
        const style = doc.createElementNS('http://www.w3.org/1999/xhtml', 'style')
        style.dataset.prFind = '1'
        style.textContent = `::highlight(pr-find) { background-color:${pdf ? '#ffbd0077' : '#ffd565'}; ${pdf ? '' : 'color:#241b0c;'} }`
        doc.head.append(style)
    }
    win.CSS.highlights.set('pr-find', new win.Highlight(range))
}
export async function showText(session, hit) {
    const r = session.view.renderer
    r.stopContinuousScroll?.()
    session.view.deselect()
    await r.goTo({ index:hit.section, anchor: doc => rangeAt(doc.body, hit) ?? 0 })
    const content = r.getContents().find(c => c.index === hit.section)
    const range = content && rangeAt(content.doc.body, hit)
    if (!range) throw Error('未能定位匹配文字')
    paint(range)
    session.locator = session.manifest.book.format === 'txt' ? session.book.locatorFromRange(range, hit.section)
        : { kind:'epub', cfi:session.view.getCFI(hit.section, range) }
    session.publish()
}
export function showPdf(container, hit) {
    const range = rangeAt(container, hit)
    if (!range) throw Error('此页文字层无法精确定位')
    paint(range, true)
    const rect = range.getBoundingClientRect()
    const viewport = container.ownerDocument.querySelector('#viewport')
    viewport.scrollBy(rect.left - viewport.clientWidth / 2, rect.top - viewport.clientHeight / 2)
}
