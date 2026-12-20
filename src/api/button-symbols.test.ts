import type { WidgetAnnotation } from "#src/document/forms/widget-annotation";
import { grayscale } from "#src/helpers/colors";
import { degrees } from "#src/helpers/rotations";
import { PdfName } from "#src/objects/pdf-name";
import { describe, expect, it } from "vitest";

import { PDF } from "./pdf";

const position = { x: 10, y: 20, width: 8, height: 8 };
const style = { borderColor: grayscale(0.4), backgroundColor: grayscale(0.2), rotate: degrees(90) };
const frame = "q 0.2 g 0 0 8 8 re f Q q 0.4 G 1 w 0.5 0.5 7 7 re S Q";
const check = "q BT /ZaDb 5.6 Tf 0 g 1.2 2.04 Td (4) Tj ET Q";
const square = "q BT /ZaDb 5.6 Tf 0 g 1.8692 2.04 Td (n) Tj ET Q";
const dot = "q BT /ZaDb 4.8 Tf 0 g 1.6 2.32 Td (l) Tj ET Q";
const cross = "q 0 G 0.8 w 1.9 1.9 m 6.1 6.1 l 1.9 6.1 m 6.1 1.9 l S Q";

function drawing(widget: WidgetAnnotation, state: string) {
  const stream = widget.getNormalAppearance(state)!;
  const content = new TextDecoder().decode(stream.getDecodedData()).trim().replace(/\s+/g, " ");
  const fonts = stream.getDict("Resources")!.getDict("Font");

  if (state === "Off" || !content.includes("BT")) {
    expect(content).not.toMatch(/\b(BT|ET|Tf|Tj|TJ|Td|Tm)\b/);
    expect(fonts).toBeUndefined();
  } else {
    const font = fonts!.getDict("ZaDb")!;

    expect(font.getName("Subtype")?.value).toBe("Type1");
    expect(font.getName("BaseFont")?.value).toBe("ZapfDingbats");
  }

  return content;
}

function expectWidget(widget: WidgetAnnotation, on: string, state: string, caption?: string) {
  const ap = widget.dict.getDict("AP")!;
  const normal = ap.getDict("N")!;

  expect([...ap.keys()].map(k => k.value)).toEqual(["N"]);
  expect([...normal.keys()].map(k => k.value).sort()).toEqual([on, "Off"].sort());
  expect(widget.appearanceState).toBe(state);
  expect(widget.dict.has("DA")).toBe(false);
  expect(widget.dict.getDict("MK")?.getString("CA")?.asString()).toBe(caption);
}

function expectStyled(widget: WidgetAnnotation, on: string, mark: string, caption?: string) {
  expectWidget(widget, on, on, caption);
  expect(widget.getAppearanceCharacteristics()).toMatchObject({
    backgroundColor: [0.2],
    borderColor: [0.4],
    rotation: 90,
  });
  expect(drawing(widget, on)).toBe(frame + " " + mark);

  const off = drawing(widget, "Off");

  if (mark === dot) {
    expect(off.startsWith(frame + " q 0 G 6.4 4 m ")).toBe(true);
    expect(off.match(/ c /g)).toHaveLength(4);
    expect(off.endsWith(" h S Q")).toBe(true);
    expect(off).not.toContain("BT");
  } else {
    expect(off).toBe(frame);
  }
}

async function reopen(pdf: PDF) {
  return (await PDF.load(await pdf.save())).getForm()!;
}

describe("createCheckbox and drawField", () => {
  it.each([
    [undefined, check, undefined],
    ["check", check, "4"],
    ["square", square, "n"],
    ["cross", cross, "8"],
  ] as const)("draws %s and keeps both states when toggled", async (symbol, mark, caption) => {
    const pdf = PDF.create();
    const box = pdf
      .getOrCreateForm()
      .createCheckbox("copy", { ...style, symbol, defaultChecked: true });

    pdf.addPage().drawField(box, position);

    const saved = (await reopen(pdf)).getCheckbox("copy")!;
    const [widget] = saved.getWidgets();

    expect(saved.acroField().has("DA")).toBe(false);
    expect(saved.acroField().getName("_Symbol")?.value).toBe(symbol);
    expect(saved.getValue()).toBe("Yes");
    expectStyled(widget, "Yes", mark, caption);

    saved.uncheck();
    expect(saved.getValue()).toBe("Off");
    expect(widget.appearanceState).toBe("Off");
    saved.check();
    expectStyled(widget, "Yes", mark, caption);
  });
});

describe("createRadioGroup and drawField", () => {
  it.each([
    [undefined, dot, undefined],
    ["circle", dot, "l"],
    ["check", check, "4"],
    ["cross", cross, "8"],
  ] as const)("draws %s for both options and keeps their states", async (symbol, mark, caption) => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const group = pdf.getOrCreateForm().createRadioGroup("contact", {
      ...style,
      symbol,
      options: ["email", "phone"],
      defaultValue: "email",
    });

    page.drawField(group, { ...position, option: "email" });
    page.drawField(group, { ...position, x: 40, option: "phone" });

    const saved = (await reopen(pdf)).getRadioGroup("contact")!;
    const [email, phone] = saved.getWidgets();

    expect(saved.acroField().has("DA")).toBe(false);
    expect(saved.acroField().getName("_Symbol")?.value).toBe(symbol);
    expect(saved.getValue()).toBe("email");
    expectStyled(email, "email", mark, caption);
    expectWidget(phone, "phone", "Off", caption);

    saved.setValue("phone");
    expect(saved.getValue()).toBe("phone");
    expect(email.appearanceState).toBe("Off");
    expectStyled(phone, "phone", mark, caption);
    saved.setValue(null);
    expect(saved.getValue()).toBeNull();
    expect(phone.appearanceState).toBe("Off");
  });
});

describe("invalid symbols", () => {
  it.each([
    ["checkbox", "circle", /check.*cross.*square/],
    ["checkbox", "tick", /check.*cross.*square/],
    ["checkbox", null, /check.*cross.*square/],
    ["radio", "square", /circle.*check.*cross/],
    ["radio", "tick", /circle.*check.*cross/],
    ["radio", "", /circle.*check.*cross/],
  ] as const)("rejects %s symbol %s before registration", (type, symbol, choices) => {
    const pdf = PDF.create();
    const form = pdf.getOrCreateForm();
    const next = pdf.context.registry.nextObjectNumber;
    const create = () => {
      if (type === "checkbox") {
        // @ts-expect-error Invalid caller input
        return form.createCheckbox("bad", { symbol });
      }

      // @ts-expect-error Invalid caller input
      return form.createRadioGroup("bad", { options: ["email"], symbol });
    };

    expect(create).toThrow(TypeError);
    expect(create).toThrow(choices);
    expect(pdf.context.registry.nextObjectNumber).toBe(next);
    expect(form.getField("bad")).toBeUndefined();
    expect(form.getFields()).toEqual([]);
    expect(form.acroForm().getDict().getArray("Fields")!.length).toBe(0);
  });
});

describe("cross geometry", () => {
  it.each([
    [9, 9, 1, true, "0.9 w 1.95 1.95 m 7.05 7.05 l 1.95 7.05 m 7.05 1.95 l"],
    [8, 8, 2, true, "0.8 w 2.4 2.4 m 5.6 5.6 l 2.4 5.6 m 5.6 2.4 l"],
    [5, 8, 1.75, true, "0.5 w 1.5 1.5 m 3.5 6.5 l 1.5 6.5 m 3.5 1.5 l"],
    [8, 5, 1.75, true, "0.5 w 1.5 1.5 m 6.5 3.5 l 1.5 3.5 m 6.5 1.5 l"],
    [9, 9, undefined, true, "0.9 w 1.95 1.95 m 7.05 7.05 l 1.95 7.05 m 7.05 1.95 l"],
    [9, 9, 2, false, "0.9 w 0.95 0.95 m 8.05 8.05 l 0.95 8.05 m 8.05 0.95 l"],
  ] as const)(
    "insets both diagonals on a %s by %s box with width %s and color %s",
    async (width, height, borderWidth, color, path) => {
      const pdf = PDF.create();
      const box = pdf.getOrCreateForm().createCheckbox("copy", {
        symbol: "cross",
        backgroundColor: grayscale(0),
        borderColor: color ? grayscale(0.4) : undefined,
        borderWidth,
      });

      pdf.addPage().drawField(box, { ...position, width, height });

      const [widget] = (await reopen(pdf)).getCheckbox("copy")!.getWidgets();
      const off = drawing(widget, "Off");

      expect(off).toContain(`0 g 0 0 ${width} ${height} re f`);
      expect(off.includes("0.4 G")).toBe(color);
      expect(drawing(widget, "Yes")).toBe(off + " q 0 G " + path + " S Q");
    },
  );

  it.each([
    [0, 0, 8],
    [0, 8, 0],
    [0, 0, 0],
    [0, 0.000001, 8],
    [0, 8, 0.000001],
    [0.000006, 0.000006, 8],
    [0.000006, 8, 0.000006],
    [0, 0.00001, 8],
    [0, 8, 0.00001],
  ])("omits collapsed diagonals at %s for %s by %s", async (origin, width, height) => {
    const pdf = PDF.create();
    const page = pdf.addPage();
    const form = pdf.getOrCreateForm();
    const rect = { x: origin, y: origin, width, height };

    page.drawField(
      form.createCheckbox("copy", { ...style, symbol: "cross", defaultChecked: true }),
      rect,
    );
    page.drawField(form.createRadioGroup("contact", { options: ["email"], symbol: "cross" }), {
      ...rect,
      option: "email",
    });

    const saved = await reopen(pdf);
    const [box] = saved.getCheckbox("copy")!.getWidgets();
    const [radio] = saved.getRadioGroup("contact")!.getWidgets();

    expectWidget(box, "Yes", "Yes", "8");
    expectWidget(radio, "email", "Off", "8");
    expect(drawing(box, "Off")).toMatch(/^q 0.2 g [\d .-]+ re f Q q 0.4 G 1 w [\d .-]+ re S Q$/);
    expect(drawing(box, "Yes")).toBe(drawing(box, "Off"));
    expect(drawing(radio, "Off")).toBe("");
    expect(drawing(radio, "email")).toBe("");
  });
});

describe.each(["reloadFields", "reopen"])("placement after %s", mode => {
  const largeCross = "q 0 G 1 w 1 1 m 9 9 l 1 9 m 9 1 l S Q";
  const largeCheck = "q BT /ZaDb 7 Tf 0 g 1.5 2.55 Td (4) Tj ET Q";
  const largeSquare = "q BT /ZaDb 7 Tf 0 g 2.3365 2.55 Td (n) Tj ET Q";
  const largeDot = "q BT /ZaDb 6 Tf 0 g 2 2.9 Td (l) Tj ET Q";

  it.each([
    ["cross", "check", "8", "4", largeCross, largeCheck],
    ["check", "circle", "4", "l", largeCheck, largeDot],
    ["square", "cross", "n", "8", largeSquare, largeCross],
    ["circle", "square", undefined, undefined, largeCheck, largeDot],
    ["unknown", "unknown", undefined, undefined, largeCheck, largeDot],
    [undefined, undefined, undefined, undefined, largeCheck, largeDot],
  ] as const)(
    "reads stored checkbox %s and radio %s without replacing older artwork",
    async (boxSymbol, radioSymbol, boxCaption, radioCaption, boxMark, radioMark) => {
      let pdf = PDF.create();
      const page = pdf.addPage();
      const form = pdf.getOrCreateForm();
      const box = form.createCheckbox("copy");
      const group = form.createRadioGroup("contact", { options: ["email", "phone"] });

      page.drawField(box, position);
      page.drawField(group, { ...position, y: 40, option: "email" });

      // Older files may have a symbol preference but only the default artwork.
      if (boxSymbol && radioSymbol) {
        box.acroField().set("_Symbol", PdfName.of(boxSymbol));
        group.acroField().set("_Symbol", PdfName.of(radioSymbol));
      }

      if (mode === "reloadFields") {
        form.reloadFields();
      } else {
        pdf = await PDF.load(await pdf.save());
      }

      const current = pdf.getForm()!;
      const copy = current.getCheckbox("copy")!;
      const contact = current.getRadioGroup("contact")!;
      const next = pdf.getPage(0)!;
      const larger = { ...position, x: 50, width: 10, height: 10 };

      next.drawField(copy, larger);
      next.drawField(contact, { ...larger, y: 40, option: "phone" });
      next.drawField(current.createCheckbox("other"), { ...position, y: 60 });
      copy.check();
      contact.setValue("phone");

      const saved = await reopen(pdf);
      const [first, second] = saved.getCheckbox("copy")!.getWidgets();
      const [email, phone] = saved.getRadioGroup("contact")!.getWidgets();

      expectWidget(first, "Yes", "Yes");
      expectWidget(second, "Yes", "Yes", boxCaption);
      expectWidget(email, "email", "Off");
      expectWidget(phone, "phone", "phone", radioCaption);
      expect(drawing(first, "Yes")).toBe(check);
      expect(drawing(first, "Off")).toBe("");
      expect(drawing(email, "email")).toBe(dot);
      expect(drawing(email, "Off")).toContain(" c ");
      expect(drawing(second, "Off")).toBe("");

      expect(drawing(second, "Yes")).toBe(boxMark);
      expect(drawing(phone, "phone")).toBe(radioMark);

      if (radioMark === largeDot) {
        expect(drawing(phone, "Off")).toContain(" c ");
      } else {
        expect(drawing(phone, "Off")).toBe("");
      }

      const [other] = saved.getCheckbox("other")!.getWidgets();

      expectWidget(other, "Yes", "Off");
      expect(drawing(other, "Yes")).toBe(check);
    },
  );

  it("preserves earlier captions without inferring a missing preference from them", async () => {
    let pdf = PDF.create();
    const page = pdf.addPage();
    const form = pdf.getOrCreateForm();
    const box = form.createCheckbox("copy", { symbol: "square" });
    const group = form.createRadioGroup("contact", {
      options: ["email", "phone"],
      symbol: "check",
    });

    page.drawField(box, position);
    page.drawField(group, { ...position, y: 40, option: "email" });
    box.acroField().delete("_Symbol");
    group.acroField().delete("_Symbol");

    if (mode === "reloadFields") {
      form.reloadFields();
    } else {
      pdf = await PDF.load(await pdf.save());
    }

    const current = pdf.getForm()!;
    const next = pdf.getPage(0)!;

    next.drawField(current.getCheckbox("copy")!, { ...position, x: 50 });
    next.drawField(current.getRadioGroup("contact")!, {
      ...position,
      x: 50,
      y: 40,
      option: "phone",
    });

    const saved = await reopen(pdf);
    const [first, second] = saved.getCheckbox("copy")!.getWidgets();
    const [email, phone] = saved.getRadioGroup("contact")!.getWidgets();

    expectWidget(first, "Yes", "Off", "n");
    expectWidget(second, "Yes", "Off");
    expectWidget(email, "email", "Off", "4");
    expectWidget(phone, "phone", "Off");
    expect(drawing(first, "Yes")).toBe(square);
    expect(drawing(second, "Yes")).toBe(check);
    expect(drawing(email, "email")).toBe(check);
    expect(drawing(phone, "phone")).toBe(dot);
  });
});

it("keeps complete states until forced regeneration restores the default marks", async () => {
  const pdf = PDF.create();
  const form = pdf.getOrCreateForm();
  const page = pdf.addPage();

  page.drawField(form.createCheckbox("copy", { symbol: "square" }), position);
  page.drawField(form.createRadioGroup("contact", { options: ["email"], symbol: "check" }), {
    ...position,
    y: 40,
    option: "email",
  });

  const saved = await reopen(pdf);
  const acroForm = saved.acroForm();
  const [box] = saved.getCheckbox("copy")!.getWidgets();
  const [radio] = saved.getRadioGroup("contact")!.getWidgets();

  acroForm.markAllNeedAppearanceUpdate();
  saved.updateAppearances();
  expect(drawing(box, "Yes")).toBe(square);
  expect(drawing(radio, "email")).toBe(check);
  expect(drawing(radio, "Off")).toBe("");

  acroForm.markAllNeedAppearanceUpdate();
  acroForm.updateAppearances({ forceRegenerate: true });
  expect(drawing(box, "Yes")).toBe(check);
  expect(drawing(radio, "email")).toBe(dot);
  expect(drawing(radio, "Off")).toContain(" c ");
});
