// Run from the repository root. Mirror the original URL tree, including PDF workers.
import fs from 'node:fs'
import path from 'node:path'
const out = 'output/harmony-assets'
fs.mkdirSync(out,{recursive:true})
let asm='.section .rodata\n', header='', rows=[]
function embed(name,file) {
  const id = 'reedAsset'+rows.length
  asm+=`.global ${id}\n.hidden ${id}\n${id}:\n.incbin "${file}"\n`
  header+=`extern "C" const char ${id}[];\n`
  rows.push(`{"/${name}", {${id}, ${fs.statSync(file).size}}}`)
}
embed('harmony.js','harmony/host.js')
for(const root of ['reader','pdf']) {
  for(const item of fs.readdirSync('public/'+root,{recursive:true}).sort()) {
    const name = root+'/'+item.replaceAll('\\','/')
    let file = 'public/'+name
    if(!fs.statSync(file).isFile() || /\.test\.|\.md$|\.d\.mts$/.test(name)) continue
    if (name==='reader/engine.js') {
      // ArkWeb may abort response.blob() when the native font exceeds its blob pipe buffer.
      const original=fs.readFileSync(file,'utf8')
      const source=original.replace('const blob = await response.blob()', "const blob = new Blob([await response.arrayBuffer()], {type:response.headers.get('Content-Type') || 'application/octet-stream'})")
      if (source===original) throw new Error('Recheck ArkWeb font loading with the new reader engine')
      file=path.posix.join(out,'reader-engine.js')
      fs.writeFileSync(file,source)
    }
    if (/^pdf\/vendor\/pdf(\.worker)?\.mjs$/.test(name)) {
      const source = fs.readFileSync('harmony/pdf-compat.js','utf8')+'\n;\n'+fs.readFileSync(file,'utf8')
      file=path.posix.join(out,path.basename(name))
      fs.writeFileSync(file,source)
    }
    if(name.endsWith('.html')) {
      const html=fs.readFileSync(file,'utf8').replace('<script type="module"','<script src="../harmony.js"></script><script type="module"')
      file=path.posix.join(out,name.replaceAll('/','-'))
      fs.writeFileSync(file,html)
    }
    embed(name,file)
  }
}
fs.writeFileSync(out+'/assets.S',asm)
fs.writeFileSync(out+'/assets.h',header+'static const std::map<std::string,std::string_view> assets={\n'+rows.join(',\n')+'\n};')
