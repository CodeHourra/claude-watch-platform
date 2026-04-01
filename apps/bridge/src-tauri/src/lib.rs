//! Claude Watch — Tauri Mac Bridge (HTTP/SSE + tray + dashboard).

mod binaries;
mod bridge_config;
mod commands;
mod cw_pty;
mod cw_routes;
mod cw_socket;
mod discovery;
mod hooks;
mod ingest_gate;
mod ingest_router;
mod pairing;
mod server;
mod sessions;
mod sse;
mod state;

use commands::{
    get_cw_status_cmd, get_hooks_status_cmd, get_ingest_preference_cmd, get_pairing_code,
    get_sessions, get_status, install_cw_cmd, install_hooks_cmd, set_ingest_preference_cmd,
    uninstall_cw_cmd, uninstall_hooks_cmd,
};
use state::BridgeState;
use std::ops::Deref;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{ActivationPolicy, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let bridge = BridgeState::new();
            let b = bridge.clone();
            tauri::async_runtime::spawn(async move {
                match server::bind_first_available(b.clone()).await {
                    Ok((listener, port)) => {
                        let bid = b.inner.read().await.bridge_id;
                        if let Some(handle) = discovery::MdnsHandle::advertise(port, &bid) {
                            if let Ok(mut g) = b.mdns.lock() {
                                *g = Some(handle);
                            }
                        }
                        if let Err(e) = hooks::install_hooks(port) {
                            eprintln!("[bridge] 自动安装 Hooks 失败: {}", e);
                        }
                        if let Err(e) = server::serve(b, listener).await {
                            eprintln!("[bridge] HTTP server stopped: {}", e);
                        }
                    }
                    Err(e) => eprintln!("[bridge] failed to bind port: {}", e),
                }
            });

            let b = bridge.clone();
            tauri::async_runtime::spawn(async move {
                let mut tick = tokio::time::interval(Duration::from_secs(10));
                loop {
                    tick.tick().await;
                    cw_routes::check_cw_heartbeat_timeouts(b.clone()).await;
                }
            });

            app.manage(bridge.clone());

            let show = MenuItem::with_id(app, "show", "打开仪表板", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let copy_pair = MenuItem::with_id(app, "copy_pair", "复制配对码", true, None::<&str>)?;
            let copy_url = MenuItem::with_id(app, "copy_url", "复制状态页 URL…", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let hooks_in = MenuItem::with_id(app, "hooks_in", "安装 Hooks", true, None::<&str>)?;
            let hooks_out = MenuItem::with_id(app, "hooks_out", "卸载 Hooks", true, None::<&str>)?;
            let pref_pty = MenuItem::with_id(app, "pref_pty", "数据源偏好: PTY", true, None::<&str>)?;
            let pref_hooks =
                MenuItem::with_id(app, "pref_hooks", "数据源偏好: Hooks", true, None::<&str>)?;
            let sep3 = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "退出 Bridge", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &show,
                    &sep1,
                    &copy_pair,
                    &copy_url,
                    &sep2,
                    &hooks_in,
                    &hooks_out,
                    &pref_pty,
                    &pref_hooks,
                    &sep3,
                    &quit,
                ],
            )?;

            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or_else(|| tauri::Error::InvalidWindowHandle)?;

            let bridge_tray = bridge.clone();
            TrayIconBuilder::with_id("main-tray")
                .icon(icon)
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(move |app, event| {
                    let id = event.id.as_ref();
                    match id {
                        "show" => {
                            let _ = app.set_activation_policy(ActivationPolicy::Regular);
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        "copy_pair" => {
                            let b = bridge_tray.clone();
                            tauri::async_runtime::spawn(async move {
                                let code = pairing::ensure_pairing_code(b.deref()).await;
                                let _ = arboard::Clipboard::new().and_then(|mut c| c.set_text(code));
                            });
                        }
                        "copy_url" => {
                            let b = bridge_tray.clone();
                            tauri::async_runtime::spawn(async move {
                                let port = b.inner.read().await.bound_port;
                                let url = format!("http://127.0.0.1:{}/status", port);
                                let _ = arboard::Clipboard::new().and_then(|mut c| c.set_text(url));
                            });
                        }
                        "hooks_in" => {
                            let b = bridge_tray.clone();
                            tauri::async_runtime::spawn(async move {
                                let port = b.inner.read().await.bound_port;
                                if let Err(e) = hooks::install_hooks(port) {
                                    eprintln!("[bridge] 安装 Hooks 失败: {}", e);
                                }
                            });
                        }
                        "hooks_out" => {
                            if let Err(e) = hooks::uninstall_hooks() {
                                eprintln!("[bridge] 卸载 Hooks 失败: {}", e);
                            }
                        }
                        "pref_pty" => {
                            let b = bridge_tray.clone();
                            tauri::async_runtime::spawn(async move {
                                if let Err(e) = commands::set_ingest_preference_inner(&b, "pty").await
                                {
                                    eprintln!("[bridge] 设置 ingest 偏好失败: {}", e);
                                }
                            });
                        }
                        "pref_hooks" => {
                            let b = bridge_tray.clone();
                            tauri::async_runtime::spawn(async move {
                                if let Err(e) =
                                    commands::set_ingest_preference_inner(&b, "hooks").await
                                {
                                    eprintln!("[bridge] 设置 ingest 偏好失败: {}", e);
                                }
                            });
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|_tray, _event| {})
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                let _ = window.app_handle().set_activation_policy(ActivationPolicy::Accessory);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            get_sessions,
            get_pairing_code,
            install_hooks_cmd,
            uninstall_hooks_cmd,
            get_hooks_status_cmd,
            get_ingest_preference_cmd,
            set_ingest_preference_cmd,
            install_cw_cmd,
            uninstall_cw_cmd,
            get_cw_status_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
