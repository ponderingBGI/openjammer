//! A child on Windows that takes its own children with it when it goes.

use std::process::Child;

/// An owned Windows Job Object that whole-tree-reaps the process(es) assigned to
/// it when its handle closes. Configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
/// so that closing the handle (on `Drop`) terminates every still-living process in
/// the job: the child AND any descendants it spawned, which `Child::kill()` leaves
/// behind on Windows.
pub(crate) struct JobObject(windows_sys::Win32::Foundation::HANDLE);

// The raw `HANDLE` (a pointer) is not `Send` by default. It is owned by one engine
// at a time and never shared, and Win32 job handles are process-global with
// thread-safe operations, so it may move between threads.
unsafe impl Send for JobObject {}

impl JobObject {
    /// Create a kill-on-close job. Returns `None` if the OS refuses (best-effort:
    /// a missing job degrades to a kill of the one process, never a failed spawn).
    pub(crate) fn create_kill_on_close() -> Option<Self> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };

        // SAFETY: a null name + null security attributes is the documented way to
        // create an anonymous job; the returned handle is checked below.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return None;
        }
        let job = JobObject(handle);

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: `info` is a fully-initialized POD of the matching class size; the
        // handle is valid (checked above).
        let ok = unsafe {
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(info) as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return None; // `job` drops here, closing the handle.
        }
        Some(job)
    }

    /// Adopt `child` (and thus its future descendants) into the job. Best-effort.
    pub(crate) fn assign(&self, child: &Child) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;

        let process = child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
        // SAFETY: `self.0` is a live job handle; `process` is the child's live
        // process handle owned by `Child` for the duration of this call.
        unsafe { AssignProcessToJobObject(self.0, process) != 0 }
    }
}

impl Drop for JobObject {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::CloseHandle;
        // Closing the only handle to a KILL_ON_JOB_CLOSE job terminates every
        // process still inside it — the whole tree — then frees the job.
        // SAFETY: `self.0` is a valid handle this type uniquely owns.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}
