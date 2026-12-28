//! Reads the index of a bounded V6 entry leaf, borrowing each row's JSON payload.
mod compact;
mod dense;
mod sparse;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::cell::RefCell;

const PAGE_BYTES: usize = 256 * 1024;
const PAGE_ROWS: usize = 256;
const ENTRY_ID_BYTES: usize = 28;
const MAX_SEQUENCE: u64 = (1 << 53) - 1;

// A scan returns its row count, or -1 to use the JS reader. The output starts with depth,
// followed by five u32 words per row: key offset, value offset, value length, sequence lo/hi.
thread_local! {
    static INPUT: RefCell<[u8; PAGE_BYTES]> = const { RefCell::new([0; PAGE_BYTES]) };
    static OUTPUT: RefCell<[u32; 1 + PAGE_ROWS * 5]> = const {
        RefCell::new([0; 1 + PAGE_ROWS * 5])
    };
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page<'a> {
    kind: &'a str,
    depth: u8,
    #[serde(borrow)]
    rows: Vec<(&'a str, u64, &'a RawValue)>,
}

#[unsafe(no_mangle)]
pub extern "C" fn input_ptr() -> *mut u8 {
    INPUT.with(|input| input.borrow_mut().as_mut_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn output_ptr() -> *const u32 {
    OUTPUT.with(|output| output.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn scan_page(size: usize) -> i32 {
    INPUT.with_borrow(|input| {
        OUTPUT.with_borrow_mut(|output| {
            input
                .get(..size)
                .and_then(|bytes| index_page(bytes, output))
                .map_or(-1, |count| count as i32)
        })
    })
}

fn index_page(bytes: &[u8], output: &mut [u32; 1 + PAGE_ROWS * 5]) -> Option<usize> {
    if bytes.len() > PAGE_BYTES || bytes.first() != Some(&b'{') {
        return None;
    }
    let text = std::str::from_utf8(bytes).ok()?;
    compact::scan(text, output).or_else(|| index_legacy(text, output))
}

fn index_legacy(text: &str, output: &mut [u32; 1 + PAGE_ROWS * 5]) -> Option<usize> {
    let bytes = text.as_bytes();
    let page: Page<'_> = serde_json::from_str(text).ok()?;
    if page.kind != "collection-leaf" || page.rows.len() > PAGE_ROWS {
        return None;
    }
    // For this subset, compact JSON.stringify can only shrink the checked input. Decimals,
    // exponents and longer integers may grow after JS number conversion and use its exact check.
    if !only_short_integers(bytes) {
        return None;
    }

    output[0] = u32::from(page.depth);
    let base = text.as_ptr() as usize;
    let mut previous = "";
    for (index, &(key, sequence, raw)) in page.rows.iter().enumerate() {
        if key <= previous
            || key.len() != ENTRY_ID_BYTES
            || !key.starts_with("mem_")
            || !key.as_bytes()[4..]
                .iter()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            || sequence > MAX_SEQUENCE
        {
            return None;
        }
        previous = key;
        let payload = raw.get();
        let start = 1 + index * 5;
        output[start..start + 5].copy_from_slice(&[
            (key.as_ptr() as usize - base) as u32,
            (payload.as_ptr() as usize - base) as u32,
            payload.len() as u32,
            sequence as u32,
            (sequence >> 32) as u32,
        ]);
    }
    Some(page.rows.len())
}

fn only_short_integers(json: &[u8]) -> bool {
    let mut bytes = json.iter().copied().peekable();
    while let Some(byte) = bytes.next() {
        match byte {
            b'"' => {
                while let Some(byte) = bytes.next() {
                    match byte {
                        b'\\' => {
                            bytes.next();
                        }
                        b'"' => break,
                        _ => {}
                    }
                }
            }
            b'0'..=b'9' => {
                let mut digits = 1;
                while bytes.next_if(u8::is_ascii_digit).is_some() {
                    digits += 1;
                }
                if digits > 15 || matches!(bytes.peek(), Some(b'.' | b'e' | b'E')) {
                    return false;
                }
            }
            _ => {}
        }
    }
    true
}
