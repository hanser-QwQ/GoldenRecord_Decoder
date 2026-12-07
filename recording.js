import { SAMPLE_RATE, WIDTH } from "./signal.js";

export function makeTrack(frames) {
  let length = 0;
  const segments = frames.map((frame) => {
    const start = frame.edges[0];
    const end = start + Math.round(frame.period * WIDTH);
    const samples = frame.raw.subarray(start, end);
    const segment = { start: length, end: length + samples.length, samples };
    length = segment.end;
    return segment;
  });
  return { segments, length };
}

export function sampleAtColumn(track, column) {
  const segment = track.segments[Math.floor(column / WIDTH)];
  if (!segment) return track.length;
  return segment.start + column % WIDTH / WIDTH * segment.samples.length;
}

export function columnAtSample(track, sample) {
  const phase = track.segments.findIndex((segment) => sample < segment.end);
  if (phase === -1) return track.segments.length * WIDTH;
  const segment = track.segments[phase];
  return phase * WIDTH + Math.floor((sample - segment.start) * WIDTH / segment.samples.length + 1e-9);
}

export function makeAudioBuffer(context, track) {
  const buffer = context.createBuffer(1, track.length, SAMPLE_RATE);
  const samples = buffer.getChannelData(0);
  for (const segment of track.segments) {
    samples.set(segment.samples, segment.start);
  }
  return buffer;
}
