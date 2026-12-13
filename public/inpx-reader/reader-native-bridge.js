(function () {
  'use strict';

  /** Reader dictionary lookup (window.__rt from the generated index*.html); the key itself outside the reader page. */
  const rtx = (key, params) => (typeof window.__rt === 'function' ? window.__rt(key, params) : key);

  const pendingNative = new Map();
  let nativeReady = false;

  function postNative(method, data) {
    return new Promise((resolve, reject) => {
      const id = `n_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      pendingNative.set(id, { resolve, reject });
      window.parent.postMessage({ type: 'inpx-native-call', id, method, data }, '*');
      setTimeout(() => {
        if (pendingNative.has(id)) {
          pendingNative.delete(id);
          reject(new Error('Native call timeout'));
        }
      }, 15000);
    });
  }

  const nativeApi = {
    setBrightness(level) {
      return postNative('setBrightness', { level }).then((ret) => {
        try {
          if (ret && (ret.onyx === false || ret.onyxError)) {
            console.warn('[inpx] setBrightness', ret);
          }
        } catch (_) { /* */ }
        return ret;
      });
    },
    getBrightness() {
      return postNative('getBrightness', {}).then((ret) => {
        try {
          if (ret && (ret.onyx === false || ret.onyxError)) {
            console.warn('[inpx] getBrightness', ret);
          }
        } catch (_) { /* */ }
        return ret;
      });
    },
    getFrontLightState() {
      return postNative('getFrontLightState', {});
    },
    adjustFrontLight(opts) {
      return postNative('adjustFrontLight', opts || {});
    },
    setFrontLightRaw(opts) {
      return postNative('setFrontLightRaw', opts || {});
    },
    setWarmth(level) {
      return postNative('setWarmth', { level });
    },
    setLightSwipe(opts) {
      return postNative('setLightSwipe', opts || {});
    },
    refreshEinkScreen() {
      return postNative('refreshEinkScreen', {});
    },
    getWarmth() {
      return postNative('getWarmth', {});
    },
    getVoices() {
      return postNative('getVoices', {});
    },
    speak(opts) {
      return postNative('speak', opts);
    },
    stopTts(options) {
      return postNative('stopTts', options || {});
    },
    pauseTts() {
      return postNative('pauseTts', {});
    },
    resumeTts() {
      return postNative('resumeTts', {});
    },
    getTtsState() {
      return postNative('getTtsState', {});
    },
    openTtsBackgroundSettings() {
      return postNative('openTtsBackgroundSettings', {});
    },
    updateTtsMediaSession(opts) {
      return postNative('updateTtsMediaSession', opts || {});
    },
    /** level = { threshold, spanMs } из TTS_MOTION_LEVELS (чувствительность таймера сна). */
    setMotionWatch(enabled, level) {
      const data = { enabled: Boolean(enabled) };
      if (level && Number.isFinite(Number(level.threshold))) data.threshold = Number(level.threshold);
      if (level && Number.isFinite(Number(level.spanMs))) data.spanMs = Math.round(Number(level.spanMs));
      return postNative('setMotionWatch', data);
    },
  };

  function installNativeBridge() {
    if (window.__INPX_NATIVE) return;
    window.__INPX_NATIVE = nativeApi;
  }

  if (window.__READER_APP) {
    installNativeBridge();
  } else {
    const waitForApp = setInterval(() => {
      if (!window.__READER_APP) return;
      clearInterval(waitForApp);
      installNativeBridge();
    }, 0);
    setTimeout(() => clearInterval(waitForApp), 5000);
  }

  class NativeUtterance {
    constructor(text) {
      this.text = String(text || '');
      this.lang = '';
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
      this.voice = null;
      this.onstart = null;
      this.onend = null;
      this.onerror = null;
      this.onboundary = null;
      this._id = `u_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    }
  }

  /**
   * Utterances handed to the native engine, in order (SpeechSynthesis queue semantics): the reader
   * queues the next sentence while the current one plays (`queue: true` → TextToSpeech.QUEUE_ADD),
   * so the engine starts it without a gap. Events are matched by utteranceId.
   */
  const queue = new Map();
  let paused = false;
  let voicesCache = [];

  /** Заново спросить натив: подтянет системный TTS, если его сменили в настройках телефона. */
  function loadVoices() {
    return nativeApi.getVoices().then((res) => {
      const list = Array.isArray(res?.voices) ? res.voices : [];
      voicesCache = list.map((v) => ({
        name: v.name,
        lang: v.lang,
        voiceURI: v.uri || v.name,
        localService: v.localService !== false,
        default: Boolean(v.default),
      }));
      window.dispatchEvent(new Event('voiceschanged'));
      return voicesCache.slice();
    }).catch(() => voicesCache.slice());
  }

  window.__INPX_RELOAD_TTS_VOICES = loadVoices;

  function finishUtterance(id, err) {
    const u = queue.get(id);
    if (!u) return;
    queue.delete(id);
    if (!queue.size) paused = false;
    if (err) {
      if (typeof u.onerror === 'function') u.onerror({ error: err });
    } else if (typeof u.onend === 'function') {
      u.onend();
    }
    // Voice previews have no player session to publish an explicit Stop.
    if (!queue.size && !document.body.classList.contains('reader-tts-active')) {
      nativeApi.stopTts().catch(() => {});
    }
  }

  const nativeSynth = {
    get speaking() {
      return queue.size > 0;
    },
    get pending() {
      return queue.size > 1;
    },
    get paused() {
      return paused;
    },
    speak(utterance) {
      if (!utterance || !utterance.text) return;
      const add = queue.size > 0;
      queue.set(utterance._id, utterance);
      if (!add) paused = false;
      nativeApi.speak({
        text: utterance.text,
        utteranceId: utterance._id,
        rate: utterance.rate || 1,
        pitch: utterance.pitch || 1,
        lang: utterance.lang || '',
        volume: Number.isFinite(Number(utterance.volume)) ? Number(utterance.volume) : 1,
        voice: utterance.voice?.voiceURI || utterance.voice?.name || '',
        queue: add,
      }).catch((err) => finishUtterance(utterance._id, err));
    },
    cancel() {
      queue.clear();
      paused = false;
      nativeApi.stopTts({ keepSession: document.body.classList.contains('reader-tts-active') }).catch(() => {});
    },
    /** TtsPlaybackManager pauses the whole queue and replays it on resume. */
    pause() {
      if (!queue.size) return;
      paused = true;
      for (const u of queue.values()) u._started = false;
      nativeApi.pauseTts().catch(() => {});
    },
    resume() {
      if (!queue.size) return;
      paused = false;
      nativeApi.resumeTts().catch(() => {});
    },
    getVoices() {
      return voicesCache.slice();
    },
    addEventListener(type, handler) {
      if (type === 'voiceschanged') {
        window.addEventListener('voiceschanged', handler);
      }
    },
  };

  function installNativeTts() {
    if (window.__INPX_NATIVE_TTS_INSTALLED) return;
    window.__INPX_NATIVE_TTS_INSTALLED = true;
    window.__INPX_USE_NATIVE_TTS = true;
    window.speechSynthesis = nativeSynth;
    window.SpeechSynthesisUtterance = NativeUtterance;
    loadVoices();
  }

  window.addEventListener('inpx-native-tts-start', (e) => {
    const u = queue.get(e.detail?.utteranceId);
    if (!u || u._started) return;
    u._started = true;
    paused = false;
    if (typeof u.onstart === 'function') u.onstart();
  });

  window.addEventListener('inpx-native-tts-end', (e) => {
    finishUtterance(e.detail?.utteranceId, null);
  });

  /** UtteranceProgressListener.onRangeStart (Android 8+) → SpeechSynthesis «boundary» для подсветки слова. */
  window.addEventListener('inpx-native-tts-range', (e) => {
    const d = e.detail || {};
    const u = queue.get(d.utteranceId);
    if (!u) return;
    const start = Number(d.start);
    const end = Number(d.end);
    if (!Number.isFinite(start) || typeof u.onboundary !== 'function') return;
    u.onboundary({
      name: 'word',
      charIndex: start,
      charLength: Number.isFinite(end) && end > start ? end - start : 0,
    });
  });

  window.addEventListener('inpx-native-tts-error', (e) => {
    finishUtterance(e.detail?.utteranceId, 'native-tts-error');
  });

  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    if (e.data?.type === 'inpx-native-event' && e.data.event === 'ttsEnd') {
      window.dispatchEvent(new CustomEvent('inpx-native-tts-end', { detail: e.data.data }));
    }
    if (e.data?.type === 'inpx-native-event' && e.data.event === 'ttsStart') {
      window.dispatchEvent(new CustomEvent('inpx-native-tts-start', { detail: e.data.data }));
    }
    if (e.data?.type === 'inpx-native-event' && e.data.event === 'ttsMotion') {
      window.dispatchEvent(new CustomEvent('inpx-native-motion'));
    }
    if (e.data?.type === 'inpx-native-event' && e.data.event === 'ttsRange') {
      window.dispatchEvent(new CustomEvent('inpx-native-tts-range', { detail: e.data.data }));
    }
    if (e.data?.type === 'inpx-native-event' && e.data.event === 'ttsError') {
      window.dispatchEvent(new CustomEvent('inpx-native-tts-error', { detail: e.data.data }));
    }
    if (e.data?.type === 'inpx-native-event' && e.data.event === 'ttsMediaAction') {
      if (e.data.data?.action === 'pause') {
        paused = queue.size > 0;
        for (const utterance of queue.values()) utterance._started = false;
      } else if (e.data.data?.action === 'stop') {
        queue.clear();
        paused = false;
      }
      window.dispatchEvent(new CustomEvent('inpx-native-tts-media-action', { detail: e.data.data }));
    }
    /* Итог нативного свайпа подсветки: без него слайдеры и localStorage остаются
       со старым значением и следующее касание слайдера отбрасывает свет назад. */
    if (e.data?.type === 'inpx-native-event' && e.data.event === 'frontLight') {
      window.dispatchEvent(new CustomEvent('inpx-native-front-light', { detail: e.data.data }));
    }
  });

  function applyLightStateFromBridge(res, slider, val) {
    const level = Number(res?.brightness ?? res?.level);
    if (!Number.isFinite(level)) return false;
    const steps = Number(res?.brightnessSteps);
    if (slider && Number.isFinite(steps) && steps > 1) {
      slider.step = String(1 / (steps - 1));
    }
    const dragging = slider && (document.activeElement === slider || slider.matches(':active'));
    if (slider && !dragging) slider.value = String(level);
    if (val && !dragging) {
      val.textContent = `${Math.round(level * 100)}%`;
    }
    return true;
  }

  /**
   * На e-ink (Onyx) контролы подсветки в настройках не нужны: живой драг ползунка
   * ломает системный оверлей BOOX, а свайп у краёв уже работает. Оставляем подсказку.
   * На телефоне — обычный слайдер яркости экрана.
   */
  function injectBrightnessControl() {
    if (document.getElementById('rs-frontlight-hint') || document.getElementById('rs-brightness')) return;
    const slot = document.getElementById('rs-brightness-slot');
    const anchor = slot || document.getElementById('rs-tts-rate')?.closest('.rs-group');
    if (!anchor) return;

    const group = document.createElement('div');
    group.className = 'rs-group';
    const eink = window.__READER_APP_EINK === 1 || window.__READER_APP_EINK === true;

    if (eink) {
      group.id = 'rs-frontlight-hint';
      group.innerHTML =
        '<div class="rs-label">' + rtx('app.frontLight') + '</div>' +
        '<div class="rs-hint">' + rtx('app.frontLightHint') + '</div>';
      if (slot) slot.appendChild(group);
      else anchor.parentNode.insertBefore(group, anchor);
      return;
    }

    group.innerHTML =
      '<div class="rs-label">' + rtx('app.screenBrightness') + '</div>' +
      '<div class="rs-slider">' +
      '<input type="range" id="rs-brightness" name="readerBrightness" min="0.05" max="1" step="0.01" aria-label="' + rtx('app.brightness') + '">' +
      '<span class="rs-val" id="rs-brightness-val">—</span>' +
      '</div>' +
      '<div class="rs-hint">' + rtx('app.brightnessHint') + '</div>';

    if (slot) slot.appendChild(group);
    else anchor.parentNode.insertBefore(group, anchor);

    const slider = document.getElementById('rs-brightness');
    const val = document.getElementById('rs-brightness-val');
    if (!slider) return;
    try {
      window.__INPX_GUARD_RANGE_SLIDER?.(slider);
    } catch { /* */ }

    let settings = {};
    try {
      settings = JSON.parse(localStorage.getItem('reader-settings') || '{}');
    } catch { /* */ }

    const syncFromDevice = () => {
      const api = nativeApi.getFrontLightState || nativeApi.getBrightness;
      api.call(nativeApi).then((res) => {
        applyLightStateFromBridge(res, slider, val);
        if (Number.isFinite(Number(res?.brightness))) {
          try {
            settings.brightness = Number(res.brightness);
            localStorage.setItem('reader-settings', JSON.stringify(settings));
          } catch { /* */ }
        }
      }).catch(() => {});
    };
    syncFromDevice();

    const applyBr = (level, persist) => {
      if (typeof window.__INPX_SET_BRIGHTNESS === 'function') {
        window.__INPX_SET_BRIGHTNESS(level, { persist });
        return;
      }
      settings.brightness = level;
      localStorage.setItem('reader-settings', JSON.stringify(settings));
      nativeApi.setBrightness(level).then((res) => {
        applyLightStateFromBridge(res, slider, val);
      }).catch(() => {
        if (val) val.textContent = `${Math.round(level * 100)}%`;
      });
    };
    slider.addEventListener('input', () => applyBr(Number(slider.value), false));
    slider.addEventListener('change', () => applyBr(Number(slider.value), true));
  }

  function bootNativeUi() {
    // Только UI + чтение с устройства. Не форсируем localStorage → железу при старте.
    injectBrightnessControl();
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    if (e.data?.type === 'inpx-native-ready') {
      nativeReady = Boolean(e.data.ready);
      if (nativeReady) {
        installNativeTts();
        bootNativeUi();
      }
      return;
    }
        if (e.data?.type === 'inpx-native-response' && e.data.id) {
      const pending = pendingNative.get(e.data.id);
      if (!pending) return;
      pendingNative.delete(e.data.id);
      if (e.data.error) pending.reject(new Error(e.data.error));
      else pending.resolve(e.data.result);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (nativeReady) bootNativeUi();
    });
  } else if (nativeReady) {
    bootNativeUi();
  }

  const settingsObserver = new MutationObserver(() => {
    if (nativeReady) injectBrightnessControl();
  });
  settingsObserver.observe(document.documentElement, { childList: true, subtree: true });
})();
