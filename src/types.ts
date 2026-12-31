import type { ErrorKind } from "./errors";

export interface Host {
  id: string;
  name: string;
  group: string;
  host: string;
  port: number;
  username: string;
  auth: "password" | "key" | "agent" | "interactive";
  mfa?: boolean;
  production?: boolean;
  agent_socket?: string | null;
  key_path?: string | null;
  save_password: boolean;
  jump_ids?: string[];
  auto_reconnect?: boolean;
  tmux?: string | null;
}

export type CloseReason = "user" | "remote_closed" | "connection_lost" | "internal_error";

export type FileMode = "hidden" | "dock" | "tab";
export interface SessionInfo {
  temporary?: Host;
  local?: boolean;
  retry?: { attempt: number; due: number; running?: boolean };
  fileMode?: FileMode;
  fileSplit?: number;
  follow?: boolean;
  showHidden?: boolean;
  tailFiles?: FileEntry[];
  editing?: boolean;
  id: string;
  hostId: string;
  title: string;
  latency: number;
  connected: boolean;
  restoreCwd?: string;
  closedReason?: CloseReason;
  closedMessage?: string | null;
}

export interface FileEntry {
  name: string;
  path: string;
  /** A directory, or a symbolic link that resolves to a directory. */
  is_dir: boolean;
  is_symlink: boolean;
  /** A link whose target type has not been looked up yet (resolve it with `sftpStat`). */
  link_unresolved: boolean;
  size: number;
  mtime: number;
  perm: number;
  uid: number;
  gid: number;
}

export interface ListResult {
  path: string;
  entries: FileEntry[];
  /** Entries left out because their names cannot be shown (not valid UTF-8; Windows only). */
  skipped: number;
}

export interface RemoteStat {
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  mtime: number;
}

export type ConflictPolicy = "fail" | "overwrite" | "skip";

export interface AcceptedKey {
  fingerprint: string;
  replace: boolean;
}

export interface TransferRoute {
  sid: string;
  hostId: string;
  temporary: boolean;
  production: boolean;
  signature: string;
  address: string;
  local: string;
  remote: string;
}

export interface Transfer {
  route?: TransferRoute;
  taskId: string;
  name: string;
  kind: "download" | "upload";
  transferred: number;
  total: number;
  done: boolean;
  error?: string | null;
  errorKind?: ErrorKind | null;
  skipped?: string[];
  skippedTotal?: number;
  speed: number;
  updatedAt: number;
}

export type TransferInput = Omit<Transfer, "speed" | "updatedAt">;

export interface TermDataPayload {
  session_id: string;
  data: string;
}

export interface TermClosedPayload {
  session_id: string;
  reason: CloseReason;
  message: string | null;
}

export interface ProgressPayload {
  retry?: { session_id: string; remote: string; local: string; conflict: string };
  uploaded?: { session_id: string; remote: string };
  task_id: string;
  name: string;
  kind: "download" | "upload";
  transferred: number;
  total: number;
  done: boolean;
  error: string | null;
  error_kind: ErrorKind | null;
  skipped: string[];
  skipped_total: number;
}

export interface ConnectResult {
  warning?: string | null;
  session_id: string;
  title: string;
  host_id: string;
  latency_ms: number;
}

export interface SshConfigEntry {
  alias: string;
  host_name: string;
  port: number;
  user: string | null;
  identity_file: string | null;
  proxy_jump: string | null;
}

export interface SshConfigWarning {
  file: string;
  line: number | null;
  message: string;
}

export interface SshConfigResult {
  entries: SshConfigEntry[];
  warnings: SshConfigWarning[];
}

export interface RawSshConfig {
  path: string;
  content: string;
  exists: boolean;
  encoding: string;
  lossy: boolean;
}

export interface UpdateInfo {
  tag_name: string;
  html_url: string;
  platform: "windows" | "macos" | "other";
  install_mode: "silent_installer" | "open_package" | "release_page";
  asset: { name: string; size: number; sha256_available: boolean; signature_verified: boolean } | null;
}

export interface DownloadedUpdate {
  path: string;
  sha256: string;
}

export interface LocalPathInfo {
  path: string;
  exists: boolean;
  is_dir: boolean;
}

export interface ProcInfo {
  pid: number;
  name: string;
  cpu: number;
  mem: number;
}

export interface DirUsage {
  name: string;
  used: number;
  avail: number;
  total: number;
}

export interface MonitorStats {
  cpu: number;
  mem_used: number;
  mem_total: number;
  swap_used: number;
  swap_total: number;
  rx_rate: number;
  tx_rate: number;
  disk_used: number;
  disk_total: number;
  load1: number;
  load5: number;
  load15: number;
  uptime: number;
  os: string;
  kernel: string;
  hostname: string;
  ip: string;
  procs: ProcInfo[];
  dirs: DirUsage[];
}

export interface MonitorStatsPayload {
  session_id: string;
  stats: MonitorStats;
}

export interface MonitorErrorPayload {
  session_id: string;
  error: string;
}
