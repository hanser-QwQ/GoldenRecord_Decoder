import { speechCategories, speechTracks } from "./speech-catalog.js";

const $ = (id) => document.getElementById(id);
const audio = $("speech-audio");
const search = $("speech-search");
const list = $("speech-list");
const filters = $("speech-filters");
const play = $("speech-play");
const seek = $("speech-seek");
const volume = $("speech-volume");
const mute = $("speech-mute");
const SPEECH_MAX_GAIN = 0.45;
let selected = speechTracks[0];
let filter = "all";
let muted = false;
let request = 0;
let loadRequest;
let clipUrl;
let context;
let gain;

function renderList() {
  const query = search.value.trim().toLowerCase();
  const matches = speechTracks.filter((track) => {
    const matchingCategory = filter === "all" || track.category === filter;
    const label = [track.title, track.subtitle, track.search, speechCategories[track.category]].join(" ").toLowerCase();
    return matchingCategory && label.includes(query);
  });
  const scrollTop = list.scrollTop;
  const fragment = document.createDocumentFragment();
  for (const track of matches) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.speechTrack = track.id;
    if (track === selected) button.setAttribute("aria-current", "true");
    const title = document.createElement("span");
    title.textContent = track.title;
    const category = document.createElement("small");
    category.textContent = speechCategories[track.category];
    button.append(title, category);
    item.append(button);
    fragment.append(item);
  }
  list.replaceChildren(fragment);
  list.scrollTop = scrollTop;
  $("speech-count").textContent = matches.length;
  $("speech-empty").hidden = matches.length !== 0;
}

function showStatus(message = "") {
  $("speech-status").hidden = message === "";
  $("speech-status").textContent = message;
}

function timeLabel(seconds) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

function updatePosition() {
  const hasDuration = Number.isFinite(audio.duration) && audio.duration > 0;
  if (hasDuration) seek.max = audio.duration;
  seek.disabled = !hasDuration || Boolean(audio.error);
  seek.value = hasDuration ? audio.currentTime : 0;
  $("speech-current").value = timeLabel(audio.currentTime);
  $("speech-duration").value = hasDuration ? timeLabel(audio.duration) : "–:––";
  seek.setAttribute("aria-valuetext", hasDuration
    ? timeLabel(audio.currentTime) + " / " + timeLabel(audio.duration)
    : "等待获取录音时长");
}

function updatePlayback() {
  const playing = !audio.paused && !audio.ended && !audio.error;
  $("speech-play-icon").classList.toggle("pause", playing);
  $("speech-play-label").textContent = play.disabled ? "读取录音…" : playing ? "暂停录音" :
    !clipUrl || audio.error ? "重试加载" : audio.ended ? "重播录音" : "播放录音";
}

async function selectTrack(track) {
  request++;
  loadRequest?.abort();
  const active = new AbortController();
  loadRequest = active;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  clipUrl = null;
  selected = track;
  $("speech-title").textContent = track.title;
  $("speech-subtitle").textContent = track.subtitle;
  $("speech-category").textContent = speechCategories[track.category];
  $("speech-source").href = track.source;
  play.disabled = true;
  showStatus("正在加载录音…");
  updatePosition();
  updatePlayback();
  renderList();
  try {
    const response = await fetch(track.path, { signal: active.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const clip = await response.blob();
    if (active !== loadRequest) return;
    // Local media ranges keep seeking available even on static hosts without HTTP Range.
    clipUrl = URL.createObjectURL(clip);
    audio.src = clipUrl;
    showStatus();
  } catch {
    if (active !== loadRequest) return;
    showStatus("录音暂时无法加载，请重试或查看档案来源。");
  }
  play.disabled = false;
  updatePlayback();
}

function updateVolume() {
  const target = muted ? 0 : Number(volume.value) / 100 * SPEECH_MAX_GAIN;
  if (gain) {
    const at = context.currentTime;
    gain.gain.cancelScheduledValues(at);
    gain.gain.setTargetAtTime(target, at, .015);
  } else {
    audio.volume = target;
    audio.muted = muted;
  }
  $("speech-level").value = volume.value + "%";
  mute.setAttribute("aria-pressed", String(muted));
}

function enableVolume() {
  if (!gain && typeof AudioContext === "function") {
    try {
      context = new AudioContext();
      const node = context.createGain();
      node.gain.value = muted ? 0 : Number(volume.value) / 100 * SPEECH_MAX_GAIN;
      context.createMediaElementSource(audio).connect(node).connect(context.destination);
      gain = node;
      audio.volume = 1;
      audio.muted = false;
    } catch {
      // Use the media element's volume on browsers without usable Web Audio.
      updateVolume();
    }
  }
  if (gain && context.state !== "running") {
    context.resume().catch(() => showStatus("浏览器暂时无法播放语音，请暂停后重试。"));
  }
}

play.addEventListener("click", async () => {
  const attempt = ++request;
  if (!audio.paused && !audio.ended) {
    audio.pause();
    return;
  }
  if (!clipUrl || audio.error) {
    selectTrack(selected);
    return;
  }
  if (audio.ended) audio.currentTime = 0;
  enableVolume();
  try {
    await audio.play();
  } catch (error) {
    if (attempt === request && error.name !== "AbortError") {
      showStatus("录音暂时无法播放，请重试或查看档案来源。");
      updatePlayback();
    }
  }
});

search.addEventListener("input", renderList);
filters.addEventListener("click", (event) => {
  const button = event.target.closest("[data-speech-filter]");
  if (!button) return;
  filter = button.dataset.speechFilter;
  for (const option of filters.querySelectorAll("[data-speech-filter]")) {
    option.setAttribute("aria-pressed", String(option === button));
  }
  renderList();
});
list.addEventListener("click", (event) => {
  const id = event.target.closest("[data-speech-track]")?.dataset.speechTrack;
  const next = speechTracks.find((track) => track.id === id);
  if (!next || next === selected) return;
  selectTrack(next);
  list.querySelector("[aria-current]")?.focus({ preventScroll: true });
});
seek.addEventListener("input", () => {
  if (!seek.disabled) audio.currentTime = Number(seek.value);
  updatePosition();
});
volume.addEventListener("input", updateVolume);
mute.addEventListener("click", () => {
  muted = !muted;
  updateVolume();
});
for (const event of ["loadedmetadata", "durationchange", "timeupdate", "seeked", "emptied"]) {
  audio.addEventListener(event, updatePosition);
}
for (const event of ["play", "pause", "ended"]) {
  audio.addEventListener(event, () => {
    showStatus();
    updatePlayback();
    updatePosition();
  });
}
audio.addEventListener("waiting", () => {
  if (!audio.paused) showStatus("正在加载录音…");
});
audio.addEventListener("playing", () => showStatus());
audio.addEventListener("error", () => {
  showStatus("录音暂时无法加载，请重试或查看档案来源。");
  updatePlayback();
  updatePosition();
});

selectTrack(selected);
updateVolume();
