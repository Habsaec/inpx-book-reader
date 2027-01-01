/*
 * Minimal runtime polyfills for older Android / E-Ink WebViews.
 * bootstrap.js imports this module before the reader and Foliate modules load.
 * Keep the methods non-enumerable so feature detection and for..in match native built-ins.
 */
export function installReaderPolyfills(target = globalThis) {
  const Obj = target.Object;
  const Arr = target.Array;
  const Str = target.String;
  const MapCtor = target.Map;

  const define = (proto, name, value) => {
    if (!proto || typeof proto[name] === 'function') return;
    Obj.defineProperty(proto, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  };

  // Chromium < 86. Foliate uses this on both elements and shadow roots.
  for (const proto of [target.Element?.prototype, target.DocumentFragment?.prototype]) {
    define(proto, 'replaceChildren', function replaceChildren(...nodes) {
      this.textContent = '';
      this.append(...nodes);
    });
  }

  const relativeIndex = (length, index) => {
    let n = Number(index);
    if (Number.isNaN(n)) n = 0;
    else if (n !== 0 && Number.isFinite(n)) n = Math.trunc(n);
    const k = n < 0 ? length + n : n;
    return k >= 0 && k < length ? k : -1;
  };

  // ES2024, used by foliate/epub.js.
  define(Obj, 'groupBy', function groupBy(items, callbackFn) {
    if (typeof callbackFn !== 'function') throw new TypeError('callbackFn must be a function');
    const out = Obj.create(null);
    let idx = 0;
    for (const item of items) {
      const key = callbackFn(item, idx++);
      const list = out[key];
      if (list) list.push(item);
      else Obj.defineProperty(out, key, {
        value: [item], writable: true, enumerable: true, configurable: true,
      });
    }
    return out;
  });

  define(MapCtor, 'groupBy', function groupBy(items, callbackFn) {
    if (typeof callbackFn !== 'function') throw new TypeError('callbackFn must be a function');
    const out = new MapCtor();
    let idx = 0;
    for (const item of items) {
      const key = callbackFn(item, idx++);
      const list = out.get(key);
      if (list) list.push(item);
      else out.set(key, [item]);
    }
    return out;
  });

  // ES2022, used by foliate/epub.js, epubcfi.js, fb2-sections.js and reader.js.
  define(Arr?.prototype, 'at', function at(index) {
    const obj = Obj(this);
    const len = obj.length >>> 0;
    const k = relativeIndex(len, index);
    return k < 0 ? undefined : obj[k];
  });

  define(Str?.prototype, 'at', function at(index) {
    const str = Str(this);
    const len = str.length;
    const k = relativeIndex(len, index);
    return k < 0 ? undefined : str.charAt(k);
  });

  // ES2023, used by foliate/progress.js and foliate/paginator.js.
  define(Arr?.prototype, 'findLastIndex', function findLastIndex(predicate) {
    if (typeof predicate !== 'function') throw new TypeError('predicate must be a function');
    const obj = Obj(this);
    const len = obj.length >>> 0;
    const thisArg = arguments[1];
    for (let i = len - 1; i >= 0; i--) {
      if (predicate.call(thisArg, obj[i], i, obj)) return i;
    }
    return -1;
  });

  // ES2021, used by reader.js and foliate/{epub,mobi}.js.
  const nativeReplace = Str?.prototype?.replace;
  define(Str?.prototype, 'replaceAll', function replaceAll(searchValue, replaceValue) {
    const str = Str(this);
    if (Obj.prototype.toString.call(searchValue) === '[object RegExp]') {
      if (!searchValue.global) throw new TypeError('replaceAll must be called with a global RegExp');
      return nativeReplace.call(str, searchValue, replaceValue);
    }
    const escaped = Str(searchValue).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return nativeReplace.call(str, new RegExp(escaped, 'g'), replaceValue);
  });

  // ES2021, used by foliate/view.js for media-overlay highlights. A strong reference is fine here:
  // only the last highlighted element is kept until the next highlight or book close.
  if (typeof target.WeakRef !== 'function') {
    const WeakRefShim = function WeakRef(value) {
      if (!(this instanceof WeakRefShim)) throw new TypeError("WeakRef constructor requires 'new'");
      if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
        throw new TypeError('WeakRef target must be an object');
      }
      this._value = value;
    };
    Obj.defineProperty(WeakRefShim.prototype, 'deref', {
      value: function deref() { return this._value; },
      writable: true,
      configurable: true,
      enumerable: false,
    });
    define(target, 'WeakRef', WeakRefShim);
  }
}

installReaderPolyfills();
