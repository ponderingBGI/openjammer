//! Cameras on Windows: Media Foundation, the system's own. A camera's frames
//! are read as it sends them (`frame.rs`), as on Linux, with nothing
//! converted on the way.
#![allow(unsafe_code)]

use crate::frame::{self, Frame, Layout, Yuv};
use crate::mode::{best, Mode};
use crate::share::{Next, Said, ALLOW, BUSY};
use windows::core::{Error, GUID, PWSTR};
use windows::Win32::Foundation::{ERROR_SHARING_VIOLATION, E_ACCESSDENIED};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};

const STREAM: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

/// The layouts read, by the format's number. Those of red, green and blue
/// are left out: which row comes first there is each driver's own.
const LAYOUTS: [(GUID, Layout); 6] = [
    (MFVideoFormat_YUY2, Layout::Yuy2),
    (MFVideoFormat_UYVY, Layout::Uyvy),
    (MFVideoFormat_NV12, Layout::Nv12),
    (MFVideoFormat_I420, Layout::I420),
    (MFVideoFormat_IYUV, Layout::I420),
    (MFVideoFormat_MJPG, Layout::Mjpg),
];

/// A camera that is plugged in.
pub struct Listed {
    pub key: String,
    pub name: String,
    device: IMFActivate,
}

/// A camera that is open.
pub struct Camera {
    device: IMFActivate,
    reader: IMFSourceReader,
    mode: Mode,
    stride: usize,
    yuv: Yuv,
}

impl Drop for Camera {
    fn drop(&mut self) {
        // SAFETY: the device was made by `ActivateObject`, and is let go once.
        let _ = unsafe { self.device.ShutdownObject() };
    }
}

fn why(e: Error) -> String {
    match e.code() {
        E_ACCESSDENIED => ALLOW.into(),
        MF_E_HW_MFT_FAILED_START_STREAMING => BUSY.into(),
        code if code == ERROR_SHARING_VIOLATION.to_hresult() => BUSY.into(),
        _ => format!("Windows: {}", e.message()),
    }
}

/// Start Media Foundation, for as long as the program runs.
pub fn start() -> Said<()> {
    // SAFETY: both are called once, before anything else here.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        MFStartup(MF_VERSION, MFSTARTUP_LITE).map_err(why)
    }
}

fn text(device: &IMFActivate, what: &GUID) -> Option<String> {
    let (mut at, mut length) = (PWSTR::null(), 0);
    // SAFETY: the string is ours once it is given, and freed once.
    unsafe {
        device.GetAllocatedString(what, &mut at, &mut length).ok()?;
        let text = String::from_utf16_lossy(at.as_wide());
        CoTaskMemFree(Some(at.0 as *const _));
        Some(text)
    }
}

/// The cameras that are plugged in.
pub fn cameras() -> Vec<Listed> {
    let mut devices = Vec::new();
    // SAFETY: the list and what it holds are ours once given: each device is
    // taken out of it once, and the list is freed once.
    unsafe {
        let mut wanted = None;
        if MFCreateAttributes(&mut wanted, 1).is_err() {
            return Vec::new();
        }
        let Some(wanted) = wanted else {
            return Vec::new();
        };
        let (kind, camera) = (
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
            &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID,
        );
        let (mut list, mut count) = (std::ptr::null_mut(), 0);
        if wanted.SetGUID(kind, camera).is_err()
            || MFEnumDeviceSources(&wanted, &mut list, &mut count).is_err()
            || list.is_null()
        {
            return Vec::new();
        }
        for at in 0..count as usize {
            devices.extend((*list.add(at)).take());
        }
        CoTaskMemFree(Some(list as *const _));
    }
    let listed = devices.into_iter().filter_map(|device| {
        let key = &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK;
        Some(Listed {
            key: text(&device, key)?,
            name: text(&device, &MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME)?,
            device,
        })
    });
    listed.collect()
}

/// Two numbers kept as one: a size, or a rate.
fn pair(of: &IMFMediaType, what: &GUID) -> Option<(u32, u32)> {
    // SAFETY: a read of an attribute of a media type we hold.
    let both = unsafe { of.GetUINT64(what) }.ok()?;
    Some(((both >> 32) as u32, both as u32))
}

fn mode_of(kind: &IMFMediaType) -> Option<Mode> {
    // SAFETY: a read of an attribute of a media type we hold.
    let format = unsafe { kind.GetGUID(&MF_MT_SUBTYPE) }.ok()?;
    let (_, layout) = *LAYOUTS.iter().find(|(guid, _)| *guid == format)?;
    let (width, height) = pair(kind, &MF_MT_FRAME_SIZE)?;
    let rate = pair(kind, &MF_MT_FRAME_RATE);
    let fits = (1..=frame::MOST_SIDE).contains(&width) && (1..=frame::MOST_SIDE).contains(&height);
    fits.then_some(Mode {
        layout,
        width,
        height,
        rate,
    })
}

impl Listed {
    /// Open the camera, for frames whose longest side is at most `side`.
    pub fn open(self, side: u32) -> Said<Camera> {
        let device = self.device;
        // SAFETY: calls on objects we hold, with addresses that live for them.
        unsafe {
            let source: IMFMediaSource = device.ActivateObject().map_err(why)?;
            let reader = MFCreateSourceReaderFromMediaSource(&source, None).map_err(why)?;
            let kinds = (0..).map_while(|at| reader.GetNativeMediaType(STREAM, at).ok());
            let kinds: Vec<(Mode, IMFMediaType)> = kinds
                .filter_map(|kind| Some((mode_of(&kind)?, kind)))
                .collect();
            let modes: Vec<Mode> = kinds.iter().map(|(mode, _)| *mode).collect();
            let mode = best(&modes, side).ok_or("it sends in no way that is read here")?;
            let (_, kind) =
                (kinds.iter().find(|(m, _)| *m == mode)).expect("the best is one of them");
            reader
                .SetCurrentMediaType(STREAM, None, kind)
                .map_err(why)?;
            let number = |what: &GUID| kind.GetUINT32(what).ok();
            let stride = number(&MF_MT_DEFAULT_STRIDE).map_or(0, |s| (s as i32).max(0));
            let hd = match number(&MF_MT_YUV_MATRIX).map(|m| m as i32) {
                Some(m) if m == MFVideoTransferMatrix_BT709.0 => true,
                Some(m) if m == MFVideoTransferMatrix_BT601.0 => false,
                _ => mode.height > 576,
            };
            let range = number(&MF_MT_VIDEO_NOMINAL_RANGE).map(|r| r as i32);
            let full = range == Some(MFNominalRange_0_255.0);
            Ok(Camera {
                device,
                reader,
                mode,
                stride: stride as usize,
                yuv: Yuv::new(hd, full),
            })
        }
    }
}

impl Camera {
    /// The next frame, once it is there.
    pub fn next(&mut self) -> Next {
        let (mut flags, mut sample) = (0, None);
        // SAFETY: the addresses live for the call.
        let read = unsafe {
            let (flags, sample) = (Some(&raw mut flags), Some(&raw mut sample));
            self.reader.ReadSample(STREAM, 0, None, flags, None, sample)
        };
        let ended = MF_SOURCE_READERF_ENDOFSTREAM.0 | MF_SOURCE_READERF_ERROR.0;
        if read.is_err() || flags as i32 & ended != 0 {
            return Next::Gone;
        }
        let Some(sample) = sample else {
            return Next::Nothing;
        };
        // A frame that cannot be read, as a camera's first JPEG may be, is
        // passed over.
        self.frame(&sample).map_or(Next::Nothing, Next::Frame)
    }

    fn frame(&self, sample: &IMFSample) -> Option<Frame> {
        // SAFETY: the bytes are ours to read from `Lock` to `Unlock`, as many
        // as it says.
        unsafe {
            let buffer = sample.ConvertToContiguousBuffer().ok()?;
            let (mut at, mut length) = (std::ptr::null_mut(), 0);
            buffer.Lock(&mut at, None, Some(&mut length)).ok()?;
            let bytes = match at.is_null() {
                true => &[][..],
                false => std::slice::from_raw_parts(at, length as usize),
            };
            let Mode {
                layout,
                width,
                height,
                ..
            } = self.mode;
            let frame = frame::read(layout, bytes, self.stride, width, height, self.yuv);
            let _ = buffer.Unlock();
            frame
        }
    }
}
