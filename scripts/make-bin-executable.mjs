#!/usr/bin/env node
/**
 * npm `postbuild`: make the compiled CLI entry point executable, so `npm link`
 * (whose global `agento` symlink points into `dist/`) keeps working after a
 * clean rebuild (see `makeBinExecutable` in `build-helpers.mjs`).
 */
import { makeBinExecutable } from './build-helpers.mjs';

makeBinExecutable();
