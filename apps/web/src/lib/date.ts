import i18n from '@/lib/i18n';

const INTL_LOCALE_MAP: Record<string, string> = {
  en: 'en-IN',
  te: 'te-IN',
  hi: 'hi-IN',
};

export function getActiveIntlLocale(language?: string): string {
  const code = (language ?? i18n.resolvedLanguage ?? i18n.language ?? 'en').split('-')[0] ?? 'en';
  return INTL_LOCALE_MAP[code] ?? 'en-IN';
}

export function formatDateStringInTimezone(date: Date, timeZone = 'Asia/Kolkata'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function getTodayDateStringInTimezone(timeZone = 'Asia/Kolkata'): string {
  return formatDateStringInTimezone(new Date(), timeZone);
}

export function formatClinicTime(
  isoString: string,
  timeZone = 'Asia/Kolkata',
  language?: string,
): string {
  return new Intl.DateTimeFormat(getActiveIntlLocale(language), {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    numberingSystem: 'latn',
  }).format(new Date(isoString));
}

export function formatClinicDate(
  isoOrDate: string,
  timeZone = 'Asia/Kolkata',
  language?: string,
): string {
  const date =
    isoOrDate.length === 10 ? new Date(`${isoOrDate}T00:00:00.000Z`) : new Date(isoOrDate);
  return new Intl.DateTimeFormat(getActiveIntlLocale(language), {
    timeZone: isoOrDate.length === 10 ? 'UTC' : timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    numberingSystem: 'latn',
  }).format(date);
}

export function getNextNDaysInTimezone(
  days = 7,
  timeZone = 'Asia/Kolkata',
  language?: string,
): Array<{
  dateStr: string;
  weekdayShort: string;
  dayNum: string;
  monthShort: string;
  isToday: boolean;
}> {
  const results = [];
  const now = new Date();
  const intlLocale = getActiveIntlLocale(language);

  for (let i = 0; i < days; i += 1) {
    const target = new Date(now.getTime() + i * 24 * 60 * 60 * 1000);
    const dateStr = formatDateStringInTimezone(target, timeZone);
    const day = dateStr.slice(8, 10);

    const labelDate = new Date(`${dateStr}T00:00:00.000Z`);
    results.push({
      dateStr,
      weekdayShort: new Intl.DateTimeFormat(intlLocale, {
        timeZone: 'UTC',
        weekday: 'short',
      }).format(labelDate),
      dayNum: String(Number(day)),
      monthShort: new Intl.DateTimeFormat(intlLocale, {
        timeZone: 'UTC',
        month: 'short',
      }).format(labelDate),
      isToday: i === 0,
    });
  }
  return results;
}

export function minutesUntil(isoString: string): number {
  return Math.round((new Date(isoString).getTime() - Date.now()) / 60_000);
}
