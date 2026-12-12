import { wrapLabel } from "./chartGeometry";
import { svgElement, svgText, SVG_NS } from "./chartSvg";

const PADDING = 16;
const TITLE_SIZE = 15;
const TITLE_LINE = 20;
const PIXEL_SCALE = 2;
const INLINED_PROPERTIES = [
  "fill",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "stroke-linejoin",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
] as const;
const TRANSPARENT = /^(?:transparent|rgba\([^)]*,\s*0\))?$/u;

/**
 * Renders a chart with its title to a PNG. The theme's computed colours are copied onto the
 * elements, because stylesheets and CSS variables do not survive serialization.
 */
export async function chartImage(svg: SVGSVGElement, title: string): Promise<Blob> {
  const document = svg.ownerDocument;
  const view = document.defaultView!;
  const [, , width, height] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
  const { lines } = wrapLabel(title, width, TITLE_SIZE);
  const band = lines.length * TITLE_LINE + 8;
  const outerWidth = width + PADDING * 2;
  const outerHeight = height + band + PADDING * 2;

  const picture = document.createElementNS(SVG_NS, "svg");
  picture.setAttribute("width", String(outerWidth));
  picture.setAttribute("height", String(outerHeight));
  svgElement(picture, "rect", {
    width: outerWidth,
    height: outerHeight,
    fill: backgroundColour(svg),
  });
  const textStyle = view.getComputedStyle(svg);
  lines.forEach((line, index) => {
    const node = svgText(picture, line, "", PADDING, PADDING + TITLE_LINE * index + TITLE_SIZE);
    node.setAttribute("fill", textStyle.color);
    node.setAttribute("font-family", textStyle.fontFamily);
    node.setAttribute("font-size", String(TITLE_SIZE));
    node.setAttribute("font-weight", "600");
  });
  const drawing = withInlinedStyles(svg, view);
  drawing.setAttribute("x", String(PADDING));
  drawing.setAttribute("y", String(PADDING + band));
  drawing.setAttribute("width", String(width));
  drawing.setAttribute("height", String(height));
  picture.appendChild(drawing);

  const markup = new view.XMLSerializer().serializeToString(picture);
  const image = document.createElement("img");
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("The chart picture could not be drawn."));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  });

  const canvas = document.createElement("canvas");
  canvas.width = outerWidth * PIXEL_SCALE;
  canvas.height = outerHeight * PIXEL_SCALE;
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The chart picture is empty."))),
      "image/png",
    );
  });
}

function withInlinedStyles(svg: SVGSVGElement, view: Window): SVGSVGElement {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const copies = [copy, ...copy.querySelectorAll("*")];
  [svg, ...svg.querySelectorAll("*")].forEach((original, index) => {
    const style = view.getComputedStyle(original);
    for (const property of INLINED_PROPERTIES) {
      const value = style.getPropertyValue(property);
      if (value) copies[index].setAttribute(property, value);
    }
  });
  return copy;
}

function backgroundColour(svg: SVGSVGElement): string {
  const view = svg.ownerDocument.defaultView!;
  for (let node = svg.parentElement; node; node = node.parentElement) {
    const colour = view.getComputedStyle(node).backgroundColor;
    if (!TRANSPARENT.test(colour)) return colour;
  }
  return "white";
}
