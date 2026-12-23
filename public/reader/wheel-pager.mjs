// Share one accumulator across all documents of a spread. A trackpad burst must
// not enqueue dozens of asynchronous page turns. Up/down are logical order.
export function createWheelPager({ turn, blocked = () => false, now = () => performance.now() }) {
    let sum = 0, last = -Infinity, turned = -Infinity
    return event => {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || blocked()
            || event.target?.closest?.('input,textarea,select,button,a,[contenteditable],[role="dialog"]')
            || Math.abs(event.deltaX) > Math.abs(event.deltaY) || !event.deltaY) return
        event.preventDefault()
        const time = now()
        if (time - last > 160 || Math.sign(sum) !== Math.sign(event.deltaY)) sum = 0
        last = time
        if (time - turned < 300) { sum = 0; return }
        sum += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1)
        if (Math.abs(sum) < 40) return
        const direction = sum > 0 ? 1 : -1
        sum = 0
        turned = time
        turn(direction)
    }
}
