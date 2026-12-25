import React from 'react';
import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import type { ProviderType } from '../../config/schema.js';

export function ConnectionFieldValue({ field, type, focused, saving, showKey, value, onChange }: {
  field: 'type' | 'name' | 'apiKey' | 'baseUrl';
  type: ProviderType; focused: boolean; saving: boolean; showKey: boolean;
  value?: string; onChange?: (value: string) => void;
}) {
  if (field === 'type') return <Text>{focused ? '◀ ' : '  '}{type}{focused ? ' ▶' : ''}</Text>;
  return <TextInput mask={field === 'apiKey' && !showKey ? '*' : undefined}
    value={value ?? ''} onChange={onChange ?? (() => {})} focus={focused && !saving}
    showCursor={focused && !saving}
    placeholder={field !== 'baseUrl' ? '' : type === 'custom-api' ? '(required, e.g. https://api.example.com/v1)'
      : type === 'responses-compatible' ? '(required)' : type === 'openai-compatible' ? '(optional, default: https://api.openai.com/v1)' : '(optional)'} />;
}
export function ConnectionTypeHint({ type }: { type: ProviderType }) {
  return <Text dimColor>{type === 'openai-compatible' ? 'Chat Completions: messages in, generated text out.'
    : type === 'responses-compatible' ? 'Responses: OpenAI-style responses and tool calls.'
    : type === 'anthropic-compatible' ? 'Messages: Anthropic-compatible conversation API.'
    : type === 'custom-api' ? 'Choose the API formats supported by your endpoint below.'
    : 'Known service defaults; custom Base URL is optional.'}</Text>;
}
export function ConnectionModes({ modes, focused }: { modes: { openai: boolean; anthropic: boolean; responses: boolean }; focused: boolean }) {
  return <Box flexDirection="column" paddingLeft={4}>
    {(['openai','anthropic','responses'] as const).map(mode =>
      <Text key={mode} dimColor={!focused}><Text color={focused ? 'cyan' : undefined}>{focused ? '▶ ' : '  '}</Text>[{modes[mode] ? 'x' : ' '}] {mode}</Text>)}
  </Box>;
}
