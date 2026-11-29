const CLEARABLE_FIELDS = [
  'maxItems',
  'maxSeasonsToRequest',
  'seasonsPerShowLimit',
  'seasonGrabOrder',
  'maxPositionToProcess',
  'minimumYear',
  'minimumImdbRating',
  'minimumRottenTomatoesRating',
  'minimumRottenTomatoesAudienceRating',
];

export function clearNulledFields<T extends object>(
  merged: T,
  body: Record<string, unknown>
): T {
  const result = { ...merged } as Record<string, unknown>;
  for (const field of CLEARABLE_FIELDS) {
    if (body[field] === null) delete result[field];
  }
  return result as T;
}
