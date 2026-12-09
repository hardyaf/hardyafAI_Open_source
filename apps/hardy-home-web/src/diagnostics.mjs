export function createDiagnostics({api, element}) {
  const button=document.getElementById('diagnostics-open'),dialog=element('dialog'),title=element('h2','Diagnostics'),body=element('div'),status=element('p');
  dialog.setAttribute('aria-label','Diagnostics');dialog.append(title,body,status);
  const refresh=element('button','Refresh diagnostics'),close=element('button','Close');refresh.type=close.type='button';dialog.append(refresh,close);document.body.append(dialog);
  let enabled=false,generation=0;
  async function load(){
    if(!enabled)return;const current=++generation;status.textContent='Checking service status…';refresh.disabled=true;
    try{const result=await api('GET','/v1/admin/diagnostics');if(current!==generation||!enabled)return;
      const claw=result.openclaw??{},scheduler=result.scheduler??{};
      body.replaceChildren(element('p','Gateway: '+(claw.status??'unknown')),element('p','Model: managed by OpenClaw'),element('p',`${scheduler.activeRuns??0}/${scheduler.maxActiveRuns??2} active runs`),element('p','This panel reports service state. Ask Jarvis for a current system resource snapshot.'));status.textContent='';
    }catch{if(current===generation)status.textContent='Could not refresh diagnostics.';}
    finally{if(current===generation)refresh.disabled=false;}
  }
  button.addEventListener('click',()=>{if(enabled){dialog.showModal();void load();}});refresh.addEventListener('click',()=>void load());close.addEventListener('click',()=>dialog.close());
  return{connect(profile){enabled=profile?.role==='admin'&&profile.capabilities.includes('viewDiagnostics');button.hidden=!enabled;},disconnect(){generation++;enabled=false;button.hidden=true;if(dialog.open)dialog.close();body.replaceChildren();status.textContent='';}};
}
