export const BOOK_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; media-src blob: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

// Called on the final rewritten EPUB bytes, before upstream creates a Blob URL.
export async function inertDocument(data, type) {
    const source = typeof data === 'string' ? data : await new Response(data).text()
    const doc = new DOMParser().parseFromString(source, type)
    if (doc.querySelector('parsererror')) throw new Error('无法解析 EPUB 正文')
    for (const el of doc.querySelectorAll('*')) {
        if (['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base',
            'form', 'foreignobject'].includes(el.localName.toLowerCase())) {
            el.remove()
            continue
        }
        if (el.localName.toLowerCase() === 'meta' && el.hasAttribute('http-equiv')) {
            el.remove()
            continue
        }
        for (const attr of Array.from(el.attributes)) {
            if (/^on/i.test(attr.name) || /^(srcdoc|formaction)$/i.test(attr.name)
                || /^(?:href|src|action|xlink:href)$/i.test(attr.name)
                && /^(?:javascript:|vbscript:|data:text\/html)/i.test(attr.value.replace(/[\u0000-\u0020]/g, ''))) {
                el.removeAttributeNode(attr)
            }
        }
    }
    // SVG has no HTML head; sandbox still blocks all script execution there.
    if (type !== 'image/svg+xml') {
        const ns = doc.documentElement.namespaceURI
        let head = doc.querySelector('head')
        if (!head) {
            head = doc.createElementNS(ns, 'head')
            doc.documentElement.prepend(head)
        }
        // Rewritten strings become UTF-8 Blob bytes, not the book's source encoding.
        for (const old of doc.querySelectorAll('meta[charset]')) old.remove()
        const charset = doc.createElementNS(ns, 'meta')
        charset.setAttribute('charset', 'utf-8')
        const meta = doc.createElementNS(ns, 'meta')
        meta.setAttribute('http-equiv', 'Content-Security-Policy')
        meta.setAttribute('content', BOOK_CSP)
        head.prepend(charset, meta)
    }
    return new XMLSerializer().serializeToString(doc)
}

export function secureEPUB(book) {
    book.transformTarget.addEventListener('load', ({ detail }) => {
        if (detail.isScript) detail.allow = false
    })
    book.transformTarget.addEventListener('data', ({ detail }) => {
        if (['application/xhtml+xml', 'text/html', 'image/svg+xml'].includes(detail.type))
            detail.data = Promise.resolve(detail.data).then(data => inertDocument(data, detail.type))
    })
}
