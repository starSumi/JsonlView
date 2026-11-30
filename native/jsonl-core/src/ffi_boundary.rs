//! Guarded Rust operation bodies translate unwinds before they reach Node-API.
//! The generated NAPI wrapper is a separate backstop; its own marshalling and
//! error conversion are outside this guard. An abort (including a destructor
//! panicking during an unwind) cannot be translated into a recoverable error.
//!
//! The stderr filter is supported only for the Windows x64 MSVC Node addon
//! with a private, statically linked Rust std. Verify the release DLL's link
//! map and PE imports/exports before qualifying a rebuilt artifact. This crate
//! is not an rlib: sharing this Rust runtime with another hook writer would
//! invalidate the initialization and ownership assumptions. A Node Worker
//! using the same DLL shares the installed hook, not the thread-local guard.
//! The locked addon and its dependencies have no other panic hook writer.
//! Node-API registration installs the filter before JS can call the exports;
//! `Once` serializes registration across Node environments. `take_hook` and
//! `set_hook` are not atomic as a pair; they are safe here only under that
//! single-writer rule. Recheck it when dependencies or linkage change.
//! Guard coverage is synchronous and thread-local; spawned or async work
//! would need its own guard on the thread actually executing the operation.

use std::cell::Cell;
use std::panic::{AssertUnwindSafe, catch_unwind};

#[cfg(any(
    test,
    all(target_os = "windows", target_arch = "x86_64", target_env = "msvc")
))]
use std::{panic, sync::Once};

use napi::bindgen_prelude::{Error, Status};

#[cfg(all(
    not(test),
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
))]
#[napi_derive::napi(module_exports)]
fn initialize_panic_filter() {
    install_panic_filter();
}

#[cfg(any(
    test,
    all(target_os = "windows", target_arch = "x86_64", target_env = "msvc")
))]
fn install_panic_filter() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        let downstream = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            if !GUARDED.try_with(Cell::get).unwrap_or(false) {
                downstream(info);
            }
        }));
    });
}

thread_local! {
    static GUARDED: Cell<bool> = const { Cell::new(false) };
}

struct PanicScope(bool);

impl PanicScope {
    fn enter() -> Self {
        Self(GUARDED.with(|active| active.replace(true)))
    }
}

impl Drop for PanicScope {
    fn drop(&mut self) {
        GUARDED.with(|active| active.set(self.0));
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum BoundaryStatus {
    Napi(Status),
    Panic,
}

impl AsRef<str> for BoundaryStatus {
    fn as_ref(&self) -> &str {
        match self {
            Self::Napi(status) => status.as_ref(),
            Self::Panic => "JSONLVIEW_NATIVE_PANIC",
        }
    }
}

pub(crate) fn boundary_error(status: Status, reason: impl ToString) -> Error<BoundaryStatus> {
    Error::new(BoundaryStatus::Napi(status), reason)
}

/// A caught payload is deliberately leaked: running its destructor could
/// panic again before the sanitized error reaches the ABI boundary.
pub(crate) fn guard<T>(
    operation: impl FnOnce() -> napi::Result<T, BoundaryStatus>,
) -> napi::Result<T, BoundaryStatus> {
    let _scope = PanicScope::enter();
    match catch_unwind(AssertUnwindSafe(operation)) {
        Ok(result) => result,
        Err(payload) => {
            std::mem::forget(payload);
            Err(Error::new(
                BoundaryStatus::Panic,
                "native operation panicked",
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::panic::panic_any;
    use std::process::Command;

    const CHILD_MODE: &str = "JSONLVIEW_TEST_FFI_PANIC_CHILD";

    #[test]
    fn guarded_panic_stderr_is_scoped() {
        for mode in ["default", "downstream"] {
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "ffi_boundary::tests::stderr_child",
                    "--nocapture",
                ])
                .env(CHILD_MODE, mode)
                .env("RUST_BACKTRACE", "0")
                .output()
                .unwrap();
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(output.status.success(), "{mode}: {stderr}");
            assert!(
                !stderr.contains("guarded-payload-marker"),
                "{mode}: {stderr}"
            );
            for marker in ["other-thread-marker", "after-guard-marker"] {
                assert_eq!(stderr.matches(marker).count(), 1, "{mode}: {stderr}");
            }
            let expected_hook_calls = if mode == "downstream" { 2 } else { 0 };
            assert_eq!(
                stderr.matches("downstream-hook:").count(),
                expected_hook_calls
            );
        }
    }

    #[test]
    fn stderr_child() {
        let Ok(mode) = std::env::var(CHILD_MODE) else {
            return;
        };
        if mode == "downstream" {
            panic::set_hook(Box::new(|info| {
                eprintln!("downstream-hook: {info}");
            }));
        }
        install_panic_filter();
        install_panic_filter();

        struct PanicOnDrop;
        impl Drop for PanicOnDrop {
            fn drop(&mut self) {
                panic!("guarded-payload-marker: destructor ran");
            }
        }

        let error = guard::<()>(|| {
            let nested = guard::<()>(|| panic!("guarded-payload-marker: nested")).unwrap_err();
            assert_eq!(nested.status, BoundaryStatus::Panic);
            assert!(
                std::thread::spawn(|| panic!("other-thread-marker"))
                    .join()
                    .is_err()
            );
            panic!("guarded-payload-marker: outer");
        })
        .unwrap_err();
        assert_eq!(error.status.as_ref(), "JSONLVIEW_NATIVE_PANIC");
        assert_eq!(error.reason, "native operation panicked");
        assert_eq!(
            guard::<()>(|| panic_any(PanicOnDrop)).unwrap_err().status,
            BoundaryStatus::Panic
        );
        assert!(catch_unwind(|| panic!("after-guard-marker")).is_err());
    }

    #[test]
    fn catches_an_unwind_without_exposing_the_payload() {
        let error = guard::<()>(|| panic!("synthetic private panic payload")).unwrap_err();
        assert_eq!(error.status.as_ref(), "JSONLVIEW_NATIVE_PANIC");
        assert_eq!(error.reason, "native operation panicked");
    }

    #[test]
    fn preserves_normal_results_and_error_codes() {
        assert_eq!(guard(|| Ok(7)).unwrap(), 7);
        for status in [Status::InvalidArg, Status::GenericFailure] {
            let error = guard::<()>(|| Err(boundary_error(status, "ordinary error"))).unwrap_err();
            assert_eq!(error.status.as_ref(), status.as_ref());
            assert_eq!(error.reason, "ordinary error");
        }
    }
}
