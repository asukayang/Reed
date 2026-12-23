import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport } from './vendor/pdf.mjs'
GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href
// Native byte ranges keep large files out of the IPC JSON channel and avoid an
// initial whole-file response. PDF.js asks for the chunks needed for each page.
class LocalRanges extends PDFDataRangeTransport {
    controller = new AbortController()
    constructor(url, length, fail) { super(length, new Uint8Array(), true); this.url = url; this.fail = fail }
    requestDataRange(begin, end) {
        void (async () => {
            const result = new Uint8Array(end - begin)
            for (let at = begin; at < end; at += 256 * 1024) {
                const until = Math.min(end, at + 256 * 1024)
                const response = await fetch(this.url, { headers:{ Range:`bytes=${at}-${until - 1}` }, signal:this.controller.signal })
                if (response.status !== 206) throw new Error(`PDF 读取失败（${response.status}）`)
                const bytes = new Uint8Array(await response.arrayBuffer())
                if (bytes.length !== until - at) throw new Error('PDF 内容不完整，请重新导入')
                result.set(bytes, at - begin)
            }
            if (!this.controller.signal.aborted) this.onDataRange(begin, result)
        })().catch(error => { if (!this.controller.signal.aborted) { this.fail(error); this.abort() } })
    }
    abort() { this.controller.abort() }
}

export function loadPdf(manifest, fail) {
        const ranges = new LocalRanges(`${manifest.resourceBaseUrl}_document.pdf`, manifest.book.byteSize, fail)
        const loading = getDocument({ range:ranges, length:manifest.book.byteSize,
            rangeChunkSize:65536, disableAutoFetch:true, disableStream:true,
            cMapUrl:new URL('./vendor/cmaps/', import.meta.url).href, cMapPacked:true,
            standardFontDataUrl:new URL('./vendor/standard_fonts/', import.meta.url).href,
            useWasm:false, isEvalSupported:false, enableXfa:false,
        })
    return {loading,ranges}
}
export function openIndexPdf(manifest, signal) {
    const {loading,ranges} = loadPdf(manifest, () => loading.destroy())
    signal.addEventListener('abort', () => { ranges.abort(); void loading.destroy() }, {once:true})
    return loading
}
