export const isRealDayMonth = (value: string | undefined): boolean => {
  const m = /^(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!m) return false;
  const day = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(2000, month, 0).getDate();
};
