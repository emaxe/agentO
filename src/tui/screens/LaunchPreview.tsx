import React from 'react';
import { Box, Text } from 'ink';
import { describePreviewLines, type LaunchPreview } from '../../launcher/preview.js';
import { ActionHints } from '../components/ActionHints.js';
import { ScrollableLines } from '../components/ScrollableLines.js';
import { useTerminalSize } from '../use-terminal-size.js';
import { summarizeLaunchPreview, type PreviewComparison } from '../preview-summary.js';

export function LaunchPreviewScreen({ preview, comparison, showDetails = false }: {
  preview: LaunchPreview | null;
  comparison?: PreviewComparison;
  showDetails?: boolean;
}) {
  const { columns, rows } = useTerminalSize();
  const width = Math.max(10, columns - 2);
  if (!preview) return <Box flexDirection="column" paddingX={1}>
    <Text bold>Launch Preview · Review → Launch</Text>
    <Text dimColor>Preparing preview...</Text>
    <ActionHints>Esc back</ActionHints>
  </Box>;

  const summary = summarizeLaunchPreview(preview, comparison ?? {
    kind: 'first', changes: [], message: 'Review required before launch.',
  });
  const compact = rows <= 20;
  const visibleChanges = summary.whatChanged.slice(0, compact ? 1 : rows >= 30 ? 3 : 2);
  const hiddenChanges = summary.whatChanged.length - visibleChanges.length;
  const blocked = Boolean(preview.conflict || (preview.backup.active && !preview.backup.stale));
  const lines: Array<{ text: string; warning?: boolean; error?: boolean; bold?: boolean }> = [
    { text: `Agent:    ${preview.agentLabel} · Profile:  ${preview.profileName}`, bold: true },
    { text: `Model:    ${preview.model} (${preview.providerName})`, bold: true },
    { text: `Mode:     ${preview.mode} · Connection: ${preview.connection ?? 'Direct'}` },
    { text: `Scope:    ${preview.scope} · Where: ${summary.where[0]}` },
    { text: `Directory: ${preview.cwd}` },
    { text: `After exit: ${preview.envOnly ? 'Environment only; nothing to restore' : preview.mode === 'child' ? 'Automatic config restore' : 'Manual restore · agento restore'}` },
  ];
  if (summary.touchesGlobalFiles) lines.push({text: `PROJECT SCOPE ALSO TOUCHES GLOBAL FILES (${summary.globalFiles.length}) · d details`, warning: true});
  if (blocked) lines.push({text: 'BLOCKED: active backup · open recovery before launch', error:true, bold:true});
  else if (preview.backup.stale) lines.push({text:'Existing backup: stale; automatic recovery before patch', warning:true});
  if (preview.connection === 'Via proxy' && preview.mode === 'independent') lines.push({text:'Proxy stops on exit; patched URL stops working',warning:true});
  visibleChanges.forEach((change,i) => lines.push({text:`${i===0 ? "What's changed: " : '  '}${change}`}));
  if (hiddenChanges) lines.push({text:`… +${hiddenChanges} more changes · d details`});
  const warningLines = preview.warnings.map(warning => `Warning: ${warning}`);
  // The summary deliberately clips these values. Give each its own full,
  // scrollable line so models with a shared prefix can be distinguished.
  const identityDetails = [
    `Model:    ${preview.model}`,
    `Provider: ${preview.providerName}`,
    `Profile:  ${preview.profileName}`,
  ];
  const details = [
    ...identityDetails,
    ...describePreviewLines(preview).filter(line => !/^(Agent:|Profile:|Model:|Mode:|Scope:|Connection:)/.test(line)),
    ...(hiddenChanges ? ["What's changed:", ...summary.whatChanged.map(line => '  '+line)] : []),
  ];
  const displayedLines = compact && showDetails
    ? lines.filter(line => line.bold || line.error || line.warning || line.text.startsWith('Scope:')).slice(0, 7)
    : lines;
  const available = Math.max(0, rows - displayedLines.length - 3);
  // Long warnings are clipped in the summary; every original character is
  // available in the scrollable detail view. Keep at least 3 detail rows.
  const warningBudget = showDetails ? Math.max(0, available - 5) : Math.max(0, available - 3);
  const shownWarnings = Math.min(warningLines.length, compact ? 1 : 2, warningBudget);
  const remainingWarnings = warningLines.length - shownWarnings;
  const fullWarningsFit = warningLines.every(line => [...line].length <= width) && remainingWarnings === 0;
  const showWarningDetails = !fullWarningsFit && warningLines.length > 0;
  const detailReserved = displayedLines.length + 3 + (warningLines.length ? 1 + shownWarnings + (remainingWarnings && !showDetails ? 1 : 0) : 0) + 1;

  return <Box flexDirection="column" paddingX={1}>
    <Text bold color={blocked ? 'red' : 'cyan'}>Launch Preview · {blocked ? 'Blocked' : 'Review → Launch'}</Text>
    {displayedLines.map((line,i) => <Text key={i} bold={line.bold} color={line.error ? 'red' : line.warning ? 'yellow' : undefined} wrap={line.text.startsWith('Directory:') ? 'truncate-middle' : 'truncate-end'}>{line.text}</Text>)}
    {warningLines.length > 0 && <Text bold color="yellow">Warnings ({warningLines.length})</Text>}
    {warningLines.slice(0, shownWarnings).map((line,i) => <Text key={i} color="yellow" wrap="truncate-end">{line}</Text>)}
    {!showDetails && remainingWarnings > 0 && <Text dimColor>… +{remainingWarnings} more warnings (press d)</Text>}
    {showDetails ? <>
      <Text bold>Technical details</Text>
      <ScrollableLines reserved={detailReserved} width={width}
        lines={[...(showWarningDetails ? warningLines : []), ...details, ...lines.filter(line => !displayedLines.includes(line)).map(line => line.text)]} />
    </> : <Text dimColor>Technical details hidden · press d to show</Text>}
    <ActionHints>{blocked ? 'Enter/a recovery' : 'Enter launch'} | Esc back | d details | ? help | m mode | s scope</ActionHints>
  </Box>;
}
