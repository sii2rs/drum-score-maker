import { STEPS, restsFor, beamGroups, recalculateDurations, validateScore, normalizeLegacyScore } from "./score.js";

const $ = selector => document.querySelector(selector);
const STORAGE_KEY = "drum-score-v1";
const LIBRARY_KEY = "drum-score-library-v1";
const ACTIVE_KEY = "drum-score-active-v1";
const names = {
  hihat: "ハイハット", "open-hihat": "オープンハイハット", crash: "クラッシュシンバル",
  ride: "ライドシンバル",
  snare: "スネア", "ghost-snare": "ゴーストスネア", kick: "バスドラム",
  "high-tom": "ハイタム", "mid-tom": "ロータム", "floor-tom": "フロアタム",
};
const positions = {
  hihat: 39, "open-hihat": 39, crash: 24, ride: 39,
  snare: 59, "ghost-snare": 59,
  "high-tom": 49, "mid-tom": 54, "floor-tom": 69,
  kick: 79,
};
const noteColors = {
  "high-tom": "#c62828",
  "mid-tom": "#21804a",
  "floor-tom": "#2166ac",
};
let score = { tempo: 100, bars: [[]], version: 2, layout: [] };
let selected = { bar: 0, step: 0 };
let stepSize = 2;
let libraryEntries = [];
let activeLibraryId = null;
let playing = false;
let looping = false;
let pausedStep = null;
let playToken = 0;
let audio;
let master;
let timer;
let playbackStart;
let playbackStartStep;
let playbackStepSeconds;

function canonicalInstrument(name) {
  if (name === "open_hihat") return "open-hihat";
  if (name === "ghost_snare") return "ghost-snare";
  return name;
}

function message(text) {
  $("#status").textContent = text;
}

function prepareScore(value) {
  const normalized = normalizeLegacyScore(value);
  if (!validateScore(normalized)) return null;
  return { ...normalized, bars: normalized.bars.map(recalculateDurations) };
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...score, version: 2 }));
    if (activeLibraryId) {
      const entry = libraryEntries.find(item => item.id === activeLibraryId);
      if (entry) {
        entry.score = { ...score, version: 2 };
        entry.updatedAt = Date.now();
        localStorage.setItem(LIBRARY_KEY, JSON.stringify(libraryEntries));
        localStorage.setItem(ACTIVE_KEY, activeLibraryId);
      }
    }
  } catch {
    message("ブラウザに保存できませんでした。この画面を閉じると編集内容が失われます。");
  }
}

try {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved !== null) {
    const parsed = JSON.parse(saved);
    const normalized = prepareScore(parsed);
    if (normalized) score = normalized;
    else message("保存された楽譜を読み込めませんでした。新しい楽譜を表示します。");
  }
} catch {
  message("保存された楽譜を読み込めませんでした。ブラウザの保存設定を確認してください。");
}

try {
  const storedLibrary = JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]");
  if (Array.isArray(storedLibrary)) {
    libraryEntries = storedLibrary.filter(entry =>
      entry && typeof entry.id === "string" && typeof entry.name === "string" &&
      validateScore(normalizeLegacyScore(entry.score)));
  }
  activeLibraryId = localStorage.getItem(ACTIVE_KEY);
  const active = libraryEntries.find(entry => entry.id === activeLibraryId);
  if (active) {
    score = prepareScore(active.score);
    $("#library-name").value = active.name;
  } else {
    activeLibraryId = null;
  }
} catch {
  libraryEntries = [];
  activeLibraryId = null;
}

function renderLibrary() {
  const list = $("#library-list");
  list.replaceChildren();
  for (const entry of libraryEntries) {
    const option = document.createElement("option");
    option.value = entry.id;
    option.textContent = entry.name;
    if (entry.id === activeLibraryId) option.selected = true;
    list.append(option);
  }
  $("#delete-library").disabled = !activeLibraryId;
  $("#open-library").disabled = libraryEntries.length === 0;
}

function noteAtSelection() {
  return score.bars[selected.bar].find(note => note.step === selected.step);
}

function updateProgress(step) {
  const progress = $("#playback-progress");
  progress.value = Math.max(0, Math.min(100, step / (score.bars.length * STEPS) * 100));
}

function render(preservePause = false) {
  if (!playing && !preservePause) pausedStep = null;
  $("#tempo").value = score.tempo;
  $("#bar-count").textContent = `（${score.bars.length}小節）`;
  const beat = Math.floor(selected.step / 8) + 1;
  const slotInBeat = Math.floor((selected.step % 8) / stepSize) + 1;
  $("#selection").textContent = `${selected.bar + 1}小節目・${beat}拍目の${32 / stepSize}分位置${slotInBeat}`;
  $("#grid-32").setAttribute("aria-pressed", String(stepSize === 1));
  $("#grid-32").disabled = playing;
  $("#add-bar").disabled = playing;
  $("#remove-bar").disabled = playing || score.bars.length <= 1;
  $("#tempo").disabled = playing;
  $("#play").textContent = playing ? "Ⅱ 一時停止" : "▶ 再生";
  $("#loop").setAttribute("aria-pressed", String(looping));
  if (!playing) updateProgress(pausedStep ?? selected.bar * STEPS + selected.step);
  const note = noteAtSelection();
  for (const button of $("#instruments").children) {
    const pressed = button.dataset.rest ? Boolean(note?.rest) : (note?.instruments.includes(button.dataset.instrument) ?? false);
    button.setAttribute("aria-pressed", String(pressed));
    button.disabled = playing;
  }
  const restorePlayFocus = document.activeElement?.classList.contains("measure-play");
  $("#score").innerHTML = renderScoreRows();
  if (restorePlayFocus) $(".measure-play")?.focus({ preventScroll: true });
}

function renderScoreRows() {
  let start = 0;
  let row = 0;
  let html = "";
  while (start < score.bars.length) {
    const size = score.layout?.[row] === 1 ? 1 : 2;
    const count = Math.min(size, score.bars.length - start);
    const measures = score.bars
      .slice(start, start + count)
      .map((bar, offset) => drawBar(bar, start + offset, count === 1, offset === count - 1))
      .join("");
    html += `<div class="score-row" data-row="${row}">
      <button type="button" class="row-layout" data-row="${row}" aria-label="${row + 1}行目の表示を切り替え">
        ${count === 1 ? "1小節表示" : (score.layout?.[row] === 1 ? "1小節表示" : "2小節表示")}
      </button>
      <div class="row-measures ${count === 1 ? "one-column" : "two-columns"}">${measures}</div>
    </div>`;
    start += count;
    row++;
  }
  return html;
}

function drawBar(bar, barIndex, singleColumn = false, lastInRow = true) {
  const viewWidth = singleColumn ? 1000 : 685;
  const staffEnd = viewWidth;
  const firstNote = barIndex === 0 ? 48 : 24;
  const spacing = (staffEnd - firstNote - 20) / (STEPS - 1);
  const x = step => firstNote + step * spacing;
  const noteX = step => x(step) + (step > 0 && step % 8 === 0 ? 4 : 0);
  const beatBoundary = beat => (noteX(beat * 8 - 1) + noteX(beat * 8)) / 2;
  const playLabel = playing ? "再生を停止" : `${barIndex + 1}小節目の選択位置から再生`;
  const playButton = selected.bar === barIndex
    ? `<button type="button" class="measure-play" aria-label="${playLabel}" title="${playLabel}">${playing ? "■" : "▶"}</button>`
    : "";
  let svg = `<div class="measure" data-bar="${barIndex}"><div class="measure-controls"><span class="measure-number">${barIndex + 1}</span><button type="button" class="drag-handle" data-bar="${barIndex}" draggable="${!playing}" aria-label="${barIndex + 1}小節目を移動" title="ドラッグして小節を移動" ${playing ? "disabled" : ""}>⋮⋮</button>${playButton}<button type="button" class="measure-copy" data-bar="${barIndex}" aria-label="${barIndex + 1}小節目を直後にコピー" title="小節を直後にコピー" ${playing ? "disabled" : ""}>コピー</button></div><svg viewBox="0 0 ${viewWidth} 110" preserveAspectRatio="xMinYMin meet" role="group" aria-label="${barIndex + 1}小節目">`;
  for (let beat = 0; beat < 4; beat++) {
    if (beat % 2 === 1) {
      const start = beatBoundary(beat);
      const end = beat === 3 ? staffEnd : beatBoundary(beat + 1);
      svg += `<rect x="${start}" y="44" width="${end - start}" height="40" fill="#f7f8fc" pointer-events="none"/>`;
    }
  }
  for (let step = 0; step < STEPS; step++) {
    const active = selected.bar === barIndex && selected.step === step ? " selected" : "";
    const hidden = step % stepSize !== 0;
    svg += `<g class="slot${active}" data-bar="${barIndex}" data-step="${step}" role="button" tabindex="${playing || hidden ? -1 : 0}" aria-hidden="${hidden}" aria-label="${barIndex + 1}小節目、${Math.floor(step / 8) + 1}拍目の${32 / stepSize}分位置${Math.floor((step % 8) / stepSize) + 1}"><rect x="${x(step) - spacing / 2}" y="0" width="${spacing}" height="110" rx="3" fill="transparent"/></g>`;
  }
  svg += `<g pointer-events="none" fill="none" stroke="#718097" stroke-width="1">`;
  for (let y = 44; y <= 84; y += 10) svg += `<path d="M0 ${y}H${staffEnd}"/>`;
  for (let beat = 1; beat < 4; beat++) {
    const boundary = beatBoundary(beat);
    svg += `<path d="M${boundary} 44V84" stroke="#aeb6c5" stroke-width="1.5"/>`;
  }
  svg += `<path d="M0 44V84${lastInRow ? ` M${staffEnd - 1} 44V84` : ""}" stroke-width="2"/></g>`;
  svg += `<g pointer-events="none" fill="#34425c" font-family="sans-serif">`;
  if (barIndex === 0) svg += `<text x="12" y="61" font-size="14" font-weight="bold">4</text><text x="12" y="78" font-size="14" font-weight="bold">4</text>`;
  for (const rest of restsFor(bar)) {
    const px = x(rest.step);
    if (rest.duration === 8) {
      svg += `<path d="M${px + 1} 52l-5 8 6 6-5 8 5 5-2 5 5-7-5-5 5-7-6-6z"/>`;
    } else {
      svg += `<path d="M${px + 4} 57l-7 23h2l7-23z"/><circle cx="${px - 1}" cy="60" r="3"/>`;
      if (rest.duration <= 2) svg += `<circle cx="${px - 3}" cy="68" r="3"/>`;
      if (rest.duration === 1) svg += `<circle cx="${px - 5}" cy="76" r="3"/>`;
    }
  }
  const noteBeamInfo = new Map();
  const beamGroupsForBar = beamGroups(bar);
  for (const group of beamGroupsForBar) {
    const beamY = Math.max(8, Math.min(...group.map(note =>
      Math.min(...note.instruments.map(name => positions[canonicalInstrument(name)])) - 28)));
    for (const [index, note] of group.entries()) {
      noteBeamInfo.set(note, { beamY, group, index });
    }
  }
  for (const note of bar) {
    if (note.rest) continue;
    const px = noteX(note.step);
    const ys = note.instruments.map(name => positions[canonicalInstrument(name)]);
    const cymbals = ["hihat", "open-hihat", "ride"].filter(instrument =>
      note.instruments.some(name => canonicalInstrument(name) === instrument));
    for (const name of note.instruments) {
      const instrument = canonicalInstrument(name);
      const y = positions[instrument];
      const cymbalX = px + (cymbals.indexOf(instrument) - (cymbals.length - 1) / 2) * 12;
      if (instrument === "crash") {
        svg += `<path d="M${px + 5} ${y - 5}l-10 5 10 5" fill="none" stroke="#34425c" stroke-width="2"/>`;
      } else if (instrument === "ride") {
        svg += `<path d="M${cymbalX} ${y - 5}l5 5-5 5-5-5z" fill="none" stroke="#34425c" stroke-width="2"/>`;
      } else if (instrument === "hihat") {
        svg += `<path d="M${cymbalX - 5} ${y - 5}l10 10m0-10l-10 10" stroke="#34425c" stroke-width="2"/>`;
      } else if (instrument === "open-hihat") {
        svg += `<circle cx="${cymbalX}" cy="${y}" r="5" fill="white" stroke="#34425c" stroke-width="1.5"/>`;
      } else if (instrument === "ghost-snare") {
        svg += `<ellipse cx="${px}" cy="${y}" rx="5" ry="3" fill="#718097" transform="rotate(-18 ${px} ${y})"/>`;
      } else if (instrument === "high-tom" || instrument === "mid-tom" || instrument === "floor-tom") {
        svg += `<ellipse cx="${px}" cy="${y}" rx="7" ry="4" fill="${noteColors[instrument]}" transform="rotate(-18 ${px} ${y})"/>`;
      } else {
        svg += `<ellipse cx="${px}" cy="${y}" rx="6" ry="4" transform="rotate(-18 ${px} ${y})"/>`;
      }
    }
    let top = Math.min(...ys) - 28;
    if (note.instruments.includes("crash") || note.instruments.includes("ride")) top = Math.max(8, top);
    const beamInfo = noteBeamInfo.get(note);
    const stemTop = beamInfo?.beamY ?? top;
    svg += `<path d="M${px + 6} ${Math.max(...ys)}V${stemTop}" stroke="#34425c" stroke-width="1.5"/>`;
    if (!beamInfo) {
      if (note.duration <= 4) svg += `<path d="M${px + 6} ${top}q13 6 8 17q1-8-8-9z"/>`;
      if (note.duration <= 2) svg += `<path d="M${px + 6} ${top + 7}q13 6 8 17q1-8-8-9z"/>`;
      if (note.duration === 1) svg += `<path d="M${px + 6} ${top + 14}q13 6 8 17q1-8-8-9z"/>`;
    }
  }
  for (const group of beamGroupsForBar) {
    const xs = group.map(note => noteX(note.step) + 6);
    const beamY = noteBeamInfo.get(group[0]).beamY;
    const drawBeam = (from, to, y) => {
      svg += `<path d="M${from} ${y}H${to}v4H${from}z" fill="#34425c"/>`;
    };
    drawBeam(xs[0], xs.at(-1), beamY);
    for (const [level, threshold] of [[2, 2], [3, 1]]) {
      const eligible = group.map(note => note.duration <= threshold);
      for (let index = 0; index < group.length;) {
        if (!eligible[index]) {
          index++;
          continue;
        }
        let end = index;
        while (end + 1 < group.length && eligible[end + 1]) end++;
        const y = beamY + (level - 1) * 6;
        if (end > index) {
          drawBeam(xs[index], xs[end], y);
        } else {
          let direction;
          if (index === 0) direction = 1;
          else if (index === group.length - 1) direction = -1;
          else direction = Math.abs(xs[index] - xs[0]) <= Math.abs(xs.at(-1) - xs[index]) ? -1 : 1;
          const stubLength = Math.min(8, Math.abs(xs[Math.max(0, index + direction)] - xs[index]) / 2);
          drawBeam(xs[index] + (direction < 0 ? -stubLength : 0),
            xs[index] + (direction > 0 ? stubLength : 0), y);
        }
        index = end + 1;
      }
    }
  }
  return svg + `</g></svg></div>`;
}

function selectSlot(target) {
  if (playing) return;
  const bar = Number(target.dataset.bar);
  const step = Math.floor(Number(target.dataset.step) / stepSize) * stepSize;
  selected = { bar, step };
  message("");
  render();
  $(`.slot[data-bar="${bar}"][data-step="${step}"]`)?.focus();
}

function toggleSelectedInstrument(name) {
  if (playing) return;
  const bar = score.bars[selected.bar];
  let note = noteAtSelection();
  if (note?.rest) {
    bar.splice(bar.indexOf(note), 1);
    note = undefined;
  }
  if (!note) {
    note = { step: selected.step, duration: 1, instruments: [] };
    bar.push(note);
  }
  const index = note.instruments.indexOf(name);
  if (index === -1) note.instruments.push(name);
  else note.instruments.splice(index, 1);
  if (!note.instruments.length) bar.splice(bar.indexOf(note), 1);
  score.bars[selected.bar] = recalculateDurations(bar);
  message("");
  save();
  render();
}

function toggleRest() {
  if (playing) return;
  const bar = score.bars[selected.bar];
  const note = noteAtSelection();
  if (note) bar.splice(bar.indexOf(note), 1);
  if (!note?.rest) bar.push({ step: selected.step, duration: 1, instruments: [], rest: true });
  score.bars[selected.bar] = recalculateDurations(bar);
  message("");
  save();
  render();
}

$("#score").addEventListener("click", event => {
  const copyButton = event.target.closest(".measure-copy");
  if (copyButton) {
    if (playing) return;
    const barIndex = Number(copyButton.dataset.bar);
    const wasFocused = document.activeElement === copyButton;
    const copy = score.bars[barIndex].map(note => ({ ...note, instruments: [...note.instruments] }));
    score.bars.splice(barIndex + 1, 0, copy);
    if (selected.bar > barIndex) selected = { ...selected, bar: selected.bar + 1 };
    message("");
    save();
    render();
    if (wasFocused) {
      $(`.measure-copy[data-bar="${barIndex}"]`)?.focus({ preventScroll: true });
    }
    return;
  }
  const playButton = event.target.closest(".measure-play");
  if (playButton) {
    return playing ? stopPlayback() : togglePlayback();
  }
  const slot = event.target.closest(".slot");
  if (slot) selectSlot(slot);
});
$("#score").addEventListener("keydown", event => {
  const slot = event.target.closest(".slot");
  if (slot && event.key === "Enter") {
    event.preventDefault();
    selectSlot(slot);
  }
});

let draggedBar = -1;
let dropMeasure = null;

function clearDropIndicator() {
  dropMeasure?.classList.remove("drag-over-before", "drag-over-after");
  dropMeasure = null;
}

function dropAfter(event, measure) {
  const bounds = measure.getBoundingClientRect();
  return event.clientX >= bounds.left + bounds.width / 2;
}

$("#score").addEventListener("dragstart", event => {
  const handle = event.target.closest(".drag-handle");
  if (!handle || playing) {
    event.preventDefault();
    return;
  }
  draggedBar = Number(handle.dataset.bar);
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", String(draggedBar));
});

$("#score").addEventListener("dragover", event => {
  const measure = event.target.closest(".measure");
  if (!measure || draggedBar === -1) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  clearDropIndicator();
  dropMeasure = measure;
  measure.classList.add(dropAfter(event, measure) ? "drag-over-after" : "drag-over-before");
});

$("#score").addEventListener("dragleave", event => {
  const measure = event.target.closest(".measure");
  if (measure && measure === dropMeasure && !measure.contains(event.relatedTarget)) clearDropIndicator();
});

$("#score").addEventListener("drop", event => {
  const measure = event.target.closest(".measure");
  if (!measure || draggedBar === -1) return;
  event.preventDefault();
  const targetBar = Number(measure.dataset.bar);
  let insertionIndex = targetBar + (dropAfter(event, measure) ? 1 : 0);
  if (draggedBar < insertionIndex) insertionIndex--;
  if (insertionIndex !== draggedBar) {
    const selectedBar = score.bars[selected.bar];
    const [moved] = score.bars.splice(draggedBar, 1);
    score.bars.splice(insertionIndex, 0, moved);
    selected = { ...selected, bar: score.bars.indexOf(selectedBar) };
    message("");
    save();
  }
  clearDropIndicator();
  draggedBar = -1;
  render();
});

$("#score").addEventListener("dragend", () => {
  clearDropIndicator();
  draggedBar = -1;
});

$("#score").addEventListener("click", event => {
  const button = event.target.closest(".row-layout");
  if (!button || playing) return;
  const row = Number(button.dataset.row);
  if (!Array.isArray(score.layout)) score.layout = [];
  score.layout[row] = score.layout[row] === 1 ? 2 : 1;
  save();
  message("");
  render();
});

$("#instruments").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.rest) toggleRest();
  else toggleSelectedInstrument(button.dataset.instrument);
});

$("#grid-32").addEventListener("click", () => {
  if (playing) return;
  stepSize = stepSize === 2 ? 1 : 2;
  selected = { ...selected, step: Math.floor(selected.step / stepSize) * stepSize };
  message("");
  render();
});

function addBar() {
  if (playing) return;
  score.bars.push([]);
  selected = { bar: score.bars.length - 1, step: 0 };
  message("");
  save();
  render();
}
$("#add-bar").addEventListener("click", addBar);
$("#remove-bar").addEventListener("click", () => {
  if (playing || score.bars.length <= 1) return;
  if (score.bars[selected.bar].length && !confirm(`${selected.bar + 1}小節目の音符や休符も削除しますか？`)) return;
  score.bars.splice(selected.bar, 1);
  selected = { bar: Math.min(selected.bar, score.bars.length - 1), step: 0 };
  message("");
  save();
  render();
});
$("#tempo").addEventListener("change", event => {
  const input = event.target;
  const value = Number(input.value);
  if (!input.value || !Number.isInteger(value) || value < 40 || value > 240) {
    message("テンポは40〜240の整数で入力してください。");
    input.value = score.tempo;
    return;
  }
  score.tempo = value;
  message("");
  save();
});

function downloadScore() {
  save();
  const blob = new Blob([JSON.stringify({ ...score, version: 2 }, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  const date = new Date().toISOString().slice(0, 10);
  anchor.href = url;
  anchor.download = `drum-score-${date}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  message("楽譜をJSONファイルとして保存しました。");
}

$("#save-score").addEventListener("click", downloadScore);
$("#load-score").addEventListener("click", () => {
  if (!playing) $("#score-file").click();
});
$("#score-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const normalized = prepareScore(parsed);
    if (!normalized) throw new Error("Invalid score");
    score = normalized;
    selected = { bar: 0, step: 0 };
    save();
    message(`「${file.name}」を読み込みました。`);
    render();
  } catch {
    message("楽譜ファイルを読み込めませんでした。保存したJSONファイルを選択してください。");
  } finally {
    event.target.value = "";
  }
});

function persistLibrary() {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(libraryEntries));
  if (activeLibraryId) localStorage.setItem(ACTIVE_KEY, activeLibraryId);
  else localStorage.removeItem(ACTIVE_KEY);
}

$("#save-library").addEventListener("click", () => {
  const name = $("#library-name").value.trim();
  if (!name) {
    message("楽譜の名前を入力してください。");
    $("#library-name").focus();
    return;
  }
  let entry = activeLibraryId
    ? libraryEntries.find(item => item.id === activeLibraryId)
    : null;
  if (!entry) {
    const id = globalThis.crypto?.randomUUID?.() ||
      `score-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    entry = { id, name, score: { ...score, version: 2 }, updatedAt: Date.now() };
    libraryEntries.push(entry);
    activeLibraryId = id;
  } else {
    entry.name = name;
    entry.score = { ...score, version: 2 };
    entry.updatedAt = Date.now();
  }
  persistLibrary();
  renderLibrary();
  message(`「${name}」をアプリ内に保存しました。`);
});

$("#open-library").addEventListener("click", () => {
  if (playing) return;
  const id = $("#library-list").value;
  const entry = libraryEntries.find(item => item.id === id);
  if (!entry) return;
  activeLibraryId = id;
  score = prepareScore(entry.score);
  selected = { bar: 0, step: 0 };
  $("#library-name").value = entry.name;
  persistLibrary();
  save();
  message(`「${entry.name}」を表示しました。`);
  render();
});

$("#new-library").addEventListener("click", () => {
  if (playing) return;
  activeLibraryId = null;
  score = { tempo: 100, bars: [[]], version: 2, layout: [] };
  selected = { bar: 0, step: 0 };
  $("#library-name").value = "";
  persistLibrary();
  save();
  renderLibrary();
  message("新しい楽譜を表示しています。");
  render();
});

$("#delete-library").addEventListener("click", () => {
  if (playing) return;
  const id = $("#library-list").value;
  const entry = libraryEntries.find(item => item.id === id);
  if (!entry) return;
  if (!confirm(`「${entry.name}」をアプリ内から削除しますか？`)) return;
  libraryEntries = libraryEntries.filter(item => item.id !== id);
  if (activeLibraryId === id) {
    activeLibraryId = null;
    score = { tempo: 100, bars: [[]], version: 2, layout: [] };
    selected = { bar: 0, step: 0 };
    $("#library-name").value = "";
  }
  persistLibrary();
  save();
  renderLibrary();
  message(`「${entry.name}」を削除しました。`);
  render();
});

document.addEventListener("keydown", event => {
  if (playing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest("input, textarea, select")) return;

  if (event.key === " ") {
    if (event.target.closest('button, [contenteditable="true"]')) return;
    event.preventDefault();
    if (!event.repeat) addBar();
    return;
  }

  if (event.key.toLowerCase() === "c") {
    event.preventDefault();
    toggleRest();
    return;
  }

  const instrumentKeys = {
    a: "hihat",
    q: "open-hihat",
    d: "snare",
    w: "crash",
    v: "ride",
    e: "ghost-snare",
    z: "kick",
    r: "high-tom",
    t: "mid-tom",
    f: "floor-tom",
  };
  const instrument = instrumentKeys[event.key.toLowerCase()];
  if (instrument) {
    event.preventDefault();
    toggleSelectedInstrument(instrument);
    return;
  }

  let bar = selected.bar;
  let step = selected.step;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    if (step > 0) step -= stepSize;
    else if (bar > 0) { bar--; step = STEPS - stepSize; }
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    if (step < STEPS - stepSize) step += stepSize;
    else if (bar < score.bars.length - 1) { bar++; step = 0; }
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    if (bar > 0) bar--;
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    if (bar < score.bars.length - 1) bar++;
  } else {
    return;
  }

  selected = { bar, step };
  message("");
  render();
  $(`.slot[data-bar="${bar}"][data-step="${step}"]`)?.focus();
});

function makeNoise(context) {
  const buffer = context.createBuffer(1, context.sampleRate * 1.2, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  return buffer;
}

function playSound(name, time, noise) {
  const gain = audio.createGain();
  gain.connect(master);
  const instrument = canonicalInstrument(name);
  if (instrument === "kick") {
    const oscillator = audio.createOscillator();
    oscillator.frequency.setValueAtTime(150, time);
    oscillator.frequency.exponentialRampToValueAtTime(45, time + 0.14);
    gain.gain.setValueAtTime(0.7, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
    oscillator.connect(gain);
    oscillator.start(time);
    oscillator.stop(time + 0.21);
  } else if (instrument === "high-tom" || instrument === "mid-tom" || instrument === "floor-tom") {
    const oscillator = audio.createOscillator();
    const filter = audio.createBiquadFilter();
    const tom = {
      "high-tom": { start: 230, end: 155, length: 0.32, volume: 0.48 },
      "mid-tom": { start: 170, end: 105, length: 0.38, volume: 0.52 },
      "floor-tom": { start: 120, end: 70, length: 0.46, volume: 0.58 },
    }[instrument];
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(tom.start, time);
    oscillator.frequency.exponentialRampToValueAtTime(tom.end, time + tom.length);
    filter.type = "lowpass";
    filter.frequency.value = instrument === "high-tom" ? 1800 : instrument === "mid-tom" ? 1300 : 900;
    gain.gain.setValueAtTime(tom.volume, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + tom.length);
    oscillator.connect(filter).connect(gain);
    oscillator.start(time);
    oscillator.stop(time + tom.length + 0.02);
  } else {
    const source = audio.createBufferSource();
    source.buffer = noise;
    const instrument = canonicalInstrument(name);
    let length;
    let volume;
    if (instrument === "hihat") {
      const filter = audio.createBiquadFilter();
      filter.type = "highpass";
      filter.frequency.value = 7000;
      length = 0.045;
      volume = 0.22;
      source.connect(filter).connect(gain);
    } else if (instrument === "open-hihat") {
      const highpass = audio.createBiquadFilter();
      const lowpass = audio.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 4500;
      lowpass.type = "lowpass";
      lowpass.frequency.value = 14000;
      length = 0.38;
      volume = 0.32;
      source.connect(highpass).connect(lowpass).connect(gain);
    } else if (instrument === "crash") {
      const highpass = audio.createBiquadFilter();
      const lowpass = audio.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 3500;
      lowpass.type = "lowpass";
      lowpass.frequency.value = 12000;
      length = 1.2;
      volume = 0.35;
      source.connect(highpass).connect(lowpass).connect(gain);
    } else if (instrument === "ride") {
      const highpass = audio.createBiquadFilter();
      const lowpass = audio.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 4200;
      lowpass.type = "lowpass";
      lowpass.frequency.value = 15000;
      length = 0.65;
      volume = 0.28;
      source.connect(highpass).connect(lowpass).connect(gain);
    } else if (instrument === "ghost-snare") {
      const highpass = audio.createBiquadFilter();
      const bandpass = audio.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 2600;
      bandpass.type = "bandpass";
      bandpass.frequency.value = 5200;
      bandpass.Q.value = 1.2;
      length = 0.055;
      volume = 0.055;
      source.connect(highpass).connect(bandpass).connect(gain);
    } else {
      const lowpass = audio.createBiquadFilter();
      const bandpass = audio.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = 3000;
      bandpass.type = "bandpass";
      bandpass.frequency.value = 1400;
      bandpass.Q.value = 0.8;
      length = 0.17;
      volume = 0.42;
      source.connect(lowpass).connect(bandpass).connect(gain);

      const tone = audio.createOscillator();
      tone.type = "triangle";
      tone.frequency.setValueAtTime(180, time);
      tone.frequency.exponentialRampToValueAtTime(120, time + 0.08);
      const toneGain = audio.createGain();
      toneGain.gain.setValueAtTime(0.16, time);
      toneGain.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
      tone.connect(toneGain).connect(master);
      tone.start(time);
      tone.stop(time + 0.1);
    }
    gain.gain.setValueAtTime(volume, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + length);
    source.start(time);
    source.stop(time + length);
  }
}

function currentPlaybackStep() {
  if (playbackStart === undefined) return playbackStartStep;
  const elapsed = Math.max(0, (audio.currentTime - playbackStart) / playbackStepSeconds);
  const total = score.bars.length * STEPS;
  const step = playbackStartStep + elapsed;
  return looping && step >= total ? step % total : Math.min(step, total);
}

function stopPlayback({ pause = false, rewind = false, completed = false } = {}) {
  if (pause && playing) pausedStep = currentPlaybackStep();
  else pausedStep = null;
  playToken++;
  clearInterval(timer);
  if (master) {
    master.gain.cancelScheduledValues(audio.currentTime);
    master.gain.setValueAtTime(0, audio.currentTime);
    master.disconnect();
    master = null;
  }
  playing = false;
  playbackStart = undefined;
  document.querySelector(".slot.playing")?.classList.remove("playing");
  if (rewind) selected = { bar: 0, step: 0 };
  render(pause);
  if (completed) updateProgress(score.bars.length * STEPS);
}

async function togglePlayback() {
  if (playing) {
    stopPlayback({ pause: true });
    return;
  }
  const tempoInput = $("#tempo");
  if (!tempoInput.value || !Number.isInteger(Number(tempoInput.value)) ||
      Number(tempoInput.value) < 40 || Number(tempoInput.value) > 240) {
    message("テンポは40〜240の整数で入力してください。");
    tempoInput.focus();
    return;
  }
  $("#tempo").dispatchEvent(new Event("change"));
  const token = ++playToken;
  playbackStartStep = pausedStep ?? selected.bar * STEPS + selected.step;
  pausedStep = null;
  playbackStart = undefined;
  playing = true;
  render();
  try {
    audio ??= new AudioContext();
    await audio.resume();
    if (token !== playToken) return;
    if (audio.state !== "running") throw new Error("AudioContext did not start");
    master = audio.createGain();
    master.gain.value = 0.8;
    master.connect(audio.destination);
    const noise = makeNoise(audio);
    const stepSeconds = playbackStepSeconds = 60 / score.tempo / 8;
    const start = playbackStart = audio.currentTime + 0.08;
    const startStep = playbackStartStep;
    const totalSteps = score.bars.length * STEPS;
    const noteEvents = score.bars.flatMap((bar, barIndex) =>
      bar.map(note => ({ step: barIndex * STEPS + note.step, note }))
    ).sort((a, b) => a.step - b.step);
    let nextEvent = noteEvents.findIndex(event => event.step >= startStep);
    if (nextEvent === -1) nextEvent = noteEvents.length;
    let cycleOffset = 0;
    const scheduleAhead = () => {
      const horizon = audio.currentTime + 0.12;
      while (noteEvents.length) {
        if (nextEvent >= noteEvents.length) {
          if (!looping) break;
          cycleOffset += totalSteps;
          nextEvent = 0;
        }
        const { step, note } = noteEvents[nextEvent];
        const time = start + (cycleOffset + step - startStep) * stepSeconds;
        if (time > horizon) break;
        for (const name of note.instruments) playSound(name, time, noise);
        nextEvent++;
      }
    };
    scheduleAhead();
    timer = setInterval(() => {
      scheduleAhead();
      const elapsedStep = Math.floor((audio.currentTime - start) / stepSeconds);
      if (elapsedStep < 0) return;
      const position = startStep + (audio.currentTime - start) / stepSeconds;
      if (!looping && position >= totalSteps) {
        stopPlayback({ completed: true });
        return;
      }
      const step = Math.floor(looping ? position % totalSteps : position);
      updateProgress(looping ? position % totalSteps : position);
      document.querySelector(".slot.playing")?.classList.remove("playing");
      const slot = $(`.slot[data-bar="${Math.floor(step / STEPS)}"][data-step="${step % STEPS}"]`);
      if (slot) {
        slot.classList.add("playing");
        const measure = slot.closest(".measure");
        const rect = measure.getBoundingClientRect();
        const playbackBar = document.querySelector(".playback-bar");
        const viewportBottom = window.innerHeight - (playbackBar?.getBoundingClientRect().height ?? 0);
        const target = rect.height > viewportBottom || rect.width > window.innerWidth ? slot : measure;
        const bounds = target.getBoundingClientRect();
        if (bounds.top < 0 || bounds.bottom > viewportBottom ||
            bounds.left < 0 || bounds.right > window.innerWidth) {
          target.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
          const afterScroll = target.getBoundingClientRect();
          const obscured = afterScroll.bottom - viewportBottom;
          const distance = Math.min(obscured, Math.max(0, afterScroll.top));
          if (distance > 0) window.scrollBy({ top: distance, behavior: "instant" });
        }
        const nextRow = measure.closest(".score-row").nextElementSibling;
        if (nextRow) {
          const overflow = nextRow.getBoundingClientRect().bottom - viewportBottom;
          const available = target.getBoundingClientRect().top;
          const distance = Math.min(overflow, available);
          if (distance > 0) window.scrollBy({ top: distance, behavior: "instant" });
        }
      }
    }, 30);
    message("");
  } catch (error) {
    if (token !== playToken) return;
    console.error("再生エラー:", error);
    stopPlayback();
    message("音声を再生できませんでした。ブラウザの音声設定を確認してください。");
  }
}
$("#play").addEventListener("click", togglePlayback);
$("#stop").addEventListener("click", () => stopPlayback({ rewind: true }));
$("#loop").addEventListener("click", () => {
  const wasPlaying = playing;
  if (wasPlaying) stopPlayback({ pause: true });
  looping = !looping;
  $("#loop").setAttribute("aria-pressed", String(looping));
  if (wasPlaying) return togglePlayback();
});

renderLibrary();
render();
