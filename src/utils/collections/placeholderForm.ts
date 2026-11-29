import {
  DEFAULT_PLACEHOLDER_DAYS_AHEAD,
  DEFAULT_PLACEHOLDER_RELEASED_DAYS,
  placeholdersEnabled,
  resolvePlaceholderDaysAhead,
  resolvePlaceholderReleasedDays,
} from '@server/constants/placeholders';
import * as Yup from 'yup';

interface StoredPlaceholderConfig {
  type?: string;
  createPlaceholdersForMissing?: boolean;
  placeholderDaysAhead?: number;
  placeholderReleasedDays?: number;
  comingSoonDays?: number;
  comingSoonReleasedDays?: number;
}

export function placeholderInitialValues(config: StoredPlaceholderConfig) {
  return {
    createPlaceholdersForMissing:
      config.type === 'comingsoon' ||
      (config.createPlaceholdersForMissing ?? false),
    placeholderReleasedDays: resolvePlaceholderReleasedDays(config),
    placeholderDaysAhead: resolvePlaceholderDaysAhead(config),
  };
}

function toWindowDays(
  value: number | string | undefined | null,
  fallback: number
): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = parseInt(value.toString(), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export function placeholderSaveValues(
  values: {
    type?: string;
    createPlaceholdersForMissing?: boolean;
    placeholderReleasedDays?: number | string;
    placeholderDaysAhead?: number | string;
  },
  isEssentials: boolean
) {
  const enabled = !isEssentials && placeholdersEnabled(values);
  return {
    createPlaceholdersForMissing: enabled,
    placeholderReleasedDays: enabled
      ? toWindowDays(
          values.placeholderReleasedDays,
          DEFAULT_PLACEHOLDER_RELEASED_DAYS
        )
      : undefined,
    placeholderDaysAhead: enabled
      ? toWindowDays(
          values.placeholderDaysAhead,
          DEFAULT_PLACEHOLDER_DAYS_AHEAD
        )
      : undefined,
  };
}

const emptyToUndefined = (value: number, originalValue: unknown) =>
  originalValue === '' || Number.isNaN(value) ? undefined : value;

export function placeholderWindowSchemas(messages: {
  daysAheadMin: string;
  daysAheadMax: string;
  releasedDaysMin: string;
  releasedDaysMax: string;
}) {
  const active = (type?: string, create?: boolean) =>
    placeholdersEnabled({ type, createPlaceholdersForMissing: create });
  return {
    placeholderDaysAhead: Yup.number()
      .transform(emptyToUndefined)
      .when(['type', 'createPlaceholdersForMissing'], {
        is: active,
        then: (schema) =>
          schema.min(1, messages.daysAheadMin).max(730, messages.daysAheadMax),
        otherwise: (schema) => schema,
      }),
    placeholderReleasedDays: Yup.number()
      .transform(emptyToUndefined)
      .when(['type', 'createPlaceholdersForMissing'], {
        is: active,
        then: (schema) =>
          schema
            .min(0, messages.releasedDaysMin)
            .max(30, messages.releasedDaysMax),
        otherwise: (schema) => schema,
      }),
  };
}
