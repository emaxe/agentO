import React from 'react';
import { Text } from 'ink';

/** Primary actions stay first; let Ink measure display width rather than Unicode code units. */
export function ActionHints({ children }: { children: React.ReactNode }) {
  return <Text dimColor wrap="truncate-end">{children}</Text>;
}
