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
mod tests;
