import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArtIndex } from '../../src/art';
import { chronicleRow, type ChronicleKind, type ChronicleRow } from '../../src/core/chronicleCatalog';
import { categoryOf, type Category } from '../../src/core/collection';
import { describeTemplate } from '../../src/core/describe';
import { GD, Quality, type D2Item } from '../../src/core/item';
import { tierOf } from '../../src/core/itemtype';
import type { ChronicleState, Move, Partition, Selection } from '../../src/state/chronicle';
import { desc, type Store } from '../../src/state/store';
import { useStore } from '../../src/ui/context';
import { GlyphIcon, glyphFor } from '../../src/ui/glyphs';
import './chronicle.css';

const parts: Record<Category, string> = {
  Helms: '头盔',
  'Body Armor': '护甲',
  Gloves: '手套',
  Boots: '靴子',
  Belts: '腰带',
  Shields: '盾牌',
  Weapons: '武器',
  Amulets: '项链',
  Rings: '戒指',
  Charms: '护身符',
  Jewels: '珠宝',
  Runes: '符文',
  Other: '其他',
};
const tiers = { Normal: '普通', Exceptional: '优异', Elite: '精英', None: '无档次' };

function catalog(kind: ChronicleKind) {
  return Object.keys(kind ? GD.uniques : GD.setItems).flatMap((id) => {
    const row = chronicleRow(kind, Number(id));
    if (!row) return [];
    const base = GD.items[row.code];
    const group = kind ? '' : GD.setItems[id].set;
    const part = parts[categoryOf(row.code)];
    const tier = tiers[tierOf(row.code)];
    return [{ ...row, group, part, tier, base: base.name, search: [row.name, base.name, group].join(' ').toLowerCase() }];
  });
}

const directories = [catalog(0), catalog(1)];
type Row = (typeof directories)[number][number];
type Status = 'all' | 'stored' | 'empty';

export interface Filters {
  kind: ChronicleKind;
  category: string;
  tier: string;
  query: string;
  status: Status;
}

const initial: Filters = { kind: 1, category: '', tier: '', query: '', status: 'all' };

export function filterChronicle(state: ChronicleState, f: Filters) {
  const available = state.inventory !== 'unavailable';
  const items = new Map(available ? state.stored.map((e) => [e.key, e.item]) : []);
  const query = f.query.trim().toLowerCase();
  const category = (r: Row) => (f.kind ? r.part : r.group);
  const directory = directories[f.kind].filter((row) => {
    const def = GD.items[row.code];
    return items.has(row.key) || (!def.quest && !def.flags.includes('Q'));
  });
  const categories = [...new Set(directory.map(category))];
  const matches = directory.filter(
    (r) => (!f.category || f.category === category(r)) && (!f.kind || !f.tier || f.tier === r.tier) && r.search.includes(query),
  );
  const stored = available ? matches.filter((r) => items.has(r.key)).length : null;
  const visible = matches.filter((r) => !available || f.status === 'all' || items.has(r.key) === (f.status === 'stored'));
  const groups = new Map<string, Row[]>();
  for (const row of visible) {
    const name = f.kind ? '' : row.group;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(row);
  }
  return { items, groups, categories, total: matches.length, stored, visible };
}

// 与桌面收藏视图一致，只向图标解析器提供目录字段，不生成任何物品位流。
function artKey(row: ChronicleRow) {
  return {
    code: row.code,
    def: GD.items[row.code],
    quality: row.kind ? Quality.Unique : Quality.Set,
    uniqueId: row.kind ? row.tableId : undefined,
    setId: row.kind ? undefined : row.tableId,
  } as D2Item;
}

function useChronicleArt(store: Store, state: ChronicleState) {
  const source = store.showArt ? store.art : undefined;
  const backend = store.platform.art;
  const [resolved, setResolved] = useState<{ source: ArtIndex; index: ArtIndex }>();
  useEffect(() => {
    if (!source || source.listed || !backend) return;
    let cancelled = false;
    const index = new ArtIndex(source.info, source.url);
    source.probed.forEach((value, key) => index.probed.set(key, value));
    const icons = [...directories.flat().map(artKey), ...state.stored.map((e) => e.item), ...state.backpack.map((e) => e.item)];
    const keys = [...new Set(icons.flatMap((item) => index.unprobed(item)))];
    async function probe() {
      for (let i = 0; i < keys.length && !cancelled; i += 400) {
        const batch = keys.slice(i, i + 400);
        const found = new Set(await backend!.probe(batch));
        batch.forEach((key) => index.probed.set(key, found.has(key)));
      }
      if (!cancelled) setResolved({ source: source!, index });
    }
    void probe().catch(() => {
      /* 无法探测时回退已有图形 */
    });
    return () => {
      cancelled = true;
    };
  }, [backend, source, state.stored, state.backpack]);
  return resolved && resolved.source === source ? resolved.index : source;
}

function Picture({ art, item }: { art?: ArtIndex; item: D2Item }) {
  const [failed, setFailed] = useState<string>();
  const src = art?.srcFor(item);
  return (
    <span className="mc-picture">
      {src && src !== failed && !art?.failedImages.has(src) ? (
        <img src={src} alt="" draggable={false} loading="lazy" onError={() => setFailed(src)} />
      ) : (
        <GlyphIcon glyph={glyphFor(item)} />
      )}
    </span>
  );
}

function modeLabel(p: Partition) {
  return (p.mode === 3 ? '术士君临' : '毁灭之王') + ' · ' + (p.hardcore ? '专家' : '普通');
}

function choices(store: Store) {
  const characters = [...store.docs.values()].flatMap(({ doc, id }) => {
    if (doc?.kind !== 'character' || (doc.gameVersion !== 2 && doc.gameVersion !== 3)) return [];
    return [
      {
        id,
        label: doc.name + ' · ' + modeLabel({ mode: doc.gameVersion, hardcore: doc.hardcore }),
        selection: { characterId: id } as Selection,
      },
    ];
  });
  const partitions = ([3, 2] as const).flatMap((mode) =>
    [false, true].map((hardcore) => ({
      id: 'partition-' + mode + '-' + hardcore,
      label: modeLabel({ mode, hardcore }),
      selection: { mode, hardcore } as Selection,
    })),
  );
  return { characters, partitions };
}

function statusOf(state: ChronicleState, stored: boolean) {
  if (state.phase === 'idle') return '请重新读取库存';
  if (state.phase === 'loading') return '正在读取';
  if (state.phase === 'recovering') return '正在检查上次保存';
  if (state.inventory === 'unavailable') return '库存不可用';
  return stored ? '存着' : '未存 · 发现状态未知';
}

function statusBadge(state: ChronicleState, stored: boolean) {
  const text = statusOf(state, stored);
  if (state.phase === 'idle' || state.phase === 'loading' || state.phase === 'recovering' || state.inventory === 'unavailable') {
    return '— ' + text;
  }
  return (stored ? '✓ ' : '○ ') + text;
}

function Details({ item, row, art, label }: { item?: D2Item; row?: Row; art?: ArtIndex; label: string }) {
  const info = item ? desc(item) : row && describeTemplate(row.kind ? 'unique' : 'set', row.tableId);
  if (!info) return <p className="mc-empty">请选择目录或背包中的物品</p>;
  return (
    <>
      <div className="mc-identity">
        <Picture art={art} item={item ?? artKey(row!)} />
        <div>
          <small>{label}</small>
          <h4>{info.name}</h4>
          <p>{info.baseName}</p>
        </div>
      </div>
      {row && (
        <p className="mc-meta-line">
          {row.group || row.part} · {row.tier} · 表编号 {row.tableId}
        </p>
      )}
      {item && (
        <p className="mc-meta-line">
          物品等级 {item.itemLevel} · {item.ethereal ? '无形' : '非无形'} · 镶嵌 {item.sockets.length}/{item.socketCount}
        </p>
      )}
      {item?.sockets.map((child, i) => (
        <p className="mc-meta-line" key={i}>
          第 {i + 1} 孔 · {desc(child).name}
        </p>
      ))}
      <h5>{item ? '实物属性' : '目录属性范围'}</h5>
      {info.lines.map((line, i) => (
        <p className={'mc-line mc-' + line.kind} key={i}>
          {line.text}
          {line.range && ' ［' + line.range + '］'}
        </p>
      ))}
    </>
  );
}

function actionTitle(action: Move['action']) {
  if (action === 'deposit') return '确认存入';
  if (action === 'withdraw') return '确认取出';
  return '确认交换';
}

function actionDone(action: Move['action']) {
  if (action === 'deposit') return '已存入共享编年史';
  if (action === 'withdraw') return '已取出到背包';
  return '已完成同款交换';
}

export function ChronicleScreen({
  initialCharId,
  initialSharedId,
  initialKey,
  onClose,
}: {
  initialCharId?: string;
  initialSharedId?: string;
  initialKey?: string;
  onClose: () => void;
}) {
  const store = useStore();
  const api = store.chronicle;
  const state = useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
  const { characters, partitions } = choices(store);
  const sharedDoc = initialSharedId ? store.docs.get(initialSharedId)?.doc : undefined;
  const initialTarget =
    characters.find((c) => c.id === initialCharId) ??
    (sharedDoc && sharedDoc.kind === 'stash'
      ? partitions.find(
          (p) =>
            'mode' in p.selection &&
            p.selection.mode === (sharedDoc.modern ? 3 : 2) &&
            p.selection.hardcore === sharedDoc.hardcore,
        )
      : characters[0]) ??
    partitions[0];

  const [target, setTarget] = useState(initialTarget);
  const [filters, setFilters] = useState<Filters>(() =>
    initialKey ? { ...initial, kind: initialKey.startsWith('0:') ? 0 : 1 } : initial,
  );
  const [detailKey, setDetailKey] = useState<string | undefined>(initialKey);
  const [bagOpen, setBagOpen] = useState(false);
  const [bagIndex, setBagIndex] = useState<number>();
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'ok'; text: string }>();

  const titleId = useId();
  const noticeId = useId();
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const sheetCloseRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
  const commitLockRef = useRef(false);
  const recoverLockRef = useRef(false);

  const art = useChronicleArt(store, state);
  const result = useMemo(() => filterChronicle(state, filters), [state, filters]);
  const allRows = useMemo(() => [...directories[0], ...directories[1]], []);
  const detailRow = detailKey ? allRows.find((r) => r.key === detailKey) : undefined;
  const bagEntry = bagIndex !== undefined ? state.backpack.find((e) => e.index === bagIndex) : undefined;
  const storedForDetail = detailRow ? result.items.get(detailRow.key) : undefined;
  const matchingBag = detailRow ? state.backpack.find((e) => e.key === detailRow.key && !e.reason) : undefined;
  const eligibleBagCount = state.backpack.filter((e) => !e.reason).length;

  const canWrite = Boolean(state.canWrite);
  const pending = state.phase === 'committing' || state.phase === 'recovering';
  const available = state.inventory !== 'unavailable';
  const preview = state.phase === 'preview' || (state.phase === 'committing' && state.preview) ? state.preview : undefined;
  const sheetOpen = Boolean(preview || bagEntry || detailRow || bagOpen);

  const gridContent = useMemo(
    () => (
      <>
        {!result.visible.length && <p className="mc-empty">{result.total ? '该状态下没有物品' : '没有匹配的目录项'}</p>}
        {[...result.groups].map(([name, rows]) => (
          <section className="mc-group" key={name || 'unique'}>
            {name && (
              <h3>
                {name} <small>· {rows.length} 件</small>
              </h3>
            )}
            <div className="mc-grid">
              {rows.map((r) => {
                const item = result.items.get(r.key);
                return (
                  <button
                    type="button"
                    key={r.key}
                    className={'mc-card' + (item ? ' mc-stored' : '') + (detailKey === r.key ? ' mc-selected' : '')}
                    aria-pressed={detailKey === r.key}
                    onClick={() => {
                      setFeedback(undefined);
                      setDetailKey(r.key);
                    }}
                  >
                    <Picture art={art} item={item ?? artKey(r)} />
                    <span className="mc-cardtext">
                      <b>{r.name}</b>
                      <small>{r.base}</small>
                      <em>{statusBadge(state, !!item)}</em>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </>
    ),
    [art, detailKey, result, state.inventory, state.phase],
  );

  const readonlyReason =
    !canWrite && state.phase !== 'locked' && state.reason ? state.reason : '游戏兼容性尚未验证，存取已禁用';

  const closeSelf = useCallback(() => {
    if (pending || commitLockRef.current || recoverLockRef.current) return;
    if (api.getSnapshot().phase === 'preview') api.cancel();
    onClose();
  }, [api, onClose, pending]);

  const reload = useCallback(() => {
    const snap = api.getSnapshot();
    if (snap.phase === 'committing' || snap.phase === 'recovering' || commitLockRef.current || recoverLockRef.current) return;
    if (snap.phase === 'preview') api.cancel();
    setBagIndex(undefined);
    setFeedback(undefined);
    void api.load(target.selection);
  }, [api, target]);

  useEffect(() => {
    if (sheetOpen) sheetCloseRef.current?.focus();
  }, [sheetOpen, detailKey, bagOpen, bagIndex, preview?.id]);

  useEffect(() => {
    closeBtnRef.current?.focus();
    const opener = openerRef.current;
    return () => {
      if (api.getSnapshot().phase === 'preview') api.cancel();
      opener?.focus?.();
    };
  }, [api]);

  useEffect(() => {
    reload();
    const onVis = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [reload]);

  useEffect(() => {
    if (sheetOpen) sheetCloseRef.current?.focus();
  }, [sheetOpen, detailKey, bagOpen, bagIndex, preview?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      if (pending || commitLockRef.current || recoverLockRef.current) return;
      if (preview) {
        api.cancel();
        return;
      }
      if (bagEntry) {
        setBagIndex(undefined);
        return;
      }
      if (detailRow) {
        setDetailKey(undefined);
        return;
      }
      if (bagOpen) {
        setBagOpen(false);
        return;
      }
      closeSelf();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [api, bagEntry, bagOpen, closeSelf, detailRow, pending, preview]);

  const changeFilters = (patch: Partial<Filters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const changeTarget = (nextId: string) => {
    if (pending || commitLockRef.current) return;
    const next = [...characters, ...partitions].find((c) => c.id === nextId);
    if (!next) return;
    if (api.getSnapshot().phase === 'preview') api.cancel();
    setDetailKey(undefined);
    setBagOpen(false);
    setBagIndex(undefined);
    setFeedback(undefined);
    setTarget(next);
  };

  const requestPreview = (move: Move) => {
    if (!canWrite || pending || commitLockRef.current) return;
    setFeedback(undefined);
    try {
      api.preview(move);
    } catch (error) {
      setFeedback({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  };

  const confirmCommit = async () => {
    if (!canWrite || pending || commitLockRef.current) return;
    const snap = api.getSnapshot();
    if (snap.phase !== 'preview' || !snap.preview) return;
    const action = snap.preview.move.action;
    commitLockRef.current = true;
    setFeedback(undefined);
    try {
      const res = await api.commit(snap.preview.id);
      if (res.status === 'committed') {
        setBagIndex(undefined);
        setDetailKey(undefined);
        setBagOpen(false);
        setFeedback({ kind: 'ok', text: actionDone(action) });
      } else if (res.status === 'restored') {
        setFeedback({ kind: 'error', text: res.reason ?? '保存失败，已恢复到操作前状态' });
      } else if (res.status === 'blocked') {
        setFeedback({ kind: 'error', text: res.reason ?? api.getSnapshot().reason });
      }
    } catch (error) {
      setFeedback({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      commitLockRef.current = false;
    }
  };

  const handleRecover = async () => {
    if (pending || commitLockRef.current || recoverLockRef.current) return;
    recoverLockRef.current = true;
    setFeedback(undefined);
    try {
      const res = await api.recover();
      if (res.status === 'restored') {
        setFeedback({ kind: 'ok', text: '已恢复到上次保存前状态' });
      } else if (res.status === 'committed') {
        setFeedback({ kind: 'ok', text: '上次保存已确认完成' });
      } else if (res.status === 'blocked') {
        setFeedback({ kind: 'error', text: res.reason ?? api.getSnapshot().reason });
      }
    } catch (error) {
      setFeedback({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      recoverLockRef.current = false;
    }
  };

  const activeBagRow = bagEntry?.key ? allRows.find((r) => r.key === bagEntry.key) : undefined;
  const activeBagStored = bagEntry?.key ? result.items.get(bagEntry.key) : undefined;

  return (
    <div className="mc-screen" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="mc-header">
        <button
          ref={closeBtnRef}
          type="button"
          className="mc-headbtn"
          aria-label="关闭编年史"
          disabled={pending}
          onClick={closeSelf}
        >
          ‹ 返回
        </button>
        <div className="mc-titlebox">
          <h2 id={titleId}>编年史</h2>
          <small title={store.folder}>{state.partition ? modeLabel(state.partition) : store.folder ?? '未打开工作区'}</small>
        </div>
        <button
          type="button"
          className="mc-headbtn"
          disabled={pending || state.phase === 'loading'}
          onClick={reload}
        >
          刷新
        </button>
      </header>

      <div
        id={noticeId}
        role="status"
        className={
          'mc-notice' +
          (state.phase === 'committing' || state.phase === 'recovering'
            ? ' mc-notice-busy'
            : state.phase === 'locked'
              ? ' mc-notice-err'
              : '')
        }
      >
        {state.phase === 'committing' ? (
          <>
            <strong>保存中</strong> 正在写入并校验编年史，请勿切换或退出
          </>
        ) : state.phase === 'recovering' ? (
          <>
            <strong>恢复中</strong> 正在检查上次保存
          </>
        ) : state.phase === 'locked' ? (
          <>
            <strong>待处理</strong> {state.reason}
            <button type="button" className="mc-notice-action" disabled={pending} onClick={handleRecover}>
              重新检查
            </button>
          </>
        ) : !canWrite ? (
          <>
            <strong>只读</strong> {readonlyReason} · 发现状态未知
          </>
        ) : (
          <>
            <strong>可写入</strong> {state.partition ? modeLabel(state.partition) : target.label} · 发现状态未知
          </>
        )}
      </div>

      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={'mc-alert' + (feedback.kind === 'ok' ? ' mc-alert-ok' : '')}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(undefined)}>
            知道了
          </button>
        </div>
      )}

      <div className="mc-controls" aria-hidden={sheetOpen || undefined}>
        <div className="mc-targetrow">
          <select
            aria-label="角色与分区"
            value={target.id}
            disabled={pending}
            onChange={(e) => changeTarget(e.target.value)}
          >
            <optgroup label="当前角色">
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="仅浏览分区">
              {partitions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        <div className="mc-kindrow">
          {([1, 0] as const).map((kind) => (
            <button
              type="button"
              key={kind}
              aria-pressed={filters.kind === kind}
              onClick={() => changeFilters({ ...initial, kind })}
            >
              {kind ? '暗金' : '套装'}
            </button>
          ))}
          <input
            type="search"
            placeholder="搜索装备、底材或套组"
            aria-label="名称搜索"
            value={filters.query}
            onChange={(e) => changeFilters({ query: e.target.value })}
          />
        </div>

        <div className="mc-filterrow">
          <select
            aria-label={filters.kind ? '部位' : '套组'}
            value={filters.category}
            onChange={(e) => changeFilters({ category: e.target.value })}
          >
            <option value="">{filters.kind ? '全部部位' : '全部套组'}</option>
            {result.categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {!!filters.kind && (
            <select
              aria-label="档次"
              value={filters.tier}
              onChange={(e) => changeFilters({ tier: e.target.value })}
            >
              <option value="">全部档次</option>
              {Object.values(tiers).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={() => changeFilters({ ...initial, kind: filters.kind })}>
            重置
          </button>
        </div>

        <div className="mc-counts" role="group" aria-label="库存筛选">
          {(['all', 'stored', 'empty'] as const).map((status) => (
            <button
              type="button"
              key={status}
              disabled={!available && status !== 'all'}
              aria-pressed={(available ? filters.status : 'all') === status}
              onClick={() => changeFilters({ status })}
            >
              {status === 'all'
                ? '全部 ' + result.total
                : status === 'stored'
                  ? '存着 ' + (result.stored ?? '—')
                  : '未存 ' + (result.stored === null ? '—' : result.total - result.stored + ' · 发现未知')}
            </button>
          ))}
        </div>

        <div className="mc-summary" aria-live="polite">
          {!available
            ? statusOf(state, false) + (state.phase === 'locked' ? ' · ' + state.reason : '')
            : state.inventory === 'missing'
              ? '尚未建立仓库'
              : !state.stored.length
                ? '仓库为空'
                : '当前显示 ' + result.visible.length + ' 款'}
          {state.character ? ` · ${state.character.name}` : ''}
        </div>
      </div>

      <div className="mc-list" ref={listRef} aria-hidden={sheetOpen || undefined}>
        {gridContent}
      </div>

      <footer className="mc-footer" aria-hidden={sheetOpen || undefined}>
        <div className="mc-footinfo">
          {state.character
            ? `${state.character.name} 背包 · ${state.backpack.length} 件（可存 ${eligibleBagCount} 件）`
            : available
              ? '未绑定角色 · 可浏览分区库存'
              : '背包暂不可用'}
        </div>
        <button
          type="button"
          className="mc-primary-btn"
          disabled={pending}
          onClick={() => {
            setFeedback(undefined);
            setBagOpen(true);
          }}
        >
          从背包存入
        </button>
      </footer>

      {/* 目录/库存详情底部面板 */}
      {detailRow && !bagEntry && !preview && (
        <div className="mc-sheetwrap">
          <div className="mc-sheet-bg" onClick={() => !pending && setDetailKey(undefined)} />
          <div className="mc-sheet" role="dialog" aria-modal="true" aria-label="物品详情">
            <div className="mc-sheethead">
              <h3>{detailRow.name}</h3>
              <button
                ref={sheetCloseRef}
                type="button"
                className="mc-sheetclose"
                aria-label="关闭详情"
                disabled={pending}
                onClick={() => setDetailKey(undefined)}
              >
                ×
              </button>
            </div>
            <div className="mc-sheetbody">
              <Details
                art={art}
                row={detailRow}
                item={storedForDetail}
                label={statusBadge(state, !!storedForDetail)}
              />
              {matchingBag && (
                <p className="mc-meta-line">
                  当前角色背包中有同款（物品等级 {matchingBag.item.itemLevel}
                  {matchingBag.item.ethereal ? ' · 无形' : ''}）
                </p>
              )}
              {feedback && (
                <div role={feedback.kind === 'error' ? 'alert' : 'status'} className="mc-alert">
                  <span>{feedback.text}</span>
                </div>
              )}
            </div>
            <div className="mc-actions">
              {!canWrite && (
                <p className="mc-readonly-reason" id={`${noticeId}-detail`}>
                  只读：{readonlyReason}
                </p>
              )}
              <div className="mc-actionrow">
                <button
                  type="button"
                  disabled={!canWrite || pending || !!storedForDetail || !matchingBag}
                  aria-describedby={!canWrite ? `${noticeId}-detail` : undefined}
                  title={!canWrite ? readonlyReason : undefined}
                  onClick={() => matchingBag && requestPreview({ action: 'deposit', index: matchingBag.index, key: detailRow.key })}
                >
                  存入
                </button>
                <button
                  type="button"
                  disabled={!canWrite || pending || !storedForDetail || !state.character}
                  aria-describedby={!canWrite ? `${noticeId}-detail` : undefined}
                  title={!canWrite ? readonlyReason : undefined}
                  onClick={() => requestPreview({ action: 'withdraw', key: detailRow.key })}
                >
                  取出
                </button>
                <button
                  type="button"
                  disabled={!canWrite || pending || !storedForDetail || !matchingBag}
                  aria-describedby={!canWrite ? `${noticeId}-detail` : undefined}
                  title={!canWrite ? readonlyReason : undefined}
                  onClick={() => matchingBag && requestPreview({ action: 'exchange', index: matchingBag.index, key: detailRow.key })}
                >
                  交换
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 背包物品选择底部面板 */}
      {bagOpen && !bagEntry && !preview && (
        <div className="mc-sheetwrap">
          <div className="mc-sheet-bg" onClick={() => !pending && setBagOpen(false)} />
          <div className="mc-sheet" role="dialog" aria-modal="true" aria-label="从背包存入">
            <div className="mc-sheethead">
              <h3>{state.character ? `${state.character.name} 背包 · ${state.backpack.length} 件` : '当前背包'}</h3>
              <button
                ref={sheetCloseRef}
                type="button"
                className="mc-sheetclose"
                aria-label="关闭背包列表"
                disabled={pending}
                onClick={() => setBagOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="mc-sheetbody">
              {!state.character ? (
                <p className="mc-empty">{available ? '请先选择角色后再从背包存入' : '背包暂不可用'}</p>
              ) : !state.backpack.length ? (
                <p className="mc-empty">当前角色背包为空</p>
              ) : (
                <div className="mc-bag-list">
                  {state.backpack.map((e) => {
                    const hasStored = Boolean(e.key && result.items.has(e.key));
                    return (
                      <button
                        type="button"
                        key={e.index}
                        className="mc-bag-row"
                        onClick={() => {
                          setFeedback(undefined);
                          setBagIndex(e.index);
                        }}
                      >
                        <Picture art={art} item={e.item} />
                        <span>
                          <b>{desc(e.item).name}</b>
                          <small>
                            {e.reason
                              ? `不可存 · ${e.reason}`
                              : hasStored
                                ? '仓库已有同款 · 可交换'
                                : '可存入编年史'}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 背包单件详情与操作底部面板 */}
      {bagEntry && !preview && (
        <div className="mc-sheetwrap">
          <div className="mc-sheet-bg" onClick={() => !pending && setBagIndex(undefined)} />
          <div className="mc-sheet" role="dialog" aria-modal="true" aria-label="背包物品详情">
            <div className="mc-sheethead">
              <h3>背包实物</h3>
              <button
                ref={sheetCloseRef}
                type="button"
                className="mc-sheetclose"
                aria-label="返回背包列表"
                disabled={pending}
                onClick={() => setBagIndex(undefined)}
              >
                ×
              </button>
            </div>
            <div className="mc-sheetbody">
              <Details art={art} row={activeBagRow} item={bagEntry.item} label="背包实物" />
              {bagEntry.reason && <p className="mc-meta-line">不可存入原因：{bagEntry.reason}</p>}
              {activeBagStored && (
                <p className="mc-meta-line">
                  仓库已存同款：物品等级 {activeBagStored.itemLevel} · {activeBagStored.ethereal ? '无形' : '非无形'}
                </p>
              )}
              {feedback && (
                <div role={feedback.kind === 'error' ? 'alert' : 'status'} className="mc-alert">
                  <span>{feedback.text}</span>
                </div>
              )}
            </div>
            <div className="mc-actions">
              {!canWrite && (
                <p className="mc-readonly-reason" id={`${noticeId}-bag`}>
                  只读：{readonlyReason}
                </p>
              )}
              <div className="mc-actionrow">
                <button
                  type="button"
                  disabled={
                    !canWrite ||
                    pending ||
                    Boolean(bagEntry.reason) ||
                    !bagEntry.key ||
                    Boolean(activeBagStored)
                  }
                  aria-describedby={!canWrite ? `${noticeId}-bag` : undefined}
                  title={!canWrite ? readonlyReason : bagEntry.reason}
                  onClick={() => bagEntry.key && requestPreview({ action: 'deposit', index: bagEntry.index, key: bagEntry.key })}
                >
                  存入
                </button>
                <button
                  type="button"
                  disabled={
                    !canWrite ||
                    pending ||
                    Boolean(bagEntry.reason) ||
                    !bagEntry.key ||
                    !activeBagStored
                  }
                  aria-describedby={!canWrite ? `${noticeId}-bag` : undefined}
                  title={!canWrite ? readonlyReason : bagEntry.reason}
                  onClick={() => bagEntry.key && requestPreview({ action: 'exchange', index: bagEntry.index, key: bagEntry.key })}
                >
                  交换
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 预演确认底部面板 */}
      {preview && (
        <div className="mc-sheetwrap">
          <div className="mc-sheet-bg" onClick={() => !pending && api.cancel()} />
          <div className="mc-sheet" role="dialog" aria-modal="true" aria-label={actionTitle(preview.move.action)}>
            <div className="mc-sheethead">
              <h3>{actionTitle(preview.move.action)}</h3>
              <button
                ref={sheetCloseRef}
                type="button"
                className="mc-sheetclose"
                aria-label="取消操作"
                disabled={pending}
                onClick={() => api.cancel()}
              >
                ×
              </button>
            </div>
            <div className="mc-sheetbody">
              <p className="mc-meta-line">
                角色：{state.character?.name ?? '未选择'} · 目标分区：{state.partition ? modeLabel(state.partition) : target.label}
              </p>
              {preview.creates && <p className="mc-meta-line">首次存入将创建侧文件：{preview.creates}</p>}
              {preview.move.action === 'exchange' ? (
                <div className="mc-compare">
                  {preview.outgoing && (
                    <div className="mc-compare-box">
                      <Details art={art} item={preview.outgoing} label="背包移出（新件存入编年史）" />
                    </div>
                  )}
                  {preview.incoming && (
                    <div className="mc-compare-box">
                      <Details art={art} item={preview.incoming} label="仓库移出（旧件放回背包）" />
                      <p className="mc-meta-line">
                        旧件将放回 {state.character?.name} 背包（格位 {preview.incoming.x},{preview.incoming.y}），新件占原键。
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {preview.outgoing && <Details art={art} item={preview.outgoing} label="将存入编年史仓库" />}
                  {preview.incoming && (
                    <>
                      <Details art={art} item={preview.incoming} label="将取出到背包" />
                      <p className="mc-meta-line">
                        目标背包格位：({preview.incoming.x}, {preview.incoming.y})
                      </p>
                    </>
                  )}
                </>
              )}
              {feedback && (
                <div role={feedback.kind === 'error' ? 'alert' : 'status'} className="mc-alert">
                  <span>{feedback.text}</span>
                </div>
              )}
            </div>
            <div className="mc-actions">
              <div className="mc-actionrow">
                <button type="button" disabled={pending} onClick={() => api.cancel()}>
                  取消
                </button>
                <button
                  type="button"
                  className="mc-primary-btn"
                  disabled={pending || !canWrite}
                  onClick={confirmCommit}
                >
                  {state.phase === 'committing' ? '保存中…' : actionTitle(preview.move.action)}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
