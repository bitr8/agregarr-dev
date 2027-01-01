import fs from 'fs';
import path from 'path';
import { afterEach, vi } from 'vitest';

// The real logger used to create this; settings saves need it on a fresh checkout.
fs.mkdirSync(path.join(__dirname, '..', 'config'), { recursive: true });

const logger = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  verbose: vi.fn(),
  level: 'info',
}));

// Tests fake the clock; the real rotating logger would write and expire stale-dated files every worker shares.
vi.mock('@server/logger', () => ({ default: logger }));

afterEach(() => {
  for (const fn of Object.values(logger)) {
    if (vi.isMockFunction(fn)) fn.mockClear();
  }
});
