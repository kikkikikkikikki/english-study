"use strict";
(() => {
  const status = document.getElementById("pwa-status");
  const wakeStatus = document.getElementById("wake-status");
  const updateButton = document.getElementById("apply-update");
  let desired = false, generation = 0, pending = false, sentinel = null;
  let releasing = Promise.resolve();
  let registration = null, applying = false, reloading = false;
  const platform = globalThis.learningPlatform = { setPlaying, beforeUpdate: null };

  function releaseLock(lock) {
    releasing = releasing.then(() => lock.release()).catch(() => { wakeStatus.textContent = "消灯防止を解除できませんでした。画面を閉じてください。"; });
    return releasing;
  }
  function setPlaying(value) {
    value = !!value && !document.hidden;
    if (desired === value) return;
    desired = value; generation++;
    if (!desired) {
      wakeStatus.textContent = "";
      const old = sentinel; sentinel = null;
      if (old) void releaseLock(old);
    } else void requestLock();
  }
  async function requestLock() {
    if (!desired || pending || sentinel || document.hidden) return;
    if (!navigator.wakeLock?.request) { wakeStatus.textContent = "この環境では画面の消灯防止を利用できません。"; return; }
    pending = true;
    const requestGeneration = generation;
    try {
      await releasing;
      if (!desired || document.hidden || requestGeneration !== generation) return;
      const lock = await navigator.wakeLock.request("screen");
      if (!desired || document.hidden || requestGeneration !== generation) { await releaseLock(lock); return; }
      sentinel = lock;
      lock.addEventListener("release", () => {
        if (sentinel !== lock) return;
        sentinel = null;
        wakeStatus.textContent = desired ? "画面の消灯防止が解除されました。必要なら一時停止後に再生してください。" : "";
      });
      if (lock.released) { sentinel = null; wakeStatus.textContent = "画面の消灯防止は解除されています。"; }
      else wakeStatus.textContent = "画面の消灯防止：有効";
    } catch (error) {
      if (desired && requestGeneration === generation) wakeStatus.textContent = "画面の消灯防止を利用できません。学習は続けられます。";
    } finally {
      pending = false;
      if (desired && requestGeneration !== generation) void requestLock();
    }
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) setPlaying(false); });
  globalThis.addEventListener("pagehide", () => setPlaying(false));

  if (!("serviceWorker" in navigator) || !globalThis.isSecureContext) {
    status.textContent = "この環境ではオフライン準備を利用できません。HTTPSまたは127.0.0.1で開いてください。";
    return;
  }
  function offerUpdate() {
    if (!registration?.waiting) return;
    status.textContent = "新しいバージョンがあります。学習を停止して更新できます。";
    updateButton.hidden = false;
  }
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // No unsolicited reload: only a successful, user-requested update reloads this page.
    if (applying && !reloading) { reloading = true; location.reload(); }
  });
  navigator.serviceWorker.addEventListener("message", event => {
    if (event.data?.type === "RELEASE_ACTIVE") {
      if (applying && !reloading) { reloading = true; location.reload(); }
      return;
    }
    if (event.data?.type !== "UPDATE_BLOCKED") return;
    applying = false; updateButton.disabled = false;
    status.textContent = event.data.text;
  });
  updateButton.addEventListener("click", async () => {
    if (!registration?.waiting || applying) return;
    if (!platform.beforeUpdate || !platform.beforeUpdate()) {
      status.textContent = "学習状態を保存できないため更新を中止しました。保存に関する案内を確認してください。";
      return;
    }
    applying = true; updateButton.disabled = true;
    status.textContent = "学習状態を保存しました。更新しています…";
    registration.waiting.postMessage({ type: "APPLY_UPDATE" });
  });
  async function register() {
    try {
      registration = await navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" });
      if (registration.active) status.textContent = "オフライン学習の準備ができています。";
      else status.textContent = "オフライン学習の準備中です…";
      offerUpdate();
      function watch(worker) {
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed") {
            if (registration.active) offerUpdate();
            else status.textContent = "オフライン学習の準備ができています。";
          } else if (worker.state === "redundant") {
            status.textContent = registration.active ? "更新ファイルの取得に失敗しました。以前の準備済みファイルは維持されています。オンラインで再度開いてください。" : "オフライン用ファイルの取得に失敗しました。オンラインで再度開いて準備してください。";
          }
        });
      }
      watch(registration.installing);
      registration.addEventListener("updatefound", () => watch(registration.installing));
      // Also cover an update found just before state listeners were attached.
      offerUpdate();
    } catch (error) { status.textContent = "オフライン準備に失敗しました。通常の学習は続けられます。オンラインで再度開いてください。"; }
  }
  void register();
})();
