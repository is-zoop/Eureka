//! Local Windows-user DPAPI browser password vault + WebView2 Login Data integration.
//! Plaintext passwords are never returned in list responses and never cross to AI/model APIs.
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::{c_char, c_int, c_void, CString},
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    ptr,
    sync::{Mutex, OnceLock},
};
use tauri::Manager;
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        BCryptCloseAlgorithmProvider, BCryptDecrypt, BCryptDestroyKey, BCryptEncrypt,
        BCryptGenRandom, BCryptGenerateSymmetricKey, BCryptOpenAlgorithmProvider, BCryptSetProperty,
        CryptProtectData, CryptUnprotectData, BCRYPT_AES_ALGORITHM, BCRYPT_ALG_HANDLE,
        BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO, BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO_VERSION,
        BCRYPT_CHAINING_MODE, BCRYPT_CHAIN_MODE_GCM, BCRYPT_KEY_HANDLE,
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

const MAX_ENTRIES: usize = 500;
const MAX_VAULT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LOGIN_DB_BYTES: u64 = 32 * 1024 * 1024;
const MAX_LOCAL_STATE_BYTES: u64 = 4 * 1024 * 1024;
const WEBVIEW_ID_PREFIX: &str = "webview:";
const CHROMIUM_EPOCH_OFFSET_MS: u64 = 11_644_473_600_000;
static STORE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredVault {
    schema_version: u32,
    entries: Vec<StoredEntry>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredEntry {
    id: String,
    env_id: String,
    site_name: String,
    origin: String,
    username: String,
    password: String,
    #[serde(default)]
    note: String,
    created_at: u64,
    updated_at: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicEntry {
    id: String,
    env_id: String,
    site_name: String,
    origin: String,
    username: String,
    note: String,
    created_at: u64,
    updated_at: u64,
    source: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryInput {
    pub env_id: String,
    pub site_name: String,
    pub origin: String,
    pub username: String,
    pub password: Option<String>,
    #[serde(default)]
    pub note: String,
}

impl From<&StoredEntry> for PublicEntry {
    fn from(entry: &StoredEntry) -> Self {
        Self {
            id: entry.id.clone(),
            env_id: entry.env_id.clone(),
            site_name: entry.site_name.clone(),
            origin: entry.origin.clone(),
            username: entry.username.clone(),
            note: entry.note.clone(),
            created_at: entry.created_at,
            updated_at: entry.updated_at,
            source: "vault".into(),
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn chromium_us_to_unix_ms(value: i64) -> u64 {
    if value <= 0 {
        return 0;
    }
    ((value as u64) / 1000).saturating_sub(CHROMIUM_EPOCH_OFFSET_MS)
}

fn is_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn validate_owner(owner: &str) -> Result<(), String> {
    if !is_hex(owner, 64) {
        return Err("vaultInvalid".into());
    }
    Ok(())
}

fn validate_env_id(env_id: &str) -> Result<(), String> {
    if !is_hex(env_id, 32) {
        return Err("vaultInvalid".into());
    }
    Ok(())
}

fn parse_webview_id(id: &str) -> Option<(&str, &str)> {
    let rest = id.strip_prefix(WEBVIEW_ID_PREFIX)?;
    let (env_id, hash) = rest.split_once(':')?;
    if is_hex(env_id, 32) && is_hex(hash, 32) {
        Some((env_id, hash))
    } else {
        None
    }
}

fn webview_entry_hash(signon_realm: &str, origin_url: &str, username: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(signon_realm.as_bytes());
    hasher.update([0u8]);
    hasher.update(origin_url.as_bytes());
    hasher.update([0u8]);
    hasher.update(username.as_bytes());
    let digest = hasher.finalize();
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

fn validate_origin(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return Err("vaultInvalidOrigin".into());
    }
    let url = tauri::Url::parse(trimmed).map_err(|_| "vaultInvalidOrigin")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("vaultInvalidOrigin".into());
    }
    Ok(url.origin().ascii_serialization())
}

fn validate_text(raw: &str, min_len: usize, max_chars: usize, err_code: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count < min_len || count > max_chars || trimmed.chars().any(|c| c.is_control()) {
        return Err(err_code.into());
    }
    Ok(trimmed.to_string())
}

fn validate_password(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len() > 4096 || raw.contains(['\r', '\n', '\0']) {
        return Err("vaultInvalidPassword".into());
    }
    Ok(raw.to_string())
}

fn checked(path: &Path) -> Result<(), String> {
    for parent in path.ancestors() {
        match fs::symlink_metadata(parent) {
            Ok(meta) => {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("vaultStorageFailed".into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("vaultStorageFailed".into()),
        }
    }
    Ok(())
}

fn vault_path(app: &tauri::AppHandle, owner: &str) -> Result<PathBuf, String> {
    validate_owner(owner)?;
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "vaultStorageFailed")?
        .join("browser-passwords")
        .join(owner);
    let path = root.join("vault.bin");
    checked(&path)?;
    Ok(path)
}

fn entropy(owner: &str) -> Vec<u8> {
    format!("eureka-browser-passwords-v1:{owner}").into_bytes()
}

fn crypt(bytes: &[u8], entropy: Option<&[u8]>, decrypt: bool) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let entropy_blob = entropy.map(|data| CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    });
    let entropy_ptr = entropy_blob
        .as_ref()
        .map_or(ptr::null(), |blob| blob as *const CRYPT_INTEGER_BLOB);
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    unsafe {
        let ok = if decrypt {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                entropy_ptr,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptProtectData(
                &input,
                ptr::null(),
                entropy_ptr,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err("vaultCryptoFailed".into());
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as _);
        Ok(result)
    }
}

fn wide_z_byte_len(ptr: *const u16) -> u32 {
    let mut len = 0usize;
    unsafe {
        while *ptr.add(len) != 0 {
            len += 1;
        }
    }
    ((len + 1) * 2) as u32
}

fn aes_gcm_decrypt(key_bytes: &[u8], nonce: &[u8], ciphertext: &[u8], tag: &[u8]) -> Result<Vec<u8>, String> {
    if key_bytes.len() != 32 || nonce.len() != 12 || tag.len() != 16 {
        return Err("vaultCryptoFailed".into());
    }
    let mut alg: BCRYPT_ALG_HANDLE = ptr::null_mut();
    let mut key: BCRYPT_KEY_HANDLE = ptr::null_mut();
    let mut plaintext = vec![0u8; ciphertext.len()];
    let mut nonce_buf = [0u8; 12];
    nonce_buf.copy_from_slice(nonce);
    let mut tag_buf = [0u8; 16];
    tag_buf.copy_from_slice(tag);

    let result = unsafe {
        if BCryptOpenAlgorithmProvider(&mut alg, BCRYPT_AES_ALGORITHM, ptr::null(), 0) < 0 {
            Err("vaultCryptoFailed".into())
        } else if BCryptSetProperty(
            alg,
            BCRYPT_CHAINING_MODE,
            BCRYPT_CHAIN_MODE_GCM as *const u8,
            wide_z_byte_len(BCRYPT_CHAIN_MODE_GCM),
            0,
        ) < 0
        {
            Err("vaultCryptoFailed".into())
        } else if BCryptGenerateSymmetricKey(
            alg,
            &mut key,
            ptr::null_mut(),
            0,
            key_bytes.as_ptr(),
            key_bytes.len() as u32,
            0,
        ) < 0
        {
            Err("vaultCryptoFailed".into())
        } else {
            let mut auth_info: BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO = std::mem::zeroed();
            auth_info.cbSize = std::mem::size_of::<BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO>() as u32;
            auth_info.dwInfoVersion = BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO_VERSION;
            auth_info.pbNonce = nonce_buf.as_mut_ptr();
            auth_info.cbNonce = nonce_buf.len() as u32;
            auth_info.pbTag = tag_buf.as_mut_ptr();
            auth_info.cbTag = tag_buf.len() as u32;
            let mut written: u32 = 0;
            let status = BCryptDecrypt(
                key,
                ciphertext.as_ptr(),
                ciphertext.len() as u32,
                &mut auth_info as *mut _ as *const c_void,
                ptr::null_mut(),
                0,
                plaintext.as_mut_ptr(),
                plaintext.len() as u32,
                &mut written,
                0,
            );
            if status < 0 {
                Err("vaultCryptoFailed".into())
            } else {
                plaintext.truncate(written as usize);
                Ok(plaintext)
            }
        }
    };

    unsafe {
        if !key.is_null() {
            BCryptDestroyKey(key);
        }
        if !alg.is_null() {
            BCryptCloseAlgorithmProvider(alg, 0);
        }
    }
    result
}

fn aes_gcm_encrypt_v10(key_bytes: &[u8], nonce: &[u8; 12], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    if key_bytes.len() != 32 {
        return Err("vaultCryptoFailed".into());
    }
    let mut alg: BCRYPT_ALG_HANDLE = ptr::null_mut();
    let mut key: BCRYPT_KEY_HANDLE = ptr::null_mut();
    let mut ciphertext = vec![0u8; plaintext.len()];
    let mut tag = [0u8; 16];
    let mut nonce_buf = *nonce;

    let result = unsafe {
        if BCryptOpenAlgorithmProvider(&mut alg, BCRYPT_AES_ALGORITHM, ptr::null(), 0) < 0 {
            Err("vaultCryptoFailed".into())
        } else if BCryptSetProperty(
            alg,
            BCRYPT_CHAINING_MODE,
            BCRYPT_CHAIN_MODE_GCM as *const u8,
            wide_z_byte_len(BCRYPT_CHAIN_MODE_GCM),
            0,
        ) < 0
        {
            Err("vaultCryptoFailed".into())
        } else if BCryptGenerateSymmetricKey(
            alg,
            &mut key,
            ptr::null_mut(),
            0,
            key_bytes.as_ptr(),
            key_bytes.len() as u32,
            0,
        ) < 0
        {
            Err("vaultCryptoFailed".into())
        } else {
            let mut auth_info: BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO = std::mem::zeroed();
            auth_info.cbSize = std::mem::size_of::<BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO>() as u32;
            auth_info.dwInfoVersion = BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO_VERSION;
            auth_info.pbNonce = nonce_buf.as_mut_ptr();
            auth_info.cbNonce = nonce_buf.len() as u32;
            auth_info.pbTag = tag.as_mut_ptr();
            auth_info.cbTag = tag.len() as u32;
            let mut written: u32 = 0;
            let status = BCryptEncrypt(
                key,
                plaintext.as_ptr(),
                plaintext.len() as u32,
                &mut auth_info as *mut _ as *const c_void,
                ptr::null_mut(),
                0,
                ciphertext.as_mut_ptr(),
                ciphertext.len() as u32,
                &mut written,
                0,
            );
            if status < 0 {
                Err("vaultCryptoFailed".into())
            } else {
                ciphertext.truncate(written as usize);
                let mut out = Vec::with_capacity(3 + 12 + ciphertext.len() + 16);
                out.extend_from_slice(b"v10");
                out.extend_from_slice(nonce);
                out.extend_from_slice(&ciphertext);
                out.extend_from_slice(&tag);
                Ok(out)
            }
        }
    };

    unsafe {
        if !key.is_null() {
            BCryptDestroyKey(key);
        }
        if !alg.is_null() {
            BCryptCloseAlgorithmProvider(alg, 0);
        }
    }
    result
}

fn encrypt_chromium_password(plaintext: &str, local_state_path: &Path) -> Result<Vec<u8>, String> {
    if let Ok(mut master_key) = read_chromium_master_key(local_state_path) {
        let mut nonce = [0u8; 12];
        let status = unsafe {
            BCryptGenRandom(
                ptr::null_mut(),
                nonce.as_mut_ptr(),
                nonce.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status < 0 {
            master_key.fill(0);
            return Err("vaultCryptoFailed".into());
        }
        let encrypted = aes_gcm_encrypt_v10(&master_key, &nonce, plaintext.as_bytes());
        master_key.fill(0);
        return encrypted;
    }
    crypt(plaintext.as_bytes(), None, false)
}

fn read_chromium_master_key(local_state_path: &Path) -> Result<Vec<u8>, String> {
    checked(local_state_path)?;
    let meta = fs::metadata(local_state_path).map_err(|_| "vaultCryptoFailed")?;
    if !meta.is_file() || meta.len() > MAX_LOCAL_STATE_BYTES {
        return Err("vaultCryptoFailed".into());
    }
    let mut raw = Vec::new();
    OpenOptions::new()
        .read(true)
        .share_mode(0x7)
        .open(local_state_path)
        .and_then(|mut file| file.read_to_end(&mut raw))
        .map_err(|_| "vaultCryptoFailed")?;
    let parsed: serde_json::Value = serde_json::from_slice(&raw).map_err(|_| "vaultCryptoFailed")?;
    let encoded = parsed
        .pointer("/os_crypt/encrypted_key")
        .and_then(|value| value.as_str())
        .ok_or("vaultCryptoFailed")?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "vaultCryptoFailed")?;
    let dpapi_blob = decoded.strip_prefix(b"DPAPI").ok_or("vaultCryptoFailed")?;
    crypt(dpapi_blob, None, true)
}

fn decrypt_chromium_password(blob: &[u8], local_state_path: &Path) -> Result<String, String> {
    if blob.is_empty() {
        return Err("vaultCryptoFailed".into());
    }
    let mut plain = if (blob.starts_with(b"v10") || blob.starts_with(b"v11")) && blob.len() >= 31 {
        let mut master_key = read_chromium_master_key(local_state_path)?;
        let nonce = &blob[3..15];
        let ciphertext = &blob[15..blob.len() - 16];
        let tag = &blob[blob.len() - 16..];
        let decrypted = aes_gcm_decrypt(&master_key, nonce, ciphertext, tag);
        master_key.fill(0);
        decrypted?
    } else {
        crypt(blob, None, true)?
    };
    let text = String::from_utf8(plain.clone()).map_err(|_| "vaultCryptoFailed".to_string());
    plain.fill(0);
    text
}

// ============================================================================
// Minimal System32 winsqlite3.dll dynamic binding (zero external crates)
// ============================================================================

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryExW(lp_lib_file_name: *const u16, h_file: *mut c_void, dw_flags: u32) -> *mut c_void;
    fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const c_char) -> *const c_void;
}

const LOAD_LIBRARY_SEARCH_SYSTEM32: u32 = 0x0000_0800;
const SQLITE_OK: c_int = 0;
const SQLITE_BUSY: c_int = 5;
const SQLITE_LOCKED: c_int = 6;
const SQLITE_CONSTRAINT: c_int = 19;
const SQLITE_ROW: c_int = 100;
const SQLITE_DONE: c_int = 101;
const SQLITE_OPEN_READONLY: c_int = 0x0000_0001;
const SQLITE_OPEN_READWRITE: c_int = 0x0000_0002;
#[cfg(test)]
const SQLITE_OPEN_CREATE: c_int = 0x0000_0004;

type SqliteDb = c_void;
type SqliteStmt = c_void;
type FnOpenV2 = unsafe extern "C" fn(*const c_char, *mut *mut SqliteDb, c_int, *const c_char) -> c_int;
type FnClose = unsafe extern "C" fn(*mut SqliteDb) -> c_int;
type FnBusyTimeout = unsafe extern "C" fn(*mut SqliteDb, c_int) -> c_int;
type FnPrepareV2 = unsafe extern "C" fn(*mut SqliteDb, *const c_char, c_int, *mut *mut SqliteStmt, *mut *const c_char) -> c_int;
type FnBindText = unsafe extern "C" fn(*mut SqliteStmt, c_int, *const c_char, c_int, isize) -> c_int;
type FnBindBlob = unsafe extern "C" fn(*mut SqliteStmt, c_int, *const c_void, c_int, isize) -> c_int;
type FnBindInt64 = unsafe extern "C" fn(*mut SqliteStmt, c_int, i64) -> c_int;
type FnStep = unsafe extern "C" fn(*mut SqliteStmt) -> c_int;
type FnColumnText = unsafe extern "C" fn(*mut SqliteStmt, c_int) -> *const u8;
type FnColumnBlob = unsafe extern "C" fn(*mut SqliteStmt, c_int) -> *const c_void;
type FnColumnBytes = unsafe extern "C" fn(*mut SqliteStmt, c_int) -> c_int;
type FnColumnInt64 = unsafe extern "C" fn(*mut SqliteStmt, c_int) -> i64;
type FnChanges = unsafe extern "C" fn(*mut SqliteDb) -> c_int;
type FnFinalize = unsafe extern "C" fn(*mut SqliteStmt) -> c_int;
#[cfg(test)]
type FnExec = unsafe extern "C" fn(*mut SqliteDb, *const c_char, *const c_void, *mut c_void, *mut *mut c_char) -> c_int;

struct WinSqlite {
    open_v2: FnOpenV2,
    close: FnClose,
    busy_timeout: FnBusyTimeout,
    prepare_v2: FnPrepareV2,
    bind_text: FnBindText,
    bind_blob: FnBindBlob,
    bind_int64: FnBindInt64,
    step: FnStep,
    column_text: FnColumnText,
    column_blob: FnColumnBlob,
    column_bytes: FnColumnBytes,
    column_int64: FnColumnInt64,
    changes: FnChanges,
    finalize: FnFinalize,
    #[cfg(test)]
    exec: FnExec,
}

unsafe impl Send for WinSqlite {}
unsafe impl Sync for WinSqlite {}

static WIN_SQLITE: OnceLock<Option<WinSqlite>> = OnceLock::new();

fn winsqlite() -> Option<&'static WinSqlite> {
    WIN_SQLITE
        .get_or_init(|| unsafe {
            let dll: Vec<u16> = "winsqlite3.dll\0".encode_utf16().collect();
            let module = LoadLibraryExW(dll.as_ptr(), ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32);
            if module.is_null() {
                return None;
            }
            macro_rules! sym {
                ($name:literal, $ty:ty) => {{
                    let addr = GetProcAddress(module, concat!($name, "\0").as_ptr() as *const c_char);
                    if addr.is_null() {
                        return None;
                    }
                    std::mem::transmute::<*const c_void, $ty>(addr)
                }};
            }
            let close_addr = GetProcAddress(module, b"sqlite3_close_v2\0".as_ptr() as *const c_char);
            let close_addr = if close_addr.is_null() {
                GetProcAddress(module, b"sqlite3_close\0".as_ptr() as *const c_char)
            } else {
                close_addr
            };
            if close_addr.is_null() {
                return None;
            }
            Some(WinSqlite {
                open_v2: sym!("sqlite3_open_v2", FnOpenV2),
                close: std::mem::transmute::<*const c_void, FnClose>(close_addr),
                busy_timeout: sym!("sqlite3_busy_timeout", FnBusyTimeout),
                prepare_v2: sym!("sqlite3_prepare_v2", FnPrepareV2),
                bind_text: sym!("sqlite3_bind_text", FnBindText),
                bind_blob: sym!("sqlite3_bind_blob", FnBindBlob),
                bind_int64: sym!("sqlite3_bind_int64", FnBindInt64),
                step: sym!("sqlite3_step", FnStep),
                column_text: sym!("sqlite3_column_text", FnColumnText),
                column_blob: sym!("sqlite3_column_blob", FnColumnBlob),
                column_bytes: sym!("sqlite3_column_bytes", FnColumnBytes),
                column_int64: sym!("sqlite3_column_int64", FnColumnInt64),
                changes: sym!("sqlite3_changes", FnChanges),
                finalize: sym!("sqlite3_finalize", FnFinalize),
                #[cfg(test)]
                exec: sym!("sqlite3_exec", FnExec),
            })
        })
        .as_ref()
}

struct SqliteGuard {
    api: &'static WinSqlite,
    db: *mut SqliteDb,
}

impl Drop for SqliteGuard {
    fn drop(&mut self) {
        if !self.db.is_null() {
            unsafe { (self.api.close)(self.db) };
        }
    }
}

struct StmtGuard {
    api: &'static WinSqlite,
    stmt: *mut SqliteStmt,
}

impl Drop for StmtGuard {
    fn drop(&mut self) {
        if !self.stmt.is_null() {
            unsafe { (self.api.finalize)(self.stmt) };
        }
    }
}

struct TempDirGuard(PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn copy_shared_file(src: &Path, dst: &Path, max_bytes: u64) -> Result<(), String> {
    let meta = fs::metadata(src).map_err(|_| "vaultStorageFailed")?;
    if !meta.is_file() || meta.len() > max_bytes {
        return Err("vaultStorageFailed".into());
    }
    let mut reader = OpenOptions::new()
        .read(true)
        .share_mode(0x7)
        .open(src)
        .map_err(|_| "vaultStorageFailed")?;
    let mut writer = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(dst)
        .map_err(|_| "vaultStorageFailed")?;
    let mut buf = [0u8; 32 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|_| "vaultStorageFailed")?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > max_bytes {
            return Err("vaultStorageFailed".into());
        }
        writer.write_all(&buf[..n]).map_err(|_| "vaultStorageFailed")?;
    }
    Ok(())
}

struct WebViewLoginRow {
    id: String,
    env_id: String,
    signon_realm: String,
    origin_url: String,
    origin: String,
    site_name: String,
    username: String,
    password_blob: Vec<u8>,
    created_at: u64,
    updated_at: u64,
}

impl WebViewLoginRow {
    fn into_public(self) -> PublicEntry {
        PublicEntry {
            id: self.id,
            env_id: self.env_id,
            site_name: self.site_name,
            origin: self.origin,
            username: self.username,
            note: String::new(),
            created_at: self.created_at,
            updated_at: self.updated_at,
            source: "browser".into(),
        }
    }
}

fn read_webview_rows_from_db(env_id: &str, login_db: &Path, include_blobs: bool) -> Vec<WebViewLoginRow> {
    let Some(api) = winsqlite() else {
        return Vec::new();
    };
    if !login_db.is_file() || checked(login_db).is_err() {
        return Vec::new();
    }
    let temp_dir = std::env::temp_dir().join(format!("eureka-webview-pw-{}", uuid::Uuid::new_v4()));
    if fs::create_dir_all(&temp_dir).is_err() {
        return Vec::new();
    }
    let _cleanup = TempDirGuard(temp_dir.clone());
    let temp_db = temp_dir.join("Login Data");
    if copy_shared_file(login_db, &temp_db, MAX_LOGIN_DB_BYTES).is_err() {
        return Vec::new();
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar_name = format!("Login Data{suffix}");
        if let Some(parent) = login_db.parent() {
            let sidecar_src = parent.join(&sidecar_name);
            if sidecar_src.is_file() {
                let _ = copy_shared_file(&sidecar_src, &temp_dir.join(&sidecar_name), MAX_LOGIN_DB_BYTES);
            }
        }
    }

    let Ok(c_path) = CString::new(temp_db.to_string_lossy().as_bytes()) else {
        return Vec::new();
    };
    let mut db_ptr: *mut SqliteDb = ptr::null_mut();
    let rc = unsafe { (api.open_v2)(c_path.as_ptr(), &mut db_ptr, SQLITE_OPEN_READONLY, ptr::null()) };
    let db = SqliteGuard { api, db: db_ptr };
    if rc != SQLITE_OK || db.db.is_null() {
        return Vec::new();
    }
    let sql = if include_blobs {
        "SELECT origin_url, signon_realm, username_value, password_value, date_created, date_password_modified, date_last_used, display_name \
         FROM logins WHERE blacklisted_by_user = 0 AND username_value != '' AND length(password_value) > 0\0"
    } else {
        "SELECT origin_url, signon_realm, username_value, NULL, date_created, date_password_modified, date_last_used, display_name \
         FROM logins WHERE blacklisted_by_user = 0 AND username_value != '' AND length(password_value) > 0\0"
    };
    let mut stmt_ptr: *mut SqliteStmt = ptr::null_mut();
    let rc = unsafe { (api.prepare_v2)(db.db, sql.as_ptr() as *const c_char, -1, &mut stmt_ptr, ptr::null_mut()) };
    let stmt = StmtGuard { api, stmt: stmt_ptr };
    if rc != SQLITE_OK || stmt.stmt.is_null() {
        return Vec::new();
    }

    let read_str = |col: c_int| -> String {
        unsafe {
            let ptr = (api.column_text)(stmt.stmt, col);
            let len = (api.column_bytes)(stmt.stmt, col);
            if ptr.is_null() || len <= 0 {
                return String::new();
            }
            String::from_utf8_lossy(std::slice::from_raw_parts(ptr, len as usize)).into_owned()
        }
    };

    let mut rows = Vec::new();
    let mut seen = std::collections::HashSet::new();
    while unsafe { (api.step)(stmt.stmt) } == SQLITE_ROW {
        let origin_url = read_str(0);
        let signon_realm = read_str(1);
        let username = read_str(2);
        if username.trim().is_empty() {
            continue;
        }
        let parsed = tauri::Url::parse(&origin_url)
            .ok()
            .filter(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
            .or_else(|| {
                tauri::Url::parse(&signon_realm)
                    .ok()
                    .filter(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
            });
        let Some(url) = parsed else {
            continue;
        };
        let origin = url.origin().ascii_serialization();
        let host = url.host_str().unwrap_or(&origin);
        let display_name = read_str(7);
        let custom_name = display_name.trim();
        let site_name = if !custom_name.is_empty() && custom_name.chars().count() <= 80 && !custom_name.chars().any(|c| c.is_control()) {
            custom_name.to_string()
        } else {
            host.strip_prefix("www.").unwrap_or(host).to_string()
        };
        let hash = webview_entry_hash(&signon_realm, &origin_url, &username);
        let id = format!("{WEBVIEW_ID_PREFIX}{env_id}:{hash}");
        if !seen.insert(id.clone()) {
            continue;
        }

        let password_blob = if include_blobs {
            unsafe {
                let ptr = (api.column_blob)(stmt.stmt, 3) as *const u8;
                let len = (api.column_bytes)(stmt.stmt, 3);
                if ptr.is_null() || len <= 0 || len > 16_384 {
                    Vec::new()
                } else {
                    std::slice::from_raw_parts(ptr, len as usize).to_vec()
                }
            }
        } else {
            Vec::new()
        };

        let created_at = chromium_us_to_unix_ms(unsafe { (api.column_int64)(stmt.stmt, 4) });
        let modified_at = chromium_us_to_unix_ms(unsafe { (api.column_int64)(stmt.stmt, 5) });
        let last_used_at = chromium_us_to_unix_ms(unsafe { (api.column_int64)(stmt.stmt, 6) });
        let updated_at = modified_at.max(last_used_at).max(created_at);

        rows.push(WebViewLoginRow {
            id,
            env_id: env_id.to_string(),
            signon_realm,
            origin_url,
            origin,
            site_name,
            username,
            password_blob,
            created_at,
            updated_at,
        });
        if rows.len() >= MAX_ENTRIES {
            break;
        }
    }
    rows
}

fn webview_profile_paths(profile_dir: &Path) -> (PathBuf, PathBuf) {
    let eb = profile_dir.join("EBWebView");
    (eb.join("Default").join("Login Data"), eb.join("Local State"))
}

fn active_account_profiles(app: &tauri::AppHandle, owner: &str) -> Vec<(String, PathBuf, PathBuf)> {
    let Ok(root) = crate::automation_accounts::owner_root(app, owner) else {
        return Vec::new();
    };
    let _ = crate::automation_accounts::ensure_default(app, owner);
    let Ok(entries) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        if !is_hex(&id, 32) {
            continue;
        }
        let dir = root.join(&id);
        let Ok(account) = crate::automation_accounts::read(&dir) else {
            continue;
        };
        if account.deleted {
            continue;
        }
        let profile = crate::automation_accounts::profile(&dir, account.generation);
        result.push((id, dir, profile));
    }
    result
}

fn list_webview_entries_for_owner(app: &tauri::AppHandle, owner: &str) -> Vec<PublicEntry> {
    let mut entries = Vec::new();
    for (env_id, _dir, profile_dir) in active_account_profiles(app, owner) {
        let (login_db, _local_state) = webview_profile_paths(&profile_dir);
        for row in read_webview_rows_from_db(&env_id, &login_db, false) {
            entries.push(row.into_public());
        }
    }
    entries
}

fn reveal_webview_password_in_profile(env_id: &str, hash: &str, profile_dir: &Path) -> Result<String, String> {
    let (login_db, local_state) = webview_profile_paths(profile_dir);
    let expected_id = format!("{WEBVIEW_ID_PREFIX}{env_id}:{hash}");
    let rows = read_webview_rows_from_db(env_id, &login_db, true);
    let found = rows.into_iter().find(|row| row.id == expected_id).ok_or("vaultNotFound")?;
    decrypt_chromium_password(&found.password_blob, &local_state)
}

fn update_webview_password_in_profile(
    env_id: &str,
    hash: &str,
    profile_dir: &Path,
    input: &EntryInput,
) -> Result<PublicEntry, String> {
    let api = winsqlite().ok_or("vaultStorageFailed")?;
    let (login_db, local_state) = webview_profile_paths(profile_dir);
    checked(&login_db)?;
    let expected_id = format!("{WEBVIEW_ID_PREFIX}{env_id}:{hash}");
    let rows = read_webview_rows_from_db(env_id, &login_db, true);
    let target = rows.into_iter().find(|row| row.id == expected_id).ok_or("vaultNotFound")?;

    let next_origin = validate_origin(&input.origin)?;
    let next_site_name = validate_text(&input.site_name, 1, 80, "vaultInvalidSite")?;
    let next_username = validate_text(&input.username, 1, 256, "vaultInvalidUsername")?;
    let (next_origin_url, next_signon_realm) = if next_origin == target.origin {
        (target.origin_url.clone(), target.signon_realm.clone())
    } else {
        let with_slash = format!("{next_origin}/");
        (with_slash.clone(), with_slash)
    };
    let next_password_blob = match input.password.as_deref() {
        Some(pwd) if !pwd.is_empty() => {
            let valid = validate_password(pwd)?;
            encrypt_chromium_password(&valid, &local_state)?
        }
        _ => target.password_blob.clone(),
    };
    let now = now_ms();
    let chromium_now = (now.saturating_add(CHROMIUM_EPOCH_OFFSET_MS) * 1000) as i64;

    let c_path = CString::new(login_db.to_string_lossy().as_bytes()).map_err(|_| "vaultStorageFailed")?;
    let mut db_ptr: *mut SqliteDb = ptr::null_mut();
    let rc = unsafe { (api.open_v2)(c_path.as_ptr(), &mut db_ptr, SQLITE_OPEN_READWRITE, ptr::null()) };
    let db = SqliteGuard { api, db: db_ptr };
    if rc == SQLITE_BUSY || rc == SQLITE_LOCKED {
        return Err("vaultBrowserBusy".into());
    }
    if rc != SQLITE_OK || db.db.is_null() {
        return Err("vaultStorageFailed".into());
    }
    unsafe { (api.busy_timeout)(db.db, 3000) };

    let sql = "UPDATE logins SET origin_url = ?1, signon_realm = ?2, username_value = ?3, password_value = ?4, display_name = ?5, date_password_modified = ?6 WHERE signon_realm = ?7 AND origin_url = ?8 AND username_value = ?9\0";
    let mut stmt_ptr: *mut SqliteStmt = ptr::null_mut();
    let rc = unsafe { (api.prepare_v2)(db.db, sql.as_ptr() as *const c_char, -1, &mut stmt_ptr, ptr::null_mut()) };
    let stmt = StmtGuard { api, stmt: stmt_ptr };
    if rc == SQLITE_BUSY || rc == SQLITE_LOCKED {
        return Err("vaultBrowserBusy".into());
    }
    if rc != SQLITE_OK || stmt.stmt.is_null() {
        return Err("vaultStorageFailed".into());
    }

    let bind_str = |index: c_int, value: &str| -> Result<(), String> {
        let rc = unsafe {
            (api.bind_text)(stmt.stmt, index, value.as_ptr() as *const c_char, value.len() as c_int, -1isize)
        };
        if rc == SQLITE_OK { Ok(()) } else { Err("vaultStorageFailed".into()) }
    };
    bind_str(1, &next_origin_url)?;
    bind_str(2, &next_signon_realm)?;
    bind_str(3, &next_username)?;
    let blob_rc = unsafe {
        (api.bind_blob)(
            stmt.stmt,
            4,
            next_password_blob.as_ptr() as *const c_void,
            next_password_blob.len() as c_int,
            -1isize,
        )
    };
    if blob_rc != SQLITE_OK {
        return Err("vaultStorageFailed".into());
    }
    bind_str(5, &next_site_name)?;
    if unsafe { (api.bind_int64)(stmt.stmt, 6, chromium_now) } != SQLITE_OK {
        return Err("vaultStorageFailed".into());
    }
    bind_str(7, &target.signon_realm)?;
    bind_str(8, &target.origin_url)?;
    bind_str(9, &target.username)?;

    let step_rc = unsafe { (api.step)(stmt.stmt) };
    if step_rc == SQLITE_BUSY || step_rc == SQLITE_LOCKED {
        return Err("vaultBrowserBusy".into());
    }
    if step_rc == SQLITE_CONSTRAINT {
        return Err("vaultDuplicate".into());
    }
    if step_rc != SQLITE_DONE {
        return Err("vaultStorageFailed".into());
    }
    if unsafe { (api.changes)(db.db) } <= 0 {
        return Err("vaultNotFound".into());
    }

    let next_hash = webview_entry_hash(&next_signon_realm, &next_origin_url, &next_username);
    Ok(PublicEntry {
        id: format!("{WEBVIEW_ID_PREFIX}{env_id}:{next_hash}"),
        env_id: env_id.to_string(),
        site_name: next_site_name,
        origin: next_origin,
        username: next_username,
        note: String::new(),
        created_at: target.created_at,
        updated_at: now,
        source: "browser".into(),
    })
}

fn delete_webview_password_in_profile(env_id: &str, hash: &str, profile_dir: &Path) -> Result<(), String> {
    let api = winsqlite().ok_or("vaultStorageFailed")?;
    let (login_db, _local_state) = webview_profile_paths(profile_dir);
    checked(&login_db)?;
    let expected_id = format!("{WEBVIEW_ID_PREFIX}{env_id}:{hash}");
    let rows = read_webview_rows_from_db(env_id, &login_db, false);
    let target = rows.into_iter().find(|row| row.id == expected_id).ok_or("vaultNotFound")?;

    let c_path = CString::new(login_db.to_string_lossy().as_bytes()).map_err(|_| "vaultStorageFailed")?;
    let mut db_ptr: *mut SqliteDb = ptr::null_mut();
    let rc = unsafe { (api.open_v2)(c_path.as_ptr(), &mut db_ptr, SQLITE_OPEN_READWRITE, ptr::null()) };
    let db = SqliteGuard { api, db: db_ptr };
    if rc == SQLITE_BUSY || rc == SQLITE_LOCKED {
        return Err("vaultBrowserBusy".into());
    }
    if rc != SQLITE_OK || db.db.is_null() {
        return Err("vaultStorageFailed".into());
    }
    unsafe { (api.busy_timeout)(db.db, 3000) };

    let sql = "DELETE FROM logins WHERE signon_realm = ?1 AND origin_url = ?2 AND username_value = ?3\0";
    let mut stmt_ptr: *mut SqliteStmt = ptr::null_mut();
    let rc = unsafe { (api.prepare_v2)(db.db, sql.as_ptr() as *const c_char, -1, &mut stmt_ptr, ptr::null_mut()) };
    let stmt = StmtGuard { api, stmt: stmt_ptr };
    if rc == SQLITE_BUSY || rc == SQLITE_LOCKED {
        return Err("vaultBrowserBusy".into());
    }
    if rc != SQLITE_OK || stmt.stmt.is_null() {
        return Err("vaultStorageFailed".into());
    }

    let bind = |index: c_int, value: &str| -> Result<(), String> {
        let rc = unsafe {
            (api.bind_text)(
                stmt.stmt,
                index,
                value.as_ptr() as *const c_char,
                value.len() as c_int,
                -1isize,
            )
        };
        if rc == SQLITE_OK { Ok(()) } else { Err("vaultStorageFailed".into()) }
    };
    bind(1, &target.signon_realm)?;
    bind(2, &target.origin_url)?;
    bind(3, &target.username)?;

    let step_rc = unsafe { (api.step)(stmt.stmt) };
    if step_rc == SQLITE_BUSY || step_rc == SQLITE_LOCKED {
        return Err("vaultBrowserBusy".into());
    }
    if step_rc != SQLITE_DONE {
        return Err("vaultStorageFailed".into());
    }
    if unsafe { (api.changes)(db.db) } <= 0 {
        return Err("vaultNotFound".into());
    }
    Ok(())
}

fn read_vault(path: &Path, owner_entropy: &[u8]) -> Result<StoredVault, String> {
    checked(path)?;
    match fs::metadata(path) {
        Ok(meta) => {
            if !meta.is_file() || meta.len() > MAX_VAULT_BYTES {
                return Err("vaultStorageFailed".into());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(StoredVault {
                schema_version: 1,
                entries: Vec::new(),
            });
        }
        Err(_) => return Err("vaultStorageFailed".into()),
    }
    let encrypted = fs::read(path).map_err(|_| "vaultStorageFailed")?;
    let mut plaintext = crypt(&encrypted, Some(owner_entropy), true)?;
    let parsed: Result<StoredVault, _> = serde_json::from_slice(&plaintext);
    plaintext.fill(0);
    let vault = parsed.map_err(|_| "vaultStorageFailed")?;
    if vault.schema_version != 1 || vault.entries.len() > MAX_ENTRIES {
        return Err("vaultStorageFailed".into());
    }
    Ok(vault)
}

fn write_vault(path: &Path, vault: &StoredVault, owner_entropy: &[u8]) -> Result<(), String> {
    checked(path)?;
    let parent = path.parent().ok_or("vaultStorageFailed")?;
    fs::create_dir_all(parent).map_err(|_| "vaultStorageFailed")?;
    checked(path)?;
    let mut raw = serde_json::to_vec(vault).map_err(|_| "vaultStorageFailed")?;
    let encrypted = crypt(&raw, Some(owner_entropy), false);
    raw.fill(0);
    let encrypted = encrypted?;
    let temp = parent.join(format!("vault-{}.tmp", uuid::Uuid::new_v4()));
    let write_res = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|_| "vaultStorageFailed")?;
        file.write_all(&encrypted)
            .map_err(|_| "vaultStorageFailed")?;
        file.sync_all().map_err(|_| "vaultStorageFailed")?;
        drop(file);
        checked(path)?;
        fs::rename(&temp, path).map_err(|_| "vaultStorageFailed")?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = fs::remove_file(&temp);
    }
    write_res
}

fn sorted_public_entries(vault: &StoredVault, extra: Vec<PublicEntry>) -> Vec<PublicEntry> {
    let mut entries: Vec<PublicEntry> = vault.entries.iter().map(PublicEntry::from).collect();
    entries.extend(extra);
    entries.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
    entries
}

fn execute_vault_action(
    path: &Path,
    owner: &str,
    action: &str,
    id: Option<String>,
    entry: Option<EntryInput>,
    app: Option<&tauri::AppHandle>,
) -> Result<serde_json::Value, String> {
    let key = entropy(owner);
    let _lock = STORE_LOCK.lock().map_err(|_| "vaultStorageFailed")?;
    let mut vault = read_vault(path, &key)?;
    let webview_entries = || -> Vec<PublicEntry> {
        app.map(|handle| list_webview_entries_for_owner(handle, owner))
            .unwrap_or_default()
    };

    match action {
        "list" => Ok(serde_json::json!({ "entries": sorted_public_entries(&vault, webview_entries()) })),
        "reveal" => {
            let target_id = id.ok_or("vaultInvalid")?;
            if let Some((env_id, hash)) = parse_webview_id(&target_id) {
                let handle = app.ok_or("vaultNotFound")?;
                let (dir, account) = crate::automation_accounts::active(handle, owner, env_id)
                    .map_err(|_| "vaultNotFound")?;
                let profile = crate::automation_accounts::profile(&dir, account.generation);
                let password = reveal_webview_password_in_profile(env_id, hash, &profile)?;
                return Ok(serde_json::json!({ "password": password }));
            }
            uuid::Uuid::parse_str(&target_id).map_err(|_| "vaultInvalid")?;
            let found = vault
                .entries
                .iter()
                .find(|item| item.id == target_id)
                .ok_or("vaultNotFound")?;
            Ok(serde_json::json!({ "password": found.password }))
        }
        "create" => {
            if vault.entries.len() >= MAX_ENTRIES {
                return Err("vaultFull".into());
            }
            let input = entry.ok_or("vaultInvalid")?;
            validate_env_id(&input.env_id)?;
            let origin = validate_origin(&input.origin)?;
            let site_name = validate_text(&input.site_name, 1, 80, "vaultInvalidSite")?;
            let username = validate_text(&input.username, 1, 256, "vaultInvalidUsername")?;
            let password = validate_password(input.password.as_deref().unwrap_or(""))?;
            let note = validate_text(&input.note, 0, 240, "vaultInvalidNote")?;
            let now = now_ms();
            let created = StoredEntry {
                id: uuid::Uuid::new_v4().to_string(),
                env_id: input.env_id,
                site_name,
                origin,
                username,
                password,
                note,
                created_at: now,
                updated_at: now,
            };
            let public = PublicEntry::from(&created);
            vault.entries.push(created);
            write_vault(path, &vault, &key)?;
            Ok(serde_json::json!({ "entry": public, "entries": sorted_public_entries(&vault, webview_entries()) }))
        }
        "update" => {
            let target_id = id.ok_or("vaultInvalid")?;
            let input = entry.ok_or("vaultInvalid")?;
            if let Some((env_id, hash)) = parse_webview_id(&target_id) {
                let handle = app.ok_or("vaultNotFound")?;
                let (dir, account) = crate::automation_accounts::active(handle, owner, env_id)
                    .map_err(|_| "vaultNotFound")?;
                let _lease = crate::automation_accounts::lease(&dir).map_err(|err| {
                    if err == "accountBusy" {
                        "vaultBrowserBusy".to_string()
                    } else {
                        "vaultStorageFailed".to_string()
                    }
                })?;
                let profile = crate::automation_accounts::profile(&dir, account.generation);
                let public = update_webview_password_in_profile(env_id, hash, &profile, &input)?;
                return Ok(serde_json::json!({ "entry": public, "entries": sorted_public_entries(&vault, webview_entries()) }));
            }
            uuid::Uuid::parse_str(&target_id).map_err(|_| "vaultInvalid")?;
            validate_env_id(&input.env_id)?;
            let origin = validate_origin(&input.origin)?;
            let site_name = validate_text(&input.site_name, 1, 80, "vaultInvalidSite")?;
            let username = validate_text(&input.username, 1, 256, "vaultInvalidUsername")?;
            let note = validate_text(&input.note, 0, 240, "vaultInvalidNote")?;
            let next_password = match input.password.as_deref() {
                Some(pwd) if !pwd.is_empty() => Some(validate_password(pwd)?),
                _ => None,
            };
            let existing = vault
                .entries
                .iter_mut()
                .find(|item| item.id == target_id)
                .ok_or("vaultNotFound")?;
            existing.env_id = input.env_id;
            existing.site_name = site_name;
            existing.origin = origin;
            existing.username = username;
            existing.note = note;
            if let Some(pwd) = next_password {
                existing.password = pwd;
            }
            existing.updated_at = now_ms();
            let public = PublicEntry::from(&*existing);
            write_vault(path, &vault, &key)?;
            Ok(serde_json::json!({ "entry": public, "entries": sorted_public_entries(&vault, webview_entries()) }))
        }
        "delete" => {
            let target_id = id.ok_or("vaultInvalid")?;
            if let Some((env_id, hash)) = parse_webview_id(&target_id) {
                let handle = app.ok_or("vaultNotFound")?;
                let (dir, account) = crate::automation_accounts::active(handle, owner, env_id)
                    .map_err(|_| "vaultNotFound")?;
                let _lease = crate::automation_accounts::lease(&dir).map_err(|err| {
                    if err == "accountBusy" {
                        "vaultBrowserBusy".to_string()
                    } else {
                        "vaultStorageFailed".to_string()
                    }
                })?;
                let profile = crate::automation_accounts::profile(&dir, account.generation);
                delete_webview_password_in_profile(env_id, hash, &profile)?;
                return Ok(serde_json::json!({ "entries": sorted_public_entries(&vault, webview_entries()) }));
            }
            uuid::Uuid::parse_str(&target_id).map_err(|_| "vaultInvalid")?;
            let before = vault.entries.len();
            vault.entries.retain(|item| item.id != target_id);
            if vault.entries.len() == before {
                return Err("vaultNotFound".into());
            }
            write_vault(path, &vault, &key)?;
            Ok(serde_json::json!({ "entries": sorted_public_entries(&vault, webview_entries()) }))
        }
        _ => Err("vaultInvalid".into()),
    }
}

const MULTI_PART_SUFFIXES: &[&str] = &[
    "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
    "com.hk", "com.tw", "com.mo", "com.sg", "com.au", "com.br", "com.mx", "com.tr",
    "co.uk", "org.uk", "ac.uk", "co.jp", "ne.jp", "or.jp", "co.kr", "co.in", "co.nz",
];

pub(crate) fn registrable_domain(raw_url: &str) -> String {
    let Ok(url) = tauri::Url::parse(raw_url) else {
        return raw_url.trim().to_ascii_lowercase();
    };
    let Some(host) = url.host_str() else {
        return raw_url.trim().to_ascii_lowercase();
    };
    let host = host.to_ascii_lowercase();
    let is_ip = host.contains(':') || host.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
    if is_ip || !host.contains('.') {
        return match url.port() {
            Some(port) => format!("{host}:{port}"),
            None => host,
        };
    }
    let parts: Vec<&str> = host.split('.').filter(|p| !p.is_empty()).collect();
    if parts.len() <= 2 {
        return host;
    }
    let last_two = format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1]);
    if MULTI_PART_SUFFIXES.contains(&last_two.as_str()) && parts.len() >= 3 {
        return format!("{}.{last_two}", parts[parts.len() - 3]);
    }
    last_two
}

pub(crate) struct ResolvedCredential {
    pub origin: String,
    pub username: String,
    pub password: String,
}

impl Drop for ResolvedCredential {
    fn drop(&mut self) {
        unsafe {
            let bytes = self.password.as_bytes_mut();
            ptr::write_bytes(bytes.as_mut_ptr(), 0, bytes.len());
        }
    }
}

pub(crate) enum CredentialLookup {
    Found(ResolvedCredential),
    Multiple { domain: String, usernames: Vec<String> },
    NotFound { domain: String },
}

pub(crate) fn resolve_credential_for_domain(
    app: &tauri::AppHandle,
    owner: &str,
    env_id: &str,
    page_url: &str,
    requested_username: Option<&str>,
) -> Result<CredentialLookup, String> {
    validate_owner(owner)?;
    validate_env_id(env_id)?;
    let target_url = tauri::Url::parse(page_url).map_err(|_| "vaultInvalidOrigin")?;
    let target_origin = target_url.origin().ascii_serialization();
    let target_domain = registrable_domain(page_url);
    let wanted = requested_username.map(str::trim).filter(|s| !s.is_empty());

    struct Candidate {
        origin: String,
        username: String,
        updated_at: u64,
        exact_origin: bool,
        secret: CandidateSecret,
    }
    enum CandidateSecret {
        Plain(String),
        WebView { blob: Vec<u8>, local_state: PathBuf },
    }

    let mut candidates: Vec<Candidate> = Vec::new();
    let path = vault_path(app, owner)?;
    let key = entropy(owner);
    let _lock = STORE_LOCK.lock().map_err(|_| "vaultStorageFailed")?;
    if let Ok(vault) = read_vault(&path, &key) {
        for entry in vault.entries {
            if entry.env_id != env_id || registrable_domain(&entry.origin) != target_domain {
                continue;
            }
            let exact_origin = entry.origin.eq_ignore_ascii_case(&target_origin);
            candidates.push(Candidate {
                origin: entry.origin,
                username: entry.username,
                updated_at: entry.updated_at,
                exact_origin,
                secret: CandidateSecret::Plain(entry.password),
            });
        }
    }

    if let Ok((dir, account)) = crate::automation_accounts::active(app, owner, env_id) {
        let profile = crate::automation_accounts::profile(&dir, account.generation);
        let (login_db, local_state) = webview_profile_paths(&profile);
        for row in read_webview_rows_from_db(env_id, &login_db, true) {
            if registrable_domain(&row.origin) != target_domain {
                continue;
            }
            let exact_origin = row.origin.eq_ignore_ascii_case(&target_origin);
            candidates.push(Candidate {
                origin: row.origin,
                username: row.username,
                updated_at: row.updated_at,
                exact_origin,
                secret: CandidateSecret::WebView {
                    blob: row.password_blob,
                    local_state: local_state.clone(),
                },
            });
        }
    }

    if let Some(wanted_user) = wanted {
        let exact: Vec<usize> = candidates
            .iter()
            .enumerate()
            .filter(|(_, c)| c.username == wanted_user)
            .map(|(idx, _)| idx)
            .collect();
        let matched_indices = if !exact.is_empty() {
            exact
        } else {
            let lowered = wanted_user.to_lowercase();
            candidates
                .iter()
                .enumerate()
                .filter(|(_, c)| c.username.to_lowercase() == lowered)
                .map(|(idx, _)| idx)
                .collect()
        };
        if matched_indices.is_empty() {
            return Ok(CredentialLookup::NotFound { domain: target_domain });
        }
        let mut selected = Vec::new();
        for (idx, item) in candidates.into_iter().enumerate() {
            if matched_indices.contains(&idx) {
                selected.push(item);
            }
        }
        candidates = selected;
    }

    if candidates.is_empty() {
        return Ok(CredentialLookup::NotFound { domain: target_domain });
    }

    // Prefer exact origin match, then newest updated_at, and deduplicate same username across subdomains.
    candidates.sort_by(|a, b| {
        b.exact_origin
            .cmp(&a.exact_origin)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });
    let mut unique: Vec<Candidate> = Vec::new();
    let mut seen_users = std::collections::HashSet::new();
    for item in candidates {
        if seen_users.insert(item.username.clone()) {
            unique.push(item);
        }
    }

    if unique.len() > 1 {
        let usernames = unique.into_iter().map(|c| c.username).collect();
        return Ok(CredentialLookup::Multiple {
            domain: target_domain,
            usernames,
        });
    }

    let chosen = unique.into_iter().next().unwrap();
    let password = match chosen.secret {
        CandidateSecret::Plain(p) => p,
        CandidateSecret::WebView { blob, local_state } => decrypt_chromium_password(&blob, &local_state)?,
    };
    Ok(CredentialLookup::Found(ResolvedCredential {
        origin: chosen.origin,
        username: chosen.username,
        password,
    }))
}

/// Remove saved credentials tied to a deleted browser environment.
pub fn delete_for_env(app: &tauri::AppHandle, owner: &str, env_id: &str) {
    if validate_owner(owner).is_err() || validate_env_id(env_id).is_err() {
        return;
    }
    let Ok(path) = vault_path(app, owner) else {
        return;
    };
    let key = entropy(owner);
    let Ok(_lock) = STORE_LOCK.lock() else {
        return;
    };
    let Ok(mut vault) = read_vault(&path, &key) else {
        return;
    };
    let before = vault.entries.len();
    vault.entries.retain(|item| item.env_id != env_id);
    if vault.entries.len() != before {
        let _ = write_vault(&path, &vault, &key);
    }
}

#[tauri::command]
pub fn desktop_browser_passwords(
    webview: tauri::Webview,
    owner: String,
    action: String,
    id: Option<String>,
    entry: Option<EntryInput>,
) -> Result<serde_json::Value, String> {
    if !crate::automation_browser::trusted_caller(&webview) {
        return Err("vaultForbidden".into());
    }
    let handle = webview.app_handle();
    let path = vault_path(handle, &owner)?;
    execute_vault_action(&path, &owner, &action, id, entry, Some(handle))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_path(name: &str) -> PathBuf {
        std::env::temp_dir()
            .join(format!("eureka-vault-test-{name}-{}", uuid::Uuid::new_v4()))
            .join("vault.bin")
    }

    #[test]
    fn dpapi_vault_encrypts_omits_passwords_from_list_and_reveals_by_id() {
        let owner = "a".repeat(64);
        let env_id = "0".repeat(32);
        let path = temp_vault_path("crud");
        let dir = path.parent().unwrap().to_path_buf();

        let created = execute_vault_action(
            &path,
            &owner,
            "create",
            None,
            Some(EntryInput {
                env_id: env_id.clone(),
                site_name: "Shop Admin".into(),
                origin: "https://myseller.taobao.com/home".into(),
                username: "admin@example.com".into(),
                password: Some("SuperSecret#2026".into()),
                note: "Main store".into(),
            }),
            None,
        )
        .unwrap();

        let id = created["entry"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["entry"]["origin"], "https://myseller.taobao.com");
        assert_eq!(created["entry"]["source"], "vault");
        assert!(created["entry"].get("password").is_none());

        // Raw file on disk must not contain the plaintext password.
        let disk_bytes = fs::read(&path).unwrap();
        assert!(!disk_bytes.windows(16).any(|w| w == b"SuperSecret#2026"));

        // List must not include password field.
        let listed = execute_vault_action(&path, &owner, "list", None, None, None).unwrap();
        assert_eq!(listed["entries"].as_array().unwrap().len(), 1);
        assert!(listed["entries"][0].get("password").is_none());

        // Reveal returns the exact password.
        let revealed = execute_vault_action(&path, &owner, "reveal", Some(id.clone()), None, None).unwrap();
        assert_eq!(revealed["password"], "SuperSecret#2026");

        // Update without password keeps existing password intact.
        let updated = execute_vault_action(
            &path,
            &owner,
            "update",
            Some(id.clone()),
            Some(EntryInput {
                env_id: env_id.clone(),
                site_name: "Shop Admin Updated".into(),
                origin: "https://myseller.taobao.com".into(),
                username: "admin2@example.com".into(),
                password: None,
                note: "Updated note".into(),
            }),
            None,
        )
        .unwrap();
        assert_eq!(updated["entry"]["siteName"], "Shop Admin Updated");
        let revealed_after = execute_vault_action(&path, &owner, "reveal", Some(id.clone()), None, None).unwrap();
        assert_eq!(revealed_after["password"], "SuperSecret#2026");

        // Cross-owner decryption fails.
        let other_owner = "b".repeat(64);
        assert!(execute_vault_action(&path, &other_owner, "list", None, None, None).is_err());

        // Delete removes entry.
        let deleted = execute_vault_action(&path, &owner, "delete", Some(id), None, None).unwrap();
        assert_eq!(deleted["entries"].as_array().unwrap().len(), 0);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn webview_login_data_lists_reveals_v10_and_deletes_entries() {
        let api = winsqlite().expect("winsqlite3.dll available on Windows");
        let env_id = "0".repeat(32);
        let profile_dir = std::env::temp_dir().join(format!("eureka-webview-pw-test-{}", uuid::Uuid::new_v4()));
        let _cleanup = TempDirGuard(profile_dir.clone());
        let (login_db, local_state) = webview_profile_paths(&profile_dir);
        fs::create_dir_all(login_db.parent().unwrap()).unwrap();

        // Build DPAPI-protected Chromium Local State master key + AES-256-GCM v10 password blob.
        let master_key = [0x42u8; 32];
        let protected_key = crypt(&master_key, None, false).unwrap();
        let mut with_prefix = b"DPAPI".to_vec();
        with_prefix.extend_from_slice(&protected_key);
        let encoded_key = base64::engine::general_purpose::STANDARD.encode(&with_prefix);
        fs::write(
            &local_state,
            serde_json::json!({ "os_crypt": { "encrypted_key": encoded_key } }).to_string(),
        )
        .unwrap();

        let encrypted_pw = aes_gcm_encrypt_v10(&master_key, &[7u8; 12], b"DouyinPass!2026").unwrap();

        // Create a real SQLite Login Data table and insert one active row.
        let c_path = CString::new(login_db.to_string_lossy().as_bytes()).unwrap();
        let mut db_ptr: *mut SqliteDb = ptr::null_mut();
        unsafe {
            assert_eq!(
                (api.open_v2)(c_path.as_ptr(), &mut db_ptr, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, ptr::null()),
                SQLITE_OK
            );
            let db = SqliteGuard { api, db: db_ptr };
            let ddl = CString::new(
                "CREATE TABLE logins (origin_url TEXT, signon_realm TEXT, username_value TEXT, password_value BLOB, date_created INTEGER, date_password_modified INTEGER, date_last_used INTEGER, blacklisted_by_user INTEGER, display_name TEXT);",
            )
            .unwrap();
            assert_eq!((api.exec)(db.db, ddl.as_ptr(), ptr::null(), ptr::null_mut(), ptr::null_mut()), SQLITE_OK);

            let insert = CString::new(
                "INSERT INTO logins VALUES (?1, ?2, ?3, ?4, 13410000000000000, 13410000000000000, 13410000000000000, 0, '');",
            )
            .unwrap();
            let mut stmt_ptr: *mut SqliteStmt = ptr::null_mut();
            assert_eq!((api.prepare_v2)(db.db, insert.as_ptr(), -1, &mut stmt_ptr, ptr::null_mut()), SQLITE_OK);
            let stmt = StmtGuard { api, stmt: stmt_ptr };
            let origin = "https://fxg.jinritemai.com/login/common";
            let realm = "https://fxg.jinritemai.com/";
            let user = "seller@douyin.test";
            assert_eq!((api.bind_text)(stmt.stmt, 1, origin.as_ptr() as *const c_char, origin.len() as c_int, -1), SQLITE_OK);
            assert_eq!((api.bind_text)(stmt.stmt, 2, realm.as_ptr() as *const c_char, realm.len() as c_int, -1), SQLITE_OK);
            assert_eq!((api.bind_text)(stmt.stmt, 3, user.as_ptr() as *const c_char, user.len() as c_int, -1), SQLITE_OK);
            assert_eq!((api.bind_blob)(stmt.stmt, 4, encrypted_pw.as_ptr() as *const c_void, encrypted_pw.len() as c_int, -1), SQLITE_OK);
            assert_eq!((api.step)(stmt.stmt), SQLITE_DONE);
        }

        let listed = read_webview_rows_from_db(&env_id, &login_db, false);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].origin, "https://fxg.jinritemai.com");
        assert_eq!(listed[0].site_name, "fxg.jinritemai.com");
        assert_eq!(listed[0].username, "seller@douyin.test");
        assert!(listed[0].password_blob.is_empty());

        let (parsed_env, parsed_hash) = parse_webview_id(&listed[0].id).expect("valid webview id");
        assert_eq!(parsed_env, env_id);
        let revealed = reveal_webview_password_in_profile(parsed_env, parsed_hash, &profile_dir).unwrap();
        assert_eq!(revealed, "DouyinPass!2026");

        // Update username, display name, and password in Login Data and re-verify.
        let updated = update_webview_password_in_profile(
            parsed_env,
            parsed_hash,
            &profile_dir,
            &EntryInput {
                env_id: env_id.clone(),
                site_name: "抖店商家".into(),
                origin: "https://fxg.jinritemai.com".into(),
                username: "seller-new@douyin.test".into(),
                password: Some("NewDouyin#999".into()),
                note: String::new(),
            },
        )
        .unwrap();
        assert_eq!(updated.site_name, "抖店商家");
        assert_eq!(updated.username, "seller-new@douyin.test");
        let (updated_env, updated_hash) = parse_webview_id(&updated.id).expect("valid updated id");
        assert_eq!(
            reveal_webview_password_in_profile(updated_env, updated_hash, &profile_dir).unwrap(),
            "NewDouyin#999"
        );
        let listed_after = read_webview_rows_from_db(&env_id, &login_db, false);
        assert_eq!(listed_after.len(), 1);
        assert_eq!(listed_after[0].site_name, "抖店商家");

        delete_webview_password_in_profile(updated_env, updated_hash, &profile_dir).unwrap();
        assert_eq!(read_webview_rows_from_db(&env_id, &login_db, false).len(), 0);
    }

    #[test]
    fn rejects_invalid_origins_and_control_characters() {
        assert!(validate_origin("javascript:alert(1)").is_err());
        assert!(validate_origin("https://user:pass@example.com").is_err());
        assert!(validate_password("line1\nline2").is_err());
        assert!(validate_text("bad\0name", 1, 80, "err").is_err());
        assert_eq!(registrable_domain("https://loginmyseller.taobao.com/?sub=true"), "taobao.com");
        assert_eq!(registrable_domain("https://havanalogin.taobao.com/mini_login.htm"), "taobao.com");
        assert_eq!(registrable_domain("https://fxg.jinritemai.com/login/common"), "jinritemai.com");
        assert_eq!(registrable_domain("https://shop.example.com.cn/login"), "example.com.cn");
        assert_eq!(registrable_domain("http://localhost:8080/login"), "localhost:8080");
    }
}
