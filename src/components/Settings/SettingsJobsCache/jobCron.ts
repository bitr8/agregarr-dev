export const minutesToCronParts = (minutes: number): [string, string] =>
  minutes >= 60 && minutes % 60 === 0
    ? ['0', `*/${minutes / 60}`]
    : [`*/${minutes}`, '*'];

export const cronPartsToMinutes = (
  minutePart: string,
  hourPart: string
): number | undefined => {
  const step = minutePart.match(/^\*\/(\d+)$/);
  if (step && hourPart === '*') return parseInt(step[1], 10);
  const hours = hourPart.match(/^\*\/(\d+)$/);
  if (minutePart === '0' && hours) return parseInt(hours[1], 10) * 60;
  return undefined;
};
