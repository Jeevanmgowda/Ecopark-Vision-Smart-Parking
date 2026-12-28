import type { ReactNode } from "react";

export type Tone = "good" | "warn" | "bad";
export type ToastItem = {
  id: number;
  text: string;
  tone: Tone;
  /** Reverses what was just done. */
  undo?: () => unknown;
};
export type Question = {
  title: string;
  body: ReactNode;
  action: string;
  /** The safe answer. Say it when “Cancel” could be read two ways. */
  keep?: string;
  danger?: boolean;
  answer: (yes: boolean) => void;
};
type State = { toasts: ToastItem[]; question: Question | null };

let state: State = { toasts: [], question: null };
let next = 0;
const listeners = new Set<() => void>();
function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
}
export const feedback = {
  subscribe(f: () => void) {
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  },
  get: () => state,
  dismiss: (id: number) =>
    update({ toasts: state.toasts.filter((t) => t.id !== id) }),
};

/** Announce a result. Errors, and results that can be undone, stay longer. */
export function toast(
  text: string,
  bad: boolean | "warn" = false,
  undo?: () => unknown,
) {
  const tone: Tone = bad === "warn" ? "warn" : bad ? "bad" : "good";
  const id = ++next;
  // The same news can arrive twice, from the action and from the next refresh.
  undo ??= state.toasts.find((t) => t.text === text)?.undo;
  update({
    toasts: [
      ...state.toasts.filter((t) => t.text !== text && t.tone === tone).slice(-1),
      { id, text, tone, undo },
    ],
  });
  setTimeout(() => feedback.dismiss(id), tone === "good" && !undo ? 4500 : 9000);
}

/** Ask before something that is hard to undo. */
export const ask = (q: Omit<Question, "answer">) =>
  new Promise<boolean>((resolve) => {
    state.question?.answer(false);
    update({
      question: {
        ...q,
        answer: (yes) => {
          update({ question: null });
          resolve(yes);
        },
      },
    });
  });
