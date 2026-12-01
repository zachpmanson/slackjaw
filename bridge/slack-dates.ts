export type DateSettings = {
  timeZone: string;
  now: () => Date;
};

type LocalTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_MS = 86_400_000;
const AGO_UNITS: ReadonlyArray<readonly [string, number]> = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
];
const TOKEN = /\{([^{}]*)\}/g;

export const isTimeZone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
};

const localTime = (date: Date, timeZone: string): LocalTime => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(date);
  const part = (type: string) => Number(parts.find((each) => each.type === type)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
  };
};

const dayNumber = ({ year, month, day }: LocalTime): number => Date.UTC(year, month - 1, day) / DAY_MS;

const ordinal = (day: number): string => {
  if (day % 100 >= 11 && day % 100 <= 13) {
    return `${day}th`;
  }
  return `${day}${['th', 'st', 'nd', 'rd'][day % 10] ?? 'th'}`;
};

const twoDigits = (value: number): string => String(value).padStart(2, '0');

const clock = ({ hour, minute, second }: LocalTime, withSeconds: boolean): string => {
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const seconds = withSeconds ? `:${twoDigits(second)}` : '';
  return `${hour12}:${twoDigits(minute)}${seconds} ${hour < 12 ? 'AM' : 'PM'}`;
};

const ago = (seconds: number): string => {
  const distance = Math.abs(seconds);
  const unit = AGO_UNITS.find(([, size]) => distance >= size);
  if (!unit) {
    return 'just now';
  }
  const count = Math.floor(distance / unit[1]);
  const amount = `${count} ${unit[0]}${count === 1 ? '' : 's'}`;
  return seconds >= 0 ? `${amount} ago` : `in ${amount}`;
};

const tokenRenderers = (date: Date, settings: DateSettings): Record<string, () => string> => {
  const now = settings.now();
  const local = localTime(date, settings.timeZone);
  const monthName = MONTHS[local.month - 1];
  const weekday = WEEKDAYS[new Date(dayNumber(local) * DAY_MS).getUTCDay()];
  const dateText = `${monthName} ${ordinal(local.day)}, ${local.year}`;
  const shortText = `${monthName.slice(0, 3)} ${local.day}, ${local.year}`;
  const longText = `${weekday}, ${dateText}`;
  const relativeDay = () =>
    ({ '-1': 'yesterday', '0': 'today', '1': 'tomorrow' })[
      String(dayNumber(local) - dayNumber(localTime(now, settings.timeZone)))
    ];
  return {
    date_num: () => `${local.year}-${twoDigits(local.month)}-${twoDigits(local.day)}`,
    date: () => dateText,
    date_short: () => shortText,
    date_long: () => longText,
    date_pretty: () => relativeDay() ?? dateText,
    date_short_pretty: () => relativeDay() ?? shortText,
    date_long_pretty: () => relativeDay() ?? longText,
    time: () => clock(local, false),
    time_secs: () => clock(local, true),
    ago: () => ago(Math.round((now.getTime() - date.getTime()) / 1000)),
  };
};

export const formatSlackDate = (timestamp: string, format: string, settings: DateSettings): string | undefined => {
  if (!/^-?\d+(\.\d+)?$/.test(timestamp)) {
    return undefined;
  }
  const date = new Date(Number(timestamp) * 1000);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  const renderers = tokenRenderers(date, settings);
  let unknown = false;
  const text = format.replace(TOKEN, (_token, name: string) => {
    const render = Object.hasOwn(renderers, name) ? renderers[name] : undefined;
    if (!render) {
      unknown = true;
      return '';
    }
    return render();
  });
  return unknown ? undefined : text;
};
