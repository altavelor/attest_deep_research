import type { EnSettingsProfilesMessages } from "../en/settingsProfiles";

export const settingsProfiles: EnSettingsProfilesMessages = {
  "settings.status.suspended": "Suspendido",
  "settings.row.more": "Más acciones para {name}",
  "settings.row.edit": "Editar {name}",
  "settings.row.delete": "Eliminar",

  "settings.profileList.tag.agent": "Agente",
  "settings.profileList.tag.tools": "Herramientas",
  "settings.profileList.tag.vision": "Visión",
  "settings.profileList.tag.instant": "Instantáneo",

  "settings.capability.status": "{tools} · {agent} · {vision}",
  "settings.capability.entry": "{subject}: {phase}",
  "settings.capability.subject.tools": "Compatibilidad con herramientas",
  "settings.capability.subject.agent": "Compatibilidad con el modo agente",
  "settings.capability.subject.vision": "Compatibilidad con imágenes",
  "settings.capability.phase.testing": "Probando…",
  "settings.capability.phase.verified": "Verificada",
  "settings.capability.phase.advertised": "Indicado por el proveedor",
  "settings.capability.phase.notVerified": "Sin verificar",
  "settings.capability.phase.failed": "Fallida",
  "settings.capability.phase.notTested": "Sin probar",

  "settings.models.heading": "Modelos",
  "settings.models.desc":
    "Endpoints de proveedores y los modelos de chat o de embeddings que los usan.",
  "settings.models.server.title": "Servidores",
  "settings.models.server.empty": "Aún no hay servidores",
  "settings.models.server.addAction": "Añadir servidor",
  "settings.models.server.status.models": "Modelos: {count}",
  "settings.models.server.apiFormat.openai": "Compatible con OpenAI",
  "settings.models.server.deleteBlockedTooltip":
    "Eliminar primero los perfiles de modelo dependientes",
  "settings.models.chat.title": "Modelos de chat",
  "settings.models.chat.defaultBadge": "Por defecto",
  "settings.models.chat.addAction": "Añadir modelo",
  "settings.models.chat.testAction": "Probar",
  "settings.models.chat.menuTest": "Probar capacidades",
  "settings.models.chat.testingLabel": "Probando capacidades…",
  "settings.models.chat.testingNotice": "Probando las capacidades de {profile}.",
  "settings.models.embedding.title": "Modelos de embeddings",
  "settings.models.embedding.addAction": "Añadir modelo de embeddings",
  "settings.models.embedding.empty": "Aún no hay modelos de embeddings",
  "settings.models.embedding.deleteBlockedTooltip":
    "Este modelo de embeddings lo usa un perfil de índice",
  "settings.models.embedding.defaultBadge": "Por defecto",
  "settings.models.embedding.defaultBadgeTitle": "Modelo de embeddings por defecto",
  "settings.models.embedding.defaultAction": "Modelo por defecto",
  "settings.models.embedding.setDefaultAction": "Establecer como modelo por defecto",

  "settings.prober.capabilityDetectionFailed": "Falló la detección de capacidades de {profile}.",
  "settings.prober.toolCapabilityDetectionFailed":
    "Falló la detección de la capacidad de herramientas de {profile}.",
  "settings.prober.visionCapabilityDetectionFailed":
    "Falló la detección de la compatibilidad con imágenes de {profile}.",
  "settings.prober.agentCapabilityDetectionFailed":
    "Falló la detección de la capacidad de modo agente de {profile}.",

  "settings.profileModal.error.requiredFields": "Rellenar todos los campos obligatorios.",
  "settings.profileModal.error.nameLength": "El nombre debe tener entre 1 y {max} caracteres.",
  "settings.profileModal.error.nameUnique": "El nombre debe ser único.",

  "settings.serverModal.editTitle": "Editar el perfil de servidor",
  "settings.serverModal.addTitle": "Añadir un perfil de servidor",
  "settings.serverModal.preset.name": "Proveedor",
  "settings.serverModal.preset.desc":
    "Rellena la URL base y el formato de API de un proveedor conocido. Elige Personalizado para cualquier otro extremo.",
  "settings.serverModal.preset.custom": "Personalizado",
  "settings.serverModal.name.name": "Nombre",
  "settings.serverModal.name.desc":
    "Nombre legible que se muestra en los ajustes y en los selectores de modelo. Máximo {max} caracteres.",
  "settings.serverModal.baseUrl.name": "URL base",
  "settings.serverModal.baseUrl.desc":
    "URL del endpoint del proveedor, por ejemplo una base de API de OpenRouter, Ollama o Anthropic.",
  "settings.serverModal.apiKey.name": "Clave de API",
  "settings.serverModal.apiKey.desc":
    "Opcional. Se usa como token bearer con los proveedores que requieren autenticación.",

  "settings.modelProfileModal.editTitle.chat": "Editar el perfil de modelo de chat",
  "settings.modelProfileModal.editTitle.embedding": "Editar el perfil de modelo de embeddings",
  "settings.modelProfileModal.addTitle.chat": "Añadir un perfil de modelo de chat",
  "settings.modelProfileModal.addTitle.embedding": "Añadir un perfil de modelo de embeddings",
  "settings.modelProfileModal.name.name": "Nombre",
  "settings.modelProfileModal.name.desc":
    "Nombre legible que se muestra en los ajustes y en los controles del chat. Máximo {max} caracteres.",
  "settings.modelProfileModal.server.name": "Servidor",
  "settings.modelProfileModal.server.desc":
    "Endpoint del proveedor que se usa para llamar a este modelo.",
  "settings.modelProfileModal.model.name": "Modelo",
  "settings.modelProfileModal.model.desc":
    "Nombre del modelo obtenido del perfil de servidor seleccionado.",
  "settings.modelProfileModal.model.placeholder": "Obtener modelos y escribir para filtrar",
  "settings.modelProfileModal.model.fetch": "Obtener",
  "settings.modelProfileModal.model.empty": "No hay modelos coincidentes",
  "settings.modelProfileModal.temperature.name": "Temperatura",
  "settings.modelProfileModal.temperature.desc":
    "Opcional. Controla la aleatoriedad de la respuesta; en blanco se usa el valor por defecto del proveedor o de la aplicación.",
  "settings.modelProfileModal.maxTokens.name": "Máximo de tokens",
  "settings.modelProfileModal.maxTokens.desc":
    "Opcional. Limita la longitud de la respuesta; en blanco se usa el valor por defecto del proveedor o del modelo, o 4096 con Anthropic.",
  "settings.modelProfileModal.contextSize.name": "Tamaño del contexto",
  "settings.modelProfileModal.contextSize.desc":
    "Límite de tokens opcional. Se rellena con los metadatos del modelo cuando están disponibles y se usa para respetar la ventana de contexto del chat.",
  "settings.modelProfileModal.error.selectServer": "Seleccionar primero un perfil de servidor.",
  "settings.modelProfileModal.error.activeServer": "Seleccionar un perfil de servidor activo.",
  "settings.modelProfileModal.error.fetchModels":
    "Obtener los modelos antes de crear un perfil de modelo.",
  "settings.modelProfileModal.error.reasoningEffort":
    "El esfuerzo de razonamiento debe ser el del proveedor por defecto o estar verificado por la prueba de capacidades.",
  "settings.modelProfileModal.error.reasoningSummary":
    "Los resúmenes de razonamiento no se verificaron para este perfil.",

  "settings.capabilityControls.heading": "Capacidades",
  "settings.capabilityControls.testTooltip": "Probar las capacidades — {status}",
  "settings.capabilityControls.testingTooltip": "Prueba de capacidades en curso…",
  "settings.capabilityControls.retestTooltip": "Volver a probar las capacidades — {status}",
  "settings.capabilityControls.agentic.name": "Modo agente",
  "settings.capabilityControls.agentic.desc":
    "Activar la compatibilidad verificada con el modo agente.",
  "settings.capabilityControls.effort.name": "Esfuerzo de razonamiento",
  "settings.capabilityControls.effort.desc":
    "Automático usa el valor por defecto del proveedor o uno verificado.",
  "settings.capabilityControls.effort.auto": "Automático",
  "settings.capabilityControls.effort.enableAgentic":
    "Activar el modo agente para elegir un esfuerzo de razonamiento.",
  "settings.capabilityControls.tools.name": "Herramientas",
  "settings.capabilityControls.tools.desc":
    "Permitir que este modelo llame a las herramientas de notas: leer, buscar y, con permiso de edición, modificar notas de la bóveda. Las herramientas de investigación de índice y web del modo Reflexivo se controlan aparte.",
  "settings.capabilityControls.images.name": "Imágenes",
  "settings.capabilityControls.images.desc":
    "Permitir que este modelo reciba imágenes: imágenes adjuntas, imágenes de páginas y documentos y páginas de PDF renderizadas. Desactívalo para que no se envíen imágenes a este proveedor.",
  "settings.capabilityControls.notVerified": "No verificada por la prueba de capacidades.",
  "settings.capabilityControls.notTested": "Todavía sin probar.",

  "settings.health.attention": "Requiere atención: {count}",
  "settings.health.ok": "Todo listo",
  "settings.health.count.servers": "Servidores: {count}",
  "settings.health.count.chat": "Modelos de chat: {count}",
  "settings.health.count.embedding": "Modelos de embeddings: {count}",
  "settings.health.count.indexes": "Índices: {count}",
  "settings.health.lastIndexed": "última indexación {when}",
  "settings.health.noChatModel": "Sin modelo de chat",
  "settings.health.action.test": "Probar",
  "settings.health.action.fix": "Corregir",
};
