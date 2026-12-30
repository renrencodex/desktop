use std::{
    fs::{self, OpenOptions},
    io::{self, Cursor, Write},
    path::Path,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use client_native::{
    InvitationPosterAction, InvitationPosterRequest, NativeError, NativeErrorCode,
};
use image::{ImageFormat, ImageReader, Limits, RgbaImage};
use tauri::Manager;
use tauri_plugin_clipboard_manager::ClipboardExt;

const WIDTH: u32 = 1080;
const HEIGHT: u32 = 1920;
const MAX_BASE64_BYTES: usize = 12 * 1024 * 1024;

fn invalid_poster() -> NativeError {
    NativeError {
        code: NativeErrorCode::InvalidValue,
        message: "invalid invitation poster".into(),
    }
}

fn decode_poster(data: &str) -> Result<(Vec<u8>, RgbaImage), NativeError> {
    if data.is_empty() || data.len() > MAX_BASE64_BYTES {
        return Err(invalid_poster());
    }
    let png = STANDARD.decode(data).map_err(|_| invalid_poster())?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(WIDTH);
    limits.max_image_height = Some(HEIGHT);
    limits.max_alloc = Some(32 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(&png), ImageFormat::Png);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| invalid_poster())?;
    if image.width() != WIDTH || image.height() != HEIGHT {
        return Err(invalid_poster());
    }
    Ok((png, image.into_rgba8()))
}

fn save_poster(directory: &Path, png: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    for index in 0..1000 {
        let name = if index == 0 {
            "人人Codex-邀请海报.png".to_owned()
        } else {
            format!("人人Codex-邀请海报 ({index}).png")
        };
        let path = directory.join(name);
        let mut file = match options.open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        if let Err(e) = file.write_all(png).and_then(|()| file.sync_all()) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(e);
        }
        return Ok(());
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

#[tauri::command]
pub(crate) async fn export_invitation_poster(
    webview: tauri::Webview,
    app: tauri::AppHandle,
    request: InvitationPosterRequest,
) -> Result<(), NativeError> {
    super::ensure_main_webview(webview.label())?;
    let failure = match request.action {
        InvitationPosterAction::Copy => NativeError {
            code: NativeErrorCode::ClipboardUnavailable,
            message: "cannot copy invitation poster".into(),
        },
        InvitationPosterAction::Save => NativeError {
            code: NativeErrorCode::DownloadSaveUnavailable,
            message: "cannot save invitation poster".into(),
        },
    };
    let task_failure = failure.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (png, image) = decode_poster(&request.png_base64)?;
        match request.action {
            InvitationPosterAction::Copy => app
                .clipboard()
                .write_image(&tauri::image::Image::new_owned(
                    image.into_raw(),
                    WIDTH,
                    HEIGHT,
                ))
                .map_err(|_| failure),
            InvitationPosterAction::Save => {
                let directory = app.path().download_dir().map_err(|_| failure.clone())?;
                save_poster(&directory, &png).map_err(|_| failure)
            }
        }
    })
    .await
    .map_err(|_| task_failure)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut data = Cursor::new(Vec::new());
        RgbaImage::new(width, height)
            .write_to(&mut data, ImageFormat::Png)
            .unwrap();
        data.into_inner()
    }

    #[test]
    fn only_valid_bounded_portrait_pngs_are_accepted() {
        for bad in [
            String::new(),
            "!".into(),
            STANDARD.encode(b"not an image"),
            "A".repeat(MAX_BASE64_BYTES + 1),
            STANDARD.encode(png(1, 1)),
            STANDARD.encode(png(WIDTH + 1, 1)),
        ] {
            assert_eq!(
                decode_poster(&bad).unwrap_err().code,
                NativeErrorCode::InvalidValue
            );
        }
        let bytes = png(WIDTH, HEIGHT);
        let (saved, image) = decode_poster(&STANDARD.encode(&bytes)).unwrap();
        assert_eq!(saved, bytes);
        assert_eq!(image.dimensions(), (WIDTH, HEIGHT));
    }

    #[test]
    fn saving_twice_preserves_the_first_file() {
        let dir = std::env::temp_dir().join(format!(
            "rr-invitation-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        save_poster(&dir, b"first").unwrap();
        save_poster(&dir, b"next").unwrap();
        assert_eq!(
            fs::read(dir.join("人人Codex-邀请海报.png")).unwrap(),
            b"first"
        );
        assert_eq!(
            fs::read(dir.join("人人Codex-邀请海报 (1).png")).unwrap(),
            b"next"
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
