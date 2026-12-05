// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReaderTts, normalizeTtsSettings } from '../../../public/inpx-reader/reader-shared/reader-tts.js';

const TWO_SENTENCES = '<speak><mark name="0"/>Первая фраза.<mark name="1"/>Вторая фраза.</speak>';

function createView(sections: string[]) {
  let index = 0;
  let ssml = sections[0];
  const makeTts = () => ({
    start: () => ssml,
    next: () => null,
    prev: () => null,
    setMark: vi.fn(),
  });
  const view = {
    renderer: {
      getContents: () => [{ doc: document, index }],
      nextSection: vi.fn(async () => {
        index = Math.min(index + 1, sections.length - 1);
        ssml = sections[index];
      }),
    },
    language: { canonical: 'ru-RU' },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    initTTS: vi.fn(async () => {}),
    tts: makeTts() as any,
  };
  (view.initTTS as any).mockImplementation(async () => { view.tts = makeTts(); });
  return view;
}

describe('read aloud transport', () => {
  let controller: ReturnType<typeof createReaderTts> | null;
  let spoken: SpeechSynthesisUtterance[];
  let settings: ReturnType<typeof normalizeTtsSettings>;
  let toast: ReturnType<typeof vi.fn<(message: string) => void>>;
  let cancel: ReturnType<typeof vi.fn<() => void>>;
  let ensureVoices: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let view: ReturnType<typeof createView>;

  const mount = (sections: string[]) => {
    view = createView(sections);
    controller = createReaderTts({
      getSettings: () => settings,
      saveSettings: vi.fn(),
      getView: () => view,
      toast,
      locale: () => 'ru',
      ensureVoices,
    });
  };

  const texts = () => spoken.map((u) => u.text);

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="reader-tts-dock"></div><div id="rs-tts-mount"></div>';
    spoken = [];
    settings = normalizeTtsSettings({});
    toast = vi.fn<(message: string) => void>();
    cancel = vi.fn<() => void>();
    ensureVoices = vi.fn<() => Promise<void>>(() => Promise.resolve());
    class Utterance { constructor(public text: string) {} }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    vi.stubGlobal('speechSynthesis', {
      speak: (u: SpeechSynthesisUtterance) => spoken.push(u),
      cancel,
      getVoices: () => [{ name: 'ru-ru-x-ruf-local', voiceURI: 'local', lang: 'ru-RU', localService: true }],
      addEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    controller?.stop();
    controller = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('starts one phrase chain when «Озвучка» is tapped twice while voices load', async () => {
    mount([TWO_SENTENCES]);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    ensureVoices.mockImplementation(() => gate);
    const first = controller!.start();
    const second = controller!.start();
    release();
    await Promise.all([first, second]);
    await vi.advanceTimersByTimeAsync(150);
    expect(texts()).toEqual(['Первая фраза.', 'Вторая фраза.']);
    expect(controller!.isActive()).toBe(true);
  });

  it('repeats a phrase the engine swallowed instead of freezing', async () => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(150);
    expect(texts()).toEqual(['Первая фраза.', 'Вторая фраза.']);
    // The engine never fired onstart/onend: the phrase is not playing.
    await vi.advanceTimersByTimeAsync(4000);
    expect(texts()).toEqual(['Первая фраза.', 'Вторая фраза.', 'Первая фраза.', 'Вторая фраза.']);
    expect(controller!.isActive()).toBe(true);
    expect(controller!.isPaused()).toBe(false);
  });

  it('pauses with the speech-error message when the engine keeps losing phrases', async () => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(controller!.isPaused()).toBe(true);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Не удалось прочитать фразу'));
  });

  it('does not cancel the current phrase when «назад» is pressed at the start of a chapter', async () => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(150);
    const cancelsBefore = cancel.mock.calls.length;
    controller!.prevSentence();
    expect(cancel.mock.calls.length).toBe(cancelsBefore);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('начало главы'));
  });

  it('opens exactly one next section when «дальше» is tapped repeatedly at the chapter end', async () => {
    mount(['<speak><mark name="0"/>Последняя фраза главы.</speak>', '<speak><mark name="0"/>Начало следующей.</speak>']);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(150);
    for (let i = 0; i < 4; i++) controller!.nextSentence();
    await vi.advanceTimersByTimeAsync(3000);
    expect(view.renderer.nextSection).toHaveBeenCalledTimes(1);
    expect(controller!.isActive()).toBe(true);
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('Книга дочитана'));
    expect(texts()).toContain('Начало следующей.');
  });
});
