// The panel's languages. English is the source: the text in the code is the key, and a language maps
// keys to its own text ({0}, {1} are filled in). Anything a language doesn't have stays English.
// Pure: no herdr or gpui-kit import, so `node --test` runs it.

export const LANGUAGES = [["en", "English"], ["ko", "한글"], ["ru", "Русский"]];

const KO = {
  // The panel
  "Scheduler": "스케줄러", "Settings": "설정", "Language": "언어", "Report a bug": "버그 신고",
  "Copies the versions and the recent log, then opens a new GitHub issue to paste them into. Read it before you send it: the log can name your terminals, schedules and repositories.":
    "버전과 최근 로그를 복사하고, 붙여 넣을 새 GitHub 이슈를 엽니다. 보내기 전에 읽어 보세요. 로그에 터미널, 스케줄, 저장소 이름이 들어 있을 수 있습니다.",
  "Copy report and open GitHub": "리포트 복사하고 GitHub 열기", "Copied. Paste it into the issue": "복사했습니다. 이슈에 붙여 넣으세요", "Add schedule": "스케줄 추가", "Add script": "스크립트 추가", "New script": "새 스크립트",
  "A script checks something on a schedule and reacts only to what is new.": "스크립트는 정해진 주기마다 무언가를 확인하고, 새로 생긴 일에만 반응합니다.",
  "An agent gets a prompt at set times: every day, on weekdays, every N minutes.": "정해진 시각에 에이전트에게 프롬프트를 보냅니다: 매일, 평일, N분마다.",
  "Check": "확인", "on its schedule": "정해진 주기마다", "New only": "새 항목만", "each item once": "항목마다 한 번",
  "React": "반응", "an agent, or a note": "에이전트 또는 알림",
  "Have an agent write it": "에이전트에게 맡기기",
  "The prompt explains how scripts work and makes the agent ask you what to build.": "프롬프트가 스크립트의 동작 방식을 알려 주고, 무엇을 만들지는 에이전트가 되묻게 합니다.",
  "Start in a new tab": "새 탭에서 시작", "Copy prompt": "프롬프트 복사", "Copied": "복사됨", "Show prompt": "프롬프트 보기", "Hide prompt": "프롬프트 숨기기",
  "Change its code": "코드 수정하기",
  "Update": "업데이트", "Update to {0}": "{0} 업데이트", "Update scheduler": "스케줄러 업데이트", "Have an agent update it": "에이전트에게 업데이트 맡기기",
  "myazin-cron {0} is out. You have v{1}.": "myazin-cron {0}이 나왔습니다. 지금 버전은 v{1}입니다.",
  "The agent reads the release, copies it over this mod and leaves your schedules in jobs/ alone.":
    "에이전트가 새 릴리스를 읽고 이 mod에 덮어씁니다. jobs/의 스케줄은 건드리지 않습니다.",
  "The prompt points the agent at this script's file and makes it ask you what to change.": "프롬프트가 이 스크립트의 파일을 알려 주고, 무엇을 바꿀지는 에이전트가 되묻게 합니다.",
  "Write it by hand": "직접 만들기",
  "Copy the example into the jobs folder and edit it. Its comments explain the format, and saving the file adds it here.":
    "예제를 jobs 폴더로 복사해서 고치세요. 형식은 파일의 주석에 설명돼 있고, 저장하면 여기에 나타납니다.",
  "New schedule": "새 스케줄", "Edit {0}": "{0} 수정",
  "{0} schedule": "스케줄 {0}개", "{0} schedules": "스케줄 {0}개", "Loading…": "불러오는 중…", "No schedules yet.": "아직 스케줄이 없습니다.",
  "A schedule is one JS file. Press Add schedule to make one, or copy one from mods/myazin-cron/examples/ to mods/myazin-cron/jobs/ and edit it; it shows up here when saved.":
    "스케줄 하나는 JS 파일 하나입니다. 스케줄 추가를 눌러 만들거나, mods/myazin-cron/examples/의 파일을 mods/myazin-cron/jobs/로 복사해서 고치세요. 저장하면 여기에 나타납니다.",
  "Timeline": "타임라인", "now": "지금",
  "Running": "실행 중", "Needs attention": "확인 필요", "Schedules": "스케줄", "Scripts": "스크립트", "Paused": "일시 정지", "{0} item, {1} new": "항목 {0}개, 새 항목 {1}개",
  "{0} items, {1} new": "항목 {0}개, 새 항목 {1}개",
  // When
  "just now": "방금", "{0}m ago": "{0}분 전", "{0}h ago": "{0}시간 전",
  // What a schedule or a run is doing, what started it, where it runs
  "broken": "오류", "blocked": "대기 중", "running": "실행 중", "paused": "일시 정지", "failed": "실패", "missed": "놓침",
  "interrupted": "중단됨", "starting": "시작 중", "done": "완료", "ended": "종료됨", "handled": "처리됨", "skipped": "건너뜀",
  "schedule": "예약", "catch-up": "따라잡기", "manual": "수동", "poll": "확인",
  "background": "백그라운드", "space": "스페이스", "worktree": "워크트리",
  // A schedule's page
  "Run now": "지금 실행", "Pause": "일시 정지", "Resume": "재개", "Edit": "수정", "Delete": "삭제", "Really delete": "정말 삭제",
  "Schedule": "일정", "Next": "다음 실행", "Status": "상태", "On": "켜짐", "Where": "위치", "Agent": "에이전트", "Runs": "실행 내용", "Checked": "확인",
  "{0}, catches up within {1}m": "{0}, {1}분 안이면 따라잡음", "background, {0}": "백그라운드, {0}", "space {0}": "스페이스 {0}",
  "worktree {0} of {1}": "{1}의 워크트리 {0}", "code: poll, handle": "코드: poll, handle", "code: poll, handle, ended": "코드: poll, handle, ended",
  "not since the last reload": "다시 로드된 뒤 아직 없음", "History": "이력", "No runs yet.": "아직 실행 기록이 없습니다.",
  "This run's terminal is gone.": "이 실행의 터미널은 없어졌습니다.",
  "checked": "확인함", "kept {0} days": "{0}일 보관", "All history": "전체 이력", "History of {0}": "{0} 이력",
  "{0} rounds, nothing new since {1}": "{1}부터 {0}회 확인, 새 항목 없음",
  "Keep history": "이력 보관", "keepHistory is whole days, like 30d": "이력 보관 기간은 30d처럼 일 단위로 씁니다",
  // The form
  "Name": "이름", "About": "설명", "Repeat": "반복", "Daily": "매일", "Weekdays": "평일", "Days": "요일 선택", "Every": "간격",
  "Mo": "월", "Tu": "화", "We": "수", "Th": "목", "Fr": "금", "Sa": "토", "Su": "일",
  "Interval (5m, 2h, 1d)": "간격 (5m, 2h, 1d)", "Time (24h)": "시각 (24시간)", "Catch up a missed run within": "놓친 실행을 따라잡을 시간",
  "Folder": "폴더", "Run here": "여기서 실행", "Repository": "저장소", "This repository": "이 저장소", "Check out": "체크아웃",
  "Latest every run": "매번 최신 코드", "Keep a branch": "브랜치 유지", "Code to start from": "어떤 코드에서 시작할지",
  "Branch or commit to check out": "받아 올 브랜치 또는 커밋", "Branch name": "브랜치 이름",
  "No tab: the agent runs out of sight, and you read the run in this schedule's history.": "탭이 생기지 않습니다. 에이전트는 보이지 않는 곳에서 돌고, 실행 내용은 이 스케줄의 이력에서 봅니다.",
  "A new tab in the space you pick.": "고른 스페이스에 새 탭으로 뜹니다.",
  "A separate copy of the repository in its own space, so the agent never touches your working folder.": "저장소의 별도 사본을 만들어 그 스페이스에서 실행합니다. 지금 작업 중인 폴더는 건드리지 않습니다.",
  "Before every run it fetches and checks out what you name here, so each run starts from the newest code. Nothing is committed to it.":
    "실행할 때마다 여기 적은 것을 새로 받아 와서 시작합니다. 항상 최신 코드에서 출발하고, 이 사본에는 커밋이 쌓이지 않습니다.",
  "The branch is made once from the repository's current code, then left as the agent leaves it: its commits stay for the next run.":
    "브랜치를 처음 한 번만 만들고, 그 뒤로는 에이전트가 둔 상태 그대로 둡니다. 커밋이 다음 실행까지 남습니다.", "Background": "백그라운드", "Space": "스페이스", "Worktree": "워크트리",
  "Agent command": "에이전트 명령", "Prompt": "프롬프트", "Cancel": "취소", "Save": "저장", "Model": "모델", "default model": "기본 모델", "Edit the command": "명령 직접 수정", "What": "무엇을", "When": "언제", "Who and where": "누가 어디서",
  "next run in {0}": "다음 실행까지 {0}", "Reset to the file": "파일 값으로 되돌리기",
  "Changed in the panel: the file has other values.": "패널에서 변경됨: 파일의 값과 다릅니다.", "Choose…": "선택…",
  "none, or 2h": "없음, 또는 2h", "optional: what this schedule is for": "선택: 이 스케줄이 하는 일",
  "What the agent is told on every run": "실행할 때마다 에이전트에게 보낼 말",
  // Notifications
  "{0} didn't start": "{0} 시작 실패", "{0} failed": "{0} 실패", "{0} failed on {1}": "{0} 실패: {1}",
  // What is wrong with a schedule or a run
  "name is missing": "이름이 없습니다", "pick a space": "스페이스를 고르세요", "{0} is missing": "{0} 값이 없습니다",
  "schedule is missing": "schedule이 없습니다",
  "schedule needs every, daily, weekdays, or days with at": "schedule에는 every, daily, weekdays, 또는 days와 at이 필요합니다",
  "no default export": "default export가 없습니다", "about is a line of text": "about은 한 줄 글이어야 합니다",
  "a code schedule needs poll and handle functions": "코드 스케줄에는 poll과 handle 함수가 필요합니다",
  "ended must be a function": "ended는 함수여야 합니다",
  "where needs exactly one of background, space, worktree": "where에는 background, space, worktree 중 하나만 써야 합니다",
  "where.worktree needs repo": "where.worktree에는 repo가 필요합니다",
  'agent is a command, like ["claude", "--model", "haiku"]': 'agent는 ["claude", "--model", "haiku"] 같은 명령이어야 합니다',
  "prompt is missing": "prompt가 없습니다", "a name can't have / \\ : = in it or start with a dot": "이름에는 / \\ : = 를 쓸 수 없고, 점으로 시작할 수 없습니다",
  "the agent asked something before taking the prompt (a trust or permission dialog)": "에이전트가 프롬프트를 받기 전에 무언가를 물었습니다 (신뢰 또는 권한 확인 창)",
  "the agent exited before taking the prompt": "에이전트가 프롬프트를 받기 전에 종료됐습니다",
  "the agent wasn't ready after 2 minutes": "에이전트가 2분 안에 준비되지 않았습니다",
  "the agent asks whether to trust its folder: trust it once by hand, or give the run a cwd it trusts": "에이전트가 폴더를 신뢰할지 묻고 있습니다: 그 폴더에서 한 번 직접 신뢰하거나, 이미 신뢰하는 폴더를 cwd로 지정하세요",
  "poll must return an array of items": "poll은 항목 배열을 돌려줘야 합니다",
  "every item poll returns needs a key": "poll이 돌려주는 모든 항목에는 key가 필요합니다",
};

// Messages with a value inside, which can't be keys: English pattern, then the text ($1 is the value).
const KO_PATTERNS = [
  [/^"(.*)" is not a duration \(5m, 2h, 1d\)$/, "올바른 기간이 아닙니다: $1 (예: 5m, 2h, 1d)"],
  [/^"(.*)" is not a time \(09:30\)$/, "올바른 시각이 아닙니다: $1 (예: 09:30)"],
  [/^a schedule named (.*) is already there$/, "$1 스케줄이 이미 있습니다"],
  [/^the prompt wasn't sent: (.*)$/s, "프롬프트를 보내지 못했습니다: $1"],
  [/^no space "(.*)" on this machine$/, "이 컴퓨터에 $1 스페이스가 없습니다"],
  [/^ctx\.(\w+) works in handle only$/, "ctx.$1 호출은 handle 안에서만 됩니다"],
  // A schedule as schedule.js describes it
  [/^every (\d+)m$/, "$1분마다"], [/^every (\d+)h$/, "$1시간마다"], [/^every (\d+)d$/, "$1일마다"],
  [/^daily (\d\d:\d\d)$/, "매일 $1"], [/^weekdays (\d\d:\d\d)$/, "평일 $1"],
];
const KO_DAYS = { Sun: "일", Mon: "월", Tue: "화", Wed: "수", Thu: "목", Fri: "금", Sat: "토" };

const RU = {
  // The panel
  "Scheduler": "Планировщик", "Settings": "Настройки", "Language": "Язык",
  "Add schedule": "Добавить расписание", "Add script": "Добавить скрипт", "New script": "Новый скрипт",
  "A script checks something on a schedule and reacts only to what is new.": "Скрипт проверяет что-то по расписанию и реагирует только на новое.",
  "An agent gets a prompt at set times: every day, on weekdays, every N minutes.": "Агент получает промпт в заданное время: каждый день, по будням, каждые N минут.",
  "Check": "Проверка", "on its schedule": "по расписанию", "New only": "Только новое", "each item once": "каждый элемент один раз",
  "React": "Реакция", "an agent, or a note": "агент или уведомление",
  "Have an agent write it": "Поручить агенту",
  "The prompt explains how scripts work and makes the agent ask you what to build.": "Промпт объясняет агенту, как устроены скрипты, и велит спросить у тебя, что сделать.",
  "Start in a new tab": "Запустить в новой вкладке", "Copy prompt": "Скопировать промпт", "Copied": "Скопировано", "Show prompt": "Показать промпт", "Hide prompt": "Скрыть промпт",
  "Change its code": "Изменить код",
  "The prompt points the agent at this script's file and makes it ask you what to change.": "Промпт указывает агенту на файл скрипта и велит спросить у тебя, что поменять.",
  "Write it by hand": "Написать вручную",
  "Copy the example into the jobs folder and edit it. Its comments explain the format, and saving the file adds it here.":
    "Скопируй пример в папку jobs и отредактируй. Формат описан в комментариях, после сохранения скрипт появится здесь.",
  "New schedule": "Новое расписание", "Edit {0}": "Изменить {0}",
  "{0} schedule": "расписаний: {0}", "{0} schedules": "расписаний: {0}", "Loading…": "Загрузка…", "No schedules yet.": "Расписаний пока нет.",
  "A schedule is one JS file. Press Add schedule to make one, or copy one from mods/myazin-cron/examples/ to mods/myazin-cron/jobs/ and edit it; it shows up here when saved.":
    "Расписание это один JS-файл. Нажми «Добавить расписание» или скопируй пример из mods/myazin-cron/examples/ в mods/myazin-cron/jobs/ и отредактируй. После сохранения оно появится здесь.",
  "Timeline": "Таймлайн", "now": "сейчас",
  "Running": "Выполняются", "Needs attention": "Требуют внимания", "Schedules": "Расписания", "Scripts": "Скрипты", "Paused": "На паузе",
  "{0} item, {1} new": "элементов: {0}, новых: {1}", "{0} items, {1} new": "элементов: {0}, новых: {1}",
  // When
  "just now": "только что", "{0}m ago": "{0} мин назад", "{0}h ago": "{0} ч назад",
  // What a schedule or a run is doing, what started it, where it runs
  "broken": "ошибка", "blocked": "ждёт", "running": "выполняется", "paused": "на паузе", "failed": "сбой", "missed": "пропущено",
  "interrupted": "прервано", "starting": "запуск", "done": "готово", "ended": "завершено", "handled": "обработано", "skipped": "пропущено",
  "schedule": "по расписанию", "catch-up": "догонка", "manual": "вручную", "poll": "проверка",
  "background": "в фоне", "space": "пространство", "worktree": "worktree",
  // A schedule's page
  "Run now": "Запустить сейчас", "Pause": "Пауза", "Resume": "Продолжить", "Edit": "Изменить", "Delete": "Удалить", "Really delete": "Точно удалить",
  "Schedule": "Расписание", "Next": "Следующий запуск", "Status": "Состояние", "On": "Включено", "Where": "Где", "Agent": "Агент", "Runs": "Запускает", "Checked": "Проверено",
  "{0}, catches up within {1}m": "{0}, догоняет в пределах {1} мин", "background, {0}": "в фоне, {0}", "space {0}": "пространство {0}",
  "worktree {0} of {1}": "worktree {0} репозитория {1}", "code: poll, handle": "код: poll, handle", "code: poll, handle, ended": "код: poll, handle, ended",
  "not since the last reload": "ещё не было после перезагрузки", "History": "История", "No runs yet.": "Запусков пока не было.",
  "This run's terminal is gone.": "Терминала этого запуска уже нет.",
  "checked": "проверено", "kept {0} days": "хранится {0} дн.", "All history": "Вся история", "History of {0}": "История {0}",
  "{0} rounds, nothing new since {1}": "проверок: {0}, нового нет с {1}",
  "Keep history": "Хранить историю", "keepHistory is whole days, like 30d": "keepHistory задаётся целыми днями, например 30d",
  // The form
  "Name": "Имя", "About": "Описание", "Repeat": "Повтор", "Daily": "Каждый день", "Weekdays": "По будням", "Days": "По дням", "Every": "Каждые",
  "Mo": "Пн", "Tu": "Вт", "We": "Ср", "Th": "Чт", "Fr": "Пт", "Sa": "Сб", "Su": "Вс",
  "Interval (5m, 2h, 1d)": "Интервал (5m, 2h, 1d)", "Time (24h)": "Время (24 ч)", "Catch up a missed run within": "Догнать пропущенный запуск в пределах",
  "Folder": "Папка", "Run here": "Запускать здесь", "Repository": "Репозиторий", "This repository": "Этот репозиторий", "Check out": "Код",
  "Latest every run": "Свежий при каждом запуске", "Keep a branch": "Своя ветка", "Code to start from": "С какого кода начинать",
  "Branch or commit to check out": "Ветка или коммит", "Branch name": "Имя ветки",
  "No tab: the agent runs out of sight, and you read the run in this schedule's history.": "Без вкладки: агент работает незаметно, результат смотри в истории расписания.",
  "A new tab in the space you pick.": "Новая вкладка в выбранном пространстве.",
  "A separate copy of the repository in its own space, so the agent never touches your working folder.": "Отдельная копия репозитория в своём пространстве: агент не трогает твою рабочую папку.",
  "Before every run it fetches and checks out what you name here, so each run starts from the newest code. Nothing is committed to it.":
    "Перед каждым запуском забирает и переключается на указанное здесь, поэтому каждый запуск начинается со свежего кода. Коммиты в копии не копятся.",
  "The branch is made once from the repository's current code, then left as the agent leaves it: its commits stay for the next run.":
    "Ветка создаётся один раз из текущего кода репозитория и дальше остаётся такой, какой её оставил агент: коммиты доживают до следующего запуска.",
  "Background": "В фоне", "Space": "Пространство", "Worktree": "Worktree",
  "Agent command": "Команда агента", "Prompt": "Промпт", "Cancel": "Отмена", "Save": "Сохранить", "Model": "Модель", "default model": "модель по умолчанию",
  "Edit the command": "Изменить команду", "What": "Что", "When": "Когда", "Who and where": "Кто и где",
  "next run in {0}": "следующий запуск через {0}", "Reset to the file": "Вернуть значения из файла",
  "Changed in the panel: the file has other values.": "Изменено в панели: в файле другие значения.", "Choose…": "Выбрать…",
  "none, or 2h": "нет или 2h", "optional: what this schedule is for": "необязательно: зачем это расписание",
  "What the agent is told on every run": "Что агент получает при каждом запуске",
  // Notifications
  "{0} didn't start": "{0} не запустилось", "{0} failed": "{0}: сбой", "{0} failed on {1}": "{0}: сбой на {1}",
  // What is wrong with a schedule or a run
  "name is missing": "нет имени", "pick a space": "выбери пространство", "{0} is missing": "нет {0}",
  "schedule is missing": "нет schedule",
  "schedule needs every, daily, weekdays, or days with at": "в schedule нужен every, daily, weekdays или days вместе с at",
  "no default export": "нет default export", "about is a line of text": "about должен быть строкой текста",
  "a code schedule needs poll and handle functions": "скрипту нужны функции poll и handle",
  "ended must be a function": "ended должен быть функцией",
  "where needs exactly one of background, space, worktree": "в where нужен ровно один из background, space, worktree",
  "where.worktree needs repo": "в where.worktree нужен repo",
  'agent is a command, like ["claude", "--model", "haiku"]': 'agent это команда, например ["claude", "--model", "haiku"]',
  "prompt is missing": "нет prompt", "a name can't have / \\ : = in it or start with a dot": "в имени нельзя / \\ : = и нельзя начинать его с точки",
  "the agent asked something before taking the prompt (a trust or permission dialog)": "агент спросил что-то до получения промпта (доверие к папке или разрешения)",
  "the agent exited before taking the prompt": "агент завершился до получения промпта",
  "the agent wasn't ready after 2 minutes": "агент не был готов за 2 минуты",
  "the agent asks whether to trust its folder: trust it once by hand, or give the run a cwd it trusts": "агент спрашивает, доверять ли папке: подтверди один раз вручную или укажи cwd, которой он уже доверяет",
  "poll must return an array of items": "poll должен вернуть массив элементов",
  "every item poll returns needs a key": "каждому элементу из poll нужен key",
};

// Messages with a value inside, which can't be keys: English pattern, then the text ($1 is the value).
const RU_PATTERNS = [
  [/^"(.*)" is not a duration \(5m, 2h, 1d\)$/, "это не длительность: $1 (например 5m, 2h, 1d)"],
  [/^"(.*)" is not a time \(09:30\)$/, "это не время: $1 (например 09:30)"],
  [/^a schedule named (.*) is already there$/, "расписание $1 уже есть"],
  [/^the prompt wasn't sent: (.*)$/s, "промпт не отправлен: $1"],
  [/^no space "(.*)" on this machine$/, "на этом компьютере нет пространства $1"],
  [/^ctx\.(\w+) works in handle only$/, "ctx.$1 работает только внутри handle"],
  // A schedule as schedule.js describes it
  [/^every (\d+)m$/, "каждые $1 мин"], [/^every (\d+)h$/, "каждые $1 ч"], [/^every (\d+)d$/, "каждые $1 дн."],
  [/^daily (\d\d:\d\d)$/, "каждый день $1"], [/^weekdays (\d\d:\d\d)$/, "по будням $1"],
];
const RU_DAYS = { Sun: "Вс", Mon: "Пн", Tue: "Вт", Wed: "Ср", Thu: "Чт", Fri: "Пт", Sat: "Сб" };

const TEXTS = { ko: [KO, KO_PATTERNS], ru: [RU, RU_PATTERNS] };
const DAY_NAMES = { ko: KO_DAYS, ru: RU_DAYS };


// `key` in `lang`, with {0}, {1}... filled from `args`. Also takes a finished English message (an
// error, a described schedule) and gives it back translated when the language knows it.
export function say(lang, key, ...args) {
  const [texts, patterns] = TEXTS[lang] ?? [{}, []];
  let text = texts[key];
  if (text == null) {
    const hit = patterns.find(([re]) => re.test(key));
    text = hit ? key.replace(hit[0], hit[1]) : key;
    // "Mon, Wed 18:30": chosen days, which schedule.js names in English.
    if (!hit && DAY_NAMES[lang] && /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(, (Sun|Mon|Tue|Wed|Thu|Fri|Sat))* \d\d:\d\d$/.test(key))
      text = key.replace(/[A-Z][a-z]{2}/g, (d) => DAY_NAMES[lang][d]);
  }
  return text.replace(/\{(\d+)\}/g, (_m, i) => args[i]);
}

// The keys a language has, for the test that checks the code's keys against it.
export const keys = (lang) => Object.keys(TEXTS[lang]?.[0] ?? {});

// The language the panel shows, from settings.language in mod.json (main.js reads it at start).
let chosen = "en";
export const setLanguage = (lang) => { chosen = TEXTS[lang] || lang === "en" ? lang : "en"; };
export const language = () => chosen;
// What the agent is asked to talk in, by a prompt the panel hands it (prompt.js).
export const languageName = (lang) => ({ ko: "Korean", ru: "Russian" })[lang] ?? "English";
