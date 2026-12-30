import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "./format";
import { shell } from "./shell";

const MUTED = "pcc.muted";

export interface Speech {
  listening: boolean;
  /** `names` are words to expect. */
  listen(names: string[]): void;
  /** What was said so far still arrives. */
  finish(): void;
  cancel(): void;
  muted: boolean;
  setMuted(muted: boolean): void;
  /** Reads aloud, unless muted or listening: it would hear itself. */
  say(text: string): void;
}

interface Handlers {
  onText(text: string): void;
  /** The last word on it. `text` is empty when it was cancelled or there is an error. */
  onEnd(text: string, error: string | null): void;
}

export function useSpeech(handlers: Handlers): Speech {
  const [listening, setListening] = useState(false);
  const [muted, setMutedState] = useState(() => localStorage.getItem(MUTED) === "yes");
  const latest = useRef(handlers);
  useEffect(() => void (latest.current = handlers));
  /** The session on screen, or null. */
  const session = useRef<number | null>(null);
  const last = useRef(0);

  const cancel = useCallback(() => {
    const id = session.current;
    if (id === null) return;
    session.current = null;
    setListening(false);
    void shell.speech.cancel(id).catch(() => {});
  }, []);

  useEffect(() => {
    const unlisten = [
      shell.speech.onText((id, text) => void (session.current === id && latest.current.onText(text))),
      shell.speech.onEnded((id, text, error) => {
        if (session.current !== id) return;
        session.current = null;
        setListening(false);
        latest.current.onEnd(text, error);
      }),
    ];
    // The microphone is never on while nobody can see it.
    const onHidden = () => document.visibilityState === "hidden" && cancel();
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      unlisten.forEach((stop) => void stop.then((off) => off()));
    };
  }, [cancel]);

  const listen = useCallback((names: string[]) => {
    window.speechSynthesis?.cancel();
    const id = (last.current = Math.max(Date.now(), last.current + 1));
    session.current = id;
    setListening(true);
    shell.speech.start(id, names).catch((err: unknown) => {
      if (session.current !== id) return;
      session.current = null;
      setListening(false);
      latest.current.onEnd("", errorText(err));
    });
  }, []);
  const finish = useCallback(() => {
    if (session.current !== null) void shell.speech.stop(session.current).catch(() => {});
  }, []);

  const setMuted = useCallback((next: boolean) => {
    if (next) window.speechSynthesis?.cancel();
    localStorage.setItem(MUTED, next ? "yes" : "no");
    setMutedState(next);
  }, []);
  const say = useCallback(
    (text: string) => {
      if (muted || session.current !== null || !text) return;
      const spoken = new SpeechSynthesisUtterance(text);
      spoken.lang = "en-US";
      window.speechSynthesis?.speak(spoken);
    },
    [muted],
  );
  return useMemo(() => ({ listening, listen, finish, cancel, muted, setMuted, say }), [listening, listen, finish, cancel, muted, setMuted, say]);
}
