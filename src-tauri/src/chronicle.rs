//! 仅允许读取最近一次列出的工作区。没有 SWVT 写命令。
use std::fs::{self, File, Metadata};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

static WORKSPACE: Mutex<Option<(PathBuf, String)>> = Mutex::new(None);
static ACCESS: Mutex<()> = Mutex::new(());

pub fn exclusive() -> Result<MutexGuard<'static, ()>, String> {
    ACCESS
        .try_lock()
        .map_err(|_| "工作区正在保存、备份或同步".into())
}

fn denied(_: std::io::Error) -> String {
    "无法访问工作区，请检查权限和文件是否仍在原位".into()
}

#[cfg(unix)]
fn identity(m: &Metadata) -> Result<String, String> {
    use std::os::unix::fs::MetadataExt;
    if m.is_file() && m.nlink() != 1 {
        return Err("拒绝硬链接".into());
    }
    Ok(format!("{}:{}", m.dev(), m.ino()))
}

#[cfg(not(unix))]
fn identity(_: &Metadata) -> Result<String, String> {
    Err("此平台尚未支持编年史路径校验".into())
}

fn check(p: &Path, dir: bool) -> Result<String, String> {
    let m = fs::symlink_metadata(p).map_err(denied)?;
    if (if dir { !m.is_dir() } else { !m.is_file() })
        || p.canonicalize().map_err(denied)?.as_os_str() != p.as_os_str()
    {
        return Err("路径包含链接、别名或类型不匹配".into());
    }
    identity(&m)
}

pub fn bind(root: &Path) {
    if let Ok(mut current) = WORKSPACE.lock() {
        *current = check(root, true).ok().map(|id| (root.to_owned(), id));
    }
}

fn exists_exact(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(denied(e)),
    }
}

fn read_checked(p: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let id = check(p, false)?;
    let file = File::open(p).map_err(denied)?;
    let m = file.metadata().map_err(denied)?;
    if id != identity(&m)? || m.len() > limit {
        return Err("文件身份变化或超过大小上限".into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(denied)?;
    if bytes.len() as u64 != m.len() || id != check(p, false)? {
        return Err("读取期间文件已变化".into());
    }
    Ok(bytes)
}

#[derive(serde::Serialize)]
pub struct Group {
    pub root: String,
    pub base: String,
    pub stash_path: String,
    pub character_path: Option<String>,
    pub character: Option<Vec<u8>>,
    pub stash: Vec<u8>,
    pub side: Option<Vec<u8>>,
    pub pages: Option<Vec<u8>>,
}

pub fn read_group(
    folder: String,
    mode: u8,
    hardcore: bool,
    character: Option<String>,
) -> Result<Group, String> {
    let _access = exclusive()?;
    let current = WORKSPACE.lock().map_err(|_| "工作区不可用")?;
    let (root, id) = current.as_ref().ok_or("未绑定安全工作区")?;
    if root.as_os_str() != Path::new(&folder).as_os_str() || check(root, true)? != *id {
        return Err("工作区已变化，请重新打开".into());
    }
    let prefix = match mode {
        2 => "",
        3 => "Modern",
        _ => return Err("不支持此模式".into()),
    };
    let base = format!(
        "{}SharedStash{}CoreV2",
        prefix,
        if hardcore { "Hard" } else { "Soft" }
    );
    let stash_name = format!("{base}.d2i");
    let side_name = format!("{base}.swvault");
    let mut stash = None;
    let mut selected = None;
    let mut matching_characters = 0;
    let wanted = character
        .as_deref()
        .and_then(|path| Path::new(path).file_name());
    // 与普通加载器相同，只遍历根及一级可见目录。遇到含糊候选绝不择一。
    let mut dirs = vec![root.clone()];
    while let Some(dir) = dirs.pop() {
        check(&dir, true)?;
        for entry in fs::read_dir(&dir).map_err(denied)? {
            let entry = entry.map_err(denied)?;
            let p = entry.path();
            let name = entry.file_name();
            let name = name.to_str().ok_or("文件名编码无效")?;
            if name.starts_with('.') {
                continue;
            }
            let ty = entry.file_type().map_err(denied)?;
            if ty.is_symlink() {
                return Err("工作区包含符号链接".into());
            }
            if name.eq_ignore_ascii_case(&stash_name) {
                if name != stash_name
                    || (dir != *root && dir != root.join(&base))
                    || stash.replace(p.clone()).is_some()
                {
                    return Err("共享仓库路径异常或存在多个候选".into());
                }
            } else if name.eq_ignore_ascii_case(&side_name) && (name != side_name || dir != *root) {
                return Err("侧文件必须位于授权根目录且名称完全一致".into());
            }
            if ty.is_dir() && dir == *root {
                dirs.push(p.clone());
            }
            if wanted.is_some_and(|w| w.eq_ignore_ascii_case(entry.file_name().as_os_str()))
                && name.to_ascii_lowercase().ends_with(".d2s")
            {
                matching_characters += 1;
                if character.as_deref() == p.to_str() {
                    selected = Some(p);
                }
            }
        }
    }
    let stash = stash.ok_or("缺少关联共享仓库")?;
    if matching_characters > 1 {
        return Err("存在同名角色，无法唯一绑定".into());
    }
    if character.is_some() && selected.is_none() {
        return Err("角色不在工作区".into());
    }
    let side = root.join(&side_name);
    let pages = selected.as_ref().map(|p| p.with_extension("swpage"));
    let limit = 16 * 1024 * 1024;
    let group = Group {
        root: id.clone(),
        base,
        stash_path: stash
            .strip_prefix(root)
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        character_path: selected
            .as_ref()
            .map(|p| p.strip_prefix(root).unwrap().to_string_lossy().into_owned()),
        character: selected
            .as_ref()
            .map(|p| read_checked(p, limit))
            .transpose()?,
        stash: read_checked(&stash, limit)?,
        side: if exists_exact(&side)? {
            Some(read_checked(&side, 1_054_728)?)
        } else {
            None
        },
        pages: match pages {
            Some(p) if exists_exact(&p)? => Some(read_checked(&p, limit)?),
            _ => None,
        },
    };
    if check(root, true)? != *id {
        return Err("工作区身份已变化".into());
    }
    Ok(group)
}
