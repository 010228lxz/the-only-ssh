//! Reads `~/.ssh/config` for the "import from ssh config" feature and reads/writes the raw file
//! for the in-app config editor.
//!
//! Parsing follows OpenSSH where it matters for importing: `Host` blocks with several aliases,
//! the first value of an option wins, `Match` blocks are ignored, wildcard and negated patterns
//! are skipped, and `Include` understands `~`, `%d`, relative paths (relative to `~/.ssh`) and
//! `*`/`?` globs. Anything that cannot be read or understood is reported as a warning instead of
//! being dropped silently.
//!
//! Not supported: `[...]` classes in globs, and options at the top of an included file (before
//! its first `Host` line) do not apply to the `Host` block that contains the `Include`.
use crate::error::{AppError, AppResult, ErrorKind};
use crate::fsutil;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

/// Nesting limit for `Include` (the main file is level 0).
const MAX_INCLUDE_DEPTH: u32 = 5;
/// How many timestamped backups of the config are kept.
const MAX_BACKUPS: usize = 10;
/// Warnings beyond this are replaced by a single notice, so that a file that is not a config at
/// all cannot flood the result.
const MAX_WARNINGS: usize = 100;

#[derive(Debug, Clone, Serialize)]
pub struct SshConfigEntry {
    pub alias: String,
    pub host_name: String,
    pub port: u16,
    pub user: Option<String>,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
}

/// Something that could not be read or understood. `line` is 1-based and `None` for problems
/// with the file as a whole.
#[derive(Debug, Clone, Serialize)]
pub struct ConfigWarning {
    pub file: String,
    pub line: Option<usize>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SshConfigResult {
    pub entries: Vec<SshConfigEntry>,
    pub warnings: Vec<ConfigWarning>,
}

/// The raw config file as shown in the editor.
#[derive(Debug, Clone, Serialize)]
pub struct RawConfig {
    pub path: String,
    pub content: String,
    pub exists: bool,
    /// `utf-8`, `utf-8-bom`, `utf-16le` or `utf-16be`.
    pub encoding: String,
    /// Some bytes were not valid in `encoding` and were replaced with U+FFFD.
    pub lossy: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
}

impl Encoding {
    fn label(self) -> &'static str {
        match self {
            Encoding::Utf8 => "utf-8",
            Encoding::Utf8Bom => "utf-8-bom",
            Encoding::Utf16Le => "utf-16le",
            Encoding::Utf16Be => "utf-16be",
        }
    }

    fn display_name(self) -> &'static str {
        match self {
            Encoding::Utf8 | Encoding::Utf8Bom => "UTF-8",
            Encoding::Utf16Le => "UTF-16LE",
            Encoding::Utf16Be => "UTF-16BE",
        }
    }
}

struct Decoded {
    text: String,
    encoding: Encoding,
    lossy: bool,
}

/// Decodes a config file without ever failing. UTF-8 (with or without BOM) and UTF-16 with a BOM
/// are recognised; anything else that is not valid UTF-8 is decoded lossily. The BOM is removed.
fn decode(bytes: &[u8]) -> Decoded {
    let (encoding, (text, lossy)) = if let Some(rest) = bytes.strip_prefix(b"\xEF\xBB\xBF") {
        (Encoding::Utf8Bom, decode_utf8(rest))
    } else if let Some(rest) = bytes.strip_prefix(b"\xFF\xFE") {
        (Encoding::Utf16Le, decode_utf16(rest, u16::from_le_bytes))
    } else if let Some(rest) = bytes.strip_prefix(b"\xFE\xFF") {
        (Encoding::Utf16Be, decode_utf16(rest, u16::from_be_bytes))
    } else {
        (Encoding::Utf8, decode_utf8(bytes))
    };
    Decoded {
        text,
        encoding,
        lossy,
    }
}

fn decode_utf8(bytes: &[u8]) -> (String, bool) {
    match std::str::from_utf8(bytes) {
        Ok(text) => (text.to_string(), false),
        Err(_) => (String::from_utf8_lossy(bytes).into_owned(), true),
    }
}

fn decode_utf16(bytes: &[u8], to_unit: fn([u8; 2]) -> u16) -> (String, bool) {
    let dangling_byte = bytes.len() % 2 == 1;
    let units: Vec<u16> = (0..bytes.len() / 2)
        .map(|i| to_unit([bytes[2 * i], bytes[2 * i + 1]]))
        .collect();
    let mut text = String::with_capacity(units.len());
    let mut lossy = dangling_byte;
    for decoded in char::decode_utf16(units) {
        match decoded {
            Ok(c) => text.push(c),
            Err(_) => {
                text.push(char::REPLACEMENT_CHARACTER);
                lossy = true;
            }
        }
    }
    if dangling_byte {
        text.push(char::REPLACEMENT_CHARACTER);
    }
    (text, lossy)
}

/// Splits a configuration line into its keyword and the unparsed argument text. Returns `None`
/// for blank and comment lines. The keyword is followed by whitespace and/or a single `=`
/// (`Port 22`, `Port=22`, `Port = 22`).
fn split_keyword(line: &str) -> Option<(&str, &str)> {
    // A stray byte order mark (for example from concatenated files) is not part of the keyword.
    let line = line
        .trim_start_matches(['\u{feff}', ' ', '\t'])
        .trim_end_matches([' ', '\t', '\r', '\n', '\x0c']);
    if line.starts_with(['#', ';']) {
        return None;
    }
    let end = line.find([' ', '\t', '=']).unwrap_or(line.len());
    let (keyword, rest) = line.split_at(end);
    if keyword.is_empty() {
        return None;
    }
    let rest = rest.trim_start_matches([' ', '\t']);
    let rest = match rest.strip_prefix('=') {
        Some(after) => after.trim_start_matches([' ', '\t']),
        None => rest,
    };
    Some((keyword, rest))
}

#[derive(Debug, PartialEq, Eq)]
struct UnterminatedQuote;

/// Splits the arguments of a configuration line exactly like OpenSSH's `argv_split`: spaces and
/// tabs separate tokens, `"` and `'` group (also in the middle of a token), `#` starts a comment
/// when it begins a token, and a backslash only escapes `\`, `"`, `'` and (outside quotes) a
/// space. Every other backslash is kept, so `"C:\Users\John Doe\.ssh\id"` stays intact.
fn split_args(text: &str) -> Result<Vec<String>, UnterminatedQuote> {
    let chars: Vec<char> = text.chars().collect();
    let mut args = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == ' ' || chars[i] == '\t' {
            i += 1;
            continue;
        }
        if chars[i] == '#' {
            break;
        }
        let mut arg = String::new();
        let mut quote: Option<char> = None;
        while i < chars.len() {
            let c = chars[i];
            if c == '\\' {
                match chars.get(i + 1) {
                    Some(&next)
                        if matches!(next, '\\' | '"' | '\'')
                            || (quote.is_none() && next == ' ') =>
                    {
                        arg.push(next);
                        i += 1;
                    }
                    _ => arg.push(c),
                }
            } else if quote.is_none() && (c == ' ' || c == '\t') {
                break;
            } else if quote.is_none() && (c == '"' || c == '\'') {
                quote = Some(c);
            } else if quote == Some(c) {
                quote = None;
            } else {
                arg.push(c);
            }
            i += 1;
        }
        if quote.is_some() {
            return Err(UnterminatedQuote);
        }
        args.push(arg);
    }
    Ok(args)
}

/// Simple wildcard matching (`*` and `?`), used for the file names of an `Include`.
fn wildcard_match(pattern: &str, text: &str) -> bool {
    fn inner(p: &[char], t: &[char]) -> bool {
        if p.is_empty() {
            return t.is_empty();
        }
        match p[0] {
            '*' => {
                for i in 0..=t.len() {
                    if inner(&p[1..], &t[i..]) {
                        return true;
                    }
                }
                false
            }
            '?' => !t.is_empty() && inner(&p[1..], &t[1..]),
            c => !t.is_empty() && t[0].eq_ignore_ascii_case(&c) && inner(&p[1..], &t[1..]),
        }
    }
    inner(
        &pattern.chars().collect::<Vec<_>>(),
        &text.chars().collect::<Vec<_>>(),
    )
}

/// Like glob(3), a leading dot of a file name has to be matched explicitly, so `*` skips hidden
/// files (editor swap files, `.DS_Store`, ...).
fn glob_matches(pattern: &str, name: &str) -> bool {
    (!name.starts_with('.') || pattern.starts_with('.')) && wildcard_match(pattern, name)
}

/// `~/` and `~\` expand to the home directory; otherwise `%d` is replaced by it. The tokenizer
/// has already removed quotes, so the value is used as is.
fn expand_user(value: &str, home: &Path) -> String {
    if let Some(rest) = value
        .strip_prefix("~/")
        .or_else(|| value.strip_prefix("~\\"))
    {
        home.join(rest).to_string_lossy().to_string()
    } else {
        value.replace("%d", &home.to_string_lossy())
    }
}

#[derive(Default)]
struct Block {
    aliases: Vec<String>,
    host_name: Option<String>,
    port: Option<u16>,
    user: Option<String>,
    identity_file: Option<String>,
    proxy_jump: Option<String>,
}

impl Block {
    /// Applies one option; as in ssh, the first value of each option wins.
    fn apply(&mut self, keyword: &str, value: String) -> Result<(), String> {
        match keyword {
            "hostname" => {
                self.host_name.get_or_insert(value);
            }
            "port" => match value.parse::<u16>() {
                Ok(port) => {
                    self.port.get_or_insert(port);
                }
                Err(_) => return Err(format!("Invalid port \"{value}\"; the line was ignored")),
            },
            "user" => {
                self.user.get_or_insert(value);
            }
            "identityfile" => {
                self.identity_file.get_or_insert(value);
            }
            "proxyjump" => {
                self.proxy_jump.get_or_insert(value);
            }
            _ => {}
        }
        Ok(())
    }
}

/// The `Include` line a file is being read for.
#[derive(Clone, Copy)]
struct IncludeSite<'a> {
    file: &'a Path,
    line: usize,
}

struct Parser<'a> {
    home: &'a Path,
    /// `Host` blocks in file order; an included file's blocks come where its `Include` was.
    blocks: Vec<Block>,
    warnings: Vec<ConfigWarning>,
}

impl Parser<'_> {
    fn warn(&mut self, file: &Path, line: Option<usize>, message: impl Into<String>) {
        let file = file.to_string_lossy().to_string();
        let message = message.into();
        if self.warnings.len() >= MAX_WARNINGS {
            if self.warnings.len() == MAX_WARNINGS {
                self.warnings.push(ConfigWarning {
                    file,
                    line: None,
                    message: "Too many problems; further warnings are not shown".to_string(),
                });
            }
            return;
        }
        if !self
            .warnings
            .iter()
            .any(|w| w.file == file && w.line == line && w.message == message)
        {
            self.warnings.push(ConfigWarning {
                file,
                line,
                message,
            });
        }
    }

    fn missing_argument(&mut self, file: &Path, line: usize, keyword: &str) {
        self.warn(
            file,
            Some(line),
            format!("\"{keyword}\" has no argument; the line was ignored"),
        );
    }

    /// Parses one config file. `site` is the `Include` line that led here (`None` for the main
    /// file); problems with reading the file are reported against it.
    fn parse_file(&mut self, path: &Path, depth: u32, site: Option<IncludeSite<'_>>) {
        if depth > MAX_INCLUDE_DEPTH {
            if let Some(site) = site {
                self.warn(
                    site.file,
                    Some(site.line),
                    format!(
                        "Include nesting is too deep (more than {MAX_INCLUDE_DEPTH} levels); \
                         skipped {}",
                        path.display()
                    ),
                );
            }
            return;
        }
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            // Like ssh, a missing file (or an include matching nothing) is not an error.
            Err(e) if e.kind() == io::ErrorKind::NotFound => return,
            Err(e) => {
                match site {
                    Some(site) => self.warn(
                        site.file,
                        Some(site.line),
                        format!("Cannot read included file {}: {e}", path.display()),
                    ),
                    None => self.warn(path, None, format!("Cannot read the file: {e}")),
                }
                return;
            }
        };
        let decoded = decode(&bytes);
        self.report_encoding(path, &decoded);
        self.parse_config_text(&decoded.text, path, depth);
    }

    fn report_encoding(&mut self, path: &Path, decoded: &Decoded) {
        let name = decoded.encoding.display_name();
        match decoded.encoding {
            Encoding::Utf8 => {}
            Encoding::Utf8Bom => self.warn(
                path,
                None,
                "The file starts with a UTF-8 byte order mark, which OpenSSH may reject; \
                 it was ignored here",
            ),
            Encoding::Utf16Le | Encoding::Utf16Be => self.warn(
                path,
                None,
                format!(
                    "The file is encoded as {name} and was converted for importing; OpenSSH \
                     expects UTF-8 and may not be able to read it"
                ),
            ),
        }
        if decoded.lossy {
            self.warn(
                path,
                None,
                format!("The file is not valid {name}; invalid bytes were replaced with U+FFFD"),
            );
        }
        if decoded.text.contains('\0') {
            self.warn(
                path,
                None,
                "The file contains NUL characters; it may not be a text file (UTF-16 without a \
                 byte order mark is not supported)",
            );
        }
    }

    fn parse_config_text(&mut self, text: &str, file: &Path, depth: u32) {
        // The `Host` block that option lines currently belong to. An included file starts without
        // one, and `Match` blocks (which are ignored) clear it.
        let mut current: Option<usize> = None;
        for (index, line) in text.lines().enumerate() {
            let line_no = index + 1;
            let Some((keyword, rest)) = split_keyword(line) else {
                continue;
            };
            let lower = keyword.to_ascii_lowercase();
            if lower == "match" {
                current = None;
                continue;
            }
            // Lines of any other keyword are not looked at, so they cannot cause warnings.
            if !matches!(
                lower.as_str(),
                "host" | "include" | "hostname" | "port" | "user" | "identityfile" | "proxyjump"
            ) {
                continue;
            }
            let args = match split_args(rest) {
                Ok(args) => args,
                Err(UnterminatedQuote) => {
                    self.warn(
                        file,
                        Some(line_no),
                        format!(
                            "Unterminated quote in the arguments of \"{keyword}\"; \
                             the line was ignored"
                        ),
                    );
                    continue;
                }
            };
            match lower.as_str() {
                "host" => {
                    let aliases: Vec<String> = args.into_iter().filter(|a| !a.is_empty()).collect();
                    if aliases.is_empty() {
                        self.missing_argument(file, line_no, keyword);
                        continue;
                    }
                    self.blocks.push(Block {
                        aliases,
                        ..Block::default()
                    });
                    current = Some(self.blocks.len() - 1);
                }
                "include" => {
                    let patterns: Vec<String> =
                        args.into_iter().filter(|a| !a.is_empty()).collect();
                    if patterns.is_empty() {
                        self.missing_argument(file, line_no, keyword);
                        continue;
                    }
                    let site = IncludeSite {
                        file,
                        line: line_no,
                    };
                    for pattern in patterns {
                        let mut path = PathBuf::from(expand_user(&pattern, self.home));
                        if !path.is_absolute() {
                            // Relative includes in the user config are relative to ~/.ssh.
                            path = self.home.join(".ssh").join(path);
                        }
                        for target in self.expand_include(&path, site) {
                            self.parse_file(&target, depth + 1, Some(site));
                        }
                    }
                }
                "hostname" | "port" | "user" | "identityfile" | "proxyjump" => {
                    let Some(value) = args.into_iter().next().filter(|v| !v.is_empty()) else {
                        self.missing_argument(file, line_no, keyword);
                        continue;
                    };
                    if let Some(block) = current {
                        if let Err(message) = self.blocks[block].apply(&lower, value) {
                            self.warn(file, Some(line_no), message);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    /// Expands `*` and `?` in any component of an include path (see [`glob_matches`]). Matches
    /// are sorted; only files are returned for the last component and only directories for the
    /// earlier ones. A path without wildcards is returned as is, even if it does not exist.
    fn expand_include(&mut self, pattern: &Path, site: IncludeSite<'_>) -> Vec<PathBuf> {
        let components: Vec<Component<'_>> = pattern.components().collect();
        let mut bases = vec![PathBuf::new()];
        for (i, component) in components.iter().enumerate() {
            let name = component.as_os_str().to_string_lossy();
            if !matches!(component, Component::Normal(_)) || !name.contains(['*', '?']) {
                for base in &mut bases {
                    base.push(component);
                }
                continue;
            }
            let wants_dir = i + 1 < components.len();
            let mut next = Vec::new();
            for base in &bases {
                let entries = match fs::read_dir(base) {
                    Ok(entries) => entries,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                    Err(e) => {
                        let message = format!("Cannot list {}: {e}", base.display());
                        self.warn(site.file, Some(site.line), message);
                        continue;
                    }
                };
                let mut found: Vec<PathBuf> = entries
                    .flatten()
                    .filter(|e| glob_matches(&name, &e.file_name().to_string_lossy()))
                    .map(|e| e.path())
                    .filter(|p| if wants_dir { p.is_dir() } else { p.is_file() })
                    .collect();
                found.sort();
                next.extend(found);
            }
            bases = next;
        }
        bases
    }

    fn finish(self) -> SshConfigResult {
        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        for block in &self.blocks {
            for alias in &block.aliases {
                if alias.contains(['*', '?']) || alias.starts_with('!') {
                    continue;
                }
                // ssh semantics: the first occurrence of a host wins.
                if !seen.insert(alias.as_str()) {
                    continue;
                }
                entries.push(SshConfigEntry {
                    alias: alias.clone(),
                    host_name: block.host_name.clone().unwrap_or_else(|| alias.clone()),
                    port: block.port.unwrap_or(22),
                    user: block.user.clone(),
                    identity_file: block
                        .identity_file
                        .as_deref()
                        .map(|p| expand_user(p, self.home)),
                    proxy_jump: block.proxy_jump.clone(),
                });
            }
        }
        SshConfigResult {
            entries,
            warnings: self.warnings,
        }
    }
}

fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn config_path_in(home: &Path) -> PathBuf {
    home.join(".ssh").join("config")
}

fn read_ssh_config_at(home: &Path) -> SshConfigResult {
    let mut parser = Parser {
        home,
        blocks: Vec::new(),
        warnings: Vec::new(),
    };
    parser.parse_file(&config_path_in(home), 0, None);
    parser.finish()
}

/// Imports the hosts from `~/.ssh/config` and the files it includes. A missing config is an
/// empty result; every other problem (unreadable or undecodable files, unterminated quotes,
/// include problems) is reported in `warnings`.
pub fn read_ssh_config() -> SshConfigResult {
    let mut result = read_ssh_config_at(&home_dir());
    // Match the local account default for aliases without an explicit User.
    let user = std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" })
        .ok()
        .filter(|value| !value.trim().is_empty());
    for entry in &mut result.entries {
        if entry.user.is_none() {
            entry.user.clone_from(&user);
        }
    }
    result
}

fn io_error(what: impl std::fmt::Display, e: io::Error) -> AppError {
    AppError::new(ErrorKind::Io, format!("{what}: {e}"))
}

fn read_raw_at(path: &Path) -> AppResult<RawConfig> {
    let path_text = path.to_string_lossy().to_string();
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(RawConfig {
                path: path_text,
                content: String::new(),
                exists: false,
                encoding: Encoding::Utf8.label().to_string(),
                lossy: false,
            });
        }
        Err(e) => return Err(io_error(format!("Cannot read {}", path.display()), e)),
    };
    let decoded = decode(&bytes);
    Ok(RawConfig {
        path: path_text,
        content: decoded.text,
        exists: true,
        encoding: decoded.encoding.label().to_string(),
        lossy: decoded.lossy,
    })
}

/// Reads the config for the editor. A missing file is an empty document (`exists: false`).
pub fn read_raw() -> AppResult<RawConfig> {
    read_raw_at(&config_path_in(&home_dir()))
}

fn create_private_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dir)
}

/// The file to replace when saving: writing through a symlinked config (dotfile managers) has to
/// update its target instead of turning the link into a regular file.
fn write_target(path: &Path) -> PathBuf {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
        }
        _ => path.to_path_buf(),
    }
}

fn write_raw_at(path: &Path, content: &str) -> AppResult<Option<String>> {
    if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
        create_private_dir(dir)
            .map_err(|e| io_error(format!("Cannot create {}", dir.display()), e))?;
    }
    let bytes = content.as_bytes();
    // Every save that changes the file keeps the previous content in a new backup, and a save
    // never proceeds without one.
    let backup = match fs::read(path) {
        Ok(old) if old == bytes => None,
        Ok(_) => Some(fsutil::copy_to_unique_sibling(path, "bak").map_err(|e| {
            io_error(
                format!(
                    "Cannot back up {} before saving, so nothing was saved",
                    path.display()
                ),
                e,
            )
        })?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => {
            let what = format!(
                "Cannot read {} to back it up, so nothing was saved",
                path.display()
            );
            return Err(io_error(what, e));
        }
    };
    let target = write_target(path);
    fsutil::atomic_write(&target, bytes, Some(0o600))
        .map_err(|e| io_error(format!("Cannot write {}", target.display()), e))?;
    fsutil::prune_siblings(path, "bak", MAX_BACKUPS);
    Ok(backup.map(|p| p.to_string_lossy().to_string()))
}

/// Saves the editor's text as UTF-8 (without BOM) to `~/.ssh/config`, creating `~/.ssh` if
/// needed. The file is replaced atomically and gets mode 0600 on Unix. Unless the content is
/// unchanged, the previous file is first copied to `config.bak-YYYYMMDD-HHMMSS`; the newest ten
/// backups are kept. Returns the path of the backup that was made, if any.
pub fn write_raw(content: &str) -> AppResult<Option<String>> {
    write_raw_at(&config_path_in(&home_dir()), content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn put(root: &Path, rel: &str, content: &[u8]) -> PathBuf {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        path
    }

    fn home_with(files: &[(&str, &str)]) -> tempfile::TempDir {
        let home = tempfile::tempdir().unwrap();
        for (rel, content) in files {
            put(home.path(), rel, content.as_bytes());
        }
        home
    }

    fn import(config: &str) -> SshConfigResult {
        import_bytes(config.as_bytes())
    }

    fn import_bytes(config: &[u8]) -> SshConfigResult {
        let home = tempfile::tempdir().unwrap();
        put(home.path(), ".ssh/config", config);
        read_ssh_config_at(home.path())
    }

    fn aliases(result: &SshConfigResult) -> Vec<&str> {
        result.entries.iter().map(|e| e.alias.as_str()).collect()
    }

    fn entry<'a>(result: &'a SshConfigResult, alias: &str) -> &'a SshConfigEntry {
        result
            .entries
            .iter()
            .find(|e| e.alias == alias)
            .unwrap_or_else(|| panic!("no entry for {alias}: {:?}", aliases(result)))
    }

    fn utf16(text: &str, big_endian: bool) -> Vec<u8> {
        let mut bytes = if big_endian {
            vec![0xFE, 0xFF]
        } else {
            vec![0xFF, 0xFE]
        };
        for unit in text.encode_utf16() {
            let pair = if big_endian {
                unit.to_be_bytes()
            } else {
                unit.to_le_bytes()
            };
            bytes.extend_from_slice(&pair);
        }
        bytes
    }

    /// A path that is safe to write inside quotes in a config file on every platform.
    fn slashed(path: &Path) -> String {
        path.to_string_lossy().replace('\\', "/")
    }

    /// Spelled like the parser builds it, so that string comparisons also hold on Windows.
    fn config_file(home: &Path) -> PathBuf {
        home.join(".ssh").join("config")
    }

    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        names
    }

    // ---- tokenizing ----

    #[test]
    #[rustfmt::skip]
    fn keyword_and_arguments_are_split_like_openssh() {
        let cases: &[(&str, &str, &[&str])] = &[
            ("HostName example.com", "hostname", &["example.com"]),
            ("  HOSTNAME\texample.com  ", "hostname", &["example.com"]),
            ("Port=2222", "port", &["2222"]),
            ("Port = 2222", "port", &["2222"]),
            ("Port= 2222", "port", &["2222"]),
            ("Port =2222", "port", &["2222"]),
            ("Port\t=\t2222", "port", &["2222"]),
            // Only one `=` separates the keyword from the value.
            ("IdentityFile==x", "identityfile", &["=x"]),
            (r#"IdentityFile "C:\Users\John Doe\.ssh\id_ed25519""#, "identityfile", &[r"C:\Users\John Doe\.ssh\id_ed25519"]),
            (r#"IdentityFile="C:\Users\John Doe\.ssh\id_ed25519""#, "identityfile", &[r"C:\Users\John Doe\.ssh\id_ed25519"]),
            (r#"IdentityFile = "C:\Users\John Doe\.ssh\id_ed25519""#, "identityfile", &[r"C:\Users\John Doe\.ssh\id_ed25519"]),
            (r"IdentityFile C:\Users\me\.ssh\id_rsa", "identityfile", &[r"C:\Users\me\.ssh\id_rsa"]),
            (r#"IdentityFile "C:\\Users\\me\\key""#, "identityfile", &[r"C:\Users\me\key"]),
            (r#"IdentityFile "a \"b\" c""#, "identityfile", &[r#"a "b" c"#]),
            ("IdentityFile '/a b/key'", "identityfile", &["/a b/key"]),
            (r#"IdentityFile /home/O"Br ien"/key"#, "identityfile", &["/home/OBr ien/key"]),
            (r"HostName a\ b", "hostname", &["a b"]),
            ("HostName foo#bar # trailing comment", "hostname", &["foo#bar"]),
            (r##"HostName "a#b" #c"##, "hostname", &["a#b"]),
            (r##"HostName "#x""##, "hostname", &["#x"]),
            ("HostName #only a comment", "hostname", &[]),
            (r#"Host web "db server" 'cache 1'"#, "host", &["web", "db server", "cache 1"]),
            (r#"HostName "it's""#, "hostname", &["it's"]),
            (r#"User """#, "user", &[""]),
            ("Host", "host", &[]),
            ("Host\ta\t\tb", "host", &["a", "b"]),
            // Stray byte order marks and carriage returns are not part of the keyword or value.
            ("\u{feff}HostName x\r", "hostname", &["x"]),
        ];
        for &(line, keyword, args) in cases {
            let (kw, rest) = split_keyword(line).unwrap_or_else(|| panic!("no keyword: {line:?}"));
            assert_eq!(kw.to_ascii_lowercase(), keyword, "keyword of {line:?}");
            assert_eq!(split_args(rest).unwrap(), args, "arguments of {line:?}");
        }
    }

    #[test]
    fn blank_and_comment_lines_have_no_keyword() {
        for line in [
            "",
            "   ",
            "\t",
            "# Host x",
            "  # indented",
            "; semicolon",
            "= value",
        ] {
            assert!(split_keyword(line).is_none(), "{line:?}");
        }
    }

    #[test]
    fn unterminated_quotes_are_detected() {
        for line in [
            r#"IdentityFile "C:\Users\John Doe\.ssh\id"#,
            "HostName 'abc",
            r#"Host "a b"#,
            "HostName it's",
            r#"User "a\""#,
        ] {
            let (_, rest) = split_keyword(line).unwrap();
            assert_eq!(split_args(rest), Err(UnterminatedQuote), "{line:?}");
        }
    }

    #[test]
    fn wildcards_follow_glob_rules() {
        assert!(glob_matches("*.conf", "a.conf"));
        assert!(glob_matches("*.CONF", "a.conf"));
        assert!(glob_matches("a?c", "abc"));
        assert!(!glob_matches("a?c", "ac"));
        assert!(!glob_matches("*.conf", ".hidden.conf"));
        assert!(!glob_matches("?onf", ".onf"));
        assert!(glob_matches(".*.conf", ".hidden.conf"));
    }

    #[test]
    fn expand_user_handles_tilde_and_percent_d_and_keeps_quotes() {
        let home = Path::new("home-dir");
        assert_eq!(
            expand_user("~/.ssh/id", home),
            home.join(".ssh/id").to_string_lossy()
        );
        assert_eq!(
            expand_user(r"~\.ssh\id", home),
            home.join(r".ssh\id").to_string_lossy()
        );
        assert_eq!(
            expand_user("%d/keys/k", home),
            format!("{}/keys/k", home.display())
        );
        assert_eq!(expand_user("/etc/ssh/key", home), "/etc/ssh/key");
        // Quotes were already removed by the tokenizer; one that is left is a literal character.
        assert_eq!(expand_user("\"x\"", home), "\"x\"");
    }

    // ---- decoding ----

    #[test]
    fn decode_recognises_boms_and_marks_malformed_input() {
        let cases: Vec<(Vec<u8>, &str, Encoding, bool)> = vec![
            (b"Host a".to_vec(), "Host a", Encoding::Utf8, false),
            (
                b"\xEF\xBB\xBFHost a".to_vec(),
                "Host a",
                Encoding::Utf8Bom,
                false,
            ),
            (
                utf16("Host \u{e9}", false),
                "Host \u{e9}",
                Encoding::Utf16Le,
                false,
            ),
            (
                utf16("Host \u{e9}", true),
                "Host \u{e9}",
                Encoding::Utf16Be,
                false,
            ),
            (b"caf\xE9".to_vec(), "caf\u{fffd}", Encoding::Utf8, true),
            // A dangling byte and an unpaired surrogate are malformed UTF-16.
            (
                vec![0xFF, 0xFE, b'A', 0x00, b'B'],
                "A\u{fffd}",
                Encoding::Utf16Le,
                true,
            ),
            (
                vec![0xFE, 0xFF, 0xD8, 0x00],
                "\u{fffd}",
                Encoding::Utf16Be,
                true,
            ),
        ];
        for (bytes, text, encoding, lossy) in cases {
            let decoded = decode(&bytes);
            assert_eq!(
                (decoded.text.as_str(), decoded.encoding, decoded.lossy),
                (text, encoding, lossy),
                "{bytes:?}"
            );
        }
    }

    // ---- importing ----

    #[test]
    fn quoted_windows_identity_file_with_a_space_stays_whole() {
        let result = import(concat!(
            "Host win\n",
            "  HostName=example.com\n",
            "  User = \"john doe\"\n",
            "  IdentityFile \"C:\\Users\\John Doe\\.ssh\\id_ed25519\" # my key\n",
        ));
        let win = entry(&result, "win");
        assert_eq!(win.host_name, "example.com");
        assert_eq!(win.user.as_deref(), Some("john doe"));
        assert_eq!(
            win.identity_file.as_deref(),
            Some(r"C:\Users\John Doe\.ssh\id_ed25519")
        );
        assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    }

    #[test]
    fn unterminated_quote_is_a_warning_and_later_lines_still_apply() {
        let home = home_with(&[(
            ".ssh/config",
            concat!(
                "Host a\n",
                "  HostName 1.2.3.4\n",
                "  IdentityFile \"C:\\Users\\John Doe\\.ssh\\id\n",
                "  User bob\n",
            ),
        )]);
        let result = read_ssh_config_at(home.path());
        let a = entry(&result, "a");
        assert_eq!(
            (
                a.host_name.as_str(),
                a.user.as_deref(),
                a.identity_file.as_deref()
            ),
            ("1.2.3.4", Some("bob"), None)
        );
        assert_eq!(result.warnings.len(), 1, "{:?}", result.warnings);
        let w = &result.warnings[0];
        assert_eq!(w.file, config_file(home.path()).to_string_lossy());
        assert_eq!(w.line, Some(3));
        assert!(
            w.message.contains("Unterminated quote") && w.message.contains("IdentityFile"),
            "{}",
            w.message
        );
    }

    #[test]
    fn missing_and_invalid_arguments_are_warnings() {
        let result = import(concat!(
            "Host\n",
            "Host a\n",
            "  Port abc\n",
            "  HostName \"\"\n",
            "  User\n",
            "  Port 70000\n",
        ));
        let a = entry(&result, "a");
        assert_eq!(
            (a.host_name.as_str(), a.port, a.user.as_deref()),
            ("a", 22, None)
        );
        let lines: Vec<Option<usize>> = result.warnings.iter().map(|w| w.line).collect();
        assert_eq!(
            lines,
            [Some(1), Some(3), Some(4), Some(5), Some(6)],
            "{:?}",
            result.warnings
        );
        assert!(result.warnings[1].message.contains("Invalid port \"abc\""));
    }

    #[test]
    fn lines_of_other_keywords_are_not_looked_at() {
        let result = import(concat!(
            "Host a\n",
            "  ProxyCommand ssh -W \"%h:%p\n",
            "  RemoteCommand echo it's\n",
            "Match exec \"test -f\n",
            "  User ghost\n",
            "Host b\n",
        ));
        assert_eq!(aliases(&result), ["a", "b"]);
        assert_eq!(entry(&result, "a").user, None);
        assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    }

    #[test]
    fn a_flood_of_problems_is_cut_off_with_a_notice() {
        let result = import(&"User \"x\n".repeat(MAX_WARNINGS + 50));
        assert_eq!(result.warnings.len(), MAX_WARNINGS + 1);
        assert_eq!(result.warnings[0].line, Some(1));
        let last = &result.warnings[MAX_WARNINGS];
        assert!(
            last.message.contains("further warnings"),
            "{}",
            last.message
        );
    }

    #[test]
    fn utf8_bom_keeps_the_first_host_block() {
        let result = import_bytes(
            b"\xEF\xBB\xBFHost first\n  HostName 1.1.1.1\nHost second\n  HostName 2.2.2.2\n",
        );
        assert_eq!(aliases(&result), ["first", "second"]);
        assert_eq!(entry(&result, "first").host_name, "1.1.1.1");
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].message.contains("byte order mark"));
        assert_eq!(result.warnings[0].line, None);
    }

    #[test]
    fn utf16_files_with_a_bom_are_decoded_and_reported() {
        for (big_endian, name) in [(false, "UTF-16LE"), (true, "UTF-16BE")] {
            let text = "Host first\r\n  HostName 1.1.1.1\r\nHost second\r\n  User bob\r\n";
            let result = import_bytes(&utf16(text, big_endian));
            assert_eq!(aliases(&result), ["first", "second"], "{name}");
            assert_eq!(entry(&result, "second").user.as_deref(), Some("bob"));
            assert_eq!(result.warnings.len(), 1, "{name}: {:?}", result.warnings);
            assert!(
                result.warnings[0].message.contains(name),
                "{}",
                result.warnings[0].message
            );
        }
    }

    #[test]
    fn invalid_utf8_is_decoded_lossily_and_reported() {
        let result = import_bytes(b"# caf\xE9\nHost a\n  HostName 1.2.3.4\n");
        assert_eq!(entry(&result, "a").host_name, "1.2.3.4");
        assert_eq!(result.warnings.len(), 1, "{:?}", result.warnings);
        assert!(result.warnings[0].message.contains("not valid UTF-8"));
    }

    #[test]
    fn utf16_without_a_bom_is_reported_instead_of_silently_ignored() {
        let mut bytes = utf16("Host a\n", false);
        bytes.drain(..2);
        let result = import_bytes(&bytes);
        assert!(result.entries.is_empty());
        assert_eq!(result.warnings.len(), 1, "{:?}", result.warnings);
        assert!(result.warnings[0].message.contains("NUL"));
    }

    #[test]
    fn missing_config_is_an_empty_result_without_warnings() {
        let home = tempfile::tempdir().unwrap();
        let result = read_ssh_config_at(home.path());
        assert!(result.entries.is_empty() && result.warnings.is_empty());
    }

    #[test]
    fn unreadable_config_is_a_warning() {
        let home = tempfile::tempdir().unwrap();
        let config = config_file(home.path());
        fs::create_dir_all(&config).unwrap();
        let result = read_ssh_config_at(home.path());
        assert!(result.entries.is_empty());
        assert_eq!(result.warnings.len(), 1);
        assert_eq!(result.warnings[0].file, config.to_string_lossy());
        assert_eq!(result.warnings[0].line, None);
        assert!(result.warnings[0].message.starts_with("Cannot read"));
    }

    #[test]
    fn host_lines_with_several_aliases_and_defaults() {
        let result = import(concat!(
            "Host web1 web2 \"web 3\"\n",
            "  HostName 10.0.0.1\n",
            "  User deploy\n",
            "  Port 2200\n",
            "  ProxyJump bastion@gw:2222\n",
            "\n",
            "Host plain\n",
        ));
        assert_eq!(aliases(&result), ["web1", "web2", "web 3", "plain"]);
        for alias in ["web1", "web2", "web 3"] {
            let e = entry(&result, alias);
            assert_eq!((e.host_name.as_str(), e.port), ("10.0.0.1", 2200));
            assert_eq!(e.user.as_deref(), Some("deploy"));
            assert_eq!(e.proxy_jump.as_deref(), Some("bastion@gw:2222"));
        }
        let plain = entry(&result, "plain");
        assert_eq!((plain.host_name.as_str(), plain.port), ("plain", 22));
        assert!(
            plain.user.is_none() && plain.identity_file.is_none() && plain.proxy_jump.is_none()
        );
        assert!(result.warnings.is_empty());
    }

    #[test]
    fn wildcard_and_negated_patterns_are_skipped() {
        let result = import(concat!(
            "Host *\n",
            "  User everyone\n",
            "Host *.example.com !bad.example.com real \"*\"\n",
            "  User x\n",
            "Host dev-?\n",
            "Host ok\n",
        ));
        assert_eq!(aliases(&result), ["real", "ok"]);
        assert_eq!(entry(&result, "ok").user, None);
    }

    #[test]
    fn first_value_and_first_alias_win() {
        let result = import(concat!(
            "Host a\n",
            "  HostName first.example.com\n",
            "  HostName second.example.com\n",
            "  Port 2200\n",
            "  Port 2300\n",
            "Host a\n",
            "  HostName third.example.com\n",
            "Host a b\n",
            "  HostName fourth.example.com\n",
        ));
        assert_eq!(aliases(&result), ["a", "b"]);
        let a = entry(&result, "a");
        assert_eq!((a.host_name.as_str(), a.port), ("first.example.com", 2200));
        assert_eq!(entry(&result, "b").host_name, "fourth.example.com");
    }

    #[test]
    fn match_blocks_and_options_outside_host_blocks_are_ignored() {
        let result = import(concat!(
            "User global\n",
            "Host a\n",
            "  HostName 1.1.1.1\n",
            "Match host a\n",
            "  HostName 9.9.9.9\n",
            "  User ghost\n",
            "Host b\n",
            "  User bob\n",
        ));
        let a = entry(&result, "a");
        assert_eq!((a.host_name.as_str(), a.user.as_deref()), ("1.1.1.1", None));
        assert_eq!(entry(&result, "b").user.as_deref(), Some("bob"));
    }

    #[test]
    fn identity_files_expand_tilde_and_percent_d() {
        let home = home_with(&[(
            ".ssh/config",
            concat!(
                "Host a\n  IdentityFile ~/.ssh/id_ed25519\n",
                "Host b\n  IdentityFile %d/keys/b\n",
                "Host c\n  IdentityFile /abs/c\n",
            ),
        )]);
        let result = read_ssh_config_at(home.path());
        let expected = |rel: &str| home.path().join(rel).to_string_lossy().to_string();
        assert_eq!(
            entry(&result, "a").identity_file,
            Some(expected(".ssh/id_ed25519"))
        );
        assert_eq!(
            entry(&result, "b").identity_file,
            Some(format!("{}/keys/b", home.path().display()))
        );
        assert_eq!(entry(&result, "c").identity_file.as_deref(), Some("/abs/c"));
    }

    // ---- Include ----

    #[test]
    fn relative_includes_are_relative_to_dot_ssh() {
        let home = home_with(&[
            (".ssh/config", "Include conf.d/a.conf\nHost main\n"),
            (".ssh/conf.d/a.conf", "Host from-a\nInclude b.conf\n"),
            (".ssh/b.conf", "Host from-ssh-dir\n"),
            (".ssh/conf.d/b.conf", "Host from-conf-d\n"),
        ]);
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["from-a", "from-ssh-dir", "main"]);
        assert!(result.warnings.is_empty());
    }

    #[test]
    fn includes_accept_absolute_tilde_quoted_and_multiple_paths() {
        let home = home_with(&[
            (
                "other dir/abs.conf",
                "Host abs\n  HostName abs.example.com\n",
            ),
            ("tilde.conf", "Host tilde\n"),
            (".ssh/one.conf", "Host one\n"),
            (".ssh/two.conf", "Host two\n"),
        ]);
        let abs = slashed(&home.path().join("other dir/abs.conf"));
        let config =
            format!("Include \"{abs}\" ~/tilde.conf\nInclude one.conf two.conf\nHost main\n");
        put(home.path(), ".ssh/config", config.as_bytes());
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["abs", "tilde", "one", "two", "main"]);
        assert_eq!(entry(&result, "abs").host_name, "abs.example.com");
        assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    }

    #[test]
    fn include_globs_are_sorted_and_skip_hidden_files_and_directories() {
        let home = home_with(&[
            (".ssh/config", "Include conf.d/*.conf\nHost main\n"),
            (".ssh/conf.d/20-b.conf", "Host b\n"),
            (".ssh/conf.d/10-a.conf", "Host a\n"),
            (".ssh/conf.d/.hidden.conf", "Host hidden\n"),
            (".ssh/conf.d/notes.txt", "Host notes\n"),
            (".ssh/conf.d/30-dir.conf/inner.conf", "Host inner\n"),
        ]);
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["a", "b", "main"]);
        assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    }

    #[test]
    fn include_globs_work_in_directory_components() {
        let home = home_with(&[
            (".ssh/config", "Include hosts/*/ssh.config\n"),
            (".ssh/hosts/vm2/ssh.config", "Host vm2\n"),
            (".ssh/hosts/vm1/ssh.config", "Host vm1\n"),
            (".ssh/hosts/ssh.config", "Host not-in-a-subdirectory\n"),
            (".ssh/hosts/vm3/other", "Host other\n"),
        ]);
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["vm1", "vm2"]);
        assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    }

    #[test]
    fn included_hosts_keep_their_place_and_the_first_definition_wins() {
        let home = home_with(&[
            (
                ".ssh/config",
                concat!(
                    "Host dup\n",
                    "  HostName from-main\n",
                    "Include extra.conf\n",
                    "  User late\n",
                    "Host after\n",
                ),
            ),
            (
                ".ssh/extra.conf",
                "Host dup\n  HostName from-extra\nHost extra\n",
            ),
        ]);
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["dup", "extra", "after"]);
        let dup = entry(&result, "dup");
        // Options after the `Include` still belong to the block that was open before it.
        assert_eq!(
            (dup.host_name.as_str(), dup.user.as_deref()),
            ("from-main", Some("late"))
        );
    }

    #[test]
    fn include_nesting_is_limited_and_reported_once() {
        let home = tempfile::tempdir().unwrap();
        put(home.path(), ".ssh/config", b"Include d1.conf\n");
        for n in 1..=7 {
            let text = format!("Host h{n}\nInclude d{}.conf\n", n + 1);
            put(home.path(), &format!(".ssh/d{n}.conf"), text.as_bytes());
        }
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["h1", "h2", "h3", "h4", "h5"]);
        assert_eq!(result.warnings.len(), 1, "{:?}", result.warnings);
        let w = &result.warnings[0];
        assert!(w.file.ends_with("d5.conf") && w.line == Some(2), "{w:?}");
        assert!(
            w.message.contains("too deep") && w.message.contains("d6.conf"),
            "{}",
            w.message
        );
    }

    #[test]
    fn an_include_cycle_terminates_with_a_single_warning() {
        let result = import("Host loop\n  HostName l\nInclude config\n");
        assert_eq!(aliases(&result), ["loop"]);
        assert_eq!(result.warnings.len(), 1, "{:?}", result.warnings);
        assert!(result.warnings[0].message.contains("too deep"));
    }

    #[test]
    fn missing_includes_are_silent_but_unreadable_ones_are_warnings() {
        let home = home_with(&[
            (
                ".ssh/config",
                "Include missing.conf\nInclude nothing-*.conf\nInclude conf.d\nHost a\n",
            ),
            (".ssh/conf.d/x.conf", "Host x\n"),
        ]);
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["a"]);
        assert_eq!(result.warnings.len(), 1, "{:?}", result.warnings);
        let w = &result.warnings[0];
        assert_eq!(w.file, config_file(home.path()).to_string_lossy());
        assert_eq!(w.line, Some(3));
        assert!(
            w.message.starts_with("Cannot read included file"),
            "{}",
            w.message
        );
    }

    #[test]
    fn problems_in_included_files_name_that_file() {
        let home = home_with(&[
            (".ssh/config", "Include extra.conf\nHost a\n"),
            (".ssh/extra.conf", "HostName \"oops\nHost b\n"),
        ]);
        let result = read_ssh_config_at(home.path());
        assert_eq!(aliases(&result), ["b", "a"]);
        assert_eq!(result.warnings.len(), 1);
        assert!(result.warnings[0].file.ends_with("extra.conf"));
        assert_eq!(result.warnings[0].line, Some(1));
    }

    // ---- raw editor ----

    #[test]
    fn read_raw_reports_a_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".ssh/config");
        let raw = read_raw_at(&path).unwrap();
        assert_eq!(raw.path, path.to_string_lossy());
        assert_eq!(
            (
                raw.content.as_str(),
                raw.exists,
                raw.encoding.as_str(),
                raw.lossy
            ),
            ("", false, "utf-8", false)
        );
    }

    #[test]
    fn read_raw_reports_encoding_and_lossiness() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config");
        let cases: Vec<(Vec<u8>, &str, &str, bool)> = vec![
            (b"Host a\n".to_vec(), "Host a\n", "utf-8", false),
            (
                b"\xEF\xBB\xBFHost a\n".to_vec(),
                "Host a\n",
                "utf-8-bom",
                false,
            ),
            (utf16("Host a\n", false), "Host a\n", "utf-16le", false),
            (utf16("Host a\n", true), "Host a\n", "utf-16be", false),
            (b"# caf\xE9\n".to_vec(), "# caf\u{fffd}\n", "utf-8", true),
            (vec![0xFF, 0xFE, b'A'], "\u{fffd}", "utf-16le", true),
        ];
        for (bytes, content, encoding, lossy) in cases {
            fs::write(&path, &bytes).unwrap();
            let raw = read_raw_at(&path).unwrap();
            assert!(raw.exists);
            assert_eq!(
                (raw.content.as_str(), raw.encoding.as_str(), raw.lossy),
                (content, encoding, lossy),
                "{bytes:?}"
            );
        }
    }

    #[test]
    fn read_raw_fails_with_an_io_error_when_the_path_is_not_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let err = read_raw_at(dir.path()).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Io);
        assert!(err.message.starts_with("Cannot read"), "{}", err.message);
    }

    #[test]
    fn write_raw_creates_the_ssh_dir_and_the_file() {
        let home = tempfile::tempdir().unwrap();
        let path = config_path_in(home.path());
        assert_eq!(write_raw_at(&path, "Host a\r\n  User x").unwrap(), None);
        // The editor's text is written as is: no BOM, no added newline.
        assert_eq!(fs::read(&path).unwrap(), b"Host a\r\n  User x");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&path), 0o600);
            assert_eq!(mode(path.parent().unwrap()), 0o700);
        }
    }

    #[cfg(unix)]
    #[test]
    fn write_raw_tightens_the_permissions_of_an_existing_file() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let path = put(home.path(), ".ssh/config", b"old\n");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        write_raw_at(&path, "new\n").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn every_changed_save_makes_its_own_backup() {
        let home = tempfile::tempdir().unwrap();
        let path = config_path_in(home.path());
        assert_eq!(write_raw_at(&path, "v1\n").unwrap(), None);
        let first = write_raw_at(&path, "v2\n").unwrap().expect("backup of v1");
        let second = write_raw_at(&path, "v3\n").unwrap().expect("backup of v2");
        assert_ne!(first, second);
        assert_eq!(fs::read_to_string(&first).unwrap(), "v1\n");
        assert_eq!(fs::read_to_string(&second).unwrap(), "v2\n");
        assert_eq!(fs::read_to_string(&path).unwrap(), "v3\n");
        for backup in [&first, &second] {
            let name = Path::new(backup).file_name().unwrap().to_string_lossy();
            assert!(name.starts_with("config.bak-"), "{name}");
            assert_eq!(Path::new(backup).parent(), path.parent());
        }
        // No temporary files are left behind.
        assert_eq!(file_names(path.parent().unwrap()).len(), 3);
    }

    #[test]
    fn saving_unchanged_content_makes_no_backup() {
        let home = tempfile::tempdir().unwrap();
        let path = config_path_in(home.path());
        write_raw_at(&path, "same\n").unwrap();
        assert_eq!(write_raw_at(&path, "same\n").unwrap(), None);
        assert_eq!(file_names(path.parent().unwrap()), ["config"]);
    }

    #[test]
    fn only_the_newest_ten_backups_are_kept() {
        let home = tempfile::tempdir().unwrap();
        let path = put(home.path(), ".ssh/config", b"old\n");
        for n in 1..=12 {
            put(
                home.path(),
                &format!(".ssh/config.bak-20200101-0000{n:02}"),
                b"ancient\n",
            );
        }
        let backup = write_raw_at(&path, "new\n").unwrap().expect("backup");
        let backups: Vec<String> = file_names(path.parent().unwrap())
            .into_iter()
            .filter(|n| n.starts_with("config.bak-"))
            .collect();
        assert_eq!(backups.len(), 10, "{backups:?}");
        assert!(Path::new(&backup).exists());
        for n in 1..=3 {
            assert!(!backups.contains(&format!("config.bak-20200101-0000{n:02}")));
        }
        assert!(backups.contains(&"config.bak-20200101-000004".to_string()));
    }

    #[test]
    fn saving_replaces_utf16_with_utf8_and_keeps_the_original_bytes_in_the_backup() {
        let home = tempfile::tempdir().unwrap();
        let original = utf16("Host a\r\n", false);
        let path = put(home.path(), ".ssh/config", &original);
        let backup = write_raw_at(&path, "Host a\n").unwrap().expect("backup");
        assert_eq!(fs::read(&path).unwrap(), b"Host a\n");
        assert_eq!(fs::read(backup).unwrap(), original);
    }

    #[test]
    fn saving_fails_without_touching_a_path_that_cannot_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let err = write_raw_at(dir.path(), "x").unwrap_err();
        assert_eq!(err.kind, ErrorKind::Io);
        assert!(err.message.contains("nothing was saved"), "{}", err.message);
        assert!(dir.path().is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn saving_is_aborted_when_the_backup_cannot_be_made() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let path = put(home.path(), ".ssh/config", b"original\n");
        let ssh_dir = path.parent().unwrap();
        fs::set_permissions(ssh_dir, fs::Permissions::from_mode(0o500)).unwrap();
        // Root ignores directory permissions, in which case there is nothing to test.
        let can_create = fs::File::create(ssh_dir.join("probe")).is_ok();
        let result = write_raw_at(&path, "changed\n");
        fs::set_permissions(ssh_dir, fs::Permissions::from_mode(0o700)).unwrap();
        if !can_create {
            let err = result.unwrap_err();
            assert_eq!(err.kind, ErrorKind::Io);
            assert!(err.message.contains("back up"), "{}", err.message);
            assert_eq!(fs::read_to_string(&path).unwrap(), "original\n");
        }
    }

    #[cfg(unix)]
    #[test]
    fn saving_through_a_symlink_updates_the_target_and_keeps_the_link() {
        let home = tempfile::tempdir().unwrap();
        let target = put(home.path(), "dotfiles/ssh_config", b"v1\n");
        let link = home.path().join(".ssh/config");
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let backup = write_raw_at(&link, "v2\n").unwrap().expect("backup");
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read_to_string(&target).unwrap(), "v2\n");
        assert_eq!(fs::read_to_string(&link).unwrap(), "v2\n");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "v1\n");
        assert_eq!(Path::new(&backup).parent(), link.parent());
    }

    // ---- JSON contract ----

    #[test]
    fn results_serialize_with_the_documented_field_names() {
        let result = SshConfigResult {
            entries: vec![SshConfigEntry {
                alias: "a".into(),
                host_name: "h".into(),
                port: 22,
                user: None,
                identity_file: Some("k".into()),
                proxy_jump: None,
            }],
            warnings: vec![ConfigWarning {
                file: "f".into(),
                line: None,
                message: "m".into(),
            }],
        };
        assert_eq!(
            serde_json::to_value(&result).unwrap(),
            json!({
                "entries": [{
                    "alias": "a", "host_name": "h", "port": 22, "user": null,
                    "identity_file": "k", "proxy_jump": null
                }],
                "warnings": [{ "file": "f", "line": null, "message": "m" }]
            })
        );
        let raw = RawConfig {
            path: "p".into(),
            content: "c".into(),
            exists: true,
            encoding: "utf-8-bom".into(),
            lossy: false,
        };
        assert_eq!(
            serde_json::to_value(&raw).unwrap(),
            json!({ "path": "p", "content": "c", "exists": true, "encoding": "utf-8-bom", "lossy": false })
        );
    }
}
