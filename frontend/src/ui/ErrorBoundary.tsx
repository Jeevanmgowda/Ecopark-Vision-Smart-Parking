import { Component, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "./Button";

/** Shows a way forward when a page fails to draw, instead of a blank screen. */
export class ErrorBoundary extends Component<
  { children: ReactNode; caught?: (error: unknown) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.caught?.(error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="page empty-state connecting" role="alert">
        <h1>This page stopped working</h1>
        <p>Your reservation and settings are safe. Load the page again to continue.</p>
        <Button onClick={() => location.reload()}>
          <RefreshCw /> Load again
        </Button>
        <a className="link" href="/">
          Go to the home page
        </a>
      </main>
    );
  }
}
