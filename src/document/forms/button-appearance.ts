/**
 * Button appearance stream generation.
 *
 * Handles:
 * - Checkboxes
 * - Radio buttons
 * - Push buttons
 */

import { ContentStreamBuilder } from "#src/content/content-stream";
import type { Operator } from "#src/content/operators";
import { formatPdfNumber } from "#src/helpers/format";
import {
  beginText,
  endText,
  fill,
  lineTo,
  moveText,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  setFont,
  setLineWidth,
  setNonStrokingGray,
  setNonStrokingRGB,
  setStrokingGray,
  showText,
  stroke,
} from "#src/helpers/operators";
import { PdfDict } from "#src/objects/pdf-dict";
import type { PdfStream } from "#src/objects/pdf-stream";
import { PdfString } from "#src/objects/pdf-string";

import {
  type AppearanceContext,
  buildFontResources,
  buildZapfDingbatsResources,
  calculateAutoFontSize,
  drawCircle,
  encodeTextForFont,
  generateBackgroundAndBorder,
  getColorOperators,
  getFontMetrics,
  getFontResourceName,
  parseDefaultAppearance,
  resolveAppearanceFont,
} from "./appearance-utils";
import type { ButtonField } from "./fields";
import type { FormFont } from "./form-font";
import type { WidgetAnnotation } from "./widget-annotation";

export const buttonSymbols = {
  checkbox: ["check", "cross", "square"],
  radio: ["circle", "check", "cross"],
} as const;

type ButtonSymbol = (typeof buttonSymbols)[keyof typeof buttonSymbols][number];

// ZapfDingbats codes for normal captions. The cross itself is stroked.
export const buttonCaptions = { check: "4", circle: "l", square: "n", cross: "8" } as const;

export type ButtonAppearanceContext = AppearanceContext;

function drawCross(widget: WidgetAnnotation, borderWidth: number): Operator[] {
  const { width, height } = widget;
  const size = Math.min(width, height);
  const lineWidth = size * 0.1;
  const inset = Math.min(size * 0.3, borderWidth + lineWidth / 2 + 0.5);
  const right = width - inset;
  const top = height - inset;

  // Rect and path endpoints round separately. A zero stroke would paint a hairline.
  const saved = (n: number) => Number(formatPdfNumber(n));
  const [x1, y1, x2, y2] = widget.rect.map(saved);

  if (
    x2 <= x1 ||
    y2 <= y1 ||
    saved(size) <= 0 ||
    saved(lineWidth) <= 0 ||
    saved(right) <= saved(inset) ||
    saved(top) <= saved(inset)
  ) {
    return [];
  }

  return [
    pushGraphicsState(),
    setStrokingGray(0),
    setLineWidth(lineWidth),
    moveTo(inset, inset),
    lineTo(right, top),
    moveTo(inset, top),
    lineTo(right, inset),
    stroke(),
    popGraphicsState(),
  ];
}

/**
 * Generate the normal states of a checkbox or radio button.
 */
export function generateToggleAppearance(
  widget: WidgetAnnotation,
  symbol: ButtonSymbol,
): { on: PdfStream; off: PdfStream } {
  const { width, height } = widget;
  const mk = widget.getAppearanceCharacteristics();
  const borderWidth = mk?.borderColor ? Math.max(0, widget.getBorderStyle()?.width ?? 1) : 0;
  const frame = generateBackgroundAndBorder(
    width,
    height,
    mk?.backgroundColor,
    mk?.borderColor,
    borderWidth,
  );

  const on = ContentStreamBuilder.from(frame);
  const off = ContentStreamBuilder.from(frame);

  if (symbol === "cross") {
    on.add(...drawCross(widget, borderWidth));
  } else {
    const size = Math.min(width, height) * (symbol === "circle" ? 0.6 : 0.7);
    // Center the square by its ZapfDingbats advance. Preserve the check and dot offsets.
    const advance = symbol === "square" ? size * 0.761 : size;
    const x = (width - advance) / 2;
    const y = (height - size) / 2 + size * 0.15;

    on.add(
      pushGraphicsState(),
      beginText(),
      setFont("/ZaDb", size),
      setNonStrokingGray(0),
      moveText(x, y),
      showText(PdfString.fromString(buttonCaptions[symbol])),
      endText(),
      popGraphicsState(),
    );

    if (symbol === "circle") {
      off.add(
        pushGraphicsState(),
        setStrokingGray(0),
        ...drawCircle(width / 2, height / 2, size / 2),
        stroke(),
        popGraphicsState(),
      );
    }
  }

  const resources = symbol === "cross" ? new PdfDict() : buildZapfDingbatsResources();

  return {
    on: on.toFormXObject([0, 0, width, height], resources),
    off: off.toFormXObject([0, 0, width, height], new PdfDict()),
  };
}

/**
 * Generate appearance stream for a push button.
 */
export function generateButtonAppearance(
  ctx: ButtonAppearanceContext,
  field: ButtonField,
  widget: WidgetAnnotation,
): { stream: PdfStream; fontNameCounter: number } {
  const { width, height } = widget;

  const mk = widget.getAppearanceCharacteristics();
  const caption = mk?.caption ?? "";

  if (!caption) {
    return {
      stream: new ContentStreamBuilder().toFormXObject([0, 0, width, height], new PdfDict()),
      fontNameCounter: ctx.fontNameCounter,
    };
  }

  const font = resolveAppearanceFont(ctx.acroForm, field, caption);

  const { name: fontName, counter } = getFontResourceName(ctx, font);

  ctx.fontNameCounter = counter;

  const daInfo = parseDefaultAppearance(ctx, field);
  let fontSize = field.getFontSize() ?? daInfo.fontSize ?? ctx.acroForm.getDefaultFontSize();

  if (fontSize === 0) {
    fontSize = calculateAutoFontSize(caption, width, height, font);
  }

  const textColor = field.getTextColor();
  const metrics = getFontMetrics(font);

  const textWidth = metrics.getTextWidth(caption, fontSize);
  const x = (width - textWidth) / 2;
  const capHeight = metrics.capHeight * fontSize;
  const y = (height - capHeight) / 2 + Math.abs(metrics.descent * fontSize);

  const content = ContentStreamBuilder.from([pushGraphicsState()]);

  if (mk?.backgroundColor) {
    const bg = mk.backgroundColor;

    if (bg.length === 1) {
      content.add(setNonStrokingGray(bg[0]));
    } else if (bg.length === 3) {
      content.add(setNonStrokingRGB(bg[0], bg[1], bg[2]));
    }

    content.add(rectangle(0, 0, width, height));
    content.add(fill());
  }

  content
    .add(beginText())
    .add(setFont(fontName, fontSize))
    .add(...getColorOperators(textColor, daInfo))
    .add(moveText(x, y))
    .add(showText(encodeTextForFont(caption, font)))
    .add(endText())
    .add(popGraphicsState());

  const resources = buildFontResources(font, fontName);

  return {
    stream: content.toFormXObject([0, 0, width, height], resources),
    fontNameCounter: ctx.fontNameCounter,
  };
}
