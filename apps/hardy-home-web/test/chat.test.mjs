import test from 'node:test';
import assert from 'node:assert/strict';
import {canStartHouseholdConversation, LocalTimeline, requiresPrivateConversation} from '../src/chat.mjs';
import {totalMinor} from '../src/receipts.mjs';
import {safeLink} from '../src/markdown.mjs';
const entry=(id,text,baseline=[])=>({id:'chat',resource:'messages',operationId:id,body:{text},messageBaseline:baseline,displayTime:'2026-11-28T12:00:00Z'});
test('an uncertain retry does not recreate the echo already matched to canonical history',()=>{
 const timeline=new LocalTimeline(),sent=entry('submission-one','Repeated prompt');timeline.add(sent);
 const history=[{id:'canonical-one',role:'user',text:'Repeated prompt'}];assert.equal(timeline.merge('chat',history).length,1);
 timeline.add(sent);assert.equal(timeline.merge('chat',history).length,1);
 timeline.add(entry('submission-two','Repeated prompt',['canonical-one']));assert.equal(timeline.merge('chat',history).length,2);
 assert.equal(timeline.merge('chat',[...history,{id:'canonical-two',role:'user',text:'Repeated prompt'}]).length,2);
});
test('a private echo cannot appear in another chat and clearing enrollment discards it',()=>{
 const timeline=new LocalTimeline();timeline.add(entry('submission','Private prompt'));assert.deepEqual(timeline.merge('household',[]),[]);timeline.clear();assert.deepEqual(timeline.merge('chat',[]),[]);
});
test('household chat defaults are available only to profiles eligible for household conversations', () => {
  const capabilities = ['chat', 'viewHouseholdStatus'];
  assert.equal(canStartHouseholdConversation({role: 'admin', capabilities}), true);
  assert.equal(canStartHouseholdConversation({role: 'adult', capabilities}), true);
  assert.equal(canStartHouseholdConversation({role: 'child', capabilities}), true);
  assert.equal(canStartHouseholdConversation({role: 'adult', capabilities: ['chat']}), false);
  assert.equal(canStartHouseholdConversation(undefined), false);
});
test('only brain dump and diagnostic modes require a private conversation', () => {
  assert.equal(requiresPrivateConversation('brain_dump'), true);
  assert.equal(requiresPrivateConversation('diagnostic'), true);
  assert.equal(requiresPrivateConversation('task'), false);
  assert.equal(requiresPrivateConversation('conversation'), false);
});
test('receipt totals preserve exact minor units and refuse unsupported precision',()=>{
 assert.equal(totalMinor('12.34'),1234);assert.equal(totalMinor('-0.01'),-1);assert.equal(totalMinor('100.1'),10010);assert.equal(totalMinor('1.234'),null);assert.equal(totalMinor('NaN'),null);
});
test('chat links support normal web/email destinations without executable/local schemes',()=>{
 assert.equal(safeLink('https://example.com/path'),'https://example.com/path');assert.equal(safeLink('mailto:person@example.com'),'mailto:person@example.com');assert.equal(safeLink('javascript:alert(1)'),null);assert.equal(safeLink('file:///private'),null);
});
