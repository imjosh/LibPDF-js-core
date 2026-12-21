import { PDF } from "#src/api/pdf";
import type { PDFForm } from "#src/api/pdf-form";
import type { ListBoxField } from "#src/document/forms/fields/choice-fields";
import { FieldFlags } from "#src/document/forms/fields/types";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfString } from "#src/objects/pdf-string";
import { describe, expect, it } from "vitest";

interface TestList {
  pdf: PDF;
  form: PDFForm;
  field: ListBoxField;
}

function createList(
  defaultValue?: string[],
  options = ["A", "B", "C"],
  multiSelect = true,
): TestList {
  const pdf = PDF.create();
  const form = pdf.getOrCreateForm();
  const field = form.createListbox("list", { options, defaultValue, multiSelect });

  pdf.addPage().drawField(field, { x: 0, y: 0, width: 100, height: 180 });

  return { pdf, form, field };
}

function strings(...values: string[]): PdfArray {
  return PdfArray.of(...values.map(value => PdfString.fromString(value)));
}

function createDuplicateList(): TestList {
  const list = createList();
  const options = PdfArray.of(
    strings("X", "First"),
    PdfString.fromString("B"),
    strings("X", "Third"),
  );

  list.field.acroField().set("Opt", options);

  return list;
}

// Match filled rectangles to text baselines. Td moves relative to the previous row.
function highlightedRows(field: ListBoxField): string[] {
  const stream = field.getWidgets()[0].getNormalAppearance()!;
  const content = new TextDecoder().decode(stream.getDecodedData());
  const fills = [...content.matchAll(/[\d.]+ ([-\d.]+) [\d.]+ ([\d.]+) re\s+f/g)];
  const highlighted: string[] = [];
  let y = 0;

  for (const [, dy, label] of content.matchAll(/([-\d.]+) Td\s+\(([^)]*)\) Tj/g)) {
    y += Number(dy);

    if (
      fills.some(([, bottom, height]) => y >= Number(bottom) && y < Number(bottom) + Number(height))
    ) {
      highlighted.push(label);
    }
  }

  expect(highlighted).toHaveLength(fills.length);

  return highlighted;
}

function expectSelection(
  field: ListBoxField,
  indices: number[] | undefined,
  values: string[],
  labels = values,
): void {
  const expected = indices && PdfArray.of(...indices.map(i => PdfNumber.of(i)));

  expect(field.acroField().get("I")).toEqual(expected);
  expect(field.getValue()).toEqual(values);
  expect(highlightedRows(field)).toEqual(labels);
}

async function checkBeforeAndAfterSave(
  pdf: PDF,
  check: (field: ListBoxField, document: PDF) => void,
): Promise<PDF> {
  check(pdf.getForm()!.getListBox("list")!, pdf);

  const loaded = await PDF.load(await pdf.save());

  check(loaded.getForm()!.getListBox("list")!, loaded);

  return loaded;
}

describe("ListBoxField", () => {
  describe.each(["resetValue", "resetAll"])("%s", method => {
    it.each([
      { defaults: ["A", "C"], indices: [0, 2] },
      { defaults: undefined, indices: undefined },
    ])("restores the selection with defaults $defaults", async ({ defaults, indices }) => {
      const { pdf, form, field } = createList(defaults);

      field.setValue(["B"]);
      expect(field.acroField().get("V")).toEqual(PdfString.fromString("B"));
      expectSelection(field, [1], ["B"]);

      if (method === "resetValue") {
        field.resetValue();
      } else {
        form.resetAll();
      }

      await checkBeforeAndAfterSave(pdf, list => {
        const value = defaults && strings(...defaults);

        expect(list.acroField().get("DV")).toEqual(value);
        expect(list.acroField().get("V")).toEqual(value);
        expectSelection(list, indices, defaults ?? []);
      });
    });
  });

  it("prefers an item name over a previously selected export value", async () => {
    const { pdf, field } = createList();

    field.acroField().set("Opt", PdfArray.of(strings("A", "B"), strings("B", "C")));
    field.acroField().set("DV", PdfString.fromString("B"));
    field.setValue(["B"]);
    expect(highlightedRows(field)).toEqual(["C"]);

    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(PdfString.fromString("B"));
      expectSelection(list, [0], ["A"], ["B"]);
    });
  });

  it("matches repeated defaults by name before using the remaining export match", async () => {
    const { pdf, field } = createList();

    field.acroField().set("Opt", PdfArray.of(strings("A", "B"), strings("B", "C")));
    field.acroField().set("DV", strings("B", "B"));
    field.setValue(["B"]);
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(strings("B", "B"));
      expectSelection(list, [0, 1], ["A", "B"], ["B", "C"]);
    });
  });

  it("does not displace a named default with an unrelated export", async () => {
    const { pdf, field } = createList();

    field.acroField().set("Opt", PdfArray.of(strings("X", "A"), strings("A", "Z")));
    field.acroField().set("DV", strings("X", "A"));
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("I")).toBeUndefined();
      expect(list.getValue()).toEqual(["X", "A"]);
    });
  });

  it("keeps the selected row when the default name alone is ambiguous", async () => {
    const { pdf, field } = createList();

    field.acroField().set("Opt", PdfArray.of(strings("X", "Same"), strings("Y", "Same")));
    field.acroField().set("DV", PdfString.fromString("Same"));
    field.setValue(["Y"]);
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expectSelection(list, [1], ["Y"], ["Same"]);
    });
  });

  it.each([{ defaults: ["A", "X"] }, { defaults: ["X", "A"] }])(
    "keeps both selected rows when $defaults can be matched to them",
    async ({ defaults }) => {
      const { pdf, field } = createList();
      const options = PdfArray.of(strings("X", "A"), strings("Y", "A"), strings("X", "B"));

      field.acroField().set("Opt", options);
      field.acroField().set("DV", strings(...defaults));
      field.acroField().set("I", PdfArray.of(PdfNumber.of(0), PdfNumber.of(1)));
      field.resetValue();

      await checkBeforeAndAfterSave(pdf, list => {
        expect(list.acroField().get("V")).toEqual(strings(...defaults));
        expectSelection(list, [0, 1], ["X", "Y"], ["A", "A"]);
      });
    },
  );

  it("reserves the only matching export when two rows have the same name", async () => {
    const { pdf, field } = createList();

    field.acroField().set("Opt", PdfArray.of(strings("X", "A"), strings("Y", "A")));
    field.acroField().set("DV", strings("A", "X"));
    field.setValue(["X"]);
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(strings("A", "X"));
      expectSelection(list, [0, 1], ["X", "Y"], ["A", "A"]);
    });
  });

  it("retains a later duplicate selected through an indirect index", async () => {
    const { pdf, field } = createDuplicateList();

    field.setValue(["X"]);
    field.acroField().set("I", PdfArray.of(pdf.register(PdfNumber.of(2))));
    field.acroField().set("DV", PdfString.fromString("X"));
    const loaded = await PDF.load(await pdf.save());
    const form = loaded.getForm()!;
    const selection = form.getListBox("list")!;

    selection.setFontSize(14);
    form.acroForm().updateAppearances({ forceRegenerate: true });
    expect(selection.getValue()).toEqual(["X"]);
    expect(highlightedRows(selection)).toEqual(["Third"]);

    selection.resetValue();
    await checkBeforeAndAfterSave(loaded, list => {
      expectSelection(list, [2], ["X"], ["Third"]);
    });
  });

  it("restores an inherited default while preserving a read-only appearance", async () => {
    const { pdf, field } = createList();
    const parent = PdfDict.of({ DV: PdfString.fromString("A") });

    field.setValue(["B"]);
    field.acroField().set("Parent", pdf.register(parent));
    field.acroField().set("Ff", PdfNumber.of(field.flags | FieldFlags.READ_ONLY));
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("DV")).toBeUndefined();
      expect(list.acroField().get("V")).toEqual(PdfString.fromString("A"));
      expectSelection(list, [0], ["A"], ["B"]);
    });
  });

  it("resets single selection without writing indices", async () => {
    const { pdf, field } = createList(["A"], ["A", "B"], false);

    field.setValue(["B"]);
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(PdfString.fromString("A"));
      expectSelection(list, undefined, ["A"]);
    });
  });

  it("resolves indirect options, pairs and default array entries without shifting indices", async () => {
    const { pdf, field } = createList();
    const first = pdf.register(PdfString.fromString("A"));
    const third = pdf.register(PdfString.fromString("Third"));
    const pair = pdf.register(PdfArray.of(pdf.register(PdfString.fromString("X")), third));

    field.setValue(["B"]);
    field.acroField().set("Opt", PdfArray.of(first, PdfString.fromString("B"), pair));
    field.acroField().set("DV", pdf.register(PdfArray.of(third, PdfString.fromString("B"))));
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expectSelection(list, [1, 2], ["B", "X"], ["B", "Third"]);
    });
  });

  it("avoids shifted indices when the option array contains an invalid row", async () => {
    const { pdf, field } = createList(["C"]);

    field.setValue(["B"]);
    field
      .acroField()
      .set(
        "Opt",
        PdfArray.of(PdfNumber.of(123), PdfString.fromString("B"), PdfString.fromString("C")),
      );
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(PdfString.fromString("C"));
      expectSelection(list, undefined, ["C"]);
    });
  });

  it.each([PdfName.of("C"), PdfNumber.of(2)])("tolerates a non-string default %s", async value => {
    const { pdf, field } = createList();

    field.setValue(["B"]);
    field.acroField().set("DV", value);
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(value);
      expectSelection(list, undefined, value instanceof PdfName ? ["C"] : []);
    });
  });

  it("drops stale indices when only part of the default matches", async () => {
    const { pdf, field } = createList();
    const defaults = PdfArray.of(
      PdfString.fromString("A"),
      pdf.register(PdfString.fromString("missing")),
    );

    field.acroField().set("DV", defaults);
    field.setValue(["B"]);
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, (list, document) => {
      for (const key of ["V", "DV"]) {
        const values = list.acroField().getArray(key)!;

        expect(values.length).toBe(2);
        expect(values.at(0)).toEqual(PdfString.fromString("A"));
        expect(values.at(1, ref => document.context.registry.resolve(ref))).toEqual(
          PdfString.fromString("missing"),
        );
      }
      expectSelection(list, undefined, ["A", "missing"], ["A"]);
    });
  });

  it.each([
    { defaults: ["X"], previous: 1, rows: [0], labels: ["First"] },
    { defaults: ["X"], previous: 2, rows: [2], labels: ["Third"] },
    { defaults: ["X", "X"], previous: 1, rows: [0, 2], labels: ["First", "Third"] },
    { defaults: ["X", "First"], previous: 0, rows: [0, 2], labels: ["First", "Third"] },
  ])(
    "matches $defaults after selecting row $previous",
    async ({ defaults, previous, rows, labels }) => {
      const { pdf, field } = createDuplicateList();
      const value = strings(...defaults);
      const exports = rows.map(() => "X");

      field.setValue([previous === 1 ? "B" : "X"]);
      field.acroField().set("I", PdfArray.of(PdfNumber.of(previous)));
      field.acroField().set("DV", value);
      field.resetValue();

      await checkBeforeAndAfterSave(pdf, list => {
        expect(list.acroField().get("V")).toEqual(value);
        expectSelection(list, rows, exports, labels);
      });
    },
  );

  it("restores a later row by name even when its export value is shared", async () => {
    const { pdf, field } = createDuplicateList();

    field.setValue(["X"]);
    field.acroField().set("DV", PdfString.fromString("Third"));
    field.resetValue();

    const loaded = await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(PdfString.fromString("Third"));
      expectSelection(list, [2], ["X"], ["Third"]);
    });

    const form = loaded.getForm()!;
    const list = form.getListBox("list")!;
    const widget = list.getWidgets()[0];
    const previous = widget.getNormalAppearance();

    list.setFontSize(14);
    form.acroForm().updateAppearances({ forceRegenerate: true });
    expect(widget.getNormalAppearance()).not.toBe(previous);
    expect(highlightedRows(list)).toEqual(["Third"]);
  });

  it("highlights only the indexed row when setting a shared export value", async () => {
    const { pdf, field } = createDuplicateList();

    field.setValue(["X"]);

    await checkBeforeAndAfterSave(pdf, list => {
      expect(list.acroField().get("V")).toEqual(PdfString.fromString("X"));
      expectSelection(list, [0], ["X"], ["First"]);
    });
  });

  it("sorts indices numerically without reordering the default value", async () => {
    const { pdf, field } = createList(["K", "C"], "ABCDEFGHIJK".split(""));

    field.setValue(["B"]);
    field.resetValue();

    await checkBeforeAndAfterSave(pdf, list => {
      const defaults = strings("K", "C");

      expect(list.acroField().get("DV")).toEqual(defaults);
      expect(list.acroField().get("V")).toEqual(defaults);
      expectSelection(list, [2, 10], ["C", "K"]);
    });
  });
});
