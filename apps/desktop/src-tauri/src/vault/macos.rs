// Generic password queries omit kSecAttrSynchronizable, selecting local items only.
use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};

const SERVICE: &str = "kai-desktop";
const ITEM_NOT_FOUND: i32 = -25300;

pub(super) fn read(id: &str) -> Result<Option<Vec<u8>>, ()> {
    match get_generic_password(SERVICE, id) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.code() == ITEM_NOT_FOUND => Ok(None),
        Err(_) => Err(()),
    }
}

pub(super) fn write(id: &str, text: &str) -> Result<(), ()> {
    set_generic_password(SERVICE, id, text.as_bytes()).map_err(|_| ())
}

pub(super) fn delete(id: &str) -> Result<(), ()> {
    match delete_generic_password(SERVICE, id) {
        Ok(()) => Ok(()),
        Err(e) if e.code() == ITEM_NOT_FOUND => Ok(()),
        Err(_) => Err(()),
    }
}
