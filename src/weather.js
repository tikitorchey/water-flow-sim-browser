// お庭の天気。1年の雨を、月ごとの降水量と雨の日の数から作る。
//
// 東京の月降水量は、気象庁の平年値（1991〜2020年、年1598.2 mm）。雨の日（1 mm以上）の数は平年値の目安。
// 1回の雨の量は指数分布で引き、月の合計が平年値になるようにそろえる。
// 雨の降り方は三角形（降り始めの1/3で最も強く、強さの山は平均の2倍）。Yen & Chow (1980) の三角形のハイエトグラフ。
// 6〜9月は半分を短く強い夕立型（長さ ≒ 雨量÷12 mm/時、0.5〜3時間）、ほかは前線型（長さ ≒ 2√雨量 時間、1〜24時間）にする。
// 同じ種（seed）なら、いつも同じ1年になる。

import { DAY, HOUR, monthStart, MONTH_DAYS } from './simtime.js';

export const TOKYO = {
  name: '東京',
  rain: [59.7, 56.5, 116.0, 133.7, 139.7, 167.8, 156.2, 154.7, 224.9, 234.8, 96.3, 57.9], // mm
  days: [5.3, 6.2, 10.4, 10.3, 10.6, 12.6, 11.6, 8.4, 11.3, 10.0, 7.8, 5.4],
};

/** 種から決まる乱数（mulberry32） */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Weather {
  /** @param {{start:number, end:number, peak:number, top:number, total:number}[]} events 秒と m/s と m */
  constructor(events) {
    this.events = events.sort((a, b) => a.start - b.start);
  }

  /** 1年ぶんの雨を作る */
  static year(climate = TOKYO, seed = 1) {
    const rand = random(seed), events = [];
    for (let m = 0; m < 12; m++) {
      const days = MONTH_DAYS[m], count = Math.min(days, Math.max(1, Math.floor(climate.days[m] + rand())));
      const picked = new Set();
      while (picked.size < count) picked.add(Math.floor(rand() * days));
      const amounts = [...picked].map(() => -Math.log(1 - rand() * 0.999));
      const sum = amounts.reduce((a, b) => a + b, 0);
      [...picked].forEach((d, k) => {
        const mm = (amounts[k] / sum) * climate.rain[m];
        const summer = m >= 5 && m <= 8 && rand() < 0.5;
        const hours = summer ? Math.min(3, Math.max(0.5, mm / 12)) : Math.min(24, Math.max(1, 2 * Math.sqrt(mm)));
        const start = monthStart(m) + d * DAY + rand() * (DAY - hours * HOUR * 0.5);
        const length = hours * HOUR, total = mm / 1000;
        // 三角形: 面積 = 長さ × 山の強さ ÷ 2 = 雨量
        events.push({ start, end: start + length, peak: start + length / 3, top: (2 * total) / length, total, summer });
      });
    }
    // 重なった雨は、後の雨を前の雨の終わりへずらす
    events.sort((a, b) => a.start - b.start);
    for (let k = 1; k < events.length; k++) {
      const p = events[k - 1], e = events[k];
      if (e.start < p.end) { const shift = p.end - e.start; e.start += shift; e.end += shift; e.peak += shift; }
    }
    return new Weather(events);
  }

  /** t の雨の強さ（m/s） */
  rate(t) {
    const e = this.at(t);
    if (!e) return 0;
    return t < e.peak ? (e.top * (t - e.start)) / (e.peak - e.start) : (e.top * (e.end - t)) / (e.end - e.peak);
  }

  /** t に降っている雨（なければ null） */
  at(t) {
    const list = this.events;
    let lo = 0, hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].end <= t) lo = mid + 1;
      else if (list[mid].start > t) hi = mid - 1;
      else return list[mid];
    }
    return null;
  }

  /** t より後で、雨の強さの変わり方が変わる時刻（降り始め、山、降り終わり） */
  boundary(t) {
    const e = this.at(t);
    if (e) return t < e.peak ? e.peak : e.end;
    return this.next(t);
  }

  /** t 以降で、次に雨が降り始める時刻（なければ Infinity） */
  next(t) {
    const e = this.events.find((v) => v.end > t);
    return e ? Math.max(t, e.start) : Infinity;
  }

  /** start から end までに降る雨の量（m） */
  between(start, end) {
    let sum = 0;
    for (const e of this.events) {
      if (e.end <= start || e.start >= end) continue;
      const a = Math.max(start, e.start), b = Math.min(end, e.end), n = 64;
      for (let k = 0; k < n; k++) sum += this.rate(a + ((k + 0.5) * (b - a)) / n) * ((b - a) / n);
    }
    return sum;
  }
}
