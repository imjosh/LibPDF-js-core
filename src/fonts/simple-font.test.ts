import { FontDescriptor, FontFlags } from "#src/fonts/font-descriptor";
import { parseSimpleFont, SimpleFont } from "#src/fonts/simple-font";
import { getStandard14GlyphWidth } from "#src/fonts/standard-14";
import { helveticaDifferences, type1Font } from "#src/fonts/test-helpers";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNull } from "#src/objects/pdf-null";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfRef } from "#src/objects/pdf-ref";
import { PdfStream } from "#src/objects/pdf-stream";
import { loadFixture } from "#src/test-utils";
import { describe, expect, it } from "vitest";

import { DifferencesEncoding } from "./encodings/differences";
import { WinAnsiEncoding } from "./encodings/win-ansi";
import { ToUnicodeMap } from "./to-unicode";

// ISO 32000-2 §D.2, Table D.2, STD column, with the starting codes in decimal.
const standardEncoding = {
  32: "space exclam quotedbl numbersign dollar percent ampersand quoteright",
  40: "parenleft parenright asterisk plus comma hyphen period slash",
  48: "zero one two three four five six seven eight nine colon semicolon",
  60: "less equal greater question at",
  65: "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z",
  91: "bracketleft backslash bracketright asciicircum underscore quoteleft",
  97: "a b c d e f g h i j k l m n o p q r s t u v w x y z",
  123: "braceleft bar braceright asciitilde",
  161: "exclamdown cent sterling fraction yen florin section currency",
  169: "quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl",
  177: "endash dagger daggerdbl periodcentered",
  182: "paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright",
  188: "ellipsis perthousand",
  191: "questiondown",
  193: "grave acute circumflex tilde macron breve dotaccent dieresis",
  202: "ring cedilla",
  205: "hungarumlaut ogonek caron emdash",
  225: "AE",
  227: "ordfeminine",
  232: "Lslash Oslash OE ordmasculine",
  241: "ae",
  245: "dotlessi",
  248: "lslash oslash oe germandbls",
};

function glyphNames(ranges: Record<number, string>): Map<number, string> {
  const names = new Map<number, string>();

  for (const [start, range] of Object.entries(ranges)) {
    for (const [offset, name] of range.split(" ").entries()) {
      names.set(Number(start) + offset, name);
    }
  }

  return names;
}

function expectWidths(font: SimpleFont, names: Map<number, string>): void {
  for (const [code, name] of names) {
    const width = getStandard14GlyphWidth(font.baseFontName, name);

    expect(width, name).toBeTypeOf("number");
    expect(font.getWidth(code), `${code} /${name}`).toBe(width);
  }
}

describe("SimpleFont", () => {
  describe("constructor defaults", () => {
    it("should create with minimal options", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
      });

      expect(font.subtype).toBe("TrueType");
      expect(font.baseFontName).toBe("Helvetica");
      expect(font.firstChar).toBe(0);
      expect(font.lastChar).toBe(255);
      expect(font.isStandard14).toBe(true);
    });

    it("should detect non-standard14 fonts", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "CustomFont",
      });

      expect(font.isStandard14).toBe(false);
    });

    it("should handle subset prefix in font name", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "ABCDEF+Helvetica",
      });

      expect(font.isStandard14).toBe(true);
    });
  });

  describe("decode", () => {
    it("reads one byte per code", () => {
      const font = new SimpleFont({ subtype: "TrueType", baseFontName: "Helvetica" });

      expect(font.decode(new Uint8Array([0x48, 0x20, 0xe9]))).toEqual([
        { code: 0x48, length: 1 },
        { code: 0x20, length: 1 },
        { code: 0xe9, length: 1 },
      ]);
    });
  });

  describe("getWidth", () => {
    it("should return width from widths array", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "CustomFont",
        firstChar: 32,
        lastChar: 34,
        widths: [100, 200, 300],
      });

      expect(font.getWidth(32)).toBe(100);
      expect(font.getWidth(33)).toBe(200);
      expect(font.getWidth(34)).toBe(300);
    });

    it("should return missing width for out-of-range codes", () => {
      const descriptor = new FontDescriptor({
        fontName: "Test",
        flags: 0,
        fontBBox: [0, 0, 0, 0],
        italicAngle: 0,
        ascent: 0,
        descent: 0,
        leading: 0,
        capHeight: 0,
        xHeight: 0,
        stemV: 0,
        stemH: 0,
        avgWidth: 0,
        maxWidth: 0,
        missingWidth: 500,
      });

      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "CustomFont",
        firstChar: 32,
        lastChar: 34,
        widths: [100, 200, 300],
        descriptor,
      });

      expect(font.getWidth(31)).toBe(500);
      expect(font.getWidth(35)).toBe(500);
    });

    it("should use Standard 14 metrics for standard fonts", () => {
      const font = new SimpleFont({
        subtype: "Type1",
        baseFontName: "Helvetica",
      });

      // 'A' in WinAnsi is code 65, width should be 667
      expect(font.getWidth(65)).toBe(667);

      // space (code 32) should be 278
      expect(font.getWidth(32)).toBe(278);
    });

    it("should use Courier monospace widths", () => {
      const font = new SimpleFont({
        subtype: "Type1",
        baseFontName: "Courier",
      });

      // All Courier glyphs are 600
      expect(font.getWidth(65)).toBe(600);
      expect(font.getWidth(32)).toBe(600);
      expect(font.getWidth(100)).toBe(600);
    });
  });

  describe("parsed Standard 14 fonts", () => {
    const helvetica = parseSimpleFont(type1Font("Helvetica", helveticaDifferences));
    const dingbats = parseSimpleFont(type1Font("ZapfDingbats"));

    it.each([
      ["Lslash", helvetica, 149, 556],
      ["a19", dingbats, 51, 755],
      ["a20", dingbats, 52, 846],
      ["a161", dingbats, 213, 838],
    ] as const)("measures %s", (name, font, code, width) => {
      expect(font.getWidth(code), name).toBe(width);
    });

    it("uses the ZapfDingbats built-in encoding for all 202 codes", () => {
      // ISO 32000-2 §D.6, Table D.6, with the starting codes in decimal.
      const names = glyphNames({
        32: "space a1 a2 a202 a3 a4 a5 a119 a118 a117 a11 a12 a13 a14 a15 a16",
        48: "a105 a17 a18 a19 a20 a21 a22 a23 a24 a25 a26 a27 a28 a6 a7 a8",
        64: "a9 a10 a29 a30 a31 a32 a33 a34 a35 a36 a37 a38 a39 a40 a41 a42",
        80: "a43 a44 a45 a46 a47 a48 a49 a50 a51 a52 a53 a54 a55 a56 a57 a58",
        96: "a59 a60 a61 a62 a63 a64 a65 a66 a67 a68 a69 a70 a71 a72 a73 a74",
        112: "a203 a75 a204 a76 a77 a78 a79 a81 a82 a83 a84 a97 a98 a99 a100",
        // Adobe ZapfDingbats AFM adds codes 128–141.
        128: "a89 a90 a93 a94 a91 a92 a205 a85 a206 a86 a87 a88 a95 a96",
        161: "a101 a102 a103 a104 a106 a107 a108 a112 a111 a110 a109 a120 a121 a122 a123",
        176: "a124 a125 a126 a127 a128 a129 a130 a131 a132 a133 a134 a135 a136 a137 a138 a139",
        192: "a140 a141 a142 a143 a144 a145 a146 a147 a148 a149 a150 a151 a152 a153 a154 a155",
        208: "a156 a157 a158 a159 a160 a161 a163 a164 a196 a165 a192 a166 a167 a168 a169 a170",
        224: "a171 a172 a173 a162 a174 a175 a176 a177 a178 a179 a193 a180 a199 a181 a200 a182",
        241: "a201 a183 a184 a197 a185 a194 a198 a186 a195 a187 a188 a189 a190 a191",
      });

      expect(names.size).toBe(202);
      expectWidths(dingbats, names);
    });

    it("measures all 229 named codes in Helvetica with Differences", () => {
      const names = glyphNames(standardEncoding);
      let code = 0;

      for (const item of helveticaDifferences) {
        if (typeof item === "number") {
          code = item;
        } else {
          names.set(code++, item);
        }
      }

      // The .notdef replacement has no metric.
      names.delete(173);

      expect(names.size).toBe(229);
      expectWidths(helvetica, names);
    });

    function expectFallbackWidths(font: SimpleFont): void {
      // A font constructed with the same encoding has no parsed metrics base.
      const fallback = new SimpleFont({
        subtype: font.subtype,
        baseFontName: font.baseFontName,
        encoding: font.getEncoding(),
      });

      for (let code = 0; code < 256; code++) {
        expect(font.getWidth(code), `code ${code}`).toBe(fallback.getWidth(code));
      }
    }

    function winAnsiHelvetica(name = "Helvetica"): PdfDict {
      const dict = type1Font(name, [65, "Lslash"]);
      dict.getDict("Encoding")!.set("BaseEncoding", PdfName.of("WinAnsiEncoding"));

      return dict;
    }

    it("keeps Symbol fallback widths with and without Differences", () => {
      const symbol = parseSimpleFont(type1Font("Symbol"));
      const modified = parseSimpleFont(type1Font("Symbol", [65, "trademarkserif"]));

      for (const code of [109, 174, 212, 228]) {
        expect(symbol.getWidth(code), `Symbol ${code}`).toBe(250);
        expect(modified.getWidth(code), `Symbol with Differences ${code}`).toBe(250);
      }

      expect(modified.getWidth(65)).toBe(250);
      expectFallbackWidths(symbol);
      expectFallbackWidths(modified);
    });

    it("keeps the fallback width for a subset with a nonsymbolic descriptor", () => {
      const dict = winAnsiHelvetica("ABCDEF+Helvetica");
      dict.set("FontDescriptor", PdfDict.of({ Flags: PdfNumber.of(FontFlags.NONSYMBOLIC) }));

      expectFallbackWidths(parseSimpleFont(dict));
    });

    it.each(["TrueType", "Type3", "MMType1"])("keeps %s fallback widths", subtype => {
      const dict = winAnsiHelvetica();
      dict.set("Subtype", PdfName.of(subtype));

      expectFallbackWidths(parseSimpleFont(dict));
    });

    it("keeps fallback widths when a substitute program uses a standard name", async () => {
      const bytes = await loadFixture("fonts", "ttf/LiberationSans-Regular.ttf");
      const dict = winAnsiHelvetica();
      dict.set("FontDescriptor", PdfDict.of({ FontFile2: new PdfStream(undefined, bytes) }));

      const font = parseSimpleFont(dict);

      expect(font.hasEmbeddedProgram).toBe(true);
      expectFallbackWidths(font);
    });

    it.each([
      ["unresolved descriptor", PdfRef.of(10, 0)],
      ["empty FontFile", PdfDict.of({ FontFile: new PdfStream() })],
      ["unresolved FontFile2", PdfDict.of({ FontFile2: PdfRef.of(11, 0) })],
      ["empty FontFile3", PdfDict.of({ FontFile3: new PdfStream() })],
    ] as const)("keeps fallback widths for an %s", (_, descriptor) => {
      const dict = winAnsiHelvetica();
      dict.set("FontDescriptor", descriptor);

      expectFallbackWidths(parseSimpleFont(dict));
    });

    it("uses the built-in ZapfDingbats widths outside Differences", () => {
      const font = parseSimpleFont(type1Font("ZapfDingbats", [65, "a19"]));

      expect(font.getWidth(65)).toBe(755);
      expect(font.getWidth(51)).toBe(755);
      expect(font.getWidth(52)).toBe(846);
      expect(font.getWidth(213)).toBe(838);
    });

    it("uses built-in ZapfDingbats widths with empty or absent Differences", () => {
      const dict = type1Font("ZapfDingbats", []);

      expect(parseSimpleFont(dict).getWidth(51)).toBe(755);

      dict.set("Encoding", new PdfDict());
      expect(parseSimpleFont(dict).getWidth(51)).toBe(755);
    });

    it("keeps untouched widths when the encoding has no explicit WinAnsi base", () => {
      const dict = type1Font("Helvetica");

      expect(parseSimpleFont(dict).getWidth(232)).toBe(278);

      for (const encoding of [
        new PdfDict(),
        PdfName.of("Unknown"),
        PdfNumber.of(0),
        PdfDict.of({ BaseEncoding: PdfName.of("Unknown") }),
      ]) {
        dict.set("Encoding", encoding);

        const font = parseSimpleFont(dict);

        expect(font.getWidth(131)).toBe(278);
        expect(font.getWidth(140)).toBe(278);
      }
    });

    it("treats null dictionary entries as absent when measuring ZapfDingbats", () => {
      for (const [key, value] of [
        ["Encoding", PdfNull.instance],
        ["Encoding", PdfDict.of({ BaseEncoding: PdfNull.instance })],
        ["Encoding", PdfDict.of({ Differences: PdfNull.instance })],
        ["FontDescriptor", PdfNull.instance],
        ["FontDescriptor", PdfDict.of({ FontFile: PdfNull.instance })],
      ] as const) {
        const dict = type1Font("ZapfDingbats");
        dict.set(key, value);

        expect(parseSimpleFont(dict).getWidth(51)).toBe(755);
      }
    });

    it("keeps fallback widths for unresolved ZapfDingbats encoding entries", () => {
      const dict = type1Font("ZapfDingbats");
      const missing = PdfRef.of(12, 0);

      for (const encoding of [
        missing,
        PdfDict.of({ BaseEncoding: missing }),
        PdfDict.of({ Differences: missing }),
      ]) {
        dict.set("Encoding", encoding);

        const font = parseSimpleFont(dict, { resolver: () => null });

        expect(font.getWidth(51)).toBe(278);
      }
    });

    it("keeps fallback widths if parsing skips a Differences entry", () => {
      const dict = type1Font("ZapfDingbats");
      const differences = PdfArray.of(PdfNumber.of(65), PdfRef.of(12, 0), PdfName.of("a19"));
      dict.set("Encoding", PdfDict.of({ Differences: differences }));

      const font = parseSimpleFont(dict, { resolver: () => PdfName.of("a20") });

      expect(font.getWidth(65)).toBe(278);
      expect(font.getWidth(51)).toBe(278);
    });

    it("prefers explicit widths, including zero, over built-in metrics", () => {
      const dict = type1Font("ZapfDingbats");
      dict.set("FirstChar", PdfNumber.of(51));
      dict.set("LastChar", PdfNumber.of(52));
      dict.set("Widths", PdfArray.of(PdfNumber.of(500), PdfNumber.of(0)));

      const font = parseSimpleFont(dict);

      expect(font.getWidth(51)).toBe(500);
      expect(font.getWidth(52)).toBe(0);
    });

    it.each([
      ["Helvetica", PdfName.of("Lslash"), 278],
      ["ZapfDingbats", PdfName.of("a19"), 278],
    ])(
      "keeps the %s fallback outside an explicit range with a descriptor",
      (name, glyph, width) => {
        // Table 109 and Table 120 give these codes the descriptor's MissingWidth.
        const dict = type1Font(name);
        dict.set("Encoding", PdfDict.of({ Differences: PdfArray.of(PdfNumber.of(66), glyph) }));
        dict.set("FirstChar", PdfNumber.of(65));
        dict.set("LastChar", PdfNumber.of(65));
        dict.set("Widths", PdfArray.of(PdfNumber.of(667)));
        dict.set(
          "FontDescriptor",
          PdfDict.of({ Flags: PdfNumber.of(32), MissingWidth: PdfNumber.of(278) }),
        );

        const font = parseSimpleFont(dict);

        expect(font.getWidth(65)).toBe(667);
        expect(font.getWidth(66)).toBe(width);
      },
    );

    it("keeps the fallback when /Widths is a reference to a reference", () => {
      const dict = type1Font("Helvetica", [66, "Lslash"]);
      const first = PdfRef.of(7, 0);
      const second = PdfRef.of(8, 0);
      dict.set("Widths", first);
      dict.set("FontDescriptor", PdfDict.of({ MissingWidth: PdfNumber.of(278) }));

      const font = parseSimpleFont(dict, { resolver: ref => (ref === first ? second : null) });

      expect(font.getWidth(66)).toBe(278);
    });

    it("keeps printable WinAnsi ASCII widths in Helvetica", () => {
      const names = glyphNames(standardEncoding);
      names.set(39, "quotesingle");
      names.set(96, "grave");

      const dict = type1Font("Helvetica");
      dict.set("Encoding", PdfName.of("WinAnsiEncoding"));
      const font = parseSimpleFont(dict);

      for (let code = 32; code <= 126; code++) {
        const width = getStandard14GlyphWidth("Helvetica", names.get(code)!);

        expect(font.getWidth(code), `Helvetica ${code}`).toBe(width);
      }
    });

    it("keeps Courier monospaced across printable ASCII", () => {
      const dict = type1Font("Courier");
      dict.set("Encoding", PdfName.of("WinAnsiEncoding"));
      const courier = parseSimpleFont(dict);

      for (let code = 32; code <= 126; code++) {
        expect(courier.getWidth(code), `Courier ${code}`).toBe(600);
      }
    });

    it("only supplies florin and OE widths for explicit WinAnsi", () => {
      const dict = type1Font("Helvetica");
      dict.set("Encoding", PdfName.of("WinAnsiEncoding"));

      const winAnsi = parseSimpleFont(dict);

      expect(winAnsi.getWidth(131)).toBe(556);
      expect(winAnsi.getWidth(140)).toBe(1000);

      for (const code of [136, 138, 142, 152, 154, 156, 158, 159]) {
        expect(winAnsi.getWidth(code), `WinAnsi ${code}`).toBe(278);
      }

      dict.set("Encoding", PdfName.of("MacRomanEncoding"));

      const macRoman = parseSimpleFont(dict);

      expect(macRoman.getWidth(196)).toBe(278);
      expect(macRoman.getWidth(206)).toBe(278);
    });

    it("uses WinAnsi glyphs outside the replaced code", () => {
      const font = parseSimpleFont(winAnsiHelvetica());

      expect(font.getWidth(65)).toBe(556);
      expect(font.getWidth(131)).toBe(556);
      expect(font.getWidth(140)).toBe(1000);
      expect(font.getWidth(173)).toBe(278);
    });

    it("uses a replacement name even if it has no Unicode mapping", () => {
      const font = parseSimpleFont(type1Font("Helvetica", [65, "scommaaccent"]));

      expect(font.getWidth(65)).toBe(500);
    });

    it.each([".notdef", "UnknownGlyph", "uni00E9", "constructor"])(
      "masks the original glyph with /%s",
      name => {
        const font = parseSimpleFont(type1Font("Helvetica", [65, name]));

        expect(font.getWidth(65)).toBe(278);
      },
    );

    it("keeps the implicit Helvetica widths and the .notdef mask", () => {
      expect(helvetica.getWidth(127)).toBe(350);
      expect(helvetica.getWidth(159)).toBe(278);
      expect(helvetica.getWidth(173)).toBe(278);
    });
  });

  describe("encodeText", () => {
    it("should encode ASCII text", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
      });

      const codes = font.encodeText("ABC");

      expect(codes).toEqual([65, 66, 67]);
    });

    it("should encode extended characters", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
      });

      const codes = font.encodeText("\u00E9"); // é

      expect(codes).toEqual([0xe9]);
    });
  });

  describe("toUnicode", () => {
    it("should decode using encoding", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
      });

      expect(font.toUnicode(65)).toBe("A");
      expect(font.toUnicode(32)).toBe(" ");
    });

    it("should use ToUnicode map when available", () => {
      // Create a ToUnicodeMap with some mappings
      const toUnicodeMap = new ToUnicodeMap();
      toUnicodeMap.set(1, "X");

      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
        toUnicodeMap,
      });

      // Should use ToUnicode for code 1
      expect(font.toUnicode(1)).toBe("X");

      // Should fall back to encoding for code 65
      expect(font.toUnicode(65)).toBe("A");
    });
  });

  describe("canEncode", () => {
    it("should return true for encodable text", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
      });

      expect(font.canEncode("Hello")).toBe(true);
      expect(font.canEncode("ABC123")).toBe(true);
    });

    it("should return false for non-encodable text", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
      });

      // Chinese characters not in WinAnsi
      expect(font.canEncode("\u4E2D")).toBe(false);
    });
  });

  describe("getTextWidth", () => {
    it("should calculate text width at given font size", () => {
      const font = new SimpleFont({
        subtype: "Type1",
        baseFontName: "Helvetica",
      });

      // "A" is 667 units, at 12pt = 667 * 12 / 1000 = 8.004
      const width = font.getTextWidth("A", 12);

      expect(width).toBeCloseTo(8.004, 2);
    });

    it("should sum widths for multiple characters", () => {
      const font = new SimpleFont({
        subtype: "Type1",
        baseFontName: "Courier",
      });

      // Courier is monospace (600 units per glyph)
      // "ABC" = 3 * 600 = 1800 units
      // At 10pt = 1800 * 10 / 1000 = 18
      const width = font.getTextWidth("ABC", 10);

      expect(width).toBe(18);
    });
  });

  describe("with custom encoding", () => {
    it("should use differences encoding", () => {
      const differences = new Map<number, string>([
        [65, "A"], // Map code 65 to glyph "A"
        [66, "B"],
      ]);

      const encoding = new DifferencesEncoding(WinAnsiEncoding.instance, differences);

      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
        encoding,
      });

      expect(font.getEncoding().name).toBe("WinAnsiEncoding+Differences");
    });
  });

  describe("descriptor", () => {
    it("should return null when no descriptor", () => {
      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "Helvetica",
      });

      expect(font.descriptor).toBeNull();
    });

    it("should return descriptor when provided", () => {
      const descriptor = new FontDescriptor({
        fontName: "Test",
        flags: 32,
        fontBBox: [0, -200, 1000, 800],
        italicAngle: 0,
        ascent: 800,
        descent: -200,
        leading: 0,
        capHeight: 700,
        xHeight: 500,
        stemV: 80,
        stemH: 0,
        avgWidth: 0,
        maxWidth: 0,
        missingWidth: 250,
      });

      const font = new SimpleFont({
        subtype: "TrueType",
        baseFontName: "CustomFont",
        descriptor,
      });

      expect(font.descriptor).toBe(descriptor);
      expect(font.descriptor?.ascent).toBe(800);
    });
  });
});
