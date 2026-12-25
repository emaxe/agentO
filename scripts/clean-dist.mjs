#!/usr/bin/env node
/**
 * npm `prebuild`: drop stale output before `tsc` runs, so a deleted module
 * cannot survive in `dist/` (see `cleanDist` in `build-helpers.mjs`).
 */
import { cleanDist } from './build-helpers.mjs';

cleanDist();
