import type { EnSettingsMessages } from "../en/settings";

export const settings: EnSettingsMessages = {
  "settings.language.name": "Язык интерфейса",
  "settings.language.desc": "Язык интерфейса Attest. Применяется без перезапуска Obsidian.",
  "settings.language.auto": "Автоматически (как в Obsidian)",

  "settings.tab.heading": "Attest",
  "settings.tab.quickStart.title": "Быстрый старт",
  "settings.tab.quickStart.steps":
    "1. Добавьте сервер → 2. Добавьте чат-модель → 3. (необязательно) Добавьте индекс",
  "settings.tab.gateHint": "Сначала добавьте профиль чат-модели",
  "settings.tab.setup.name": "Мастер настройки",
  "settings.tab.setup.rerunDesc":
    "Открывает мастер с текущими настройками и обновляет созданные им профили.",
  "settings.tab.setup.rerunAction": "Пройти настройку заново",
  "settings.tab.setup.action": "Запустить настройку",

  "settings.advanced.systemPromptAdditions.name": "Дополнение к системному промпту",
  "settings.advanced.systemPromptAdditions.desc":
    "В режимах Instant и Thinking эти инструкции отправляются вместе со стандартным системным промптом. Оставьте поле пустым, чтобы использовать только стандартный промпт.",
  "settings.advanced.systemPromptAdditions.saveError":
    "Не удалось сохранить дополнение к системному промпту.",

  "settings.advanced.debugMode.name": "Режим отладки",
  "settings.advanced.debugMode.desc":
    "Записывать в журнал детали запросов и ответов плагина. Ключи API скрываются.",
  "settings.advanced.deleteChats.name": "Удалить все чаты",
  "settings.advanced.deleteChats.desc":
    "Безвозвратно удаляет все сохранённые чаты и их сохранённые веб-страницы. Выполняющиеся чаты остаются. Действие нельзя отменить.",
  "settings.advanced.deleteChats.action": "Удалить",
  "settings.advanced.deleteChats.confirmTitle": "Удалить все чаты?",
  "settings.advanced.deleteChats.confirmText":
    "Все сохранённые чаты будут удалены безвозвратно. Выполняющиеся чаты останутся.",
  "settings.advanced.deleteChats.confirm": "Удалить",
  "settings.advanced.deleteChats.done": "Удалено чатов: {count}.",
  "settings.advanced.deleteChats.incomplete":
    "Удалено чатов: {deleted}. Не удалено: {rest} (выполняются или не удалось удалить).",
  "settings.advanced.deleteChats.pagesKept":
    "Сохранённые веб-страницы удалённых чатов ({count}) не удалось убрать. Нажмите «Удалить» ещё раз, чтобы повторить.",

  "settings.dataSources.heading": "Источники данных",
  "settings.dataSources.desc": "Что чат может читать помимо собственных знаний модели.",
  "settings.general.heading": "Основные",
  "settings.retrieval.heading": "Поиск свидетельств",
  "settings.retrieval.desc": "Где Attest ищет, прежде чем ответить.",
  "settings.retrieval.graph.heading": "Граф Obsidian",
  "settings.retrieval.group.searchCalc.heading": "Поиск и вычисления",
  "settings.retrieval.useLinkedNotes.name": "Использовать связанные заметки",
  "settings.retrieval.useLinkedNotes.desc":
    "Идти по ссылкам из @-упоминаний, активного файла и вложений.",
  "settings.retrieval.includeBacklinks.name": "Учитывать обратные ссылки",
  "settings.retrieval.includeBacklinks.desc":
    "Добавлять заметки, ссылающиеся на эти заметки, на один шаг.",
  "settings.retrieval.expandFilteredContextThroughLinks.name":
    "Расширять отфильтрованные файлы по ссылкам",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "Искать также среди соседей по ссылкам файлов, прикреплённых в режиме фильтра.",
  "settings.retrieval.graphDepth.name": "Глубина графа",
  "settings.retrieval.graphDepth.desc": "Глубина 1: прямые ссылки, вставки и обратные ссылки.",
  "settings.retrieval.expandSearchQuery.name": "Расширять поисковый запрос",
  "settings.retrieval.expandSearchQuery.desc":
    "Искать и на других языках; один дополнительный вызов модели на поиск.",
  "settings.retrieval.scriptCalculations.name": "Вычисления в песочнице",
  "settings.retrieval.scriptCalculations.desc":
    "Агент выполняет JavaScript в изолированной песочнице (без сети и хранилища).",
  "settings.retrieval.web.heading": "Веб",
  "settings.retrieval.useWebWhenFreshnessNeeded.name":
    "Использовать веб для вопросов об актуальном",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "Давать веб-свидетельствам больше бюджета для вопросов о текущем и последнем.",
  "settings.retrieval.webIndex.enabled.name": "Использовать индекс внешних источников",
  "settings.retrieval.webIndex.enabled.desc":
    "Хранить прочитанные в чате веб-страницы в индексе этого чата и искать по ним по смыслу. Если выключить, страницы читаются напрямую — во всех режимах и на любой глубине.",
  "settings.retrieval.webIndex.model.name": "Модель индекса внешних источников",
  "settings.retrieval.webIndex.model.desc":
    "Модель эмбеддингов для веб-страниц. Размеры фрагментов и пакетов берутся из активного профиля индекса.",
  "settings.retrieval.webIndex.model.fromIndexProfile": "Из активного профиля индекса",
  "settings.retrieval.webIndex.model.deletedOption": "Удалённый профиль",
  "settings.retrieval.webIndex.model.issue.missing":
    "Выбранный профиль модели эмбеддингов удалён. Страницы читаются напрямую.",
  "settings.retrieval.webIndex.model.issue.noServer":
    "Сервер выбранного профиля модели эмбеддингов удалён. Страницы читаются напрямую.",
  "settings.retrieval.webIndex.model.issue.suspended":
    "Выбранный профиль модели эмбеддингов приостановлен: {reason} Страницы читаются напрямую.",
  "settings.retrieval.webIndex.model.issue.noModel":
    "В выбранном профиле модели эмбеддингов не указана модель. Страницы читаются напрямую.",
  "settings.retrieval.webIndex.model.issue.noEmbeddings":
    "Выбранная модель не умеет создавать эмбеддинги. Страницы читаются напрямую.",
  "settings.retrieval.pageReader.name": "Модель чтения страниц",
  "settings.retrieval.pageReader.desc":
    "Быстрая модель читает загруженные страницы и возвращает цитаты. Текст страниц, ваш вопрос и предыдущее сообщение уходят на её сервер.",
  "settings.retrieval.pageReader.fromRun": "Как модель чата",
  "settings.retrieval.pageReader.issue.missing":
    "Выбранная модель чтения страниц удалена. Страницы читает модель чата.",
  "settings.retrieval.pageReader.issue.noServer":
    "Сервер выбранной модели чтения страниц удалён. Страницы читает модель чата.",
  "settings.retrieval.pageReader.issue.suspended":
    "Выбранная модель чтения страниц приостановлена: {reason} Страницы читает модель чата.",
  "settings.retrieval.pageReader.issue.noModel":
    "У выбранной модели чтения страниц не указана модель. Страницы читает модель чата.",
  "settings.retrieval.webIndex.chatLimit.name": "Лимит размера на чат",
  "settings.retrieval.webIndex.chatLimit.desc":
    "Сверх этого размера у чата удаляются страницы без цитирования.",
  "settings.retrieval.webIndex.totalLimit.name": "Лимит размера для всех чатов",
  "settings.retrieval.webIndex.totalLimit.desc":
    "Сверх этого размера сначала удаляются страницы без цитирования из давно не использовавшихся чатов.",
  "settings.retrieval.webIndex.totalLimit.used": "Сейчас занято: {size}.",
  "settings.retrieval.webIndex.megabytes": "{value} МБ",
  "settings.retrieval.webIndex.unit.mb": "МБ",

  "settings.newChatDefaults.heading": "Настройки нового чата",
  "settings.newChatDefaults.desc":
    "Начальная конфигурация каждого нового чата. Сохранённые чаты сохраняют свои настройки.",
  "settings.newChatDefaults.source.name": "Источник по умолчанию",
  "settings.newChatDefaults.source.desc": "Источники свидетельств, с которых начинается новый чат.",
  "settings.newChatDefaults.source.none": "Нет",
  "settings.newChatDefaults.source.indexOnly": "Индекс",
  "settings.newChatDefaults.source.webOnly": "Веб",
  "settings.newChatDefaults.source.indexAndWeb": "Индекс + веб",
  "settings.newChatDefaults.index.name": "Индекс по умолчанию",
  "settings.newChatDefaults.index.desc":
    "Профиль индекса, с которого начинается новый чат; используется, когда источник включает индекс.",
  "settings.newChatDefaults.index.empty": "Нет доступных профилей индекса",
  "settings.newChatDefaults.mode.name": "Режим по умолчанию",
  "settings.newChatDefaults.mode.desc": "Режим исследования, с которого начинается новый чат.",
  "settings.newChatDefaults.mode.descBlocked":
    "Режим исследования, с которого начинается новый чат. {hint}",
  "settings.newChatDefaults.mode.thinkingUnavailable":
    "Для режима «Размышление» нужна чат-модель с подтверждённой возможностью агента. Проверьте возможности модели, чтобы включить его.",
  "settings.newChatDefaults.mode.instant": "Мгновенный",
  "settings.newChatDefaults.mode.thinking": "Размышление",
  "settings.newChatDefaults.model.name": "Модель по умолчанию",
  "settings.newChatDefaults.model.desc": "Профиль чат-модели, с которого начинается новый чат.",
  "settings.newChatDefaults.model.empty": "Нет доступных профилей чат-модели",
  "settings.newChatDefaults.activeFile.name": "Добавлять активный файл в контекст",
  "settings.newChatDefaults.activeFile.desc":
    "Автоматически добавлять открытый поддерживаемый файл как явный контекст чата.",

  "settings.webSources.heading": "Внешние источники",
  "settings.webSources.desc":
    "Веб-поиск по включённым источникам. Отправляется только введённый вопрос, никогда — содержимое хранилища.",
  "settings.webSources.count": "включено {enabled} из {total}",
  "settings.webSources.column.source": "Источник",
  "settings.webSources.column.actions": "Действия",
  "settings.webSources.column.state": "Состояние",
  "settings.webSources.categoryCount": "{category} · {enabled}/{total}",
  "settings.webSources.category.serp": "Общий веб-поиск",
  "settings.webSources.category.neural": "ИИ-поиск",
  "settings.webSources.category.academic": "Академические",
  "settings.webSources.category.encyclopedia": "Энциклопедии",
  "settings.webSources.category.community": "Разработка и сообщества",
  "settings.webSources.category.news": "Новости",
  "settings.webSources.category.fetch": "Запасная загрузка страницы",
  "settings.webSources.category.image": "Поиск изображений",
  "settings.webSources.activation.off": "Выключен",
  "settings.webSources.activation.auto": "Авто — используется, когда его выберет планировщик",
  "settings.webSources.activation.always": "Всегда — опрашивается при каждом веб-поиске",
  "settings.webSources.issue.unauthorized": "Учётные данные отклонены — проверьте ключ API",
  "settings.webSources.issue.rateLimited": "Превышен лимит запросов — повтор произойдёт позже",
  "settings.webSources.issue.paymentRequired":
    "Требуется оплата — квота или баланс исчерпаны; повтор произойдёт позже",
  "settings.webSources.setUp": "Настроить…",
  "settings.webSources.setUpAria": "Настроить {source}",
  "settings.webSources.configure": "Настроить {source}",
  "settings.webSources.lampIssueTitle": "{issue} — нажмите, чтобы переключить на «{next}»",
  "settings.webSources.lampTitle": "{source}: {current} — нажмите, чтобы переключить на «{next}»",
  "settings.webSources.meta.required": "требуется: {fields}",
  "settings.webSources.meta.configured": "настроено",
  "settings.webSources.manage": "Управлять…",
  "settings.webSources.noneEnabled": "Ничего не включено",
  "settings.webSources.summaryMore": "+{count}",
  "settings.webSources.managerTitle": "Внешние источники",

  "settings.webSourceModal.title": "Настройка {source}",
  "settings.webSourceModal.info": "{note}. ",
  "settings.webSourceModal.providerDocs": "Документация провайдера",
  "settings.webSourceModal.field.optional": "Необязательно.",
  "settings.webSourceModal.field.required": "Обязательно для включения этого источника.",
  "settings.webSourceModal.imageSearch.name": "Использовать для поиска изображений",
  "settings.webSourceModal.imageSearch.desc":
    "По умолчанию выключено. Если включить, search_images сможет обращаться к поиску изображений этого движка, расходуя ту же квоту, что и текстовый поиск.",
  "settings.webSourceModal.disabledNotice":
    "{source} отключён: не хватает обязательных учётных данных.",
};
