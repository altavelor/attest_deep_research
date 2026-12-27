import { Tool } from "@core/agent";
import type { ImageSearchRegistry } from "@application/ports";
import { DataSource, DataSourceDescriptor } from "@application/sources";
import { AnswerArtifactRegistry } from "./AnswerArtifactRegistry";
import { PresentChartTool } from "./ChartTool";
import { FetchImagesTool, type FetchImagesDeps } from "./FetchImagesTool";
import { ImageSearchTool, PresentImageGalleryTool } from "./MediaTools";
import { SaveVaultImageTool, type SaveVaultImageDeps } from "./SaveVaultImageTool";

export interface MediaSourceOptions {
  artifacts: AnswerArtifactRegistry;
  imageSearch?: ImageSearchRegistry;
  pictures?: Omit<FetchImagesDeps, "artifacts">;
  saveImage?: Omit<SaveVaultImageDeps, "artifacts">;
  available?: boolean;
}

export class MediaSource implements DataSource {
  readonly descriptor: DataSourceDescriptor;

  constructor(private readonly options: MediaSourceOptions) {
    this.descriptor = {
      id: "media",
      kind: "media",
      title: "Answer media",
      available: options.available ?? true,
    };
  }

  tools(): Tool[] {
    const artifacts = this.options.artifacts;
    const tools: Tool[] = [
      new PresentImageGalleryTool({ artifacts }),
      new PresentChartTool({ artifacts }),
    ];
    const { imageSearch } = this.options;
    if (imageSearch && imageSearch.enabledImageSources().length > 0) {
      tools.unshift(new ImageSearchTool({ registry: imageSearch, artifacts }));
    }
    if (this.options.pictures)
      tools.push(new FetchImagesTool({ artifacts, ...this.options.pictures }));
    if (this.options.saveImage)
      tools.push(new SaveVaultImageTool({ artifacts, ...this.options.saveImage }));
    return tools;
  }
}
