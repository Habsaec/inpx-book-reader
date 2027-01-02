package ru.inpx.bookreader;

import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * TTS всегда следует системному движку из настроек телефона
 * (Специальные возможности → Синтез речи). При смене движка
 * экземпляр пересоздаётся, чтобы список голосов и озвучка
 * брались только из выбранного в системе TTS.
 */
public final class TtsPlaybackManager implements TextToSpeech.OnInitListener {

    public interface UtteranceCallback {
        /** `start` / `end` — word range in the utterance text for "ttsRange", -1 otherwise. */
        void onEvent(String type, String utteranceId, int start, int end);
    }

    private static TtsPlaybackManager instance;

    private final Context appContext;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final AudioManager audioManager;
    private final Object audioFocusLock = new Object();
    private Object audioFocusRequest;
    private boolean audioFocusHeld = false;
    private boolean audioFocusRequested = false;
    private final AudioManager.OnAudioFocusChangeListener audioFocusListener = focusChange -> {
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS
            || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
            || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
            handler.post(this::handleAudioFocusLoss);
        }
        // AUDIOFOCUS_GAIN must never auto-resume: the user resumes explicitly.
    };
    private TextToSpeech tts;
    private boolean ready = false;
    private boolean initFailed = false;
    private volatile boolean sessionActive = false;
    private volatile boolean speaking = false;
    /** Пауза: tts.stop() сбрасывает очередь движка, события остановки игнорируются, resume() проигрывает `pending` заново. */
    private volatile boolean paused = false;
    private float rate = 1f;
    private float pitch = 1f;
    /** Громкость фразы 0..1: таймер сна плавно приглушает голос в последнюю минуту. */
    private float volume = 1f;
    private String voiceName = "";
    private String language = "";
    /** Голос и язык, уже выставленные движку: setVoice / setLanguage перед каждой фразой давали паузу между фразами. */
    private String appliedVoiceKey = "";

    private static final class Pending {
        final String text;
        final float volume;
        /** Internal engine id for this request; old callbacks are ignored once it changes. */
        String engineId = "";

        Pending(String text, float volume) {
            this.text = text;
            this.volume = volume;
        }
    }

    /**
     * Фразы, отданные движку и ещё не закончившиеся, по порядку: читалка ставит следующую фразу
     * в очередь (QUEUE_ADD), пока звучит текущая, — движок готовит её заранее и начинает без паузы.
     */
    private final LinkedHashMap<String, Pending> pending = new LinkedHashMap<>();
    private String boundEngine = "";
    private Runnable pendingStopService;
    private volatile UtteranceCallback utteranceCallback;
    private final List<Runnable> readyWaiters = new ArrayList<>();
    private int initGeneration = 0;
    private int engineUtteranceSeq = 0;
    /** Bumped on play/stop transitions so deferred resume callbacks cannot speak stale phrases. */
    private final AtomicInteger playbackGeneration = new AtomicInteger();

    private TtsPlaybackManager(Context context) {
        appContext = context.getApplicationContext();
        audioManager = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
        TtsMediaState.attach(appContext);
        recreateWithSystemDefault();
    }

    public static synchronized TtsPlaybackManager getInstance(Context context) {
        if (instance == null) {
            instance = new TtsPlaybackManager(context);
        }
        return instance;
    }

    public void setUtteranceCallback(UtteranceCallback callback) {
        utteranceCallback = callback;
    }

    /** Clear only our callback so a new plugin instance is never detached by an old one. */
    public void clearUtteranceCallback(UtteranceCallback callback) {
        if (callback != null && utteranceCallback == callback) {
            utteranceCallback = null;
        }
    }

    public boolean isSessionActive() {
        return sessionActive;
    }

    public boolean isSpeaking() {
        return speaking;
    }

    public boolean isPaused() {
        return paused;
    }

    /**
     * Подтянуть системный TTS (если пользователь сменил движок в настройках)
     * и вызвать callback на main thread, когда инстанс готов.
     */
    public void ensureSystemDefault(Runnable onReady) {
        handler.post(() -> {
            String preferred = resolvePreferredEngine();
            // getCurrentEngine() — не в публичном SDK; сравниваем с boundEngine,
            // который задаём при создании TextToSpeech(..., engine).
            boolean matches = preferred.isEmpty()
                ? tts != null
                : preferred.equals(boundEngine);

            // Уже на нужном движке (или init ещё идёт) — ждём ready, не пересоздаём.
            if (matches && tts != null && !initFailed) {
                if (ready) {
                    if (onReady != null) onReady.run();
                } else if (onReady != null) {
                    readyWaiters.add(onReady);
                }
                return;
            }

            // Во время речи не рвём сессию — отдаём текущий инстанс.
            if ((speaking || paused) && tts != null && !initFailed) {
                if (ready && onReady != null) onReady.run();
                else if (onReady != null) readyWaiters.add(onReady);
                return;
            }

            // initFailed (or no instance): the next request retries engine creation.
            if (onReady != null) {
                readyWaiters.add(onReady);
            }
            recreateWithSystemDefault();
        });
    }

    @Override
    public void onInit(int status) {
        final int gen = initGeneration;
        handler.post(() -> {
            if (gen != initGeneration) return;
            ready = status == TextToSpeech.SUCCESS && tts != null;
            initFailed = !ready;
            if (ready && tts != null) {
                if (boundEngine.isEmpty()) {
                    boundEngine = resolvePreferredEngine();
                }

                try {
                    tts.setLanguage(new Locale("ru", "RU"));
                } catch (Exception ignored) { /* */ }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    try {
                        AudioAttributes attrs = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build();
                        tts.setAudioAttributes(attrs);
                    } catch (Exception ignored) { /* */ }
                }

                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {
                        handler.post(() -> {
                            if (paused) return;
                            String externalId = activeUtteranceId(utteranceId);
                            if (externalId == null) return;
                            speaking = true;
                            emitEvent("ttsStart", externalId);
                        });
                    }

                    @Override
                    public void onDone(String utteranceId) {
                        handler.post(() -> finishUtteranceForEngine(utteranceId, "ttsEnd"));
                    }

                    /** Android 8+: слово, которое движок начинает произносить (подсветка слова в читалке). */
                    @Override
                    public void onRangeStart(String utteranceId, int start, int end, int frame) {
                        handler.post(() -> {
                            if (paused) return;
                            String externalId = activeUtteranceId(utteranceId);
                            if (externalId == null) return;
                            emitEvent("ttsRange", externalId, start, end);
                        });
                    }

                    @Override
                    public void onError(String utteranceId) {
                        handler.post(() -> finishUtteranceForEngine(utteranceId, "ttsError"));
                    }

                    @Override
                    public void onError(String utteranceId, int errorCode) {
                        Log.w("InpxTts", "Speech engine error: " + errorCode);
                        onError(utteranceId);
                    }

                    @Override
                    public void onStop(String utteranceId, boolean interrupted) {
                        // pause()/stop() invalidate engine ids, so their delayed callbacks are
                        // ignored. Any other interruption is a failure, never proof the sentence
                        // was read.
                        handler.post(() -> finishUtteranceForEngine(utteranceId, "ttsError"));
                    }
                });
            }

            List<Runnable> waiters = new ArrayList<>(readyWaiters);
            readyWaiters.clear();
            for (Runnable waiter : waiters) {
                try {
                    waiter.run();
                } catch (Exception ignored) { /* */ }
            }
        });
    }

    /** Остановка во время паузы — наш же tts.stop(): очередь сохранена в `pending`. */
    private void finishUtterance(String utteranceId, String event) {
        if (paused) return;
        boolean empty;
        synchronized (pending) {
            if (pending.remove(utteranceId) == null) return;
            empty = pending.isEmpty();
        }
        speaking = !empty;
        if (event != null) emitEvent(event, utteranceId);
        if (empty) scheduleStopService();
    }

    /** Map an engine callback id back to the current pending utterance, or null if stale. */
    private String activeUtteranceId(String engineId) {
        if (engineId == null || engineId.isEmpty()) return null;
        synchronized (pending) {
            for (Map.Entry<String, Pending> e : pending.entrySet()) {
                if (engineId.equals(e.getValue().engineId)) return e.getKey();
            }
        }
        return null;
    }

    private void finishUtteranceForEngine(String engineId, String event) {
        if (paused) return;
        String externalId = null;
        boolean empty;
        synchronized (pending) {
            for (Iterator<Map.Entry<String, Pending>> it = pending.entrySet().iterator(); it.hasNext();) {
                Map.Entry<String, Pending> e = it.next();
                if (engineId != null && engineId.equals(e.getValue().engineId)) {
                    externalId = e.getKey();
                    it.remove();
                    break;
                }
            }
            if (externalId == null) return;
            empty = pending.isEmpty();
        }
        speaking = !empty;
        if (event != null) emitEvent(event, externalId);
        if (empty) scheduleStopService();
    }

    /** @param queueAdd true — после уже отданных фраз (QUEUE_ADD), false — вместо них (QUEUE_FLUSH) */
    public void speak(String text, String utteranceId, float speechRate, float speechPitch, String voice, String lang, float speechVolume, boolean queueAdd) {
        if (text == null || text.trim().isEmpty()) return;
        final String id = utteranceId != null ? utteranceId : ("u" + System.currentTimeMillis());
        playbackGeneration.incrementAndGet();
        cancelPendingStopService();
        sessionActive = true;
        final boolean wasPaused = paused;
        if (!wasPaused) {
            ReaderNativePlugin.setTtsBackgroundPlayback(true);
            if (!startForegroundService()) {
                stop();
                emitEvent("ttsError", id);
                return;
            }
        }

        if (speechRate > 0) {
            rate = Math.max(0.5f, Math.min(3f, speechRate));
        }
        if (speechPitch > 0) {
            pitch = Math.max(0.5f, Math.min(2f, speechPitch));
        }
        final float itemVolume = speechVolume >= 0 ? Math.max(0f, Math.min(1f, speechVolume)) : volume;
        volume = itemVolume;
        if (voice != null) {
            voiceName = voice;
        }
        if (lang != null) {
            language = lang;
        }

        synchronized (pending) {
            if (!queueAdd) pending.clear();
            pending.put(id, new Pending(text, itemVolume));
        }

        ensureSystemDefault(() -> {
            synchronized (pending) {
                if (!pending.containsKey(id) || paused) return;
            }
            if (!ready || tts == null) {
                finishUtterance(id, "ttsError");
                return;
            }
            applyVoice();
            tts.setSpeechRate(rate);
            tts.setPitch(pitch);
            if (!requestAudioFocus()) {
                abandonAudioFocus();
                finishUtterance(id, "ttsError");
                return;
            }
            speakNow(text, id, itemVolume, queueAdd);
        });
    }

    private void speakNow(String text, String id, float itemVolume, boolean queueAdd) {
        final String engineId;
        synchronized (pending) {
            Pending item = pending.get(id);
            if (item == null) return;
            engineId = id + "#" + (++engineUtteranceSeq);
            item.engineId = engineId;
        }
        int mode = queueAdd ? TextToSpeech.QUEUE_ADD : TextToSpeech.QUEUE_FLUSH;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            Bundle params = new Bundle();
            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, itemVolume);
            if (tts.speak(text, mode, params, engineId) == TextToSpeech.ERROR) {
                Log.w("InpxTts", "Speech request rejected by engine");
                finishUtterance(id, "ttsError");
            }
        } else {
            tts.speak(text, mode, null);
        }
    }

    public void stop() {
        playbackGeneration.incrementAndGet();
        cancelPendingStopService();
        abandonAudioFocus();
        sessionActive = false;
        ReaderNativePlugin.setTtsBackgroundPlayback(false);
        paused = false;
        speaking = false;
        synchronized (pending) {
            pending.clear();
        }
        handler.post(() -> {
            if (tts != null) {
                tts.stop();
            }
            // A new speak() may already have started another session while
            // this stop was waiting on the main thread (voice/rate changes).
            if (!sessionActive) stopForegroundService();
        });
    }

    /** Flush a sentence for skip/voice/rate changes without ending the playback
     * service. Restarting a foreground service from the lock screen is denied
     * by Android even though the user already started the reading session. */
    public void cancelSpeech() {
        abandonAudioFocus();
        playbackGeneration.incrementAndGet();
        paused = false;
        speaking = false;
        synchronized (pending) {
            pending.clear();
        }
        handler.post(() -> {
            if (tts != null) tts.stop();
        });
    }

    public void pause() {
        if (paused) {
            abandonAudioFocus();
            return;
        }
        if (!sessionActive) {
            abandonAudioFocus();
            return;
        }
        synchronized (pending) {
            // tts.stop() below ends these engine requests; forget their ids so delayed
            // onStop/onError callbacks are ignored even if pause is followed by resume.
            for (Pending item : pending.values()) item.engineId = "";
        }
        playbackGeneration.incrementAndGet();
        paused = true;
        abandonAudioFocus();
        ReaderNativePlugin.setTtsBackgroundPlayback(false);
        speaking = false;
        handler.post(() -> {
            if (tts != null) {
                tts.stop();
            }
        });
    }

    /** Проиграть очередь заново с прерванной фразы: она — первая в `pending`. */
    public void resume() {
        if (!paused) return;
        final int generation = playbackGeneration.incrementAndGet();
        final List<Map.Entry<String, Pending>> items;
        synchronized (pending) {
            if (pending.isEmpty()) {
                // Nothing retained to replay; clear the pause so a fresh speak can start.
                paused = false;
                return;
            }
            items = new ArrayList<>(pending.entrySet());
        }
        paused = false;
        cancelPendingStopService();
        ReaderNativePlugin.setTtsBackgroundPlayback(true);
        if (!startForegroundService()) {
            paused = true;
            ReaderNativePlugin.setTtsBackgroundPlayback(false);
            for (Map.Entry<String, Pending> e : items) emitEvent("ttsError", e.getKey());
            return;
        }
        sessionActive = true;
        ensureSystemDefault(() -> {
            if (generation != playbackGeneration.get() || paused || !sessionActive) return;
            if (!ready || tts == null) {
                paused = true;
                ReaderNativePlugin.setTtsBackgroundPlayback(false);
                for (Map.Entry<String, Pending> e : items) emitEvent("ttsError", e.getKey());
                return;
            }
            synchronized (pending) {
                for (Map.Entry<String, Pending> e : items) {
                    if (pending.get(e.getKey()) != e.getValue()) return;
                }
            }
            if (!requestAudioFocus()) {
                abandonAudioFocus();
                failResume(items);
                return;
            }
            applyVoice();
            tts.setSpeechRate(rate);
            tts.setPitch(pitch);
            boolean first = true;
            for (Map.Entry<String, Pending> e : items) {
                synchronized (pending) {
                    if (!pending.containsKey(e.getKey())) continue;
                }
                speakNow(e.getValue().text, e.getKey(), e.getValue().volume, !first);
                first = false;
            }
        });
    }

    private void failResume(List<Map.Entry<String, Pending>> items) {
        paused = true;
        ReaderNativePlugin.setTtsBackgroundPlayback(false);
        TtsMediaState.Snapshot snap = TtsMediaState.snapshot();
        if (snap.active) {
            TtsMediaState.update(snap.title, snap.artist, false, true);
            TtsForegroundService.requestRefresh(appContext);
        }
        for (Map.Entry<String, Pending> e : items) emitEvent("ttsError", e.getKey());
    }

    public void shutdown() {
        stop();
        initGeneration++;
        utteranceCallback = null;
        handler.post(() -> {
            readyWaiters.clear();
            if (tts != null) {
                tts.shutdown();
                tts = null;
            }
            ready = false;
            boundEngine = "";
        });
    }

    /** Голоса текущего системного движка (после ensure). */
    public List<Voice> listVoices() {
        List<Voice> out = new ArrayList<>();
        if (!ready || tts == null) return out;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return out;
        Set<Voice> set;
        try {
            set = tts.getVoices();
        } catch (Exception e) {
            return out;
        }
        if (set == null) return out;

        String engine = boundEngine;

        for (Voice voice : set) {
            if (voice == null) continue;
            // На части прошивок getVoices() подмешивает чужие голоса —
            // оставляем только явно «свои» или без package в имени.
            if (!engine.isEmpty() && !voiceBelongsToEngine(voice, engine)) {
                continue;
            }
            out.add(voice);
        }

        // Если у движка имена без package — фильтр мог опустошить список.
        if (out.isEmpty()) {
            out.addAll(set);
        }
        return out;
    }

    public String getBoundEngine() {
        return boundEngine != null ? boundEngine : "";
    }

    private void recreateWithSystemDefault() {
        initGeneration++;
        if (tts != null) {
            try {
                tts.stop();
            } catch (Exception ignored) { /* */ }
            try {
                tts.shutdown();
            } catch (Exception ignored) { /* */ }
            tts = null;
        }
        ready = false;
        initFailed = false;
        appliedVoiceKey = "";
        String preferred = resolvePreferredEngine();
        boundEngine = preferred;
        if (!preferred.isEmpty()) {
            tts = new TextToSpeech(appContext, this, preferred);
        } else {
            tts = new TextToSpeech(appContext, this);
        }
    }

    private String resolvePreferredEngine() {
        try {
            String fromSettings = Settings.Secure.getString(
                appContext.getContentResolver(),
                Settings.Secure.TTS_DEFAULT_SYNTH
            );
            if (fromSettings != null && !fromSettings.trim().isEmpty()) {
                return fromSettings.trim();
            }
        } catch (Exception ignored) { /* */ }

        if (tts != null) {
            try {
                String def = tts.getDefaultEngine();
                if (def != null && !def.trim().isEmpty()) {
                    return def.trim();
                }
            } catch (Exception ignored) { /* */ }
        }
        return "";
    }

    private static boolean voiceBelongsToEngine(Voice voice, String engine) {
        if (voice == null || engine == null || engine.isEmpty()) return true;
        String name = voice.getName();
        if (name == null || name.isEmpty()) return true;
        // Типичные имена: com.google.android.tts-ru-RU-... / package#locale
        if (name.startsWith(engine)) return true;
        if (name.contains(engine)) return true;
        // Голоса без package в имени считаем своими для привязанного инстанса.
        return !name.contains(".") || !name.matches("^[a-zA-Z0-9_.]+[./-].*");
    }

    /**
     * Выбранный в читалке голос; без него («Авто») — язык книги, тогда движок берёт свой голос
     * по умолчанию для этого языка (раньше всегда оставался ru-RU или последний выбранный голос).
     */
    private void applyVoice() {
        if (tts == null) return;
        String key = (voiceName != null ? voiceName : "") + "|" + (language != null ? language : "");
        if (key.equals(appliedVoiceKey)) return;
        appliedVoiceKey = key;
        if (voiceName != null && !voiceName.isEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            List<Voice> voices = listVoices();
            for (Voice voice : voices) {
                if (voiceName.equals(voice.getName())) {
                    tts.setVoice(voice);
                    return;
                }
            }
        }
        Locale locale = null;
        if (language != null && !language.trim().isEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                locale = Locale.forLanguageTag(language.trim().replace('_', '-'));
            } catch (Exception ignored) { /* */ }
        }
        if (locale == null || locale.getLanguage().isEmpty()) locale = new Locale("ru", "RU");
        try {
            int res = tts.setLanguage(locale);
            if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                tts.setLanguage(new Locale(locale.getLanguage()));
            }
        } catch (Exception ignored) { /* */ }
    }

    /** Request media-speech focus before handing a phrase to the engine. */
    @SuppressWarnings("NewApi")
    private boolean requestAudioFocus() {
        synchronized (audioFocusLock) {
            if (audioFocusHeld) return true;
            if (audioManager == null) return true;
            int result;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (audioFocusRequest == null) {
                        AudioAttributes attrs = new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build();
                        audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                            .setAudioAttributes(attrs)
                            .setWillPauseWhenDucked(true)
                            .setOnAudioFocusChangeListener(audioFocusListener, handler)
                            .build();
                    }
                    audioFocusRequested = true;
                    result = audioManager.requestAudioFocus((AudioFocusRequest) audioFocusRequest);
                } else {
                    audioFocusRequested = true;
                    result = audioManager.requestAudioFocus(
                        audioFocusListener,
                        AudioManager.STREAM_MUSIC,
                        AudioManager.AUDIOFOCUS_GAIN
                    );
                }
            } catch (RuntimeException e) {
                Log.w("InpxTts", "Audio focus request failed", e);
                audioFocusRequested = true;
                result = AudioManager.AUDIOFOCUS_REQUEST_FAILED;
            }
            audioFocusHeld = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            if (!audioFocusHeld) Log.w("InpxTts", "Audio focus not granted: " + result);
            return audioFocusHeld;
        }
    }

    /** Release focus on pause, stop, cancel, shutdown and service destruction. */
    @SuppressWarnings("NewApi")
    void abandonAudioFocus() {
        synchronized (audioFocusLock) {
            boolean hadFocus = audioFocusHeld || audioFocusRequested;
            audioFocusHeld = false;
            audioFocusRequested = false;
            if (!hadFocus || audioManager == null) return;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    if (audioFocusRequest != null) {
                        audioManager.abandonAudioFocusRequest((AudioFocusRequest) audioFocusRequest);
                    }
                } else {
                    audioManager.abandonAudioFocus(audioFocusListener);
                }
            } catch (RuntimeException e) {
                Log.w("InpxTts", "Audio focus abandon failed", e);
            }
        }
    }

    static void abandonAudioFocusIfCreated() {
        TtsPlaybackManager manager;
        synchronized (TtsPlaybackManager.class) {
            manager = instance;
        }
        if (manager != null) manager.abandonAudioFocus();
    }

    /**
     * Calls and other apps taking focus pause read-aloud. Focus gain is ignored:
     * playback must only resume from an explicit user action.
     */
    private void handleAudioFocusLoss() {
        if (!sessionActive) {
            abandonAudioFocus();
            return;
        }
        if (!paused) {
            // Emit first: pause() suspends the WebView background playback.
            ReaderNativePlugin.emitTtsMediaAction("pause");
            pause();
        }
        abandonAudioFocus();
        TtsMediaState.Snapshot snap = TtsMediaState.snapshot();
        if (snap.active && snap.playing) {
            TtsMediaState.update(snap.title, snap.artist, false, true);
            TtsForegroundService.requestRefresh(appContext);
        }
    }

    private void emitEvent(String type, String utteranceId) {
        emitEvent(type, utteranceId, -1, -1);
    }

    private void emitEvent(String type, String utteranceId, int start, int end) {
        UtteranceCallback callback = utteranceCallback;
        if (callback == null) return;
        callback.onEvent(type, utteranceId, start, end);
    }

    private boolean startForegroundService() {
        Intent intent = new Intent(appContext, TtsForegroundService.class);
        intent.setAction(TtsForegroundService.ACTION_REFRESH);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                appContext.startForegroundService(intent);
            } else {
                appContext.startService(intent);
            }
            return true;
        } catch (RuntimeException e) {
            // Android can deny a new playback session if the screen was locked
            // before the first phrase arrived. Report failure instead of
            // letting the plugin exception crash the entire reader.
            Log.w("InpxTts", "Cannot start playback service", e);
            return false;
        }
    }

    private void stopForegroundService() {
        TtsMediaState.update("", "", false, false);
        Intent intent = new Intent(appContext, TtsForegroundService.class);
        appContext.stopService(intent);
    }

    private void cancelPendingStopService() {
        if (pendingStopService != null) {
            handler.removeCallbacks(pendingStopService);
            pendingStopService = null;
        }
    }

    private void scheduleStopService() {
        cancelPendingStopService();
        if (sessionActive) {
            return;
        }
        pendingStopService = () -> {
            if (!speaking && !sessionActive) {
                stopForegroundService();
            }
        };
        handler.postDelayed(pendingStopService, 120_000L);
    }

    public TextToSpeech getTts() {
        return tts;
    }

    public boolean isReady() {
        return ready;
    }
}
