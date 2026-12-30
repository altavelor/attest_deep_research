import type { AttestSettings } from "@adapters/settings";
import { getWebSourceProfile, upsertWebSourceProfile } from "@adapters/settings";
import type { WebSourceActivation } from "@core/web";

export interface WebSourceActivationWriterOptions {
  getSettings: () => AttestSettings;
  saveSettings: () => Promise<void>;
  onError: (error: unknown) => void;
}

/**
 * Applies source activation changes one after another, so rapid changes land in order. A failed
 * save restores the previous profile and is reported through `onError` instead of rejecting.
 */
export class WebSourceActivationWriter {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: WebSourceActivationWriterOptions) {}

  set(sourceId: string, activation: WebSourceActivation): Promise<void> {
    this.queue = this.queue.then(() => this.apply(sourceId, activation));
    return this.queue;
  }

  private async apply(sourceId: string, activation: WebSourceActivation): Promise<void> {
    const settings = this.options.getSettings();
    const profile = getWebSourceProfile(settings, sourceId);
    upsertWebSourceProfile(settings, { ...profile, activation });
    try {
      await this.options.saveSettings();
    } catch (error) {
      upsertWebSourceProfile(settings, profile);
      this.options.onError(error);
    }
  }
}
