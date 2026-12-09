/** The durable cursor indexes native transcript deliveries; it is not an execution queue. */
export function createReminderNotifications({request,open,button}){
  button.addEventListener('click',async()=>{
    if(!('Notification' in globalThis)){button.textContent='Use phone notifications';return;}
    const permission=await Notification.requestPermission();
    button.textContent=permission==='granted'?'Notifications on':'Notifications off';
  });
  return {async follow(key,signal){
    const storageKey='hardy-reminder-cursor:'+key;
    let cursor=localStorage.getItem(storageKey);
    while(!signal.aborted){
      try{
        const result=await request('GET','/v1/notifications'+(cursor===null?'':'?after='+encodeURIComponent(cursor)+'&wait=25'));
        if(signal.aborted)return;
        for(const notice of result.notifications){
          if('Notification' in globalThis&&Notification.permission==='granted'&&document.visibilityState!=='visible'){
            const alert=new Notification('Jarvis · '+notice.title,{body:notice.preview,tag:notice.id});
            alert.onclick=()=>{window.focus();open(notice.conversationId);alert.close();};
          }
          cursor=String(notice.sequence);localStorage.setItem(storageKey,cursor);
        }
        cursor=String(result.cursor);localStorage.setItem(storageKey,cursor);
      }catch{if(!signal.aborted)await new Promise(resolve=>setTimeout(resolve,5000));}
    }
  }};
}
