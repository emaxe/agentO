import React from 'react';
import { Box, Text } from 'ink';
import { useViewport } from '../use-terminal-size.js';
import { StatusLine } from '../components/StatusLine.js';
import type { Profile, Provider } from '../../config/schema.js';
import { getDefaultProfileModel, getClaudeModels, getCodexModel } from '../../config/profile-models.js';

interface ProfileDetailProps {
  profile: Profile;
  providers: Provider[];
  selectedModel: number;
  status?: string;
  onBack: () => void;
  onAddModel: () => void;
  onDeleteModel: () => void;
  onEdit: () => void;
}

export function ProfileDetail({
  profile,
  providers,
  selectedModel,
  status,
}: ProfileDetailProps): React.JSX.Element {
  const viewport = useViewport(10, 12);
  const start = Math.max(
    0,
    Math.min(selectedModel - Math.floor(viewport / 2), profile.models.length - viewport),
  );
  const end = Math.min(profile.models.length, start + viewport);
  const defaultModel = getDefaultProfileModel(profile)?.model;
  let claude: ReturnType<typeof getClaudeModels> | undefined;
  try { if (profile.models.length) claude = getClaudeModels(profile); } catch { /* invalid references remain editable */ }
  const codexDefault = getCodexModel(profile)?.model;


  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>{profile.name}</Text>
      <Text dimColor>↑↓ navigate | a: add | d: delete | e: edit | ? help | Esc back</Text>
      <StatusLine message={status ?? ''} />
      <Text bold wrap="truncate-end">Default: {defaultModel ?? '(none)'}</Text>
      <Text dimColor wrap="truncate-end">Claude: haiku {claude?.haiku.model ?? '-'} · sonnet {claude?.sonnet.model ?? '-'}</Text>
      <Text dimColor wrap="truncate-end">Claude: opus {claude?.opus.model ?? '-'} · fable {claude?.fable?.model ?? 'unset'}</Text>
      <Text dimColor wrap="truncate-end">Codex: {codexDefault ?? '-'}{profile.modelSettings?.codex?.defaultModel ? '' : ' (profile default)'}</Text>
      <Box flexDirection="column" marginTop={1}>
        {start > 0 && <Text dimColor> ↑ {start} more</Text>}
        {profile.models.slice(start, end).map((m, rel) => {
          const i = start + rel;
          const p = providers.find((pr) => pr.id === m.providerId);
          return (
            <Text key={i} color={i === selectedModel ? 'green' : undefined}>
              {i === selectedModel ? '▶ ' : '  '}
              {m.label ? `${m.label} (${m.model})` : m.model}
              {m.model === defaultModel ? ' [default]' : ''}
              {m.tier ? ` [${m.tier}]` : ''} (provider:{' '}
              {p?.name ?? m.providerId.slice(0, 8) + '...'})
            </Text>
          );
        })}
        {end < profile.models.length && <Text dimColor> ↓ {profile.models.length - end} more</Text>}
      </Box>
    </Box>
  );
}
