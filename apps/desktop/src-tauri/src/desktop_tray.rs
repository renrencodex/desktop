use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use tauri::{
    Manager,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_opener::OpenerExt;

use super::{
    DesktopLifecycleState, NativeOperation,
    ui_monitor::{Event, Monitor},
};

const TRAY_ID: &str = "renrencodex-main";
const OPEN_MENU_ID: &str = "tray-open-main";
const EXIT_MENU_ID: &str = "tray-exit-app";
const RELOAD_MENU_ID: &str = "tray-reload-main";
const EMERGENCY_EXIT_MENU_ID: &str = "tray-emergency-exit";
const LOGS_MENU_ID: &str = "tray-open-diagnostics";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Recovery {
    Reload,
    Exit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MenuAction {
    Open,
    Exit,
    Recover(Recovery),
    Logs,
}

fn menu_action(id: &str) -> Option<MenuAction> {
    match id {
        OPEN_MENU_ID => Some(MenuAction::Open),
        EXIT_MENU_ID => Some(MenuAction::Exit),
        RELOAD_MENU_ID => Some(MenuAction::Recover(Recovery::Reload)),
        EMERGENCY_EXIT_MENU_ID => Some(MenuAction::Recover(Recovery::Exit)),
        LOGS_MENU_ID => Some(MenuAction::Logs),
        _ => None,
    }
}

// Keep these dialogs native. The Tauri dialog plugin replaces the synchronous
// window.confirm in every WebView, including ones without dialog permissions.
fn show_dialog(
    app: &tauri::AppHandle,
    dialog: AsyncMessageDialog,
    on_result: impl FnOnce(MessageDialogResult) + Send + 'static,
) {
    // Create the platform dialog on the UI thread, then await the choice off it.
    let _ = app.run_on_main_thread(move || {
        let result = dialog.set_level(MessageLevel::Warning).show();
        tauri::async_runtime::spawn(async move { on_result(result.await) });
    });
}

fn warning(app: &tauri::AppHandle, message: &str) {
    show_dialog(
        app,
        AsyncMessageDialog::new()
            .set_title("人人Codex")
            .set_description(message),
        |_| {},
    );
}

fn confirmed(result: MessageDialogResult, action: &str) -> bool {
    match result {
        // GTK returns the standard response code even for custom buttons.
        MessageDialogResult::Ok => true,
        MessageDialogResult::Custom(label) => label == action,
        _ => false,
    }
}

fn request_recovery(app: &tauri::AppHandle, recovery: Recovery) {
    // Native-only: the main WebView may be unable to answer or report unsaved changes.
    let lifecycle = app.state::<DesktopLifecycleState>();
    let guard = match lifecycle.begin(NativeOperation::Recovering) {
        Ok(guard) => guard,
        Err(NativeOperation::Installing) => {
            warning(app, "正在安装更新，暂时无法重新加载界面或退出应用。");
            return;
        }
        Err(_) => return,
    };
    // Do not replay an old, unanswered tray exit on the freshly loaded page.
    lifecycle.take_exit();
    let (action, message) = match recovery {
        Recovery::Reload => (
            "重新加载界面",
            "重新加载界面可能丢失未保存的修改，并中断正在进行的操作。确定重新加载吗？",
        ),
        Recovery::Exit => (
            "应急退出",
            "应急退出将直接关闭人人Codex，未保存的修改可能丢失。确定退出吗？",
        ),
    };
    let handle = app.clone();
    let dialog = AsyncMessageDialog::new()
        .set_title(format!("人人Codex · {action}"))
        .set_description(message)
        .set_buttons(MessageButtons::OkCancelCustom(action.into(), "取消".into()));
    show_dialog(app, dialog, move |result| {
        if !confirmed(result, action) {
            return;
        }
        let monitor = handle.state::<Monitor>();
        match recovery {
            Recovery::Reload => {
                monitor.record(Event::Reload);
                super::restore_main_window(&handle);
                if !handle
                    .get_webview("main")
                    .is_some_and(|view| view.reload().is_ok())
                {
                    warning(&handle, "无法重新加载界面，请尝试从托盘菜单应急退出。");
                }
            }
            Recovery::Exit => {
                monitor.record(Event::EmergencyExit);
                guard.exit(&handle);
            }
        }
    });
}

fn open_logs(app: &tauri::AppHandle) {
    let opened = app.path().app_log_dir().is_ok_and(|path| {
        std::fs::create_dir_all(&path).is_ok()
            && path
                .to_str()
                .is_some_and(|directory| app.opener().open_path(directory, None::<&str>).is_ok())
    });
    if !opened {
        warning(app, "无法打开本地诊断日志目录。");
    }
}

fn is_restore_activation(button: MouseButton, button_state: Option<MouseButtonState>) -> bool {
    button == MouseButton::Left && button_state.is_none_or(|state| state == MouseButtonState::Up)
}

fn should_restore(event: &TrayIconEvent) -> bool {
    match event {
        TrayIconEvent::Click {
            button,
            button_state,
            ..
        } => is_restore_activation(*button, Some(*button_state)),
        TrayIconEvent::DoubleClick { button, .. } => is_restore_activation(*button, None),
        _ => false,
    }
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, OPEN_MENU_ID, "打开人人Codex", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let exit = MenuItem::with_id(app, EXIT_MENU_ID, "退出", true, None::<&str>)?;
    let reload = MenuItem::with_id(app, RELOAD_MENU_ID, "重新加载界面…", true, None::<&str>)?;
    let emergency_exit =
        MenuItem::with_id(app, EMERGENCY_EXIT_MENU_ID, "应急退出…", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, LOGS_MENU_ID, "打开诊断日志目录", true, None::<&str>)?;
    let recovery = Submenu::with_items(app, "界面恢复", true, &[&reload, &emergency_exit, &logs])?;
    let menu = Menu::with_items(app, &[&open, &recovery, &separator, &exit])?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("人人Codex")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match menu_action(event.id().as_ref()) {
            Some(MenuAction::Open) => super::restore_main_window(app),
            Some(MenuAction::Exit) => super::request_desktop_exit(app),
            Some(MenuAction::Recover(recovery)) => request_recovery(app, recovery),
            Some(MenuAction::Logs) => open_logs(app),
            None => {}
        })
        .on_tray_icon_event(|tray, event| {
            if should_restore(&event) {
                super::restore_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_requires_the_affirmative_button_for_this_action() {
        use MessageDialogResult::*;
        let action = "应急退出";
        assert!(confirmed(Ok, action));
        assert!(confirmed(Custom(action.into()), action));
        for result in [
            Cancel,
            No,
            Yes,
            Custom("取消".into()),
            Custom("重新加载界面".into()),
        ] {
            assert!(!confirmed(result, action));
        }
    }

    #[test]
    fn routes_only_known_tray_menu_items() {
        assert_eq!(menu_action(OPEN_MENU_ID), Some(MenuAction::Open));
        assert_eq!(menu_action(EXIT_MENU_ID), Some(MenuAction::Exit));
        assert_eq!(
            menu_action(RELOAD_MENU_ID),
            Some(MenuAction::Recover(Recovery::Reload))
        );
        assert_eq!(
            menu_action(EMERGENCY_EXIT_MENU_ID),
            Some(MenuAction::Recover(Recovery::Exit))
        );
        assert_eq!(menu_action(LOGS_MENU_ID), Some(MenuAction::Logs));
        assert_eq!(menu_action("another-menu"), None);
    }

    #[test]
    fn restores_only_for_completed_left_clicks_or_double_clicks() {
        assert!(is_restore_activation(
            MouseButton::Left,
            Some(MouseButtonState::Up)
        ));
        assert!(!is_restore_activation(
            MouseButton::Left,
            Some(MouseButtonState::Down)
        ));
        assert!(!is_restore_activation(
            MouseButton::Right,
            Some(MouseButtonState::Up)
        ));
        assert!(is_restore_activation(MouseButton::Left, None));
        assert!(!is_restore_activation(MouseButton::Right, None));
    }
}
