# INPX Book Reader — Контекст и правила проекта

**Мобильная читалка для Android (APK)** — клиентская часть единой экосистемы с **INPX Library Server** (`../inpx-library-server`).

> Детальные спецификации вынесены в `docs/agents/*.md`, чтобы `AGENTS.md` оставался компактным (< 60 KB). Новые подробности по API, Android-фичам, сборке и sync добавляйте туда, а не сюда.

## Карта документации подсистем

| Подсистема | Документ |
|---|---|
| Интеграция с сервером и API endpoint'ы | `docs/agents/api-integration.md` |
| Android-фичи, экраны, TTS, виджеты, сборка Vite | `docs/agents/android-features.md` |
| Синхронизация читалки, prefetch, кэши, регрессии | `docs/agents/reader-sync-notes.md` |

## Контракт разработки и жёсткие ограничения

Перед проверкой UI прочитай `../inpx-library-server/AGENTS.local.md` (если есть) и используй указанный там dev-сервер и БД.

| Правило | Суть |
|---------|------|
| **Только Android (APK)** | Capacitor 7 + нативные плагины (SAF, `MainActivity`). iOS, Windows, macOS, PWA и веб как продукт **не учитываем**. `npm run dev` — только временная отладка |
| **Чтение локально** | Книга (FB2/EPUB и др. в Foliate) читается **только** из скачанного файла (`Download/INPXLibraryReader`, SAF, очистка при удалении); сервер не стримит текст |
| **`server.ts` — dev-прокси** | В APK прямой `CapacitorHttp` к серверу. **Запрещено** улучшать/оптимизировать `server.ts`, добавлять endpoint'ы, CORS или чинить SSRF |
| **API-first** | Метаданные (автор, серия, жанры) и sync — только через `/api/*`, не из FB2/локальных эвристик |
| **Парность и паритет** | Новый/изменённый API → `src/lib/inpxClient.ts` + UI + `docs/agents/api-integration.md`. Пользовательские фичи должны работать на сайте **и** в приложении до релиза (сложные допустимы в 2 коммита: API + веб, затем Android). Админка/внутрянка — веб-только |
| **Свой Android UI** | Не привязан к `/lite/` и `styles.css`. Тема в `src/index.css` и `src/lib/appTheme.ts`; опциональный брендинг — `GET /api/settings/ui` |
| **Sync по `bookId`** | Прогресс, закладки, заметки, избранное и полки синхронизируются с сервером; путь на диске — snapshot при скачивании |
| **Серия** | `GET /api/books/:id/meta` → `seriesList` → `bookStorage.ts`. `Book.series` — ключ (lowercase), `Book.seriesDisplay` — имя; в UI выводить через `seriesLabel(book)` (`src/lib/seriesLabel.ts`) |
| **Офлайн** | Сервер нужен для каталога, поиска, скачивания и sync, не для чтения локальной книги. При недоступности — спокойный баннер (без постоянного индикатора LAN/внешней в шапке) |
| **Сервер и ветки** | После правок routes в `../inpx-library-server` перезапускать сервер. Локальный рефакторинг разрешён; рабочая ветка — только для крупных/рискованных задач со слиянием в `master` |

## Стек и структура

- **Стек**: Android-only, React 19 + TS, Vite 6 + esbuild, Capacitor 7 (Android), Tailwind CSS 4, Lucide React, Motion, Foliate (iframe).
- **Пути**: `src/components/` (`FoliateReader.tsx`, `CatalogTab.tsx`, `ProfileTab.tsx`, `SyncSettingsTab.tsx`), `src/hooks/` (`useInpxServer.ts`, `useAppBackButton.ts`, `useBackHandler.ts`), `src/lib/` (`inpxClient.ts`, `bookStorage.ts`, `platform.ts`, `androidChrome.ts`), `src/i18n/` (`ru.ts`/`en.ts`), `public/inpx-reader/reader-i18n-*.json`, `android/`, `server.ts` (dev-only), `docs/` (`docs/ANDROID.md`, `docs/agents/`).

## Ключевые команды и проверки

```bash
npm run dev            # Отладка в браузере (через dev-прокси)
npm run build:android  # Сборка Android
npm run android:open   # Открыть Android Studio
npm run lint           # Проверка типов TypeScript
npm run verify:guards  # Guard'ы парности клиент↔сервер (zero-dependency)
```

- `npm run verify:guards` проверяет: `verify-position-sync` (`position-sync.js` / `reader-shared/*` не разошлись с сервером), `verify-reader-position-shadow`, `verify-api-parity` (HTTP-метод + путь вызовов `inpxClient.ts` и `api()` форка `public/inpx-reader/reader.js`, `/health`, `/download/:id?format=`, b64-перезапись control-id, реестр форматов `downloadFormatPreference.ts` ↔ `src/download-formats.js` ↔ `docs/agents/`). CI (`.github/workflows/android-ci.yml`) гоняет их **до** `npm run build:app`, чтобы автосинк не скрыл drift.
- Перед коммитом серверных правок запускай `npm run check:ecosystem` в `../inpx-library-server` (серверные `lint`, `test` + `verify:guards`). Для сквозных изменений добавляй контрактный тест на весь класс и делай отдельный проход ревью диффа.

## Экосистема и чеклист перед релизом

- **Новый API**: изучить `../inpx-library-server/src/routes/*.js` → типизированный метод в `src/lib/inpxClient.ts` через `apiFetch()` → обновить `docs/agents/api-integration.md`.
- **Терминология и i18n**: сверять `../inpx-library-server/src/i18n.js` и `src/locales/*.js` → обновлять `src/i18n/ru.ts`, `en.ts` и `public/inpx-reader/reader-i18n-*.json` (единые ошибки и формулировки; английский UI без русского текста).
- **Релиз**: API/sync, endpoint'ы, ошибки, `ru`/`en` строки, прогресс/закладки/заметки синхронизируются. Ссылки: `docs/ANDROID.md`, [server](https://github.com/Habsaec/inpx-library-server), [reader](https://github.com/Habsaec/inpx-book-reader).
