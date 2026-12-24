// Only outbound reader notifications. No filesystem or core invocation is exposed to Web.
(() => {
  const params=new URLSearchParams(location.search)
  const bookId=params.get('bookId'), channel=params.get('channel')
  window.ReactNativeWebView={postMessage(raw){
    const msg=JSON.parse(raw)
    if(channel && (msg.channel!==channel || msg.bookId!==bookId)) return
    window.ReedEvents.post(raw)
  }}
  window.reedCommand = msg => window.__PURE_READER_RECEIVE__?.({...msg,channel,bookId})
})()
