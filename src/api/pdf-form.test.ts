import type { FieldOptions, PDFForm } from "#src/api/pdf-form";
import type { FormField, TerminalField } from "#src/document/forms/fields/base";
import type { CheckboxField } from "#src/document/forms/fields/checkbox-field";
import type { RadioField } from "#src/document/forms/fields/radio-field";
import { FieldFlags } from "#src/document/forms/fields/types";
import { helveticaDifferences, type1Font } from "#src/fonts/test-helpers";
import { hexToBytes } from "#src/helpers/buffer";
import { grayscale } from "#src/helpers/colors";
import { parseRect } from "#src/helpers/rect";
import { degrees } from "#src/helpers/rotations";
import type { HighlightMode } from "#src/index";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNull } from "#src/objects/pdf-null";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfRef } from "#src/objects/pdf-ref";
import { PdfStream } from "#src/objects/pdf-stream";
import { PdfString } from "#src/objects/pdf-string";
import { loadFixture } from "#src/test-utils";
import { serializeObject } from "#src/writer/serializer";
import { describe, expect, it } from "vitest";

import { PDF } from "./pdf";

/**
 * Read the `Tf` operator from a field's first widget appearance, and the
 * /BaseFont of the font resource it names.
 */
function getDrawnFont(pdf: PDF, field: TerminalField): { tf: string; baseFont: string } {
  const resolve = pdf.context.registry.resolve.bind(pdf.context.registry);
  const appearance = field.getWidgets()[0].getNormalAppearance();

  expect(appearance).not.toBeNull();

  const content = new TextDecoder().decode(appearance!.getDecodedData());
  const match = content.match(/\/(\S+) [\d.]+ Tf/);

  expect(match).not.toBeNull();

  const fontDict = appearance!
    .getDict("Resources", resolve)
    ?.getDict("Font", resolve)
    ?.getDict(match![1], resolve);

  return {
    tf: match![0],
    baseFont: fontDict?.getName("BaseFont")?.value ?? "",
  };
}

const firstBox = { x: 72, y: 640, width: 12, height: 12 };
const secondBox = { ...firstBox, y: 610 };

function expectCheckbox(
  field: CheckboxField,
  onValue: string,
  value: string | undefined,
  defaultValue: string | undefined,
  copies: number,
) {
  expect(field.getOnValue()).toBe(onValue);
  expect(field.getOnValues()).toEqual(copies ? [onValue] : []);
  expect(field.getValue()).toBe(value ?? "Off");
  expect(field.isChecked()).toBe(value === onValue);
  expect(field.acroField().getName("V")?.value).toBe(value);
  expect(field.acroField().getName("DV")?.value).toBe(defaultValue);
  expect(field.getWidgets()).toHaveLength(copies);

  for (const widget of field.getWidgets()) {
    expect(widget.dict.getRef("Parent")).toEqual(field.getRef());
    expect(widget.appearanceState).toBe(value ?? "Off");

    const normal = widget.dict.getDict("AP")!.getDict("N")!;

    expect([...normal.keys()].map(key => key.value).sort()).toEqual([onValue, "Off"].sort());
    expect(widget.getNormalAppearance(onValue)).toBeInstanceOf(PdfStream);
    expect(widget.getNormalAppearance("Off")).toBeInstanceOf(PdfStream);
  }
}

describe("PDFForm", () => {
  describe("loading", () => {
    it("returns PDFForm for PDF with form", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);

      const form = pdf.getForm();

      expect(form).not.toBeNull();
    });

    it("returns null for PDF without form", async () => {
      const bytes = await loadFixture("basic", "document.pdf");
      const pdf = await PDF.load(bytes);

      const form = pdf.getForm();

      expect(form).toBeNull();
    });

    it("caches form on subsequent calls", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);

      const form1 = pdf.getForm();
      const form2 = pdf.getForm();

      expect(form1).toBe(form2); // Same instance
    });

    it("invalidates cached form after flatten removes /AcroForm", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);

      const form = pdf.getForm();
      expect(form).not.toBeNull();

      form!.flatten();

      // After flatten, /AcroForm is gone from the catalog. getForm() must
      // notice this and stop returning the stale wrapper.
      expect(pdf.getCatalog().has("AcroForm")).toBe(false);
      expect(pdf.getForm()).toBeNull();
    });

    it("getOrCreateForm() after flatten re-adds /AcroForm to the catalog", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);

      const form = pdf.getForm();
      form!.flatten();
      expect(pdf.getCatalog().has("AcroForm")).toBe(false);

      // Calling getOrCreateForm immediately after flatten must create a new
      // AcroForm and add it back to the catalog. Without cache invalidation
      // in getForm(), getOrCreateForm early-returns the stale wrapper and
      // the catalog stays without /AcroForm, which then breaks signing flows
      // that expect /AcroForm to be present before the signing revision.
      const recreated = pdf.getOrCreateForm();
      expect(recreated).not.toBeNull();
      expect(pdf.getCatalog().has("AcroForm")).toBe(true);

      // Confirm it persists through a full save + reload.
      const saved = await pdf.save();
      const pdf2 = await PDF.load(saved);

      expect(pdf2.getCatalog().has("AcroForm")).toBe(true);
      expect(pdf2.getForm()).not.toBeNull();
    });
  });

  describe("getFields", () => {
    it("returns all fields", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const fields = form!.getFields();

      expect(fields.length).toBeGreaterThan(0);
    });
  });

  describe("getFieldNames", () => {
    it("returns all field names", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const names = form!.getFieldNames();

      expect(names.length).toBeGreaterThan(0);
      expect(names).toContain("STATE");
    });
  });

  describe("getField", () => {
    it("returns field by name", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const field = form!.getField("STATE");

      expect(field).toBeDefined();
      expect(field?.name).toBe("STATE");
      expect(field?.type).toBe("text");
    });

    it("returns undefined for non-existent field", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const field = form!.getField("nonexistent");

      expect(field).toBeUndefined();
    });
  });

  describe("hasField", () => {
    it("returns true for existing field", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      expect(form!.hasField("STATE")).toBe(true);
    });

    it("returns false for non-existent field", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      expect(form!.hasField("nonexistent")).toBe(false);
    });
  });

  describe("type-safe getters", () => {
    it("getTextField returns text field", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const field = form!.getTextField("STATE");

      expect(field).toBeDefined();
      expect(field?.type).toBe("text");
    });

    it("getTextField returns undefined for wrong type", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const field = form!.getTextField("TRADE CERTIFICATE");

      expect(field).toBeUndefined();
    });

    it("getCheckbox returns checkbox field", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const field = form!.getCheckbox("TRADE CERTIFICATE");

      expect(field).toBeDefined();
      expect(field?.type).toBe("checkbox");
    });

    it("getCheckbox returns undefined for wrong type", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const field = form!.getCheckbox("STATE");

      expect(field).toBeUndefined();
    });
  });

  describe("typed field collections", () => {
    it("getTextFields returns only text fields", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const fields = form!.getTextFields();

      expect(fields.length).toBeGreaterThan(0);
      expect(fields.every(f => f.type === "text")).toBe(true);
    });

    it("getCheckboxes returns only checkbox fields", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const fields = form!.getCheckboxes();

      expect(fields.every(f => f.type === "checkbox")).toBe(true);
    });
  });

  describe("fill", () => {
    it("fills multiple fields at once", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const result = form!.fill({
        STATE: "NY",
        "TRADE CERTIFICATE": true,
      });

      expect(result.filled).toContain("STATE");
      expect(result.filled).toContain("TRADE CERTIFICATE");
      expect(result.skipped).toHaveLength(0);

      expect(form!.getTextField("STATE")?.getValue()).toBe("NY");
      expect(form!.getCheckbox("TRADE CERTIFICATE")?.isChecked()).toBe(true);
    });

    it("silently skips non-existent fields", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const result = form!.fill({
        STATE: "CA",
        nonexistent: "ignored",
        alsoMissing: "skipped",
      });

      expect(result.filled).toContain("STATE");
      expect(result.skipped).toContain("nonexistent");
      expect(result.skipped).toContain("alsoMissing");
    });

    it("throws on type mismatch", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      expect(() =>
        form!.fill({
          STATE: true, // Should be string
        }),
      ).toThrow(TypeError);
    });
  });

  describe("resetAll", () => {
    it("resets all fields", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      // Fill with some values
      form!.fill({
        STATE: "CA",
        "TRADE CERTIFICATE": true,
      });

      // Verify the values were set
      expect(form!.getTextField("STATE")?.getValue()).toBe("CA");
      expect(form!.getCheckbox("TRADE CERTIFICATE")?.isChecked()).toBe(true);

      // Reset all fields
      form!.resetAll();

      // After reset, appearances are regenerated so needsAppearanceUpdate is false
      const fields = form!.getFields() as TerminalField[];
      expect(fields.every(f => !f.needsAppearanceUpdate)).toBe(true);
    });
  });

  describe("button resets", () => {
    function appearanceData(field: TerminalField) {
      return field.getWidgets().map(widget => ({
        on: widget.getNormalAppearance(widget.getOnValue()!)!.getDecodedData(),
        off: widget.getNormalAppearance("Off")!.getDecodedData(),
      }));
    }

    async function expectReset(
      pdf: PDF,
      field: CheckboxField | RadioField,
      reset: () => void,
      defaultValue: string | undefined,
      states: string[],
    ) {
      const value = defaultValue === undefined ? undefined : PdfName.of(defaultValue);
      const appearances = appearanceData(field);
      const flags = field.flags;

      function check(button: CheckboxField | RadioField) {
        expect(button.acroField().get("DV")).toBe(value);
        expect(button.acroField().get("V")).toBe(value);
        expect(button.getValue()).toBe(defaultValue ?? (button.type === "checkbox" ? "Off" : null));
        expect(button.getWidgets().map(widget => widget.appearanceState)).toEqual(states);
        expect(appearanceData(button)).toEqual(appearances);
        expect(button.flags).toBe(flags);
      }

      reset();
      check(field);

      const reopened = await PDF.load(await pdf.save());
      const form = reopened.getForm()!;

      check(
        field.type === "checkbox" ? form.getCheckbox(field.name)! : form.getRadioGroup(field.name)!,
      );
    }

    it("turns off a checked box without a default", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createCheckbox("agree");

      page.drawField(field, { x: 100, y: 700, width: 16, height: 16 });
      field.check();
      expect(field.getWidgets()[0].appearanceState).toBe("Yes");

      await expectReset(pdf, field, () => field.resetValue(), undefined, ["Off"]);
    });

    it("restores an explicit Off default on a read-only checkbox", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const field = form.createCheckbox("agree");

      page.drawField(field, { x: 100, y: 700, width: 16, height: 16 });
      field.acroField().set("DV", PdfName.of("Off"));
      field.check();
      field.acroField().set("Ff", PdfNumber.of(FieldFlags.READ_ONLY));
      expect(field.getWidgets()[0].appearanceState).toBe("Yes");

      await expectReset(pdf, field, () => form.resetAll(), "Off", ["Off"]);
    });

    it("checks an unchecked box with a checked default", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createCheckbox("agree", { defaultChecked: true });

      page.drawField(field, { x: 100, y: 700, width: 16, height: 16 });
      field.uncheck();
      expect(field.getWidgets()[0].appearanceState).toBe("Off");

      await expectReset(pdf, field, () => field.resetValue(), "Yes", ["Yes"]);
    });

    it("preserves a checked appearance when no widget has the default on-state", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createCheckbox("agree", { defaultChecked: true });

      page.drawField(field, { x: 100, y: 700, width: 16, height: 16 });
      field.acroField().set("DV", PdfName.of("Agree"));
      field.acroField().set("V", PdfName.of("Agree"));
      expect(field.getWidgets()[0].appearanceState).toBe("Yes");

      await expectReset(pdf, field, () => field.resetValue(), "Agree", ["Yes"]);
    });

    it("restores a custom checked default only on matching widgets", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const field = form.createCheckbox("agree", { defaultChecked: true });

      for (const y of [700, 670, 640]) {
        page.drawField(field, { x: 100, y, width: 16, height: 16 });
      }

      for (const widget of field.getWidgets().slice(0, 2)) {
        const normal = widget.dict.getDict("AP")!.getDict("N")!;

        normal.set("Agree", normal.get("Yes")!);
        normal.delete("Yes");
      }

      field.acroField().set("DV", PdfName.of("Agree"));
      field.setValue("Yes");
      expect(field.getWidgets().map(widget => widget.appearanceState)).toEqual([
        "Off",
        "Off",
        "Yes",
      ]);

      await expectReset(pdf, field, () => form.resetAll(), "Agree", ["Agree", "Agree", "Off"]);
    });

    function createContactGroup(options: string[], defaultValue?: string) {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const field = form.createRadioGroup("contact", { options, defaultValue });

      for (const [i, option] of options.entries()) {
        page.drawField(field, { x: 100, y: 700 - i * 30, width: 16, height: 16, option });
      }

      field.setValue("phone");
      expect(field.getValue()).toBe("phone");
      expect(field.getWidgets().map(widget => widget.appearanceState)).toEqual(
        options.map(option => (option === "phone" ? "phone" : "Off")),
      );

      return { pdf, form, field };
    }

    it("switches radio widgets back to the default selection", async () => {
      const { pdf, field } = createContactGroup(["email", "phone"], "email");

      await expectReset(pdf, field, () => field.resetValue(), "email", ["email", "Off"]);
    });

    it("clears a read-only radio group without a default", async () => {
      const { pdf, form, field } = createContactGroup(["email", "phone"]);

      field.acroField().set("Ff", PdfNumber.of(field.flags | FieldFlags.READ_ONLY));

      await expectReset(pdf, field, () => form.resetAll(), undefined, ["Off", "Off"]);
    });

    it("selects all matching radios with RadiosInUnison", async () => {
      const { pdf, form, field } = createContactGroup(["email", "email", "phone"], "email");

      field.acroField().set("Ff", PdfNumber.of(field.flags | FieldFlags.RADIOS_IN_UNISON));

      await expectReset(pdf, field, () => form.resetAll(), "email", ["email", "email", "Off"]);
    });

    it("selects the first matching radio when none is on without RadiosInUnison", async () => {
      const { pdf, form, field } = createContactGroup(["email", "email", "phone"], "email");

      await expectReset(pdf, field, () => form.resetAll(), "email", ["email", "Off", "Off"]);
    });

    it("preserves a later radio selected by an indirect appearance state", async () => {
      const { pdf, field } = createContactGroup(["email", "email", "phone"], "email");
      const widgets = field.getWidgets();

      field.acroField().set("V", PdfName.of("email"));
      widgets[1].dict.set("AS", pdf.context.registry.register(PdfName.of("email")));
      widgets[2].setAppearanceState("Off");

      await expectReset(pdf, field, () => field.resetValue(), "email", ["Off", "email", "Off"]);
    });

    it.each([
      { states: ["Off", "email", "Off", "Off"] },
      { states: ["Off", "email", "email", "Off"] },
    ])("keeps only the first active radio matching the default in $states", async ({ states }) => {
      const { pdf, field } = createContactGroup(["email", "email", "email", "phone"], "email");

      field.acroField().set("V", PdfName.of("email"));

      for (const [i, widget] of field.getWidgets().entries()) {
        widget.setAppearanceState(states[i]);
      }

      await expectReset(pdf, field, () => field.resetValue(), "email", [
        "Off",
        "email",
        "Off",
        "Off",
      ]);
    });
  });

  describe("flatten", () => {
    it("flattens form fields", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      form!.flatten();

      expect(form!.getFields()).toHaveLength(0);
      expect(form!.fieldCount).toBe(0);
    });

    it("persists through save/load", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      form!.getTextField("STATE")?.setValue("WA");
      form!.flatten();

      const saved = await pdf.save();
      const pdf2 = await PDF.load(saved);

      // Form should be empty or null after flattening
      const form2 = pdf2.getForm();
      if (form2) {
        expect(form2.getFields()).toHaveLength(0);
      }
    });

    it("preserves signature fields when skipSignatures is true", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      // Verify there's at least one signature field
      const sigFieldsBefore = form!.getSignatureFields();
      expect(sigFieldsBefore.length).toBeGreaterThan(0);

      // Get counts before flattening
      const totalBefore = form!.getFields().length;
      expect(totalBefore).toBeGreaterThan(sigFieldsBefore.length);

      // Fill a text field
      form!.getTextField("STATE")?.setValue("CA");

      // Flatten with skipSignatures
      form!.flatten({ skipSignatures: true });

      // Only signature fields should remain
      const fieldsAfter = form!.getFields();
      expect(fieldsAfter.length).toBe(sigFieldsBefore.length);

      // All remaining should be signature fields
      for (const field of fieldsAfter) {
        expect(field.type).toBe("signature");
      }
    });

    it("preserves signature fields through save/load with skipSignatures", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      // Fill and flatten with skipSignatures
      form!.getTextField("STATE")?.setValue("NY");
      form!.flatten({ skipSignatures: true });

      // Save and reload
      const saved = await pdf.save();
      const pdf2 = await PDF.load(saved);
      const form2 = pdf2.getForm();

      // Form should still exist with signature field(s)
      expect(form2).not.toBeNull();
      const sigFields = form2!.getSignatureFields();
      expect(sigFields.length).toBeGreaterThan(0);

      // Text field should be gone (flattened)
      expect(form2!.getTextField("STATE")).toBeUndefined();
    });
  });

  describe("reloadFields", () => {
    it.each([
      ["selected by the default appearance", false],
      ["assigned to the field", true],
    ])("writes for the edited encoding of a font %s", (_, assigned) => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const font = PdfDict.of({
        Type: PdfName.of("Font"),
        Subtype: PdfName.of("Type1"),
        BaseFont: PdfName.of("Courier"),
        Encoding: PdfName.of("WinAnsiEncoding"),
      });
      const fonts = form.acroForm().getDict().getDict("DR")!.getDict("Font")!;
      fonts.set("Cour", pdf.register(font));

      const field = form.createTextField("amount", { defaultValue: "5" });
      field.getDict().set("DA", PdfString.fromString("/Cour 12 Tf 0 g"));
      page.drawField(field, { x: 10, y: 10, width: 100, height: 20 });

      if (assigned) {
        field.setFont(form.acroForm().getExistingFont("Cour")!);
      }

      const shown = () => {
        field.setValue("€");
        const stream = field.getWidgets()[0].getNormalAppearance()!;
        const content = String.fromCharCode(...stream.getDecodedData());

        return content.charCodeAt(content.indexOf(") Tj") - 1);
      };

      expect(shown()).toBe(0x80);

      field.setValue("5");
      font.set(
        "Encoding",
        PdfDict.of({
          BaseEncoding: PdfName.of("WinAnsiEncoding"),
          Differences: PdfArray.of(
            PdfNumber.of(128),
            PdfName.of("A"),
            PdfNumber.of(160),
            PdfName.of("Euro"),
          ),
        }),
      );
      form.reloadFields();

      expect(shown()).toBe(0xa0);
    });

    it.each([
      ["changed widths", "widths", [0x90, 0x80]],
      ["another font type", "type", [0x90, 0x80]],
      ["an equal encoding behind a reference", "encoding", [0x92, 0x95]],
    ])("writes a kept font's codes for %s", (_, change, expected) => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const widths = PdfArray.of(...Array.from({ length: 224 }, () => PdfNumber.of(600)));
      const font = PdfDict.of({
        Type: PdfName.of("Font"),
        Subtype: PdfName.of("Type1"),
        BaseFont: PdfName.of("Courier"),
        Encoding: PdfName.of("WinAnsiEncoding"),
        FirstChar: PdfNumber.of(32),
        LastChar: PdfNumber.of(255),
        Widths: widths,
      });
      const fonts = form.acroForm().getDict().getDict("DR")!.getDict("Font")!;
      fonts.set("Cour", pdf.register(font));

      const field = form.createTextField("amount", { defaultValue: "5" });
      field.getDict().set("DA", PdfString.fromString("/Cour 12 Tf 0 g"));
      page.drawField(field, { x: 10, y: 10, width: 100, height: 20 });
      field.setFont(form.acroForm().getExistingFont("Cour")!);

      const shown = () => {
        field.setValue("’•");
        const stream = field.getWidgets()[0].getNormalAppearance()!;
        const content = String.fromCharCode(...stream.getDecodedData());
        const end = content.indexOf(") Tj");

        return [content.charCodeAt(end - 2), content.charCodeAt(end - 1)];
      };

      expect(shown()).toEqual([0x92, 0x95]);

      field.setValue("5");

      if (change === "widths") {
        // Both codes draw a bullet, now with different widths.
        widths.set(0x95 - 32, PdfNumber.of(350));
        widths.set(0x9d - 32, PdfNumber.of(750));
      } else if (change === "type") {
        font.set("Subtype", PdfName.of("TrueType"));
      } else {
        font.set("Encoding", pdf.register(PdfName.of("WinAnsiEncoding")));
      }

      form.reloadFields();

      expect(shown()).toEqual(expected);
    });

    it("reloads fields from AcroForm", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const countBefore = form!.fieldCount;
      form!.reloadFields();
      const countAfter = form!.fieldCount;

      expect(countAfter).toBe(countBefore);
    });
  });

  describe("hasUnsavedChanges", () => {
    it("returns false initially", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      expect(form!.hasUnsavedChanges).toBe(false);
    });
  });

  describe("properties", () => {
    it("returns form properties", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const props = form!.properties;

      expect(typeof props.defaultAppearance).toBe("string");
      expect(["left", "center", "right"]).toContain(props.defaultAlignment);
      expect(typeof props.needAppearances).toBe("boolean");
      expect(typeof props.hasSignatures).toBe("boolean");
      expect(typeof props.isAppendOnly).toBe("boolean");
    });
  });

  describe("fieldCount", () => {
    it("returns number of fields", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      expect(form!.fieldCount).toBeGreaterThan(0);
      expect(form!.fieldCount).toBe(form!.getFields().length);
    });
  });

  describe("getAcroForm", () => {
    it("returns underlying AcroForm", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);
      const form = pdf.getForm();

      const acroForm = form!.acroForm();

      expect(acroForm).toBeDefined();
      expect(acroForm.defaultAppearance).toBeDefined();
    });
  });
});

describe("Field Creation", () => {
  describe("alternateName", () => {
    async function checkFields(options: FieldOptions, check: (field: FormField) => void) {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const choices = { ...options, options: ["A", "B"] };
      const fields = [
        form.createTextField("name", options),
        form.createCheckbox("agree", options),
        form.createRadioGroup("payment", choices),
        form.createDropdown("country", choices),
        form.createListbox("languages", choices),
        form.createSignatureField("signature", options),
      ];

      for (const field of fields) {
        check(field);
      }

      const [name, agree, payment, country, languages] = fields;
      page.drawField(name, { x: 72, y: 700, width: 200, height: 18 });
      page.drawField(agree, { x: 72, y: 670, width: 16, height: 16 });
      page.drawField(payment, { x: 72, y: 640, width: 16, height: 16, option: "A" });
      page.drawField(payment, { x: 72, y: 610, width: 16, height: 16, option: "B" });
      page.drawField(country, { x: 72, y: 580, width: 200, height: 18 });
      page.drawField(languages, { x: 72, y: 520, width: 200, height: 48 });

      const saved = await PDF.load(await pdf.save());
      const savedForm = saved.getForm()!;

      for (const field of fields) {
        check(savedForm.getField(field.name)!);
      }
    }

    it.each([
      ["Display", "FEFF 0044 0069 0073 0070 006C 0061 0079"],
      [" ", "FEFF 0020"],
      ["a(b)\\c", "FEFF 0061 0028 0062 0029 005C 0063"],
      ["a\rb", "FEFF 0061 000D 0062"],
      ["a\r\nb", "FEFF 0061 000D 000A 0062"],
      ["þÿ", "FEFF 00FE 00FF"],
      ["þÿAB", "FEFF 00FE 00FF 0041 0042"],
      ["ï»¿x", "FEFF 00EF 00BB 00BF 0078"],
      ["漢字🧪", "FEFF 6F22 5B57 D83E DDEA"],
    ])("preserves %j on every field type", async (alternateName, hex) => {
      const bytes = hexToBytes(hex);

      await checkFields({ alternateName }, field => {
        const tu = field.acroField().getString("TU");

        expect(tu?.asString(), field.name).toBe(alternateName);
        expect(tu?.bytes, field.name).toEqual(bytes);
        expect(field.alternateName, field.name).toBe(alternateName);
      });
    });

    it.each([
      ["omitted", {}],
      ["undefined", { alternateName: undefined }],
      ["empty", { alternateName: "" }],
    ] as const)("leaves /TU absent when the name is %s", async (_label, options) => {
      await checkFields(options, field => {
        expect(field.acroField().has("TU"), field.name).toBe(false);
        expect(field.alternateName, field.name).toBeNull();
      });
    });

    it("stores one description on the radio group for both widgets", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const group = pdf.getOrCreateForm().createRadioGroup("plan", {
        options: ["A", "B"],
        alternateName: "Choose a plan",
      });

      page.drawField(group, { x: 72, y: 700, width: 16, height: 16, option: "A" });
      page.drawField(group, { x: 72, y: 670, width: 16, height: 16, option: "B" });

      const saved = await PDF.load(await pdf.save());
      const field = saved.getForm()!.getRadioGroup("plan")!;
      const dict = field.acroField();

      expect(dict.getString("T")?.asString()).toBe("plan");
      expect(dict.has("TM")).toBe(false);
      expect(dict.getString("TU")?.asString()).toBe("Choose a plan");
      expect(field.alternateName).toBe("Choose a plan");

      const widgets = field.getWidgets();
      expect(widgets).toHaveLength(2);

      for (const widget of widgets) {
        expect(widget.dict.has("TU")).toBe(false);
      }
    });

    it("uses the field name for lookup and filling", () => {
      const form = PDF.create().getOrCreateForm();
      const alternateName = "Applicant's full name";
      const field = form.createTextField("applicantName", { alternateName });

      expect(form.getField("applicantName")).toBe(field);
      expect(form.getField(alternateName)).toBeUndefined();

      const result = form.fill({ applicantName: "Alex Smith", [alternateName]: "Other" });

      expect(result.filled).toEqual(["applicantName"]);
      expect(result.skipped).toEqual([alternateName]);
      expect(field.getValue()).toBe("Alex Smith");
    });
  });

  describe("createTextField", () => {
    it("creates a text field with default options", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createTextField("name");

      expect(field).toBeDefined();
      expect(field.name).toBe("name");
      expect(field.type).toBe("text");
      expect(field.getValue()).toBe("");
    });

    it("creates a text field with options", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createTextField("name", {
        maxLength: 50,
        multiline: false,
        alignment: "center",
        defaultValue: "John Doe",
      });

      expect(field.getValue()).toBe("John Doe");
      expect(field.maxLength).toBe(50);
      expect(field.alignment).toBe(1); // PDF quadding value
    });

    it("throws on duplicate field name", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      form.createTextField("name");

      expect(() => form.createTextField("name")).toThrow('Field "name" already exists');
    });

    it("adds field to form's field list", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createTextField("name");

      expect(form.getFields()).toContain(field);
      expect(form.getField("name")).toBe(field);
    });
  });

  describe("createCheckbox", () => {
    it("creates a checkbox with default options", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createCheckbox("agree");

      expect(field).toBeDefined();
      expect(field.name).toBe("agree");
      expect(field.type).toBe("checkbox");
      expect(field.isChecked()).toBe(false);
    });

    it("creates a checked checkbox", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createCheckbox("agree", {
        defaultChecked: true,
        onValue: "Agreed",
      });

      expect(field.isChecked()).toBe(true);
      expect(field.getValue()).toBe("Agreed");
      expect(field.getOnValue()).toBe("Agreed");
      expect(field.acroField().getName("DV")?.value).toBe("Agreed");
    });

    for (const defaultChecked of [false, true]) {
      it.each([undefined, "On"])(
        "keeps %s before drawing with defaultChecked=" + defaultChecked,
        onValue => {
          const pdf = PDF.create();
          const page = pdf.addPage();
          const form = pdf.getOrCreateForm();
          const on = onValue ?? "Yes";
          const reset = defaultChecked ? on : undefined;

          for (const action of ["uncheck", "setValue"]) {
            const field = form.createCheckbox(action, { onValue, defaultChecked });

            expectCheckbox(field, on, reset ?? "Off", reset, 0);
            expect(() => field.check()).toThrow(/Invalid value/);
            expect(() => field.setValue(on)).toThrow(/Invalid value/);

            if (action === "uncheck") {
              field.uncheck();
            } else {
              field.setValue("Off");
            }

            expectCheckbox(field, on, "Off", reset, 0);
            page.drawField(field, firstBox);
            expectCheckbox(field, on, "Off", reset, 1);
          }
        },
      );

      it(
        "reports a non-string onValue before registration with defaultChecked=" + defaultChecked,
        () => {
          const form = PDF.create().getOrCreateForm();

          // @ts-expect-error A JavaScript caller can pass a number.
          expect(() => form.createCheckbox("new", { onValue: 123, defaultChecked })).toThrow(
            expect.objectContaining({
              constructor: TypeError,
              message: 'onValue for "new" must be a string, got number',
            }),
          );
          expect(form.getField("new")).toBeUndefined();
        },
      );

      it.each(["", "Off", "A\0B", "\ud800", "\udc00"])(
        "rejects onValue %j before registration with defaultChecked=" + defaultChecked,
        async onValue => {
          const pdf = PDF.create();
          const page = pdf.addPage();
          const form = pdf.getOrCreateForm();
          const { registry } = pdf.context;

          form.createCheckbox("existing");
          const next = registry.nextObjectNumber;
          const keys = [...registry.getNewObjects().keys()];
          const fields = form.acroForm().getDict().getArray("Fields")!.toArray();

          expect(() => form.createCheckbox("existing", { onValue, defaultChecked })).toThrow(
            /already exists/,
          );
          expect(() => form.createCheckbox("new", { onValue, defaultChecked })).toThrow(
            expect.objectContaining({
              name: "TypeError",
              message: expect.stringContaining(`onValue for "new"`),
            }),
          );
          expect(registry.nextObjectNumber).toBe(next);
          expect([...registry.getNewObjects().keys()]).toEqual(keys);
          expect(form.fieldCount).toBe(1);
          expect(form.acroForm().getDict().getArray("Fields")!.toArray()).toEqual(fields);
          expect(form.getField("new")).toBeUndefined();

          const retry = form.createCheckbox("new", { onValue: "A#00B", defaultChecked });

          page.drawField(retry, firstBox);
          expect(new TextDecoder().decode(await pdf.save())).toContain("/A#2300B ");
        },
      );
    }
  });

  describe("createRadioGroup", () => {
    it("creates a radio group with options", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createRadioGroup("payment", {
        options: ["Credit", "PayPal", "Bank"],
        defaultValue: "Credit",
      });

      expect(field).toBeDefined();
      expect(field.name).toBe("payment");
      expect(field.type).toBe("radio");
      expect(field.getValue()).toBe("Credit");
    });

    it("throws without options", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      expect(() =>
        form.createRadioGroup("payment", {
          options: [],
        }),
      ).toThrow("Radio group must have at least one option");
    });
  });

  describe("createDropdown", () => {
    it("creates a dropdown with options", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createDropdown("country", {
        options: ["USA", "Canada", "UK"],
        defaultValue: "USA",
      });

      expect(field).toBeDefined();
      expect(field.name).toBe("country");
      expect(field.type).toBe("dropdown");
      expect(field.getValue()).toBe("USA");
    });

    it("creates an editable dropdown", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createDropdown("city", {
        options: ["New York", "Los Angeles"],
        editable: true,
      });

      expect(field.isEditable).toBe(true);
    });
  });

  describe("createListbox", () => {
    it("creates a listbox with options", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createListbox("colors", {
        options: ["Red", "Green", "Blue"],
      });

      expect(field).toBeDefined();
      expect(field.name).toBe("colors");
      expect(field.type).toBe("listbox");
    });

    it("creates a multi-select listbox with defaults", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createListbox("colors", {
        options: ["Red", "Green", "Blue"],
        multiSelect: true,
        defaultValue: ["Red", "Blue"],
      });

      expect(field.isMultiSelect).toBe(true);
      const values = field.getValue();
      expect(values).toContain("Red");
      expect(values).toContain("Blue");
    });
  });

  describe("/SigFlags", () => {
    async function saveAndReloadAcroFormDict(pdf: PDF): Promise<PdfDict | undefined> {
      const reloaded = await PDF.load(await pdf.save());

      return reloaded.getForm()?.acroForm().getDict();
    }

    const nonSignatureFields: [string, (form: PDFForm) => void][] = [
      ["text", form => form.createTextField("a")],
      ["checkbox", form => form.createCheckbox("a")],
      ["radio", form => form.createRadioGroup("a", { options: ["x", "y"] })],
      ["dropdown", form => form.createDropdown("a", { options: ["x", "y"] })],
      ["list box", form => form.createListbox("a", { options: ["x", "y"] })],
    ];

    it.each(nonSignatureFields)("is not written when a %s field is created", async (_, create) => {
      const pdf = PDF.create();
      pdf.addPage();

      create(pdf.getOrCreateForm());

      const acroForm = await saveAndReloadAcroFormDict(pdf);

      expect(acroForm).toBeDefined();
      expect(acroForm?.has("SigFlags")).toBe(false);
    });

    it("is 1 (SignaturesExist) after createSignatureField on a document without flags", async () => {
      const pdf = PDF.create();
      pdf.addPage();

      pdf.getOrCreateForm().createSignatureField("Signature1");

      const acroForm = await saveAndReloadAcroFormDict(pdf);

      expect(acroForm?.getNumber("SigFlags")?.value).toBe(1);
    });

    it("keeps a loaded document's value when a text field is created", async () => {
      const source = PDF.create();
      source.addPage();
      source.getOrCreateForm().acroForm().getDict().set("SigFlags", PdfNumber.of(2));

      const pdf = await PDF.load(await source.save());

      pdf.getOrCreateForm().createTextField("a");

      const acroForm = await saveAndReloadAcroFormDict(pdf);

      expect(acroForm?.getNumber("SigFlags")?.value).toBe(2);
    });

    it("keeps AppendOnly when adding a signature field with indirect flags", async () => {
      const source = PDF.create();
      source.addPage();
      const flags = source.context.registry.register(PdfNumber.of(3));
      source.getOrCreateForm().acroForm().getDict().set("SigFlags", flags);

      const pdf = await PDF.load(await source.save());
      const form = pdf.getOrCreateForm();
      expect(form.acroForm().getDict().getRef("SigFlags")).toBeDefined();

      form.createSignatureField("Approval");

      const loaded = await PDF.load(await pdf.save());

      expect(loaded.getForm()?.acroForm().signatureFlags).toBe(3);
    });
  });

  describe("default appearance", () => {
    it("names /Helv at auto size when no font or size is given", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const text = form.createTextField("text");
      const dropdown = form.createDropdown("dropdown", { options: ["A", "B"] });
      const listbox = form.createListbox("listbox", { options: ["A", "B"] });

      expect(text.defaultAppearance).toBe("/Helv 0 Tf 0 g");
      expect(dropdown.defaultAppearance).toBe("/Helv 0 Tf 0 g");
      expect(listbox.defaultAppearance).toBe("/Helv 0 Tf 0 g");

      const fonts = form.acroForm().getDefaultResources()?.getDict("Font");

      expect(fonts?.has("Helv")).toBe(true);
    });

    it("writes the color after the font when only a color is given", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createTextField("text", { color: grayscale(0.5) });

      expect(field.defaultAppearance).toBe("/Helv 0 Tf 0.5 g");
    });

    it("names /Helv at the given size when only a size is given", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();

      const field = form.createTextField("text", { fontSize: 12 });

      expect(field.defaultAppearance).toBe("/Helv 12 Tf 0 g");
    });

    it("names the font placeholder when a font is given", async () => {
      const pdf = PDF.create();
      const form = pdf.getOrCreateForm();
      const font = pdf.embedFont(await loadFixture("fonts", "ttf/LiberationSans-Regular.ttf"));

      const autoSized = form.createTextField("auto", { font });
      const sized = form.createTextField("sized", { font, fontSize: 10 });

      expect(autoSized.defaultAppearance).toBe("/F1 0 Tf 0 g");
      expect(sized.defaultAppearance).toBe("/F1 10 Tf 0 g");
    });
  });

  describe("getOrCreateForm", () => {
    it("creates form with proper structure for PDF without form", async () => {
      const pdf = PDF.create();

      const form = pdf.getOrCreateForm();

      expect(form).toBeDefined();
      expect(form.fieldCount).toBe(0);

      // Verify default appearance is set
      const props = form.properties;
      expect(props.defaultAppearance).toContain("Helv");
    });

    it("returns existing form if present", async () => {
      const bytes = await loadFixture("forms", "sample_form.pdf");
      const pdf = await PDF.load(bytes);

      const form1 = pdf.getOrCreateForm();
      const form2 = pdf.getOrCreateForm();

      expect(form1).toBe(form2);
    });
  });
});

describe("drawField", () => {
  describe("unsigned signatures", () => {
    const box = { x: 10, y: 20, width: 120, height: 32 };
    const outline = { borderColor: grayscale(0), borderWidth: 1 };
    const stroke = "q\n0 G\n1 w\n0.5 0.5 119 31 re\nS\nQ\n";

    it("links one printable widget to the field and the second page", async () => {
      const pdf = PDF.create();
      pdf.addPage();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createSignatureField("approval", outline);

      expect(field.getWidgets()).toHaveLength(0);
      page.drawField(field, box);

      function check(doc: PDF) {
        const [first, second] = doc.getPages();
        const approval = doc.getForm()!.getSignatureField("approval")!;
        expect(approval.isSigned()).toBe(false);
        expect(approval.getDict().has("V")).toBe(false);
        expect(approval.getWidgets()).toHaveLength(1);

        const [widget] = approval.getWidgets();
        expect(widget.ref).toBeInstanceOf(PdfRef);
        expect(approval.getDict().getArray("Kids")?.toArray()).toEqual([widget.ref]);
        expect(first.dict.has("Annots")).toBe(false);
        expect(second.dict.getArray("Annots")?.toArray()).toEqual([widget.ref]);
        expect(widget.dict.getRef("Parent")).toEqual(approval.getRef());
        expect(widget.pageRef).toEqual(second.ref);
        expect(widget.dict.getName("Type")?.value).toBe("Annot");
        expect(widget.dict.getName("Subtype")?.value).toBe("Widget");
        expect(widget.rect).toEqual([10, 20, 130, 52]);
        expect(widget.dict.getNumber("F")?.value).toBe(4);
        expect(widget.dict.has("AS")).toBe(false);
        expect(widget.dict.getDict("MK")?.size).toBe(1);
        expect(widget.getAppearanceCharacteristics()?.borderColor).toEqual([0]);
        const bs = widget.dict.getDict("BS")!;
        expect(bs.getNumber("W")?.value).toBe(1);
        expect(bs.getName("S")?.value).toBe("S");

        const ap = widget.dict.getDict("AP")!;
        expect(ap.size).toBe(1);
        expect(ap.getRef("N")).toBeInstanceOf(PdfRef);
        const stream = widget.getNormalAppearance()!;
        expect(stream.getName("Type")?.value).toBe("XObject");
        expect(stream.getName("Subtype")?.value).toBe("Form");
        expect(parseRect(stream.get("BBox"))).toEqual([0, 0, 120, 32]);
        expect(stream.getDict("Resources")?.size).toBe(0);
        expect(new TextDecoder().decode(stream.getDecodedData())).toBe(stroke);
      }

      check(pdf);
      check(await PDF.load(await pdf.save()));
    });

    it.each([
      { options: {}, paint: "" },
      { options: { rotate: degrees(0) }, paint: "" },
      { options: { rotate: degrees(90) }, paint: "" },
      { options: { borderWidth: 2 }, paint: "" },
      { options: { borderColor: grayscale(0) }, paint: stroke },
      { options: { ...outline, borderWidth: 0 }, paint: "" },
      { options: { backgroundColor: grayscale(1) }, paint: "q\n1 g\n0 0 120 32 re\nf\nQ\n" },
    ])("uses only the specified styling for $options", async ({ options, paint }) => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createSignatureField("approval", options);
      page.drawField(field, box);

      const saved = await PDF.load(await pdf.save());
      const [widget] = saved.getForm()!.getSignatureField("approval")!.getWidgets();
      const mk = widget.dict.getDict("MK");
      const { backgroundColor, borderColor, borderWidth, rotate } = options;
      expect(mk?.size).toBe(backgroundColor || borderColor || rotate ? 1 : undefined);
      expect(mk?.getNumber("R")?.value).toBe(rotate?.angle);
      expect(widget.getAppearanceCharacteristics()?.backgroundColor).toEqual(
        backgroundColor && [1],
      );
      expect(widget.getAppearanceCharacteristics()?.borderColor).toEqual(borderColor && [0]);
      expect(widget.getBorderStyle()?.width).toBe(borderWidth);
      expect(new TextDecoder().decode(widget.getNormalAppearance()!.getDecodedData())).toBe(paint);
    });

    it.each([
      { x: 0, y: 0, width: 0, height: 8, pageSize: [0, 8], localSize: [0, 8] },
      { x: 0, y: 0, width: 8, height: 0, pageSize: [8, 0], localSize: [8, 0] },
      { x: 0, y: 0, width: 0, height: 0, pageSize: [0, 0], localSize: [0, 0] },
      { x: 0.0000049, y: 0, width: 0.000001, height: 8, pageSize: [0.00001, 8], localSize: [0, 8] },
      { x: 0.000006, y: 0, width: 0.000006, height: 8, pageSize: [0, 8], localSize: [0.00001, 8] },
      { x: 0, y: 0.000006, width: 8, height: 0.000006, pageSize: [8, 0], localSize: [8, 0.00001] },
    ])(
      "keeps an empty appearance when a saved side collapses for %o",
      async ({ pageSize, localSize, ...rect }) => {
        const pdf = PDF.create();
        const page = pdf.addPage();
        const style = { ...outline, backgroundColor: grayscale(1) };
        const field = pdf.getOrCreateForm().createSignatureField("approval", style);
        page.drawField(field, rect);

        const saved = await PDF.load(await pdf.save());
        const [widget] = saved.getForm()!.getSignatureField("approval")!.getWidgets();
        expect(saved.getPage(0)!.dict.getArray("Annots")?.at(0)).toEqual(widget.ref);
        expect(widget.getAppearanceCharacteristics()).toMatchObject({
          backgroundColor: [1],
          borderColor: [0],
        });
        expect(widget.getBorderStyle()?.width).toBe(1);
        const stream = widget.getNormalAppearance()!;
        expect([widget.width, widget.height]).toEqual(pageSize);
        expect(parseRect(stream.get("BBox"))).toEqual([0, 0, ...localSize]);
        expect(stream.getDecodedData()).toHaveLength(0);
      },
    );

    it.each([0.5, 1, 8])("fills then strokes a %s pt wide widget", width => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const style = { ...outline, backgroundColor: grayscale(1) };
      const field = pdf.getOrCreateForm().createSignatureField("approval", style);
      page.drawField(field, { ...box, width, height: 8 });

      const stream = field.getWidgets()[0].getNormalAppearance()!;
      expect(new TextDecoder().decode(stream.getDecodedData())).toBe(
        `q\n1 g\n0 0 ${width} 8 re\nf\nQ\nq\n0 G\n1 w\n0.5 0.5 ${width - 1} 7 re\nS\nQ\n`,
      );
    });

    it.each([undefined, 3, 5])("preserves incoming SigFlags %s", async flags => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const field = form.createSignatureField("approval");
      const dict = form.acroForm().getDict();

      if (flags === undefined) {
        dict.delete("SigFlags");
      } else {
        dict.set("SigFlags", PdfNumber.of(flags));
      }

      page.drawField(field, box);
      expect(dict.getNumber("SigFlags")?.value).toBe(flags);
      const saved = await PDF.load(await pdf.save());
      expect(saved.getForm()!.acroForm().getDict().getNumber("SigFlags")?.value).toBe(flags);
    });

    function expectRefusal(pdf: PDF, page: number, message: string) {
      const field = pdf.getForm()!.getSignatureField("approval")!;
      const snapshot = () => ({
        field: serializeObject(field.getDict()),
        widgets: field.getWidgets().map(w => [w.ref, serializeObject(w.dict)]),
        pages: pdf.getPages().map(p => serializeObject(p.dict)),
        registered: pdf.context.registry.getNewObjects().size,
      });
      const before = snapshot();

      expect(() => pdf.getPage(page)!.drawField(field, box)).toThrow(message);
      expect(snapshot()).toEqual(before);
    }

    const duplicate =
      'Signature field "approval" already has a widget. Use another unsigned signature field for a second box.';
    const signed =
      'Signature field "approval" is already signed. Create a new unsigned signature field.';

    it("rejects a second widget on the same or another page", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      pdf.addPage();
      page.drawField(pdf.getOrCreateForm().createSignatureField("approval"), box);

      expectRefusal(pdf, 0, duplicate);
      expectRefusal(pdf, 1, duplicate);
      const saved = await PDF.load(await pdf.save());
      expectRefusal(saved, 0, duplicate);
      expectRefusal(saved, 1, duplicate);
    });

    it("recognizes an unsigned merged widget on load", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      pdf.addPage();
      const field = pdf.getOrCreateForm().createSignatureField("approval");
      const dict = field.getDict();
      dict.delete("Kids");
      dict.set("Subtype", PdfName.of("Widget"));
      dict.set("Rect", new PdfArray([10, 20, 130, 52].map(value => PdfNumber.of(value))));
      dict.set("P", page.ref);
      page.dict.set("Annots", PdfArray.of(field.getRef()!));

      expectRefusal(await PDF.load(await pdf.save()), 1, duplicate);
    });

    it("rejects a second widget through a field retained across reloadFields", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const original = form.createSignatureField("approval");
      expect(original.getWidgets()).toHaveLength(0);

      form.reloadFields();
      page.drawField(form.getSignatureField("approval")!, box);

      expect(() => page.drawField(original, box)).toThrow(duplicate);
      const saved = await PDF.load(await pdf.save());
      expect(saved.getForm()!.getSignatureField("approval")!.getWidgets()).toHaveLength(1);
      expect(saved.getPage(0)!.dict.getArray("Annots")).toHaveLength(1);
    });

    it.each([true, false])("checks signed status first (widget present: %s)", async drawn => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      pdf.addPage();
      const field = pdf.getOrCreateForm().createSignatureField("approval");

      if (drawn) {
        page.drawField(field, box);
      }

      field.getDict().set("V", PdfDict.of({ Type: PdfName.of("Sig") }));
      expectRefusal(pdf, 0, signed);
      expectRefusal(await PDF.load(await pdf.save()), 1, signed);
    });

    it("recognizes a signature value inherited from the parent field", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createSignatureField("approval");
      const parent = PdfDict.of({ V: PdfDict.of({ Type: PdfName.of("Sig") }) });
      field.getDict().set("Parent", pdf.register(parent));

      expect(() => page.drawField(field, box)).toThrow(signed);
      expect(field.getWidgets()).toHaveLength(0);
      expect(page.dict.has("Annots")).toBe(false);
    });

    it("finds an inherited signature past a null value and a chained parent", () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const top = pdf.register(PdfDict.of({ V: PdfDict.of({ Type: PdfName.of("Sig") }) }));
      const middle = PdfDict.of({ V: PdfNull.instance, Parent: pdf.register(top) });
      const field = pdf.getOrCreateForm().createSignatureField("approval");
      field.getDict().set("Parent", pdf.register(middle));

      expect(() => page.drawField(field, box)).toThrow(signed);
    });

    it("places a field whose chained /Kids is empty and inherited /V is null", () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const parent = PdfDict.of({ V: pdf.register(pdf.register(PdfNull.instance)) });
      const field = pdf.getOrCreateForm().createSignatureField("approval");
      field.getDict().set("Parent", pdf.register(parent));
      field.getDict().set("Kids", pdf.register(pdf.register(new PdfArray())));

      page.drawField(field, box);

      expect(field.getWidgets()).toHaveLength(1);
      expect(page.dict.getArray("Annots")).toHaveLength(1);
    });

    it("refuses a field whose /Kids is a reference to a reference", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createSignatureField("approval");
      page.drawField(field, box);
      const kids = pdf.register(field.getDict().getArray("Kids")!);
      field.getDict().set("Kids", pdf.register(kids));

      expect(() => page.drawField(field, box)).toThrow(duplicate);
      expect(page.dict.getArray("Annots")).toHaveLength(1);
      expect(field.getDict().getRef("Kids")).toBeDefined();
    });
  });

  describe("checkbox appearances", () => {
    function renameOnState(field: CheckboxField, index: number, name: string) {
      const widget = field.getWidgets()[index];
      const normal = widget.dict.getDict("AP")!.getDict("N")!;
      const old = widget.getOnValue()!;

      normal.set(name, normal.get(old)!);
      normal.delete(old);
    }

    it.each([false, true])("draws two copies with defaultChecked=%s", defaultChecked => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createCheckbox("c", { onValue: "On", defaultChecked });
      const reset = defaultChecked ? "On" : undefined;

      page.drawField(field, firstBox);
      expectCheckbox(field, "On", reset ?? "Off", reset, 1);
      field.check();
      expectCheckbox(field, "On", "On", reset, 1);
      page.drawField(field, secondBox);
      expectCheckbox(field, "On", "On", reset, 2);
      field.uncheck();
      expectCheckbox(field, "On", "Off", reset, 2);
      field.setValue("On");
      expectCheckbox(field, "On", "On", reset, 2);
      field.setValue("Off");
      expectCheckbox(field, "On", "Off", reset, 2);
    });

    for (const action of ["draw first", "check first", "setValue first"]) {
      it.each([undefined, "Yes", "On"])("uses an edited key over %s, " + action, onValue => {
        const pdf = PDF.create();
        const page = pdf.addPage();
        const field = pdf.getOrCreateForm().createCheckbox("c", onValue ? { onValue } : {});

        page.drawField(field, firstBox);
        const original = field.getWidgets()[0].getNormalAppearance(onValue ?? "Yes");

        renameOnState(field, 0, "Manual");
        expectCheckbox(field, "Manual", "Off", undefined, 1);

        if (action === "draw first") {
          page.drawField(field, secondBox);
          expectCheckbox(field, "Manual", "Off", undefined, 2);
          field.check();
        } else {
          if (action === "check first") {
            field.check();
          } else {
            field.setValue("Manual");
          }

          expectCheckbox(field, "Manual", "Manual", undefined, 1);
          page.drawField(field, secondBox);
        }

        expectCheckbox(field, "Manual", "Manual", undefined, 2);
        field.uncheck();
        expectCheckbox(field, "Manual", "Off", undefined, 2);
        expect(field.getWidgets()[0].getNormalAppearance("Manual")).toBe(original);
      });
    }

    it("selects distinct imported widget choices in widget order", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const field = pdf.getOrCreateForm().createCheckbox("c");

      page.drawField(field, firstBox);
      page.drawField(field, secondBox);
      renameOnState(field, 0, "Zulu");
      renameOnState(field, 1, "Alpha");

      const loaded = await PDF.load(await pdf.save());
      const group = loaded.getForm()!.getCheckbox("c")!;
      const states = () => group.getWidgets().map(widget => widget.appearanceState);

      expect(group.getOnValue()).toBe("Zulu");
      expect(group.getOnValues()).toEqual(["Zulu", "Alpha"]);
      group.check();
      expect(group.getValue()).toBe("Zulu");
      expect(states()).toEqual(["Zulu", "Off"]);
      group.setValue("Alpha");
      expect(group.getValue()).toBe("Alpha");
      expect(states()).toEqual(["Off", "Alpha"]);
      expect(() => group.setValue("Unknown")).toThrow(/Invalid value/);
      expect(group.getOnValues()).toEqual(["Zulu", "Alpha"]);
      expect(states()).toEqual(["Off", "Alpha"]);
    });

    it.each([false, true])(
      "keeps the Yes fallback for an imported widget without appearances (merged: %s)",
      async merged => {
        const pdf = PDF.create();
        const page = pdf.addPage();
        const field = pdf
          .getOrCreateForm()
          .createCheckbox("c", { onValue: "On", defaultChecked: true });

        page.drawField(field, firstBox);
        const widget = field.getWidgets()[0].dict;

        if (merged) {
          const dict = field.acroField();
          dict.delete("Kids");
          dict.set("Type", widget.getName("Type")!);
          dict.set("Subtype", widget.getName("Subtype")!);
          dict.set("Rect", widget.getArray("Rect")!);
          dict.set("AS", widget.getName("AS")!);
          page.dict.getArray("Annots")!.set(0, field.getRef()!);
        } else {
          widget.delete("AP");
        }

        const loaded = await PDF.load(await pdf.save());
        const box = loaded.getForm()!.getCheckbox("c")!;

        expect(box.getValue()).toBe("On");
        expect(box.getWidgets()).toHaveLength(1);
        expect(box.getOnValues()).toEqual([]);
        expect(box.getOnValue()).toBe("Yes");
      },
    );

    describe.each(["reloadFields", "save and reopen"])("after %s", method => {
      async function reload(pdf: PDF) {
        if (method === "reloadFields") {
          pdf.getForm()!.reloadFields();

          return pdf;
        }

        return PDF.load(await pdf.save());
      }

      it.each(["On", "Off", "missing", "unchecked with default"])(
        "draws an undrawn field with /V %s",
        async start => {
          const pdf = PDF.create();
          pdf.addPage();
          const defaultChecked = start === "On" || start === "unchecked with default";
          const field = pdf
            .getOrCreateForm()
            .createCheckbox("c", { onValue: "On", defaultChecked });

          if (start === "missing") {
            field.acroField().delete("V");
          }

          if (start === "unchecked with default") {
            field.uncheck();
          }

          const loaded = await reload(pdf);
          const box = loaded.getForm()!.getCheckbox("c")!;
          const on = start === "On" ? "On" : "Yes";
          const value = start === "missing" ? undefined : start === "On" ? "On" : "Off";
          const reset = defaultChecked ? "On" : undefined;

          expect(box).not.toBe(field);
          expectCheckbox(box, on, value, reset, 0);
          loaded.getPage(0)!.drawField(box, firstBox);
          expectCheckbox(box, on, value, reset, 1);

          const reopened = await PDF.load(await loaded.save());

          expectCheckbox(reopened.getForm()!.getCheckbox("c")!, on, value, reset, 1);
        },
      );

      it.each([false, true])(
        "keeps the saved name when unchecked before drawing (read first: %s)",
        async readFirst => {
          const pdf = PDF.create();
          pdf.addPage();
          pdf.getOrCreateForm().createCheckbox("c", { onValue: "On", defaultChecked: true });

          const loaded = await reload(pdf);
          const box = loaded.getForm()!.getCheckbox("c")!;

          if (readFirst) {
            expect(box.getOnValue()).toBe("On");
          }

          box.uncheck();
          loaded.getPage(0)!.drawField(box, firstBox);
          expectCheckbox(box, "On", "Off", "On", 1);

          const reopened = await PDF.load(await loaded.save());
          expectCheckbox(reopened.getForm()!.getCheckbox("c")!, "On", "Off", "On", 1);
        },
      );

      it("uses an edited key when drawing the second copy", async () => {
        const pdf = PDF.create();
        const page = pdf.addPage();
        const field = pdf.getOrCreateForm().createCheckbox("c", { onValue: "On" });

        page.drawField(field, firstBox);
        renameOnState(field, 0, "Manual");
        const loaded = await reload(pdf);
        const box = loaded.getForm()!.getCheckbox("c")!;

        expectCheckbox(box, "Manual", "Off", undefined, 1);
        loaded.getPage(0)!.drawField(box, secondBox);
        expectCheckbox(box, "Manual", "Off", undefined, 2);
        box.check();
        expectCheckbox(box, "Manual", "Manual", undefined, 2);
      });

      for (const on of ["On", "Manual"]) {
        it.each([false, true])(
          "preserves both copies of " + on + " with checked=%s",
          async checked => {
            const pdf = PDF.create();
            const page = pdf.addPage();
            const defaultChecked = on === "On";
            const reset = defaultChecked ? on : undefined;
            const field = pdf
              .getOrCreateForm()
              .createCheckbox("c", { onValue: "On", defaultChecked });

            page.drawField(field, firstBox);

            if (on === "Manual") {
              renameOnState(field, 0, on);
            }

            page.drawField(field, secondBox);

            if (checked) {
              field.check();
            } else {
              field.uncheck();
            }

            const loaded = await reload(pdf);
            const box = loaded.getForm()!.getCheckbox("c")!;

            expect(box).not.toBe(field);
            expectCheckbox(box, on, checked ? on : "Off", reset, 2);
            box.uncheck();
            expectCheckbox(box, on, "Off", reset, 2);
            box.check();
            expectCheckbox(box, on, on, reset, 2);
            box.uncheck();
            expectCheckbox(box, on, "Off", reset, 2);
          },
        );
      }
    });

    for (const defaultChecked of [true, false]) {
      it.each([
        ["A#00B", "A#2300B"],
        ["A B/#", "A#20B#2F#23"],
        ["Café", "Caf#C3#A9"],
        ["\u{1f600}", "#F0#9F#98#80"],
        ["\ufffd", "#EF#BF#BD"],
      ])("round-trips %s with defaultChecked=" + defaultChecked, async (onValue, escaped) => {
        const pdf = PDF.create();
        const page = pdf.addPage();
        const field = pdf.getOrCreateForm().createCheckbox("c", { onValue, defaultChecked });
        const reset = defaultChecked ? onValue : undefined;

        page.drawField(field, firstBox);
        const bytes = await pdf.save();
        const raw = new TextDecoder().decode(bytes);

        expect(raw).toContain("/" + escaped + " ");

        if (defaultChecked) {
          expect(raw).toContain("/V /" + escaped);
          expect(raw).toContain("/DV /" + escaped);
          expect(raw).toContain("/AS /" + escaped);
        }

        const loaded = await PDF.load(bytes);
        const box = loaded.getForm()!.getCheckbox("c")!;

        expectCheckbox(box, onValue, reset ?? "Off", reset, 1);
        box.check();
        expectCheckbox(box, onValue, onValue, reset, 1);
        box.uncheck();
        expectCheckbox(box, onValue, "Off", reset, 1);
        box.setValue(onValue);
        expectCheckbox(box, onValue, onValue, reset, 1);
      });
    }
  });

  describe("highlightMode", () => {
    const rect = { x: 72, y: 640, width: 80, height: 22 };

    function drawFields(options: { highlightMode?: HighlightMode }) {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const style = { borderColor: grayscale(0), borderWidth: 1, backgroundColor: grayscale(0.8) };
      const choices = { ...style, options: ["A", "B"], defaultValue: "A" };

      const text = form.createTextField("text", { ...style, defaultValue: "Hello" });
      const checkbox = form.createCheckbox("checkbox", { ...style, defaultChecked: true });
      const radio = form.createRadioGroup("radio", choices);
      const dropdown = form.createDropdown("dropdown", choices);
      const listbox = form.createListbox("listbox", { ...choices, defaultValue: ["A"] });

      page.drawField(text, { ...rect, ...options });
      page.drawField(checkbox, { ...rect, ...options });
      page.drawField(radio, { ...rect, ...options, option: "A" });
      page.drawField(dropdown, { ...rect, ...options });
      page.drawField(listbox, { ...rect, ...options });

      return pdf;
    }

    function checkFields(pdf: PDF, control: PDF, expected?: string) {
      const fields = pdf.getForm()!.getFields();
      expect(fields).toHaveLength(5);

      for (const field of fields) {
        const original = control.getForm()!.getField(field.name)!;
        const [widget] = field.getWidgets();
        const [baseline] = original.getWidgets();

        expect(field.getDict().has("H")).toBe(false);
        expect(serializeObject(field.getDict())).toEqual(serializeObject(original.getDict()));
        expect(baseline.dict.has("H")).toBe(false);
        expect(widget.dict.has("H")).toBe(expected !== undefined);
        expect(widget.dict.getName("H")?.value).toBe(expected);

        // Compare the entire widget except /H, then follow the normal appearance references.
        const dict = widget.dict.clone();
        dict.delete("H");
        expect(serializeObject(dict)).toEqual(serializeObject(baseline.dict));

        const ap = widget.dict.getDict("AP")!;
        expect(ap.has("D")).toBe(false);
        expect(ap.has("R")).toBe(false);

        const normal = ap.getDict("N");
        const states = normal ? Array.from(normal.keys(), key => key.value) : [undefined];

        for (const state of states) {
          expect(serializeObject(widget.getNormalAppearance(state)!)).toEqual(
            serializeObject(baseline.getNormalAppearance(state)!),
          );
        }
      }
    }

    it.each([
      ["None", "N"],
      ["Invert", "I"],
      ["Outline", "O"],
      ["Push", "P"],
    ] as const)("maps %s to /H /%s on each field type", async (highlightMode, name) => {
      const pdf = drawFields({ highlightMode });
      const control = drawFields({});

      checkFields(pdf, control, name);
      checkFields(await PDF.load(await pdf.save()), await PDF.load(await control.save()), name);
    });

    it("omits /H when highlightMode is absent or undefined", async () => {
      const omitted = drawFields({});
      const explicit = drawFields({ highlightMode: undefined });

      checkFields(explicit, omitted);
      checkFields(await PDF.load(await explicit.save()), await PDF.load(await omitted.save()));
    });

    it("keeps each radio widget's mode independent", async () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const radio = pdf.getOrCreateForm().createRadioGroup("plan", { options: ["A", "B", "C"] });

      page.drawField(radio, { ...rect, option: "A", highlightMode: "None" });
      page.drawField(radio, { ...rect, y: 600, option: "B", highlightMode: "Push" });
      page.drawField(radio, { ...rect, y: 560, option: "C" });

      function check(group: FormField) {
        const [a, b, c] = group.getWidgets();
        expect(a.dict.getName("H")?.value).toBe("N");
        expect(b.dict.getName("H")?.value).toBe("P");
        expect(c.dict.has("H")).toBe(false);
      }

      check(radio);
      const reloaded = await PDF.load(await pdf.save());
      check(reloaded.getForm()!.getRadioGroup("plan")!);
    });

    it("preserves all existing widgets on a loaded push button", async () => {
      const bytes = await loadFixture("issues", "form-filling/5e_character_sheet.pdf");
      const pdf = await PDF.load(bytes);
      const button = pdf.getForm()!.getButton("CHARACTER IMAGE")!;
      const originals = button.getWidgets().map(widget => serializeObject(widget.dict));
      expect(originals).toHaveLength(3);

      pdf.getPage(0)!.drawField(button, { ...rect, highlightMode: "Outline" });

      function check(field: FormField) {
        const widgets = field.getWidgets();
        expect(widgets).toHaveLength(4);
        expect(widgets.slice(0, 3).map(widget => serializeObject(widget.dict))).toEqual(originals);
        expect(widgets[3].dict.getName("H")?.value).toBe("O");
      }

      check(button);
      // A full rewrite renumbers references in the original widget dictionaries.
      const reloaded = await PDF.load(await pdf.save({ incremental: true }));
      check(reloaded.getForm()!.getButton("CHARACTER IMAGE")!);
    });

    function snapshot(pdf: PDF, field: FormField) {
      const { registry } = pdf.context;

      return {
        widgets: field.getWidgets().map(widget => serializeObject(widget.dict)),
        kids: field.getDict().getArray("Kids")?.toArray(),
        annots: pdf.getPage(0)!.dict.getArray("Annots")?.toArray(),
        next: registry.nextObjectNumber,
        registered: [...registry.getNewObjects().keys()],
      };
    }

    it("rejects invalid modes without changing the page, field or registry", () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const text = form.createTextField("text");
      const radio = form.createRadioGroup("plan", { options: ["A", "B"] });
      const error = expect.objectContaining({
        constructor: TypeError,
        message: expect.stringMatching(/highlightMode.*None.*Invert.*Outline.*Push/),
      });

      const invalid = { ...rect, highlightMode: "none" } as const;
      const before = snapshot(pdf, text);
      // @ts-expect-error A predeclared options object must use an exact HighlightMode literal.
      expect(() => page.drawField(text, invalid)).toThrow('got "none"');
      expect(snapshot(pdf, text)).toEqual(before);
      page.drawField(text, { ...rect, highlightMode: "Invert" });

      page.drawField(radio, { ...rect, option: "A" });
      const populated = snapshot(pdf, radio);

      for (const highlightMode of ["none", "", "T", "toString", null, ["Push"], Symbol("Push")]) {
        // @ts-expect-error JavaScript callers can supply values outside HighlightMode.
        expect(() => page.drawField(radio, { ...rect, option: "B", highlightMode })).toThrow(error);
        expect(snapshot(pdf, radio)).toEqual(populated);
      }

      const placement = { ...rect, option: "B", highlightMode: "Push" };
      // @ts-expect-error The valid spelling widens to string on a mutable object.
      page.drawField(radio, placement);
      expect(radio.getWidgets()).toHaveLength(2);
    });

    it("checks the radio choice before the highlight mode", () => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const radio = pdf.getOrCreateForm().createRadioGroup("plan", { options: ["A"] });
      const invalid = { ...rect, highlightMode: "none" } as const;
      const before = snapshot(pdf, radio);

      // @ts-expect-error TypeScript rejects the mode. At runtime the radio choice error must come first.
      expect(() => page.drawField(radio, invalid)).toThrow("requires option parameter");
      // @ts-expect-error TypeScript rejects the mode. At runtime the radio choice error must come first.
      expect(() => page.drawField(radio, { ...invalid, option: "B" })).toThrow("Invalid option");
      expect(snapshot(pdf, radio)).toEqual(before);
    });

    it("checks field registration before the highlight mode", async () => {
      const source = PDF.create();
      source.addPage();
      const direct = PdfDict.of({ FT: PdfName.of("Tx"), T: PdfString.fromString("direct") });
      source.getCatalog().set("AcroForm", PdfDict.of({ Fields: PdfArray.of(direct) }));

      const pdf = await PDF.load(await source.save());
      const field = pdf.getForm()!.getTextField("direct")!;
      expect(field.getRef()).toBeNull();
      const before = snapshot(pdf, field);

      // @ts-expect-error The mode is invalid even if the field were registered.
      expect(() => pdf.getPage(0)!.drawField(field, { ...rect, highlightMode: "none" })).toThrow(
        "Field must be registered",
      );
      expect(snapshot(pdf, field)).toEqual(before);
    });
  });

  describe.each(["Łukasz", "Lukasz"])("Helvetica layout for %s", name => {
    function appearance(options: {
      alignment: "center" | "right" | "left";
      fontSize: number;
      width: number;
      height: number;
      multiline?: boolean;
    }): string {
      const { alignment, fontSize, width, height, multiline = false } = options;
      const pdf = PDF.create();
      const page = pdf.addPage({ size: "letter" });
      const form = pdf.getOrCreateForm();
      const acroForm = form.acroForm();
      const fonts = acroForm.getDefaultResources()!.getDict("Font")!;

      fonts.set("Helv", pdf.register(type1Font("Helvetica", helveticaDifferences)));
      acroForm.clearCache();

      const field = form.createTextField("name", {
        defaultValue: multiline ? `${name} A` : name,
        alignment,
        fontSize,
        multiline,
      });

      page.drawField(field, { x: 100, y: 700, width, height });

      const stream = field.getWidgets()[0].getNormalAppearance()!;

      return new TextDecoder().decode(stream.getDecodedData());
    }

    it("centers text using glyph advances", () => {
      const text = appearance({ alignment: "center", fontSize: 12, width: 100, height: 28 });

      expect(Number(text.match(/([\d.]+) [\d.]+ Td/)?.[1])).toBeCloseTo(30.992, 3);
    });

    it("right-aligns text using glyph advances", () => {
      const text = appearance({ alignment: "right", fontSize: 12, width: 100, height: 28 });

      expect(Number(text.match(/([\d.]+) [\d.]+ Td/)?.[1])).toBeCloseTo(59.984, 3);
    });

    it("automatically sizes text to fit the field", () => {
      const text = appearance({ alignment: "center", fontSize: 0, width: 48, height: 28 });

      expect(Number(text.match(/([\d.]+) Tf/)?.[1])).toBe(13.8);
    });

    it("wraps the last word onto a second line", () => {
      const text = appearance({
        alignment: "left",
        fontSize: 12,
        width: 52,
        height: 60,
        multiline: true,
      });

      expect(text.match(/\bTj\b/g)).toHaveLength(2);
    });
  });

  it("places a text field on a page", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const field = form.createTextField("name", {
      defaultValue: "John",
    });

    page!.drawField(field, {
      x: 100,
      y: 700,
      width: 200,
      height: 24,
    });

    // Field should now have one widget
    const widgets = field.getWidgets();
    expect(widgets).toHaveLength(1);
    expect(widgets[0].width).toBe(200);
    expect(widgets[0].height).toBe(24);
  });

  it("places multiple widgets for same field", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page1 = pdf.getPage(0);
    const page2 = pdf.getPage(1);

    const field = form.createTextField("name");

    page1!.drawField(field, { x: 100, y: 700, width: 200, height: 24 });
    page2!.drawField(field, { x: 50, y: 500, width: 300, height: 30 });

    const widgets = field.getWidgets();
    expect(widgets).toHaveLength(2);
  });

  it("requires option for radio groups", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const radioField = form.createRadioGroup("payment", {
      options: ["Credit", "PayPal"],
    });

    expect(() => page!.drawField(radioField, { x: 100, y: 700, width: 16, height: 16 })).toThrow(
      "requires option parameter",
    );
  });

  it("places radio widgets with option", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const radioField = form.createRadioGroup("payment", {
      options: ["Credit", "PayPal"],
    });

    page!.drawField(radioField, {
      x: 100,
      y: 700,
      width: 16,
      height: 16,
      option: "Credit",
    });
    page!.drawField(radioField, {
      x: 100,
      y: 670,
      width: 16,
      height: 16,
      option: "PayPal",
    });

    const widgets = radioField.getWidgets();
    expect(widgets).toHaveLength(2);
  });

  async function reloadRadio(pdf: PDF): Promise<{ loaded: PDF; radio: RadioField }> {
    const loaded = await PDF.load(await pdf.save());

    return { loaded, radio: loaded.getForm()!.getRadioGroup("pick")! };
  }

  it("pairs radio exports with widgets in draw order and keeps the selected state", async () => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const group = pdf.getOrCreateForm().createRadioGroup("pick", {
      options: ["one", "two"],
      defaultValue: "one",
    });

    expect(group.getExportValues()).toEqual(["one", "two"]);
    page.drawField(group, { x: 40, y: 700, width: 24, height: 24, option: "two" });
    page.drawField(group, { x: 40, y: 670, width: 24, height: 24, option: "one" });

    function checkSelection(radio: RadioField): void {
      const widgets = radio.getWidgets();

      expect(radio.acroField().getArray("Kids")).toHaveLength(2);
      expect(widgets.map(w => w.getOnValue())).toEqual(["two", "one"]);
      expect(radio.acroField().getArray("Opt")).toHaveLength(2);
      expect(radio.getExportValues()).toEqual(["two", "one"]);
      expect(radio.getValue()).toBe("one");
      expect(widgets.map(w => w.appearanceState)).toEqual(["Off", "one"]);
    }

    checkSelection(group);
    const { radio } = await reloadRadio(pdf);
    checkSelection(radio);
  });

  it.each([
    { first: ["one"], next: "two", expected: ["one", "two"] },
    { first: ["two"], next: "one", expected: ["two", "one"] },
    { first: ["one", "one"], next: "two", expected: ["one", "one", "two"] },
  ])(
    "keeps pending radio options after drawing $first and reloading",
    async ({ first, next, expected }) => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const group = pdf.getOrCreateForm().createRadioGroup("pick", { options: ["one", "two"] });

      for (const [i, option] of first.entries()) {
        page.drawField(group, { x: 40, y: 700 - i * 30, width: 24, height: 24, option });
      }

      expect(group.getExportValues()).toEqual(expected);

      const { loaded, radio } = await reloadRadio(pdf);
      expect(radio.getExportValues()).toEqual(expected);
      loaded.getPage(0)!.drawField(radio, { x: 40, y: 640, width: 24, height: 24, option: next });
      expect(radio.getExportValues()).toEqual(expected);

      const { radio: complete } = await reloadRadio(loaded);
      expect(complete.getExportValues()).toEqual(expected);
      expect(complete.getWidgets().map(w => w.getOnValue())).toEqual(expected);
    },
  );

  it.each([
    { original: ["X", "X"], option: "X", expected: ["X", "X", "X"] },
    { original: [null, "X"], option: "X", expected: [null, "X", "X"] },
    { original: ["one"], option: "one", expected: ["one"] },
    { original: ["a", "b", "c"], option: "a", expected: ["a", "b", "a", "c"] },
    { original: ["a", "b", "c", "d", "e"], option: "e", expected: ["a", "b", "e", "c", "d"] },
  ])(
    "preserves existing widget positions when extending radio exports $original",
    async ({ original, option, expected }) => {
      const pdf = PDF.create();
      const page = pdf.addPage();
      const group = pdf.getOrCreateForm().createRadioGroup("pick", { options: ["A", "B"] });
      page.drawField(group, { x: 40, y: 700, width: 24, height: 24, option: "A" });
      page.drawField(group, { x: 40, y: 670, width: 24, height: 24, option: "B" });
      const values = original.map(v => (v === null ? PdfNull.instance : PdfString.fromString(v)));
      group.acroField().set("Opt", new PdfArray(values));

      const { loaded, radio } = await reloadRadio(pdf);
      loaded.getPage(0)!.drawField(radio, { x: 40, y: 640, width: 24, height: 24, option });

      function checkPairs(field: RadioField): void {
        const opt = field.acroField().getArray("Opt")!.toArray();

        expect(opt.map(v => (v instanceof PdfString ? v.asString() : v))).toEqual(
          expected.map(v => v ?? PdfNull.instance),
        );
        expect(field.getWidgets().map(w => w.getOnValue())).toEqual(["A", "B", option]);
      }

      checkPairs(radio);
      const saved = await reloadRadio(loaded);
      checkPairs(saved.radio);
    },
  );

  it("extends a shared indirect radio export array only for the drawn field", async () => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const form = pdf.getOrCreateForm();
    const shared = pdf.register(PdfArray.of(PdfString.fromString("export")));

    for (const name of ["pick", "other"]) {
      const group = form.createRadioGroup(name, { options: ["A"] });
      page.drawField(group, {
        x: name === "pick" ? 40 : 80,
        y: 700,
        width: 24,
        height: 24,
        option: "A",
      });
      group.acroField().set("Opt", shared);
    }

    const bytes = await pdf.save();
    const loaded = await PDF.load(bytes);
    const radio = loaded.getForm()!.getRadioGroup("pick")!;
    loaded.getPage(0)!.drawField(radio, { x: 40, y: 670, width: 24, height: 24, option: "A" });

    function checkFields(doc: PDF): void {
      const fields = doc.getForm()!;
      const pick = fields.getRadioGroup("pick")!;
      const other = fields.getRadioGroup("other")!;

      expect(pick.getExportValues()).toEqual(["export", "A"]);
      expect(pick.acroField().getRef("Opt")).toBeDefined();
      expect(other.getExportValues()).toEqual(["export"]);
      expect(() =>
        doc.getPage(0)!.drawField(pick, { x: 40, y: 640, width: 24, height: 24, option: "export" }),
      ).toThrow("Invalid option");
    }

    checkFields(loaded);
    const incremental = await loaded.save({ incremental: true });
    expect(incremental.subarray(0, bytes.length)).toEqual(bytes);
    checkFields(await PDF.load(incremental));
  });

  it("moves a pending indirect export without duplicating it", async () => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const group = pdf.getOrCreateForm().createRadioGroup("pick", { options: ["A", "B"] });
    page.drawField(group, { x: 40, y: 700, width: 24, height: 24, option: "A" });
    const pending = pdf.register(PdfString.fromString("A"));
    group.acroField().getArray("Opt")!.push(pending);

    const { loaded, radio } = await reloadRadio(pdf);
    loaded.getPage(0)!.drawField(radio, { x: 40, y: 640, width: 24, height: 24, option: "A" });

    function checkExports(doc: PDF, field: RadioField): void {
      const opt = field.acroField().getArray("Opt")!;

      expect(opt).toHaveLength(3);
      expect(opt.at(0)).toEqual(PdfString.fromString("A"));
      expect(opt.at(1)?.type).toBe("ref");
      expect(opt.at(1, ref => doc.getObject(ref))).toEqual(PdfString.fromString("A"));
      expect(opt.at(2)).toEqual(PdfString.fromString("B"));
    }

    checkExports(loaded, radio);
    const saved = await reloadRadio(loaded);
    checkExports(saved.loaded, saved.radio);
  });

  it("preserves a merged radio widget's export when adding a child", async () => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const group = pdf.getOrCreateForm().createRadioGroup("pick", { options: ["A"] });
    page.drawField(group, { x: 40, y: 700, width: 24, height: 24, option: "A" });

    const field = group.acroField();
    const widget = group.getWidgets()[0].dict;

    for (const [key, value] of widget) {
      if (key.value !== "Parent") {
        field.set(key, value);
      }
    }

    field.delete("Kids");
    field.set("Opt", pdf.register(PdfArray.of(PdfString.fromString("export"))));
    page.dict.getArray("Annots")!.set(0, group.getRef()!);

    const { loaded, radio } = await reloadRadio(pdf);
    expect(radio.getOptions()).toEqual(["A"]);
    loaded.getPage(0)!.drawField(radio, { x: 40, y: 640, width: 24, height: 24, option: "A" });
    expect(radio.getExportValues()).toEqual(["export"]);

    const saved = await reloadRadio(loaded);
    expect(saved.radio.getExportValues()).toEqual(["export"]);
  });

  it("counts unreadable kids when positioning a new radio export", async () => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const group = pdf.getOrCreateForm().createRadioGroup("pick", { options: ["one", "two"] });
    page.drawField(group, { x: 40, y: 700, width: 24, height: 24, option: "one" });
    group.acroField().getArray("Kids")!.push(PdfNull.instance);

    const { loaded, radio } = await reloadRadio(pdf);
    expect(radio.getWidgets()).toHaveLength(1);
    loaded.getPage(0)!.drawField(radio, { x: 40, y: 640, width: 24, height: 24, option: "one" });
    expect(radio.getExportValues()).toEqual(["one", "two", "one"]);

    const saved = await reloadRadio(loaded);
    expect(saved.radio.getExportValues()).toEqual(["one", "two", "one"]);
  });

  it("leaves Opt absent when drawing a radio group without exports", async () => {
    const pdf = PDF.create();
    pdf.addPage();
    const group = pdf.getOrCreateForm().createRadioGroup("pick", { options: ["one"] });
    group.acroField().delete("Opt");

    const { loaded, radio } = await reloadRadio(pdf);
    loaded.getPage(0)!.drawField(radio, { x: 40, y: 700, width: 24, height: 24, option: "two" });
    expect(radio.acroField().has("Opt")).toBe(false);

    const { radio: complete } = await reloadRadio(loaded);
    expect(complete.acroField().has("Opt")).toBe(false);
    expect(complete.getOptions()).toEqual(["two"]);
  });

  it("validates radio option value", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const radioField = form.createRadioGroup("payment", {
      options: ["Credit", "PayPal"],
    });

    expect(() =>
      page!.drawField(radioField, {
        x: 100,
        y: 700,
        width: 16,
        height: 16,
        option: "InvalidOption",
      }),
    ).toThrow("Invalid option");

    expect(radioField.getExportValues()).toEqual(["Credit", "PayPal"]);
    expect(radioField.acroField().getArray("Kids")).toHaveLength(0);

    const saved = await PDF.load(await pdf.save());
    const loaded = saved.getForm()!.getRadioGroup("payment")!;
    expect(loaded.getExportValues()).toEqual(["Credit", "PayPal"]);
    expect(loaded.getWidgets()).toHaveLength(0);
  });

  it("saves PDF with created fields", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const nameField = form.createTextField("name", {
      defaultValue: "Test User",
    });
    page!.drawField(nameField, { x: 100, y: 700, width: 200, height: 24 });

    const checkbox = form.createCheckbox("agree", { defaultChecked: true });
    page!.drawField(checkbox, { x: 100, y: 650, width: 18, height: 18 });

    // Save and reload
    const bytes = await pdf.save();
    const pdf2 = await PDF.load(bytes);
    const form2 = pdf2.getForm();

    expect(form2).not.toBeNull();
    expect(form2!.fieldCount).toBe(2);

    const nameField2 = form2!.getTextField("name");
    expect(nameField2).toBeDefined();
    expect(nameField2!.getValue()).toBe("Test User");

    const checkbox2 = form2!.getCheckbox("agree");
    expect(checkbox2).toBeDefined();
    expect(checkbox2!.isChecked()).toBe(true);
  });

  it("draws a field with no font options in the form's /Helv at auto size", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();

    const field = form.createTextField("name", { defaultValue: "Hello World" });
    pdf.getPage(0)!.drawField(field, { x: 100, y: 700, width: 200, height: 24 });

    expect(getDrawnFont(pdf, field)).toEqual({ tf: "/Helv 14 Tf", baseFont: "Helvetica" });
  });

  it("draws a field with no font options in a loaded form's own font when /DR has no /Helv", async () => {
    const source = PDF.create();
    source.addPage({ size: "letter" });

    const timesRoman = PdfDict.of({
      Type: PdfName.of("Font"),
      Subtype: PdfName.of("Type1"),
      BaseFont: PdfName.of("Times-Roman"),
    });

    source
      .getOrCreateForm()
      .acroForm()
      .getDict()
      .set("DR", PdfDict.of({ Font: PdfDict.of({ TiRo: timesRoman }) }));

    const pdf = await PDF.load(await source.save());
    const form = pdf.getForm()!;

    const field = form.createTextField("name", { defaultValue: "Hello World" });
    pdf.getPage(0)!.drawField(field, { x: 100, y: 700, width: 200, height: 24 });

    expect(getDrawnFont(pdf, field)).toEqual({ tf: "/TiRo 14 Tf", baseFont: "Times-Roman" });
  });
});

describe("removeField", () => {
  it("removes a field by instance", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const field = form.createTextField("name");
    page!.drawField(field, { x: 100, y: 700, width: 200, height: 24 });

    expect(form.hasField("name")).toBe(true);
    expect(form.fieldCount).toBe(1);

    const removed = form.removeField(field);

    expect(removed).toBe(true);
    expect(form.hasField("name")).toBe(false);
    expect(form.fieldCount).toBe(0);
    expect(form.getField("name")).toBeUndefined();
  });

  it("removes a field by name", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    form.createTextField("email");
    page!.drawField(form.getTextField("email")!, { x: 100, y: 700, width: 200, height: 24 });

    const removed = form.removeField("email");

    expect(removed).toBe(true);
    expect(form.hasField("email")).toBe(false);
  });

  it("returns false for non-existent field", async () => {
    const pdf = PDF.create();
    const form = pdf.getOrCreateForm();

    const removed = form.removeField("nonexistent");

    expect(removed).toBe(false);
  });

  it("removes widget annotations from page", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const field = form.createTextField("name");
    page!.drawField(field, { x: 100, y: 700, width: 200, height: 24 });

    // Verify widget was added
    expect(field.getWidgets()).toHaveLength(1);

    form.removeField(field);

    // After removal, the page should not have form field annotations
    // We can verify by saving and reloading
    const bytes = await pdf.save();
    const pdf2 = await PDF.load(bytes);
    const form2 = pdf2.getForm();

    // Form should exist but be empty
    if (form2) {
      expect(form2.fieldCount).toBe(0);
    }
  });

  it("removes field with multiple widgets across pages", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page1 = pdf.getPage(0);
    const page2 = pdf.getPage(1);

    const field = form.createTextField("sharedField");
    page1!.drawField(field, { x: 100, y: 700, width: 200, height: 24 });
    page2!.drawField(field, { x: 50, y: 500, width: 300, height: 30 });

    expect(field.getWidgets()).toHaveLength(2);

    form.removeField(field);

    expect(form.hasField("sharedField")).toBe(false);
    expect(form.fieldCount).toBe(0);
  });

  it("allows creating a new field with the same name after removal", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    const field1 = form.createTextField("name", { defaultValue: "First" });
    page!.drawField(field1, { x: 100, y: 700, width: 200, height: 24 });

    form.removeField(field1);

    // Should be able to create a new field with the same name
    const field2 = form.createTextField("name", { defaultValue: "Second" });
    page!.drawField(field2, { x: 100, y: 700, width: 200, height: 24 });

    expect(form.hasField("name")).toBe(true);
    expect(form.getTextField("name")?.getValue()).toBe("Second");
  });

  it("removes existing field from loaded PDF", async () => {
    const bytes = await loadFixture("forms", "sample_form.pdf");
    const pdf = await PDF.load(bytes);
    const form = pdf.getForm();

    const initialCount = form!.fieldCount;
    const fieldToRemove = form!.getFields()[0];
    const fieldName = fieldToRemove.name;

    const removed = form!.removeField(fieldToRemove);

    expect(removed).toBe(true);
    expect(form!.hasField(fieldName)).toBe(false);
    expect(form!.fieldCount).toBe(initialCount - 1);
  });

  it("persists removal through save/load cycle", async () => {
    const pdf = PDF.create();
    pdf.addPage({ size: "letter" });
    const form = pdf.getOrCreateForm();
    const page = pdf.getPage(0);

    form.createTextField("keep");
    form.createTextField("remove");
    page!.drawField(form.getTextField("keep")!, { x: 100, y: 700, width: 200, height: 24 });
    page!.drawField(form.getTextField("remove")!, { x: 100, y: 650, width: 200, height: 24 });

    form.removeField("remove");

    const bytes = await pdf.save();
    const pdf2 = await PDF.load(bytes);
    const form2 = pdf2.getForm();

    expect(form2).not.toBeNull();
    expect(form2!.fieldCount).toBe(1);
    expect(form2!.hasField("keep")).toBe(true);
    expect(form2!.hasField("remove")).toBe(false);
  });
});
