import { concatBytes, setU16 } from '../core/bits';
import { chronicleRowForItem } from '../core/chronicleCatalog';
import { parseStash, serializeStash } from '../core/d2i';
import { parseCharacter, serializeCharacter } from '../core/d2s';
import { itemBytes, itemSize, ItemMode, StorePage, withPlacement, type D2Item } from '../core/item';
import { characterGridItems, commonChecks, Occupancy, GRID_SIZE } from '../core/layout';
import { parseSwpage } from '../core/swpage';
import { parseSwvault, SwvaultError } from '../core/swvault';
import type { ChronicleGroup } from '../platform/types';
import type { Store } from './store';

export interface Partition {
  mode: 2 | 3;
  hardcore: boolean;
}

export type Selection = { characterId: string } | Partition;
export type Move = { action: 'withdraw'; key: string } | { action: 'deposit' | 'exchange'; index: number; key: string };
export interface Preview {
  id: string;
  move: Move;
  creates?: string;
  incoming?: D2Item;
  outgoing?: D2Item;
}

export interface ChronicleState {
  phase: 'idle' | 'loading' | 'ready' | 'preview' | 'committing' | 'recovering' | 'locked';
  partition?: Partition & { root: string; version: number };
  character?: { id: string; name: string };
  inventory: 'unavailable' | 'missing' | 'loaded';
  stored: readonly { key: string; item: D2Item }[];
  backpack: readonly { index: number; item: D2Item; key?: string; reason?: string }[];
  history: 'unknown';
  canWrite: false;
  reason: string;
  preview?: Preview;
}

const disabled = '尚无已验证的游戏配对样本，此平台未开放编年史写入';
const empty = (): ChronicleState => ({
  phase: 'idle', inventory: 'unavailable', stored: [], backpack: [], history: 'unknown', canWrite: false, reason: disabled,
});

function requireValid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function equal(a: Uint8Array | null, b: Uint8Array | null) {
  return a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => b[i] === v));
}

function baseName({ mode, hardcore }: Partition) {
  requireValid((mode === 2 || mode === 3) && typeof hardcore === 'boolean', '分区无效');
  return (mode === 3 ? 'Modern' : '') + 'SharedStash' + (hardcore ? 'Hard' : 'Soft') + 'CoreV2';
}

function eligible(item: D2Item) {
  if (!item.identified) return '尚未鉴定';
  if (!item.def || item.def.quest || item.def.flags.includes('Q')) return '任务物品或未知底材';
  if (!chronicleRowForItem(item)) return '仅支持目录匹配的暗金或套装件';
  if (item.mode !== ItemMode.Stored || item.page !== StorePage.Inventory) return '仅支持背包顶层实物';
  if (itemBytes(item).length > 1024) return '物品位流超过上限';
}

function decode(group: ChronicleGroup, partition: Partition) {
  const base = baseName(partition);
  requireValid(group.root && group.base === base && [base + '.d2i', base + '/' + base + '.d2i'].includes(group.stash_path),
    '共享仓库与分区不匹配');
  const path = group.character_path;
  requireValid(path === null ? group.character === null && group.pages === null :
    !!group.character && /^(?:[^./\\][^/\\]*\/)?[^./\\][^/\\]*\.d2s$/i.test(path), '角色路径无效');
  const stash = parseStash(group.stash, base + '.d2i');
  // 通用解析器会原样保留页外尾部，往返一致不能证明所有页都完整。
  requireValid(stash.trailing.length === 0, '共享仓库页不完整或含未识别的尾部数据');
  const version = stash.tabs[0].version;
  requireValid(stash.modern === (partition.mode === 3) && stash.hardcore === partition.hardcore &&
    stash.tabs.every(t => t.version === version && t.type <= 2 && t.stashFormat <= 2) &&
    equal(group.stash, serializeStash(stash)), '共享仓库版本或页面不匹配');
  const ch = group.character && parseCharacter(group.character);
  if (ch) {
    requireValid(ch.gameVersion === partition.mode && ch.hardcore === partition.hardcore && ch.version === version,
      '角色模式、普通专家分区或物品版本不符');
    requireValid(!ch.warnings.length && equal(serializeCharacter(ch), group.character), '角色校验失败');
    if (group.pages) {
      ch.stashPages = parseSwpage(group.pages, version);
      requireValid(!ch.stashPages.pending, '个人仓库有未决操作');
    }
  }
  requireValid(!group.side || group.side.length <= 1054728, '侧文件超出大小上限');
  const vault = parseSwvault(group.side ?? Uint8Array.of(83, 87, 86, 84, 1, 0, 0, 0), version);
  return { ch, vault, version };
}

// 仅预演时构造后像。未移动条目保留顺序和原始位流，不修改 codec 快照。
function encode(items: D2Item[]) {
  requireValid(items.length <= 1024, '编年史仓库已满');
  const header = Uint8Array.of(83, 87, 86, 84, 1, 0, 0, 0);
  setU16(header, 6, items.length);
  const parts: Uint8Array[] = [header];
  for (const item of items) {
    const row = chronicleRowForItem(item);
    requireValid(row, '目录键无效');
    const bytes = itemBytes(item);
    requireValid(bytes.length > 0 && bytes.length <= 1024, '物品长度无效');
    const head = new Uint8Array(6);
    head[0] = row.kind;
    setU16(head, 2, row.tableId);
    setU16(head, 4, bytes.length);
    parts.push(head, bytes);
  }
  return concatBytes(parts);
}

// 对背包与 SWVT 的完整位流逐件比较，保留重复次数和镶嵌物的位置。
function instances({ ch, vault }: ReturnType<typeof decode>) {
  const items = [...ch!.items, ...vault.entries.map(e => e.item)];
  return items.map(item => {
    const normalized = item.mode === ItemMode.Stored && item.page === StorePage.Inventory
      ? withPlacement(item, { mode: ItemMode.Stored, page: StorePage.Inventory, x: 0, y: 0 }) : item;
    return Array.from(itemBytes(normalized)).join(',');
  }).sort();
}

function plan(group: ChronicleGroup, partition: Partition, move: Move) {
  requireValid(['deposit', 'exchange', 'withdraw'].includes(move.action), '未知操作');
  const before = decode(group, partition);
  const { ch, vault } = before;
  requireValid(ch, '请先选择角色');
  const items = [...ch.items];
  const stored = vault.entries.map(e => e.item);
  const slot = vault.entries.findIndex(e => e.key === move.key);
  const outgoing = move.action === 'withdraw' ? undefined : items[move.index];
  if (move.action !== 'withdraw') {
    requireValid(Number.isInteger(move.index) && outgoing, '背包实例已变化');
    const reason = eligible(outgoing);
    requireValid(!reason, reason ?? '');
    requireValid(commonChecks(ch, outgoing, outgoing).ok, '角色物品限制或版本不兼容');
    requireValid(chronicleRowForItem(outgoing)?.key === move.key, '背包实例与目录不匹配');
  }
  requireValid(move.action === 'deposit' ? slot < 0 : slot >= 0, '目标格状态已变化，请重新选择操作');
  const { w, h } = GRID_SIZE.inventory;
  const grid = new Occupancy(w, h);
  for (const item of characterGridItems(ch, 'inventory')) {
    const size = itemSize(item);
    requireValid(grid.fits(size.w, size.h, item.x, item.y), '背包位置重叠或越界');
    grid.add(item);
  }
  let incoming: D2Item | undefined;
  if (slot >= 0) {
    const old = stored[slot];
    const reason = eligible(old);
    requireValid(!reason, reason ?? '');
    requireValid(commonChecks(ch, old, outgoing).ok, '角色物品限制或版本不兼容');
    const size = itemSize(old);
    const spot = grid.findSpot(size.w, size.h);
    requireValid(spot, '背包没有足够的连续空格');
    incoming = withPlacement(old, { ...spot, mode: ItemMode.Stored, page: StorePage.Inventory });
    items.push(incoming);
  }
  if (move.action !== 'withdraw') {
    items.splice(move.index, 1);
    if (slot < 0) stored.push(outgoing!);
    else stored[slot] = outgoing!;
  } else stored.splice(slot, 1);
  const after = { ...group, character: serializeCharacter({ ...ch, items }), side: encode(stored) };
  const checked = decode(after, partition);
  requireValid(JSON.stringify(instances(before)) === JSON.stringify(instances(checked)), '实例守恒校验失败');
  return { after, incoming, outgoing, creates: group.side === null ? group.base + '.swvault' : undefined };
}

function message(error: unknown) {
  if (error instanceof SwvaultError) return `侧文件无效（${error.code}，偏移 ${error.offset}）`;
  const text = error instanceof Error ? error.message : String(error);
  return /[\u4e00-\u9fff]/.test(text) ? text : '无法验证关联存档，请检查格式和权限';
}

export interface ChronicleResult {
  status: 'blocked' | 'cancelled' | 'committed' | 'restored' | 'unchanged';
  reason?: string;
  id?: string;
}

/** 桌面和 iOS 的唯一 UI 入口。生产环境没有可注入的写入开关。 */
export class Chronicle {
  private state = empty();
  private listeners = new Set<() => void>();
  private generation = 0;
  private loaded?: { group: ChronicleGroup; partition: Partition; revision: number; selection: Selection };

  constructor(private readonly store: Store) {}

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: ChronicleState) {
    this.state = next;
    this.listeners.forEach(fn => fn());
  }

  reset() {
    this.generation++;
    this.loaded = undefined;
    this.publish(empty());
  }

  async load(selection: Selection) {
    const generation = ++this.generation;
    this.loaded = undefined;
    this.publish({ ...empty(), phase: 'loading' });
    const { folder, platform, rev } = this.store;
    try {
      requireValid(folder && platform.readChronicleGroup, '当前平台或工作区不支持读取编年史');
      requireValid(!this.store.busy && !this.store.dirtyDocs.length, '请先完成保存或取消未保存的编辑');
      const entry = 'characterId' in selection ? this.store.docs.get(selection.characterId) : undefined;
      const character = entry?.doc?.kind === 'character' ? entry.doc : undefined;
      if ('characterId' in selection) requireValid(character && entry?.path, '角色不在当前工作区');
      const partition = 'characterId' in selection
        ? { mode: character!.gameVersion as 2 | 3, hardcore: character!.hardcore } : { ...selection };
      baseName(partition);
      const group = await platform.readChronicleGroup(folder, partition.mode, partition.hardcore, entry?.path ?? null);
      if (generation !== this.generation) return;
      requireValid(this.store.rev === rev && this.store.folder === folder, '工作区已变化，请重新加载');
      const { ch, vault, version } = decode(group, partition);
      requireValid(character ? ch && equal(serializeCharacter(character), group.character) &&
        entry!.path === folder.replace(/\/$/, '') + '/' + group.character_path : !ch, '角色内容或位置已变化');
      this.loaded = { group, partition, revision: rev, selection: { ...selection } };
      this.publish({
        ...empty(), phase: 'ready', partition: { ...partition, root: group.root, version },
        inventory: group.side === null ? 'missing' : 'loaded',
        character: ch && entry ? { id: entry.id, name: ch.name } : undefined,
        stored: vault.entries.map(({ key, item }) => ({ key, item: structuredClone(item) })),
        backpack: ch?.items.flatMap((item, index) => item.mode === ItemMode.Stored && item.page === StorePage.Inventory
          ? [{ index, item: structuredClone(item), key: chronicleRowForItem(item)?.key, reason: eligible(item) }] : []) ?? [],
      });
    } catch (error) {
      if (generation === this.generation) this.publish({ ...empty(), phase: 'locked', reason: message(error) });
    }
  }

  preview(move: Move): Preview {
    const loaded = this.loaded;
    requireValid(loaded && loaded.revision === this.store.rev && !this.store.busy && !this.store.dirtyDocs.length,
      '工作区有变化，请重新加载');
    if (this.state.phase === 'preview') this.cancel();
    const { incoming, outgoing, creates } = plan(loaded.group, loaded.partition, move);
    const preview = structuredClone({ id: crypto.randomUUID(), move, incoming, outgoing, creates });
    this.publish({ ...this.state, phase: 'preview', preview });
    return preview;
  }

  cancel(): ChronicleResult {
    if (this.state.phase === 'preview') this.publish({ ...this.state, phase: 'ready', preview: undefined });
    return { status: 'cancelled' };
  }

  async commit(id: string): Promise<ChronicleResult> {
    return { status: 'blocked', id, reason: disabled };
  }

  async recover(): Promise<ChronicleResult> {
    this.publish({ ...this.state, phase: 'recovering', preview: undefined });
    const selection = this.loaded?.selection;
    if (selection) await this.load(selection);
    else this.reset();
    return { status: 'blocked', reason: this.state.reason };
  }
}

// 事务协议仅供隔离测试。生产 Platform 没有替换、写清单或恢复 SWVT 的能力。
type Target = 'side' | 'character';
type Stage = 'prepared' | 'side' | 'character' | 'complete' | 'restored';
interface Manifest {
  id: string;
  partition: Partition;
  move: Move;
  before: ChronicleGroup;
  after: ChronicleGroup;
  stage: Stage;
}

export interface ChronicleJournal {
  // 锁覆盖依赖复读、清单、两个替换及清理。每个写操作须原子持久化后才能返回。
  exclusive<T>(run: () => Promise<T>): Promise<T>;
  read(): ChronicleGroup;
  receipt(id: string): boolean;
  pending(): string | null;
  reserve(bytes: number): void;
  persist(record: string): void;
  replace(target: Target, expected: ChronicleGroup, bytes: Uint8Array | null): void;
  finish(id: string): void;
}

function same(a: ChronicleGroup, b: ChronicleGroup) {
  return a.root === b.root && a.base === b.base && a.character_path === b.character_path &&
    a.stash_path === b.stash_path && equal(a.stash, b.stash) && equal(a.pages, b.pages) &&
    equal(a.character, b.character) && equal(a.side, b.side);
}

async function digest(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}

// 清单内嵌前后像，null 表示原先不存在。摘要同时覆盖路径、阶段及只读依赖。
async function pack(manifest: Manifest) {
  const text = JSON.stringify(manifest, (_, value) => value instanceof Uint8Array ? { bytes: Array.from(value) } : value);
  return await digest(text) + text;
}

async function unpack(record: string) {
  const text = record.slice(64);
  requireValid(await digest(text) === record.slice(0, 64), '清单或快照损坏，已锁定');
  const m: Manifest = JSON.parse(text, (_, v) => Array.isArray(v?.bytes) ? new Uint8Array(v.bytes) : v);
  requireValid(['prepared', 'side', 'character', 'complete', 'restored'].includes(m.stage) &&
    same(plan(m.before, m.partition, m.move).after, m.after), '事务内容校验失败');
  return m;
}

export async function rehearseChronicle(io: ChronicleJournal, request?: {
  id: string; partition: Partition; move: Move; expected: ChronicleGroup; confirmed: true;
}): Promise<ChronicleResult> {
  requireValid(import.meta.env.MODE === 'test', disabled);
  const command = structuredClone(request);
  return io.exclusive(async () => {
    const pending = io.pending();
    const verify = (expected: ChronicleGroup) => requireValid(same(io.read(), expected), '工作区已变化，停止覆盖');
    const save = async (m: Manifest, stage: Stage) => {
      m.stage = stage;
      const record = await pack(m);
      io.persist(record);
      requireValid(io.pending() === record, '快照复读失败');
    };
    let m: Manifest;
    if (command) {
      const { id, partition, move, expected: before, confirmed } = command;
      requireValid(confirmed === true && !!id, '尚未确认');
      if (io.receipt(id)) return { status: 'committed', id };
      requireValid(pending === null, '存在未决或失败的快照，请先处理');
      verify(before);
      const { after } = plan(before, partition, move);
      m = { id, before, after, move, partition, stage: 'prepared' };
      const size = new TextEncoder().encode(await pack(m)).length;
      io.reserve(2 * (size + 1024) + after.side.length + after.character.length);
      await save(m, 'prepared');
      let expected = before;
      for (const target of ['side', 'character'] as const) {
        verify(expected);
        io.replace(target, expected, after[target]);
        expected = { ...expected, [target]: after[target] };
        verify(expected);
        await save(m, target);
      }
    } else {
      if (pending === null) return { status: 'unchanged' };
      m = await unpack(pending);
      const current = io.read();
      const { before, after, id } = m;
      if (m.stage === 'restored') {
        verify(before);
        return { status: 'restored', id };
      }
      if (!same(current, after)) {
        requireValid(m.stage !== 'complete' && same(current, { ...before, character: current.character, side: current.side }),
          '已完成文件不符或依赖已变，保留快照');
        for (const target of ['side', 'character'] as const) {
          requireValid(equal(current[target], before[target]) || equal(current[target], after[target]),
            '发现外部修改，保留快照');
        }
        for (const target of ['character', 'side'] as const) {
          if (equal(current[target], before[target])) continue;
          verify(current);
          io.replace(target, current, before[target]);
          current[target] = before[target];
        }
        verify(before);
        await save(m, 'restored');
        return { status: 'restored', id };
      }
    }
    const actual = io.read();
    requireValid(same(actual, m.after), '后像不一致，停止覆盖');
    decode(actual, m.partition);
    await save(m, 'complete');
    verify(m.after);
    io.finish(m.id);
    return { status: 'committed', id: m.id };
  });
}
