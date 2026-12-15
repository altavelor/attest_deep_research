export interface PromptIntentInput {
  question: string;
  requiredTools: readonly string[];
}

export interface PromptIntent {
  compileKnowledge: boolean;
  download: boolean;
  compareDocuments: boolean;
  findContradictions: boolean;
  showVisuals: boolean;
  showImages: boolean;
}

const COMPILE_KNOWLEDGE = [
  /\bcompil\w*\b/,
  /\bknowledge\s+(base|graph|set)\b/,
  /\b(build|create)\b[^.?!]{0,40}\b(knowledge|wiki|zettelkasten)\w*\b/,
  /\b(linked|connected|interlinked)\s+(set\s+of\s+)?notes?\b/,
  /\bzettelkasten\b/,
  /скомпилир\w*/,
  /баз[ауые]\s+знаний/,
  /связанн\w*\s+(набор\w*\s+)?замет\w*/,
];

const DOWNLOAD = [
  /\bdownload\w*\b/,
  /\bsave\b[^.?!]{0,40}\b(pdf|file|document|paper|report)\b/,
  /\bfetch\b[^.?!]{0,30}\b(pdf|file)\b/,
  /скача\w*/,
  /загрузи\w*\s+(файл|документ|pdf)/,
  /сохрани\w*\s+(файл|документ|pdf)/,
];

const COMPARE_DOCUMENTS = [
  /\bcompare\b/,
  /\bcomparison\b/,
  /\bacross\s+(the\s+)?(documents?|papers?|sources?|corpus)\b/,
  /\beach\s+(document|paper|source)\b/,
  /\bconsensus\b/,
  /\bcoverage\s+(survey|across)\b/,
  /сравн\w*/,
  /по\s+каждому\s+документ\w*/,
];

const FIND_CONTRADICTIONS = [
  /\bcontradict\w*\b/,
  /\bdisagree\w*\b/,
  /\bconflict\w*\b/,
  /\binconsistenc\w*\b/,
  /противореч\w*/,
  /расхожден\w*/,
];

const SHOW_IMAGES = [
  /\bimages?\b/,
  /\bgallery\b/,
  /\bphoto(graph)?s?\b/,
  /\b(show|find|display)\b[^.?!]{0,20}\b(a picture of|pictures)\b/,
  /изображен\w*/,
  /картинк\w*/,
  /фотограф\w*/,
  /(?:^|[^\p{L}])фото(?!\p{L})/u,
  /(покаж|найди|найти)[^.?!]{0,30}иллюстрац/,
];

const KNOWLEDGE_WINDOW = "knowledge".length + 4;

const SHOW_VISUALS = [
  /\bchart\b/,
  /\bplot\b/,
  /\bdiagram\b/,
  /\bvisuali[sz]\w*\b/,
  /график\w*/,
  /диаграмм\w*/,
];

function mentionsPlainGraph(question: string): boolean {
  for (const { index } of question.matchAll(/\bgraph\b/g)) {
    const before = question.slice(Math.max(0, index - KNOWLEDGE_WINDOW), index);
    if (!/knowledge\s{1,4}$/.test(before)) return true;
  }
  return false;
}

/**
 * Classifies which optional workflow modules the request actually calls for. The
 * classification is lexical and deterministic, including image terms in a refusal.
 */
export function classifyPromptIntent(input: PromptIntentInput): PromptIntent {
  const question = input.question.toLocaleLowerCase();
  const matches = (patterns: readonly RegExp[]): boolean =>
    patterns.some((pattern) => pattern.test(question));

  const showImages = matches(SHOW_IMAGES);
  return {
    compileKnowledge: matches(COMPILE_KNOWLEDGE),
    download: matches(DOWNLOAD) || input.requiredTools.includes("download_document"),
    compareDocuments: matches(COMPARE_DOCUMENTS),
    findContradictions: matches(FIND_CONTRADICTIONS),
    showVisuals: showImages || matches(SHOW_VISUALS) || mentionsPlainGraph(question),
    showImages,
  };
}
