import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArtIndex } from '../art';
import { chronicleRow, type ChronicleKind, type ChronicleRow } from '../core/chronicleCatalog';
import { categoryOf, type Category } from '../core/collection';
import { describeTemplate } from '../core/describe';
import { GD, Quality, type D2Item } from '../core/item';
import { tierOf } from '../core/itemtype';
import type { ChronicleState, Partition, Selection } from '../state/chronicle';
import { desc, type Store } from '../state/store';
import { useStore } from './context';
import { GlyphIcon, glyphFor } from './glyphs';
import './ChronicleView.css';

const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const parts: Record<Category, string> = {
  Helms: '头盔', 'Body Armor': '护甲', Gloves: '手套', Boots: '靴子', Belts: '腰带', Shields: '盾牌',
  Weapons: '武器', Amulets: '项链', Rings: '戒指', Charms: '护身符', Jewels: '珠宝', Runes: '符文', Other: '其他',
};
const tiers = { Normal: '普通', Exceptional: '优异', Elite: '精英', None: '无档次' };

function catalog(kind: ChronicleKind) {
  return Object.keys(kind ? GD.uniques : GD.setItems).flatMap(id => {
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
type Row = typeof directories[number][number];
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
  const items = new Map(available ? state.stored.map(e => [e.key, e.item]) : []);
  const query = f.query.trim().toLowerCase();
  const category = (r: Row) => f.kind ? r.part : r.group;
  const directory = directories[f.kind].filter(row => {
    const def = GD.items[row.code];
    return items.has(row.key) || (!def.quest && !def.flags.includes('Q'));
  });
  const categories = [...new Set(directory.map(category))];
  const matches = directory.filter(r => (!f.category || f.category === category(r)) &&
    (!f.kind || !f.tier || f.tier === r.tier) && r.search.includes(query));
  const stored = available ? matches.filter(r => items.has(r.key)).length : null;
  const visible = matches.filter(r => !available || f.status === 'all' || items.has(r.key) === (f.status === 'stored'));
  const groups = new Map<string, Row[]>();
  for (const row of visible) {
    const name = f.kind ? '' : row.group;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(row);
  }
  return { items, groups, categories, total: matches.length, stored, visible };
}

// 与桌面收藏视图相同，只向图标解析器提供目录字段，不生成任何物品位流。
function artKey(row: ChronicleRow) {
  return {
    code: row.code, def: GD.items[row.code], quality: row.kind ? Quality.Unique : Quality.Set,
    uniqueId: row.kind ? row.tableId : undefined, setId: row.kind ? undefined : row.tableId,
  } as D2Item;
}

function useChronicleArt(store: Store, state: ChronicleState) {
  const source = store.showArt ? store.art : undefined;
  const backend = store.platform.art;
  const [resolved, setResolved] = useState<{ source: ArtIndex; index: ArtIndex }>();
  useEffect(() => {
    if (!source || source.listed || !backend) return;
    let cancelled = false;
    // 不可列举的资源包需要补探测目录和侧文件图标，不改共享索引。
    const index = new ArtIndex(source.info, source.url);
    source.probed.forEach((value, key) => index.probed.set(key, value));
    const icons = [...directories.flat().map(artKey), ...state.stored.map(e => e.item), ...state.backpack.map(e => e.item)];
    const keys = [...new Set(icons.flatMap(item => index.unprobed(item)))];
    async function probe() {
      for (let i = 0; i < keys.length && !cancelled; i += 400) {
        const batch = keys.slice(i, i + 400);
        const found = new Set(await backend!.probe(batch));
        batch.forEach(key => index.probed.set(key, found.has(key)));
      }
      if (!cancelled) setResolved({ source: source!, index });
    }
    void probe().catch(() => { /* 无法探测时继续使用已有图标 */ });
    return () => { cancelled = true; };
  }, [backend, source, state.stored, state.backpack]);
  return resolved && resolved.source === source ? resolved.index : source;
}

function Picture({ art, item }: { art?: ArtIndex; item: D2Item }) {
  const [failed, setFailed] = useState<string>();
  const src = art?.srcFor(item);
  return <span className="cv-picture">
    {src && src !== failed && !art?.failedImages.has(src)
      ? <img src={src} alt="" draggable={false} loading="lazy" onError={() => setFailed(src)} />
      : <GlyphIcon glyph={glyphFor(item)} />}
  </span>;
}

function modeLabel(p: Partition) {
  return (p.mode === 3 ? '术士君临' : '毁灭之王') + ' · ' + (p.hardcore ? '专家' : '普通');
}

function choices(store: Store) {
  const characters = [...store.docs.values()].flatMap(({ doc, id }) => {
    if (doc?.kind !== 'character' || (doc.gameVersion !== 2 && doc.gameVersion !== 3)) return [];
    return [{ id, label: doc.name + ' · ' + modeLabel({ mode: doc.gameVersion, hardcore: doc.hardcore }),
      selection: { characterId: id } as Selection }];
  });
  const partitions = ([3, 2] as const).flatMap(mode => [false, true].map(hardcore => ({
    id: 'partition-' + mode + '-' + hardcore, label: modeLabel({ mode, hardcore }), selection: { mode, hardcore } as Selection,
  })));
  return { characters, partitions };
}

function statusOf(state: ChronicleState, stored: boolean) {
  if (state.phase === 'idle') return '请重新读取库存';
  if (state.phase === 'loading') return '正在读取';
  if (state.phase === 'recovering') return '正在检查上次保存';
  if (state.inventory === 'unavailable') return '库存不可用';
  return stored ? '存着' : '未存 · 发现状态未知';
}

function Details({ item, row, art, label }: { item?: D2Item; row?: Row; art?: ArtIndex; label: string }) {
  const info = item ? desc(item) : row && describeTemplate(row.kind ? 'unique' : 'set', row.tableId);
  if (!info) return <p className="cv-empty">请选择目录或背包中的物品</p>;
  return <>
    <div className="cv-identity">
      <Picture art={art} item={item ?? artKey(row!)} />
      <div><small>{label}</small><h3>{info.name}</h3><p>{info.baseName}</p></div>
    </div>
    {row && <p>{row.group || row.part} · {row.tier} · 表编号 {row.tableId}</p>}
    {item && <p>物品等级 {item.itemLevel} · {item.ethereal ? '无形' : '非无形'} · 镶嵌 {item.sockets.length}/{item.socketCount}</p>}
    {item?.sockets.map((child, i) => <p key={i}>第 {i + 1} 孔 · {desc(child).name}</p>)}
    <h4>{item ? '实物属性' : '目录属性范围'}</h4>
    {info.lines.map((line, i) => <p className={'cv-' + line.kind} key={i}>{line.text}{line.range && ' ［' + line.range + '］'}</p>)}
  </>;
}

export function ChronicleView({ initialId, onClose }: { initialId?: string; onClose: () => void }) {
  const store = useStore();
  const api = store.chronicle;
  const state = useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
  const { characters, partitions } = choices(store);
  const activeDoc = initialId && store.docs.get(initialId)?.doc;
  const active = characters.find(c => c.id === initialId) ??
    (activeDoc && activeDoc.kind === 'stash' ? partitions.find(p => 'mode' in p.selection &&
      p.selection.mode === (activeDoc.modern ? 3 : 2) && p.selection.hardcore === activeDoc.hardcore) : characters[0]);
  const [target, setTarget] = useState(active ?? partitions[0]);
  const [filters, setFilters] = useState(initial);
  const [chosen, setChosen] = useState<string>();
  const [bagIndex, setBagIndex] = useState<number>();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const title = useId();
  const notice = useId();
  const art = useChronicleArt(store, state);
  const result = useMemo(() => filterChronicle(state, filters), [state, filters]);
  const row = result.visible.find(r => r.key === chosen) ?? result.visible[0];
  const bag = state.backpack.find(e => e.index === bagIndex);
  const stored = row && result.items.get(row.key);
  const pending = state.phase === 'committing' || state.phase === 'recovering';
  const available = state.inventory !== 'unavailable';
  const reason = !state.canWrite && state.phase !== 'locked' && state.reason
    ? state.reason : '游戏兼容性尚未验证，存取已禁用';
  const change = (patch: Partial<Filters>) => {
    setFilters({ ...filters, ...patch });
    setChosen(undefined);
    setBagIndex(undefined);
    if (list.current) list.current.scrollTop = 0;
    if (detail.current) detail.current.scrollTop = 0;
  };
  const reload = useCallback(() => {
    if (['committing', 'recovering'].includes(api.getSnapshot().phase)) return;
    setBagIndex(undefined);
    setChosen(undefined);
    if (detail.current) detail.current.scrollTop = 0;
    void api.load(target.selection);
  }, [api, target]);

  useBeforePaint(() => {
    const el = dialog.current!;
    el.showModal();
    search.current?.focus();
    return () => el.close();
  }, []);
  useBeforePaint(() => {
    reload();
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  return <dialog ref={dialog} className="cv" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); if (!pending) onClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') event.preventDefault();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        if (!pending) onClose();
      }
    }}>
    <header className="cv-header">
      <div><h2 id={title}>编年史</h2><small title={store.folder}>工作区 · {store.folder}</small></div>
      <select aria-label="角色与分区" value={target.id} disabled={pending} onChange={event => {
        const next = [...characters, ...partitions].find(c => c.id === event.target.value);
        if (next) setTarget(next);
      }}>
        <optgroup label="当前角色">{characters.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>
        <optgroup label="仅浏览分区">{partitions.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>
      </select>
      <button disabled={pending || state.phase === 'loading'} onClick={reload}>重新读取</button>
      <button aria-label="关闭编年史" disabled={pending} onClick={onClose}>关闭 <small>Esc</small></button>
    </header>
    <div className="cv-notice" id={notice} role="status"><strong>只读</strong> {reason} · 发现状态未知</div>
    <div className="cv-columns">
      <section className="cv-directory" aria-label="装备目录">
        <div className="cv-filters">
          {([1, 0] as const).map(kind => <button key={kind} aria-pressed={filters.kind === kind}
            onClick={() => change({ ...initial, kind })}>{kind ? '暗金' : '套装'}</button>)}
          <input ref={search} type="search" placeholder="搜索装备、底材或套组" aria-label="名称搜索" value={filters.query}
            onChange={e => change({ query: e.target.value })} />
          <select aria-label={filters.kind ? '部位' : '套组'} value={filters.category} onChange={e => change({ category: e.target.value })}>
            <option value="">{filters.kind ? '全部部位' : '全部套组'}</option>
            {result.categories.map(c => <option key={c}>{c}</option>)}
          </select>
          {!!filters.kind && <select aria-label="档次" value={filters.tier} onChange={e => change({ tier: e.target.value })}>
            <option value="">全部档次</option>{Object.values(tiers).map(t => <option key={t}>{t}</option>)}
          </select>}
          <button onClick={() => change({ ...initial, kind: filters.kind })}>重置</button>
        </div>
        <div className="cv-counts" aria-label="库存筛选">
          {(['all', 'stored', 'empty'] as const).map(status => <button key={status} disabled={!available && status !== 'all'}
            aria-pressed={(available ? filters.status : 'all') === status} onClick={() => change({ status })}>
            {status === 'all' ? '全部 ' + result.total : status === 'stored' ? '存着 ' + (result.stored ?? '—')
              : '未存 ' + (result.stored === null ? '—' : result.total - result.stored + ' · 发现未知')}
          </button>)}
          <button onClick={() => detail.current?.focus()}>跳至详情</button>
        </div>
        <div className="cv-summary" aria-live="polite">
          {!available ? statusOf(state, false) + (state.phase === 'locked' ? ' · ' + state.reason : '')
            : state.inventory === 'missing' ? '尚未建立仓库' : !state.stored.length ? '仓库为空' : '当前显示 ' + result.visible.length + ' 款'}
        </div>
        <div className="cv-list" ref={list} onKeyDown={event => {
          const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.cv-card'));
          const i = cards.indexOf(event.target as HTMLButtonElement);
          if (i < 0) return;
          const cols = getComputedStyle(cards[i].parentElement!).gridTemplateColumns.split(' ').length;
          const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols,
            Home: -i, End: cards.length - 1 - i };
          const step = steps[event.key];
          if (typeof step !== 'number') return;
          event.preventDefault();
          const next = cards[Math.max(0, Math.min(i + step, cards.length - 1))];
          next.focus();
          next.click();
        }}>
          {!result.visible.length && <p className="cv-empty">{result.total ? '该状态下没有物品' : '没有匹配的目录项'}</p>}
          {[...result.groups].map(([name, rows]) => <div key={name}>
            {name && <h3>{name} <small>· {rows.length} 件</small></h3>}
            <div className="cv-grid">{rows.map(r => {
              const item = result.items.get(r.key);
              return <button key={r.key} tabIndex={row?.key === r.key ? 0 : -1} className={'cv-card' + (item ? ' cv-stored' : '')}
                aria-pressed={!bag && row?.key === r.key} onClick={() => {
                  setChosen(r.key); setBagIndex(undefined);
                  if (detail.current) detail.current.scrollTop = 0;
                }}>
                <Picture art={art} item={item ?? artKey(r)} />
                <span><b>{r.name}</b><small>{r.base}</small><em>{statusOf(state, !!item)}</em></span>
              </button>;
            })}</div>
          </div>)}
        </div>
      </section>
      <aside>
        <div className="cv-detail" tabIndex={-1} ref={detail} aria-label="物品详情">
          <Details art={art} row={bag ? undefined : row} item={bag?.item ?? stored}
            label={bag ? '背包实物' : statusOf(state, !!stored)} />
          {bag?.reason && <p>{bag.reason}</p>}
        </div>
        <div className="cv-actions">
          {['存入', '取出', '交换'].map(action => <button key={action} disabled aria-describedby={notice} title={reason}>{action}</button>)}
        </div>
        <section className="cv-bag" aria-label="当前背包">
          <h3>{state.character?.name} 背包 {state.character && '· ' + state.backpack.length + ' 件'}</h3>
          {!state.character ? <p>{available ? '选择角色后可查看背包' : '背包暂不可用'}</p>
            : !state.backpack.length ? <p>背包为空</p> : state.backpack.map(e =>
              <button key={e.index} aria-pressed={bag?.index === e.index} onClick={() => {
                setBagIndex(e.index); if (detail.current) detail.current.scrollTop = 0;
              }}>
                <Picture art={art} item={e.item} />
                <span>{desc(e.item).name}<small>{e.reason ?? (e.key && result.items.has(e.key) ? '仓库已有同款' : '背包实物')}</small></span>
              </button>)}
        </section>
      </aside>
    </div>
  </dialog>;
}
