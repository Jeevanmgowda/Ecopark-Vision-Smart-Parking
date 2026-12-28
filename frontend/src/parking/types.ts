import type { Source } from "./Library";
import type { Config } from "./Preferences";
import type { Shape } from "./bayShape";

export type Bay = {
  id: string;
  state: string;
  distance: number;
  x: number;
  y: number;
  aisle?: number;
};
export type Pass = {
  id: number;
  bay: string;
  state: string;
  created: number;
  expires: number;
  pass: string;
  checked: number;
};
export type Profile = {
  name: string;
  email: string;
  vehicle: string;
  preference: string;
  role: string;
  /** 1 when signing in also needs a code from an app. */
  factor?: number;
};
export type { Shape } from "./bayShape";
export type Snapshot = {
  postgres?: boolean;
  source?: Source;
  lot: string;
  role: string;
  profile: Profile | null;
  fresh: boolean;
  free: string[];
  used: number;
  bays: Bay[];
  booking: Pass | null;
  history: Pass[];
  minutes: number;
  defaultMinutes: number;
  config: Config;
  flags?: Record<string, boolean>;
  code: string;
  now: number;
  until: number;
  active: Pass[];
  staff: Profile[];
  events: { ts: number; note: string }[];
  stats: { ts: number; used: number; capacity: number; free: number }[];
  models: Record<
    string,
    { accuracy: number; precision: number; recall: number; f1: number; n?: number }
  >;
  camera: string;
  videos: string[];
  uploadLimit: number;
  layout: Shape[];
  forecast?: number[];
  forecastModel?: string;
  base?: string;
  /** Set by this browser when the service stops answering. */
  lost?: boolean;
  feed?: {
    fps: number;
    method: string;
    clock: string;
    frame_size: number[];
    /** Null until the camera delivers its first frame. */
    source: { name: string; kind?: string };
    /** "changed" while the camera no longer shows the calibrated view. */
    view?: string;
    needs_review?: number;
    accuracy: Record<string, { accuracy: number }>;
  };
};
/**
 * `message` says why it failed; status 0 means the service was not reached.
 * `pass` is the one an attendant just checked in.
 */
export type Result = {
  ok: boolean;
  message: string;
  data?: Snapshot;
  status: number;
  pass?: Pick<Pass, "id" | "bay">;
};
export type Attempt = (
  action: string,
  value?: string,
  extra?: Record<string, string>,
) => Promise<Result>;
/** Like Attempt, but reports a failure to the user itself. */
export type Action = (
  action: string,
  value?: string,
  extra?: Record<string, string>,
) => Promise<boolean>;
