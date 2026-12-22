import { useEffect, useRef, useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { feedback } from "./messages";

/** Renders toasts and confirmation questions. Mount once per application. */
export function Feedback() {
  const { toasts, question } = useSyncExternalStore(
    feedback.subscribe,
    feedback.get,
  );
  const box = useRef<HTMLDivElement>(null);
  const newest = toasts.at(-1)?.id;
  useEffect(() => {
    // Reopening the popover lifts it above any dialog opened since.
    const el = box.current;
    if (!el?.showPopover) return;
    if (el.matches(":popover-open")) el.hidePopover();
    if (newest) el.showPopover();
  }, [newest]);
  return (
    <>
      <div className="toasts" ref={box} popover="manual">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={"toast" + (t.bad ? " bad" : "")}
            role={t.bad ? "alert" : "status"}
          >
            {t.bad ? <CircleAlert /> : <CircleCheck />}
            <span className="grow">{t.text}</span>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => feedback.dismiss(t.id)}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      {question && (
        <Dialog
          key={question.title}
          title={question.title}
          close={() => question.answer(false)}
        >
          <div className="stack">
            <p className="lede">{question.body}</p>
            <div className="row">
              <Button
                variant="ghost"
                className="grow"
                onClick={() => question.answer(false)}
              >
                {question.keep ?? "Cancel"}
              </Button>
              <Button
                variant={question.danger ? "danger" : "primary"}
                className={"grow" + (question.danger ? " solid" : "")}
                onClick={() => question.answer(true)}
              >
                {question.action}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
