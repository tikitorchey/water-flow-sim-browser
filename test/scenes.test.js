import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEV, TOP, VERSION, resolve } from '../src/scenes.js';

test('メニューに並ぶ場面のページがあり、# の名前から開ける', () => {
  const all = [...TOP, ...DEV];
  assert.equal(new Set(all.map((s) => s.id)).size, all.length);
  for (const s of all) {
    assert.match(s.id, /^[a-z0-9-]+$/);
    if (!s.page) continue;
    assert.ok(existsSync(new URL(`../${s.page}`, import.meta.url)), s.page);
    assert.equal(resolve(`#${s.id}`).scene, s);
  }
});

test('画面に出すバージョンは package.json と同じ', () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version);
});

test('水の実験室は開発用モードの中にある', () => {
  assert.equal(resolve('#water-lab').parent, 'dev');
});

test('知らない名前や準備中の場面は、メニューに戻す', () => {
  const soon = DEV.filter((s) => !s.page).map((s) => `#${s.id}`);
  for (const hash of ['', '#', '#menu', '#nothing', ...soon]) assert.equal(resolve(hash).view, 'top');
});
