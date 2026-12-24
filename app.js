import { STEPS, ownerAt, canFit, restsFor, validateScore } from "./score.js";

const $ = selector => document.querySelector(selector);
const STORAGE_KEY = "drum-score-v1";
const names = { hihat: "ハイハット", snare: "スネア", kick: "バスドラム" };
const positions = { hihat: 34, snare: 64, kick: 84 };
let score = { tempo: 100, bars: [[]] };
let selected = { bar: 0, step: 0 };
let duration = 1;
let playing = false;
let playToken = 0;
let audio;
let master;
let timer;

function message(text) {
  $("#status").textContent = text;
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(score));
  } catch {
    message("ブラウザに保存できませんでした。この画面を閉じると編集内容が失われます。");
  }
}

try {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved !== null) {
    const parsed = JSON.parse(saved);
    if (validateScore(parsed)) score = parsed;
    else message("保存された楽譜を読み込めませんでした。新しい楽譜を表示します。");
  }
} catch {
  message("保存された楽譜を読み込めませんでした。ブラウザの保存設定を確認してください。");
}

function noteAtSelection() {
  return score.bars[selected.bar].find(note => note.step === selected.step);
}

function render() {
  $("#tempo").value = score.tempo;
  $("#bar-count").textContent = `（${score.bars.length}小節）`;
  $("#selection").textContent = `${selected.bar + 1}小節目・${Math.floor(selected.step / 4) + 1}拍目の${selected.step % 4 + 1}番目`;
  $("#add-bar").disabled = playing || score.bars.length >= 8;
  $("#remove-bar").disabled = playing || score.bars.length <= 1;
  $("#tempo").disabled = playing;
  $("#play").disabled = playing;
  $("#stop").disabled = !playing;
  const note = noteAtSelection();
  for (const button of $("#durations").children) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.duration) === (note?.duration ?? duration)));
    button.disabled = playing;
  }
  for (const button of $("#instruments").children) {
    button.setAttribute("aria-pressed", String(note?.instruments.includes(button.dataset.instrument) ?? false));
    button.disabled = playing;
  }
  $("#score").innerHTML = score.bars.map((bar, barIndex) => drawBar(bar, barIndex)).join("");
}

function drawBar(bar, barIndex) {
  const x = step => 105 + step * 36;
  let svg = `<div class="measure"><svg viewBox="0 0 720 130" role="group" aria-label="${barIndex + 1}小節目">`;
  for (let step = 0; step < STEPS; step++) {
    const active = selected.bar === barIndex && selected.step === step ? " selected" : "";
    svg += `<g class="slot${active}" data-bar="${barIndex}" data-step="${step}" role="button" tabindex="${playing ? -1 : 0}" aria-label="${barIndex + 1}小節目、${Math.floor(step / 4) + 1}拍目、${step % 4 + 1}番目"><rect x="${x(step) - 17}" y="10" width="34" height="100" rx="4" fill="transparent"/></g>`;
  }
  svg += `<g pointer-events="none" fill="none" stroke="#718097" stroke-width="1">`;
  for (let y = 44; y <= 84; y += 10) svg += `<path d="M75 ${y}H685"/>`;
  svg += `<path d="M75 44V84 M685 44V84" stroke-width="2"/></g>`;
  svg += `<g pointer-events="none" fill="#34425c" font-family="sans-serif"><text x="12" y="18" font-size="11">${barIndex + 1}</text><text x="37" y="72" font-size="28" font-weight="bold">Ⅱ</text><text x="58" y="61" font-size="14" font-weight="bold">4</text><text x="58" y="78" font-size="14" font-weight="bold">4</text>`;
  for (const rest of restsFor(bar)) {
    const px = x(rest.step);
    if (rest.duration === 4) {
      svg += `<path d="M${px + 1} 52l-5 8 6 6-5 8 5 5-2 5 5-7-5-5 5-7-6-6z"/>`;
    } else {
      svg += `<path d="M${px + 4} 57l-7 23h2l7-23z"/><circle cx="${px - 1}" cy="60" r="3"/>`;
      if (rest.duration === 1) svg += `<circle cx="${px - 3}" cy="68" r="3"/>`;
    }
  }
  for (const note of bar) {
    const px = x(note.step);
    const ys = note.instruments.map(name => positions[name]);
    for (const name of note.instruments) {
      const y = positions[name];
      if (name === "hihat") {
        svg += `<path d="M${px - 5} ${y - 5}l10 10m0-10l-10 10" stroke="#34425c" stroke-width="2"/>`;
      } else {
        svg += `<ellipse cx="${px}" cy="${y}" rx="6" ry="4" transform="rotate(-18 ${px} ${y})"/>`;
      }
    }
    const top = Math.min(...ys) - 28;
    svg += `<path d="M${px + 6} ${Math.max(...ys)}V${top}" stroke="#34425c" stroke-width="1.5"/>`;
    if (note.duration <= 2) svg += `<path d="M${px + 6} ${top}q13 6 8 17q1-8-8-9z"/>`;
    if (note.duration === 1) svg += `<path d="M${px + 6} ${top + 7}q13 6 8 17q1-8-8-9z"/>`;
  }
  return svg + `</g></svg></div>`;
}

function selectSlot(target) {
  if (playing) return;
  const bar = Number(target.dataset.bar);
  let step = Number(target.dataset.step);
  const owner = ownerAt(score.bars[bar], step);
  if (owner !== -1) step = score.bars[bar][owner].step;
  selected = { bar, step };
  message("");
  render();
  $(`.slot[data-bar="${bar}"][data-step="${step}"]`)?.focus();
}

$("#score").addEventListener("click", event => {
  const slot = event.target.closest(".slot");
  if (slot) selectSlot(slot);
});
$("#score").addEventListener("keydown", event => {
  const slot = event.target.closest(".slot");
  if (slot && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    selectSlot(slot);
  }
});

$("#durations").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const next = Number(button.dataset.duration);
  const bar = score.bars[selected.bar];
  const index = bar.findIndex(note => note.step === selected.step);
  if (selected.step % next !== 0 || !canFit(bar, selected.step, next, index)) {
    message("その音価はこの位置に置けません。拍の区切りや他の音符を確認してください。");
    return;
  }
  duration = next;
  message("");
  if (index !== -1) {
    bar[index].duration = next;
    save();
  }
  render();
});

$("#instruments").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const bar = score.bars[selected.bar];
  let note = noteAtSelection();
  if (!note) {
    if (selected.step % duration !== 0 || !canFit(bar, selected.step, duration)) {
      message("選択した音価をこの位置に置けません。音価または位置を変更してください。");
      return;
    }
    note = { step: selected.step, duration, instruments: [] };
    bar.push(note);
  }
  const name = button.dataset.instrument;
  const index = note.instruments.indexOf(name);
  if (index === -1) note.instruments.push(name);
  else note.instruments.splice(index, 1);
  if (!note.instruments.length) bar.splice(bar.indexOf(note), 1);
  message("");
  save();
  render();
});

$("#add-bar").addEventListener("click", () => {
  if (score.bars.length >= 8) return;
  score.bars.push([]);
  selected = { bar: score.bars.length - 1, step: 0 };
  message("");
  save();
  render();
});
$("#remove-bar").addEventListener("click", () => {
  if (score.bars.length <= 1) return;
  if (score.bars.at(-1).length && !confirm("最後の小節の音符も削除しますか？")) return;
  score.bars.pop();
  if (selected.bar >= score.bars.length) selected = { bar: score.bars.length - 1, step: 0 };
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

function makeNoise(context) {
  const buffer = context.createBuffer(1, context.sampleRate * 0.25, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  return buffer;
}

function playSound(name, time, noise) {
  const gain = audio.createGain();
  gain.connect(master);
  if (name === "kick") {
    const oscillator = audio.createOscillator();
    oscillator.frequency.setValueAtTime(150, time);
    oscillator.frequency.exponentialRampToValueAtTime(45, time + 0.14);
    gain.gain.setValueAtTime(0.7, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
    oscillator.connect(gain);
    oscillator.start(time);
    oscillator.stop(time + 0.21);
  } else {
    const source = audio.createBufferSource();
    const filter = audio.createBiquadFilter();
    source.buffer = noise;
    filter.type = "highpass";
    filter.frequency.value = name === "hihat" ? 7000 : 1200;
    const length = name === "hihat" ? 0.045 : 0.14;
    gain.gain.setValueAtTime(name === "hihat" ? 0.22 : 0.38, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + length);
    source.connect(filter).connect(gain);
    source.start(time);
    source.stop(time + length);
  }
}

function stopPlayback() {
  playToken++;
  clearInterval(timer);
  if (master) {
    master.gain.cancelScheduledValues(audio.currentTime);
    master.gain.setValueAtTime(0, audio.currentTime);
    master.disconnect();
    master = null;
  }
  playing = false;
  render();
}

$("#play").addEventListener("click", async () => {
  if (playing) return;
  const tempoInput = $("#tempo");
  if (!tempoInput.value || !Number.isInteger(Number(tempoInput.value)) ||
      Number(tempoInput.value) < 40 || Number(tempoInput.value) > 240) {
    message("テンポは40〜240の整数で入力してください。");
    tempoInput.focus();
    return;
  }
  $("#tempo").dispatchEvent(new Event("change"));
  const token = ++playToken;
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
    const stepSeconds = 60 / score.tempo / 4;
    const start = audio.currentTime + 0.08;
    for (const [barIndex, bar] of score.bars.entries()) {
      for (const note of bar) {
        const time = start + (barIndex * STEPS + note.step) * stepSeconds;
        for (const name of note.instruments) playSound(name, time, noise);
      }
    }
    timer = setInterval(() => {
      const step = Math.floor((audio.currentTime - start) / stepSeconds);
      if (step >= score.bars.length * STEPS) {
        stopPlayback();
        return;
      }
      document.querySelector(".slot.playing")?.classList.remove("playing");
      if (step >= 0) $(`.slot[data-bar="${Math.floor(step / STEPS)}"][data-step="${step % STEPS}"]`)?.classList.add("playing");
    }, 30);
    message("");
  } catch (error) {
    console.error("再生エラー:", error);
    stopPlayback();
    message("音声を再生できませんでした。ブラウザの音声設定を確認してください。");
  }
});
$("#stop").addEventListener("click", stopPlayback);

render();
