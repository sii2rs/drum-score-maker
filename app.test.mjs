import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import * as scoreHelpers from "./score.js";

const source = (await readFile(new URL("./app.js", import.meta.url), "utf8"))
  .replace(/^import .* from "\.\/score\.js";\n/, "");

function setup(initialScore = { version: 2, tempo: 100, bars: [[], [], []], layout: [] }, options = {}) {
  const elements = new Map();
  const slots = new Map();
  const documentEvents = element();
  const storage = new Map([["drum-score-v1", JSON.stringify(initialScore)], ...Object.entries(options.storage ?? {})]);
  const measures = Array.from({ length: 3 }, () => ({
    bounds: { top: 100, bottom: 230, left: 0, right: 400, height: 130, width: 400 },
    scrolls: 0,
    getBoundingClientRect() { return this.bounds; },
    closest() { return { nextElementSibling: null }; },
    scrollIntoView() { this.scrolls++; },
  }));
  let interval;
  let context;

  function element() {
    return {
      listeners: {}, children: [], value: "", dataset: {},
      addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); },
      async fire(type, event = {}) {
        for (const handler of this.listeners[type] ?? []) await handler(event);
      },
      dispatchEvent(event) {
        for (const handler of this.listeners[event.type] ?? []) handler({ target: this });
      },
      setAttribute() {}, replaceChildren() {}, append() {}, focus() {},
    };
  }
  function getSlot(bar, step) {
    const key = `${bar}:${step}`;
    if (!slots.has(key)) {
      const classes = new Set();
      slots.set(key, {
        dataset: { bar: String(bar), step: String(step) },
        classList: {
          add: name => classes.add(name),
          remove: name => classes.delete(name),
          contains: name => classes.has(name),
        },
        closest: selector => selector === ".measure" ? measures[bar] : null,
        getBoundingClientRect: () => measures[bar].bounds,
        scrollIntoView() { this.scrolls = (this.scrolls ?? 0) + 1; },
        focus() {},
      });
    }
    return slots.get(key);
  }
  const document = {
    querySelector(selector) {
      if (selector === ".slot.playing") {
        return [...slots.values()].find(slot => slot.classList.contains("playing")) ?? null;
      }
      const match = /^\.slot\[data-bar="(\d+)"\]\[data-step="(\d+)"\]$/.exec(selector);
      if (match) return getSlot(Number(match[1]), Number(match[2]));
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    fire: documentEvents.fire.bind(documentEvents),
    createElement: element,
  };
  class AudioContext {
    constructor() { context = this; this.currentTime = 0; this.state = "running"; this.sampleRate = 10; this.sources = []; }
    async resume() { if (options.resume) await options.resume(); }
    createGain() {
      return { gain: { cancelScheduledValues() {}, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() { return this; }, disconnect() {} };
    }
    createBiquadFilter() {
      return { frequency: {}, Q: {}, connect() { return this; } };
    }
    createBufferSource() {
      const source = { connect() { return this; }, start(time) { this.started = time; }, stop(time) { this.stopped = time; } };
      this.sources.push(source);
      return source;
    }
    createBuffer(channels, length) { return { length, getChannelData: () => new Float32Array(length) }; }
  }
  const window = { innerHeight: 600, innerWidth: 800 };
  runInNewContext(source, {
    ...scoreHelpers, document, AudioContext, window,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    setInterval: callback => { interval = callback; return 1; }, clearInterval: () => { interval = null; },
    Event, console: options.console ?? console,
  });
  return { document, window, measures, getSlot, storage, get context() { return context; }, tick: () => interval?.() };
}

test("再生位置が画面外にある場合だけ小節にスクロールし、停止後は追従しない", async () => {
  const app = setup();
  const play = app.document.querySelector("#play");
  app.measures[0].bounds = { top: -150, bottom: -20, left: 0, right: 400, height: 130, width: 400 };
  await play.fire("click");
  app.tick();
  assert.equal(app.measures[0].scrolls, 0);

  app.context.currentTime = 0.08;
  app.tick();
  assert.equal(app.measures[0].scrolls, 1);
  assert.equal(app.getSlot(0, 0).classList.contains("playing"), true);

  app.measures[0].bounds = { top: 100, bottom: 230, left: 0, right: 400, height: 130, width: 400 };
  app.tick();
  assert.equal(app.measures[0].scrolls, 1);

  app.measures[1].bounds = { top: 620, bottom: 750, left: 0, right: 400, height: 130, width: 400 };
  app.context.currentTime = 0.08 + 32 * (60 / 100 / 8) + 0.001;
  app.tick();
  assert.equal(app.measures[1].scrolls, 1);
  assert.equal(app.getSlot(1, 0).classList.contains("playing"), true);

  await app.document.querySelector("#play").fire("click");
  app.tick();
  assert.equal(app.measures[1].scrolls, 1);
});

test("演奏中の小節と次の行が画面内に収まるように追従する", async () => {
  const app = setup();
  const measure = app.measures[0];
  measure.bounds = { top: 300, bottom: 430, left: 0, right: 400, height: 130, width: 400 };
  const next = { bottom: 780 };
  measure.closest = () => ({ nextElementSibling: { getBoundingClientRect: () => next } });
  const scrolls = [];
  app.window.scrollBy = ({ top }) => {
    scrolls.push(top);
    measure.bounds.top -= top;
    measure.bounds.bottom -= top;
    next.bottom -= top;
  };
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 0.08;
  app.tick();
  assert.deepEqual(scrolls, [180]);
  assert.equal(measure.bounds.top, 120);
  assert.equal(next.bottom, 600);
  app.tick();
  assert.deepEqual(scrolls, [180]);
});

test("画面が狭い場合は演奏中の小節を優先して次の行を表示する", async () => {
  const app = setup();
  app.window.innerHeight = 250;
  const measure = app.measures[0];
  measure.bounds = { top: 80, bottom: 210, left: 0, right: 400, height: 130, width: 400 };
  const next = { bottom: 400 };
  measure.closest = () => ({ nextElementSibling: { getBoundingClientRect: () => next } });
  const scrolls = [];
  app.window.scrollBy = ({ top }) => {
    scrolls.push(top);
    measure.bounds.top -= top;
    measure.bounds.bottom -= top;
    next.bottom -= top;
  };
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 0.08;
  app.tick();
  assert.deepEqual(scrolls, [80]);
  assert.equal(measure.bounds.top, 0);
  assert.equal(next.bottom, 320);
  app.tick();
  assert.deepEqual(scrolls, [80]);
});

test("再生ボタンは停止ボタンに切り替わり、停止時と演奏終了時に戻る", async () => {
  const app = setup();
  const button = app.document.querySelector("#play");
  const score = app.document.querySelector("#score");
  assert.equal(button.textContent, "▶ 再生");
  assert.match(score.innerHTML, /class="measure-play"[^>]*>▶<\/button>/);

  await button.fire("click");
  assert.equal(button.textContent, "■ 停止");
  assert.match(score.innerHTML, /class="measure-play" aria-label="再生を停止"[^>]*>■<\/button>/);
  await button.fire("click");
  assert.equal(button.textContent, "▶ 再生");

  await button.fire("click");
  app.context.currentTime = 0.08 + 96 * (60 / 100 / 8) + 0.001;
  app.tick();
  assert.equal(button.textContent, "▶ 再生");
  assert.match(score.innerHTML, /class="measure-play"[^>]*>▶<\/button>/);
});

test("小節内のボタンでも再生と停止を切り替えられる", async () => {
  const app = setup();
  const score = app.document.querySelector("#score");
  const click = () => score.fire("click", {
    target: { closest: selector => selector === ".measure-play" ? {} : null },
  });
  await click();
  assert.equal(app.document.querySelector("#play").textContent, "■ 停止");
  assert.match(score.innerHTML, /class="measure-play" aria-label="再生を停止"[^>]*>■<\/button>/);
  await click();
  assert.equal(app.document.querySelector("#play").textContent, "▶ 再生");
});

test("音声の起動待ち中に停止すると、起動後も再生しない", async () => {
  let resolveResume;
  const resume = new Promise(resolve => { resolveResume = resolve; });
  const app = setup(undefined, { resume: () => resume });
  const button = app.document.querySelector("#play");
  const pending = button.fire("click");
  assert.equal(button.textContent, "■ 停止");
  await button.fire("click");
  assert.equal(button.textContent, "▶ 再生");
  resolveResume();
  await pending;
  assert.equal(app.context.sources.length, 0);
  assert.equal(button.textContent, "▶ 再生");
});

test("音声の起動に失敗した場合は再生ボタンに戻る", async () => {
  const app = setup(undefined, {
    resume: () => Promise.reject(new Error("resume failed")),
    console: { error() {} },
  });
  await app.document.querySelector("#play").fire("click");
  assert.equal(app.document.querySelector("#play").textContent, "▶ 再生");
  assert.match(app.document.querySelector("#status").textContent, /音声を再生できませんでした/);
});

test("画面より大きい小節では演奏位置へスクロールする", async () => {
  const app = setup();
  app.measures[0].bounds = { top: -50, bottom: 650, left: 0, right: 400, height: 700, width: 400 };
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 0.08;
  app.tick();
  assert.equal(app.getSlot(0, 0).scrolls, 1);
  assert.equal(app.measures[0].scrolls, 0);
});

test("途中の選択位置からの再生も追従する", async () => {
  const app = setup();
  const slot = app.getSlot(2, 8);
  app.measures[2].bounds = { top: 650, bottom: 780, left: 0, right: 400, height: 130, width: 400 };
  await app.document.querySelector("#score").fire("click", {
    target: { closest: selector => selector === ".slot" ? slot : null },
  });
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 0.08;
  app.tick();
  assert.equal(slot.classList.contains("playing"), true);
  assert.equal(app.measures[2].scrolls, 1);
});

test("小節の追加・削除ボタンは譜面の下にある", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  const editor = html.match(/<section class="panel editor"[\s\S]*?<\/section>/)?.[0];
  assert.ok(editor);
  const score = editor.indexOf('id="score"');
  assert.ok(score !== -1);
  assert.ok(editor.indexOf('id="add-bar"') > score);
  assert.ok(editor.indexOf('id="remove-bar"') > score);
});

test("小節のコピーを直後に挿入し、元の選択と音符の独立性を保つ", async () => {
  const original = [
    { step: 0, duration: 4, instruments: ["kick", "hihat"] },
    { step: 4, duration: 4, instruments: ["snare"] },
  ];
  const app = setup({
    version: 2, tempo: 100,
    bars: [original, [], [{ step: 4, duration: 4, instruments: ["crash"] }]], layout: [1, 2],
  });
  const score = app.document.querySelector("#score");
  const selectedSlot = app.getSlot(2, 4);
  await score.fire("click", {
    target: { closest: selector => selector === ".slot" ? selectedSlot : null },
  });
  assert.match(score.innerHTML, /class="measure-copy" data-bar="0"[^>]*>コピー<\/button>/);
  await score.fire("click", {
    target: { closest: selector => selector === ".measure-copy" ? { dataset: { bar: "0" } } : null },
  });
  let saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.deepEqual(saved.bars, [original, original, [], [{ step: 4, duration: 4, instruments: ["crash"] }]]);
  assert.deepEqual(saved.layout, [1, 2]);
  assert.match(app.document.querySelector("#selection").textContent, /^4小節目/);
  assert.equal(scoreHelpers.validateScore(saved), true);

  const firstSlot = app.getSlot(0, 0);
  await score.fire("click", { target: { closest: selector => selector === ".slot" ? firstSlot : null } });
  await app.document.fire("keydown", {
    key: "a", target: { closest: () => null }, preventDefault() {},
  });
  saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.deepEqual(saved.bars[0][0].instruments, ["kick"]);
  assert.deepEqual(saved.bars[1], original);
  assert.equal(setup(saved).document.querySelector("#bar-count").textContent, "（4小節）");
});

test("位置に応じて音価を再計算し、Cで音符と休符を切り替えて保存できる", async () => {
  const app = setup();
  const score = app.document.querySelector("#score");
  const select = step => score.fire("click", {
    target: { closest: selector => selector === ".slot" ? app.getSlot(0, step) : null },
  });
  const press = key => app.document.fire("keydown", {
    key, target: { closest: () => null }, preventDefault() {},
  });
  const savedBar = () => JSON.parse(app.storage.get("drum-score-v1")).bars[0];
  await press("a");
  assert.deepEqual(savedBar(), [{ step: 0, duration: 8, instruments: ["hihat"] }]);
  await select(4);
  await press("C");
  assert.deepEqual(savedBar(), [
    { step: 0, duration: 4, instruments: ["hihat"] },
    { step: 4, duration: 4, instruments: [], rest: true },
  ]);
  await select(6);
  await press("z");
  assert.deepEqual(savedBar().map(note => [note.step, note.duration]), [[0, 4], [4, 2], [6, 2]]);
  await select(1);
  await press("d");
  assert.deepEqual(savedBar().map(note => [note.step, note.duration]), [[0, 1], [1, 1], [4, 2], [6, 2]]);
  await select(6);
  await press("c");
  assert.equal(savedBar()[3].rest, true);
  assert.deepEqual(savedBar()[3].instruments, []);
  await press("w");
  assert.deepEqual(savedBar()[3].instruments, ["crash"]);
  assert.equal(savedBar()[3].rest, undefined);
  await select(4);
  await press("c");
  assert.deepEqual(savedBar().map(note => [note.step, note.duration]), [[0, 1], [1, 1], [6, 2]]);
  const reloaded = setup(JSON.parse(app.storage.get("drum-score-v1")));
  assert.doesNotMatch(reloaded.document.querySelector("#score").innerHTML, /NaN|Infinity/);
});

test("保存済み楽譜は読み込み時に音価を再計算する", async () => {
  const app = setup({ version: 2, tempo: 100, layout: [], bars: [[
    { step: 0, duration: 2, instruments: ["hihat"] },
    { step: 4, duration: 1, instruments: ["snare"] },
  ]] });
  await app.document.querySelector("#add-bar").fire("click");
  const saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.deepEqual(saved.bars[0].map(note => note.duration), [4, 4]);
});

test("休符ボタンで休符を入力し、コピーとファイル読み込みでも保持する", async () => {
  const app = setup();
  await app.document.querySelector("#instruments").fire("click", {
    target: { closest: selector => selector === "button" ? { dataset: { rest: "true" } } : null },
  });
  let saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.deepEqual(saved.bars[0], [{ step: 0, duration: 8, instruments: [], rest: true }]);
  await app.document.querySelector("#score").fire("click", {
    target: { closest: selector => selector === ".measure-copy" ? { dataset: { bar: "0" } } : null },
  });
  saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.deepEqual(saved.bars[1], saved.bars[0]);
  saved.bars.push(...Array.from({ length: 10 }, () => []));
  await app.document.querySelector("#score-file").fire("change", {
    target: { files: [{ name: "score.json", text: async () => JSON.stringify(saved) }], value: "score.json" },
  });
  assert.equal(app.document.querySelector("#bar-count").textContent, "（14小節）");
  assert.deepEqual(JSON.parse(app.storage.get("drum-score-v1")).bars[0], saved.bars[0]);
});

test("8小節を超えるアプリ内楽譜も読み込み、コピーして保存できる", async () => {
  const libraryScore = { version: 2, tempo: 100, bars: Array.from({ length: 12 }, () => []), layout: [] };
  const app = setup(undefined, { storage: {
    "drum-score-library-v1": JSON.stringify([{ id: "saved", name: "test", score: libraryScore }]),
    "drum-score-active-v1": "saved",
  } });
  assert.equal(app.document.querySelector("#bar-count").textContent, "（12小節）");
  await app.document.querySelector("#score").fire("click", {
    target: { closest: selector => selector === ".measure-copy" ? { dataset: { bar: "0" } } : null },
  });
  const library = JSON.parse(app.storage.get("drum-score-library-v1"));
  assert.equal(library[0].score.bars.length, 13);
});

test("休符を含む楽譜を再生しても休符から音は生成されない", async () => {
  const app = setup({ version: 2, tempo: 100, layout: [], bars: [[
    { step: 0, duration: 4, instruments: ["crash"] },
    { step: 4, duration: 4, instruments: [], rest: true },
  ]] });
  await app.document.querySelector("#play").fire("click");
  assert.equal(app.context.sources.length, 1);
  assert.doesNotMatch(app.document.querySelector("#score").innerHTML, /NaN|Infinity/);
});

test("コピーは再生中は無効で、8小節を超えて空の末尾小節もコピーできる", async () => {
  const app = setup({ version: 2, tempo: 100, bars: Array.from({ length: 7 }, () => []), layout: [] });
  const score = app.document.querySelector("#score");
  const copyLast = () => score.fire("click", {
    target: { closest: selector => selector === ".measure-copy" ? { dataset: { bar: "6" } } : null },
  });
  await app.document.querySelector("#play").fire("click");
  assert.match(score.innerHTML, /class="measure-copy" data-bar="6"[^>]*disabled[^>]*>/);
  await copyLast();
  assert.equal(JSON.parse(app.storage.get("drum-score-v1")).bars.length, 7);
  await app.document.querySelector("#play").fire("click");
  await copyLast();
  assert.equal(JSON.parse(app.storage.get("drum-score-v1")).bars.length, 8);
  assert.doesNotMatch(score.innerHTML, /class="measure-copy" data-bar="6"[^>]*disabled[^>]*>/);
  await copyLast();
  assert.equal(JSON.parse(app.storage.get("drum-score-v1")).bars.length, 9);
  await app.document.querySelector("#add-bar").fire("click");
  const saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.equal(saved.bars.length, 10);
  assert.equal(scoreHelpers.validateScore(saved), true);
  assert.equal(setup(saved).document.querySelector("#bar-count").textContent, "（10小節）");
});

test("WとEでクラッシュとゴーストスネアを入力し、保存・再読み込みできる", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  assert.match(html, /data-instrument="crash">W: クラッシュシンバル/);
  assert.match(html, /data-instrument="ghost-snare">E: ゴーストスネア/);
  const app = setup();
  const press = key => app.document.fire("keydown", {
    key, target: { closest: () => null }, preventDefault() {},
  });
  await press("w");
  await press("E");
  await press("q");
  const saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.deepEqual(saved.bars[0][0].instruments, ["crash", "ghost-snare", "open-hihat"]);
  assert.equal(scoreHelpers.validateScore(saved), true);

  const reloaded = setup(saved);
  const rendered = reloaded.document.querySelector("#score").innerHTML;
  assert.match(rendered, /<path d="M110 19l-10 5 10 5" fill="none"/);
  assert.match(rendered, /M100 29l10 10m0-10l-10 10/);
  assert.match(rendered, /<circle cx="117" cy="24" r="5"/);
  assert.doesNotMatch(rendered, /NaN/);
  await press("w");
  assert.deepEqual(JSON.parse(app.storage.get("drum-score-v1")).bars[0][0].instruments,
    ["ghost-snare", "open-hihat"]);
});

test("クラッシュシンバルを再生すると長いノイズ音が生成される", async () => {
  const app = setup({ version: 2, tempo: 100, bars: [[
    { step: 0, duration: 2, instruments: ["crash"] },
  ]], layout: [] });
  await app.document.querySelector("#play").fire("click");
  assert.equal(app.context.sources.length, 1);
  assert.equal(app.context.sources[0].buffer.length, 12);
  assert.ok(Math.abs(app.context.sources[0].stopped - app.context.sources[0].started - 1.2) < 1e-9);
});
