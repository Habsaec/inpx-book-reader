// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReaderTts, normalizeTtsSettings } from '../../../public/inpx-reader/reader-shared/reader-tts.js';

const TWO_SENTENCES = '<speak><mark name="0"/>Первая фраза.<mark name="1"/>Вторая фраза.</speak>';

function createView(sections: (string | string[])[]) {
  let index = 0;
  const makeTts = () => {
    const section = sections[index];
    const blocks = typeof section === 'string' ? [section] : section;
    let block = 0;
    return {
      start: () => blocks[0],
      next: () => block + 1 < blocks.length ? blocks[++block] : null,
      prev: () => block > 0 ? blocks[--block] : null,
      setMark: vi.fn(),
    };
  };
  const view = {
    renderer: {
      getContents: () => [{ doc: document, index }],
      nextSection: vi.fn(async () => {
        index = Math.min(index + 1, sections.length - 1);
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

  const mount = (sections: (string | string[])[]) => {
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

  it('gives a queued phrase time to start after the previous phrase ends', async () => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    spoken[0].onstart?.(new Event('start') as SpeechSynthesisEvent);
    await vi.advanceTimersByTimeAsync(2950);
    spoken[0].onend?.(new Event('end') as SpeechSynthesisEvent);
    const cancelsBefore = cancel.mock.calls.length;

    await vi.advanceTimersByTimeAsync(100);
    expect(cancel).toHaveBeenCalledTimes(cancelsBefore);
    expect(texts()).toEqual(['Первая фраза.', 'Вторая фраза.']);

    // The second phrase still has not started: recover it once its own wait expires.
    await vi.advanceTimersByTimeAsync(3200);
    expect(texts()).toEqual(['Первая фраза.', 'Вторая фраза.', 'Вторая фраза.']);
  });

  it('pauses with the speech-error message when the engine keeps losing phrases', async () => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(controller!.isPaused()).toBe(true);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Не удалось прочитать фразу'));
  });

  it.each(['resume', 'restart'] as const)('gives the player fresh retries after %s', async (action) => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(controller!.isPaused()).toBe(true);
    const alertsBefore = toast.mock.calls.length;
    const utterancesBefore = spoken.length;

    if (action === 'resume') controller!.resume();
    else await controller!.start();
    await vi.advanceTimersByTimeAsync(3500);

    expect(controller!.isPaused()).toBe(false);
    expect(toast).toHaveBeenCalledTimes(alertsBefore);
    expect(texts().slice(utterancesBefore)).toEqual([
      'Первая фраза.', 'Вторая фраза.', 'Первая фраза.', 'Вторая фраза.',
    ]);
  });

  it('does not cancel the current phrase when «назад» is pressed at the start of a chapter', async () => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(150);
    const cancelsBefore = cancel.mock.calls.length;
    controller!.prevSentence();
    controller!.prevParagraph();
    controller!.prevSentence();
    expect(cancel.mock.calls.length).toBe(cancelsBefore);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('начало главы'));
  });

  it('coalesces rapid backward sentence skips across paragraphs', async () => {
    mount([[TWO_SENTENCES, '<speak><mark name="0"/>Третья фраза.</speak>']]);
    await controller!.start();
    controller!.nextParagraph();
    await vi.advanceTimersByTimeAsync(150);
    expect(texts()).toContain('Третья фраза.');
    const before = spoken.length;

    controller!.prevSentence();
    controller!.prevSentence();
    await vi.advanceTimersByTimeAsync(150);
    expect(texts().slice(before)).toEqual(['Первая фраза.', 'Вторая фраза.']);
  });

  it('rewinds paragraphs while paused and starts at the selected paragraph on play', async () => {
    mount([[TWO_SENTENCES, '<speak><mark name="0"/>Второй абзац.</speak>', '<speak><mark name="0"/>Третий абзац.</speak>']]);
    await controller!.start();
    controller!.nextParagraph();
    controller!.nextParagraph();
    await vi.advanceTimersByTimeAsync(150);
    expect(texts().at(-1)).toBe('Третий абзац.');

    controller!.pause();
    const before = spoken.length;
    controller!.prevParagraph();
    controller!.prevParagraph();
    await vi.advanceTimersByTimeAsync(350);
    expect(controller!.isPaused()).toBe(true);
    expect(spoken).toHaveLength(before);

    controller!.resume();
    await vi.advanceTimersByTimeAsync(150);
    expect(texts().slice(before)).toEqual(['Первая фраза.', 'Вторая фраза.']);
  });

  it('uses the last play or pause command when a phrase is waiting after a skip', async () => {
    mount([TWO_SENTENCES]);
    await controller!.start();
    const before = spoken.length;
    controller!.nextSentence();
    controller!.pause();
    controller!.resume();
    controller!.pause();
    await vi.advanceTimersByTimeAsync(250);
    expect(controller!.isPaused()).toBe(true);
    expect(spoken).toHaveLength(before);

    controller!.resume();
    await vi.advanceTimersByTimeAsync(150);
    expect(texts().slice(before)).toEqual(['Вторая фраза.']);
  });

  it('keeps the active chapter transition when Back is pressed repeatedly during loading', async () => {
    mount([TWO_SENTENCES, '<speak><mark name="0"/>Начало следующей главы.</speak>']);
    await controller!.start();
    controller!.nextSentence();
    await vi.advanceTimersByTimeAsync(150);
    const before = spoken.length;

    controller!.nextSentence();
    controller!.prevSentence();
    controller!.prevParagraph();
    await vi.advanceTimersByTimeAsync(250);
    expect(spoken).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1350);
    expect(view.renderer.nextSection).toHaveBeenCalledTimes(1);
    expect(texts().slice(before)).toEqual(['Начало следующей главы.']);
  });

  it('resumes in the new chapter after pause and play during loading', async () => {
    mount([TWO_SENTENCES, '<speak><mark name="0"/>Начало следующей главы.</speak>']);
    await controller!.start();
    controller!.nextSentence();
    await vi.advanceTimersByTimeAsync(150);
    const before = spoken.length;

    controller!.nextSentence();
    controller!.pause();
    await vi.advanceTimersByTimeAsync(500);
    controller!.resume();
    await vi.advanceTimersByTimeAsync(250);
    expect(spoken).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(850);
    expect(controller!.isPaused()).toBe(false);
    expect(texts().slice(before)).toEqual(['Начало следующей главы.']);
  });

  it('can select the next chapter while paused without starting speech', async () => {
    mount(['<speak><mark name="0"/>Конец первой главы.</speak>', '<speak><mark name="0"/>Начало второй главы.</speak>']);
    await controller!.start();
    controller!.pause();
    controller!.nextSentence();
    await vi.advanceTimersByTimeAsync(1600);

    expect(view.renderer.nextSection).toHaveBeenCalledTimes(1);
    expect(controller!.isPaused()).toBe(true);
    expect(texts()).toEqual(['Конец первой главы.']);
    controller!.resume();
    await vi.advanceTimersByTimeAsync(150);
    expect(texts()).toEqual(['Конец первой главы.', 'Начало второй главы.']);
  });

  it('keeps the new position when an older chapter transition settles after stop and restart', async () => {
    mount([
      TWO_SENTENCES,
      '<speak><mark name="0"/>Начало второй главы.<mark name="1"/>Конец второй главы.</speak>',
      '<speak><mark name="0"/>Начало третьей главы.</speak>',
    ]);
    await controller!.start();
    controller!.nextSentence();
    controller!.nextSentence();
    controller!.stop();

    await controller!.start();
    controller!.nextSentence();
    await vi.advanceTimersByTimeAsync(1600);
    controller!.nextSentence();
    await vi.advanceTimersByTimeAsync(1600);

    expect(view.renderer.nextSection).toHaveBeenCalledTimes(2);
    expect(texts().at(-1)).toBe('Начало третьей главы.');
  });

  it('applies mixed skips received during a chapter load in order', async () => {
    mount(['<speak><mark name="0"/>Последняя фраза главы.</speak>', [
      '<speak><mark name="0"/>Начало следующей.</speak>',
      TWO_SENTENCES,
      '<speak><mark name="0"/>Следующий абзац.</speak>',
    ]]);
    await controller!.start();
    await vi.advanceTimersByTimeAsync(150);
    controller!.nextSentence();
    controller!.nextParagraph();
    controller!.nextSentence();
    controller!.prevSentence();
    controller!.nextSentence();
    // The test view resolves the load through its 1500 ms fallback.
    await vi.advanceTimersByTimeAsync(1600);
    expect(view.renderer.nextSection).toHaveBeenCalledTimes(1);
    expect(controller!.isActive()).toBe(true);
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('Книга дочитана'));
    expect(texts()).toEqual(['Последняя фраза главы.', 'Вторая фраза.', 'Следующий абзац.']);
  });

  it('queues a single restart for a long series of skips and background recovery', async () => {
    const blocks = Array.from({ length: 60 }, (_, i) => `<speak><mark name="0"/>Фраза ${i}.</speak>`);
    mount([blocks]);
    await controller!.start();
    const before = cancel.mock.calls.length;
    for (let i = 0; i < 42; i++) controller!.nextSentence();
    for (let i = 0; i < 31; i++) controller!.prevSentence();
    controller!.kick();
    controller!.kick();

    await vi.advanceTimersByTimeAsync(150);
    expect(texts()).toEqual(['Фраза 0.', 'Фраза 1.', 'Фраза 11.', 'Фраза 12.']);
    expect(cancel.mock.calls.length - before).toBe(1);
  });

  it('finishes the book after repeated skips at the last sentence', async () => {
    mount(['<speak><mark name="0"/>Последняя фраза книги.</speak>']);
    await controller!.start();
    controller!.nextParagraph();
    controller!.nextSentence();
    await vi.advanceTimersByTimeAsync(1600);

    expect(view.renderer.nextSection).toHaveBeenCalledTimes(1);
    expect(controller!.isActive()).toBe(false);
    expect(toast).toHaveBeenCalledWith('Книга дочитана');
    await vi.advanceTimersByTimeAsync(3000);
    expect(texts()).toEqual(['Последняя фраза книги.']);
  });
});
