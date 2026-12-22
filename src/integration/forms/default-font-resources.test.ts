/**
 * Integration tests for the default fonts of a new form.
 */

import { PDF } from "#src/api/pdf";
import { PdfDict } from "#src/objects/pdf-dict";
import type { PdfRef } from "#src/objects/pdf-ref";
import { loadFixture } from "#src/test-utils";
import { describe, expect, it } from "vitest";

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
