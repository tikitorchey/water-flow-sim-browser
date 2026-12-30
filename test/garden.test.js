import assert from 'node:assert/strict';
import test from 'node:test';
import { Garden } from '../src/garden.js';
import { calendar, DAY, HOUR, span, unitFor, YEAR } from '../src/simtime.js';
import { TOKYO, Weather } from '../src/weather.js';

test('シムの時間: 長さに合わせて単位を選び、暦を数える', () => {
  assert.equal(unitFor(30).name, 'シム秒');
  assert.equal(unitFor(2 * HOUR).name, 'シム時');
  assert.equal(unitFor(3 * DAY).name, 'シム日');
  assert.equal(unitFor(2500 * YEAR).name, 'キロシム年');
  assert.equal(span(1500 * YEAR), '1.5 キロシム年');
  assert.equal(calendar(0).label, '1シム年目 1月1日 0時');
  assert.equal(calendar(31 * DAY + 5 * HOUR).label, '1シム年目 2月1日 5時');
  assert.equal(calendar(YEAR - 1).month, 12);
  assert.equal(calendar(YEAR).year, 2);
});

test('天気: 1年の雨の合計は平年値と同じ。雨は重ならず、強さを足すと雨量になる', () => {
  const w = Weather.year(TOKYO, 1), total = TOKYO.rain.reduce((a, b) => a + b, 0) / 1000;
  assert.ok(Math.abs(w.events.reduce((a, e) => a + e.total, 0) - total) < 1e-9);
  for (let k = 1; k < w.events.length; k++) assert.ok(w.events[k].start >= w.events[k - 1].end - 1e-6);
  const e = w.events[10];
  assert.ok(Math.abs(w.between(e.start, e.end) - e.total) / e.total < 1e-3);
  assert.deepEqual(Weather.year(TOKYO, 1).events.map((v) => v.start), w.events.map((v) => v.start));
  assert.equal(w.rate(e.start - 1e-3) === 0 || w.at(e.start - 1e-3) !== null, true);
});

test('お庭: 水が流れていない間は、次の雨まで1回で飛ぶ', () => {
  const g = new Garden(), first = g.weather.events[0].start;
  g.weather.events[0].start = Math.max(first, 3600); // 1月1日0時が雨の中にならないように
  const advanced = g.tick();
  assert.ok(Math.abs(advanced - g.weather.events[0].start) < 1e-6);
  assert.equal(g.book.flowing, 0);
});

test('お庭: 水も土も増えも減りもしない（早回しを途中で変えても）', () => {
  const g = new Garden(), s = g.sediment;
  const soil = () => s.ledger().reduce((a, k) => a + k.bed + k.water + k.out, 0);
  const before = soil();
  g.request(10);
  g.setSprings([{ x: 14, y: 10, rate: 0.0002 }]);
  for (let k = 0; k < 3000; k++) { g.tick(); if (k === 1500) g.request(40); }
  const w = g.waterLedger(), into = w.rain + w.spring, gone = w.soaked + w.evaporated + w.out + w.left;
  assert.ok(Math.abs(into - gone) / into < 1e-9, `水: 入った ${into} / 行き先 ${gone}`);
  assert.ok(Math.abs(soil() - before) / before < 1e-9, `土: ${before} → ${soil()}`);
  assert.ok(g.summary().cut > 0, '水源の下は掘れる');
});

test('お庭: 雨で流れている間は、早回しを上限で止める', () => {
  const g = new Garden({ rainMost: 10 }), e = g.weather.events[3];
  g.request(200);
  g.time = e.start + 60;
  g.tick();
  assert.equal(g.morph, 10);
  g.setSprings([{ x: 14, y: 10, rate: 0.00005 }]);
  g.time = e.end + 3600;
  for (let k = 0; k < 50 && g.weather.at(g.time) === null; k++) g.tick();
  assert.equal(g.morph, 200);
});
