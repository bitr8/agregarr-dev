import { validateApiKeysForCollectionType } from '@app/utils/apiKeyValidation';
import { describe, expect, it } from 'vitest';

describe('validateApiKeysForCollectionType', () => {
  it('sends a missing Seerr connection to the Downloads page', () => {
    const result = validateApiKeysForCollectionType('overseerr', {});
    expect(result.hasRequiredKeys).toBe(false);
    expect(result.missingServices).toEqual(['Seerr']);
    expect(result.requirements[0].settingsPath).toBe('/settings/downloads');
  });
});
