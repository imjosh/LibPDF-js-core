/**
 * Two columns of the Latin character set in ISO 32000-2 Annex D.2, Table D.2,
 * written out by hand. A row starts at the given code and "-" is a code that
 * the column leaves unassigned.
 */

type Rows = readonly (readonly [number, string])[];

// Codes that StandardEncoding and PDFDocEncoding assign alike.
const SHARED: Rows = [
  [0x20, "space exclam quotedbl numbersign dollar percent ampersand -"],
  [0x28, "parenleft parenright asterisk plus comma hyphen period slash"],
  [0x30, "zero one two three four five six seven eight nine"],
  [0x3a, "colon semicolon less equal greater question at"],
  [0x41, "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z"],
  [0x5b, "bracketleft backslash bracketright asciicircum underscore -"],
  [0x61, "a b c d e f g h i j k l m n o p q r s t u v w x y z"],
  [0x7b, "braceleft bar braceright asciitilde -"],
  [0xa1, "exclamdown cent sterling - yen - section"],
  [0xab, "guillemotleft"],
  [0xb6, "paragraph"],
  [0xbb, "guillemotright"],
  [0xbf, "questiondown"],
];

export const STANDARD_ENCODING = table([
  ...SHARED,
  [0x27, "quoteright"],
  [0x60, "quoteleft"],
  [0xa4, "fraction"],
  [0xa6, "florin"],
  [0xa8, "currency quotesingle quotedblleft"],
  [0xac, "guilsinglleft guilsinglright fi fl"],
  [0xb0, "- endash dagger daggerdbl periodcentered -"],
  [0xb7, "bullet quotesinglbase quotedblbase quotedblright"],
  [0xbc, "ellipsis perthousand -"],
  [0xc0, "- grave acute circumflex tilde macron breve dotaccent"],
  [0xc8, "dieresis - ring cedilla - hungarumlaut ogonek caron"],
  [0xd0, "emdash"],
  [0xe1, "AE - ordfeminine - - - - Lslash Oslash OE ordmasculine"],
  [0xf1, "ae - - - dotlessi - - lslash oslash oe germandbls"],
]);

export const PDF_DOC_ENCODING = table([
  ...SHARED,
  [0x18, "breve caron circumflex dotaccent hungarumlaut ogonek ring tilde"],
  [0x27, "quotesingle"],
  [0x60, "grave"],
  [0x80, "bullet dagger daggerdbl ellipsis emdash endash florin fraction"],
  [0x88, "guilsinglleft guilsinglright minus perthousand"],
  [0x8c, "quotedblbase quotedblleft quotedblright quoteleft"],
  [0x90, "quoteright quotesinglbase trademark fi fl Lslash OE Scaron"],
  [0x98, "Ydieresis Zcaron dotlessi lslash oe scaron zcaron -"],
  [0xa0, "Euro"],
  [0xa4, "currency"],
  [0xa6, "brokenbar"],
  [0xa8, "dieresis copyright ordfeminine"],
  [0xac, "logicalnot - registered macron"],
  [0xb0, "degree plusminus twosuperior threesuperior acute mu"],
  [0xb7, "periodcentered cedilla onesuperior ordmasculine"],
  [0xbc, "onequarter onehalf threequarters"],
  [0xc0, "Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla"],
  [0xc8, "Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis"],
  [0xd0, "Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply"],
  [0xd8, "Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls"],
  [0xe0, "agrave aacute acircumflex atilde adieresis aring ae ccedilla"],
  [0xe8, "egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis"],
  [0xf0, "eth ntilde ograve oacute ocircumflex otilde odieresis divide"],
  [0xf8, "oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis"],
]);

/** Glyph name for each of the 256 codes, or undefined. */
function table(rows: Rows): (string | undefined)[] {
  const names = Array.from<string | undefined>({ length: 256 });

  for (const [start, row] of rows) {
    for (const [offset, name] of row.split(" ").entries()) {
      if (name !== "-") {
        names[start + offset] = name;
      }
    }
  }

  return names;
}
