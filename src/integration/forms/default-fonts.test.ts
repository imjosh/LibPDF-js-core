/**
 * The default /Helv and /ZaDb fonts in a form's /DR as indirect objects,
 * and the appearance streams that draw with them.
 *
 * ISO 32000-2 §12.7.3 (Table 224) defines /DR; §7.8.3 (Table 34) its /Font map.
 */

import { PDF } from "#src/api/pdf";
import type { PDFForm } from "#src/api/pdf-form";
import type { PDFPage } from "#src/api/pdf-page";
import { ContentStreamBuilder } from "#src/content/content-stream";
import { AppearanceGenerator } from "#src/document/forms/appearance-generator";
import type { ButtonField } from "#src/document/forms/fields";
import { beginText, endText, setFont, showText } from "#src/helpers/operators";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfRef } from "#src/objects/pdf-ref";
import { PdfStream } from "#src/objects/pdf-stream";
import { PdfString } from "#src/objects/pdf-string";
import { loadFixture, saveTestOutput } from "#src/test-utils";
import { describe, expect, it } from "vitest";

interface FormSetup {
  pdf: PDF;
  form: PDFForm;
  page: PDFPage;
}

function createForm(): FormSetup {
  const pdf = PDF.create();
  pdf.addPage({ size: "letter" });

  const form = pdf.getOrCreateForm();
  const page = pdf.getPage(0)!;

  return { pdf, form, page };
}

function resolver(pdf: PDF): (ref: PdfRef) => ReturnType<PDF["getObject"]> {
  return ref => pdf.getObject(ref);
}

let fieldCount = 0;

/** A field name not used before in this file. */
function nextName(prefix: string): string {
  fieldCount++;

  return `${prefix}${fieldCount}`;
}

async function reload(pdf: PDF): Promise<FormSetup> {
  const loaded = await PDF.load(await pdf.save());

  return { pdf: loaded, form: loaded.getForm()!, page: loaded.getPage(0)! };
}

function drFonts(pdf: PDF): PdfDict {
  const resolve = resolver(pdf);

  return pdf
    .getCatalog()
    .getDict("AcroForm", resolve)!
    .getDict("DR", resolve)!
    .getDict("Font", resolve)!;
}

/** Decoded content as one byte per character, and the raw /Font entries of its resources. */
function appearance(pdf: PDF, stream: PdfStream | null): { content: string; fonts: PdfDict } {
  expect(stream).not.toBeNull();

  const resolve = resolver(pdf);
  const fonts = stream!.getDict("Resources", resolve)?.getDict("Font", resolve) ?? new PdfDict();

  return { content: String.fromCharCode(...stream!.getDecodedData()), fonts };
}

function fieldDict(pdf: PDF, name: string): PdfDict {
  const resolve = resolver(pdf);
  const fields = pdf.getCatalog().getDict("AcroForm", resolve)!.getArray("Fields", resolve)!;

  for (const entry of fields) {
    const field = entry instanceof PdfRef ? pdf.getObject(entry) : entry;

    if (field instanceof PdfDict && field.getString("T")?.asString() === name) {
      return field;
    }
  }

  throw new Error(`No field named ${name}`);
}

function fontNames(fonts: PdfDict): string[] {
  return [...fonts.keys()].map(key => key.value);
}

let nextFieldY = 740;

function drawTextField(
  { pdf, form, page }: FormSetup,
  value: string,
  options: { fontSize?: number; alignment?: "left" | "center" | "right"; multiline?: boolean } = {},
) {
  nextFieldY = nextFieldY < 60 ? 740 : nextFieldY - 26;

  const field = form.createTextField(nextName("text"), {
    defaultValue: value,
    ...options,
  });

  page.drawField(field, { x: 40, y: nextFieldY, width: 200, height: 24 });

  return appearance(pdf, field.getWidgets()[0].getNormalAppearance());
}

function standardFont(baseFont: string, extra: Record<string, PdfName | PdfRef> = {}): PdfDict {
  return PdfDict.of({
    Type: PdfName.of("Font"),
    Subtype: PdfName.of("Type1"),
    BaseFont: PdfName.of(baseFont),
    ...extra,
  });
}

/** A new form whose defaults are direct dictionaries, the shape earlier releases wrote. */
function createFormWithDirectDefaults(): FormSetup {
  return withDrFonts(createForm(), {
    Helv: standardFont("Helvetica"),
    ZaDb: standardFont("ZapfDingbats"),
  });
}

const LAYOUTS = [
  { fontSize: 12, alignment: "left" },
  { fontSize: 0, alignment: "center" },
  { fontSize: 0, alignment: "right" },
] as const;

const DEFAULT_FONT_VALUES = ["", "abc", "àéü", "✓", "✓ ✗ ●", "✓ yes", "é", "€", "—", "Ł"];

describe("default form fonts", () => {
  it("registers /Helv and /ZaDb as indirect objects in a new form", () => {
    const { pdf } = createForm();
    const fonts = drFonts(pdf);

    expect(fonts.get("Helv")).toBeInstanceOf(PdfRef);
    expect(fonts.get("ZaDb")).toBeInstanceOf(PdfRef);
  });

  it("shares the /Helv reference in a text appearance", () => {
    const setup = createForm();
    const { fonts } = drawTextField(setup, "abc", { fontSize: 12 });

    expect(fonts.get("Helv")).toBe(drFonts(setup.pdf).get("Helv"));
  });

  it("keeps the decoded text appearance of the direct defaults", () => {
    const shared = createForm();
    const direct = createFormWithDirectDefaults();
    const helv = drFonts(shared.pdf).get("Helv");

    for (const value of DEFAULT_FONT_VALUES) {
      for (const layout of LAYOUTS) {
        const now = drawTextField(shared, value, layout);
        const before = drawTextField(direct, value, layout);

        expect(now.content, `${value} ${layout.alignment}`).toBe(before.content);
        expect(fontNames(now.fonts)).toEqual(["Helv"]);
        expect(now.fonts.get("Helv")).toBe(helv);
      }
    }
  });

  it("keeps the decoded multiline appearance of the direct defaults", () => {
    const shared = createForm();
    const direct = createFormWithDirectDefaults();

    for (const layout of LAYOUTS) {
      const now = drawTextField(shared, "a\nb", { ...layout, multiline: true });
      const before = drawTextField(direct, "a\nb", { ...layout, multiline: true });

      expect(now.content, layout.alignment).toBe(before.content);
      expect(now.fonts.get("Helv")).toBe(drFonts(shared.pdf).get("Helv"));
    }
  });

  it("keeps the font and operands for five glyphs on fresh fields", () => {
    const setup = createForm();
    const operands = (value: string) => drawTextField(setup, value, { fontSize: 12 }).content;

    for (const value of ["é", "€", "—", "Ł", "✓"]) {
      expect(chosenFont(setup, value), value).toBe("/Helv -> /DR /Helv");
    }

    expect(operands("é")).toContain("(\xe9) Tj");
    expect(operands("€")).toContain("(\xa0) Tj");
    expect(operands("—")).toContain("(\x84) Tj");
    expect(operands("Ł")).toContain("(\x95) Tj");
    expect(operands("✓")).toContain("<FEFF2713> Tj");
  });

  it("shares /Helv in multiline text, with bare Helvetica and with the last resort", () => {
    const setup = createForm();
    const helv = drFonts(setup.pdf).get("Helv");

    const lines = drawTextField(setup, "a\nb", { multiline: true });
    const cjk = drawTextField(setup, "日本", { multiline: true });

    expect(lines.content).toContain("(a) Tj");
    expect(lines.content).toContain("(b) Tj");
    expect(lines.fonts.get("Helv")).toBe(helv);
    expect(cjk.content).toContain("<FEFF65E5672C> Tj");
    expect(cjk.fonts.get("Helv")).toBe(helv);

    // Bare Helvetica accepts the line break itself: a later font that also
    // accepts it is not reached.
    withDrFonts(setup, { TiRo: standardFont("Times-Roman") });

    expect(chosenFont(setup, "a\nb", { multiline: true })).toBe("/Helv -> /DR /Helv");
  });

  it("shares a WinAnsi Helvetica under /Helv as the last resort", () => {
    const setup = createForm();
    const winAnsiHelv = setup.pdf.register(
      standardFont("Helvetica", { Encoding: PdfName.of("WinAnsiEncoding") }),
    );

    drFonts(setup.pdf).set("Helv", winAnsiHelv);
    setup.form.acroForm().clearCache();

    // WinAnsiEncoding has no code for a line break, so the last resort draws it.
    const { content, fonts } = drawTextField(setup, "a\nb", { multiline: true });

    expect(content).toContain("(a) Tj");
    expect(fonts.get("Helv")).toBe(winAnsiHelv);

    // The WinAnsi Helvetica itself rejects it: a later font that accepts it wins.
    withDrFonts(setup, { TiRo: standardFont("Times-Roman") });

    expect(chosenFont(setup, "a\nb", { multiline: true })).toBe("/TiRo -> direct Times-Roman");
  });

  it("shares /Helv in dropdown and list box appearances, drawing display values", () => {
    const { pdf, form, page } = createForm();
    const helv = drFonts(pdf).get("Helv");

    const dropdown = form.createDropdown("dropdown", { options: ["a", "b"] });
    const listbox = form.createListbox("listbox", { options: ["a", "b"] });

    for (const name of ["dropdown", "listbox"]) {
      fieldDict(pdf, name).set(
        "Opt",
        PdfArray.of(
          PdfArray.of(PdfString.fromString("a"), PdfString.fromString("Alpha é")),
          PdfArray.of(PdfString.fromString("b"), PdfString.fromString("Beta")),
        ),
      );
    }

    dropdown.setValue("b");
    page.drawField(dropdown, { x: 300, y: 700, width: 150, height: 24 });
    page.drawField(listbox, { x: 300, y: 600, width: 150, height: 60 });

    const shown = appearance(pdf, dropdown.getWidgets()[0].getNormalAppearance());
    const listed = appearance(pdf, listbox.getWidgets()[0].getNormalAppearance());

    expect(shown.content).toContain("(Beta) Tj");
    expect(shown.content).not.toContain("(b) Tj");
    expect(shown.fonts.get("Helv")).toBe(helv);
    expect(listed.content).toContain("(Alpha \xe9) Tj");
    expect(listed.content).toContain("(Beta) Tj");
    expect(listed.fonts.get("Helv")).toBe(helv);
  });

  it("shares /ZaDb in the checkbox and radio on streams, and off streams use no font", () => {
    const { pdf, form, page } = createForm();
    const zadb = drFonts(pdf).get("ZaDb");

    const checkbox = form.createCheckbox("checkbox", { defaultChecked: true });
    const radio = form.createRadioGroup("radio", { options: ["A", "B"], defaultValue: "A" });

    page.drawField(checkbox, { x: 300, y: 500, width: 18, height: 18 });
    page.drawField(radio, { x: 300, y: 450, width: 16, height: 16, option: "A" });

    const checked = appearance(pdf, checkbox.getWidgets()[0].getNormalAppearance("Yes"));
    const selected = appearance(pdf, radio.getWidgets()[0].getNormalAppearance("A"));

    expect(checked.content).toContain("/ZaDb 12.6 Tf");
    expect(checked.content).toContain("(4) Tj");
    expect(checked.fonts.get("ZaDb")).toBe(zadb);
    expect(selected.content).toContain("/ZaDb 9.6 Tf");
    expect(selected.content).toContain("(l) Tj");
    expect(selected.fonts.get("ZaDb")).toBe(zadb);

    const checkboxOff = appearance(pdf, checkbox.getWidgets()[0].getNormalAppearance("Off"));
    const radioOff = appearance(pdf, radio.getWidgets()[0].getNormalAppearance("Off"));

    expect(fontNames(checkboxOff.fonts)).toEqual([]);
    expect(fontNames(radioOff.fonts)).toEqual([]);
  });

  it("keeps the shared references through save and load", async () => {
    const setup = createForm();
    const text = setup.form.createTextField("text", { defaultValue: "abc" });
    const cjk = setup.form.createTextField("cjk", { defaultValue: "日本" });
    const dropdown = setup.form.createDropdown("dropdown", { options: ["a"], defaultValue: "a" });
    const listbox = setup.form.createListbox("listbox", { options: ["a", "b"] });
    const checkbox = setup.form.createCheckbox("checkbox", { defaultChecked: true });
    const radio = setup.form.createRadioGroup("radio", { options: ["A"], defaultValue: "A" });

    setup.page.drawField(text, { x: 40, y: 700, width: 200, height: 24 });
    setup.page.drawField(cjk, { x: 40, y: 670, width: 200, height: 24 });
    setup.page.drawField(dropdown, { x: 300, y: 700, width: 150, height: 24 });
    setup.page.drawField(listbox, { x: 300, y: 620, width: 150, height: 60 });
    setup.page.drawField(checkbox, { x: 40, y: 650, width: 18, height: 18 });
    setup.page.drawField(radio, { x: 40, y: 620, width: 18, height: 18, option: "A" });

    const { pdf, form } = await reload(setup.pdf);
    const helv = drFonts(pdf).get("Helv");
    const zadb = drFonts(pdf).get("ZaDb");

    const textWidget = form.getTextField("text")!.getWidgets()[0];
    const checkboxWidget = form.getCheckbox("checkbox")!.getWidgets()[0];

    expect(helv).toBeInstanceOf(PdfRef);
    expect(zadb).toBeInstanceOf(PdfRef);
    expect(helv).not.toBe(zadb);
    expect(appearance(pdf, textWidget.getNormalAppearance()).fonts.get("Helv")).toBe(helv);

    for (const name of ["cjk", "dropdown", "listbox"]) {
      const widget = form.getField(name)!.getWidgets()[0];

      expect(appearance(pdf, widget.getNormalAppearance()).fonts.get("Helv"), name).toBe(helv);
    }

    const radioWidget = form.getRadioGroup("radio")!.getWidgets()[0];

    expect(appearance(pdf, radioWidget.getNormalAppearance("A")).fonts.get("ZaDb")).toBe(zadb);
    expect(appearance(pdf, checkboxWidget.getNormalAppearance("Yes")).fonts.get("ZaDb")).toBe(zadb);
  });
});

/** Draw `value` with the form's fonts and return the font it chose: name, /DR entry or direct base font. */
function chosenFont(setup: FormSetup, value: string, options = {}): string {
  const { content, fonts } = drawTextField(setup, value, { fontSize: 12, ...options });
  const name = /\/(\w+) [\d.]+ Tf/.exec(content)![1];
  const entry = fonts.get(name);

  if (entry instanceof PdfRef) {
    const dr = drFonts(setup.pdf);
    const drName = fontNames(dr).find(key => dr.get(key) === entry);

    return `/${name} -> /DR /${drName}`;
  }

  return `/${name} -> direct ${(entry as PdfDict).getName("BaseFont")!.value}`;
}

function withDrFonts(
  setup: FormSetup,
  entries: Record<string, PdfDict | PdfRef | null>,
): FormSetup {
  const fonts = drFonts(setup.pdf);

  for (const [name, entry] of Object.entries(entries)) {
    if (entry === null) {
      fonts.delete(name);
    } else {
      fonts.set(name, entry);
    }
  }

  setup.form.acroForm().clearCache();

  return setup;
}

/** The /ZaDb entry of the checkbox and radio on streams. */
function markFonts({ pdf, form, page }: FormSetup): (PdfDict | PdfRef)[] {
  const checkbox = form.createCheckbox(nextName("checkbox"), { defaultChecked: true });
  const radio = form.createRadioGroup(nextName("radio"), {
    options: ["A"],
    defaultValue: "A",
  });

  page.drawField(checkbox, { x: 300, y: 500, width: 18, height: 18 });
  page.drawField(radio, { x: 300, y: 450, width: 16, height: 16, option: "A" });

  return [
    appearance(pdf, checkbox.getWidgets()[0].getNormalAppearance("Yes")).fonts.get("ZaDb")!,
    appearance(pdf, radio.getWidgets()[0].getNormalAppearance("A")).fonts.get("ZaDb")!,
  ] as (PdfDict | PdfRef)[];
}

function expectDirectZapfDingbats(entries: (PdfDict | PdfRef)[]): void {
  for (const entry of entries) {
    expect(entry).toBeInstanceOf(PdfDict);
    expect((entry as PdfDict).getName("BaseFont")?.value).toBe("ZapfDingbats");
  }
}

describe("font choice next to the default fonts", () => {
  it("keeps the font choice for five glyphs after an embedded font joins /DR", async () => {
    const setup = createForm();
    const dejaVu = setup.pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));
    const seed = setup.form.createTextField("seed", { defaultValue: "é€—Ł✓", font: dejaVu });

    setup.page.drawField(seed, { x: 40, y: 740, width: 200, height: 24 });

    const loaded = await reload(setup.pdf);

    expect(chosenFont(loaded, "é")).toBe("/Helv -> /DR /Helv");
    expect(chosenFont(loaded, "€")).toBe("/F1 -> /DR /F1");
    expect(chosenFont(loaded, "—")).toBe("/F1 -> /DR /F1");
    expect(chosenFont(loaded, "Ł")).toBe("/F1 -> /DR /F1");
    expect(chosenFont(loaded, "✓")).toBe("/F1 -> /DR /F1");

    const operands = (value: string) => drawTextField(loaded, value, { fontSize: 12 }).content;

    expect(operands("é")).toContain("(\xe9) Tj");
    expect(operands("€")).toContain("<0B7F> Tj");
    expect(operands("—")).toContain("<0AF2> Tj");
    expect(operands("Ł")).toContain("<0103> Tj");
    expect(operands("✓")).toContain("<0F9C> Tj");
  });

  it("keeps the font choice for five glyphs with a WinAnsi Courier under /Extra", () => {
    const setup = createForm();
    const courier = setup.pdf.register(
      standardFont("Courier", { Encoding: PdfName.of("WinAnsiEncoding") }),
    );

    withDrFonts(setup, { Extra: courier });

    expect(chosenFont(setup, "é")).toBe("/Helv -> /DR /Helv");
    expect(chosenFont(setup, "€")).toBe("/Extra -> /DR /Extra");
    expect(chosenFont(setup, "—")).toBe("/Extra -> /DR /Extra");
    expect(chosenFont(setup, "Ł")).toBe("/Helv -> /DR /Helv");
    expect(chosenFont(setup, "✓")).toBe("/Helv -> /DR /Helv");

    const operands = (value: string) => drawTextField(setup, value, { fontSize: 12 }).content;

    expect(operands("é")).toContain("(\xe9) Tj");
    expect(operands("€")).toContain("(\xa0) Tj");
    expect(operands("—")).toContain("(\x84) Tj");
    expect(operands("Ł")).toContain("(\x95) Tj");
    expect(operands("✓")).toContain("<FEFF2713> Tj");
  });

  it("reads other bare standard fonts from their font object, before and after load", async () => {
    const cour = createForm();
    const f5 = createForm();

    withDrFonts(cour, { Cour: cour.pdf.register(standardFont("Courier")) });
    withDrFonts(f5, { F5: f5.pdf.register(standardFont("Courier")) });

    // Standard encoding has an em dash and a right single quote; Latin-1 has neither.
    expect(chosenFont(cour, "—")).toBe("/Cour -> /DR /Cour");
    expect(drawTextField(cour, "—", { fontSize: 12 }).content).toContain("(\x84) Tj");
    expect(chosenFont(await reload(cour.pdf), "—")).toBe("/Cour -> /DR /Cour");
    expect(drawTextField(await reload(f5.pdf), "O’Brien", { fontSize: 12 }).content).toContain(
      "/F5 12 Tf",
    );
  });

  it("reads a default name that holds another font from its font object", () => {
    const setup = createForm();

    withDrFonts(setup, { Helv: setup.pdf.register(standardFont("Courier")) });

    expect(chosenFont(setup, "—")).toBe("/Helv -> /DR /Helv");
    expect(chosenFont(setup, "日本")).toBe("/Helv -> direct Helvetica");
  });

  it("reads a default font with an encoding from its font object", () => {
    const setup = createForm();
    const winAnsi = { Encoding: PdfName.of("WinAnsiEncoding") };

    withDrFonts(setup, {
      Helv: setup.pdf.register(standardFont("Helvetica", winAnsi)),
      Extra: setup.pdf.register(standardFont("Courier", winAnsi)),
    });

    // WinAnsiEncoding has the euro sign; Latin-1 does not.
    expect(chosenFont(setup, "€")).toBe("/Helv -> /DR /Helv");
  });

  it("draws with /ZaDb when the field's /DA names it", () => {
    const setup = createForm();
    const field = setup.form.createTextField("symbol");

    fieldDict(setup.pdf, "symbol").set("DA", PdfString.fromString("/ZaDb 12 Tf 0 g"));
    field.setValue("4");
    setup.page.drawField(field, { x: 40, y: 700, width: 200, height: 24 });

    const { content, fonts } = appearance(setup.pdf, field.getWidgets()[0].getNormalAppearance());

    expect(content).toContain("/ZaDb 12 Tf");
    expect(content).toContain("(4) Tj");
    expect(fonts.get("ZaDb")).toBe(drFonts(setup.pdf).get("ZaDb"));
  });

  it("draws with /ZaDb when the previous text appearance named it", () => {
    const setup = createForm();
    const field = setup.form.createTextField("symbol", { defaultValue: "3" });

    setup.page.drawField(field, { x: 40, y: 700, width: 200, height: 24 });

    const widget = field.getWidgets()[0];
    const previous = ContentStreamBuilder.from([
      beginText(),
      setFont("/ZaDb", 12),
      showText(PdfString.fromString("3")),
      endText(),
    ]).toFormXObject([0, 0, 200, 24], new PdfDict());

    widget.setNormalAppearance(previous);
    field.setValue("4");

    const { content, fonts } = appearance(setup.pdf, widget.getNormalAppearance());

    expect(content).toContain("/ZaDb 12 Tf");
    expect(fonts.get("ZaDb")).toBe(drFonts(setup.pdf).get("ZaDb"));
  });

  it("keeps ZapfDingbats out of the implicit choice", () => {
    const setup = createForm();
    const winAnsiHelv = setup.pdf.register(
      standardFont("Helvetica", { Encoding: PdfName.of("WinAnsiEncoding") }),
    );

    withDrFonts(setup, { Helv: winAnsiHelv });

    expect(chosenFont(setup, "✓")).toBe("/Helv -> /DR /Helv");
    expect(chosenFont(setup, "a\nb", { multiline: true })).toBe("/Helv -> /DR /Helv");
  });

  it("keeps an indirect ZapfDingbats under another name out of the implicit choice", () => {
    const setup = createForm();

    withDrFonts(setup, { F5: setup.pdf.register(standardFont("ZapfDingbats")) });

    // ZapfDingbats encodes ✓; Helvetica does not.
    expect(chosenFont(setup, "✓")).toBe("/Helv -> /DR /Helv");
  });

  it("keeps a WinAnsi Courier under /ZaDb in the implicit choice", () => {
    const setup = createForm();
    const courier = setup.pdf.register(
      standardFont("Courier", { Encoding: PdfName.of("WinAnsiEncoding") }),
    );

    withDrFonts(setup, { Helv: null, ZaDb: courier });

    expect(chosenFont(setup, "A")).toBe("/ZaDb -> /DR /ZaDb");
  });

  it("keeps ZapfDingbats out of a push-button caption", async () => {
    const setup = createForm();

    withDrFonts(setup, { F5: setup.pdf.register(standardFont("ZapfDingbats")) });

    // A text font after it in /DR that also draws the caption.
    const dejaVu = setup.pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));
    const seed = setup.form.createTextField("seed", { defaultValue: "✓", font: dejaVu });

    setup.page.drawField(seed, { x: 40, y: 740, width: 200, height: 24 });

    const button = setup.pdf.register(
      PdfDict.of({
        Type: PdfName.of("Annot"),
        Subtype: PdfName.of("Widget"),
        FT: PdfName.of("Btn"),
        Ff: PdfNumber.of(1 << 16),
        T: PdfString.fromString("push"),
        Rect: PdfArray.of(
          PdfNumber.of(40),
          PdfNumber.of(600),
          PdfNumber.of(140),
          PdfNumber.of(624),
        ),
        MK: PdfDict.of({ CA: PdfString.fromString("✓") }),
        P: setup.page.ref,
      }),
    );

    const resolve = resolver(setup.pdf);
    setup.pdf.getCatalog().getDict("AcroForm", resolve)!.getArray("Fields", resolve)!.push(button);

    const { pdf, form } = await reload(setup.pdf);
    const field = form.getField("push") as ButtonField;
    const generator = new AppearanceGenerator(form.acroForm(), pdf.context.registry);
    const caption = appearance(
      pdf,
      generator.generateButtonAppearance(field, field.getWidgets()[0]),
    );

    expect(fontNames(drFonts(pdf))).toEqual(["Helv", "ZaDb", "F5", "F1"]);
    expect(caption.content).toContain("/F1 ");
    expect(fontNames(caption.fonts)).toEqual(["F1"]);
    expect(caption.fonts.get("F1")).toBe(drFonts(pdf).get("F1"));
  });
});

describe("fallback fonts", () => {
  async function loadedWith(entries: Record<string, PdfDict | PdfRef | null>) {
    const setup = createForm();

    return reload(withDrFonts(setup, entries).pdf);
  }

  it("uses direct fonts when /DR holds only a direct /ZaDb", async () => {
    const setup = await loadedWith({ Helv: null, ZaDb: standardFont("ZapfDingbats") });

    expect(chosenFont(setup, "abc")).toBe("/Helv -> direct Helvetica");
    expectDirectZapfDingbats(markFonts(setup));
  });

  it("shares an indirect bare /ZaDb in the marks only", async () => {
    const setup = await loadedWith({ Helv: null });
    const zadb = drFonts(setup.pdf).get("ZaDb");

    expect(zadb).toBeInstanceOf(PdfRef);
    expect(chosenFont(setup, "abc")).toBe("/Helv -> direct Helvetica");
    expect(markFonts(setup)).toEqual([zadb, zadb]);
  });

  it("prefers an eligible font in /DR over the last resort", async () => {
    const created = createForm();
    const setup = await reload(
      withDrFonts(created, { Helv: null, Cour: created.pdf.register(standardFont("Courier")) }).pdf,
    );

    expect(chosenFont(setup, "abc")).toBe("/Cour -> /DR /Cour");
  });

  it("uses direct fonts in a form with no /DR", async () => {
    const created = createForm();
    const resolve = resolver(created.pdf);

    created.pdf.getCatalog().getDict("AcroForm", resolve)!.delete("DR");
    created.form.acroForm().clearCache();

    const setup = await reload(created.pdf);

    expect(chosenFont(setup, "abc")).toBe("/Helv -> direct Helvetica");
    expectDirectZapfDingbats(markFonts(setup));
  });

  it("writes a direct ZapfDingbats for the marks when /ZaDb is another font", () => {
    const courier = createForm();
    withDrFonts(courier, { ZaDb: courier.pdf.register(standardFont("Courier")) });

    const winAnsi = createForm();
    withDrFonts(winAnsi, {
      ZaDb: winAnsi.pdf.register(
        standardFont("ZapfDingbats", { Encoding: PdfName.of("WinAnsiEncoding") }),
      ),
    });

    expectDirectZapfDingbats(markFonts(courier));
    expectDirectZapfDingbats(markFonts(winAnsi));
  });
});

describe("viewer sample", () => {
  it("writes a form with every default-font appearance for viewer checks", async () => {
    const { pdf, form, page } = createForm();

    page.drawText("Empty text field", { x: 40, y: 750, size: 10 });
    page.drawField(form.createTextField("empty", { fontSize: 0 }), {
      x: 40,
      y: 720,
      width: 200,
      height: 24,
    });
    page.drawText("Filled text field", { x: 40, y: 700, size: 10 });
    page.drawField(form.createTextField("filled", { defaultValue: "abc é", fontSize: 0 }), {
      x: 40,
      y: 670,
      width: 200,
      height: 24,
    });
    page.drawText("List box", { x: 40, y: 650, size: 10 });
    page.drawField(form.createListbox("list", { options: ["One", "Two", "Three"], fontSize: 0 }), {
      x: 40,
      y: 580,
      width: 200,
      height: 64,
    });
    page.drawText("Dropdown", { x: 40, y: 560, size: 10 });
    page.drawField(
      form.createDropdown("dropdown", {
        options: ["Red", "Green"],
        defaultValue: "Red",
        fontSize: 0,
      }),
      {
        x: 40,
        y: 530,
        width: 200,
        height: 24,
      },
    );
    page.drawText("Checkbox and radio", { x: 40, y: 510, size: 10 });
    page.drawField(form.createCheckbox("checkbox", { defaultChecked: true }), {
      x: 40,
      y: 480,
      width: 18,
      height: 18,
    });

    const radio = form.createRadioGroup("radio", { options: ["A", "B"], defaultValue: "A" });

    page.drawField(radio, { x: 80, y: 480, width: 18, height: 18, option: "A" });
    page.drawField(radio, { x: 110, y: 480, width: 18, height: 18, option: "B" });

    // A field /DA must name a font with Tf (ISO 32000-2 §12.7.4.3); a viewer
    // can fail on one that does not, so the sample gives every field a size.
    for (const name of ["empty", "filled", "list", "dropdown"]) {
      expect(fieldDict(pdf, name).getString("DA")?.asString(), name).toMatch(/\/Helv 0 Tf/);
    }

    const bytes = await pdf.save();

    await saveTestOutput("forms/default-fonts.pdf", bytes);

    expect(drFonts((await reload(pdf)).pdf).get("Helv")).toBeInstanceOf(PdfRef);
  });
});

describe("fonts the default references are not shared with", () => {
  it("writes a direct last resort when /Helv remaps codes with /Differences", () => {
    const setup = createForm();
    const remapped = standardFont("Helvetica");

    remapped.set(
      "Encoding",
      PdfDict.of({ Differences: PdfArray.of(PdfNumber.of(97), PdfName.of("Z")) }),
    );
    withDrFonts(setup, { Helv: setup.pdf.register(remapped) });

    expect(chosenFont(setup, "a\nb", { multiline: true })).toBe("/Helv -> direct Helvetica");
  });

  it("writes a direct last resort when /Helv is not a font dictionary", () => {
    const page = createForm();
    const stream = createForm();

    withDrFonts(page, {
      Helv: page.pdf.register(standardFont("Helvetica", { Type: PdfName.of("Page") })),
    });
    withDrFonts(stream, {
      Helv: stream.pdf.register(new PdfStream(standardFont("Helvetica"), new Uint8Array())),
    });

    expect(chosenFont(page, "日本")).toBe("/Helv -> direct Helvetica");
    expect(chosenFont(stream, "日本")).toBe("/Helv -> direct Helvetica");
  });

  it("writes direct marks when /ZaDb has an encoding dictionary, and draws them over a damaged font file", () => {
    const encoded = createForm();
    const damaged = createForm();
    const zadb = standardFont("ZapfDingbats");

    zadb.set(
      "Encoding",
      PdfDict.of({ Differences: PdfArray.of(PdfNumber.of(52), PdfName.of("a20")) }),
    );
    withDrFonts(encoded, { ZaDb: encoded.pdf.register(zadb) });

    const fontFile = new PdfStream(
      PdfDict.of({ Filter: PdfName.of("NoSuchDecode") }),
      new Uint8Array([1]),
    );
    const descriptor = PdfDict.of({
      Type: PdfName.of("FontDescriptor"),
      FontName: PdfName.of("ZapfDingbats"),
      FontFile: damaged.pdf.register(fontFile),
    });

    withDrFonts(damaged, {
      ZaDb: damaged.pdf.register(
        standardFont("ZapfDingbats", { FontDescriptor: damaged.pdf.register(descriptor) }),
      ),
    });

    expectDirectZapfDingbats(markFonts(encoded));
    expect(markFonts(damaged)).toHaveLength(2);
  });

  it("judges a direct /DR font by the standard font its appearance writes", () => {
    const courierAsZaDb = createForm();
    const dingbatsAsCour = createForm();

    withDrFonts(courierAsZaDb, { Helv: null, ZaDb: standardFont("Courier") });
    withDrFonts(dingbatsAsCour, { Helv: null, ZaDb: null, Cour: standardFont("ZapfDingbats") });

    // An appearance writes a direct /DR font as the standard font its name stands for.
    expect(chosenFont(courierAsZaDb, "A")).toBe("/Helv -> direct Helvetica");
    expect(chosenFont(dingbatsAsCour, "abc")).toBe("/Cour -> direct Courier");
  });

  it("keeps a subset ZapfDingbats out of the implicit choice", () => {
    const setup = createForm();

    withDrFonts(setup, { F5: setup.pdf.register(standardFont("ABCDEF+ZapfDingbats")) });

    // Its parsed encoding has an em dash; bare Helvetica does not.
    expect(chosenFont(setup, "—")).toBe("/Helv -> /DR /Helv");
  });
});
