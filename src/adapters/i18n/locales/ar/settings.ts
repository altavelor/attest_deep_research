import type { EnSettingsMessages } from "../en/settings";

export const settings: EnSettingsMessages = {
  "settings.language.heading": "اللغة",
  "settings.language.name": "لغة الواجهة",
  "settings.language.desc": "لغة واجهة Attest. تُطبَّق دون إعادة تشغيل Obsidian.",
  "settings.language.auto": "تلقائي (تتبع Obsidian)",

  "settings.tab.heading": "Attest",
  "settings.tab.quickStart.title": "بداية سريعة",
  "settings.tab.quickStart.steps": "1. أضف خادمًا → 2. أضف نموذج محادثة → 3. (اختياري) أضف فهرسًا",
  "settings.tab.gateHint": "أضف ملف نموذج محادثة أولًا",
  "settings.tab.setup.name": "معالج الإعداد",
  "settings.tab.setup.rerunDesc":
    "يعيد فتح المعالج بإعداداتك الحالية ويحدّث الملفات الشخصية التي أنشأها.",
  "settings.tab.setup.rerunAction": "إعادة تشغيل الإعداد",
  "settings.tab.setup.action": "بدء الإعداد",

  "settings.advanced.debugMode.name": "وضع التصحيح",
  "settings.advanced.debugMode.desc": "تسجيل تفاصيل طلبات الإضافة واستجاباتها. تُحجب مفاتيح API.",

  "settings.retrieval.heading": "الاسترجاع",
  "settings.retrieval.desc":
    "يتحكم في طريقة عثور Attest على الأدلة المحلية والرسومية والفهرسية والمستندية والويب قبل الإجابة.",
  "settings.retrieval.graph.heading": "رسم Obsidian البياني",
  "settings.retrieval.useLinkedNotes.name": "استخدام الملاحظات المرتبطة",
  "settings.retrieval.useLinkedNotes.desc":
    "اكتشاف الملاحظات المرتبطة من الإشارات بعلامة @ والملفات النشطة والمرفقات المضمّنة قبل الاسترجاع.",
  "settings.retrieval.includeBacklinks.name": "تضمين الروابط العكسية",
  "settings.retrieval.includeBacklinks.desc":
    "استخدام الروابط العكسية بخطوة واحدة كمرشحات في الرسم البياني. لا يتم تتبع ملاحظات الروابط العكسية أبعد من ذلك.",
  "settings.retrieval.expandFilteredContextThroughLinks.name": "توسيع الملفات المُرشَّحة عبر الروابط",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "عندما تكون الملفات المرفقة في وضع التصفية، ابحث أيضًا في جيرانها المرتبطين في الرسم البياني.",
  "settings.retrieval.graphDepth.name": "عمق الرسم البياني",
  "settings.retrieval.graphDepth.desc":
    "العمق 1 يتبع الروابط المباشرة والتضمينات والروابط العكسية. العمق 2 مخصص للتصحيح المتقدم.",
  "settings.retrieval.search.heading": "البحث",
  "settings.retrieval.expandSearchQuery.name": "توسيع استعلام البحث",
  "settings.retrieval.expandSearchQuery.desc":
    "إنشاء صيغ للاستعلام بلغات مختلفة قبل الاسترجاع للعثور على الملاحظات المكتوبة بلغات أخرى. يستهلك استدعاءً إضافيًا لنموذج المحادثة لكل بحث.",
  "settings.retrieval.calculations.heading": "الحسابات",
  "settings.retrieval.scriptCalculations.name": "حسابات في بيئة معزولة",
  "settings.retrieval.scriptCalculations.desc":
    "يسمح لوكيل البحث بحساب الأرقام المشتقة (النسب المئوية والتحويلات والمجاميع) بلغة JavaScript في بيئة معزولة دون الوصول إلى الشبكة أو الخزنة. يظهر الكود والنتيجة في السلسلة.",
  "settings.retrieval.web.heading": "الويب",
  "settings.retrieval.useWebWhenFreshnessNeeded.name": "استخدام الويب لأسئلة الحداثة",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "منح أدلة الويب حصة أكبر عندما يطلب السؤال معلومات حالية أو أحدث أو أسعارًا أو إصدارات.",
  "settings.retrieval.webIndex.enabled.name": "استخدام فهرس الويب",
  "settings.retrieval.webIndex.enabled.desc":
    "حفظ صفحات الويب التي تقرؤها الدردشة في فهرس خاص بها والبحث فيها حسب المعنى. عند إيقافه تُقرأ الصفحات مباشرةً في كل الأوضاع وبجميع مستويات العمق.",
  "settings.retrieval.webIndex.model.name": "نموذج فهرس الويب",
  "settings.retrieval.webIndex.model.desc":
    "نموذج التضمين المستخدم لصفحات الويب. تُؤخذ أحجام المقاطع والدفعات من ملف الفهرس النشط.",
  "settings.retrieval.webIndex.model.fromIndexProfile": "من ملف الفهرس النشط",
  "settings.retrieval.webIndex.model.deletedOption": "ملف محذوف",
  "settings.retrieval.webIndex.model.issue.missing":
    "حُذف ملف نموذج التضمين المختار. تُقرأ الصفحات مباشرةً.",
  "settings.retrieval.webIndex.model.issue.noServer":
    "حُذف خادم ملف نموذج التضمين المختار. تُقرأ الصفحات مباشرةً.",
  "settings.retrieval.webIndex.model.issue.suspended":
    "ملف نموذج التضمين المختار معلّق: {reason} تُقرأ الصفحات مباشرةً.",
  "settings.retrieval.webIndex.model.issue.noModel":
    "لا يوجد نموذج محدد في ملف نموذج التضمين المختار. تُقرأ الصفحات مباشرةً.",
  "settings.retrieval.webIndex.model.issue.noEmbeddings":
    "النموذج المختار لا يستطيع إنشاء تضمينات. تُقرأ الصفحات مباشرةً.",
  "settings.retrieval.pageReader.name": "نموذج قراءة الصفحات",
  "settings.retrieval.pageReader.desc":
    "نموذج دردشة يقرأ الصفحات المحمّلة للإجابة عن سؤال التشغيل ويعيد اقتباسات. النموذج السريع بلا استدلال يقلل التكلفة والوقت. يُرسل نص الصفحات والسؤال ورسالة المستخدم السابقة إلى خادمه.",
  "settings.retrieval.pageReader.fromRun": "مثل نموذج الدردشة",
  "settings.retrieval.pageReader.issue.missing":
    "حُذف نموذج قراءة الصفحات المختار. يقرأ نموذج الدردشة الصفحات.",
  "settings.retrieval.pageReader.issue.noServer":
    "حُذف خادم نموذج قراءة الصفحات المختار. يقرأ نموذج الدردشة الصفحات.",
  "settings.retrieval.pageReader.issue.suspended":
    "نموذج قراءة الصفحات المختار معلّق: {reason} يقرأ نموذج الدردشة الصفحات.",
  "settings.retrieval.pageReader.issue.noModel":
    "لم يُحدَّد نموذج في ملف قراءة الصفحات المختار. يقرأ نموذج الدردشة الصفحات.",
  "settings.retrieval.webIndex.chatLimit.name": "حد الحجم لكل دردشة",
  "settings.retrieval.webIndex.chatLimit.desc":
    "عندما يتجاوز فهرس الدردشة هذا الحجم تُحذف صفحاته غير المستشهد بها.",
  "settings.retrieval.webIndex.totalLimit.name": "حد الحجم لكل الدردشات",
  "settings.retrieval.webIndex.totalLimit.desc":
    "عندما تتجاوز فهارس الدردشات مجتمعةً هذا الحجم تُحذف الصفحات غير المستشهد بها من الدردشات الأقدم استخدامًا أولًا.",
  "settings.retrieval.webIndex.totalLimit.used": "المستخدم حاليًا: {size}.",
  "settings.retrieval.webIndex.megabytes": "{value} م.ب",

  "settings.newChatDefaults.heading": "الإعدادات الافتراضية للمحادثة الجديدة",
  "settings.newChatDefaults.desc":
    "التهيئة الأولية لكل محادثة جديدة. تحتفظ المحادثات المحفوظة بإعداداتها الخاصة.",
  "settings.newChatDefaults.source.name": "المصدر الافتراضي",
  "settings.newChatDefaults.source.desc": "مصادر الأدلة التي تبدأ بها المحادثة الجديدة.",
  "settings.newChatDefaults.source.none": "بلا",
  "settings.newChatDefaults.source.indexOnly": "الفهرس",
  "settings.newChatDefaults.source.webOnly": "الويب",
  "settings.newChatDefaults.source.indexAndWeb": "الفهرس + الويب",
  "settings.newChatDefaults.index.name": "الفهرس الافتراضي",
  "settings.newChatDefaults.index.desc":
    "ملف الفهرس الذي تبدأ به المحادثة الجديدة، ويُستخدم كلما شمل المصدر الفهرس.",
  "settings.newChatDefaults.index.empty": "لا توجد ملفات فهرس متاحة",
  "settings.newChatDefaults.mode.name": "الوضع الافتراضي",
  "settings.newChatDefaults.mode.desc": "وضع البحث الذي تبدأ به المحادثة الجديدة.",
  "settings.newChatDefaults.mode.descBlocked": "وضع البحث الذي تبدأ به المحادثة الجديدة. {hint}",
  "settings.newChatDefaults.mode.thinkingUnavailable":
    "يتطلب وضع التفكير نموذج محادثة بقدرة وكيل مُتحقَّق منها. اختبر قدرات النموذج لتفعيله.",
  "settings.newChatDefaults.mode.instant": "فوري",
  "settings.newChatDefaults.mode.thinking": "تفكير",
  "settings.newChatDefaults.model.name": "النموذج الافتراضي",
  "settings.newChatDefaults.model.desc": "ملف نموذج المحادثة الذي تبدأ به المحادثة الجديدة.",
  "settings.newChatDefaults.model.empty": "لا توجد ملفات نماذج محادثة متاحة",
  "settings.newChatDefaults.activeFile.name": "تضمين الملف النشط كسياق",
  "settings.newChatDefaults.activeFile.desc":
    "تضمين الملف المدعوم المفتوح حاليًا تلقائيًا كسياق صريح للمحادثة.",

  "settings.webSources.heading": "المصادر الخارجية",
  "settings.webSources.desc":
    "بحث ويب عبر المصادر المفعّلة. يُرسل السؤال المكتوب فقط، ولا يُرسل أبدًا محتوى الخزنة.",
  "settings.webSources.count": "{enabled} من {total} مفعّل",
  "settings.webSources.column.source": "المصدر",
  "settings.webSources.column.actions": "الإجراءات",
  "settings.webSources.column.state": "الحالة",
  "settings.webSources.categoryCount": "{category} · {enabled}/{total}",
  "settings.webSources.category.serp": "بحث ويب عام",
  "settings.webSources.category.neural": "بحث بالذكاء الاصطناعي",
  "settings.webSources.category.academic": "أكاديمي",
  "settings.webSources.category.encyclopedia": "موسوعة",
  "settings.webSources.category.community": "المطورون والمجتمع",
  "settings.webSources.category.news": "أخبار",
  "settings.webSources.category.fetch": "جلب الصفحة كخيار احتياطي",
  "settings.webSources.category.image": "بحث الصور",
  "settings.webSources.activation.off": "مُعطّل",
  "settings.webSources.activation.auto": "تلقائي — يُستخدم عندما يختاره المخطِّط",
  "settings.webSources.activation.always": "دائمًا — يُستعلم في كل بحث ويب",
  "settings.webSources.issue.unauthorized": "رُفضت بيانات الاعتماد — تحقق من مفتاح API",
  "settings.webSources.issue.rateLimited": "تم تجاوز حد المعدل — ستُعاد المحاولة تلقائيًا لاحقًا",
  "settings.webSources.issue.paymentRequired":
    "الدفع مطلوب — نفدت الحصة أو الرصيد؛ ستُعاد المحاولة لاحقًا",
  "settings.webSources.setUp": "إعداد…",
  "settings.webSources.setUpAria": "إعداد {source}",
  "settings.webSources.configure": "تهيئة {source}",
  "settings.webSources.lampIssueTitle": '{issue} — انقر للتبديل إلى "{next}"',
  "settings.webSources.lampTitle": '{source}: {current} — انقر للتبديل إلى "{next}"',
  "settings.webSources.meta.required": "مطلوب: {fields}",
  "settings.webSources.meta.configured": "تمت التهيئة",
  "settings.webSources.manage": "إدارة…",
  "settings.webSources.noneEnabled": "لا مصادر مفعّلة",
  "settings.webSources.configureAction": "تهيئة…",
  "settings.webSources.activationShort.off": "متوقف",
  "settings.webSources.activationShort.auto": "تلقائي",
  "settings.webSources.activationShort.always": "دائمًا",
  "settings.webSources.summaryMore": "+{count}",
  "settings.webSources.resetIssue": "إعادة ضبط المشكلة",
  "settings.webSources.managerTitle": "المصادر الخارجية",

  "settings.webSourceModal.title": "تهيئة {source}",
  "settings.webSourceModal.info": "{note}. ",
  "settings.webSourceModal.providerDocs": "وثائق المزوّد",
  "settings.webSourceModal.field.optional": "اختياري.",
  "settings.webSourceModal.field.required": "مطلوب لتفعيل هذا المصدر.",
  "settings.webSourceModal.imageSearch.name": "استخدامه لبحث الصور",
  "settings.webSourceModal.imageSearch.desc":
    "معطّل افتراضيًا. عند التفعيل، قد يستعلم search_images نقطة نهاية الصور لهذا المحرك، وهو ما يستهلك الحصة نفسها المخصصة للبحث النصي.",
  "settings.webSourceModal.disabledNotice": "تم تعطيل {source}: بيانات الاعتماد المطلوبة مفقودة.",
};
