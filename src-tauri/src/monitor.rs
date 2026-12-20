//! Server monitor: a persistent exec channel runs a sampling loop; its output is split into
//! marker-delimited blocks and the /proc data in them is parsed.
use serde::Serialize;
use std::collections::HashMap;
use std::time::Instant;

pub const MARKER: &str = "<<<THE_ONLY_SSH>>>";

/// Upper bound for buffered output that has not been split into blocks yet
const MAX_BUF: usize = 1024 * 1024;

/// Sampling loop in POSIX sh: prints one marker-delimited block every 2 seconds. It targets
/// common Linux systems; BusyBox `ps` has no `pcpu`/`pmem`, so there the process list stays empty.
///
/// The directory usage scan (`du`) is heavy: it runs as a background job every 15 rounds (about
/// 30 seconds), its `D:` lines turn up in whichever block is current when it finishes, and no new
/// scan is started while the previous one is still running.
///
/// The script is passed through `sh -c '...'` (see [`command`]) and that outer command line is
/// parsed by the remote user's login shell first, which may be bash, zsh, fish, csh or nushell.
/// So it must stay free of single quotes, `!` (csh/tcsh expand history even inside single
/// quotes) and backslash pairs (fish): plain double quotes only, and a backslash solely for
/// printf escapes and `\$`. That is why the PID of the background scan is read with
/// `eval "s=\$$b"` where `b` holds a printf-made `!`, instead of spelling `$!`.
pub const MON_SCRIPT: &str = concat!(
    r#"i=0; s=; b=$(printf "\041"); while :; do echo "<<<THE_ONLY_SSH>>>"; "#,
    r#"head -1 /proc/stat; "#,
    r#"grep -E "^(MemTotal|MemFree|MemAvailable|Buffers|Cached|SwapTotal|SwapFree):" /proc/meminfo; "#,
    r#"cat /proc/net/dev; "#,
    r#"df -Pk / 2>/dev/null; "#,
    r#"cat /proc/loadavg; "#,
    r#"head -1 /proc/uptime; "#,
    r#"grep -h "^PRETTY_NAME=" /etc/os-release 2>/dev/null; "#,
    r#"echo "K:$(uname -r)"; echo "H:$(hostname)"; "#,
    r#"set -- $(hostname -I 2>/dev/null); echo "I:$1"; "#,
    // The process list is captured once and reused for the per-process CPU ticks, which are
    // read from /proc/<pid>/stat with shell builtins only (no sed/awk forks).
    r#"o=$(ps -eo pid,comm,pcpu,pmem --sort=-pcpu 2>/dev/null | head -9); printf "%s\n" "$o"; "#,
    r#"printf "%s\n" "$o" | while read -r p r; do "#,
    r#"case $p in *[0-9]*) ;; *) continue;; esac; "#,
    r#"{ read -r l < /proc/$p/stat; } 2>/dev/null || continue; "#,
    r#"set -- ${l##*") "}; echo "P:$p:$(( ${12:-0} + ${13:-0} ))"; done; "#,
    r#"i=$((i+1)); if [ $((i%15)) -eq 1 ]; then "#,
    r#"if [ -n "$s" ] && kill -0 "$s" 2>/dev/null; then :; else "#,
    r#"{ echo D:BEGIN; for d in /*/; do case "$d" in /proc/|/sys/|/dev/|/run/) continue;; esac; "#,
    r#"u=$(du -xsk "$d" 2>/dev/null | cut -f1); set -- $(df -Pk "$d" 2>/dev/null | tail -1); "#,
    r#"printf "D:%s\t%s\t%s\t%s\n" "$d" "${u:-0}" "$4" "$2"; done; echo D:END; } & eval "s=\$$b"; fi; "#,
    r#"fi; "#,
    r#"sleep 2; done"#
);

/// The command to `exec` on the monitor channel: [`MON_SCRIPT`] wrapped in `sh -c '...'`.
/// An SSH server hands an exec request to the user's login shell (`$SHELL -c <command>`), which
/// need not be POSIX-compatible, so the script always runs in an explicit `sh`.
pub fn command() -> String {
    format!("sh -c '{MON_SCRIPT}'")
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcInfo {
    pub pid: u32,
    pub name: String,
    pub cpu: f64,
    pub mem: f64,
}

/// A top-level directory under `/`: its own size plus the free/total space of its filesystem
#[derive(Debug, Clone, Serialize)]
pub struct DirUsage {
    pub name: String,
    pub used: u64,
    pub avail: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonitorStats {
    pub cpu: f64,
    pub mem_used: u64,
    pub mem_total: u64,
    pub swap_used: u64,
    pub swap_total: u64,
    pub rx_rate: f64,
    pub tx_rate: f64,
    pub disk_used: u64,
    pub disk_total: u64,
    pub load1: f64,
    pub load5: f64,
    pub load15: f64,
    pub uptime: u64,
    pub os: String,
    pub kernel: String,
    pub hostname: String,
    pub ip: String,
    pub procs: Vec<ProcInfo>,
    pub dirs: Vec<DirUsage>,
}

#[derive(Default)]
pub struct MonState {
    buf: Vec<u8>,
    prev_cpu: Option<(u64, u64)>,          // (total, idle)
    prev_net: Option<(u64, u64, Instant)>, // (rx, tx, at)
    scanning_dirs: Option<Vec<DirUsage>>,
    scan_bytes: usize,
    last_dirs: Vec<DirUsage>, // scans are rare: reuse the last result in between
    prev_procs: HashMap<u32, (u64, Instant)>, // pid -> (utime+stime ticks, at)
}

impl MonState {
    pub fn reset(&mut self) {
        self.buf.clear();
        self.prev_cpu = None;
        self.prev_net = None;
        self.last_dirs.clear();
        self.scanning_dirs = None;
        self.prev_procs.clear();
    }

    /// Feeds channel bytes and returns the complete samples parsed from them
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<MonitorStats> {
        self.feed_at(bytes, Instant::now())
    }

    fn feed_at(&mut self, bytes: &[u8], now: Instant) -> Vec<MonitorStats> {
        self.buf.extend_from_slice(bytes);
        if self.buf.len() > MAX_BUF {
            self.buf.clear(); // runaway output without markers
        }
        let marker = MARKER.as_bytes();
        let mut out = Vec::new();
        // Work on bytes and decode whole blocks only: a multi-byte character that is split
        // across two reads must not be damaged. The marker is ASCII, so it cannot split one.
        while let Some(pos) = self.buf.windows(marker.len()).position(|w| w == marker) {
            let block = String::from_utf8_lossy(&self.buf[..pos]).into_owned();
            self.buf.drain(..pos + marker.len());
            if !block.trim().is_empty() {
                if let Some(s) = self.parse_block(&block, now) {
                    out.push(s);
                }
            }
        }
        out
    }

    fn parse_block(&mut self, block: &str, now: Instant) -> Option<MonitorStats> {
        let mut cpu_now: Option<(u64, u64)> = None;
        let mut mem_total = 0u64;
        let mut mem_avail = 0u64;
        let mut mem_free = 0u64;
        let mut buffers = 0u64;
        let mut cached = 0u64;
        let mut rx = 0u64;
        let mut tx = 0u64;
        let mut disk_used = 0u64;
        let mut disk_total = 0u64;
        let mut load = (0.0, 0.0, 0.0);
        let mut uptime = 0u64;
        let mut os = String::new();
        let mut kernel = String::new();
        let mut hostname = String::new();
        let mut ip = String::new();
        let mut swap_total = 0u64;
        let mut swap_free = 0u64;
        let mut procs: Vec<ProcInfo> = Vec::new();
        let mut proc_ticks: HashMap<u32, u64> = HashMap::new();
        let mut dirs: Vec<DirUsage> = Vec::new();
        let mut have_cpu_line = false;

        for line in block.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            // Lines tagged by the script come first: their values (an IPv6 address, a directory
            // name, ...) may contain ':' and must never reach the generic `key: value` branch.
            // Per-process CPU ticks: P:pid:utime+stime
            if let Some(rest) = line.strip_prefix("P:") {
                if let Some((pid, ticks)) = rest.split_once(':') {
                    if let (Ok(pid), Ok(ticks)) = (pid.parse::<u32>(), ticks.parse::<u64>()) {
                        proc_ticks.insert(pid, ticks);
                    }
                }
                continue;
            }
            // A slow scan can span many two-second samples. Publish the whole
            // list together so later paths never displace earlier batches.
            if line == "D:BEGIN" {
                self.scanning_dirs = Some(Vec::new());
                self.scan_bytes = 0;
                continue;
            }
            if line == "D:END" {
                if let Some(mut complete) = self.scanning_dirs.take() {
                    if self.scan_bytes <= MAX_BUF {
                        complete.sort_by_key(|d| std::cmp::Reverse(d.used));
                        self.last_dirs = complete;
                    }
                }
                continue;
            }
            // Directory usage: D:/name/<TAB>used_kb<TAB>avail_kb<TAB>total_kb
            if let Some(rest) = line.strip_prefix("D:") {
                // Do not let an incomplete stream grow indefinitely across samples.
                if self.scanning_dirs.is_some() {
                    self.scan_bytes = self.scan_bytes.saturating_add(line.len());
                    if self.scan_bytes > MAX_BUF {
                        continue;
                    }
                }
                let p: Vec<&str> = rest.split('\t').collect();
                if p.len() == 4 {
                    if let (Ok(u), Ok(a), Ok(t)) = (
                        p[1].parse::<u64>(),
                        p[2].parse::<u64>(),
                        p[3].parse::<u64>(),
                    ) {
                        let target = self.scanning_dirs.as_mut().unwrap_or(&mut dirs);
                        target.push(DirUsage {
                            name: p[0].trim_end_matches('/').to_string(),
                            used: kib(u),
                            avail: kib(a),
                            total: kib(t),
                        });
                    }
                }
                continue;
            }
            if let Some(v) = line.strip_prefix("K:") {
                kernel = v.to_string();
                continue;
            }
            if let Some(v) = line.strip_prefix("H:") {
                hostname = v.to_string();
                continue;
            }
            if let Some(v) = line.strip_prefix("I:") {
                ip = v.to_string();
                continue;
            }
            // Must precede the generic branch below: the value may contain ':'
            if let Some(rest) = line.strip_prefix("PRETTY_NAME=") {
                os = rest.trim_matches('"').to_string();
                continue;
            }
            // Aggregate CPU line
            if let Some(rest) = line.strip_prefix("cpu ") {
                let nums: Vec<u64> = rest
                    .split_whitespace()
                    .filter_map(|s| s.parse().ok())
                    .collect();
                if nums.len() >= 4 {
                    let total = nums.iter().take(8).fold(0u64, |a, &n| a.saturating_add(n));
                    let idle = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
                    cpu_now = Some((total, idle));
                    have_cpu_line = true;
                }
                continue;
            }
            // `key: value` lines: meminfo and /proc/net/dev. Only lines that are positively
            // recognised are consumed here; anything else with a colon (kworker/0:1 in the
            // process list, an NFS root in the df line, ...) falls through to the matches below.
            if let Some((key, val)) = line.split_once(':') {
                let key = key.trim();
                if matches!(
                    key,
                    "MemTotal"
                        | "MemFree"
                        | "MemAvailable"
                        | "Buffers"
                        | "Cached"
                        | "SwapTotal"
                        | "SwapFree"
                ) {
                    let kb: u64 = val
                        .split_whitespace()
                        .next()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0);
                    match key {
                        "MemTotal" => mem_total = kib(kb),
                        "MemFree" => mem_free = kib(kb),
                        "MemAvailable" => mem_avail = kib(kb),
                        "Buffers" => buffers = kib(kb),
                        "Cached" => cached = kib(kb),
                        "SwapTotal" => swap_total = kib(kb),
                        "SwapFree" => swap_free = kib(kb),
                        _ => {}
                    }
                    continue;
                }
                if let Some((iface_rx, iface_tx)) = net_dev_counters(key, val) {
                    if !is_virtual_iface(key) {
                        rx = rx.saturating_add(iface_rx);
                        tx = tx.saturating_add(iface_tx);
                    }
                    continue;
                }
            }
            let toks: Vec<&str> = line.split_whitespace().collect();
            // df data line: <filesystem...> blocks used avail cap% mounted(=/). The filesystem
            // name may itself contain spaces, so the fields are located from the right.
            if toks.len() >= 6 && toks[toks.len() - 1] == "/" {
                let n = toks.len();
                if let (Ok(total), Ok(used)) =
                    (toks[n - 5].parse::<u64>(), toks[n - 4].parse::<u64>())
                {
                    disk_total = kib(total);
                    disk_used = kib(used);
                    continue;
                }
            }
            // loadavg: 0.52 0.58 0.59 1/234 5678
            if toks.len() == 5 && toks[3].contains('/') {
                load = (
                    toks[0].parse().unwrap_or(0.0),
                    toks[1].parse().unwrap_or(0.0),
                    toks[2].parse().unwrap_or(0.0),
                );
                continue;
            }
            // uptime: 12345.67 23456.89
            if toks.len() == 2 {
                if let (Ok(up), Ok(_)) = (toks[0].parse::<f64>(), toks[1].parse::<f64>()) {
                    uptime = up as u64;
                    continue;
                }
            }
            // ps row: pid comm... pcpu pmem
            if toks.len() >= 4 {
                if let (Ok(pid), Ok(cpu), Ok(mem)) = (
                    toks[0].parse::<u32>(),
                    toks[toks.len() - 2].parse::<f64>(),
                    toks[toks.len() - 1].parse::<f64>(),
                ) {
                    procs.push(ProcInfo {
                        pid,
                        name: toks[1..toks.len() - 2].join(" "),
                        cpu,
                        mem,
                    });
                }
            }
        }

        if !have_cpu_line || mem_total == 0 {
            return None; // incomplete block (cut-off output)
        }

        let cpu = match (self.prev_cpu, cpu_now) {
            (Some((pt, pi)), Some((t, i))) if t > pt => {
                let dt = t - pt;
                // Counters of virtualised /proc/stat can move independently (idle growing faster
                // than the total), so neither difference may underflow.
                let di = i.saturating_sub(pi);
                (dt.saturating_sub(di) as f64 / dt as f64 * 100.0).clamp(0.0, 100.0)
            }
            _ => 0.0,
        };
        self.prev_cpu = cpu_now;

        let (rx_rate, tx_rate) = match self.prev_net {
            Some((prx, ptx, at)) => {
                let secs = now.duration_since(at).as_secs_f64().max(0.5);
                (
                    rx.saturating_sub(prx) as f64 / secs,
                    tx.saturating_sub(ptx) as f64 / secs,
                )
            }
            None => (0.0, 0.0),
        };
        self.prev_net = Some((rx, tx, now));

        // Kernels before 3.14 have no MemAvailable: fall back to free + buffers + cached
        if mem_avail == 0 {
            mem_avail = mem_free.saturating_add(buffers).saturating_add(cached);
        }
        let mem_used = mem_total.saturating_sub(mem_avail);

        // Instantaneous CPU: utime+stime delta between two samples / elapsed time / USER_HZ (100),
        // the same basis as top. The first sample has no history and reports 0; a multi-threaded
        // process can exceed 100%. Without P: lines (e.g. no usable ps) the ps average is kept.
        if !proc_ticks.is_empty() {
            for p in procs.iter_mut() {
                if let (Some(&ticks), Some(&(pt, at))) =
                    (proc_ticks.get(&p.pid), self.prev_procs.get(&p.pid))
                {
                    let secs = now.duration_since(at).as_secs_f64().max(0.5);
                    let d = ticks.saturating_sub(pt) as f64;
                    p.cpu = ((d / 100.0 / secs) * 100.0).max(0.0);
                    p.cpu = (p.cpu * 10.0).round() / 10.0;
                } else {
                    p.cpu = 0.0;
                }
            }
            self.prev_procs = proc_ticks
                .into_iter()
                .map(|(pid, t)| (pid, (t, now)))
                .collect();
            procs.sort_by(|a, b| {
                b.cpu
                    .partial_cmp(&a.cpu)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
        }
        procs.truncate(8);

        if dirs.is_empty() {
            dirs = self.last_dirs.clone();
        } else {
            dirs.sort_by_key(|d| std::cmp::Reverse(d.used));
            self.last_dirs = dirs.clone();
        }

        Some(MonitorStats {
            cpu: (cpu * 10.0).round() / 10.0,
            mem_used,
            mem_total,
            swap_used: swap_total.saturating_sub(swap_free),
            swap_total,
            rx_rate,
            tx_rate,
            disk_used,
            disk_total,
            load1: load.0,
            load5: load.1,
            load15: load.2,
            uptime,
            os,
            kernel,
            hostname,
            ip,
            procs,
            dirs,
        })
    }
}

/// KiB (the unit of meminfo, df and du) to bytes; saturates on bogus input instead of overflowing
fn kib(v: u64) -> u64 {
    v.saturating_mul(1024)
}

/// `(rx_bytes, tx_bytes)` of one /proc/net/dev interface line (`iface: <16 counters>`);
/// `None` for any other kind of line
fn net_dev_counters(iface: &str, counters: &str) -> Option<(u64, u64)> {
    if iface.is_empty() || iface.contains(char::is_whitespace) {
        return None;
    }
    let fields: Vec<u64> = counters
        .split_whitespace()
        .map(|s| s.parse().ok())
        .collect::<Option<_>>()?;
    (fields.len() >= 16).then(|| (fields[0], fields[8]))
}

/// Whether an interface only re-counts traffic that a lower-level interface already has (or is
/// not external traffic at all), so adding it to the network total would double count: loopback,
/// bridges, container/VM/overlay devices, tunnels, VPNs and 802.1Q VLAN sub-interfaces
/// (`eth0.100`; the parent NIC has seen those frames already).
///
/// `bond*` and `team*` aggregate NICs that are listed in /proc/net/dev themselves, so they count
/// as virtual too: the slaves carry the traffic. A network namespace that sees a bond but none of
/// its slaves would report no traffic; that is rare and accepted. Ordinary NICs (`eth0`, `ens3`,
/// `enp0s3`, `eno1`, `wlan0`, `wlp2s0`, ...) always count, so a container whose only interface
/// is `eth0` still shows its traffic.
fn is_virtual_iface(name: &str) -> bool {
    // `tun` also covers the `tunl*` IPIP tunnel devices
    const PREFIXES: &[&str] = &[
        "docker",
        "podman",
        "veth",
        "br-",
        "virbr",
        "vmbr",
        "vnet",
        "vmnet",
        "vboxnet",
        "fwbr",
        "fwpr",
        "fwln",
        "cni",
        "flannel",
        "cali",
        "kube",
        "cilium",
        "weave",
        "lxc",
        "lxd",
        "tun",
        "tap",
        "vxlan",
        "wg",
        "zt",
        "tailscale",
        "sit",
        "ip6tnl",
        "dummy",
        "ifb",
        "bond",
        "team",
    ];
    // numbered bridges such as `br0`
    let numbered_bridge = name
        .strip_prefix("br")
        .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()));
    name == "lo"
        || name.contains('.')
        || numbered_bridge
        || PREFIXES.iter().any(|p| name.starts_with(p))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const NET_HEADER_1: &str =
        "Inter-|   Receive                                                |  Transmit";
    const NET_HEADER_2: &str = " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed";
    const DF_HEADER: &str = "Filesystem     1024-blocks     Used Available Capacity Mounted on";

    /// One /proc/net/dev interface line (16 counters) with the given rx/tx byte counts
    fn iface(name: &str, rx: u64, tx: u64) -> String {
        format!("{name:>6}: {rx} 100 0 0 0 0 0 0 {tx} 100 0 0 0 0 0 0")
    }

    fn block(lines: &[&str]) -> String {
        let mut s = lines.join("\n");
        s.push('\n');
        s
    }

    /// The smallest block that is accepted: a CPU line and MemTotal, plus `extra` lines
    fn minimal(extra: &[&str]) -> String {
        let mut lines = vec!["cpu  100 0 100 800 0 0 0 0 0 0", "MemTotal:        1000 kB"];
        lines.extend_from_slice(extra);
        block(&lines)
    }

    /// Debian-like host running docker, procps `ps` with `--sort`: first sample
    fn debian_a() -> String {
        block(&[
            "cpu  4705 150 1120 83420 310 0 85 0 0 0",
            "MemTotal:        2034568 kB",
            "MemFree:          812344 kB",
            "MemAvailable:    1389420 kB",
            "Buffers:           98512 kB",
            "Cached:           589320 kB",
            "SwapTotal:       1048572 kB",
            "SwapFree:         997372 kB",
            NET_HEADER_1,
            NET_HEADER_2,
            &iface("lo", 120_344, 120_344),
            &iface("eth0", 5_000_000, 2_000_000),
            &iface("docker0", 900_000, 800_000),
            &iface("vethab12cd3", 700_000, 650_000),
            &iface("br-0f1e2d3c4b5a", 100_000, 90_000),
            DF_HEADER,
            "/dev/sda1         20511312  9823456   9623124      51% /",
            "0.52 0.58 0.59 1/234 5678",
            "12345.67 23456.89",
            "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"",
            "K:6.1.0-18-amd64",
            "H:web01",
            "I:192.168.1.20",
            "    PID COMMAND         %CPU %MEM",
            "   1234 mysqld          12.5  8.3",
            "    802 Web Content      6.1  4.2",
            "   2201 kworker/0:1-eve  3.0  0.0",
            "      1 systemd          0.4  0.3",
            "P:1234:50000",
            "P:802:30000",
            "P:2201:900",
            "P:1:400",
            "D:/usr/\t4194304\t9623124\t20511312",
            "D:/var/\t1048576\t9623124\t20511312",
            "D:/srv data/\t2097152\t9623124\t20511312",
        ])
    }

    /// The same host 2 s later: CPU busy share 25%, eth0 +4000 B rx / +1000 B tx, large traffic on
    /// every virtual interface, process 1234 used 100 more ticks, a new process, no `D:` lines
    fn debian_b() -> String {
        block(&[
            "cpu  4765 150 1150 83720 310 0 95 0 0 0",
            "MemTotal:        2034568 kB",
            "MemFree:          700000 kB",
            "MemAvailable:    1300000 kB",
            "Buffers:           98512 kB",
            "Cached:           589320 kB",
            "SwapTotal:       1048572 kB",
            "SwapFree:         990000 kB",
            NET_HEADER_1,
            NET_HEADER_2,
            &iface("lo", 220_344, 220_344),
            &iface("eth0", 5_004_000, 2_001_000),
            &iface("docker0", 10_900_000, 10_800_000),
            &iface("vethab12cd3", 20_700_000, 20_650_000),
            &iface("br-0f1e2d3c4b5a", 30_100_000, 30_090_000),
            DF_HEADER,
            "/dev/sda1         20511312  9823500   9623080      51% /",
            "0.60 0.55 0.58 3/240 5700",
            "12347.68 23460.01",
            "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"",
            "K:6.1.0-18-amd64",
            "H:web01",
            "I:192.168.1.20",
            "    PID COMMAND         %CPU %MEM",
            "    802 Web Content     20.0  4.2",
            "   1234 mysqld          15.0  8.3",
            "   2201 kworker/0:1-eve  3.0  0.0",
            "      1 systemd          0.4  0.3",
            "   3000 python3          0.1  1.0",
            "P:802:30020",
            "P:1234:50100",
            "P:2201:900",
            "P:1:400",
            "P:3000:10",
        ])
    }

    /// Alpine-like container: BusyBox `ps` has no `pcpu`, so there is no process section at all
    /// (just the empty line printed for the empty list), `hostname -I` is unsupported and eth0
    /// is the only interface
    fn alpine(rx: u64, tx: u64) -> String {
        block(&[
            "cpu  1200 0 800 98000 0 0 20 0 0 0",
            "MemTotal:        2040000 kB",
            "MemFree:         1500000 kB",
            "MemAvailable:    1700000 kB",
            "Buffers:           10000 kB",
            "Cached:           300000 kB",
            "SwapTotal:             0 kB",
            "SwapFree:              0 kB",
            NET_HEADER_1,
            NET_HEADER_2,
            &iface("lo", 0, 0),
            &iface("eth0", rx, tx),
            "Filesystem           1024-blocks    Used Available Capacity Mounted on",
            "overlay               61609772 8524132  49923632      15% /",
            "0.00 0.11 0.20 1/156 14",
            "859.89 1449.50",
            "PRETTY_NAME=\"Alpine Linux v3.24\"",
            "K:6.8.0-117-generic",
            "H:bfaf29e372b8",
            "I:",
            "",
        ])
    }

    /// A state that has already seen the opening marker, as every real stream starts with one
    fn started() -> MonState {
        let mut st = MonState::default();
        assert!(st.feed_at(MARKER.as_bytes(), Instant::now()).is_empty());
        st
    }

    /// Feeds one block plus the marker that completes it, as if received at `at`
    fn sample(st: &mut MonState, at: Instant, block: &str) -> MonitorStats {
        let mut out = st.feed_at(format!("{block}{MARKER}\n").as_bytes(), at);
        assert_eq!(out.len(), 1, "expected exactly one sample");
        out.remove(0)
    }

    /// The Debian-like host sampled twice, 2 s apart
    fn debian_pair() -> (MonitorStats, MonitorStats) {
        let mut st = started();
        let t = Instant::now();
        let a = sample(&mut st, t, &debian_a());
        let b = sample(&mut st, t + Duration::from_secs(2), &debian_b());
        (a, b)
    }

    fn kb(v: u64) -> u64 {
        v * 1024
    }

    #[test]
    fn script_is_safe_inside_a_single_quoted_sh_c_wrapper() {
        assert!(MON_SCRIPT.contains(MARKER));
        assert!(MON_SCRIPT.is_ascii());
        assert!(
            !MON_SCRIPT.contains(|c: char| c.is_ascii_control()),
            "it must stay on one line (csh cannot continue a quoted string)"
        );
        assert!(
            !MON_SCRIPT.contains('\''),
            "a single quote would end the wrapper"
        );
        assert!(
            !MON_SCRIPT.contains('!'),
            "csh/tcsh expand history even inside single quotes"
        );
        assert!(
            !MON_SCRIPT.contains("\\\\"),
            "fish treats a backslash pair specially inside single quotes"
        );
        for (i, _) in MON_SCRIPT.match_indices('\\') {
            let next = MON_SCRIPT[i + 1..].chars().next();
            assert!(
                matches!(next, Some('t' | 'n' | '0' | '$')),
                "a backslash may only start a printf escape (\\t, \\n, \\0nn) or \\$"
            );
        }
        assert_eq!(MON_SCRIPT.matches('"').count() % 2, 0, "unbalanced quotes");
    }

    #[test]
    fn command_wraps_the_script_in_sh_c() {
        assert_eq!(command(), ["sh -c '", MON_SCRIPT, "'"].concat());
    }

    #[cfg(unix)]
    #[test]
    fn script_has_valid_sh_syntax() {
        // Parse only (-n): nothing of the script runs. Skipped where there is no `sh`.
        if let Ok(status) = std::process::Command::new("sh")
            .args(["-n", "-c", MON_SCRIPT])
            .status()
        {
            assert!(status.success(), "sh -n rejected the script");
        }
    }

    #[test]
    fn virtual_interfaces_are_recognised_by_name() {
        for name in [
            "lo",
            "docker0",
            "docker_gwbridge",
            "podman0",
            "veth1a2b3c",
            "vethab12cd3",
            "br-0f1e2d3c4b5a",
            "br0",
            "br12",
            "virbr0",
            "vmbr0",
            "vnet3",
            "vmnet8",
            "cni0",
            "cni-podman0",
            "flannel.1",
            "cali1a2b3c4d5e6",
            "kube-ipvs0",
            "cilium_host",
            "lxcbr0",
            "lxdbr0",
            "tun0",
            "tunl0",
            "tap0",
            "vxlan.calico",
            "wg0",
            "ztr2qsmv7e",
            "tailscale0",
            "sit0",
            "ip6tnl0",
            "dummy0",
            "ifb0",
            "bond0",
            "team0",
            "eth0.100",
            "enp3s0.20",
        ] {
            assert!(is_virtual_iface(name), "{name} should be ignored");
        }
    }

    #[test]
    fn ordinary_nics_are_counted() {
        for name in [
            "eth0",
            "eth1",
            "ens3",
            "enp0s3",
            "enp3s0f1",
            "eno1",
            "enx00e04c680001",
            "wlan0",
            "wlp2s0",
            "ib0",
            "wwan0",
            "ppp0",
            "bridge",
            "brx",
        ] {
            assert!(!is_virtual_iface(name), "{name} should be counted");
        }
    }

    #[test]
    fn first_sample_has_zero_rates_and_zero_cpu() {
        let (a, _) = debian_pair();
        assert_eq!(a.cpu, 0.0);
        assert_eq!((a.rx_rate, a.tx_rate), (0.0, 0.0));
        assert!(a.procs.iter().all(|p| p.cpu == 0.0));
    }

    #[test]
    fn cpu_is_the_busy_share_between_two_samples() {
        let (_, b) = debian_pair();
        // total +400 ticks, idle (idle + iowait) +300 ticks
        assert_eq!(b.cpu, 25.0);
    }

    #[test]
    fn memory_uses_mem_available() {
        let (a, b) = debian_pair();
        assert_eq!(a.mem_total, kb(2_034_568));
        assert_eq!(a.mem_used, kb(2_034_568 - 1_389_420));
        assert_eq!(b.mem_used, kb(2_034_568 - 1_300_000));
    }

    #[test]
    fn memory_falls_back_to_free_buffers_cached_without_mem_available() {
        let old_kernel: Vec<String> = alpine(1, 1)
            .lines()
            .filter(|l| !l.starts_with("MemAvailable:"))
            .map(str::to_string)
            .collect();
        let mut st = started();
        let s = sample(&mut st, Instant::now(), &(old_kernel.join("\n") + "\n"));
        assert_eq!(s.mem_total, kb(2_040_000));
        assert_eq!(s.mem_used, kb(2_040_000 - (1_500_000 + 10_000 + 300_000)));
    }

    #[test]
    fn swap_used_is_total_minus_free() {
        let (a, b) = debian_pair();
        assert_eq!(a.swap_total, kb(1_048_572));
        assert_eq!(a.swap_used, kb(1_048_572 - 997_372));
        assert_eq!(b.swap_used, kb(1_048_572 - 990_000));
        let mut st = started();
        let no_swap = sample(&mut st, Instant::now(), &alpine(1, 1));
        assert_eq!((no_swap.swap_total, no_swap.swap_used), (0, 0));
    }

    #[test]
    fn network_rate_counts_physical_interfaces_only() {
        let (_, b) = debian_pair();
        // eth0: +4000 B rx and +1000 B tx in 2 s; lo, docker0, veth and br- are ignored
        assert_eq!(b.rx_rate, 2000.0);
        assert_eq!(b.tx_rate, 500.0);
    }

    #[test]
    fn container_whose_only_interface_is_eth0_shows_traffic() {
        let mut st = started();
        let t = Instant::now();
        sample(&mut st, t, &alpine(123_456, 65_432));
        let s = sample(
            &mut st,
            t + Duration::from_secs(2),
            &alpine(133_456, 67_432),
        );
        assert_eq!(s.rx_rate, 5000.0);
        assert_eq!(s.tx_rate, 1000.0);
    }

    #[test]
    fn root_filesystem_comes_from_the_df_line() {
        let (a, b) = debian_pair();
        assert_eq!((a.disk_total, a.disk_used), (kb(20_511_312), kb(9_823_456)));
        assert_eq!(b.disk_used, kb(9_823_500));
    }

    #[test]
    fn df_line_is_found_whatever_the_filesystem_is_called() {
        for fs in [
            "/dev/mapper/vg0-root",
            "server:/export/root",
            "//nas/My Share",
            "tank/root dataset",
        ] {
            let line = format!("{fs}  1000  400  600  40% /");
            let mut st = started();
            let s = sample(&mut st, Instant::now(), &minimal(&[DF_HEADER, &line]));
            assert_eq!(s.disk_total, kb(1000), "{fs}");
            assert_eq!(s.disk_used, kb(400), "{fs}");
        }
    }

    #[test]
    fn loadavg_and_uptime() {
        let (a, b) = debian_pair();
        assert_eq!((a.load1, a.load5, a.load15), (0.52, 0.58, 0.59));
        assert_eq!((b.load1, b.load5, b.load15), (0.60, 0.55, 0.58));
        assert_eq!(a.uptime, 12345);
        assert_eq!(b.uptime, 12347);
    }

    #[test]
    fn system_info_lines() {
        let (a, _) = debian_pair();
        assert_eq!(a.os, "Debian GNU/Linux 12 (bookworm)");
        assert_eq!(a.kernel, "6.1.0-18-amd64");
        assert_eq!(a.hostname, "web01");
        assert_eq!(a.ip, "192.168.1.20");
    }

    #[test]
    fn alpine_block_parses_without_ps_or_host_ip() {
        let mut st = started();
        let s = sample(&mut st, Instant::now(), &alpine(1000, 2000));
        assert_eq!(s.os, "Alpine Linux v3.24");
        assert_eq!(s.hostname, "bfaf29e372b8");
        assert_eq!(s.ip, "");
        assert!(s.procs.is_empty());
        assert!(s.dirs.is_empty());
        assert_eq!(s.disk_total, kb(61_609_772));
    }

    #[test]
    fn pretty_name_containing_a_colon_is_kept() {
        let mut st = started();
        let s = sample(
            &mut st,
            Instant::now(),
            &minimal(&["PRETTY_NAME=\"Test OS: Edition 1\""]),
        );
        assert_eq!(s.os, "Test OS: Edition 1");
    }

    #[test]
    fn tagged_values_may_contain_colons() {
        let mut st = started();
        let s = sample(
            &mut st,
            Instant::now(),
            &minimal(&[
                "K:6.1.0:custom",
                "H:host:with:colons",
                "I:fe80::1ff:fe23:4567:890a",
            ]),
        );
        assert_eq!(s.kernel, "6.1.0:custom");
        assert_eq!(s.hostname, "host:with:colons");
        assert_eq!(s.ip, "fe80::1ff:fe23:4567:890a");
        // an IPv6 address must not leak into the other fields either
        assert_eq!((s.rx_rate, s.tx_rate), (0.0, 0.0));
        assert!(s.os.is_empty());
    }

    #[test]
    fn ps_rows_keep_spaces_and_colons_in_command_names() {
        let (a, b) = debian_pair();
        let names: Vec<&str> = a.procs.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(
            names,
            ["mysqld", "Web Content", "kworker/0:1-eve", "systemd"]
        );
        assert_eq!(a.procs[1].pid, 802);
        assert_eq!(a.procs[1].mem, 4.2);
        assert_eq!(b.procs.len(), 5);
    }

    #[test]
    fn process_cpu_is_instantaneous_from_tick_deltas() {
        let (_, b) = debian_pair();
        let got: Vec<(u32, f64)> = b.procs.iter().map(|p| (p.pid, p.cpu)).collect();
        // 100 ticks in 2 s = 50%, 20 ticks = 10%; idle and brand-new processes report 0; ps
        // listed 802 first (best lifetime average) but the instantaneous order wins
        assert_eq!(
            got,
            [
                (1234, 50.0),
                (802, 10.0),
                (2201, 0.0),
                (1, 0.0),
                (3000, 0.0)
            ]
        );
    }

    #[test]
    fn process_cpu_keeps_the_ps_average_without_tick_lines() {
        let without_ticks: Vec<String> = debian_a()
            .lines()
            .filter(|l| !l.starts_with("P:"))
            .map(str::to_string)
            .collect();
        let mut st = started();
        let s = sample(&mut st, Instant::now(), &(without_ticks.join("\n") + "\n"));
        let cpus: Vec<f64> = s.procs.iter().map(|p| p.cpu).collect();
        assert_eq!(cpus, [12.5, 6.1, 3.0, 0.4]);
    }

    #[test]
    fn directory_scan_spans_samples_and_includes_late_paths() {
        assert!(!MON_SCRIPT.contains("head -12"));
        let mut st = started();
        let t = Instant::now();
        let mut first = debian_b() + "D:BEGIN\n";
        for i in 0..15 {
            first.push_str(&format!("D:/a{i}/\t1\t20\t100\n"));
        }
        assert!(sample(&mut st, t, &first).dirs.is_empty());
        let last = debian_b() + "D:/usr/\t40\t20\t100\nD:/var/\t30\t20\t100\nD:END\n";
        let stats = sample(&mut st, t + Duration::from_secs(2), &last);
        assert_eq!(stats.dirs.len(), 17);
        assert_eq!(stats.dirs[0].name, "/usr");
        assert_eq!(stats.dirs[1].name, "/var");
    }

    #[test]
    fn directory_usage_is_sorted_by_size_and_reused_between_scans() {
        let (a, b) = debian_pair();
        let names: Vec<&str> = a.dirs.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(names, ["/usr", "/srv data", "/var"]);
        assert_eq!(a.dirs[0].used, kb(4_194_304));
        assert_eq!(a.dirs[0].avail, kb(9_623_124));
        assert_eq!(a.dirs[0].total, kb(20_511_312));
        // sample b carried no D: lines
        assert_eq!(b.dirs.len(), 3);
        assert_eq!(b.dirs[0].name, "/usr");
    }

    #[test]
    fn incomplete_blocks_yield_nothing_and_parsing_recovers() {
        let mut st = started();
        let t = Instant::now();
        let full = debian_a();
        let no_mem = full.split("MemTotal:").next().unwrap().to_string();
        let no_cpu = full.lines().skip(1).collect::<Vec<_>>().join("\n") + "\n";
        let torn_cpu = "cpu  4705 15".to_string();
        for cut in [no_mem, no_cpu, torn_cpu] {
            let out = st.feed_at(format!("{cut}{MARKER}\n").as_bytes(), t);
            assert!(out.is_empty());
        }
        // a block is only reported once the marker that follows it has arrived
        assert!(st.feed_at(full.as_bytes(), t).is_empty());
        let out = st.feed_at(MARKER.as_bytes(), t);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].hostname, "web01");
    }

    #[test]
    fn public_feed_parses_consecutive_blocks_with_the_real_clock() {
        let mut st = MonState::default();
        let stream = format!("{MARKER}\n{}{MARKER}\n{}{MARKER}\n", debian_a(), debian_b());
        let out = st.feed(stream.as_bytes());
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].cpu, 0.0);
        assert_eq!(out[1].cpu, 25.0);
        // 4000 B over (at least) the 0.5 s floor: the exact value depends on the clock
        assert!(out[1].rx_rate > 0.0 && out[1].rx_rate <= 8000.0);
        assert_eq!(out[1].hostname, "web01");
    }

    #[test]
    fn markers_and_multibyte_characters_may_be_split_across_feeds() {
        let stream = format!("{MARKER}\n{}{MARKER}\n{}{MARKER}\n", debian_a(), debian_b());
        let at = Instant::now();
        let whole = MonState::default().feed_at(stream.as_bytes(), at);
        let mut st = MonState::default();
        let bytewise: Vec<MonitorStats> = stream
            .as_bytes()
            .chunks(1)
            .flat_map(|c| st.feed_at(c, at))
            .collect();
        assert_eq!(whole.len(), 2);
        assert_eq!(format!("{whole:?}"), format!("{bytewise:?}"));

        // split inside the two bytes of U+00F6
        let stream = format!("{MARKER}\n{}H:h\u{f6}st\n{MARKER}\n", minimal(&[]));
        let bytes = stream.as_bytes();
        let split = bytes.iter().position(|&b| b == 0xc3).unwrap() + 1;
        let mut st = MonState::default();
        let mut out = st.feed_at(&bytes[..split], at);
        assert!(out.is_empty());
        out.extend(st.feed_at(&bytes[split..], at));
        assert_eq!(out[0].hostname, "h\u{f6}st");
    }

    #[test]
    fn runaway_output_is_dropped_and_parsing_recovers() {
        let mut st = started();
        let at = Instant::now();
        let junk = vec![b'x'; MAX_BUF / 2 + 1];
        assert!(st.feed_at(&junk, at).is_empty());
        assert_eq!(
            st.buf.len(),
            junk.len(),
            "below the limit nothing is dropped"
        );
        assert!(st.feed_at(&junk, at).is_empty());
        assert!(st.buf.is_empty(), "above the limit the buffer is dropped");
        let s = sample(&mut st, at, &alpine(1, 1));
        assert_eq!(s.hostname, "bfaf29e372b8");
    }

    #[test]
    fn cpu_counters_that_move_independently_do_not_panic() {
        let a = "cpu  1000 0 1000 8000 0 0 0 0 0 0\nMemTotal: 1000 kB\n";
        // user was reset while idle kept growing: the idle delta exceeds the total delta
        let b = "cpu  900 0 1000 8200 0 0 0 0 0 0\nMemTotal: 1000 kB\n";
        let mut st = started();
        let t = Instant::now();
        sample(&mut st, t, a);
        assert_eq!(sample(&mut st, t + Duration::from_secs(2), b).cpu, 0.0);
    }

    #[test]
    fn absurd_values_saturate_instead_of_overflowing() {
        let max = u64::MAX;
        let mut st = started();
        let s = sample(
            &mut st,
            Instant::now(),
            &block(&[
                &format!("cpu  {max} {max} {max} {max} {max} 0 0 0"),
                &format!("MemTotal: {max} kB"),
                "MemFree: 18446744073709551615 kB",
                "Buffers: 18446744073709551615 kB",
                "Cached: 18446744073709551615 kB",
                &format!("D:/big/\t{max}\t{max}\t{max}"),
                &format!("/dev/sda1 {max} {max} 1 50% /"),
            ]),
        );
        assert_eq!(s.mem_total, u64::MAX);
        assert_eq!(s.mem_used, 0);
        assert_eq!(s.dirs[0].used, u64::MAX);
        assert_eq!(s.disk_used, u64::MAX);
    }

    #[test]
    fn reset_forgets_everything_seen_so_far() {
        let mut st = started();
        let t = Instant::now();
        sample(&mut st, t, &debian_a());
        st.reset();
        assert!(st.feed_at(MARKER.as_bytes(), t).is_empty());
        let s = sample(&mut st, t + Duration::from_secs(2), &debian_b());
        assert_eq!(s.cpu, 0.0);
        assert_eq!(s.rx_rate, 0.0);
        assert!(s.dirs.is_empty());
        assert!(s.procs.iter().all(|p| p.cpu == 0.0));
    }
}
