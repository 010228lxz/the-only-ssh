/** Error kinds sent by the Rust commands (see `src-tauri/src/error.rs`). */
export type ErrorKind =
  | "other"
  | "not_found"
  | "session_closed"
  | "password_required"
  | "auth_failed"
  | "key_file"
  | "host_key_unknown"
  | "host_key_changed"
  | "connect_failed"
  | "timeout"
  | "cancelled"
  | "already_exists"
  | "data_corrupt"
  | "integrity"
  | "unsupported"
  | "invalid_input"
  | "io";

export interface AppError {
  kind: ErrorKind;
  message: string;
  details?: Record<string, unknown>;
}

/** Normalises whatever `invoke` rejected with (structured error, string or Error). */
export function toAppError(e: unknown): AppError {
  if (e && typeof e === "object" && "kind" in e && "message" in e) {
    const o = e as { kind: unknown; message: unknown; details?: unknown };
    return {
      kind: String(o.kind) as ErrorKind,
      message: String(o.message),
      details: o.details && typeof o.details === "object" ? (o.details as Record<string, unknown>) : undefined,
    };
  }
  if (e instanceof Error) return { kind: "other", message: e.message };
  return { kind: "other", message: String(e) };
}

export const errorMessage = (e: unknown): string => toAppError(e).message;

export const isKind = (e: unknown, ...kinds: ErrorKind[]): boolean => kinds.includes(toAppError(e).kind);
