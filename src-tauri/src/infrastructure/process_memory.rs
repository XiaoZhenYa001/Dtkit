//! One-shot accounting. Reading metrics never starts the optional component.
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MemoryUsage {
    process_count: usize,
    measured_count: usize,
    working_set_bytes: u64,
    private_bytes: u64,
}

#[cfg(windows)]
pub(super) fn snapshot(component: Option<&Path>) -> (Option<MemoryUsage>, Option<MemoryUsage>) {
    use std::collections::HashSet;
    use windows::{
        core::PWSTR,
        Win32::{
            Foundation::{CloseHandle, HANDLE},
            System::{
                Diagnostics::ToolHelp::{
                    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                    TH32CS_SNAPPROCESS,
                },
                ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX},
                Threading::{
                    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
                },
            },
        },
    };
    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    let Ok(handle) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return (None, None);
    };
    let handle = Handle(handle);
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(handle.0, &mut entry) }.is_err() {
        return (None, None);
    }
    let mut processes = Vec::new();
    loop {
        let len = entry
            .szExeFile
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(entry.szExeFile.len());
        processes.push((
            entry.th32ProcessID,
            entry.th32ParentProcessID,
            String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase(),
        ));
        if unsafe { Process32NextW(handle.0, &mut entry) }.is_err() {
            break;
        }
    }
    let mut group = HashSet::from([std::process::id()]);
    loop {
        let before = group.len();
        for (pid, parent, name) in &processes {
            if name == "msedgewebview2.exe" && group.contains(parent) {
                group.insert(*pid);
            }
        }
        if group.len() == before {
            break;
        }
    }
    let component = component.and_then(|path| path.canonicalize().ok());
    let mut app_usage = MemoryUsage::default();
    let mut component_usage = MemoryUsage::default();
    let mut component_unknown = false;
    for (pid, _, name) in &processes {
        let is_app = group.contains(pid);
        if !is_app && (component.is_none() || name != "sendinfo-receiver.exe") {
            continue;
        }
        let process = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
                false,
                *pid,
            )
        };
        let Ok(process) = process else {
            if is_app {
                app_usage.process_count += 1;
            } else {
                component_unknown = true;
            }
            continue;
        };
        let process = Handle(process);
        let usage = if is_app {
            &mut app_usage
        } else {
            let mut path = vec![0u16; 32768];
            let mut len = path.len() as u32;
            if unsafe {
                QueryFullProcessImageNameW(
                    process.0,
                    PROCESS_NAME_WIN32,
                    PWSTR(path.as_mut_ptr()),
                    &mut len,
                )
            }
            .is_err()
            {
                component_unknown = true;
                continue;
            }
            let path = std::path::PathBuf::from(String::from_utf16_lossy(&path[..len as usize]));
            if path.canonicalize().ok().as_ref() != component.as_ref() {
                continue;
            }
            &mut component_usage
        };
        usage.process_count += 1;
        let mut counters = PROCESS_MEMORY_COUNTERS_EX {
            cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
            ..Default::default()
        };
        if unsafe {
            GetProcessMemoryInfo(
                process.0,
                (&mut counters as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
                counters.cb,
            )
        }
        .is_ok()
        {
            usage.measured_count += 1;
            usage.working_set_bytes += counters.WorkingSetSize as u64;
            usage.private_bytes += counters.PrivateUsage as u64;
        }
    }
    (
        Some(app_usage),
        if component_unknown {
            None
        } else {
            Some(component_usage)
        },
    )
}

#[cfg(not(windows))]
pub(super) fn snapshot(_component: Option<&Path>) -> (Option<MemoryUsage>, Option<MemoryUsage>) {
    (None, None)
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn measures_the_current_process_without_starting_a_component() {
        let (app, component) = super::snapshot(None);
        let app = app.unwrap();
        assert!(app.process_count >= 1 && app.measured_count >= 1);
        assert!(app.working_set_bytes > 0 && app.private_bytes > 0);
        assert_eq!(component.unwrap().process_count, 0);
    }
}
