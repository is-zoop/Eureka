// Win32 layered-window composition follows MeltyCat's native perch (MIT).
use std::{
    io,
    mem::MaybeUninit,
    ptr::{null, null_mut},
};

use windows_sys::Win32::{
    Foundation::{HWND, POINT, SIZE},
    Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, AC_SRC_ALPHA,
        AC_SRC_OVER, BITMAPINFO, BLENDFUNCTION, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
    },
    UI::WindowsAndMessaging::{
        CreateWindowExW, GetWindowLongPtrW, IsWindowVisible, SetWindowPos, ShowWindow,
        UpdateLayeredWindow, GWLP_HINSTANCE, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
        SWP_SHOWWINDOW, SW_HIDE, ULW_ALPHA, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TRANSPARENT, WS_POPUP,
    },
};

use crate::desktop_pet_layout::Perch;

pub fn create(owner: HWND) -> io::Result<HWND> {
    let title: Vec<u16> = "Eureka Pet\0".encode_utf16().collect();
    let hwnd = unsafe {
        CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            windows_sys::w!("STATIC"),
            title.as_ptr(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            owner,
            null_mut(),
            GetWindowLongPtrW(owner, GWLP_HINSTANCE) as _,
            null(),
        )
    };
    if hwnd.is_null() {
        Err(io::Error::last_os_error())
    } else {
        Ok(hwnd)
    }
}

pub fn hide(hwnd: HWND) {
    unsafe { ShowWindow(hwnd, SW_HIDE) };
}

pub fn move_visible(hwnd: HWND, bounds: Perch) -> io::Result<()> {
    if unsafe { IsWindowVisible(hwnd) } != 0 {
        if unsafe {
            SetWindowPos(
                hwnd,
                null_mut(),
                bounds.x,
                bounds.y,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

struct Bitmap {
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
}

impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe {
            if !self.previous.is_null() {
                SelectObject(self.dc, self.previous);
            }
            if !self.bitmap.is_null() {
                DeleteObject(self.bitmap);
            }
            DeleteDC(self.dc);
        }
    }
}

pub fn present(hwnd: HWND, bounds: Perch, rgba: &[u8]) -> io::Result<()> {
    let expected = (bounds.width as usize)
        .checked_mul(bounds.height as usize)
        .and_then(|pixels| pixels.checked_mul(4));
    if bounds.width <= 0 || bounds.height <= 0 || expected != Some(rgba.len()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Unexpected pet frame dimensions",
        ));
    }
    let dc = unsafe { CreateCompatibleDC(null_mut()) };
    if dc.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mut target = Bitmap {
        dc,
        bitmap: null_mut(),
        previous: null_mut(),
    };
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = std::mem::size_of_val(&info.bmiHeader) as u32;
    info.bmiHeader.biWidth = bounds.width;
    info.bmiHeader.biHeight = -bounds.height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    let mut bits = null_mut();
    target.bitmap =
        unsafe { CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0) };
    if target.bitmap.is_null() || bits.is_null() {
        return Err(io::Error::last_os_error());
    }
    let previous = unsafe { SelectObject(dc, target.bitmap) };
    if previous.is_null() || previous as isize == -1 {
        return Err(io::Error::last_os_error());
    }
    target.previous = previous;

    // Canvas yields straight RGBA. The Windows layered bitmap expects premultiplied BGRA.
    let bgra =
        unsafe { std::slice::from_raw_parts_mut(bits.cast::<MaybeUninit<u8>>(), rgba.len()) };
    for (dst, src) in bgra.chunks_exact_mut(4).zip(rgba.chunks_exact(4)) {
        let alpha = u16::from(src[3]);
        for i in 0..3 {
            dst[i].write(((u16::from(src[2 - i]) * alpha + 127) / 255) as u8);
        }
        dst[3].write(src[3]);
    }
    let position = POINT {
        x: bounds.x,
        y: bounds.y,
    };
    let size = SIZE {
        cx: bounds.width,
        cy: bounds.height,
    };
    let source = POINT { x: 0, y: 0 };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    if unsafe {
        UpdateLayeredWindow(
            hwnd,
            null_mut(),
            &position,
            &size,
            dc,
            &source,
            0,
            &blend,
            ULW_ALPHA,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    if unsafe { IsWindowVisible(hwnd) } == 0
        && unsafe {
            SetWindowPos(
                hwnd,
                null_mut(),
                bounds.x,
                bounds.y,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE | SWP_SHOWWINDOW,
            )
        } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{DestroyWindow, GetWindow, GetWindowRect, GW_OWNER},
    };

    struct TestWindow(HWND);

    impl Drop for TestWindow {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0) };
        }
    }

    #[test]
    fn windows_composes_an_owned_transparent_bitmap_outside_its_frame() {
        // Keep both test surfaces off the user's desktop while exercising USER32 and GDI.
        let owner = TestWindow(unsafe {
            CreateWindowExW(
                0,
                windows_sys::w!("STATIC"),
                null(),
                WS_POPUP,
                -16000,
                -16000,
                600,
                480,
                null_mut(),
                null_mut(),
                null_mut(),
                null(),
            )
        });
        assert!(!owner.0.is_null(), "{}", io::Error::last_os_error());
        let pet = TestWindow(create(owner.0).unwrap());
        assert_eq!(unsafe { GetWindow(pet.0, GW_OWNER) }, owner.0);

        let bounds = Perch {
            x: -15420,
            y: -16008,
            width: 32,
            height: 24,
            folded: false,
        };
        let mut pixels = [0; 32 * 24 * 4];
        pixels[4..8].copy_from_slice(&[236, 151, 63, 210]);
        present(pet.0, bounds, &pixels).unwrap();
        let mut rect = RECT::default();
        assert_ne!(unsafe { GetWindowRect(pet.0, &mut rect) }, 0);
        assert_eq!(
            (rect.left, rect.top, rect.right, rect.bottom),
            (-15420, -16008, -15388, -15984)
        );
        assert_ne!(unsafe { IsWindowVisible(pet.0) }, 0);
        hide(pet.0);
        assert_eq!(unsafe { IsWindowVisible(pet.0) }, 0);
    }
}
