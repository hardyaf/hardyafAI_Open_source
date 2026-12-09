import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerSystemPrompt} from '../src/platform/owner-system-prompt.ts';
test('owner guidance fits a small context without prescribed recovery workflows',()=>{
 assert(ownerSystemPrompt.length<4500);
 assert.match(ownerSystemPrompt,/suggestions, not mandatory flows/);
 assert.match(ownerSystemPrompt,/Protected services supply credentials/);
 assert.match(ownerSystemPrompt,/uncertain external write/);
 assert.match(ownerSystemPrompt,/sessions_spawn/i);
 assert.match(ownerSystemPrompt,/call the returned ID with dispatch_action/);
});
