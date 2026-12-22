/**
 * SimpleFont - Base class for single-byte encoded fonts.
 *
 * This handles TrueType, Type1, and Type3 fonts which use single-byte
 * character codes (0-255).
 *
 * Font structure:
 * <<
 *   /Type /Font
 *   /Subtype /TrueType  (or /Type1, /Type3)
 *   /BaseFont /Helvetica
 *   /FirstChar 32
 *   /LastChar 255
 *   /Widths [278 278 355 ...]
 *   /Encoding /WinAnsiEncoding  (or dict with /Differences)
 *   /FontDescriptor 10 0 R
 *   /ToUnicode 11 0 R
 * >>
 */

import { type FontEncoding, SimpleEncoding } from "#src/fonts/encodings/encoding";
import { glyphToUnicode } from "#src/fonts/encodings/glyph-list";
import type { RefResolver } from "#src/helpers/types.ts";
import { unicodeToGlyphName } from "#src/helpers/unicode";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name.ts";
import { PdfNumber } from "#src/objects/pdf-number.ts";

import { parseEmbeddedProgram } from "./embedded-parser";
import { DifferencesEncoding } from "./encodings/differences";
import { MacRomanEncoding } from "./encodings/mac-roman";
import { StandardEncoding } from "./encodings/standard";
import { SymbolEncoding } from "./encodings/symbol";
import { WinAnsiEncoding } from "./encodings/win-ansi";
import { ZapfDingbatsEncoding } from "./encodings/zapf-dingbats";
import { FontDescriptor } from "./font-descriptor";
import type { FontProgram } from "./font-program/index.ts";
import { PdfFont } from "./pdf-font";
import {
  getStandard14DefaultWidth,
  getStandard14GlyphWidth,
  isStandard14Font,
} from "./standard-14";
import type { ToUnicodeMap } from "./to-unicode";

export type SimpleFontSubtype = "TrueType" | "Type1" | "Type3" | "MMType1";

/** Codes with known advances, or built-in metrics for the whole font. */
export type AppearanceWidths = "standard" | ReadonlySet<number>;

const isSimpleFontSubtype = (subtype: unknown): subtype is SimpleFontSubtype => {
  return (
    subtype === "TrueType" || subtype === "Type1" || subtype === "Type3" || subtype === "MMType1"
  );
};

interface ParsedEncoding {
  encoding: FontEncoding;
  // Decoding defaults to WinAnsi for encoding dictionaries with no /BaseEncoding.
  // Metrics still need to distinguish that case from explicit WinAnsi.
  base?: "built-in" | "WinAnsi" | "other";
}

/**
 * SimpleFont handles single-byte encoded fonts (TrueType, Type1, Type3).
 */
export class SimpleFont extends PdfFont {
  /** Font subtype */
  readonly subtype: SimpleFontSubtype;

  /** Base font name */
  readonly baseFontName: string;

  /** First character code in the Widths array */
  readonly firstChar: number;

  /** Last character code in the Widths array */
  readonly lastChar: number;

  /** Width array indexed from firstChar */
  private readonly widths: number[];

  /** Font encoding for encode/decode */
  private readonly encoding: FontEncoding;

  /** ToUnicode map for text extraction (optional) */
  private readonly toUnicodeMap: ToUnicodeMap | null;

  /** Font descriptor with metrics */
  private readonly _descriptor: FontDescriptor | null;

  /** Whether this is a Standard 14 font */
  readonly isStandard14: boolean;

  /** Embedded font program (if available) */
  private readonly embeddedProgram: FontProgram | null;

  private readonly metricsBase?: ParsedEncoding["base"];

  /** Whether /Widths has entries, or leads to a reference that was not followed */
  private readonly hasWidths: boolean;

  constructor(options: {
    subtype: SimpleFontSubtype;
    baseFontName: string;
    firstChar?: number;
    lastChar?: number;
    widths?: number[];
    encoding?: FontEncoding;
    toUnicodeMap?: ToUnicodeMap | null;
    descriptor?: FontDescriptor | null;
    embeddedProgram?: FontProgram | null;
    metricsBase?: ParsedEncoding["base"];
    hasWidths?: boolean;
  }) {
    super();
    this.subtype = options.subtype;
    this.baseFontName = options.baseFontName;
    this.firstChar = options.firstChar ?? 0;
    this.lastChar = options.lastChar ?? 255;
    this.widths = options.widths ?? [];
    this.encoding = options.encoding ?? WinAnsiEncoding.instance;
    this.toUnicodeMap = options.toUnicodeMap ?? null;
    this._descriptor = options.descriptor ?? null;
    this.isStandard14 = isStandard14Font(this.baseFontName);
    this.embeddedProgram = options.embeddedProgram ?? null;
    this.metricsBase = options.metricsBase;
    this.hasWidths = options.hasWidths ?? this.widths.length > 0;
  }

  /**
   * Check if an embedded font program is available.
   */
  get hasEmbeddedProgram(): boolean {
    return this.embeddedProgram !== null;
  }

  /**
   * Get the embedded font program, if available.
   */
  getEmbeddedProgram(): FontProgram | null {
    return this.embeddedProgram;
  }

  /**
   * Get the font descriptor.
   */
  get descriptor(): FontDescriptor | null {
    return this._descriptor;
  }

  /**
   * Get the width of a character code in glyph units (1000 = 1 em).
   */
  getWidth(code: number): number {
    // Try explicit widths array first
    if (code >= this.firstChar && code <= this.lastChar) {
      const width = this.widths[code - this.firstChar];

      if (width !== undefined) {
        return width;
      }
    }

    // For Standard 14 fonts, use built-in metrics
    if (this.isStandard14) {
      // Get glyph name from encoding
      const glyphName = this.getGlyphName(code);

      if (glyphName) {
        const width = getStandard14GlyphWidth(this.baseFontName, glyphName);

        if (typeof width === "number") {
          return width;
        }
      }

      return getStandard14DefaultWidth(this.baseFontName);
    }

    // Try embedded font program
    if (this.embeddedProgram) {
      // Get Unicode for the character code
      const unicode = this.encoding.getUnicode(code);

      if (unicode !== undefined) {
        const gid = this.embeddedProgram.getGlyphId(unicode);

        if (gid !== 0) {
          const width = this.embeddedProgram.getAdvanceWidth(gid);

          // Convert from font units to 1000 units
          return Math.round((width * 1000) / this.embeddedProgram.unitsPerEm);
        }
      }
    }

    // Fall back to missing width
    return this._descriptor?.missingWidth ?? 0;
  }

  /**
   * Get the glyph name for a character code.
   */
  private getGlyphName(code: number): string | undefined {
    // With explicit widths and a descriptor, a code outside the range takes
    // MissingWidth, not a glyph metric (ISO 32000-2 §9.6.2.1, Table 109, and
    // §9.8.1, Table 120). Keep the decoder's fallback for those codes.
    const metricsBase = this.hasWidths && this._descriptor ? undefined : this.metricsBase;

    if (metricsBase && this.encoding instanceof DifferencesEncoding) {
      const name = this.encoding.getOverrideGlyphName(code);

      if (name !== undefined) {
        return name;
      }
    }

    if (metricsBase === "built-in" && this.baseFontName === "ZapfDingbats") {
      return ZapfDingbatsEncoding.instance.getGlyphName(code);
    }

    if (metricsBase === "WinAnsi" && this.baseFontName !== "ZapfDingbats") {
      return WinAnsiEncoding.instance.getGlyphName(code);
    }

    const unicode = this.encoding.getUnicode(code);

    return unicode === undefined ? undefined : unicodeToGlyphName(unicode);
  }

  /**
   * Encode text to character codes.
   */
  encodeText(text: string): number[] {
    return this.encoding.encode(text);
  }

  /**
   * Check the glyph drawn by a Standard 14 appearance against the code used
   * for layout. Keep the permissive decoder separate from this decision.
   * Undefined means that the mapping or advance is uncertain.
   * @internal
   */
  getAppearanceCode(unicode: number, widths: AppearanceWidths): number | "missing" | undefined {
    if (this.metricsBase !== "built-in" && this.metricsBase !== "WinAnsi") {
      return undefined;
    }

    const measured = this.encoding.getCode(unicode);

    if (measured === undefined || measured < 0 || measured > 255 || !Number.isInteger(measured)) {
      return undefined;
    }

    const zapf = this.baseFontName === "ZapfDingbats";
    const winAnsi = this.metricsBase === "WinAnsi";
    const differences = this.encoding instanceof DifferencesEncoding ? this.encoding : null;
    const override = differences?.getOverrideGlyphName(measured);
    let code = measured;
    let glyph = unicodeToGlyphName(unicode);

    if (zapf) {
      if (this.encoding !== ZapfDingbatsEncoding.instance) {
        return undefined;
      }

      glyph = ZapfDingbatsEncoding.instance.getGlyphName(code);
    } else if (override !== undefined && glyphToUnicode(override) === unicode) {
      glyph = override;
    } else if (!winAnsi) {
      // Without /BaseEncoding, an unembedded nonsymbolic font starts from
      // StandardEncoding (ISO 32000-2 §9.6.5.1, Table 112).
      const standard = StandardEncoding.instance.getCode(unicode);

      if (standard === undefined || differences?.getOverrideGlyphName(standard) === ".notdef") {
        return "missing";
      }

      if (differences?.getOverrideGlyphName(standard) !== undefined) {
        return undefined;
      }

      code = standard;
    } else {
      if (override === ".notdef") {
        return "missing";
      }

      // Preserve the guarded WinAnsi writer for named encodings. An
      // unmodified slot in a custom encoding cannot establish that policy.
      if (override !== undefined || (differences && code !== unicode)) {
        return undefined;
      }

      // WinAnsi uses space and hyphen at A0 and AD, while our metrics use
      // nbspace and softhyphen (ISO 32000-2, Annex D.2, Table D.2).
      if (code === 0xa0 || code === 0xad) {
        return undefined;
      }

      if (glyph === "bullet") {
        code = 0x95;
      }
    }

    if (!glyph) {
      return undefined;
    }

    const advance = getStandard14GlyphWidth(this.baseFontName, glyph);

    if (typeof advance !== "number") {
      return undefined;
    }

    // Courier's fixed advance is available for any name. Check the shared
    // Latin repertoire with a font that actually lists its glyphs.
    if (
      this.baseFontName.startsWith("Courier") &&
      getStandard14GlyphWidth("Helvetica", glyph) === undefined
    ) {
      return undefined;
    }

    // Both codes must have an explicit advance if /Widths is present.
    if (widths !== "standard" && (!widths.has(code) || !widths.has(measured))) {
      return undefined;
    }

    const drawnWidth = widths === "standard" ? advance : this.getWidth(code);

    return drawnWidth === this.getWidth(measured) ? code : undefined;
  }

  /**
   * Decode character code to Unicode string.
   */
  toUnicode(code: number): string {
    // Try ToUnicode map first (most accurate)
    if (this.toUnicodeMap?.has(code)) {
      // biome-ignore lint/style/noNonNullAssertion: checked with has(...)
      return this.toUnicodeMap.get(code)!;
    }

    // Fall back to encoding
    const encoded = this.encoding.decode(code);

    if (encoded) {
      return encoded;
    }

    // If encoding failed, try to infer from embedded program
    // For TrueType fonts with symbolic encoding, the code might map directly to GID
    // and we can try to get the Unicode from the font's cmap
    // (This is complex and font-specific, so we just return empty for now)
    return "";
  }

  /**
   * Check if text can be encoded with this font.
   */
  canEncode(text: string): boolean {
    for (const char of text) {
      if (!this.encoding.canEncode(char)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Get width of text in points at a given font size.
   */
  getTextWidth(text: string, fontSize: number): number {
    let totalWidth = 0;
    const codes = this.encodeText(text);

    for (const code of codes) {
      totalWidth += this.getWidth(code);
    }

    return (totalWidth * fontSize) / 1000;
  }

  /**
   * Get the font encoding.
   */
  getEncoding(): FontEncoding {
    return this.encoding;
  }
}

/**
 * Parse a SimpleFont from a PDF font dictionary.
 */
export function parseSimpleFont(
  dict: PdfDict,
  options: {
    resolver?: RefResolver;
    toUnicodeMap?: ToUnicodeMap | null;
  } = {},
): SimpleFont {
  const subtypeName = dict.getName("Subtype", options.resolver);
  const subtype = isSimpleFontSubtype(subtypeName?.value) ? subtypeName.value : "TrueType";

  const baseFontName = dict.getName("BaseFont", options.resolver)?.value ?? "Unknown";
  const firstChar = dict.getNumber("FirstChar", options.resolver)?.value ?? 0;
  const lastChar = dict.getNumber("LastChar", options.resolver)?.value ?? 255;
  // Parse widths array (can be inline or a ref)

  const widthsValue = dict.get("Widths", options.resolver);
  const widthsArray = widthsValue?.type === "array" ? widthsValue : undefined;

  const widths: number[] = [];

  if (widthsArray) {
    for (let i = 0; i < widthsArray.length; i++) {
      const item = widthsArray.at(i, options.resolver);

      if (item instanceof PdfNumber) {
        widths.push(item.value);
      } else {
        widths.push(0);
      }
    }
  }

  const { encoding, base } = parseEncoding(dict, options.resolver);

  // Parse FontDescriptor and embedded font program
  let descriptor: FontDescriptor | null = null;
  let embeddedProgram: FontProgram | null = null;

  const fontDescriptor = dict.get("FontDescriptor", options.resolver);

  if (fontDescriptor?.type === "dict") {
    descriptor = FontDescriptor.parse(fontDescriptor);

    embeddedProgram = parseEmbeddedProgram(fontDescriptor, {
      resolver: options.resolver,
    });
  }

  // A declared program may be unreadable, or its descriptor may be unresolved.
  const unembedded =
    fontDescriptor?.type === "dict"
      ? !embeddedProgram &&
        !["FontFile", "FontFile2", "FontFile3"].some(
          key =>
            fontDescriptor.has(key) && fontDescriptor.get(key, options.resolver)?.type !== "null",
        )
      : !dict.has("FontDescriptor") || fontDescriptor?.type === "null";

  const useGlyphNames =
    unembedded && subtype === "Type1" && baseFontName !== "Symbol" && !baseFontName.includes("+");

  return new SimpleFont({
    metricsBase: useGlyphNames ? base : undefined,
    hasWidths: widths.length > 0 || widthsValue?.type === "ref",
    subtype,
    baseFontName,
    firstChar,
    lastChar,
    widths,
    encoding,
    descriptor,
    embeddedProgram,
    toUnicodeMap: options.toUnicodeMap,
  });
}

/**
 * Parse encoding from font dictionary.
 */
function parseEncoding(dict: PdfDict, resolver?: RefResolver): ParsedEncoding {
  const encodingValue = dict.get("Encoding", resolver);

  if (!encodingValue) {
    const baseFontName = dict.getName("BaseFont", resolver)?.value;
    const base = dict.has("Encoding") ? "other" : "built-in";

    if (baseFontName === "Symbol") {
      return { encoding: SymbolEncoding.instance, base };
    }

    if (baseFontName === "ZapfDingbats") {
      return { encoding: ZapfDingbatsEncoding.instance, base };
    }

    return { encoding: StandardEncoding.instance, base };
  }

  if (encodingValue instanceof PdfName) {
    return {
      encoding: getEncodingByName(encodingValue.value),
      base: explicitMetricsBase(encodingValue.value),
    };
  }

  if (encodingValue instanceof PdfDict) {
    return parseEncodingDict(encodingValue, resolver);
  }

  // A PDF null is equivalent to omission for metrics (ISO 32000-2 §7.3.9).
  return {
    encoding: WinAnsiEncoding.instance,
    base: encodingValue.type === "null" ? "built-in" : "other",
  };
}

/**
 * Parse encoding dictionary.
 */
function parseEncodingDict(dict: PdfDict, resolver?: RefResolver): ParsedEncoding {
  const baseValue = dict.get("BaseEncoding", resolver);
  const name = baseValue?.type === "name" ? baseValue.value : undefined;
  const baseEncoding = name === undefined ? WinAnsiEncoding.instance : getEncodingByName(name);

  const differencesValue = dict.get("Differences", resolver);
  const differencesArray = differencesValue?.type === "array" ? differencesValue : undefined;

  if (!differencesArray && dict.has("Differences") && differencesValue?.type !== "null") {
    return { encoding: baseEncoding };
  }

  let base: ParsedEncoding["base"] = "built-in";

  if (dict.has("BaseEncoding") && baseValue?.type !== "null") {
    base = explicitMetricsBase(name);
  }

  if (!differencesArray || differencesArray.length === 0) {
    return { encoding: baseEncoding, base };
  }

  // Convert array to [number, string, string, ...] format
  const items: Array<number | string> = [];

  for (let i = 0; i < differencesArray.length; i++) {
    const item = differencesArray.at(i);

    if (item instanceof PdfNumber || item instanceof PdfName) {
      items.push(item.value);
      continue;
    }

    // Skipping an entry can shift later names to different codes. Keep the
    // existing decoder, but don't use those names to change the widths.
    base = undefined;
  }

  const differences = DifferencesEncoding.parseDifferencesArray(items);

  return { encoding: new DifferencesEncoding(baseEncoding, differences), base };
}

function explicitMetricsBase(name: string | undefined): ParsedEncoding["base"] {
  return name === "WinAnsiEncoding" ? "WinAnsi" : "other";
}

/** Map of encoding names to their implementations. */
const ENCODING_MAP: Record<string, FontEncoding> = {
  WinAnsiEncoding: WinAnsiEncoding.instance,
  MacRomanEncoding: MacRomanEncoding.instance,
  StandardEncoding: StandardEncoding.instance,
  // MacExpertEncoding not implemented - fall back to Standard
  MacExpertEncoding: StandardEncoding.instance,
};

/**
 * Get encoding by name.
 */
function getEncodingByName(name: string): FontEncoding {
  if (Object.hasOwn(ENCODING_MAP, name)) {
    return ENCODING_MAP[name];
  }

  // Inherited properties used to throw at the first encoding operation.
  // Do not give those names the coverage of a fallback encoding.
  return name in ENCODING_MAP ? invalidEncoding : WinAnsiEncoding.instance;
}

class InvalidEncoding extends SimpleEncoding {
  readonly name = "Invalid";
  protected readonly toUnicode = [];
}

const invalidEncoding = new InvalidEncoding();
