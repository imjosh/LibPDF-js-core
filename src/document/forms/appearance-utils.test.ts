import { PDF } from "#src/api/pdf";
import { ContentStreamParser } from "#src/content/parsing/content-stream-parser";
import { isParsedOperation } from "#src/content/parsing/types";
import type { AcroForm } from "#src/document/forms/acro-form";
import { encodeTextForFont, resolveAppearanceFont } from "#src/document/forms/appearance-utils";
import type { TextField } from "#src/document/forms/fields/text-field";
import { parseExistingFont } from "#src/document/forms/form-font";
import { ObjectRegistry } from "#src/document/object-registry";
import { helveticaDifferences, type1Font } from "#src/fonts/test-helpers";
import { Scanner } from "#src/io/scanner";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNull } from "#src/objects/pdf-null";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfRef } from "#src/objects/pdf-ref";
import { PdfStream } from "#src/objects/pdf-stream";
import { PdfString } from "#src/objects/pdf-string";
import { DocumentParser } from "#src/parser/document-parser";
import { loadFixture } from "#src/test-utils";
import { serializeObject } from "#src/writer/serializer";
import { describe, expect, it, vi } from "vitest";

function winAnsiFont(name = "Helvetica") {
  return PdfDict.of({
    Type: PdfName.of("Font"),
    Subtype: PdfName.of("Type1"),
    BaseFont: PdfName.of(name),
    Encoding: PdfName.of("WinAnsiEncoding"),
  });
}

function descriptor() {
  return PdfDict.of({
    Type: PdfName.of("FontDescriptor"),
    FontName: PdfName.of("Helvetica"),
    Flags: PdfNumber.of(32),
    FontBBox: PdfArray.of(...[-166, -225, 1000, 931].map(value => PdfNumber.of(value))),
    ItalicAngle: PdfNumber.of(0),
    Ascent: PdfNumber.of(718),
    Descent: PdfNumber.of(-207),
    CapHeight: PdfNumber.of(718),
    StemV: PdfNumber.of(88),
  });
}

function withWidths(desc: PdfDict | PdfRef, bulletWidth = 350, alternateWidth = 350) {
  const dict = winAnsiFont();
  const widths = Array.from({ length: 224 }, () => PdfNumber.of(556));

  widths[0x95 - 32] = PdfNumber.of(bulletWidth);
  widths[0x9d - 32] = PdfNumber.of(alternateWidth);
  dict.set("FirstChar", PdfNumber.of(32));
  dict.set("LastChar", PdfNumber.of(255));
  dict.set("Widths", new PdfArray(widths));
  dict.set("FontDescriptor", desc);

  return dict;
}

function parse(dict: PdfDict, registry = new ObjectRegistry()) {
  return parseExistingFont("Helv", registry.register(dict), registry);
}

describe("WinAnsi field appearances", () => {
  it.each([false, true])(
    "keeps the field value separate from the drawing (incremental %s)",
    async incremental => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const field = form.createTextField("price");
      const fonts = PdfDict.of({ Helv: pdf.context.registry.register(winAnsiFont()) });
      const acroForm = form.acroForm().getDict();

      acroForm.set("DR", PdfDict.of({ Font: fonts }));
      field.getDict().set("DA", PdfString.fromString("/Helv 12 Tf 0 g"));
      page.drawField(field, { x: 50, y: 500, width: 200, height: 24 });

      const input = await pdf.save();
      const loaded = await PDF.load(input);
      const price = loaded.getForm()!.getTextField("price")!;

      price.setValue("€5");

      const saved = await loaded.save({ incremental });

      if (incremental) {
        expect(saved.length).toBeGreaterThan(input.length);
        expect(saved.subarray(0, input.length)).toEqual(input);
      }

      const reopened = await PDF.load(saved);
      const result = reopened.getForm()!.getTextField("price")!;
      const appearance = result.getWidgets()[0].getNormalAppearance()!;

      expect(result.getDict().getString("V")?.bytes).toEqual(Uint8Array.of(0xa0, 0x35));
      expect(String.fromCharCode(...appearance.getDecodedData())).toContain("(\x805) Tj");
    },
  );

  it("uses the actual font and resolves an indirect encoding name", () => {
    const registry = new ObjectRegistry();
    const dict = winAnsiFont("Times-Italic");

    dict.set("Encoding", registry.register(PdfName.of("WinAnsiEncoding")));

    const font = parseExistingFont("ZaDb", registry.register(dict), registry);

    expect(encodeTextForFont("’—€•", font).bytes).toEqual(Uint8Array.of(0x92, 0x97, 0x80, 0x95));
  });

  it("does not infer WinAnsi from the resource name, a default or a base encoding", () => {
    const registry = new ObjectRegistry();
    const dict = winAnsiFont();
    const original = PdfString.fromString("€");

    expect(encodeTextForFont("€", parseExistingFont("Helv", dict, registry))).toEqual(original);
    expect(encodeTextForFont("€", parseExistingFont("Helv", null, registry))).toEqual(original);

    for (const name of ["ABCDEF+Helvetica", "Helv", "Symbol", "ZapfDingbats", "Other"]) {
      expect(encodeTextForFont("€", parse(winAnsiFont(name)))).toEqual(original);
    }

    dict.set("Subtype", PdfName.of("TrueType"));
    expect(encodeTextForFont("€", parse(dict))).toEqual(original);

    dict.set("Subtype", PdfName.of("Type1"));
    dict.delete("Encoding");
    expect(encodeTextForFont("€", parse(dict))).toEqual(original);

    const encoding = PdfDict.of({ BaseEncoding: PdfName.of("WinAnsiEncoding") });

    for (const value of [PdfName.of("Unknown"), PdfName.of("MacRomanEncoding"), encoding]) {
      dict.set("Encoding", value);
      expect(encodeTextForFont("€", parse(dict))).toEqual(original);
    }

    encoding.set("Differences", PdfArray.of(PdfNumber.of(128), PdfName.of("A")));
    expect(encodeTextForFont("’", parse(dict))).toEqual(PdfString.fromString("’"));
  });

  it("requires a consistent nonsymbolic descriptor with no declared font program", () => {
    const desc = descriptor();
    const original = PdfString.fromString("€");

    expect(encodeTextForFont("€", parse(withWidths(desc))).bytes).toEqual(Uint8Array.of(0x80));

    for (const key of ["Type", "FontName", "Flags"]) {
      const missing = descriptor();

      missing.delete(key);
      expect(encodeTextForFont("€", parse(withWidths(missing)))).toEqual(original);
    }

    for (const key of ["FontFile", "FontFile2", "FontFile3"]) {
      const embedded = descriptor();

      embedded.set(key, PdfRef.of(99));
      expect(encodeTextForFont("€", parse(withWidths(embedded)))).toEqual(original);
    }

    for (const flags of [0, 4, 36, 32.5]) {
      desc.set("Flags", PdfNumber.of(flags));
      expect(encodeTextForFont("€", parse(withWidths(desc)))).toEqual(original);
    }

    const registry = new ObjectRegistry();
    const stream = registry.register(new PdfStream(descriptor()));

    expect(encodeTextForFont("€", parse(withWidths(stream), registry))).toEqual(original);

    const wrongType = descriptor();
    wrongType.set("Type", PdfName.of("Font"));
    expect(encodeTextForFont("€", parse(withWidths(wrongType)))).toEqual(original);

    const wrongName = descriptor();
    wrongName.set("FontName", PdfName.of("Courier"));
    expect(encodeTextForFont("€", parse(withWidths(wrongName)))).toEqual(original);
  });

  it("does not retry a dangling descriptor", () => {
    const registry = new ObjectRegistry();
    const resolver = vi.fn(() => null);

    registry.setResolver(resolver);

    const font = parse(withWidths(PdfRef.of(99)), registry);

    expect(encodeTextForFont("€", font)).toEqual(PdfString.fromString("€"));
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it("requires an explicit width for both the measured and written codes", () => {
    const registry = new ObjectRegistry();
    const ref = registry.register(descriptor());

    for (const [first, last, text] of [
      [32, 126, "€5"],
      [32, 0x95, "•"],
      [0x96, 0x9d, "•"],
    ] as const) {
      const dict = withWidths(ref);
      const widths = Array.from({ length: last - first + 1 }, () => PdfNumber.of(350));

      dict.set("FirstChar", PdfNumber.of(first));
      dict.set("LastChar", PdfNumber.of(last));
      dict.set("Widths", registry.register(new PdfArray(widths)));
      expect(encodeTextForFont(text, parse(dict, registry))).toEqual(PdfString.fromString(text));
    }

    const dict = withWidths(ref);
    dict.getArray("Widths")!.set(0x80 - 32, PdfRef.of(9999));
    expect(encodeTextForFont("€", parse(dict, registry))).toEqual(PdfString.fromString("€"));

    dict.set("Widths", new PdfArray([]));
    expect(encodeTextForFont("€", parse(dict, registry))).toEqual(PdfString.fromString("€"));
  });

  it("keeps literal escapes around WinAnsi bytes", () => {
    const operand = encodeTextForFont("(€)\\b", parse(winAnsiFont()));

    expect(String.fromCharCode(...serializeObject(operand))).toBe("(\\(\x80\\)\\\\b)");
  });

  it("decides separately for each comb cell", async () => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const form = pdf.getOrCreateForm();
    const field = form.createTextField("code", { comb: true, maxLength: 3 });
    const fonts = PdfDict.of({ Helv: pdf.context.registry.register(winAnsiFont()) });

    form
      .acroForm()
      .getDict()
      .set("DR", PdfDict.of({ Font: fonts }));
    field.getDict().set("DA", PdfString.fromString("/Helv 12 Tf 0 g"));
    page.drawField(field, { x: 50, y: 500, width: 100, height: 24 });

    const loaded = await PDF.load(await pdf.save());
    const code = loaded.getForm()!.getTextField("code")!;
    code.setValue("’\u00a0B");

    const appearance = code.getWidgets()[0].getNormalAppearance()!;
    const stream = String.fromCharCode(...appearance.getDecodedData());

    expect(stream.match(/\S+ Tj/g)).toEqual(["(\x92) Tj", "<FEFF00A0> Tj", "(B) Tj"]);
  });

  it("writes the assigned bullet code only when it preserves the measured advance", () => {
    const registry = new ObjectRegistry();
    const ref = registry.register(descriptor());

    for (const width of [350, 0]) {
      const font = parse(withWidths(ref, width, width), registry);

      expect(font.getTextWidth("•", 1000)).toBe(width);
      expect(encodeTextForFont("’•", font).bytes).toEqual(Uint8Array.of(0x92, 0x95));
    }

    for (const width of [350, 0]) {
      const font = parse(withWidths(ref, width, 750), registry);

      expect(font.getTextWidth("•", 1000)).toBe(750);
      expect(encodeTextForFont("’•", font).bytes).toEqual(Uint8Array.of(0x90, 0x80));
      expect(encodeTextForFont("’", font).bytes).toEqual(Uint8Array.of(0x92));
    }
  });

  it("keeps the whole operand when a glyph is uncertain even for fixed-pitch fonts", () => {
    for (const name of [
      "Helvetica",
      "Courier",
      "Courier-Bold",
      "Courier-Oblique",
      "Courier-BoldOblique",
    ]) {
      const font = parse(winAnsiFont(name));

      for (const char of "\u00a0\u00adƒˆŠŒŽ˜šœžŸ漢") {
        const text = "’" + char;

        expect(encodeTextForFont(text, font)).toEqual(PdfString.fromString(text));
      }
    }
  });
});

// Keep the request, xref entry and actual object header independent.
function formBytes({
  requested = 0,
  active = 0,
  header = "",
  pageFont = "",
  encoding = "/WinAnsiEncoding",
  mask = 65,
  replacement = ".notdef",
  helvetica = "6 0 R",
  field = "",
} = {}): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R] /Resources << /Font << ${pageFont} >> >> >>`,
    `<< /Fields [5 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << ${helvetica && `/Helv ${helvetica}`} /ZaDb 7 ${requested} R >> >> >>`,
    `<< /Type /Annot /Subtype /Widget /FT /Tx /T (text) /Rect [10 10 210 34] /P 3 0 R ${field} >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [${mask} /${replacement}] >> >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding ${encoding} >>`,
  ];

  let data = "%PDF-1.7\n";
  let xref = "xref\n0 8\n0000000000 65535 f \n";

  for (const [index, body] of objects.entries()) {
    const number = index + 1;
    const generation = number === 7 ? active : 0;

    const objectHeader = number === 7 && header ? header : `${number} ${generation}`;

    xref += `${String(data.length).padStart(10, "0")} ${String(generation).padStart(5, "0")} n \n`;
    data += `${objectHeader} obj\n${body}\nendobj\n`;
  }

  return new TextEncoder().encode(
    `${data}${xref}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`,
  );
}

async function fill(
  input: Uint8Array,
  text: string,
  incremental: boolean,
): Promise<{
  name: string;
  bytes: Uint8Array;
  lines: Uint8Array[];
  hex: boolean;
  ref: PdfRef | undefined;
  saved: Uint8Array;
}> {
  const pdf = await PDF.load(input);

  pdf.getForm()!.getTextField("text")!.setValue(text);
  const saved = await pdf.save({ incremental });

  if (incremental) {
    expect(saved.length).toBeGreaterThan(input.length);
    expect(input.every((byte, i) => saved[i] === byte)).toBe(true);
  }

  const reopened = await PDF.load(saved);
  const field = reopened.getForm()!.getTextField("text")!;
  const appearance = field.getWidgets()[0].getNormalAppearance()!;
  const parsed = new ContentStreamParser(appearance.getDecodedData()).parse();
  const ops = parsed.operations.filter(isParsedOperation);
  const tf = ops.find(op => op.operator === "Tf")!.operands[0];
  const operands = ops.filter(op => op.operator === "Tj").map(op => op.operands[0]);
  const lines = operands.filter(operand => operand.type === "string").map(({ value }) => value);
  const tj = operands[0];

  if (tf.type !== "name" || tj.type !== "string") {
    throw new Error(`Expected Tf name and Tj string, got ${tf.type} and ${tj.type}`);
  }

  expect(field.getValue()).toBe(text);
  const fonts = appearance.getDict("Resources")!.getDict("Font")!;
  const ref = fonts.getRef(tf.value);

  return { name: tf.value, bytes: tj.value, lines, hex: tj.hex, ref, saved };
}

describe.each([false, true])("saved appearance fonts (incremental %s)", incremental => {
  it.each([
    { requested: 0, active: 0, pageFont: "" },
    { requested: 0, active: 0, pageFont: "/Other 7 1 R" },
    { requested: 1, active: 1, pageFont: "/Other 7 0 R" },
  ])("binds the active Courier even with a page alias ($active, $pageFont)", async options => {
    const result = await fill(formBytes(options), "A", incremental);

    expect(result.name).toBe("ZaDb");
    expect(result.bytes).toEqual(Uint8Array.of(65));
    expect(result.ref).toBeDefined();

    const ref = result.ref!;
    const doc = new DocumentParser(new Scanner(result.saved)).parse();
    const entry = doc.xref.get(ref.objectNumber)!;

    if (entry.type !== "uncompressed") {
      throw new Error(`Expected uncompressed font at ${ref.toString()}, got ${entry.type}`);
    }

    expect(entry.generation).toBe(ref.generation);
    const header = new TextDecoder().decode(result.saved.subarray(entry.offset, entry.offset + 24));
    expect(header.startsWith(`${ref.objectNumber} ${ref.generation} obj`)).toBe(true);
    const font = doc.getObject(ref) as PdfDict;

    expect(font.getName("BaseFont")?.value).toBe("Courier");
    expect(font.getName("Encoding")?.value).toBe("WinAnsiEncoding");
  });

  it.each([
    { requested: 1 },
    { active: 1 },
    { header: "8 0" },
    { header: "7 1" },
    { encoding: "/constructor" },
    { encoding: "<< /BaseEncoding /constructor >>" },
    { encoding: "/MacExpertEncoding" },
  ])("avoids switching to an uncertain resource %j", async options => {
    const result = await fill(formBytes(options), "A", incremental);

    expect(result.name).toBe("Helv");
    expect(result.ref?.objectNumber).toBe(6);
  });

  it.each([".notdef", "X"])("switches to Courier when /%s replaces the euro", async replacement => {
    const result = await fill(formBytes({ mask: 128, replacement }), "€5", incremental);

    expect(result.name).toBe("ZaDb");
    expect(result.bytes).toEqual(Uint8Array.of(128, 53));
  });

  // Courier is the only font of the form, and the field names it.
  const multiline = { helvetica: "", field: "/Ff 4096 /DA (/ZaDb 12 Tf 0 g)" };

  it.each([0, 1])("keeps the Courier of a field across a line break (generation %s)", async gen => {
    const input = formBytes({ ...multiline, requested: gen, active: gen });
    const result = await fill(input, "a\nb", incremental);

    expect(result.name).toBe("ZaDb");
    expect(result.ref).toBeDefined();
    expect(result.lines).toEqual([Uint8Array.of(97), Uint8Array.of(98)]);

    const saved = await PDF.load(result.saved);
    expect((saved.getObject(result.ref!) as PdfDict).getName("BaseFont")?.value).toBe("Courier");
  });

  it.each([
    { requested: 1 },
    { active: 1 },
    { header: "8 0" },
    { header: "7 1" },
    { encoding: "/Unknown" },
    { encoding: "/constructor" },
    { encoding: "/MacExpertEncoding" },
    { encoding: "<< /BaseEncoding /WinAnsiEncoding /Differences [98 /X] >>" },
    { encoding: "/WinAnsiEncoding /FirstChar 97 /LastChar 97 /Widths [600]" },
  ])("does not choose an uncertain font across a line break %j", async options => {
    const result = await fill(formBytes({ ...multiline, ...options }), "a\nb", incremental);

    expect(result).toMatchObject({ name: "Helv", ref: undefined });
    expect(result.lines).toEqual([Uint8Array.of(97), Uint8Array.of(98)]);
  });

  it("keeps a direct Helvetica that accepts the line break", async () => {
    const helvetica = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
    const result = await fill(formBytes({ ...multiline, helvetica }), "a\nb", incremental);

    expect(result).toMatchObject({ name: "Helv", ref: undefined });
  });

  it("keeps the last resort for a line break in a single-line field", async () => {
    const field = "/DA (/ZaDb 12 Tf 0 g)";
    const result = await fill(formBytes({ helvetica: "", field }), "a\nb", incremental);

    expect(result).toMatchObject({ name: "Helv", ref: undefined });
  });

  it("needs a space only where a line draws one", async () => {
    const encoding = "<< /BaseEncoding /WinAnsiEncoding /Differences [32 /.notdef] >>";
    const input = formBytes({ ...multiline, encoding });
    const result = await fill(input, "A\nA", incremental);

    expect(result.name).toBe("ZaDb");
    expect(result.lines).toEqual([Uint8Array.of(65), Uint8Array.of(65)]);

    for (const text of [" A\nA", "A\n \nA"]) {
      expect((await fill(input, text, incremental)).name).toBe("ZaDb");
    }

    expect(await fill(input, "A A\nA", incremental)).toMatchObject({
      name: "Helv",
      ref: undefined,
    });
  });

  it("writes the reassigned code of a letter on every line", async () => {
    const encoding = "<< /Differences [65 /B /A] >>";
    const result = await fill(formBytes({ ...multiline, encoding }), "A\nA", incremental);

    expect(result.name).toBe("ZaDb");
    expect(result.lines).toEqual([Uint8Array.of(66), Uint8Array.of(66)]);
  });

  it.each([
    { text: "a\n日本", lines: [[97], [0xfe, 0xff, 0x65, 0xe5, 0x67, 0x2c]] },
    {
      text: "\ud83d\n\ude00",
      lines: [
        [0xfe, 0xff, 0xd8, 0x3d],
        [0xfe, 0xff, 0xde, 0x00],
      ],
    },
  ])("keeps the last resort for text without a font ($text)", async ({ text, lines }) => {
    const result = await fill(formBytes(multiline), text, incremental);

    expect(result).toMatchObject({ name: "Helv", ref: undefined });
    expect(result.lines).toEqual(lines.map(line => Uint8Array.from(line)));
  });
});

function formWithFonts(
  da: string,
  fonts: Record<string, PdfDict>,
): {
  pdf: PDF;
  field: TextField;
  acroForm: AcroForm;
  resources: PdfDict;
} {
  const pdf = PDF.create();
  const form = pdf.getOrCreateForm();
  const field = form.createTextField("text");
  const resources = new PdfDict();

  for (const [name, dict] of Object.entries(fonts)) {
    resources.set(name, pdf.context.registry.register(dict));
  }

  const acroForm = form.acroForm();
  acroForm.getDict().set("DR", PdfDict.of({ Font: resources }));
  field.getDict().set("DA", PdfString.fromString(`/${da} 12 Tf 0 g`));

  return { pdf, field, acroForm, resources };
}

describe("appearance character codes", () => {
  it("keeps working choices but does not switch based on a rebuilt xref", async () => {
    const data = new TextDecoder().decode(formBytes());
    const damaged = new TextEncoder().encode(data.slice(0, data.indexOf("xref")) + "%%EOF\n");
    const doc = new DocumentParser(new Scanner(damaged)).parse();

    expect(doc.recoveredViaBruteForce).toBe(true);
    expect((await fill(damaged, "B", false)).ref).toBeDefined();
    // Courier can draw the A, but only Helvetica was already in use.
    expect((await fill(damaged, "A", false)).name).toBe("Helv");
  });

  it.each([
    {
      name: "a masked euro",
      base: "WinAnsiEncoding",
      differences: [128, ".notdef"],
      text: "Café €",
    },
    { name: "a masked letter", base: "WinAnsiEncoding", differences: [65, ".notdef"], text: "Aé" },
    { name: "one assigned accent", base: undefined, differences: [233, "eacute"], text: "éü" },
    {
      name: "an unused bullet code",
      base: "WinAnsiEncoding",
      differences: [157, ".notdef"],
      text: "• é",
    },
  ])("keeps the preferred font without a replacement for $name", ({ base, differences, text }) => {
    const times = type1Font("Times-Bold", differences);

    if (base) {
      times.getDict("Encoding")!.set("BaseEncoding", PdfName.of(base));
    }

    const { field, acroForm } = formWithFonts("F1", { F1: times });

    expect(resolveAppearanceFont(acroForm, field, text)).toMatchObject({
      name: "F1",
      ref: expect.anything(),
    });
  });

  it.each(["cmap", "Identity-V"])(
    "does not switch to a CID font encoded with %s",
    async encoding => {
      const helvetica = type1Font("Helvetica", [65, ".notdef"]);
      helvetica.getDict("Encoding")!.set("BaseEncoding", PdfName.of("WinAnsiEncoding"));
      const { pdf, field, resources } = formWithFonts("Helv", { Helv: helvetica });
      const font = pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));
      font.markUsedInForm();
      resources.set("Sans", font.ref);
      pdf.addPage().drawField(field, { x: 10, y: 10, width: 200, height: 24 });

      const saved = await PDF.load(await pdf.save());
      const form = saved.getForm()!.acroForm();
      const sans = form.getDict().getDict("DR", ref => saved.getObject(ref))!;
      const type0 = saved.getObject(
        sans.getDict("Font", ref => saved.getObject(ref))!.getRef("Sans")!,
      ) as PdfDict;
      const text = saved.getForm()!.getTextField("text")!;

      expect(resolveAppearanceFont(form, text, "Aé")).toMatchObject({ name: "Sans" });

      // The two-byte codes of this CMap are UTF-16BE, so CIDs are not codes.
      const cmap = new TextEncoder().encode(
        "begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange " +
          "2 begincidchar <0041> 36 <00E9> 171 endcidchar endcmap",
      );
      type0.set(
        "Encoding",
        encoding === "cmap"
          ? saved.register(new PdfStream(PdfDict.of({ Type: PdfName.of("CMap") }), cmap))
          : PdfName.of(encoding),
      );

      const again = await PDF.load(await saved.save());
      const result = again.getForm()!;

      expect(
        resolveAppearanceFont(result.acroForm(), result.getTextField("text")!, "Aé"),
      ).toMatchObject({ name: "Helv", ref: expect.anything() });
    },
  );

  it("does not switch to a CID-keyed CFF font whose glyph lookup is by CID", async () => {
    const pdf = await PDF.load(await loadFixture("text", "variety/cid_cff.pdf"));
    const resolve = (ref: PdfRef) => pdf.getObject(ref);
    const fonts = pdf.getPage(0)!.dict.getDict("Resources", resolve)!.getDict("Font", resolve)!;
    const cff = [...fonts.keys()]
      .map(key => fonts.getRef(key.value))
      .find(ref => (pdf.getObject(ref!) as PdfDict).getName("Subtype")?.value === "Type0")!;
    const helvetica = type1Font("Helvetica", [48, ".notdef"]);
    helvetica.getDict("Encoding")!.set("BaseEncoding", PdfName.of("WinAnsiEncoding"));
    const form = pdf.getOrCreateForm();
    form
      .acroForm()
      .getDict()
      .getDict("DR", resolve)!
      .set("Font", PdfDict.of({ Helv: pdf.register(helvetica), C0: cff }));
    const field = form.createTextField("text", { fontSize: 12 });

    expect(resolveAppearanceFont(form.acroForm(), field, "$-0.0%")).toMatchObject({ name: "Helv" });
  });

  it.each([
    { name: "a missing font", options: { helvetica: "6 0 R /Bad 99 0 R" } },
    { name: "an unusable font", options: { helvetica: "6 0 R /Bad 2 0 R" } },
    {
      name: "malformed entries",
      options: { encoding: "<< /Differences 5 >> /FirstChar (a) /Widths 3" },
    },
  ])("ignores $name that no field uses", async ({ options }) => {
    for (const lenient of [true, false]) {
      const pdf = await PDF.load(formBytes(options), { lenient });
      const field = pdf.getForm()!.getTextField("text")!;

      field.setValue("b");
      expect(resolveAppearanceFont(pdf.getForm()!.acroForm(), field, "b")).toMatchObject({
        name: "Helv",
        ref: PdfRef.of(6),
      });
    }
  });

  it("skips a preferred Courier with an inherited encoding name", async () => {
    const field = "/DA (/ZaDb 12 Tf 0 g)";

    for (const lenient of [true, false]) {
      const pdf = await PDF.load(formBytes({ encoding: "/constructor", field }), { lenient });
      const text = pdf.getForm()!.getTextField("text")!;

      text.setValue("b");
      expect(resolveAppearanceFont(pdf.getForm()!.acroForm(), text, "b")).toMatchObject({
        name: "Helv",
        ref: PdfRef.of(6),
      });
    }
  });

  it.each(["Cour New", "Cour(W)", "Cour#A1", "Coür"])(
    "does not switch to a font whose resource name %s needs escaping",
    name => {
      const cour = type1Font("Courier");
      cour.set("Encoding", PdfName.of("WinAnsiEncoding"));
      const { field, acroForm } = formWithFonts("Helv", {
        Helv: type1Font("Helvetica", [65, ".notdef"]),
        [name]: cour,
      });
      field.getDict().set("Ff", PdfNumber.of(1 << 12));

      expect(resolveAppearanceFont(acroForm, field, "A")).toMatchObject({ name: "Helv" });
      expect(resolveAppearanceFont(acroForm, field, "a\nA")).toMatchObject({ name: "Helv" });
    },
  );

  it.each([false, true])("does not switch to a font with an unread ascent (%s)", indirect => {
    const cour = type1Font("Courier");
    const { pdf, field, acroForm } = formWithFonts("Cour", { Cour: cour });
    const desc = descriptor();
    desc.set("FontName", PdfName.of("Courier"));

    if (indirect) {
      desc.set("Ascent", pdf.register(PdfNumber.of(629)));
    } else {
      desc.set("Ascent", PdfNumber.of(629));
    }

    cour.set("Encoding", PdfName.of("WinAnsiEncoding"));
    cour.set("FirstChar", PdfNumber.of(32));
    cour.set("LastChar", PdfNumber.of(126));
    cour.set("Widths", new PdfArray(Array.from({ length: 95 }, () => PdfNumber.of(600))));
    cour.set("FontDescriptor", desc);
    field.getDict().set("Ff", PdfNumber.of(1 << 12));

    expect(resolveAppearanceFont(acroForm, field, "a\nb")).toMatchObject({
      name: indirect ? "Helv" : "Cour",
    });
  });

  it.each(["Cour", "Times"])("searches again from the font %s that the field names", name => {
    const cour = type1Font("Courier");
    const times = type1Font("Times-Roman");
    cour.set("Encoding", PdfName.of("WinAnsiEncoding"));
    times.set("Encoding", PdfName.of("WinAnsiEncoding"));
    const { field, acroForm } = formWithFonts(name, { Cour: cour, Times: times });
    field.getDict().set("Ff", PdfNumber.of(1 << 12));

    expect(resolveAppearanceFont(acroForm, field, "a\nb")).toMatchObject({ name });
  });

  it("uses independent Helvetica when the only encoding is an inherited property", async () => {
    const input = new TextDecoder().decode(formBytes({ encoding: "/constructor" }));
    const bytes = new TextEncoder().encode(input.replace("/Helv 6 0 R", "           "));
    const result = await fill(bytes, "abc", false);

    expect(result.ref).toBeUndefined();
    expect(result.bytes).toEqual(Uint8Array.of(97, 98, 99));
  });

  it.each([
    { da: "Helv", helvetica: true },
    { da: "Helv", helvetica: false },
    { da: "Missing", helvetica: false },
  ])("uses an embedded fallback after a generic ZapfDingbats %j", async ({ da, helvetica }) => {
    const latin = type1Font("Helvetica");
    latin.set("Encoding", PdfName.of("WinAnsiEncoding"));
    const { pdf, field, resources } = formWithFonts(da, {
      Helv: latin,
      Ding: type1Font("ZapfDingbats"),
    });

    if (!helvetica) {
      resources.delete("Helv");
    }

    const font = pdf.embedFont(await loadFixture("fonts", "ttf/DejaVuSans.ttf"));
    font.markUsedInForm();
    font.encodeTextToGids("✓");
    resources.set("Sans", font.ref);
    pdf.addPage().drawField(field, { x: 10, y: 10, width: 200, height: 24 });
    const input = await pdf.save({ useXRefStream: false, compressStreams: false });
    const result = await fill(input, "✓", false);

    expect(result.name).toBe("Sans");
    expect(result.ref).toBeDefined();
    expect(result.bytes).toEqual(Uint8Array.of(0x0f, 0x9c));

    // Keep the same object and offsets, but request a generation absent from the xref.
    const stale = input.slice();
    const ascii = input.map(byte => (byte < 128 ? byte : 32));
    const slot = /\/Sans \d+ 0 R/.exec(new TextDecoder().decode(ascii))!;
    stale[slot.index + slot[0].length - 3] = 0x31;
    const fallback = await fill(stale, "✓", true);

    expect(fallback.name).toBe("Helv");
    expect(fallback.ref).toBeUndefined();
  });

  it("retains the original operand when the StandardEncoding and measured widths differ", () => {
    const cour = type1Font("Courier");
    cour.set("Encoding", PdfName.of("WinAnsiEncoding"));
    const { field, acroForm } = formWithFonts("Helv", {
      Helv: type1Font("Helvetica", [146, ".notdef"]),
      Cour: cour,
    });

    const font = resolveAppearanceFont(acroForm, field, "’");

    expect(font).toMatchObject({ name: "Helv", ref: expect.anything() });
    expect(encodeTextForFont("’", font).bytes).toEqual(Uint8Array.of(0x90));
  });

  it("does not infer a Courier glyph from its fixed advance", () => {
    const { field, acroForm } = formWithFonts("Helv", {
      Helv: type1Font("Helvetica"),
      Ding: type1Font("ZapfDingbats"),
      Cour: type1Font("Courier", [65, "a19"]),
    });

    expect(resolveAppearanceFont(acroForm, field, "✓")).toMatchObject({ name: "Helv", ref: null });
  });

  it.each([false, true])("skips inherited encoding names (dictionary %s)", dictionary => {
    const helv = type1Font("Helvetica", [128, "X"]);
    helv.getDict("Encoding")!.set("BaseEncoding", PdfName.of("WinAnsiEncoding"));
    const bad = type1Font("Courier");
    const name = PdfName.of("constructor");
    bad.set("Encoding", dictionary ? PdfDict.of({ BaseEncoding: name }) : name);
    const cour = type1Font("Courier");
    cour.set("Encoding", PdfName.of("WinAnsiEncoding"));
    const { field, acroForm } = formWithFonts("Helv", { Helv: helv, Bad: bad, Cour: cour });

    expect(resolveAppearanceFont(acroForm, field, "€")).toMatchObject({ name: "Cour" });
  });

  it.each(["’A", "A’"])("checks all characters for missing glyphs in %s", async value => {
    const result = await fill(formBytes(), value, false);

    expect(result.name).toBe("ZaDb");
    expect(result.bytes).toEqual(
      value.startsWith("A") ? Uint8Array.of(65, 146) : Uint8Array.of(146, 65),
    );
  });

  it("does not shift a following glyph over an indirect difference", () => {
    const registry = new ObjectRegistry();
    const dict = type1Font("Helvetica");
    dict.set(
      "Encoding",
      PdfDict.of({
        BaseEncoding: PdfName.of("WinAnsiEncoding"),
        Differences: PdfArray.of(
          PdfNumber.of(65),
          registry.register(PdfName.of("Z")),
          PdfName.of("Y"),
        ),
      }),
    );

    const font = parseExistingFont("Helv", registry.register(dict), registry);
    expect(encodeTextForFont("Y", font).bytes).toEqual(Uint8Array.of(0x59));
  });

  it("does not infer named WinAnsi coverage from an empty differences array", () => {
    const dict = type1Font("Helvetica", []);
    dict.getDict("Encoding")!.set("BaseEncoding", PdfName.of("WinAnsiEncoding"));
    const registry = new ObjectRegistry();
    const font = parseExistingFont("Helv", registry.register(dict), registry);

    expect(encodeTextForFont("’", font)).toEqual(PdfString.fromString("’"));
  });

  it.each(["Helv", "Missing"])("skips a generic symbolic font after /%s", da => {
    const { field, acroForm } = formWithFonts(da, {
      Helv: type1Font("Helvetica"),
      Ding: type1Font("ZapfDingbats"),
    });

    const font = resolveAppearanceFont(acroForm, field, "✓");
    expect(font).toMatchObject({ name: "Helv", ref: null });
  });

  it.each([
    ["ABCDEF+ZapfDingbats", "Helv"],
    ["Series+ZapfDingbats+Roman", "Ding"],
  ])("classifies the parsed base name %s", (name, expected) => {
    const { field, acroForm } = formWithFonts("Missing", { Ding: type1Font(name) });

    expect(resolveAppearanceFont(acroForm, field, "A")).toMatchObject({ name: expected });
  });

  it.each(["Ding", "Helv"])("honors a preferred symbolic font with /%s in DA", da => {
    const { field, acroForm } = formWithFonts(da, {
      Helv: type1Font("Helvetica"),
      Ding: type1Font("ZapfDingbats"),
    });
    const previous = da === "Helv" ? "Ding" : undefined;
    const font = resolveAppearanceFont(acroForm, field, "✓✔●", previous);

    expect(font).toMatchObject({ name: "Ding" });
    expect(encodeTextForFont("✓✔●", font).bytes).toEqual(Uint8Array.of(0x33, 0x34, 0x6c));

    for (const [char, width] of [
      ["✓", 9.06],
      ["✔", 10.152],
      ["●", 9.492],
    ] as const) {
      expect(font.getTextWidth(char, 12)).toBeCloseTo(width, 3);
    }

    expect(resolveAppearanceFont(acroForm, field, "4A", previous)).toMatchObject({ name: "Helv" });
  });

  it.each([
    { da: "Helv", expected: { name: "Helv", ref: null } },
    { da: "Ding", expected: { name: "Ding", ref: expect.anything() } },
  ])("uses a symbolic font across a line break only when named (/$da)", ({ da, expected }) => {
    const { field, acroForm } = formWithFonts(da, {
      Helv: type1Font("Helvetica"),
      Ding: type1Font("ZapfDingbats"),
    });
    field.getDict().set("Ff", PdfNumber.of(4096));

    expect(resolveAppearanceFont(acroForm, field, "✓\n✔")).toMatchObject(expected);
  });

  it("uses the face actually emitted for an inline resource", () => {
    const { field, acroForm, resources } = formWithFonts("ZaDb", { Latin: type1Font("Helvetica") });

    resources.set("ZaDb", type1Font("Courier"));
    expect(resolveAppearanceFont(acroForm, field, " ")).toMatchObject({ name: "ZaDb" });
    expect(resolveAppearanceFont(acroForm, field, "4A")).toMatchObject({ name: "Latin" });
  });

  it("writes StandardEncoding quotes and punctuation", () => {
    const { field, acroForm } = formWithFonts("Helv", { Helv: type1Font("Helvetica") });
    const value = "'’‘\x60—";
    const font = resolveAppearanceFont(acroForm, field, value);

    expect(encodeTextForFont(value, font).bytes).toEqual(
      Uint8Array.of(0xa9, 0x27, 0x60, 0xc1, 0xd0),
    );
  });

  it.each([
    { value: "é", differences: [13, "eacute", 233, ".notdef"], code: 13, base: true },
    { value: "’", differences: [41, "quoteright", 146, ".notdef"], code: 41, base: true },
    { value: "é", differences: [13, "eacute"], code: 13, base: false },
  ])(
    "uses the assigned glyph at $code (WinAnsi base $base)",
    async ({ value, differences, code, base }) => {
      const dict = type1Font("Helvetica", differences);

      if (base) {
        dict.getDict("Encoding")!.set("BaseEncoding", PdfName.of("WinAnsiEncoding"));
      }

      const { pdf, field } = formWithFonts("Helv", { Helv: dict });
      pdf.addPage().drawField(field, { x: 10, y: 10, width: 200, height: 24 });
      const result = await fill(await pdf.save(), value, true);

      expect(result.bytes).toEqual(Uint8Array.of(code));
      expect(result.hex).toBe(code === 13);
    },
  );

  it("starts a Helvetica differences dictionary at StandardEncoding", () => {
    const courier = type1Font("Courier");
    courier.set("Encoding", PdfName.of("WinAnsiEncoding"));
    const { field, acroForm } = formWithFonts("Helv", {
      Helv: type1Font("Helvetica", [65, "A"]),
      Cour: courier,
    });

    expect(resolveAppearanceFont(acroForm, field, "é")).toMatchObject({ name: "Cour" });
  });

  it.each([
    { name: "empty", encoding: new PdfDict() },
    { name: "no differences", encoding: PdfDict.of({ Differences: new PdfArray() }) },
    { name: "null base", encoding: PdfDict.of({ BaseEncoding: PdfNull.instance }) },
  ])("starts an encoding dictionary at StandardEncoding ($name)", ({ encoding }) => {
    const helvetica = type1Font("Helvetica");
    helvetica.set("Encoding", encoding);
    const { field, acroForm } = formWithFonts("Helv", {
      Helv: helvetica,
      Cour: winAnsiFont("Courier"),
    });

    expect(resolveAppearanceFont(acroForm, field, "é")).toMatchObject({ name: "Cour" });

    const font = resolveAppearanceFont(acroForm, field, "’");

    expect(font).toMatchObject({ name: "Helv", ref: expect.anything() });
    expect(encodeTextForFont("’", font).bytes).toEqual(Uint8Array.of(0x27));
  });

  it("keeps custom Helvetica assignments and their advances", () => {
    const { field, acroForm } = formWithFonts("Helv", {
      Helv: type1Font("Helvetica", helveticaDifferences),
    });
    const text = "Łukasz — €5 é ’";
    const font = resolveAppearanceFont(acroForm, field, text);

    expect(font).toMatchObject({ name: "Helv", ref: expect.anything() });
    expect(font.getTextWidth("Ł", 12)).toBeCloseTo(6.672, 3);
    expect(encodeTextForFont(text, font)).toEqual(PdfString.fromString(text));
  });
});
