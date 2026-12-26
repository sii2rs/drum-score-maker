export const STEPS = 32;
export const INSTRUMENTS = [
  "hihat", "open-hihat", "open_hihat", "crash", "ride",
  "snare", "ghost-snare", "ghost_snare", "kick",
  "high-tom", "mid-tom", "floor-tom",
];

export function ownerAt(bar, step) {
  return bar.findIndex(note => note.step <= step && step < note.step + note.duration);
}

export function canFit(bar, step, duration, except = -1) {
  return step + duration <= STEPS &&
    bar.every((note, i) => i === except || step + duration <= note.step || note.step + note.duration <= step);
}

export function restsFor(bar) {
  const rests = [];
  for (let step = 0; step < STEPS;) {
    const owner = ownerAt(bar, step);
    if (owner !== -1) {
      if (bar[owner].rest) rests.push({ step: bar[owner].step, duration: bar[owner].duration });
      step = bar[owner].step + bar[owner].duration;
      continue;
    }
    const duration = [8, 4, 2, 1].find(length =>
      step % length === 0 && step + length <= (Math.floor(step / 8) + 1) * 8 &&
      Array.from({ length }, (_, i) => ownerAt(bar, step + i)).every(i => i === -1));
    if (!duration) break;
    rests.push({ step, duration });
    step += duration;
  }
  return rests;
}

export function recalculateDurations(bar) {
  const events = [...bar].sort((a, b) => a.step - b.step);
  return events.map((event, index) => {
    const beatEnd = (Math.floor(event.step / 8) + 1) * 8;
    const end = Math.min(beatEnd, events[index + 1]?.step ?? STEPS);
    const duration = [8, 4, 2, 1].find(length =>
      event.step % length === 0 && event.step + length <= end);
    return { ...event, duration };
  });
}

export function beamGroups(bar) {
  const notes = bar.filter(note => !note.rest && note.duration <= 4).sort((a, b) => a.step - b.step);
  const groups = [];
  let group = [];
  let beat = -1;
  for (const note of notes) {
    const noteBeat = Math.floor(note.step / 8);
    if (noteBeat !== beat) {
      if (group.length > 1) groups.push(group);
      group = [];
      beat = noteBeat;
    }
    group.push(note);
  }
  if (group.length > 1) groups.push(group);
  return groups;
}

export function normalizeLegacyScore(value) {
  if (!value || value.version === 2) return value;
  if (!Array.isArray(value.bars)) return value;
  return {
    ...value,
    version: 2,
    layout: Array.isArray(value.layout) ? value.layout : [],
    bars: value.bars.map(bar => Array.isArray(bar) ? bar.map(note => ({
      ...note,
      step: note.step * 2,
      duration: note.duration * 2,
    })) : bar),
  };
}

export function validateScore(value) {
  if (!value || !Number.isInteger(value.tempo) || value.tempo < 40 || value.tempo > 240 ||
      !Array.isArray(value.bars) || value.bars.length < 1) return false;
  return value.bars.every(bar => Array.isArray(bar) && bar.every((note, i) =>
    Number.isInteger(note.step) && note.step >= 0 &&
    [1, 2, 4, 8].includes(note.duration) && note.step % note.duration === 0 &&
    Math.floor(note.step / 8) === Math.floor((note.step + note.duration - 1) / 8) &&
    (note.rest === undefined || note.rest === true) &&
    Array.isArray(note.instruments) && (note.rest ? note.instruments.length === 0 : note.instruments.length > 0) &&
    new Set(note.instruments).size === note.instruments.length &&
    note.instruments.every(name => INSTRUMENTS.includes(name)) &&
    canFit(bar, note.step, note.duration, i)));
}
