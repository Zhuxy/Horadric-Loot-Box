import { withDemon } from '../../src/core/d2s';
import { collectPet, deploymentBlocker, parseGallery, serializeGallery, type PetEntry } from '../../src/core/petGallery';
import { WAYPOINT_NAMES, waypointLit, withWaypoint } from '../../src/core/waypoints';
import type { Platform } from '../../src/platform/types';
import { Store } from '../../src/state/store';
import { TRAY_NAME } from './model';

/** How long after the last change the save reaches disk (SPEC §8). */
const SAVE_DEBOUNCE = 500;

let lastSavedAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<void> | undefined;

export const getLastSavedAt = () => lastSavedAt;

/** Debounced real-time save: every change is written ~500 ms later, no save button. */
export function scheduleSave(store: Store) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void flushSave(store), SAVE_DEBOUNCE);
}

/** Writes now (app going to the background, settings actions, undo). */
export async function flushSave(store: Store, isRetry = false): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
  }
  if (inFlight) {
    // a rejected save must never wedge later saves: swallow here, state is re-checked below
    try {
      await inFlight;
    } catch {
      /* saveAll reports its own failures */
    }
    if (store.hasPendingChanges) await flushSave(store, isRetry);
    return;
  }
  if (!store.hasPendingChanges) return;
  const run = store.saveAll();
  inFlight = run;
  try {
    await run;
  } catch {
    /* saveAll reports its own failures; the finally keeps future saves possible */
  } finally {
    if (inFlight === run) inFlight = undefined;
  }
  if (!store.hasPendingChanges) {
    lastSavedAt = Date.now();
    // saveAll already emits; this one makes the header pick up the new time
    store.emit();
  } else if (!isRetry) {
    // still dirty — the save failed, or edits landed mid-write (they stay dirty by design):
    // one delayed retry; after that, the next edit's scheduleSave is the retry path
    timer = setTimeout(() => void flushSave(store, true), 2000);
  }
}

const galleryName = 'HLB-PetGallery';

export class MobileStore extends Store {
  constructor(platform: Platform) {
    super(platform);
    // The copied resource directory is resolved afresh on every launch.
    // Avoid racing Store.openFolder's background load of a stale saved path.
    this.settings.artPath = undefined;
    // The mobile UI has no read-only switch; never start in a mode the player can't leave.
    this.settings.readOnly = false;
    // Game art when loaded, glyph tiles when not (SPEC §13); no per-device switch.
    this.settings.itemView = 'art';
  }

  gallery: PetEntry[] = [];
  galleryError = '陈列室尚未载入';
  private galleryPath?: string;
  private savedGallery = this.gallery;

  protected override get sideFileDirty() { return this.savedGallery !== this.gallery; }

  // iOS exposes atomic app-private JSON via listVaults/writeVault. Reserve a
  // separate file and remove it before the ordinary vault parser sees it.
  protected override async vaultFiles(folder: string) {
    this.gallery = this.savedGallery = [];
    this.galleryPath = undefined;
    this.galleryError = '陈列室读取失败，已停止写入';
    const files = await this.platform.listVaults(folder).catch(() => undefined);
    if (!files) return [];
    this.galleryError = '';
    const candidates = files.filter(f => /^HLB-PetGallery(?: \(\d+\))?\.hlb\.json$/i.test(f.name));
    const excluded = new Set<string>();
    for (const file of candidates) {
      try {
        const text = await this.platform.readText(file.path);
        const data = JSON.parse(text);
        if (data?.format === 'horadric-loot-box' || data?.format === 'horadric-vault') continue;
        excluded.add(file.path);
        if (this.galleryPath) throw new Error();
        this.gallery = this.savedGallery = parseGallery(text);
        this.galleryPath = file.path;
      } catch {
        excluded.add(file.path);
        this.galleryError = '陈列室文件损坏、重复或无法读取，已停止写入';
      }
    }
    return files.filter(f => !excluded.has(f.path));
  }

  protected override prepareSideFile() {
    if (!this.sideFileDirty) return;
    if (this.galleryError || !this.folder) throw new Error('陈列室未就绪');
    const entries = this.gallery, folder = this.folder;
    const text = serializeGallery(entries);
    parseGallery(text);
    const write = async (list: PetEntry[], json: string) => {
      this.galleryPath = await this.platform.writeVault(folder, galleryName, json, this.galleryPath);
      this.savedGallery = list;
    };
    // When undoing a saved replacement, keep the backup pet on disk until
    // the character has been restored. A mixed batch may also add new pets.
    const ids = new Set(entries.map(e => e.uid));
    const removed = this.savedGallery.filter(e => !ids.has(e.uid));
    if (!removed.length || !this.dirtyDocs.some(d => d.doc?.kind === 'character'))
      return { before: () => write(entries, text) };

    const interim = [...entries, ...removed];
    return {
      before: interim.length > this.savedGallery.length ? () => write(interim, serializeGallery(interim)) : undefined,
      after: () => write(entries, text),
    };
  }

  get galleryBlocker() {
    if (this.galleryError) return this.galleryError;
    if (this.settings.readOnly || !this.platform.canWrite && this.platform.id !== 'demo') return '当前为只读模式';
    if (!this.folder) return '存档目录未就绪';
    if (this.busy) return '正在读写文件，请稍后再试';
    return '';
  }

  changePet(id: string, action: { type: 'collect' } | { type: 'delete'; entry: PetEntry; confirmed: boolean }
    | { type: 'deploy'; entry: PetEntry; replace?: 'keep' | 'discard' }) {
    const doc = this.docs.get(id);
    const ch = doc?.doc;
    if (!doc || ch?.kind !== 'character') return false;
    try {
      if (this.galleryBlocker) throw new Error(this.galleryBlocker);
      const old = this.gallery;
      let next = old;
      let replacement: typeof ch | undefined;
      if (action.type === 'collect') {
        next = collectPet(old, ch);
        if (next === old) {
          this.toast('info', '这只恶魔已收藏');
          return false;
        }
      } else {
        if (!old.includes(action.entry)) throw new Error('收藏已变化，请重新选择');
        if (action.type === 'delete') {
          if (!action.confirmed) return false;
          next = old.filter(e => e !== action.entry);
        } else {
          const blocker = deploymentBlocker(ch, action.entry);
          if (blocker) throw new Error(blocker);
          if (ch.follower?.status === 'bound') {
            if (action.replace !== 'keep' && action.replace !== 'discard') throw new Error('请先确认替换当前宠物');
            if (action.replace === 'keep') next = collectPet(old, ch);
          }
          replacement = withDemon(ch, action.entry.payload);
        }
      }
      const label = { collect: '收藏宠物', delete: '删除收藏', deploy: '部署宠物' }[action.type];
      this.snapshot(label, replacement ? [id] : [], () => {
        this.gallery = old;
        // An in-flight save may still land after undo, before saves increments.
        if (replacement && this.busy) doc.dirty = true;
      });
      this.gallery = next;
      if (replacement) {
        Object.assign(ch, replacement);
        doc.dirty = true;
      }
      scheduleSave(this);
      this.toast('success', { collect: '已收藏副本，角色绑定不变', delete: '已删除收藏，角色绑定不变', deploy: '已部署，收藏保留，待保存' }[action.type]);
      return true;
    } catch (error) {
      this.toast('error', (error as Error).message);
      return false;
    }
  }

  lightWaypoint(id: string, act: number, index: number, difficulty: number) {
    const doc = this.docs.get(id);
    const ch = doc?.doc;
    if (!doc || ch?.kind !== 'character') return false;
    try {
      if (this.galleryBlocker) throw new Error(this.galleryBlocker);
      const lit = !waypointLit(ch, act, index, difficulty);
      const label = `${lit ? '点亮' : '熄灭'}${['普通', '噩梦', '地狱'][difficulty]}${WAYPOINT_NAMES[act - 1][index]}`;
      this.snapshot(label, [id], () => { if (this.busy) doc.dirty = true; });
      Object.assign(ch, withWaypoint(ch, act, index, difficulty, lit));
      doc.dirty = true;
      scheduleSave(this);
      this.toast('success', `${label}，待保存`);
      return true;
    } catch (error) {
      this.toast('error', (error as Error).message);
      return false;
    }
  }

  private saving?: Promise<void>;

  override saveAll(): Promise<void> {
    // A direct save and a background flush must wait for the same write.
    if (this.saving) return this.saving;
    if (this.busy) return Promise.resolve();
    this.saving = super.saveAll().finally(() => { this.saving = undefined; });
    return this.saving;
  }

  protected emptyFolderMessage = '';

  /** Real-time saves are silent: the top bar already shows the save state. */
  override toast(kind: 'info' | 'error' | 'success', text: string) {
    if (kind === 'success' && /^Saved \d+ file/.test(text)) return;
    // The store's desktop wording talks about Ctrl+Z and saving later; mobile writes immediately.
    const mobile = text
      .replace(/^Undid: (收藏宠物|删除收藏|部署宠物)$/, '已撤销$1')
      .replace(/^Save failed: /, '保存失败，修改仍待保存：')
      .replace(/Undo with Ctrl\+Z; nothing is written until you save\.?/g, '可以撤销；修改会实时保存。')
      .replace(/Undo with Ctrl\+Z\.?/g, '可以撤销。')
      .replace(/; nothing is written until you save\.?/g, '。');
    super.toast(kind, mobile);
  }

  async openFolder(folder: string) {
    if (this.sideFileDirty) await flushSave(this);
    if (this.sideFileDirty) throw new Error('陈列室尚未保存，无法重新载入');
    await super.openFolder(folder);
    // The tray is an app-private vault document, always present, saved with its items.
    this.ensureTray();
    this.ensureVault();
    lastSavedAt = Date.now();
    this.emit();
  }

  /** The tray lives in a vault-format file, created on first launch. */
  ensureTray(): string {
    for (const [id, e] of this.docs) {
      if (e.doc?.kind === 'vault' && e.doc.name === TRAY_NAME) return id;
    }
    return this.addVault(TRAY_NAME, false, false);
  }

  /** The vault tab needs at least one real vault (the tray is hidden from it). */
  private ensureVault() {
    for (const e of this.docs.values()) {
      if (e.doc?.kind === 'vault' && e.doc.name !== TRAY_NAME) return;
    }
    this.addVault('MainVault', false, false);
  }
}
