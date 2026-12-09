const labels={uploaded:'Choose destination',processing:'Retry filing',review:'Review needed',filed:'Filed',uplift_intake:'Uplift intake'};
export function totalMinor(value) {
  const match=/^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if(!match)return null;
  const minor=BigInt(match[2])*100n+BigInt((match[3]??'').padEnd(2,'0'));
  const result=Number(match[1]?-minor:minor);return Number.isSafeInteger(result)?result:null;
}
export function createReceipts({api,binary,upload,stored,element,camera,stamp}) {
  const launcher=document.getElementById('capture-actions'),newButton=document.getElementById('new-receipt'),listButton=document.getElementById('household-finances');
  const dialog=element('dialog'),heading=element('h2','Household finances'),body=element('div'),status=element('p'),controls=element('div');
  dialog.className='receipt-dialog';dialog.setAttribute('aria-label','Household finances');status.setAttribute('role','status');controls.className='dialog-actions';dialog.append(heading,body,status,controls);document.body.append(dialog);
  const input=element('input');input.type='file';input.accept='image/jpeg,image/png,image/webp';input.hidden=true;dialog.append(input);
  let enabled=false,busy=false,generation=0,selected,pending,captures=[],previewUrl,reviewDraft;
  function button(label,action){const b=element('button',label);b.type='button';b.disabled=busy;b.addEventListener('click',action);return b;}
  function release(){if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=undefined;}
  function render(){
    heading.textContent=selected?'Receipt':'Household finances';body.replaceChildren();controls.replaceChildren();
    if(pending){body.append(element('p','A receipt photo is saved in this browser.'),button('Retry upload',()=>void uploadPending()),button('Discard local photo',()=>void discard()));}
    if(!selected){
      body.append(button('Take receipt photo',()=>camera(file=>void savePhoto(file))),button('Choose receipt photo',()=>input.click()));
      if(!captures.length&&!pending&&!busy)body.append(element('p','No receipts yet.'));
      for(const row of captures)body.append(button([row.vendor??'Receipt',row.date??stamp(row.createdAt),labels[row.state]??row.state].join(' · '),()=>void select(row.id)));
      controls.append(button('Refresh receipts',()=>void load()));
    }else{
      if(previewUrl){const img=element('img');img.src=previewUrl;img.alt='Receipt photo';body.append(img);}
      if(selected.state==='uploaded'){
        body.append(element('p','Photo uploaded. Choose where to file it.'));
        body.append(button('Scan and file in household finances',()=>void file('household')),button('Send to Uplift intake',()=>void file('uplift')));
      }else if(selected.state==='processing'){
        body.append(element('p','Filing was interrupted. Retry to continue with the saved photo.'),button('Retry filing',()=>void file(selected.destination??'household')));
      }else if(selected.state==='review'){
        if(reviewDraft?.id!==selected.id)reviewDraft={id:selected.id,vendor:selected.vendor??'',date:selected.date??'',currency:selected.currency??'',total:selected.totalMinor==null?'':(selected.totalMinor/100).toFixed(2)};
        body.append(element('p','Check the photo and extracted text before confirming the summary. Check your ledger for another photo of the same receipt.'));
        if(selected.ocr)body.append(element('pre',selected.ocr));
        const form=element('form'),fields={};
        for(const [key,label,type,value]of [['vendor','Merchant','text',reviewDraft.vendor],['date','Date','date',reviewDraft.date],['currency','Currency','text',reviewDraft.currency],['total','Total','text',reviewDraft.total]]){
          const caption=element('label',label),field=element('input');field.name=key;field.type=type;field.value=value;field.required=true;field.disabled=busy;
          if(key==='total')field.inputMode='decimal';if(key==='currency')field.maxLength=3;caption.append(field);form.append(caption);fields[key]=field;
          field.addEventListener('input',()=>{reviewDraft[key]=field.value;});
        }
        const save=button('Confirm and file',()=>{});save.type='submit';form.append(save);form.addEventListener('submit',event=>{event.preventDefault();const minor=totalMinor(fields.total.value);if(minor===null){status.textContent='Enter a total with up to two decimal places.';return;}const ticket=generation,id=selected.id;void perform(async()=>{const result=await api('POST','/v1/receipt-captures/'+id+'/summary',{vendor:fields.vendor.value.trim(),date:fields.date.value,currency:fields.currency.value.toUpperCase(),totalMinor:minor});if(ticket===generation){selected=result.capture;reviewDraft=undefined;}});});body.append(form);
      }else if(selected.state==='filed')body.append(element('p',['Filed in household finances',selected.vendor,selected.date,selected.totalMinor==null?'':(selected.currency+' '+(selected.totalMinor/100).toFixed(2))].filter(Boolean).join('\n')));
      else if(selected.state==='uplift_intake')body.append(element('p','Tagged Uplift. The original is in Uplift intake awaiting project filing.'));
      controls.append(button('All receipts',()=>void load()));
    }
    const close=button('Close',()=>dialog.close());close.disabled=false;controls.append(close);
  }
  async function perform(action){
    if(!enabled||busy)return;const ticket=generation;busy=true;status.textContent='Working…';render();
    try{await action();if(ticket===generation)status.textContent='';}
    catch(error){if(ticket===generation)status.textContent=error?.status===403?'This receipt action is unavailable for this profile.':'Could not confirm this action. Refresh its status or retry using the saved photo.';}
    finally{if(ticket===generation){busy=false;render();}}
  }
  async function load(){return perform(async()=>{const ticket=generation;const result=await api('GET','/v1/receipt-captures');if(ticket===generation){captures=result.captures;selected=undefined;release();}});}
  async function select(id){return perform(async()=>{const ticket=generation;const result=await api('GET','/v1/receipt-captures/'+id);const blob=await binary('/v1/receipt-captures/'+id+'/photo',26*1024*1024);if(ticket===generation){selected=result.capture;release();previewUrl=URL.createObjectURL(blob);}});}
  async function file(destination){const id=selected?.id;if(!id)return;return perform(async()=>{
    const ticket=generation;
    try{const result=await api('POST','/v1/receipt-captures/'+id,{destination});if(ticket===generation)selected=result.capture;}
    catch(error){try{const result=await api('GET','/v1/receipt-captures/'+id);if(ticket===generation)selected=result.capture;}catch{}throw error;}
  });}
  async function discard(){const ticket=generation;try{await stored(null);if(ticket===generation){pending=undefined;render();}}catch{status.textContent='Could not discard the local photo. Try again.';}}
  async function savePhoto(file){
    if(!enabled||busy)return;const ticket=generation;
    try{
      if(!file.size||file.size>25*1024*1024)throw Error('photo_size');
      const image=await createImageBitmap(file),canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const paint=canvas.getContext('2d');paint.fillStyle='#fff';paint.fillRect(0,0,canvas.width,canvas.height);paint.drawImage(image,0,0);image.close();
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.95));if(!blob||blob.size>25*1024*1024)throw Error('photo_size');
      if(ticket!==generation||!enabled)return;
      const draft={id:crypto.randomUUID(),blob};await stored(draft);if(ticket!==generation)return;pending=draft;selected=undefined;render();await uploadPending();
    }catch{if(ticket===generation)status.textContent='Could not save this photo. Choose a JPEG, PNG or WebP up to 25 MB.';}
  }
  async function uploadPending(){
    const draft=pending;if(!draft)return;return perform(async()=>{const ticket=generation;const result=await upload('/v1/receipt-captures/'+draft.id,draft.blob);if(ticket!==generation)return;await stored(null);if(ticket===generation){pending=undefined;selected=result.capture;release();previewUrl=URL.createObjectURL(draft.blob);}});
  }
  input.addEventListener('change',()=>{const file=input.files[0];input.value='';if(file)void savePhoto(file);});
  newButton.addEventListener('click',()=>{if(enabled){selected=undefined;release();render();dialog.showModal();}});
  listButton.addEventListener('click',()=>{if(enabled){render();dialog.showModal();void load();}});
  return{
    async connect(profile){generation++;const ticket=generation;enabled=['alex','natasha'].includes(profile?.id)&&profile.capabilities.includes('chat');launcher.hidden=!enabled;if(enabled)try{const row=await stored();if(ticket===generation)pending=row?.value;}catch{}},
    disconnect(){generation++;enabled=false;busy=false;selected=pending=reviewDraft=undefined;captures=[];release();launcher.hidden=true;if(dialog.open)dialog.close();body.replaceChildren();status.textContent='';},
  };
}
