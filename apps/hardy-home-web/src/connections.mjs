import { createDeviceSigner } from './signing.mjs';

function defaultGoogleRedirect() {
  const host = location.hostname.toLowerCase();
  const local = host === 'localhost' || host.endsWith('.localhost') || host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || !host.includes('.');
  return local ? 'http://localhost:8787/oauth2/callback' : location.origin + '/v1/connections/google/callback';
}
const connectionPath = /^\/v1\/connections(?:\/(?:bitwarden|password|destination|google\/(?:config|start|complete|read-only)|plaid\/(?:config|start|complete|disconnect)|connection-[a-f0-9-]+))?$/;
const sign = createDeviceSigner(path => connectionPath.test(path), 'connection_path');
const failures = {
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
  google_scope_not_granted: 'Google did not grant the requested access. Start authorization again.',
  google_scope_exceeds_request: 'Google returned permissions beyond this request. Start authorization again.',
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
  'google_scope_exceeds_request',
  'google_scope_not_granted',
  'google_account_mismatch',
]);
const presets = [
  ['gmail_read', 'Gmail — read only'],
  ['calendar_read', 'Calendar — read only'],
  ['calendar_manage', 'Calendar — read and write'],
];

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
    passwordSave.disabled = pending || !ready() || !snapshot?.vault?.configured;
    googleSave.disabled = pending || !ready() || !snapshot?.vault?.configured;
    googleStart.disabled = pending || !ready() || !snapshot?.vault?.configured || !snapshot?.google?.configured;
    callbackSave.disabled = pending || !ready() || !flow;
    const bank = snapshot?.plaid?.production;
    bankSetup.parentElement.hidden = bankConnect.parentElement.hidden = !bank;
    if (bankFlow || bank?.pendingLabel) bankConnect.parentElement.open = true;
    bankSave.disabled = pending || !ready() || !snapshot?.vault?.configured;
    bankStart.disabled = pending || !ready() || !bank?.configured;
    finishBank.disabled = pending || !ready() || !bankFlow;
    bankNote.textContent = bank?.pendingLabel
      ? 'Ready to connect ' + bank.pendingLabel + '.' : 'Link a bank to read balances and transactions.';
    finishBank.hidden = !bankFlow;
    bankAuthorization.hidden = !bankAuthorization.hasAttribute('href');
    vaultNote.textContent = snapshot?.vault?.configured ? 'Bitwarden is connected. Account credentials can now be saved in its configured project.' : 'Connect a Bitwarden machine account before adding account credentials.';
    googleNote.textContent = snapshot?.google?.configured ? 'Google authorization is configured.' : 'Create an OAuth web client in your Google Cloud project and enter its client details below.';
    list.replaceChildren();
    for (const row of snapshot?.connections ?? []) {
      const card = element('article', '', 'connection-row');
      const info = element('div');
      info.append(element('strong', row.label || 'Account connection'), element('p', labelStatus(row.status), 'hint'));
      const remove = element('button', 'Disconnect');
      remove.type = 'button';
      remove.disabled = pending || !ready();
      remove.addEventListener('click', () => {
        if (!confirm('Disconnect this account from Jarvis?')) return;
        void perform(async () => {
          await call('DELETE', '/' + encodeURIComponent(row.id), { operationId: operation() });
          return 'Account disconnected.';
        });
      });
      card.append(info);
      if(row.kind==='google'){
        const service=row.service??(row.preset?.startsWith('gmail_')?'gmail':'calendar');
        info.append(element('p',(service==='gmail'?'Gmail':'Calendar')+' · '+(service==='calendar'&&row.access==='write'?'Read and write':'Read only'),'hint'));
        if(row.account&&row.status==='connected'&&(service==='calendar'||row.preset==='gmail_manage')){
          const access=element('button',row.access==='write'||row.preset==='gmail_manage'?'Use read only':'Enable write access');access.type='button';access.disabled=pending||!ready();
          access.addEventListener('click',()=>void perform(async()=>{
            if(row.access==='write'||row.preset==='gmail_manage'){await call('POST','/google/read-only',{connectionId:row.id,operationId:operation()});return 'HardyAI now has read-only access to this connection.';}
            return beginGoogle(row.label,row.account,'calendar_manage',row.id);
          }));card.append(access);
        }
      }
      card.append(remove);
      list.append(card);
    }
    for (const row of snapshot?.destinations ?? []) {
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
  function labelStatus(value) {
    return ({ connected: 'Connected', ready: 'Connected', active: 'Connected', disconnected: 'Disconnected',
      unknown: 'Needs verification', needs_reauthorization: 'Reconnect this account', needs_attention: 'Needs attention', reconnect: 'Reconnect this account', expired: 'Authorization expired',
      error: 'Needs attention', pending: 'Waiting for authorization' })[value] ?? 'Connection saved';
  }
  async function call(method, suffix = '', body) {
    return connectionRequest(device, method, '/v1/connections' + suffix, body);
  }
  async function load() {
    const current = generation;
    const result = await call('GET');
    if (current !== generation) return;
    snapshot = result;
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
        status.textContent = 'Only the household owner can manage account connections.';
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
  const scopeLabel = element('label', 'Allowed access');
  scopeLabel.htmlFor = 'connection-preset';
  const preset = document.createElement('select');
  preset.id = 'connection-preset';
  for (const [value, text] of presets) preset.append(new Option(text, value));
  googleForm.append(scopeLabel, preset, element('p', 'Google shows the requested permissions before you approve access.', 'hint'));
  const googleStart = submit(googleForm, 'Start Google authorization', async () => {
    return beginGoogle(googleLabel.value.trim(),email.value.trim(),preset.value);
  });
  async function beginGoogle(label,expectedEmail,requestedPreset,connectionId){
    const result = await call('POST', '/google/start', { operationId: operation(), label, expectedEmail, preset:requestedPreset,...(connectionId?{connectionId}:{}) });
    const target = new URL(result.authorizationUrl);
    if (target.protocol !== 'https:' || target.hostname !== 'accounts.google.com' || target.username || target.password || !result.flowId) throw new Error('authorization_url');
    flow = result.flowId;
    authorization.href = target.href;
    authorization.hidden = callbackForm.hidden = false;
    googleLabel.value = email.value = '';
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
    void load().catch(() => { status.textContent = 'Connections are unavailable. Check your owner access and secure connection.'; render(); });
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
      eligible = profile?.role === 'admin' && profile.capabilities?.includes('manageAccess');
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
