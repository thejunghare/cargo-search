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
        let ink = Color32::from_rgb(26, 26, 27);
        let faint = Color32::from_rgb(243, 243, 243);
        let line = Color32::from_rgb(224, 224, 226);
        let accent = Color32::from_rgb(190, 25, 49);
        visuals.panel_fill = Color32::WHITE;
        visuals.window_fill = Color32::WHITE;
        visuals.extreme_bg_color = Color32::WHITE;
        visuals.faint_bg_color = faint;
        visuals.selection.bg_fill = Color32::from_rgb(248, 232, 234);
        visuals.selection.stroke.color = accent;
        visuals.widgets.noninteractive.fg_stroke.color = ink;
        visuals.widgets.noninteractive.bg_fill = Color32::WHITE;
        visuals.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0, line);
        visuals.widgets.inactive.fg_stroke.color = ink;
        visuals.widgets.inactive.weak_bg_fill = Color32::TRANSPARENT;
        visuals.widgets.inactive.bg_stroke = egui::Stroke::NONE;
        visuals.widgets.inactive.corner_radius = egui::CornerRadius::same(9);
        visuals.widgets.hovered.fg_stroke.color = ink;
        visuals.widgets.hovered.weak_bg_fill = faint;
        visuals.widgets.hovered.bg_stroke = egui::Stroke::NONE;
        visuals.widgets.hovered.corner_radius = egui::CornerRadius::same(9);
        visuals.widgets.active.fg_stroke.color = ink;
        visuals.widgets.active.weak_bg_fill = Color32::from_rgb(234, 234, 234);
        visuals.widgets.active.bg_stroke = egui::Stroke::NONE;
        visuals.widgets.active.corner_radius = egui::CornerRadius::same(9);
        visuals.widgets.open.fg_stroke.color = ink;
        visuals.widgets.open.weak_bg_fill = faint;
        visuals.widgets.open.bg_stroke = egui::Stroke::new(1.0, line);
        visuals.widgets.open.corner_radius = egui::CornerRadius::same(9);
        cc.egui_ctx.set_visuals(visuals);
        let mut style = (*cc.egui_ctx.style_of(egui::Theme::Light)).clone();
        style.spacing.item_spacing = egui::vec2(8.0, 6.0);
        style.spacing.button_padding = egui::vec2(10.0, 4.0);
        cc.egui_ctx.set_style_of(egui::Theme::Light, style);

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
            .frame(
                egui::Frame::new()
                    .fill(Color32::from_rgb(244, 244, 243))
                    .inner_margin(egui::Margin::same(16)),
            )
            .resizable(true)
            .default_size(252.0)
            .size_range(220.0..=360.0)
            .show(ui, |ui| {
                ui.label(RichText::new("Cargo").size(18.0).strong());
                ui.add_space(16.0);
                if ui
                    .add_sized(
                        [ui.available_width(), 32.0],
                        egui::Button::new(RichText::new("＋   New chat").size(13.0)).frame(false),
                    )
                    .clicked()
                {
                    self.new_chat();
                }
                ui.add_space(8.0);
                ui.add_sized(
                    [ui.available_width(), 32.0],
                    TextEdit::singleline(&mut self.search)
                        .hint_text("Search chats")
                        .margin(egui::vec2(10.0, 6.0)),
                );
                ui.add_space(16.0);
                ui.label(
                    RichText::new("Chats")
                        .size(12.0)
                        .color(Color32::from_gray(105)),
                );
                ui.add_space(6.0);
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
                        let row_width = ui.available_width();
                        ui.horizontal(|ui| {
                            let text_width = (row_width - 36.0).max(120.0);
                            if ui
                                .add_sized(
                                    [text_width, 32.0],
                                    egui::Button::selectable(
                                        selected,
                                        RichText::new(title).size(13.0),
                                    ),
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
                                    egui::Button::new("")
                                        .frame(false)
                                        .min_size([28.0, 28.0].into()),
                                )
                                .on_hover_text(if is_running {
                                    "Wait for the response to finish"
                                } else {
                                    "Delete this chat"
                                });
                            let icon = delete.rect.shrink(9.0);
                            let icon_color = if delete.hovered() {
                                Color32::from_rgb(26, 26, 27)
                            } else {
                                Color32::from_rgb(106, 106, 110)
                            };
                            let stroke = egui::Stroke::new(1.25, icon_color);
                            let painter = ui.painter();
                            painter.line_segment(
                                [
                                    egui::pos2(icon.left() + 1.0, icon.top() + 3.0),
                                    egui::pos2(icon.right() - 1.0, icon.top() + 3.0),
                                ],
                                stroke,
                            );
                            painter.line_segment(
                                [
                                    egui::pos2(icon.center().x - 2.0, icon.top() + 1.0),
                                    egui::pos2(icon.center().x + 2.0, icon.top() + 1.0),
                                ],
                                stroke,
                            );
                            painter.line_segment(
                                [
                                    egui::pos2(icon.left() + 2.0, icon.top() + 4.0),
                                    egui::pos2(icon.left() + 3.0, icon.bottom() - 1.0),
                                ],
                                stroke,
                            );
                            painter.line_segment(
                                [
                                    egui::pos2(icon.right() - 2.0, icon.top() + 4.0),
                                    egui::pos2(icon.right() - 3.0, icon.bottom() - 1.0),
                                ],
                                stroke,
                            );
                            painter.line_segment(
                                [
                                    egui::pos2(icon.left() + 3.0, icon.bottom() - 1.0),
                                    egui::pos2(icon.right() - 3.0, icon.bottom() - 1.0),
                                ],
                                stroke,
                            );
                            if delete.clicked() {
                                self.pending_delete = Some(id.clone());
                            }
                        });
                    }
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

        let available = ui.available_size();
        let content_width = available.x.min(760.0);
        let side_space = ((available.x - content_width) * 0.5).max(0.0);
        ui.horizontal(|ui| {
            ui.add_space(side_space);
            ui.allocate_ui_with_layout(
                egui::vec2(content_width, available.y),
                egui::Layout::top_down(egui::Align::Min),
                |ui| {
                    ui.add_space(12.0);
                    ui.horizontal(|ui| {
                        ui.label(RichText::new(&title).size(16.0).strong());
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let provider = self
                                .data
                                .chats
                                .iter()
                                .find(|chat| chat.id == chat_id)
                                .map(|chat| chat.provider)
                                .unwrap_or(self.data.default_provider);
                            if ui.add(egui::Button::new("Settings").frame(false)).clicked() {
                                self.open_settings(provider);
                            }
                            self.show_route_controls(ui, chat_id, running);
                        });
                    });
                    ui.add_space(8.0);
                    ui.separator();

                    let mut retry = false;
                    let composer_height = 156.0;
                    let message_height = (ui.available_height() - composer_height).max(120.0);
                    ui.allocate_ui_with_layout(
                        egui::vec2(content_width, message_height),
                        egui::Layout::top_down(egui::Align::Min),
                        |ui| {
                            ScrollArea::vertical()
                                .id_salt(("messages", chat_id))
                                .auto_shrink([false, false])
                                .stick_to_bottom(true)
                                .show(ui, |ui| {
                                    for (index, message) in messages.iter().enumerate() {
                                        let assistant = message.role == MessageRole::Assistant;
                                        let mut marker_rect = egui::Rect::NOTHING;
                                        let mut row_bottom = 0.0;
                                        ui.horizontal_top(|ui| {
                                            let (rect, _) = ui.allocate_exact_size(
                                                egui::vec2(16.0, 18.0),
                                                egui::Sense::hover(),
                                            );
                                            marker_rect = rect;
                                            ui.add_space(4.0);
                                            let frame = if assistant {
                                                egui::Frame::NONE
                                            } else {
                                                egui::Frame::new()
                                                    .fill(Color32::from_rgb(243, 243, 243))
                                                    .corner_radius(12)
                                                    .inner_margin(egui::Margin::same(10))
                                            };
                                            let shown = frame.show(ui, |ui| {
                                                ui.set_max_width(ui.available_width());
                                                retry |= render_message(
                                                    ui,
                                                    message,
                                                    running && index + 1 == messages.len(),
                                                    index + 1 == messages.len(),
                                                );
                                            });
                                            row_bottom = shown.response.rect.bottom();
                                        });
                                        let center = egui::pos2(
                                            marker_rect.center().x,
                                            marker_rect.top() + 8.0,
                                        );
                                        let line_end = if index + 1 < messages.len() {
                                            row_bottom + 28.0
                                        } else {
                                            row_bottom
                                        };
                                        ui.painter().line_segment(
                                            [center, egui::pos2(center.x, line_end)],
                                            egui::Stroke::new(
                                                1.5,
                                                Color32::from_rgb(185, 185, 189),
                                            ),
                                        );
                                        if assistant {
                                            ui.painter().circle_filled(
                                                center,
                                                5.0,
                                                Color32::from_rgb(190, 25, 49),
                                            );
                                        } else {
                                            ui.painter().circle(
                                                center,
                                                5.0,
                                                Color32::WHITE,
                                                egui::Stroke::new(
                                                    2.0,
                                                    Color32::from_rgb(185, 185, 189),
                                                ),
                                            );
                                        }
                                        ui.add_space(20.0);
                                    }
                                });
                        },
                    );
                    if retry {
                        self.retry_last(chat_id);
                    }

                    ui.add_space(8.0);
                    let mut remove_attachment = None;
                    let mut send = false;
                    egui::Frame::new()
                        .fill(Color32::WHITE)
                        .stroke(egui::Stroke::new(1.0, Color32::from_rgb(224, 224, 226)))
                        .corner_radius(14)
                        .inner_margin(egui::Margin::same(8))
                        .show(ui, |ui| {
                            if !self.pending_attachments.is_empty() {
                                ui.horizontal_wrapped(|ui| {
                                    for (index, attachment) in
                                        self.pending_attachments.iter().enumerate()
                                    {
                                        if ui
                                            .small_button(format!(
                                                "{} · {} ×",
                                                attachment_badge(attachment),
                                                attachment.name
                                            ))
                                            .clicked()
                                        {
                                            remove_attachment = Some(index);
                                        }
                                    }
                                });
                                ui.add_space(4.0);
                            }
                            let response = ui.add_sized(
                                [ui.available_width(), 52.0],
                                TextEdit::multiline(&mut self.input)
                                    .frame(egui::Frame::NONE)
                                    .margin(egui::vec2(4.0, 4.0))
                                    .hint_text("Ask")
                                    .desired_rows(2),
                            );
                            if self.focus_composer {
                                response.request_focus();
                                self.focus_composer = false;
                            }
                            let shortcut = response.has_focus()
                                && ui.input(|input| {
                                    input.modifiers.command && input.key_pressed(Key::Enter)
                                });
                            ui.horizontal(|ui| {
                                if ui
                                    .add(
                                        egui::Button::new("＋  Attach")
                                            .frame(false)
                                            .min_size([72.0, 28.0].into()),
                                    )
                                    .clicked()
                                {
                                    self.add_attachments();
                                }
                                ui.with_layout(
                                    egui::Layout::right_to_left(egui::Align::Center),
                                    |ui| {
                                        let send_button = egui::Button::new(
                                            RichText::new("↑").size(16.0).color(Color32::WHITE),
                                        )
                                        .fill(Color32::from_rgb(26, 26, 27))
                                        .stroke(egui::Stroke::NONE)
                                        .corner_radius(9)
                                        .min_size([32.0, 32.0].into());
                                        let clicked =
                                            ui.add_enabled(!running, send_button).clicked();
                                        send = (shortcut || clicked) && !running;
                                    },
                                );
                            });
                        });
                    if let Some(index) = remove_attachment {
                        self.pending_attachments.remove(index);
                    }
                    if send {
                        self.submit();
                    }
                    if self.status != "Choose a provider and model, then start a chat."
                        && self.status != "Response complete."
                        && !self.status.is_empty()
                    {
                        ui.add_space(4.0);
                        ui.label(
                            RichText::new(&self.status)
                                .size(11.0)
                                .color(Color32::from_rgb(106, 106, 110)),
                        );
                    }
                },
            );
        });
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
        let selected_model = if old_model.is_empty() {
            "Choose model".to_owned()
        } else {
            old_model.clone()
        };
        ui.scope(|ui| {
            ui.style_mut().visuals.widgets.inactive.weak_bg_fill = Color32::WHITE;
            ui.style_mut().visuals.widgets.inactive.bg_stroke =
                egui::Stroke::new(1.0, Color32::from_rgb(224, 224, 226));
            ui.style_mut().visuals.widgets.hovered.weak_bg_fill = Color32::from_rgb(243, 243, 243);
            ui.style_mut().visuals.widgets.hovered.bg_stroke =
                egui::Stroke::new(1.0, Color32::from_rgb(210, 210, 212));
            egui::ComboBox::from_id_salt(("chat_model", chat_id))
                .selected_text(format!("{} · {selected_model}", old_provider.label()))
                .width(250.0)
                .show_ui(ui, |ui| {
                    ui.label(
                        RichText::new("Provider")
                            .size(11.0)
                            .color(Color32::from_gray(105)),
                    );
                    for provider in Provider::ALL {
                        ui.selectable_value(&mut provider_choice, provider, provider.label());
                    }
                    ui.separator();
                    ui.label(
                        RichText::new("Model")
                            .size(11.0)
                            .color(Color32::from_gray(105)),
                    );
                    for model in &models {
                        ui.selectable_value(&mut model_choice, model.clone(), model);
                    }
                    ui.add_enabled_ui(!running, |ui| {
                        ui.add_sized(
                            [232.0, 30.0],
                            TextEdit::singleline(&mut model_choice)
                                .hint_text("Enter model ID")
                                .margin(egui::vec2(8.0, 5.0)),
                        );
                        discover = ui
                            .add(egui::Button::new("Discover models").frame(false))
                            .clicked();
                    });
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
                egui::Frame::new()
                    .fill(Color32::from_rgb(243, 243, 243))
                    .corner_radius(10)
                    .inner_margin(egui::Margin::same(12))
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
        egui::Frame::new()
            .fill(Color32::from_rgb(243, 243, 243))
            .corner_radius(10)
            .inner_margin(egui::Margin::same(12))
            .show(ui, |ui| {
                ui.label(RichText::new(code_lines.join("\n")).monospace())
            });
    }
}

fn render_message(ui: &mut egui::Ui, message: &Message, running: bool, is_last: bool) -> bool {
    let assistant = message.role == MessageRole::Assistant;
    let mut retry = false;
    ui.horizontal(|ui| {
        ui.label(
            RichText::new(if assistant { "Cargo" } else { "You" })
                .size(12.0)
                .strong()
                .color(if assistant {
                    Color32::from_rgb(190, 25, 49)
                } else {
                    Color32::from_rgb(106, 106, 110)
                }),
        );
        if assistant {
            if let (Some(provider), Some(model)) = (message.provider, message.model.as_deref()) {
                ui.label(
                    RichText::new(format!("{} · {model}", provider.label()))
                        .size(11.0)
                        .color(Color32::from_rgb(130, 130, 134)),
                );
            }
        }
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if !message.text.is_empty()
                && ui
                    .add(egui::Button::new("Copy").frame(false).small())
                    .clicked()
            {
                ui.ctx().copy_text(message.text.clone());
            }
        });
    });
    ui.add_space(3.0);
    if !message.text.is_empty() {
        render_text(ui, &message.text);
    } else if assistant && running {
        ui.label(RichText::new("Thinking…").color(Color32::from_rgb(106, 106, 110)));
    }
    if !message.attachments.is_empty() {
        ui.add_space(6.0);
        ui.horizontal_wrapped(|ui| {
            for attachment in &message.attachments {
                ui.label(
                    RichText::new(format!(
                        "{} · {}",
                        attachment_badge(attachment),
                        attachment.name
                    ))
                    .size(11.0)
                    .color(Color32::from_rgb(106, 106, 110)),
                );
            }
        });
    }
    if let Some(error) = &message.error {
        ui.add_space(6.0);
        ui.colored_label(Color32::from_rgb(155, 58, 49), error);
        if is_last
            && ui
                .add(egui::Button::new("Retry with selected model").frame(false))
                .clicked()
        {
            retry = true;
        }
    }
    retry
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
