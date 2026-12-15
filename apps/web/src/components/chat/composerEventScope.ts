import { isPasteAsTextShortcut } from "@t3tools/client-runtime/text-paste";
import { useRef, useState } from "react";

import { useComposerHandleContext } from "../../composerHandleContext";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { isMacPlatform } from "../../lib/utils";
import {
  COMPOSER_PASTE_PASSTHROUGH_ATTRIBUTE,
  isComposerControl,
  isComposerMenuPaste,
} from "./composerFocusRedirect";

const COMPOSER_FLOATING_LAYER_SELECTOR = [
  '[data-composer-drawer-layer="true"]',
  '[data-chat-composer-floating-layer="true"]',
].join(",");

export const composerFloatingLayerProps = {
  "data-chat-composer-floating-layer": "true",
} as const;

/**
 * Props for the popup of a composer-owned picker. `close` closes its root:
 * a text paste the popup does not own goes to the draft and dismisses it.
 */
export function useComposerMenuProps(close?: () => void) {
  const composerRef = useComposerHandleContext();
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const ownerDocument = useOwnerWindow().document;
  const pasteAsText = useRef<{ target: EventTarget; until: number } | null>(null);
  if (!composerRef) return { ...composerFloatingLayerProps, finalFocus: undefined };

  return {
    ...composerFloatingLayerProps,
    // Focusing the editor on a touch device opens the on-screen keyboard, so the menu keeps its own focus return.
    finalFocus: isCoarsePointer
      ? undefined
      : (closeType: string) => {
          const activeElement = ownerDocument.activeElement;
          // A pointer toggle on the trigger leaves focus on it. A trigger that
          // just opened its own picker keeps focus.
          const pointerClosedOnControl =
            closeType !== "keyboard" &&
            isComposerControl(activeElement) &&
            activeElement?.getAttribute("aria-expanded") !== "true";
          if (
            activeElement === ownerDocument.body ||
            isInsideComposerFloatingLayer(activeElement)
          ) {
            composerRef.current?.restoreFocus();
          } else if (pointerClosedOnControl) {
            // This runs mid-commit, and React refocuses a still-mounted trigger
            // after the commit, so the move waits for it.
            queueMicrotask(() => {
              if (ownerDocument.activeElement === activeElement) {
                composerRef.current?.restoreFocus();
              }
            });
          }
          return false;
        },
    onKeyDownCapture: (event: React.KeyboardEvent<HTMLElement>) => {
      if (isPasteAsTextShortcut(event.nativeEvent, isMacPlatform(navigator.platform))) {
        pasteAsText.current = { target: event.target, until: Date.now() + 1_000 };
      } else if (event.code === "KeyV" || event.key.toLowerCase() === "v") {
        pasteAsText.current = null;
      }
    },
    onPasteCapture: (event: React.ClipboardEvent<HTMLElement>) => {
      const intent = pasteAsText.current;
      pasteAsText.current = null;
      if (!isComposerMenuPaste(event.nativeEvent)) return;
      // The paste focuses the editor first, so the closing popup returns no focus.
      const plainTextOnly = intent?.target === event.target && Date.now() <= intent.until;
      if (!composerRef.current?.pasteClipboardEvent(event.nativeEvent, plainTextOnly)) return;
      event.preventDefault();
      event.stopPropagation();
      close?.();
    },
  };
}

/**
 * Props for a field that focuses itself when its picker opens. Until the user
 * points at it or types, a paste there belongs to the composer draft. Closing
 * the picker (`open` false) resets it for the next open.
 */
export function useComposerPastePassthrough(open = true) {
  const [engaged, setEngaged] = useState(false);
  if (!open && engaged) setEngaged(false);
  const engage = () => setEngaged(true);
  return {
    [COMPOSER_PASTE_PASSTHROUGH_ATTRIBUTE]: engaged ? undefined : "true",
    onPointerDownCapture: engage,
    // Let the input's controlled value update in the same event as engagement.
    onInput: engage,
    onKeyDownCapture: (event: React.KeyboardEvent) => {
      if (["Shift", "Control", "Meta", "Alt"].includes(event.key)) return;
      // Paste itself is not search intent; selection and navigation chords are.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") return;
      if (event.shiftKey && event.key === "Insert") return;
      engage();
    },
  };
}

export function isInsideComposerFloatingLayer(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(COMPOSER_FLOATING_LAYER_SELECTOR) !== null;
}

/** Composer pickers and controls redirect their text pastes to the draft. */
export function isComposerPasteSource(target: EventTarget | null): boolean {
  return isInsideComposerFloatingLayer(target) || isComposerControl(target);
}

export function isInsideCollapsedComposerControls(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-chat-composer-collapsed-controls="true"]') !== null
  );
}

export function isInsideRestingComposerControlScope(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    (target.closest('[data-chat-composer-resting-controls="true"]') !== null ||
      target.closest('[data-chat-composer-resting-images="true"]') !== null ||
      target.closest("[data-composer-context-control]") !== null ||
      isInsideComposerFloatingLayer(target))
  );
}

/**
 * composer.mode marks the trigger it opens; the menu's onOpenChangeComplete then moves focus
 * to the checked permission in that menu's own popup, after the menu placed its own focus.
 */
export function markOpenToPermissions(trigger: HTMLElement): void {
  trigger.dataset.openToPermissions = "true";
}

export function focusRequestedPermission(open: boolean, trigger: HTMLElement | null): void {
  if (!trigger?.dataset.openToPermissions) return;
  delete trigger.dataset.openToPermissions;
  if (open) focusCheckedPermission(trigger);
}

/** Focuses the checked permission in the menu this trigger opened. */
export function focusCheckedPermission(trigger: HTMLElement | null): void {
  const popupId = trigger?.getAttribute("aria-controls");
  const popup = trigger && popupId ? trigger.ownerDocument.getElementById(popupId) : null;
  popup
    ?.querySelector<HTMLElement>("[data-composer-permissions] [aria-checked='true']")
    ?.focus({ preventScroll: true });
}

/**
 * composer.effort marks the model picker trigger it opens; the picker then moves focus to the
 * selected effort level once its popup is open.
 */
export function markOpenToEffort(trigger: HTMLElement): void {
  trigger.dataset.openToEffort = "true";
}

/** Reads and clears an open-to mark: effort from composer.effort, permissions from composer.mode. */
export function takeOpenTarget(trigger: HTMLElement | null): "effort" | "permissions" | null {
  if (trigger?.dataset.openToEffort) {
    delete trigger.dataset.openToEffort;
    return "effort";
  }
  if (trigger?.dataset.openToPermissions) {
    delete trigger.dataset.openToPermissions;
    return "permissions";
  }
  return null;
}
