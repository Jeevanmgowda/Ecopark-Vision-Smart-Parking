import type { ReactNode } from "react";

export type ToastItem = { id: number; text: string; bad: boolean };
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

/** Announce a result. Errors stay until dismissed or replaced. */
export function toast(text: string, bad = false) {
  const id = ++next;
  update({
    toasts: [
      ...state.toasts.filter((t) => t.text !== text && t.bad === bad).slice(-1),
      { id, text, bad },
    ],
  });
  setTimeout(() => feedback.dismiss(id), bad ? 9000 : 4500);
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
