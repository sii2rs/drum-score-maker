import { test } from "node:test";
import assert from "node:assert/strict";
import { canFit, ownerAt, restsFor, validateScore } from "./score.js";

test("長い音符の途中を選ぶとその音符を指し、重なりは許可しない", () => {
  const bar = [{ step: 0, duration: 4, instruments: ["kick", "hihat"] },
    { step: 6, duration: 2, instruments: ["snare"] }];
  assert.equal(ownerAt(bar, 3), 0);
  assert.equal(ownerAt(bar, 4), -1);
  assert.equal(canFit(bar, 4, 4), false);
  assert.equal(canFit(bar, 4, 2), true);
});

test("空き部分は拍の区切りに収まる休符になる", () => {
  const bar = [{ step: 2, duration: 1, instruments: ["snare"] }];
  assert.deepEqual(restsFor(bar), [
    { step: 0, duration: 2 }, { step: 3, duration: 1 },
    { step: 4, duration: 4 }, { step: 8, duration: 4 }, { step: 12, duration: 4 },
  ]);
});

test("保存された楽譜の音価、拍、重なりを検証する", () => {
  const note = { step: 0, duration: 4, instruments: ["kick"] };
  assert.equal(validateScore({ tempo: 100, bars: [[note]] }), true);
  assert.equal(validateScore({ tempo: 100, bars: [[note, { ...note, step: 2, duration: 2 }]] }), false);
  assert.equal(validateScore({ tempo: 100, bars: [[{ ...note, step: 3 }]] }), false);
  assert.equal(validateScore({ tempo: 100, bars: [[{ ...note, instruments: ["unknown"] }]] }), false);
});
