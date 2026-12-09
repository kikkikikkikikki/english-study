"use strict";
const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries(["direction", "type", "priority", "english-time", "japanese-time", "question", "answer", "hint", "position", "stars", "kind", "status", "previous", "play", "next", "mode", "progress", "progress-text", "weak-count", "weak-current", "weak-previous", "previous-label"].map(id => [id, byId(id)]));
let questions = [];
// Plain objects and ID arrays keep each mode ready for later serialization.
function newState() { return { order: [], index: 0, round: 1, learned: [], revealed: false, previousId: null, type: "all", priority: "all" }; }
const states = { normal: newState(), review: newState() };
let mode = "normal";
let weakIds = [];
let playing = false;
let timer = null;
let timerVersion = 0;
const STORAGE_KEY = "hokuchiku-english-learning-v1";
let ready = false;
let lastSaved = null;
let extraSettings = {};
const speechSupported = typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";
let voices = [];
let speechToken = 0;
let activeSpeech = null;
let speechWatchdog = null;
let phaseExpired = false;
let phaseId = 0;
let lastAutoPhase = -1;
let soundActivated = false;
function speechMessage(text) { byId("speech-message").textContent = text; }
function englishVisible() { return !!currentId() && (ui.direction.value === "en-ja" || state().revealed); }
function refreshVoices() {
  try { voices = speechSynthesis.getVoices(); } catch (error) { voices = []; }
}
function stopSpeech() {
  speechToken++;
  clearTimeout(speechWatchdog); speechWatchdog = null;
  const hadSpeech = !!activeSpeech;
  activeSpeech = null;
  if (speechSupported && hadSpeech) { try { speechSynthesis.cancel(); } catch (error) { /* Continue learning. */ } }
}
function advancePhase() {
  if (!playing || !currentId() || document.hidden) return;
  if (state().revealed) move(1); else reveal();
}
function speakEnglish() {
  if (!ready || !englishVisible() || document.hidden) return;
  if (!speechSupported) { speechMessage("このブラウザでは音声読み上げを利用できません。学習は続けられます。"); return; }
  stopSpeech();
  const token = speechToken;
  const finish = (failed) => {
    if (token !== speechToken || !activeSpeech) return;
    // Invalidate queued end/error events before cancellation or progression.
    stopSpeech();
    if (failed) {
      lastAutoPhase = -1;
      speechMessage("読み上げできませんでした。再生操作または「英語を聞く」で再試行できます。学習は続けられます。");
    }
    if (phaseExpired) advancePhase();
  };
  try {
    refreshVoices();
    const utterance = new SpeechSynthesisUtterance(itemById(currentId()).english);
    utterance.lang = "en-US";
    const voice = voices.find(v => /^en[-_]US$/i.test(v.lang)) || voices.find(v => /^en(?:[-_]|$)/i.test(v.lang));
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang; }
    utterance.rate = Number(byId("speech-rate").value);
    utterance.onend = () => finish(false);
    utterance.onerror = () => finish(true);
    activeSpeech = utterance; // Keep a reference until completion.
    speechMessage("");
    speechWatchdog = setTimeout(() => finish(true), Math.min(60000, Math.max(15000, utterance.text.length * 400 / utterance.rate)));
    speechSynthesis.speak(utterance);
  } catch (error) {
    // A constructor/getVoices error may happen before activeSpeech is assigned.
    if (!activeSpeech) activeSpeech = {};
    finish(true);
  }
}
function autoSpeak() {
  if (!soundActivated || document.hidden || byId("auto-speech").value !== "on" || !englishVisible() || language() !== "english" || lastAutoPhase === phaseId) return;
  lastAutoPhase = phaseId;
  speakEnglish();
}
function leavePhase() { stopSpeech(); phaseExpired = false; phaseId++; }
if (speechSupported) {
  refreshVoices();
  speechSynthesis.addEventListener("voiceschanged", refreshVoices);
} else speechMessage("このブラウザでは音声読み上げを利用できません。学習は続けられます。");

function storageMessage(text) { byId("storage-message").textContent = text; }
function save() {
  if (!ready) return false;
  const payload = JSON.stringify({ version: 1, states, weakIds, mode, settings: {
    ...extraSettings, direction: ui.direction.value,
    englishTime: Number(ui["english-time"].value), japaneseTime: Number(ui["japanese-time"].value),
    autoSpeech: byId("auto-speech").value === "on", speechRate: Number(byId("speech-rate").value)
  } });
  if (payload === lastSaved) return true;
  try {
    localStorage.setItem(STORAGE_KEY, payload);
    lastSaved = payload;
    if (byId("storage-message").textContent.startsWith("保存できません")) storageMessage("");
    return true;
  } catch (error) {
    storageMessage("保存できません。このまま学習できますが、今回の変更は次回に引き継がれない場合があります。");
    return false;
  }
}
function validIds(value) { return Array.isArray(value) && value.every(id => typeof id === "string") && new Set(value).size === value.length; }
function validState(s) {
  return s && validIds(s.order) && validIds(s.learned) && Number.isSafeInteger(s.index) && s.index >= 0 && (s.order.length ? s.index < s.order.length : s.index === 0) && Number.isSafeInteger(s.round) && s.round >= 1 && (s.previousId === null || typeof s.previousId === "string") && ["all", "word", "phrase"].includes(s.type) && ["all", "1", "2", "3"].includes(s.priority);
}
function restore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return;
    const data = JSON.parse(raw), config = data && data.settings;
    if (!data || data.version !== 1 || !data.states || !validState(data.states.normal) || !validState(data.states.review) || !validIds(data.weakIds) || !["normal", "review"].includes(data.mode) || !config || !["en-ja", "ja-en"].includes(config.direction) || ![1,2,3,4,5].includes(config.englishTime) || ![1,2,3,4,5].includes(config.japaneseTime)) throw new Error("Invalid saved data");
    const available = new Set(questions.map(q => q.id));
    weakIds = data.weakIds.filter(id => available.has(id));
    for (const name of ["normal", "review"]) {
      const saved = data.states[name];
      const s = { ...newState(), ...saved, revealed: false };
      const allowed = eligible(s, name);
      // A data reassessment changes the next round, not saved progress in this round.
      const retained = id => available.has(id) && (name !== "review" || weakIds.includes(id));
      s.order = saved.order.filter(retained);
      s.learned = saved.learned.filter(retained);
      const next = saved.order.slice(saved.index).find(id => s.order.includes(id));
      // New IDs join the unvisited tail; retained cards keep their saved order.
      const retainedLength = s.order.length;
      s.order.push(...shuffle(allowed.filter(id => !s.order.includes(id) && !s.learned.includes(id))));
      s.index = next ? s.order.indexOf(next) : (s.order.length > retainedLength ? retainedLength : 0);
      s.previousId = available.has(saved.previousId) ? saved.previousId : null;
      states[name] = s;
    }
    mode = data.mode;
    extraSettings = { ...config };
    ui.direction.value = config.direction;
    ui["english-time"].value = String(config.englishTime);
    ui["japanese-time"].value = String(config.japaneseTime);
    byId("auto-speech").value = config.autoSpeech === true ? "on" : "off";
    byId("speech-rate").value = Number.isFinite(config.speechRate) && config.speechRate >= 0.5 && config.speechRate <= 1.5 && Math.abs(config.speechRate * 10 - Math.round(config.speechRate * 10)) < 0.001 ? String(Math.round(config.speechRate * 10) / 10) : "1";
  } catch (error) {
    storageMessage("保存データを復元できませんでした。初期状態で学習を開始します。");
  }
}
function resetData(kind) {
  if (!ready) return;
  const messages = {
    progress: "両モードの出題順・位置・周回数・学習済み・直前問題を消去します。苦手登録と設定は維持します。",
    weak: "苦手登録をすべて解除し、苦手復習の進捗を消去します。通常学習の進捗と設定は維持します。",
    settings: "出題方向・表示時間・音声設定・両モードの絞り込みを初期設定に戻します。絞り込みで対象が変わるモードの進捗は消去します。苦手登録は維持します。",
    all: "本アプリの両モードの学習進捗・苦手登録・設定をすべて消去します。他のアプリのデータには影響しません。"
  };
  if (!confirm(messages[kind] + "\n実行しますか？")) return;
  playing = false; cancelTimer(); leavePhase();
  if (kind === "all" || kind === "weak") { weakIds = []; resetMode(states.review); }
  if (kind === "all") { mode = "normal"; states.normal = newState(); states.review = newState(); }
  if (kind === "settings" || kind === "all") {
    extraSettings = {};
    byId("auto-speech").value = "off"; byId("speech-rate").value = "1";
    ui.direction.value = "en-ja"; ui["english-time"].value = "2"; ui["japanese-time"].value = "1";
    for (const name of ["normal", "review"]) {
      const s = states[name], before = eligible(s, name);
      s.type = "all"; s.priority = "all";
      const after = eligible(s, name);
      if (kind === "all" || before.length !== after.length || before.some(id => !after.includes(id))) resetMode(s);
    }
  }
  if (kind === "progress") { resetMode(states.normal); resetMode(states.review); }
  ui.mode.value = mode; ui.type.value = state().type; ui.priority.value = state().priority;
  render();
}
for (const kind of ["progress", "weak", "settings", "all"]) byId("reset-" + kind).addEventListener("click", () => resetData(kind));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden || !ready) return;
  playing = false; cancelTimer(); leavePhase(); soundActivated = false; render();
});
const state = () => states[mode];
const currentId = () => state().order[state().index];
const itemById = id => questions.find(q => q.id === id);
function eligible(s, name = mode) {
  return questions.filter(q => (s.type === "all" || q.type === s.type) && (s.priority === "all" || q.priority === Number(s.priority)) && (name !== "review" || weakIds.includes(q.id))).map(q => q.id);
}
function shuffle(ids, last) {
  const result = [...ids];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  if (result.length > 1 && result[0] === last) [result[0], result[1]] = [result[1], result[0]];
  return result;
}
function resetMode(s) {
  const name = s === states.review ? "review" : "normal";
  Object.assign(s, { order: shuffle(eligible(s, name)), index: 0, round: 1, learned: [], revealed: false, previousId: null });
}
// Membership changes are applied when leaving the displayed card, never on registration.
function syncReview() {
  const s = states.review;
  const ids = eligible(s, "review");
  const current = s.order[s.index];
  const before = s.index;
  s.order = s.order.filter(id => itemById(id) && weakIds.includes(id));
  s.order.push(...shuffle(ids.filter(id => !s.order.includes(id))));
  s.learned = s.learned.filter(id => itemById(id) && weakIds.includes(id));
  s.index = s.order.includes(current) ? s.order.indexOf(current) : Math.min(before, Math.max(0, s.order.length - 1));
  if (s.order[s.index] !== current) s.revealed = false;
}
function cancelTimer() { clearTimeout(timer); timer = null; timerVersion++; }
function language() {
  const first = ui.direction.value === "en-ja" ? "english" : "japanese";
  return state().revealed ? (first === "english" ? "japanese" : "english") : first;
}
function schedule() {
  cancelTimer();
  phaseExpired = false;
  save();
  if (!playing || !currentId()) return;
  const version = timerVersion;
  timer = setTimeout(() => {
    if (version !== timerVersion) return;
    timer = null;
    phaseExpired = true;
    if (!activeSpeech) advancePhase();
  }, Number(ui[language() + "-time"].value) * 1000);
}
function render() {
  const s = state(), item = itemById(currentId());
  for (const name of ["previous", "play", "next", "question", "weak-current"]) ui[name].disabled = !item;
  ui.play.textContent = playing ? "❚❚ 一時停止" : "▶ 再生";
  ui.play.setAttribute("aria-label", playing ? "一時停止" : "自動再生");
  ui.position.textContent = (item ? s.index + 1 : 0) + " / " + s.order.length + " 問";
  ui.stars.textContent = item ? "★".repeat(item.priority) : "";
  ui.stars.setAttribute("aria-label", item ? "重要度" + item.priority : "重要度なし");
  ui.kind.textContent = item ? (item.type === "word" ? "単語" : "熟語") : "";
  const first = ui.direction.value === "en-ja" ? "english" : "japanese";
  const second = first === "english" ? "japanese" : "english";
  ui.question.textContent = item ? item[first] : "対象の問題がありません";
  ui.question.lang = first === "english" ? "en" : "ja";
  ui.answer.textContent = item && s.revealed ? item[second] : "";
  ui.answer.lang = second === "english" ? "en" : "ja";
  ui.hint.textContent = !item ? (mode === "review" && !weakIds.length ? "通常学習で苦手な問題を登録してください" : "設定で出題条件を変更してください") : s.revealed ? "問題文と答えを確認しましょう" : "問題文をタップすると答えを表示";
  ui.status.textContent = !item ? "出題対象：0問" : playing ? "自動再生中" : "一時停止中";
  const total = s.order.length, count = s.learned.filter(id => s.order.includes(id)).length;
  const percent = total ? Math.round(count / total * 100) : 0;
  ui["progress-text"].textContent = s.round + "周目 · 学習済み " + count + " / " + total + "問 · " + percent + "％";
  ui.progress.value = percent;
  ui["weak-count"].textContent = "苦手登録：" + weakIds.length + "問";
  const registered = weakIds.includes(currentId());
  ui["weak-current"].textContent = registered ? "この問題の苦手登録を解除" : "この問題を苦手登録";
  ui["weak-current"].setAttribute("aria-pressed", String(registered));
  const previous = itemById(s.previousId);
  ui["weak-previous"].disabled = !previous || weakIds.includes(s.previousId);
  ui["weak-previous"].textContent = previous && weakIds.includes(s.previousId) ? "直前の問題は苦手登録済み" : "直前の問題を苦手登録";
  ui["previous-label"].textContent = "直前の問題：" + (previous ? previous.english : "なし");
  byId("speak").disabled = !speechSupported || !englishVisible();
  globalThis.learningPlatform?.setPlaying(playing && !!currentId());
  save();
}
function reveal() {
  const s = state(), id = currentId();
  if (!id || s.revealed) return;
  leavePhase();
  s.revealed = true;
  if (!s.learned.includes(id)) s.learned.push(id);
  render(); schedule(); autoSpeak();
}
function move(offset) {
  cancelTimer();
  leavePhase();
  const s = state(), old = currentId();
  if (!old) return;
  s.previousId = old;
  // Select the next surviving card in the existing order before pruning removals.
  const allowed = eligible(s);
  const extended = [...s.order, ...allowed.filter(id => !s.order.includes(id))];
  const candidates = offset > 0 ? extended.slice(s.index + 1) : extended.slice(0, s.index).reverse();
  const target = candidates.find(id => itemById(id) && (mode !== "review" || weakIds.includes(id)));
  if (mode === "review") syncReview();
  if (target) s.index = s.order.indexOf(target);
  else if (offset > 0 && s.order.length) {
    s.order = shuffle(allowed, old); s.index = 0; s.round++; s.learned = [];
  } else s.index = Math.max(0, s.order.length - 1);
  s.revealed = false;
  if (!s.order.length) playing = false;
  render(); schedule(); autoSpeak();
}
function filterQuestions() {
  leavePhase();
  const s = state(); s.type = ui.type.value; s.priority = ui.priority.value;
  resetMode(s);
  if (!currentId()) playing = false;
  render(); schedule(); autoSpeak();
}
function register(id, toggle) {
  if (!id) return;
  if (weakIds.includes(id)) { if (toggle) weakIds = weakIds.filter(value => value !== id); }
  else weakIds.push(id);
  // Render only: keep the active timeout and playback exactly as they were.
  render();
}
ui.question.addEventListener("click", () => { soundActivated = true; reveal(); });
ui.previous.addEventListener("click", () => { soundActivated = true; move(-1); });
ui.next.addEventListener("click", () => { soundActivated = true; move(1); });
ui.play.addEventListener("click", () => {
  if (!currentId()) return;
  soundActivated = true; playing = !playing;
  if (!playing) stopSpeech();
  render(); schedule(); if (playing) autoSpeak();
});
ui.type.addEventListener("change", filterQuestions);
ui.priority.addEventListener("change", filterQuestions);
ui.direction.addEventListener("change", () => { leavePhase(); state().revealed = false; render(); schedule(); autoSpeak(); });
for (const name of ["english-time", "japanese-time"]) ui[name].addEventListener("change", schedule);
ui["weak-current"].addEventListener("click", () => register(currentId(), true));
ui["weak-previous"].addEventListener("click", () => register(state().previousId, false));
ui.mode.addEventListener("change", () => {
  leavePhase();
  cancelTimer(); mode = ui.mode.value;
  if (mode === "review") syncReview();
  ui.type.value = state().type; ui.priority.value = state().priority;
  if (!currentId()) playing = false;
  render(); schedule(); autoSpeak();
});
byId("speak").addEventListener("click", (event) => { event.stopPropagation(); soundActivated = true; speakEnglish(); });
byId("auto-speech").addEventListener("change", () => {
  soundActivated = true;
  if (byId("auto-speech").value === "off") {
    stopSpeech(); lastAutoPhase = -1;
    if (phaseExpired) advancePhase();
  } else autoSpeak();
  save();
});
byId("speech-rate").addEventListener("change", save);

// Pointer events keep mouse controls intact and leave vertical scrolling to the browser.
const card = byId("card");
let gesture = null;
let suppressTapUntil = 0;
card.addEventListener("pointerdown", (event) => {
  if (event.pointerType !== "touch" || !event.isPrimary || event.target.closest("button:not(#question), select, summary")) { gesture = null; return; }
  gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, time: Date.now() };
});
card.addEventListener("pointercancel", () => { gesture = null; });
card.addEventListener("pointerup", (event) => {
  const start = gesture; gesture = null;
  if (!start || start.id !== event.pointerId) return;
  const dx = event.clientX - start.x, dy = event.clientY - start.y;
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || Date.now() - start.time > 1000) return;
  suppressTapUntil = Date.now() + 500;
  event.preventDefault(); soundActivated = true;
  move(dx < 0 ? 1 : -1);
});
card.addEventListener("click", (event) => {
  if (Date.now() < suppressTapUntil && event.detail !== 0) { event.preventDefault(); event.stopImmediatePropagation(); }
}, true);

async function load() {
  try {
    const response = await fetch("data/questions.json");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const ids = new Set();
    if (!Array.isArray(data) || !data.every((item) => {
      if (!item || typeof item.id !== "string" || !item.id.trim() || ids.has(item.id) || typeof item.english !== "string" || !item.english.trim() || typeof item.japanese !== "string" || !item.japanese.trim() || !["word", "phrase"].includes(item.type) || ![1, 2, 3].includes(item.priority)) return false;
      ids.add(item.id);
      return true;
    })) throw new Error("Invalid question data");
    questions = data;
    resetMode(states.normal);
    resetMode(states.review);
    restore();
    playing = false;
    ui.mode.value = mode; ui.type.value = state().type; ui.priority.value = state().priority;
    ready = true;
    for (const kind of ["progress", "weak", "settings", "all"]) byId("reset-" + kind).disabled = false;
    render();
  } catch (error) {
    cancelTimer();
    playing = false;
    ui.question.textContent = "問題を読み込めませんでした";
    ui.hint.textContent = "HTTPサーバーで起動し、data/questions.jsonを確認してください";
    ui.status.textContent = "読み込みエラー";
    console.error("問題データの読み込みに失敗しました", error);
  }
}
if (globalThis.learningPlatform) globalThis.learningPlatform.beforeUpdate = () => {
  playing = false; cancelTimer(); leavePhase(); render();
  return save();
};
load();
