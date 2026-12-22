import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

/**
 * A native modal dialog: the browser traps focus and closes on Escape, and
 * focus returns to the control that opened it. It is a sheet on phones; `kind="drawer"` slides in
 * from the left.
 */
export function Dialog({
  title,
  close,
  kind = "",
  children,
}: {
  title: string;
  close: () => void;
  kind?: "" | "wide" | "drawer";
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    // React removes the element before it closes, so the browser cannot do this.
    const opener = document.activeElement as HTMLElement | null;
    if (d.showModal) d.showModal();
    else d.setAttribute("open", ""); // jsdom
    return () => {
      d.close?.();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={"dlg " + kind}
      aria-labelledby={id}
      onCancel={(e) => {
        // Only our own Escape: a file picker inside also fires "cancel".
        if (e.target !== ref.current) return;
        e.preventDefault();
        close();
      }}
      onMouseDown={(e) => {
        if (e.target !== ref.current) return;
        const r = ref.current.getBoundingClientRect();
        if (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        )
          close();
      }}
    >
      <div className="dlg-head">
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          className="btn btn-plain btn-icon"
          aria-label="Close"
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="dlg-body">{children}</div>
    </dialog>
  );
}
