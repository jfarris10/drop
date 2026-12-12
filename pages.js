const shell = (
  content,
) => `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Drop</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f6f1;color:#172924;font:16px system-ui}main{max-width:920px;margin:7vh auto;padding:24px}
header,article,form,nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap}header{justify-content:space-between;margin-bottom:64px}
strong{font-size:24px;letter-spacing:-1px}strong:before{content:'↓';display:inline-grid;place-items:center;background:#c3fa83;width:34px;height:34px;border-radius:10px;margin-right:10px}
h1{letter-spacing:-1.4px;font-size:36px;margin-bottom:12px}p,small{color:#536760}small{display:block;margin-top:6px}
button,input{font:inherit;padding:11px 16px;border:1px solid #ccd4cc;background:white;border-radius:10px;color:inherit;max-width:100%}
button{cursor:pointer;font-size:14px;font-weight:550}button:hover{border-color:#172924}form button{background:#172924;color:white}input{width:310px}
article{padding:22px 0;border-top:1px solid #d9ded7}article div{flex:1;min-width:200px;overflow-wrap:anywhere}a{color:inherit;font-weight:600;text-decoration:none}a:hover{text-decoration:underline}
.danger,#error{color:#a53728}[hidden]{display:none}
</style><main><header><strong>Drop</strong><span id=tools></span></header>${content}</main></html>`;
export const unlock = (failed) =>
  shell(`<h1>Private artifact</h1><p>${failed ? "Incorrect password. Try again." : "Enter the password to view this drop."}</p>
<form method=post action="/__unlock"><input type=password name=password required placeholder=Password aria-label=Password autofocus><button>Open drop</button></form>`);
export const dashboard = (hexToken = false) =>
  shell(`<h1>Your drops</h1><p id=summary>Sign in with your admin token to manage published artifacts.</p>
<form id=login><input type=password required aria-label="Admin token" placeholder="Admin token" autocomplete=off autocapitalize=none spellcheck=false><button>Sign in</button></form>
<small id=check aria-live=polite></small>
<p id=error role=alert></p><section></section>
<script>
const get=s=>document.querySelector(s), form=get('form'), list=get('section')
let token=''
async function api(path='',method='GET',body){
 const r=await fetch('/api/sites'+path,{method,body,headers:{Authorization:'Bearer '+token}})
 if(r.status===401)throw Error('Invalid admin token. Use the Drop admin token from ~/.config/drop/admin-token on the Mac that set up Drop. The upload and Cloudflare tokens cannot sign in.')
 if(!r.ok)throw Error('Request failed ('+r.status+'). '+(await r.text()).slice(0,160))
 if(method==='GET')return r.json()
}
function button(parent,label,fn){
 const b=document.createElement('button')
 b.textContent=label
 b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){get('#error').textContent=e.message}finally{b.disabled=false}}
 parent.append(b)
 return b
}
async function refresh(){
 const sites=await api()
 get('#error').textContent=''
 get('#check').textContent=''
 form.hidden=true
 form.reset()
 get('#tools').replaceChildren()
 button(get('#tools'),'Sign out',()=>location.reload())
 get('#summary').textContent=sites.length?sites.filter(s=>s.enabled).length+' live · '+sites.length+' total':'No drops yet. Publish your first artifact with the drop command.'
 list.replaceChildren()
 for(const s of sites){
  const row=document.createElement('article')
  const url=location.protocol+'//'+s.name+'.'+location.host+'/'
  row.innerHTML='<div><a target=_blank rel=noopener></a><small></small></div><nav></nav>'
  const a=row.querySelector('a'), nav=row.querySelector('nav')
  a.href=url;a.textContent=s.name
  row.querySelector('small').textContent=[s.enabled?'Live':'Disabled',s.locked?'Password':'Public',Math.ceil(s.bytes/1024)+' KB',new Date(s.created).toLocaleDateString()].join(' · ')
  button(nav,'Copy link',async()=>{await navigator.clipboard.writeText(url);nav.firstChild.textContent='Copied'})
  button(nav,s.enabled?'Disable':'Enable',async()=>{await api('/'+s.name,'PATCH',s.enabled?'off':'on');await refresh()})
  button(nav,'Delete',async()=>{if(confirm('Permanently delete '+s.name+' and all its files?')){await api('/'+s.name,'DELETE');await refresh()}}).className='danger'
  list.append(row)
 }
}
const field=form.querySelector('input'), check=get('#check')
const cleaned=()=>field.value.trim().replace(/^Bearer +/i,'').trim()
field.oninput=async()=>{
 const value=cleaned()
 get('#error').textContent=''
 check.textContent=value?value.length+' characters':''
 if(!/^[a-f0-9]{64}$/i.test(value)||!crypto.subtle)return
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
 const id=Array.from(new Uint8Array(digest,0,5),b=>b.toString(16).padStart(2,'0')).join('')
 if(cleaned()===value)check.textContent='64 characters · Token fingerprint '+id
}
form.onsubmit=async e=>{
 e.preventDefault()
 token=cleaned()
 if(${hexToken} && !/^[a-f0-9]{64}$/.test(token)){
   get('#error').textContent='Expected 64 lowercase hexadecimal characters. Copy the Drop admin token on the same device as this browser.'
   return
 }
 const submit=form.querySelector('button')
 submit.disabled=field.disabled=true
 try{await refresh()}catch(error){token='';get('#error').textContent=error.message}
 finally{submit.disabled=field.disabled=false}
}
</script>`);
