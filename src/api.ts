import { invoke } from "@tauri-apps/api/core";
import type {
  AcceptedKey,
  ConflictPolicy,
  ConnectResult,
  DownloadedUpdate,
  Host,
  ListResult,
  LocalPathInfo,
  RawSshConfig,
  RemoteStat,
  SshConfigResult,
  UpdateInfo,
} from "./types";

export const listHosts = () => invoke<Host[]>("list_hosts");

export const readSshConfig = () => invoke<SshConfigResult>("read_ssh_config");

export const readSshConfigRaw = () => invoke<RawSshConfig>("read_ssh_config_raw");

/** Resolves to the path of the backup made before overwriting, if any. */
export const writeSshConfigRaw = (content: string) => invoke<string | null>("write_ssh_config_raw", { content });

export const transferCancel = (taskId: string) => invoke<void>("transfer_cancel", { taskId });

export const saveHost = (host: Host) => invoke<Host>("save_host", { host });

export const deleteHost = (id: string) => invoke<void>("delete_host", { id });

export const connectHost = (
  hostId: string,
  password: string | undefined,
  cols: number,
  rows: number,
  accept?: AcceptedKey,
  acceptFor?: string,
  hopPasswords?: Record<string, string>, temporary?: Host, attempt?: string
) => invoke<ConnectResult>("connect_host", { hostId, password: password ?? null, cols, rows, accept: accept ?? null, acceptFor, hopPasswords, temporary, attempt });

export async function openLocal(): Promise<ConnectResult> {
  const session_id = await invoke<string>("open_local", { cols: 80, rows: 24 });
  return { session_id, host_id: "@local", title: "Local Terminal", latency_ms: 0 };
}

export const termWrite = (sessionId: string, data: string) =>
  invoke<void>("term_write", { sessionId, data });

export const termResize = (sessionId: string, cols: number, rows: number) =>
  invoke<void>("term_resize", { sessionId, cols, rows });

export const disconnect = (sessionId: string) => invoke<void>("disconnect", { sessionId });

export const sftpList = (sessionId: string, path: string) =>
  invoke<ListResult>("sftp_list", { sessionId, path });

/** Looks up remote paths (without following a final symlink); `null` for paths that do not exist. */
export const sftpStat = (sessionId: string, paths: string[]) =>
  invoke<(RemoteStat | null)[]>("sftp_stat", { sessionId, paths });

export const sftpMkdir = (sessionId: string, path: string) =>
  invoke<void>("sftp_mkdir", { sessionId, path });

export const sftpRemove = (sessionId: string, path: string, isDir: boolean) =>
  invoke<void>("sftp_remove", { sessionId, path, isDir });

export const sftpDownload = (sessionId: string, remote: string, local: string, policy?: ConflictPolicy | 'strict' | 'resume') =>
  invoke<string>("sftp_download", { sessionId, remote, local, policy: policy ?? null });

export const sftpUpload = (sessionId: string, local: string, remote: string, policy?: ConflictPolicy | 'strict') =>
  invoke<string>("sftp_upload", { sessionId, local, remote, policy: policy ?? null });

/** `dir/name` joined by the OS, plus whether it already exists. */
export const localPathInfo = (dir: string, name: string) =>
  invoke<LocalPathInfo>("local_path_info", { dir, name });

export const monitorStart = (sessionId: string) => invoke<void>("monitor_start", { sessionId });

export const monitorStop = (sessionId: string) => invoke<void>("monitor_stop", { sessionId });

export const checkUpdate = () => invoke<UpdateInfo>("check_update");

export const downloadUpdate = (dir?: string) =>
  invoke<DownloadedUpdate>("download_update", { dir: dir || null });

export const installUpdate = (dir?: string) => invoke<void>("install_update", { dir: dir || null });

export const openReleasePage = () => invoke<void>("open_release_page");
