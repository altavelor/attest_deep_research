import type { EnSettingsMessages } from "../en/settings";

export const settings: EnSettingsMessages = {
  "settings.language.name": "Idioma de la interfaz",
  "settings.language.desc": "Idioma de la interfaz de Attest. Se aplica sin reiniciar Obsidian.",
  "settings.language.auto": "Automático (según Obsidian)",

  "settings.tab.heading": "Attest",
  "settings.tab.quickStart.title": "Inicio rápido",
  "settings.tab.quickStart.steps":
    "1. Añadir un servidor → 2. Añadir un modelo de chat → 3. (opcional) Añadir un índice",
  "settings.tab.gateHint": "Añadir primero un perfil de modelo de chat",
  "settings.tab.setup.name": "Asistente de configuración",
  "settings.tab.setup.rerunDesc":
    "Vuelve a abrir el asistente con tu configuración actual y actualiza los perfiles que creó.",
  "settings.tab.setup.rerunAction": "Volver a configurar",
  "settings.tab.setup.action": "Iniciar configuración",

  "settings.advanced.systemPromptAdditions.name":
    "Instrucciones adicionales del prompt del sistema",
  "settings.advanced.systemPromptAdditions.desc":
    "Estas instrucciones se envían junto con el prompt del sistema estándar en los chats Instant y Thinking. Deja el campo vacío para usar solo el prompt estándar.",
  "settings.advanced.systemPromptAdditions.saveError":
    "No se pudieron guardar las instrucciones adicionales.",

  "settings.advanced.debugMode.name": "Modo de depuración",
  "settings.advanced.debugMode.desc":
    "Registrar los detalles de las peticiones y respuestas del plugin. Las claves de API se ocultan.",
  "settings.advanced.deleteChats.name": "Eliminar todos los chats",
  "settings.advanced.deleteChats.desc":
    "Elimina de forma permanente todos los chats guardados y sus páginas web guardadas. Los chats en ejecución se conservan. No se puede deshacer.",
  "settings.advanced.deleteChats.action": "Eliminar",
  "settings.advanced.deleteChats.confirmTitle": "¿Eliminar todos los chats?",
  "settings.advanced.deleteChats.confirmText":
    "Todos los chats guardados se eliminarán de forma permanente. Los chats en ejecución se conservan.",
  "settings.advanced.deleteChats.confirm": "Eliminar",
  "settings.advanced.deleteChats.done": "Chats eliminados: {count}.",
  "settings.advanced.deleteChats.incomplete":
    "Chats eliminados: {deleted}. No eliminados: {rest} (en ejecución o no se pudieron eliminar).",
  "settings.advanced.deleteChats.pagesKept":
    "No se pudieron eliminar las páginas web guardadas de {count} chats eliminados. Vuelve a pulsar Eliminar para reintentarlo.",

  "settings.dataSources.heading": "Fuentes de datos",
  "settings.dataSources.desc":
    "Lo que el chat puede leer además del conocimiento propio del modelo.",
  "settings.general.heading": "General",
  "settings.retrieval.heading": "Recuperación",
  "settings.retrieval.desc": "Dónde busca Attest antes de responder.",
  "settings.retrieval.graph.heading": "Grafo de Obsidian",
  "settings.retrieval.group.searchCalc.heading": "Búsqueda y cálculos",
  "settings.retrieval.useLinkedNotes.name": "Usar notas enlazadas",
  "settings.retrieval.useLinkedNotes.desc":
    "Seguir enlaces de @menciones, el archivo activo y los adjuntos.",
  "settings.retrieval.includeBacklinks.name": "Incluir enlaces entrantes",
  "settings.retrieval.includeBacklinks.desc":
    "Añadir las notas que enlazan a esas notas, a un salto.",
  "settings.retrieval.expandFilteredContextThroughLinks.name":
    "Ampliar los archivos filtrados a través de enlaces",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "Buscar también en los vecinos enlazados de los archivos adjuntos en modo Filtro.",
  "settings.retrieval.graphDepth.name": "Profundidad del grafo",
  "settings.retrieval.graphDepth.desc":
    "Profundidad 1: enlaces directos, incrustaciones y enlaces entrantes.",
  "settings.retrieval.expandSearchQuery.name": "Ampliar la consulta de búsqueda",
  "settings.retrieval.expandSearchQuery.desc":
    "Buscar también en otros idiomas; una llamada extra al modelo por búsqueda.",
  "settings.retrieval.scriptCalculations.name": "Cálculos en entorno aislado",
  "settings.retrieval.scriptCalculations.desc":
    "El agente ejecuta JavaScript en un entorno aislado (sin red ni bóveda).",
  "settings.retrieval.web.heading": "Web",
  "settings.retrieval.useWebWhenFreshnessNeeded.name": "Usar la web para preguntas de actualidad",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "Dar más presupuesto a la evidencia web en preguntas de actualidad o novedades.",
  "settings.retrieval.webIndex.enabled.name": "Usar el índice de fuentes externas",
  "settings.retrieval.webIndex.enabled.desc":
    "Guardar las páginas web que lee un chat en un índice propio de ese chat y buscarlas por significado. Si se desactiva, las páginas se leen directamente, en todos los modos y profundidades.",
  "settings.retrieval.webIndex.model.name": "Modelo del índice de fuentes externas",
  "settings.retrieval.webIndex.model.desc":
    "Modelo de embeddings para las páginas web. Los tamaños de fragmento y de lote se toman del perfil de índice activo.",
  "settings.retrieval.webIndex.model.fromIndexProfile": "Del perfil de índice activo",
  "settings.retrieval.webIndex.model.deletedOption": "Perfil eliminado",
  "settings.retrieval.webIndex.model.issue.missing":
    "El perfil de modelo de embeddings elegido se ha eliminado. Las páginas se leen directamente.",
  "settings.retrieval.webIndex.model.issue.noServer":
    "El servidor del perfil de modelo de embeddings elegido se ha eliminado. Las páginas se leen directamente.",
  "settings.retrieval.webIndex.model.issue.suspended":
    "El perfil de modelo de embeddings elegido está suspendido: {reason} Las páginas se leen directamente.",
  "settings.retrieval.webIndex.model.issue.noModel":
    "El perfil de modelo de embeddings elegido no tiene ningún modelo seleccionado. Las páginas se leen directamente.",
  "settings.retrieval.webIndex.model.issue.noEmbeddings":
    "El modelo elegido no puede crear embeddings. Las páginas se leen directamente.",
  "settings.retrieval.pageReader.name": "Modelo de lectura de páginas",
  "settings.retrieval.pageReader.desc":
    "Un modelo rápido lee las páginas cargadas y devuelve citas. El texto de las páginas, tu pregunta y tu mensaje anterior van a su servidor.",
  "settings.retrieval.pageReader.fromRun": "El mismo que el modelo de chat",
  "settings.retrieval.pageReader.issue.missing":
    "El modelo de lectura de páginas elegido se eliminó. El modelo de chat lee las páginas.",
  "settings.retrieval.pageReader.issue.noServer":
    "Se eliminó el servidor del modelo de lectura de páginas elegido. El modelo de chat lee las páginas.",
  "settings.retrieval.pageReader.issue.suspended":
    "El modelo de lectura de páginas elegido está suspendido: {reason} El modelo de chat lee las páginas.",
  "settings.retrieval.pageReader.issue.noModel":
    "El modelo de lectura de páginas elegido no tiene ningún modelo seleccionado. El modelo de chat lee las páginas.",
  "settings.retrieval.webIndex.chatLimit.name": "Límite de tamaño por chat",
  "settings.retrieval.webIndex.chatLimit.desc":
    "Pasado este tamaño, se eliminan las páginas no citadas de un chat.",
  "settings.retrieval.webIndex.totalLimit.name": "Límite de tamaño para todos los chats",
  "settings.retrieval.webIndex.totalLimit.desc":
    "Pasado este tamaño, se eliminan primero las páginas no citadas de los chats menos usados recientemente.",
  "settings.retrieval.webIndex.totalLimit.used": "En uso ahora: {size}.",
  "settings.retrieval.webIndex.megabytes": "{value} MB",
  "settings.retrieval.webIndex.unit.mb": "MB",

  "settings.newChatDefaults.heading": "Valores por defecto de los chats nuevos",
  "settings.newChatDefaults.desc":
    "Configuración inicial de cada chat nuevo. Los chats guardados conservan sus propios ajustes.",
  "settings.newChatDefaults.source.name": "Fuente por defecto",
  "settings.newChatDefaults.source.desc":
    "Fuentes de evidencias con las que empieza un chat nuevo.",
  "settings.newChatDefaults.source.none": "Ninguna",
  "settings.newChatDefaults.source.indexOnly": "Índice",
  "settings.newChatDefaults.source.webOnly": "Web",
  "settings.newChatDefaults.source.indexAndWeb": "Índice + Web",
  "settings.newChatDefaults.index.name": "Índice por defecto",
  "settings.newChatDefaults.index.desc":
    "Perfil de índice con el que empieza un chat nuevo, usado siempre que la fuente incluya el índice.",
  "settings.newChatDefaults.index.empty": "No hay perfiles de índice disponibles",
  "settings.newChatDefaults.mode.name": "Modo por defecto",
  "settings.newChatDefaults.mode.desc": "Modo de investigación con el que empieza un chat nuevo.",
  "settings.newChatDefaults.mode.descBlocked":
    "Modo de investigación con el que empieza un chat nuevo. {hint}",
  "settings.newChatDefaults.mode.thinkingUnavailable":
    "El modo Reflexivo necesita un modelo de chat con la capacidad de agente verificada. Probar las capacidades del modelo para activarlo.",
  "settings.newChatDefaults.mode.instant": "Instantáneo",
  "settings.newChatDefaults.mode.thinking": "Reflexivo",
  "settings.newChatDefaults.model.name": "Modelo por defecto",
  "settings.newChatDefaults.model.desc":
    "Perfil de modelo de chat con el que empieza un chat nuevo.",
  "settings.newChatDefaults.model.empty": "No hay perfiles de modelo de chat disponibles",
  "settings.newChatDefaults.activeFile.name": "Incluir el archivo activo como contexto",
  "settings.newChatDefaults.activeFile.desc":
    "Incluir automáticamente el archivo compatible abierto como contexto explícito del chat.",

  "settings.webSources.heading": "Fuentes externas",
  "settings.webSources.desc":
    "Búsqueda web en las fuentes activadas. Solo se envía la pregunta escrita, nunca contenido de la bóveda.",
  "settings.webSources.count": "{enabled} de {total} activadas",
  "settings.webSources.column.source": "Fuente",
  "settings.webSources.column.actions": "Acciones",
  "settings.webSources.column.state": "Estado",
  "settings.webSources.categoryCount": "{category} · {enabled}/{total}",
  "settings.webSources.category.serp": "Búsqueda web general",
  "settings.webSources.category.neural": "Búsqueda con IA",
  "settings.webSources.category.academic": "Académica",
  "settings.webSources.category.encyclopedia": "Enciclopedia",
  "settings.webSources.category.community": "Desarrollo y comunidad",
  "settings.webSources.category.news": "Noticias",
  "settings.webSources.category.fetch": "Descarga de página como alternativa",
  "settings.webSources.category.image": "Búsqueda de imágenes",
  "settings.webSources.activation.off": "Desactivada",
  "settings.webSources.activation.auto": "Automática — se usa cuando el planificador la elige",
  "settings.webSources.activation.always": "Siempre — se consulta en cada búsqueda web",
  "settings.webSources.issue.unauthorized": "Credenciales rechazadas — revisar la clave de API",
  "settings.webSources.issue.rateLimited":
    "Límite de peticiones superado — se reintentará automáticamente más tarde",
  "settings.webSources.issue.paymentRequired":
    "Pago requerido — la cuota o el saldo se agotó; se reintentará más tarde",
  "settings.webSources.setUp": "Configurar…",
  "settings.webSources.setUpAria": "Configurar {source}",
  "settings.webSources.configure": "Configurar {source}",
  "settings.webSources.lampIssueTitle": '{issue} — hacer clic para cambiar a "{next}"',
  "settings.webSources.lampTitle": '{source}: {current} — hacer clic para cambiar a "{next}"',
  "settings.webSources.meta.required": "{fields} obligatorios",
  "settings.webSources.meta.configured": "configurada",
  "settings.webSources.manage": "Gestionar…",
  "settings.webSources.noneEnabled": "Ninguna activada",
  "settings.webSources.summaryMore": "+{count}",
  "settings.webSources.managerTitle": "Fuentes externas",

  "settings.webSourceModal.title": "Configurar {source}",
  "settings.webSourceModal.info": "{note}. ",
  "settings.webSourceModal.providerDocs": "Documentación del proveedor",
  "settings.webSourceModal.field.optional": "Opcional.",
  "settings.webSourceModal.field.required": "Obligatorio para activar esta fuente.",
  "settings.webSourceModal.imageSearch.name": "Usar para la búsqueda de imágenes",
  "settings.webSourceModal.imageSearch.desc":
    "Desactivado por defecto. Si se activa, search_images puede consultar el endpoint de imágenes de este motor, que consume la misma cuota que la búsqueda de texto.",
  "settings.webSourceModal.disabledNotice":
    "{source} desactivada: faltan las credenciales obligatorias.",
};
