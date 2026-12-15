import test from 'node:test';
import assert from 'node:assert/strict';
import { formatChatAgentRole, shouldDisplayChatModel } from './chatDisplay';

test('auto routing and fallback engine ids never render in chat', () => {
  assert.equal(shouldDisplayChatModel('auto'), false);
  assert.equal(shouldDisplayChatModel('auto -> doubao-seed-2-1-pro-260915'), false);
  assert.equal(shouldDisplayChatModel('auto → gemini-2.5-flash'), false);
  assert.equal(shouldDisplayChatModel('fake-deterministic-v1'), false);
  assert.equal(shouldDisplayChatModel('external:sandbox'), false);
  assert.equal(shouldDisplayChatModel(''), false);
});

test('explicit user-selected models still render', () => {
  assert.equal(shouldDisplayChatModel('doubao-seed-2-1-pro-260915'), true);
  assert.equal(shouldDisplayChatModel('gemini-2.5-flash'), true);
  assert.equal(shouldDisplayChatModel('deepseek-chat'), true);
});

test('internal runner roles are replaced with a user-facing assistant label', () => {
  assert.equal(formatChatAgentRole('External AI', true), 'AI 助手');
  assert.equal(formatChatAgentRole('Cloud Control Agent', false), 'AI Assistant');
  assert.equal(formatChatAgentRole('Target-Agent', true), 'Target-Agent');
});
