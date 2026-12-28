use std::collections::{HashMap, HashSet};
use std::sync::{Arc, mpsc};

use eframe::egui::{self, Color32, Key, RichText, ScrollArea, TextEdit};
use tokio::runtime::Runtime;

use crate::model::{AppData, Attachment, Chat, Message, MessageRole, Provider, ProviderConfig};
use crate::provider::{self, ApiMessage, CompletionRequest};
use crate::store::{self, Store};

enum AppEvent {
    Delta {
        chat_id: String,
        message_id: String,
        text: String,
    },
    Finished {
        chat_id: String,
        message_id: String,
        result: Result<(), String>,
    },
    Models {
        provider: Provider,
        result: Result<Vec<String>, String>,
    },
}

pub struct ChatApp {
    data: AppData,
    store: Store,
    runtime: Arc<Runtime>,
    selected_chat: Option<String>,
    focus_composer: bool,
    input: String,
    pending_attachments: Vec<Attachment>,
    search: String,
    tx: mpsc::Sender<AppEvent>,
    rx: mpsc::Receiver<AppEvent>,
    running: HashMap<String, String>,
    discovered_models: HashMap<Provider, Vec<String>>,
    loading_models: HashSet<Provider>,
    settings_open: bool,
    settings_provider: Provider,
    settings_base_url: String,
    settings_model: String,
    settings_key: String,
    settings_has_key: bool,
    settings_notice: String,
    status: String,
    pending_delete: Option<String>,
}

impl ChatApp {
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        store: Store,
        mut data: AppData,
        runtime: Arc<Runtime>,
    ) -> Self {
        let mut visuals = egui::Visuals::light();
        visuals.panel_fill = Color32::from_rgb(250, 249, 246);
        visuals.window_fill = Color32::from_rgb(255, 255, 255);
        visuals.extreme_bg_color = Color32::from_rgb(255, 255, 255);
        visuals.faint_bg_color = Color32::from_rgb(245, 244, 240);
        visuals.selection.bg_fill = Color32::from_rgb(215, 231, 227);
        visuals.selection.stroke.color = Color32::from_rgb(53, 108, 98);
        cc.egui_ctx.set_visuals(visuals);

        for provider in Provider::ALL {
            data.configs
                .entry(provider)
                .or_insert_with(|| ProviderConfig::default_for(provider));
        }
        let selected_chat = data
            .chats
            .iter()
            .max_by_key(|chat| chat.updated_at)
            .map(|chat| chat.id.clone())
            .or_else(|| {
                let provider = data.default_provider;
                let model = data
                    .configs
                    .get(&provider)
                    .map(|config| config.model.clone())
                    .unwrap_or_default();
                let chat = Chat::new(provider, model);
                let id = chat.id.clone();
                data.chats.push(chat);
                Some(id)
            });
        let (tx, rx) = mpsc::channel();
        let settings_provider = data.default_provider;
        let settings = data
            .configs
            .get(&settings_provider)
            .cloned()
            .unwrap_or_else(|| ProviderConfig::default_for(settings_provider));

        Self {
            data,
            store,
            runtime,
            selected_chat,
            focus_composer: true,
            input: String::new(),
            pending_attachments: Vec::new(),
            search: String::new(),
            tx,
            rx,
            running: HashMap::new(),
            discovered_models: HashMap::new(),
            loading_models: HashSet::new(),
            settings_open: false,
            settings_provider,
            settings_base_url: settings.base_url,
            settings_model: settings.model,
            settings_key: String::new(),
            settings_has_key: store::key_is_saved(settings_provider),
            settings_notice: String::new(),
            status: "Choose a provider and model, then start a chat.".into(),
            pending_delete: None,
        }
    }

    fn persist(&mut self) {
        if let Err(error) = self.store.save(&self.data) {
            self.status = format!("Could not save chat history: {error}");
        }
    }

    fn new_chat(&mut self) {
        let provider = self.data.default_provider;
        let model = self
            .data
            .configs
            .get(&provider)
            .map(|config| config.model.clone())
            .unwrap_or_default();
        let chat = Chat::new(provider, model);
        self.selected_chat = Some(chat.id.clone());
        self.data.chats.push(chat);
        self.focus_composer = true;
        self.persist();
    }

    fn delete_chat(&mut self, chat_id: &str) {
        if self.running.contains_key(chat_id) {
            self.status = "Wait for this response to finish before deleting the chat.".into();
            return;
        }
        let was_selected = self.selected_chat.as_deref() == Some(chat_id);
        self.data.chats.retain(|chat| chat.id != chat_id);
        self.pending_delete = None;
        if was_selected {
            self.input.clear();
            self.pending_attachments.clear();
            self.selected_chat = self
                .data
                .chats
                .iter()
                .max_by_key(|chat| chat.updated_at)
                .map(|chat| chat.id.clone());
            if self.selected_chat.is_none() {
                self.new_chat();
                self.status = "Chat deleted. Start a new conversation.".into();
                return;
            }
            self.focus_composer = true;
        }
        self.status = "Chat deleted from this device.".into();
        self.persist();
    }

    fn set_chat_provider(&mut self, chat_id: &str, provider: Provider) {
        let model = self
            .data
            .configs
            .get(&provider)
            .map(|config| config.model.clone())
            .unwrap_or_default();
        if let Some(chat) = self.data.chats.iter_mut().find(|chat| chat.id == chat_id) {
            chat.provider = provider;
            chat.model = model;
            chat.touch();
        }
        self.persist();
    }

    fn update_chat_model(&mut self, chat_id: &str, model: String) {
        if let Some(chat) = self.data.chats.iter_mut().find(|chat| chat.id == chat_id) {
            chat.model = model.clone();
            chat.touch();
            if let Some(config) = self.data.configs.get_mut(&chat.provider) {
                config.model = model;
            }
        }
        self.persist();
    }

    fn submit(&mut self) {
        let text = self.input.trim().to_owned();
        if text.is_empty() && self.pending_attachments.is_empty() {
            return;
        }
        if self.selected_chat.is_none() {
            self.new_chat();
        }
        self.input.clear();
        let attachments = std::mem::take(&mut self.pending_attachments);
        let Some(chat_id) = self.selected_chat.clone() else {
            return;
        };
        let text = if text.is_empty() {
            "Please analyze the attached file.".to_owned()
        } else {
            text
        };
        self.start_turn(&chat_id, Some(text), attachments);
    }

    fn retry_last(&mut self, chat_id: &str) {
        if self.running.contains_key(chat_id) {
            return;
        }
        let Some(chat) = self.data.chats.iter_mut().find(|chat| chat.id == chat_id) else {
            return;
        };
        let retryable = chat.messages.last().is_some_and(|message| {
            message.role == MessageRole::Assistant && message.error.is_some()
        });
        if !retryable {
            return;
        }
        chat.messages.pop();
        self.persist();
        self.start_turn(chat_id, None, Vec::new());
    }

    fn start_turn(
        &mut self,
        chat_id: &str,
        new_user_text: Option<String>,
        attachments: Vec<Attachment>,
    ) {
        if self.running.contains_key(chat_id) {
            return;
        }
        let Some(chat) = self.data.chats.iter_mut().find(|chat| chat.id == chat_id) else {
            return;
        };
        if let Some(text) = new_user_text {
            if chat.title == "New chat" {
                let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
                chat.title = cleaned.chars().take(56).collect();
                if cleaned.chars().count() > 56 {
                    chat.title.push('…');
                }
            }
            let mut user = Message::new(MessageRole::User, text);
            user.attachments = attachments;
            chat.messages.push(user);
        }
        let provider_id = chat.provider;
        let model_id = chat.model.clone();
        let api_messages = chat
            .messages
            .iter()
            .filter(|message| !message.text.trim().is_empty())
            .map(|message| ApiMessage {
                role: match message.role {
                    MessageRole::User => "user",
                    MessageRole::Assistant => "assistant",
                }
                .into(),
                content: message.text.clone(),
                attachments: message.attachments.clone(),
            })
            .collect::<Vec<_>>();
        let mut assistant = Message::new(MessageRole::Assistant, String::new());
        assistant.provider = Some(provider_id);
        assistant.model = Some(model_id.clone());
        let message_id = assistant.id.clone();
        chat.messages.push(assistant);
        chat.touch();
        let config = self
            .data
            .configs
            .get(&provider_id)
            .cloned()
            .unwrap_or_else(|| ProviderConfig::default_for(provider_id));
        let api_key = store::read_key(provider_id);
        self.running.insert(chat_id.to_owned(), message_id.clone());
        self.persist();

        let request = CompletionRequest {
            provider: provider_id,
            config,
            api_key,
            messages: api_messages,
        };
        let chat_key = chat_id.to_owned();
        let message_key = message_id.clone();
        let tx = self.tx.clone();
        self.runtime.spawn(async move {
            let (delta_tx, mut delta_rx) = tokio::sync::mpsc::unbounded_channel();
            let provider_job = tokio::spawn(provider::stream_completion(request, delta_tx));
            while let Some(text) = delta_rx.recv().await {
                if tx
                    .send(AppEvent::Delta {
                        chat_id: chat_key.clone(),
                        message_id: message_key.clone(),
                        text,
                    })
                    .is_err()
                {
                    return;
                }
            }
            let result = match provider_job.await {
                Ok(result) => result,
                Err(error) => Err(format!("Chat request stopped unexpectedly: {error}")),
            };
            let _ = tx.send(AppEvent::Finished {
                chat_id: chat_key,
                message_id: message_key,
                result,
            });
        });
    }

    fn load_models(&mut self, provider: Provider) {
        if self.loading_models.contains(&provider) {
            return;
        }
        let config = self
            .data
            .configs
            .get(&provider)
            .cloned()
            .unwrap_or_else(|| ProviderConfig::default_for(provider));
        let key = store::read_key(provider);
        let tx = self.tx.clone();
        self.loading_models.insert(provider);
        self.status = format!("Loading {} models…", provider.label());
        self.runtime.spawn(async move {
            let result = provider::discover_models(provider, config, key).await;
            let _ = tx.send(AppEvent::Models { provider, result });
        });
    }

    fn add_attachments(&mut self) {
        let Some(paths) = rfd::FileDialog::new()
            .add_filter(
                "Images, PDFs, and text",
                &[
                    "png", "jpg", "jpeg", "gif", "webp", "pdf", "txt", "md", "csv", "json", "log",
                ],
            )
            .pick_files()
        else {
            return;
        };
        for path in paths {
            if self.pending_attachments.len() >= 10 {
                self.status = "Attach up to 10 files to one message.".into();
                break;
            }
            let Some(mime_type) = file_mime(&path) else {
                self.status = format!("{} is not a supported file type.", path.display());
                continue;
            };
            let Ok(metadata) = std::fs::metadata(&path) else {
                self.status = format!("Could not read {}.", path.display());
                continue;
            };
            if metadata.len() > 15 * 1024 * 1024 {
                self.status = format!("{} is larger than 15 MB.", path.display());
                continue;
            }
            let path_string = path.to_string_lossy().to_string();
            if self
                .pending_attachments
                .iter()
                .any(|file| file.path == path_string)
            {
                continue;
            }
            self.pending_attachments.push(Attachment {
                name: path
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_else(|| "attachment".into()),
                path: path_string,
                mime_type: mime_type.into(),
                size_bytes: metadata.len(),
            });
        }
    }

    fn process_events(&mut self, ctx: &egui::Context) {
        while let Ok(event) = self.rx.try_recv() {
            match event {
                AppEvent::Delta {
                    chat_id,
                    message_id,
                    text,
                } => {
                    if let Some(message) = self
                        .data
                        .chats
                        .iter_mut()
                        .find(|chat| chat.id == chat_id)
                        .and_then(|chat| chat.messages.iter_mut().find(|m| m.id == message_id))
                    {
                        message.text.push_str(&text);
                    }
                    ctx.request_repaint();
                }
                AppEvent::Finished {
                    chat_id,
                    message_id,
                    result,
                } => {
                    self.running.remove(&chat_id);
                    if let Some(message) = self
                        .data
                        .chats
                        .iter_mut()
                        .find(|chat| chat.id == chat_id)
                        .and_then(|chat| chat.messages.iter_mut().find(|m| m.id == message_id))
                    {
                        if let Err(error) = result {
                            message.error = Some(error.clone());
                            self.status = error;
                        } else {
                            self.status = "Response complete.".into();
                        }
                    }
                    self.persist();
                    ctx.request_repaint();
                }
                AppEvent::Models { provider, result } => {
                    self.loading_models.remove(&provider);
                    match result {
                        Ok(models) => {
                            if let Some(first) = models.first() {
                                if let Some(config) = self.data.configs.get_mut(&provider) {
                                    if config.model.trim().is_empty() {
                                        config.model = first.clone();
                                    }
                                }
                                if let Some(chat) = self.data.chats.iter_mut().find(|chat| {
                                    Some(chat.id.as_str()) == self.selected_chat.as_deref()
                                        && chat.provider == provider
                                }) {
                                    if chat.model.trim().is_empty() {
                                        chat.model = first.clone();
                                    }
                                }
                            }
                            self.status =
                                format!("Found {} {} models.", models.len(), provider.label());
                            self.discovered_models.insert(provider, models);
                            self.persist();
                        }
                        Err(error) => self.status = error,
                    }
                    if self.settings_provider == provider {
                        self.settings_notice = self.status.clone();
                    }
                    ctx.request_repaint();
                }
            }
        }
    }

    fn show_sidebar(&mut self, ui: &mut egui::Ui) {
        egui::Panel::left("chat_sidebar")
            .resizable(true)
            .default_size(266.0)
            .size_range(220.0..=360.0)
            .show(ui, |ui| {
                ui.add_space(12.0);
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("C")
                            .strong()
                            .size(20.0)
                            .color(Color32::from_rgb(49, 105, 94)),
                    );
                    ui.vertical(|ui| {
                        ui.label(RichText::new("Cargo Chat").strong().size(16.0));
                        ui.label(
                            RichText::new("Native Rust edition")
                                .small()
                                .color(Color32::GRAY),
                        );
                    });
                });
                ui.add_space(14.0);
                if ui
                    .add_sized(
                        [ui.available_width(), 34.0],
                        egui::Button::new("＋   New chat"),
                    )
                    .clicked()
                {
                    self.new_chat();
                }
                ui.add_space(12.0);
                ui.add(TextEdit::singleline(&mut self.search).hint_text("Search chats"));
                ui.add_space(8.0);
                ui.label(
                    RichText::new("RECENT")
                        .small()
                        .strong()
                        .color(Color32::GRAY),
                );
                ui.add_space(4.0);
                let mut chats = self
                    .data
                    .chats
                    .iter()
                    .map(|chat| (chat.id.clone(), chat.title.clone(), chat.updated_at))
                    .collect::<Vec<_>>();
                chats.sort_by_key(|(_, _, updated)| std::cmp::Reverse(*updated));
                let needle = self.search.to_lowercase();
                ScrollArea::vertical().show(ui, |ui| {
                    for (id, title, _) in chats {
                        if !needle.is_empty() && !title.to_lowercase().contains(&needle) {
                            continue;
                        }
                        let selected = self.selected_chat.as_deref() == Some(id.as_str());
                        let is_running = self.running.contains_key(&id);
                        ui.horizontal(|ui| {
                            let text_width = (ui.available_width() - 58.0).max(96.0);
                            if ui
                                .add_sized(
                                    [text_width, 32.0],
                                    egui::Button::selectable(selected, format!("  {title}")),
                                )
                                .clicked()
                            {
                                self.pending_attachments.clear();
                                self.selected_chat = Some(id.clone());
                                self.focus_composer = true;
                            }
                            let delete = ui
                                .add_enabled(
                                    !is_running,
                                    egui::Button::new("Delete").min_size([52.0, 30.0].into()),
                                )
                                .on_hover_text(if is_running {
                                    "Wait for the response to finish"
                                } else {
                                    "Delete this chat"
                                });
                            if delete.clicked() {
                                self.pending_delete = Some(id.clone());
                            }
                        });
                    }
                });
                ui.with_layout(egui::Layout::bottom_up(egui::Align::LEFT), |ui| {
                    ui.label(
                        RichText::new("Chats are stored on this device.")
                            .small()
                            .color(Color32::GRAY),
                    );
                });
            });
    }

    fn show_chat(&mut self, ui: &mut egui::Ui, chat_id: &str) {
        let (title, messages, running) = self
            .data
            .chats
            .iter()
            .find(|chat| chat.id == chat_id)
            .map(|chat| {
                (
                    chat.title.clone(),
                    chat.messages.clone(),
                    self.running.contains_key(chat_id),
                )
            })
            .unwrap_or_else(|| ("New chat".into(), Vec::new(), false));

        ui.add_space(14.0);
        ui.horizontal(|ui| {
            ui.vertical(|ui| {
                ui.label(RichText::new(title).strong().size(20.0));
                ui.label(
                    RichText::new("A separate Rust-native chat workspace")
                        .small()
                        .color(Color32::GRAY),
                );
            });
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.button("⚙ Providers").clicked() {
                    let provider = self
                        .data
                        .chats
                        .iter()
                        .find(|chat| chat.id == chat_id)
                        .map(|chat| chat.provider)
                        .unwrap_or(self.data.default_provider);
                    self.open_settings(provider);
                }
            });
        });
        ui.add_space(12.0);
        self.show_route_controls(ui, chat_id, running);
        ui.separator();

        let mut retry = false;
        let composer_height = 196.0;
        let message_height = (ui.available_height() - composer_height).max(120.0);
        let message_width = ui.available_width();
        ui.allocate_ui_with_layout(
            egui::Vec2::new(message_width, message_height),
            egui::Layout::top_down(egui::Align::Min),
            |ui| {
                ScrollArea::vertical()
                    .auto_shrink([false, false])
                    .stick_to_bottom(true)
                    .show(ui, |ui| {
                        ui.add_space(8.0);
                        if messages.is_empty() {
                            ui.add_space(64.0);
                            ui.vertical_centered(|ui| {
                                ui.label(
                                    RichText::new("What can I help with?").size(28.0).strong(),
                                );
                                ui.add_space(8.0);
                                ui.label("Choose a model above, then send a message.");
                            });
                            ui.add_space(28.0);
                            ui.horizontal_wrapped(|ui| {
                                for idea in [
                                    "Explain a hard idea simply",
                                    "Help me plan a project",
                                    "Summarize a long text",
                                ] {
                                    if ui.button(idea).clicked() {
                                        self.input = idea.to_string();
                                    }
                                }
                            });
                        } else {
                            for (index, message) in messages.iter().enumerate() {
                                ui.add_space(8.0);
                                let assistant = message.role == MessageRole::Assistant;
                                let fill = if assistant {
                                    Color32::from_rgb(255, 255, 255)
                                } else {
                                    Color32::from_rgb(242, 241, 237)
                                };
                                egui::Frame::group(ui.style()).fill(fill).show(ui, |ui| {
                                    ui.set_width(ui.available_width());
                                    ui.horizontal(|ui| {
                                        ui.label(
                                            RichText::new(if assistant { "Cargo" } else { "You" })
                                                .strong()
                                                .color(if assistant {
                                                    Color32::from_rgb(49, 105, 94)
                                                } else {
                                                    Color32::from_rgb(88, 88, 86)
                                                }),
                                        );
                                        if assistant {
                                            if let (Some(provider), Some(model)) =
                                                (message.provider, message.model.as_deref())
                                            {
                                                ui.label(
                                                    RichText::new(format!(
                                                        "{} · {model}",
                                                        provider.label()
                                                    ))
                                                    .small()
                                                    .color(Color32::GRAY),
                                                );
                                            }
                                        }
                                        ui.with_layout(
                                            egui::Layout::right_to_left(egui::Align::Center),
                                            |ui| {
                                                if !message.text.is_empty()
                                                    && ui.small_button("Copy").clicked()
                                                {
                                                    ui.ctx().copy_text(message.text.clone());
                                                }
                                            },
                                        );
                                    });
                                    ui.add_space(4.0);
                                    if !message.text.is_empty() {
                                        render_text(ui, &message.text);
                                    } else if assistant && running && index + 1 == messages.len() {
                                        ui.label(
                                            RichText::new("Thinking…")
                                                .italics()
                                                .color(Color32::GRAY),
                                        );
                                    }
                                    if !message.attachments.is_empty() {
                                        ui.add_space(4.0);
                                        ui.horizontal_wrapped(|ui| {
                                            for attachment in &message.attachments {
                                                ui.label(
                                                    RichText::new(format!(
                                                        "{} · {}",
                                                        attachment_badge(attachment),
                                                        attachment.name
                                                    ))
                                                    .small()
                                                    .color(Color32::from_rgb(82, 101, 97)),
                                                );
                                            }
                                        });
                                    }
                                    if let Some(error) = &message.error {
                                        ui.add_space(6.0);
                                        ui.colored_label(Color32::from_rgb(155, 74, 61), error);
                                        if index + 1 == messages.len()
                                            && ui
                                                .button(
                                                    "Retry this message with the selected model",
                                                )
                                                .clicked()
                                        {
                                            retry = true;
                                        }
                                    }
                                });
                            }
                        }
                        ui.add_space(10.0);
                    });
            },
        );
        if retry {
            self.retry_last(chat_id);
        }

        ui.separator();
        let mut remove_attachment = None;
        if !self.pending_attachments.is_empty() {
            ui.horizontal_wrapped(|ui| {
                for (index, attachment) in self.pending_attachments.iter().enumerate() {
                    if ui
                        .small_button(format!(
                            "{}  {}  ×",
                            attachment_badge(attachment),
                            attachment.name
                        ))
                        .clicked()
                    {
                        remove_attachment = Some(index);
                    }
                }
            });
        }
        if let Some(index) = remove_attachment {
            self.pending_attachments.remove(index);
        }
        ui.horizontal(|ui| {
            if ui.button("＋ Attach").clicked() {
                self.add_attachments();
            }
            let text_width = (ui.available_width() - 102.0).max(180.0);
            let response = ui.add_sized(
                [text_width, 72.0],
                TextEdit::multiline(&mut self.input)
                    .hint_text("Message Cargo Chat…   (⌘/Ctrl + Enter to send)")
                    .desired_rows(3),
            );
            if self.focus_composer {
                response.request_focus();
                self.focus_composer = false;
            }
            let shortcut = response.has_focus()
                && ui.input(|input| input.modifiers.command && input.key_pressed(Key::Enter));
            let clicked = ui
                .add_enabled(
                    !running,
                    egui::Button::new("Send  ↗").min_size([78.0, 38.0].into()),
                )
                .clicked();
            if (shortcut || clicked) && !running {
                self.submit();
            }
        });
        ui.label(RichText::new(&self.status).small().color(Color32::GRAY));
        ui.add_space(8.0);
    }

    fn show_route_controls(&mut self, ui: &mut egui::Ui, chat_id: &str, running: bool) {
        let Some(chat) = self.data.chats.iter().find(|chat| chat.id == chat_id) else {
            return;
        };
        let old_provider = chat.provider;
        let old_model = chat.model.clone();
        let mut provider_choice = old_provider;
        let mut model_choice = old_model.clone();
        let models = self
            .discovered_models
            .get(&old_provider)
            .cloned()
            .unwrap_or_default();
        let mut discover = false;
        ui.horizontal(|ui| {
            ui.label(RichText::new("Answer with").strong());
            egui::ComboBox::from_id_salt(("provider", chat_id))
                .selected_text(old_provider.label())
                .show_ui(ui, |ui| {
                    for provider in Provider::ALL {
                        ui.selectable_value(&mut provider_choice, provider, provider.label());
                    }
                });
            if !models.is_empty() {
                egui::ComboBox::from_id_salt(("model_list", chat_id))
                    .selected_text("Model list")
                    .show_ui(ui, |ui| {
                        for model in &models {
                            ui.selectable_value(&mut model_choice, model.clone(), model);
                        }
                    });
            }
            ui.add_enabled_ui(!running, |ui| {
                ui.add_sized(
                    [240.0, 28.0],
                    TextEdit::singleline(&mut model_choice).hint_text("Model ID"),
                );
                discover = ui.small_button("↻ Models").clicked();
            });
        });
        if provider_choice != old_provider && !running {
            self.set_chat_provider(chat_id, provider_choice);
        } else if model_choice != old_model && !running {
            self.update_chat_model(chat_id, model_choice);
        }
        if discover && !running {
            self.load_models(old_provider);
        }
    }

    fn open_settings(&mut self, provider: Provider) {
        self.settings_provider = provider;
        self.settings_open = true;
        self.sync_settings_fields(provider);
        self.settings_notice.clear();
    }

    fn sync_settings_fields(&mut self, provider: Provider) {
        let config = self
            .data
            .configs
            .get(&provider)
            .cloned()
            .unwrap_or_else(|| ProviderConfig::default_for(provider));
        self.settings_base_url = config.base_url;
        self.settings_model = config.model;
        self.settings_key.clear();
        self.settings_has_key = store::key_is_saved(provider);
    }

    fn show_settings(&mut self, ctx: &egui::Context) {
        if !self.settings_open {
            return;
        }
        let mut open = self.settings_open;
        egui::Window::new("Provider settings")
            .open(&mut open)
            .collapsible(false)
            .resizable(false)
            .default_width(520.0)
            .show(ctx, |ui| {
                ui.label("Provider, endpoint, and model settings are saved locally. API keys go to the operating system credential store.");
                ui.add_space(12.0);
                let previous = self.settings_provider;
                egui::ComboBox::from_id_salt("settings_provider")
                    .selected_text(self.settings_provider.label())
                    .show_ui(ui, |ui| {
                        for provider in Provider::ALL {
                            ui.selectable_value(&mut self.settings_provider, provider, provider.label());
                        }
                    });
                if previous != self.settings_provider {
                    self.sync_settings_fields(self.settings_provider);
                }
                ui.add_space(8.0);
                ui.label("Base URL");
                ui.add(TextEdit::singleline(&mut self.settings_base_url).desired_width(f32::INFINITY));
                ui.label("Default model ID");
                ui.add(TextEdit::singleline(&mut self.settings_model).desired_width(f32::INFINITY));
                if self.settings_provider.uses_key() {
                    ui.add_space(8.0);
                    ui.label("API key");
                    ui.add(
                        TextEdit::singleline(&mut self.settings_key)
                            .password(true)
                            .hint_text(if self.settings_has_key {
                                "Saved securely · enter a new key to replace"
                            } else {
                                "Paste provider API key"
                            })
                            .desired_width(f32::INFINITY),
                    );
                    ui.label(
                        RichText::new(if self.settings_has_key {
                            "A key is saved in the OS credential store."
                        } else {
                            "No key saved yet. Ollama does not need one."
                        })
                        .small()
                        .color(Color32::GRAY),
                    );
                } else {
                    ui.label(RichText::new("Ollama usually uses a local endpoint and does not need an API key.").small().color(Color32::GRAY));
                }
                ui.add_space(12.0);
                ui.horizontal(|ui| {
                    if ui.button("Save settings").clicked() {
                        let provider = self.settings_provider;
                        self.data.configs.insert(
                            provider,
                            ProviderConfig {
                                base_url: self.settings_base_url.trim().to_owned(),
                                model: self.settings_model.trim().to_owned(),
                            },
                        );
                        self.data.default_provider = provider;
                        if !self.settings_key.trim().is_empty() {
                            match store::save_key(provider, &self.settings_key) {
                                Ok(()) => {
                                    self.settings_has_key = true;
                                    self.settings_key.clear();
                                    self.settings_notice = "Provider settings and key saved.".into();
                                }
                                Err(error) => self.settings_notice = format!("Could not save API key: {error}"),
                            }
                        } else {
                            self.settings_notice = "Provider settings saved.".into();
                        }
                        self.persist();
                    }
                    if self.settings_provider.uses_key()
                        && self.settings_has_key
                        && ui.button("Forget saved key").clicked()
                    {
                        match store::remove_key(self.settings_provider) {
                            Ok(()) => {
                                self.settings_has_key = false;
                                self.settings_key.clear();
                                self.settings_notice = "Saved key removed from the OS credential store.".into();
                            }
                            Err(error) => self.settings_notice = format!("Could not remove saved key: {error}"),
                        }
                    }
                    if ui.button("Discover models").clicked() {
                        let provider = self.settings_provider;
                        self.data.configs.insert(
                            provider,
                            ProviderConfig {
                                base_url: self.settings_base_url.trim().to_owned(),
                                model: self.settings_model.trim().to_owned(),
                            },
                        );
                        self.persist();
                        self.load_models(provider);
                    }
                });
                if !self.settings_notice.is_empty() {
                    ui.add_space(6.0);
                    ui.label(RichText::new(&self.settings_notice).small().color(Color32::from_rgb(49, 105, 94)));
                }
            });
        self.settings_open = open;
    }

    fn show_delete_confirmation(&mut self, ctx: &egui::Context) {
        let Some(chat_id) = self.pending_delete.clone() else {
            return;
        };
        let title = self
            .data
            .chats
            .iter()
            .find(|chat| chat.id == chat_id)
            .map(|chat| chat.title.clone())
            .unwrap_or_else(|| "this chat".into());
        let mut open = true;
        let mut confirm = false;
        let mut cancel = false;
        egui::Window::new("Delete chat?")
            .open(&mut open)
            .collapsible(false)
            .resizable(false)
            .show(ctx, |ui| {
                ui.label(format!(
                    "Delete ‘{title}’ from this device? This cannot be undone."
                ));
                ui.add_space(10.0);
                ui.horizontal(|ui| {
                    if ui.button("Cancel").clicked() {
                        cancel = true;
                    }
                    if ui.button("Delete chat").clicked() {
                        confirm = true;
                    }
                });
            });
        if confirm {
            self.delete_chat(&chat_id);
        } else if cancel || !open {
            self.pending_delete = None;
        }
    }
}

impl eframe::App for ChatApp {
    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        self.process_events(&ctx);
        if ctx.input(|input| input.modifiers.command && input.key_pressed(Key::N)) {
            self.new_chat();
        }
        self.show_sidebar(ui);
        egui::CentralPanel::default().show(ui, |ui| {
            if let Some(chat_id) = self.selected_chat.clone() {
                self.show_chat(ui, &chat_id);
            } else {
                ui.vertical_centered(|ui| {
                    ui.add_space(120.0);
                    ui.label(
                        RichText::new("Your chats, in a separate Rust app.")
                            .size(25.0)
                            .strong(),
                    );
                    ui.add_space(8.0);
                    ui.label("Create a chat, choose a provider and model, then start writing.");
                    ui.add_space(16.0);
                    if ui.button("＋   New chat").clicked() {
                        self.new_chat();
                    }
                });
            }
        });
        self.show_settings(&ctx);
        self.show_delete_confirmation(&ctx);
    }
}

fn render_text(ui: &mut egui::Ui, text: &str) {
    let mut in_code = false;
    let mut code_lines = Vec::new();
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            if in_code {
                egui::Frame::group(ui.style())
                    .fill(Color32::from_rgb(246, 246, 244))
                    .show(ui, |ui| {
                        ui.label(RichText::new(code_lines.join("\n")).monospace());
                    });
                code_lines.clear();
                in_code = false;
            } else {
                in_code = true;
            }
            continue;
        }
        if in_code {
            code_lines.push(line.to_owned());
            continue;
        }
        let trimmed = line.trim_start();
        if trimmed.is_empty() {
            ui.add_space(4.0);
        } else if let Some(heading) = trimmed.strip_prefix("### ") {
            ui.label(RichText::new(heading).strong().size(16.0));
        } else if let Some(heading) = trimmed.strip_prefix("## ") {
            ui.label(RichText::new(heading).strong().size(18.0));
        } else if let Some(heading) = trimmed.strip_prefix("# ") {
            ui.label(RichText::new(heading).strong().size(20.0));
        } else if let Some(item) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
        {
            ui.horizontal_top(|ui| {
                ui.label("•");
                ui.label(item);
            });
        } else {
            ui.label(line);
        }
    }
    if in_code {
        egui::Frame::group(ui.style())
            .fill(Color32::from_rgb(246, 246, 244))
            .show(ui, |ui| {
                ui.label(RichText::new(code_lines.join("\n")).monospace())
            });
    }
}

fn file_mime(path: &std::path::Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "pdf" => Some("application/pdf"),
        "txt" | "md" | "csv" | "json" | "log" => Some("text/plain"),
        _ => None,
    }
}

fn attachment_badge(attachment: &Attachment) -> &'static str {
    if attachment.mime_type.starts_with("image/") {
        "Image"
    } else if attachment.mime_type == "application/pdf" {
        "PDF"
    } else {
        "Text"
    }
}
