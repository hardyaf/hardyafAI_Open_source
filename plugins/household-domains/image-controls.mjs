export function recipeModel(options) {
  const model=options.model??(options.checkpoint || options.lora==='sdxl_lightning_4step_lora.safetensors'?'sdxl':'flux-q4');
  if(!['sdxl','flux-q4'].includes(model))throw Error('Expected flux-q4 or sdxl.');
  if(options.device!==undefined && !['cpu','cuda'].includes(options.device))throw Error('Expected cuda or cpu.');
  return model;
}
export const imageControls = {
  nativeName: 'household_image_controls',
  description: 'Control the local image renderer. Describe installed ComfyUI nodes and their inputs, prepare a reusable render recipe for image_generate, or inspect a finished render in this conversation. Ordinary images can use image_generate directly.',
  inputSchema: {
    type: 'object', required: ['action'],
    properties: {
      action: {type:'string',enum:['describe','prepare','inspect']},
      node: {type:'string',description:'Installed ComfyUI class name. Returns its input schema and current choices.'},
      search: {type:'string',description:'Find installed node names containing this text. An empty string lists all nodes.'},
      jobId: {type:'string',description:'Inspect this job. Omit to inspect the latest completed render.'},
      settings: {type:'object',additionalProperties:true,description:'Render options. Use describe for keys. Supply workflowJson for any installed ComfyUI API graph.'}
    }
  }
};

const controls = {
  model:'flux-q4 (default) or sdxl fallback',device:'cuda by default. cpu is deprecated and only for an explicit request.',
  guidance:'FLUX guidance, default 3.5',quality:'low, medium, high (FLUX default), xhigh, max, auto', fast:'draft preset, Lightning for SDXL only',
  negative:'negative prompt (send the positive prompt with image_generate)', steps:'sampling steps',
  cfg:'guidance scale', sampler:'KSampler sampler_name', scheduler:'KSampler scheduler',
  seed:'integer or exact decimal string, including 64-bit seeds', denoise:'KSampler denoise',
  width:'canvas width in pixels',height:'canvas height in pixels',size:'WIDTHxHEIGHT',edge:'default canvas edge or reference thumbnail size',
  aspectRatio:'W:H',resolution:'long edge, e.g. 1K, 2K, 4K',batch_size:'number of images',
  checkpoint:'installed CheckpointLoaderSimple ckpt_name',lora:'installed LoRA filename, or null to omit',
  lora_strength:'model strength',lora_clip_strength:'optional CLIP strength',vae:'optional installed VAELoader vae_name',
  timeoutMs:'render timeout in milliseconds',outputFormat:'png, jpeg, webp',
  workflowJson:'complete ComfyUI API prompt as JSON text; supports every installed node and input. Use $prompt and $reference as input values for the signed prompt and uploaded reference.',
  outputNodes:'optional array of output node IDs to deliver from a custom workflow'
};

export function registerImageControls(api,ensureOwned,queue) {
  api.registerTool({contextVersion:2,create(context) {
    return [{
      name:imageControls.nativeName,label:'Local image render controls',description:imageControls.description,
      parameters:imageControls.inputSchema,
      async execute(toolCallId,params) {
        context.assertInvocationCurrent();
        const {runtime}=await ensureOwned(context);
        const {chat}=await runtime.localImageOwner({...context,toolCallId});
        context.assertInvocationCurrent();
        let result;
        if(params.action==='describe') {
          const catalog=queue().catalog(params.node,params.search);
          result=params.node ? catalog : {controls,...catalog};
        } else if(params.action==='inspect') {
          result=queue().receipt(chat,params.jobId);
        } else if(params.action==='prepare') {
          const settings=params.settings??{};
          const prefix='hardy-local/'+recipeModel(settings);
          const id=queue().saveRecipe(chat,settings);
          result={model:prefix+'-recipe-'+id,deferredModel:prefix+'-idle-recipe-'+id};
        } else throw Error('Unknown image controls action');
        return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
      }
    }];
  }},{names:[imageControls.nativeName],optional:true});
}
