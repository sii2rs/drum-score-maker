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
      listeners: {}, children: [], value: "", dataset: {}, attributes: {},
      addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); },
      async fire(type, event = {}) {
        for (const handler of this.listeners[type] ?? []) await handler(event);
      },
      dispatchEvent(event) {
        for (const handler of this.listeners[event.type] ?? []) handler({ target: this });
      },
      setAttribute(name, value) { this.attributes[name] = value; }, replaceChildren() {}, append() {}, focus() {},
      getBoundingClientRect() { return { height: 0 }; },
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
  const window = { innerHeight: 600, innerWidth: 800, scrollBy() {} };
  runInNewContext(source, {
    ...scoreHelpers, document, AudioContext, window,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    confirm: options.confirm ?? (() => true),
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

test("再生ボタンは一時停止に切り替わり、停止時と演奏終了時に戻る", async () => {
  const app = setup();
  const button = app.document.querySelector("#play");
  const score = app.document.querySelector("#score");
  assert.equal(button.textContent, "▶ 再生");
  assert.match(score.innerHTML, /class="measure-play"[^>]*>▶<\/button>/);

  await button.fire("click");
  assert.equal(button.textContent, "Ⅱ 一時停止");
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
  assert.equal(app.document.querySelector("#play").textContent, "Ⅱ 一時停止");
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
  assert.equal(button.textContent, "Ⅱ 一時停止");
  await button.fire("click");
  assert.equal(button.textContent, "▶ 再生");
  resolveResume();
  await pending;
  assert.equal(app.context.sources.length, 0);
  assert.equal(button.textContent, "▶ 再生");
});

test("一時停止は位置を保持し、再開後の音符を正しい間隔で再生する", async () => {
  const app = setup({ version: 2, tempo: 100, layout: [], bars: [[
    { step: 0, duration: 2, instruments: ["crash"] },
    { step: 8, duration: 2, instruments: ["crash"] },
  ]] });
  const play = app.document.querySelector("#play");
  await play.fire("click");
  app.context.currentTime = 0.08 + 4.5 * (60 / 100 / 8);
  app.tick();
  await play.fire("click");
  assert.ok(Math.abs(app.document.querySelector("#playback-progress").value - 4.5 / 32 * 100) < 1e-8);
  assert.equal(app.getSlot(0, 4).classList.contains("playing"), false);
  await play.fire("click");
  assert.equal(app.context.sources.length, 1);
  app.context.currentTime += 0.08 + 3.5 * (60 / 100 / 8) - 0.1;
  app.tick();
  assert.equal(app.context.sources.length, 2);
  assert.ok(Math.abs(app.context.sources[1].started - (0.08 + 4.5 * 0.075 + 0.08 + 3.5 * 0.075)) < 1e-8);
});

test("停止は選択位置と進捗を先頭に戻し、次の再生も先頭から始まる", async () => {
  const app = setup();
  const slot = app.getSlot(2, 8);
  await app.document.querySelector("#score").fire("click", {
    target: { closest: selector => selector === ".slot" ? slot : null },
  });
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 0.2;
  app.tick();
  await app.document.querySelector("#stop").fire("click");
  assert.equal(app.document.querySelector("#playback-progress").value, 0);
  assert.match(app.document.querySelector("#selection").textContent, /^1小節目/);
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime += 0.08;
  app.tick();
  assert.equal(app.getSlot(0, 0).classList.contains("playing"), true);
});

test("一時停止中のテンポ変更は再開位置を保ち、位置の選択は再開位置を更新する", async () => {
  const app = setup();
  const play = app.document.querySelector("#play");
  await play.fire("click");
  app.context.currentTime = 0.38;
  app.tick();
  await play.fire("click");
  const tempo = app.document.querySelector("#tempo");
  tempo.value = "120";
  tempo.dispatchEvent(new Event("change"));
  await play.fire("click");
  app.context.currentTime += 0.08;
  app.tick();
  assert.equal(app.getSlot(0, 4).classList.contains("playing"), true);
  await play.fire("click");
  const slot = app.getSlot(1, 8);
  await app.document.querySelector("#score").fire("click", {
    target: { closest: selector => selector === ".slot" ? slot : null },
  });
  await play.fire("click");
  app.context.currentTime += 0.08;
  app.tick();
  assert.equal(slot.classList.contains("playing"), true);
});

test("ループは末尾から先頭の音を予約し、オフにすると次の末尾で終了する", async () => {
  const app = setup({ version: 2, tempo: 100, layout: [], bars: [[
    { step: 0, duration: 2, instruments: ["crash"] },
  ]] });
  const loop = app.document.querySelector("#loop");
  await loop.fire("click");
  assert.equal(loop.attributes["aria-pressed"], "true");
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 2.37;
  app.tick();
  assert.equal(app.context.sources.length, 2);
  assert.ok(Math.abs(app.context.sources[1].started - 2.48) < 1e-8);
  app.context.currentTime = 2.5;
  app.tick();
  assert.ok(app.document.querySelector("#playback-progress").value < 2);
  await loop.fire("click");
  assert.equal(loop.attributes["aria-pressed"], "false");
  app.context.currentTime = 5;
  app.tick();
  assert.equal(app.document.querySelector("#play").textContent, "▶ 再生");
  assert.equal(app.document.querySelector("#playback-progress").value, 100);
});

test("音符のない楽譜でもループを継続し、一時停止できる", async () => {
  const app = setup({ version: 2, tempo: 100, layout: [], bars: [[]] });
  await app.document.querySelector("#loop").fire("click");
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 2.6;
  app.tick();
  assert.equal(app.document.querySelector("#play").textContent, "Ⅱ 一時停止");
  assert.ok(app.document.querySelector("#playback-progress").value < 10);
  await app.document.querySelector("#play").fire("click");
  assert.equal(app.document.querySelector("#play").textContent, "▶ 再生");
});

test("固定バーに隠れた演奏位置はバーの上までスクロールする", async () => {
  const app = setup();
  app.document.querySelector(".playback-bar").getBoundingClientRect = () => ({ height: 100 });
  const measure = app.measures[0];
  measure.bounds = { top: 470, bottom: 600, left: 0, right: 400, height: 130, width: 400 };
  const scrolls = [];
  app.window.scrollBy = ({ top }) => scrolls.push(top);
  await app.document.querySelector("#play").fire("click");
  app.context.currentTime = 0.08;
  app.tick();
  assert.deepEqual(scrolls, [100]);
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

test("テンポと再生操作は画面下部の固定バーにある", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  const styles = await readFile(new URL("./style.css", import.meta.url), "utf8");
  const bar = html.match(/<div id="playback-bar" class="playback-bar"[\s\S]*?<\/div>\s*<\/div>/)?.[0];
  const main = html.match(/<main>[\s\S]*?<\/main>/)?.[0];
  assert.ok(bar);
  assert.ok(main);
  assert.ok(html.indexOf(bar) < html.indexOf("<main>"));
  assert.doesNotMatch(main, /id="playback-bar"/);
  assert.match(bar, /for="tempo"/);
  assert.match(bar, /id="play"/);
  assert.match(styles, /\.playback-bar\s*\{[^}]*position:\s*fixed/);
  assert.match(styles, /\.playback-bar\s*\{[^}]*z-index:\s*1000/);
  assert.match(bar, /id="playback-progress"/);
  assert.match(bar, /id="stop"/);
  assert.match(bar, /id="loop"/);
  assert.match(styles, /main\s*\{[^}]*padding: 38px 24px calc\(150px \+ env\(safe-area-inset-bottom\)\)/);
});

test("拍の区切り線は前後の32分音符から離れ、背景の境界と揃う", async t => {
  for (const [label, count] of [["1小節表示", 1], ["2小節表示", 2]]) {
    await t.test(label, () => {
      const bar = [7, 8, 15, 16, 23, 24].map(step => ({
        step, duration: 1, instruments: ["high-tom"],
      }));
      const app = setup({
        version: 2, tempo: 100, layout: [],
        bars: count === 1 ? [bar] : [bar, []],
      });
      const html = app.document.querySelector("#score").innerHTML
        .split('<div class="measure" data-bar="0">')[1].split("</svg>")[0];
      const lines = [...html.matchAll(/<path d="M([\d.]+) 44V84" stroke="#aeb6c5"/g)]
        .map(match => Number(match[1]));
      const heads = [...html.matchAll(/<ellipse cx="([\d.]+)" cy="49" rx="7"/g)]
        .map(match => Number(match[1]));
      const shades = [...html.matchAll(/<rect x="([\d.]+)" y="44" width="([\d.]+)" height="40" fill="#f7f8fc"/g)]
        .map(match => ({ start: Number(match[1]), width: Number(match[2]) }));
      assert.equal(lines.length, 3);
      assert.equal(heads.length, 6);
      for (let beat = 0; beat < 3; beat++) {
        assert.ok(lines[beat] - heads[beat * 2] - 7 >= 4);
        assert.ok(heads[beat * 2 + 1] - 7 - lines[beat] >= 4);
      }
      assert.equal(shades.length, 2);
      assert.equal(shades[0].start, lines[0]);
      assert.equal(shades[0].start + shades[0].width, lines[1]);
      assert.equal(shades[1].start, lines[2]);
      assert.equal(shades[1].start + shades[1].width, count === 1 ? 1000 : 685);
    });
  }
});

test("各行の五線を隙間なくつなぎ、拍子記号は楽譜の先頭にだけ描く", () => {
  const app = setup({ version: 2, tempo: 100, layout: [2, 1], bars: [[], [], [], []] });
  const html = app.document.querySelector("#score").innerHTML;
  const bars = html.split('<div class="measure" data-bar="').slice(1)
    .map(part => part.split("</svg>")[0]);
  assert.equal(bars.length, 4);
  assert.doesNotMatch(html, /Ⅱ|preserveAspectRatio="none"/);
  assert.equal((html.match(/<text x="12" y="61"/g) ?? []).length, 1);
  assert.equal((html.match(/<text x="12" y="78"/g) ?? []).length, 1);
  for (const [index, bar] of bars.entries()) {
    const width = index < 2 ? 685 : 1000;
    for (let y = 44; y <= 84; y += 10) {
      assert.match(bar, new RegExp(`<path d="M0 ${y}H${width}"/>`));
    }
    assert.match(bar, /<path d="M0 44V84/);
    assert.equal(bar.includes(` M${width - 1} 44V84`), index !== 0);
    assert.match(bar, new RegExp(`viewBox="0 0 ${width} 110" preserveAspectRatio="xMinYMin meet"`));
  }
});

test("譜面のSVGだけが等比縮小され、操作部はSVGの外にある", async () => {
  const styles = await readFile(new URL("./style.css", import.meta.url), "utf8");
  const html = setup({ version: 2, tempo: 100, layout: [], bars: [[], []] })
    .document.querySelector("#score").innerHTML;
  assert.match(styles, /\.measure svg\s*\{[^}]*width:\s*100%;[^}]*height:\s*auto/);
  assert.match(styles, /\.row-measures\.two-columns\s*\{[^}]*repeat\(2,/);
  assert.match(html, /class="measure-controls"[\s\S]*class="measure-copy"[\s\S]*<\/div><svg/);
  assert.equal((html.match(/class="measure-controls"/g) ?? []).length, 2);
});

test("スペースキーで小節を追加し、入力欄・ボタン・再生中は誤作動しない", async () => {
  const app = setup();
  const score = app.document.querySelector("#score");
  const slot = app.getSlot(0, 0);
  const event = {
    key: " ", target: { closest: selector => selector === ".slot" ? slot : null },
    preventDefault() { this.prevented = true; },
  };
  await score.fire("keydown", event);
  assert.equal(event.prevented, undefined);
  await app.document.fire("keydown", event);
  assert.equal(event.prevented, true);
  assert.equal(JSON.parse(app.storage.get("drum-score-v1")).bars.length, 4);
  assert.match(app.document.querySelector("#selection").textContent, /^4小節目/);

  await app.document.fire("keydown", { ...event, repeat: true });
  for (const selector of ["input, textarea, select", 'button, [contenteditable="true"]']) {
    const focused = {
      key: " ", target: { closest: query => query === selector ? {} : null },
      preventDefault() { this.prevented = true; },
    };
    await app.document.fire("keydown", focused);
    assert.equal(focused.prevented, undefined);
  }
  await app.document.querySelector("#play").fire("click");
  await app.document.fire("keydown", event);
  assert.equal(JSON.parse(app.storage.get("drum-score-v1")).bars.length, 4);
});

test("16分単位を既定とし、ボタンで32分単位の入力に切り替える", async () => {
  const app = setup();
  const score = app.document.querySelector("#score");
  const toggle = app.document.querySelector("#grid-32");
  const select = step => score.fire("click", {
    target: { closest: selector => selector === ".slot" ? app.getSlot(0, step) : null },
  });
  const press = key => app.document.fire("keydown", {
    key, target: { closest: () => null }, preventDefault() {},
  });
  assert.equal(toggle.attributes["aria-pressed"], "false");
  assert.match(score.innerHTML, /data-step="1" role="button" tabindex="-1" aria-hidden="true"/);
  await select(1);
  assert.match(app.document.querySelector("#selection").textContent, /1拍目の16分位置1$/);
  await press("ArrowRight");
  assert.match(app.document.querySelector("#selection").textContent, /1拍目の16分位置2$/);

  await toggle.fire("click");
  assert.equal(toggle.attributes["aria-pressed"], "true");
  assert.match(score.innerHTML, /data-step="1" role="button" tabindex="0" aria-hidden="false"/);
  await select(1);
  await press("a");
  let saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.equal(saved.bars[0][0].step, 1);
  assert.equal(saved.bars[0][0].duration, 1);
  await toggle.fire("click");
  assert.equal(toggle.attributes["aria-pressed"], "false");
  assert.match(app.document.querySelector("#selection").textContent, /1拍目の16分位置1$/);
  saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.equal(saved.bars[0][0].step, 1);

  await app.document.querySelector("#play").fire("click");
  assert.equal(toggle.disabled, true);
  await toggle.fire("click");
  assert.equal(toggle.attributes["aria-pressed"], "false");
  app.context.currentTime = 0.08 + 60 / 100 / 8 + 0.001;
  app.tick();
  assert.equal(app.getSlot(0, 1).classList.contains("playing"), true);
  assert.equal(app.context.sources.length, 1);
  await app.document.querySelector("#play").fire("click");
  assert.equal(toggle.disabled, false);
});

test("入力間隔に応じて小節の境界も移動できる", async () => {
  const app = setup();
  const score = app.document.querySelector("#score");
  const press = key => app.document.fire("keydown", {
    key, target: { closest: () => null }, preventDefault() {},
  });
  await score.fire("click", {
    target: { closest: selector => selector === ".slot" ? app.getSlot(0, 31) : null },
  });
  assert.match(app.document.querySelector("#selection").textContent, /^1小節目・4拍目の16分位置4$/);
  await press("ArrowRight");
  assert.match(app.document.querySelector("#selection").textContent, /^2小節目・1拍目の16分位置1$/);
  await press("ArrowLeft");
  assert.match(app.document.querySelector("#selection").textContent, /^1小節目・4拍目の16分位置4$/);
  await app.document.querySelector("#grid-32").fire("click");
  await press("ArrowRight");
  assert.match(app.document.querySelector("#selection").textContent, /^1小節目・4拍目の32分位置8$/);
  await press("ArrowRight");
  assert.match(app.document.querySelector("#selection").textContent, /^2小節目・1拍目の32分位置1$/);
  await press("ArrowLeft");
  assert.match(app.document.querySelector("#selection").textContent, /^1小節目・4拍目の32分位置8$/);
});

test("小節を前後に挿入し、他の小節の順序と選択を保つ", async t => {
  const instruments = ["kick", "snare", "hihat", "crash"];
  const cases = [
    { from: 0, to: 2, x: 75, expected: ["snare", "hihat", "kick", "crash"] },
    { from: 0, to: 2, x: 25, expected: ["snare", "kick", "hihat", "crash"] },
    { from: 3, to: 1, x: 25, expected: ["kick", "crash", "snare", "hihat"] },
    { from: 3, to: 1, x: 75, expected: ["kick", "snare", "crash", "hihat"] },
    { from: 1, to: 2, x: 25, expected: instruments },
    { from: 1, to: 1, x: 75, expected: instruments },
  ];
  for (const { from, to, x, expected } of cases) {
    await t.test(`${from} -> ${to} (${x})`, async () => {
      const app = setup({
        version: 2, tempo: 100, layout: [1, 2],
        bars: instruments.map(name => [{ step: 0, duration: 8, instruments: [name] }]),
      });
      const score = app.document.querySelector("#score");
      const selectedSlot = app.getSlot(2, 0);
      await score.fire("click", {
        target: { closest: selector => selector === ".slot" ? selectedSlot : null },
      });

      const classes = new Set();
      const child = {};
      const measure = {
        dataset: { bar: String(to) },
        getBoundingClientRect: () => ({ left: 0, width: 100 }),
        contains: element => element === child,
        classList: {
          add: name => classes.add(name),
          remove: (...names) => names.forEach(name => classes.delete(name)),
        },
      };
      const target = { closest: selector => selector === ".measure" ? measure : null };
      const transfer = { setData() {} };
      await score.fire("dragstart", {
        target: { closest: selector => selector === ".drag-handle" ? { dataset: { bar: String(from) } } : null },
        dataTransfer: transfer, preventDefault() {},
      });
      await score.fire("dragover", { target, clientX: x, dataTransfer: transfer, preventDefault() {} });
      assert.equal(transfer.dropEffect, "move");
      assert.equal(classes.has(x < 50 ? "drag-over-before" : "drag-over-after"), true);
      await score.fire("dragleave", { target, relatedTarget: child });
      assert.equal(classes.size, 1);
      await score.fire("drop", { target, clientX: x, preventDefault() {} });
      assert.equal(classes.size, 0);

      const saved = JSON.parse(app.storage.get("drum-score-v1"));
      assert.deepEqual(saved.bars.map(bar => bar[0].instruments[0]), expected);
      assert.deepEqual(saved.layout, [1, 2]);
      assert.match(app.document.querySelector("#selection").textContent, new RegExp(`^${expected.indexOf("hihat") + 1}小節目`));
    });
  }
});

test("ドラッグを中止すると挿入位置の表示が消える", async () => {
  const app = setup();
  const score = app.document.querySelector("#score");
  const classes = new Set();
  const measure = {
    dataset: { bar: "1" },
    getBoundingClientRect: () => ({ left: 0, width: 100 }),
    classList: {
      add: name => classes.add(name),
      remove: (...names) => names.forEach(name => classes.delete(name)),
    },
  };
  await score.fire("dragstart", {
    target: { closest: () => ({ dataset: { bar: "0" } }) },
    dataTransfer: { setData() {} }, preventDefault() {},
  });
  await score.fire("dragover", {
    target: { closest: () => measure }, clientX: 25, dataTransfer: {}, preventDefault() {},
  });
  assert.equal(classes.has("drag-over-before"), true);
  await score.fire("dragend");
  assert.equal(classes.size, 0);
});

test("小節のコピーを直後に追加し、元の選択と音符の独立性を保つ", async () => {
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
  assert.match(app.document.querySelector("#selection").textContent, /^4小節目・1拍目の16分位置3$/);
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

test("選択中または後の小節をコピーしても選択位置は変わらない", async () => {
  for (const bar of [0, 2]) {
    const app = setup();
    const score = app.document.querySelector("#score");
    const selectedSlot = app.getSlot(0, 4);
    await score.fire("click", { target: { closest: selector => selector === ".slot" ? selectedSlot : null } });
    await score.fire("click", {
      target: { closest: selector => selector === ".measure-copy" ? { dataset: { bar: String(bar) } } : null },
    });
    assert.equal(app.document.querySelector("#selection").textContent, "1小節目・1拍目の16分位置3");
  }
});

test("選択した小節を削除し、削除の確認と残り1小節の制限を守る", async () => {
  const bars = ["kick", "snare", "crash"].map(name => [{ step: 0, duration: 8, instruments: [name] }]);
  let confirmed = false;
  const prompts = [];
  const app = setup({ version: 2, tempo: 100, layout: [], bars }, {
    confirm: text => { prompts.push(text); return confirmed; },
  });
  const score = app.document.querySelector("#score");
  const select = bar => score.fire("click", {
    target: { closest: selector => selector === ".slot" ? app.getSlot(bar, 4) : null },
  });
  const remove = () => app.document.querySelector("#remove-bar").fire("click");
  await select(1);
  await remove();
  assert.match(prompts[0], /2小節目/);
  assert.equal(app.storage.has("drum-score-v1"), true);
  assert.deepEqual(JSON.parse(app.storage.get("drum-score-v1")).bars, bars);
  confirmed = true;
  await remove();
  assert.deepEqual(JSON.parse(app.storage.get("drum-score-v1")).bars, [bars[0], bars[2]]);
  assert.equal(app.document.querySelector("#selection").textContent, "2小節目・1拍目の16分位置1");
  await remove();
  assert.deepEqual(JSON.parse(app.storage.get("drum-score-v1")).bars, [bars[0]]);
  assert.equal(app.document.querySelector("#selection").textContent, "1小節目・1拍目の16分位置1");
  assert.equal(app.document.querySelector("#remove-bar").disabled, true);
  await remove();
  assert.equal(prompts.length, 3);
});

test("空の選択小節は確認なしで削除し、再生中は削除しない", async () => {
  const app = setup(undefined, { confirm: () => { throw new Error("確認は不要"); } });
  const remove = app.document.querySelector("#remove-bar");
  await app.document.querySelector("#play").fire("click");
  await remove.fire("click");
  assert.equal(app.document.querySelector("#bar-count").textContent, "（3小節）");
  await app.document.querySelector("#play").fire("click");
  await remove.fire("click");
  assert.equal(JSON.parse(app.storage.get("drum-score-v1")).bars.length, 2);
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
  await app.document.querySelector("#grid-32").fire("click");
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

test("長い譜面の音は再生位置に近づいてから順次予約される", async () => {
  const app = setup({ version: 2, tempo: 100, layout: [], bars: [
    [{ step: 0, duration: 2, instruments: ["crash"] },
      { step: 8, duration: 2, instruments: ["crash"] }],
    [{ step: 0, duration: 2, instruments: ["crash"] }],
  ] });
  await app.document.querySelector("#play").fire("click");
  assert.equal(app.context.sources.length, 1);

  app.context.currentTime = 0.58;
  app.tick();
  assert.equal(app.context.sources.length, 2);

  app.context.currentTime = 2.37;
  app.tick();
  assert.equal(app.context.sources.length, 3);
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

test("ハイハット、オープンハイハット、ライドの符頭は五線の上端に接する", () => {
  const symbols = [
    ["hihat", /<path d="M43 34l10 10m0-10l-10 10"/],
    ["open-hihat", /<circle cx="48" cy="39" r="5" fill="white"/],
    ["ride", /<path d="M48 34l5 5-5 5-5-5z"/],
  ];
  for (const [instrument, expected] of symbols) {
    const app = setup({ version: 2, tempo: 100, layout: [], bars: [[
      { step: 0, duration: 8, instruments: [instrument] },
    ]] });
    const rendered = app.document.querySelector("#score").innerHTML;
    assert.match(rendered, /<path d="M0 44H/);
    assert.match(rendered, expected);
    if (instrument === "open-hihat") {
      assert.doesNotMatch(rendered, /l10 10m0-10l-10 10/);
    }
  }
});

test("同時に入力したハイハット系の符頭は重ならず同じ高さに表示される", () => {
  const app = setup({ version: 2, tempo: 100, layout: [], bars: [[
    { step: 0, duration: 8, instruments: ["hihat", "open-hihat", "ride"] },
  ]] });
  const rendered = app.document.querySelector("#score").innerHTML;
  assert.match(rendered, /<path d="M31 34l10 10m0-10l-10 10"/);
  assert.match(rendered, /<circle cx="48" cy="39" r="5" fill="white"/);
  assert.match(rendered, /<path d="M60 34l5 5-5 5-5-5z"/);
});

test("V・W・Eでライド、クラッシュ、ゴーストスネアを入力し保存・再読み込みできる", async () => {
  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  assert.match(html, /data-instrument="crash">W: クラッシュシンバル/);
  assert.match(html, /data-instrument="ride">V: ライドシンバル/);
  assert.match(html, /data-instrument="ghost-snare">E: ゴーストスネア/);
  const app = setup();
  const press = key => app.document.fire("keydown", {
    key, target: { closest: () => null }, preventDefault() {},
  });
  await press("w");
  await press("v");
  await press("E");
  await press("q");
  const saved = JSON.parse(app.storage.get("drum-score-v1"));
  assert.deepEqual(saved.bars[0][0].instruments, ["crash", "ride", "ghost-snare", "open-hihat"]);
  assert.equal(scoreHelpers.validateScore(saved), true);

  const reloaded = setup(saved);
  const rendered = reloaded.document.querySelector("#score").innerHTML;
  assert.match(rendered, /<path d="M53 19l-10 5 10 5" fill="none"/);
  assert.match(rendered, /<path d="M54 34l5 5-5 5-5-5z" fill="none"/);
  assert.doesNotMatch(rendered, /l10 10m0-10l-10 10/);
  assert.match(rendered, /<circle cx="42" cy="39" r="5"/);
  assert.doesNotMatch(rendered, /NaN/);
  await press("w");
  assert.deepEqual(JSON.parse(app.storage.get("drum-score-v1")).bars[0][0].instruments,
    ["ride", "ghost-snare", "open-hihat"]);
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

test("ライドシンバルを再生すると余韻のある高音ノイズが生成される", async () => {
  const app = setup({ version: 2, tempo: 100, bars: [[
    { step: 0, duration: 2, instruments: ["ride"] },
  ]], layout: [] });
  await app.document.querySelector("#play").fire("click");
  assert.equal(app.context.sources.length, 1);
  assert.ok(Math.abs(app.context.sources[0].stopped - app.context.sources[0].started - 0.65) < 1e-9);
});
