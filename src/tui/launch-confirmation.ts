import type { DescribeLaunchOptions, LaunchPreview } from '../launcher/preview.js';
import { launchDigest } from '../launcher/launch-plan.js';

/** Compatibility wrapper for existing callers and persisted version-1 fingerprints. */
export function launchFingerprint(options: DescribeLaunchOptions, preview: LaunchPreview, mergeEnabled: boolean): string {
  return launchDigest(options, preview.files.map(file => file.path), mergeEnabled);
}
