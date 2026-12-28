// 滝つぼと甌穴の計算を、理論解・水槽実験・野外の実測と比べる試験。

import { AxiFlow } from './axiflow.js';
import { chip, dragForce, fallSpeed, Grinder } from './grinding.js';

/** 水槽実験（Scheingross, Lo & Lamb, 2017, Table S1, S2）。measured は [時刻 h, 岩の底の深さ cm, 砂利の面の深さ cm, 平均の半径 cm] */
export const POOL_RUNS = [
  {
    name: '細かい砂利（2.4 mm）',
    setup: { water: 0.58e-3, drop: 0.42, brink: 0.46, size: 0.0024, each: 4, sand: 0.009, strength: 0.32e6, radius: 0.12, depth: 0.27, layer: 0.013 },
    measured: [
      [0.17, 2.1, null, 1.1],
      [0.5, 3.0, null, 1.5],
      [1.17, 5.0, null, 1.7],
      [2.17, 6.9, null, 1.9],
      [3.78, 8.7, null, 2.0],
      [5.5, 10.6, null, 2.2],
      [8.07, 12.4, null, 2.4],
      [13.0, 14.4, null, 2.5],
      [20.0, 16.2, null, 2.3],
      [30.0, 17.0, null, 2.4],
      [41.0, 18.0, 17.8, 2.8],
      [49.0, 18.7, 18.5, 3.1],
      [63.0, 19.6, 16.6, 3.3],
      [80.0, 19.6, 15.0, 3.5],
      [97.0, 19.6, 14.1, 3.7],
      [113.03, 19.6, 14.1, 3.8],
    ],
  },
  {
    name: '粗い砂利（7 mm）',
    setup: { water: 0.58e-3, drop: 0.53, brink: 0.46, size: 0.007, sand: 0.009, strength: 0.32e6, radius: 0.12, depth: 0.143, layer: 0.013 },
    // 実験の岩（発泡材）は厚さが 14.3 cm で、底まで掘り抜かれた
    more: [14.77, 0.045], // この時刻から、砂利を5倍に増やす
    measured: [
      [0.17, 0.6, null, 2.3],
      [0.5, 1.8, null, 2.1],
      [1.0, 3.3, null, 2.2],
      [2.0, 5.3, null, 2.4],
      [4.0, 7.7, null, 2.6],
      [7.25, 9.7, null, 2.8],
      [10.75, 11.0, null, 3.0],
      [14.77, 14.3, null, 3.0],
      [16.67, 14.3, 5.3, 3.9],
      [22.1, 14.3, 4.9, 4.2],
      [29.03, 14.3, 4.7, 4.5],
      [36.88, 14.3, 4.7, 4.6],
      [45.65, 14.3, 4.0, 4.8],
      [51.0, 14.3, 4.4, 5.0],
    ],
  },
];

const row = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const relative = (got, want) => mean(got.map((v, i) => Math.abs(v - want[i]))) / mean(want.map(Math.abs));

export const DETAIL_BENCHMARKS = {
  jet: {
    name: '水中へ突っ込む噴流の弱まり方', limit: 0.15, axis: '中心の速さ（入口＝1）', unit: '入口の直径の倍数',
    about: '円い噴流は、入口の直径の約6倍までは勢いを保ち、その先は距離に反比例して弱まる。多くの実験で確かめられた関係で、滝つぼの底に届く勢いを決める。',
    run({ cells = 3 } = {}) {
      const jet = 0.008, U = 3, dx = jet / cells, core = 13.52 * jet, mix = 0.0161 * Math.sqrt(Math.PI) * jet * U;
      const nz = Math.round((40 * jet) / dx), nr = Math.round((14 * jet) / dx);
      const f = new AxiFlow({ nr, nz, dx, nu: (x) => mix * Math.min(1, x / core), rough: 1e-5, inlet: (r) => (r < jet ? U : 0), openFrom: 0 });
      f.settle(1e-3, 6000);
      const x = row(28, (i) => 2 + 0.5 * i), got = x.map((d) => -f.w[(nz - Math.round((2 * d * jet) / dx)) * nr] / U), want = x.map((d) => Math.min(1, 6.2 / d));
      return { error: relative(got, want), plot: { x, got, want } };
    },
  },
  lid: {
    name: '円筒の中で回る水', limit: 0.1, axis: '中心軸の縦の速さ', unit: '底からの高さ（深さ＝1）',
    about: 'ふたが回る円筒では、回転だけを与えても、壁を下り、底で中心へ集まり、軸を上る流れが生まれる。甌穴の中の流れと同じ仕組み。軸を上る流れの最大値を、実験の0.097、既存の詳しい計算の0.099と比べる（回転の速さ＝1、レイノルズ数990、深さは半径の1.5倍）。',
    run({ nr = 28, until = 260 } = {}) {
      const nz = Math.round(1.5 * nr), f = new AxiFlow({ nr, nz, dx: 1 / nr, nu: 1 / 990, lid: (r) => r });
      while (f.time < until) f.step();
      const x = row(nz + 1, (k) => k / nz), got = x.map((_, k) => f.w[k * nr]), top = Math.max(...got);
      return { error: Math.abs(top / 0.099 - 1), top, at: x[got.indexOf(top)], plot: { x, got, points: [[0.21, 0.097, '実験'], [0.19, 0.099, '既存の計算']] } };
    },
  },
  fall: {
    name: '粒が沈む速さ', limit: 0.02, axis: '沈む速さ（m/s）', unit: '粒の直径（mm）',
    about: '静かな水に粒を1つ落とし、落ち着いた速さを、天然の粒の実験式（Ferguson と Church、2004）と比べる。',
    run() {
      const x = [0.25, 0.5, 1, 2, 4, 8, 16, 32], got = x.map((mm) => {
        const d = mm / 1000, g = new Grinder({ nr: 8, nz: 200, dx: d * 4, rockRows: 1, flow: { nu: 1e-6 }, size: d, feed: 0, strength: 1e6, closed: true, enter: () => [d, d * 780, 0] });
        g.owed = 1;
        const end = 8 * fallSpeed(d) / 9.81;
        while (g.time < end) g.step();
        return -g.vel[2];
      }), want = x.map((mm) => fallSpeed(mm / 1000));
      return { error: relative(got, want), plot: { x, got, want } };
    },
  },
  chip: {
    name: '衝突で減る岩の量', limit: 0.02, axis: '削れた体積（cm³）', unit: '粒の数',
    about: '決まった速さの粒を平らな岩に当て続け、減った岩の体積を、粒の勢いから求めた量と比べる。岩の減り方に、衝突以外の抜け道や取りこぼしがないかを確かめる。',
    run() {
      const d = 0.005, strength = 1e6, haste = 20, got = [], want = [], x = [];
      const g = new Grinder({ nr: 24, nz: 24, dx: 0.005, rockRows: 16, flow: { nu: 1e-6 }, size: d, feed: 0, strength, closed: true, haste, enter: (rnd) => [0.05 * Math.sqrt(rnd()), 0.08 + d / 2 + 1e-4, 2] });
      g.reach = 1; g.edge();
      const solid = () => g.rock.reduce((s, v, c) => s + v * 2 * Math.PI * ((c % g.nr) + 0.5) * g.dx ** 3, 0), before = solid();
      let sum = 0;
      for (let n = 1; n <= 400; n++) {
        // 1粒ずつ当て、当たる速さから、減るはずの量を数える
        g.count = 0; g.owed = 1; g.cover.fill(0);
        const start = g.time;
        g.step();
        // 当たるまでの短い間に、水の抵抗で少し遅くなる分を引く
        sum += chip(d, 2 / (1 + ((g.time - start) * dragForce(2, d)) / 2 / 3.15), strength) * haste;
        if (n % 40 === 0) { x.push(n); got.push((before - solid()) * 1e6); want.push(sum * 1e6); }
      }
      return { error: relative(got, want), plot: { x, got, want } };
    },
  },
};

/** 野外の甌穴（Ji ら、2018）。range は直径÷深さの範囲（Gatineau 川）、直径 = slope × 深さ + base（cm、川の甌穴 約2,050個） */
export const FIELD = { range: [0.44, 2.73], slope: 0.73, base: 12.8 };

/** tools/pothole-survey.mjs の結果。育つ速さが最盛期の0.05%を切ったところの大きさ */
export const HOLE_RESULTS = {
  about: '浅いくぼみの上に渦を与え、石に掘らせました。野外で測られた甌穴の直径と深さを、帯と線で重ねています（Ji ら、2018）。',
  runs: [
    { spin: 3, stone: 1, stones: 60, cell: 1, mouth: 20, depth: 18 },
    { spin: 4, stone: 1, stones: 60, cell: 1, mouth: 44, depth: 29 },
    { spin: 6, stone: 1, stones: 60, cell: 1, mouth: 60, depth: 27 },
    { spin: 4, stone: 2, stones: 60, cell: 2, mouth: 38, depth: 30 },
    { spin: 4, stone: 2, stones: 60, cell: 2, mouth: 38, depth: 32 },
    { spin: 4, stone: 2, stones: 60, cell: 2, mouth: 55, depth: 31 },
    { spin: 4, stone: 2, stones: 60, cell: 1.5, mouth: 39, depth: 22 },
    { spin: 4, stone: 2, stones: 60, cell: 1.5, mouth: 39, depth: 20 },
    { spin: 6, stone: 2, stones: 60, cell: 2, mouth: 88, depth: 47 },
  ],
  note: 'ここに載せた、育った穴はすべて実測の範囲に入りました。ただし、平均の1.29よりは浅く広い側に寄っています。2 cmの石は渦が3 m/秒のとき、4 cmの石は4 m/秒のとき、石がほとんど動かず穴は育ちませんでした。渦が穴と一緒に広がると仮定すると、直径÷深さが3〜7になり、実測と合いません。そこで、渦の大きさは川の側で決まるとみなしています。底の中央が柱のように残り、まわりが溝になることが多く、表の深さは溝の底までの深さです。中央の高まりは実際の甌穴でも報告がありますが、マスを細かくすると小さくなるため、計算の癖かどうかはまだ判定できません。石1 cmに対してマスを2 cmと粗くした計算は、石より細い穴が底まで抜けたので除きました。',
};

/** tools/pool-experiment.mjs の結果。depth は [時刻 h, 岩の底の深さ cm] */
export const POOL_RESULTS = [
  {
    depth: [[0.17, 1.2], [0.5, 1.7], [1.17, 2.5], [2.17, 4.2], [3.78, 6.5], [5.5, 8.5], [8.07, 10.9], [13, 13.3], [20, 15.9], [30, 18.8], [41, 21.6], [49, 23.1]],
    note: 'はじめは速く、深くなるほど掘れにくくなる傾向が出ました。4〜30時間の深さの差は25%以内です。最初の2時間は、計算が実験の5〜6割の深さしかありません。41時間より後は、実験では砂利が積もって19.6 cmで止まりましたが、計算はもう少し深くまで掘り続け、49時間で23.1 cmです。計算は49時間で打ち切りました。1粒で12粒分を代表させています。',
  },
  {
    depth: [[0.17, 1.9], [0.5, 2.6], [1, 5.1], [2, 7.3], [4, 10.2], [7.25, 14.1]],
    note: '計算は実験の1.3〜1.5倍の速さで深くなり、合いません（最初の10分は約3倍）。原因はまだ調べていません。実験では14.8時間、計算では約7時間で、厚さ14.3 cmの岩の底に着きました。その後は計算の穴が横へ広がりすぎたので、比較から外しています。',
  },
];
