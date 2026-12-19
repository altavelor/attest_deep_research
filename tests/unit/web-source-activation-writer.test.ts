import { expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS, getWebSourceProfile, type AttestSettings } from "@adapters/settings";
import { WebSourceActivationWriter } from "@apps/obsidian/ui/settings/webSourceActivation";
import { settle } from "../support/async";

function setup(saveSettings: () => Promise<void> = async () => {}) {
  const settings: AttestSettings = {
    ...DEFAULT_SETTINGS,
    webSources: [{ sourceId: "brave", activation: "off", credentials: { apiKey: "k" } }],
  };
  const save = vi.fn(saveSettings);
  const onError = vi.fn();
  const writer = new WebSourceActivationWriter({
    getSettings: () => settings,
    saveSettings: save,
    onError,
  });
  return { settings, save, onError, writer };
}

it("sets the activation, keeps the credentials and saves once", async () => {
  const { settings, save, writer } = setup();

  await writer.set("brave", "always");

  expect(getWebSourceProfile(settings, "brave")).toEqual({
    sourceId: "brave",
    activation: "always",
    credentials: { apiKey: "k" },
  });
  expect(save).toHaveBeenCalledTimes(1);
});

it("applies a failed save's rollback before the next queued change", async () => {
  let rejectFirst: (reason: Error) => void = () => {};
  const { settings, save, onError, writer } = setup();
  save
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFirst = reject;
        }),
    )
    .mockResolvedValue(undefined);

  const first = writer.set("brave", "auto");
  const second = writer.set("brave", "always");
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
  const failure = new Error("disk full");
  rejectFirst(failure);
  await Promise.all([first, second]);

  expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(save).toHaveBeenCalledTimes(2);
  expect(getWebSourceProfile(settings, "brave").activation).toBe("always");
});

it("restores the previous activation and reports a failed save without rejecting", async () => {
  const failure = new Error("disk full");
  const { settings, onError, writer } = setup(async () => {
    throw failure;
  });

  await writer.set("brave", "auto");

  expect(getWebSourceProfile(settings, "brave").activation).toBe("off");
  expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
});
