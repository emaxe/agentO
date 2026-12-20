import React from 'react';
import { Box, Text } from 'ink';
import { describePreviewLines, type LaunchPreview } from '../../launcher/preview.js';
import { ScrollableLines } from '../components/ScrollableLines.js';
import { useTerminalSize } from '../use-terminal-size.js';
import {
  summarizeLaunchPreview,
  type PreviewComparison,
} from '../preview-summary.js';

const MAX_VISIBLE_CHANGES = 3;
const MAX_VISIBLE_WARNINGS_SHORT = 2;
const MAX_VISIBLE_WARNINGS_TALL = 4;

function clampLine(text: string, width: number): string {
  const chars = [...text];
  if (chars.length <= width) return text;
  if (width <= 1) return chars.slice(0, width).join('');
  return `${chars.slice(0, width - 1).join('')}…`;
}

function wrapLine(text: string, width: number): string[] {
  const chars = [...text];
  if (chars.length <= width) return [text];
  const lines: string[] = [];
  for (let index = 0; index < chars.length; index += width) {
    lines.push(chars.slice(index, index + width).join(''));
  }
  return lines;
}

export function LaunchPreviewScreen({
  preview,
  comparison,
  showDetails = true,
}: {
  preview: LaunchPreview | null;
  comparison?: PreviewComparison;
  showDetails?: boolean;
}) {
  const { columns, rows } = useTerminalSize();
  const width = Math.max(10, columns - 4);
  if (!preview) {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>Launch Preview · Review → Launch</Text>
        <Box marginTop={1}>
          <Text dimColor>Preparing preview...</Text>
        </Box>
        <Text dimColor>Esc back</Text>
      </Box>
    );
  }
  const effectiveComparison: PreviewComparison = comparison ?? {
    kind: 'first',
    changes: [],
    message: 'Review required before launch.',
  };
  const summary = summarizeLaunchPreview(preview, effectiveComparison);
  const visibleChanges = summary.whatChanged.slice(0, MAX_VISIBLE_CHANGES);
  const hiddenChanges = summary.whatChanged.length - visibleChanges.length;
  const summaryRows: { text: string; warning?: boolean }[] = [];
  visibleChanges.forEach((change, index) => {
    summaryRows.push({
      text: clampLine(index === 0 ? `What's changed: ${change}` : `  ${change}`, width),
    });
  });
  if (hiddenChanges > 0) {
    summaryRows.push({ text: `  … +${hiddenChanges} more changes` });
  }
  summary.where.forEach((line, index) => {
    const warning = line.startsWith('PROJECT SCOPE ALSO TOUCHES GLOBAL FILES') || line.startsWith('Existing backup:');
    const text = index === 0 ? `Where: ${line}` : `  ${line}`;
    summaryRows.push({ text: clampLine(text, width), warning });
  });
  summaryRows.push({
    text: clampLine(`After exit: ${summary.afterExit}`, width),
  });

  // Frame: padding top/bottom 2 + title 1 + marginY 2 + actions 1 = 6 rows.
  const contentBudget = Math.max(3, rows - 6);
  const detailLines = [
    ...(hiddenChanges > 0
      ? ["What's changed:", ...summary.whatChanged.map((change) => `  ${change}`)]
      : []),
    ...describePreviewLines(preview),
  ];
  const fullWarningLines = preview.warnings.flatMap((warning) =>
    wrapLine(`Warning: ${warning}`, width),
  );
  const fullWarningBlockRows =
    preview.warnings.length > 0 ? 1 + fullWarningLines.length : 0;
  const maxWarnings =
    rows <= 24 ? MAX_VISIBLE_WARNINGS_SHORT : MAX_VISIBLE_WARNINGS_TALL;
  const visibleWarnings = preview.warnings.slice(0, maxWarnings);
  const hiddenWarnings = preview.warnings.length - visibleWarnings.length;

  const rawDetailsBudget =
    contentBudget - summaryRows.length - fullWarningBlockRows - 1 - 1;
  const fullWarningsFit =
    preview.warnings.length === 0
      ? true
      : showDetails
        ? rawDetailsBudget >= 3
        : summaryRows.length + fullWarningBlockRows + 1 <= contentBudget;
  const warningsScrollWithDetails = showDetails && !fullWarningsFit;
  const compactWarnings = !showDetails && !fullWarningsFit && preview.warnings.length > 0;
  const fullWarningBlockVisible = preview.warnings.length > 0 && fullWarningsFit;

  const detailsBudget = Math.max(3, rawDetailsBudget);
  const reserved = rows - detailsBudget;
  const overflowBudget = Math.max(3, contentBudget - summaryRows.length - 1);
  const overflowReserved = rows - overflowBudget;
  const scrollLines = [
    `Warnings (${preview.warnings.length})`,
    ...preview.warnings.map((warning) => `Warning: ${warning}`),
    'Technical details',
    ...detailLines,
  ];

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>Launch Preview · Review → Launch</Text>
      <Box flexDirection="column" marginY={1}>
        {summaryRows.map((row, index) => (
          <Text
            key={`summary-${index}`}
            color={row.warning ? 'yellow' : undefined}
            wrap="truncate-end"
          >
            {row.text}
          </Text>
        ))}
        {fullWarningBlockVisible && (
          <>
            <Text color="yellow" bold>
              Warnings ({preview.warnings.length})
            </Text>
            {fullWarningLines.map((line, index) => (
              <Text key={`warning-${index}`} color="yellow" wrap="truncate-end">
                {line}
              </Text>
            ))}
          </>
        )}
        {compactWarnings && (
          <>
            <Text color="yellow" bold>
              Warnings ({preview.warnings.length})
            </Text>
            {visibleWarnings.map((warning, index) => (
              <Text key={`warning-${index}`} color="yellow" wrap="truncate-end">
                {clampLine(`Warning: ${warning}`, width)}
              </Text>
            ))}
            {hiddenWarnings > 0 && (
              <Text color="yellow" wrap="truncate-end">
                {clampLine(
                  `  … +${hiddenWarnings} more warnings (press d for full warnings)`,
                  width,
                )}
              </Text>
            )}
          </>
        )}
        {showDetails ? (
          warningsScrollWithDetails ? (
            <ScrollableLines
              reserved={overflowReserved}
              width={width}
              lines={scrollLines}
            />
          ) : (
            <>
              <Text bold>Technical details</Text>
              <ScrollableLines reserved={reserved} width={width} lines={detailLines} />
            </>
          )
        ) : (
          <Text dimColor>Technical details hidden · press d to show</Text>
        )}
      </Box>
      <Text dimColor wrap="truncate-end">
        Enter launch | m mode | s scope | d details | Esc back
      </Text>
    </Box>
  );
}
