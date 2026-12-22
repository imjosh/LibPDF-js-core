/**
 * Differences that turn StandardEncoding into PDFDocEncoding.
 *
 * PDFDocEncoding is not a predefined font encoding, so a font that shows
 * PDFDocEncoding bytes has to list these glyph names in /Differences. The
 * dictionary has no /BaseEncoding: an unembedded nonsymbolic font then starts
 * from StandardEncoding.
 *
 * PDF Reference: Section 9.6.5.1, Table 112 and Annex D.2, Table D.2
 */

// prettier-ignore
export const PDF_DOC_DIFFERENCES: readonly (number | string)[] = [
  24, "breve", "caron", "circumflex", "dotaccent", "hungarumlaut", "ogonek", "ring", "tilde",
  39, "quotesingle",
  96, "grave",
  128, "bullet", "dagger", "daggerdbl", "ellipsis", "emdash", "endash", "florin", "fraction",
  136, "guilsinglleft", "guilsinglright", "minus", "perthousand", "quotedblbase", "quotedblleft",
  142, "quotedblright", "quoteleft", "quoteright", "quotesinglbase", "trademark", "fi", "fl",
  149, "Lslash", "OE", "Scaron", "Ydieresis", "Zcaron", "dotlessi", "lslash", "oe", "scaron",
  158, "zcaron",
  160, "Euro",
  164, "currency",
  166, "brokenbar",
  168, "dieresis", "copyright", "ordfeminine",
  // PDFDocEncoding leaves 173 unassigned, where StandardEncoding has guilsinglright.
  172, "logicalnot", ".notdef", "registered", "macron", "degree", "plusminus", "twosuperior",
  179, "threesuperior", "acute", "mu",
  183, "periodcentered", "cedilla", "onesuperior", "ordmasculine",
  188, "onequarter", "onehalf", "threequarters",
  192, "Agrave", "Aacute", "Acircumflex", "Atilde", "Adieresis", "Aring", "AE", "Ccedilla",
  200, "Egrave", "Eacute", "Ecircumflex", "Edieresis", "Igrave", "Iacute", "Icircumflex", "Idieresis",
  208, "Eth", "Ntilde", "Ograve", "Oacute", "Ocircumflex", "Otilde", "Odieresis", "multiply",
  216, "Oslash", "Ugrave", "Uacute", "Ucircumflex", "Udieresis", "Yacute", "Thorn", "germandbls",
  224, "agrave", "aacute", "acircumflex", "atilde", "adieresis", "aring", "ae", "ccedilla",
  232, "egrave", "eacute", "ecircumflex", "edieresis", "igrave", "iacute", "icircumflex", "idieresis",
  240, "eth", "ntilde", "ograve", "oacute", "ocircumflex", "otilde", "odieresis", "divide",
  248, "oslash", "ugrave", "uacute", "ucircumflex", "udieresis", "yacute", "thorn", "ydieresis",
];
