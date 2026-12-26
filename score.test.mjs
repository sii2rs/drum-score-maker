import { test } from "node:test";
import assert from "node:assert/strict";
import { canFit, ownerAt, restsFor, beamGroups, recalculateDurations, validateScore, normalizeLegacyScore } from "./score.js";

test("長い音符の途中を選ぶとその音符を指し、重なりは許可しない", () => {
  const bar = [{ step: 0, duration: 4, instruments: ["kick", "hihat"] },
    { step: 6, duration: 2, instruments: ["snare"] }];
  assert.equal(ownerAt(bar, 3), 0);
  assert.equal(ownerAt(bar, 4), -1);
  assert.equal(canFit(bar, 4, 4), false);
  assert.equal(canFit(bar, 4, 2), true);
});

test("空き部分は拍の区切りに収まる休符になる", () => {
  const bar = [{ step: 4, duration: 2, instruments: ["snare"] }];
  assert.deepEqual(restsFor(bar), [
    { step: 0, duration: 4 }, { step: 6, duration: 2 },
    { step: 8, duration: 8 }, { step: 16, duration: 8 }, { step: 24, duration: 8 },
  ]);
});

test("音価は次の音符・休符と拍の境界から決まり、端数は休符になる", () => {
  const bar = recalculateDurations([
    { step: 10, duration: 1, instruments: ["kick"] },
    { step: 0, duration: 1, instruments: ["hihat"] },
    { step: 3, duration: 1, instruments: [], rest: true },
    { step: 4, duration: 1, instruments: ["snare"] },
    { step: 8, duration: 1, instruments: ["hihat"] },
    { step: 11, duration: 1, instruments: ["snare"] },
  ]);
  assert.deepEqual(bar.map(note => [note.step, note.duration]), [
    [0, 2], [3, 1], [4, 4], [8, 2], [10, 1], [11, 1],
  ]);
  assert.deepEqual(restsFor(bar), [
    { step: 2, duration: 1 }, { step: 3, duration: 1 },
    { step: 12, duration: 4 }, { step: 16, duration: 8 }, { step: 24, duration: 8 },
  ]);
  assert.equal(validateScore({ tempo: 100, version: 2, bars: [bar] }), true);
  assert.equal(beamGroups(bar).flat().some(note => note.rest), false);
  assert.equal(validateScore({ tempo: 100, bars: [[{ step: 0, duration: 1, instruments: ["kick"], rest: true }]] }), false);
  assert.equal(validateScore({ tempo: 100, bars: [[{ step: 0, duration: 1, instruments: [] }]] }), false);
});

test("連桁は拍内の音符を休符越しにもまとめ、拍境界では分かれる", () => {
  const bar = [
    { step: 0, duration: 4, instruments: ["hihat"] },
    { step: 4, duration: 2, instruments: ["snare"] },
    { step: 6, duration: 1, instruments: ["kick"] },
    { step: 7, duration: 1, instruments: ["hihat"] },
    { step: 8, duration: 4, instruments: ["snare"] },
    { step: 12, duration: 4, instruments: ["kick"] },
    { step: 16, duration: 2, instruments: ["hihat"] },
    { step: 20, duration: 2, instruments: ["snare"] },
    { step: 24, duration: 4, instruments: ["kick"] },
    { step: 28, duration: 4, instruments: ["hihat"] },
  ];
  assert.deepEqual(beamGroups(bar).map(group => group.map(note => note.step)), [
    [0, 4, 6, 7], [8, 12], [16, 20], [24, 28],
  ]);
});

test("32分音符と新しい楽器を保存できる", () => {
  const bar = [
    { step: 0, duration: 8, instruments: ["hihat"] },
    { step: 8, duration: 1, instruments: ["ghost-snare"] },
    { step: 12, duration: 4, instruments: ["open-hihat"] },
    { step: 16, duration: 2, instruments: ["high-tom"] },
    { step: 18, duration: 2, instruments: ["ride"] },
    { step: 20, duration: 2, instruments: ["mid-tom"] },
    { step: 24, duration: 4, instruments: ["floor-tom"] },
  ];
  assert.equal(validateScore({ tempo: 100, bars: [bar], version: 2 }), true);
  assert.equal(validateScore({ tempo: 100, bars: [[
    { step: 7, duration: 1, instruments: ["ghost_snare"] },
  ]], version: 2 }), true);
});

test("旧保存形式の位置と音価を新しい32分単位に変換する", () => {
  const old = { tempo: 120, bars: [[{ step: 2, duration: 4, instruments: ["kick"] }]] };
  assert.deepEqual(normalizeLegacyScore(old), {
    tempo: 120,
    version: 2,
    layout: [],
    bars: [[{ step: 4, duration: 8, instruments: ["kick"] }]],
  });
});

test("保存された楽譜の音価、拍、重なりを検証する", () => {
  const note = { step: 0, duration: 4, instruments: ["kick"] };
  assert.equal(validateScore({ tempo: 100, bars: [[note]] }), true);
  assert.equal(validateScore({ tempo: 100, bars: [[note, { ...note, step: 2, duration: 2 }]] }), false);
  assert.equal(validateScore({ tempo: 100, bars: [[{ ...note, step: 3 }]] }), false);
  assert.equal(validateScore({ tempo: 100, bars: [[{ ...note, instruments: ["unknown"] }]] }), false);
});
