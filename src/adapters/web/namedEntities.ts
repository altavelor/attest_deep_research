const LATIN_1 =
  "iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 " +
  "acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc " +
  "Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve " +
  "Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute " +
  "acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde " +
  "ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const FIRST_LATIN_1 = 161;

const GREEK: ReadonlyArray<readonly [number, string]> = [
  [913, "Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho"],
  [931, "Sigma Tau Upsilon Phi Chi Psi Omega"],
  [945, "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho"],
  [962, "sigmaf sigma tau upsilon phi chi psi omega"],
];

const OTHER: Readonly<Record<string, number>> = {
  apos: 39,
  OElig: 338,
  oelig: 339,
  Scaron: 352,
  scaron: 353,
  Yuml: 376,
  fnof: 402,
  circ: 710,
  tilde: 732,
  ensp: 8194,
  emsp: 8195,
  thinsp: 8201,
  ndash: 8211,
  mdash: 8212,
  lsquo: 8216,
  rsquo: 8217,
  sbquo: 8218,
  ldquo: 8220,
  rdquo: 8221,
  bdquo: 8222,
  dagger: 8224,
  Dagger: 8225,
  bull: 8226,
  hellip: 8230,
  permil: 8240,
  prime: 8242,
  Prime: 8243,
  lsaquo: 8249,
  rsaquo: 8250,
  oline: 8254,
  frasl: 8260,
  euro: 8364,
  trade: 8482,
  larr: 8592,
  uarr: 8593,
  rarr: 8594,
  darr: 8595,
  harr: 8596,
  part: 8706,
  prod: 8719,
  sum: 8721,
  minus: 8722,
  lowast: 8727,
  radic: 8730,
  infin: 8734,
  int: 8747,
  asymp: 8776,
  ne: 8800,
  equiv: 8801,
  le: 8804,
  ge: 8805,
  sdot: 8901,
};

function namedCharacters(): Map<string, string> {
  const characters = new Map<string, string>([["nbsp", " "]]);
  const add = (first: number, names: string) =>
    names
      .split(" ")
      .forEach((name, index) => characters.set(name, String.fromCodePoint(first + index)));
  add(FIRST_LATIN_1, LATIN_1);
  for (const [first, names] of GREEK) add(first, names);
  for (const [name, code] of Object.entries(OTHER))
    characters.set(name, String.fromCodePoint(code));
  for (const [name, character] of [
    ["shy", ""],
    ["amp", "&"],
    ["lt", "<"],
    ["gt", ">"],
    ["quot", '"'],
  ]) {
    characters.set(name, character);
  }
  return characters;
}

const NAMED = namedCharacters();
const ANY_CASE = new Set(["amp", "lt", "gt", "quot"]);

/** Returns the character of a named HTML entity; only the markup escapes ignore case. */
export function namedCharacter(name: string): string | undefined {
  const lower = name.toLowerCase();
  return NAMED.get(ANY_CASE.has(lower) ? lower : name);
}
