use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    OpenAi,
    Claude,
    Gemini,
    OpenRouter,
    Groq,
    Mistral,
    Ollama,
    FreeLlmApi,
    Custom,
}

impl Provider {
    pub const ALL: [Self; 9] = [
        Self::OpenAi,
        Self::Claude,
        Self::Gemini,
        Self::OpenRouter,
        Self::Groq,
        Self::Mistral,
        Self::Ollama,
        Self::FreeLlmApi,
        Self::Custom,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::OpenAi => "OpenAI",
            Self::Claude => "Claude",
            Self::Gemini => "Gemini",
            Self::OpenRouter => "OpenRouter",
            Self::Groq => "Groq",
            Self::Mistral => "Mistral",
            Self::Ollama => "Ollama",
            Self::FreeLlmApi => "FreeLLMAPI",
            Self::Custom => "Custom OpenAI-compatible",
        }
    }

    pub fn uses_key(self) -> bool {
        !matches!(self, Self::Ollama)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ProviderConfig {
    pub base_url: String,
    pub model: String,
}

impl ProviderConfig {
    pub fn default_for(provider: Provider) -> Self {
        let (base_url, model) = match provider {
            Provider::OpenAi => ("https://api.openai.com/v1", "gpt-4.1-mini"),
            Provider::Claude => ("https://api.anthropic.com", "claude-sonnet-4-5"),
            Provider::Gemini => (
                "https://generativelanguage.googleapis.com/v1beta/openai",
                "gemini-2.5-flash",
            ),
            Provider::OpenRouter => ("https://openrouter.ai/api/v1", ""),
            Provider::Groq => ("https://api.groq.com/openai/v1", ""),
            Provider::Mistral => ("https://api.mistral.ai/v1", "mistral-small-latest"),
            Provider::Ollama => ("http://127.0.0.1:11434/v1", "llama3.2"),
            Provider::FreeLlmApi => ("http://127.0.0.1:31415/v1", ""),
            Provider::Custom => ("http://127.0.0.1:8000/v1", ""),
        };
        Self {
            base_url: base_url.into(),
            model: model.into(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Message {
    pub id: String,
    pub role: MessageRole,
    pub text: String,
    pub provider: Option<Provider>,
    pub model: Option<String>,
    pub error: Option<String>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Attachment {
    pub name: String,
    pub path: String,
    pub mime_type: String,
    pub size_bytes: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageRole {
    User,
    Assistant,
}

impl Message {
    pub fn new(role: MessageRole, text: String) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            role,
            text,
            provider: None,
            model: None,
            error: None,
            attachments: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Chat {
    pub id: String,
    pub title: String,
    pub provider: Provider,
    pub model: String,
    pub messages: Vec<Message>,
    pub updated_at: i64,
}

impl Chat {
    pub fn new(provider: Provider, model: String) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            title: "New chat".into(),
            provider,
            model,
            messages: Vec::new(),
            updated_at: chrono::Utc::now().timestamp(),
        }
    }

    pub fn touch(&mut self) {
        self.updated_at = chrono::Utc::now().timestamp();
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AppData {
    pub chats: Vec<Chat>,
    pub configs: HashMap<Provider, ProviderConfig>,
    pub default_provider: Provider,
}

impl Default for AppData {
    fn default() -> Self {
        let configs = Provider::ALL
            .into_iter()
            .map(|provider| (provider, ProviderConfig::default_for(provider)))
            .collect();
        Self {
            chats: Vec::new(),
            configs,
            default_provider: Provider::Ollama,
        }
    }
}
