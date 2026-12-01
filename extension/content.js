/* ChatGPT-only capture. No paid API and no extension credential storage. */
(() => {
  'use strict'
  if (globalThis.__CHATGUARD_RUNNING) return
  globalThis.__CHATGUARD_RUNNING = true
  const lib=globalThis.ChatGuardLocal
  let capturing=false
  let lastHint=0
  let debounceTimer
  let lastChat=null
  let tokenPromise
  function chatId() {return lib.conversationIdFromUrl(location.href)}
  function friendlyError(error) {
    const msg=String(error?.message||error||'')
    if (/Could not establish connection|Receiving end does not exist/.test(msg)) return 'La scheda non risponde. Ricarica ChatGPT e riprova.'
    return msg
  }
  function parseDOM() {
    const raw=Array.from(document.querySelectorAll('[data-message-author-role]'))
    const nodes=raw.length ? raw : Array.from(document.querySelectorAll('[data-testid^="conversation-turn-"]'))
    const messages=[]
    for (let i=0;i<nodes.length;i++) {
      const node=nodes[i]
      const role=node.getAttribute('data-message-author-role')||node.querySelector('[data-message-author-role]')?.getAttribute('data-message-author-role')||'assistant'
      let text=Array.from(node.querySelectorAll('.markdown,[data-message-content]'))
        .filter(el=>!el.parentElement?.closest('.markdown,[data-message-content]'))
        .map(el=>el.innerText||el.textContent||'').join('\n\n').trim()
      if(!text) text=(node.innerText||node.textContent||'').trim()
      if(!text) continue
      const id=node.getAttribute('data-message-id')||node.getAttribute('data-testid')||`dom-${i}`
      messages.push({id,role,timestamp:'',model:'',text,contentType:'dom'})
    }
    if(!messages.length) throw new Error('Nessun messaggio leggibile nella scheda. Apri una chat e attendi che sia caricata.')
    return {id:chatId(), title:document.title.replace(/\s*[-–|]\s*ChatGPT\s*$/i,'').trim()||'Conversazione ChatGPT',
      source:'dom', messages, raw:null,
      warning:'Backup PARZIALE: la pagina potrebbe mostrare solo una parte dei messaggi e non consente di recuperare tutti gli allegati.'}
  }
  async function authHeaders() {
    if (!tokenPromise) tokenPromise=fetch('/api/auth/session',{credentials:'same-origin',cache:'no-store'})
      .then(async response=>response.ok ? (await response.json())?.accessToken : null).catch(()=>null)
    const token=await tokenPromise
    return token ? {'Accept':'application/json','Authorization':`Bearer ${token}`} : {'Accept':'application/json'}
  }
  async function readAPI(id) {
    const headers=await authHeaders()
    const response=await fetch(`/backend-api/conversation/${encodeURIComponent(id)}`,{headers,credentials:'same-origin',cache:'no-store'})
    if (!response.ok) throw new Error(`ChatGPT non ha fornito la cronologia completa (HTTP ${response.status}).`)
    return lib.parseApiConversation(await response.json(),id)
  }
  async function capture(reason) {
    const id=chatId()
    if(!id) return {ok:false,error:'Apri una conversazione ChatGPT (indirizzo /c/...) prima di salvare.'}
    if(capturing) return {ok:false,error:'Il salvataggio è già in corso in questa scheda.'}
    capturing=true
    try {
      let snapshot, apiError=''
      try { snapshot=await readAPI(id) } catch(err) { apiError=friendlyError(err) }
      if (!snapshot) { snapshot=parseDOM(); snapshot.warning+=` Motivo: ${apiError}` }
      snapshot.url=location.href
      snapshot.captureTime=new Date().toISOString()
      snapshot.reason=reason
      return await chrome.runtime.sendMessage({type:'SAVE_SNAPSHOT',snapshot})
    } catch(err) {return {ok:false,error:friendlyError(err)}}
    finally { capturing=false }
  }
  function safeAssetUrl(url) {
    if(typeof url!=='string'||!url.trim()||!/^https:\/\/|^\/(?!\/)/i.test(url))return null
    try {const u=new URL(url,location.origin);return u.protocol==='https:' &&
      (['chatgpt.com','chat.openai.com'].includes(u.hostname)||u.hostname.endsWith('.oaiusercontent.com')) ? u.href:null }
    catch(_){return null}
  }
  async function resolveOne(asset,conv) {
    const {id,kind,sandboxPath,messageId,messageIds=[]}=asset
    const routes=[]
    if(kind==='sandbox'){
      if(!messageId||!sandboxPath?.startsWith('/mnt/data/'))return {id,error:'Riferimento sandbox incompleto'}
      const q=new URLSearchParams({message_id:messageId,sandbox_path:sandboxPath,download_intent:'true'})
      routes.push(`/backend-api/conversation/${encodeURIComponent(conv)}/interpreter/download?${q}`)
    }else{
      const path=encodeURIComponent(id)
      for(const messageId of messageIds.slice(0,5)){
        const q=new URLSearchParams({conversation_id:conv,message_id:messageId,inline:'false'})
        routes.push(`/backend-api/files/download/${path}?${q}`)
      }
      routes.push(`/backend-api/files/download/${path}?conversation_id=${encodeURIComponent(conv)}&inline=false`, `/backend-api/conversation/${encodeURIComponent(conv)}/attachment/${path}/download`, `/backend-api/files/${path}/download`)
      const offset=String(asset.name||'').indexOf('/mnt/data/')
      if(offset>=0){
        const sandboxPath=asset.name.slice(offset)
        if(!sandboxPath.slice('/mnt/data/'.length).split('/').some(p=>!p||p==='.'||p==='..'||/[\x00-\x1f\\]/.test(p))){
          for(const messageId of messageIds.slice(0,5)){
            const q=new URLSearchParams({message_id:messageId,sandbox_path:sandboxPath,download_intent:'true'})
            routes.push(`/backend-api/conversation/${encodeURIComponent(conv)}/interpreter/download?${q}`)
          }
        }
      }
    }
    const errors=[]
    const headers=await authHeaders()
    for (const route of routes) {
      try {
        // Other endpoints may redirect directly to a signed file URL.
        const response=await fetch(route,{credentials:'same-origin',headers,cache:'no-store',redirect:'follow',signal:AbortSignal.timeout(20000)})
        if (!response.ok) {errors.push(`HTTP ${response.status} (${route.includes('/interpreter/download')?'sandbox':'file ID'})`);continue}
        if(response.url&&!safeAssetUrl(response.url)){errors.push('Destinazione non autorizzata');continue}
        const type=response.headers.get('content-type')||''
        const limit=4*1024*1024
        const direct=async blob=>{
          if(blob.size>limit)throw new Error('Risposta diretta oltre 4 MB')
          const bytes=new Uint8Array(await blob.arrayBuffer())
          let binary=''
          for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
          return {id,data:btoa(binary),mime:type||asset.mime||''}
        }
        const expectedJSON=/\.json$/i.test(asset.name||'')||/^application\/json/i.test(asset.mime||'')
        const expectedHTML=/\.html?$/i.test(asset.name||'')||/^text\/html/i.test(asset.mime||'')
        const redirected=safeAssetUrl(response.url)
        if(redirected&&response.redirected&&(!/text\/html/i.test(type)||expectedHTML)&&
          (!/application\/json/i.test(type)||expectedJSON))return {id,url:redirected}
        if(Number(response.headers.get('content-length')||0)>limit){errors.push('Risposta diretta oltre 4 MB');continue}
        if(/json/i.test(type)){
          const blob=await response.blob()
          if(blob.size>limit){errors.push('Risposta JSON oltre 4 MB');continue}
          let data
          try{data=JSON.parse(await blob.text())}catch(_){errors.push('Risposta JSON non valida');continue}
          const url=safeAssetUrl(data?.download_url||data?.file_url||(!expectedJSON?data?.url:null))
          const error=data?.status==='error'||Boolean(data?.error_code||data?.error_type)
          if(url&&!error)return {id,url,name:data.file_name||data.filename||asset.name||'',mime:data.mime_type||asset.mime||''}
          if(expectedJSON&&!error&&!data?.download_url&&!data?.file_url)return direct(blob)
          errors.push(data?.error_code||data?.error_type||'Risposta senza indirizzo di download')
        }else{
          if(/text\/html/i.test(type)&&!expectedHTML){errors.push('Ricevuta pagina HTML inattesa');continue}
          return direct(await response.blob())
        }
      } catch(e) {errors.push(friendlyError(e))}
    }
    return {id,url:null,error:errors.join(', ')||'File non accessibile'}
  }
  async function resolveAssets(assets,conversationId) {
    const out=[]
    // Prioritize generated files (they may expire) and the most recent messages.
    const ordered=[...assets].reverse().sort((a,b)=>Number(b.kind==='sandbox')-Number(a.kind==='sandbox'))
    let directBytes=0
    for(const asset of ordered){
      if(chatId()!==conversationId){out.push({id:asset.id,error:'Conversazione cambiata durante il backup'});continue}
      const item=await resolveOne(asset,conversationId)
      if(item.data){
        directBytes+=item.data.length
        if(directBytes>16*1024*1024){out.push({id:asset.id,error:'Limite trasferimento diretto raggiunto'});continue}
      }
      out.push(item)
    }
    return out
  }
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{
    if (message?.type==='CAPTURE_CHAT') {
      capture(message.reason||'scheduled').then(respond).catch(e=>respond({ok:false,error:friendlyError(e)}))
      return true
    }
    if (message?.type==='RESOLVE_ASSETS') {
      if (!chatId()||message.conversationId!==chatId()) {respond({ok:false,error:'Conversazione cambiata durante il backup'});return false}
      resolveAssets(message.assets||(message.ids||[]).map(id=>({id})),chatId()).then(assets=>respond({ok:true,assets}))
        .catch(e=>respond({ok:false,error:friendlyError(e)}))
      return true
    }
    return false
  })
  function notifyChange() {
    if(!chatId()||Date.now()-lastHint<30000)return
    lastHint=Date.now()
    chrome.runtime.sendMessage({type:'PAGE_CHANGED'}).catch(()=>{})
  }
  const observer=new MutationObserver(records=>{
    if(!chatId())return
    const relevant=records.some(r=>r.type==='characterData'
      ? !!r.target.parentElement?.closest('[data-message-author-role],[data-testid^="conversation-turn-"]')
      : Array.from(r.addedNodes).some(n=>n.nodeType===1 &&
        (n.matches?.('[data-message-author-role],[data-testid^="conversation-turn-"]')||
         n.querySelector?.('[data-message-author-role],[data-testid^="conversation-turn-"]'))))
    if(!relevant)return
    clearTimeout(debounceTimer)
    debounceTimer=setTimeout(notifyChange,12000)
  })
  observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true})
  setInterval(()=>{
    const id=chatId()
    if(id&&id!==lastChat) {lastChat=id;chrome.runtime.sendMessage({type:'PAGE_READY'}).catch(()=>{})}
    else if(!id) lastChat=null
  },2000)
})()
