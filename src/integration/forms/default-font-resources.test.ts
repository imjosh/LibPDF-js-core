/**
 * Integration tests for the default fonts of a new form.
 */

import { PDF } from "#src/api/pdf";
import type { TextFieldOptions } from "#src/api/pdf-form";
import type { PDFPage } from "#src/api/pdf-page";
import { ContentStreamParser } from "#src/content/parsing/content-stream-parser";
import { isParsedOperation } from "#src/content/parsing/types";
import { AppearanceGenerator } from "#src/document/forms/appearance-generator";
import type { ButtonField, FormField } from "#src/document/forms/fields";
import { type1Font } from "#src/fonts/test-helpers";
import { rgb } from "#src/helpers/colors";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfRef } from "#src/objects/pdf-ref";
import type { PdfStream } from "#src/objects/pdf-stream";
import { PdfString } from "#src/objects/pdf-string";
import { loadFixture, saveTestOutput } from "#src/test-utils";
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

/** A saved form with DejaVu Sans, holding the given glyphs, after the default fonts in /DR. */
async function formWithSans(glyphs: string): Promise<PDF> {
  const pdf = drawText({ defaultValue: "A" });
  const font = pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));

  font.markUsedInForm();
  font.encodeTextToGids(glyphs);
  pdf.getForm()!.acroForm().getDefaultResources()!.getDict("Font")!.set("Sans", font.ref);

  return PDF.load(await pdf.save());
}

/** Give a choice field options whose displayed text differs from the exported value. */
function setOptions(field: FormField, options: [value: string, display: string][]): void {
  const pairs = options.map(pair => PdfArray.of(...pair.map(text => PdfString.fromString(text))));

  field.getDict().set("Opt", new PdfArray(pairs));
}

/** Add a push button, which has no create method, with a generated appearance. */
function drawButton(pdf: PDF, page: PDFPage, caption: string, rect: number[]): PdfStream {
  const acroForm = pdf.getForm()!.acroForm();
  const ref = pdf.register(
    PdfDict.of({
      Type: PdfName.of("Annot"),
      Subtype: PdfName.of("Widget"),
      FT: PdfName.of("Btn"),
      Ff: PdfNumber.of(65536),
      T: PdfString.fromString("button"),
      DA: PdfString.fromString("/Helv 12 Tf 0 g"),
      Rect: new PdfArray(rect.map(value => PdfNumber.of(value))),
      MK: PdfDict.of({ CA: PdfString.fromString(caption) }),
      F: PdfNumber.of(4),
      P: page.ref,
    }),
  );
  const annotations = page.dict.getArray("Annots", ref => pdf.getObject(ref));

  if (annotations) {
    annotations.push(ref);
  } else {
    page.dict.set("Annots", PdfArray.of(ref));
  }

  acroForm.addField(ref);
  acroForm.clearCache();

  const field = acroForm.getField("button") as ButtonField;
  const [widget] = field.getWidgets();
  const generator = new AppearanceGenerator(acroForm, pdf.context.registry);
  const stream = generator.generateButtonAppearance(field, widget);

  widget.setNormalAppearance(stream);

  return stream;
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
  it("draws a soft hyphen with a font that has one", async () => {
    const pdf = await formWithSans("5\u00ad");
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

    // A carriage return in a literal string is read as a line feed (ISO 32000-2 §7.3.4.2, Table 3).
    const reloaded = await PDF.load(await pdf.save());
    const value = reloaded.getForm()!.getTextField("text")!.getValue();

    expect(value).toBe(text.replace(/\r\n?/g, "\n"));
  });

  it.each([
    { text: "First line\n2019 – 2024", lines: [FIRST, YEARS] },
    { text: "First line\né Ł €", lines: [FIRST, "E9 20 95 20 A0"] },
  ])("uses the shared font when the embedded font rejects the break in $text", async row => {
    const { text, lines } = row;
    const pdf = PDF.create();
    const font = pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));
    const field = pdf
      .getOrCreateForm()
      .createTextField("text", { defaultValue: text, multiline: true, font, fontSize: 12 });

    expect(font.canEncode(text)).toBe(false);
    pdf.addPage().drawField(field, { x: 50, y: 500, width: 200, height: 80 });

    await atEveryStage(pdf, text, current => {
      const result = readText(current);

      expect(result).toMatchObject({ name: "Helv", lines });
      expect(result.ref).toBe(defaultFonts(current).helv);
    });
  });

  it("keeps a space that ends a line", () => {
    const pdf = drawText({ defaultValue: "é \nb", multiline: true }, 200, 80);

    expect(readText(pdf).lines).toEqual(["E9 20", "62"]);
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

describe("default fonts in other fields", () => {
  it("draws the displayed text of a dropdown", async () => {
    const pdf = PDF.create();
    const field = pdf
      .getOrCreateForm()
      .createDropdown("price", { options: ["price"], fontSize: 12 });

    setOptions(field, [["price", "€5"]]);
    field.getDict().set("V", PdfString.fromString("price"));
    pdf.addPage().drawField(field, { x: 50, y: 500, width: 200, height: 24 });

    for (const current of [pdf, await PDF.load(await pdf.save())]) {
      const dropdown = current.getForm()!.getDropdown("price")!;
      const text = read(current, dropdown.getWidgets()[0].getNormalAppearance()!);

      expect(dropdown.getValue()).toBe("price");
      expect(text).toMatchObject({ name: "Helv", lines: ["A0 35"], glyphs: ["Euro five"] });
      expect(text.ref).toBe(defaultFonts(current).helv);
    }
  });

  it("draws every row of a list box in the font that an unselected row needs", async () => {
    const pdf = await formWithSans("€5Ω");
    const field = pdf.getForm()!.createListbox("list", { options: ["a", "b"], fontSize: 12 });

    setOptions(field, [
      ["a", "€5"],
      ["b", "Ω"],
    ]);
    pdf.getPage(0)!.drawField(field, { x: 50, y: 400, width: 200, height: 60 });
    field.setValue(["a"]);

    const text = read(pdf, field.getWidgets()[0].getNormalAppearance()!);

    expect(field.getValue()).toEqual(["a"]);
    expect(text).toMatchObject({ name: "Sans", lines: ["0B 7F 00 18", "03 3D"] });
  });

  it("draws the caption of a push button", () => {
    const pdf = PDF.create();
    pdf.getOrCreateForm();

    const text = read(pdf, drawButton(pdf, pdf.addPage(), "€5", [50, 500, 150, 524]));

    expect(text).toMatchObject({ name: "Helv", lines: ["A0 35"], glyphs: ["Euro five"] });
    expect(text.ref).toBe(defaultFonts(pdf).helv);
  });

  it("draws a check mark in ZapfDingbats and a digit in Helvetica when the field names /ZaDb", () => {
    const pdf = PDF.create();
    const field = pdf.getOrCreateForm().createTextField("text", { defaultValue: "✓" });

    field.getDict().set("DA", PdfString.fromString("/ZaDb 12 Tf 0 g"));
    pdf.addPage().drawField(field, { x: 50, y: 500, width: 200, height: 24 });

    expect(readText(pdf)).toMatchObject({ name: "ZaDb", lines: ["33"] });
    expect(readText(pdf).ref).toBe(defaultFonts(pdf).zadb);

    field.setValue("4");
    expect(readText(pdf)).toMatchObject({ name: "Helv", lines: ["34"], glyphs: ["four"] });
    expect(readText(pdf).ref).toBe(defaultFonts(pdf).helv);
  });

  describe.each(["valid", "missing", "wrong generation", "malformed"])("a %s /ZaDb", state => {
    it.each([false, true])("does not affect button marks (incremental %s)", async incremental => {
      const input = await drawText({ defaultValue: "A" }).save();
      const pdf = await PDF.load(input);
      const form = pdf.getForm()!;
      const fonts = form.acroForm().getDefaultResources()!.getDict("Font")!;
      const { zadb } = defaultFonts(pdf);

      if (state === "missing") {
        fonts.set("ZaDb", PdfRef.of(9999));
      } else if (state === "wrong generation") {
        fonts.set("ZaDb", PdfRef.of(zadb!.objectNumber, 1));
      } else if (state === "malformed") {
        fonts.set("ZaDb", pdf.register(PdfDict.of({ Type: PdfName.of("Page") })));
      }

      const page = pdf.getPage(0)!;
      const checkbox = form.createCheckbox("check", { defaultChecked: true });
      const radio = form.createRadioGroup("radio", { options: ["One"], defaultValue: "One" });

      page.drawField(checkbox, { x: 50, y: 400, width: 20, height: 20 });
      page.drawField(radio, { x: 80, y: 400, width: 20, height: 20, option: "One" });

      const saved = await pdf.save({ incremental });

      if (incremental) {
        expect(saved.subarray(0, input.length)).toEqual(input);
      }

      const loaded = await PDF.load(saved);
      const result = loaded.getForm()!;

      expect(result.getCheckbox("check")!.isChecked()).toBe(true);
      expect(result.getRadioGroup("radio")!.getValue()).toBe("One");

      for (const [field, code] of [
        [result.getCheckbox("check")!, "34"],
        [result.getRadioGroup("radio")!, "6C"],
      ] as const) {
        const [widget] = field.getWidgets();
        const on = read(loaded, widget.getNormalAppearance(widget.getOnValue()!)!);
        const off = read(loaded, widget.getNormalAppearance("Off")!);
        const font = on.fonts!.get("ZaDb") as PdfDict;

        expect(on).toMatchObject({ name: "ZaDb", lines: [code], ref: undefined });
        expect(font.getName("BaseFont")?.value).toBe("ZapfDingbats");
        expect(font.has("Encoding")).toBe(false);
        expect(off).toMatchObject({ name: "", lines: [], fonts: undefined });
      }
    });
  });
});

describe("flattened default fonts", () => {
  it("keeps the font and bytes, and text extraction reads them", async () => {
    const text = "Łukasz — €5 é";
    const pdf = drawText({ defaultValue: text });
    const { helv } = defaultFonts(pdf);

    pdf.getForm()!.flatten();

    const resolve = (ref: PdfRef) => pdf.getObject(ref);
    const objects = pdf
      .getPage(0)!
      .dict.getDict("Resources", resolve)!
      .getDict("XObject", resolve)!;
    const [key] = objects.keys();
    const flat = read(pdf, objects.get(key.value, resolve) as PdfStream);

    expect(flat.ref).toBe(helv);
    expect(flat.lines).toEqual(["95 75 6B 61 73 7A 20 84 20 A0 35 20 E9"]);

    const loaded = await PDF.load(await pdf.save());
    expect(loaded.getForm()).toBeNull();
    expect(loaded.getPage(0)!.extractText().text).toBe(text);

    const target = PDF.create();
    await target.copyPagesFrom(loaded, [0]);
    const copy = await PDF.load(await target.save());
    expect(copy.getPage(0)!.extractText().text).toBe(text);
  });
});

describe("default font sample", () => {
  it("writes a labeled row for each kind of field", async () => {
    const pdf = PDF.create();
    const page = pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const years = "First line\n2019 – 2024";
    const accents = "First line\né Ł €";
    const borderColor = rgb(0.6, 0.6, 0.6);
    let y = 770;

    /** Label the next row and return the rectangle for its field. */
    const row = (label: string, width = 200, height = 20) => {
      y -= height + 8;
      page.drawText(label, { x: 40, y: y + 5, size: 9 });

      return { x: 220, y, width, height };
    };

    // [name, label, value, operands, options, size of the field]
    const texts: [string, string, string, string[], TextFieldOptions?, number?, number?][] = [
      ["empty", "Empty text field", "", [""]],
      ["filled", "Filled text field", "Plain", ["50 6C 61 69 6E"]],
      ["accents", "Accented letters", "é ñ ü", ["E9 20 F1 20 FC"]],
      ["quote", "Right single quote", "O’Brien", ["4F 90 42 72 69 65 6E"]],
      ["dash", "En dash", "2019 – 2024", ["32 30 31 39 20 85 20 32 30 32 34"]],
      ["euro", "Euro", "€5", ["A0 35"]],
      ["stroke", "L with stroke", "Łukasz", ["95 75 6B 61 73 7A"]],
      ["apostrophe", "Straight apostrophe", "it's", ["69 74 27 73"]],
      ["grave", "Grave accent", "`", ["60"]],
      ["left", "Left", "Łukasz", ["95 75 6B 61 73 7A"], { alignment: "left" }, 100],
      ["center", "Center", "Łukasz", ["95 75 6B 61 73 7A"], { alignment: "center" }, 100],
      ["right", "Right", "Łukasz", ["95 75 6B 61 73 7A"], { alignment: "right" }, 100],
      ["auto", "Automatic size", "Łukasz", ["95 75 6B 61 73 7A"], { fontSize: 0 }, 48],
      [
        "years",
        "Line break, en dash",
        years,
        ["46 69 72 73 74 20 6C 69 6E 65", "32 30 31 39 20 85 20 32 30 32 34"],
        { multiline: true },
        200,
        40,
      ],
      [
        "breaks",
        "Line break, accents",
        accents,
        ["46 69 72 73 74 20 6C 69 6E 65", "E9 20 95 20 A0"],
        { multiline: true },
        200,
        40,
      ],
    ];

    for (const [name, label, value, , options, width, height] of texts) {
      const field = form.createTextField(name, {
        ...(name === "empty" ? {} : { defaultValue: value }),
        fontSize: 12,
        borderColor,
        ...options,
      });

      page.drawField(field, row(label, width, height));
    }

    const mark = form.createTextField("mark", { defaultValue: "✓", fontSize: 12, borderColor });
    mark.getDict().set("DA", PdfString.fromString("/ZaDb 12 Tf 0 g"));
    page.drawField(mark, row("Text field with /ZaDb"));

    const dropdown = form.createDropdown("dropdown", {
      options: ["€5", "€10"],
      defaultValue: "€5",
      fontSize: 12,
      borderColor,
    });
    page.drawField(dropdown, row("Dropdown"));

    const list = form.createListbox("list", {
      options: ["Łukasz", "José"],
      defaultValue: ["José"],
      fontSize: 12,
      borderColor,
    });
    page.drawField(list, row("List box", 200, 34));

    const button = row("Push button", 100);
    drawButton(pdf, page, "€5", [button.x, button.y, button.x + 100, button.y + button.height]);

    page.drawField(
      form.createCheckbox("checked", { defaultChecked: true, borderColor }),
      row("Checked checkbox", 18, 18),
    );
    page.drawField(form.createCheckbox("clear", { borderColor }), row("Clear checkbox", 18, 18));

    const radio = form.createRadioGroup("radio", { options: ["One", "Two"], defaultValue: "One" });
    const first = row("Radio group", 18, 18);
    page.drawField(radio, { ...first, option: "One" });
    page.drawField(radio, { ...first, x: first.x + 30, option: "Two" });

    expect(y).toBeGreaterThan(20);

    const bytes = await pdf.save();
    await saveTestOutput("forms/default-font-resources.pdf", bytes);

    const loaded = await PDF.load(bytes);
    const result = loaded.getForm()!;
    const { helv, zadb } = defaultFonts(loaded);
    const drawn = (field: FormField, state?: string) =>
      read(loaded, field.getWidgets()[0].getNormalAppearance(state)!);

    expectDefaultFonts(loaded);

    for (const [name, , value, lines, options] of texts) {
      const field = result.getTextField(name)!;
      const text = drawn(field);

      expect(field.getDict().getString("DA")?.asString()).toContain(
        `/Helv ${options?.fontSize ?? 12} Tf`,
      );
      expect(field.getValue()).toBe(value);
      expect(field.getDict().getString("DV")?.asString() ?? "").toBe(value);
      expect(text).toMatchObject({ name: "Helv", lines });
      expect(text.ref).toBe(helv);
    }

    const check = result.getTextField("mark")!;
    expect(check.getDict().getString("DA")?.asString()).toBe("/ZaDb 12 Tf 0 g");
    expect(check.getValue()).toBe("✓");
    expect(check.getDict().getString("DV")?.asString()).toBe("✓");
    expect(drawn(check)).toMatchObject({ name: "ZaDb", lines: ["33"] });
    expect(drawn(check).ref).toBe(zadb);

    for (const [field, value, lines] of [
      [result.getDropdown("dropdown")!, "€5", ["A0 35"]],
      [result.getListBox("list")!, ["José"], ["95 75 6B 61 73 7A", "4A 6F 73 E9"]],
    ] as const) {
      expect(field.getDict().getString("DA")?.asString()).toContain("/Helv 12 Tf");
      expect(field.getValue()).toEqual(value);
      expect(field.getDict().get("DV")).toEqual(field.getDict().get("V"));
      expect(drawn(field)).toMatchObject({ name: "Helv", lines });
      expect(drawn(field).ref).toBe(helv);
    }

    const caption = drawn(result.acroForm().getField("button")!);
    expect(caption).toMatchObject({ name: "Helv", lines: ["A0 35"] });
    expect(caption.ref).toBe(helv);

    for (const [name, checked] of [
      ["checked", true],
      ["clear", false],
    ] as const) {
      const field = result.getCheckbox(name)!;

      expect(field.isChecked()).toBe(checked);
      expect(drawn(field, field.getWidgets()[0].getOnValue()!).lines).toEqual(["34"]);
      expect(drawn(field, "Off").fonts).toBeUndefined();
    }

    const group = result.getRadioGroup("radio")!;
    expect(group.getValue()).toBe("One");
    expect(group.getWidgets()).toHaveLength(2);
    expect(drawn(group, group.getWidgets()[0].getOnValue()!).lines).toEqual(["6C"]);
    expect(drawn(group, "Off").fonts).toBeUndefined();
  });
});
