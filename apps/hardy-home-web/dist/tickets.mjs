import {openStorage,storedIdentity} from '/home/api.mjs';
import {createDeviceSigner} from '/home/signing.mjs';

const endpoint='/v1/ticket-review';
const sign=createDeviceSigner(path=>path===endpoint);
const $=id=>document.getElementById(id);
let model,identity,dragged,active;
function element(tag,text){const el=document.createElement(tag);el.textContent=text;return el;}
async function api(data){
  const body=JSON.stringify(data);
  const headers=identity?await sign(identity,'POST',endpoint,body):{};
  const r=await fetch(endpoint,{method:'POST',body,headers:{...headers,'Content-Type':'application/json'},redirect:'error',credentials:'omit',cache:'no-store'});
  const result=await r.json();
  if(!r.ok)throw Error(result.error||'Board unavailable');
  return result;
}
function showError(e){$('status').textContent=e.message; if($('detail').open){const p=element('p',e.message);p.setAttribute('role','alert');$('detail').querySelector('article').prepend(p);}}
async function change(data){try{model=await api(data);$('status').textContent='';draw();if(active)details(active);}catch(e){showError(e);}}
function move(card,state){return change({op:'move',id:card.id,version:card.version,state,digest:card.digest,target:card.target,revision:card.revision});}
function draw(){
 const host=$('board');host.replaceChildren();const project=$('project'),value=project.value;
 project.replaceChildren(new Option('All projects',''));for(const p of new Set(model.cards.map(c=>c.project)))project.add(new Option(p,p));project.value=value;
 for(const state of model.states){
  const col=element('section','');col.append(element('h2',state));host.append(col);
  col.ondragover=e=>{if(dragged){e.preventDefault();col.classList.add('over');}};col.ondragleave=()=>col.classList.remove('over');
  col.ondrop=e=>{e.preventDefault();col.classList.remove('over');if(dragged)move(dragged,state);};
  for(const c of model.cards.filter(c=>c.state===state&&(!project.value||c.project===project.value))){
   const card=element('button',c.title);card.className='card';card.prepend(element('small',c.project+' · '+c.id));
   card.draggable=!!identity;card.ondragstart=e=>{dragged=c;e.dataTransfer.setData('text/plain',c.id);};card.ondragend=()=>{dragged=null;};card.onclick=()=>details(c.id);col.append(card);
  }
 }
}
function details(id){
 const c=model.cards.find(c=>c.id===id);if(!c)return;
 active=id;const dialog=$('detail'),host=dialog.querySelector('article');host.replaceChildren(element('small',c.id+' · '+c.project),element('h2',c.title),element('p',c.detail));
 if(c.revision){
  host.append(element('p',[c.proposal,c.revision,c.target,c.digest,c.tests].join('\n')));
  const diff=element('button','View reviewed diff');diff.onclick=async()=>{try{host.append(element('pre',(await api({op:'diff',id})).diff));diff.disabled=true;}catch(e){showError(e);}};host.append(diff);
 }
 if(identity){const state=element('select','');state.setAttribute('aria-label','New status');for(const s of model.states)state.add(new Option(s,s));state.value=c.state;
 const submit=element('button','Move ticket');submit.onclick=()=>move(c,state.value);host.append(state,submit);}
 const list=element('ul','');for(const e of model.events.filter(e=>e.card===id))list.append(element('li',e.actor+' · '+e.body));host.append(list);
 for(const r of model.releases.filter(r=>r.card===id))host.append(element('p',r.status+' · '+(r.receipt||r.digest)));
 if(identity){const note=element('textarea','');note.setAttribute('aria-label','Review comment');const post=element('button','Add comment');post.onclick=()=>change({op:'comment',id,version:c.version,body:note.value});host.append(note,post);}
 if(!dialog.open)dialog.showModal();
}
$('detail').onclose=()=>{active=null;};$('project').onchange=draw;$('new').onclick=()=>$('create').showModal();$('cancel').onclick=()=>$('create').close();
$('newcard').onsubmit=async e=>{e.preventDefault();try{model=await api({op:'create',...Object.fromEntries(new FormData(e.target))});$('create').close();e.target.reset();draw();}catch(err){$('create').close();showError(err);}};
try{identity=await storedIdentity(await openStorage());$('new').hidden=!identity;model=await api({op:'list'});draw();}catch(e){showError(e);}
async function refresh(){
 if(document.hidden||dragged||$('detail').open||$('create').open)return;
 try{const next=await api({op:'list'});if(JSON.stringify(next)!==JSON.stringify(model)){model=next;draw();}}catch(e){showError(e);}
}
setInterval(refresh,10000);
document.addEventListener('visibilitychange',refresh);
