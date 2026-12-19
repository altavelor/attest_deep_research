import type { EnSettingsMessages } from "../en/settings";

export const settings: EnSettingsMessages = {
  "settings.language.heading": "语言",
  "settings.language.name": "界面语言",
  "settings.language.desc": "Attest 界面的语言。无需重启 Obsidian 即可生效。",
  "settings.language.auto": "自动（跟随 Obsidian）",

  "settings.tab.heading": "Attest",
  "settings.tab.quickStart.title": "快速开始",
  "settings.tab.quickStart.steps": "1. 添加服务器 → 2. 添加聊天模型 → 3.（可选）添加索引",
  "settings.tab.gateHint": "请先添加聊天模型配置",
  "settings.tab.setup.name": "设置向导",
  "settings.tab.setup.rerunDesc": "重新打开向导并填入当前设置，更新它此前创建的配置。",
  "settings.tab.setup.rerunAction": "重新运行设置",
  "settings.tab.setup.action": "运行设置",

  "settings.advanced.debugMode.name": "调试模式",
  "settings.advanced.debugMode.desc": "记录插件请求与响应详情。API 密钥会被隐去。",

  "settings.retrieval.heading": "检索",
  "settings.retrieval.desc": "控制 Attest 回答前如何查找本地、图谱、索引、文档和网络证据。",
  "settings.retrieval.graph.heading": "Obsidian 图谱",
  "settings.retrieval.useLinkedNotes.name": "使用关联笔记",
  "settings.retrieval.useLinkedNotes.desc":
    "检索前从 @提及、当前文件和已包含的附件中发现关联笔记。",
  "settings.retrieval.includeBacklinks.name": "包含反向链接",
  "settings.retrieval.includeBacklinks.desc":
    "将一跳反向链接作为图谱候选。反向链接笔记不再继续展开。",
  "settings.retrieval.expandFilteredContextThroughLinks.name": "通过链接扩展已过滤文件",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "当附加文件处于过滤模式时，同时搜索其图谱中的关联邻居。",
  "settings.retrieval.graphDepth.name": "图谱深度",
  "settings.retrieval.graphDepth.desc":
    "深度 1 跟随直接链接、嵌入和反向链接。深度 2 仅用于高级调试。",
  "settings.retrieval.search.heading": "搜索",
  "settings.retrieval.expandSearchQuery.name": "扩展搜索查询",
  "settings.retrieval.expandSearchQuery.desc":
    "检索前生成跨语言查询变体，以便找到用其他语言撰写的笔记。每次搜索会额外调用一次聊天模型。",
  "settings.retrieval.calculations.heading": "计算",
  "settings.retrieval.scriptCalculations.name": "沙箱计算",
  "settings.retrieval.scriptCalculations.desc":
    "允许研究代理在隔离沙箱中用 JavaScript 计算派生数字（百分比、单位换算、求和），沙箱无法访问网络或库。代码和结果会显示在链路中。",
  "settings.retrieval.web.heading": "网络",
  "settings.retrieval.useWebWhenFreshnessNeeded.name": "时效性问题使用网络",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "当问题涉及当前、最新、价格或发布信息时，为网络证据分配更多预算。",
  "settings.retrieval.webIndex.enabled.name": "使用网页索引",
  "settings.retrieval.webIndex.enabled.desc":
    "将对话读取过的网页保存在该对话专属的索引中，并按语义搜索。关闭后，所有模式和任何深度都直接读取网页。",
  "settings.retrieval.webIndex.model.name": "网页索引模型",
  "settings.retrieval.webIndex.model.desc":
    "用于网页的嵌入模型。分块大小和批量大小取自当前使用的索引配置。",
  "settings.retrieval.webIndex.model.fromIndexProfile": "沿用当前索引配置",
  "settings.retrieval.webIndex.model.deletedOption": "已删除的配置",
  "settings.retrieval.webIndex.model.issue.missing": "所选嵌入模型配置已被删除。将直接读取网页。",
  "settings.retrieval.webIndex.model.issue.noServer":
    "所选嵌入模型配置的服务器已被删除。将直接读取网页。",
  "settings.retrieval.webIndex.model.issue.suspended":
    "所选嵌入模型配置已暂停：{reason} 将直接读取网页。",
  "settings.retrieval.webIndex.model.issue.noModel": "所选嵌入模型配置未选择模型。将直接读取网页。",
  "settings.retrieval.webIndex.model.issue.noEmbeddings":
    "所选模型无法生成嵌入向量。将直接读取网页。",
  "settings.retrieval.pageReader.name": "网页阅读模型",
  "settings.retrieval.pageReader.desc":
    "针对一次运行的问题阅读已加载网页并返回引文的对话模型。不带推理的快速模型可降低成本和耗时。网页文本、问题和用户的上一条消息会发送到其服务器。",
  "settings.retrieval.pageReader.fromRun": "与对话模型相同",
  "settings.retrieval.pageReader.issue.missing": "所选的网页阅读模型已被删除。由对话模型阅读网页。",
  "settings.retrieval.pageReader.issue.noServer":
    "所选网页阅读模型的服务器已被删除。由对话模型阅读网页。",
  "settings.retrieval.pageReader.issue.suspended":
    "所选的网页阅读模型已暂停：{reason} 由对话模型阅读网页。",
  "settings.retrieval.pageReader.issue.noModel":
    "所选网页阅读模型未选择具体模型。由对话模型阅读网页。",
  "settings.retrieval.webIndex.chatLimit.name": "单个对话的大小上限",
  "settings.retrieval.webIndex.chatLimit.desc":
    "当某个对话的索引超过此大小时，将移除其中未被引用的网页。",
  "settings.retrieval.webIndex.totalLimit.name": "所有对话的大小上限",
  "settings.retrieval.webIndex.totalLimit.desc":
    "当所有对话索引的总大小超过此值时，优先从最久未使用的对话中移除未被引用的网页。",
  "settings.retrieval.webIndex.totalLimit.used": "当前占用：{size}。",
  "settings.retrieval.webIndex.megabytes": "{value} MB",

  "settings.newChatDefaults.heading": "新聊天默认设置",
  "settings.newChatDefaults.desc": "每个新聊天的初始配置。已保存的聊天保留各自的设置。",
  "settings.newChatDefaults.source.name": "默认来源",
  "settings.newChatDefaults.source.desc": "新聊天启动时使用的证据来源。",
  "settings.newChatDefaults.source.none": "无",
  "settings.newChatDefaults.source.indexOnly": "索引",
  "settings.newChatDefaults.source.webOnly": "网络",
  "settings.newChatDefaults.source.indexAndWeb": "索引 + 网络",
  "settings.newChatDefaults.index.name": "默认索引",
  "settings.newChatDefaults.index.desc": "新聊天启动时使用的索引配置，在来源包含索引时生效。",
  "settings.newChatDefaults.index.empty": "没有可用的索引配置",
  "settings.newChatDefaults.mode.name": "默认模式",
  "settings.newChatDefaults.mode.desc": "新聊天启动时使用的研究模式。",
  "settings.newChatDefaults.mode.descBlocked": "新聊天启动时使用的研究模式。{hint}",
  "settings.newChatDefaults.mode.thinkingUnavailable":
    "深度思考需要已验证 Agent 能力的聊天模型。请测试该模型的能力后启用。",
  "settings.newChatDefaults.mode.instant": "即时",
  "settings.newChatDefaults.mode.thinking": "深度思考",
  "settings.newChatDefaults.model.name": "默认模型",
  "settings.newChatDefaults.model.desc": "新聊天启动时使用的聊天模型配置。",
  "settings.newChatDefaults.model.empty": "没有可用的聊天模型配置",
  "settings.newChatDefaults.activeFile.name": "将当前文件作为上下文",
  "settings.newChatDefaults.activeFile.desc": "自动将当前打开的受支持文件作为聊天的显式上下文。",

  "settings.webSources.heading": "外部来源",
  "settings.webSources.desc":
    "在已启用的来源中进行网络搜索。仅发送所输入的问题，绝不发送仓库内容。",
  "settings.webSources.count": "已启用 {enabled}/{total}",
  "settings.webSources.column.source": "来源",
  "settings.webSources.column.actions": "操作",
  "settings.webSources.column.state": "状态",
  "settings.webSources.categoryCount": "{category} · {enabled}/{total}",
  "settings.webSources.category.serp": "通用网络搜索",
  "settings.webSources.category.neural": "AI 搜索",
  "settings.webSources.category.academic": "学术",
  "settings.webSources.category.encyclopedia": "百科",
  "settings.webSources.category.community": "开发者与社区",
  "settings.webSources.category.news": "新闻",
  "settings.webSources.category.fetch": "网页抓取兜底",
  "settings.webSources.category.image": "图片搜索",
  "settings.webSources.activation.off": "关闭",
  "settings.webSources.activation.auto": "自动 — 由规划器选中时使用",
  "settings.webSources.activation.always": "始终 — 每次网络搜索都查询",
  "settings.webSources.issue.unauthorized": "凭据被拒绝 — 请检查 API 密钥",
  "settings.webSources.issue.rateLimited": "已超出速率限制 — 稍后自动重试",
  "settings.webSources.issue.paymentRequired": "需要付费 — 配额或余额已用尽；稍后重试",
  "settings.webSources.setUp": "配置…",
  "settings.webSources.setUpAria": "配置 {source}",
  "settings.webSources.configure": "配置 {source}",
  "settings.webSources.lampIssueTitle": "{issue} — 点击切换为“{next}”",
  "settings.webSources.lampTitle": "{source}：{current} — 点击切换为“{next}”",
  "settings.webSources.meta.required": "需要 {fields}",
  "settings.webSources.meta.configured": "已配置",
  "settings.webSources.manage": "管理…",
  "settings.webSources.noneEnabled": "未启用任何来源",
  "settings.webSources.configureAction": "配置…",
  "settings.webSources.activationShort.off": "关闭",
  "settings.webSources.activationShort.auto": "自动",
  "settings.webSources.activationShort.always": "始终",
  "settings.webSources.summaryMore": "+{count}",
  "settings.webSources.resetIssue": "重置问题",
  "settings.webSources.managerTitle": "外部来源",

  "settings.webSourceModal.title": "配置 {source}",
  "settings.webSourceModal.info": "{note}。",
  "settings.webSourceModal.providerDocs": "服务商文档",
  "settings.webSourceModal.field.optional": "可选。",
  "settings.webSourceModal.field.required": "启用该来源所必需。",
  "settings.webSourceModal.imageSearch.name": "用于图片搜索",
  "settings.webSourceModal.imageSearch.desc":
    "默认关闭。开启后，search_images 可调用该引擎的图片接口，其消耗与文本搜索共用同一配额。",
  "settings.webSourceModal.disabledNotice": "{source} 已禁用：缺少必需的凭据。",
};
