//! On-disk framing for WAL entries and segment file bookkeeping.
//!
//! Every segment file starts with an 8-byte magic (`LFWAL002`) so a format
//! change fails loudly instead of misreading old bytes. Each entry is
//! `[len: u32 LE][index: u64 LE][term: u64 LE][kind: u8][crc32: u32 LE][payload]`,
//! where the CRC covers `index`, `term`, `kind`, and `payload` so a corrupted
//! header is also caught. `index` is the gap-free log position and `term` the
//! consensus term under which the entry was appended; single-instance logs
//! carry term `0` throughout. Segments are named `{start_index:020}.wal`; the
//! fixed-width, zero-padded name means lexicographic and numeric ordering
//! agree.

use std::fs;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::error::WalError;

pub(crate) const SEGMENT_MAGIC: [u8; 8] = *b"LFWAL002";
const LEN_BYTES: usize = 4;
const INDEX_BYTES: usize = 8;
const TERM_BYTES: usize = 8;
const KIND_BYTES: usize = 1;
const CRC_BYTES: usize = 4;
const ENTRY_HEADER_LEN: usize = LEN_BYTES + INDEX_BYTES + TERM_BYTES + KIND_BYTES + CRC_BYTES;
pub(crate) const ENTRY_HEADER_BYTES: u64 = ENTRY_HEADER_LEN as u64;
pub(crate) const MAX_ENTRY_BYTES: usize = 64 * 1024 * 1024;

/// What a log entry's payload means to the state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum EntryKind {
    /// A complete engine transition record.
    Normal = 0,
    /// A consensus membership change; carries no engine transition. The
    /// engine advances past it without applying anything.
    ConfChange = 1,
}

impl EntryKind {
    fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            0 => Some(Self::Normal),
            1 => Some(Self::ConfChange),
            _ => None,
        }
    }
}

/// One durable log entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalEntry {
    pub index: u64,
    pub term: u64,
    pub kind: EntryKind,
    pub payload: Vec<u8>,
}

pub(crate) enum ReadOutcome {
    Entry(WalEntry),
    /// Clean end of this segment: no partial entry was started.
    Eof,
    /// The segment ends mid-entry - the writer crashed (or was killed)
    /// after writing some but not all of an entry's bytes. This is
    /// expected at the tail of the last segment after an unclean shutdown
    /// and is not corruption: everything up to here is still valid.
    Truncated,
}

#[derive(Debug, thiserror::Error)]
enum InvalidEntry {
    #[error("wal entry crc mismatch")]
    Checksum,
    #[error("unknown wal entry kind {0}")]
    Kind(u8),
}

struct EntryHeader {
    len: usize,
    index: u64,
    term: u64,
    kind: u8,
    crc: u32,
}

impl EntryHeader {
    fn decode(bytes: &[u8; ENTRY_HEADER_LEN]) -> Self {
        let (len, rest) = bytes.split_first_chunk::<LEN_BYTES>().unwrap();
        let (index, rest) = rest.split_first_chunk::<INDEX_BYTES>().unwrap();
        let (term, rest) = rest.split_first_chunk::<TERM_BYTES>().unwrap();
        let (kind, crc) = rest.split_first_chunk::<KIND_BYTES>().unwrap();
        Self {
            len: u32::from_le_bytes(*len) as usize,
            index: u64::from_le_bytes(*index),
            term: u64::from_le_bytes(*term),
            kind: kind[0],
            crc: u32::from_le_bytes(crc.try_into().unwrap()),
        }
    }
}

pub(crate) enum HeaderOutcome {
    Valid,
    /// The file ends before a complete magic - a crash between segment
    /// creation and the header write. The file holds no entries.
    Truncated,
    /// Empty file: created but never written. Equivalent to `Truncated`
    /// for readers, distinguished only for clearer diagnostics.
    Empty,
}

/// Reads and verifies the segment magic. A wrong magic is corruption (or a
/// foreign/old-format file) and fails loudly.
pub(crate) fn read_segment_header<R: Read>(r: &mut R) -> io::Result<HeaderOutcome> {
    let mut magic = [0u8; SEGMENT_MAGIC.len()];
    let read = read_up_to(r, &mut magic)?;
    if read == 0 {
        return Ok(HeaderOutcome::Empty);
    }
    if read < magic.len() {
        return Ok(HeaderOutcome::Truncated);
    }
    if magic != SEGMENT_MAGIC {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "bad segment magic {:02x?}; expected {:02x?} - not a {} segment",
                magic,
                SEGMENT_MAGIC,
                std::str::from_utf8(&SEGMENT_MAGIC).expect("magic is ascii"),
            ),
        ));
    }
    Ok(HeaderOutcome::Valid)
}

pub(crate) fn read_entry<R: Read>(r: &mut R) -> io::Result<ReadOutcome> {
    let mut bytes = [0; ENTRY_HEADER_LEN];
    let header_bytes = read_up_to(r, &mut bytes)?;
    if header_bytes == 0 {
        return Ok(ReadOutcome::Eof);
    }
    if header_bytes < ENTRY_HEADER_LEN {
        return Ok(ReadOutcome::Truncated);
    }
    let EntryHeader {
        len,
        index,
        term,
        kind,
        crc,
    } = EntryHeader::decode(&bytes);
    if len > MAX_ENTRY_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("wal entry length {len} exceeds limit {MAX_ENTRY_BYTES}"),
        ));
    }

    let mut payload = vec![0u8; len];
    if read_up_to(r, &mut payload)? < len {
        return Ok(ReadOutcome::Truncated);
    }

    if entry_crc(&index.to_le_bytes(), &term.to_le_bytes(), kind, &payload) != crc {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            InvalidEntry::Checksum,
        ));
    }
    let kind = EntryKind::from_byte(kind)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, InvalidEntry::Kind(kind)))?;

    Ok(ReadOutcome::Entry(WalEntry {
        index,
        term,
        kind,
        payload,
    }))
}

pub(crate) fn entry_crc(index: &[u8; 8], term: &[u8; 8], kind: u8, payload: &[u8]) -> u32 {
    let mut hasher = crc32fast::Hasher::new();
    hasher.update(index);
    hasher.update(term);
    hasher.update(&[kind]);
    hasher.update(payload);
    hasher.finalize()
}

/// Reads until `buf` is full or EOF and returns the number of bytes read.
fn read_up_to<R: Read>(r: &mut R, buf: &mut [u8]) -> io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        match r.read(&mut buf[total..]) {
            Ok(0) => return Ok(total),
            Ok(n) => total += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(total)
}

pub(crate) fn segment_path(dir: &Path, start_seq: u64) -> PathBuf {
    dir.join(format!("{start_seq:020}.wal"))
}

/// Lists segment files in `dir`, sorted by their starting sequence number.
pub(crate) fn list_segments(dir: &Path) -> Result<Vec<(u64, PathBuf)>, WalError> {
    let mut segments = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let Some(name) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if path.extension().and_then(|e| e.to_str()) != Some("wal") {
            continue;
        }
        if let Ok(start_seq) = name.parse::<u64>() {
            segments.push((start_seq, path));
        }
    }
    segments.sort_by_key(|(seq, _)| *seq);
    Ok(segments)
}

/// Repairs torn tails, validates sequence continuity, and returns the
/// highest entry. Fully framed CRC and kind failures are repairable only
/// in the last segment and only if no intact frame follows them.
///
/// Older versions could create a later segment after reopening a truncated
/// one, so repair continues across segment boundaries instead of assuming a
/// partial entry can only occur in the numerically last file.
pub(crate) fn repair_tail_and_max_seq(dir: &Path) -> Result<Option<(u64, u64)>, WalError> {
    let mut max: Option<(u64, u64)> = None;
    let segments = list_segments(dir)?;
    for (position, (start, path)) in segments.iter().enumerate() {
        let last = position + 1 == segments.len();
        let file = fs::OpenOptions::new().read(true).write(true).open(path)?;
        let mut reader = BufReader::new(file);
        match read_segment_header(&mut reader).map_err(|error| entry_error(path, error))? {
            HeaderOutcome::Valid => {}
            HeaderOutcome::Empty => continue,
            HeaderOutcome::Truncated => {
                tracing::warn!(
                    path = %path.display(),
                    "repairing segment with an incomplete header (crash during creation)"
                );
                reader.get_ref().set_len(0)?;
                reader.get_ref().sync_data()?;
                continue;
            }
        }
        let mut valid_len = reader.stream_position()?;
        loop {
            let damage = match read_entry(&mut reader) {
                Ok(ReadOutcome::Entry(entry)) => {
                    if let Some((previous, _)) = max {
                        let expected =
                            previous.checked_add(1).ok_or(WalError::SequenceExhausted)?;
                        if entry.index != expected {
                            return Err(WalError::Corrupt {
                                path: path.clone(),
                                reason: format!(
                                    "non-contiguous sequence: expected {expected}, found {}",
                                    entry.index
                                ),
                            });
                        }
                    }
                    max = Some((entry.index, entry.term));
                    valid_len = reader.stream_position()?;
                    continue;
                }
                Ok(ReadOutcome::Eof) => break,
                Ok(ReadOutcome::Truncated) => None,
                Err(error) if last && error.get_ref().is_some_and(|e| e.is::<InvalidEntry>()) => {
                    Some(error)
                }
                Err(error) => return Err(entry_error(path, error)),
            };
            let missing = max.map_or(*start, |(index, _)| index.saturating_add(1));
            if has_entry_after(&mut reader, valid_len, missing)? {
                return Err(WalError::Corrupt {
                    path: path.clone(),
                    reason: format!("invalid entry at byte {valid_len} followed by a valid entry"),
                });
            }
            tracing::warn!(
                path = %path.display(),
                valid_len,
                error = ?damage,
                "repairing torn wal entry tail"
            );
            reader.get_ref().set_len(valid_len)?;
            reader.get_ref().sync_data()?;
            break;
        }
    }
    Ok(max)
}

/// Looks for a later intact frame without using the damaged entry's length.
/// A candidate must fit in the file and have an index within the number of
/// entries that could fit in the suffix. This avoids reading arbitrary
/// payloads at offsets that cannot be WAL entry boundaries.
fn has_entry_after(
    reader: &mut BufReader<fs::File>,
    damaged: u64,
    missing: u64,
) -> io::Result<bool> {
    let end = reader.get_ref().metadata()?.len();
    let max_index = missing.saturating_add((end - damaged) / ENTRY_HEADER_BYTES);
    let mut base = damaged + 1;
    let mut bytes = [0; 8192 + ENTRY_HEADER_LEN - 1];
    while end - base >= ENTRY_HEADER_BYTES {
        reader.seek(SeekFrom::Start(base))?;
        let read = read_up_to(reader, &mut bytes)?;
        for (offset, candidate) in bytes[..read]
            .array_windows::<ENTRY_HEADER_LEN>()
            .enumerate()
        {
            let header = EntryHeader::decode(candidate);
            let position = base + offset as u64;
            if header.index <= missing
                || header.index > max_index
                || EntryKind::from_byte(header.kind).is_none()
                || header.len > MAX_ENTRY_BYTES
                || header.len as u64 > end - position - ENTRY_HEADER_BYTES
            {
                continue;
            }
            reader.seek(SeekFrom::Start(position))?;
            match read_entry(reader) {
                Ok(ReadOutcome::Entry(_)) => return Ok(true),
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::InvalidData => {}
                Err(error) => return Err(error),
            }
        }
        if read < bytes.len() {
            break;
        }
        base += (read - ENTRY_HEADER_LEN + 1) as u64;
    }
    Ok(false)
}

/// Removes every entry with `index >= from_index` from the durable log: later
/// segments are deleted whole, and the segment containing `from_index` is cut
/// at the boundary. This is the consensus conflict path - a follower
/// discarding an uncommitted suffix that a new leader's log supersedes. The
/// caller (the writer thread) must have flushed and must reopen its active
/// segment afterwards.
pub(crate) fn truncate_entries_from(dir: &Path, from_index: u64) -> Result<(), WalError> {
    let mut removed_any = false;
    let mut cut = false;
    for (start_seq, path) in list_segments(dir)? {
        if cut || start_seq >= from_index {
            remove_segment(&path)?;
            removed_any = true;
            continue;
        }
        // This segment starts below the truncation point but may reach it.
        // One reclaimed concurrently held only snapshot-covered entries.
        let file = match fs::OpenOptions::new().read(true).write(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        let mut reader = BufReader::new(file);
        match read_segment_header(&mut reader).map_err(|error| entry_error(&path, error))? {
            HeaderOutcome::Valid => {}
            HeaderOutcome::Empty | HeaderOutcome::Truncated => continue,
        }
        let mut keep_len = reader.stream_position()?;
        loop {
            match read_entry(&mut reader).map_err(|error| entry_error(&path, error))? {
                ReadOutcome::Entry(entry) if entry.index < from_index => {
                    keep_len = reader.stream_position()?;
                }
                ReadOutcome::Entry(_) => {
                    reader.get_ref().set_len(keep_len)?;
                    reader.get_ref().sync_data()?;
                    cut = true;
                    break;
                }
                ReadOutcome::Eof | ReadOutcome::Truncated => break,
            }
        }
    }
    if removed_any {
        fs::File::open(dir)?.sync_all()?;
    }
    Ok(())
}

/// Removes every segment file in `dir`. This is the consensus
/// snapshot-transfer path: an installed snapshot supersedes the entire local
/// log, so no existing entry survives. The caller (the writer thread) reopens
/// a fresh active segment starting after the snapshot boundary afterwards.
pub(crate) fn discard_all_segments(dir: &Path) -> Result<(), WalError> {
    let mut removed_any = false;
    for (_, path) in list_segments(dir)? {
        remove_segment(&path)?;
        removed_any = true;
    }
    if removed_any {
        fs::File::open(dir)?.sync_all()?;
    }
    Ok(())
}

/// Removes a segment file, treating one that is already gone as removed:
/// [`prune_segments_through`] may run off the writer thread, racing the
/// writer's own truncation or snapshot discard.
fn remove_segment(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// Reclaims complete, closed segments covered by `snapshot_seq`. The last
/// segment is retained because it may be the writer's active file. Callers
/// use a writer checkpoint before this function, so that last segment starts
/// strictly after the snapshot boundary.
pub(crate) fn prune_segments_through(dir: &Path, snapshot_seq: u64) -> Result<usize, WalError> {
    let segments = list_segments(dir)?;
    let mut removed = 0;
    // Sequences are contiguous across segments (truncation cuts entries and
    // restarts at the cut), so every entry in a segment precedes the next
    // segment's start - no segment needs reading. The last segment is the
    // writer's (possibly active) file and never a candidate.
    for pair in segments.windows(2) {
        let ((_, path), (next_start, _)) = (&pair[0], &pair[1]);
        if next_start.saturating_sub(1) > snapshot_seq {
            break;
        }
        remove_segment(path)?;
        removed += 1;
    }
    if removed > 0 {
        fs::File::open(dir)?.sync_all()?;
    }
    Ok(removed)
}

pub(crate) fn entry_error(path: &Path, error: io::Error) -> WalError {
    if error.kind() == io::ErrorKind::InvalidData {
        WalError::Corrupt {
            path: path.to_path_buf(),
            reason: error.to_string(),
        }
    } else {
        WalError::Io(error)
    }
}
