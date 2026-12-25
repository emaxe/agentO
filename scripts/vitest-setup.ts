import { afterAll } from 'vitest';
import { createSuiteTestEnvironment } from '../src/test-utils/git-fixtures.js';

// Runs before each test module's imports; even a direct Vitest invocation
// must not inherit the user's home or agent configuration overrides.
const fixture = createSuiteTestEnvironment();
afterAll(() => fixture.dispose());
