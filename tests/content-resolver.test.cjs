const test=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const lib=require('../extension/lib.js')
const conv='12345678-aaaa-bbbb-cccc-123456789abc'
function runner(responses){
  const calls=[],listeners=[]
  const context={ChatGuardLocal:lib,URL,URLSearchParams,AbortSignal,Uint8Array,Blob,Response,btoa:s=>Buffer.from(s,'binary').toString('base64'),
    location:{href:'https://chatgpt.com/c/'+conv,origin:'https://chatgpt.com'},
    document:{documentElement:{}},MutationObserver:class{observe(){}},setInterval(){},setTimeout,clearTimeout,
    chrome:{runtime:{onMessage:{addListener(fn){listeners.push(fn)}}}},
    fetch:async(path,opts)=>{
      if(path==='/api/auth/session')return new Response('{"accessToken":"mock-token"}')
      calls.push(path)
      return responses(path,opts)
    }}
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/content.js'),'utf8'),context)
  return {calls,send:assets=>new Promise(resolve=>listeners[0]({type:'RESOLVE_ASSETS',conversationId:conv,assets},{},resolve))}
}
test('interpreter route uses exact message and percent-encoded path; JSON envelope resolves signed URL',async()=>{
  const r=runner(()=>new Response('{"download_url":"https://files.oaiusercontent.com/example"}',{headers:{'content-type':'application/json'}}))
  const result=await r.send([{id:'sandbox:m:/mnt/data/demo file.html',kind:'sandbox',messageId:'m',sandboxPath:'/mnt/data/demo file.html',name:'demo file.html'}])
  assert.equal(result.ok,true)
  const u=new URL(r.calls[0],'https://chatgpt.com')
  assert.equal(u.pathname,'/backend-api/conversation/'+conv+'/interpreter/download')
  assert.equal(u.searchParams.get('message_id'),'m')
  assert.equal(u.searchParams.get('sandbox_path'),'/mnt/data/demo file.html')
  assert.equal(result.assets[0].url,'https://files.oaiusercontent.com/example')
})
test('direct JSON is preserved; missing URLs do not resolve to /undefined',async()=>{
  const r=runner(()=>new Response('{"answer":42}',{headers:{'content-type':'application/json'}}))
  const result=await r.send([{id:'s',kind:'sandbox',messageId:'m',sandboxPath:'/mnt/data/demo.json',name:'demo.json'}])
  assert.equal(Buffer.from(result.assets[0].data,'base64').toString(),'{"answer":42}')
  const failed=await r.send([{id:'s',kind:'sandbox',messageId:'m',sandboxPath:'/mnt/data/demo.zip',name:'demo.zip'}])
  assert.equal(failed.assets[0].url,null)
})
test('tool preview attachment retries the explicit interpreter path after file ID 404s',async()=>{
  const r=runner(path=>path.includes('/interpreter/download')?
    new Response('{"download_url":"https://files.oaiusercontent.com/preview"}',{headers:{'content-type':'application/json'}}):
    new Response('',{status:404}))
  const result=await r.send([{id:'file_example123',name:'user-example/session/mnt/data/preview.jpg',messageIds:['tool-msg']}])
  assert.equal(result.assets[0].url,'https://files.oaiusercontent.com/preview')
  const u=new URL(r.calls.at(-1),'https://chatgpt.com')
  assert.equal(u.searchParams.get('sandbox_path'),'/mnt/data/preview.jpg')
  assert.equal(u.searchParams.get('message_id'),'tool-msg')
})
