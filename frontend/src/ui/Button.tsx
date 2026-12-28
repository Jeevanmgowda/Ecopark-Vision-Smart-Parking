import { useEffect, useRef, useState, type ComponentProps } from "react";
import { LoaderCircle } from "lucide-react";

type Variant = "primary" | "ghost" | "soft" | "plain" | "danger";
type Props = Omit<ComponentProps<"button">, "onClick"> & {
  variant?: Variant;
  /** Return a promise and the button stays disabled until it settles. */
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => unknown;
  busy?: boolean;
};

export function Button({
  variant = "primary",
  className = "",
  busy,
  onClick,
  disabled,
  children,
  type = "button",
  ...rest
}: Props) {
  const [running, run] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const wait = busy || running;
  return (
    <button
      {...rest}
      type={type}
      className={
        "btn" + (variant === "primary" ? "" : " btn-" + variant) + " " + className
      }
      disabled={disabled || wait}
      aria-busy={wait || undefined}
      onClick={
        onClick &&
        (async (e) => {
          const work = onClick(e);
          if (!(work instanceof Promise)) return;
          run(true);
          try {
            await work;
          } finally {
            if (alive.current) run(false);
          }
        })
      }
    >
      {wait && <LoaderCircle className="spin" aria-hidden="true" />}
      {children}
    </button>
  );
}
