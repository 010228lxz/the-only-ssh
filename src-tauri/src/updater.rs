//! In-app updater: looks up the latest GitHub release, downloads the installer that fits the
//! running platform, verifies it and hands it to the operating system.
//!
//! # Trust model
//!
//! The webview is trusted application code, but it must not be able to make Rust download
//! arbitrary URLs, write arbitrary file names or run arbitrary programs. It therefore never
//! passes a URL, a file name or an installer path; the only things it may choose are the download
//! folder and (on Windows) the install folder.
//!
//! 1. [`check`] queries the GitHub API over TLS, picks the asset for the running platform and
//!    remembers the vetted result in [`UpdateState`]. Asset URLs must have the form
//!    `https://github.com/010228lxz/the-only-ssh/releases/download/<tag>/<file>` (see
//!    `validate_asset_url`). Redirects (GitHub serves downloads from a CDN) are followed at most
//!    five times, only over https and only to `github.com` or `*.githubusercontent.com`.
//! 2. [`download`] fetches only that remembered URL and hashes the stream with SHA-256. The data is
//!    written to `<name>.part`, where `<name>` is derived from the vetted asset name
//!    (`safe_file_name`), and only gets its final name once its size and hash match what GitHub
//!    publishes for the asset: the `digest` field of the release API, or a checksum file attached
//!    to the same release. A package without a published digest is never downloaded.
//! 3. [`install`] only launches the file recorded by the last successful download. Right before
//!    the launch that file is copied into a folder in the per-user application data folder
//!    (which other users cannot write to) while the very bytes that are copied are hashed, and
//!    the copy is refused unless its hash is the published one. What runs is therefore exactly
//!    the verified content, even when the download folder is a shared one, and a file that was
//!    swapped or removed since the download is refused.
//!
//! A detached Ed25519 signature binds the tag, asset name and SHA-256 to a public key
//! pinned at compile time. Unsigned, older and unverifiable releases are browse-only.
//! See scripts/sign-update.mjs for the offline signing command.
//!
//! The module has no dependency on Tauri; progress is reported through [`crate::events::Events`].

use crate::error::{AppError, AppResult, ErrorKind};
use crate::events::{emit, Events};
use base64::{engine::general_purpose::STANDARD, Engine};
use openssl::pkey::{Id, PKey, Public};
use openssl::sign::Verifier;
use reqwest::Url;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

const LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/010228lxz/the-only-ssh/releases/latest";
const REPO_PATH: &str = "/010228lxz/the-only-ssh/";
const DOWNLOAD_PATH: &str = "/010228lxz/the-only-ssh/releases/download/";
const USER_AGENT: &str = "the-only-ssh-update-check";
const PROGRESS_EVENT: &str = "update:progress";

const API_TIMEOUT: Duration = Duration::from_secs(20);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REDIRECTS: usize = 5;

const MAX_RELEASE_JSON_BYTES: usize = 2 * 1024 * 1024;
const MAX_CHECKSUM_FILE_BYTES: u64 = 64 * 1024;
const MAX_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;
const PROGRESS_STEP: u64 = 256 * 1024;
const MAX_FILE_NAME_CHARS: usize = 120;
const MAX_INSTALL_DIR_CHARS: usize = 259;

/// Operating system family, as far as updating is concerned.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Windows,
    Macos,
    Other,
}

/// What the frontend should offer for the current platform.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallMode {
    /// Download, verify and run the installer silently (Windows).
    SilentInstaller,
    /// Download, verify and open the disk image (macOS).
    OpenPackage,
    /// Nothing can be installed from inside the app; send the user to the release page.
    ReleasePage,
}

impl Platform {
    fn current() -> Self {
        if cfg!(windows) {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::Macos
        } else {
            Self::Other
        }
    }

    fn install_mode(self) -> InstallMode {
        match self {
            Self::Windows => InstallMode::SilentInstaller,
            Self::Macos => InstallMode::OpenPackage,
            Self::Other => InstallMode::ReleasePage,
        }
    }
}

/// CPU architecture of the running binary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Arch {
    Arm64,
    X64,
    Other,
}

impl Arch {
    fn current() -> Self {
        match std::env::consts::ARCH {
            "aarch64" => Self::Arm64,
            "x86_64" => Self::X64,
            _ => Self::Other,
        }
    }
}

/// The installer for this platform that `check` found. The download URL stays in Rust.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AssetInfo {
    pub name: String,
    /// Size in bytes as published by GitHub (0 if unknown).
    pub size: u64,
    /// False when the release publishes no SHA-256 for the asset; `download` refuses such packages.
    pub sha256_available: bool,
    pub signature_verified: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateInfo {
    pub tag_name: String,
    pub html_url: String,
    pub platform: Platform,
    pub install_mode: InstallMode,
    pub asset: Option<AssetInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DownloadedInfo {
    pub path: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct InstallOutcome {
    /// The installer replaces the running app, so the caller has to exit it.
    pub exit_app: bool,
}

#[derive(Serialize)]
struct Progress {
    transferred: u64,
    total: u64,
}

/// What the last successful `check` found and what the last `download` produced. Managed as
/// Tauri state; the webview can only trigger actions on these remembered, vetted values.
#[derive(Default)]
pub struct UpdateState {
    inner: Mutex<Inner>,
    /// Where verified packages are staged right before they are launched; `None` means the
    /// per-user application data folder.
    staging_root: Option<PathBuf>,
}

#[derive(Default)]
struct Inner {
    checked: Option<Checked>,
    downloaded: Option<Downloaded>,
    downloading: bool,
    installing: bool,
    /// An installer that replaces the running app has been started; the app is about to exit.
    installer_started: bool,
}

struct Checked {
    tag: String,
    page: Url,
    asset: Option<VettedAsset>,
}

#[derive(Debug, Clone)]
struct VettedAsset {
    name: String,
    url: Url,
    size: u64,
    sha256: Option<String>,
    signature_verified: bool,
}

struct Downloaded {
    path: PathBuf,
    sha256: String,
    tag: String,
}

#[derive(Debug)]
struct DownloadTarget {
    tag: String,
    asset: VettedAsset,
    sha256: String,
}

struct DownloadSlot<'a>(&'a UpdateState);

impl Drop for DownloadSlot<'_> {
    fn drop(&mut self) {
        self.0.lock().downloading = false;
    }
}

/// Held while a package is being prepared and launched. `started` is set once an installer that
/// replaces the running app has been launched: nothing may be launched after that.
struct InstallSlot<'a> {
    state: &'a UpdateState,
    started: bool,
}

impl Drop for InstallSlot<'_> {
    fn drop(&mut self) {
        let mut inner = self.state.lock();
        inner.installing = false;
        inner.installer_started |= self.started;
    }
}

impl UpdateState {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[cfg(test)]
    fn with_staging_root(root: PathBuf) -> Self {
        Self {
            staging_root: Some(root),
            ..Self::default()
        }
    }

    fn staging_root(&self) -> AppResult<PathBuf> {
        match &self.staging_root {
            Some(root) => Ok(root.clone()),
            None => default_staging_root(),
        }
    }

    fn begin_install(&self) -> AppResult<InstallSlot<'_>> {
        let mut inner = self.lock();
        if inner.installer_started {
            return Err(AppError::other(
                "The installer has already been started. The app is about to restart.",
            ));
        }
        if inner.installing {
            return Err(AppError::other(
                "An update installation is already in progress",
            ));
        }
        inner.installing = true;
        Ok(InstallSlot {
            state: self,
            started: false,
        })
    }

    fn set_checked(&self, checked: Checked) {
        self.lock().checked = Some(checked);
    }

    fn release_page(&self) -> AppResult<Url> {
        match &self.lock().checked {
            Some(checked) => Ok(checked.page.clone()),
            None => Err(no_check_yet()),
        }
    }

    fn download_target(&self) -> AppResult<DownloadTarget> {
        let inner = self.lock();
        let checked = inner.checked.as_ref().ok_or_else(no_check_yet)?;
        let asset = checked.asset.clone().ok_or_else(|| {
            AppError::new(
                ErrorKind::NotFound,
                "This release has no update package for this system. Open the release page instead.",
            )
        })?;
        let sha256 = asset.sha256.clone().ok_or_else(|| {
            AppError::new(
                ErrorKind::Integrity,
                "The release does not publish a SHA-256 checksum for this package, so it cannot be verified. \
                 Open the release page instead.",
            )
        })?;
        if !asset.signature_verified {
            return Err(AppError::new(
                ErrorKind::Integrity,
                "No trusted update signature for this release. Open the release page for details.",
            ));
        }
        Ok(DownloadTarget {
            tag: checked.tag.clone(),
            asset,
            sha256,
        })
    }

    fn begin_download(&self) -> AppResult<DownloadSlot<'_>> {
        let mut inner = self.lock();
        if inner.downloading {
            return Err(AppError::other("An update download is already in progress"));
        }
        inner.downloading = true;
        Ok(DownloadSlot(self))
    }

    fn record_download(&self, downloaded: Downloaded) {
        self.lock().downloaded = Some(downloaded);
    }

    /// The file of the last successful download, provided it is still the package the last check
    /// found: same release and same published digest.
    fn install_target(&self) -> AppResult<(PathBuf, String)> {
        let inner = self.lock();
        let downloaded = inner.downloaded.as_ref().ok_or_else(|| {
            AppError::new(ErrorKind::NotFound, "No update has been downloaded yet")
        })?;
        let published = inner
            .checked
            .as_ref()
            .filter(|checked| checked.tag == downloaded.tag)
            .and_then(|checked| checked.asset.as_ref())
            .filter(|asset| asset.signature_verified)
            .and_then(|asset| asset.sha256.as_deref());
        if published != Some(downloaded.sha256.as_str()) {
            return Err(AppError::new(
                ErrorKind::NotFound,
                "The downloaded update is out of date. Check for updates and download it again.",
            ));
        }
        Ok((downloaded.path.clone(), downloaded.sha256.clone()))
    }
}

fn no_check_yet() -> AppError {
    AppError::new(
        ErrorKind::NotFound,
        "No update information is available yet. Check for updates first.",
    )
}

/// Looks up the latest release and remembers the vetted result for `download`, `install` and
/// `open_release_page`.
pub async fn check(state: &UpdateState) -> AppResult<UpdateInfo> {
    check_with(
        state,
        &Transport::github()?,
        Platform::current(),
        Arch::current(),
    )
    .await
}

/// Downloads the package found by the last `check` into `dir` (or a temporary folder), verifies
/// its SHA-256 and remembers it for `install`. Progress is emitted as `update:progress` events
/// `{ "transferred": u64, "total": u64 }`.
pub async fn download(
    state: &UpdateState,
    events: Events,
    dir: Option<String>,
) -> AppResult<DownloadedInfo> {
    download_with(state, &Transport::github()?, &events, dir).await
}

/// Launches the package of the last successful `download`. `dir` is the optional install folder
/// (used by the Windows installer only; `None` keeps the folder of the running app).
///
/// Blocks while the package is copied and hashed, so call it from an async command or a worker
/// thread. Only one installation runs at a time, and once an installer that replaces the running
/// app has been started no other one is launched.
pub fn install(state: &UpdateState, dir: Option<String>) -> AppResult<InstallOutcome> {
    install_once(
        state,
        dir,
        Platform::current(),
        current_exe_dir(),
        spawn_installer,
    )
}

fn install_once(
    state: &UpdateState,
    dir: Option<String>,
    platform: Platform,
    exe_dir: Option<String>,
    launch: impl FnOnce(&Path, Option<&str>) -> AppResult<()>,
) -> AppResult<InstallOutcome> {
    let mut slot = state.begin_install()?;
    let outcome = install_with(state, dir, platform, exe_dir, launch)?;
    slot.started = outcome.exit_app;
    Ok(outcome)
}

/// Opens the release page of the last `check` in the default browser.
pub fn open_release_page(state: &UpdateState) -> AppResult<()> {
    open_release_page_with(state, open_in_browser)
}

fn open_release_page_with(
    state: &UpdateState,
    open: impl FnOnce(&str) -> AppResult<()>,
) -> AppResult<()> {
    let page = validate_release_page_url(state.release_page()?.as_str())?;
    open(page.as_str())
}

/// Everything that differs between production and the hermetic tests: the HTTP clients, the URL
/// rules and the limits.
struct Transport {
    public_key: Option<PKey<Public>>,
    api: reqwest::Client,
    files: reqwest::Client,
    latest_release_url: String,
    urls: UrlPolicy,
    max_download: u64,
    idle_timeout: Duration,
}

#[derive(Clone, Copy)]
struct UrlPolicy {
    asset: fn(&str) -> AppResult<Url>,
    page: fn(&str) -> AppResult<Url>,
}

impl Transport {
    fn github() -> AppResult<Self> {
        Ok(Self {
            public_key: option_env!("THE_ONLY_SSH_UPDATE_PUBLIC_KEY").and_then(update_key),
            api: http_client(redirect_policy(is_api_redirect), Some(API_TIMEOUT))?,
            files: http_client(redirect_policy(is_download_redirect), None)?,
            latest_release_url: LATEST_RELEASE_URL.to_string(),
            urls: UrlPolicy {
                asset: validate_asset_url,
                page: validate_release_page_url,
            },
            max_download: MAX_DOWNLOAD_BYTES,
            idle_timeout: IDLE_TIMEOUT,
        })
    }
}

fn client_builder(
    redirects: reqwest::redirect::Policy,
    total_timeout: Option<Duration>,
) -> reqwest::ClientBuilder {
    let builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .redirect(redirects)
        .connect_timeout(CONNECT_TIMEOUT);
    match total_timeout {
        Some(timeout) => builder.timeout(timeout),
        None => builder,
    }
}

fn http_client(
    redirects: reqwest::redirect::Policy,
    total_timeout: Option<Duration>,
) -> AppResult<reqwest::Client> {
    client_builder(redirects, total_timeout)
        .https_only(true)
        .build()
        .map_err(|e| AppError::other(format!("Could not set up the HTTP client: {e}")))
}

fn redirect_policy(allowed: fn(&Url) -> bool) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() > MAX_REDIRECTS {
            attempt.error("too many redirects")
        } else if allowed(attempt.url()) {
            attempt.follow()
        } else {
            attempt.error("redirect to a host that is not allowed")
        }
    })
}

fn is_download_redirect(url: &Url) -> bool {
    redirect_target_ok(url, |host| {
        host == "github.com"
            || host
                .strip_suffix(".githubusercontent.com")
                .is_some_and(|label| !label.is_empty())
    })
}

fn is_api_redirect(url: &Url) -> bool {
    redirect_target_ok(url, |host| host == "api.github.com")
}

fn redirect_target_ok(url: &Url, host_ok: impl Fn(&str) -> bool) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.host_str().is_some_and(host_ok)
}

fn update_key(encoded: &str) -> Option<PKey<Public>> {
    let key = PKey::public_key_from_der(&STANDARD.decode(encoded.trim()).ok()?).ok()?;
    (key.id() == Id::ED25519).then_some(key)
}

fn verify_signature(key: &PKey<Public>, tag: &str, name: &str, digest: &str, sig: &str) -> bool {
    let Ok(bytes) = STANDARD.decode(sig.trim()) else {
        return false;
    };
    let message = format!("The Only SSH update v1\n{tag}\n{name}\n{digest}\n");
    Verifier::new_without_digest(key)
        .and_then(|mut verifier| verifier.verify_oneshot(&bytes, message.as_bytes()))
        .unwrap_or(false)
}

async fn verify_release(
    transport: &Transport,
    release: &Value,
    tag: &str,
    asset: &VettedAsset,
) -> bool {
    let (Some(key), Some(digest)) = (&transport.public_key, &asset.sha256) else {
        return false;
    };
    let Ok(version) = semver::Version::parse(tag.strip_prefix('v').unwrap_or(tag)) else {
        return false;
    };
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION")).expect("Cargo package version");
    if !version.cmp_precedence(&current).is_gt() {
        return false;
    }
    let name = format!("{}.sig", asset.name);
    let Some(sidecar) = release["assets"].as_array().and_then(|assets| {
        assets.iter().find(|a| {
            a["name"] == name
                && a["state"] == "uploaded"
                && matches!(a["size"].as_u64(), Some(1..=1024))
        })
    }) else {
        return false;
    };
    let Ok(url) =
        (transport.urls.asset)(sidecar["browser_download_url"].as_str().unwrap_or_default())
    else {
        return false;
    };
    match fetch_text(transport, &url).await {
        Ok(sig) => verify_signature(key, tag, &asset.name, digest, &sig),
        Err(_) => false,
    }
}

async fn check_with(
    state: &UpdateState,
    transport: &Transport,
    platform: Platform,
    arch: Arch,
) -> AppResult<UpdateInfo> {
    let release = fetch_release(transport).await?;
    let tag = release["tag_name"]
        .as_str()
        .filter(|t| !t.is_empty() && t.chars().count() <= 64 && !t.chars().any(char::is_control))
        .ok_or_else(|| {
            AppError::other("The update check failed: GitHub returned an unexpected release")
        })?
        .to_string();
    let page =
        (transport.urls.page)(release["html_url"].as_str().unwrap_or_default()).map_err(|_| {
            AppError::other("The update check failed: GitHub returned an unexpected release URL")
        })?;

    let mut asset = select_asset(&release, platform, arch)
        .and_then(|a| VettedAsset::from_release(a, &transport.urls));
    if let Some(asset) = asset.as_mut() {
        if asset.sha256.is_none() {
            asset.sha256 = find_published_digest(transport, &release, &asset.name).await;
        }
        asset.signature_verified = verify_release(transport, &release, &tag, asset).await;
    }

    let info = UpdateInfo {
        tag_name: tag.clone(),
        html_url: page.to_string(),
        platform,
        install_mode: platform.install_mode(),
        asset: asset.as_ref().map(|a| AssetInfo {
            name: a.name.clone(),
            size: a.size,
            sha256_available: a.sha256.is_some(),
            signature_verified: a.signature_verified,
        }),
    };
    state.set_checked(Checked { tag, page, asset });
    Ok(info)
}

impl VettedAsset {
    fn from_release(asset: &Value, urls: &UrlPolicy) -> Option<Self> {
        let name = asset["name"].as_str()?;
        if safe_file_name(name).ok()? != name {
            return None;
        }
        let url = (urls.asset)(asset["browser_download_url"].as_str()?).ok()?;
        Some(Self {
            name: name.to_string(),
            url,
            size: asset["size"].as_u64().unwrap_or(0),
            sha256: asset["digest"].as_str().and_then(parse_digest),
            signature_verified: false,
        })
    }
}

async fn fetch_release(transport: &Transport) -> AppResult<Value> {
    let request = transport
        .api
        .get(&transport.latest_release_url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json");
    let response = send(request, transport.idle_timeout, "The update check failed").await?;
    let body = read_limited(response, MAX_RELEASE_JSON_BYTES, transport.idle_timeout).await?;
    serde_json::from_slice(&body).map_err(|_| {
        AppError::other("The update check failed: GitHub returned an unexpected response")
    })
}

/// Looks for a SHA-256 for `asset_name` in the checksum files attached to the release. Problems
/// with these optional files only mean that no digest is available.
async fn find_published_digest(
    transport: &Transport,
    release: &Value,
    asset_name: &str,
) -> Option<String> {
    for (file, per_asset) in checksum_assets(release, asset_name) {
        let size = file["size"].as_u64().unwrap_or(0);
        if size == 0 || size > MAX_CHECKSUM_FILE_BYTES {
            continue;
        }
        let Some(url) = file["browser_download_url"]
            .as_str()
            .and_then(|u| (transport.urls.asset)(u).ok())
        else {
            continue;
        };
        let Ok(text) = fetch_text(transport, &url).await else {
            continue;
        };
        if let Some(digest) = parse_checksum_file(&text, asset_name, per_asset) {
            return Some(digest);
        }
    }
    None
}

async fn fetch_text(transport: &Transport, url: &Url) -> AppResult<String> {
    let response = send(
        transport.files.get(url.clone()),
        transport.idle_timeout,
        "Could not read the checksum file",
    )
    .await?;
    let body = read_limited(
        response,
        MAX_CHECKSUM_FILE_BYTES as usize,
        transport.idle_timeout,
    )
    .await?;
    String::from_utf8(body).map_err(|_| AppError::other("The checksum file is not valid text"))
}

async fn send(
    request: reqwest::RequestBuilder,
    idle: Duration,
    what: &str,
) -> AppResult<reqwest::Response> {
    let response = tokio::time::timeout(idle, request.send())
        .await
        .map_err(|_| {
            AppError::new(
                ErrorKind::Timeout,
                format!("{what}: the server did not respond in time"),
            )
        })?
        .map_err(|e| net_error(what, e))?;
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let hint = if matches!(status.as_u16(), 403 | 429) {
        " (GitHub may be limiting requests from this network)"
    } else {
        ""
    };
    Err(AppError::other(format!("{what}: HTTP {status}{hint}")))
}

async fn read_limited(
    mut response: reqwest::Response,
    limit: usize,
    idle: Duration,
) -> AppResult<Vec<u8>> {
    let too_large = || AppError::other("The response from the update server is unexpectedly large");
    if response
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return Err(too_large());
    }
    let mut body = Vec::new();
    loop {
        let chunk = tokio::time::timeout(idle, response.chunk())
            .await
            .map_err(|_| AppError::new(ErrorKind::Timeout, "The update server stopped responding"))?
            .map_err(|e| net_error("The update server connection was interrupted", e))?;
        let Some(chunk) = chunk else { return Ok(body) };
        if body.len() + chunk.len() > limit {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
}

fn net_error(context: &str, error: reqwest::Error) -> AppError {
    let kind = if error.is_timeout() {
        ErrorKind::Timeout
    } else {
        ErrorKind::Other
    };
    let error = error.without_url();
    let mut message = format!("{context}: {error}");
    let mut source = std::error::Error::source(&error);
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    AppError::new(kind, message)
}

fn io_error(context: &str, error: std::io::Error) -> AppError {
    AppError::new(ErrorKind::Io, format!("{context}: {error}"))
}

async fn download_with(
    state: &UpdateState,
    transport: &Transport,
    events: &Events,
    dir: Option<String>,
) -> AppResult<DownloadedInfo> {
    let target = state.download_target()?;
    let url = (transport.urls.asset)(target.asset.url.as_str())?;
    let file_name = safe_file_name(&target.asset.name)?;
    let dir = resolve_download_dir(dir)?;
    let _slot = state.begin_download()?;

    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| io_error("Could not create the download folder", e))?;
    let dest = dir.join(&file_name);
    let mut part = PartFile::new(dir.join(format!("{file_name}.part")));
    let sha256 = stream_to_part(
        transport,
        events,
        &url,
        &part.path,
        target.asset.size,
        &target.sha256,
    )
    .await?;
    tokio::fs::rename(&part.path, &dest)
        .await
        .map_err(|e| io_error("Could not save the update package", e))?;
    part.disarm();

    state.record_download(Downloaded {
        path: dest.clone(),
        sha256: sha256.clone(),
        tag: target.tag,
    });
    Ok(DownloadedInfo {
        path: dest.to_string_lossy().into_owned(),
        sha256,
    })
}

fn resolve_download_dir(dir: Option<String>) -> AppResult<PathBuf> {
    let Some(dir) = dir.filter(|d| !d.trim().is_empty()) else {
        return Ok(std::env::temp_dir().join("The Only SSH-update"));
    };
    let invalid = |why: &str| {
        AppError::new(
            ErrorKind::InvalidInput,
            format!("Invalid download folder: {why}"),
        )
    };
    if dir.chars().any(char::is_control) {
        return Err(invalid("the path contains control characters"));
    }
    let path = PathBuf::from(dir);
    if !path.is_absolute() {
        return Err(invalid("the path must be absolute"));
    }
    if path.components().any(|c| c == Component::ParentDir) {
        return Err(invalid("the path must not contain \"..\""));
    }
    Ok(path)
}

/// Removes the partially downloaded file unless the download finished: covers errors, panics and
/// a dropped future alike.
struct PartFile {
    path: PathBuf,
    armed: bool,
}

impl PartFile {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for PartFile {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Streams the package into `part`, hashing it on the way, and returns its SHA-256 once the size
/// and the digest match. The caller removes `part` on every error.
async fn stream_to_part(
    transport: &Transport,
    events: &Events,
    url: &Url,
    part: &Path,
    advertised: u64,
    expected_sha256: &str,
) -> AppResult<String> {
    if advertised > transport.max_download {
        return Err(too_large());
    }
    let mut response = send(
        transport.files.get(url.clone()),
        transport.idle_timeout,
        "The download failed",
    )
    .await?;
    let content_length = response.content_length();
    if let Some(len) = content_length {
        if len > transport.max_download {
            return Err(too_large());
        }
        if advertised > 0 && len != advertised {
            return Err(size_mismatch(advertised, len));
        }
    }
    let total = if advertised > 0 {
        advertised
    } else {
        content_length.unwrap_or(0)
    };
    let limit = if advertised > 0 {
        advertised
    } else {
        transport.max_download
    };

    match tokio::fs::remove_file(part).await {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(io_error("Could not remove an earlier partial download", e)),
    }
    // `create_new` never writes through a symlink or into a file somebody else put there.
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(part)
        .await
        .map_err(|e| io_error("Could not create the update package file", e))?;

    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    let mut last_emit: u64 = 0;
    loop {
        let chunk = tokio::time::timeout(transport.idle_timeout, response.chunk())
            .await
            .map_err(|_| AppError::new(ErrorKind::Timeout, "The download stalled"))?
            .map_err(|e| net_error("The download was interrupted", e))?;
        let Some(chunk) = chunk else { break };
        received += chunk.len() as u64;
        if received > limit {
            return Err(if advertised > 0 {
                size_mismatch(advertised, received)
            } else {
                too_large()
            });
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| io_error("Could not write the update package", e))?;
        if received - last_emit >= PROGRESS_STEP {
            last_emit = received;
            emit(
                events,
                PROGRESS_EVENT,
                &Progress {
                    transferred: received,
                    total,
                },
            );
        }
    }
    file.flush()
        .await
        .map_err(|e| io_error("Could not write the update package", e))?;
    file.sync_all()
        .await
        .map_err(|e| io_error("Could not write the update package", e))?;
    drop(file);
    emit(
        events,
        PROGRESS_EVENT,
        &Progress {
            transferred: received,
            total: if total > 0 { total } else { received },
        },
    );

    if received == 0 {
        return Err(AppError::new(
            ErrorKind::Integrity,
            "The downloaded update is empty",
        ));
    }
    if advertised > 0 && received != advertised {
        return Err(size_mismatch(advertised, received));
    }
    let actual = hex(&hasher.finalize());
    if actual != expected_sha256 {
        return Err(AppError::new(
            ErrorKind::Integrity,
            "The downloaded update does not match the SHA-256 checksum published on GitHub and was discarded",
        )
        .with_details(json!({ "expected": expected_sha256, "actual": actual })));
    }
    Ok(actual)
}

fn too_large() -> AppError {
    AppError::other("The update package is larger than the allowed maximum")
}

fn size_mismatch(expected: u64, actual: u64) -> AppError {
    AppError::new(
        ErrorKind::Integrity,
        format!(
            "The downloaded update has an unexpected size ({actual} bytes instead of {expected}) and was discarded"
        ),
    )
}

fn install_with(
    state: &UpdateState,
    dir: Option<String>,
    platform: Platform,
    exe_dir: Option<String>,
    launch: impl FnOnce(&Path, Option<&str>) -> AppResult<()>,
) -> AppResult<InstallOutcome> {
    if platform == Platform::Other {
        return Err(AppError::new(
            ErrorKind::Unsupported,
            "Installing updates is not supported on this system. Open the release page instead.",
        ));
    }
    let (path, expected_sha256) = state.install_target()?;
    let install_dir = if platform == Platform::Windows {
        choose_install_dir(dir.as_deref(), exe_dir.as_deref())?
    } else {
        None
    };
    let staged = stage_verified_copy(&path, &expected_sha256, &state.staging_root()?)?;
    if let Err(e) = launch(&staged, install_dir.as_deref()) {
        remove_staged(&staged);
        return Err(e);
    }
    Ok(InstallOutcome {
        exit_app: platform == Platform::Windows,
    })
}

/// The folder chosen in Settings, or else the folder of the running app (so a silent install does
/// not end up in the default location); unusable app folders are ignored.
fn choose_install_dir(chosen: Option<&str>, exe_dir: Option<&str>) -> AppResult<Option<String>> {
    match chosen.map(str::trim).filter(|d| !d.is_empty()) {
        Some(dir) => validate_install_dir(dir).map(Some),
        None => Ok(exe_dir.and_then(|d| validate_install_dir(d).ok())),
    }
}

fn current_exe_dir() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_string_lossy();
    // The installer does not understand verbatim paths.
    Some(dir.strip_prefix("\\\\?\\").unwrap_or(&dir).to_string())
}

/// Where verified packages are staged: a folder inside the per-user application data folder.
fn default_staging_root() -> AppResult<PathBuf> {
    dirs::data_local_dir()
        .map(|dir| dir.join("The Only SSH").join("updates"))
        .ok_or_else(|| AppError::other("Could not find a folder to prepare the update in"))
}

/// How long a staged package is kept after it was made. Only the package of the install that is
/// in progress is needed, but an installer may still be running from an earlier one.
const STAGING_MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// Copies `source` into a fresh folder below `root` and returns the copy, provided that the bytes
/// that were copied hash to `expected_sha256`. Hashing what is copied, instead of hashing the
/// file and launching it afterwards, leaves nothing to race: the launched file is exactly the
/// verified content, and it sits in a folder that other users cannot write to.
fn stage_verified_copy(source: &Path, expected_sha256: &str, root: &Path) -> AppResult<PathBuf> {
    let name = source
        .file_name()
        .ok_or_else(|| AppError::other("The downloaded update has no file name"))?;
    let mut input = match std::fs::File::open(source) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(AppError::new(
                ErrorKind::Integrity,
                "The downloaded update is no longer there. Download it again.",
            ));
        }
        Err(e) => return Err(io_error("Could not read the downloaded update", e)),
    };
    let prepare = |e| io_error("Could not prepare the update package", e);
    create_private_dirs(root).map_err(prepare)?;
    let dir = root.join(uuid::Uuid::new_v4().simple().to_string());
    create_private_dirs(&dir).map_err(prepare)?;
    let staged = dir.join(name);
    match copy_and_hash(&mut input, &staged) {
        Ok(actual) if actual == expected_sha256 => {
            prune_staging(root, &dir, STAGING_MAX_AGE);
            Ok(staged)
        }
        Ok(_) => {
            let _ = std::fs::remove_dir_all(&dir);
            Err(AppError::new(
                ErrorKind::Integrity,
                "The downloaded update changed after it was verified. Download it again.",
            ))
        }
        Err(e) => {
            let _ = std::fs::remove_dir_all(&dir);
            Err(prepare(e))
        }
    }
}

fn copy_and_hash(input: &mut std::fs::File, target: &Path) -> std::io::Result<String> {
    use std::io::Write;
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > MAX_DOWNLOAD_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "the file is larger than any update package",
            ));
        }
        hasher.update(&buf[..n]);
        output.write_all(&buf[..n])?;
    }
    output.sync_all()?;
    Ok(hex(&hasher.finalize()))
}

/// Creates `path` (and missing parents) readable and writable by the current user only; on
/// Windows the folder inherits the access rules of the per-user application data folder.
fn create_private_dirs(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(path)
    }
}

/// The per-install folders have random 32-digit hexadecimal names; nothing else is ever deleted.
fn is_staging_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn remove_staged(staged: &Path) {
    if let Some(dir) = staged.parent().filter(|dir| is_staging_dir(dir)) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Deletes the staged packages of earlier installs that are at least `max_age` old. Best effort:
/// a folder that is still in use simply stays.
fn prune_staging(root: &Path, keep: &Path, max_age: Duration) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep || !is_staging_dir(&path) {
            continue;
        }
        let age = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok());
        if age.is_some_and(|age| age >= max_age) {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

#[cfg(windows)]
fn spawn_installer(path: &Path, install_dir: Option<&str>) -> AppResult<()> {
    use std::os::windows::process::CommandExt;
    // Silent install: the installer hooks remove the old version (keeping the data in APPDATA)
    // and start the new one when they are done.
    let mut cmd = std::process::Command::new(path);
    cmd.arg("/S");
    if let Some(dir) = install_dir {
        // NSIS requires /D= to be the last argument and not to be quoted, so it is passed raw.
        cmd.raw_arg(format!("/D={dir}"));
    }
    cmd.spawn()
        .map(drop)
        .map_err(|e| io_error("Could not start the installer", e))
}

#[cfg(target_os = "macos")]
fn spawn_installer(path: &Path, _install_dir: Option<&str>) -> AppResult<()> {
    let status = std::process::Command::new("open")
        .arg(path)
        .status()
        .map_err(|e| io_error("Could not open the update package", e))?;
    if status.success() {
        Ok(())
    } else {
        Err(AppError::other(format!(
            "Could not open the update package ({status})"
        )))
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn spawn_installer(_path: &Path, _install_dir: Option<&str>) -> AppResult<()> {
    Err(AppError::new(
        ErrorKind::Unsupported,
        "Installing updates is not supported on this system",
    ))
}

fn open_in_browser(url: &str) -> AppResult<()> {
    #[cfg(windows)]
    {
        // The exit code of explorer.exe is not meaningful, so only the launch itself is checked.
        let system_root = std::env::var_os("SystemRoot").map(PathBuf::from);
        let explorer = system_root
            .map(|root| root.join("explorer.exe"))
            .unwrap_or_else(|| PathBuf::from("explorer.exe"));
        std::process::Command::new(explorer)
            .arg(url)
            .spawn()
            .map(drop)
            .map_err(|e| io_error("Could not open the browser", e))
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let status = std::process::Command::new(opener)
            .arg(url)
            .status()
            .map_err(|e| io_error("Could not open the browser", e))?;
        if status.success() {
            Ok(())
        } else {
            Err(AppError::other(format!(
                "Could not open the browser ({status})"
            )))
        }
    }
}

/// Accepts only `https://github.com/010228lxz/the-only-ssh/releases/download/<tag>/<file>`.
fn validate_asset_url(raw: &str) -> AppResult<Url> {
    let url = parse_github_url(raw)?;
    match url.path().strip_prefix(DOWNLOAD_PATH) {
        Some(rest) if path_is_plain(rest, Some(2)) => Ok(url),
        _ => Err(rejected_url("not a release download of this repository")),
    }
}

/// Accepts only pages below `https://github.com/010228lxz/the-only-ssh/`.
fn validate_release_page_url(raw: &str) -> AppResult<Url> {
    let url = parse_github_url(raw)?;
    match url.path().strip_prefix(REPO_PATH) {
        Some(rest) if path_is_plain(rest, None) => Ok(url),
        _ => Err(rejected_url("not a page of this repository")),
    }
}

fn rejected_url(why: &str) -> AppError {
    AppError::new(
        ErrorKind::InvalidInput,
        format!("Rejected update URL: {why}"),
    )
}

fn parse_github_url(raw: &str) -> AppResult<Url> {
    // URL parsing silently normalises dot segments, encodings and backslashes, so these are
    // refused on the raw text first.
    let suspicious = raw.is_empty()
        || raw
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\' || c == '%')
        || raw
            .split('/')
            .any(|segment| segment == "." || segment == "..");
    if suspicious {
        return Err(rejected_url("unexpected characters"));
    }
    let url = Url::parse(raw).map_err(|_| rejected_url("not a valid URL"))?;
    if url.scheme() != "https" {
        return Err(rejected_url("only https is allowed"));
    }
    if url.host_str() != Some("github.com") {
        return Err(rejected_url("the host must be github.com"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(rejected_url("credentials are not allowed"));
    }
    if url.port().is_some() {
        return Err(rejected_url("custom ports are not allowed"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(rejected_url("queries and fragments are not allowed"));
    }
    Ok(url)
}

fn path_is_plain(rest: &str, segments: Option<usize>) -> bool {
    if rest.is_empty() {
        return segments.is_none();
    }
    let parts: Vec<&str> = rest.split('/').collect();
    segments.is_none_or(|n| parts.len() == n) && parts.iter().all(|part| is_plain_segment(part))
}

fn is_plain_segment(segment: &str) -> bool {
    segment != "."
        && segment != ".."
        && !segment.is_empty()
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+' | b'~'))
}

/// The name a downloaded package gets on disk, derived from the asset name: directory parts are
/// dropped and only plain ASCII `.exe` / `.dmg` names of at most 120 characters are accepted.
fn safe_file_name(name: &str) -> AppResult<String> {
    let invalid = |why: &str| {
        AppError::new(
            ErrorKind::InvalidInput,
            format!("Invalid update file name: {why}"),
        )
    };
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    if base.is_empty() || base == "." || base == ".." {
        return Err(invalid("the name is empty"));
    }
    if base.chars().count() > MAX_FILE_NAME_CHARS {
        return Err(invalid("the name is too long"));
    }
    let plain = base == base.trim()
        && base.chars().all(|c| c.is_ascii_graphic() || c == ' ')
        && !base.contains([':', '<', '>', '"', '|', '?', '*']);
    if !plain {
        return Err(invalid("the name contains unsupported characters"));
    }
    let lower = base.to_ascii_lowercase();
    match [".exe", ".dmg"]
        .iter()
        .find_map(|ext| lower.strip_suffix(ext))
    {
        Some(stem) if !stem.is_empty() => Ok(base.to_string()),
        _ => Err(invalid("only .exe and .dmg packages are supported")),
    }
}

/// Validates the folder passed to the Windows installer as `/D=<folder>` and returns it with
/// backslash separators and without a trailing separator.
///
/// The folder is appended to the command line unquoted (NSIS requires that), so it has to be a
/// plain absolute Windows path: a drive path (`C:\Apps\The Only SSH`) or a UNC path with a share and a
/// folder below it (`\\server\share\Apps`). Quotes, control characters, wildcards, `..`
/// components, alternate data streams and verbatim/device prefixes are refused. Drive and share
/// roots are refused too: installing straight into a root scatters the application over it, which
/// the folder picker never intends. Apostrophes are fine, they occur in user names.
fn validate_install_dir(dir: &str) -> AppResult<String> {
    let invalid = |why: &str| {
        AppError::new(
            ErrorKind::InvalidInput,
            format!("Invalid install folder: {why}"),
        )
    };
    if dir.chars().count() > MAX_INSTALL_DIR_CHARS {
        return Err(invalid("the path is too long"));
    }
    if dir
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '<' | '>' | '|' | '*' | '?'))
    {
        return Err(invalid("the path contains unsupported characters"));
    }
    let path = dir.replace('/', "\\");
    let (root, rest) = split_windows_root(&path)
        .ok_or_else(|| invalid("the path must be absolute, for example C:\\Apps\\The Only SSH"))?;
    let rest = rest.trim_end_matches('\\');
    if rest.is_empty() {
        return Err(invalid("a drive or share root cannot be used"));
    }
    let components: Vec<&str> = rest.split('\\').collect();
    let plain = components.iter().all(|c| {
        !c.is_empty()
            && *c != "."
            && *c != ".."
            && !c.contains(':')
            && !c.ends_with('.')
            && !c.ends_with(' ')
    });
    if !plain {
        return Err(invalid(
            "the path contains an empty, relative or unsupported component",
        ));
    }
    Ok(format!("{root}{}", components.join("\\")))
}

/// Splits `C:\rest` or `\\server\share\rest` into the root (including its trailing backslash) and
/// the remainder.
fn split_windows_root(path: &str) -> Option<(&str, &str)> {
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
        return Some(path.split_at(3));
    }
    let mut parts = path.strip_prefix("\\\\")?.splitn(3, '\\');
    let (server, share) = (parts.next()?, parts.next()?);
    let plain_name = |n: &str| !n.is_empty() && n != "." && n != ".." && !n.contains(':');
    if !plain_name(server) || !plain_name(share) {
        return None;
    }
    let rest = parts.next().unwrap_or_default();
    Some(path.split_at(path.len() - rest.len()))
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
            let _ = write!(out, "{b:02x}");
            out
        })
}

fn normalize_hex(candidate: &str) -> Option<String> {
    let valid = candidate.len() == 64 && candidate.bytes().all(|b| b.is_ascii_hexdigit());
    valid.then(|| candidate.to_ascii_lowercase())
}

/// Parses the `digest` field GitHub publishes for release assets: `sha256:<64 hex digits>`.
fn parse_digest(value: &str) -> Option<String> {
    let (algorithm, digest) = value.split_once(':')?;
    if algorithm.eq_ignore_ascii_case("sha256") {
        normalize_hex(digest)
    } else {
        None
    }
}

/// Finds the SHA-256 of `asset_name` in a checksum file: `sha256sum` lines (`<hex>  <name>`,
/// `<hex> *<name>`), BSD lines (`SHA256 (<name>) = <hex>`) and, for a file that belongs to the
/// asset alone (`per_asset`), a bare hash. Conflicting entries yield nothing.
fn parse_checksum_file(text: &str, asset_name: &str, per_asset: bool) -> Option<String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut found: Vec<String> = Vec::new();
    for line in text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        match split_checksum_line(line) {
            Some((digest, Some(name))) if name.rsplit(['/', '\\']).next() == Some(asset_name) => {
                found.push(digest)
            }
            Some((digest, None)) if per_asset => found.push(digest),
            _ => {}
        }
    }
    found.sort();
    found.dedup();
    match found.as_slice() {
        [digest] => Some(digest.clone()),
        _ => None,
    }
}

fn split_checksum_line(line: &str) -> Option<(String, Option<&str>)> {
    const BSD_PREFIX: &str = "sha256 (";
    if line
        .get(..BSD_PREFIX.len())
        .is_some_and(|p| p.eq_ignore_ascii_case(BSD_PREFIX))
    {
        let (name, digest) = line[BSD_PREFIX.len()..].rsplit_once(") = ")?;
        return Some((normalize_hex(digest.trim())?, Some(name)));
    }
    let (digest, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
    let digest = normalize_hex(digest)?;
    let name = rest.trim_start();
    if name.is_empty() {
        return Some((digest, None));
    }
    Some((digest, Some(name.strip_prefix('*').unwrap_or(name))))
}

/// The release asset to offer on this platform: the Windows NSIS installer (`*setup.exe`, never
/// the portable `the-only-ssh.exe`) or the macOS disk image for the CPU architecture.
fn select_asset(release: &Value, platform: Platform, arch: Arch) -> Option<&Value> {
    let (suffix, needs_arch_marker) = match platform {
        Platform::Windows => ("setup.exe", false),
        Platform::Macos => (".dmg", true),
        Platform::Other => return None,
    };
    release["assets"]
        .as_array()?
        .iter()
        .filter(|asset| {
            asset["state"]
                .as_str()
                .is_none_or(|state| state == "uploaded")
        })
        .filter_map(|asset| {
            let name = asset["name"].as_str()?;
            if !name.to_ascii_lowercase().ends_with(suffix) {
                return None;
            }
            Some((arch_rank(name, arch, needs_arch_marker)?, asset))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, asset)| asset)
}

/// How well an asset name fits the architecture (lower is better); `None` excludes the asset.
/// Assets that name no architecture at all only qualify when `needs_marker` is false.
fn arch_rank(name: &str, arch: Arch, needs_marker: bool) -> Option<u8> {
    let name = name.to_ascii_lowercase();
    let mentions = |markers: &[&str]| markers.iter().any(|marker| name.contains(marker));
    let arm64 = mentions(&["aarch64", "arm64"]);
    let x64 = mentions(&["x86_64", "x86-64", "x64", "amd64"]);
    let fits = match arch {
        Arch::Arm64 => arm64,
        Arch::X64 => x64,
        Arch::Other => false,
    };
    if fits {
        Some(0)
    } else if mentions(&["universal"]) {
        Some(1)
    } else if !arm64 && !x64 && !needs_marker {
        Some(2)
    } else {
        None
    }
}

/// Release assets that may carry the SHA-256 of `asset_name`, most specific first. The flag says
/// whether the file belongs to that asset alone.
fn checksum_assets<'a>(release: &'a Value, asset_name: &str) -> Vec<(&'a Value, bool)> {
    let own = [
        format!("{asset_name}.sha256").to_ascii_lowercase(),
        format!("{asset_name}.sha256sum").to_ascii_lowercase(),
    ];
    let mut found: Vec<(u8, &Value, bool)> = release["assets"]
        .as_array()
        .map(|assets| assets.as_slice())
        .unwrap_or_default()
        .iter()
        .filter(|asset| {
            asset["state"]
                .as_str()
                .is_none_or(|state| state == "uploaded")
        })
        .filter_map(|asset| {
            let name = asset["name"].as_str()?.to_ascii_lowercase();
            if own.contains(&name) {
                Some((0, asset, true))
            } else if matches!(
                name.as_str(),
                "sha256sums" | "sha256sums.txt" | "checksums.txt"
            ) {
                Some((1, asset, false))
            } else {
                None
            }
        })
        .collect();
    found.sort_by_key(|(rank, ..)| *rank);
    found
        .into_iter()
        .map(|(_, asset, per_asset)| (asset, per_asset))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EventSink;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::io::Write;
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread::JoinHandle;

    const RELEASE_DL: &str = "https://github.com/010228lxz/the-only-ssh/releases/download/v0.4.6";
    const RELEASE_PAGE: &str = "https://github.com/010228lxz/the-only-ssh/releases/tag/v0.4.6";
    const SETUP: &str = "TheOnlySSH_0.4.6_x64-setup.exe";
    const PORTABLE: &str = "the-only-ssh.exe";
    const DMG_ARM: &str = "TheOnlySSH_0.4.6_aarch64.dmg";
    const DMG_X64: &str = "TheOnlySSH_0.4.6_x64.dmg";
    const APP_ZIP: &str = "TheOnlySSH-macOS-arm64.app.zip";

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    fn sha256_hex(data: &[u8]) -> String {
        hex(&Sha256::digest(data))
    }

    fn digest_of(c: char) -> String {
        c.to_string().repeat(64)
    }

    /// Deterministic, incompressible test data.
    fn pseudo_random(len: usize) -> Vec<u8> {
        let mut x: u32 = 0x1234_5678;
        (0..len)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x >> 8) as u8
            })
            .collect()
    }

    fn dir_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn kind_of<T: std::fmt::Debug>(result: AppResult<T>) -> ErrorKind {
        result.unwrap_err().kind
    }

    // ---- URL policy -------------------------------------------------------------------------

    #[test]
    fn asset_urls_on_the_release_download_path_are_accepted() {
        for url in [
            format!("{RELEASE_DL}/{SETUP}"),
            format!("{RELEASE_DL}/{DMG_ARM}"),
            "https://github.com:443/010228lxz/the-only-ssh/releases/download/v1.0.0-rc.1+b5/a.dmg"
                .to_string(),
            "HTTPS://GitHub.COM/010228lxz/the-only-ssh/releases/download/v0.4.6/a.exe".to_string(),
        ] {
            let parsed = validate_asset_url(&url).unwrap_or_else(|e| panic!("{url}: {e}"));
            assert_eq!(parsed.scheme(), "https");
            assert_eq!(parsed.host_str(), Some("github.com"));
        }
    }

    #[test]
    fn asset_urls_outside_the_policy_are_rejected() {
        let dl = "https://github.com/010228lxz/the-only-ssh/releases/download";
        let rejected = [
            "".to_string(),
            "   ".to_string(),
            "not a url".to_string(),
            "github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "//github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "file:///etc/passwd".to_string(),
            "javascript:alert(1)".to_string(),
            "ftp://github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "http://github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://github.com.evil.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://evil.com/github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://evilgithub.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://github.com./010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://api.github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://objects.githubusercontent.com/010228lxz/the-only-ssh/releases/download/v1/a.exe"
                .to_string(),
            "https://g\u{0456}thub.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://github.com@evil.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://user@github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://user:secret@github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe"
                .to_string(),
            "https://github.com:8443/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://github.com:80/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://github.com/other/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://github.com/010228lxz/Other/releases/download/v1/a.exe".to_string(),
            "https://github.com/other/the-only-ssh/releases/download/v1/a.exe".to_string(),
            "https://github.com/010228lxz/the-only-ssh/releases/tag/v1".to_string(),
            "https://github.com/010228lxz/the-only-ssh/archive/v1/a.exe".to_string(),
            format!("{dl}/v1/../../../../evil/repo/a.exe"),
            format!("{dl}/../download/v1/a.exe"),
            format!("{dl}/v1/./a.exe"),
            format!("{dl}/v1/a.exe/.."),
            format!("{dl}/%2e%2e/v1/a.exe"),
            format!("{dl}/%2E%2E/v1/a.exe"),
            format!("{dl}/.%2e/v1/a.exe"),
            format!("{dl}/v1%2Fa.exe"),
            format!("{dl}/v1%5Ca.exe"),
            format!("{dl}/v1/a%00.exe"),
            format!("{dl}/v1/caf\u{e9}.exe"),
            format!("{dl}/v1\\a.exe"),
            format!("{dl}/v1/a.exe?token=1"),
            format!("{dl}/v1/a.exe#frag"),
            format!("{dl}/v1/"),
            format!("{dl}/v1"),
            format!("{dl}/"),
            format!("{dl}//a.exe"),
            format!("{dl}/v1/sub/a.exe"),
            format!("{dl}/v1/a.exe\n"),
            format!(" {dl}/v1/a.exe"),
            format!("{dl}/v1/a b.exe"),
            format!("{dl}/v1/a\u{0}.exe"),
        ];
        for url in &rejected {
            let err = validate_asset_url(url).expect_err(url);
            assert_eq!(err.kind, ErrorKind::InvalidInput, "{url}");
        }
    }

    #[test]
    fn release_page_urls_must_stay_inside_the_repository() {
        for url in [
            RELEASE_PAGE,
            "https://github.com/010228lxz/the-only-ssh/releases/latest",
            "https://github.com/010228lxz/the-only-ssh/",
        ] {
            assert!(validate_release_page_url(url).is_ok(), "{url}");
        }
        for url in [
            "",
            "http://github.com/010228lxz/the-only-ssh/releases/tag/v1",
            "https://evil.com/010228lxz/the-only-ssh/releases/tag/v1",
            "https://github.com.evil.com/010228lxz/the-only-ssh/releases/tag/v1",
            "https://github.com/010228lxz",
            "https://github.com/010228lxz/the-only-ssh",
            "https://github.com/010228lxz/Other/releases/tag/v1",
            "https://github.com/010228lxz/the-only-ssh/../Other/releases",
            "https://github.com/010228lxz/the-only-ssh/releases/tag/v1?x=1",
            "https://github.com/010228lxz/the-only-ssh/releases/tag/v1#top",
            "https://user@github.com/010228lxz/the-only-ssh/releases/tag/v1",
        ] {
            assert_eq!(
                kind_of(validate_release_page_url(url)),
                ErrorKind::InvalidInput,
                "{url}"
            );
        }
    }

    #[test]
    fn redirects_only_go_to_github_hosts_over_https() {
        let allowed = [
            "https://github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe",
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/1/2?X-Amz-Signature=abc",
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sp=r",
            "https://github-releases.githubusercontent.com/1/2",
            "https://a.b.githubusercontent.com/x",
        ];
        for url in allowed {
            assert!(is_download_redirect(&Url::parse(url).unwrap()), "{url}");
        }
        let denied = [
            "http://objects.githubusercontent.com/x",
            "http://github.com/x",
            "https://githubusercontent.com/x",
            "https://evilgithubusercontent.com/x",
            "https://objects.githubusercontent.com.evil.com/x",
            "https://github.com.evil.com/x",
            "https://evil.com/github.com",
            "https://evil.com/?u=objects.githubusercontent.com",
            "https://user@objects.githubusercontent.com/x",
            "https://objects.githubusercontent.com:8443/x",
            "https://api.github.com/x",
            "https://127.0.0.1/x",
            "https://[::1]/x",
        ];
        for url in denied {
            assert!(!is_download_redirect(&Url::parse(url).unwrap()), "{url}");
        }
        assert!(is_api_redirect(
            &Url::parse("https://api.github.com/repositories/1/releases/latest").unwrap()
        ));
        assert!(!is_api_redirect(
            &Url::parse("https://github.com/x").unwrap()
        ));
        assert!(!is_api_redirect(
            &Url::parse("http://api.github.com/x").unwrap()
        ));
    }

    // ---- file names and folders -------------------------------------------------------------

    #[test]
    fn file_names_are_derived_safely_from_asset_names() {
        let ok = [
            (SETUP, SETUP),
            (DMG_ARM, DMG_ARM),
            ("Setup.EXE", "Setup.EXE"),
            ("The Only SSH 0.4.6.dmg", "The Only SSH 0.4.6.dmg"),
            ("dir/App.exe", "App.exe"),
            ("../../evil.exe", "evil.exe"),
            ("C:\\Windows\\System32\\evil.exe", "evil.exe"),
            ("/etc/App.dmg", "App.dmg"),
        ];
        for (input, expected) in ok {
            assert_eq!(safe_file_name(input).unwrap(), expected, "{input}");
        }
        let long = format!("{}.exe", "a".repeat(120 - 4));
        assert_eq!(safe_file_name(&long).unwrap(), long);

        let too_long = format!("{}.exe", "a".repeat(120 - 3));
        let rejected = [
            "",
            ".",
            "..",
            "/",
            "dir/",
            "a/..",
            "x.exe:stream",
            "C:evil.exe",
            "evil\u{0}.exe",
            "evil\n.exe",
            "evil\u{7}.exe",
            "evil\u{7f}.exe",
            "a*.exe",
            "a?.exe",
            "a|b.exe",
            "a<b>.exe",
            "a\"b.exe",
            ".exe",
            " .dmg",
            "readme.txt",
            "app.exe.txt",
            "app.exe.",
            "app.exe ",
            " app.exe",
            "app",
            "caf\u{e9}.exe",
            "\u{202e}exe.exe",
            too_long.as_str(),
        ];
        for input in rejected {
            assert_eq!(
                kind_of(safe_file_name(input)),
                ErrorKind::InvalidInput,
                "{input:?}"
            );
        }
    }

    #[test]
    fn install_dirs_are_plain_absolute_windows_paths() {
        let ok = [
            (
                "C:\\Program Files\\The Only SSH",
                "C:\\Program Files\\The Only SSH",
            ),
            ("c:\\Apps\\The Only SSH\\", "c:\\Apps\\The Only SSH"),
            ("D:/Tools/Line SSH", "D:\\Tools\\Line SSH"),
            ("E:\\a", "E:\\a"),
            (
                "C:\\Users\\O'Brien\\AppData\\Local\\Programs\\The Only SSH",
                "C:\\Users\\O'Brien\\AppData\\Local\\Programs\\The Only SSH",
            ),
            (
                "\\\\server\\share\\Apps\\The Only SSH",
                "\\\\server\\share\\Apps\\The Only SSH",
            ),
            (
                "//nas.local/tools/The Only SSH/",
                "\\\\nas.local\\tools\\The Only SSH",
            ),
        ];
        for (input, expected) in ok {
            assert_eq!(validate_install_dir(input).unwrap(), expected, "{input}");
        }
        let longest = format!("C:\\{}", "a".repeat(MAX_INSTALL_DIR_CHARS - 3));
        assert_eq!(validate_install_dir(&longest).unwrap(), longest);

        let too_long = format!("C:\\{}", "a".repeat(MAX_INSTALL_DIR_CHARS - 2));
        let rejected = [
            "",
            "   ",
            "The Only SSH",
            "Apps\\The Only SSH",
            "\\Apps\\The Only SSH",
            "/usr/local/The Only SSH",
            "~/The Only SSH",
            "C:",
            "C:Apps",
            "C:\\",
            "C:/",
            "C:\\\\",
            "d:\\",
            "1:\\Apps",
            "CC:\\Apps",
            "\\\\server",
            "\\\\server\\share",
            "\\\\server\\share\\",
            "\\\\\\share\\x",
            "\\\\.\\pipe\\x",
            "\\\\?\\C:\\Apps",
            "C:\\Apps\\\"Evil\"",
            "C:\\Apps\\a\"b",
            "C:\\Apps\\Line\nSSH",
            "C:\\Apps\\Line\tSSH",
            "C:\\Apps\\a\u{0}b",
            "C:\\Apps*",
            "C:\\Ap?s",
            "\\\\server\\sh?re\\x",
            "C:\\a|b",
            "C:\\a<b",
            "C:\\a>b",
            "C:\\Apps\\..\\Windows",
            "C:\\Apps\\.\\x",
            "C:\\Apps\\..",
            "C:\\Apps\\\\x",
            "C:\\Apps\\x:stream",
            "C:\\Apps\\x.",
            "C:\\Apps\\x ",
            " C:\\Apps",
            too_long.as_str(),
        ];
        for input in rejected {
            assert_eq!(
                kind_of(validate_install_dir(input)),
                ErrorKind::InvalidInput,
                "{input:?}"
            );
        }
    }

    #[test]
    fn download_dir_defaults_to_the_temp_folder_and_must_otherwise_be_absolute() {
        let default = std::env::temp_dir().join("The Only SSH-update");
        assert_eq!(resolve_download_dir(None).unwrap(), default);
        assert_eq!(resolve_download_dir(Some(String::new())).unwrap(), default);
        assert_eq!(
            resolve_download_dir(Some("  ".to_string())).unwrap(),
            default
        );

        let absolute = std::env::temp_dir().join("chosen");
        assert_eq!(
            resolve_download_dir(Some(absolute.to_string_lossy().into_owned())).unwrap(),
            absolute
        );

        let with_parent = std::env::temp_dir().join("..").join("elsewhere");
        for bad in [
            "relative/folder".to_string(),
            "folder".to_string(),
            "./folder".to_string(),
            format!("{}\u{0}x", absolute.display()),
            format!("{}\nx", absolute.display()),
            with_parent.to_string_lossy().into_owned(),
        ] {
            assert_eq!(
                kind_of(resolve_download_dir(Some(bad.clone()))),
                ErrorKind::InvalidInput,
                "{bad:?}"
            );
        }
    }

    // ---- release parsing --------------------------------------------------------------------

    fn release_with(names: &[&str]) -> Value {
        let assets: Vec<Value> = names
            .iter()
            .map(|name| {
                json!({
                    "name": name,
                    "size": 10,
                    "state": "uploaded",
                    "browser_download_url": format!("{RELEASE_DL}/{name}"),
                })
            })
            .collect();
        json!({ "tag_name": "v0.4.6", "html_url": RELEASE_PAGE, "assets": assets })
    }

    fn selected(release: &Value, platform: Platform, arch: Arch) -> Option<String> {
        select_asset(release, platform, arch).map(|a| a["name"].as_str().unwrap().to_string())
    }

    #[test]
    fn picks_the_installer_that_fits_platform_and_architecture() {
        let release = release_with(&[
            APP_ZIP,
            "TheOnlySSH-macOS-x64.app.zip",
            PORTABLE,
            DMG_ARM,
            SETUP,
            DMG_X64,
        ]);
        let cases = [
            (Platform::Windows, Arch::X64, Some(SETUP)),
            (Platform::Windows, Arch::Arm64, None),
            (Platform::Macos, Arch::Arm64, Some(DMG_ARM)),
            (Platform::Macos, Arch::X64, Some(DMG_X64)),
            (Platform::Macos, Arch::Other, None),
            (Platform::Other, Arch::X64, None),
            (Platform::Other, Arch::Arm64, None),
        ];
        for (platform, arch, expected) in cases {
            assert_eq!(
                selected(&release, platform, arch).as_deref(),
                expected,
                "{platform:?} {arch:?}"
            );
        }
    }

    #[test]
    fn the_portable_exe_is_never_offered_as_an_installer() {
        let release = release_with(&[
            PORTABLE,
            "TheOnlySSH.exe",
            "uninstall.exe",
            "setup.exe.sig",
            DMG_X64,
        ]);
        for arch in [Arch::Arm64, Arch::X64, Arch::Other] {
            assert_eq!(selected(&release, Platform::Windows, arch), None);
        }
        let upper = release_with(&[PORTABLE, "TheOnlySSH-Setup.EXE"]);
        for arch in [Arch::Arm64, Arch::X64, Arch::Other] {
            assert_eq!(
                selected(&upper, Platform::Windows, arch).as_deref(),
                Some("TheOnlySSH-Setup.EXE")
            );
        }
    }

    #[test]
    fn windows_prefers_the_installer_that_names_its_architecture() {
        let both = release_with(&["App_arm64-setup.exe", "App_x64-setup.exe"]);
        assert_eq!(
            selected(&both, Platform::Windows, Arch::X64).as_deref(),
            Some("App_x64-setup.exe")
        );
        assert_eq!(
            selected(&both, Platform::Windows, Arch::Arm64).as_deref(),
            Some("App_arm64-setup.exe")
        );
        let unmarked_first = release_with(&["App-setup.exe", "App_amd64-setup.exe"]);
        assert_eq!(
            selected(&unmarked_first, Platform::Windows, Arch::X64).as_deref(),
            Some("App_amd64-setup.exe")
        );
        assert_eq!(
            selected(&unmarked_first, Platform::Windows, Arch::Arm64).as_deref(),
            Some("App-setup.exe")
        );
    }

    #[test]
    fn macos_needs_a_disk_image_for_its_architecture_or_a_universal_one() {
        let unmarked = release_with(&["TheOnlySSH.dmg", "TheOnlySSH_0.4.6_x64-setup.exe"]);
        assert_eq!(selected(&unmarked, Platform::Macos, Arch::Arm64), None);
        assert_eq!(selected(&unmarked, Platform::Macos, Arch::X64), None);

        let intel = release_with(&["TheOnlySSH_1.0.0_x86_64.dmg", "TheOnlySSH_1.0.0_arm64.dmg"]);
        assert_eq!(
            selected(&intel, Platform::Macos, Arch::X64).as_deref(),
            Some("TheOnlySSH_1.0.0_x86_64.dmg")
        );
        assert_eq!(
            selected(&intel, Platform::Macos, Arch::Arm64).as_deref(),
            Some("TheOnlySSH_1.0.0_arm64.dmg")
        );

        let universal = release_with(&["TheOnlySSH_1.0.0_universal.dmg"]);
        for arch in [Arch::Arm64, Arch::X64] {
            assert_eq!(
                selected(&universal, Platform::Macos, arch).as_deref(),
                Some("TheOnlySSH_1.0.0_universal.dmg")
            );
        }
        let mixed = release_with(&["TheOnlySSH_1.0.0_universal.dmg", DMG_ARM]);
        assert_eq!(
            selected(&mixed, Platform::Macos, Arch::Arm64).as_deref(),
            Some(DMG_ARM)
        );
        assert_eq!(
            selected(&mixed, Platform::Macos, Arch::X64).as_deref(),
            Some("TheOnlySSH_1.0.0_universal.dmg")
        );
    }

    #[test]
    fn missing_or_unfinished_assets_select_nothing() {
        for release in [
            json!({}),
            json!({ "assets": null }),
            json!({ "assets": [] }),
            json!({ "assets": "nope" }),
            json!({ "assets": [{ "size": 1 }, { "name": 7 }, { "name": null }] }),
            json!({ "assets": [{ "name": SETUP, "state": "open" }] }),
        ] {
            assert_eq!(
                selected(&release, Platform::Windows, Arch::X64),
                None,
                "{release}"
            );
        }
        let no_state = json!({ "assets": [{ "name": SETUP }] });
        assert_eq!(
            selected(&no_state, Platform::Windows, Arch::X64).as_deref(),
            Some(SETUP)
        );
    }

    #[test]
    fn assets_with_unusable_names_or_urls_are_not_vetted() {
        let urls = UrlPolicy {
            asset: validate_asset_url,
            page: validate_release_page_url,
        };
        let digest = format!("sha256:{}", digest_of('b'));
        let asset = |name: &str, url: String| json!({ "name": name, "size": 42, "browser_download_url": url, "digest": digest });

        let good = VettedAsset::from_release(&asset(SETUP, format!("{RELEASE_DL}/{SETUP}")), &urls)
            .unwrap();
        assert_eq!(good.name, SETUP);
        assert_eq!(good.url.as_str(), format!("{RELEASE_DL}/{SETUP}"));
        assert_eq!(good.size, 42);
        assert_eq!(good.sha256, Some(digest_of('b')));

        for bad in [
            asset(
                SETUP,
                "http://github.com/010228lxz/the-only-ssh/releases/download/v1/a.exe".to_string(),
            ),
            asset(SETUP, "https://evil.example/a.exe".to_string()),
            asset(SETUP, String::new()),
            asset("../a.exe", format!("{RELEASE_DL}/a.exe")),
            asset("dir/a.exe", format!("{RELEASE_DL}/a.exe")),
            asset("notes.txt", format!("{RELEASE_DL}/notes.txt")),
            json!({ "name": SETUP, "size": 42 }),
            json!({ "browser_download_url": format!("{RELEASE_DL}/{SETUP}") }),
        ] {
            assert!(VettedAsset::from_release(&bad, &urls).is_none(), "{bad}");
        }

        let no_digest = json!({ "name": SETUP, "browser_download_url": format!("{RELEASE_DL}/{SETUP}"), "digest": null });
        let vetted = VettedAsset::from_release(&no_digest, &urls).unwrap();
        assert_eq!((vetted.size, vetted.sha256), (0, None));
    }

    #[test]
    fn digests_must_be_well_formed_sha256() {
        let hex64 = digest_of('a');
        assert_eq!(
            parse_digest(&format!("sha256:{hex64}")),
            Some(hex64.clone())
        );
        assert_eq!(
            parse_digest(&format!("SHA256:{hex64}")),
            Some(hex64.clone())
        );
        assert_eq!(
            parse_digest(&format!("sha256:{}", hex64.to_uppercase())),
            Some(hex64.clone())
        );
        assert_eq!(
            parse_digest("sha256:0123456789abcdefABCDEF0123456789abcdef0123456789abcdef0123456789")
                .map(|d| d.len()),
            Some(64)
        );

        for bad in [
            String::new(),
            "sha256".to_string(),
            "sha256:".to_string(),
            hex64.clone(),
            format!("sha512:{hex64}"),
            format!("md5:{hex64}"),
            format!("sha256:{}", &hex64[1..]),
            format!("sha256:{hex64}a"),
            format!("sha256:{}g", &hex64[1..]),
            format!("sha256: {hex64}"),
            format!(" sha256:{hex64}"),
            format!("sha256:{hex64}\n"),
            format!("sha256:{}", "z".repeat(64)),
            "sha256:\u{ff11}\u{ff12}".to_string(),
            "garbage".to_string(),
        ] {
            assert_eq!(parse_digest(&bad), None, "{bad:?}");
        }
    }

    #[test]
    fn checksum_files_in_common_formats_are_understood() {
        let (a, b, c) = (digest_of('a'), digest_of('b'), digest_of('c'));
        let cases: Vec<(String, bool, Option<String>)> = vec![
            (
                format!("{a}  {SETUP}\n{b}  {PORTABLE}\n"),
                false,
                Some(a.clone()),
            ),
            (
                format!("{b}  {PORTABLE}\n{a}  {SETUP}"),
                false,
                Some(a.clone()),
            ),
            (format!("{a} *{SETUP}\n"), false, Some(a.clone())),
            (format!("{a} {SETUP}\n"), false, Some(a.clone())),
            (format!("{a}\t{SETUP}\n"), false, Some(a.clone())),
            (format!("{a}  ./dist/{SETUP}\n"), false, Some(a.clone())),
            (format!("{a} *dist\\{SETUP}\n"), false, Some(a.clone())),
            (
                format!("{a}  {SETUP}\r\n{b}  {PORTABLE}\r\n"),
                false,
                Some(a.clone()),
            ),
            (format!("\u{feff}{a}  {SETUP}\n"), false, Some(a.clone())),
            (
                format!("# release checksums\n\n{a}  {SETUP}\n\n"),
                false,
                Some(a.clone()),
            ),
            (
                format!("{}  {SETUP}\n", a.to_uppercase()),
                false,
                Some(a.clone()),
            ),
            (
                format!("SHA256 ({SETUP}) = {a}\nSHA256 ({PORTABLE}) = {b}\n"),
                false,
                Some(a.clone()),
            ),
            (
                format!("sha256 ({SETUP}) = {}\n", a.to_uppercase()),
                false,
                Some(a.clone()),
            ),
            (
                format!("{a}  {SETUP}\n{a} *{SETUP}\n"),
                false,
                Some(a.clone()),
            ),
            // bare hashes only belong to a file that is about this asset alone
            (format!("{a}\n"), true, Some(a.clone())),
            (format!("  {a}  \r\n"), true, Some(a.clone())),
            (format!("{a}  {SETUP}\n"), true, Some(a.clone())),
            (format!("{a}\n"), false, None),
            (format!("{a}\n{b}  {PORTABLE}\n"), false, None),
            (format!("{b}  {PORTABLE}\n"), true, None),
            (format!("{a}\n{b}\n"), true, None),
            // conflicting entries cannot be trusted
            (format!("{a}  {SETUP}\n{b}  {SETUP}\n"), false, None),
            (format!("{a}  {SETUP}\n{b}\n"), true, None),
            // other names, near misses and malformed lines
            (format!("{b}  {PORTABLE}\n{c}  other.dmg\n"), false, None),
            (format!("{a}  {SETUP}.sig\n"), false, None),
            (format!("{a}  x{SETUP}\n"), false, None),
            (
                format!(
                    "{a}  {}\n",
                    SETUP
                        .to_ascii_lowercase()
                        .replace("theonlyssh", "THEONLYSSH")
                ),
                false,
                None,
            ),
            (format!("{}  {SETUP}\n", &a[1..]), false, None),
            (format!("{a}b  {SETUP}\n"), false, None),
            (format!("{}g  {SETUP}\n", &a[1..]), false, None),
            (format!("SHA256 ({SETUP}) = {}\n", &a[1..]), false, None),
            (format!("SHA256 ({SETUP}) {a}\n"), false, None),
            (String::new(), false, None),
            ("\n\n".to_string(), true, None),
            ("not a checksum file at all".to_string(), true, None),
        ];
        for (text, per_asset, expected) in cases {
            assert_eq!(
                parse_checksum_file(&text, SETUP, per_asset),
                expected,
                "per_asset={per_asset} {text:?}"
            );
        }
    }

    #[test]
    fn checksum_assets_are_found_by_name_most_specific_first() {
        let own = format!("{SETUP}.sha256");
        let release = release_with(&[
            SETUP,
            "SHA256SUMS",
            "notes.txt",
            &own,
            "checksums.txt",
            &format!("{SETUP}.sig"),
            &format!("{PORTABLE}.sha256"),
            "sha256sums.TXT",
            &format!("{SETUP}.SHA256SUM"),
        ]);
        let names: Vec<(String, bool)> = checksum_assets(&release, SETUP)
            .into_iter()
            .map(|(asset, per_asset)| (asset["name"].as_str().unwrap().to_string(), per_asset))
            .collect();
        assert_eq!(
            names,
            vec![
                (own, true),
                (format!("{SETUP}.SHA256SUM"), true),
                ("SHA256SUMS".to_string(), false),
                ("checksums.txt".to_string(), false),
                ("sha256sums.TXT".to_string(), false),
            ]
        );
        assert!(checksum_assets(&release_with(&[SETUP, PORTABLE]), SETUP).is_empty());
        assert!(checksum_assets(&json!({}), SETUP).is_empty());
    }

    #[test]
    fn json_shapes_match_the_frontend_contract() {
        let info = UpdateInfo {
            tag_name: "v0.4.6".to_string(),
            html_url: RELEASE_PAGE.to_string(),
            platform: Platform::Macos,
            install_mode: InstallMode::OpenPackage,
            asset: Some(AssetInfo {
                name: DMG_ARM.to_string(),
                size: 8_901_166,
                sha256_available: true,
                signature_verified: true,
            }),
        };
        assert_eq!(
            serde_json::to_value(&info).unwrap(),
            json!({
                "tag_name": "v0.4.6",
                "html_url": RELEASE_PAGE,
                "platform": "macos",
                "install_mode": "open_package",
                "asset": { "name": DMG_ARM, "size": 8_901_166, "sha256_available": true, "signature_verified": true },
            })
        );
        for (platform, platform_name, mode, mode_name) in [
            (
                Platform::Windows,
                "windows",
                InstallMode::SilentInstaller,
                "silent_installer",
            ),
            (
                Platform::Macos,
                "macos",
                InstallMode::OpenPackage,
                "open_package",
            ),
            (
                Platform::Other,
                "other",
                InstallMode::ReleasePage,
                "release_page",
            ),
        ] {
            assert_eq!(platform.install_mode(), mode);
            let none = UpdateInfo {
                platform,
                install_mode: mode,
                asset: None,
                ..info.clone()
            };
            let value = serde_json::to_value(none).unwrap();
            assert_eq!(value["platform"], platform_name);
            assert_eq!(value["install_mode"], mode_name);
            assert!(value["asset"].is_null());
        }
        assert_eq!(
            serde_json::to_value(DownloadedInfo {
                path: "/x/y.dmg".to_string(),
                sha256: digest_of('a')
            })
            .unwrap(),
            json!({ "path": "/x/y.dmg", "sha256": digest_of('a') })
        );
        assert_eq!(
            serde_json::to_value(InstallOutcome { exit_app: true }).unwrap(),
            json!({ "exit_app": true })
        );
    }

    #[test]
    fn state_and_futures_can_be_used_from_async_tauri_commands() {
        fn assert_send<T: Send>(_: &T) {}
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<UpdateState>();
        let state = UpdateState::default();
        assert_send(&check(&state));
        assert_send(&download(&state, collector().1, None));
    }

    // ---- local HTTP server ------------------------------------------------------------------

    struct Reply {
        status: u16,
        body: Vec<u8>,
        /// Content-Length to announce when it should differ from the body length.
        announce: Option<usize>,
        chunked: bool,
        /// Send this many body bytes, then pause before sending the rest.
        stall: Option<(usize, Duration)>,
        location: Option<String>,
    }

    impl Reply {
        fn ok(body: impl Into<Vec<u8>>) -> Self {
            Self {
                status: 200,
                body: body.into(),
                announce: None,
                chunked: false,
                stall: None,
                location: None,
            }
        }

        fn status(status: u16) -> Self {
            Self {
                status,
                ..Self::ok("error")
            }
        }

        fn redirect(location: &str) -> Self {
            Self {
                location: Some(location.to_string()),
                ..Self::status(302)
            }
        }

        fn truncated(body: impl Into<Vec<u8>>, announce: usize) -> Self {
            Self {
                announce: Some(announce),
                ..Self::ok(body)
            }
        }

        fn chunked(body: impl Into<Vec<u8>>) -> Self {
            Self {
                chunked: true,
                ..Self::ok(body)
            }
        }

        fn stalling(body: impl Into<Vec<u8>>, after: usize, pause: Duration) -> Self {
            Self {
                stall: Some((after, pause)),
                ..Self::ok(body)
            }
        }
    }

    struct Hit {
        path: String,
        request: String,
    }

    struct TestServer {
        base: String,
        addr: SocketAddr,
        hits: Arc<Mutex<Vec<Hit>>>,
        stop: Arc<AtomicBool>,
        thread: Option<JoinHandle<()>>,
    }

    impl TestServer {
        /// Serves `routes` (path -> reply) on a free loopback port; the closure learns the base URL.
        fn start(routes: impl FnOnce(&str) -> HashMap<String, Reply>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let base = format!("http://{addr}");
            let routes = routes(&base);
            let hits = Arc::new(Mutex::new(Vec::new()));
            let stop = Arc::new(AtomicBool::new(false));
            let thread = {
                let (hits, stop) = (hits.clone(), stop.clone());
                std::thread::spawn(move || {
                    for stream in listener.incoming() {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        if let Ok(stream) = stream {
                            serve(stream, &routes, &hits);
                        }
                    }
                })
            };
            Self {
                base,
                addr,
                hits,
                stop,
                thread: Some(thread),
            }
        }

        fn paths(&self) -> Vec<String> {
            self.hits
                .lock()
                .unwrap()
                .iter()
                .map(|hit| hit.path.clone())
                .collect()
        }

        fn request_for(&self, path: &str) -> String {
            let hits = self.hits.lock().unwrap();
            hits.iter()
                .find(|hit| hit.path == path)
                .map(|hit| hit.request.clone())
                .expect("path was requested")
        }
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            let _ = TcpStream::connect(self.addr);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    fn serve(mut stream: TcpStream, routes: &HashMap<String, Reply>, hits: &Mutex<Vec<Hit>>) {
        let mut request = Vec::new();
        let mut buf = [0u8; 2048];
        while !request.windows(4).any(|w| w == b"\r\n\r\n") {
            match stream.read(&mut buf) {
                Ok(0) | Err(_) => return,
                Ok(n) => request.extend_from_slice(&buf[..n]),
            }
        }
        let text = String::from_utf8_lossy(&request).into_owned();
        let path = text.split_whitespace().nth(1).unwrap_or("/").to_string();
        hits.lock().unwrap().push(Hit {
            path: path.clone(),
            request: text.to_ascii_lowercase(),
        });

        let missing = Reply::status(404);
        let reply = routes.get(&path).unwrap_or(&missing);
        let framing = if reply.chunked {
            "Transfer-Encoding: chunked".to_string()
        } else {
            format!(
                "Content-Length: {}",
                reply.announce.unwrap_or(reply.body.len())
            )
        };
        let location = reply
            .location
            .as_ref()
            .map(|l| format!("Location: {l}\r\n"))
            .unwrap_or_default();
        let head = format!(
            "HTTP/1.1 {} Test\r\nContent-Type: application/octet-stream\r\n{location}{framing}\r\nConnection: close\r\n\r\n",
            reply.status
        );
        let _ = stream.write_all(head.as_bytes());
        if reply.chunked {
            let _ = write!(stream, "{:x}\r\n", reply.body.len());
            let _ = stream.write_all(&reply.body);
            let _ = stream.write_all(b"\r\n0\r\n\r\n");
        } else {
            let split = reply
                .stall
                .map_or(reply.body.len(), |(after, _)| after.min(reply.body.len()));
            let _ = stream.write_all(&reply.body[..split]);
            if let Some((_, pause)) = reply.stall {
                let _ = stream.flush();
                std::thread::sleep(pause);
            }
            let _ = stream.write_all(&reply.body[split..]);
        }
        let _ = stream.flush();
    }

    #[derive(Default)]
    struct Collector(Mutex<Vec<(String, Value)>>);

    impl EventSink for Collector {
        fn emit_json(&self, event: &str, payload: Value) {
            self.0.lock().unwrap().push((event.to_string(), payload));
        }
    }

    fn collector() -> (Arc<Collector>, Events) {
        let collected = Arc::new(Collector::default());
        let events: Events = collected.clone();
        (collected, events)
    }

    fn local_url(raw: &str) -> AppResult<Url> {
        match Url::parse(raw) {
            Ok(url) if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") => Ok(url),
            _ => Err(rejected_url("not a local test URL")),
        }
    }

    fn local_transport(base: &str) -> Transport {
        let client = client_builder(reqwest::redirect::Policy::none(), None)
            .no_proxy()
            .build()
            .unwrap();
        Transport {
            public_key: None,
            api: client.clone(),
            files: client,
            latest_release_url: format!("{base}/api/latest"),
            urls: UrlPolicy {
                asset: local_url,
                page: local_url,
            },
            max_download: MAX_DOWNLOAD_BYTES,
            idle_timeout: IDLE_TIMEOUT,
        }
    }

    fn asset_json(base: &str, name: &str, body: &[u8], digest: Option<String>) -> Value {
        json!({
            "name": name,
            "size": body.len(),
            "state": "uploaded",
            "digest": digest,
            "browser_download_url": format!("{base}/dl/{name}"),
        })
    }

    /// A server with the release JSON on `/api/latest` and `files` below `/dl/`.
    fn release_server(
        tag: &str,
        assets: impl FnOnce(&str) -> Vec<Value>,
        files: Vec<(&str, Reply)>,
    ) -> TestServer {
        let tag = tag.to_string();
        let files: Vec<(String, Reply)> = files
            .into_iter()
            .map(|(name, reply)| (format!("/dl/{name}"), reply))
            .collect();
        TestServer::start(move |base| {
            let mut routes: HashMap<String, Reply> = files.into_iter().collect();
            let release = json!({
                "tag_name": tag,
                "html_url": format!("{base}/releases/{tag}"),
                "assets": assets(base),
            });
            routes.insert("/api/latest".to_string(), Reply::ok(release.to_string()));
            routes
        })
    }

    /// The accompanying harness signs a temporary copy of the native package.
    /// Use the same transport checks, download, staging and launcher as a real update.
    #[test]
    #[ignore = "runs the installer, invoked only by tests/native-update.mjs"]
    fn native_installer_smoke() {
        let package = PathBuf::from(std::env::var_os("THE_ONLY_SSH_SMOKE_PACKAGE").unwrap());
        let root = package.parent().unwrap();
        let name = package.file_name().unwrap().to_str().unwrap();
        let bytes = std::fs::read(&package).unwrap();
        let sidecar = format!("{name}.sig");
        let signature = std::fs::read(root.join(&sidecar)).unwrap();
        let server = release_server(
            "v999.0.0",
            |base| {
                vec![
                    asset_json(
                        base,
                        name,
                        &bytes,
                        Some(format!("sha256:{}", sha256_hex(&bytes))),
                    ),
                    asset_json(base, &sidecar, &signature, None),
                ]
            },
            vec![
                (name, Reply::ok(bytes.clone())),
                (&sidecar, Reply::ok(signature.clone())),
            ],
        );
        let mut transport = local_transport(&server.base);
        transport.public_key = update_key(&std::env::var("THE_ONLY_SSH_SMOKE_PUBLIC").unwrap());
        let state = UpdateState::with_staging_root(root.join("staging"));
        let info = block_on(check_with(
            &state,
            &transport,
            Platform::current(),
            Arch::current(),
        ))
        .unwrap();
        assert!(info.asset.unwrap().signature_verified);
        let (_, events) = collector();
        let dest = root.join("download").to_string_lossy().into_owned();
        let result = block_on(download_with(&state, &transport, &events, Some(dest))).unwrap();
        assert_eq!(result.sha256, sha256_hex(&bytes));
        let folder = std::env::var("THE_ONLY_SSH_SMOKE_DESTINATION").unwrap();
        assert!(!cfg!(windows) || !folder.is_empty());
        let outcome = install(&state, Some(folder)).unwrap();
        assert_eq!(outcome.exit_app, cfg!(windows));
    }

    // ---- check ------------------------------------------------------------------------------

    #[test]
    fn production_clients_refuse_plain_http() {
        let server = TestServer::start(|_| HashMap::from([("/x".to_string(), Reply::ok("hello"))]));
        let transport = Transport::github().unwrap();
        assert_eq!(
            transport.latest_release_url,
            "https://api.github.com/repos/010228lxz/the-only-ssh/releases/latest"
        );
        assert_eq!(transport.max_download, 512 * 1024 * 1024);
        for client in [&transport.api, &transport.files] {
            assert!(block_on(client.get(format!("{}/x", server.base)).send()).is_err());
        }
        assert!(
            server.paths().is_empty(),
            "no request may leave over plain http"
        );
    }

    #[test]
    fn redirects_are_limited_to_five_hops_and_filtered_by_host() {
        let server = TestServer::start(|_| {
            let mut routes: HashMap<String, Reply> = (0..7)
                .map(|n| {
                    (
                        format!("/hop/{n}"),
                        Reply::redirect(&format!("/hop/{}", n + 1)),
                    )
                })
                .collect();
            routes.insert("/hop/7".to_string(), Reply::ok("done"));
            routes
        });
        let fetch = |client: &reqwest::Client, start: usize| {
            block_on(async {
                client
                    .get(format!("{}/hop/{start}", server.base))
                    .send()
                    .await?
                    .text()
                    .await
            })
        };

        let anywhere = client_builder(redirect_policy(|_| true), None)
            .no_proxy()
            .build()
            .unwrap();
        assert_eq!(fetch(&anywhere, 7).unwrap(), "done");
        assert_eq!(
            fetch(&anywhere, 2).unwrap(),
            "done",
            "five redirects are fine"
        );
        assert!(
            fetch(&anywhere, 1).unwrap_err().is_redirect(),
            "six are not"
        );
        assert!(fetch(&anywhere, 0).unwrap_err().is_redirect());

        let before = server.paths().len();
        let github_only = client_builder(redirect_policy(is_download_redirect), None)
            .no_proxy()
            .build()
            .unwrap();
        assert!(fetch(&github_only, 6).unwrap_err().is_redirect());
        assert_eq!(
            server.paths().len(),
            before + 1,
            "the redirect target is not requested"
        );
    }
    #[test]
    fn check_reports_the_asset_without_its_url_and_remembers_it() {
        let installer = pseudo_random(2048);
        let digest = format!("sha256:{}", sha256_hex(&installer));
        let server = release_server(
            "v0.5.0",
            |base| {
                vec![
                    asset_json(
                        base,
                        PORTABLE,
                        b"portable",
                        Some(format!("sha256:{}", sha256_hex(b"portable"))),
                    ),
                    asset_json(base, SETUP, &installer, Some(digest)),
                    asset_json(base, DMG_ARM, b"dmg", None),
                ]
            },
            vec![],
        );
        let mut transport = local_transport(&server.base);
        let state = UpdateState::default();
        transport.public_key = Some(signed_digest(&sha256_hex(&installer)).0);

        let info = block_on(check_with(&state, &transport, Platform::Windows, Arch::X64)).unwrap();
        assert_eq!(info.tag_name, "v0.5.0");
        assert_eq!(info.html_url, format!("{}/releases/v0.5.0", server.base));
        assert_eq!(info.platform, Platform::Windows);
        assert_eq!(info.install_mode, InstallMode::SilentInstaller);
        assert_eq!(
            info.asset,
            Some(AssetInfo {
                name: SETUP.to_string(),
                size: installer.len() as u64,
                sha256_available: true,
                signature_verified: false,
            })
        );
        let value = serde_json::to_value(&info).unwrap();
        let mut asset_keys: Vec<&String> = value["asset"].as_object().unwrap().keys().collect();
        asset_keys.sort();
        assert_eq!(
            asset_keys,
            ["name", "sha256_available", "signature_verified", "size"]
        );

        let request = server.request_for("/api/latest");
        assert!(
            request.contains("user-agent: the-only-ssh-update-check"),
            "{request}"
        );
        assert!(
            request.contains("accept: application/vnd.github+json"),
            "{request}"
        );

        // A digest alone, even one published by the API, cannot authorize an update.
        assert_eq!(kind_of(state.download_target()), ErrorKind::Integrity);
        assert_eq!(state.release_page().unwrap().as_str(), info.html_url);
    }

    #[test]
    fn check_selects_per_platform_and_offers_only_the_release_page_elsewhere() {
        let server = release_server(
            "v0.5.0",
            |base| {
                [PORTABLE, SETUP, DMG_ARM, DMG_X64]
                    .iter()
                    .map(|name| {
                        asset_json(
                            base,
                            name,
                            name.as_bytes(),
                            Some(format!("sha256:{}", sha256_hex(name.as_bytes()))),
                        )
                    })
                    .collect()
            },
            vec![],
        );
        let transport = local_transport(&server.base);
        let state = UpdateState::default();
        let asset_name = |platform, arch| {
            let info = block_on(check_with(&state, &transport, platform, arch)).unwrap();
            (info.install_mode, info.asset.map(|a| a.name))
        };
        assert_eq!(
            asset_name(Platform::Macos, Arch::Arm64),
            (InstallMode::OpenPackage, Some(DMG_ARM.to_string()))
        );
        assert_eq!(
            asset_name(Platform::Macos, Arch::X64),
            (InstallMode::OpenPackage, Some(DMG_X64.to_string()))
        );
        assert_eq!(
            asset_name(Platform::Windows, Arch::X64),
            (InstallMode::SilentInstaller, Some(SETUP.to_string()))
        );
        assert_eq!(
            asset_name(Platform::Other, Arch::X64),
            (InstallMode::ReleasePage, None)
        );
        assert_eq!(kind_of(state.download_target()), ErrorKind::NotFound);
        assert!(state.release_page().is_ok());
    }

    fn signed_digest(digest: &str) -> (PKey<Public>, String) {
        let key = PKey::generate_ed25519().unwrap();
        let message = format!("The Only SSH update v1\nv999.0.0\n{SETUP}\n{digest}\n");
        let signature = openssl::sign::Signer::new_without_digest(&key)
            .unwrap()
            .sign_oneshot_to_vec(message.as_bytes())
            .unwrap();
        let public = update_key(&STANDARD.encode(key.public_key_to_der().unwrap())).unwrap();
        (public, STANDARD.encode(signature))
    }

    #[test]
    fn signatures_bind_version_filename_and_digest_to_the_pinned_key() {
        let hash = digest_of('a');
        let (key, sig) = signed_digest(&hash);
        let (other, _) = signed_digest(&hash);
        assert!(verify_signature(&key, "v999.0.0", SETUP, &hash, &sig));
        assert!(!verify_signature(&other, "v999.0.0", SETUP, &hash, &sig));
        assert!(!verify_signature(&key, "v0.5.1", SETUP, &hash, &sig));
        assert!(!verify_signature(&key, "v999.0.0", DMG_ARM, &hash, &sig));
        assert!(!verify_signature(
            &key,
            "v999.0.0",
            SETUP,
            &digest_of('b'),
            &sig
        ));
        assert!(!verify_signature(&key, "v999.0.0", SETUP, &hash, "%%%"));
        assert!(update_key("malformed").is_none());
    }

    #[test]
    fn check_reads_the_digest_from_a_checksum_file_when_the_asset_has_none() {
        let installer = pseudo_random(4096);
        let sums = format!(
            "{}  {PORTABLE}\n{}  {SETUP}\n",
            digest_of('e'),
            sha256_hex(&installer)
        );
        let (key, signature) = signed_digest(&sha256_hex(&installer));
        let server = release_server(
            "v999.0.0",
            |base| {
                vec![
                    asset_json(base, SETUP, &installer, None),
                    asset_json(base, &format!("{SETUP}.sig"), signature.as_bytes(), None),
                    asset_json(base, "SHA256SUMS", sums.as_bytes(), None),
                ]
            },
            vec![
                ("SHA256SUMS", Reply::ok(sums.clone())),
                (SETUP, Reply::ok(installer.clone())),
                (&format!("{SETUP}.sig"), Reply::ok(signature.clone())),
            ],
        );
        let mut transport = local_transport(&server.base);
        transport.public_key = Some(key);
        let state = UpdateState::default();
        let unconfigured = local_transport(&server.base);
        let unavailable = block_on(check_with(
            &state,
            &unconfigured,
            Platform::Windows,
            Arch::X64,
        ))
        .unwrap();
        assert!(!unavailable.asset.unwrap().signature_verified);
        assert_eq!(kind_of(state.download_target()), ErrorKind::Integrity);
        let info = block_on(check_with(&state, &transport, Platform::Windows, Arch::X64)).unwrap();
        assert!(info.asset.unwrap().signature_verified);
        assert!(server.paths().contains(&"/dl/SHA256SUMS".to_string()));

        let dir = tempfile::tempdir().unwrap();
        let (_, events) = collector();
        let dir_arg = Some(dir.path().to_string_lossy().into_owned());
        let downloaded = block_on(download_with(&state, &transport, &events, dir_arg)).unwrap();
        assert_eq!(downloaded.sha256, sha256_hex(&installer));
    }

    #[test]
    fn a_digest_from_a_checksum_file_is_enforced() {
        let installer = pseudo_random(4096);
        let sums = format!("{}  {SETUP}\n", digest_of('e'));
        let (key, signature) = signed_digest(&digest_of('e'));
        let server = release_server(
            "v999.0.0",
            |base| {
                vec![
                    asset_json(base, SETUP, &installer, None),
                    asset_json(base, &format!("{SETUP}.sig"), signature.as_bytes(), None),
                    asset_json(base, &format!("{SETUP}.sha256"), sums.as_bytes(), None),
                ]
            },
            vec![
                (&format!("{SETUP}.sha256"), Reply::ok(sums.clone())),
                (SETUP, Reply::ok(installer.clone())),
                (&format!("{SETUP}.sig"), Reply::ok(signature.clone())),
            ],
        );
        let mut transport = local_transport(&server.base);
        transport.public_key = Some(key);
        let state = UpdateState::default();
        assert!(
            block_on(check_with(&state, &transport, Platform::Windows, Arch::X64))
                .unwrap()
                .asset
                .unwrap()
                .signature_verified
        );

        let dir = tempfile::tempdir().unwrap();
        let (_, events) = collector();
        let dir_arg = Some(dir.path().to_string_lossy().into_owned());
        assert_eq!(
            kind_of(block_on(download_with(
                &state, &transport, &events, dir_arg
            ))),
            ErrorKind::Integrity
        );
        assert!(dir_names(dir.path()).is_empty());
    }

    #[test]
    fn a_release_without_a_published_digest_cannot_be_downloaded() {
        let installer = pseudo_random(1024);
        let big_sums = vec![b'x'; 100_000];
        let server = release_server(
            "v0.5.0",
            |base| {
                let mut sums = asset_json(base, "SHA256SUMS", &big_sums, None);
                sums["size"] = json!(100_000);
                vec![asset_json(base, SETUP, &installer, None), sums]
            },
            vec![
                ("SHA256SUMS", Reply::ok(big_sums.clone())),
                (SETUP, Reply::ok(installer.clone())),
            ],
        );
        let transport = local_transport(&server.base);
        let state = UpdateState::default();
        let info = block_on(check_with(&state, &transport, Platform::Windows, Arch::X64)).unwrap();
        assert_eq!(info.asset.map(|a| a.sha256_available), Some(false));
        assert!(
            !server.paths().contains(&"/dl/SHA256SUMS".to_string()),
            "oversized checksum files are not fetched"
        );

        let dir = tempfile::tempdir().unwrap();
        let (_, events) = collector();
        let dir_arg = Some(dir.path().to_string_lossy().into_owned());
        let err = block_on(download_with(&state, &transport, &events, dir_arg)).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Integrity);
        assert!(err.message.contains("release page"), "{err}");
        assert!(
            !server.paths().contains(&format!("/dl/{SETUP}")),
            "nothing is fetched without a digest"
        );
        assert!(dir_names(dir.path()).is_empty());
    }

    #[test]
    fn check_drops_assets_with_urls_outside_the_policy_and_fails_on_a_foreign_release_page() {
        let server = release_server(
            "v0.5.0",
            |base| {
                let mut asset = asset_json(
                    base,
                    SETUP,
                    b"x",
                    Some(format!("sha256:{}", digest_of('a'))),
                );
                asset["browser_download_url"] = json!(format!("https://evil.example/{SETUP}"));
                vec![asset]
            },
            vec![],
        );
        let transport = local_transport(&server.base);
        let state = UpdateState::default();
        let info = block_on(check_with(&state, &transport, Platform::Windows, Arch::X64)).unwrap();
        assert_eq!(info.asset, None);
        assert_eq!(kind_of(state.download_target()), ErrorKind::NotFound);

        let foreign = TestServer::start(|_| {
            let release = json!({ "tag_name": "v1", "html_url": "https://evil.example/release", "assets": [] });
            HashMap::from([("/api/latest".to_string(), Reply::ok(release.to_string()))])
        });
        let fresh = UpdateState::default();
        let result = block_on(check_with(
            &fresh,
            &local_transport(&foreign.base),
            Platform::Windows,
            Arch::X64,
        ));
        assert!(result.is_err());
        assert_eq!(kind_of(fresh.release_page()), ErrorKind::NotFound);
    }

    #[test]
    fn check_fails_cleanly_on_http_errors_and_garbage() {
        let server = TestServer::start(|_| {
            HashMap::from([
                ("/api/latest".to_string(), Reply::status(500)),
                ("/rate".to_string(), Reply::status(403)),
                ("/garbage".to_string(), Reply::ok("<html>not json</html>")),
                (
                    "/empty".to_string(),
                    Reply::ok(r#"{"tag_name": "", "html_url": "x"}"#),
                ),
            ])
        });
        let mut transport = local_transport(&server.base);
        let state = UpdateState::default();
        let err =
            block_on(check_with(&state, &transport, Platform::Windows, Arch::X64)).unwrap_err();
        assert!(err.message.contains("HTTP 500"), "{err}");
        transport.latest_release_url = format!("{}/rate", server.base);
        let err =
            block_on(check_with(&state, &transport, Platform::Windows, Arch::X64)).unwrap_err();
        assert!(
            err.message.contains("HTTP 403") && err.message.contains("limiting"),
            "{err}"
        );
        for path in ["/garbage", "/empty"] {
            transport.latest_release_url = format!("{}{path}", server.base);
            assert!(
                block_on(check_with(&state, &transport, Platform::Windows, Arch::X64)).is_err(),
                "{path}"
            );
        }
        assert_eq!(kind_of(state.release_page()), ErrorKind::NotFound);
    }

    // ---- download ---------------------------------------------------------------------------

    fn checked_state(base: &str, name: &str, size: u64, sha256: Option<String>) -> UpdateState {
        let state = UpdateState::default();
        state.set_checked(Checked {
            tag: "v9.9.9".to_string(),
            page: Url::parse(&format!("{base}/releases/v9.9.9")).unwrap(),
            asset: Some(VettedAsset {
                name: name.to_string(),
                url: Url::parse(&format!("{base}/dl/{name}")).unwrap(),
                size,
                signature_verified: true,
                sha256,
            }),
        });
        state
    }

    fn run_download(
        state: &UpdateState,
        transport: &Transport,
        dir: &Path,
    ) -> (AppResult<DownloadedInfo>, Vec<(String, Value)>) {
        let (collected, events) = collector();
        let result = block_on(download_with(
            state,
            transport,
            &events,
            Some(dir.to_string_lossy().into_owned()),
        ));
        let events = collected.0.lock().unwrap().clone();
        (result, events)
    }

    #[test]
    fn download_streams_verifies_and_stores_the_package() {
        let body = pseudo_random(1024 * 1024 + 123);
        let server = TestServer::start(|_| {
            HashMap::from([(format!("/dl/{SETUP}"), Reply::ok(body.clone()))])
        });
        let transport = local_transport(&server.base);
        let digest = sha256_hex(&body);
        let state = checked_state(&server.base, SETUP, body.len() as u64, Some(digest.clone()));
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("nested").join("updates");

        let (result, events) = run_download(&state, &transport, &target);
        let info = result.unwrap();
        assert_eq!(info.sha256, digest);
        assert_eq!(PathBuf::from(&info.path), target.join(SETUP));
        assert_eq!(std::fs::read(&info.path).unwrap(), body);
        assert_eq!(dir_names(&target), [SETUP]);

        assert!(events.iter().all(|(name, _)| name == "update:progress"));
        let transferred: Vec<u64> = events
            .iter()
            .map(|(_, p)| p["transferred"].as_u64().unwrap())
            .collect();
        assert!(
            transferred.windows(2).all(|w| w[0] <= w[1]),
            "{transferred:?}"
        );
        assert_eq!(transferred.last(), Some(&(body.len() as u64)));
        assert!(events
            .iter()
            .all(|(_, p)| p["total"].as_u64() == Some(body.len() as u64)));
        assert!(transferred.len() >= 2, "{transferred:?}");
        assert!(
            transferred.len() <= body.len() / PROGRESS_STEP as usize + 2,
            "{transferred:?}"
        );
        assert!(transferred
            .windows(2)
            .take(transferred.len() - 2)
            .all(|w| w[1] - w[0] >= PROGRESS_STEP));

        let (path, sha256) = state.install_target().unwrap();
        assert_eq!((path, sha256), (target.join(SETUP), digest));
    }

    #[test]
    fn download_replaces_an_older_file_and_a_stale_part_file() {
        let body = pseudo_random(50_000);
        let server = TestServer::start(|_| {
            HashMap::from([(format!("/dl/{SETUP}"), Reply::ok(body.clone()))])
        });
        let transport = local_transport(&server.base);
        let state = checked_state(
            &server.base,
            SETUP,
            body.len() as u64,
            Some(sha256_hex(&body)),
        );
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(SETUP), b"older installer").unwrap();
        std::fs::write(
            dir.path().join(format!("{SETUP}.part")),
            b"leftover of a crashed run",
        )
        .unwrap();

        let (result, _) = run_download(&state, &transport, dir.path());
        result.unwrap();
        assert_eq!(std::fs::read(dir.path().join(SETUP)).unwrap(), body);
        assert_eq!(dir_names(dir.path()), [SETUP]);
    }

    #[cfg(unix)]
    #[test]
    fn download_never_writes_through_a_symlink_in_place_of_the_part_file() {
        let body = pseudo_random(10_000);
        let server = TestServer::start(|_| {
            HashMap::from([(format!("/dl/{SETUP}"), Reply::ok(body.clone()))])
        });
        let transport = local_transport(&server.base);
        let state = checked_state(
            &server.base,
            SETUP,
            body.len() as u64,
            Some(sha256_hex(&body)),
        );
        let dir = tempfile::tempdir().unwrap();
        let victim = dir.path().join("victim");
        std::fs::write(&victim, b"precious").unwrap();
        std::os::unix::fs::symlink(&victim, dir.path().join(format!("{SETUP}.part"))).unwrap();

        let (result, _) = run_download(&state, &transport, dir.path());
        result.unwrap();
        assert_eq!(std::fs::read(&victim).unwrap(), b"precious");
        assert_eq!(std::fs::read(dir.path().join(SETUP)).unwrap(), body);
    }

    #[test]
    fn a_hash_mismatch_is_discarded_and_leaves_the_older_file_alone() {
        let body = pseudo_random(100_000);
        let server = TestServer::start(|_| {
            HashMap::from([(format!("/dl/{SETUP}"), Reply::ok(body.clone()))])
        });
        let transport = local_transport(&server.base);
        let wrong = sha256_hex(b"a different package");
        let state = checked_state(&server.base, SETUP, body.len() as u64, Some(wrong.clone()));
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(SETUP), b"older installer").unwrap();

        let (result, _) = run_download(&state, &transport, dir.path());
        let err = result.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Integrity);
        let details = err.details.unwrap();
        assert_eq!(details["expected"], wrong);
        assert_eq!(details["actual"], sha256_hex(&body));
        assert_eq!(
            std::fs::read(dir.path().join(SETUP)).unwrap(),
            b"older installer"
        );
        assert_eq!(dir_names(dir.path()), [SETUP], "the .part file is removed");
        assert_eq!(kind_of(state.install_target()), ErrorKind::NotFound);
    }

    #[test]
    fn a_size_that_differs_from_the_published_one_is_rejected() {
        let body = pseudo_random(30_000);
        let digest = sha256_hex(&body);
        let server = TestServer::start(|_| {
            HashMap::from([
                (format!("/dl/{SETUP}"), Reply::ok(body.clone())),
                (
                    "/dl/short.exe".to_string(),
                    Reply::truncated(body[..10_000].to_vec(), 30_000),
                ),
                ("/dl/long.exe".to_string(), Reply::chunked(body.clone())),
            ])
        });
        let transport = local_transport(&server.base);
        let dir = tempfile::tempdir().unwrap();

        // The server announces a different length than the release says.
        let state = checked_state(
            &server.base,
            SETUP,
            body.len() as u64 + 5,
            Some(digest.clone()),
        );
        let (result, events) = run_download(&state, &transport, dir.path());
        assert_eq!(result.unwrap_err().kind, ErrorKind::Integrity);
        assert!(events.is_empty());

        // The body is cut short.
        let state = checked_state(&server.base, "short.exe", 30_000, Some(digest.clone()));
        let (result, _) = run_download(&state, &transport, dir.path());
        assert!(result.is_err());

        // The size is only known from the release and the stream exceeds it.
        let state = checked_state(&server.base, "long.exe", 20_000, Some(digest.clone()));
        let (result, _) = run_download(&state, &transport, dir.path());
        assert_eq!(result.unwrap_err().kind, ErrorKind::Integrity);

        // The stream is shorter than the release says.
        let state = checked_state(&server.base, "long.exe", 40_000, Some(digest));
        let (result, _) = run_download(&state, &transport, dir.path());
        assert_eq!(result.unwrap_err().kind, ErrorKind::Integrity);

        assert!(
            dir_names(dir.path()).is_empty(),
            "no partial or unverified file is left behind"
        );
    }

    #[test]
    fn the_download_is_capped() {
        let body = pseudo_random(4000);
        let digest = sha256_hex(&body);
        let server = TestServer::start(|_| {
            HashMap::from([
                (format!("/dl/{SETUP}"), Reply::ok(body.clone())),
                ("/dl/chunked.exe".to_string(), Reply::chunked(body.clone())),
            ])
        });
        let mut transport = local_transport(&server.base);
        transport.max_download = 1000;
        let dir = tempfile::tempdir().unwrap();

        // Announced by the release.
        let state = checked_state(&server.base, SETUP, body.len() as u64, Some(digest.clone()));
        assert!(run_download(&state, &transport, dir.path()).0.is_err());
        // Announced by the server only.
        let state = checked_state(&server.base, SETUP, 0, Some(digest.clone()));
        assert!(run_download(&state, &transport, dir.path()).0.is_err());
        // Not announced at all: the stream is cut off while it runs.
        let state = checked_state(&server.base, "chunked.exe", 0, Some(digest.clone()));
        let (result, events) = run_download(&state, &transport, dir.path());
        assert!(result.is_err());
        assert!(events
            .iter()
            .all(|(_, p)| p["transferred"].as_u64().unwrap() <= 1000));
        assert!(dir_names(dir.path()).is_empty());

        transport.max_download = MAX_DOWNLOAD_BYTES;
        let state = checked_state(&server.base, "chunked.exe", 0, Some(digest.clone()));
        let (result, events) = run_download(&state, &transport, dir.path());
        assert_eq!(
            result.unwrap().sha256,
            digest,
            "an unknown size is fine when the digest matches"
        );
        assert_eq!(
            events.last().unwrap().1,
            json!({ "transferred": 4000, "total": 4000 })
        );
    }

    #[test]
    fn http_errors_and_stalls_leave_nothing_behind() {
        let body = pseudo_random(20_000);
        let digest = sha256_hex(&body);
        let server = TestServer::start(|_| {
            HashMap::from([
                ("/dl/gone.exe".to_string(), Reply::status(404)),
                (
                    "/dl/slow.exe".to_string(),
                    Reply::stalling(body.clone(), 5_000, Duration::from_millis(600)),
                ),
            ])
        });
        let transport = local_transport(&server.base);
        let mut impatient = local_transport(&server.base);
        impatient.idle_timeout = Duration::from_millis(200);
        let dir = tempfile::tempdir().unwrap();

        let state = checked_state(&server.base, "gone.exe", 20_000, Some(digest.clone()));
        let err = run_download(&state, &transport, dir.path()).0.unwrap_err();
        assert!(err.message.contains("HTTP 404"), "{err}");

        let state = checked_state(&server.base, "slow.exe", 20_000, Some(digest));
        let err = run_download(&state, &impatient, dir.path()).0.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Timeout);

        assert!(dir_names(dir.path()).is_empty());
        assert_eq!(kind_of(state.install_target()), ErrorKind::NotFound);
    }

    #[test]
    fn download_needs_a_vetted_check_result_and_a_valid_folder() {
        let transport = local_transport("http://127.0.0.1:9");
        let (_, events) = collector();
        let fresh = UpdateState::default();
        assert_eq!(
            kind_of(block_on(download_with(&fresh, &transport, &events, None))),
            ErrorKind::NotFound
        );

        let state = checked_state("http://127.0.0.1:9", SETUP, 10, Some(digest_of('a')));
        for bad in ["relative/dir", "dir", "/x/../y\u{0}"] {
            let result = block_on(download_with(
                &state,
                &transport,
                &events,
                Some(bad.to_string()),
            ));
            assert_eq!(kind_of(result), ErrorKind::InvalidInput, "{bad:?}");
        }

        // The remembered URL is checked again against the URL policy.
        let strict = Transport {
            urls: UrlPolicy {
                asset: validate_asset_url,
                page: validate_release_page_url,
            },
            ..transport
        };
        let dir = tempfile::tempdir().unwrap();
        let dir_arg = Some(dir.path().to_string_lossy().into_owned());
        assert_eq!(
            kind_of(block_on(download_with(&state, &strict, &events, dir_arg))),
            ErrorKind::InvalidInput
        );
        assert!(dir_names(dir.path()).is_empty());
    }

    #[test]
    fn only_one_download_runs_at_a_time() {
        let state = UpdateState::default();
        let slot = state.begin_download().unwrap();
        assert!(state.begin_download().is_err());
        drop(slot);
        assert!(state.begin_download().is_ok());
    }

    // ---- install ----------------------------------------------------------------------------

    type Launches = RefCell<Vec<(PathBuf, Option<String>)>>;

    fn record(launches: &Launches) -> impl FnOnce(&Path, Option<&str>) -> AppResult<()> + '_ {
        move |path, dir| {
            launches
                .borrow_mut()
                .push((path.to_path_buf(), dir.map(str::to_string)));
            Ok(())
        }
    }

    fn checked_for(tag: &str, sha256: String) -> Checked {
        Checked {
            tag: tag.to_string(),
            page: Url::parse(RELEASE_PAGE).unwrap(),
            asset: Some(VettedAsset {
                name: SETUP.to_string(),
                url: Url::parse(&format!("{RELEASE_DL}/{SETUP}")).unwrap(),
                size: 0,
                sha256: Some(sha256),
                signature_verified: true,
            }),
        }
    }

    fn downloaded_state(dir: &Path, content: &[u8]) -> (UpdateState, PathBuf) {
        let path = dir.join(SETUP);
        std::fs::write(&path, content).unwrap();
        let state = UpdateState::with_staging_root(dir.join("staging"));
        state.set_checked(checked_for("v1.2.3", sha256_hex(content)));
        state.record_download(Downloaded {
            path: path.clone(),
            sha256: sha256_hex(content),
            tag: "v1.2.3".to_string(),
        });
        (state, path)
    }

    fn launched_dirs(launches: &Launches) -> Vec<Option<String>> {
        launches
            .borrow()
            .iter()
            .map(|(_, dir)| dir.clone())
            .collect()
    }

    /// Names of the folders the installs of a `downloaded_state` staged packages in.
    fn staged_dirs(download: &Path) -> Vec<String> {
        let root = download.parent().unwrap().join("staging");
        if root.exists() {
            dir_names(&root)
        } else {
            Vec::new()
        }
    }

    /// What is launched must be a private copy of the download, not the download itself.
    fn assert_staged(launched: &Path, download: &Path, content: &[u8]) {
        assert_ne!(launched, download);
        assert_eq!(launched.file_name(), download.file_name());
        assert_eq!(std::fs::read(launched).unwrap(), content);
        let staging = download.parent().unwrap().join("staging");
        assert!(launched.starts_with(&staging), "{launched:?}");
    }

    #[test]
    fn install_launches_the_verified_download_on_windows() {
        let dir = tempfile::tempdir().unwrap();
        let (state, path) = downloaded_state(dir.path(), b"installer bytes");
        let exe_dir = Some("C:\\Program Files\\The Only SSH".to_string());

        let launches = Launches::default();
        let outcome = install_with(
            &state,
            Some("D:/Apps/Line SSH/".into()),
            Platform::Windows,
            exe_dir.clone(),
            record(&launches),
        )
        .unwrap();
        assert_eq!(outcome, InstallOutcome { exit_app: true });
        assert_eq!(
            launched_dirs(&launches),
            vec![Some("D:\\Apps\\Line SSH".to_string())]
        );
        assert_staged(&launches.borrow()[0].0, &path, b"installer bytes");

        // No folder chosen: follow the folder of the running app.
        let launches = Launches::default();
        install_with(
            &state,
            None,
            Platform::Windows,
            exe_dir.clone(),
            record(&launches),
        )
        .unwrap();
        install_with(
            &state,
            Some("  ".into()),
            Platform::Windows,
            exe_dir,
            record(&launches),
        )
        .unwrap();
        let followed = Some("C:\\Program Files\\The Only SSH".to_string());
        assert_eq!(launched_dirs(&launches), vec![followed.clone(), followed]);

        // An unusable app folder simply leaves the choice to the installer.
        let launches = Launches::default();
        install_with(
            &state,
            None,
            Platform::Windows,
            Some("relative".into()),
            record(&launches),
        )
        .unwrap();
        install_with(&state, None, Platform::Windows, None, record(&launches)).unwrap();
        assert_eq!(launched_dirs(&launches), vec![None, None]);
        // The download itself is left alone.
        assert_eq!(std::fs::read(&path).unwrap(), b"installer bytes");
    }

    #[test]
    fn install_refuses_invalid_install_folders_on_windows() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = downloaded_state(dir.path(), b"installer bytes");
        let launches = Launches::default();
        for bad in [
            "relative\\dir",
            "C:\\",
            "C:\\a\"b",
            "C:\\..\\Windows",
            "\\\\server\\share",
            "C:\\Apps\\*",
        ] {
            let result = install_with(
                &state,
                Some(bad.to_string()),
                Platform::Windows,
                None,
                record(&launches),
            );
            assert_eq!(kind_of(result), ErrorKind::InvalidInput, "{bad}");
        }
        assert!(launches.borrow().is_empty());
    }

    #[test]
    fn install_opens_the_package_on_macos_and_ignores_the_install_folder() {
        let dir = tempfile::tempdir().unwrap();
        let (state, path) = downloaded_state(dir.path(), b"disk image");
        let launches = Launches::default();
        let outcome = install_with(
            &state,
            Some("not even a path".into()),
            Platform::Macos,
            Some("/Applications".into()),
            record(&launches),
        )
        .unwrap();
        assert_eq!(outcome, InstallOutcome { exit_app: false });
        assert_eq!(launched_dirs(&launches), vec![None]);
        assert_staged(&launches.borrow()[0].0, &path, b"disk image");
    }

    #[test]
    fn install_is_unsupported_elsewhere() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = downloaded_state(dir.path(), b"x");
        let launches = Launches::default();
        let result = install_with(&state, None, Platform::Other, None, record(&launches));
        assert_eq!(kind_of(result), ErrorKind::Unsupported);
        assert!(launches.borrow().is_empty());
    }

    #[test]
    fn install_refuses_a_package_that_changed_or_vanished_after_the_download() {
        let dir = tempfile::tempdir().unwrap();
        let (state, path) = downloaded_state(dir.path(), b"original installer");
        let launches = Launches::default();

        std::fs::write(&path, b"original installer, plus a payload").unwrap();
        let result = install_with(&state, None, Platform::Windows, None, record(&launches));
        assert_eq!(kind_of(result), ErrorKind::Integrity);

        std::fs::write(&path, b"").unwrap();
        let result = install_with(&state, None, Platform::Macos, None, record(&launches));
        assert_eq!(kind_of(result), ErrorKind::Integrity);

        std::fs::remove_file(&path).unwrap();
        let result = install_with(&state, None, Platform::Windows, None, record(&launches));
        assert_eq!(kind_of(result), ErrorKind::Integrity);

        // A directory in place of the file is not a package either.
        std::fs::create_dir(&path).unwrap();
        assert!(install_with(&state, None, Platform::Windows, None, record(&launches)).is_err());
        assert!(launches.borrow().is_empty());
        // Refused packages leave no staged copy behind.
        assert!(staged_dirs(&path).is_empty(), "{:?}", staged_dirs(&path));

        // Restoring the exact content makes it installable again.
        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, b"original installer").unwrap();
        install_with(&state, None, Platform::Windows, None, record(&launches)).unwrap();
        assert_eq!(launches.borrow().len(), 1);
    }

    #[test]
    fn install_only_acts_on_the_download_of_the_last_check() {
        let state = UpdateState::default();
        let launches = Launches::default();
        let result = install_with(&state, None, Platform::Windows, None, record(&launches));
        assert_eq!(kind_of(result), ErrorKind::NotFound);

        let dir = tempfile::tempdir().unwrap();
        let (state, _) = downloaded_state(dir.path(), b"installer");
        let page = || Url::parse(RELEASE_PAGE).unwrap();
        let refused = [
            // A newer release was found in the meantime.
            checked_for("v1.3.0", sha256_hex(b"installer")),
            // Same release, but the asset was replaced and now publishes another digest.
            checked_for("v1.2.3", sha256_hex(b"replaced installer")),
            // The release no longer has a usable package.
            Checked {
                tag: "v1.2.3".to_string(),
                page: page(),
                asset: None,
            },
            Checked {
                asset: Some(VettedAsset {
                    signature_verified: false,
                    ..checked_for("v1.2.3", sha256_hex(b"installer"))
                        .asset
                        .unwrap()
                }),
                ..checked_for("v1.2.3", String::new())
            },
            Checked {
                asset: Some(VettedAsset {
                    sha256: None,
                    ..checked_for("v1.2.3", String::new()).asset.unwrap()
                }),
                ..checked_for("v1.2.3", String::new())
            },
        ];
        for checked in refused {
            state.set_checked(checked);
            let result = install_with(&state, None, Platform::Windows, None, record(&launches));
            assert_eq!(kind_of(result), ErrorKind::NotFound);
        }
        assert!(launches.borrow().is_empty());

        state.set_checked(checked_for("v1.2.3", sha256_hex(b"installer")));
        install_with(&state, None, Platform::Windows, None, record(&launches)).unwrap();
        assert_eq!(launches.borrow().len(), 1);
    }

    #[test]
    fn a_failing_launch_is_reported_cleans_up_and_does_not_ask_to_exit() {
        let dir = tempfile::tempdir().unwrap();
        let (state, path) = downloaded_state(dir.path(), b"installer");
        let launched = RefCell::new(None);
        let result = install_with(&state, None, Platform::Windows, None, |staged, _| {
            *launched.borrow_mut() = Some(staged.to_path_buf());
            assert!(staged.exists());
            // The staging folder is private to the current user.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(staged.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode();
                assert_eq!(mode & 0o777, 0o700);
            }
            Err(AppError::other("denied"))
        });
        assert_eq!(result.unwrap_err().message, "denied");
        assert!(!launched.borrow().as_ref().unwrap().exists());
        assert!(staged_dirs(&path).is_empty(), "{:?}", staged_dirs(&path));
    }

    #[test]
    fn old_staged_packages_are_pruned_and_foreign_entries_are_left_alone() {
        let root = tempfile::tempdir().unwrap();
        let stale = root.path().join("0123456789abcdef0123456789abcdef");
        let current = root.path().join("fedcba9876543210fedcba9876543210");
        let foreign = root.path().join("my-notes");
        for folder in [&stale, &current, &foreign] {
            std::fs::create_dir(folder).unwrap();
            std::fs::write(folder.join("file"), b"x").unwrap();
        }
        // Nothing is old enough yet.
        prune_staging(root.path(), &current, Duration::from_secs(3600));
        assert!(stale.exists() && current.exists() && foreign.exists());
        // Everything except the package in use and the entry that is not ours goes.
        prune_staging(root.path(), &current, Duration::ZERO);
        assert!(!stale.exists());
        assert!(current.exists() && foreign.exists());
    }

    #[test]
    fn installs_do_not_overlap_and_a_started_installer_is_not_started_twice() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = downloaded_state(dir.path(), b"installer");

        // A request that arrives while another one is running is refused.
        let nested = RefCell::new(None);
        install_once(&state, None, Platform::Macos, None, |_, _| {
            *nested.borrow_mut() =
                Some(install_once(&state, None, Platform::Macos, None, |_, _| {
                    Ok(())
                }));
            Ok(())
        })
        .unwrap();
        assert!(nested.borrow().as_ref().unwrap().is_err());

        // Opening a disk image again is harmless, so macOS may repeat it.
        let launches = Launches::default();
        install_once(&state, None, Platform::Macos, None, record(&launches)).unwrap();
        install_once(&state, None, Platform::Macos, None, record(&launches)).unwrap();
        assert_eq!(launches.borrow().len(), 2);

        // A failed launch does not block a retry.
        let denied = install_once(&state, None, Platform::Windows, None, |_, _| {
            Err(AppError::other("denied"))
        });
        assert!(denied.is_err());

        // An installer that replaces the running app starts once; the app is about to exit.
        let launches = Launches::default();
        let outcome =
            install_once(&state, None, Platform::Windows, None, record(&launches)).unwrap();
        assert!(outcome.exit_app);
        assert!(install_once(&state, None, Platform::Windows, None, record(&launches)).is_err());
        assert!(install_once(&state, None, Platform::Macos, None, record(&launches)).is_err());
        assert_eq!(launches.borrow().len(), 1);
    }

    // ---- release page -----------------------------------------------------------------------

    #[test]
    fn the_release_page_is_opened_from_the_last_check_only() {
        let opened = RefCell::new(Vec::new());
        let open = |url: &str| {
            opened.borrow_mut().push(url.to_string());
            Ok(())
        };
        let state = UpdateState::default();
        assert_eq!(
            kind_of(open_release_page_with(&state, open)),
            ErrorKind::NotFound
        );
        assert!(opened.borrow().is_empty());

        state.set_checked(Checked {
            tag: "v1".to_string(),
            page: Url::parse(RELEASE_PAGE).unwrap(),
            asset: None,
        });
        open_release_page_with(&state, open).unwrap();
        assert_eq!(*opened.borrow(), vec![RELEASE_PAGE.to_string()]);

        // Whatever ends up in the state, a foreign page is never opened.
        state.set_checked(Checked {
            tag: "v1".to_string(),
            page: Url::parse("https://evil.example/").unwrap(),
            asset: None,
        });
        assert_eq!(
            kind_of(open_release_page_with(&state, open)),
            ErrorKind::InvalidInput
        );
        assert_eq!(opened.borrow().len(), 1);
    }
}
