/**
 * Choice fields: Dropdown and ListBox.
 *
 * PDF Reference: Section 12.7.4.4 "Choice Fields"
 */

import type { RefResolver } from "#src/helpers/types";
import { PdfArray } from "#src/objects/pdf-array";
import { PdfName } from "#src/objects/pdf-name";
import { PdfNumber } from "#src/objects/pdf-number";
import { PdfString } from "#src/objects/pdf-string";

import { TerminalField } from "./base";
import { type ChoiceOption, FieldFlags } from "./types";

/**
 * Parse /Opt array for choice fields.
 */
function parseChoiceOptions(opt: PdfArray | undefined, resolve?: RefResolver): ChoiceOption[] {
  if (!opt) {
    return [];
  }

  const options: ChoiceOption[] = [];

  for (let i = 0; i < opt.length; i++) {
    const item = opt.at(i, resolve);

    if (item instanceof PdfArray && item.length >= 2) {
      // [exportValue, displayText] pair
      const exportVal = item.at(0, resolve);
      const displayVal = item.at(1, resolve);

      options.push({
        value:
          // oxlint-disable-next-line typescript/no-base-to-string
          exportVal instanceof PdfString ? exportVal.asString() : (exportVal?.toString() ?? ""),
        display:
          // oxlint-disable-next-line typescript/no-base-to-string
          displayVal instanceof PdfString ? displayVal.asString() : (displayVal?.toString() ?? ""),
      });
    } else if (item instanceof PdfString) {
      // Simple string - same value and display
      const text = item.asString();
      options.push({ value: text, display: text });
    } else if (item instanceof PdfName) {
      // Name as option
      const text = item.value;
      options.push({ value: text, display: text });
    }
  }

  return options;
}

/**
 * Dropdown (combo box) field.
 */
export class DropdownField extends TerminalField {
  readonly type = "dropdown" as const;

  /**
   * Whether user can type custom values.
   */
  get isEditable(): boolean {
    return (this.flags & FieldFlags.EDIT) !== 0;
  }

  /**
   * Whether options are sorted.
   */
  get isSorted(): boolean {
    return (this.flags & FieldFlags.SORT) !== 0;
  }

  /**
   * Whether to commit on selection change.
   */
  get commitOnSelChange(): boolean {
    return (this.flags & FieldFlags.COMMIT_ON_SEL_CHANGE) !== 0;
  }

  /**
   * Get available options.
   */
  getOptions(): ChoiceOption[] {
    return parseChoiceOptions(this.dict.getArray("Opt", this.registry.resolve.bind(this.registry)));
  }

  /**
   * Get current value.
   */
  getValue(): string {
    const v = this.getInheritable("V");

    if (!v) {
      return "";
    }

    if (v instanceof PdfString) {
      return v.asString();
    }

    if (v instanceof PdfName) {
      return v.value;
    }

    return "";
  }

  /**
   * Get default value.
   */
  getDefaultValue(): string {
    const dv = this.getInheritable("DV");

    if (!dv) {
      return "";
    }

    if (dv instanceof PdfString) {
      return dv.asString();
    }

    if (dv instanceof PdfName) {
      return dv.value;
    }

    return "";
  }

  /**
   * Set the dropdown value.
   *
   * This method is async because it regenerates the field's appearance
   * stream after setting the value.
   *
   * @param value The value to select
   * @throws {Error} if field is read-only or value is invalid (for non-editable dropdowns)
   */
  setValue(value: string): void {
    this.assertWritable();

    // Validate (unless editable)
    if (!this.isEditable) {
      const options = this.getOptions();

      if (!options.some(o => o.value === value)) {
        throw new Error(`Invalid value "${value}" for dropdown "${this.name}"`);
      }
    }

    this.dict.set("V", PdfString.fromString(value));
    this.needsAppearanceUpdate = true;

    // Regenerate appearance immediately
    this.applyChange();
  }
}

/** Read /I without losing the identity of rows that share an export value. */
export function readListBoxIndices(
  field: ListBoxField,
  resolve: RefResolver,
): number[] | undefined {
  const indices = field.acroField().getArray("I", resolve);

  if (!indices?.length) {
    return undefined;
  }

  const result: number[] = [];
  const resolveIndex = field.isMultiSelect ? resolve : undefined;

  for (let i = 0; i < indices.length; i++) {
    const index = indices.at(i, resolveIndex);

    if (index instanceof PdfNumber && index.isInteger()) {
      result.push(index.value);
    }
  }

  return result;
}

type MatchingRows = readonly number[];

// A row can match one default by name and another by export. Moving an earlier
// default to another of its rows can free a match, or keep a row that was
// selected before the reset.
function selectDefaultRow(
  candidates: MatchingRows,
  selected: Map<number, MatchingRows>,
  previous: ReadonlySet<number>,
): boolean {
  const pending = [candidates];
  const moves = new Map<MatchingRows, { index: number; replacement: MatchingRows }>();
  let free: { index: number; rows: MatchingRows } | undefined;

  for (const current of pending) {
    for (const index of current) {
      const occupant = selected.get(index);

      if (occupant !== undefined) {
        if (occupant !== candidates && !moves.has(occupant)) {
          moves.set(occupant, { index, replacement: current });
          pending.push(occupant);
        }

        continue;
      }

      if (!free || (previous.has(index) && !previous.has(free.index))) {
        free = { index, rows: current };
      }
    }
  }

  if (!free) {
    return false;
  }

  selected.set(free.index, free.rows);
  let move = moves.get(free.rows);

  while (move) {
    selected.set(move.index, move.replacement);
    move = moves.get(move.replacement);
  }

  return true;
}

/**
 * List box field.
 */
export class ListBoxField extends TerminalField {
  readonly type = "listbox" as const;

  /**
   * Whether multiple selection is allowed.
   */
  get isMultiSelect(): boolean {
    return (this.flags & FieldFlags.MULTI_SELECT) !== 0;
  }

  /**
   * Whether options are sorted.
   */
  get isSorted(): boolean {
    return (this.flags & FieldFlags.SORT) !== 0;
  }

  /**
   * Whether to commit on selection change.
   */
  get commitOnSelChange(): boolean {
    return (this.flags & FieldFlags.COMMIT_ON_SEL_CHANGE) !== 0;
  }

  /**
   * Get the top index (first visible option when scrolled).
   * The /TI entry specifies the index of the first option visible at the top.
   * Defaults to 0 (first option).
   */
  getTopIndex(): number {
    return this.dict.getNumber("TI")?.value ?? 0;
  }

  /**
   * Get available options.
   */
  getOptions(): ChoiceOption[] {
    const resolve = this.registry.resolve.bind(this.registry);

    return parseChoiceOptions(
      this.dict.getArray("Opt", resolve),
      this.isMultiSelect ? resolve : undefined,
    );
  }

  /**
   * Get selected values.
   * For multi-select, checks /I (indices) first, then /V.
   */
  getValue(): string[] {
    // /I (selection indices) takes precedence for multi-select
    const resolve = this.registry.resolve.bind(this.registry);
    const indices = readListBoxIndices(this, resolve);

    if (indices) {
      const options = this.getOptions();

      return indices.filter(i => i >= 0 && i < options.length).map(i => options[i].value);
    }

    // Fall back to /V
    const v = this.getInheritable("V");

    if (!v) {
      return [];
    }

    if (v instanceof PdfArray) {
      const result: string[] = [];
      const resolveValue = this.isMultiSelect ? resolve : undefined;

      for (let i = 0; i < v.length; i++) {
        const item = v.at(i, resolveValue);

        if (item instanceof PdfString) {
          result.push(item.asString());
        } else if (item instanceof PdfName) {
          result.push(item.value);
        }
      }

      return result;
    }

    if (v instanceof PdfString) {
      return [v.asString()];
    }

    if (v instanceof PdfName) {
      return [v.value];
    }

    return [];
  }

  override resetValue(): void {
    if (this.isMultiSelect) {
      this.setIndices(this.getDefaultIndices());
    }

    super.resetValue();
  }

  private setIndices(indices: number[]): void {
    if (indices.length === 0) {
      this.dict.delete("I");

      return;
    }

    this.dict.set("I", PdfArray.of(...indices.map(i => PdfNumber.of(i))));
  }

  private getDefaultIndices(): number[] {
    const dv = this.getInheritable("DV");

    if (!dv) {
      return [];
    }

    const resolve = this.registry.resolve.bind(this.registry);
    const opt = this.dict.getArray("Opt", resolve);
    const options = parseChoiceOptions(opt, resolve);

    // Skipping a malformed option shifts every subsequent row.
    if (options.length !== opt?.length) {
      return [];
    }

    const previous = new Set(readListBoxIndices(this, resolve));
    const byName = new Map<string, number[]>();
    const byExport = new Map<string, number[]>();

    // Prefer a selected row when the default alone cannot identify a duplicate.
    for (const index of new Set([...previous, ...options.keys()])) {
      const option = options[index];

      if (!option) {
        continue;
      }

      const named = byName.get(option.display) ?? [];
      const exported = byExport.get(option.value) ?? [];

      named.push(index);
      exported.push(index);
      byName.set(option.display, named);
      byExport.set(option.value, exported);
    }

    const selected = new Map<number, MatchingRows>();
    const occurrences = new Map<string, number>();
    const items = dv instanceof PdfArray ? dv : PdfArray.of(dv);

    for (let i = 0; i < items.length; i++) {
      const item = items.at(i, resolve);

      if (!(item instanceof PdfString)) {
        return [];
      }

      const text = item.asString();
      const count = (occurrences.get(text) ?? 0) + 1;
      const named = byName.get(text);

      occurrences.set(text, count);

      // Use exports only for occurrences without a corresponding item name.
      const candidates = named && count <= named.length ? named : byExport.get(text);

      // Partial indices would hide the rest of the restored /V from getValue().
      if (!candidates || !selectDefaultRow(candidates, selected, previous)) {
        return [];
      }
    }

    return [...selected.keys()].sort((a, b) => a - b);
  }

  /**
   * Set the selected values.
   *
   * This method is async because it regenerates the field's appearance
   * stream after setting the value.
   *
   * @param values Array of values to select
   * @throws {Error} if field is read-only, multiple selection not allowed, or values are invalid
   */
  setValue(values: string[]): void {
    this.assertWritable();

    if (!this.isMultiSelect && values.length > 1) {
      throw new Error(`Field "${this.name}" does not allow multiple selection`);
    }

    // Validate all values
    const options = this.getOptions();

    for (const v of values) {
      if (!options.some(o => o.value === v)) {
        throw new Error(`Invalid value "${v}" for listbox "${this.name}"`);
      }
    }

    // Set /V
    if (values.length === 0) {
      this.dict.delete("V");
    } else if (values.length === 1) {
      this.dict.set("V", PdfString.fromString(values[0]));
    } else {
      this.dict.set("V", PdfArray.of(...values.map(v => PdfString.fromString(v))));
    }

    // Set /I (indices) to stay in sync with /V.
    // For multi-select, /I stores the selected indices.
    // For single-select, clear /I so it doesn't shadow /V.
    if (this.isMultiSelect) {
      const indices = values
        .map(v => options.findIndex(o => o.value === v))
        .filter(i => i >= 0)
        .sort((a, b) => a - b);

      this.setIndices(indices);
    } else {
      this.dict.delete("I");
    }

    this.needsAppearanceUpdate = true;

    // Regenerate appearance immediately
    this.applyChange();
  }
}
