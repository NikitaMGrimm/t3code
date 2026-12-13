import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { act, render } from "../../../test/render";

import { ComposerSpeechControls } from "./ComposerSpeechButton";

const idle: VoiceInputState = { phase: "idle", error: null, errorAction: null };

function pointer(type: string, values: PointerEventInit = {}) {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    ...values,
  });
}

function controls(
  actions: {
    onStart: () => void | Promise<void>;
    onStop: () => void;
    onCancel: () => void;
  },
  cancelOnBlur?: boolean,
) {
  return (
    <ComposerSpeechControls
      state={idle}
      floatingStatus
      cancelOnBlur={cancelOnBlur}
      onStart={actions.onStart}
      onStop={actions.onStop}
      onCancel={actions.onCancel}
      onSkipPostProcessing={() => {}}
    />
  );
}

function setMode(mode: "hold" | "auto" | "toggle") {
  const previous = getClientSettings();
  __setClientSettingsForTests({ ...previous, voiceShortcutMode: mode });
  const cleanup = new DisposableStack();
  cleanup.defer(() => __setClientSettingsForTests(previous));
  return cleanup;
}

it("stops a held press after the pointer is released", async () => {
  using _settings = setMode("hold");
  const actions = { onStart: vi.fn(async () => {}), onStop: vi.fn(), onCancel: vi.fn() };
  await using screen = await render(controls(actions));
  const button = screen.getByRole("button", { name: "Start voice input" }).element();

  await act(async () => {
    button.dispatchEvent(pointer("pointerdown"));
    window.dispatchEvent(pointer("pointerup"));
    await Promise.resolve();
  });
  button.dispatchEvent(new MouseEvent("click", { bubbles: true }));

  expect(actions.onStart).toHaveBeenCalledOnce();
  expect(actions.onStop).toHaveBeenCalledOnce();
});

it("keeps a short Auto press as a toggle and suppresses its compatibility click", async () => {
  using _settings = setMode("auto");
  const actions = { onStart: vi.fn(async () => {}), onStop: vi.fn(), onCancel: vi.fn() };
  using _clock = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(100);
  await using screen = await render(controls(actions));
  const button = screen.getByRole("button", { name: "Start voice input" }).element();

  await act(async () => {
    button.dispatchEvent(pointer("pointerdown"));
    window.dispatchEvent(pointer("pointerup"));
    await Promise.resolve();
  });
  button.dispatchEvent(new MouseEvent("click", { bubbles: true }));

  expect(actions.onStart).toHaveBeenCalledOnce();
  expect(actions.onStop).not.toHaveBeenCalled();
});

it("cancels a held press when the pointer is cancelled", async () => {
  using _settings = setMode("hold");
  const actions = { onStart: vi.fn(async () => {}), onStop: vi.fn(), onCancel: vi.fn() };
  await using screen = await render(controls(actions));
  const button = screen.getByRole("button", { name: "Start voice input" }).element();

  await act(async () => {
    button.dispatchEvent(pointer("pointerdown"));
    window.dispatchEvent(pointer("pointercancel"));
    await Promise.resolve();
  });
  button.dispatchEvent(new MouseEvent("click", { bubbles: true }));

  expect(actions.onStart).toHaveBeenCalledOnce();
  expect(actions.onStop).not.toHaveBeenCalled();
  expect(actions.onCancel).toHaveBeenCalledOnce();
});

it("keeps a held press through a window blur when the control opts out", async () => {
  using _settings = setMode("hold");
  const actions = { onStart: vi.fn(async () => {}), onStop: vi.fn(), onCancel: vi.fn() };
  await using screen = await render(controls(actions, false));
  const button = screen.getByRole("button", { name: "Start voice input" }).element();

  await act(async () => {
    button.dispatchEvent(pointer("pointerdown"));
    window.dispatchEvent(new FocusEvent("blur"));
    window.dispatchEvent(pointer("pointerup"));
    await Promise.resolve();
  });

  expect(actions.onCancel).not.toHaveBeenCalled();
  expect(actions.onStop).toHaveBeenCalledOnce();
});
