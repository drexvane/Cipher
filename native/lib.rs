//! Cipher desktop core. The caller owns UTF-8 input strings and copies each
//! emitted string synchronously. No Python objects cross the ABI.
use std::{
    ffi::{c_char, CStr, CString},
    fs,
    path::Path,
};

pub mod app;
#[cfg(windows)]
mod frame;

type Emit = extern "C" fn(*const c_char);

unsafe fn read<'a>(ptr: *const c_char) -> Option<&'a str> {
    if ptr.is_null() {
        None
    } else {
        CStr::from_ptr(ptr).to_str().ok()
    }
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn walk(root: &Path, extensions: &str, mut emit: impl FnMut(&str)) -> bool {
    if !fs::symlink_metadata(root).is_ok_and(|m| m.is_dir() && !linked(&m)) {
        return false;
    }
    let mut stack = vec![root.to_owned()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if linked(&meta) {
                continue;
            }
            let path = entry.path();
            if meta.is_dir() {
                stack.push(path);
            } else if meta.is_file() {
                let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
                    continue;
                };
                if extensions.lines().any(|e| {
                    e.strip_prefix('.')
                        .is_some_and(|s| s.eq_ignore_ascii_case(ext))
                }) {
                    if let Some(name) = path.strip_prefix(root).ok().and_then(Path::to_str) {
                        emit(&name.replace('\\', "/"));
                    }
                }
            }
        }
    }
    true
}

/// # Safety
/// Inputs must remain valid C strings and emit must copy its argument before returning.
#[no_mangle]
pub unsafe extern "C" fn scan(root: *const c_char, extensions: *const c_char, emit: Emit) -> i32 {
    let (Some(root), Some(ext)) = (read(root), read(extensions)) else {
        return 0;
    };
    walk(Path::new(root), ext, |s| {
        if let Ok(value) = CString::new(s) {
            emit(value.as_ptr());
        }
    }) as i32
}

fn drop_prefix<'a>(s: &'a str, prefixes: &[&str]) -> &'a str {
    prefixes.iter().find_map(|p| s.strip_prefix(p)).unwrap_or(s)
}

pub fn parse<'a>(query: &'a str, table: &str) -> Option<&'a str> {
    let mut text = query.trim().trim_end_matches(['?', '.', '!']).trim();
    if !table.is_empty() {
        let end = text.trim_end_matches(['"', '\x60']);
        let stem = [".csv", ".tsv", ".xlsx"]
            .iter()
            .find_map(|e| end.strip_suffix(e))
            .unwrap_or(end);
        if let Some(prefix) = stem.strip_suffix(table) {
            let tagged = prefix.ends_with('@');
            let prefix = prefix.trim_end_matches(['"', '\x60', '@']);
            let rest = prefix.strip_suffix("dataset ").unwrap_or(prefix);
            let rest = rest.strip_suffix("the ").unwrap_or(rest);
            if let Some(q) = [" in ", " from ", " of "]
                .iter()
                .find_map(|e| rest.strip_suffix(e))
            {
                text = q;
            } else if tagged && prefix.ends_with(' ') {
                text = prefix.trim_end();
            }
        }
    }
    text = drop_prefix(text, &["please ", "can you ", "could you "]);
    text = drop_prefix(text, &["tell me ", "give me ", "show me "]);
    text = drop_prefix(text, &["the "]);
    let mut value = [
        "how many ",
        "number of ",
        "no of ",
        "no. of ",
        "count of ",
        "count ",
        "total number of ",
        "total ",
    ]
    .iter()
    .find_map(|p| text.strip_prefix(p))?
    .trim();
    value = [" are there", " do we have"]
        .iter()
        .find_map(|e| value.strip_suffix(e))
        .unwrap_or(value);
    if let Some((
        head,
        "student" | "students" | "people" | "employee" | "employees" | "patient" | "patients"
        | "user" | "users" | "customer" | "customers" | "row" | "rows" | "record" | "records",
    )) = value.rsplit_once(' ')
    {
        value = head.trim();
    }
    (!value.is_empty()).then_some(value)
}

/// # Safety
/// Same input and callback lifetime requirements as scan.
#[no_mangle]
pub unsafe extern "C" fn subject(question: *const c_char, table: *const c_char, emit: Emit) -> i32 {
    let (Some(q), Some(t)) = (read(question), read(table)) else {
        return 0;
    };
    match parse(q, t) {
        Some("rows" | "records" | "entries") => 1,
        Some(s) => {
            let Ok(value) = CString::new(s) else { return 0 };
            emit(value.as_ptr());
            2
        }
        None => 0,
    }
}

pub fn code(value: &str) -> Option<&'static str> {
    match value {
        "female" | "females" | "women" | "girls" => Some("f"),
        "male" | "males" | "men" | "boys" => Some("m"),
        _ => None,
    }
}

/// # Safety
/// Pass valid case-folded C strings. A null value requests column eligibility
/// (-1 skip, 0 generic, 1 targeted) before the warehouse enumerates its values.
#[no_mangle]
pub unsafe extern "C" fn matches(
    subject: *const c_char,
    column: *const c_char,
    value: *const c_char,
) -> i32 {
    let (Some(s), Some(col)) = (read(subject), read(column)) else {
        return -1;
    };
    let alias = code(s);
    if alias.is_some()
        && !col
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| matches!(word, "sex" | "gender"))
    {
        return -1;
    }
    let Some(v) = read(value) else {
        return alias.is_some() as i32;
    };
    (v == s || alias.is_some_and(|key| v == key || code(v) == alias)) as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn named_and_attached_counts() {
        for question in [
            "how many females are there in dataset education_students",
            "tell me the no of females",
            "count females @education_students.csv",
        ] {
            assert_eq!(parse(question, "education_students"), Some("females"));
        }
        assert_eq!(parse("show revenue", "sales"), None);
        assert_eq!(parse("count east", "sales"), Some("east"));
        assert_eq!(parse("count records", ""), Some("records"));
    }
    #[test]
    fn distinguishes_gender_codes_from_unrelated_fields() {
        unsafe {
            assert_eq!(
                matches(c"females".as_ptr(), c"sex".as_ptr(), c"f".as_ptr()),
                1
            );
            assert_eq!(
                matches(c"females".as_ptr(), c"gender".as_ptr(), c"m".as_ptr()),
                0
            );
            assert_eq!(
                matches(c"females".as_ptr(), c"grade".as_ptr(), c"f".as_ptr()),
                -1
            );
            assert_eq!(
                matches(c"east".as_ptr(), c"region".as_ptr(), c"east".as_ptr()),
                1
            );
        }
    }
    #[test]
    fn scans_nested_files() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("data");
        let mut files = vec![];
        assert!(walk(&root, ".CSV\n.tsv", |s| files.push(s.to_owned())));
        assert!(files
            .iter()
            .any(|s| s == "sample_datasets/education_students.csv"));
        assert!(files
            .iter()
            .all(|s| s.to_lowercase().ends_with(".csv") || s.to_lowercase().ends_with(".tsv")));
    }
}
