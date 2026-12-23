import { extract } from './fulltext.mjs'
import { makeTextBook } from './text-book.js'
import { ensureGrouping, resourceLoader } from './resource-loader.js'
import { EPUB } from './foliate/epub.js'
import { secureEPUB } from './content-security.js'

window.indexText = async function* (manifest, signal) {
    const disposed = () => signal.aborted
    if (manifest.book.format === 'pdf') {
        const { openIndexPdf } = await import('../pdf/index-source.mjs')
        const loading = openIndexPdf(manifest, signal)
        try { yield* extract({ pdf:await loading.promise, disposed }) }
        finally { await loading.destroy() }
        return
    }
    const book = manifest.book.format === 'txt' ? makeTextBook(manifest, signal)
        : await new EPUB(resourceLoader(manifest, signal)).init()
    if (manifest.book.format === 'epub') secureEPUB(book)
    try { yield* extract({book, disposed}) }
    finally { book.destroy?.() }
}

// A native caller requests one batch at a time, after the preceding SQLite commit.
if (window.ReactNativeWebView && window === window.top) {
    ensureGrouping()
    const post = data => window.ReactNativeWebView.postMessage(JSON.stringify(data))
    let iterator, controller
    window.pullIndex = async manifest => {
        try {
            if (manifest) {
                controller?.abort()
                await iterator?.return()
                controller = new AbortController()
                iterator = window.indexText(manifest, controller.signal)
            }
            const parts = []
            let size = 0
            while (size < 96000 && parts.length < 48) {
                const {done, value} = await iterator.next()
                if (done) return post({parts, done:true})
                parts.push(value)
                size += value.raw.length
            }
            post({parts, done:false})
        } catch { post({error:true}) }
    }
    post({ready:true})
}
