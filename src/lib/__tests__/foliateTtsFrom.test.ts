// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { TTS } from '../../../public/foliate/tts.js';
import { textWalker } from '../../../public/foliate/text-walker.js';

/** Plain text of the SSML, marks removed. */
const text = (ssml: string | undefined) =>
  String(ssml ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * happy-dom refuses to replace the root element of a document, which is exactly what
 * foliate's `#speak` does to cut the text before the chosen mark. Only the container it
 * builds is replaced here; the text nodes stay the real ones.
 */
class SpeakContainer {
  root: Element | null = null;
  documentElement = { replaceWith: (node: Element) => { this.root = node; } };
  importNode(node: Element) { return node.cloneNode(true) as Element; }
  querySelector(selector: string) { return this.root?.querySelector(selector) ?? null; }
}

const realCreateDocument = document.implementation.createDocument.bind(document.implementation);
const realSerialize = new XMLSerializer().serializeToString.bind(new XMLSerializer());

let containers = 0;
vi.spyOn(document.implementation, 'createDocument').mockImplementation(((
  ns: string | null,
  qname: string,
) => {
  containers += 1;
  // Odd calls build the SSML of a block (real document); the one after it is `#speak`'s container.
  return containers % 2 === 0 ? (new SpeakContainer() as unknown as Document) : realCreateDocument(ns, qname);
}) as typeof document.implementation.createDocument);
vi.spyOn(XMLSerializer.prototype, 'serializeToString').mockImplementation(function serialize(node: Node) {
  return realSerialize(((node as unknown as SpeakContainer).root ?? node) as Node);
});

function makeTts(html: string) {
  document.documentElement.lang = 'ru';
  document.body.innerHTML = html;
  containers = 0;
  return new TTS(document, textWalker, () => {}, 'sentence');
}

/** Range the paginator reports for the visible page: it starts right above the first visible line. */
function pageRange(startNode: Node, startOffset: number, endNode: Node, endOffset: number) {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

const textOf = (id: string) => document.getElementById(id)!.firstChild!;

describe('TTS#from starts at the visible page', () => {
  it('does not start on the paragraph whose end is the page start', () => {
    const tts = makeTts(
      '<p id="above">Абзац над страницей, его видно только хвостом.</p>'
      + '<p id="page">Первый абзац страницы. Второй абзац страницы.</p>',
    );
    const above = textOf('above');
    const page = textOf('page');
    const range = pageRange(above, above.nodeValue!.length, page, page.nodeValue!.length);
    expect(text(tts.from(range))).toBe('Первый абзац страницы. Второй абзац страницы.');
  });

  it('keeps the paragraph that starts the page', () => {
    const tts = makeTts('<p id="above">Абзац над страницей.</p><p id="page">Первый абзац страницы.</p>');
    const page = textOf('page');
    const range = pageRange(page, 0, page, page.nodeValue!.length);
    expect(text(tts.from(range))).toBe('Первый абзац страницы.');
  });
  // `Intl.Segmenter` sentence boundaries inside one text node are not modelled faithfully by
  // happy-dom, so the mid-sentence trim is covered by the browser check, not here.
});
