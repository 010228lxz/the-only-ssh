// Only loaded by the Playwright harness. No SSH server or local credentials are used.
import { mockIPC, mockWindows } from "/mocks.js";

const windowLabel = new URLSearchParams(location.search).get("window") ?? "main";
mockWindows(windowLabel);
const hosts = ["Web server", "Build server", "Analytics"].map((name, i) => ({
  id: String(i), name, group: "Default", host: ["192.0.2.24", "192.0.2.36", "192.0.2.52"][i],
  username: "alex", port: 22, auth: "key", key_path: "~/.ssh/id_ed25519", save_password: false,
}));
if (location.search === "?selects") {
  for (let i = 3; i < 14; i++) {
    hosts.push({ ...hosts[0], id: String(i), name: "Gateway " + i + " " + "west-".repeat(18) });
  }
}
const directory = "/srv/atlas";
const listing = {
  "/": ["etc", "home", "opt", "srv", "usr", "var"],
  "/srv": ["atlas", "backups", "shared"],
  [directory]: ["assets", "config", "logs", "public", "app.py", "deploy.sh", "README.md"],
};
let sequence = 0;
let tunnelSequence = 0;
const tunnels = new Map();
const connections = new Map();
const greeted = new Set();
window.calls = [];
window.failures = [];
window.emit = (event, payload) => window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event, payload });
mockIPC((cmd, args) => {
  window.calls.push({ cmd, ...args });
  switch (cmd) {
    case "prepare_storage":
      if (location.search === "?migration" && args.copy === null) return { hosts:3, fingerprints:2, keys:1 };
      return null;
    case "answer_challenge": return null;
    case "list_hosts": return hosts;
    case "managed_keys": return [];
    case "plugin:clipboard-manager|write_text":
      return Promise.resolve(window.holdCopy).then(() => { window.clipboardText = args.text; });
    case "plugin:clipboard-manager|read_text": return window.holdPaste ?? window.clipboardText ?? "";
    case "plugin:notification|request_permission": return window.notificationPermission ?? "granted";
    case "plugin:notification|notify": {
      if (window.notificationFailure) throw new Error("Desktop alerts unavailable");
      return null;
    }
    case "open_local": return "local-" + (++sequence);
    case "tunnel": {
      const {sessionId, action} = args;
      let current = tunnels.get(sessionId) ?? [];
      if (action.kind === "start") current.push({...action, id:String(++tunnelSequence), clients:0});
      if (action.kind === "stop") current = current.filter(t=>t.id!==action.id);
      tunnels.set(sessionId, current);
      return current.slice();
    }
    case "admin":
      if(args.action.operation==="logs")return "Listening on port 8000";
      if(args.action.operation!=="list")return "";
      return args.action.scope==="docker"
        ? "abc012345678\tatlas\tatlas:latest\tUp 2 hours\nabc012345679\tpostgres\tpostgres:16\tUp 3 days\nabc012345680\tworker\tatlas:latest\tExited (0)"
        : "nginx.service loaded active running Web server\nbackup.service loaded inactive dead Backup schedule";
    case "sync_file":
      if(args.save)window.shared=args.save;
      return window.shared??null;
    case "plugin:app|version": return window.version;
    case "read_ssh_config": return {
      entries: hosts.map(h => ({
        alias: h.name, host_name: h.host, port: h.port, user: h.username, identity_file: h.key_path,
      })).concat(location.search==="?nine"?[{alias:"Production",host_name:"prod.example",port:2201,user:"alex",identity_file:null}]:[]), warnings: [],
    };
    case "save_host": {
      const saved = { ...args.host, id: args.host.id || String(hosts.length) };
      hosts[Number(saved.id)] = saved;
      if (window.delaySave) {
        window.delaySave = false;
        return new Promise(resolve => { window.finishSave = () => resolve(saved); });
      }
      return saved;
    }
    case "connect_host": {
      if (window.failures.length) throw window.failures.shift();
      const host = args.temporary ?? hosts.find(h => h.id === args.hostId);
      const sid = sequence++ === 0 ? "demo" : "demo" + sequence;
      connections.set(sid, host);
      const result = { session_id: sid, host_id: host.id, title: host.name, latency_ms: 18 };
      if (window.delayConnection) {
        window.delayConnection = false;
        return new Promise(resolve => {
          window.resumeConnection = () => { resolve(result); return sid; };
        });
      }
      return result;
    }
    case "export_highlights": return true;
    case "plugin:dialog|save": return "/local/app.py";
    case "exec_stream": {
      const {sessionId,id,action} = args;
      if (action.kind === "tail") {
        if (!window.streamLogs) throw new Error("No exec channel");
        window.emit("exec:stream", {sessionId,id,rows:[{text:"INFO started"},{text:"ERROR stopped"}]});
      } else if (action.query !== "pending") {
        window.emit("exec:stream", {sessionId,id,rows:[{path:"/srv/atlas/app.py",line:3,text:"app = Flask(__name__)"}]});
        window.emit("exec:stream", {sessionId,id,done:true});
      }
      return null;
    }
    case "file_action": {
      const a=args.action;
      if(a.kind==="accounts") return {users:[["alex",1000]],groups:[["staff",1000]]};
      if(a.kind==="read") return {content:window.draft ?? 'from flask import Flask\n\napp = Flask(__name__)\n\n@app.get("/health")\ndef health():\n    return {"status": "ok"}\n',revision:"1"};
      if(a.kind==="save") {
        if(window.conflict)throw {kind:"other",message:"The remote file changed."};
        window.draft=a.content;
        return {revision:"2"};
      }
      return null;
    }
    case "local_files": {
      const a=args.action;
      if(a.kind==="prepare") return {id:"scratch",paths:a.names.map(v=>"/tmp/scratch/"+v)};
      if(a.kind==="compare") return [{name:"local.txt",size:1,is_dir:false,is_symlink:false,mtime:0}];
      if(a.kind==="launch") window.external=a.content;
      if(a.kind==="poll") return window.external;
      if(a.kind==="zip" || a.kind==="extract") return "/tmp/scratch/result";
      return null;
    }
    case "plugin:dialog|open": return "/example";
    case "sftp_relay":
    case "sftp_download":
    case "sftp_upload": {
      if(args.policy!=="strict") return cmd;
      const task_id=cmd+window.calls.length;
      const payload={task_id,name:"example",kind:cmd.substring(5),done:true,error:null,skipped_total:0,total:10,transferred:10};
      queueMicrotask(()=>window.emit("transfer:progress",payload));
      return task_id;
    }
    case "sftp_stat": return args.paths.map((path) => path.endsWith("/exists.txt") ? { is_dir: false } : null);
    case "sftp_list": {
      const path = args.path === "." ? directory : args.path;
      const entries = (listing[path] ?? []).map((name, i) => ({
        name, path: (path === "/" ? "" : path) + "/" + name, is_dir: !name.includes("."),
        is_symlink: false, link_unresolved: false, size: [4096, 4096, 4096, 4096, 744, 683, 1219][i],
        mtime: Date.UTC(2026, 5, 18 - i, 14, 28 + i * 2) / 1000, uid: 1000, gid: 1000,
        perm: !name.includes(".") || name.endsWith(".sh") ? 0o755 : 0o644,
      }));
      return { path, entries, skipped: 0 };
    }
    case "monitor_start": {
      const host = connections.get(args.sessionId);
      const hostname = ["web-01", "build-01", "analytics"][host.id] ?? "web-01";
      const gb = 1024 ** 3;
      for (let i = 0; i < 60; i++) {
        const stats = {
          hostname, os: "Ubuntu 24.04 LTS", kernel: "6.8.0", ip: host.host,
          cpu: i === 59 ? 27 : 24 + 8 * Math.sin(i / 4) + 9 * Math.cos(i * 1.7) + (i % 13 === 0 ? 26 : 0),
          mem_used: 6.3 * gb, mem_total: 16 * gb, swap_used: 0.15 * gb, swap_total: 2 * gb,
          rx_rate: (2 + Math.sin(i / 2) + Math.cos(i * 2.1)) * 1024 ** 2,
          tx_rate: (2 + Math.cos(i / 5) + Math.sin(i * 1.3)) * 1024 ** 2,
          disk_used: 49 * gb, disk_total: 120 * gb, load1: 0.85, load5: 0.62, load15: 0.71, uptime: 472060,
          procs: ["python3", "postgres", "nginx", "redis-server", "sshd"].map((name, j) => ({
            name, pid: 2200 + j, cpu: [16.4, 8.1, 4.5, 1.2, 0.2][j], mem: [6.1, 9.4, 1.3, 3.5, 0.1][j],
          })),
          dirs: ["/var", "/usr", "/srv", "/home", "/opt"].map((name, j) => ({
            name, used: [21, 12, 8, 5, 2][j] * gb, total: 120 * gb, avail: 71 * gb,
          })),
        };
        window.stats=stats;
        window.emit("monitor:stats", { session_id: args.sessionId, stats });
      }
      // Restarting a stale monitor must not replay the shell transcript.
      if (greeted.has(args.sessionId)) break;
      greeted.add(args.sessionId);
      const prompt = "\x1b[1;32malex@web-01\x1b[0m:\x1b[1;34m/srv/atlas\x1b[0m$ ";
      const text = [
        "\x1b]7;file://web-01/srv/atlas\x07Welcome to Ubuntu 24.04 LTS (GNU/Linux 6.8.0 x86_64)", "",
        prompt + "uptime",
        " 14:32:08 up 5 days, 11:07,  1 user,  load average: 0.85, 0.62, 0.71", "",
        prompt + "systemctl is-active atlas",
        "\x1b[32mactive\x1b[0m", "",
        prompt + "ls",
        "app.py   assets   config   deploy.sh   logs   public   README.md", "",
        prompt + "curl -s localhost:8000/health",
        '{"status":"ok","version":"2.8.1","database":"connected"}', "", prompt,
      ].join("\r\n").replaceAll("web-01", hostname);
      const data = btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(""));
      window.emit("term:data", { session_id: args.sessionId, data });
      break;
    }
  }
}, { shouldMockEvents: true });

// Tauri's built-in mock only implements broadcasts within one WebView.
// Route targeted events between simulated native windows in the same context.
const bridge = new BroadcastChannel("test-terminal-windows");
bridge.onmessage = ({ data }) => {
  if (data.target.label === windowLabel) window.emit(data.event, data.payload);
};
const invoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
  if (command === "plugin:event|emit_to") {
    bridge.postMessage(args);
    return Promise.resolve();
  }
  return invoke(command, args, options);
};
