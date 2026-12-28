use std::fs;
use std::io::Write;
use std::path::PathBuf;

use directories::ProjectDirs;
use keyring::Entry;

use crate::model::{AppData, Provider};

pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn new() -> Result<Self, String> {
        let root = ProjectDirs::from("com", "Cargo", "CargoChatRust")
            .ok_or_else(|| "Could not find a writable application data directory.".to_string())?
            .data_dir()
            .to_path_buf();
        fs::create_dir_all(&root).map_err(|error| format!("Create app data folder: {error}"))?;
        Ok(Self { root })
    }

    pub fn load(&self) -> AppData {
        let path = self.root.join("chats.json");
        let Ok(bytes) = fs::read(path) else {
            return AppData::default();
        };
        serde_json::from_slice(&bytes).unwrap_or_default()
    }

    pub fn save(&self, data: &AppData) -> Result<(), String> {
        let path = self.root.join("chats.json");
        let temp = self.root.join("chats.json.tmp");
        let bytes = serde_json::to_vec_pretty(data).map_err(|error| error.to_string())?;
        let mut file = fs::File::create(&temp).map_err(|error| error.to_string())?;
        file.write_all(&bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        fs::rename(temp, path).map_err(|error| error.to_string())
    }
}

fn key_entry(provider: Provider) -> Result<Entry, String> {
    Entry::new("com.cargo.chat.rust", provider.label()).map_err(|error| error.to_string())
}

pub fn read_key(provider: Provider) -> Option<String> {
    key_entry(provider).ok()?.get_password().ok()
}

pub fn key_is_saved(provider: Provider) -> bool {
    read_key(provider).is_some()
}

pub fn save_key(provider: Provider, key: &str) -> Result<(), String> {
    key_entry(provider)?
        .set_password(key.trim())
        .map_err(|error| error.to_string())
}

pub fn remove_key(provider: Provider) -> Result<(), String> {
    match key_entry(provider)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}
