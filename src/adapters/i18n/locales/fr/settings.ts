import type { EnSettingsMessages } from "../en/settings";

export const settings: EnSettingsMessages = {
  "settings.language.name": "Langue de l’interface",
  "settings.language.desc": "Langue de l’interface Attest. S’applique sans redémarrer Obsidian.",
  "settings.language.auto": "Automatique (suivre Obsidian)",

  "settings.tab.heading": "Attest",
  "settings.tab.quickStart.title": "Démarrage rapide",
  "settings.tab.quickStart.steps":
    "1. Ajouter un serveur → 2. Ajouter un modèle de chat → 3. (facultatif) Ajouter un index",
  "settings.tab.gateHint": "Ajouter d’abord un profil de modèle de chat",
  "settings.tab.setup.name": "Assistant de configuration",
  "settings.tab.setup.rerunDesc":
    "Rouvre l'assistant avec votre configuration actuelle et met à jour les profils qu'il a créés.",
  "settings.tab.setup.rerunAction": "Relancer la configuration",
  "settings.tab.setup.action": "Lancer la configuration",

  "settings.advanced.systemPromptAdditions.name": "Instructions supplémentaires du prompt système",
  "settings.advanced.systemPromptAdditions.desc":
    "Ces instructions accompagnent le prompt système standard dans les chats Instant et Thinking. Laissez le champ vide pour utiliser uniquement le prompt standard.",
  "settings.advanced.systemPromptAdditions.saveError":
    "Impossible d’enregistrer les instructions supplémentaires.",

  "settings.advanced.debugMode.name": "Mode débogage",
  "settings.advanced.debugMode.desc":
    "Journaliser le détail des requêtes et des réponses du plugin. Les clés API sont masquées.",
  "settings.advanced.deleteChats.name": "Supprimer tous les chats",
  "settings.advanced.deleteChats.desc":
    "Supprime définitivement tous les chats enregistrés et leurs pages web enregistrées. Les chats en cours sont conservés. Cette action est irréversible.",
  "settings.advanced.deleteChats.action": "Supprimer",
  "settings.advanced.deleteChats.confirmTitle": "Supprimer tous les chats ?",
  "settings.advanced.deleteChats.confirmText":
    "Tous les chats enregistrés seront supprimés définitivement. Les chats en cours sont conservés.",
  "settings.advanced.deleteChats.confirm": "Supprimer",
  "settings.advanced.deleteChats.done": "Chats supprimés : {count}.",
  "settings.advanced.deleteChats.incomplete":
    "Chats supprimés : {deleted}. Non supprimés : {rest} (en cours ou impossibles à supprimer).",
  "settings.advanced.deleteChats.pagesKept":
    "Les pages web enregistrées de {count} chats supprimés n'ont pas pu être supprimées. Relancez Supprimer pour réessayer.",

  "settings.dataSources.heading": "Sources de données",
  "settings.dataSources.desc":
    "Ce que le chat peut lire en plus des connaissances propres du modèle.",
  "settings.general.heading": "Général",
  "settings.retrieval.heading": "Récupération",
  "settings.retrieval.desc": "Où Attest cherche avant de répondre.",
  "settings.retrieval.graph.heading": "Graphe Obsidian",
  "settings.retrieval.group.searchCalc.heading": "Recherche et calculs",
  "settings.retrieval.useLinkedNotes.name": "Utiliser les notes liées",
  "settings.retrieval.useLinkedNotes.desc":
    "Suivre les liens des @mentions, du fichier actif et des pièces jointes.",
  "settings.retrieval.includeBacklinks.name": "Inclure les rétroliens",
  "settings.retrieval.includeBacklinks.desc":
    "Ajouter les notes qui pointent vers celles-ci, sur un saut.",
  "settings.retrieval.expandFilteredContextThroughLinks.name":
    "Étendre les fichiers filtrés via les liens",
  "settings.retrieval.expandFilteredContextThroughLinks.desc":
    "Chercher aussi chez les voisins liés des fichiers joints en mode Filtre.",
  "settings.retrieval.graphDepth.name": "Profondeur du graphe",
  "settings.retrieval.graphDepth.desc": "Profondeur 1 : liens directs, intégrations et rétroliens.",
  "settings.retrieval.expandSearchQuery.name": "Étendre la requête de recherche",
  "settings.retrieval.expandSearchQuery.desc":
    "Chercher aussi dans d’autres langues ; un appel de modèle de plus par recherche.",
  "settings.retrieval.scriptCalculations.name": "Calculs en bac à sable",
  "settings.retrieval.scriptCalculations.desc":
    "L’agent exécute du JavaScript dans un bac à sable isolé (sans réseau ni coffre).",
  "settings.retrieval.web.heading": "Web",
  "settings.retrieval.useWebWhenFreshnessNeeded.name":
    "Utiliser le web pour les questions d’actualité",
  "settings.retrieval.useWebWhenFreshnessNeeded.desc":
    "Donner plus de budget aux preuves web pour les questions d’actualité ou de dernière heure.",
  "settings.retrieval.webIndex.enabled.name": "Utiliser l’index des sources externes",
  "settings.retrieval.webIndex.enabled.desc":
    "Conserver les pages web lues dans une conversation dans un index propre à celle-ci et les rechercher par le sens. Si l’option est désactivée, les pages sont lues directement, dans tous les modes et à toutes les profondeurs.",
  "settings.retrieval.webIndex.model.name": "Modèle de l’index des sources externes",
  "settings.retrieval.webIndex.model.desc":
    "Modèle d’embeddings utilisé pour les pages web. Les tailles de fragment et de lot viennent du profil d’index actif.",
  "settings.retrieval.webIndex.model.fromIndexProfile": "Selon le profil d’index actif",
  "settings.retrieval.webIndex.model.deletedOption": "Profil supprimé",
  "settings.retrieval.webIndex.model.issue.missing":
    "Le profil de modèle d’embeddings choisi a été supprimé. Les pages sont lues directement.",
  "settings.retrieval.webIndex.model.issue.noServer":
    "Le serveur du profil de modèle d’embeddings choisi a été supprimé. Les pages sont lues directement.",
  "settings.retrieval.webIndex.model.issue.suspended":
    "Le profil de modèle d’embeddings choisi est suspendu : {reason} Les pages sont lues directement.",
  "settings.retrieval.webIndex.model.issue.noModel":
    "Aucun modèle n’est sélectionné dans le profil de modèle d’embeddings choisi. Les pages sont lues directement.",
  "settings.retrieval.webIndex.model.issue.noEmbeddings":
    "Le modèle choisi ne peut pas créer d’embeddings. Les pages sont lues directement.",
  "settings.retrieval.pageReader.name": "Modèle de lecture des pages",
  "settings.retrieval.pageReader.desc":
    "Un modèle rapide lit les pages chargées et renvoie des citations. Le texte des pages, votre question et votre message précédent vont à son serveur.",
  "settings.retrieval.pageReader.fromRun": "Identique au modèle de chat",
  "settings.retrieval.pageReader.issue.missing":
    "Le modèle de lecture des pages choisi a été supprimé. Le modèle de chat lit les pages.",
  "settings.retrieval.pageReader.issue.noServer":
    "Le serveur du modèle de lecture des pages choisi a été supprimé. Le modèle de chat lit les pages.",
  "settings.retrieval.pageReader.issue.suspended":
    "Le modèle de lecture des pages choisi est suspendu : {reason} Le modèle de chat lit les pages.",
  "settings.retrieval.pageReader.issue.noModel":
    "Aucun modèle n’est sélectionné pour la lecture des pages choisie. Le modèle de chat lit les pages.",
  "settings.retrieval.webIndex.chatLimit.name": "Limite de taille par conversation",
  "settings.retrieval.webIndex.chatLimit.desc":
    "Au-delà, les pages non citées d’une conversation sont supprimées.",
  "settings.retrieval.webIndex.totalLimit.name": "Limite de taille pour toutes les conversations",
  "settings.retrieval.webIndex.totalLimit.desc":
    "Au-delà, les pages non citées des conversations les moins récemment utilisées partent en premier.",
  "settings.retrieval.webIndex.totalLimit.used": "Actuellement utilisé : {size}.",
  "settings.retrieval.webIndex.megabytes": "{value} Mo",
  "settings.retrieval.webIndex.unit.mb": "Mo",

  "settings.newChatDefaults.heading": "Valeurs par défaut des nouveaux chats",
  "settings.newChatDefaults.desc":
    "Configuration initiale de chaque nouveau chat. Les chats enregistrés conservent leurs propres réglages.",
  "settings.newChatDefaults.source.name": "Source par défaut",
  "settings.newChatDefaults.source.desc":
    "Sources d’éléments probants au démarrage d’un nouveau chat.",
  "settings.newChatDefaults.source.none": "Aucune",
  "settings.newChatDefaults.source.indexOnly": "Index",
  "settings.newChatDefaults.source.webOnly": "Web",
  "settings.newChatDefaults.source.indexAndWeb": "Index + Web",
  "settings.newChatDefaults.index.name": "Index par défaut",
  "settings.newChatDefaults.index.desc":
    "Profil d’index au démarrage d’un nouveau chat, utilisé dès que la source inclut l’index.",
  "settings.newChatDefaults.index.empty": "Aucun profil d’index disponible",
  "settings.newChatDefaults.mode.name": "Mode par défaut",
  "settings.newChatDefaults.mode.desc": "Mode de recherche au démarrage d’un nouveau chat.",
  "settings.newChatDefaults.mode.descBlocked":
    "Mode de recherche au démarrage d’un nouveau chat. {hint}",
  "settings.newChatDefaults.mode.thinkingUnavailable":
    "Réflexion nécessite un modèle de chat dont la capacité Agent est vérifiée. Tester les capacités du modèle pour l’activer.",
  "settings.newChatDefaults.mode.instant": "Instantané",
  "settings.newChatDefaults.mode.thinking": "Réflexion",
  "settings.newChatDefaults.model.name": "Modèle par défaut",
  "settings.newChatDefaults.model.desc": "Profil de modèle de chat au démarrage d’un nouveau chat.",
  "settings.newChatDefaults.model.empty": "Aucun profil de modèle de chat disponible",
  "settings.newChatDefaults.activeFile.name": "Inclure le fichier actif comme contexte",
  "settings.newChatDefaults.activeFile.desc":
    "Inclure automatiquement le fichier pris en charge actuellement ouvert comme contexte explicite du chat.",

  "settings.webSources.heading": "Sources externes",
  "settings.webSources.desc":
    "Recherche web sur les sources activées. Seule la question saisie est envoyée, jamais le contenu du coffre.",
  "settings.webSources.count": "{enabled} sur {total} activées",
  "settings.webSources.column.source": "Source",
  "settings.webSources.column.actions": "Actions",
  "settings.webSources.column.state": "État",
  "settings.webSources.categoryCount": "{category} · {enabled}/{total}",
  "settings.webSources.category.serp": "Recherche web générale",
  "settings.webSources.category.neural": "Recherche par IA",
  "settings.webSources.category.academic": "Académique",
  "settings.webSources.category.encyclopedia": "Encyclopédie",
  "settings.webSources.category.community": "Développement et communauté",
  "settings.webSources.category.news": "Actualités",
  "settings.webSources.category.fetch": "Récupération de page en secours",
  "settings.webSources.category.image": "Recherche d’images",
  "settings.webSources.activation.off": "Désactivée",
  "settings.webSources.activation.auto": "Auto — utilisée quand le planificateur la choisit",
  "settings.webSources.activation.always": "Toujours — interrogée à chaque recherche web",
  "settings.webSources.issue.unauthorized": "Identifiants refusés — vérifier la clé API",
  "settings.webSources.issue.rateLimited":
    "Limite de débit dépassée — nouvelle tentative automatique plus tard",
  "settings.webSources.issue.paymentRequired":
    "Paiement requis — quota ou solde épuisé ; nouvelle tentative plus tard",
  "settings.webSources.setUp": "Configurer…",
  "settings.webSources.setUpAria": "Configurer {source}",
  "settings.webSources.configure": "Configurer {source}",
  "settings.webSources.lampIssueTitle": "{issue} — cliquer pour passer à « {next} »",
  "settings.webSources.lampTitle": "{source} : {current} — cliquer pour passer à « {next} »",
  "settings.webSources.meta.required": "{fields} requis",
  "settings.webSources.meta.configured": "configuré",
  "settings.webSources.manage": "Gérer…",
  "settings.webSources.noneEnabled": "Aucune activée",
  "settings.webSources.summaryMore": "+{count}",
  "settings.webSources.managerTitle": "Sources externes",

  "settings.webSourceModal.title": "Configurer {source}",
  "settings.webSourceModal.info": "{note}. ",
  "settings.webSourceModal.providerDocs": "Documentation du fournisseur",
  "settings.webSourceModal.field.optional": "Facultatif.",
  "settings.webSourceModal.field.required": "Requis pour activer cette source.",
  "settings.webSourceModal.imageSearch.name": "Utiliser pour la recherche d’images",
  "settings.webSourceModal.imageSearch.desc":
    "Désactivé par défaut. Une fois activé, search_images peut interroger le point d’accès images de ce moteur, ce qui consomme le même quota que la recherche textuelle.",
  "settings.webSourceModal.disabledNotice":
    "{source} désactivée : les identifiants requis sont absents.",
};
