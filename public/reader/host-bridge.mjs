/** Shared transport for a trusted desktop iframe host and a native RN WebView host. */
export function createHostBridge({ window, parent, origin, channel, bookId, receive }) {
    let disposed = false
    const native = typeof window.ReactNativeWebView?.postMessage === 'function'
    const dispatch = message => {
        if (disposed || !message || typeof message !== 'object'
            || typeof message.type !== 'string' || message.channel !== channel || message.bookId !== bookId) return
        receive(message)
    }
    const onMessage = event => {
        // Book frames cannot emulate host injection in native mode.
        if (native || event.source !== parent || event.origin !== origin) return
        dispatch(event.data)
    }
    window.addEventListener('message', onMessage)
    if (native) window.__PURE_READER_RECEIVE__ = dispatch

    return {
        native,
        send(type, payload = {}) {
            if (disposed) return
            const message = { ...payload, channel, bookId, type }
            if (native) window.ReactNativeWebView.postMessage(JSON.stringify(message))
            else parent.postMessage(message, origin === 'null' ? '*' : origin)
        },
        dispose() {
            if (disposed) return
            disposed = true
            window.removeEventListener('message', onMessage)
            if (native && window.__PURE_READER_RECEIVE__ === dispatch) delete window.__PURE_READER_RECEIVE__
        },
    }
}
