const $ = id => document.getElementById(id);
const same = (a, b) => a && b && a.deviceId === b.deviceId && a.conversationId === b.conversationId && a.profileId === b.profileId;

/** Foreground recording and a retryable local clip; transcription uses the existing signed CPU service. */
export function createDictation({context, stored, transcribe, append, changed}) {
  let session, clip, busy = false, message = '', generation = 0, upload;
  const target = () => {
    const {deviceId, chat, profile} = context();
    return deviceId && chat && profile?.capabilities.includes('voiceInput') ? {deviceId, conversationId:chat.id, profileId:profile.id} : null;
  };
  function render() {
    const allowed = Boolean(target());
    $('dictate').hidden = !allowed || Boolean(clip);
    $('dictate').disabled = busy || Boolean(context().locked) || Boolean(clip);
    $('dictate').textContent = session ? 'Stop recording' : 'Dictate';
    $('voice-status').textContent = message;
    $('voice-transcribe').hidden = $('voice-discard').hidden = !clip;
    $('voice-transcribe').disabled = $('voice-discard').disabled = busy || Boolean(context().locked);
  }
  async function recognize() {
    const saved = clip, current = target(), ticket = generation;
    if (!saved || busy || !same(saved.target, current)) return;
    busy = true; message = 'Transcribing on Hardybot…'; upload = new AbortController(); changed();
    try {
      const result = await transcribe(saved.blob, upload.signal);
      if (generation !== ticket || clip !== saved || !same(saved.target, target())) return;
      const text = result.text?.trim();
      if (!text) { message = 'No speech was recognized. You can discard this recording.'; return; }
      if (!append(saved.target, text)) { message = 'Return to the original chat to add the transcript.'; return; }
      await stored(saved.target, null);
      if (generation === ticket && clip === saved) { clip = undefined; message = 'Dictation added to your draft.'; }
    } catch {
      if (generation === ticket) message = 'Could not transcribe. The recording is saved in this browser. Select Transcribe to retry.';
    } finally {
      if (generation === ticket) { busy = false; upload = undefined; changed(); }
    }
  }
  async function start() {
    const destination = target(), ticket = generation;
    if (!destination || busy || session || clip || context().locked) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { message = 'Recording is unavailable in this browser. Check microphone access.'; changed(); return; }
    busy = true; message = 'Starting microphone…'; changed();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1, sampleRate:16000}, video:false});
      if (ticket !== generation || !same(destination, target())) { stream.getTracks().forEach(t=>t.stop()); return; }
      const type = ['audio/webm;codecs=opus', 'audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
      if (!type) throw new Error('recording_format_unavailable');
      const recorder = new MediaRecorder(stream, {mimeType:type, audioBitsPerSecond:32000});
      const active = {recorder, stream, target:destination, parts:[], bytes:0, transcribeNow:false, cancelled:false, ticket};
      session = active;
      recorder.ondataavailable = event => {
        if (active.bytes + event.data.size <= 12 * 1024 * 1024) { active.parts.push(event.data); active.bytes += event.data.size; }
        else if (recorder.state === 'recording') stop(false);
      };
      recorder.onerror = () => { if (session === active) stop(false); };
      recorder.onstop = async () => {
        clearTimeout(active.timer); active.wakeLock?.release().catch(()=>{}); stream.getTracks().forEach(t=>t.stop());
        if (session === active) { session = undefined; changed(); }
        if (active.cancelled) return;
        const blob = new Blob(active.parts, {type:type.split(';')[0]});
        if (blob.size < 12) { if (ticket === generation) { message = 'No usable recording was captured.'; changed(); } return; }
        const saved = {target:destination, blob, createdAt:new Date().toISOString()};
        try {
          await stored(destination, saved);
          if (ticket === generation && same(destination, target())) {
            clip = saved; message = 'Recording saved. Select Transcribe to add it to your draft.'; changed();
            if (active.transcribeNow) await recognize();
          }
        } catch { if (ticket === generation) { clip = saved; message = 'Recording is available in this tab, but browser storage could not save it. Transcribe or discard it before closing.'; changed(); } }
      };
      recorder.start(1000);
      active.timer = setTimeout(()=>{if(session===active)stop(false);}, 30 * 60 * 1000);
      if (navigator.wakeLock) void navigator.wakeLock.request('screen').then(lock=>{if(session===active)active.wakeLock=lock;else void lock.release();}).catch(()=>{});
      message = 'Recording. Pause whenever you like. Select Stop recording when finished.';
    } catch {
      stream?.getTracks().forEach(t=>t.stop());
      if (ticket === generation) message = 'Could not start the microphone. Check this browser’s microphone permission.';
    } finally { if (ticket === generation) { busy = false; changed(); } }
  }
  function stop(transcribeNow) {
    const active = session;
    if (!active || active.recorder.state === 'inactive') return;
    active.transcribeNow = transcribeNow;
    active.recorder.stop();
  }
  $('dictate').addEventListener('click',()=>{if(session)stop(true);else void start();});
  $('voice-transcribe').addEventListener('click',()=>void recognize());
  $('voice-discard').addEventListener('click',async()=>{
    if (!clip || busy) return;
    const saved=clip;
    try { await stored(saved.target,null); if(clip===saved){clip=undefined;message='';changed();} }
    catch { message='Could not discard the saved recording. Try again.';changed(); }
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop(false);});
  window.addEventListener('pagehide',()=>stop(false));
  window.addEventListener('beforeunload',event=>{if(session||busy){event.preventDefault();event.returnValue='';}});
  return {
    render,
    get blocksSend(){return Boolean(session||busy);},
    async switchChat(){
      stop(false); upload?.abort(); generation++; busy=false; clip=undefined;message='';
      const destination=target(),ticket=generation;
      if(destination)try{const saved=await stored(destination);if(ticket===generation&&same(destination,target())&&saved?.value){clip=saved.value;message='A recording is saved for this chat. Transcribe or discard it.';}}
      catch{if(ticket===generation)message='Could not restore this chat’s recording.';}
      if(ticket===generation)changed();
    },
    disconnect(){generation++;upload?.abort();upload=undefined;if(session){session.cancelled=true;stop(false);}clip=undefined;busy=false;message='';render();},
  };
}
