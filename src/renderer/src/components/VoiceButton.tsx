// The composer's microphone. Claude Code records through its own voice mode (the daemon holds Space for it); the
// words go into the composer at the cursor. Esc while it records drops them. What Claude Code shows on the
// row above its prompt box tells how far it is (see shared/voice.mts). Shown only with Settings > Voice
// dictation on; off (greyed, with the reason) when this Claude Code or its login cannot dictate.
import { Hint } from "@/components/ui/tooltip";
import { onDraw, screen } from "@/lib/terms";
import { Loader2, Mic } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceCheck } from "../../../../shared/protocol";
import { insertAt, readVoice, voiceProblem } from "../../../../shared/voice.mts";

type Phase = "off" | "starting" | "listening" | "finishing";
type Input = React.RefObject<HTMLTextAreaElement | null>;

function putWords(input: Input, setText: (text: string) => void, words: string): void {
  const el = input.current;
  if (!el) return;
  const r = insertAt(el.value, el.selectionStart, el.selectionEnd, words);
  setText(r.value);
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(r.caret, r.caret);
  });
}

/** Claude Code shows "listening…" about 0.6 s after Space starts repeating, up to 2 s more without a network. */
const START_MS = 4000;

export function VoiceButton({
  id,
  voice,
  running,
  disabled,
  input,
  setText,
}: {
  id: string;
  /** Its claude process started with voice dictation. */
  voice: boolean;
  running: boolean;
  /** A dialog takes Claude Code's prompt box: Space would answer it. */
  disabled: boolean;
  input: React.RefObject<HTMLTextAreaElement | null>;
  setText: (text: string) => void;
}) {
  const onText = (t: string): void => putWords(input, setText, t);
  // Asked again when the session restarts and when the composer gets the focus (back from Settings).
  const [check, setCheck] = useState<VoiceCheck | null>(null);
  const recheck = useCallback(() => {
    window.larp.voiceCheck(id).then(setCheck, () => setCheck(null));
  }, [id]);
  useEffect(recheck, [recheck, voice, running]);
  useEffect(() => {
    const el = input.current;
    el?.addEventListener("focus", recheck);
    return () => el?.removeEventListener("focus", recheck);
  }, [input, recheck]);
  const [phase, setPhase] = useState<Phase>("off");
  const [words, setWords] = useState("");
  const [error, setError] = useState<string | null>(null);
  const phaseRef = useRef<Phase>("off");
  // finish() runs from screen and key listeners made earlier: they must reach the composer as it is now.
  const textRef = useRef(onText);
  textRef.current = onText;
  const set = (p: Phase): void => {
    phaseRef.current = p;
    setPhase(p);
  };

  // The row above Claude Code's prompt box before recording: anything else there later is about the recording.
  // The same for a message about the microphone (ALSA's lines stay on screen until Claude Code draws them over).
  const noteBefore = useRef<string | null>(null);
  const problemBefore = useRef<string | null>(null);

  /** `ended`: Claude Code ended the recording itself. */
  const finish = async (keep: boolean, ended = false): Promise<void> => {
    if (phaseRef.current === "off" || phaseRef.current === "finishing") return;
    set("finishing");
    try {
      const r = await window.larp.voice(id, keep ? "stop" : "cancel");
      // What was typed into Claude Code's prompt before, when it could not go back there: kept here instead.
      if (r.draft) textRef.current(r.draft);
      if (keep && r.text) textRef.current(r.text);
      if (keep && r.text === null) setError("Could not read the words from Claude Code");
      else if (ended && !r.text) {
        // Its reason ("Voice input is failing repeatedly …") comes a moment after the recording ends.
        const lines = screen(id);
        const note = readVoice(lines).note;
        setError(voiceProblem(lines) ?? (note && note !== noteBefore.current ? note : "Claude Code ended the recording without words"));
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setWords("");
    set("off");
  };

  const begin = async (): Promise<void> => {
    setError(null);
    setWords("");
    const before = readVoice(screen(id)).note;
    noteBefore.current = before;
    problemBefore.current = voiceProblem(screen(id));
    set("starting");
    try {
      await window.larp.voice(id, "start");
    } catch (e) {
      setError((e as Error).message);
      set("off");
      return;
    }
    // Claude Code may refuse (no microphone, not signed in to claude.ai): it says so on that row.
    window.setTimeout(() => {
      if (phaseRef.current !== "starting") return;
      const lines = screen(id);
      const note = readVoice(lines).note;
      setError(voiceProblem(lines) ?? (note && note !== before ? note : "Claude Code did not start recording"));
      void finish(false);
    }, START_MS);
  };

  // Follow Claude Code's screen while on: the words so far, and an end it decided itself (a lost microphone:
  // "Voice input is failing repeatedly and has been paused."). Then the words go in as if the button went off.
  useEffect(() => {
    if (phase !== "starting" && phase !== "listening") return;
    const read = (): void => {
      const lines = screen(id);
      const v = readVoice(lines);
      const problem = voiceProblem(lines);
      if (problem && problem !== problemBefore.current && v.state !== "listening") {
        // No microphone: Claude Code prints the audio library's error and never shows "listening…".
        setError(problem);
        void finish(false);
      } else if (v.state === "listening") {
        if (phaseRef.current === "starting") set("listening");
        setWords(v.words ?? "");
      } else if (phaseRef.current === "listening") void finish(true, true);
    };
    read();
    return onDraw(id, read);
  }, [id, phase]);

  // Esc drops the words; it goes no further, so it does not stop Claude's turn.
  useEffect(() => {
    if (phase !== "starting" && phase !== "listening") return;
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      void finish(false);
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [phase]);

  // The daemon lets go of Space when this stops (window closed or reloaded).
  useEffect(() => {
    if (phase !== "starting" && phase !== "listening") return;
    const t = window.setInterval(() => void window.larp.voice(id, "keep").catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [id, phase]);

  // The composer goes away while recording (the session closed).
  useEffect(
    () => () =>
      void ((phaseRef.current === "starting" || phaseRef.current === "listening") &&
        window.larp.voice(id, "cancel").catch(() => {})),
    [id],
  );

  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  return <VoiceControl check={check} disabled={disabled} phase={phase} words={words} error={error} begin={begin} finish={() => finish(true)} />;
}

function VoiceControl({ check, disabled, phase, words = "", error, begin, finish }: {
  check: VoiceCheck | null;
  disabled: boolean;
  phase: Phase;
  words?: string;
  error: string | null;
  begin: () => Promise<void>;
  finish: () => Promise<void>;
}) {
  // The click that ends the press which started the recording is not a second toggle.
  const pressed = useRef(false);
  const on = phase === "starting" || phase === "listening";
  if (!check?.show && !on) return null;
  const reason = on ? null : (check?.reason ?? null);
  const label = on
    ? "Stop dictation (Esc drops the words)"
    : phase === "finishing"
      ? "Reading the words …"
      : (reason ?? "Dictate");
  return (
    <div className="relative">
      <AnimatePresence>
      {(on || error) && (
        <motion.div
          key="voice"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 4 }}
          transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
          className={[
            "pointer-events-none absolute right-0 bottom-full mb-2 max-w-[420px] rounded-lg border px-2.5 py-1 text-[12px] shadow-[var(--shadow-lift)]",
            // An error is read whole; the words so far show their end on one line.
            error ? "w-max border-destructive/50 bg-surface text-fg-2" : "truncate border-line bg-surface text-fg-2",
          ].join(" ")}
          style={{ direction: words && !error ? "rtl" : undefined }}
        >
          {/* The end of a long text is the part that moves: cut at the start. */}
          <bdi>{error ?? (phase === "starting" ? "Starting …" : words || "Listening …")}</bdi>
        </motion.div>
      )}
      </AnimatePresence>
      {/* Only why the mic is unavailable: the mic itself says what it does. */}
      <Hint label={reason}>
        <button
          // Recording starts on the press, about 0.1 s before a click: words said at once are in.
          onPointerDown={(e) => {
            pressed.current = false;
            if (e.button !== 0 || phase !== "off" || reason || disabled) return;
            pressed.current = true;
            void begin();
          }}
          onClick={() => {
            if (pressed.current) pressed.current = false;
            else if (on) void finish();
            else if (phase === "off" && !reason) void begin();
          }}
          disabled={(disabled && !on) || phase === "finishing"}
          // Not `disabled`: a disabled button gets no pointer events, so the tooltip with the reason would not show.
          aria-disabled={!!reason || undefined}
          aria-label={label}
          aria-pressed={on}
          className={[
            "grid size-8 place-items-center rounded-xl transition-colors disabled:opacity-40",
            on
              ? "bg-destructive text-white"
              : reason
                ? "cursor-default text-fg-3 opacity-40"
                : "text-fg-3 hover:bg-surface hover:text-fg",
          ].join(" ")}
        >
          {phase === "finishing" ? (
            <Loader2 size={14} className="animate-spin motion-app" />
          ) : (
            <Mic size={15} className={phase === "listening" ? "animate-pulse motion-app" : undefined} />
          )}
        </button>
      </Hint>
    </div>
  );
}

const RECORDING_TYPE = "audio/webm;codecs=opus";
const LIMIT_MS = 120_000;

type LocalRecording = {
  id: string;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  result?: Promise<Blob | null>;
  timer?: number;
};

function release(recording: LocalRecording): void {
  clearTimeout(recording.timer);
  if (recording.recorder && recording.recorder.state !== "inactive") recording.recorder.stop();
  recording.stream?.getTracks().forEach((track) => track.stop());
}

/** The local mic writes to the same draft as typing and stays independent of the active turn. */
export function LocalVoiceButton({ disabled, input, setText }: {
  disabled: boolean;
  input: Input;
  setText: (text: string) => void;
}) {
  const [check, setCheck] = useState<VoiceCheck | null>(null);
  const [phase, setPhase] = useState<Phase>("off");
  const [error, setError] = useState<string | null>(null);
  const current = useRef<LocalRecording | null>(null);
  const insert = useRef((words: string) => putWords(input, setText, words));
  insert.current = (words: string) => putWords(input, setText, words);

  const cancel = useCallback((): void => {
    const recording = current.current;
    if (!recording) return;
    current.current = null;
    release(recording);
    window.larp.cancelLocalVoice(recording.id);
  }, []);

  useEffect(() => {
    let alive = true;
    const recheck = (): void => {
      void window.larp.localVoiceCheck().then((next) => {
        if (!alive) return;
        const status = next.show && (!navigator.mediaDevices || !window.MediaRecorder?.isTypeSupported(RECORDING_TYPE))
          ? { ...next, reason: "Microphone recording is not supported on this desktop." }
          : next;
        setCheck(status);
        if (!status.show || status.reason) {
          cancel();
          setPhase("off");
        }
      }, () => {
        if (alive) setCheck(null);
      });
    };
    recheck();
    const el = input.current;
    el?.addEventListener("focus", recheck);
    window.addEventListener("voice-settings-changed", recheck);
    return () => {
      alive = false;
      el?.removeEventListener("focus", recheck);
      window.removeEventListener("voice-settings-changed", recheck);
    };
  }, [cancel, input]);

  useEffect(() => cancel, [cancel]);
  useEffect(() => {
    if (phase === "off") return;
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
      setPhase("off");
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [cancel, phase]);
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  const finish = async (): Promise<void> => {
    const recording = current.current;
    if (!recording) return;
    if (!recording.result) {
      cancel();
      setPhase("off");
      return;
    }
    const result = recording.result;
    recording.result = undefined;
    setPhase("finishing");
    release(recording);
    try {
      const audio = await result;
      if (current.current !== recording) return;
      if (!audio?.size) throw new Error("The microphone produced no recording.");
      const bytes = new Uint8Array(await audio.arrayBuffer());
      if (current.current !== recording) return;
      const words = await window.larp.transcribeLocalVoice(recording.id, bytes);
      if (current.current !== recording) return;
      if (words) insert.current(words);
      else setError("No words heard.");
    } catch (e) {
      if (current.current === recording) setError((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ""));
    } finally {
      if (current.current === recording) {
        current.current = null;
        setPhase("off");
      }
    }
  };

  const begin = async (): Promise<void> => {
    if (current.current) return;
    const recording: LocalRecording = { id: crypto.randomUUID() };
    current.current = recording;
    setError(null);
    setPhase("starting");
    try {
      await window.larp.beginLocalVoiceCapture(recording.id);
      if (current.current !== recording) {
        window.larp.endLocalVoiceCapture(recording.id);
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).finally(() => window.larp.endLocalVoiceCapture(recording.id));
      recording.stream = stream;
      if (current.current !== recording) {
        release(recording);
        return;
      }
      const recorder = new MediaRecorder(stream, { mimeType: RECORDING_TYPE });
      recording.recorder = recorder;
      recording.result = new Promise((resolve) => {
        const chunks: Blob[] = [];
        recorder.addEventListener("dataavailable", (event) => {
          if (event.data.size) chunks.push(event.data);
        });
        recorder.addEventListener("stop", () => resolve(new Blob(chunks, { type: RECORDING_TYPE })), { once: true });
        recorder.addEventListener("error", () => resolve(null), { once: true });
      });
      // If the device is unplugged, bring the UI back and use any audio already recorded.
      recorder.addEventListener("stop", () => {
        if (current.current === recording && recording.result) void finish();
      }, { once: true });
      recorder.start();
      recording.timer = window.setTimeout(() => void finish(), LIMIT_MS);
      setPhase("listening");
    } catch (e) {
      if (current.current !== recording) return;
      cancel();
      const reason = (e as Error).name === "NotAllowedError" ? "Microphone access was denied." : (e as Error).message;
      setError(reason);
      setPhase("off");
    }
  };

  return <VoiceControl check={check} disabled={disabled} phase={phase} error={error} begin={begin} finish={finish} />;
}
