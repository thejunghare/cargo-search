# Cargo Chat · Rust

A standalone native desktop chat client in Rust. It lives beside Cargo's Electron app and does not import or depend on the Electron runtime.

## Run it

```sh
cd rust-chat-desktop
cargo run
```

Build a double-clickable macOS app bundle:

```sh
./scripts/bundle-macos.sh
open "target/Cargo Chat Rust.app"
```

## Current features

- Native desktop window and chat UI, written in Rust with egui.
- Multiple local chats with separate provider and model selection per chat.
- Streaming responses, retry using the current selected model, chat search, and local history.
- OpenAI-compatible endpoints: OpenAI, Gemini, OpenRouter, Groq, Mistral, Ollama, FreeLLMAPI, and custom endpoints.
- Claude's Messages API.
- Model discovery for providers that expose a model list.
- Image attachments for vision-capable models, plus UTF-8 text files and text-based PDFs.
- API keys stored with the operating system credential store; chat history and endpoint settings stored in the app's local data folder.
- Provider key is sent only to HTTPS endpoints or a local `localhost` endpoint.

Scanned PDFs need OCR and are reported clearly. Browser-tab attachment/actions and Read & Learn import are not connected to this standalone app.
