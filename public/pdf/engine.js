import { TextLayer } from './vendor/pdf.mjs'
import { createWheelPager } from '../reader/wheel-pager.mjs'
import { createHostBridge } from '../reader/host-bridge.mjs'
import { bindTouchPager } from '../reader/touch-pager.mjs'

import { loadPdf } from './index-source.mjs'
const params = new URLSearchParams(location.search)
const channel = params.get('channel'), bookId = params.get('bookId')
const bridge = createHostBridge({ window, parent, origin: location.origin, channel, bookId, receive: dispatch })
const send = (type, payload = {}) => bridge.send(type, payload)
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const viewport = document.querySelector('#viewport')
const surface = document.querySelector('#page')
const canvas = document.querySelector('canvas')
const password = document.querySelector('#password')
const themes = { paper:'#FAF9F6', sepia:'#F4ECD8', sage:'#E6EFE8', dark:'#141416' }

let active = null
if (!bridge.native) window.readerText = async function* () {
    const s = active
    const { extract } = await import('../reader/fulltext.mjs')
    yield* extract({pdf:s.pdf, disposed:()=>s.disposed})
}
class PdfSession {
    disposed = false
    ready = false
    blocked = false
    rendering = false
    pageIndex = 0
    zoom = 1
    queue = Promise.resolve()
    controller = new AbortController()
    constructor(manifest, settings) {
        this.manifest = manifest
        this.appearance(settings)
        if (bridge.native) bindTouchPager(viewport, {
            reserveRightEdge: new URLSearchParams(location.search).get('platform') === 'android',
            blocked: () => !this.ready || this.blocked || this.rendering || this.zoom > 1
                || !!getSelection()?.toString() || !password.hidden,
            width: () => innerWidth,
            turn: direction => this.turn(direction),
            signal: this.controller.signal,
        })
        this.wheel = createWheelPager({
            blocked:() => !this.ready || this.blocked || this.rendering || !!getSelection()?.toString() || !password.hidden,
            turn:direction => this.turn(direction),
        })
        viewport.addEventListener('wheel', event => {
            if (event.ctrlKey && this.ready && !this.blocked && password.hidden) {
                event.preventDefault()
                this.setZoom(this.zoom + (event.deltaY > 0 ? -.1 : .1))
            } else this.wheel(event)
        }, { passive:false, signal:this.controller.signal })
        window.addEventListener('resize', () => {
            clearTimeout(this.resizeTimer)
            this.resizeTimer = setTimeout(() => { if (this.ready) this.run(() => this.render(this.pageIndex, false)) }, 120)
        }, { signal:this.controller.signal })
        let down = null
        viewport.addEventListener('pointerdown', event => {
            if (event.button !== 0) return
            down = { x:event.clientX, y:event.clientY, left:viewport.scrollLeft, top:viewport.scrollTop, moved:false }
            if (this.zoom > 1) { viewport.setPointerCapture(event.pointerId); surface.classList.add('panning') }
        }, { signal:this.controller.signal })
        viewport.addEventListener('pointermove', event => {
            if (!down || !event.buttons || this.zoom <= 1) return
            const dx = event.clientX - down.x, dy = event.clientY - down.y
            if (Math.abs(dx) + Math.abs(dy) > 5) down.moved = true
            viewport.scrollLeft = down.left - dx
            viewport.scrollTop = down.top - dy
        }, { signal:this.controller.signal })
        viewport.addEventListener('pointerup', () => surface.classList.remove('panning'), { signal:this.controller.signal })
        viewport.addEventListener('click', event => {
            if (!this.ready || this.blocked || getSelection()?.toString() || down?.moved) return
            const x = event.clientX / innerWidth
            if (this.zoom === 1 && x < .3) this.turn(-1)
            else if (this.zoom === 1 && x > .7) this.turn(1)
            else send('gesture', { zone:'center' })
        }, { signal:this.controller.signal })
        window.addEventListener('mousemove', event => {
            if (event.clientY < 40 || innerHeight - event.clientY < 40) send('edge')
        }, { signal:this.controller.signal })
        document.addEventListener('selectionchange', () => send('selection', { active:!!getSelection()?.toString() }), { signal:this.controller.signal })
        viewport.addEventListener('contextmenu', event => {
            if (event.target.closest?.('input,textarea,select,[contenteditable]')) return
            event.preventDefault()
            if (!this.ready || this.blocked || !password.hidden) return
            send('context-menu', { x:event.clientX, y:event.clientY, selection:getSelection()?.toString() ?? '' })
        }, { signal:this.controller.signal })
        window.addEventListener('keydown', event => {
            if (!bridge.native && (event.key === 'F3' || event.ctrlKey && event.key.toLowerCase() === 'f')) {
                event.preventDefault(); send('find-key', {key:event.key, shiftKey:event.shiftKey}); return
            }
            if (event.target.closest?.('input,textarea,button,select') || event.ctrlKey || event.altKey || event.metaKey) return
            if (!['ArrowLeft','ArrowRight','a','A','d','D',' ','b','B','t','T','Escape','F11'].includes(event.key)) return
            if ((this.blocked || getSelection()?.toString()) && !['Escape','F11'].includes(event.key)) return
            event.preventDefault()
            send('key', { key:event.key, shiftKey:event.shiftKey })
        }, { signal:this.controller.signal })
    }
    fail(error) { if (!this.disposed && error.name !== 'RenderingCancelledException') send('error', { message:`无法读取 PDF：${error.message ?? error}` }) }
    run(work) {
        this.queue = this.queue.then(async () => { if (!this.disposed) await work() }).catch(error => this.fail(error))
        return this.queue
    }
    appearance(settings) {
        document.body.style.background = themes[settings.theme] ?? themes.paper
        document.body.style.color = settings.theme === 'dark' ? '#E4E2DD' : '#1F1E1C'
    }
    async open(locator) {
        Object.assign(this,loadPdf(this.manifest,error => this.fail(error)))
        this.loading.onPassword = (update, reason) => {
            if (this.disposed) return
            password.hidden = false
            document.querySelector('#password-label').textContent = reason === 2 ? '密码不正确，请重试' : '请输入 PDF 密码'
            const input = password.querySelector('input')
            input.value = ''
            password.onsubmit = event => { event.preventDefault(); const value = input.value; input.value = ''; password.hidden = true; update(value) }
            input.focus()
            send('password')
        }
        this.pdf = await this.loading.promise
        if (this.disposed) return
        this.outline = []
        const visit = (items, depth = 0) => {
            if (depth > 32) return
            for (const item of items ?? []) {
                if (this.outline.length >= 10000) return
                if (item.dest) this.outline.push({ label:item.title, href:String(this.outline.length), depth, dest:item.dest })
                visit(item.items, depth + 1)
            }
        }
        try { visit(await this.pdf.getOutline()) } catch { /* A malformed outline must not prevent page reading. */ }
        await this.render(locator?.kind === 'pdf' ? clamp(locator.pageIndex, 0, this.pdf.numPages - 1) : 0)
        if (this.disposed) return
        this.ready = true
        send('ready', { pages:this.pdf.numPages, toc:this.outline.map(({ label, href, depth }) => ({ label, href, depth })) })
    }
    async render(index, save = true) {
        if (this.disposed) return
        this.rendering = true
        try {
            this.textLayer?.cancel()
            this.previousPage?.cleanup()
            const page = await this.pdf.getPage(index + 1)
            if (this.disposed) return
            this.previousPage = page
            const original = page.getViewport({ scale:1 })
            const scale = Math.min(Math.max(1, viewport.clientWidth - 32) / original.width, Math.max(1, viewport.clientHeight - 16) / original.height) * this.zoom
            const view = page.getViewport({ scale })
            // At most 8 million backing pixels, regardless of zoom or display DPI.
            const pixelRatio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(8_000_000 / (view.width * view.height)))
            canvas.width = Math.max(1, Math.floor(view.width * pixelRatio))
            canvas.height = Math.max(1, Math.floor(view.height * pixelRatio))
            canvas.style.width = surface.style.width = `${view.width}px`
            canvas.style.height = surface.style.height = `${view.height}px`
            surface.style.setProperty('--scale-factor', String(scale))
            surface.style.setProperty('--total-scale-factor', String(scale))
            const container = surface.querySelector('.textLayer')
            container.replaceChildren()
            this.renderTask = page.render({ canvasContext:canvas.getContext('2d'), viewport:view,
                transform:pixelRatio === 1 ? null : [pixelRatio, 0, 0, pixelRatio, 0, 0], background:'#ffffff' })
            await this.renderTask.promise
            if (this.disposed) return
            this.textLayer = new TextLayer({ textContentSource:page.streamTextContent(), container, viewport:view })
            try { await this.textLayer.render() } catch (error) { if (!this.disposed) console.warn('PDF text layer', error) }
            if (this.disposed) return
            this.pageIndex = index
            viewport.scrollTo(0, 0)
            if (this.hit?.section === index) {
                try { (await import('../reader/fulltext.mjs')).showPdf(container,this.hit) }
                catch (e) { send('find-error',{message:e.message}) }
            }
            if (save) send('relocate', { locator:{ kind:'pdf', pageIndex:index }, percentage:this.pdf.numPages <= 1 ? 1 : index / (this.pdf.numPages - 1), chapter:`第 ${index + 1} / ${this.pdf.numPages} 页` })
        } finally { this.rendering = false }
    }
    async outlinePage(item) {
        if (!item) return
        if (item.page != null) return item.page
        let dest = item.dest
        if (typeof dest === 'string') dest = await this.pdf.getDestination(dest)
        if (!Array.isArray(dest) || !dest.length) return
        const page = typeof dest[0] === 'object' ? await this.pdf.getPageIndex(dest[0]) : dest[0]
        if (Number.isInteger(page) && page >= 0 && page < this.pdf.numPages) return item.page = page
    }
    async reportOutlinePosition() {
        // Resolve page destinations only on demand, not while opening a large PDF.
        const pageIndex = this.pageIndex
        let lo = 0, hi = this.outline.length, href
        while (lo < hi && !this.disposed) {
            const mid = Math.floor((lo + hi) / 2)
            let i = mid, page
            while (i < hi && page == null && !this.disposed) {
                page = await this.outlinePage(this.outline[i]).catch(() => undefined)
                if (page == null) i++
            }
            if (page == null || page > pageIndex) hi = mid
            else { href = this.outline[i].href; lo = i + 1 }
        }
        if (!this.disposed && pageIndex === this.pageIndex) send('toc-position', { pageIndex, href })
    }
    turn(direction) {
        if (!this.ready || this.blocked) return
        if (!bridge.native) send('navigation-intent')
        this.run(() => {
            const next = clamp(this.pageIndex + direction, 0, this.pdf.numPages - 1)
            if (next !== this.pageIndex) return this.render(next)
        })
    }
    goTo(index) {
        if (this.ready && Number.isInteger(index) && index >= 0 && index < this.pdf.numPages) this.run(() => this.render(index))
    }
    setZoom(value) {
        if (!this.ready || !Number.isFinite(value)) return
        this.zoom = clamp(value, .5, 4)
        send('zoom', { zoom:this.zoom })
        this.run(() => this.render(this.pageIndex, false))
    }
    close() {
        this.disposed = true
        this.ready = false
        this.controller.abort()
        this.ranges?.abort()
        this.renderTask?.cancel()
        this.textLayer?.cancel()
        clearTimeout(this.resizeTimer)
        password.onsubmit = null
        password.hidden = true
        // Await the render cancellation before releasing the shared canvas.
        return Promise.resolve(this.loading?.destroy()).catch(() => {}).then(() => this.queue).then(() => {
            canvas.width = canvas.height = 0
            surface.querySelector('.textLayer').replaceChildren()
        })
    }
}

let switching = Promise.resolve()
let generation = 0
function dispatch(message) {
    if (message.type === 'ping') { send('boot'); return }
    if (message.type === 'open') {
        if (message.manifest?.book?.id !== bookId || message.manifest.book.format !== 'pdf') return
        const old = active
        const token = ++generation
        active = null
        const closing = old?.close()
        switching = switching.then(async () => {
            await closing
            if (token !== generation) return
            const session = new PdfSession(message.manifest, message.settings)
            active = session
            session.run(() => session.open(message.locator))
        })
        return
    }
    if (message.type === 'close') generation++
    const session = active
    if (!session) return
    switch (message.type) {
        case 'find-scan':
            session.findRequest = message
            void import('../reader/fulltext.mjs').then(m => m.scanBook(session, message, send))
            break
        case 'find-clear': session.findRequest = null; session.hit = null; CSS.highlights?.delete('pr-find'); break
        case 'find-hit': {
            const hit = session.hit = message.hit
            session.run(async () => {
                if (session.hit !== hit) return
                if (session.pageIndex !== hit.section) return session.render(hit.section)
                try { (await import('../reader/fulltext.mjs')).showPdf(surface.querySelector('.textLayer'),hit) }
                catch (e) { send('find-error',{message:e.message}) }
            }); break
        }
        case 'close': active = null; void session.close(); break
        case 'appearance': session.appearance(message.settings); break
        case 'interaction': session.blocked = !!message.blocked; break
        case 'navigate': session.turn(message.direction === 'previous' ? -1 : 1); break
        case 'goTo': if (message.locator?.kind === 'pdf') session.goTo(message.locator.pageIndex); break
        case 'seek': if (session.ready && Number.isFinite(message.percentage)) session.goTo(Math.round(clamp(message.percentage, 0, 1) * (session.pdf.numPages - 1))); break
        case 'zoom': session.setZoom(message.value); break
        case 'toc-position': if (session.ready) void session.reportOutlinePosition(); break
        case 'toc': session.run(async () => {
            const index = await session.outlinePage(session.outline.find(item => item.href === message.href))
            if (index != null) await session.render(index)
        }); break
    }
}
window.addEventListener('pagehide', () => { void active?.close(); bridge.dispose() })
send('boot')
