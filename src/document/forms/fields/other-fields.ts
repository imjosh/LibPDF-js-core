/**
 * Other field types: Signature, Button, and Unknown.
 *
 * PDF Reference: Section 12.7.4.5 "Signature Fields"
 * PDF Reference: Section 12.7.4.2 "Button Fields"
 */

import { PdfArray } from "#src/objects/pdf-array";
import { PdfDict } from "#src/objects/pdf-dict";
import type { PdfObject } from "#src/objects/pdf-object";
import { PdfRef } from "#src/objects/pdf-ref";

import { TerminalField } from "./base";

/**
 * Signature field.
 */
export class SignatureField extends TerminalField {
  readonly type = "signature" as const;

  /**
   * Check if field has been signed.
   */
  isSigned(): boolean {
    return this.dict.has("V");
  }

  /**
   * Whether this field or one of its ancestors holds a value. /V is inheritable
   * (ISO 32000-2 §12.7.4.1, Table 226), while isSigned() reads only this field.
   *
   * @internal
   */
  hasSignatureValue(): boolean {
    const visited = new Set<PdfDict>();
    let node: PdfObject | null | undefined = this.dict;

    while (node instanceof PdfDict && !visited.has(node)) {
      visited.add(node);
      const value = this.follow(node.get("V"));

      // A null entry counts as absent (ISO 32000-2 §7.3.9), so keep looking.
      if (value && value.type !== "null") {
        return true;
      }

      node = this.follow(node.get("Parent"));
    }

    return false;
  }

  /**
   * Whether the field dictionary holds a widget, merged or in /Kids. Unlike
   * getWidgets(), this does not use the cached list.
   *
   * @internal
   */
  hasWidget(): boolean {
    const kids = this.follow(this.dict.get("Kids"));

    return this.dict.has("Rect") || (kids instanceof PdfArray && kids.length > 0);
  }

  /** Resolve a reference that can lead to another reference (§7.3.10). */
  private follow(value: PdfObject | null | undefined): PdfObject | null | undefined {
    const visited = new Set<PdfRef>();

    while (value instanceof PdfRef && !visited.has(value)) {
      visited.add(value);
      value = this.registry.resolve(value);
    }

    return value;
  }

  /**
   * Get signature dictionary (if signed).
   */
  getSignatureDict(): PdfDict | null {
    return this.dict.getDict("V", this.registry.resolve.bind(this.registry)) ?? null;
  }

  /**
   * Signature fields don't have simple values.
   */
  getValue(): null {
    return null;
  }
}

/**
 * Push button field.
 */
export class ButtonField extends TerminalField {
  readonly type = "button" as const;

  /**
   * Push buttons don't have values.
   */
  getValue(): null {
    return null;
  }
}

/**
 * Unknown field type.
 */
export class UnknownField extends TerminalField {
  readonly type = "unknown" as const;

  getValue(): unknown {
    return this.getInheritable("V") ?? null;
  }
}
