import path from 'node:path';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

let appendHelper;
async function nativeAppend(){
  if(!appendHelper)appendHelper=(async()=>{
    const {appendAssistantMirrorMessageByIdentity}=await import('openclaw/plugin-sdk/session-transcript-runtime');
    if(typeof appendAssistantMirrorMessageByIdentity!=='function')throw Error('native_app_transcript_version_mismatch');
    return appendAssistantMirrorMessageByIdentity;
  })().catch(error=>{appendHelper=undefined;throw error;});
  return appendHelper;
}

export function appDeliveryId(queueId,partIndex=0){
  if(typeof queueId!=='string'||!queueId||!Number.isSafeInteger(partIndex)||partIndex<0)throw Error('native_app_delivery_identity_required');
  return 'app-notice-'+createHash('sha256').update(queueId+':'+partIndex).digest('hex');
}

/** Native durable outbound channel. The app receives visible assistant notices in native history. */
export function registerNativeAppChannel(api,{ensureOwned}){
  const accountIds=()=>Object.entries(JSON.parse(readFileSync(api.pluginConfig.domainConfigurationPath,'utf8')).profiles).filter(([,value])=>value.enabled===true).map(([id])=>id);
  api.registerGatewayMethod('hardy_household.app_deliver',async({params,respond,context})=>{
    try{
      const {to,accountId,text,deliveryId}=params??{};
      if(typeof text!=='string'||!text.trim()||typeof deliveryId!=='string'||!/^app-notice-[a-f0-9]{64}$/.test(deliveryId))throw Error('invalid_app_delivery');
      const owned=await ensureOwned();
      const previous=owned.runtime.findAppNotification(deliveryId,to,accountId);
      if(previous){respond(true,{messageId:previous.message_id,sentAt:Date.parse(previous.created_at)});return;}
      const conversation=await owned.runtime.prepareAppDeliveryConversation(to,accountId);
      const cfg=api.runtime.config.current(),agentId=conversation.agentId;
      const sessionKey=conversation.sessionKey.startsWith('agent:')?conversation.sessionKey:'agent:'+agentId+':'+conversation.sessionKey;
      const sessions=api.runtime.agent.session;
      const storePath=sessions.resolveStorePath(cfg.session?.store,{agentId});
      const append=await nativeAppend();
      const result=await sessions.runWithWorkAdmission({storePath,sessionKey},async signal=>{
        const entry=await sessions.getSessionEntryAsync({storePath,sessionKey,agentId,readConsistency:'latest'});
        if(!entry?.sessionId)throw Error('app_conversation_session_unavailable');
        if(owned.runtime.appDeliveryConversation(to,accountId).id!==conversation.id)throw Error("app_delivery_destination_changed");
        return append({sessionKey,sessionId:entry.sessionId,storePath,agentId,text,signal,idempotencyKey:deliveryId,config:cfg,
          deliveryMirror:{kind:'plugin-notice',pluginId:'hardy-household',type:'scheduled-reminder',data:{}}});
      });
      if(!result.ok||!result.messageId)throw Error('native_app_transcript_append_failed');
      const notice=owned.runtime.recordAppNotification(deliveryId,conversation.id,result.messageId,text);
      context.broadcast('hardy_household.app_notice',{sessionKey:conversation.sessionKey,agentId,conversationId:conversation.id,sequence:notice.sequence});
      respond(true,{messageId:result.messageId,sentAt:Date.parse(notice.created_at)});
    }catch(error){respond(false,undefined,{code:'UNAVAILABLE',message:error?.message??'app_delivery_failed'});}
  },{scope:'operator.write',profileAccess:'independent'});
  const send=async ctx=>{
    ctx.signal?.throwIfAborted();
    const deliveryId=appDeliveryId(ctx.deliveryQueueId,ctx.deliveryPartIndex??0);
    await ctx.onPlatformSendDispatch?.();ctx.signal?.throwIfAborted();ctx.assertDirectAdapterHandoff?.();
    const owned=await ensureOwned();
    let text=ctx.text??ctx.payload?.text??'';
    const media=[...new Set([...(ctx.payload?.mediaUrls??[]),...(ctx.payload?.mediaUrl?[ctx.payload.mediaUrl]:[]),...(ctx.mediaUrl?[ctx.mediaUrl]:[])])];
    const mimes={'.txt':'text/plain','.md':'text/markdown','.csv':'text/csv','.json':'application/json','.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.html':'text/html','.zip':'application/zip'};
    for(const url of media){
      ctx.signal?.throwIfAborted();
      if(/^https?:\/\//i.test(url)){text+='\n[File]('+url+')';continue;}
      const local=url.startsWith('file:')?fileURLToPath(url):url;
      if(typeof ctx.mediaReadFile!=='function')throw Error('app_delivery_media_reader_unavailable');
      const filename=path.basename(local).replace(/[\[\]\r\n]/g,'_');
      const bytes=await ctx.mediaReadFile(local);
      const artifact=await owned.runtime.importAppDeliveryArtifact(ctx.to,ctx.accountId,deliveryId,Buffer.from(bytes),filename,mimes[path.extname(filename).toLowerCase()]??'application/octet-stream');
      text+='\n['+filename+'](/v1/conversations/'+encodeURIComponent(ctx.to)+'/artifacts/'+artifact.id+'/content)';
      if (['image/png','image/jpeg','image/webp'].includes(artifact.mimeType)) text+='\n'+artifact.id;
    }
    ctx.signal?.throwIfAborted();ctx.assertDirectAdapterHandoff?.();
    const result=await owned.runtime.deliverAppNotice({to:ctx.to,accountId:ctx.accountId,text,deliveryId});
    const receipt={primaryPlatformMessageId:result.messageId,platformMessageIds:[result.messageId],parts:[{platformMessageId:result.messageId,kind:'text',index:0}],sentAt:result.sentAt};
    return {messageId:result.messageId,receipt};
  };
  api.registerChannel({plugin:{id:'hardy-home',meta:{id:'hardy-home',label:'Hardy Home',selectionLabel:'Hardy Home app',docsPath:'/channels/hardy-home',blurb:'Private household app conversations'},
    capabilities:{chatTypes:['direct','group'],media:true},
    gateway:{startAccount:async ctx=>{ctx.setStatus({accountId:ctx.accountId,running:true,connected:true});await new Promise(resolve=>{if(ctx.abortSignal.aborted)resolve();else ctx.abortSignal.addEventListener('abort',resolve,{once:true});});ctx.setStatus({accountId:ctx.accountId,running:false,connected:false});}},
    config:{listAccountIds:accountIds,defaultAccountId:()=>accountIds()[0]??'default',resolveAccount:(_cfg,id)=>({accountId:id??accountIds()[0]??'default',enabled:true,configured:true}),isEnabled:()=>true,isConfigured:()=>true},
    messaging:{normalizeTarget:to=>to?.trim(),targetResolver:{looksLikeId:value=>/^conv-[a-zA-Z0-9-]+$/.test(value),hint:'An existing household conversation'}},
    outbound:{sendPayloadGroupsMedia:true,deliveryMode:'direct',textChunkLimit:1000000,resolveTarget:({to})=>typeof to==='string'&&to?{ok:true,to}:{ok:false,error:Error('app_conversation_required')}},
    message:{send:{text:send,media:send,payload:send},durableFinal:{capabilities:{text:true,media:true,payload:true,reconcileUnknownSend:true},automaticUnknownSendReconciliation:true,reconcileUnknownSendKinds:{text:true,media:true,payload:true},
      reconcileUnknownSend:async ctx=>{
        const owned=await ensureOwned(),id=appDeliveryId(ctx.queueId,0);
        const receipt=owned.runtime.findAppNotification(id,ctx.to,ctx.accountId);
        return receipt?{status:'sent',messageId:receipt.message_id,receipt:{primaryPlatformMessageId:receipt.message_id,platformMessageIds:[receipt.message_id],parts:[{platformMessageId:receipt.message_id,kind:'text',index:0}],sentAt:Date.parse(receipt.created_at)}}:{status:'not_sent'};
      }}}
  }});
}
