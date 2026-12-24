import { createDeviceSigner } from './signing.mjs';

function defaultGoogleRedirect() {
  const host = location.hostname.toLowerCase();
  const local = host === 'localhost' || host.endsWith('.localhost') || host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || !host.includes('.');
  return local ? 'http://localhost:8787/oauth2/callback' : location.origin + '/v1/connections/google/callback';
}
const connectionPath = /^\/v1\/connections(?:\/(?:bitwarden|password|schedule-grants|website(?:\/connection-[a-f0-9]{32})?|destination|google\/(?:config|start|complete|health)|plaid\/(?:config|start|complete|edit|disconnect)|connection-[a-f0-9-]+))?$/;
const sign = createDeviceSigner(path => connectionPath.test(path), 'connection_path');
const failures = {
  fitbit_account_already_linked: 'This profile already has a Fitbit account. Edit its Google connection.',
  fitbit_binding_conflict: 'This Health account is already linked. Check the profile and tracker account.',
  fitbit_cloud_read_denied: 'Check Google Health API setup and consent for the requested data. Edit the connection to add tracker access.',
  fitbit_cloud_read_failed: 'Google Health could not return data. Try again later.',
  fitbit_identity_mismatch: 'The Health identity changed. Check the signed profile and tracker account.',
  fitbit_cloud_not_configured: 'Add Google Health to the Google account linked to your tracker.',
  google_remove_old_connections: 'Disconnect and remove the old Google entries for this email before creating its Google account connection.',
  invalid_google_permissions: 'Select which Google permissions to request.',

  connection_must_be_disconnected: 'This connection is active. Refresh Connections to see its current status.',
  bitwarden_not_configured: 'Connect Bitwarden before adding an account.',
  invalid_bitwarden_project: 'Check the Bitwarden organization and project IDs.',
  plaid_credentials_rejected: 'Plaid rejected these credentials. Check the client ID and Production secret.',
  plaid_link_expired: 'This bank sign-in expired. Choose Connect bank to start again.',
  plaid_link_in_progress: 'Finish the bank sign-in already in progress on your other device.',
  plaid_not_configured: 'Save your Plaid setup first.',
  plaid_client_in_use: 'Disconnect the accounts on this Plaid team before switching to a different team.',
  plaid_exchange_needs_review: 'Plaid could not confirm this connection. Check the Plaid Dashboard before opening another sign-in.',
  bitwarden_bootstrap_already_configured: 'Bitwarden is already connected. Refresh its status.',
  credential_vault_unavailable: 'Bitwarden could not be reached or accepted. Check the machine token and project access.',
  credential_vault_outcome_unknown: 'Bitwarden has not confirmed this request. Refresh before trying again.',
  connection_reconciliation_required: 'Refresh Connections and resolve the earlier uncertain save before adding this connection again.',
  connection_operation_conflict: 'This connection request conflicts with an earlier request. Refresh its status.',
  invalid_google_client: 'Enter the complete client ID and matching client secret from the same Google OAuth Web application client.',
  invalid_google_redirect: 'Use this app’s loopback return URL or an allowed HTTPS DNS return URL.',
  google_client_not_configured: 'Complete Google setup before connecting an account.',
  google_connection_changed: 'This connection changed during authorization. Refresh and start its access change again.',
  google_connection_ambiguous: 'Choose the existing connection whose access you want to change.',
  google_account_mismatch: 'Google authorized a different account. Start again with the intended account.',
  google_authorization_expired: 'The Google authorization expired. Start again.',
  google_authorization_restart_required: 'Start Google authorization again to finish this connection.',
  google_authorization_failed: 'Google authorization could not finish. Refresh the connection status and start again.',
  google_client_credentials_rejected: 'Google rejected the OAuth client. In Google setup, use the Web application client ID and its matching client secret, then start a fresh authorization.',
  google_authorization_code_rejected: 'Google rejected this return authorization. Start a fresh authorization, then paste the complete return URL and choose Finish Google connection once.',
  google_redirect_uri_mismatch: 'The return URL does not match Google setup. Register the exact Authorized redirect URI in the OAuth web client, save the matching setup here, then start again.',
  google_consent_denied: 'Access was declined in Google. Start again and approve the requested access to connect this account.',
  google_token_exchange_unavailable: 'Google could not finish the connection right now. Start a fresh authorization when Google is reachable again.',
  google_token_exchange_failed: 'Google could not complete this authorization. Check Google setup, then start a fresh authorization.',
  google_identity_verification_unavailable: 'Google account verification could not be reached. Start a fresh authorization when Google is reachable again.',
  google_identity_verification_failed: 'The returned Google account identity did not pass verification. Check the OAuth client details, then start a fresh authorization.',
  google_grant_incomplete: 'Google did not return all details needed for this connection. Start a fresh authorization and approve the requested access.',
  google_identity_not_verified: 'Google did not verify this account email. Use a verified Google account and start a fresh authorization.',
  invalid_google_callback: 'The Google return URL could not be accepted. Paste the complete browser return URL from this authorization and choose Finish Google connection.',
  credentials_https_required: 'Open Hardy Home using its trusted HTTPS address.',
  credential_isolation_unavailable: 'The protected connection service has not passed its isolation check.',
};
const restartGoogleFailures = new Set([
  'google_client_credentials_rejected',
  'google_authorization_code_rejected',
  'google_redirect_uri_mismatch',
  'google_consent_denied',
  'google_token_exchange_unavailable',
  'google_token_exchange_failed',
  'google_identity_verification_unavailable',
  'google_identity_verification_failed',
  'google_grant_incomplete',
  'google_identity_not_verified',
  'google_authorization_expired',
  'google_authorization_restart_required',
  'google_account_mismatch',
  'fitbit_binding_conflict', 'fitbit_cloud_read_denied', 'fitbit_identity_mismatch', 'fitbit_cloud_read_failed',
]);


// These requests intentionally never enter chat delivery, IndexedDB, or browser storage.
async function connectionRequest(identity, method, path, payload) {
  if (location.protocol !== 'https:' || !window.isSecureContext || !identity) throw new Error('secure_connection_required');
  if (!connectionPath.test(path)) throw new Error('connection_path');
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const response = await fetch(path, {
    method, body, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(45_000),
    headers: { 'Accept': 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...await sign(identity, method, path, body) },
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = new Error('connection_request_failed');
    error.status = response.status;
    if (Object.hasOwn(failures, result?.error)) { error.code = result.error; error.safeMessage = failures[result.error]; }
    throw error;
  }
  return result;
}

export function createConnections({ element }) {
  const launcher = document.getElementById('connections-open');
  const dialog = document.createElement('dialog');
  dialog.className = 'connections-dialog';
  dialog.setAttribute('aria-labelledby', 'connections-title');
  const title = element('h2', 'Connections');
  title.id = 'connections-title';
  const description = element('p', 'Connect an account privately. Jarvis receives a connection label and the approved account tools.', 'hint');
  const status = element('p', '', 'notice');
  status.setAttribute('role', 'status');
  const refresh = element('button', 'Refresh');
  refresh.type = 'button';
  const close = element('button', 'Close');
  close.type = 'button';
  const actions = element('div', '', 'dialog-actions');
  actions.append(refresh, close);
  const list = element('div', '', 'connections-list');
  const forms = element('div', '', 'connections-forms');
  const secure = element('fieldset');
  secure.append(element('legend', 'Add a connection'), forms);
  dialog.append(title, description, status, list, secure, actions);
  document.body.append(dialog);

  let device;
  let eligible = false;
  let snapshot;
  let pending = false;
  let generation = 0;
  let flow;
  let bankFlow;
  const fields = new Set();
  const sensitive = new Set();
  const buttons = new Set();
  const operation = () => 'connection-' + crypto.randomUUID();
  const ready = () => location.protocol === 'https:' && window.isSecureContext && snapshot?.security?.ready === true;

  function field(form, label, name, { secret = false, type = 'text', required = true, maximum = 4096, hint } = {}) {
    const row = element('div', '', 'connection-field');
    const input = document.createElement('input');
    input.id = 'connection-' + name;
    input.name = name;
    input.type = secret ? 'password' : type;
    input.required = required;
    input.maxLength = maximum;
    input.autocomplete = secret ? 'new-password' : 'off';
    input.autocapitalize = 'none';
    input.spellcheck = false;
    const caption = element('label', label);
    caption.htmlFor = input.id;
    row.append(caption, input);
    if (hint) row.append(element('p', hint, 'hint'));
    form.append(row);
    fields.add(input);
    if (secret) sensitive.add(input);
    return input;
  }
  function section(label) {
    const details = element('details', '', 'connection-section');
    details.append(element('summary', label));
    const form = document.createElement('form');
    form.autocomplete = 'off';
    details.append(form);
    forms.append(details);
    return form;
  }
  function submit(form, label, action, needsVault = true) {
    const button = element('button', label, 'primary');
    button.type = 'submit';
    form.append(button);
    buttons.add(button);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (pending || !ready() || needsVault && !snapshot?.vault?.configured) return;
      void perform(action);
    });
    return button;
  }
  function clearSecrets() { for (const input of sensitive) input.value = ''; }
  function clearGoogleFlow() {
    flow = undefined;
    authorization.hidden = callbackForm.hidden = true;
    authorization.removeAttribute('href');
  }
  function reset() {
    resetGoogleEditor();
    clearSecrets();
    for (const input of fields) input.value = '';
    clearGoogleFlow();
    clearBankFlow();
  }
  function googleNextStep() {
    return (snapshot?.google?.redirectUri || redirect.value || defaultGoogleRedirect()).startsWith('http:')
      ? 'Paste the complete return URL from Google into Google return URL, then choose Finish Google connection.'
      : 'Connection status updated. Refresh after Google returns to the household page to check the connected account. If it could not finish, enter the complete return URL below and choose Finish Google connection.';
  }
  function render() {
    secure.disabled = pending || !ready();
    refresh.disabled = pending;
    for (const button of buttons) button.disabled = pending;
    websiteSave.disabled = pending || !ready() || !snapshot?.vault?.configured;
    const setup = snapshot?.canConfigureProviders === true;
    vaultForm.parentElement.hidden = googleConfig.parentElement.hidden = !setup;
    passwordSave.disabled = pending || !ready() || !snapshot?.vault?.configured;
    googleSave.disabled = pending || !ready() || !snapshot?.vault?.configured;
    googleStart.disabled = pending || !ready() || !snapshot?.vault?.configured || !snapshot?.google?.configured;
    callbackSave.disabled = pending || !ready() || !flow;
    const bank = snapshot?.plaid?.production;
    bankSetup.parentElement.hidden = !setup || !bank;
    bankConnect.parentElement.hidden = !bank;
    if (bankFlow || bank?.pendingLabel) bankConnect.parentElement.open = true;
    bankSave.disabled = pending || !ready() || !snapshot?.vault?.configured;
    bankStart.disabled = pending || !ready() || !bank?.configured;
    finishBank.disabled = pending || !ready() || !bankFlow;
    bankNote.textContent = bank?.pendingLabel
      ? 'Ready to connect ' + bank.pendingLabel + '.' : 'Link a bank account or credit card through Plaid to read balances and transactions.';
    finishBank.hidden = !bankFlow;
    bankAuthorization.hidden = !bankAuthorization.hasAttribute('href');
    vaultNote.textContent = snapshot?.vault?.configured ? 'Bitwarden is connected. Account credentials can now be saved in its configured project.' : 'Connect a Bitwarden machine account before adding account credentials.';
    googleNote.textContent = snapshot?.google?.configured ? 'Google authorization is configured.' : 'Create an OAuth web client in your Google Cloud project and enter its client details below.';
    list.replaceChildren();
    if (snapshot?.grantsUnavailable) list.append(element('p','Scheduled approvals are temporarily unavailable.','hint'));
    for (const grant of snapshot?.grants ?? []) {
      const card = element('article', '', 'connection-row');
      const info = element('div');
      const delivery=JSON.parse(grant.delivery);
      const destination=delivery.mode==='none'?'Quiet job':('Delivers to '+[delivery.channel,delivery.to].filter(Boolean).join(' Â· '));
      info.append(element('strong', grant.jobName), element('p', grant.purpose),
        element('p', (grant.service==='google'?'Google account':grant.service==='gmail'?'Gmail':'Calendar') + ' · ' + grant.account + (grant.service==='google'?'':' · '+grant.permissions.join(', '))),
        element('p', grant.service==='google'?'Jarvis can use this Google account for the job until the approval expires.':'Job ' + grant.jobId), element('p', grant.instructions),
        element('p', destination), element('p', grant.status +
          (grant.expiresAt ? ' Â· expires ' + new Date(grant.expiresAt).toLocaleString() : '')));
      card.append(info);
      if(grant.status!=='revoked'){
        const label=element('label','Grant duration in days ');
        const duration=element('input');
        duration.type='number';duration.min='1';duration.step='1';duration.value='7';label.append(duration);
        card.append(label);
        for(const [action,caption] of [['approve',grant.status==='active'?'Renew':'Approve'],['revoke','Revoke']]){
          const button=element('button',caption);
          button.type='button';button.disabled=pending||!ready();
          button.addEventListener('click',()=>{
            if(action==='approve' && (!duration.reportValidity() || !Number.isSafeInteger(duration.valueAsNumber)))return;
            const decision={id:grant.id,commitment:grant.commitment,sequence:grant.sequence,action};
            if(action==='approve')decision.expiresAt=Date.now()+duration.valueAsNumber*86400000;
            void perform(async()=>{await call('POST','/schedule-grants',decision);return action==='approve'?'Scheduled access approved.':'Scheduled access revoked.';});
          });
          card.append(button);
        }
      }
      list.append(card);
    }
    for (const row of snapshot?.connections ?? []) {
      const card = element('article', '', 'connection-row');
      const info = element('div');
      info.append(element('strong', row.label || 'Account connection'), element('p', labelStatus(row.status), 'hint'));
      const disconnected = row.status === 'disconnected';
      const remove = element('button', disconnected ? 'Remove' : 'Disconnect');
      remove.type = 'button';
      remove.disabled = pending || !ready();
      remove.addEventListener('click', () => {
        const label = row.label || row.account || 'this account';
        const question = disconnected ? 'Remove “' + label + '” and its saved routing settings from Hardy Home?' : row.kind==='google'
          ? 'Revoke Hardy Home’s Google access for ' + row.account + '? This revokes shared access for Gmail, Calendar and Google Health on this account.'
          : 'Disconnect “' + label + '” from Jarvis?';
        if (!confirm(question)) return;
        void perform(async () => {
          await call('DELETE', (row.scopes?.includes('website:publish') ? '/website/' : '/') + encodeURIComponent(row.id), { operationId: operation(), ...(disconnected ? { action: 'removeDisconnected' } : {}) });
          return disconnected ? 'Connection removed.' : 'Account disconnected.';
        });
      });
      card.append(info);
      if(row.kind==='google'){
        if (row.account) info.append(element('p', row.account, 'hint'));
        if (row.preset==='google_account') {
          const granted=Object.entries(row.permissions ?? {}).filter(([,level])=>level!=='off')
            .map(([service,level])=>(service==='gmail'?'Gmail':service==='health'?'Google Health':'Calendar')+' · '+(service==='health'?({read:'Steps and devices',tracker:'Tracker data',write:'Tracker data and manual entries'})[level]:(level==='write'?'Read and write':'Read only')));
          info.append(element('p',granted.join(' / ') || 'Google account connected', 'hint'));
          const scopeDetails=element('details');scopeDetails.append(element('summary','Permissions reported by Google'));
          for (const scope of row.scopes ?? []) scopeDetails.append(element('p',scope.replace('https://www.googleapis.com/auth/',''),'hint'));
          info.append(scopeDetails);
          const manage=element('a','Manage permissions at Google'); manage.href='https://myaccount.google.com/connections'; manage.target='_blank'; manage.rel='noopener noreferrer'; info.append(manage);
          if (!disconnected) {
            const edit=element('button','Edit connection');
            edit.type='button'; edit.disabled=pending || !ready();
            edit.addEventListener('click',()=>{
              clearGoogleFlow(); resetGoogleEditor(); editingGoogle=row.id;
              googleLabel.value=row.label; email.value=row.account; email.readOnly=true;
              googleForm.parentElement.open=true;
              googleForm.parentElement.querySelector('summary').textContent='Edit Google account';
              googleStart.textContent='Save changes'; cancelGoogle.hidden=false;
              googleLabel.focus();
            });
            card.append(edit);
            if(['read','tracker','write'].includes(row.permissions?.health))info.append(healthPanel());
          }
        } else info.append(element('p','Previous single-service connection','hint'));
      }
      if (row.kind==='password' && row.status==='connected') card.append(connectionEditor(row));
      card.append(remove);
      list.append(card);
    }
    for (const row of snapshot?.destinations ?? []) {
      if (row.status === 'disconnected') continue;
      const editor = element('details');
      editor.append(element('summary', 'Routing and sharing · ' + row.label + ' · ' + row.target));
      function input(label, value, type = 'text') {
        const wrapper = element('label', label + ' ');
        const control = element('input');
        control.type = type;
        if (type === 'checkbox') control.checked = value;
        else control.value = value;
        wrapper.append(control); editor.append(wrapper); return control;
      }
      const target = input('Destination', row.target);
      target.readOnly = row.service !== 'calendar' || row.preset.startsWith('household_calendar_');
      if (!target.readOnly) editor.append(element('p','Enter a different calendar ID to configure a separate calendar on this account.','hint'));
      const aliases = input('Names (comma separated)', row.aliases.join(', '));
      const purpose = input('Purpose', row.purpose);
      const read = row.service === 'calendar' && input('Household can read', row.familyRead, 'checkbox');
      const write = row.service === 'calendar' && input('Household can edit', row.familyWrite, 'checkbox');
      if (write) write.disabled = row.access !== 'write';
      const joint = row.service === 'bank' && input('Additional joint owners (profile IDs, comma separated)',row.jointOwners.join(', '));
      const save = element('button','Save destination');
      save.disabled = pending || !ready();
      const split = value => value.split(',').map(piece=>piece.trim()).filter(Boolean);
      save.addEventListener('click',()=>void perform(async()=>{
        await call('POST','/destination',{sourceId:row.sourceId,target:target.value.trim(),aliases:split(aliases.value),purpose:purpose.value.trim(),
          familyRead:Boolean(read && read.checked),familyWrite:Boolean(write && write.checked),jointOwners:joint ? split(joint.value) : []});
        return 'Destination saved.';
      }));
      editor.append(save); list.append(editor);
    }
    for (const bank of snapshot?.plaid?.production?.connections ?? []) {
      const card = element('article', '', 'connection-row');
      const info = element('div');
      info.append(element('strong', bank.label), element('p', labelStatus(bank.status), 'hint'));
      for (const account of bank.accounts) info.append(element('p', account.name + (account.mask ? ' · ••' + account.mask : ''), 'hint'));
      card.append(info);
      if (bank.status !== 'disconnected') {
        card.append(connectionEditor(bank,true));
        const reconnect = element('button', 'Reconnect');
        reconnect.disabled = pending || !ready();
        reconnect.addEventListener('click', () => void perform(() => beginBank(bank.id)));
        const remove = element('button', 'Disconnect');
        remove.disabled = pending || !ready();
        remove.addEventListener('click', () => {
          if (!confirm('Disconnect this bank from Plaid?')) return;
          void perform(async () => {
            await call('POST', '/plaid/disconnect', { connectionId: bank.id });
            return 'Bank disconnected.';
          });
        });
        card.append(reconnect, remove);
      }
      list.append(card);
    }
    if (!snapshot?.connections?.length && !snapshot?.plaid?.production?.connections?.length) list.append(element('p', 'No account connections yet.', 'hint'));
  }
  function connectionEditor(row,bank=false) {
    const details=element('details');
    details.append(element('summary','Edit connection'));
    const form=element('form');
    function input(label,value,secret=false) {
      const caption=element('label',label), box=element('input');
      box.type=secret?'password':'text'; box.value=value; box.required=!secret;
      box.autocomplete=secret?'new-password':'off'; caption.append(box); form.append(caption); return box;
    }
    const label=input('Connection label',row.label);
    const website=row.scopes?.includes('website:publish');
    const username=!bank && !website ? input('Username',row.account) : null;
    const secret=!bank ? input(website?'Replacement publishing token (optional)':'Replacement password (optional)','',true) : null;
    let share;
    if (website) {
      const caption=element('label','Share with family'); share=element('input');
      share.type='checkbox'; share.checked=row.scopes.includes('website:family'); caption.prepend(share); form.append(caption);
    }
    const save=element('button','Save changes'); save.type='submit'; save.disabled=pending || !ready(); form.append(save);
    form.addEventListener('submit',event=>{
      event.preventDefault();
      const body={label:label.value.trim()};
      if (username) body.username=username.value;
      if (share) body.shareWithFamily=share.checked;
      if (secret?.value) {body[website?'token':'password']=secret.value;secret.value='';}
      void perform(async()=>{
        if (bank) await call('POST','/plaid/edit',{...body,connectionId:row.id});
        else await call('PATCH',(website?'/website/':'/')+encodeURIComponent(row.id),body);
        return 'Connection updated.';
      });
    });
    details.append(form); return details;
  }
  function labelStatus(value) {
    return ({ connected: 'Connected', ready: 'Connected', active: 'Connected', disconnected: 'Disconnected',
      unknown: 'Needs verification', needs_reauthorization: 'Reconnect this account', needs_attention: 'Needs attention', reconnect: 'Reconnect this account', expired: 'Authorization expired',
      error: 'Needs attention', pending: 'Waiting for authorization' })[value] ?? 'Connection saved';
  }
  function healthPanel(){
    const panel=element('section', '', 'health-panel');
    const result=element('div');result.setAttribute('aria-live','polite');
    const controls=element('div','','inline-actions');
    for(const days of [7,30]){
      const show=element('button','View '+days+' days');
      show.type='button';
      show.addEventListener('click',async()=>{
        const signed=device;
        if(!signed || !panel.isConnected)return;
        for(const button of controls.children)button.disabled=true;
        result.textContent='Reading Google Health…';
        try{
          const data=await call('POST','/google/health',{metric:'overview',days});
          if(signed!==device || !panel.isConnected)return;
          result.replaceChildren();
          if(data.stepsError)result.append(element('p','Steps unavailable. Check activity access.'));
          else {
            const values=new Map(data.days.map(row=>[row.date,row.count]));
            const peak=Math.max(1,...values.values());
            const start=Date.parse(data.range.startDate+'T00:00:00Z');
            result.append(element('strong',data.countSum==null?'No step data':data.countSum.toLocaleString()+' steps'),
              element('p',values.size+' of '+days+' days reported · Google wearables · '+data.range.timeZone,'hint'));
            for(let i=0;i<days;i++){
              const date=new Date(start+i*86400000).toISOString().slice(0,10);
              const count=values.get(date);
              const line=element('div','','health-day');
              const bar=element('progress');bar.max=peak;bar.value=count??0;bar.setAttribute('aria-hidden','true');
              line.append(element('time',date),bar,element('span',count==null?'No data':count.toLocaleString()));
              result.append(line);
            }
          }
          if(data.devicesError)result.append(element('p','Sync time unavailable. Check device settings access.'));
          else if(!data.devices?.length)result.append(element('p','No paired devices reported.'));
          else for(const watch of data.devices)result.append(element('p',(watch.model||'Device')+' · '+(watch.lastSyncTime?'Last sync '+new Date(watch.lastSyncTime).toLocaleString():'Sync time unknown')));
        }catch(error){result.textContent=error.safeMessage||'Could not load Fitbit data. Check the Google connection.';}
        finally {for(const button of controls.children)button.disabled=false;}
      });
      controls.append(show);
    }
    panel.append(element('strong','Fitbit steps & sync'),controls,result);
    return panel;
  }
  async function call(method, suffix = '', body) {
    return connectionRequest(device, method, '/v1/connections' + suffix, body);
  }
  async function load() {
    const current = generation;
    const [result, ledger] = await Promise.all([call('GET'),call('GET','/schedule-grants').catch(()=>null)]);
    if (current !== generation) return;
    snapshot = {...result,grants:ledger?.grants ?? [], grantsUnavailable:!ledger};
    bankFlow = result.plaid?.production?.flowId;
    if (!bankFlow) clearBankFlow();
    if (!redirect.value) redirect.value = result.google?.redirectUri || defaultGoogleRedirect();
    renderRedirectHint();
    if (!ready()) clearSecrets();
    status.textContent = !ready()
      ? 'Secure account setup is unavailable until the protected connection service passes its isolation check.'
      : flow ? googleNextStep() : 'Connections are ready.';
    render();
  }
  async function perform(action) {
    if (!eligible || pending || !ready()) return;
    const current = generation;
    pending = true;
    status.textContent = 'Saving the connection…';
    render();
    try {
      const message = await action();
      if (current !== generation) return;
      await load();
      if (current === generation && ready()) status.textContent = message || 'Connection updated.';
    } catch (error) {
      if (current !== generation) return;
      clearSecrets();
      if (error.safeMessage) {
        if (restartGoogleFailures.has(error.code)) clearGoogleFlow();
        if (error.code === 'plaid_link_expired') clearBankFlow();
        if (['credentials_https_required', 'credential_isolation_unavailable'].includes(error.code)) snapshot = undefined;
        status.textContent = error.safeMessage + ' Secret fields have been cleared.';
      } else if ([401, 403].includes(error.status)) {
        snapshot = undefined;
        reset();
        status.textContent = 'Reconnect this browser with your personal household profile.';
      } else status.textContent = 'The request could not be confirmed. Refresh connection status before trying again. Secret fields have been cleared.';
    } finally {
      if (current === generation) { pending = false; render(); }
    }
  }

  const vaultForm = section('Set up Bitwarden');
  const vaultNote = element('p', '', 'hint');
  vaultForm.append(vaultNote);
  const organization = field(vaultForm, 'Organization ID', 'organizationId', { maximum: 100 });
  const project = field(vaultForm, 'Secrets Manager project ID', 'projectId', { maximum: 100 });
  const token = field(vaultForm, 'Machine account access token', 'accessToken', { secret: true, maximum: 8192 });
  submit(vaultForm, 'Connect Bitwarden', async () => {
    const body = { operationId: operation(), organizationId: organization.value.trim(), projectId: project.value.trim(), accessToken: token.value };
    token.value = '';
    await call('POST', '/bitwarden', body);
    return 'Bitwarden connection saved.';
  }, false);

  const websiteForm = section('Website publishing');
  const provider = document.createElement('select');
  for (const [value, name] of [['github','GitHub'],['cloudflare','Cloudflare Pages']]) {
    const option = element('option', name); option.value = value; provider.append(option);
  }
  const providerLabel = element('label', 'Publishing provider'); providerLabel.append(provider); websiteForm.append(providerLabel);
  const websiteLabel = field(websiteForm, 'Connection name', 'websiteLabel', {maximum:120});
  const websiteAccount = field(websiteForm, 'GitHub username or Cloudflare account ID', 'websiteAccount', {maximum:128});
  const websiteToken = field(websiteForm, 'Provider API token', 'websiteToken', {secret:true, maximum:16384});
  const share = document.createElement('input'); share.type = 'checkbox';
  const shareLabel = element('label', 'Share this publishing connection with the household'); shareLabel.prepend(share); websiteForm.append(shareLabel);
  const websiteSave = submit(websiteForm, 'Connect publisher', async () => {
    const body={operationId:operation(),label:websiteLabel.value.trim(),account:websiteAccount.value.trim(),
      provider:provider.value,token:websiteToken.value,shareWithFamily:share.checked};
    websiteToken.value='';
    await call('POST','/website',body);
    share.checked=false; websiteLabel.value=websiteAccount.value='';
    return 'Website publishing connection saved.';
  });
  const passwordForm = section('Add a username and password');
  const passwordLabel = field(passwordForm, 'Connection label', 'passwordLabel', { maximum: 120, hint: 'Use a name Jarvis can recognize, such as House account.' });
  const origin = field(passwordForm, 'Account website', 'origin', { type: 'url', maximum: 500, hint: 'Enter the HTTPS website this account belongs to.' });
  const username = field(passwordForm, 'Username or email', 'username', { maximum: 320 });
  const password = field(passwordForm, 'Password', 'password', { secret: true, maximum: 8192 });
  const passwordSave = submit(passwordForm, 'Save account in Bitwarden', async () => {
    const url = new URL(origin.value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('account_origin');
    const body = { operationId: operation(), label: passwordLabel.value.trim(), username: username.value,
      password: password.value, origin: url.origin };
    password.value = username.value = '';
    await call('POST', '/password', body);
    passwordLabel.value = origin.value = '';
    return 'Account saved in Bitwarden.';
  });

  const googleConfig = section('Set up Google authorization');
  const googleNote = element('p', '', 'hint');
  googleConfig.append(googleNote);
  const clientId = field(googleConfig, 'Google OAuth client ID', 'clientId', { maximum: 1024 });
  const clientSecret = field(googleConfig, 'Google OAuth client secret', 'clientSecret', { secret: true, maximum: 2048 });
  const redirect = field(googleConfig, 'Authorized redirect URI', 'redirectUri', { type: 'url', maximum: 1024 });
  const redirectHint = element('p', '', 'hint');
  googleConfig.append(redirectHint);
  function renderRedirectHint() {
    redirectHint.textContent = redirect.value.startsWith('http://localhost:')
      ? 'For a household IP address, register this loopback return URL in Google. After sign-in, the browser may show an unavailable page. Return here and enter the complete browser address in the private Google return URL field.'
      : 'Register this exact HTTPS return URL in Google. An allowed DNS address can complete the connection automatically.';
  }
  redirect.addEventListener('input', renderRedirectHint);
  const googleSave = submit(googleConfig, 'Save Google setup', async () => {
    const body = { operationId: operation(), clientId: clientId.value.trim(), clientSecret: clientSecret.value.trim(), redirectUri: redirect.value.trim() };
    clientSecret.value = '';
    await call('POST', '/google/config', body);
    clientId.value = redirect.value = '';
    return 'Google authorization setup saved.';
  });

  const googleForm = section('Connect a Google account');
  const googleLabel = field(googleForm, 'Connection label', 'googleLabel', { maximum: 120 });
  const email = field(googleForm, 'Google account email', 'expectedEmail', { type: 'email', maximum: 320 });
  let editingGoogle;
  const services={};
  for (const [service,name,write] of [['gmail','Gmail','Manage inbox and drafts'],['calendar','Calendar','Read and write'],['health','Google Health (Fitbit)','All tracker data and manual entries']]) {
    const caption=element('label',name), select=document.createElement('select');
    select.name=service;
    select.append(new Option('No additional permission','off'));
    select.append(new Option(service==='health'?'Steps and devices':'Read only','read'));
    if(service==='health')select.append(new Option('All tracker data','tracker'));
    select.append(new Option(write,'write'));
    caption.append(select); googleForm.append(caption); services[service]=select;
  }
  googleForm.append(element('p','Use your tracker’s Google account. Basic access shows steps and last sync. All tracker data lets Jarvis answer questions about workouts and GPS routes, sleep, mindfulness, heart rate, ECG, rhythm alerts, oxygen and other measurements. Optional manual access also lets Jarvis log workouts, sleep and body measurements and edit or delete entries added by Hardy Home. Access is saved for future requests. Asking in Main shares your answer with the household.','hint'));
  const googleStart = submit(googleForm, 'Start Google authorization', async () => {
    const permissions=Object.fromEntries(Object.entries(services).map(([key,select])=>[key,select.value]));
    return beginGoogle(googleLabel.value.trim(),email.value.trim(),permissions,editingGoogle);
  });
  const cancelGoogle=element('button','Cancel edit');cancelGoogle.type='button';cancelGoogle.hidden=true;
  cancelGoogle.addEventListener('click',()=>{clearGoogleFlow();resetGoogleEditor();});googleForm.append(cancelGoogle);
  function resetGoogleEditor() {
    editingGoogle=undefined;email.readOnly=false;googleLabel.value=email.value='';
    for(const select of Object.values(services))select.value='off';
    cancelGoogle.hidden=true;googleStart.textContent='Start Google authorization';
    googleForm.parentElement.querySelector('summary').textContent='Connect a Google account';
  }
  async function beginGoogle(label,expectedEmail,permissions,connectionId){
    const result = await call('POST', '/google/start', { operationId: operation(), label, expectedEmail, permissions,...(connectionId?{connectionId}:{}) });
    if(result.updated){resetGoogleEditor();return 'Google account updated.';}
    const target = new URL(result.authorizationUrl);
    if (target.protocol !== 'https:' || target.hostname !== 'accounts.google.com' || target.username || target.password || !result.flowId) throw new Error('authorization_url');
    flow = result.flowId;
    authorization.href = target.href;
    authorization.hidden = callbackForm.hidden = false;
    resetGoogleEditor();
    return (snapshot?.google?.redirectUri || redirect.value || defaultGoogleRedirect()).startsWith('http:')
      ? 'Open Google to approve access. Then paste the complete return URL below and choose Finish Google connection.'
      : 'Open Google to approve access. Return here and refresh to check the connection.';
  }
  const authorization = element('a', 'Open Google authorization', 'connection-authorize');
  authorization.target = '_blank';
  authorization.rel = 'noopener noreferrer';
  authorization.referrerPolicy = 'no-referrer';
  authorization.hidden = true;
  googleForm.after(authorization);

  const callbackForm = document.createElement('form');
  callbackForm.autocomplete = 'off';
  callbackForm.hidden = true;
  const callback = field(callbackForm, 'Google return URL', 'callbackUrl', { secret: true, maximum: 8192,
    hint: 'After approving in Google, enter the complete return URL. It is used once to finish this connection.' });
  const callbackSave = submit(callbackForm, 'Finish Google connection', async () => {
    const body = { flowId: flow, callbackUrl: callback.value };
    callback.value = '';
    await call('POST', '/google/complete', body);
    clearGoogleFlow();
    return 'Google account connected.';
  });
  authorization.after(callbackForm);

  const bankSetup = section('Plaid setup');
  const bankClient = field(bankSetup, 'Plaid client ID', 'plaidClientId', { secret: true, maximum: 256 });
  const bankSecret = field(bankSetup, 'Plaid Production secret', 'plaidSecret', { secret: true, maximum: 512 });
  const bankSave = submit(bankSetup, 'Save Plaid setup', async () => {
    const body = { clientId: bankClient.value.trim(), secret: bankSecret.value.trim() };
    bankClient.value = bankSecret.value = '';
    await call('POST', '/plaid/config', body);
    return 'Plaid setup saved in Bitwarden.';
  });
  const bankConnect = section('Connect bank');
  const bankNote = element('p', '', 'hint');
  bankConnect.append(bankNote);
  const bankStart = submit(bankConnect, 'Start bank sign-in', async () => beginBank());
  const bankAuthorization = element('a', 'Open Plaid sign-in', 'connection-authorize');
  bankAuthorization.target = '_blank';
  bankAuthorization.rel = 'noopener noreferrer';
  bankAuthorization.referrerPolicy = 'no-referrer';
  bankAuthorization.hidden = true;
  bankConnect.append(bankAuthorization);
  const finishBank = element('button', 'Check bank connection');
  finishBank.type = 'button';
  finishBank.hidden = true;
  bankConnect.append(finishBank);
  finishBank.addEventListener('click', () => void perform(checkBank));
  function clearBankFlow() {
    bankFlow = undefined;
    bankAuthorization.removeAttribute('href');
  }
  async function beginBank(connectionId) {
    const result = await call('POST', '/plaid/start', { operationId: operation(), ...(connectionId ? { connectionId } : {}) });
    const url = new URL(result.authorizationUrl);
    if (url.origin !== 'https://secure.plaid.com' || url.username || url.password || !url.pathname.startsWith('/hl/'))
      throw new Error('authorization_url');
    bankFlow = result.flowId;
    bankAuthorization.href = url.href;
    bankConnect.parentElement.open = true;
    return 'Open Plaid to sign in and choose which accounts to share.';
  }
  async function checkBank() {
    const result = await call('POST', '/plaid/complete', { flowId: bankFlow });
    if (result.status === 'waiting') return 'Waiting for Plaid. Finish in the browser, then check again.';
    clearBankFlow();
    return result.status === 'connected' ? 'Bank connected.' : 'Bank sign-in ended. Start again if you want to connect.';
  }
  launcher.addEventListener('click', () => {
    if (!eligible) return;
    snapshot = undefined;
    render();
    status.textContent = 'Checking the protected connection service…';
    dialog.showModal();
    void load().catch(() => { status.textContent = 'Connections are unavailable. Check your enrollment and secure connection.'; render(); });
  });
  refresh.addEventListener('click', () => {
    if (pending) return;
    snapshot = undefined;
    clearSecrets();
    render();
    status.textContent = 'Checking connection status…';
    void load().catch(() => { status.textContent = 'Could not refresh connections.'; render(); });
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', reset);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearSecrets();
    else if (eligible && dialog.open && bankFlow && !pending) void perform(checkBank);
    else if (eligible && dialog.open && flow && !pending) {
      void load().catch(() => { status.textContent = 'Could not refresh connections.'; });
    }
  });
  window.addEventListener('pagehide', reset);
  return {
    connect(identity, profile) {
      generation++;
      device = identity;
      eligible = !!identity && (profile?.capabilities?.includes('chat') ||
        (profile?.role === 'admin' && profile.capabilities?.includes('manageAccess')));
      share.checked=false;
      launcher.hidden = !eligible;
      snapshot = undefined;
      pending = false;
      reset();
      render();
    },
    disconnect() {
      generation++;
      device = undefined;
      eligible = pending = false;
      snapshot = undefined;
      launcher.hidden = true;
      if (dialog.open) dialog.close();
      reset();
      render();
    },
  };
}
