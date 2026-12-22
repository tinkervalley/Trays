const $=q=>document.querySelector(q),root=$('#app'),dialog=$('dialog')
const pages={dashboard:['Dashboard','layout-dashboard'],printers:['Printers','printer'],computers:['Computers','monitor'],extras:['Extra printers','layers'],whitelist:['Whitelist','shield-check'],deployment:['Deployment','rocket'],activity:['Activity','history'],settings:['Settings','settings']}
const e=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icon=x=>'<i data-lucide="'+x+'"></i>',icons=()=>lucide.createIcons()
const pill=(text,type='')=>'<span class="pill '+type+'">'+e(text)+'</span>'
const btn=(id,text,cls='',symbol='')=>'<button type="button" class="'+cls+'" data-do="'+id+'">'+(symbol?icon(symbol):'')+e(text)+'</button>'
const link=(page,text)=>'<a href="#'+page+'">'+text+' →</a>'
const input=(name,label,value='',type='text',extra='')=>'<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+e(value)+'" '+extra+'></label>'
const form=(id,html,action='Save changes')=>'<form id="'+id+'">'+html+'<button class="primary">'+e(action)+'</button></form>'
const card=(title,body)=>'<section class="panel pad"><h2>'+title+'</h2>'+body+'</section>'
const empty=(text,symbol='inbox')=>'<div class="empty">'+icon(symbol)+text+'</div>'
const time=x=>x?new Date(x).toLocaleString():'Never'
const notice=(text,bad=false)=>'<div class="notice '+(bad?'bad':'')+'">'+e(text)+'</div>'
const table=(heads,rows,msg)=>rows.length?'<div class="scroll"><table><thead><tr>'+heads.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':empty(msg)
const listing=(title,...args)=>'<section class="panel"><div class="heading spread"><h2>'+title+'</h2><input type="search" placeholder="Filter rows…" aria-label="Filter rows"></div>'+table(...args)+'</section>'
let s,page,tab='GPO',hosts,extras,queues,current,timer
async function api(path,data){
 let r=await fetch('/'+path,data?{method:'POST',headers:{'Content-Type':'application/json','X-Trays':'1'},body:JSON.stringify(data)}:{})
 if(r.status===401&&path!=='login'){login();throw Error('Sign in to continue.')}
 if(!r.ok)throw Error(await r.text())
 return r.json()
}
function toast(t){
 const o=$('output');o.textContent=t;o.hidden=false;clearTimeout(timer);timer=setTimeout(()=>o.hidden=true,5000)
}
function error(err){
 if(dialog.open){dialog.querySelector('.bad')?.remove();dialog.insertAdjacentHTML('afterbegin',notice(err.message,true));dialog.scrollTop=0}else toast(err.message)
}
function login(){
 dialog.close();s=null
 root.innerHTML='<div class="login">'+brand+card('Administrator sign in','<p>Use your local Trays account.</p>'+form('login',input('username','Username','admin')+input('password','Password','','password','required'),'Sign in'))+'</div>';icons()
}
const brand='<div class="brand">'+icon('layers')+' Trays</div>'
async function load(){
 s=await api('state')
 hosts=[...new Set(s.reports.map(c=>c.host))]
 queues=s.queues.filter(q=>q.target.length)
 extras=s.reports.flatMap(c=>c.extras.map(p=>({c,p,key:JSON.stringify([p.name,p.driver,p.port].map(v=>v.toLowerCase()))})))
 render()
}
async function change(action,data={}){
 const r=await api('change',{action,...data})
 if(r.url){location.assign(r.url);return}
 dialog.close();await load()
 toast(action==='sync'?(s.cupsError||s.graphError||'Sync completed'):'Changes saved')
}
function show(title,body){
 dialog.innerHTML='<div class="spread"><h2>'+e(title)+'</h2>'+btn('close','Close','','x')+'</div>'+body
 if(!dialog.open)dialog.showModal();icons()
}
const scope=c=>c.scope==='Computer'?'Computer':c.user
const status=c=>c.errors.length?pill('Needs attention','bad'):Date.now()-c.at>s.interval*120000?pill('Overdue','warn'):c.remove.length?pill('Cleanup pending','warn'):s.mode==='Inventory'?pill('Inventory only'):c.scope==='Computer'&&c.assigned.some(q=>!c.verified.includes(q.url))?pill('Verification pending','warn'):pill('Reported','good')
function computers(limit){
 return table(['Computer','Scope','Verified','Extras','Last report','Status'],s.reports.slice(0,limit).map((c,i)=>[btn('host:'+i,c.host),e(scope(c)),c.scope==='Computer'?c.assigned.filter(q=>c.verified.includes(q.url)).length+' / '+c.assigned.length:'—',c.extras.length,time(c.at),status(c)]),'No client reports yet. '+link('deployment','Set up Windows clients'))
}
function activity(n){return s.events.slice(0,n).map(x=>'<div class="line">'+e(x.message)+'<small>'+time(x.at)+'</small></div>').join('')||empty('Deployment changes and client reports will appear here.','history')}
function dashboard(){
 const counts=[hosts.length,queues.length,extras.length,s.rules.length]
 const steps=[['settings','Connect to CUPS',s.cupsOK],['printers','Choose shared print queues',queues.length],['deployment','Install the Windows client',hosts.length],['settings','Switch from inventory to deployment',s.mode!=='Inventory']]
 const computersOnly=s.reports.filter(c=>c.scope==='Computer'),ok=computersOnly.filter(c=>!c.errors.length&&Date.now()-c.at<s.interval*120000)
 return '<div class="metrics">'+['computers','printers','extras','whitelist'].map((k,i)=>'<a href="#'+k+'"><span class="metric">'+icon(pages[k][1])+['Computers','Assigned queues','Extra printers','Whitelist rules'][i]+'</span><strong>'+counts[i]+'</strong></a>').join('')+'</div><div class="grid">'+
 card(hosts.length?'Computer check-ins':'Set up Trays',hosts.length?'<p>Recent reports without errors</p><h1>'+ok.length+' / '+computersOnly.length+'</h1><div class="progress">'+computersOnly.map(c=>'<i class="'+(ok.includes(c)?'':'issue')+'"></i>').join('')+'</div>'+link('computers','Review computers'):steps.map(([k,t,done])=>'<div class="line spread"><span class="row">'+icon(done?'circle-check':'circle')+t+'</span>'+link(k,done?'Review':'Open')+'</div>').join(''))+
 card('Recent activity',activity(3)+link('activity','View activity'))+'</div><section class="panel"><div class="heading spread"><h2>Latest reports</h2>'+link('computers','View all')+'</div>'+computers(6)+'</section>'
}
function printers(){
 return '<p>Shared queues use the CUPS description as their Windows name.</p><a class="button" target="_blank" rel="noopener" href="'+e(s.endpoint.replace(/^ipp/,'http'))+'/admin/">Open CUPS administration ↗</a>'+listing('Print queues',['Printer','State','Assignment',''],s.queues.map((q,i)=>[e(q.name)+'<small>'+e(q.id)+'</small>',pill(q.missing?'Missing':q.shared===false?'Private':q.status||'Unknown',q.missing||!q.shared?'warn':'good'),q.target.map(id=>id==='*'?'Everyone':e(s.groups.find(g=>g.id===id)?.name||'Group unavailable')).join(', ')||'Disabled',btn('queue:'+i,'Assign')]),'No queues discovered. Add a shared printer in CUPS and sync again.')
}
function extraPage(){
 const grouped=[...new Set(extras.map(x=>x.key))]
 return '<p>Review unassigned queues across computers and signed-in users. Exact rules match name, driver and port.</p>'+listing('Unassigned printers',['Printer','Driver','Port','Reports',''],grouped.map(k=>{
 const i=extras.findIndex(x=>x.key===k),{p}=extras[i]
 return [e(p.name),e(p.driver),e(p.port),extras.filter(x=>x.key===k).length,btn('review:'+i,'Review')+' '+btn('allow:'+i,'Whitelist')]
 }),'No extra printers reported.')
}
function whitelist(){
 return btn('rule','New rule','primary','plus')+listing('Preserved printers',['Match','Value','Computer',''],s.rules.map((w,i)=>[e(w.field),e(w.value),e(w.host||'All'),btn('revoke:'+i,'Revoke','danger')]),'No rules yet. Add a rule or whitelist an extra printer.')
}
function deployment(){
 const tabs=['GPO','Windows','macOS']
 const bar='<div class="tabs">'+tabs.map(t=>btn('tab:'+t,t,t===tab?'active':'')).join('')+'</div>'
 if(tab==='GPO')return bar+card('Windows Group Policy','<p>Install the computer and user tasks from one startup script. Each client checks in every '+s.interval+' minutes.</p>'+
 (s.origin.startsWith('https:')?'<a class="button primary" href="/install">'+icon('download')+'Download Install-Trays.ps1</a>':notice('Use an HTTPS public URL to enable the GPO download.',true))+
 '<ol><li>Confirm that clients trust the certificate for <code>'+e(s.origin)+'</code> and can reach <code>'+e(s.endpoint)+'</code>.</li><li>In Group Policy Management, create a GPO named Trays and link it to the pilot computer OU.</li><li>Edit <b>Computer Configuration → Policies → Windows Settings → Scripts → Startup → PowerShell Scripts</b>.</li><li>Choose Show Files, copy Install-Trays.ps1 there and add it with no parameters. Restrict write access to administrators. Sign it if your execution policy requires it.</li><li>Restart a pilot PC and sign in. Check Task Scheduler for Trays - Computer and Trays - User, then check '+link('computers','Reports')+'.</li></ol>'+notice('The script contains a shared reporting token. Limit read access to intended clients. Group assignments install machine-wide.'))
 const mac=tab==='macOS'
 return bar+card('Manual installation on '+tab,'<p>Choose the appropriate queue. Run the command in '+(mac?'Terminal':'an elevated Windows PowerShell window')+'. Manual installations do not send inventory.</p>'+s.queues.filter(q=>!q.missing&&q.shared!==false).map(q=>{
 const url=s.endpoint+'/printers/'+q.id
 const cmd=mac?'sudo lpadmin -p '+q.id+' -D \''+q.name.replaceAll("'","'\\''")+"' -E -v '"+url+"' -m everywhere":"Add-Printer -Name '"+q.name.replaceAll("'","''")+"' -IppURL '"+url+"'"
 return '<h3>'+e(q.name)+'</h3><pre>'+e(cmd)+'</pre>'
 }).join('')+(mac?'<p>Alternatively, open System Settings → Printers & Scanners → Add Printer and select the advertised AirPrint queue.</p>':'')+(!s.queues.length?empty('Sync shared queues first.'):''))
}
