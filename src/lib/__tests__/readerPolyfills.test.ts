import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

function oldWebViewContext({ removeHelpers = true } = {}) {
  const sourcePath = path.join(process.cwd(), 'public/inpx-reader/reader-polyfills.js');
  const source = fs.readFileSync(sourcePath, 'utf8').replace(/^export\s+/m, '');
  const context = vm.createContext({});
  if (removeHelpers) {
    vm.runInContext(`
      globalThis.Element = class { append(...children) { this.children = children; } };
      globalThis.DocumentFragment = class extends Element {};
      delete Array.prototype.at;
      delete String.prototype.at;
      delete Array.prototype.findLastIndex;
      delete String.prototype.replaceAll;
      delete Object.groupBy;
      delete Map.groupBy;
      delete WeakRef;
    `, context);
  }
  vm.runInContext(source, context, { filename: sourcePath });
  return context;
}

describe('reader-polyfills for older Android / E-Ink WebViews', () => {
  it('installs missing helpers as non-enumerable methods', () => {
    const context = oldWebViewContext();
    for (const [target, key] of [
      ['Element.prototype', 'replaceChildren'],
      ['Array.prototype', 'at'],
      ['String.prototype', 'at'],
      ['Array.prototype', 'findLastIndex'],
      ['String.prototype', 'replaceAll'],
    ]) {
      expect(vm.runInContext(`Object.getOwnPropertyDescriptor(${target}, '${key}').enumerable`, context))
        .toBe(false);
    }
    expect(vm.runInContext("Object.getOwnPropertyDescriptor(Object, 'groupBy').enumerable", context))
      .toBe(false);
    expect(vm.runInContext("Object.getOwnPropertyDescriptor(Map, 'groupBy').enumerable", context))
      .toBe(false);
    expect(vm.runInContext("Object.getOwnPropertyDescriptor(globalThis, 'WeakRef').enumerable", context))
      .toBe(false);
    expect(vm.runInContext("Object.getOwnPropertyDescriptor(WeakRef.prototype, 'deref').enumerable", context))
      .toBe(false);
  });

  it('keeps at(), replaceAll() and findLastIndex() semantics', () => {
    const context = oldWebViewContext();
    const results = JSON.parse(vm.runInContext(`JSON.stringify({
      arrayAt: [1, 2, 3].at(-1),
      arrayAtFirst: [1, 2, 3].at(0),
      arrayAtOut: String([1, 2, 3].at(99)),
      stringAt: 'abc'.at(-1),
      stringAtOut: String('abc'.at(5)),
      replaceString: 'a.b.a'.replaceAll('.', '!'),
      replaceEmpty: 'abc'.replaceAll('', '-'),
      replaceDollar: 'aba'.replaceAll('a', '$$$&'),
      replaceRegex: 'aba'.replaceAll(/a/g, 'x'),
      replaceFn: 'abac'.replaceAll('a', (m, i, s) => i + ':' + m),
      findLast: [1, 2, 3, 4].findLastIndex(x => x % 2 === 0),
      findLastSparse: [1, , 3].findLastIndex(x => x === undefined),
      findLastNone: [1, 3].findLastIndex(x => x % 2 === 0),
      findLastThis: [1, 2, 3].findLastIndex(function (x) { return x === this.wanted; }, { wanted: 2 }),
      replaceThrows: (() => { try { 'a'.replaceAll(/a/, 'x'); return false; } catch (e) { return e.name === 'TypeError'; } })(),
    })`, context));
    expect(results).toEqual({
      arrayAt: 3,
      arrayAtFirst: 1,
      arrayAtOut: 'undefined',
      stringAt: 'c',
      stringAtOut: 'undefined',
      replaceString: 'a!b!a',
      replaceEmpty: '-a-b-c-',
      replaceDollar: '$ab$a',
      replaceRegex: 'xbx',
      replaceFn: '0:ab2:ac',
      findLast: 3,
      findLastSparse: 1,
      findLastNone: -1,
      findLastThis: 1,
      replaceThrows: true,
    });
  });

  it('groups into a null-prototype object and a Map', () => {
    const context = oldWebViewContext();
    const results = JSON.parse(vm.runInContext(`(() => {
      const object = Object.groupBy([1, 2, 3], x => x % 2 ? 'odd' : 'even');
      const map = Map.groupBy(['a', 'bb', 'c'], s => s.length);
      return JSON.stringify({
        proto: Object.getPrototypeOf(object) === null,
        odd: object.odd,
        even: object.even,
        mapOne: map.get(1),
        mapTwo: map.get(2),
      });
    })()`, context));
    expect(results).toEqual({
      proto: true,
      odd: [1, 3],
      even: [2],
      mapOne: ['a', 'c'],
      mapTwo: ['bb'],
    });
  });

  it('provides a WeakRef shim for older WebViews', () => {
    const context = oldWebViewContext();
    expect(vm.runInContext(`(() => {
      const target = {};
      return new WeakRef(target).deref() === target;
    })()`, context)).toBe(true);
    expect(vm.runInContext(`(() => {
      try { WeakRef({}); return false; } catch (e) { return e.name === 'TypeError'; }
    })()`, context)).toBe(true);
  });

  it('does not overwrite native implementations', () => {
    const context = oldWebViewContext({ removeHelpers: false });
    expect(vm.runInContext(`
      [1, 2, 3].at(-1) === 3
      && 'a-b'.replaceAll('-', '!') === 'a!b'
      && [1, 2, 3].findLastIndex(x => x === 2) === 1
      && Object.groupBy([1], () => 'k').k[0] === 1
    `, context)).toBe(true);
  });
});
