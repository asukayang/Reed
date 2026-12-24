// ArkWeb on older HarmonyOS releases predates the Map upsert and typed array codecs.
for (const C of [Map, WeakMap]) {
  if (!C.prototype.getOrInsertComputed) Object.defineProperty(C.prototype,'getOrInsertComputed',{
    configurable:true,writable:true,value(key,create) {
      if (this.has(key)) return this.get(key)
      const value=create(key); this.set(key,value); return value
    }
  })
}
Uint8Array.prototype.toHex ??= function(){ return Array.from(this,b=>b.toString(16).padStart(2,'0')).join('') }
Uint8Array.prototype.toBase64 ??= function(){ let str=''; for(let i=0;i<this.length;i+=8192) str+=String.fromCharCode(...this.subarray(i,i+8192)); return btoa(str) }
Uint8Array.fromBase64 ??= s=>Uint8Array.from(atob(s),ch=>ch.charCodeAt(0))
