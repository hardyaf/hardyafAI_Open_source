import {createPlanes} from "./planes.mjs";
import {createReminderNotifications} from './notifications.mjs';
import { binaryRequest, localDraft, listLocalDrafts, clearLocalDrafts, artifactBytes, attachmentDraft, clearAttachmentDrafts, clearDelivery, encode, enroll, listDelivery, openStorage, readEvents, request, saveDelivery, storedIdentity } from './api.mjs';
import { createLibrary } from './library.mjs';
import { createMedia } from './media.mjs';
import { createWorkspace } from './workspace.mjs';
import { createFitbit } from './fitbit.mjs';
import { createConnections } from './connections.mjs';
import { createSidebar } from './sidebar.mjs';
import { canStartHouseholdConversation, findTasksConversation, LocalTimeline, openTasksConversation, requiresPrivateConversation } from './chat.mjs';
import { renderMarkdown } from './markdown.mjs';
import { createDictation } from './dictation.mjs';
import { createReceipts } from './receipts.mjs';
import { createDiagnostics } from './diagnostics.mjs';

const $ = id => document.getElementById(id);
const reminderNotifications=createReminderNotifications({request:(...args)=>api(...args),open:async id=>{$('filter').value='';$('filter').dispatchEvent(new Event('input'));await refresh();select(id);},button:document.getElementById('enable-notifications')});
const time = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric',
  minute: '2-digit', timeZoneName: 'short',
});
const stamp = value => Number.isFinite(Date.parse(value)) ? time.format(new Date(value)) : '';
const states = {
  dispatching: 'Sending to Jarvis…', running: 'Jarvis is working…', queued: 'Message queued.',
  waiting_for_user: 'Jarvis is waiting for a reply.', complete: 'Reply received.',
  cancelled: 'Message cancelled.', failed: 'Jarvis could not finish this message.',
};
let database;
let identity;
let profile;
const simpleHome = () => profile?.webLayout === 'simple';
let openingTasks;
let conversations = [];
let selectedId;
let editingId;
let pending;
let sending = false;
let stream;
let historyRequest = 0;
let listRequest = 0;
let historyTimer;
const defaultContextMode = 'fast';
let contextMode = defaultContextMode;
let preferredConversationId;
const timeline = new LocalTimeline();
const histories = new Map();
const drafts = new Map();
const steeringTargets = new Map();
const followupDrafts = new Map();
const draftTargets = new Map();
function draftTarget(id) { return draftTargets.get(id) ?? steeringTargets.get(id); }
let steeringRefresh;
const steerLabels = { waiting:'Awaiting Jarvis', received:'Steering received', ended:'This task has ended' };
const receipts = new Map();
const remembered = new Map();
const reconciled = new Set();
const retryableCodes = new Set([
  'gateway_unavailable', 'gateway_connect_timeout', 'gateway_probe_failed', 'gateway_closed',
  'gateway_unavailable_attempts_exhausted', 'household_boundary_unavailable',
  'goal_start_preflight_unavailable', 'goal_start_session_unavailable',
]);
const knownNotSent = receipt => receipt?.status === 'failed' && !receipt.recoveryRequired && retryableCodes.has(receipt.failureCode);
const failedSend = () => [...remembered.values()].find(entry =>
  entry.id === selectedId && entry.resource === 'messages' && knownNotSent(entry.receipt));

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text ?? '';
  if (className) node.className = className;
  return node;
}

const selected = () => conversations.find(chat => chat.id === selectedId);
const owned = chat => Boolean(chat && profile && chat.ownerProfileId === profile.id);
const canReply = chat => chat?.canReply ?? owned(chat);
const pathFor = (id, resource) => '/v1/conversations/' + encode(id) + '/' + resource;
const api = (method, path, body) => request(identity, method, path, body);
const fitbit = createFitbit({ api, element, stamp });
const connections = createConnections({ element });
const sidebar = createSidebar({
  api, element,
  context: () => ({ profile, conversations, selectedId,
    blockedDelete: id => pending?.id === id || sending && selectedId === id ||
      ['queued','dispatching','running','waiting_for_user'].includes(receipts.get(id)?.status) }),
  select,
  changed: conversationChanged,
  removed: conversationRemoved,
  folderRemoved(id) {
    listRequest++;
    conversations = conversations.map(chat => chat.folderId === id ? { ...chat, folderId: null } : chat);
    renderList();
  },
  authError: error => showError(error, 'Could not update the conversation list.'),
});
const notice = text => { $(library.active ? 'library-status' : 'status').textContent = text; };
const context = () => ({ deviceId: identity?.deviceId, chat: owned(selected()) ? selected() : undefined, conversationId: selectedId, profile, locked: Boolean(sending || pending) });
const media = createMedia({
  api, context, notice, changed: renderHeader,
  storedFiles: (id, files) => attachmentDraft(database, identity?.deviceId, id, files),
  binary: (path, maximum) => artifactBytes(identity, path, maximum),
  addText(text) { appendDraft(selectedId, text); },
});
function storeDraft(id, text) {
  if (!id) return;
  if (text) drafts.set(id, text); else drafts.delete(id);
  const device = identity;
  if (device) {
    const value=text ? {text,runId:draftTargets.get(id),followup:followupDrafts.get(id)} : null;
    void localDraft(database, device.deviceId, 'chat:' + id, value).catch(() => notice('Could not save this draft in the browser.'));
  }
}
function appendDraft(id, text) {
  if (id !== selectedId || !canReply(selected())) return false;
  const next = [$('draft').value, text].filter(Boolean).join('\n\n');
  $('draft').value = next; storeDraft(id, next); renderHeader(); return true;
}
const voice = createDictation({context, changed:renderHeader,
  stored:(target,value)=>localDraft(database,target.deviceId,'voice:'+target.conversationId,value),
  transcribe:(blob,signal)=>binaryRequest(identity,'POST','/v1/dictation',blob,signal),
  append:(target,text)=>target.deviceId===identity?.deviceId && appendDraft(target.conversationId,text),
});
const receiptCapture = createReceipts({api,element,stamp,
  binary:(path,maximum)=>artifactBytes(identity,path,maximum),
  upload:(path,blob)=>binaryRequest(identity,'PUT',path,blob),
  stored:value=>identity ? localDraft(database,identity.deviceId,'receipt',value) : Promise.resolve(),
  camera:fileHandler=>media.capture(fileHandler),
});
const diagnostics = createDiagnostics({api,element});
const library = createLibrary({
  api, element, showError, stamp, preview: artifact => { void media.preview(artifact, selectedId); },
  discuss(item, text) {
    if (!workspace.discuss(item)) return;
    library.close();
    $('draft').value = text;
    storeDraft(selectedId, text);
    renderHeader();
    $('draft').focus();
  },
});
const workspace = createWorkspace({
  api, context, element, media, notice, showError, setViews: views => library.setAvailable(simpleHome() ? [] : views),
  submitApproval: (questionId, decision) => {
    void prepareSend(decision === 'approve' ? 'Approve this action.' : 'Do not carry out this action.', {
      mode: 'task', replyToQuestionId: questionId, approval: { questionId, decision },
    });
  },
  control: controlTask,
});

function controlTask(task, action) {
    if (context().locked || !context().chat) return;
    if (['complete', 'cancel'].includes(action) &&
      !confirm(action === 'complete' ? 'Mark this goal complete?' : 'Stop this task? Completed actions stay recorded.')) return;
    const operationId = 'web-' + crypto.randomUUID();
    const target = { operationId, issuedAtMs: Date.now() };
    if (task.goalId) target.goalId = task.goalId;
    if (action === 'cancel' && task.runId) target.runId = task.runId;
    if (action !== 'cancel') target.action = action;
    pending = { id: selectedId, resource: action === 'cancel' ? 'cancel' : 'goal', operationId, body: target, consumeDraft: false };
    void sendPending();
}

const planes=createPlanes({api,context:()=>({chats:conversations,selectedId,profile}),select,refresh,notice,newProject:()=>openConversationDialog()});
function renderList() { sidebar.render(); planes.render(); }

function conversationChanged(conversation) {
  listRequest++;
  conversations = [conversation, ...conversations.filter(chat => chat.id !== conversation.id)]
    .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
  renderList();
  if (selectedId === conversation.id) renderHeader();
}

async function conversationRemoved(id) {
  listRequest++;
  conversations = conversations.filter(chat => chat.id !== id);
  storeDraft(id, '');
  if(identity)void localDraft(database,identity.deviceId,'voice:'+id,null).catch(()=>{});
  histories.delete(id);timeline.forgetConversation(id);
  receipts.delete(id);
  media.clearFiles(id);
  const entries = [...remembered.values()].filter(entry => entry.id === id);
  for (const entry of entries) { remembered.delete(entry.operationId); reconciled.delete(entry.operationId); }
  if (selectedId === id) select(conversations[0]?.id);
  else renderList();
  try {
    await Promise.all(entries.map(entry => clearDelivery(database, identity.deviceId, entry.operationId)));
  } catch { notice('Conversation removed. Could not clear its browser delivery cache.'); }
}

function renderHeader() {
  const chat = selected();
  const writable = Boolean(chat && canReply(chat));
  $('open-tasks').hidden = !simpleHome();
  $('open-tasks').disabled = Boolean(openingTasks || pending || sending);
  $('first-chat').hidden = !simpleHome() || Boolean(chat);
  $('workspace').dataset.tasks = String(Boolean(chat && simpleHome() && findTasksConversation(conversations, profile.id)?.id === chat.id));
  $('chat-title').textContent = chat?.title ?? 'Chat with Jarvis';
  $('audience').textContent = chat ? (chat.audience === 'household' ? 'Household chat' : 'Private chat') : 'Hardy Home';
  $('tags').replaceChildren(...(chat?.tags ?? []).map(tag => element('span', tag, 'tag')));
  $('delete-project').hidden = !owned(chat) || !chat.id.startsWith('conv-') || chat.id.startsWith('conv-plane-');
  $('edit').hidden = !owned(chat) || !!chat?.id.startsWith('conv-plane-');
  $('send-form').hidden = !writable;
  const retry = !pending ? failedSend() : null;
  const uncertain = pending?.uncertain && pending.id === selectedId;
  $('retry').hidden = !uncertain && !retry;
  $('retry').textContent = retry ? 'Retry failed send' : 'Retry same send';
  $('retry').disabled = sending;
  $('dismiss-delivery').hidden = !retry;
  $('dismiss-delivery').disabled = sending;
  $('draft').disabled = sending || pending?.id === selectedId;
  $('send').disabled = voice.blocksSend || sending || Boolean(pending) || media.loading || (!$('draft').value.trim() && !media.hasFiles);
  const steerTarget = draftTarget(selectedId);
  const followup = followupDrafts.get(selectedId)?.text === $('draft').value.trim();
  $('send').textContent = followup ? 'Send as follow-up' : steerTarget && !media.hasFiles ? 'Steer' : steerTarget ? 'Send after task' : 'Send';
  $('send-after').hidden = !steerTarget || media.hasFiles || followup;
  $('send-after').disabled = $('send').disabled;
  $('disconnect').disabled = sending;
  media.render();
  voice.render();
  $('context-field').hidden = (chat?.agentId ?? profile?.agentId) !== 'main';
  $('context-mode').value = contextMode;
  workspace.render();
}

function renderTranscript(id, scrollToEnd = false) {
  if (id !== selectedId || !identity) return;
  const messages = timeline.merge(id, histories.get(id) ?? []);
  const transcript = $('transcript');
  const nearBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
  transcript.replaceChildren(...messages.filter(message => ['user', 'assistant'].includes(message.role)).map(message => {
    const card = element('article', '', 'message ' + message.role); card.dataset.messageId = message.id;
    const speaker = message.role === 'assistant' ? 'Jarvis' : message.speakerId === profile?.id || selected()?.audience === 'private' ? 'You' :
      message.speakerId ? message.speakerId[0].toUpperCase()+message.speakerId.slice(1) : 'Household member';
    card.append(element('small', [speaker, stamp(message.createdAt), message.delivery].filter(Boolean).join(' · '), 'byline'), renderMarkdown(message.text));
    if (message.role === 'user' && message.canDeleteExchange) {
      const remove = element('button', 'Delete exchange', 'delete-exchange');
      remove.type = 'button';
      remove.onclick = () => void removeFromChat(id, message.id);
      card.querySelector('.byline').append(remove);
    }
    if(message.steering){
      card.append(element('small',steerLabels[message.steering] ?? '', 'byline'));
      if(message.steering==='ended' && message.speakerId===profile?.id){
        const follow=element('button','Send as follow-up'); follow.type='button';
        follow.disabled=Boolean(pending || sending);
        follow.onclick=()=>void prepareSend(message.text,{mode:'conversation'},'follow-'+message.id.slice(9));
        card.append(follow);
      }
    }
    return card;
  }));
  const images = new Map(workspace.artifacts.filter(a => a.kind === 'output' && ['image/png','image/jpeg','image/webp'].includes(a.mimeType)).map(a => [a.id,a]));
  const assistantMessages = messages.filter(message => message.role === 'assistant'), cards = transcript.querySelectorAll('.message.assistant');
  let slots = 12;
  for (let index = assistantMessages.length - 1; index >= 0 && slots > 0; index--) {
    for (const key of new Set(assistantMessages[index].text.match(/\bartifact-[a-f0-9]{64}\b/g) ?? [])) {
      if (images.has(key) && slots-- > 0) void media.thumbnail(cards[index], images.get(key), id);
    }
  }
  if (!transcript.childElementCount) transcript.append(element('p','No messages yet.','empty'));
  if (scrollToEnd || nearBottom) transcript.scrollTop = transcript.scrollHeight;
  for (const [key, entry] of remembered) if (entry.id === id && entry.resource === 'messages' && !timeline.has(key) && entry.receipt && !knownNotSent(entry.receipt)) {
    remembered.delete(key);
    void clearDelivery(database, identity.deviceId, key).catch(() => { remembered.set(key,entry); });
  }
}
let imageRefresh;
function showImageRequests(id, jobs = []) {
  clearTimeout(imageRefresh);
  const box=$('image-requests');
  box.replaceChildren();
  for (const job of jobs) {
    const waiting=job.state==='pending';
    box.append(element('span',job.cancel?'Stopping image…':waiting?'Image waiting for an idle window':job.state==='rendering'?'Drawing…':'Image queued'));
    for (const action of waiting?['start','stop']:['stop']) {
      const button=element('button',action==='start'?'Start now':'Stop image');
      button.type='button';button.disabled=Boolean(job.cancel);
      button.onclick=async()=>{
        if(id!==selectedId) return;
        button.disabled=true;
        try {
          const result=await api('POST',pathFor(id,'image-requests/'+job.id+'/'+action),{});
          if(id===selectedId) showImageRequests(id,result.imageRequests);
        } catch(error) { if(id===selectedId){button.disabled=false;showError(error,'Could not update this image request.');} }
      };
      box.append(button);
    }
  }
  if(jobs.length) imageRefresh=setTimeout(()=>{if(id===selectedId)void loadHistory();},4000);
}
async function loadHistory(scrollToEnd = false) {
  const id = selectedId, device = identity, revision = ++historyRequest;
  if (!id || !device) return;
  try {
    const {messages,imageRequests,steeringTarget} = await api('GET',pathFor(id,'messages'));
    if (historyRequest !== revision || id !== selectedId || identity !== device) return;
    await workspace.load(id);
    if (historyRequest !== revision || id !== selectedId || identity !== device) return;
    if(steeringTarget)steeringTargets.set(id,steeringTarget);else steeringTargets.delete(id);
    clearTimeout(steeringRefresh);
    if(messages.some(m=>m.steering==='waiting'))steeringRefresh=setTimeout(()=>{if(selectedId===id)void loadHistory();},2500);
    renderHeader();
    showImageRequests(id,imageRequests);
    histories.set(id,messages);renderTranscript(id,scrollToEnd);
  } catch(error) { if(historyRequest === revision)showError(error,'Could not load the conversation.'); }
}

function showStatus() {
  const receipt = receipts.get(selectedId);
  if (pending?.uncertain) {
    notice(pending.id === selectedId
      ? 'Delivery is unconfirmed. Retrying uses the original message ID.'
      : 'A send in another conversation is awaiting confirmation.');
  } else if (failedSend()) {
    notice('The connection failed before dispatch. You can retry this message.');
  } else if (receipt?.recoveryRequired) {
    notice('Delivery needs review. Check the conversation before sending again.');
  } else if (receipt?.status === 'failed' && receipt.failureCode === 'native_context_overflow') {
    notice('Jarvis ran out of working context before finishing. Start a new conversation or shorten the request. Check any earlier actions before repeating them.');
  } else {
    notice(states[receipt?.status] ?? (selected() && !canReply(selected()) ? 'Shared with you. The owner can reply.' : ''));
  }
  renderHeader();
}

function select(id) {
  const previous = selectedId;
  selectedId = id;
  showImageRequests(id);
  preferredConversationId = id;
  if(identity)void localDraft(database,identity.deviceId,'selected-conversation',id??null).catch(()=>{});
  if (id !== previous) {
    sidebar.closeDrawer();
    library.close();
    library.setAvailable([]);
    workspace.reset();
    void media.switchChat(previous, id);
    void voice.switchChat();
  }
  $('draft').value = drafts.get(id) ?? '';
  $('transcript').replaceChildren(element('p', id ? 'Loading messages…' : 'Choose a conversation or start a new chat.', 'empty'));
  if (histories.has(id)) renderTranscript(id);
  renderList();
  showStatus();
  void loadHistory(true);
}

async function refresh() {
  const revision = ++listRequest;
  try {
    const [result] = await Promise.all([api('GET', '/v1/conversations'), sidebar.load()]);
    if (revision !== listRequest) return;
    conversations = result.conversations;
    if (!selected()) {
      const first = simpleHome() ? conversations.find(chat => owned(chat) && !chat.tags?.includes('hardy-home-tasks')) : conversations[0];
      select(conversations.find(chat => chat.id === pending?.id)?.id ?? planes.main ?? first?.id);
      return;
    }
    renderList();
    showStatus();
    await loadHistory();
  } catch (error) {
    if (revision === listRequest) showError(error, 'Could not refresh your conversations.');
  }
}

function showError(error, fallback) {
  if (error.status === 401 || error.status === 403 && error.message === 'forbidden') {
    void disconnect('Browser access expired or was revoked. Use a new invitation to reconnect.');
    return;
  }
  const target = $('conversation-dialog').open ? 'dialog-status' : library.active ? 'library-status' : profile ? 'status' : 'enroll-status';
  $(target).textContent = fallback;
}

async function disconnect(message = '') {
  openingTasks = undefined;
  document.body.classList.remove('simple-home');
  planes.reset(); $('plane-alerts').hidden=true;
  fitbit.disconnect();
  voice.disconnect();
  receiptCapture.disconnect();
  diagnostics.disconnect();
  timeline.clear();histories.clear();
  connections.disconnect();
  sidebar.disconnect();
  const deviceId = identity?.deviceId;
  stream?.abort();
  clearTimeout(historyTimer);
  historyRequest++;
  listRequest++;
  identity = profile = selectedId = editingId = pending = undefined;
  conversations = [];
  drafts.clear();
  steeringTargets.clear();draftTargets.clear();followupDrafts.clear();clearTimeout(steeringRefresh);
  receipts.clear();
  remembered.clear();
  reconciled.clear();
  library.close();
  library.setAvailable([]);
  workspace.reset();
  media.reset();
  showImageRequests(undefined);
  $('people').hidden = true;
  $('people-status').replaceChildren();
  if ($('conversation-dialog').open) $('conversation-dialog').close();
  for (const id of ['profile', 'transcript', 'conversations', 'tags', 'status']) $(id).replaceChildren();
  for (const id of ['draft', 'name', 'tag-input', 'code', 'filter']) $(id).value = '';
  $('chat-title').textContent = 'Chat with Jarvis';
  $('workspace').hidden = $('disconnect').hidden = true;
  $('enroll').hidden = false;
  $('enroll-status').textContent = message;
  if (database) {
    try {
      if (deviceId) await Promise.all([clearDelivery(database, deviceId), clearAttachmentDrafts(database, deviceId), clearLocalDrafts(database, deviceId)]);
      await storedIdentity(database, null);
    }
    catch { $('enroll-status').textContent = 'Could not clear the key. Remove Hardy Home site data in Chrome to disconnect.'; }
  }
}

async function discard(entry) {
  if (pending !== entry) return;
  const deviceId = identity?.deviceId;
  pending = undefined;
  timeline.dismiss(entry.operationId);
  renderTranscript(entry.id);
  try { if (deviceId) await clearDelivery(database, deviceId, entry.operationId); }
  catch { notice('The local delivery cache could not be cleared. A retry will use the same ID.'); }
}

function accepted(entry, receipt) {
  if (pending !== entry) return;
  if (entry.consumeDraft) {
    if (!drafts.get(entry.id) || drafts.get(entry.id).trim() === entry.body.text.trim()) storeDraft(entry.id, "");
    media.clearFiles(entry.id);
    if (selectedId === entry.id) $('draft').value = drafts.get(entry.id) ?? '';
  }
  if (entry.resource === 'messages') workspace.sent(entry.id);
  pending = undefined;
  void retainReceipt(entry, receipt);
}

async function retainReceipt(entry, receipt) {
  const device = identity;
  if (!device) return;
  const key = entry.operationId;
  try {
    if (['queued', 'dispatching'].includes(receipt?.status) ||
      entry.resource === 'messages' && (timeline.has(entry.operationId) || knownNotSent(receipt))) {
      const saved = { ...entry, consumeDraft: false, receipt, replaces: undefined };
      remembered.set(key, saved);
      await saveDelivery(database, device.deviceId, saved);
    } else {
      remembered.delete(key);
      await clearDelivery(database, device.deviceId, key);
    }
  } catch {
    notice('The local delivery cache could not be updated.');
  }
}

async function reconcileAccepted(entry, device) {
  if (reconciled.has(entry.operationId)) return;
  reconciled.add(entry.operationId);
  try {
    const response = await api('POST', pathFor(entry.id, entry.resource), entry.body);
    const receipt = response.receipt ?? response.result?.receipt;
    if (identity === device && receipt?.submissionId === entry.operationId &&
      receipt.conversationId === entry.id) recordReceipt(receipt);
  } catch { /* The durable server receipt remains authoritative. */ }
}

async function restoreDelivery() {
  const device = identity;
  if (!device || pending || sending) return;
  const saved = (await listDelivery(database, device.deviceId)).sort((a,b)=>(a.displayTime??" ").localeCompare(b.displayTime??" "));
  if (identity !== device || pending || sending) return;
  for (const entry of saved.filter(item => item.receipt)) {
    remembered.set(entry.operationId, entry);
    timeline.add(entry);timeline.status(entry.operationId,entry.receipt.status);
    if (!receipts.has(entry.id)) receipts.set(entry.id, entry.receipt);
    if (['queued', 'dispatching'].includes(entry.receipt.status)) void reconcileAccepted(entry, device);
  }
  const entry = saved.find(item => !item.receipt);
  if (!entry) { renderTranscript(selectedId); showStatus(); return; }
  pending = { ...entry, uncertain: true, previouslyUncertain: true };
  timeline.add(entry);timeline.status(entry.operationId,"unconfirmed");
  if (entry.consumeDraft && !entry.displayTime) storeDraft(entry.id, entry.body.text);
  if (conversations.some(chat => chat.id === entry.id)) select(entry.id);
  else showStatus();
}

function recordReceipt(receipt) {
  if (receipt?.profileId !== profile?.id || !receipt?.conversationId) return;
  const current = receipts.get(receipt.conversationId);
  if (current?.submissionId === receipt.submissionId &&
    ['running', 'waiting_for_user', 'complete', 'failed', 'cancelled'].includes(current.status) &&
    ['queued', 'dispatching'].includes(receipt.status)) return;
  receipts.set(receipt.conversationId, receipt);
  timeline.status(receipt.submissionId,receipt.status);
  if (pending?.operationId === receipt.submissionId && pending.id === receipt.conversationId) {
    accepted(pending, receipt);
  } else {
    const entry = remembered.get(receipt.submissionId);
    if (entry?.id === receipt.conversationId) void retainReceipt(entry, receipt);
  }
  if (selectedId === receipt.conversationId) {renderTranscript(selectedId);showStatus();}
}

function eventReceived(event, data) {
  if (event === 'submission.changed') recordReceipt(data.receipt);
  const id = data.conversationId ?? data.receipt?.conversationId;
  if (id && id === selectedId) {
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => { void loadHistory(); }, 250);
  }
}

async function followEvents(device, signal) {
  void reminderNotifications.follow(device.deviceId,signal);
  while (!signal.aborted) {
    try {
      await readEvents(device, signal, eventReceived, () => { void refresh(); });
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401 || error.status === 403) {
        await disconnect('Browser access expired or was revoked. Use a new invitation to reconnect.');
        return;
      }
      notice('Live updates are reconnecting. You can refresh manually.');
    }
    await new Promise(resolve => setTimeout(resolve, 3_000));
  }
}

async function connect(device) {
  identity = device;
  const result = await api('GET', '/v1/me');
  if (!result.profile.capabilities.includes('chat')) {
    await disconnect('This profile needs chat access.');
    return;
  }
  profile = result.profile;
  await planes.connect();
  $('plane-alerts').hidden=false;
  document.body.classList.toggle('simple-home', simpleHome());
  const local = await listLocalDrafts(database,device.deviceId);
  if(identity !== device)return;
  drafts.clear();
  for(const row of local){
    if(!row.key.startsWith('chat:'))continue;
    const id=row.key.slice(5), value=typeof row.value==='string'?{text:row.value}:row.value;
    if(typeof value?.text!=='string')continue;
    drafts.set(id,value.text);
    if(value.runId)draftTargets.set(id,value.runId);
    if(value.followup?.id)followupDrafts.set(id,value.followup);
  }
  preferredConversationId=local.find(row=>row.key==='selected-conversation')?.value;
  const setting=local.find(row=>row.key==='context-mode')?.value;contextMode=['fast','middle','high'].includes(setting)?setting:defaultContextMode;
  if (!simpleHome()) {
    diagnostics.connect(profile);
    void receiptCapture.connect(profile);
    fitbit.connect();
    connections.connect(device, profile);
  }
  $('profile').textContent = profile.displayName;
  $('enroll').hidden = true;
  $('workspace').hidden = $('disconnect').hidden = false;
  sidebar.connect();
  stream?.abort();
  stream = new AbortController();
  void followEvents(device, stream.signal);
  await refresh();
  if (identity !== device) return;
  try { await restoreDelivery(); } catch { notice('Could not read saved browser delivery.'); }
  if (!simpleHome()) void loadOptions(device);
}

async function loadOptions(device) {
  try {
    const { presets } = await api('GET', '/v1/presets');
    if (identity !== device) return;
    const options = presets.map(preset => {
      const option = element('option', preset.label);
      option.value = preset.id;
      return option;
    });
    $('preset').replaceChildren(new Option('Default', ''), ...options);
    if (profile.capabilities.includes('viewHouseholdStatus')) {
      const { profiles } = await api('GET', '/v1/household/status');
      if (identity !== device) return;
      $('people-status').replaceChildren(...profiles.map(person => element('p', person.displayName + ' · ' + person.statusDetail)));
      $('people').hidden = false;
    }
  } catch { /* Optional profile views can be refreshed on a later connection. */ }
}

async function prepareSend(text, override, followupId) {
  const chat = selected();
  if (!text || pending || sending || media.loading || !chat || !canReply(chat)) return;
  const device = identity;
  const metadata = {...(override ?? workspace.metadata()), ...(chat.agentId === "main" ? {contextMode} : {})};
  if (requiresPrivateConversation(metadata.mode) && chat.audience !== 'private') {
    notice('Use an Only me conversation for this mode. Your text and attachments are still here.');
    return;
  }
  const messageBaseline = (histories.get(chat.id) ?? []).map(message=>message.id);
  sending = true;
  renderHeader();
  try {
    const artifactIds = override ? [] : await media.upload(chat);
    if (identity !== device) return;
    const operationId = followupId ?? 'web-' + crypto.randomUUID();
    const body = { text, submissionId: operationId, ...metadata, ...(artifactIds.length ? { artifactIds } : {}) };
    pending = { id: chat.id, resource: 'messages', body, operationId, consumeDraft: !override, messageBaseline, displayTime:new Date().toISOString() };
  } catch (error) {
    showError(error, 'Could not prepare the attachments. Your draft is still here.');
  } finally {
    sending = false;
    renderHeader();
  }
  if (pending) await sendPending();
}

async function sendPending() {
  if (!pending || sending) return;
  const sent = pending;
  sending = true;
  sent.uncertain = false;
  notice('Sending…');
  renderHeader();
  const device = identity;
  try {
    await saveDelivery(database, device.deviceId, sent);
    if (sent.consumeDraft) { draftTargets.delete(sent.id);followupDrafts.delete(sent.id); }
    if (sent.replaces) {remembered.delete(sent.replaces);timeline.dismiss(sent.replaces);}
    timeline.add(sent);timeline.status(sent.operationId,'Sending');
    if(sent.consumeDraft){storeDraft(sent.id,'');if(selectedId===sent.id)$('draft').value='';}
    renderTranscript(sent.id,true);
  } catch {
    sending = false;
    sent.uncertain = true;
    notice('Could not save this request in Chrome. Retry after browser storage is available.');
    renderHeader();
    return;
  }
  try {
    const response = await api('POST', pathFor(sent.id, sent.resource), sent.body);
    if (identity !== device) return;
    const receipt = response.receipt ?? response.result?.receipt;
    if (receipt) {
      if (receipt.submissionId !== sent.operationId || receipt.conversationId !== sent.id ||
        receipt.profileId !== profile?.id) throw new Error('unexpected_receipt');
      recordReceipt(receipt);
    } else if (sent.resource==='steer' && Object.hasOwn(steerLabels,response.result?.state)) {
      const state=response.result.state;
      if(state==='ended'){
        followupDrafts.set(sent.id,{text:sent.body.text,id:'follow-'+sent.operationId});storeDraft(sent.id,sent.body.text);
        if(selectedId===sent.id)$('draft').value=sent.body.text;
        sent.consumeDraft=false;
      }
      accepted(sent);notice(steerLabels[state]);
    } else if (sent.resource !== 'messages' && sent.resource !== 'steer' && response.result) {
      accepted(sent);
      notice('Task control saved.');
    } else throw new Error('unexpected_receipt');
    if (selectedId === sent.id) await loadHistory(true);
  } catch (error) {
    if (pending === sent) {
      if (error.status === 401 || error.status === 403 && error.message === 'forbidden') {
        showError(error);
      } else if ([400, 403, 404, 409, 410, 422].includes(error.status) && !sent.previouslyUncertain) {
        if(sent.consumeDraft && !drafts.get(sent.id)){storeDraft(sent.id,sent.body.text);if(selectedId===sent.id)$('draft').value=sent.body.text;}
        void discard(sent);
        showError(error, 'The server rejected this request. Your draft is still here.');
      } else {
        sent.uncertain = sent.previouslyUncertain = true;
        timeline.status(sent.operationId,"unconfirmed");renderTranscript(sent.id);
        showStatus();
      }
    }
  } finally {
    sending = false;
    renderHeader();
    if (!pending) void restoreDelivery().catch(() => notice('Could not read saved browser delivery.'));
  }
}

function openConversationDialog(chat) {
  editingId = chat?.id;
  $('dialog-title').textContent = chat ? 'Edit project' : 'New project';
  $('name').value = chat?.title ?? '';
  $('tag-input').value = (chat?.tags ?? []).join(', ');
  $('tag-field').hidden = !chat;
  const canShare = canStartHouseholdConversation(profile);
  $('audience-field').hidden = Boolean(chat) || !canShare;
  $('visibility').value = chat?.audience ?? (canShare && profile.role !== 'child' ? 'household' : 'private');
  $('preset-field').hidden = Boolean(chat);
  $('preset').value = '';
  $('dialog-status').textContent = '';
  $('conversation-dialog').showModal();
}

$('conversation-form').addEventListener('submit', async event => {
  event.preventDefault();
  const title = $('name').value.trim();
  const tags = $('tag-input').value.split(',').map(tag => tag.trim()).filter(Boolean);
  if (!title || tags.length > 8 || tags.some(tag => tag.length > 32 || /\p{Cc}/u.test(tag))) {
    $('dialog-status').textContent = 'Enter a name and up to 8 tags, each 32 characters or fewer.';
    return;
  }
  $('save').disabled = $('close-dialog').disabled = true;
  try {
    const { conversation } = editingId
      ? await api('PUT', pathFor(editingId, 'metadata'), { title, tags })
      : await api('POST', '/v1/conversations', { title,
        audience: canStartHouseholdConversation(profile) && $('visibility').value === 'household' ? 'household' : 'private',
        presetId: $('preset').value || null });
    listRequest++;
    conversations = [conversation, ...conversations.filter(row => row.id !== conversation.id)]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    $('conversation-dialog').close();
    $('filter').value = '';
    planes.open(conversation.id);
  } catch (error) {
    showError(error, 'Could not save this project.');
  } finally {
    $('save').disabled = $('close-dialog').disabled = false;
  }
});

$('enroll-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('connect').disabled = true;
  $('enroll-status').textContent = 'Connecting…';
  try {
    const device = await enroll($('code').value.trim());
    $('code').value = '';
    await storedIdentity(database, device);
    await connect(device);
  } catch (error) {
    showError(error, 'Could not enroll. Check your invitation and connection.');
  } finally {
    $('connect').disabled = false;
  }
});

$('send-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = $('draft').value.trim() || (media.hasFiles ? 'Please review these attachments.' : '');
  const runId=draftTarget(selectedId);
  if(runId && !media.hasFiles && followupDrafts.get(selectedId)?.text!==text){
    if(!text || sending || pending)return;
    const operationId='web-'+crypto.randomUUID();
    pending={id:selectedId,resource:'steer',operationId,body:{operationId,runId,text},consumeDraft:true};
    void sendPending();
  }else void prepareSend(text,undefined,followupDrafts.get(selectedId)?.text===text && !media.hasFiles ? followupDrafts.get(selectedId).id : undefined);
});
$('send-after').addEventListener('click',()=>void prepareSend($('draft').value.trim()));
$('draft').addEventListener('input', () => {
  if(!$('draft').value.trim()){draftTargets.delete(selectedId);followupDrafts.delete(selectedId);}
  else if(!draftTargets.has(selectedId) && steeringTargets.has(selectedId))draftTargets.set(selectedId,steeringTargets.get(selectedId));
  storeDraft(selectedId, $('draft').value);
  renderHeader();
});
$('retry').addEventListener('click', () => {
  const prior = failedSend();
  if (!pending && !sending && prior) {
    const operationId = 'web-' + crypto.randomUUID();
    pending = { ...prior, operationId, body: { ...prior.body, submissionId: operationId },
      receipt: undefined, replaces: prior.operationId, consumeDraft: false };
  }
  void sendPending();
});
$('dismiss-delivery').addEventListener('click', async () => {
  const prior = failedSend();
  if (!prior || !identity) return;
  try {
    await clearDelivery(database, identity.deviceId, prior.operationId);
    remembered.delete(prior.operationId);
    timeline.dismiss(prior.operationId);renderTranscript(prior.id);showStatus();
  } catch { notice('Could not clear this delivery notice.'); }
});
$('context-mode').addEventListener('change',()=>{
  contextMode=$('context-mode').value;
  if(identity)void localDraft(database,identity.deviceId,'context-mode',contextMode).catch(()=>notice('Could not save the reasoning choice.'));
});
$('refresh').addEventListener('click', () => { void refresh(); });
$('new').addEventListener('click', () => openConversationDialog());
$('first-chat').addEventListener('click', () => openConversationDialog());
$('open-tasks').addEventListener('click', async () => {
  if (!simpleHome() || openingTasks || pending || sending) return;
  const device = identity;
  const profileId = profile.id;
  const startingSelection = selectedId;
  openingTasks = device;
  renderHeader();
  const boundRequest = (method, path, body) => {
    if (identity !== device) throw new Error('enrollment_changed');
    return request(device, method, path, body);
  };
  try {
    const open = () => openTasksConversation(boundRequest, profileId);
    const chat = await navigator.locks.request('hardy-home-tasks-' + profileId, open);
    if (identity !== device) return;
    conversationChanged(chat);
    if (selectedId === startingSelection) {
      select(chat.id);
      sidebar.closeDrawer();
      $('chat-title').focus();
    }
  } catch (error) {
    if (identity === device) {
      sidebar.closeDrawer();
      showError(error, 'Could not open Tasks. Try again to check your saved conversations.');
    }
  } finally {
    if (openingTasks === device) { openingTasks = undefined; renderHeader(); }
  }
});
async function removeFromChat(id, messageId) {
  const device = identity, chat = selected();
  if (!device || !chat || id !== selectedId) return;
  const what = messageId ? 'your message and Jarvis’s replies' : 'the entire project chat “' + chat.title + '”';
  const where = chat.audience === 'household' ? 'for everyone' : 'from your private chats';
  const keep = messageId ? 'Later messages will stay. ' : '';
  if (!confirm('Delete ' + what + ' ' + where + '?\n\n' + keep + 'Jarvis may remember the conversation. Files and completed actions stay.')) return;
  try {
    await api('DELETE', messageId ? pathFor(id,'messages/' + encode(messageId)) : '/v1/conversations/' + encode(id));
    if (identity !== device) return;
    if (!messageId) {
      await conversationRemoved(id);
      await planes.connect();
      await refresh();
    } else if (selectedId === id) await loadHistory();
    else histories.delete(id);
  } catch (error) {
    if (device === identity) showError(error, 'Could not delete. Wait for active work to finish and refresh.');
  }
}
$('delete-project').onclick = () => void removeFromChat(selectedId);
$('edit').addEventListener('click', () => openConversationDialog(selected()));
$('close-dialog').addEventListener('click', () => $('conversation-dialog').close());
$('conversation-dialog').addEventListener('cancel', event => { if ($('save').disabled) event.preventDefault(); });
$('disconnect').addEventListener('click', () => {
  if (confirm('Disconnect this browser? You will need a fresh invitation to reconnect.')) void disconnect();
});
window.addEventListener('beforeunload', event => {
  if (pending) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function start() {
  if (!window.isSecureContext || !crypto.subtle) {
    $('enroll-status').textContent = 'Open Hardy Home using its private Chrome address or a trusted HTTPS connection.';
    return;
  }
  try {
    database = await openStorage();
    $('connect').disabled = false;
    const device = await storedIdentity(database);
    if (device) await connect(device);
  } catch (error) {
    showError(error, error.message === 'storage_upgrade_blocked'
      ? 'Close other Hardy Home tabs, then refresh to update browser storage.'
      : 'Could not connect to Hardy Home. Refresh to try again.');
  }
}

void start();
