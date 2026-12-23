//! Password storage. Secrets live in the OS credential store; SQLite keeps only `credential_ref`.
//!
//! `KeyringSecrets` is the desktop backend and only compiles when `mobile-core` is NOT enabled
//! (the desktop never enables it; the pure-reader-core crate always does). The mobile core injects
//! a `SecretStore` bridged to the platform Keychain through the C `secret_cb` callback instead.
use crate::files::Result;
use std::sync::Mutex;

pub const KEYRING_SERVICE: &str = "PureReader";

/// Reference stored in `sources.credential_ref`. Passwords never enter the database.
pub fn credential_ref(source_id: &str) -> String { format!("pure-reader:webdav:{source_id}") }

pub trait SecretStore: Send + Sync {
    fn set(&self, reference: &str, secret: &str) -> Result<()>;
    /// Errors when no secret is stored under the reference.
    fn get(&self, reference: &str) -> Result<String>;
    fn delete(&self, reference: &str) -> Result<()>;
}

#[cfg(not(feature = "mobile-core"))]
pub struct KeyringSecrets;

#[cfg(not(feature = "mobile-core"))]
impl SecretStore for KeyringSecrets {
    fn set(&self, reference: &str, secret: &str) -> Result<()> {
        keyring::Entry::new(KEYRING_SERVICE, reference).map_err(|_| "Cannot open the system credential store".to_string())?
            .set_password(secret).map_err(|_| "Cannot save the password to the system credential store".to_string())
    }
    fn get(&self, reference: &str) -> Result<String> {
        match keyring::Entry::new(KEYRING_SERVICE, reference).and_then(|e| e.get_password()) {
            Ok(secret) => Ok(secret),
            Err(keyring::Error::NoEntry) => Err("Password is not stored on this device".into()),
            Err(_) => Err("Cannot read the password from the system credential store".to_string()),
        }
    }
    fn delete(&self, reference: &str) -> Result<()> {
        match keyring::Entry::new(KEYRING_SERVICE, reference).and_then(|e| e.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Cannot delete the password from the system credential store".to_string()),
        }
    }
}

/// In-memory store for tests; never touches the user's credential manager.
#[derive(Default)]
pub struct MemorySecrets(Mutex<std::collections::HashMap<String, String>>);

impl SecretStore for MemorySecrets {
    fn set(&self, reference: &str, secret: &str) -> Result<()> {
        self.0.lock().map_err(|e| e.to_string())?.insert(reference.into(), secret.into());
        Ok(())
    }
    fn get(&self, reference: &str) -> Result<String> {
        self.0.lock().map_err(|e| e.to_string())?.get(reference).cloned().ok_or_else(|| "Password is not stored on this device".into())
    }
    fn delete(&self, reference: &str) -> Result<()> {
        self.0.lock().map_err(|e| e.to_string())?.remove(reference);
        Ok(())
    }
}
