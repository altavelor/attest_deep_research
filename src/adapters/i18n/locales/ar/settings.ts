import type { EnSettingsMessages } from "../en/settings";

export const settings: EnSettingsMessages = {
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

  "settings.advanced.systemPromptAdditions.name": "تعليمات إضافية لموجّه النظام",
  "settings.advanced.systemPromptAdditions.desc":
    "تُرسل هذه التعليمات مع موجّه النظام القياسي في محادثات Instant وThinking. اترك الحقل فارغًا لاستخدام الموجّه القياسي وحده.",
  "settings.advanced.systemPromptAdditions.saveError": "تعذّر حفظ التعليمات الإضافية لموجّه النظام.",

  "settings.advanced.debugMode.name": "وضع التصحيح",
  "settings.advanced.debugMode.desc": "تسجيل تفاصيل طلبات الإضافة واستجاباتها. تُحجب مفاتيح API.",
  "settings.advanced.deleteChats.name": "حذف كل المحادثات",
  "settings.advanced.deleteChats.desc":
    "يحذف نهائيًا كل المحادثات المحفوظة وصفحات الويب المحفوظة معها. تبقى المحادثات الجارية. لا يمكن التراجع عن ذلك.",
  "settings.advanced.deleteChats.action": "حذف",
  "settings.advanced.deleteChats.confirmTitle": "حذف كل المحادثات؟",
  "settings.advanced.deleteChats.confirmText":
    "ستُحذف كل المحادثات المحفوظة نهائيًا. تبقى المحادثات الجارية.",
  "settings.advanced.deleteChats.confirm": "حذف",
  "settings.advanced.deleteChats.done": "المحادثات المحذوفة: {count}.",
  "settings.advanced.deleteChats.incomplete":
    "المحادثات المحذوفة: {deleted}. غير المحذوفة: {rest} (جارية أو تعذّر حذفها).",
  "settings.advanced.deleteChats.pagesKept":
    "تعذّر حذف صفحات الويب المحفوظة لـ {count} من المحادثات المحذوفة. اضغط حذف مرة أخرى لإعادة المحاولة.",

  "settings.dataSources.heading": "مصادر البيانات",
  "settings.dataSources.desc": "ما يمكن للمحادثة قراءته إلى جانب معرفة النموذج نفسه.",
  "settings.general.heading": "عام",
  "settings.retrieval.heading": "الاسترجاع",
  "settings.retrieval.desc": "أين يبحث Attest قبل أن يجيب.",
  "settings.retrieval.graph.heading": "رسم Obsidian البياني",
  "settings.retrieval.group.searchCalc.heading": "البحث والحسابات",
  "settings.retrieval.useLinkedNotes.name": "استخدام الملاحظات المرتبطة",
  "settings.retrieval.useLinkedNotes.desc": "اتبع الروابط من إشارات @ والملف النشط والمرفقات.",
  "settings.retrieval.includeBacklinks.name": "تضمين الروابط العكسية",
  "settings.retrieval.includeBacklinks.desc":
    "أضف الملاحظات التي ترتبط بتلك الملاحظات، بخطوة واحدة.",
  "settings.retrieval.expandFilteredContextThroughLinks.name": "توسيع الملفات المُرشَّحة عبر الروابط",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "ابحث أيضاً في الجيران المرتبطين بالملفات المرفقة في وضع التصفية.",
  "settings.retrieval.graphDepth.name": "عمق الرسم البياني",
  "settings.retrieval.graphDepth.desc": "العمق 1: الروابط المباشرة والتضمينات والروابط العكسية.",
  "settings.retrieval.expandSearchQuery.name": "توسيع استعلام البحث",
  "settings.retrieval.expandSearchQuery.desc":
    "ابحث بلغات أخرى أيضاً؛ استدعاء إضافي للنموذج لكل بحث.",
  "settings.retrieval.scriptCalculations.name": "حسابات في بيئة معزولة",
  "settings.retrieval.scriptCalculations.desc":
    "دع الوكيل ينفذ JavaScript في بيئة معزولة (بلا شبكة ولا مخزن).",
  "settings.retrieval.web.heading": "الويب",
  "settings.retrieval.useWebWhenFreshnessNeeded.name": "استخدام الويب لأسئلة الحداثة",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "امنح أدلة الويب ميزانية أكبر للأسئلة عن الجديد أو الأحدث.",
  "settings.retrieval.webIndex.enabled.name": "استخدام فهرس المصادر الخارجية",
  "settings.retrieval.webIndex.enabled.desc":
    "حفظ صفحات الويب التي تقرؤها الدردشة في فهرس خاص بها والبحث فيها حسب المعنى. عند إيقافه تُقرأ الصفحات مباشرةً في كل الأوضاع وبجميع مستويات العمق.",
  "settings.retrieval.webIndex.model.name": "نموذج فهرس المصادر الخارجية",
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
    "نموذج سريع يقرأ الصفحات المحمّلة ويعيد اقتباسات. نص الصفحات وسؤالك ورسالتك السابقة تذهب إلى خادمه.",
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
    "بعد هذا الحجم تُحذف الصفحات غير المقتبسة من الدردشة.",
  "settings.retrieval.webIndex.totalLimit.name": "حد الحجم لكل الدردشات",
  "settings.retrieval.webIndex.totalLimit.desc":
    "بعد هذا الحجم تُحذف أولاً الصفحات غير المقتبسة من الدردشات الأقل استخداماً مؤخراً.",
  "settings.retrieval.webIndex.totalLimit.used": "المستخدم حاليًا: {size}.",
  "settings.retrieval.webIndex.megabytes": "{value} م.ب",
  "settings.retrieval.webIndex.unit.mb": "م.ب",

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
  "settings.webSources.summaryMore": "+{count}",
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
