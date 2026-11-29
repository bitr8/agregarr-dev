import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/datasource', () => ({ getRepository: vi.fn() }));
vi.mock('@server/middleware/auth', () => ({
  isAuthenticated: () => (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));
vi.mock('@server/lib/services/SourceColorsService', () => ({
  sourceColorsService: {},
}));

import sourceColorsRoutes from './sourceColors';

const getPaths = (): string[] =>
  (
    sourceColorsRoutes as unknown as {
      stack: { route?: { path: string; methods: { get?: boolean } } }[];
    }
  ).stack
    .filter((l) => l.route?.methods.get)
    .map((l) => l.route?.path as string);

describe('source colour routes', () => {
  it('registers GET /export before GET /:sourceType', () => {
    const paths = getPaths();
    expect(paths).toContain('/export');
    expect(paths.indexOf('/export')).toBeLessThan(
      paths.indexOf('/:sourceType')
    );
  });
});
