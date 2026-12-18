import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { mSource, msg, useGT, useMessages } from "gt-react";
import { MicIcon, XIcon } from "lucide-react";
import { createContext, use, useEffect, useEffectEvent, type PointerEvent } from "react";

import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VoiceLevelLine } from "./VoiceLevelLine";
import { VOICE_LEVEL_PILL_METER, VOICE_LEVEL_PILL_SURFACE, VoiceInputPill } from "./VoiceInputPill";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  IDLE_VOICE_STATE,
  SILENT_LEVEL_HISTORY,
  useRetainedVoiceInputSession,
  useVoiceInputSessionSnapshot,
} from "~/speech/voiceInputSession";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type DownloadProgress = { downloaded: number; total: number } | null;

const keepFocus = (event: PointerEvent) => event.preventDefault();
const HOLD_THRESHOLD_MS = 300;

type HeldPointer = {
  pointerId: number;
  mode: "auto" | "hold";
  startedAt: number;
  starting: Promise<void>;
  stop: () => void | Promise<void>;
  cancel: () => void;
  cancelOnBlur: boolean;
};

let heldPointer: HeldPointer | null = null;
let suppressNextPointerClick = false;

function endHeldPointer(): HeldPointer | null {
  const press = heldPointer;
  heldPointer = null;
  window.removeEventListener("pointerup", releaseHeldPointer, true);
  window.removeEventListener("pointercancel", cancelHeldPointer, true);
  window.removeEventListener("blur", cancelHeldPointer);
  return press;
}

function releaseHeldPointer(event: globalThis.PointerEvent): void {
  const press = heldPointer;
  if (!press || event.pointerId !== press.pointerId) return;
  const elapsed = performance.now() - press.startedAt;
  endHeldPointer();
  suppressNextPointerClick = true;
  if (press.mode === "hold" || elapsed >= HOLD_THRESHOLD_MS) {
    void press.starting.then(
      () => press.stop(),
      () => press.cancel(),
    );
  }
}

function cancelHeldPointer(): void {
  const press = endHeldPointer();
  if (!press) return;
  suppressNextPointerClick = true;
  press.cancel();
}

function beginHeldPointer(press: HeldPointer): void {
  cancelHeldPointer();
  heldPointer = press;
  window.addEventListener("pointerup", releaseHeldPointer, true);
  window.addEventListener("pointercancel", cancelHeldPointer, true);
  if (press.cancelOnBlur) window.addEventListener("blur", cancelHeldPointer);
}

/** One short status line per phase; also mirrored into the preview annotation editor. */
export function resolveSpeechPresentation(
  state: VoiceInputState,
  progress: DownloadProgress,
  resolve: MessageResolver = mSource,
): { status: string | null; active: boolean } {
  switch (state.phase) {
    case "idle":
      return { status: null, active: false };
    case "error":
      return { status: state.error ?? resolve(msg("Voice input failed")), active: false };
    case "preparing":
      return {
        status: progress
          ? resolve(
              msg`Downloading model ${{
                percent: speechModelDownloadPercent(
                  progress.downloaded,
                  Math.max(1, progress.total),
                ),
              }}%`,
            )
          : resolve(msg("Starting…")),
        active: true,
      };
    case "recording":
      return {
        status: resolve(msg({ context: "voice input status" })`Recording`),
        active: true,
      };
    case "transcribing":
      return { status: resolve(msg("Transcribing…")), active: true };
    case "post-processing":
      return { status: resolve(msg("Cleaning up…")), active: true };
  }
}

/** The recording-stop square, the same shape as the composer's Interrupt glyph. */
export function StopGlyph(props: { tone?: "destructive" | "current" }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden="true"
      className={props.tone === "current" ? "size-3" : "size-3 text-destructive"}
    >
      <rect x="2" y="2" width="8" height="8" rx="1.5" />
    </svg>
  );
}

type SpeechControlsProps = {
  state: VoiceInputState;
  rawAudio?: boolean | undefined;
  shortcutLabel?: string | null | undefined;
  disabled?: boolean | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact" | undefined;
  /** Inside the capsule shared with the send button: round, so it nests in the capsule's end. */
  joined?: boolean | undefined;
  /**
   * Errors, a model download and transcript cleanup report in `ComposerSpeechNotice`, floating
   * beside this control, so the control keeps one size in every state.
   */
  floatingStatus?: boolean | undefined;
  /** A first-use model download in progress: the mic waits as a spinner until it ends. */
  download?: DownloadProgress | undefined;
  onStart(): void | Promise<void>;
  onStop(): void | Promise<void>;
  onCancel?(): void;
  /** False keeps a press going when the window loses focus mid-press, e.g. to an external dictation app. */
  cancelOnBlur?: boolean | undefined;
  /** Called when the pointer or focus reaches the idle mic, so the model loads before a press. */
  onPrewarm?: (() => void) | undefined;
};

/**
 * The one dictation control: a mic that becomes Stop while it records and a spinner while
 * dictation starts or the transcript is on its way. It never moves or grows.
 */
/** True inside the composer's filled pill, where the pill's own color and fill replace a button's. */
export const ComposerFilledPillContext = createContext(false);

// A slot of the filled pill: no fill or border of its own, only the pill's text color and a hover wash.
export const FILLED_PILL_SLOT_CLASS_NAME =
  "flex size-9 shrink-0 items-center justify-center rounded-full text-current outline-none transition-colors duration-150 enabled:cursor-pointer enabled:hover:bg-white/16 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-default aria-disabled:hover:bg-transparent sm:size-8 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4";

function ComposerSpeechButton(props: SpeechControlsProps) {
  const gt = useGT();
  const m = useMessages();
  const mode = useClientSettings((settings) => settings.voiceShortcutMode);
  const inFilledPill = use(ComposerFilledPillContext);
  const { phase } = props.state;
  if (phase === "error" && !props.floatingStatus) return null;
  const download = props.rawAudio ? null : (props.download ?? null);
  const recording = phase === "recording";
  // With its notice floating, a failed dictation leaves the mic ready to record again.
  const idle = (phase === "idle" || phase === "error") && download === null;
  // A failed transcription keeps its audio, so the next press retries it instead of recording.
  const retries =
    !props.rawAudio && phase === "error" && props.state.errorCode === "transcription-failed";
  const label = idle
    ? retries
      ? gt`Retry transcription`
      : props.rawAudio
        ? gt`Record audio`
        : gt`Start voice input`
    : recording
      ? gt`Stop voice input`
      : phase === "transcribing" && props.rawAudio
        ? gt`Saving…`
        : (resolveSpeechPresentation(
            download ? { ...props.state, phase: "preparing" } : props.state,
            download,
            m,
          ).status ?? "");
  const showsShortcut = (idle || recording) && props.shortcutLabel;
  const onClick = () => {
    if (suppressNextPointerClick) {
      suppressNextPointerClick = false;
      return;
    }
    if (recording) props.onStop();
    else if (idle && !props.disabled) props.onStart();
  };
  const onPointerDown = (event: PointerEvent) => {
    keepFocus(event);
    if (!idle || mode === "toggle" || props.disabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const starting = Promise.resolve(props.onStart());
    beginHeldPointer({
      pointerId: event.pointerId,
      mode,
      startedAt: performance.now(),
      starting,
      stop: props.onStop,
      cancel: props.onCancel ?? (() => undefined),
      cancelOnBlur: props.cancelOnBlur ?? true,
    });
  };

  return (
    <SharedTooltipTrigger
      render={
        inFilledPill ? (
          <button
            type="button"
            aria-label={label}
            aria-busy={!idle && !recording ? true : undefined}
            aria-disabled={!idle && !recording ? true : undefined}
            disabled={idle && props.disabled}
            onPointerDown={onPointerDown}
            onPointerEnter={idle ? props.onPrewarm : undefined}
            onFocus={idle ? props.onPrewarm : undefined}
            onClick={onClick}
            className={FILLED_PILL_SLOT_CLASS_NAME}
          />
        ) : (
          <Button
            type="button"
            size={props.joined ? "icon-sm-pill" : props.size === "compact" ? "icon-xs" : "icon-sm"}
            variant="ghost"
            aria-label={label}
            aria-busy={!idle && !recording ? true : undefined}
            aria-disabled={!idle && !recording ? true : undefined}
            disabled={idle && props.disabled}
            onPointerDown={onPointerDown}
            onPointerEnter={idle ? props.onPrewarm : undefined}
            onFocus={idle ? props.onPrewarm : undefined}
            onClick={onClick}
            className="shrink-0"
          />
        )
      }
      label={
        <>
          <div>
            {label}
            {showsShortcut ? ` (${props.shortcutLabel})` : ""}
          </div>
          {recording ? <div>{gt`Esc discards the recording`}</div> : null}
        </>
      }
    >
      {idle ? (
        <MicIcon />
      ) : recording ? (
        <StopGlyph tone={inFilledPill ? "current" : "destructive"} />
      ) : (
        <Spinner aria-hidden size="sm" />
      )}
    </SharedTooltipTrigger>
  );
}

/** Every dictation state for one editor: the mic, its error, and Skip while a transcript is cleaned up. */
export function ComposerSpeechControls(
  props: SpeechControlsProps & { onCancel(): void; onSkipPostProcessing(): void },
) {
  const gt = useGT();
  // With a floating status, ComposerSpeechNotice shows (and clears) the note instead.
  const heardNothing = useQuietNoSpeech(
    props.floatingStatus ? IDLE_VOICE_STATE : props.state,
    props.onCancel,
  );
  const inFilledPill = use(ComposerFilledPillContext);
  if (props.floatingStatus) return <ComposerSpeechButton {...props} />;
  if (heardNothing) {
    return (
      <VoiceInputPill size={props.size}>
        <span role="status" className="px-3 text-sm text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    );
  }
  if (props.state.phase === "error") {
    return (
      <VoiceInputErrorPill
        size={props.size}
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    );
  }
  return (
    <>
      {props.state.phase !== "post-processing" ? null : inFilledPill ? (
        <button
          type="button"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="flex h-9 shrink-0 cursor-pointer items-center rounded-full px-3 text-sm font-medium text-current outline-none transition-colors duration-150 hover:bg-white/16 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-inset sm:h-8"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </button>
      ) : (
        <Button
          type="button"
          size={props.size === "compact" ? "xs-pill" : "sm-pill"}
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      )}
      <ComposerSpeechButton {...props} />
    </>
  );
}

/** A first-use model download, reported where the mic sits until dictation can start. */
function ComposerSpeechDownload(props: {
  progress: NonNullable<DownloadProgress>;
  /** Inside the capsule shared with the send button, which already draws the outline. */
  joined?: boolean;
  onCancel(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status } = resolveSpeechPresentation(
    { phase: "preparing", error: null, errorAction: null },
    props.progress,
    m,
  );
  const content = (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm-pill"
            variant="ghost"
            aria-label={gt`Cancel download`}
            onPointerDown={keepFocus}
            onClick={props.onCancel}
            className="shrink-0"
          />
        }
        label={gt`Cancel download`}
      >
        <XIcon />
      </SharedTooltipTrigger>
      <div role="status" className="flex min-w-0 items-center gap-2 pe-2.5">
        <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
        <span className="min-w-0 truncate text-sm text-muted-foreground">{status}</span>
      </div>
    </>
  );
  return props.joined ? (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">{content}</div>
  ) : (
    <VoiceInputPill>{content}</VoiceInputPill>
  );
}

/** Subscribe here so microphone levels never re-render the editor. */
export function ComposerDictationLevel(props: {
  ownerKey: string;
  live: boolean;
  /**
   * `row` fills an empty draft; `pill` is the capsule's meter that floats above the editor.
   * `compact` shares the controls row.
   */
  size?: "row" | "pill" | "compact";
}) {
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { target } = useVoiceInputSessionSnapshot(session);
  const owns = session !== null && target?.ownerKey === props.ownerKey;
  // After Stop the bars hold their last shape, dimmed, until the transcript takes their place.
  return (
    <VoiceLevelLine
      subscribe={owns ? session.subscribeLevel : undefined}
      history={session?.getLevelHistory() ?? SILENT_LEVEL_HISTORY}
      fadeEdges={props.size === "pill" ? "symmetric" : true}
      className={cn(
        "text-foreground",
        props.size === "pill"
          ? cn(VOICE_LEVEL_PILL_METER, "mx-0.5 w-48")
          : props.size === "compact"
            ? "h-5 min-w-6 flex-1"
            : "h-8 w-full",
        !props.live && "opacity-50",
      )}
    />
  );
}

export function ComposerDictationLevelPill(props: { ownerKey: string; live: boolean }) {
  return (
    <div
      className={cn(
        VOICE_LEVEL_PILL_SURFACE,
        "flex h-8 items-center rounded-full px-0.75",
        // Rises into place from the composer below it.
        "origin-bottom transition-[opacity,translate,scale] duration-260 ease-out starting:translate-y-[3px] starting:scale-94 starting:opacity-0 motion-reduce:transition-none",
      )}
    >
      <ComposerDictationLevel size="pill" ownerKey={props.ownerKey} live={props.live} />
    </div>
  );
}

/**
 * Silence is not a failure: its note is quiet and clears itself. True while `state` is that note,
 * which `onDismiss` ends after a moment.
 */
export function useQuietNoSpeech(state: VoiceInputState, onDismiss: () => void): boolean {
  const heardNothing = state.phase === "error" && state.errorCode === "no-speech";
  const dismiss = useEffectEvent(onDismiss);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer clears the "no speech" note
  useEffect(() => {
    if (!heardNothing) return;
    const timer = window.setTimeout(dismiss, 2_500);
    return () => window.clearTimeout(timer);
  }, [heardNothing]);
  return heardNothing;
}

/**
 * What dictation has to say while its control stays put: a failure and how to recover, a model
 * download with its cancel, or transcript cleanup with Skip. Null when there is nothing to say.
 */
export function ComposerSpeechNotice(props: {
  state: VoiceInputState;
  download: DownloadProgress;
  disabled?: boolean;
  onStart(): void;
  onCancel(): void;
  onCancelDownload(): void;
  onSkipPostProcessing(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  const heardNothing = useQuietNoSpeech(props.state, props.onCancel);

  const content =
    phase === "idle" && props.download ? (
      <ComposerSpeechDownload progress={props.download} onCancel={props.onCancelDownload} />
    ) : heardNothing ? (
      <VoiceInputPill>
        <span role="status" className="px-3 text-sm text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    ) : phase === "error" ? (
      <VoiceInputErrorPill
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    ) : phase === "post-processing" ? (
      <VoiceInputPill>
        <div role="status" className="flex min-w-0 items-center gap-2 ps-3">
          <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {resolveSpeechPresentation(props.state, null, m).status}
          </span>
        </div>
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      </VoiceInputPill>
    ) : null;
  // The capsules are translucent; this backs them so text under the notice does not show through.
  return content ? (
    <div className="absolute end-0 bottom-full z-20 mb-2 w-max max-w-[min(22rem,100%)] rounded-full bg-popover shadow-lg">
      {content}
    </div>
  ) : null;
}
