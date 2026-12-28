use reqwest::header::{CONTENT_TYPE, HeaderMap, HeaderValue};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::mpsc::UnboundedSender;
use url::Url;

use crate::model::{Attachment, Provider, ProviderConfig};

#[derive(Clone, Debug)]
pub struct ApiMessage {
    pub role: String,
    pub content: String,
    pub attachments: Vec<Attachment>,
}

#[derive(Clone, Debug)]
pub struct CompletionRequest {
    pub provider: Provider,
    pub config: ProviderConfig,
    pub api_key: Option<String>,
    pub messages: Vec<ApiMessage>,
}

pub async fn discover_models(
    provider: Provider,
    config: ProviderConfig,
    api_key: Option<String>,
) -> Result<Vec<String>, String> {
    validate_endpoint(&config.base_url, api_key.as_deref())?;
    let endpoint = match provider {
        Provider::Claude => join_url(&config.base_url, "v1/models")?,
        Provider::Ollama => join_url(ollama_root(&config.base_url), "api/tags")?,
        _ => join_url(&config.base_url, "models")?,
    };
    let client = client()?;
    let mut request = client.get(endpoint);
    if let Some(key) = api_key.as_deref().filter(|key| !key.is_empty()) {
        request = if provider == Provider::Claude {
            request.header("x-api-key", key)
        } else {
            request.bearer_auth(key)
        };
    }
    if provider == Provider::Claude {
        request = request.header("anthropic-version", "2023-06-01");
    }
    let response = request
        .send()
        .await
        .map_err(|error| format_request_error(&error))?;
    let status = response.status();
    let text = response.text().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        return Err(format_server_error(status.as_u16(), &text));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|error| format!("Could not read the provider's model list: {error}"))?;
    let mut models = if provider == Provider::Ollama {
        value["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| item["name"].as_str().map(str::to_owned))
            .collect::<Vec<_>>()
    } else {
        value["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| item["id"].as_str().map(str::to_owned))
            .collect::<Vec<_>>()
    };
    models.sort();
    models.dedup();
    if models.is_empty() {
        return Err("The provider returned no models. Enter a model ID in the chat header.".into());
    }
    Ok(models)
}

pub async fn stream_completion(
    request: CompletionRequest,
    output: UnboundedSender<String>,
) -> Result<(), String> {
    validate_endpoint(&request.config.base_url, request.api_key.as_deref())?;
    if request.config.model.trim().is_empty() {
        return Err("Enter a model ID or discover models first.".into());
    }
    if request.provider.uses_key()
        && request
            .api_key
            .as_deref()
            .is_none_or(|key| key.trim().is_empty())
    {
        return Err(format!(
            "No {} API key is saved. Open Provider settings and save the key.",
            request.provider.label()
        ));
    }
    if request.messages.is_empty() {
        return Err("Add a message before sending.".into());
    }
    let messages = prepare_messages(&request.messages, request.provider).await?;
    match request.provider {
        Provider::Claude => stream_claude(request, messages, output).await,
        _ => stream_openai_compatible(request, messages, output).await,
    }
}

#[derive(Serialize)]
struct OpenAiBody<'a> {
    model: &'a str,
    messages: Vec<Value>,
    stream: bool,
}

async fn stream_openai_compatible(
    request: CompletionRequest,
    messages: Vec<Value>,
    output: UnboundedSender<String>,
) -> Result<(), String> {
    let endpoint = join_url(&request.config.base_url, "chat/completions")?;
    let client = client()?;
    let body = OpenAiBody {
        model: request.config.model.trim(),
        messages,
        stream: true,
    };
    let mut builder = client
        .post(endpoint)
        .header(CONTENT_TYPE, "application/json")
        .json(&body);
    if let Some(key) = request
        .api_key
        .as_deref()
        .filter(|key| !key.trim().is_empty())
    {
        builder = builder.bearer_auth(key);
    }
    let response = builder
        .send()
        .await
        .map_err(|error| format_request_error(&error))?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(format_server_error(status.as_u16(), &text));
    }
    consume_sse(response, Provider::OpenAi, output).await
}

#[derive(Serialize)]
struct ClaudeBody<'a> {
    model: &'a str,
    max_tokens: u32,
    messages: Vec<Value>,
    stream: bool,
}

async fn stream_claude(
    request: CompletionRequest,
    messages: Vec<Value>,
    output: UnboundedSender<String>,
) -> Result<(), String> {
    let endpoint = join_url(&request.config.base_url, "v1/messages")?;
    let key = request.api_key.as_deref().ok_or_else(|| {
        "No Claude API key is saved. Open Provider settings and save it.".to_string()
    })?;
    let body = ClaudeBody {
        model: request.config.model.trim(),
        max_tokens: 4096,
        messages,
        stream: true,
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-api-key",
        HeaderValue::from_str(key)
            .map_err(|_| "The saved Claude key contains invalid header characters.")?,
    );
    headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
    let response = client()?
        .post(endpoint)
        .headers(headers)
        .json(&body)
        .send()
        .await
        .map_err(|error| format_request_error(&error))?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(format_server_error(status.as_u16(), &text));
    }
    consume_sse(response, Provider::Claude, output).await
}

async fn prepare_messages(
    messages: &[ApiMessage],
    provider: Provider,
) -> Result<Vec<Value>, String> {
    let mut prepared = Vec::with_capacity(messages.len());
    for message in messages {
        let mut text = message.content.clone();
        let mut images = Vec::new();
        for attachment in &message.attachments {
            let bytes = tokio::fs::read(&attachment.path).await.map_err(|error| {
                format!("Could not read attached file {}: {error}", attachment.name)
            })?;
            if attachment.mime_type.starts_with("image/") {
                use base64::Engine;
                let data = base64::engine::general_purpose::STANDARD.encode(bytes);
                images.push((attachment.mime_type.clone(), data));
            } else if attachment.mime_type == "application/pdf" {
                let attachment_name = attachment.name.clone();
                let extracted =
                    tokio::task::spawn_blocking(move || pdf_extract::extract_text_from_mem(&bytes))
                        .await
                        .map_err(|error| format!("PDF extraction stopped unexpectedly: {error}"))?
                        .map_err(|error| {
                            format!("Could not extract text from {attachment_name}: {error}")
                        })?;
                if extracted.trim().is_empty() {
                    return Err(format!(
                        "{attachment_name} has no selectable text. This build reads text PDFs; scanned PDFs need OCR."
                    ));
                }
                text.push_str(&format!(
                    "\n\n[PDF attachment: {}]\n{}\n[/PDF attachment]",
                    attachment.name, extracted
                ));
            } else if attachment.mime_type.starts_with("text/") {
                let extracted = String::from_utf8(bytes)
                    .map_err(|_| format!("{} is not valid UTF-8 text.", attachment.name))?;
                text.push_str(&format!(
                    "\n\n[Text attachment: {}]\n{}\n[/Text attachment]",
                    attachment.name, extracted
                ));
            } else {
                return Err(format!(
                    "{} is not a supported image, PDF, or text file.",
                    attachment.name
                ));
            }
        }

        let content = if images.is_empty() {
            Value::String(text)
        } else if provider == Provider::Claude {
            let mut parts = vec![serde_json::json!({"type":"text", "text":text})];
            for (mime_type, data) in images {
                parts.push(serde_json::json!({
                    "type": "image",
                    "source": {"type": "base64", "media_type": mime_type, "data": data}
                }));
            }
            Value::Array(parts)
        } else {
            let mut parts = vec![serde_json::json!({"type":"text", "text":text})];
            for (mime_type, data) in images {
                parts.push(serde_json::json!({
                    "type": "image_url",
                    "image_url": {"url": format!("data:{mime_type};base64,{data}")}
                }));
            }
            Value::Array(parts)
        };
        prepared.push(serde_json::json!({"role": message.role, "content": content}));
    }
    Ok(prepared)
}

async fn consume_sse(
    mut response: reqwest::Response,
    provider: Provider,
    output: UnboundedSender<String>,
) -> Result<(), String> {
    let mut pending: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format_request_error(&error))?
    {
        pending.extend_from_slice(&chunk);
        while let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = pending.drain(..=end).collect();
            handle_sse_line(&line, provider, &output)?;
        }
    }
    if !pending.is_empty() {
        handle_sse_line(&pending, provider, &output)?;
    }
    Ok(())
}

fn handle_sse_line(
    line: &[u8],
    provider: Provider,
    output: &UnboundedSender<String>,
) -> Result<(), String> {
    let line = std::str::from_utf8(line)
        .map_err(|_| "The provider sent invalid UTF-8 in its response stream.".to_string())?
        .trim();
    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
        return Ok(());
    };
    if data.is_empty() || data == "[DONE]" {
        return Ok(());
    }
    let value: Value = serde_json::from_str(data)
        .map_err(|error| format!("Could not parse a streamed model response: {error}"))?;
    if let Some(message) = value.pointer("/error/message").and_then(Value::as_str) {
        return Err(message.to_owned());
    }
    let text = match provider {
        Provider::Claude => {
            if value["type"] == "content_block_delta" && value["delta"]["type"] == "text_delta" {
                value["delta"]["text"].as_str()
            } else {
                None
            }
        }
        _ => value["choices"][0]["delta"]["content"].as_str(),
    };
    if let Some(text) = text.filter(|text| !text.is_empty()) {
        let _ = output.send(text.to_owned());
    }
    Ok(())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|error| error.to_string())
}

fn validate_endpoint(base: &str, api_key: Option<&str>) -> Result<(), String> {
    let parsed =
        Url::parse(base.trim()).map_err(|_| "Enter a valid provider base URL.".to_string())?;
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && local) {
        return Err(
            "Provider keys are sent only to HTTPS URLs or a local localhost endpoint.".into(),
        );
    }
    if !local && api_key.is_some_and(|key| key.trim().is_empty()) {
        return Err("Save an API key for this provider before sending.".into());
    }
    Ok(())
}

fn join_url(base: &str, path: &str) -> Result<String, String> {
    let mut url =
        Url::parse(base.trim()).map_err(|_| "Enter a valid provider base URL.".to_string())?;
    let prefix = url.path().trim_end_matches('/');
    let suffix = path.trim_start_matches('/');
    url.set_path(&format!("{prefix}/{suffix}"));
    Ok(url.to_string())
}

fn ollama_root(base: &str) -> &str {
    base.trim_end_matches('/')
        .strip_suffix("/v1")
        .unwrap_or(base)
}

fn format_request_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "The provider took too long to respond. Check the model server and try again.".into()
    } else if error.is_connect() {
        "Could not connect to the provider. Check that it is running and the base URL is correct."
            .into()
    } else {
        error.to_string()
    }
}

fn format_server_error(status: u16, body: &str) -> String {
    let detail = serde_json::from_str::<Value>(body).ok().and_then(|value| {
        value
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| value["message"].as_str().map(str::to_owned))
            .or_else(|| value["error"].as_str().map(str::to_owned))
    });
    match detail.filter(|message| !message.trim().is_empty()) {
        Some(detail) => format!("Provider returned HTTP {status}: {detail}"),
        None => format!("Provider returned HTTP {status}. Check its model, key, and endpoint."),
    }
}
