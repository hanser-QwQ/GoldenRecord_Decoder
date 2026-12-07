import { catalog, recording } from "./catalog.js";
import { decodeColumn, HEIGHT, PICTURE_START, PICTURE_END, prepareSignal, SAMPLE_RATE, WIDTH } from "./signal.js";
import { columnAtSample, makeAudioBuffer, makeTrack, sampleAtColumn } from "./recording.js";

const $ = (id) => document.getElementById(id);
const pad = (value) => String(value).padStart(3, "0");
const sourcePath = "https://raw.githubusercontent.com/gourneau/golden-record-images/69a205eaa46eb48a910ba461dba3408a33af7255/web/public/data/frames/";
const referencePath = "https://goldenrecord.org/png/";
const channelNames = ["红", "绿", "蓝"];
const MAX_RECORDING_GAIN = 0.18;
const cache = new Map();
const canvas = $("raster");
const decodeMode = $("decode-mode") ?? document.querySelector(".comparison .image-panel .wave-caption");
const recordingVolume = $("recording-volume");
const recordingMute = $("recording-mute");
const recordingStatus = $("recording-status");
const speechAudio = $("speech-audio");
const raster = canvas.getContext("2d");
const backing = document.createElement("canvas");
backing.width = WIDTH;
backing.height = HEIGHT;
const paint = backing.getContext("2d");
const strip = paint.createImageData(1, HEIGHT);

let decodeAudio;
let playbackContext;
let playbackGain;
let playbackBuffer;
let playbackSource;
let track;
let muted = false;
let soundUnavailable = false;
let selected;
let sources = [];
let position = 0;
let displayed = 0;
let rotation = 0;
let filter = "all";
let status = "loading";
let running = false;
let pendingPlay = false;
let clock = null;
let animation = 0;
let request;
let referenceShown = false;
let currentPhase = -1;

const frameLength = () => WIDTH * selected.frames.length;

function renderList() {
  const raw = $("search").value.trim().toLowerCase();
  const query = /^#?\d+$/.test(raw) ? String(Number(raw.replace(/^#/, ""))) : raw;
  const matches = catalog.filter((item) => {
    const passesFilter = filter === "all" || (filter === "color" ? item.frames.length === 3 : item.frames.length === 1);
    const passesQuery = !query || (query === String(item.n) ||
      item.title.toLowerCase().includes(query) || item.zh.toLowerCase().includes(query));
    return passesFilter && passesQuery;
  });
  const list = $("catalog-list");
  list.replaceChildren();
  for (const item of matches) {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.image = item.n;
    if (item === selected) button.setAttribute("aria-current", "true");
    const number = document.createElement("span");
    number.className = "catalog-no";
    number.textContent = pad(item.n);
    const title = document.createElement("span");
    title.textContent = item.zh;
    const dot = document.createElement("span");
    if (item.frames.length === 3) {
      dot.className = "color-dot";
      dot.title = "三帧色彩信号";
    }
    dot.setAttribute("aria-hidden", "true");
    button.append(number, title, dot);
    row.append(button);
    list.append(row);
  }
  $("result-count").textContent = matches.length;
  $("empty").hidden = matches.length !== 0;
}

async function readRecording(id, signal) {
  if (cache.has(id)) return cache.get(id);
  const local = id === "L000" ? "calibration.flac" : null;
  let lastError;
  const fallback = "https://gourneau.github.io/golden-record-images/web/public/data/frames/" + id + ".flac";
  for (const url of [local, sourcePath + id + ".flac", fallback].filter(Boolean)) {
    try {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error("HTTP " + response.status);
      decodeAudio ??= new OfflineAudioContext(1, 1, SAMPLE_RATE);
      const decoded = await decodeAudio.decodeAudioData(await response.arrayBuffer());
      signal.throwIfAborted();
      const frame = prepareSignal(decoded.getChannelData(0), recording[id]);
      cache.set(id, frame);
      if (cache.size > 9) cache.delete(cache.keys().next().value);
      return frame;
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
    }
  }
  throw lastError;
}

function updateControls() {
  $("play-label").textContent = running ? "暂停" :
    pendingPlay ? "正在读取…" : status === "error" ? "重试" :
    position >= frameLength() ? "重新解码" : position > 0 ? "继续解码" : "开始解码";
  $("play-glyph").classList.toggle("pause", running);
  $("play").disabled = pendingPlay;
  $("seek").disabled = status !== "ready";
  $("rotate").disabled = position === 0;
  $("save").disabled = position < frameLength();
  $("feedback").hidden = status !== "error";
  if (status === "error") {
    $("feedback").textContent = "录音片段读取失败。请检查网络后重试。";
  }
}

function resetReference() {
  referenceShown = false;
  const img = $("reference-image");
  img.onload = null;
  img.onerror = null;
  img.hidden = true;
  img.removeAttribute("src");
  $("reference-placeholder").hidden = false;
  $("reference-message").textContent = "解码完成后查看";
  $("reference-link").hidden = true;
  $("reference-credit").textContent = "";
}

function showReference() {
  if (referenceShown) return;
  referenceShown = true;
  const img = $("reference-image");
  const src = selected.n === 1 ? "calibration-reference.png" : referencePath + pad(selected.reference) + ".png";
  $("reference-link").href = referencePath + pad(selected.reference) + ".png";
  $("reference-link").hidden = false;
  $("reference-credit").textContent = selected.credit || "GoldenRecord.org 档案";
  $("reference-message").textContent = "正在读取档案图…";
  img.alt = selected.zh + "的档案参考图";
  img.onload = () => {
    img.hidden = false;
    $("reference-placeholder").hidden = true;
  };
  img.onerror = () => {
    img.hidden = true;
    $("reference-message").textContent = "档案图加载失败，可打开出处查看。";
  };
  img.src = src;
}

async function selectItem(item, keepFocus = false) {
  const previousListPosition = $("catalog-list").scrollTop;
  request?.abort();
  const active = new AbortController();
  request = active;
  stop();
  pendingPlay = false;
  selected = item;
  status = "loading";
  position = 0;
  displayed = 0;
  currentPhase = -1;
  sources = [];
  track = null;
  playbackBuffer = null;
  rotation = item.rotation;
  paint.clearRect(0, 0, WIDTH, HEIGHT);
  const stereo = [...new Set(item.frames.map((id) => id[0]))].map((side) => side === "L" ? "左声道" : "右声道").join(" + ");
  $("frame-meta").textContent = "图像 " + pad(item.n) + " · " + (item.frames.length === 3 ? "三帧彩色编码" : "单帧编码") + " · " + stereo;
  $("frame-title").textContent = item.zh;
  $("frame-english").textContent = item.title;
  canvas.setAttribute("aria-label", item.zh + "的解码图像");
  $("reference-kind").textContent = item.original === "color" ? "彩色档案" : "黑白档案";
  $("seek").max = frameLength();
  $("seek").value = 0;
  resetReference();
  renderList();
  $("catalog-list").scrollTop = previousListPosition;
  if (keepFocus) $("catalog-list").querySelector("[aria-current]")?.focus({ preventScroll: true });
  drawState();
  try {
    const loaded = await Promise.all(item.frames.map((id) => readRecording(id, active.signal)));
    if (request !== active) return;
    sources = loaded;
    track = makeTrack(loaded);
    status = "ready";
    if (pendingPlay) start();
    else drawState();
  } catch {
    if (request !== active) return;
    status = "error";
    pendingPlay = false;
    drawState();
  }
}

function drawScope(frame, column) {
  const wave = $("waveform");
  const ctx = wave.getContext("2d");
  const { width, height } = wave;
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = "#705534";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, height / 2 + .5);
  ctx.lineTo(width, height / 2 + .5);
  ctx.stroke();
  if (!frame) {
    const message = status === "error" ? "录音片段不可用" : "正在读取录音片段…";
    ctx.fillStyle = "#bcab97";
    ctx.font = "24px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(message, width / 2, height / 2 - 14);
    return;
  }
  ctx.fillStyle = "#e8a25623";
  ctx.fillRect(0, 0, width * PICTURE_START, height);
  ctx.fillRect(width * PICTURE_END, 0, width * (1 - PICTURE_END), height);
  const center = height / 2;
  const scale = height * .455 / Math.max(.045, frame.peak);
  const start = frame.edges[column];
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#eda954";
  ctx.beginPath();
  for (let x = 0; x < width; x++) {
    const sample = frame.raw[start + Math.min(Math.round(x / width * frame.period), Math.floor(frame.period) - 1)];
    const y = center - sample * scale;
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function drawRaster(phase, count) {
  if (phase !== currentPhase || count < displayed) {
    paint.clearRect(0, 0, WIDTH, HEIGHT);
    displayed = 0;
    currentPhase = phase;
  }
  const compositing = phase === 2;
  for (let x = displayed; x < count; x++) {
    const activeColumn = decodeColumn(sources[phase], x);
    const red = compositing ? decodeColumn(sources[0], x) : activeColumn;
    const green = compositing ? decodeColumn(sources[1], x) : activeColumn;
    for (let y = 0; y < HEIGHT; y++) {
      const pixel = y * 4;
      strip.data[pixel] = red[y];
      strip.data[pixel + 1] = green[y];
      strip.data[pixel + 2] = activeColumn[y];
      strip.data[pixel + 3] = 255;
    }
    paint.putImageData(strip, x, 0);
  }
  displayed = count;
  const vertical = rotation % 2 !== 0;
  const width = vertical ? HEIGHT : WIDTH;
  const height = vertical ? WIDTH : HEIGHT;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  $("decode-bed").style.setProperty("--raster-aspect", width / height);
  raster.clearRect(0, 0, width, height);
  raster.save();
  raster.translate(width / 2, height / 2);
  raster.rotate(rotation * Math.PI / 2);
  raster.translate(-WIDTH / 2, -HEIGHT / 2);
  raster.drawImage(backing, 0, 0);
  if (count > 0 && count < WIDTH) {
    raster.fillStyle = "#f4b46d";
    raster.fillRect(count, 0, 2, HEIGHT);
  }
  raster.restore();
}

function drawState() {
  const total = frameLength();
  const phase = Math.min(sources.length - 1, Math.floor(Math.max(0, position - 1) / WIDTH));
  const count = phase < 0 ? 0 : position - phase * WIDTH;
  const frame = sources[phase];
  const complete = position === total;
  const hasColor = selected.frames.length === 3;
  const currentColumn = Math.max(0, count - 1);
  drawScope(frame, currentColumn);
  drawRaster(phase, count);
  $("scan-count").value = pad(position) + " / " + total;
  $("seek").value = position;
  $("seek").setAttribute("aria-valuetext", position + " / " + total + " 列");
  $("wave-caption").textContent = frame
    ? (sources.length === 3 ? channelNames[phase] + "通道 · " : "") + "第 " + pad(currentColumn + 1) + " 列 · 归一化振幅"
    : "单列放大";
  decodeMode.textContent = !hasColor ? "灰度输出" :
    position > 0 && phase < 2 ? channelNames[phase] + "色分色 · 灰度预览" : "RGB 彩色输出";
  $("decode-stage").textContent = complete ? (hasColor ? "彩色解码完成" : "解码完成") : status === "loading" ? "读取录音" :
    status === "error" ? "等待重试" : position === 0 ? "等待解码" :
    (running ? "正在扫描" : "扫描暂停") + (sources.length === 3 ? " · " + channelNames[phase] + "通道" : "");
  $("raster-placeholder").hidden = position > 0;
  if (complete) showReference();
  else if (referenceShown) resetReference();
  updateControls();
}

function volumeGain() {
  return muted ? 0 : MAX_RECORDING_GAIN * Number(recordingVolume.value) / 100;
}

function updateRecordingControls() {
  if (!recordingVolume) return;
  $("recording-level").value = recordingVolume.value + "%";
  recordingMute.setAttribute("aria-pressed", String(muted));
  const message = soundUnavailable ? "录音播放不可用" : muted || Number(recordingVolume.value) === 0 ? "已静音" :
    playbackSource ? "录音播放中" : "";
  recordingStatus.hidden = !message;
  recordingStatus.textContent = message;
}

function changeVolume() {
  if (playbackGain) {
    const at = playbackContext.currentTime;
    playbackGain.gain.cancelScheduledValues(at);
    playbackGain.gain.setTargetAtTime(volumeGain(), at, 0.012);
  }
  updateRecordingControls();
}

function enableRecordingAudio() {
  if (!recordingVolume) return;
  try {
    if (!playbackContext) {
      playbackContext = new AudioContext();
      playbackGain = playbackContext.createGain();
      playbackGain.gain.value = volumeGain();
      playbackGain.connect(playbackContext.destination);
    }
    if (playbackContext.state === "running") return;
    playbackContext.resume().then(() => {
      soundUnavailable = false;
      if (running && clock.audioTime === null) setPlaybackClock(currentSample());
      else updateRecordingControls();
    }).catch(() => {
      soundUnavailable = true;
      updateRecordingControls();
    });
  } catch {
    soundUnavailable = true;
    updateRecordingControls();
  }
}

function stopRecordingAudio() {
  if (!playbackSource) return;
  playbackSource.stop();
  playbackSource.disconnect();
  playbackSource = null;
}

function setPlaybackClock(sample) {
  stopRecordingAudio();
  const speed = Number($("speed").value);
  clock = { sample, speed, at: performance.now(), audioTime: null };
  if (playbackContext?.state === "running" && sample < track.length) {
    try {
      playbackBuffer ??= makeAudioBuffer(playbackContext, track);
      const source = playbackContext.createBufferSource();
      source.buffer = playbackBuffer;
      source.playbackRate.value = speed;
      source.connect(playbackGain);
      const at = playbackContext.currentTime;
      source.start(at, sample / SAMPLE_RATE);
      playbackSource = source;
      clock.audioTime = at;
      soundUnavailable = false;
    } catch {
      soundUnavailable = true;
    }
  }
  updateRecordingControls();
}

function currentSample(now = performance.now()) {
  const elapsed = clock.audioTime === null ? (now - clock.at) / 1000 : playbackContext.currentTime - clock.audioTime;
  return clock.sample + Math.max(0, elapsed) * clock.speed * SAMPLE_RATE;
}

function tick(now) {
  if (!running) return;
  const next = columnAtSample(track, currentSample(now));
  if (next !== position) {
    position = next;
    if (next === frameLength()) stop();
    drawState();
  }
  if (running) animation = requestAnimationFrame(tick);
}

function start() {
  speechAudio?.pause();
  pendingPlay = false;
  if (position >= frameLength()) position = 0;
  running = true;
  setPlaybackClock(sampleAtColumn(track, position));
  drawState();
  animation = requestAnimationFrame(tick);
}

function stop() {
  cancelAnimationFrame(animation);
  running = false;
  clock = null;
  stopRecordingAudio();
  updateRecordingControls();
}

function pauseScan() {
  position = columnAtSample(track, currentSample());
  stop();
  drawState();
}

speechAudio?.addEventListener("play", () => {
  if (running) pauseScan();
  else if (pendingPlay) {
    pendingPlay = false;
    updateControls();
  }
});

$("catalog-list").addEventListener("click", (event) => {
  const id = event.target.closest("button[data-image]")?.dataset.image;
  const item = catalog[Number(id) - 1];
  if (item && item !== selected) {
    selectItem(item, true);
    if (matchMedia("(max-width: 720px)").matches) $("frame-title").scrollIntoView({ block: "start" });
  }
});
$("search").addEventListener("input", renderList);
document.querySelector(".filters").addEventListener("click", (event) => {
  const next = event.target.closest("[data-filter]");
  if (!next) return;
  filter = next.dataset.filter;
  for (const button of document.querySelectorAll("[data-filter]")) {
    button.setAttribute("aria-pressed", String(button === next));
  }
  renderList();
});
$("play").addEventListener("click", () => {
  if (running) {
    pauseScan();
    return;
  }
  enableRecordingAudio();
  if (status === "ready") {
    start();
  } else {
    if (status === "error") selectItem(selected);
    pendingPlay = true;
    updateControls();
  }
});
$("seek").addEventListener("input", () => {
  position = Number($("seek").value);
  if (position === frameLength()) stop();
  else if (running) setPlaybackClock(sampleAtColumn(track, position));
  drawState();
});
$("speed").addEventListener("change", () => {
  if (running) setPlaybackClock(currentSample());
});
recordingVolume?.addEventListener("input", changeVolume);
recordingMute?.addEventListener("click", () => {
  muted = !muted;
  if (running && !muted) enableRecordingAudio();
  changeVolume();
});
$("reset").addEventListener("click", () => {
  stop();
  pendingPlay = false;
  position = 0;
  rotation = selected.rotation;
  drawState();
});
$("rotate").addEventListener("click", () => {
  rotation = (rotation + 1) % 4;
  drawState();
});
$("save").addEventListener("click", () => {
  const link = document.createElement("a");
  link.download = "voyager-" + pad(selected.n) + ".png";
  link.href = canvas.toDataURL("image/png");
  link.click();
});

selectItem(catalog[0]);
