import { Capacitor, registerPlugin } from '@capacitor/core';

export interface ReaderVoice {
  localService?: boolean;
  default?: boolean;
  name: string;
  lang: string;
  uri: string;
}

export interface ReaderVoicesResult {
  voices: ReaderVoice[];
  /** Package системного TTS-движка (из настроек телефона). */
  engine?: string;
}

export interface SafeAreaInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface NativeDeviceInfo {
  manufacturer: string;
  brand: string;
  model: string;
  onyxDevice?: boolean;
  onyxFrontLight?: boolean;
  onyxWarmth?: boolean;
  onyxEpdRefresh?: boolean;
  /** Full EPD refresh is available on this device (Onyx/BOOX or Meebook M7). */
  epdRefreshSupported?: boolean;
  onyxStatus?: string;
  onyxError?: string;
  writeSettings?: boolean;
}

export interface FrontLightState {
  brightness: number;
  warmth: number;
  brightnessIndex?: number;
  warmthIndex?: number;
  brightnessSteps?: number;
  warmthSteps?: number;
  warmthSupported?: boolean;
  mode?: string;
  status?: string;
  level?: number;
  onyx?: boolean;
  onyxError?: string;
}

interface ReaderNativePlugin {
  getSafeAreaInsets(): Promise<SafeAreaInsets>;
  getDeviceInfo(): Promise<NativeDeviceInfo>;
  /** System «Font size» (1 = 100%); the WebView itself runs with textZoom 100. */
  getFontScale(): Promise<{ fontScale: number }>;
  /** Notifications and widgets in the in-app language (UiLocale.java): 'ru' | 'en' | '' (phone language). */
  setUiLocale(options: { locale: string }): Promise<void>;
  setBrightness(options: { level: number }): Promise<FrontLightState | void>;
  getBrightness(): Promise<FrontLightState>;
  getFrontLightState(): Promise<FrontLightState>;
  adjustFrontLight(options: { brightnessDelta?: number; warmthDelta?: number }): Promise<FrontLightState>;
  setFrontLightRaw(options: { brightnessRaw?: number; warmthRaw?: number }): Promise<FrontLightState>;
  setWarmth(options: { level: number }): Promise<FrontLightState | void>;
  setLightSwipe(options: { enabled: boolean }): Promise<{ active: boolean; supported: boolean }>;
  setVolumeKeysCapture(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
  setPageKeysCapture(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
  refreshEinkScreen(): Promise<{ ok: boolean; supported: boolean; error?: string }>;
  getWarmth(): Promise<FrontLightState & { supported?: boolean }>;
  getVoices(): Promise<ReaderVoicesResult>;
  /** `pitch` 0.5–2, `lang` BCP 47 (used when no voice is chosen); word ranges arrive as the `ttsRange` iframe event. */
  speak(options: { text: string; utteranceId?: string; rate?: number; pitch?: number; lang?: string; voice?: string; volume?: number; queue?: boolean }): Promise<void>;
  /** Sleep timer: accelerometer while enabled; movement arrives in the reader iframe as the `ttsMotion` event. */
  setMotionWatch(options: { enabled: boolean; threshold?: number; spanMs?: number }): Promise<{ active: boolean }>;
  stopTts(options?: { keepSession?: boolean }): Promise<void>;
  pauseTts(): Promise<void>;
  resumeTts(): Promise<void>;
  getTtsState(): Promise<{ speaking: boolean; paused: boolean }>;
  openTtsBackgroundSettings(): Promise<void>;
  updateTtsMediaSession(options: {
    title?: string;
    artist?: string;
    coverUrl?: string;
    coverBase64?: string;
    authHeader?: string;
    playing: boolean;
    active: boolean;
    /** Reader sleep timer end, epoch ms (0 = off) — the read-aloud widget counts it down. */
    sleepEndsAt?: number;
  }): Promise<void>;
  setSystemTextSelectionMenuEnabled(options: { enabled: boolean }): Promise<void>;
  setOrientationLock(options: { mode: 'auto' | 'portrait' | 'landscape' }): Promise<void>;
  setDisplayCutoutMode(options: { enabled: boolean }): Promise<void>;
  addListener(
    event: 'ttsStart' | 'ttsEnd' | 'ttsError',
    handler: (data: { utteranceId: string }) => void,
  ): Promise<{ remove: () => void }>;
  addListener(
    event: 'ttsMediaAction',
    handler: (data: { action: 'play' | 'pause' | 'stop' | 'prev' | 'next' | 'sleep'; seq?: number }) => void,
  ): Promise<{ remove: () => void }>;
}

export const ReaderNative = registerPlugin<ReaderNativePlugin>('ReaderNative');

/**
 * Tell the native side (notifications, widgets) the app's interface language. The resolved one, not «Авто»:
 * a Ukrainian / Belarusian / Kazakh phone gets the Russian app, but has no values-uk/ etc. resources.
 */
export function syncNativeUiLocale(locale: 'ru' | 'en'): void {
  if (!Capacitor.isNativePlatform()) return;
  void ReaderNative.setUiLocale({ locale }).catch(() => {});
}

/** Methods the Foliate iframe may invoke via postMessage. Parent-only APIs stay off this list. */
export const READER_NATIVE_BRIDGE_METHODS = [
  'setBrightness',
  'getBrightness',
  'getFrontLightState',
  'adjustFrontLight',
  'setFrontLightRaw',
  'setWarmth',
  'setLightSwipe',
  'refreshEinkScreen',
  'getWarmth',
  'getVoices',
  'speak',
  'stopTts',
  'pauseTts',
  'resumeTts',
  'getTtsState',
  'openTtsBackgroundSettings',
  'updateTtsMediaSession',
  'setMotionWatch',
] as const satisfies ReadonlyArray<keyof ReaderNativePlugin>;

const BRIDGE_METHOD_SET = new Set<string>(READER_NATIVE_BRIDGE_METHODS);

export function isReaderNativeBridgeMethod(method: unknown): method is typeof READER_NATIVE_BRIDGE_METHODS[number] {
  return typeof method === 'string' && BRIDGE_METHOD_SET.has(method);
}

export async function callReaderNative(
  method: keyof ReaderNativePlugin,
  data?: Record<string, unknown>,
): Promise<unknown> {
  const plugin = ReaderNative as unknown as Record<string, (opts?: Record<string, unknown>) => Promise<unknown>>;
  const fn = plugin[method as string];
  if (typeof fn !== 'function') {
    throw new Error(`ReaderNative.${String(method)} unavailable`);
  }
  return fn(data);
}
