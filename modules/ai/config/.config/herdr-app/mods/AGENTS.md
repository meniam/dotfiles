@../AGENTS.local.md

Правила работы с модами Herdr

Мои моды делаем с префиксом `myazin-`

Без моего прямого разрешения моды которые делал не я - не правим


Что я удаляю из стандартного пакета
- win98 (моды раскладки темы - всё)


## Мои моды myazin-*

Они лежат в `~/.dotfiles/modules/ai/herdr-app/mods/`, а здесь каждая папка мода
это симлинк на неё, который ставит Stow (модуль `ai`). Правка здесь сразу правка в
dotfiles. Новый мод перенеси туда же и добавь ссылку в
`modules/ai/config/.config/herdr-app/mods/`. Откуда взят мод и что в нём менялось,
записано в его `meta.json`.

- `myazin-alerts` (Myazin's Alerts): оповещения об агентах. Невидимый плавающий
  блок следит за статусами агентов: звук, уведомление в окне и системное, бейдж
  в Dock. Он же рисует все тосты (`"toast"` в раскладке). Системные уведомления
  шлёт `bin/MyazinAlerts.app`, его собирает `helper/build.sh`. Звуки в `sounds/`.
- `myazin-files` (Myazin's Files): дерево файлов и просмотрщик с цветами Git как в
  VS Code; открывает пути по Cmd-клику в терминале (`link_handlers`). Кнопка Edit
  включает свой редактор с подсветкой Lezer (`editor/`, `views/editor.js`), у
  markdown есть живой режим без разметки (`editor/layout.js`, `views/live.js`);
  `vendor/lezer.js` пересобирает `modules/ai/herdr-app/build/lezer/build.sh`.
  Основа: Better Files.
- `myazin-git` (Myazin's Git): панель Git. Вид в `props.view`: сейчас только
  `changes` (индекс, коммит и amend, история с графом, дифф во вкладке, стэши,
  Pull/Push/Publish, отметки Viewed, группа Pull requests с радаром и тостами;
  shared `myazin-git.*`), в планах `prs` и `issues`. `git` и `gh` идут через PATH
  login-shell (`git/shell.js`). В него отдаёт диффы `myazin-files`. Основа: Better
  Changes, идеи из git-graph, git-changes, commit-review, pr-radar.
- `myazin-icons` (Myazin's Icons): иконки Material Icon Theme для остальных модов,
  блок в раскладке не нужен. `build.py` пересобирает их из VS Code.
- `myazin-menu` (Myazin's Menu): контекстные меню пан, вкладок и пространств,
  выбор цвета пространства. Основа: штатный `menu`.
- `myazin-panels` (Myazin's Panels): заголовок панели (программа, папка, ветка,
  статус агента, кнопки), для агентов имя разговора, контекст, форк, побочный чат,
  саб-агенты, режим копирования; вид `zoom` разворачивает Files или Changes.
  `integrations/pi.ts` линкуется в `~/.pi/agent/extensions/`.
- `myazin-search` (Myazin's Search): попап поиска на `cmd-p`: вкладки, агенты (`@`),
  команды (`>`), файлы (`/`), пространства (`~`), вывод агентов (`?`), PR (`#`),
  задачи (`$`). Основа: Better Search.
- `myazin-settings` (Myazin's Settings): один диалог с настройками всех модов на
  `cmd-alt-,`; значения пишет в `settings` их `mod.json`. Основа: Better Config.
- `myazin-sidebar` (Myazin's Sidebar): левая колонка: бренд, пространства, агенты,
  футер, переключатель правой панели. Часть выбирает `view` в props блока. Основа:
  Better Sidebar и штатный `workspace-chrome`.
- `myazin-tabs` (Myazin's Tabs): полоса вкладок: автоимена, иконки программ,
  перетаскивание, кнопки Files и Changes, кнопки окна, подтверждение закрытия,
  список всех вкладок. Основа: штатный `tabs` и Better Tabs.
