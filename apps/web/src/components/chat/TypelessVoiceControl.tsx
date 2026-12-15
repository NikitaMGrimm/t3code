import { msg, useGT } from "gt-react";
import { MicIcon } from "lucide-react";
import { use, type PointerEvent } from "react";

import { m } from "~/i18n/messages";
import { typelessVoiceBridge } from "~/speech/typelessVoice";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ComposerFilledPillContext, FILLED_PILL_SLOT_CLASS_NAME } from "./ComposerSpeechButton";

const keepFocus = (event: PointerEvent) => event.preventDefault();

/** Taps Typeless's dictation shortcut on click; Typeless itself owns the recording lifecycle. */
export function TypelessVoiceButton({
  shortcut,
  disabled = false,
  onBeforeTrigger,
}: {
  readonly shortcut: string | null;
  readonly disabled?: boolean;
  readonly onBeforeTrigger?: () => void;
}) {
  const gt = useGT();
  const inFilledPill = use(ComposerFilledPillContext);
  const label = gt`Start voice input`;

  const onClick = () => {
    if (disabled) return;
    const bridge = typelessVoiceBridge();
    if (!bridge) return;
    onBeforeTrigger?.();
    void bridge.toggle().then(
      (ok) => {
        if (!ok) {
          toastManager.add({
            type: "error",
            title: m(msg("Could not toggle Typeless dictation.")),
          });
        }
      },
      () => {
        toastManager.add({
          type: "error",
          title: m(msg("Could not toggle Typeless dictation.")),
        });
      },
    );
  };

  return (
    <SharedTooltipTrigger
      render={
        inFilledPill ? (
          <button
            type="button"
            aria-label={label}
            disabled={disabled}
            onPointerDown={keepFocus}
            onClick={onClick}
            className={FILLED_PILL_SLOT_CLASS_NAME}
          />
        ) : (
          <Button
            type="button"
            size="icon-sm-pill"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            onPointerDown={keepFocus}
            onClick={onClick}
            className="shrink-0"
          />
        )
      }
      label={shortcut ? `${label} (${shortcut})` : label}
    >
      <MicIcon />
    </SharedTooltipTrigger>
  );
}
