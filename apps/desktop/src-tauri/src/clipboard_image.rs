use base64::{Engine, engine::general_purpose::STANDARD};
use client_native::{ClipboardImage, NativeError, NativeErrorCode};
use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};
use tauri_plugin_clipboard_manager::ClipboardExt;

const MAX_BYTES: usize = 7 * 1024 * 1024;
const MAX_PIXELS: u64 = 16_000_000;

fn encode_image(image: &tauri::image::Image<'_>) -> Result<ClipboardImage, NativeError> {
    let invalid = || NativeError {
        code: NativeErrorCode::InvalidValue,
        message: "invalid or oversized clipboard image".into(),
    };
    let (width, height) = (image.width(), image.height());
    let pixels = u64::from(width) * u64::from(height);
    if !(1..=MAX_PIXELS).contains(&pixels) || image.rgba().len() != pixels as usize * 4 {
        return Err(invalid());
    }
    // An incompressible bitmap must not produce a large IPC payload.
    let mut buffer = vec![0; MAX_BYTES];
    let mut output = buffer.as_mut_slice();
    PngEncoder::new(&mut output)
        .write_image(image.rgba(), width, height, ExtendedColorType::Rgba8)
        .map_err(|_| invalid())?;
    let length = MAX_BYTES - output.len();
    Ok(ClipboardImage {
        png_base64: STANDARD.encode(&buffer[..length]),
    })
}

fn check_caller(webview: &tauri::Webview) -> Result<(), NativeError> {
    super::ensure_main_webview(webview.label())?;
    if !webview.window().is_focused().unwrap_or(false) {
        return Err(NativeError {
            code: NativeErrorCode::CapabilityDenied,
            message: "clipboard requires the active main window".into(),
        });
    }
    Ok(())
}

/// Only the foreground packaged UI can request a bitmap. Do not expose
/// clipboard plugin permissions, clipboard text or arbitrary local file reads.
#[tauri::command]
pub(crate) async fn read_terminal_clipboard_image(
    webview: tauri::Webview,
    app: tauri::AppHandle,
) -> Result<Option<ClipboardImage>, NativeError> {
    check_caller(&webview)?;
    // Reading the Linux clipboard can wait on its owner, including our WebView.
    let image = tauri::async_runtime::spawn_blocking(move || {
        let Ok(image) = app.clipboard().read_image() else {
            return Ok(None);
        };
        encode_image(&image).map(Some)
    })
    .await
    .map_err(|_| NativeError {
        code: NativeErrorCode::ClipboardUnavailable,
        message: "clipboard image unavailable".into(),
    })??;
    check_caller(&webview)?;
    Ok(image)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::image::Image;

    #[test]
    fn round_trips_clipboard_rgba_as_png() {
        let rgba = vec![21, 33, 45, 255, 1, 2, 3, 55];
        let encoded = encode_image(&Image::new(&rgba, 2, 1)).unwrap();
        let png = STANDARD.decode(encoded.png_base64).unwrap();
        let pixels = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
            .unwrap()
            .into_rgba8();
        assert_eq!(pixels.dimensions(), (2, 1));
        assert_eq!(pixels.into_raw(), rgba);
    }

    #[test]
    fn rejects_invalid_dimensions_and_buffer_sizes_before_encoding() {
        for (width, height) in [(0, 0), (1, 2), (4000, 4001), (u32::MAX, u32::MAX)] {
            let image = Image::new(&[0; 4], width, height);
            assert_eq!(
                encode_image(&image).unwrap_err().code,
                NativeErrorCode::InvalidValue
            );
        }
    }
}
