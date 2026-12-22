/** `days` calendar days before `date`, local time (date-fns subDays). */
export function daysBefore(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  result.setDate(result.getDate() - days);
  return result;
}
