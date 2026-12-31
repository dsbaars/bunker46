/** Local calendar date as YYYY-MM-DD. */
export function toDateString(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/** With the date format `locale`, the date is written as is usual in `locale`. */
export function formatDate(iso: string, dateFormat: string, locale: string): string {
  const d = new Date(iso);
  if (dateFormat === 'locale') {
    return d.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  if (dateFormat === 'DD/MM/YYYY') return `${day}/${m}/${y}`;
  if (dateFormat === 'YYYY-MM-DD') return `${y}-${m}-${day}`;
  return `${m}/${day}/${y}`;
}

export function formatTime(iso: string, timeFormat: string): string {
  const d = new Date(iso);
  if (timeFormat === '24h') {
    return d.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

export function formatDateTime(
  iso: string,
  dateFormat: string,
  timeFormat: string,
  locale: string,
): string {
  return `${formatDate(iso, dateFormat, locale)}  ${formatTime(iso, timeFormat)}`;
}
