/** Horizontal single-finger paging only. Selection, pinches, vertical scroll and system-edge gestures keep ownership. */
export function bindTouchPager(target, { blocked, turn, tap, scrolling = () => false, reserveRightEdge = false, width, point = touch => ({ x: touch.clientX, y: touch.clientY }), signal, now = () => performance.now() }) {
    let start = null
    let cancelClick = false
    const options = { passive: true, signal, capture: true }
    const onStart = event => {
        cancelClick = false
        if (blocked() || event.touches?.length !== 1
            || event.target?.closest?.('a,button,input,textarea,select,[contenteditable]')) { start = null; return }
        const touch = event.touches[0]
        const at = point(touch)
        if (at.x < 24 || at.x > width() - (tap && !reserveRightEdge ? 0 : 24)) { start = null; return }
        start = { id: touch.identifier, x: at.x, y: at.y, time: now() }
    }
    const onCancel = () => { start = null }
    const onMove = event => {
        if (!start) return
        if (blocked() || event.touches.length !== 1) { onCancel(); return }
        const at = point(event.touches[0])
        const dx = Math.abs(at.x - start.x), dy = Math.abs(at.y - start.y)
        if (Math.max(dx, dy) > 9) start.moved = true
        if (dy > 12 && dy > dx) { onCancel(); return }
        if (!scrolling() && dx > 9 && dx > dy * 1.25 && event.cancelable) event.preventDefault()
    }
    const onEnd = event => {
        const from = start
        start = null
        if (!from || blocked() || event.touches.length || now() - from.time > 650) return
        const touch = Array.from(event.changedTouches).find(touch => touch.identifier === from.id)
        if (!touch) return
        const at = point(touch)
        const dx = at.x - from.x, dy = at.y - from.y
        const elapsed = now() - from.time
        if (tap && !from.moved && elapsed < 350 && Math.hypot(dx, dy) <= 9) {
            cancelClick = true
            const x = from.x / Math.max(1, width())
            tap(scrolling() ? 'center' : x < .3 ? 'previous' : x > .7 ? 'next' : 'center')
            return
        }
        if (scrolling() || Math.abs(dx) < (elapsed < 240 ? 24 : 42) || Math.abs(dx) <= Math.abs(dy) * 1.25) return
        cancelClick = true
        turn(dx < 0 ? 1 : -1)
    }
    const onClick = event => {
        if (!cancelClick) return
        cancelClick = false
        event.preventDefault()
        event.stopImmediatePropagation()
    }
    target.addEventListener('touchstart', onStart, options)
    target.addEventListener('touchmove', onMove, { ...options, passive: false })
    target.addEventListener('touchend', onEnd, options)
    target.addEventListener('touchcancel', onCancel, options)
    target.addEventListener('click', onClick, { capture: true, signal })
    return () => {
        onCancel()
        target.removeEventListener('touchstart', onStart, options)
        target.removeEventListener('touchmove', onMove, options)
        target.removeEventListener('touchend', onEnd, options)
        target.removeEventListener('touchcancel', onCancel, options)
        target.removeEventListener('click', onClick, options)
    }
}
