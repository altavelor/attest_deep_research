import { App } from "obsidian";

import type { AnswerImage, ImageCrop, ImageGalleryArtifact } from "@core/media";
import type { DocumentImageResolver } from "@application/ports";
import type { Translate } from "@adapters/i18n";
import type { TextDirection } from "@core/i18n";
import { attributionText } from "./imageAttribution";
import { ImageLightboxModal, renderSourceLink, renderUnavailable } from "./ImageLightboxModal";
import { resolveAnswerImageSource, type StoredChatImages } from "./imageSourceResolver";

export interface GalleryRenderOptions {
  app: App;
  t: Translate;
  getDirection?: () => TextDirection;
  documentImages?: DocumentImageResolver;
  chatImages?: StoredChatImages;
}

const revokersByGallery = new WeakMap<HTMLElement, Array<() => void>>();

export function renderImageGalleryArtifact(
  containerEl: HTMLElement,
  gallery: ImageGalleryArtifact,
  options: GalleryRenderOptions,
): void {
  const section = containerEl.createEl("figure", {
    cls: "attest-artifact attest-gallery",
    attr: { role: "group", "aria-label": gallery.title ?? options.t("chat.artifact.gallery.aria") },
  });
  if (gallery.title) {
    section.createEl("figcaption", { cls: "attest-artifact__title", text: gallery.title });
  }

  const grid = section.createDiv({
    cls: `attest-gallery__grid is-count-${gallery.images.length}`,
  });
  const revokers: Array<() => void> = [];
  revokersByGallery.set(section, revokers);

  gallery.images.forEach((image, index) => {
    renderCard(grid, image, index, gallery, options, revokers);
  });
}

/** Releases object URLs created for embedded document images. */
export function disposeGalleryArtifacts(containerEl: HTMLElement): void {
  for (const section of Array.from(containerEl.querySelectorAll<HTMLElement>(".attest-gallery"))) {
    for (const revoke of revokersByGallery.get(section) ?? []) revoke();
    revokersByGallery.delete(section);
  }
}

function renderCard(
  grid: HTMLElement,
  image: AnswerImage,
  index: number,
  gallery: ImageGalleryArtifact,
  options: GalleryRenderOptions,
  revokers: Array<() => void>,
): void {
  const card = grid.createDiv({ cls: "attest-gallery__card" });
  const trigger = card.createEl("button", {
    cls: "attest-gallery__trigger",
    attr: {
      type: "button",
      "aria-label": options.t("chat.artifact.image.open.aria", {
        name: image.alt || image.sourceLabel,
      }),
    },
  });
  trigger.addEventListener("click", () => {
    new ImageLightboxModal(options.app, {
      app: options.app,
      t: options.t,
      getDirection: options.getDirection,
      ...(options.documentImages ? { documentImages: options.documentImages } : {}),
      ...(options.chatImages ? { chatImages: options.chatImages } : {}),
      images: gallery.images,
      startIndex: index,
      returnFocusTo: trigger,
    }).open();
  });

  const meta = card.createDiv({ cls: "attest-gallery__meta" });
  meta.createDiv({ cls: "attest-gallery__alt", text: image.alt || image.sourceLabel });
  meta.createDiv({
    cls: "attest-artifact__attribution",
    text: attributionText(image, options.t),
  });
  renderSourceLink(meta, image, options.t);

  void resolveAnswerImageSource(image, options, true).then((resolved) => {
    if (!trigger.isConnected) {
      resolved?.revoke?.();
      return;
    }
    if (!resolved) {
      trigger.disabled = true;
      renderUnavailable(trigger, image, options.t);
      return;
    }
    if (resolved.revoke) revokers.push(resolved.revoke);
    const host = image.crop ? cropBox(trigger, image.crop) : trigger;
    const img = host.createEl("img", {
      ...(image.crop ? {} : { cls: "attest-gallery__image" }),
      attr: { src: resolved.src, alt: image.alt, loading: "lazy", referrerpolicy: "no-referrer" },
    });
    if (image.crop) fitCropBox(host, img, image.crop);
    img.addEventListener("error", () => {
      img.remove();
      if (host !== trigger) host.remove();
      trigger.disabled = true;
      renderUnavailable(trigger, image, options.t);
    });
  });
}

function cropBox(trigger: HTMLElement, crop: ImageCrop): HTMLElement {
  const box = trigger.createDiv({ cls: "attest-gallery__crop" });
  box.style.setProperty("--attest-crop-x", String(crop.x));
  box.style.setProperty("--attest-crop-y", String(crop.y));
  box.style.setProperty("--attest-crop-w", String(crop.width));
  box.style.setProperty("--attest-crop-h", String(crop.height));
  return box;
}

/** Sizes the crop box to the proportions of the cropped region once the picture has loaded. */
function fitCropBox(box: HTMLElement, img: HTMLImageElement, crop: ImageCrop): void {
  img.addEventListener("load", () => {
    if (img.naturalWidth === 0 || img.naturalHeight === 0) return;
    const ratio = (img.naturalWidth * crop.width) / (img.naturalHeight * crop.height);
    box.style.setProperty("--attest-crop-ratio", String(ratio));
  });
}
