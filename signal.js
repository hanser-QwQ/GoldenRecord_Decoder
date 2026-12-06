export const WIDTH = 512;
export const HEIGHT = 377;
export const SAMPLE_RATE = 96000;
export const PICTURE_START = 0.0725;
export const PICTURE_END = 0.95;

const average = (samples, start, end) => {
  let total = 0;
  for (let i = start; i < end; i++) total += samples[i];
  return total / (end - start);
};

function restoreLowFrequencies(raw, tau) {
  const mean = average(raw, 0, raw.length);
  const decay = Math.exp(-1 / tau);
  const restored = new Float32Array(raw.length);
  let previous = 0;
  let value = 0;
  for (let i = 0; i < raw.length; i++) {
    const sample = raw[i] - mean;
    value += sample - decay * previous;
    restored[i] = value;
    previous = sample;
  }
  return restored;
}

function synchronize(raw, first, period) {
  const edges = new Int32Array(WIDTH);
  let offset = 0;
  for (let column = 0; column < WIDTH; column++) {
    const seed = Math.round(first + period * column + offset);
    let best = seed;
    let bestScore = 0;
    for (let candidate = seed - 16; candidate <= seed + 16; candidate++) {
      const score = average(raw, candidate - 10, candidate - 3) -
        average(raw, candidate + 3, candidate + 10);
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    edges[column] = bestScore > 0.022 ? best : seed;
    offset = Math.max(-110, Math.min(110, offset + (edges[column] - seed) * 0.43));
  }
  // Median over nearby columns of the same parity damps isolated false edges.
  return edges.map((_, column) => {
    const residuals = [];
    for (let neighbor = Math.max(column % 2, column - 4); neighbor < WIDTH && neighbor <= column + 4; neighbor += 2) {
      residuals.push(edges[neighbor] - (first + period * neighbor));
    }
    residuals.sort((a, b) => a - b);
    return Math.round(first + period * column + residuals[residuals.length >> 1]);
  });
}

function sampleBrightness(signal, from) {
  const nearest = Math.floor(from);
  const fraction = from - nearest;
  return signal[nearest] * (1 - fraction) + signal[nearest + 1] * fraction;
}

export function prepareSignal(raw, metadata) {
  const period = metadata.period;
  if (!Number.isFinite(period) || raw.length < metadata.start + WIDTH * period) {
    throw new Error("录音切片长度不足");
  }
  const edges = synchronize(raw, metadata.start, period);
  const signal = restoreLowFrequencies(raw, metadata.tau);
  const baseline = Float32Array.from(edges, (edge) => {
    return average(signal, edge + Math.round(period * .026), edge + Math.round(period * .067));
  });
  const measured = [];
  const frame = { raw, signal, edges, baseline, period, peak: metadata.peak, columns: [] };
  for (let x = 0; x < WIDTH; x += 5) {
    for (let y = 0; y < HEIGHT; y += 6) measured.push(readRow(frame, x, y));
  }
  measured.sort((a, b) => a - b);
  frame.white = measured[Math.ceil(measured.length * 0.992) - 1];
  frame.black = measured[Math.floor(measured.length * 0.008)];
  frame.range = Math.max(0.012, frame.white - frame.black);
  return frame;
}

function readRow(frame, column, y) {
  const pixel = (y + .5) / HEIGHT;
  const start = frame.edges[column] + frame.period * (PICTURE_START + pixel * (PICTURE_END - PICTURE_START));
  const signal = frame.signal;
  const level = (sampleBrightness(signal, start - 0.75) + sampleBrightness(signal, start + 0.75)) / 2;
  return frame.baseline[column] - level;
}

export function decodeColumn(frame, column) {
  if (frame.columns[column]) return frame.columns[column];
  const values = new Uint8ClampedArray(HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    values[y] = (readRow(frame, column, y) - frame.black) * 255 / frame.range;
  }
  frame.columns[column] = values;
  return values;
}
