use windows_sys::Win32::{
    Foundation::{ERROR_NOT_FOUND, GetLastError},
    Security::Credentials::*,
};

fn target(id: &str) -> Vec<u16> {
    format!("kai-desktop/{id}")
        .encode_utf16()
        .chain([0])
        .collect()
}

pub(super) fn read(id: &str) -> Result<Option<Vec<u8>>, ()> {
    let mut raw = std::ptr::null_mut();
    // CredReadW returns one allocation including the blob. Copy before freeing it.
    unsafe {
        if CredReadW(target(id).as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) == 0 {
            return if GetLastError() == ERROR_NOT_FOUND {
                Ok(None)
            } else {
                Err(())
            };
        }
        let item = &*raw;
        let result = if item.CredentialBlob.is_null() || item.CredentialBlobSize == 0 {
            Err(())
        } else {
            let bytes =
                std::slice::from_raw_parts(item.CredentialBlob, item.CredentialBlobSize as usize);
            Ok(Some(bytes.to_vec()))
        };
        CredFree(raw.cast());
        result
    }
}

pub(super) fn write(id: &str, text: &str) -> Result<(), ()> {
    if text.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
        return Err(());
    }
    let mut name = target(id);
    let item = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: name.as_mut_ptr(),
        CredentialBlob: text.as_ptr().cast_mut(),
        CredentialBlobSize: text.len() as u32,
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    // Both buffers remain alive for this synchronous, input-only call.
    (unsafe { CredWriteW(&item, 0) } != 0)
        .then_some(())
        .ok_or(())
}

pub(super) fn delete(id: &str) -> Result<(), ()> {
    // The target is NUL terminated and lives through CredDeleteW.
    unsafe {
        (CredDeleteW(target(id).as_ptr(), CRED_TYPE_GENERIC, 0) != 0
            || GetLastError() == ERROR_NOT_FOUND)
            .then_some(())
            .ok_or(())
    }
}

#[test]
fn oversized_record_is_rejected_before_writing() {
    assert!(
        write(
            "oversize-test",
            &"é".repeat(CRED_MAX_CREDENTIAL_BLOB_SIZE as usize / 2 + 1)
        )
        .is_err()
    );
}
