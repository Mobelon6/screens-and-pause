# screens&pause

Отдельный модуль для Foundry VTT 14 с двумя подсистемами: оформлением паузы (на основе Alternative Pause 0.3.14) и переходами между сценами (на основе Global Scene Transitions 0.2.24). Технический ID и имя папки — `screens-and-pause`; название в интерфейсе — `screens&pause`.

Версия 0.1.1 устраняет гонку повторных переходов к одной сцене, отбрасывает запоздавшие снимки отменённых активаций и публикует API паузы перед асинхронной миграцией. Код определения активации сцены изолирован в `scene-activation-adapter.js` с резервным публичным `updateScene` hook.

## Установка

1. Распакуйте архив в каталог `Data/modules/` вашего сервера Foundry. Проверьте, что файл находится по пути `Data/modules/screens-and-pause/module.json`, без дополнительного вложенного каталога.
2. В настройках модулей мира отключите **Alternative Pause** и **Global Scene Transitions**. Включите **screens&pause** и перезагрузите мир.
3. В настройках модуля доступны отдельные окна **Configure Pause** и **Configure Scene Transitions**.

Оба окна работают в пределах одного модуля и одной области мировых настроек `screens-and-pause`. При первом включении используются значения из переданных JSON-профилей: полный профиль паузы и все 20 настроек переходов. Настройки старых модулей остаются в мире под их прежними ID; новый модуль их автоматически не перезаписывает. После изменения значений в новом модуле настройки сохраняются там отдельно.

## Пользовательские файлы

В публичной версии есть девять фонов WebP в `assets/background image/`, видео в `assets/main_media/1.webm` и звуки паузы. Для ранее сохранённого профиля проверьте источник фонов в Configure Pause — `modules/screens-and-pause/assets/background%20image/*`.

Для видео укажите `modules/screens-and-pause/assets/main_media/*`. Если используете подложку надписи в виде мазка кисти, сохраните локальный файл `assets/text-label-brush-full.svg` при обновлении. В публичной версии он отсутствует.

## Разработка

- `scripts/pause/`, `styles/pause.css`, `templates/pause/` — подсистема паузы.
- `scripts/transitions/`, `styles/transitions.css`, `templates/transitions/` — подсистема переходов.
- `scripts/main.js` загружает обе подсистемы. Переходы вызывают API паузы через `game.modules.get("screens-and-pause").api.pause`.
- `scripts/transitions/scene-activation-adapter.js` содержит единственное обращение к защищённому `_onActivate` и переключается на `updateScene`, если первый способ недоступен.
- `presets/` содержит исходные JSON-профили для проверки исходных значений.

Лицензия исходного Alternative Pause включена в `licenses/alternative-pause.txt`.
