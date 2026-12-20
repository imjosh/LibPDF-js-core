import { ContentStreamBuilder } from "#src/content/content-stream";
import { formatPdfNumber } from "#src/helpers/format";
import { PdfDict } from "#src/objects/pdf-dict";
import type { PdfStream } from "#src/objects/pdf-stream";

import { generateBackgroundAndBorder } from "./appearance-utils";
import type { WidgetAnnotation } from "./widget-annotation";

function savedCoordinate(value: number): number {
  return Number(formatPdfNumber(value));
}

export function generateSignatureAppearance(widget: WidgetAnnotation): PdfStream {
  const [left, bottom, right, top] = widget.rect;
  const width = right - left;
  const height = top - bottom;
  const content = new ContentStreamBuilder();

  // The page rectangle and local box round independently when saved.
  // Leave the stream empty if either collapses, so a stroke can't leave a line.
  const collapsed =
    savedCoordinate(left) === savedCoordinate(right) ||
    savedCoordinate(bottom) === savedCoordinate(top) ||
    savedCoordinate(width) === 0 ||
    savedCoordinate(height) === 0;

  if (!collapsed) {
    const mk = widget.getAppearanceCharacteristics();
    const border = widget.getBorderStyle();

    content.add(
      ...generateBackgroundAndBorder(
        width,
        height,
        mk?.backgroundColor,
        mk?.borderColor,
        border?.width,
      ),
    );
  }

  return content.toFormXObject([0, 0, width, height], new PdfDict());
}
