// 図鑑の記録。この端末のブラウザにだけ保存する。

const KEY = 'water-flow-sim.collection.v1';

export class Collection {
  constructor(storage) {
    this.storage = storage;
    this.entries = {}; // 地形の id → { 山の id → { x, y, size, steps } }
    try {
      const saved = JSON.parse(storage.getItem(KEY));
      if (saved && typeof saved === 'object') this.entries = saved;
    } catch { /* 保存を使えない環境では、開いている間だけ記録する */ }
  }

  has(id) { return Boolean(this.entries[id]); }

  /** @returns {'new'|'place'|null} 初めての地形 / 別の山では初めて / 記録済み */
  add(preset, { id, x, y, size, steps }) {
    const first = !this.entries[id], here = (this.entries[id] ||= {});
    if (here[preset]) return null;
    here[preset] = { x, y, size, steps };
    try { this.storage.setItem(KEY, JSON.stringify(this.entries)); } catch { /* 同上 */ }
    return first ? 'new' : 'place';
  }
}
