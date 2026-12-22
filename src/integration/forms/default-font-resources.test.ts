/**
 * Integration tests for the default fonts of a new form.
 */

import { PDF } from "#src/api/pdf";
import type { TextFieldOptions } from "#src/api/pdf-form";
import { ContentStreamParser } from "#src/content/parsing/content-stream-parser";
import { isParsedOperation } from "#src/content/parsing/types";
import { type1Font } from "#src/fonts/test-helpers";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import type { PdfRef } from "#src/objects/pdf-ref";
import type { PdfStream } from "#src/objects/pdf-stream";
import { PdfString } from "#src/objects/pdf-string";
import { loadFixture } from "#src/test-utils";
import { describe, expect, it } from "vitest";

import { PDF_DOC_ENCODING, STANDARD_ENCODING } from "./latin-encodings";

/** Entries of /DR /Font as written, without resolving them. */
function defaultFonts(pdf: PDF) {
  const resolve = (ref: PdfRef) => pdf.getObject(ref);
  const resources = pdf.getForm()!.acroForm().getDefaultResources()!;
  const fonts = resources.getDict("Font", resolve)!;

  return { resources, helv: fonts.getRef("Helv"), zadb: fonts.getRef("ZaDb") };
}

function expectDefaultFonts(pdf: PDF): void {
  const { resources, helv, zadb } = defaultFonts(pdf);

  expect(helv).toBeDefined();
  expect(zadb).toBeDefined();
  expect(helv).not.toBe(zadb);

  for (const [ref, name] of [
    [helv, "Helvetica"],
    [zadb, "ZapfDingbats"],
  ] as const) {
    const font = pdf.getObject(ref!);

    expect(font).toBeInstanceOf(PdfDict);
    expect(font).toMatchObject({ type: "dict" });
    expect((font as PdfDict).getName("Subtype")?.value).toBe("Type1");
    expect((font as PdfDict).getName("BaseFont")?.value).toBe(name);
  }

  expect(resources.has("Encoding")).toBe(false);
}

/** Glyph names by code: StandardEncoding with the /Differences written in the font. */
function writtenEncoding(font: PdfDict): (string | undefined)[] {
  const names = [...STANDARD_ENCODING];
  let code = 0;

  for (const item of font.getDict("Encoding")?.getArray("Differences") ?? []) {
    if (item.type === "number") {
      code = item.value;
    } else if (item.type === "name") {
      names[code++] = item.value === ".notdef" ? undefined : item.value;
    } else {
      throw new Error(`Expected a code or a glyph name, got ${item.type}`);
    }
  }

  return names;
}

/** Read what an appearance draws, and the font its own resources give for it. */
function read(pdf: PDF, stream: PdfStream) {
  const resolve = (ref: PdfRef) => pdf.getObject(ref);
  const { operations } = new ContentStreamParser(stream.getDecodedData()).parse();
  const lines: string[] = [];
  const glyphs: string[] = [];
  const origins: number[] = [];
  let name = "";
  let size = 0;
  let x = 0;

  const number = (value: unknown) => (typeof value === "number" ? value : Number.NaN);
  const fonts = stream.getDict("Resources", resolve)?.getDict("Font", resolve);

  for (const operation of operations.filter(isParsedOperation)) {
    const [operand, second] = operation.operands;

    if (operation.operator === "Tf" && operand.type === "name") {
      name = operand.value;
      size = "value" in second ? number(second.value) : Number.NaN;
    }

    if (operation.operator === "Td" && operand.type === "number") {
      x += operand.value;
    }

    if (operation.operator === "Tj" && operand.type === "string") {
      // An embedded font has no dictionary until the document is saved.
      const font = fonts?.getDict(name, resolve);
      const encoding = font ? writtenEncoding(font) : [];

      lines.push(hex(operand.value));
      glyphs.push(Array.from(operand.value, code => encoding[code] ?? ".notdef").join(" "));
      origins.push(x);
    }
  }

  return { name, size, lines, glyphs, origins, ref: fonts?.getRef(name), fonts };
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

function readText(pdf: PDF) {
  const field = pdf.getForm()!.getTextField("text")!;

  return read(pdf, field.getWidgets()[0].getNormalAppearance()!);
}

function drawText(options: TextFieldOptions, width = 200, height = 24): PDF {
  const pdf = PDF.create();
  const field = pdf.getOrCreateForm().createTextField("text", { fontSize: 12, ...options });

  pdf.addPage().drawField(field, { x: 50, y: 500, width, height });

  return pdf;
}

/** Check an appearance when drawn, set again, reloaded, and saved both ways. */
async function atEveryStage(pdf: PDF, value: string, check: (pdf: PDF) => void): Promise<void> {
  const setValue = (target: PDF) => {
    target.getForm()!.getTextField("text")!.setValue("A");
    target.getForm()!.getTextField("text")!.setValue(value);
    check(target);
  };

  check(pdf);
  setValue(pdf);

  const input = await pdf.save();
  const loaded = await PDF.load(input);
  check(loaded);
  setValue(loaded);

  const saved = await loaded.save({ incremental: true });
  expect(saved.subarray(0, input.length)).toEqual(input);
  check(await PDF.load(saved));

  const again = await PDF.load(await loaded.save());
  check(again);
}

describe("default form font resources", () => {
  it("references both fonts in a new form before and after a full save", async () => {
    const pdf = PDF.create();
    pdf.addPage();
    pdf.getOrCreateForm();

    expectDefaultFonts(pdf);
    expectDefaultFonts(await PDF.load(await pdf.save()));
  });

  it("references both fonts after an incremental save adds the form", async () => {
    const input = await loadFixture("basic", "document.pdf");
    const pdf = await PDF.load(input);
    pdf.getOrCreateForm();

    const saved = await pdf.save({ incremental: true });

    expect(saved.length).toBeGreaterThan(input.length);
    expect(saved.subarray(0, input.length)).toEqual(input);
    expectDefaultFonts(await PDF.load(saved));
  });
});

describe("default form font encoding", () => {
  it("assigns the PDFDocEncoding glyph to each of the 256 codes", async () => {
    const pdf = PDF.create();
    pdf.addPage();
    pdf.getOrCreateForm();
    const loaded = await PDF.load(await pdf.save());

    for (const source of [pdf, loaded]) {
      const { helv, zadb } = defaultFonts(source);
      const font = source.getObject(helv!) as PdfDict;
      const encoding = font.getDict("Encoding")!;

      expect(encoding.getName("Type")?.value).toBe("Encoding");
      expect(encoding.has("BaseEncoding")).toBe(false);
      expect(writtenEncoding(font)).toEqual(PDF_DOC_ENCODING);
      expect((source.getObject(zadb!) as PdfDict).has("Encoding")).toBe(false);
    }
  });

  it.each([
    ["é ñ ü", "E9 20 F1 20 FC", "eacute space ntilde space udieresis"],
    ["O’Brien", "4F 90 42 72 69 65 6E", "O quoteright B r i e n"],
    [
      "2019 – 2024",
      "32 30 31 39 20 85 20 32 30 32 34",
      "two zero one nine space endash space two zero two four",
    ],
    ["€5", "A0 35", "Euro five"],
    ["Łukasz", "95 75 6B 61 73 7A", "Lslash u k a s z"],
    ["it's", "69 74 27 73", "i t quotesingle s"],
    ["`", "60", "grave"],
  ])("draws %s in the shared Helvetica", async (value, bytes, glyphs) => {
    await atEveryStage(drawText({ defaultValue: value }), value, pdf => {
      const text = readText(pdf);

      expect(text).toMatchObject({ name: "Helv", size: 12, lines: [bytes], glyphs: [glyphs] });
      expect(text.ref).toBe(defaultFonts(pdf).helv);
      expect(pdf.getForm()!.getTextField("text")!.getValue()).toBe(value);
    });
  });

  // Łukasz is 556 + 556 + 500 + 556 + 500 + 500 units wide.
  it.each([
    ["left", 2],
    ["center", 30.992],
    ["right", 59.984],
  ] as const)("starts %s-aligned text by the Helvetica widths", (alignment, x) => {
    const pdf = drawText({ defaultValue: "Łukasz", alignment }, 100);

    expect(readText(pdf).origins[0]).toBeCloseTo(x, 3);
  });

  it("measures the glyph that an accented code draws", () => {
    const right = (value: string) =>
      readText(drawText({ defaultValue: value, alignment: "right" }, 100)).origins[0];

    // The field is 100 pt wide with 2 pt of padding on each side.
    expect(98 - right("Ł")).toBeCloseTo(6.672, 3);
  });

  it("sizes accented and plain letters of the same width alike", () => {
    const size = (value: string) =>
      readText(drawText({ defaultValue: value, fontSize: 0 }, 48, 28)).size;

    // The height allows (28 - 4) * 0.7 pt, less whole points until the text fits 44 pt.
    expect(size("Lukasz")).toBeCloseTo(13.8, 5);
    expect(size("Łukasz")).toBeCloseTo(13.8, 5);
  });
});

describe("choosing between the default Helvetica and other fonts", () => {
  /** A saved form with DejaVu Sans after the two default fonts in /DR. */
  async function formWithSans(): Promise<PDF> {
    const pdf = drawText({ defaultValue: "A" });
    const font = pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));

    font.markUsedInForm();
    font.encodeTextToGids("5\u00ad");
    pdf.getForm()!.acroForm().getDefaultResources()!.getDict("Font")!.set("Sans", font.ref);

    return PDF.load(await pdf.save());
  }

  it("draws a soft hyphen with a font that has one", async () => {
    const pdf = await formWithSans();
    const field = pdf.getForm()!.getTextField("text")!;

    field.setValue("5€");
    expect(readText(pdf)).toMatchObject({ name: "Helv", lines: ["35 A0"] });

    // PDFDocEncoding has no code for U+00AD.
    field.setValue("5\u00ad5");
    expect(readText(pdf)).toMatchObject({ name: "Sans", lines: ["00 18 00 6F 00 18"] });
  });

  it("prefers the font of the field, then the font of the form", async () => {
    const bytes = await loadFixture("fonts", "ttf/DejaVuSans.ttf");
    const pdf = await PDF.load(await drawText({ defaultValue: "A" }).save());
    const field = pdf.getForm()!.getTextField("text")!;
    const [formFont, fieldFont] = [pdf.embedFont(bytes), pdf.embedFont(bytes)];

    pdf.getForm()!.acroForm().setDefaultFont(formFont);
    field.setValue("é");
    expect(readText(pdf).ref).toBe(formFont.ref);

    field.setFont(fieldFont);
    field.setValue("è");
    expect(readText(pdf).ref).toBe(fieldFont.ref);
  });

  it("prefers the font of the previous appearance", async () => {
    const pdf = PDF.create();
    const form = pdf.getOrCreateForm();
    const acroForm = form.acroForm();
    const field = form.createTextField("text", { defaultValue: "A" });
    const courier = type1Font("Courier");

    courier.set("Encoding", PdfName.of("WinAnsiEncoding"));
    const ref = pdf.register(courier);
    acroForm.getDefaultResources()!.getDict("Font")!.set("Cour", ref);
    acroForm.clearCache();

    field.getDict().set("DA", PdfString.fromString("/Cour 12 Tf 0 g"));
    pdf.addPage().drawField(field, { x: 50, y: 500, width: 200, height: 24 });
    field.getDict().set("DA", PdfString.fromString("/Helv 12 Tf 0 g"));
    field.setValue("é");

    expect(readText(pdf)).toMatchObject({ name: "Cour", ref, lines: ["E9"] });
  });
});

describe("line breaks in the default Helvetica", () => {
  const FIRST = "46 69 72 73 74 20 6C 69 6E 65";
  const YEARS = "32 30 31 39 20 85 20 32 30 32 34";

  it.each([
    { text: "First line\n2019 – 2024", lines: [FIRST, YEARS], origins: [152.664, 131.28] },
    {
      text: "First line\né Ł €",
      lines: [FIRST, "E9 20 95 20 A0"],
      origins: [152.664, 171.312],
    },
    { text: "First line\r\n2019 – 2024", lines: [FIRST, YEARS], origins: [152.664, 131.28] },
    { text: "First line\r2019 – 2024", lines: [FIRST, YEARS], origins: [152.664, 131.28] },
    {
      text: "First line\n\n2019 – 2024",
      lines: [FIRST, "", YEARS],
      origins: [152.664, 198, 131.28],
    },
    { text: "First\tline\n2019 – 2024", lines: [FIRST, YEARS], origins: [152.664, 131.28] },
  ])("draws $text in the shared font", async ({ text, lines, origins }) => {
    const pdf = drawText({ defaultValue: text, multiline: true, alignment: "right" }, 200, 80);

    expect(pdf.getForm()!.getTextField("text")!.getValue()).toBe(text);

    await atEveryStage(pdf, text, current => {
      const result = readText(current);

      expect(result).toMatchObject({ name: "Helv", lines });
      expect(result.ref).toBe(defaultFonts(current).helv);
      expect(result.origins).toHaveLength(origins.length);

      for (const [i, x] of origins.entries()) {
        expect(result.origins[i]).toBeCloseTo(x, 3);
      }
    });

    // A carriage return in a literal string is read as a line feed (7.3.4.2, Table 3).
    const reloaded = await PDF.load(await pdf.save());
    const value = reloaded.getForm()!.getTextField("text")!.getValue();

    expect(value).toBe(text.replace(/\r\n?/g, "\n"));
  });

  it("uses the shared font when the embedded font of the field rejects the break", async () => {
    const text = "First line\n2019 – 2024";
    const pdf = PDF.create();
    const font = pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));
    const field = pdf
      .getOrCreateForm()
      .createTextField("text", { defaultValue: text, multiline: true, font, fontSize: 12 });

    expect(font.canEncode(text)).toBe(false);
    pdf.addPage().drawField(field, { x: 50, y: 500, width: 200, height: 80 });

    await atEveryStage(pdf, text, current => {
      const result = readText(current);

      expect(result).toMatchObject({ name: "Helv", lines: [FIRST, YEARS] });
      expect(result.ref).toBe(defaultFonts(current).helv);
    });
  });

  it("keeps the last resort for a loaded Japanese font", async () => {
    const pdf = drawText({ defaultValue: "A", multiline: true }, 200, 80);
    const font = pdf.embedFont(await loadFixture("fonts", "ttf/NotoSansJP-Regular.ttf"));

    font.markUsedInForm();
    font.encodeTextToGids("a日本");
    pdf.getForm()!.acroForm().getDefaultResources()!.getDict("Font")!.set("Sans", font.ref);

    const loaded = await PDF.load(await pdf.save());
    const field = loaded.getForm()!.getTextField("text")!;

    field.setValue("a日本");
    expect(readText(loaded).name).toBe("Sans");

    field.setValue("a\n日本");
    expect(readText(loaded)).toMatchObject({ name: "Helv", ref: undefined });
    expect(readText(loaded).lines).toEqual(["61", "FE FF 65 E5 67 2C"]);
  });
});
