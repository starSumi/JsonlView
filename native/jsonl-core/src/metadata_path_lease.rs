//! A bounded Windows path lease. This is a handle primitive, not an authorizer.
//! Callers must acquire it before their final containment proof and retain it
//! until SQLite and every other metadata handle have closed.

use napi::bindgen_prelude::{Error, Status};
use napi_derive::napi;

use crate::ffi_boundary::{BoundaryStatus, boundary_error, guard};

fn unavailable() -> Error<BoundaryStatus> {
    // Do not expose paths, raw OS errors, or filesystem metadata to clients.
    boundary_error(Status::GenericFailure, "metadata path lease unavailable")
}

#[napi]
pub struct MetadataPathLease {
    #[cfg(windows)]
    inner: Option<windows::Lease>,
}

#[napi]
impl MetadataPathLease {
    #[napi(constructor, catch_unwind)]
    pub fn new(path: String) -> napi::Result<Self, BoundaryStatus> {
        guard(|| {
            #[cfg(windows)]
            {
                windows::Lease::acquire(&path)
                    .map(|inner| Self { inner: Some(inner) })
                    .map_err(|_| unavailable())
            }
            #[cfg(not(windows))]
            {
                let _ = path;
                Err(unavailable())
            }
        })
    }

    #[napi(catch_unwind)]
    pub fn path(&self) -> napi::Result<String, BoundaryStatus> {
        guard(|| {
            #[cfg(windows)]
            {
                self.inner
                    .as_ref()
                    .map(|inner| inner.path.clone())
                    .ok_or_else(unavailable)
            }
            #[cfg(not(windows))]
            {
                Err(unavailable())
            }
        })
    }

    #[napi(catch_unwind)]
    pub fn close(&mut self) -> napi::Result<(), BoundaryStatus> {
        guard(|| {
            #[cfg(windows)]
            {
                self.inner.take();
            }
            Ok(())
        })
    }
}

#[cfg(windows)]
mod windows {
    use std::ffi::{OsString, c_void};
    use std::fs::{File, OpenOptions};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::{Component, Path, PathBuf, Prefix};
    use std::sync::atomic::{AtomicUsize, Ordering};

    const FILE_SHARE_READ: u32 = 1;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    #[cfg(test)]
    const DRIVE_UNKNOWN: u32 = 0;
    #[cfg(test)]
    const DRIVE_NO_ROOT_DIR: u32 = 1;
    #[cfg(test)]
    const DRIVE_REMOTE: u32 = 4;
    #[cfg(test)]
    const DRIVE_CDROM: u32 = 5;
    const DRIVE_RAMDISK: u32 = 6;
    const FILE_NAME_OPENED: u32 = 0x8;
    const VOLUME_NAME_GUID: u32 = 0x1;
    const MAX_FINAL_PATH_UNITS: usize = 32_768;
    const MAX_HANDLES: usize = 128;
    const MAX_LEASES: usize = 16;
    static LIVE_LEASES: AtomicUsize = AtomicUsize::new(0);

    #[derive(Default, PartialEq, Eq)]
    #[repr(C)]
    struct FileIdInfo {
        volume_serial: u64,
        file_id: [u8; 16],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDriveTypeW(root_path_name: *const u16) -> u32;
        fn GetFinalPathNameByHandleW(
            file: *mut c_void,
            file_path: *mut u16,
            file_path_size: u32,
            flags: u32,
        ) -> u32;
        fn GetFileInformationByHandleEx(
            handle: *mut c_void,
            class: i32,
            info: *mut c_void,
            size: u32,
        ) -> i32;
    }

    fn is_local_disk_like_drive_type(drive_type: u32) -> bool {
        // Accept local volume types that can hold the session catalog and SQLite
        // sidecars. CD-ROM cannot host them; remote, unknown, rootless, and future
        // types fail closed to keep this lease within the local storage boundary.
        matches!(drive_type, DRIVE_REMOVABLE | DRIVE_FIXED | DRIVE_RAMDISK)
    }

    fn canonical_drive_root(canonical: &Path) -> Result<PathBuf, ()> {
        let Some(Component::Prefix(prefix)) = canonical.components().next() else {
            return Err(());
        };
        let Prefix::VerbatimDisk(drive) = prefix.kind() else {
            return Err(());
        };

        let mut root = OsString::from(char::from(drive).to_string());
        // GetDriveTypeW requires the logical drive root's trailing backslash.
        root.push(":\\");
        Ok(PathBuf::from(root))
    }

    fn is_local_drive_root(canonical: &Path) -> Result<(), ()> {
        let root = canonical_drive_root(canonical)?;
        let root_with_nul: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
        let drive_type = unsafe { GetDriveTypeW(root_with_nul.as_ptr()) };
        is_local_disk_like_drive_type(drive_type)
            .then_some(())
            .ok_or(())
    }

    fn volume_guid_root(path: &str) -> Option<&str> {
        const PREFIX: &str = r"\\?\Volume{";
        if !path.get(..PREFIX.len())?.eq_ignore_ascii_case(PREFIX) {
            return None;
        }
        let guid_start = PREFIX.len();
        let guid_end = guid_start + 36;
        let guid = path.get(guid_start..guid_end)?;
        if !guid.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        }) || path.as_bytes().get(guid_end) != Some(&b'}')
            || path.as_bytes().get(guid_end + 1) != Some(&b'\\')
        {
            return None;
        }
        path.get(..guid_end + 2)
    }

    fn validate_volume_guid_path<'a>(
        result: Result<&'a str, ()>,
        expected_root: Option<&str>,
    ) -> Result<&'a str, ()> {
        let path = result?;
        let root = volume_guid_root(path).ok_or(())?;
        if expected_root.is_some_and(|expected| !root.eq_ignore_ascii_case(expected)) {
            return Err(());
        }
        Ok(path)
    }

    fn final_volume_path(file: &File) -> Result<String, ()> {
        let mut buffer = vec![0_u16; MAX_FINAL_PATH_UNITS];
        let length = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                FILE_NAME_OPENED | VOLUME_NAME_GUID,
            )
        } as usize;
        // The API returns zero on failure and the required size when the buffer
        // is too small; both fail closed instead of falling back to a drive path.
        if length == 0 || length >= buffer.len() {
            return Err(());
        }
        std::ffi::OsString::from_wide(&buffer[..length])
            .into_string()
            .map_err(|_| ())
    }

    fn identity(file: &File) -> Result<FileIdInfo, ()> {
        let mut info = FileIdInfo::default();
        // FILE_ID_INFO / FileIdInfo (18) compares the object, including hardlinks.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                18,
                (&mut info as *mut FileIdInfo).cast(),
                std::mem::size_of::<FileIdInfo>() as u32,
            )
        };
        if ok == 0 { Err(()) } else { Ok(info) }
    }

    fn open_pinned(path: &Path, directory: bool) -> Result<File, ()> {
        let file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
            .map_err(|_| ())?;
        let metadata = file.metadata().map_err(|_| ())?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || metadata.is_dir() != directory
            || (!directory && !metadata.is_file())
        {
            return Err(());
        }
        Ok(file)
    }

    struct Reservation;
    impl Reservation {
        fn acquire() -> Result<Self, ()> {
            let mut current = LIVE_LEASES.load(Ordering::Acquire);
            while current < MAX_LEASES {
                match LIVE_LEASES.compare_exchange_weak(
                    current,
                    current + 1,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                ) {
                    Ok(_) => return Ok(Self),
                    Err(observed) => current = observed,
                }
            }
            Err(())
        }
    }
    impl Drop for Reservation {
        fn drop(&mut self) {
            LIVE_LEASES.fetch_sub(1, Ordering::AcqRel);
        }
    }

    pub(super) struct Lease {
        pub(super) path: String,
        // Fields drop in declaration order: handles before the capacity permit.
        _handles: Vec<File>,
        _reservation: Reservation,
    }

    impl Lease {
        pub(super) fn acquire(input: &str) -> Result<Self, ()> {
            if input.is_empty() || input.encode_utf16().count() > 32_767 {
                return Err(());
            }
            let reservation = Reservation::acquire()?;
            let canonical = std::fs::canonicalize(input).map_err(|_| ())?;
            // Restrict this qualification to canonical local drive paths. UNC,
            // device namespaces, and unusual providers fail closed.
            if !matches!(
                canonical.components().next(),
                Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::VerbatimDisk(_))
            ) {
                return Err(());
            }
            // This preliminary rejection avoids opening known non-local roots.
            // Handle-derived volume GUID checks below are authoritative because
            // a mapped drive can be reassigned between this check and each open.
            is_local_drive_root(&canonical)?;
            let mut chain: Vec<PathBuf> = canonical
                .ancestors()
                .take(MAX_HANDLES + 1)
                .map(Path::to_path_buf)
                .collect();
            if chain.len() < 2 || chain.len() > MAX_HANDLES {
                return Err(());
            }
            chain.reverse();
            let mut handles = Vec::with_capacity(chain.len());
            let mut volume_root: Option<String> = None;
            let mut path: Option<String> = None;
            // Root first: an already pinned ancestor protects each next open.
            for (i, component) in chain.iter().enumerate() {
                let held = open_pinned(component, i + 1 != chain.len())?;
                let opened_path = final_volume_path(&held)?;
                let accepted = validate_volume_guid_path(Ok(&opened_path), volume_root.as_deref())?;
                if volume_root.is_none() {
                    volume_root = Some(volume_guid_root(accepted).ok_or(())?.to_owned());
                }
                if i + 1 == chain.len() {
                    path = Some(accepted.to_owned());
                }
                handles.push(held);
            }
            if std::fs::canonicalize(input).map_err(|_| ())? != canonical
                || std::fs::canonicalize(&canonical).map_err(|_| ())? != canonical
            {
                return Err(());
            }
            // Reopen every name after acquisition and compare object identities.
            // Reparse points are inspected without following them at every open.
            for (i, (component, held)) in chain.iter().zip(&handles).enumerate() {
                let checked = open_pinned(component, i + 1 != chain.len())?;
                if identity(&checked)? != identity(held)? {
                    return Err(());
                }
                let checked_path = final_volume_path(&checked)?;
                validate_volume_guid_path(Ok(&checked_path), volume_root.as_deref())?;
            }
            Ok(Self {
                path: path.ok_or(())?,
                _handles: handles,
                _reservation: reservation,
            })
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::windows::io::AsRawHandle;
        use std::sync::atomic::AtomicU64;

        #[test]
        fn metadata_lease_drive_type_allows_local_disk_like_roots_only() {
            assert!(is_local_disk_like_drive_type(DRIVE_REMOVABLE));
            assert!(is_local_disk_like_drive_type(DRIVE_FIXED));
            assert!(is_local_disk_like_drive_type(DRIVE_RAMDISK));

            assert!(!is_local_disk_like_drive_type(DRIVE_UNKNOWN));
            assert!(!is_local_disk_like_drive_type(DRIVE_NO_ROOT_DIR));
            assert!(!is_local_disk_like_drive_type(DRIVE_REMOTE));
            assert!(!is_local_disk_like_drive_type(DRIVE_CDROM));
            assert!(!is_local_disk_like_drive_type(7)); // Unrecognized
            assert!(!is_local_disk_like_drive_type(u32::MAX));
        }

        #[test]
        fn metadata_lease_drive_root_uses_canonical_verbatim_drive_and_trailing_slash() {
            let root = canonical_drive_root(Path::new(r"\\?\X:\synthetic\state.sqlite")).unwrap();
            assert_eq!(root, PathBuf::from(r"X:\"));
            assert!(canonical_drive_root(Path::new(r"\\?\UNC\server\share\state.sqlite")).is_err());
        }

        #[test]
        fn metadata_lease_volume_path_policy_requires_matching_guid_volume() {
            let local = r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\parent\state.sqlite";
            let root = r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\";
            assert_eq!(validate_volume_guid_path(Ok(local), None), Ok(local));
            assert_eq!(validate_volume_guid_path(Ok(local), Some(root)), Ok(local));

            let other_volume =
                r"\\?\Volume{aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee}\parent\state.sqlite";
            assert!(validate_volume_guid_path(Ok(other_volume), Some(root)).is_err());
            assert!(
                validate_volume_guid_path(Ok(r"\\?\UNC\server\share\state.sqlite"), None).is_err()
            );
            assert!(validate_volume_guid_path(Ok(r"\\.\PhysicalDrive0"), None).is_err());
            assert!(validate_volume_guid_path(Ok(r"\\?\C:\parent\state.sqlite"), None).is_err());
            assert!(
                validate_volume_guid_path(Ok(r"\\?\Volume{not-a-guid}\state.sqlite"), None)
                    .is_err()
            );
            assert!(validate_volume_guid_path(Err(()), None).is_err());
        }

        static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);
        struct Fixture(PathBuf);
        impl Fixture {
            fn new() -> Self {
                let path = std::env::temp_dir().join(format!(
                    "jsonlview-lease-{}-{}",
                    std::process::id(),
                    NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed)
                ));
                std::fs::create_dir(&path).unwrap();
                std::fs::create_dir(path.join("parent")).unwrap();
                std::fs::write(path.join("parent/state_5.sqlite"), b"synthetic").unwrap();
                Self(path)
            }
            fn db(&self) -> PathBuf {
                self.0.join("parent/state_5.sqlite")
            }
            fn lease(&self) -> Result<Lease, ()> {
                Lease::acquire(self.db().to_str().unwrap())
            }
        }
        impl Drop for Fixture {
            fn drop(&mut self) {
                std::fs::remove_dir_all(&self.0).unwrap();
            }
        }

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn CreateFileMappingW(
                file: *mut c_void,
                attributes: *const c_void,
                protect: u32,
                high: u32,
                low: u32,
                name: *const u16,
            ) -> *mut c_void;
            fn MapViewOfFile(
                mapping: *mut c_void,
                access: u32,
                high: u32,
                low: u32,
                bytes: usize,
            ) -> *mut c_void;
            fn UnmapViewOfFile(address: *const c_void) -> i32;
            fn CloseHandle(handle: *mut c_void) -> i32;
            fn DeviceIoControl(
                handle: *mut c_void,
                control: u32,
                input: *const c_void,
                input_size: u32,
                output: *mut c_void,
                output_size: u32,
                returned: *mut u32,
                overlapped: *mut c_void,
            ) -> i32;
        }

        #[test]
        fn metadata_lease_preexisting_ancestor_write_and_delete_handles_fail_closed() {
            let fixture = Fixture::new();
            for access in [0x4000_0000, 0x1_0000] {
                // GENERIC_WRITE, DELETE. Attribute-only access is not a
                // data writer under Windows sharing rules.
                for ancestor in [&fixture.0, &fixture.0.join("parent")] {
                    let writer = OpenOptions::new()
                        .access_mode(access)
                        .share_mode(7)
                        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                        .open(ancestor)
                        .unwrap();
                    assert!(fixture.lease().is_err());
                    drop(writer);
                    assert!(fixture.lease().is_ok());
                }
            }
        }

        #[test]
        fn metadata_lease_returns_opened_volume_guid_path_for_the_same_file() {
            let fixture = Fixture::new();
            let lease = fixture.lease().unwrap();
            assert!(volume_guid_root(&lease.path).is_some());
            assert_eq!(std::fs::read(&lease.path).unwrap(), b"synthetic");
        }

        #[test]
        fn metadata_lease_existing_writable_mapping_fails_closed() {
            let fixture = Fixture::new();
            let writer = OpenOptions::new()
                .read(true)
                .write(true)
                .share_mode(7)
                .open(fixture.db())
                .unwrap();
            let mapping = unsafe {
                CreateFileMappingW(
                    writer.as_raw_handle(),
                    std::ptr::null(),
                    4,
                    0,
                    0,
                    std::ptr::null(),
                )
            };
            assert!(!mapping.is_null());
            let view = unsafe { MapViewOfFile(mapping, 2, 0, 0, 0) };
            assert!(!view.is_null());
            // Keep the writable section/view alive after closing the user handle.
            drop(writer);
            let rejected = fixture.lease().is_err();
            unsafe {
                assert_ne!(UnmapViewOfFile(view), 0);
                assert_ne!(CloseHandle(mapping), 0);
            }
            assert!(rejected, "writable section must prevent qualification");
            assert!(fixture.lease().is_ok());
        }

        #[test]
        fn metadata_lease_reparse_set_requires_conflicting_write_access() {
            let fixture = Fixture::new();
            // A syntactically valid mount-point reparse payload targeting this
            // synthetic fixture. SET_REPARSE_POINT requires FILE_WRITE_DATA.
            let target = std::fs::canonicalize(&fixture.0).unwrap();
            let substitute = target.to_str().unwrap().replacen("\\\\?\\", "\\??\\", 1);
            let name: Vec<u16> = substitute.encode_utf16().collect();
            let bytes = (name.len() * 2) as u16;
            let mut buffer = Vec::new();
            buffer.extend_from_slice(&0xA000_0003_u32.to_le_bytes());
            buffer.extend_from_slice(&(8 + bytes + 4).to_le_bytes());
            buffer.extend_from_slice(&0_u16.to_le_bytes());
            for value in [0_u16, bytes, bytes + 2, 0] {
                buffer.extend_from_slice(&value.to_le_bytes());
            }
            for unit in name.into_iter().chain([0, 0]) {
                buffer.extend_from_slice(&unit.to_le_bytes());
            }
            let control_path = fixture.0.join("control-junction");
            std::fs::create_dir(&control_path).unwrap();
            let control = OpenOptions::new()
                .write(true)
                .share_mode(7)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&control_path)
                .unwrap();
            // First prove the same payload, API, filesystem and privilege work
            // with a writable handle. An invalid payload or missing privilege
            // must never be mistaken for proof of read-handle protection.
            let mut returned = 0;
            let control_ok = unsafe {
                DeviceIoControl(
                    control.as_raw_handle(),
                    0x0009_00a4,
                    buffer.as_ptr().cast(),
                    buffer.len() as u32,
                    std::ptr::null_mut(),
                    0,
                    &mut returned,
                    std::ptr::null_mut(),
                )
            };
            assert_ne!(control_ok, 0);
            drop(control);
            assert!(open_pinned(&control_path, true).is_err());
            std::fs::remove_dir(&control_path).unwrap();

            let lease = fixture.lease().unwrap();
            let parent = fixture.0.join("parent");
            assert!(
                OpenOptions::new()
                    .write(true)
                    .share_mode(7)
                    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(&parent)
                    .is_err()
            );
            let reader = open_pinned(&parent, true).unwrap();
            let mut returned = 0;
            let ok = unsafe {
                DeviceIoControl(
                    reader.as_raw_handle(),
                    0x0009_00a4,
                    buffer.as_ptr().cast(),
                    buffer.len() as u32,
                    std::ptr::null_mut(),
                    0,
                    &mut returned,
                    std::ptr::null_mut(),
                )
            };
            assert_eq!(ok, 0);
            assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(5));
            drop(reader);
            drop(lease);
        }
    }
}
