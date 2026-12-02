// Runs before every test file (see setupFiles in vitest.config.ts).
import { afterAll } from 'vitest';
import { closeSharedDb } from './helpers/DbHelper.js';
import './matchers.js';

afterAll(() => closeSharedDb());
