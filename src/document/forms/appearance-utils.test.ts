import { PDF } from "#src/api/pdf";
import { ObjectRegistry } from "#src/document/object-registry";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfRef } from "#src/objects/pdf-ref";
import { PdfStream } from "#src/objects/pdf-stream";
import { PdfString } from "#src/objects/pdf-string";
import { serializeObject } from "#src/writer/serializer";
import { describe, expect, it, vi } from "vitest";

import { encodeTextForFont } from "./appearance-utils";
import { parseExistingFont } from "./form-font";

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
