/**
 * Checkbox field (single or group).
 *
 * ISO 32000-2:2020 (Errata Collection 3), §12.7.5.2.3 and §12.5.5, Table 170.
 */

import type { ObjectRegistry } from "#src/document/object-registry";
import type { PdfDict } from "#src/objects/pdf-dict";
import { PdfName } from "#src/objects/pdf-name";
import type { PdfRef } from "#src/objects/pdf-ref";

import { TerminalField } from "./base";
import type { AcroFormLike } from "./types";

/**
 * Checkbox field (single or group).
 */
export class CheckboxField extends TerminalField {
  readonly type = "checkbox" as const;
  private readonly fallbackOnValue?: string;

  constructor(
    dict: PdfDict,
    ref: PdfRef | null,
    registry: ObjectRegistry,
    acroForm: AcroFormLike,
    name: string,
    onValue?: string,
  ) {
    super(dict, ref, registry, acroForm, name);
    this.fallbackOnValue = onValue ?? this.getUndrawnValue();
  }

  /**
   * Whether this checkbox is part of a group.
   * A group has multiple widgets with distinct on-values.
   */
  get isGroup(): boolean {
    const onValues = this.getOnValues();

    return onValues.length > 1;
  }

  /**
   * Get all "on" values from widgets.
   * Single checkbox: one value (e.g., "Yes")
   * Group: multiple values (e.g., "Option1", "Option2")
   */
  getOnValues(): string[] {
    const values = new Set<string>();

    for (const widget of this.getWidgets()) {
      const onValue = widget.getOnValue();

      if (onValue && onValue !== "Off") {
        values.add(onValue);
      }
    }

    return Array.from(values);
  }

  /**
   * Get the first on-state name from the widgets, including any edits.
   * Before drawing, use the creation name or a reloaded field's non-off value.
   */
  getOnValue(): string {
    return this.getOnValues()[0] ?? this.fallbackOnValue ?? "Yes";
  }

  private getUndrawnValue(): string | undefined {
    // Capture /V before uncheck() can replace it. A drawn field gets its name from its widgets.
    // Treat malformed or unresolved children as possibly drawn too.
    if (this.dict.has("Rect")) {
      return undefined;
    }

    if (
      this.dict.has("Kids") &&
      this.dict.getArray("Kids", this.registry.resolve.bind(this.registry))?.length !== 0
    ) {
      return undefined;
    }

    const value = this.getValue();

    return value && value !== "Off" ? value : undefined;
  }

  /**
   * Get current value.
   * Returns the on-value or "Off".
   */
  getValue(): string {
    const v = this.getInheritable("V");

    if (v instanceof PdfName) {
      return v.value;
    }

    return "Off";
  }

  /**
   * Restore the default and check every widget with that on-value.
   */
  override resetValue(): void {
    super.resetValue();

    const value = this.getValue();
    const widgets = this.getWidgets();

    // Keep the existing display if the default has no corresponding appearance.
    if (value !== "Off" && !widgets.some(widget => widget.getOnValue() === value)) {
      return;
    }

    for (const widget of widgets) {
      widget.setAppearanceState(widget.getOnValue() === value ? value : "Off");
    }
  }

  /**
   * Check if currently checked.
   */
  isChecked(): boolean {
    const value = this.getValue();

    return value !== "Off";
  }

  /**
   * Check the checkbox using its first widget on-value. Draw a widget first.
   */
  check(): void {
    this.setValue(this.getOnValue());
  }

  /**
   * Uncheck the checkbox (sets to "Off").
   */
  uncheck(): void {
    this.setValue("Off");
  }

  /**
   * Set the checkbox value.
   *
   * Before drawing the first widget, only "Off" is valid.
   *
   * @param value "Off" or one of the on-values
   * @throws {Error} if field is read-only or value is invalid
   */
  setValue(value: string): void {
    this.assertWritable();

    // Validate value
    if (value !== "Off" && !this.getOnValues().includes(value)) {
      throw new Error(`Invalid value "${value}" for checkbox "${this.name}"`);
    }

    // Set /V on field
    this.dict.set("V", PdfName.of(value));

    // Update /AS on each widget
    for (const widget of this.getWidgets()) {
      const widgetOnValue = widget.getOnValue();
      const state = widgetOnValue === value ? value : "Off";

      widget.setAppearanceState(state);
    }

    this.needsAppearanceUpdate = true;

    // Regenerate appearance immediately
    this.applyChange();
  }
}
