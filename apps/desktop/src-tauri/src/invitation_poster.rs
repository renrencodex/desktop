use std::{
    fs::{self, OpenOptions},
    io::{self, Cursor, Write},
    path::Path,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use client_native::{
    InvitationPosterAction, InvitationPosterRequest, NativeError, NativeErrorCode,
};
use image::{DynamicImage, ImageFormat, ImageReader, Limits, imageops::FilterType};
use tauri::Manager;
use tauri_plugin_clipboard_manager::ClipboardExt;

const WIDTH: u32 = 1080;
const HEIGHT: u32 = 1920;
const MAX_BASE64_BYTES: usize = 4_000_000; // 3,000,000 字节的 JPEG 经 Base64 编码后的上限。

fn invalid_poster() -> NativeError {
    NativeError {
        code: NativeErrorCode::InvalidValue,
        message: "invalid invitation poster".into(),
    }
}

fn decode_poster(data: &str) -> Result<(Vec<u8>, DynamicImage), NativeError> {
    if data.is_empty() || data.len() > MAX_BASE64_BYTES {
        return Err(invalid_poster());
    }
    let jpeg = STANDARD.decode(data).map_err(|_| invalid_poster())?;
    if !jpeg.starts_with(&[0xff, 0xd8, 0xff]) || !jpeg.ends_with(&[0xff, 0xd9]) {
        return Err(invalid_poster());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(WIDTH);
    limits.max_image_height = Some(HEIGHT);
    limits.max_alloc = Some(32 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(&jpeg), ImageFormat::Jpeg);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| invalid_poster())?;
    if image.width() != WIDTH || image.height() != HEIGHT {
        return Err(invalid_poster());
    }
    Ok((jpeg, image))
}

fn clipboard_image(image: &DynamicImage) -> tauri::image::Image<'static> {
    let pixels = image
        .resize_exact(720, 1280, FilterType::Triangle)
        .into_rgba8();
    let (width, height) = pixels.dimensions();
    tauri::image::Image::new_owned(pixels.into_raw(), width, height)
}

fn save_poster(directory: &Path, jpeg: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    for index in 0..1000 {
        let name = if index == 0 {
            "人人Codex-邀请海报.jpg".to_owned()
        } else {
            format!("人人Codex-邀请海报 ({index}).jpg")
        };
        let path = directory.join(name);
        let mut file = match options.open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        if let Err(e) = file.write_all(jpeg).and_then(|()| file.sync_all()) {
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
        let (jpeg, image) = decode_poster(&request.jpeg_base64)?;
        match request.action {
            InvitationPosterAction::Copy => app
                .clipboard()
                .write_image(&clipboard_image(&image))
                .map_err(|_| failure),
            InvitationPosterAction::Save => {
                let directory = app.path().download_dir().map_err(|_| failure.clone())?;
                save_poster(&directory, &jpeg).map_err(|_| failure)
            }
        }
    })
    .await
    .map_err(|_| task_failure)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg(width: u32, height: u32) -> Vec<u8> {
        let mut data = Cursor::new(Vec::new());
        image::RgbImage::new(width, height)
            .write_to(&mut data, ImageFormat::Jpeg)
            .unwrap();
        data.into_inner()
    }

    #[test]
    fn only_valid_bounded_portrait_jpegs_are_accepted() {
        let bytes = jpeg(WIDTH, HEIGHT);
        for bad in [
            String::new(),
            "!".into(),
            STANDARD.encode(b"not an image"),
            STANDARD.encode([0xff, 0xd8, 0xff, 0xd9]),
            STANDARD.encode(&bytes[..bytes.len() - 2]),
            "A".repeat(MAX_BASE64_BYTES + 1),
            STANDARD.encode(jpeg(1, 1)),
            STANDARD.encode(jpeg(WIDTH + 1, 1)),
        ] {
            assert_eq!(
                decode_poster(&bad).unwrap_err().code,
                NativeErrorCode::InvalidValue
            );
        }
        let (saved, image) = decode_poster(&STANDARD.encode(&bytes)).unwrap();
        assert_eq!(saved, bytes);
        assert_eq!((image.width(), image.height()), (WIDTH, HEIGHT));
        let clipboard = clipboard_image(&image);
        assert_eq!((clipboard.width(), clipboard.height()), (720, 1280));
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
            fs::read(dir.join("人人Codex-邀请海报.jpg")).unwrap(),
            b"first"
        );
        assert_eq!(
            fs::read(dir.join("人人Codex-邀请海报 (1).jpg")).unwrap(),
            b"next"
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
