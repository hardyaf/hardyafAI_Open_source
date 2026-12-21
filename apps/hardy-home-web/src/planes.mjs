export function createPlanes({api,context,select,refresh,newProject,notice}){
  const el=id=>document.getElementById(id);
  const strip=el('plane-projects'), dock=el('plane-pins'), panel=el('project-bar');
  let layout,returnId,editing=false,drag,point,lastDrop=0,lastActivity=0;
  let writes=Promise.resolve(), generation=0;
  const project=id=>id?.startsWith('conv-')&&!id.startsWith('conv-plane-');
  let stopObservation,statusTimer,statusRequest=0;
  const stop=el('stop-jarvis');
  stop.onclick=async()=>{
    const seen=stopObservation,epoch=generation;
    if(!seen || !confirm('Stop the current work and cancel the queued messages shown here?\n\n'+seen.work.join('\n')))return;
    stop.disabled=true;
    try {
      const result=await api('POST','/v1/household/stop',{snapshot:seen.token,operationId:crypto.randomUUID()});
      if(epoch===generation)notice(result.unconfirmed?'Some work still needs attention. Check Jarvis status.':'Stopped '+result.stopped+' work item(s).');
    } catch {if(epoch===generation)notice('Stop could not be confirmed. Check Jarvis status.');}
    finally {if(epoch===generation){lastActivity=0;stop.disabled=false;render();}}
  };
  function change(id,action,index){
    const epoch=generation;
    writes=writes.then(async()=>{
      if(epoch!==generation)return;
      const next=await api('PUT','/v1/planes/projects',{id,action,index});
      if(epoch!==generation)return;
      layout=next;render();
      if(action==='private')await refresh();
    }).catch(error=>{if(epoch===generation)notice(error.message==='three_projects_already_pinned'?'Three projects are pinned. Unpin one to make room.':'Could not save the project change.');});
    return writes;
  }
  function open(id){
    if(!id)return;
    const current=context().selectedId;
    if([layout.tasks,layout.private].includes(id)){
      if(current===id)id=returnId??layout.main;
      else if(current!==layout.tasks&&current!==layout.private)returnId=current;
    }else returnId=undefined;
    editing=false;select(id);
    if(project(id))void change(id,'use');
  }
  function button(title,click){
    const b=document.createElement('button');b.type='button';b.textContent=title;b.onclick=click;return b;
  }
  function render(){
    if(!layout)return;
    const {chats,selectedId,profile}=context(), ids=[layout.main,layout.tasks,layout.private];
    const list=chats.filter(c=>project(c.id));
    strip.replaceChildren();dock.replaceChildren();
    function chip(chat,pinned){
      const b=button(chat.title,()=>editing?change(chat.id,pinned?'unpin':'pin'):open(chat.id));
      b.dataset.project=chat.id;b.draggable=true;b.setAttribute('aria-pressed',String(selectedId===chat.id));
      b.setAttribute('aria-label',(editing?(pinned?'Unpin ':'Pin '):'')+chat.title+(chat.audience==='private'?' · Private':''));
      b.title=chat.title;b.className='project-chip';return b;
    }
    for(const id of layout.pins){const c=list.find(c=>c.id===id);if(c)dock.append(chip(c,true));}
    if(layout.pins.length<3){const add=button('+',()=>{editing=!editing;render();});add.className='pin-slot';add.setAttribute('aria-label','Choose a project to pin');dock.append(add);}
    const recent=c=>layout.used[c.id]??Date.parse(c.updatedAt);
    for(const c of list.filter(c=>!layout.pins.includes(c.id)).sort((a,b)=>recent(b)-recent(a)||a.id.localeCompare(b.id)))strip.append(chip(c,false));
    el('plane-edit').textContent=editing?'Done':'Edit pins';
    el('plane-back').hidden=selectedId===layout.main;
    el('plane-back').textContent=selectedId===layout.tasks?'Close Tasks':selectedId===layout.private?'Close Private':'Back to Main';
    el('plane-tasks').setAttribute('aria-pressed',String(selectedId===layout.tasks));
    el('plane-private').setAttribute('aria-pressed',String(selectedId===layout.private));
    const c=list.find(c=>c.id===selectedId);
    el('project-private').hidden=!c||c.audience==='private'||c.ownerProfileId!==profile?.id;
    if(ids.includes(selectedId))el('edit').hidden=true;
    observeStatus();
  }
  function observeStatus(){
    if(Date.now()-lastActivity>8000 && context().profile?.capabilities.includes('viewHouseholdStatus')){
      lastActivity=Date.now();const epoch=generation,request=++statusRequest;
      api('GET','/v1/household/status').then(s=>{
        if(epoch!==generation || request!==statusRequest)return;
        stopObservation=s.stopSnapshot?{token:s.stopSnapshot,work:s.work}:undefined;
        stop.hidden=!stopObservation;
        const state=s.activeRuns>(s.recoveryRequiredRuns??0)?'Working':s.recoveryRequiredRuns?'Recovering':s.queuedRuns?'Queued':'Idle';
        el('plane-status').textContent=s.work?.length?s.work.join(' • '):state;
      })
        .catch(()=>{if(epoch===generation && request===statusRequest){stopObservation=undefined;stop.hidden=true;el('plane-status').textContent='Status unavailable';}});
    }
  }
  function destination(target){return target?.closest('#plane-pins,#project-bar');}
  function finishDrop(target,y){
    const zone=destination(target);
    if(!drag||!zone)return;
    if(zone===panel){if(layout.pins.includes(drag))void change(drag,'unpin');return;}
    const other=target.closest('[data-project]');if(other?.dataset.project===drag)return;
    const remaining=layout.pins.filter(id=>id!==drag);
    const pos=other?remaining.indexOf(other.dataset.project)+(y>other.getBoundingClientRect().top+other.offsetHeight/2?1:0):remaining.length;
    void change(drag,'pin',Math.min(2,pos));
  }
  const shell=el('workspace');
  function highlight(target){dock.classList.toggle('drop-here',destination(target)===dock);panel.classList.toggle('drop-here',destination(target)===panel);}
  function end(){point=null;drag=null;highlight(null);}
  shell.addEventListener('dragstart',e=>{drag=e.target.closest('[data-project]')?.dataset.project;if(drag){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',drag);}});
  shell.addEventListener('dragover',e=>{if(drag&&destination(e.target)){e.preventDefault();highlight(e.target);}});
  shell.addEventListener('drop',e=>{if(drag){e.preventDefault();finishDrop(e.target,e.clientY);end();}});
  shell.addEventListener('dragend',end);
  shell.addEventListener('pointerdown',e=>{const b=e.target.closest('[data-project]');if(b&&e.pointerType!=='mouse'){point={id:b.dataset.project,x:e.clientX,y:e.clientY,p:e.pointerId};b.setPointerCapture(e.pointerId);}});
  shell.addEventListener('pointermove',e=>{if(point?.p===e.pointerId&&Math.hypot(point.x-e.clientX,point.y-e.clientY)>9){drag=point.id;highlight(document.elementFromPoint(e.clientX,e.clientY));}});
  shell.addEventListener('pointerup',e=>{if(point?.p!==e.pointerId)return;if(drag){finishDrop(document.elementFromPoint(e.clientX,e.clientY),e.clientY);lastDrop=performance.now()+350;}end();});
  shell.addEventListener('pointercancel',e=>{if(point?.p===e.pointerId)end();});
  shell.addEventListener('click',e=>{if(e.detail&&performance.now()<lastDrop){e.preventDefault();e.stopImmediatePropagation();}},true);
  el('plane-back').onclick=()=>open([layout.tasks,layout.private].includes(context().selectedId)?returnId??layout.main:layout.main);
  el('plane-tasks').onclick=()=>open(layout.tasks);el('plane-private').onclick=()=>open(layout.private);
  el('plane-new').onclick=newProject;el('plane-edit').onclick=()=>{editing=!editing;render();};
  el('project-private').onclick=()=>change(context().selectedId,'private');
  el('plane-alerts').onclick=async()=>{
    const dialog=el('plane-alert-dialog'),list=el('plane-alert-list');list.replaceChildren();dialog.showModal();
    const epoch=generation;
    try{const initial=await api('GET','/v1/notifications');
      const result=await api('GET','/v1/notifications?after='+Math.max(0,initial.cursor-80));
      if(epoch!==generation)return;
      for(const row of result.notifications.reverse())list.append(button(row.preview ? row.title+" · "+row.preview : row.title,()=>{dialog.close();open(row.conversationId);}));
      if(!list.childElementCount)list.textContent='No recent alerts.';
    }catch{list.textContent='Alerts are unavailable.';}
  };
  el('plane-alert-close').onclick=()=>el('plane-alert-dialog').close();
  return {render,open,async connect(){const epoch=++generation;const result=await api('POST','/v1/planes',{});if(epoch===generation){layout=result;clearInterval(statusTimer);statusTimer=setInterval(()=>{if(!document.hidden)observeStatus();},10000);}return result.main;},
    reset(){generation++;clearInterval(statusTimer);stopObservation=undefined;stop.hidden=true;layout=returnId=undefined;editing=false;lastActivity=0;strip.replaceChildren();dock.replaceChildren();el('plane-alert-list').replaceChildren();el('plane-alert-dialog').close();el('plane-status').textContent='';}, get main(){return layout?.main;}};
}
