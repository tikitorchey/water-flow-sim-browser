// ゲームの時間の単位（シム時・シム日・シム年・キロシム年・メガシム年）。
// 計算の中は SI（秒）のまま動かし、見せるときだけここで換算する。1シム年 = 本物の1年（365日）。
// デフォルメしたくなったら、SECOND の値（1シム秒が計算の何秒か）だけを変える。

/** 1シム秒が、計算の中の何秒か */
export const SECOND = 1;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const YEAR = 365 * DAY;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** 大きい順に並べた単位。表示する長さに合わせて自動で選ぶ */
export const UNITS = [
  { name: 'メガシム年', seconds: 1e6 * YEAR },
  { name: 'キロシム年', seconds: 1e3 * YEAR },
  { name: 'シム年', seconds: YEAR },
  { name: 'シム月', seconds: YEAR / 12 },
  { name: 'シム日', seconds: DAY },
  { name: 'シム時', seconds: HOUR },
  { name: 'シム分', seconds: MINUTE },
  { name: 'シム秒', seconds: SECOND },
];

/** その長さを、1以上で表せるいちばん大きい単位 */
export function unitFor(seconds) {
  return UNITS.find((u) => Math.abs(seconds) >= u.seconds) ?? UNITS[UNITS.length - 1];
}

/** 長さを、ちょうどよい単位で書く。例: span(3 * DAY) → "3.0 シム日" */
export function span(seconds, digits = 1) {
  const u = unitFor(seconds), v = seconds / u.seconds;
  return `${v >= 100 ? Math.round(v) : v.toFixed(digits)} ${u.name}`;
}

/** 早送りの速さ。simPerReal は、本物の1秒あたりに進むシム秒 */
export function rate(simPerReal) {
  return `1秒で ${span(simPerReal)}`;
}

/** 暦。t は1年目の1月1日0時からの秒。閏年はない */
export function calendar(t) {
  const year = Math.floor(t / YEAR);
  let rest = t - year * YEAR, month = 0;
  while (month < 11 && rest >= MONTH_DAYS[month] * DAY) rest -= MONTH_DAYS[month++] * DAY;
  const day = Math.floor(rest / DAY), hour = Math.floor((rest - day * DAY) / HOUR);
  return { year: year + 1, month: month + 1, day: day + 1, hour, label: `${year + 1}シム年目 ${month + 1}月${day + 1}日 ${hour}時` };
}

/** その月の1日0時の、年の始めからの秒 */
export function monthStart(month) {
  let days = 0;
  for (let m = 0; m < month; m++) days += MONTH_DAYS[m];
  return days * DAY;
}

export { MONTH_DAYS };
