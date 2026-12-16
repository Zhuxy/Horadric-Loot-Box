#[path = "../src/chronicle.rs"]
mod chronicle;

#[cfg(unix)]
#[test]
fn reads_only_one_bound_group() {
    use std::{fs, os::unix::fs::symlink};
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("hlb-synthetic-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let base = "ModernSharedStashSoftCoreV2";
    let nested = root.join(base);
    let flat = root.join(format!("{base}.d2i"));
    let side = root.join(format!("{base}.swvault"));
    let character = root.join("Test.d2s");
    let read = || {
        chronicle::read_group(
            root.display().to_string(),
            3,
            false,
            Some(character.display().to_string()),
        )
    };
    assert!(read().is_err());
    chronicle::bind(&root);
    fs::write(&character, b"synthetic").unwrap();
    assert!(read().is_err());
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join(flat.file_name().unwrap()), b"page").unwrap();
    let group = read().unwrap();
    assert!(group.side.is_none() && !side.exists());
    assert_eq!(group.stash, b"page");
    fs::write(nested.join("Test.d2s"), b"duplicate").unwrap();
    assert!(read().is_err());
    fs::remove_file(nested.join("Test.d2s")).unwrap();
    fs::write(&flat, b"duplicate").unwrap();
    assert!(read().is_err());
    fs::remove_file(&flat).unwrap();
    symlink(&character, &side).unwrap();
    assert!(read().is_err());
    fs::remove_file(&side).unwrap();
    fs::hard_link(&character, &side).unwrap();
    assert!(read().is_err());
    fs::remove_file(&side).unwrap();
    fs::write(&side, vec![0; 1054729]).unwrap();
    assert!(read().is_err());
    fs::write(&side, b"SWVT\x01\0\0\0").unwrap();
    assert_eq!(read().unwrap().side.unwrap().len(), 8);
    assert!(chronicle::read_group(
        root.display().to_string(),
        3,
        false,
        Some("../Test.d2s".into())
    )
    .is_err());
    assert!(chronicle::read_group(root.display().to_string(), 2, false, None).is_err());
    assert!(chronicle::read_group(root.display().to_string(), 3, true, None).is_err());
    let lock = chronicle::exclusive().unwrap();
    assert!(read().is_err());
    drop(lock);
    chronicle::bind(&nested);
    assert!(read().is_err());
    fs::remove_dir_all(root).unwrap();
}
