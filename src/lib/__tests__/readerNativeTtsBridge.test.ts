// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('keeps the native session for sentence changes, ends an idle preview and explicitly stops outside the player', () => {
  vi.useFakeTimers();
  const calls: Array<{ method: string; data: { keepSession?: boolean } }> = [];
  vi.spyOn(window, 'postMessage').mockImplementation((message) => {
    if (message?.type === 'inpx-native-call') calls.push(message);
  });
  const nativeWindow = window as any;
  nativeWindow.__READER_APP = 1;
  const source = readFileSync(resolve('public/inpx-reader/reader-native-bridge.js'), 'utf8');
  new Function(source)();
  window.dispatchEvent(new MessageEvent('message', {
    source: window,
    data: { type: 'inpx-native-ready', ready: true },
  }));
  const synth = nativeWindow.speechSynthesis;
  document.body.classList.add('reader-tts-active');
  synth.speak(new nativeWindow.SpeechSynthesisUtterance('Current sentence.'));
  synth.cancel();
  expect(calls.at(-1)).toMatchObject({ method: 'stopTts', data: { keepSession: true } });

  document.body.classList.remove('reader-tts-active');
  synth.cancel();
  expect(calls.at(-1)).toMatchObject({ method: 'stopTts', data: { keepSession: false } });

  const preview = new nativeWindow.SpeechSynthesisUtterance('Voice preview.');
  synth.speak(preview);
  window.dispatchEvent(new CustomEvent('inpx-native-tts-end', { detail: { utteranceId: preview._id } }));
  expect(calls.at(-1)).toEqual(expect.objectContaining({ method: 'stopTts', data: {} }));

  // Duplicate ttsStart delivery (notifyListeners + evaluateJavascript) invokes onstart once,
  // and resets after pause() so resume fires onstart again.
  const u = new nativeWindow.SpeechSynthesisUtterance('Dedup test.');
  const onstart = vi.fn();
  u.onstart = onstart;
  document.body.classList.add('reader-tts-active');
  synth.speak(u);
  window.dispatchEvent(new CustomEvent('inpx-native-tts-start', { detail: { utteranceId: u._id } }));
  window.dispatchEvent(new CustomEvent('inpx-native-tts-start', { detail: { utteranceId: u._id } }));
  expect(onstart).toHaveBeenCalledTimes(1);
  synth.pause();
  synth.resume();
  window.dispatchEvent(new CustomEvent('inpx-native-tts-start', { detail: { utteranceId: u._id } }));
  expect(onstart).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new CustomEvent('inpx-native-tts-end', { detail: { utteranceId: u._id } }));
});
