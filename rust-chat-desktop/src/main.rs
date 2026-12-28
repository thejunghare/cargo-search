mod app;
mod model;
mod provider;
mod store;

use std::sync::Arc;

fn main() -> eframe::Result {
    let runtime = Arc::new(
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("create async runtime"),
    );
    let store = store::Store::new().expect("find app data directory");
    let data = store.load();
    let native_options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("Cargo Chat · Rust")
            .with_inner_size([1220.0, 800.0])
            .with_min_inner_size([860.0, 560.0]),
        ..Default::default()
    };

    eframe::run_native(
        "Cargo Chat · Rust",
        native_options,
        Box::new(move |cc| Ok(Box::new(app::ChatApp::new(cc, store, data, runtime)))),
    )
}
