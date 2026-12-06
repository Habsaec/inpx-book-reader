// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReaderTts, normalizeTtsSettings } from '../../../public/inpx-reader/reader-shared/reader-tts.js';

describe('read aloud player', () => {
  let controller: ReturnType<typeof createReaderTts>;
  let spoken: SpeechSynthesisUtterance[];
  let settings: ReturnType<typeof normalizeTtsSettings>;
  let saveSettings: ReturnType<typeof vi.fn<() => void>>;
  let toast: ReturnType<typeof vi.fn<(message: string) => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="reader-tts-dock"></div><div id="rs-tts-mount"></div>';
    spoken = [];
    settings = normalizeTtsSettings({});
    saveSettings = vi.fn<() => void>();
    toast = vi.fn<(message: string) => void>();
    class Utterance { constructor(public text: string) {} }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    vi.stubGlobal('speechSynthesis', {
      speak: (u: SpeechSynthesisUtterance) => spoken.push(u),
      cancel: vi.fn(),
      getVoices: () => [
        { name: 'ru-ru-x-ruf-local', voiceURI: 'local', lang: 'ru-RU', localService: true },
        { name: 'Online voice', voiceURI: 'network', lang: 'ru-RU', localService: false },
      ],
      addEventListener: vi.fn(),
    });
    const view = {
      renderer: { getContents: () => [{ doc: document, index: 0 }] },
      language: { canonical: 'ru-RU' },
      initTTS: vi.fn(),
      tts: {
        start: () => '<speak><mark name="0"/>Первая фраза.<mark name="1"/>Вторая фраза.</speak>',
        next: () => null,
        setMark: vi.fn(),
      },
      addEventListener: vi.fn(),
    };
    controller = createReaderTts({
      getSettings: () => settings,
      saveSettings,
      getView: () => view,
      toast,
      locale: () => 'ru',
      ensureVoices: () => Promise.resolve(),
    });
  });

  afterEach(() => {
    controller?.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('changes and persists the voice from the player and keeps settings in sync', async () => {
    const select = document.getElementById('rtts-dock-voice') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.options.length).toBe(3);
    select.value = 'local';
    select.dispatchEvent(new Event('change'));
    expect(settings.ttsVoice).toBe('local');
    expect(saveSettings).toHaveBeenCalled();
    expect((document.getElementById('rs-tts-voice') as HTMLSelectElement).value).toBe('local');
    await controller.start();
    expect(spoken[0].voice?.voiceURI).toBe('local');
  });

  it('keeps the dock voice row collapsed until the voice toggle is clicked', () => {
    const voiceRow = document.querySelector('.rtts-dock-voice') as HTMLElement | null;
    const toggle = document.querySelector('[data-rtts="voiceToggle"]') as HTMLButtonElement | null;
    expect(voiceRow?.hidden).toBe(true);
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    toggle?.click();
    expect(voiceRow?.hidden).toBe(false);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  });

  it('pauses at a failed sentence instead of silently skipping unread text', async () => {
    await controller.start();
    const first = spoken[0];
    first.onerror?.({ error: 'synthesis-failed' } as SpeechSynthesisErrorEvent);
    expect(controller.isPaused()).toBe(true);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('голос'));
    controller.resume();
    await vi.advanceTimersByTimeAsync(120);
    expect(spoken.at(-2)?.text).toBe('Первая фраза.');
  });

  it('does not skip the current sentence if preparing the next voice request fails', async () => {
    await controller.start();
    spoken[1].onerror?.({ error: 'synthesis-failed' } as SpeechSynthesisErrorEvent);
    expect(controller.isPaused()).toBe(true);
    controller.resume();
    await vi.advanceTimersByTimeAsync(120);
    expect(spoken.at(-2)?.text).toBe('Первая фраза.');
  });
});
