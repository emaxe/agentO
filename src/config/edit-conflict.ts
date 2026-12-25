import { isDeepStrictEqual } from 'node:util';

/** Compare persisted JSON values, ignoring absent vs explicitly undefined fields.
 * Call only inside mutateConfig, before validation or writes.
 */
export function assertRecordUnchanged<T extends object>(
  current: T,
  expected: T | undefined,
  kind: 'Provider' | 'Profile',
): void {
  if (!expected) return;
  const persisted = (record: T): unknown => JSON.parse(JSON.stringify(record));
  if (!isDeepStrictEqual(persisted(current), persisted(expected))) {
    throw new Error(
      kind + ' changed since it was opened. Cancel and reopen to load the latest values.',
    );
  }
}
