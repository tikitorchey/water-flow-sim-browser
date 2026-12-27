// 水源のコスト制限「水の力」。置く・増やすときに使い、時間が進むと回復する。

export const POWER_MAX = 100;
/** 水量（1ステップの量）ごとに使う力 */
export const COST = new Map([[0.08, 10], [0.2, 20], [0.45, 40], [1, 80]]);
/** 1ポイント回復するのにかかるステップ数 */
export const STEPS_PER_POINT = 100;

export class Power {
  constructor(limited = false, value = POWER_MAX) {
    this.limited = limited;
    this.value = value;
    this.steps = 0;
  }

  /** 水量を from から to へ変えるのに要る力。減らすときは0で、戻ってはこない */
  cost(to, from = 0) {
    return Math.max(0, COST.get(to) - (COST.get(from) ?? 0));
  }

  canPay(to, from) {
    return !this.limited || this.value >= this.cost(to, from);
  }

  pay(to, from) {
    if (!this.canPay(to, from)) return false;
    if (this.limited) this.value -= this.cost(to, from);
    return true;
  }

  /** 時間の進みを伝える。巻き戻したときは回復しない */
  advance(steps) {
    if (steps > this.steps) this.value = Math.min(POWER_MAX, this.value + (steps - this.steps) / STEPS_PER_POINT);
    this.steps = steps;
  }
}
