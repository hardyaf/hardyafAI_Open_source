import {setTimeout as delay} from 'node:timers/promises';
import {ImageQueue} from '../../services/household-control/src/image-shift/queue.mjs';
import {registerImageControls,recipeModel} from './image-controls.mjs';

// The provider request has no session identity. A bound model override carries
// the job ID across native async dispatch, including review-before-delivery.
export function registerLocalImages(api,ensureOwned) {
  const directory=process.env.HARDY_IMAGE_SHIFT_STATE;
  if(!directory) return;
  let opened;
  const queue=()=>opened??=new ImageQueue(directory);
  registerImageControls(api,ensureOwned,queue);
  api.on('before_tool_call',async(event,context)=>{
    if(event.toolName!=='image_generate' || (event.params?.action??'generate')!=='generate') return;
    try {
      const runtime=(await ensureOwned(context)).runtime;
      const params={...event.params};
      const refs=[...(params.image?[params.image]:[]),...(Array.isArray(params.images)?params.images:[])];
      const uploaded=refs.find(ref=>ref==='current-upload'||/^artifact-[a-f0-9]{64}$/.test(ref));
      if(uploaded && refs.length!==1)return {block:true,blockReason:'Choose one uploaded drawing for this edit.'};
      const owner=await runtime.localImageOwner({...context,runId:context.runId??event.runId},uploaded);
      // OpenClaw merges hook results over the original arguments. Clear both
      // reference slots explicitly after capturing the signed original.
      if(uploaded){params.image="";params.images=[];}
      const invocation=event.toolCallId??context.toolCallId??JSON.stringify([context.runId,event.params]);
      const recipe=/^hardy-local\/(?:flux-q4|sdxl)-(idle-)?recipe-([a-f0-9]{64})$/.exec(params.model??'');
      if(params.model?.includes('recipe-')&&!recipe)throw Error('Invalid local render recipe handle.');
      const options=recipe?queue().recipe(owner.chat,recipe[2]):{};
      if(!recipe && /^hardy-local\/sdxl(?:-idle)?$/.test(params.model??''))options.model='sdxl';
      const model=recipeModel(options);
      for(const key of ['quality','size','aspectRatio','resolution','timeoutMs','outputFormat'])
        if(params[key]!==undefined)options[key]=params[key];
      if(params.count!==undefined)options.batch_size=params.count;
      if(options.timeoutMs!==undefined)params.timeoutMs=options.timeoutMs;
      const id=queue().reserve({...owner,invocation,options:Object.keys(options).length?options:undefined});
      const deferred=Boolean(recipe?.[1])||params.model?.endsWith('-idle');
      return {params:{...params,model:'hardy-local/'+model+(deferred?'-idle-':'-')+id}};
    } catch(error) {return {block:true,blockReason:error.message};}
  },{registrationId:'hardy-local-image-request'});
  api.registerImageGenerationProvider({
    id:'hardy-local',label:'Hardy Home local FLUX Q4',defaultModel:'flux-q4',
    capabilities:{generate:{supportsSize:true,supportsAspectRatio:true,supportsResolution:true},
      edit:{enabled:true,maxInputImages:1,supportsSize:true,supportsAspectRatio:true,supportsResolution:true},
      output:{qualities:['auto','low','medium','high','xhigh','max'],formats:['png','jpeg','webp']}},
    isConfiguredAsync:async()=>true,
    async generateImage(request) {
      const matched=/^(?:flux-q4|sdxl)-(idle-)?([0-9a-f]{64})$/.exec(request.model);
      const id=matched?.[2];
      if(!id || (request.inputImages?.length??0)>1) throw Error('A household image request and at most one drawing are required.');
      const q=queue();
      q.queue(id,request.prompt,request.inputImages?.[0]?.buffer,Boolean(matched[1]));
      try {
        for(;;) {
          request.signal?.throwIfAborted();
          const result=q.observe(id);
          if(result?.state==='complete') {
            const images=[result.output,...q.outputs(id)].map((bytes,index)=>{
              const buffer=Buffer.from(bytes);
              const format=buffer[0]===0xff?'jpeg':buffer.toString('ascii',0,4)==='RIFF'?'webp':'png';
              return {buffer,mimeType:'image/'+format,fileName:'jarvis-drawing-'+(index+1)+'.'+format};
            });
            return {images,model:request.model.startsWith('sdxl-')?'sdxl':'flux-q4',metadata:{jobId:id}};
          }
          if(!result || ['failed','cancelled'].includes(result.state)) throw Error(result?.error??'Local image request cancelled.');
          await delay(500,undefined,{signal:request.signal});
        }
      } finally {if(request.signal?.aborted) q.abandon(id);}
    }
  });
}
