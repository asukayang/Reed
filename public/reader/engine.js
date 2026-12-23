import './foliate/view.js'
import { EPUB } from './foliate/epub.js'
import { secureEPUB } from './content-security.js'
import { makeTextBook } from './text-book.js'
import { clamp } from './text-position.mjs'
import { ensureGrouping, resourceLoader } from './resource-loader.js'
import { createWheelPager } from './wheel-pager.mjs'
import { bindTouchPager } from './touch-pager.mjs'
import { createHostBridge } from './host-bridge.mjs'

const params = new URLSearchParams(location.search)
const androidHost = params.get('platform') === 'android'
if (androidHost) ensureGrouping()
const channel = params.get('channel')
const bookId = params.get('bookId')
const bridge = createHostBridge({ window, parent, origin: location.origin, channel, bookId, receive: dispatch })
const send = (type, payload = {}) => bridge.send(type, payload)
const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve))
const frames = async () => { await nextFrame(); await nextFrame() }
const themes = {
    paper: ['#FAF9F6', '#1F1E1C'], sepia: ['#F4ECD8', '#2B241C'],
    sage: ['#E6EFE8', '#1C2A21'], dark: ['#141416', '#E4E2DD'],
}
const fonts = {
    system: 'system-ui, -apple-system, sans-serif',
    sourceHan: 'SimSun, serif',
    wenKai: 'KaiTi, serif',
    serif: "SimSun, 'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif",
    kai: "KaiTi, 'LXGW WenKai', 'Kaiti SC', STKaiti, serif",
    sans: "'Microsoft YaHei UI', 'Segoe UI', 'PingFang SC', sans-serif",
}

let active = null
if (!bridge.native) window.readerText = async function* () {
    const s = active
    const { extract } = await import('./fulltext.mjs')
    yield* extract({ book:s.book, sections:s.sections, disposed:()=>s.disposed })
}
class ReadingSession {
    controller = new AbortController()
    view = document.createElement('foliate-view')
    book = null
    disposed = false
    ready = false
    suppressed = true
    blocked = false
    selection = false
    locator = null
    lastDetail = null
    queue = Promise.resolve()
    reflowTimer = null
    reflowTarget = null
    constructor(manifest, settings) {
        this.manifest = manifest
        this.settings = settings
        const pageWheel = createWheelPager({
            blocked: () => !this.ready || this.disposed || this.blocked || this.selection || this.suppressed,
            turn: direction => {
                if (!bridge.native) send('navigation-intent')
                return this.run(() => direction > 0 ? this.view.next() : this.view.prev())
            },
        })
        this.wheel = event => {
            const renderer = this.view.renderer
            if (!renderer?.scrolled) { pageWheel(event); return }
            if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
                || event.target?.closest?.('input,textarea,select,button,[contenteditable],[role="dialog"]')
                || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
            event.preventDefault()
            if (!this.ready || this.blocked || this.selection || this.disposed || this.suppressed || this.crossingSection) return
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? renderer.size : 1)
            if (!bridge.native) send('navigation-intent')
            if (renderer.scrollContinuous(delta)) return
            this.crossingSection = true
            void this.run(() => delta > 0 ? this.view.next() : this.view.prev()).finally(() => { this.crossingSection = false })
        }
        window.addEventListener('wheel', this.wheel, { passive: false, signal: this.controller.signal })
        document.body.append(this.view)
        this.view.addEventListener('load', ({ detail }) => this.bindDocument(detail.doc))
        this.view.addEventListener('relocate', ({ detail }) => this.relocate(detail))
        // Never let a book open an external browser or navigate the bridge frame.
        this.view.addEventListener('external-link', event => event.preventDefault())
        this.view.addEventListener('link', event => { if (this.blocked) event.preventDefault() })
        this.resize = () => this.scheduleReflow()
        window.addEventListener('resize', this.resize)
        let down = null
        window.addEventListener('pointerdown', event => { down = { x: event.screenX, y: event.screenY } }, { signal: this.controller.signal })
        window.addEventListener('click', event => {
            if (bridge.native || this.blocked || this.selection || !down
                || Math.hypot(event.screenX - down.x, event.screenY - down.y) > 6) return
            const at = event.clientX / Math.max(1, this.view.clientWidth)
            send('gesture', { zone: at < .3 ? 'previous' : at > .7 ? 'next' : 'center' })
        }, { signal: this.controller.signal })
        window.addEventListener('mousemove', event => {
            if (!bridge.native && (event.clientY < 40 || innerHeight - event.clientY < 40)) send('edge')
        }, { signal: this.controller.signal, passive: true })
        window.addEventListener('contextmenu', event => this.contextMenu(event, document), { signal:this.controller.signal })
        this.bindAndroidTouch(document)
    }
    check() { if (this.disposed) throw new DOMException('Closed', 'AbortError') }
    run(work) {
        this.queue = this.queue.then(async () => { this.check(); await work() }).catch(error => {
            if (this.disposed) {
                // An async view.open may have finished after close removed its host.
                try { this.view.close() } catch { /* renderer not created yet */ }
                this.book?.destroy?.()
                this.view.remove()
            } else if (error.name !== 'AbortError') send('error', { message: error.message })
        })
        return this.queue
    }
    fontUrls = new Map()
    async loadFont() {
        if (this.view.isFixedLayout) return
        const family = this.settings.fontFamily
        const file = family === 'wenKai' || (bridge.native && family === 'kai') ? 'LXGWWenKai-Regular.ttf'
            : family === 'sourceHan' || (bridge.native && family === 'serif') ? 'SourceHanSerifCN-Regular.otf' : null
        if (!file || this.fontUrls.has(family)) return
        // Chapters allow blob fonts only. Keep their CSP and sandbox intact.
        const response = await fetch(new URL(`./fonts/${file}`, import.meta.url), { signal: this.controller.signal })
        if (!response.ok) throw new Error(`无法读取离线字体：${file}`)
        const blob = await response.blob()
        this.check()
        this.fontUrls.set(family, URL.createObjectURL(blob))
    }
    async open(locator) {
        const { manifest } = this
        this.book = manifest.book.format === 'txt'
            ? makeTextBook(manifest, this.controller.signal)
            : await new EPUB(resourceLoader(manifest, this.controller.signal)).init()
        if (this.disposed) { this.book.destroy?.(); return }
        if (manifest.book.format === 'epub') secureEPUB(this.book)
        await this.view.open(this.book)
        if (!this.view.isFixedLayout) this.indexChapters()
        this.check()
        if (bridge.native) this.view.renderer.setAttribute('native-paging', '')
        await this.loadFont()
        this.check()
        this.applyAppearance()
        await this.view.init({ lastLocation: locator?.kind === 'epub' ? locator.cfi : null })
        this.check()
        if ((bridge.native || this.fontUrls.size) && !this.view.isFixedLayout) {
            await frames()
            for (const { doc } of this.view.renderer.getContents()) await doc.fonts.ready
            this.check()
        }
        if (locator) await this.restore(locator)
        await frames()
        this.check()
        this.ready = true
        this.suppressed = false
        if (!locator && this.lastDetail) this.locator = this.detailLocator(this.lastDetail)
        send('ready', { toc: this.flattenTOC(this.book.toc ?? []), canScroll: !this.view.isFixedLayout,
            sections: this.sections?.map(({ label, start, entries }, i) => ({
                label: entries.length > 1 ? `第 ${i + 1} 节` : label, start })) })
        this.publish()
    }
    flattenTOC(items, depth = 0) {
        return items.flatMap(item => [
            { label: String(item.label ?? ''), href: item.href, depth },
            ...this.flattenTOC(item.subitems ?? [], depth + 1),
        ])
    }
    indexChapters() {
        const fractions = this.view.getSectionFractions()
        const text = this.manifest.textIndex
        const groups = new Map()
        for (const item of this.flattenTOC(this.book.toc ?? [])) {
            if (!item.href) continue
            let target
            try { target = this.book.resolveHref(item.href) } catch { continue }
            if (!target || target.index < 0) continue
            if (!groups.has(target.index)) groups.set(target.index, new Map())
            groups.get(target.index).set(item.href, { ...target, ...item })
        }
        this.sections = []
        this.sectionSlots = new Map()
        for (const [index, section] of this.book.sections.entries()) {
            if (section.linear === 'no') continue
            const entries = [...(groups.get(index)?.values() ?? [])]
            const label = entries[0]?.label || `第 ${this.sections.length + 1} 节`
            const start = text ? text.chapters[index].utf16Start / Math.max(1, text.totalUtf16Units) : fractions[index] ?? 0
            this.sectionSlots.set(index, this.sections.length)
            this.sections.push({ index, entries, label, start })
        }
    }
    // Measure only the loaded document. Multiple TOC anchors may share a spine item.
    chapterBounds() {
        if (!this.sections) return
        const r = this.view.renderer
        const [{ doc, index } = {}] = r.getContents()
        if (!doc || !r.size) return
        const slot = this.sectionSlots.get(index)
        if (slot == null) return
        const section = this.sections[slot]
        const max = Math.max(0, r.scrolled ? r.scrollLimit : r.pages - 3)
        const position = clamp(r.scrolled ? r.start : r.page - 1, 0, max)
        const key = [max, r.size, r.scrolled].join(':')
        if (this.measured?.doc !== doc || this.measured.key !== key) {
            const anchors = new Map([[0, { start: 0, index, label: section.label }]])
            for (const entry of section.entries) {
                let el
                try { el = entry.anchor?.(doc) } catch { continue }
                if (el == null) continue
                const start = clamp(Math.round(r.chapterOffset(el)), 0, max)
                anchors.set(start, { ...entry, start })
            }
            const points = [...anchors.values()].sort((a,b) => a.start - b.start)
            if (section.entries.length > 1) {
                // Mirror the rounding in scrollToAnchor. Don't open other chapters just for previews.
                const span = (this.sections[slot + 1]?.start ?? 1) - section.start
                const scale = Math.max(1, r.scrolled ? r.viewSize : max)
                send('chapter-hints', { slot, hints: points.map(({ start, label }) => ({ label,
                    start: section.start + span * Math.max(0, start - .5) / scale })) })
            }
            this.measured = { doc, key, points }
        }
        const { points } = this.measured
        let i = 0
        while (i + 1 < points.length && points[i + 1].start <= position + .5) i++
        const start = points[i].start
        const end = points[i + 1] ? Math.max(start, points[i + 1].start - 1) : max
        const previous = points[i - 1] ?? this.sections[slot - 1]
        const next = points[i + 1] ?? this.sections[slot + 1]
        const info = { ratio: clamp((position - start) / Math.max(1, end - start), 0, 1),
            page: r.scrolled ? 0 : position - start + 1, pages: r.scrolled ? 0 : end - start + 1,
            previous: !!previous, next: !!next, label: points[i].label }
        // Navigation still addresses spreads; count the occupied columns for the footer only.
        if (!r.scrolled && r.columnsPerSpread === 2) {
            info.columns = Math.min((end + 1) * 2, r.contentColumns) - start * 2
        }
        return { info, start, end, max, previous, next }
    }
    async moveChapter({ direction, percentage }) {
        const r = this.view.renderer
        r.stopContinuousScroll?.()
        const bounds = this.chapterBounds()
        if (!bounds) return
        if (direction) {
            const point = direction === 'previous' ? bounds.previous : bounds.next
            if (!point) return
            const target = point.entries?.at(direction === 'previous' ? -1 : 0) ?? point
            return r.goTo({ index: target.index, anchor: target.anchor ?? 0 })
        }
        const { start, end, max } = bounds
        const offset = start + clamp(percentage, 0, 1) * (end - start)
        await r.scrollToAnchor(offset / Math.max(1, r.scrolled ? r.viewSize : max))
    }
    detailLocator(detail) {
        if (this.manifest.book.format === 'txt') {
            const sectionIndex = detail.section?.current
            if (!Number.isInteger(sectionIndex)) return null
            return this.book.locatorFromRange(detail.range, sectionIndex)
        }
        return detail.cfi ? { kind: 'epub', cfi: detail.cfi } : null
    }
    relocate(detail) {
        this.lastDetail = detail
        if (this.suppressed || !this.ready || this.disposed) return
        this.locator = this.detailLocator(detail)
        this.publish()
    }
    publish() {
        if (!this.locator || this.disposed || this.suppressed) return
        const percentage = this.locator.kind === 'txt'
            ? this.locator.utf16Offset / Math.max(1, this.manifest.textIndex.totalUtf16Units)
            : this.lastDetail?.fraction ?? 0
        const bounds = this.chapterBounds()
        send('relocate', { locator: this.locator, percentage: clamp(percentage, 0, 1), chapterInfo: bounds?.info,
            chapter: this.lastDetail?.tocItem?.label ?? '', tocHref: this.lastDetail?.tocItem?.href })
    }
    async restore(locator) {
        this.check()
        if (locator.kind === 'txt') {
            if (this.manifest.book.format !== 'txt') throw new Error('定位与书籍格式不一致')
            const target = this.book.resolveLocator(locator)
            await this.view.renderer.goTo(target)
            const content = this.view.renderer.getContents().find(item => item.index === target.index)
            if (!content) throw new Error('TXT 定位章节未加载')
            // The requested UTF-16 unit can bisect an emoji (e.g. a progress slider).
            locator = this.book.locatorFromRange(target.anchor(content.doc), target.index)
        } else if (locator.kind === 'epub') {
            if (this.manifest.book.format !== 'epub') throw new Error('定位与书籍格式不一致')
            const target = this.view.resolveCFI(locator.cfi)
            if (!target || target.index < 0 || target.index >= this.book.sections.length)
                throw new Error('无法恢复 EPUB 定位')
            await this.view.renderer.goTo(target)
        } else throw new Error('不是电子书定位')
        this.check()
        this.locator = locator
    }
    paintPaper(doc) {
        if (!bridge.native || this.view.isFixedLayout) return
        const [background, color] = themes[this.settings.theme] ?? themes.paper
        const style = doc.documentElement.style
        style.setProperty('--pr-paper', background)
        style.setProperty('--pr-ink', color)
        style.setProperty('--pr-scheme', this.settings.theme === 'dark' ? 'dark' : 'light')
    }
    applyAppearance() {
        this.measured = null
        const settings = this.settings
        const [paper, ink] = themes[settings.theme] ?? themes.paper
        const background = bridge.native ? `var(--pr-paper, ${paper})` : paper
        const color = bridge.native ? `var(--pr-ink, ${ink})` : ink
        const scheme = settings.theme === 'dark' ? 'dark' : 'light'
        const renderer = this.view.renderer
        const width = this.view.getBoundingClientRect().width
        const scrolled = bridge.native ? settings.turnMode === 'scrolled' : settings.layout === 'scrolled'
        const android = bridge.native && androidHost
        const columns = android
            ? !scrolled && settings.layout === 'double' && width >= 800 ? 2 : 1
            : !bridge.native && settings.layout !== 'single' && width >= 860 ? 2 : 1
        document.body.style.background = paper
        if (this.view.isFixedLayout) {
            renderer.spread = columns === 2 ? 'both' : 'none'
            renderer.setAttribute('zoom', 'fit-page')
        } else {
            const motion = !scrolled && !matchMedia('(prefers-reduced-motion: reduce)').matches
            const mode = settings.turnMode ?? (bridge.native ? 'slide' : 'instant')
            renderer.toggleAttribute('animated', motion && mode === 'slide')
            renderer.toggleAttribute('cover', motion && mode === 'cover')
            const flow = scrolled ? 'scrolled' : 'paginated'
            if (renderer.getAttribute('flow') !== flow) renderer.setAttribute('flow', flow)
            renderer.setAttribute('max-column-count', String(columns))
            renderer.setAttribute('max-inline-size', columns === 2 && !scrolled ? '580px' : android ? '640px' : '740px')
            renderer.setAttribute('max-block-size', '100000px')
            renderer.setAttribute('margin', '32px')
            renderer.setAttribute('gap', '6%')
            const url = this.fontUrls.get(settings.fontFamily)
            if (bridge.native) for (const { doc } of renderer.getContents()) this.paintPaper(doc)
            const family = url ? `PureReader_${settings.fontFamily}, ${fonts[settings.fontFamily]}`
                : bridge.native && settings.fontFamily === 'sans' ? (android ? "'Noto Sans CJK SC', 'Noto Sans SC', sans-serif" : "'PingFang SC', sans-serif") : fonts[settings.fontFamily] ?? fonts.serif
            renderer.setStyles(`
                ${url ? `@font-face { font-family: PureReader_${settings.fontFamily}; src: url("${url}"); }` : ''}
                ${settings.fontBold ? `html { --pr-bold: 700; }
                body, body :is(p,li,span,blockquote,div,font,section,article) {
                    font-weight: 700 !important; font-synthesis: weight style !important;
                }` : ''}
                ${bridge.native ? 'html, body, body * { -webkit-text-size-adjust: none !important; text-size-adjust: none !important; }' : ''}
                html { --pr-face: ${family}; --pr-size: ${clamp(settings.fontSize,14,28)}px; --pr-leading: ${clamp(settings.lineHeight,1.5,2.2)}; }
                html { color-scheme: ${bridge.native ? `var(--pr-scheme, ${scheme})` : scheme}; background: ${background} !important; color: ${color} !important; }
                body { background: ${background} !important; color: ${color} !important; font-family: ${family} !important; font-size: ${clamp(settings.fontSize, 14, 28)}px !important; line-height: ${clamp(settings.lineHeight, 1.5, 2.2)} !important; }
                p, li, span, blockquote, div { font-family: inherit !important; font-size: inherit !important; line-height: inherit !important; }
                body :is(p,li,span,blockquote,div,h1,h2,h3,h4,h5,h6,a) { color: inherit !important; background-color: transparent !important; }
                p[data-offset] { margin: 0 0 .7em; white-space: pre-wrap; overflow-wrap: anywhere; min-height: 1em; text-indent: 2em; }
                a { color: inherit; } img, svg { max-width: 100%; } ::selection { background: #B85D3B55; }
            `)
        }
    }
    scheduleReflow() {
        if (!this.ready || this.disposed) return
        // resize fires before the renderer's ResizeObserver can emit an intermediate anchor.
        this.reflowTarget ??= this.locator
        this.suppressed = true
        clearTimeout(this.reflowTimer)
        this.reflowTimer = setTimeout(() => {
            this.reflowTimer = null
            this.run(() => {
                const target = this.reflowTarget ?? this.locator
                this.reflowTarget = null
                return this.reflow(target)
            })
        }, 100)
    }
    async reflow(target = this.locator) {
        this.suppressed = true
        try {
            await this.loadFont()
            this.check()
            this.applyAppearance()
            await frames()
            this.check()
            for (const { doc } of this.view.renderer.getContents()) await doc.fonts?.ready
            if (target) await this.restore(target)
            await frames()
            this.check()
        } finally {
            if (!this.disposed && !this.reflowTimer) this.suppressed = false
        }
        // Preserve the canonical target, not the start of its newly displayed page.
        this.publish()
    }
    scrollGesture(phase) {
        const renderer = this.view.renderer
        const start = this.scrollStart
        this.scrollStart = null
        if (!bridge.native || !renderer.scrolled || this.blocked || this.suppressed || this.selection
            || this.crossingSection || window.visualViewport?.scale > 1) return
        const doc = renderer.getContents()[0]?.doc
        if (!doc || doc.getSelection()?.toString()) return
        if (phase === 'start') {
            // A swipe that merely brings the last lines into view must not skip them.
            this.scrollStart = { doc, next: renderer.scrollEdgeTarget(1), previous: renderer.scrollEdgeTarget(-1) }
            return
        }
        if (start?.doc !== doc || (phase !== 'next' && phase !== 'previous')) return
        const index = start[phase]
        if (index == null) return
        const dir = phase === 'next' ? 1 : -1
        this.crossingSection = true
        void this.run(async () => {
            if (this.blocked || this.suppressed || this.selection || renderer.getContents()[0]?.doc !== doc
                || renderer.scrollEdgeTarget(dir) !== index) return
            await renderer.goTo({ index, anchor: dir < 0 ? 1 : 0 })
        }).finally(() => { this.crossingSection = false })
    }
    bindAndroidTouch(doc) {
        if (!bridge.native || !androidHost) return
        const blocked = () => !this.ready || this.blocked || this.disposed || this.suppressed
            || this.selection || !!doc.getSelection()?.toString() || window.visualViewport?.scale > 1
        const signal = this.controller.signal
        const scrolling = () => !!this.view.renderer?.scrolled
        const point = touch => this.viewportPoint(touch, doc)
        bindTouchPager(doc, {
            blocked, scrolling, point, signal, reserveRightEdge: true,
            width: () => this.view.clientWidth || innerWidth,
            tap: () => send('gesture', { zone: 'center' }),
            turn: direction => send('gesture', { zone: direction > 0 ? 'next' : 'previous' }),
        })
        let start = null
        const options = { passive: true, signal, capture: true }
        doc.addEventListener('touchstart', event => {
            const touch = event.touches?.[0]
            start = null
            if (!touch || !scrolling() || blocked() || event.touches.length !== 1
                || event.target?.closest?.('a,button,input,textarea,select,[contenteditable]')) return
            const p = point(touch)
            const width = this.view.clientWidth || innerWidth
            if (p.x <= 24 || p.x >= width - 24) return
            start = { ...p, id: touch.identifier, at: performance.now() }
            this.scrollGesture('start')
        }, options)
        doc.addEventListener('touchcancel', () => { start = null; this.scrollStart = null }, options)
        doc.addEventListener('touchend', event => {
            const from = start
            start = null
            const t = from && Array.from(event.changedTouches).find(touch => touch.identifier === from.id)
            if (!t || blocked() || event.touches.length || performance.now() - from.at > 800) {
                this.scrollStart = null
                return
            }
            const at = point(t)
            const dy = at.y - from.y
            if (Math.abs(dy) >= 36 && Math.abs(dy) > Math.abs(at.x - from.x) * 1.35) {
                this.scrollGesture(dy < 0 ? 'next' : 'previous')
            } else this.scrollStart = null
        }, options)
    }
    bindDocument(doc) {
        this.paintPaper(doc)
        this.scrollStart = null
        const signal = this.controller.signal
        if (!this.view.isFixedLayout) {
            // Even a publisher's inline !important shorthand must follow reader preferences.
            for (const el of doc.querySelectorAll('body,p,li,blockquote,div,span,font,section,article')) {
                if (!bridge.native && !el.hasAttribute('style')) continue
                if (el.closest('svg,math,pre,code,h1,h2,h3,h4,h5,h6')) continue
                // Preserve inline weights (including font shorthands) when bold is switched off.
                const weight = el.style.fontWeight
                if (weight && el.style.getPropertyPriority('font-weight') === 'important') {
                    el.style.setProperty('font-weight', `var(--pr-bold, ${weight})`, 'important')
                }
                el.style.setProperty('font-family', 'var(--pr-face)', 'important')
                el.style.setProperty('font-size', 'var(--pr-size)', 'important')
                el.style.setProperty('line-height', 'var(--pr-leading)', 'important')
            }
        }
        doc.addEventListener('wheel', this.wheel, { passive: false, capture: true, signal })
        this.selection = false
        send('selection', { active: false })
        let down = null
        doc.addEventListener('selectionchange', () => {
            this.selection = !!doc.getSelection()?.toString()
            send('selection', { active: this.selection })
        }, { signal })
        doc.addEventListener('pointerdown', event => {
            down = { x: event.screenX, y: event.screenY }
        }, { signal })
        doc.addEventListener('click', event => {
            if (bridge.native || this.blocked || doc.getSelection()?.toString() || !down
                || Math.hypot(event.screenX - down.x, event.screenY - down.y) > 6
                || event.target.closest?.('a,button,input,textarea,select,[contenteditable]')) return
            const at = this.fractionAt(doc, event.clientX)
            send('gesture', { zone: at < .3 ? 'previous' : at > .7 ? 'next' : 'center' })
        }, { signal })
        doc.addEventListener('mousemove', event => {
            const { y } = this.viewportPoint(event, doc)
            if (!bridge.native && (y < 40 || innerHeight - y < 40)) send('edge')
        }, { signal, passive: true })
        doc.addEventListener('keydown', event => this.handleKey(event), { signal })
        doc.addEventListener('contextmenu', event => this.contextMenu(event, doc), { signal })
        this.bindAndroidTouch(doc)
    }
    viewportPoint(event, doc) {
        const win = doc.defaultView
        const frame = win.frameElement
        const rect = frame?.ownerDocument === document ? frame.getBoundingClientRect() : null
        return {
            x: rect ? rect.left + event.clientX * rect.width / Math.max(1, win.innerWidth) : event.clientX,
            y: rect ? rect.top + event.clientY * rect.height / Math.max(1, win.innerHeight) : event.clientY,
        }
    }
    contextMenu(event, doc) {
        if (event.target.closest?.('input,textarea,select,[contenteditable]')) return
        event.preventDefault()
        if (!this.ready || this.blocked) return
        send('context-menu', {
            ...this.viewportPoint(event, doc),
            selection: doc.getSelection()?.toString() ?? '',
        })
    }
    fractionAt(doc, x) {
        // Coordinates must use the whole content viewport, not the individual page iframe.
        const frame = doc.defaultView.frameElement
        const rect = frame?.getBoundingClientRect()
        const scale = rect ? rect.width / Math.max(1, doc.defaultView.innerWidth) : 1
        return ((rect?.left ?? 0) + x * scale) / Math.max(1, this.view.clientWidth)
    }
    handleKey(event) {
        if (!bridge.native && (event.key === 'F3' || event.ctrlKey && event.key.toLowerCase() === 'f')) {
            event.preventDefault(); send('find-key', { key:event.key, shiftKey:event.shiftKey }); return
        }
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
        if (event.target.closest?.('input,textarea,select,[contenteditable]')) return
        if (!['ArrowLeft', 'ArrowRight', 'a', 'A', 'd', 'D', ' ', 't', 'T', 'b', 'B', 'Escape', 'F11'].includes(event.key)) return
        if (!['Escape', 'F11'].includes(event.key) && (this.blocked || this.selection)) return
        event.preventDefault()
        send('key', { key: event.key, shiftKey: event.shiftKey })
    }
    close() {
        if (this.disposed) return
        this.disposed = true
        this.ready = false
        clearTimeout(this.reflowTimer)
        this.controller.abort()
        for (const url of this.fontUrls.values()) URL.revokeObjectURL(url)
        this.fontUrls.clear()
        window.removeEventListener('resize', this.resize)
        try { this.view.close() } catch { /* open may still be waiting for its first document */ }
        this.book?.destroy?.()
        this.view.remove()
    }
}

function dispatch(message) {
    if (message.type === 'ping') { send('boot'); return }
    if (message.type === 'open') {
        active?.close()
        if (message.manifest?.book?.id !== bookId) return
        const session = new ReadingSession(message.manifest, message.settings)
        active = session
        session.run(() => session.open(message.locator))
        return
    }
    const session = active
    if (!session) return
    if (message.type === 'close') { session.close(); active = null; return }
    if (message.type === 'interaction') { session.blocked = !!message.blocked; return }
    if (!session.ready) return
    switch (message.type) {
        case 'find-scan':
            session.findRequest = message
            void import('./fulltext.mjs').then(m => m.scanBook(session, message, send))
            break
        case 'find-clear':
            session.findRequest = null
            session.hit = null
            for (const {doc} of session.view.renderer.getContents()) doc.defaultView.CSS.highlights?.delete('pr-find')
            break
        case 'find-hit': {
            const hit = session.hit = message.hit
            session.run(async () => {
                try {
                    const { showText } = await import('./fulltext.mjs')
                    if (session.hit === hit) {
                        await showText(session, hit)
                        if (session.reflowTarget) session.reflowTarget = session.locator
                    }
                } catch (e) { send('find-error', {message:e.message}) }
            }); break
        }
        case 'chapter': session.run(() => session.moveChapter(message)); break
        case 'scroll-gesture': session.scrollGesture(message.phase); break
        case 'capture-scroll': session.run(() => {
            session.view.renderer.stopContinuousScroll?.()
            send('scroll-captured', { id: message.id })
        }); break
        case 'appearance': {
            // Palette changes must not stop momentum, reflow or restore a stale locator.
            if (bridge.native && !session.suppressed &&
                ['fontFamily','fontSize','fontBold','lineHeight','turnMode','layout'].every(key =>
                    session.settings[key] === message.settings[key])) {
                session.settings = message.settings
                document.body.style.background = (themes[message.settings.theme] ?? themes.paper)[0]
                if (!session.view.isFixedLayout)
                    for (const { doc } of session.view.renderer.getContents()) session.paintPaper(doc)
                break
            }
            // Suppress before queued layout mutations, retain the pre-reflow anchor.
            session.view.renderer.stopContinuousScroll?.()
            const target = session.reflowTarget ?? session.locator
            session.suppressed = true
            session.run(() => {
                session.settings = message.settings
                return session.reflow(target)
            })
            break
        }
        case 'navigate':
            if (!session.blocked && !session.selection)
                session.run(() => message.spatial
                    ? message.direction === 'previous' ? session.view.goLeft() : session.view.goRight()
                    : message.direction === 'previous' ? session.view.prev() : session.view.next())
            break
        case 'goTo': session.run(async () => {
            session.suppressed = true
            try {
                await session.restore(message.locator)
                if (session.reflowTarget) session.reflowTarget = session.locator
            }
            finally { session.suppressed = false }
            session.publish()
        }); break
        case 'toc': session.run(async () => {
            const target = session.book.resolveHref(message.href)
            if (!target || target.index < 0) throw new Error('目录定位不可用')
            await session.view.renderer.goTo(target)
        }); break
        case 'seek': session.run(async () => {
            const fraction = clamp(message.percentage, 0, 1)
            if (session.manifest.book.format === 'txt') {
                const index = session.manifest.textIndex
                session.suppressed = true
                try {
                    await session.restore({ kind: 'txt', encoding: index.encoding, textVersion: 1,
                        utf16Offset: Math.round(index.totalUtf16Units * fraction) })
                } finally { session.suppressed = false }
                session.publish()
            } else await session.view.goToFraction(fraction)
        }); break
    }
}

window.addEventListener('keydown', event => active?.handleKey(event))
window.addEventListener('pagehide', () => { active?.close(); bridge.dispose() }, { once: true })
send('boot')
