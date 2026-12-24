export const STEPS = 16;
export const INSTRUMENTS = ["hihat", "snare", "kick"];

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
      step = bar[owner].step + bar[owner].duration;
      continue;
    }
    const duration = [4, 2, 1].find(length =>
      step % length === 0 && step + length <= (Math.floor(step / 4) + 1) * 4 &&
      Array.from({ length }, (_, i) => ownerAt(bar, step + i)).every(i => i === -1));
    rests.push({ step, duration });
    step += duration;
  }
  return rests;
}

export function validateScore(value) {
  if (!value || !Number.isInteger(value.tempo) || value.tempo < 40 || value.tempo > 240 ||
      !Array.isArray(value.bars) || value.bars.length < 1 || value.bars.length > 8) return false;
  return value.bars.every(bar => Array.isArray(bar) && bar.every((note, i) =>
    Number.isInteger(note.step) && note.step >= 0 &&
    [1, 2, 4].includes(note.duration) && note.step % note.duration === 0 &&
    Math.floor(note.step / 4) === Math.floor((note.step + note.duration - 1) / 4) &&
    Array.isArray(note.instruments) && note.instruments.length > 0 &&
    new Set(note.instruments).size === note.instruments.length &&
    note.instruments.every(name => INSTRUMENTS.includes(name)) &&
    canFit(bar, note.step, note.duration, i)));
}
