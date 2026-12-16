import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ArtIndex } from '../src/art';
import { itemBytes, parseItemBytes } from '../src/core/item';
import type { Platform } from '../src/platform/types';
import type { ChronicleState } from '../src/state/chronicle';
import { StoreContext } from '../src/ui/context';
import { MobileStore } from '../mobile/ui/mobileStore';
import { ChronicleScreen, filterChronicle, type Filters } from '../mobile/ui/Chronicle';
import { StashScreen } from '../mobile/ui/stash';

const item = parseItemBytes(new Uint8Array(readFileSync('tests/fixtures/d2r-items/unique/0009_8rx_Demon_Machine.d2i')), 99);
const filters: Filters = { kind: 1, category: '', tier: '', query: '', status: 'all' };
const loaded: ChronicleState = {
  phase: 'ready',
  inventory: 'loaded',
  stored: [{ key: '1:199', item }],
  backpack: [{ item, index: 2, key: '1:199' }],
  character: { id: 'A', name: '甲' },
  history: 'unknown',
  canWrite: false,
  reason: '尚无已验证的游戏配对样本，此平台未开放编年史写入',
};

function render(state: ChronicleState, art?: ArtIndex) {
  const store = new MobileStore({ id: 'tauri', label: 'iOS' } as Platform);
  store.art = art;
  store.folder = '合成工作区';
  vi.spyOn(store.chronicle, 'getSnapshot').mockReturnValue(state);
  const commit = vi.spyOn(store.chronicle, 'commit');
  const html = renderToStaticMarkup(
    createElement(StoreContext.Provider, { value: store }, createElement(ChronicleScreen, { onClose: vi.fn() })),
  );
  expect(commit).not.toHaveBeenCalled();
  return html;
}

it('先做名称、分类和档次交集，再按键计数及状态过滤', () => {
  const state = { ...loaded, stored: [...loaded.stored, ...loaded.stored] };
  const f = { ...filters, category: '武器', tier: '优异', query: ' DEMON MACHINE ' };
  expect(filterChronicle(state, f)).toMatchObject({ total: 1, stored: 1 });
  expect(filterChronicle(state, { ...f, status: 'empty' })).toMatchObject({ total: 1, stored: 1, visible: [] });
  expect(filterChronicle(state, { ...f, category: '头盔' }).total).toBe(0);
  expect(filterChronicle(state, { ...f, tier: '普通' }).total).toBe(0);
  expect(filterChronicle(state, { ...filters, kind: 0, query: f.query }).total).toBe(0);
  const set = filterChronicle(loaded, { ...filters, kind: 0, category: "Civerb's Vestments" });
  expect(set.groups.size).toBe(1);
  expect(filterChronicle(loaded, { ...filters, query: 'Staff of Kings' }).total).toBe(0);
  expect(set.visible).toHaveLength(3);
  expect(set.visible.every((r) => r.key.startsWith('0:'))).toBe(true);
});

it('移动端只读视图显示未知历史、非纯色状态标签与禁止写入原因', () => {
  const html = render(loaded);
  expect(html).toContain('尚无已验证的游戏配对样本');
  expect(html).toContain('✓ 存着');
  expect(html).toContain('○ 未存 · 发现状态未知');
  expect(html).toContain('甲 背包 · 1 件（可存 1 件）');
  expect(html).toContain('从背包存入');
  expect(html).not.toMatch(/未发现|发现过|已收录|收录总数/);
});

it('区分缺失、空库、锁定/读取失败，未知库存不产生未存数量', () => {
  const blank: ChronicleState = { ...loaded, stored: [], backpack: [], character: undefined };
  expect(render({ ...blank, inventory: 'missing' })).toContain('尚未建立仓库');
  expect(render(blank)).toContain('仓库为空');
  const error: ChronicleState = { ...blank, phase: 'locked', inventory: 'unavailable', reason: '权限不足' };
  const html = render(error);
  expect(html).toContain('库存不可用 · 权限不足');
  expect(html).toContain('未存 —');
  expect(html).toContain('重新检查');
  expect(html).not.toContain('未存 · 发现状态未知');
  expect(filterChronicle(error, filters).stored).toBeNull();
});

it('复用导入索引，缺图或失败时按 D8 回退已有图形', () => {
  const art = new ArtIndex(
    {
      kind: 'folder',
      path: 'synthetic',
      sprites: ['weapon/test'],
      uniques_json: JSON.stringify({ 'Demon Machine': 'test' }),
    },
    (key) => 'hlbart://local/' + key,
  );
  expect(render(loaded, art)).toContain('hlbart://local/weapon/test');
  art.failedImages.add('hlbart://local/weapon/test');
  const fallback = render(loaded, art);
  expect(fallback).not.toContain('<img');
  expect(fallback).toContain('<svg');
  expect(render(loaded)).toContain('<svg');
});

it('未验收平台（如 demo）不显示编年史入口', () => {
  const demoStore = new MobileStore({ id: 'demo', label: 'Demo sandbox' } as Platform);
  const html = renderToStaticMarkup(
    createElement(
      StoreContext.Provider,
      { value: demoStore },
      createElement(StashScreen, {
        segment: 'shared',
        onChar: vi.fn(),
        onSegment: vi.fn(),
        personalPage: 0,
        onPersonalPage: vi.fn(),
        onShared: vi.fn(),
        sharedTab: 0,
        onSharedTab: vi.fn(),
        onGold: vi.fn(),
        onOpenChronicle: vi.fn(),
      }),
    ),
  );
  expect(html).not.toContain('m-chronicle-open');
});

async function runInWebKit(width: number, height: number, scriptBody: string) {
  const { buildSync } = await import('esbuild');
  const { execFileSync } = await import('node:child_process');
  const bundle = buildSync({
    bundle: true,
    write: false,
    outdir: 'memory',
    minify: true,
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.MODE': '"production"',
      'import.meta.env.BASE_URL': '"/"',
    },
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: scriptBody,
    },
  });
  const js = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.text;
  const swift = `
    import WebKit
    import AppKit
    let _ = NSApplication.shared
    final class Result: NSObject, WKScriptMessageHandler {
      func userContentController(_ controller: WKUserContentController, didReceive msg: WKScriptMessage) {
        print(msg.body)
        exit(0)
      }
    }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let handler = Result()
    config.userContentController.add(handler, name: "result")
    let view = WKWebView(frame: NSRect(x:0,y:0,width:${width},height:${height}), configuration:config)
    let html = String(data:FileHandle.standardInput.readDataToEndOfFile(), encoding:.utf8)!
    view.loadHTMLString(html, baseURL:nil)
    DispatchQueue.main.asyncAfter(deadline:.now()+15) { print("timeout"); exit(1) }
    RunLoop.main.run()
  `;
  const html =
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>' +
    css +
    '</style><div id="root"></div>' +
    '<script>function done(x){window.webkit.messageHandlers.result.postMessage(x)} window.onerror=(m,s,l,c,e)=>done("ERR: "+(e&&e.stack?e.stack:m)); window.addEventListener("unhandledrejection",e=>done("REJ: "+String(e.reason)));</script>' +
    '<script>' +
    js.replace(/<\/script/gi, '<\\/script') +
    '</script>';
  try {
    const result = execFileSync('/usr/bin/swift', ['-e', swift], { input: html, encoding: 'utf8', timeout: 45000 });
    return result.trim();
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    throw new Error(`${err.message}\nstdout: ${err.stdout ?? ''}\nstderr: ${err.stderr ?? ''}`);
  }
}

// 在 macOS 非持久化 WKWebView 中挂载真实移动应用与组件，不打开真实玩家存档。
it.skipIf(process.platform !== 'darwin')(
  '移动入口、触控浏览、筛选、角色切换、ItemSheet 与禁用提交',
  async () => {
    const res = await runInWebKit(
      390,
      844,
      `
      import { createRoot } from 'react-dom/client';
      import './mobile/styles.css';
      import { StoreContext } from './src/ui/context';
      import { MobileStore } from './mobile/ui/mobileStore';
      import { MobileApp } from './mobile/ui/App';
      import { concatBytes, setU32 } from './src/core/bits';
      import { checksum, parseCharacter } from './src/core/d2s';
      import { ItemMode, StorePage, itemBytes, parseItemBytes, withPlacement } from './src/core/item';
      import { ArtIndex } from './src/art';

      const baseItem = parseItemBytes(Uint8Array.from(${JSON.stringify(Array.from(itemBytes(item)))}), 99);
      const bagItem = withPlacement(baseItem, { mode: ItemMode.Stored, page: StorePage.Inventory, x: 0, y: 0 });
      function makeChar(name, items) {
        const head = new Uint8Array(16 + 319 + 430);
        setU32(head, 0, 0xaa55aa55);
        setU32(head, 4, 99);
        head[36] = 32;
        head.set(new TextEncoder().encode(name), 20);
        const data = concatBytes([
          head,
          Uint8Array.of(103, 102, 255, 1, 105, 102, 74, 77, items.length, 0),
          ...items.map(itemBytes),
          Uint8Array.of(74, 77, 0, 0, 106, 102, 107, 102, 0),
        ]);
        setU32(data, 8, data.length);
        setU32(data, 12, checksum(data));
        return parseCharacter(data, name + '.d2s');
      }

      const probedBatches = [];
      const store = new MobileStore({
        id: 'tauri',
        label: 'iOS',
        canWrite: true,
        isGameRunning: async () => false,
        art: {
          detectInstalls: async () => [],
          pickFolder: async () => null,
          open: async () => ({ kind: 'folder', path: 'synthetic', sprites: [], items_json: null, uniques_json: null, sets_json: null }),
          close: async () => {},
          probe: async (keys) => { probedBatches.push(keys.length); return []; },
          url: (k) => 'hlbart://local/' + k,
        },
      });
      store.folder = '合成移动工作区';
      store.art = new ArtIndex({ kind: 'folder', path: 'synthetic', sprites: [], items_json: null, uniques_json: JSON.stringify({ 'Demon Machine': 'weapon/xbow/demon' }) }, (k) => 'hlbart://local/' + k);
      store.docs.set('甲', { id: '甲', path: '甲.d2s', name: '甲.d2s', dirty: false, doc: makeChar('甲', [bagItem]) });
      store.docs.set('乙', { id: '乙', path: '乙.d2s', name: '乙.d2s', dirty: false, doc: makeChar('乙', []) });
      store.ensureTray();

      let commits = 0;
      let loadCalls = 0;
      let snapshot = store.chronicle.getSnapshot();
      const listeners = new Set();
      const api = {
        getSnapshot: () => snapshot,
        subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
        commit: async () => { commits++; return { status: 'blocked', reason: snapshot.reason }; },
        cancel: () => ({ status: 'cancelled' }),
        load: async ({ characterId: id }) => {
          loadCalls++;
          snapshot = {
            ...snapshot,
            phase: 'ready',
            partition: { mode: 2, hardcore: false, root: 'synthetic', version: 99 },
            inventory: 'loaded',
            character: id ? { id, name: id } : undefined,
            stored: id === '甲' ? [{ key: '1:199', item: baseItem }] : [],
            backpack: id === '甲' ? [{ index: 0, item: bagItem, key: '1:199' }] : [],
          };
          listeners.forEach((fn) => fn());
        },
      };
      const context = Object.create(store, { chronicle: { value: api } });
      createRoot(document.getElementById('root')).render(<StoreContext.Provider value={context}><MobileApp /></StoreContext.Provider>);

      const q = (sel) => document.querySelector(sel);
      const qa = (sel) => Array.from(document.querySelectorAll(sel));
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const wait = async (ms) => {
        if (ms) await sleep(ms);
        await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(null); });
        await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(null); });
      };
      let step = 'mount';
      const check = (ok, msg) => { if (!ok) throw Error(step + ': ' + msg); };

      (async () => {
        await wait();
        step = '1-char';
        // 1) 从角色背包 ItemSheet 检查编年史联动
        check(q('.m-charcard'), '角色卡片不存在');
        q('.m-charcard').click(); await wait();
        step = '1-inv';
        const invBox = q('.m-gridwrap .m-item');
        check(invBox, '角色背包物品存在');
        invBox.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
        invBox.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 5, clientY: 5, pointerId: 1 }));
        await wait(300);
        step = '1-sheet';
        const sheetText = q('.m-sheet')?.textContent ?? '';
        check(sheetText.includes('在编年史中查看') && sheetText.includes('存入编年史（只读）'), 'ItemSheet 只读编年史入口');
        const disabledDeposit = qa('.m-sheet button').find((b) => b.textContent.includes('存入编年史（只读）'));
        check(disabledDeposit && disabledDeposit.disabled, 'ItemSheet 只读按钮禁用');
        disabledDeposit.click();
        check(commits === 0, '点击禁用按钮零提交');
        const jumpBtn = qa('.m-sheet button').find((b) => b.textContent.includes('在编年史中查看'));
        jumpBtn.click(); await wait();
        check(q('.mc-screen') && q('.mc-sheet')?.textContent.includes('Demon Machine'), '从 ItemSheet 跳入详情');
        q('.mc-sheetclose').click(); await wait();
        q('.mc-headbtn').click(); await wait();

        step = '2-stash';
        // 2) 从仓库 Tab 入口进入编年史
        qa('.m-tabs button')[1].click(); await wait();
        const opener = q('.m-chronicle-open');
        check(opener, '仓库内显式编年史入口');
        opener.focus();
        opener.click(); await wait();
        check(q('.mc-screen') && q('.mc-screen').scrollWidth <= q('.mc-screen').clientWidth, '移动端无横向溢出');
        check(q('.mc-headbtn').getBoundingClientRect().height >= 44, '触控目标至少 44px');
        check(probedBatches.length > 0, '不可列举资源包触发补充探测');
        check(q('.mc-notice').textContent.includes('只读') && q('.mc-notice').textContent.includes('发现状态未知'), '只读与未知提示');

        step = '3-filter';
        // 3) 筛选、详情、背包与禁用写入
        qa('.mc-counts button')[1].click(); await wait();
        check(qa('.mc-card').length === 1, '存着状态筛选');
        const input = q('.mc-kindrow input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Demon Machine');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await wait();
        check(qa('.mc-card').length === 1, '名称搜索');
        q('.mc-card.mc-stored').click(); await wait();
        check(q('.mc-sheet').textContent.includes('实物属性'), '展示实物属性');
        const detailActions = qa('.mc-actionrow button');
        check(detailActions.length === 3 && detailActions.every((b) => b.disabled), '详情读写按钮全禁用');
        detailActions.forEach((b) => b.click());
        check(commits === 0, '详情禁用按钮零提交');
        q('.mc-sheetclose').click(); await wait();

        step = '3-bag';
        // 从背包存入面板
        q('.mc-primary-btn').click(); await wait();
        check(q('.mc-sheet').textContent.includes('仓库已有同款'), '背包列表提示同款');
        q('.mc-bag-row').click(); await wait();
        check(q('.mc-sheet').textContent.includes('背包实物') && qa('.mc-actionrow button').every((b) => b.disabled), '背包详情只读禁用');
        q('.mc-sheetclose').click(); await wait();
        q('.mc-sheetclose').click(); await wait();

        step = '4-switch';
        // 4) 切换角色清空旧库存并切换套装
        const sel = q('.mc-targetrow select');
        sel.value = '乙';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await wait();
        check(!q('.mc-card.mc-stored') && q('.mc-footer').textContent.includes('乙 背包 · 0 件'), '角色切换刷新背包与库存');
        qa('.mc-kindrow button')[1].click(); await wait();
        check(q('.mc-group h3')?.textContent.includes('件'), '套装分组显示件数');

        step = '5-esc';
        // 5) Esc 关闭并归还焦点
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait();
        check(!q('.mc-screen') && document.activeElement === opener && commits === 0 && loadCalls >= 2, 'Esc 关闭并归还焦点且零提交');
        done('ok');
      })().catch((e) => done(step + ' => ' + String(e)));
    `,
    );
    expect(res).toBe('ok');
  },
  60000,
);

it.skipIf(process.platform !== 'darwin')(
  '触控确认、取消、满包、冲突、提交中防双提交、旋转、后台恢复及锁定恢复态',
  async () => {
    const res = await runInWebKit(
      320,
      568,
      `
      import { createRoot } from 'react-dom/client';
      import './mobile/styles.css';
      import { StoreContext } from './src/ui/context';
      import { MobileStore } from './mobile/ui/mobileStore';
      import { ChronicleScreen } from './mobile/ui/Chronicle';
      import { ItemMode, StorePage, itemBytes, parseItemBytes, withPlacement } from './src/core/item';

      const baseItem = parseItemBytes(Uint8Array.from(${JSON.stringify(Array.from(itemBytes(item)))}), 99);
      const bagItem = withPlacement(baseItem, { mode: ItemMode.Stored, page: StorePage.Inventory, x: 0, y: 0 });
      const store = new MobileStore({ id: 'tauri', label: 'iOS', canWrite: true });
      store.folder = '合成移动工作区';
      store.docs.set('甲', { id: '甲', path: '甲.d2s', name: '甲.d2s', dirty: false, doc: { kind: 'character', name: '甲', hardcore: false, gameVersion: 2, level: 80, className: 'Sorceress', items: [], mercItems: [], corpseItems: [], stats: {} } });

      let commits = 0;
      let cancels = 0;
      let loads = 0;
      let recovers = 0;
      let mode = 'normal';
      let resolveCommit;
      let snapshot = {
        phase: 'ready',
        partition: { mode: 2, hardcore: false, root: 'synthetic', version: 99 },
        inventory: 'missing',
        stored: [],
        backpack: [{ index: 0, item: bagItem, key: '1:199' }],
        character: { id: '甲', name: '甲' },
        history: 'unknown',
        canWrite: true,
        reason: '',
      };
      const listeners = new Set();
      const emit = () => listeners.forEach((fn) => fn());

      const api = {
        getSnapshot: () => snapshot,
        subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
        load: async () => { loads++; emit(); },
        preview: (move) => {
          if (mode === 'fullbag') throw new Error('背包没有足够的连续空格');
          if (mode === 'conflict') throw new Error('目标格状态已变化，请重新选择操作');
          const p = {
            id: 'tx-1',
            move,
            creates: move.action === 'deposit' ? 'SharedStashSoftCoreV2.swvault' : undefined,
            outgoing: move.action === 'withdraw' ? undefined : bagItem,
            incoming: move.action === 'deposit' ? undefined : withPlacement(baseItem, { mode: ItemMode.Stored, page: StorePage.Inventory, x: 2, y: 1 }),
          };
          snapshot = { ...snapshot, phase: 'preview', preview: p };
          emit();
          return p;
        },
        cancel: () => {
          cancels++;
          snapshot = { ...snapshot, phase: 'ready', preview: undefined };
          emit();
          return { status: 'cancelled' };
        },
        commit: async (id) => {
          commits++;
          snapshot = { ...snapshot, phase: 'committing' };
          emit();
          return await new Promise((resolve) => { resolveCommit = resolve; });
        },
        recover: async () => {
          recovers++;
          snapshot = { ...snapshot, phase: 'ready', reason: '' };
          emit();
          return { status: 'restored', reason: '已恢复' };
        },
      };

      const context = Object.create(store, { chronicle: { value: api } });
      createRoot(document.getElementById('root')).render(
        <StoreContext.Provider value={context}>
          <ChronicleScreen initialCharId="甲" onClose={() => {}} />
        </StoreContext.Provider>,
      );

      const q = (sel) => document.querySelector(sel);
      const qa = (sel) => Array.from(document.querySelectorAll(sel));
      const wait = async () => {
        await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(null); });
        await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(null); });
      };
      const check = (ok, msg) => { if (!ok) throw Error(msg); };

      (async () => {
        await wait();
        check(q('.mc-screen').scrollWidth <= q('.mc-screen').clientWidth, '320px 窄屏无横向溢出');

        // 1) 取消确认（不写盘、不提交）
        q('.mc-primary-btn').click(); await wait();
        q('.mc-bag-row').click(); await wait();
        qa('.mc-actionrow button').find((b) => b.textContent === '存入').click(); await wait();
        check(q('.mc-sheet').textContent.includes('SharedStashSoftCoreV2.swvault'), '显示首次创建侧文件提示');
        qa('.mc-actionrow button').find((b) => b.textContent === '取消').click(); await wait();
        check(cancels === 1 && commits === 0 && !q('.mc-sheet[aria-label="确认存入"]'), '取消丢弃预演且零提交');
        q('.mc-sheetclose').click(); await wait();
        q('.mc-sheetclose').click(); await wait();

        // 2) 满包失败提示
        snapshot = { ...snapshot, inventory: 'loaded', stored: [{ key: '1:199', item: baseItem }] };
        emit(); await wait();
        mode = 'fullbag';
        q('.mc-card.mc-stored').click(); await wait();
        qa('.mc-actionrow button').find((b) => b.textContent === '取出').click(); await wait();
        check(q('[role="alert"]')?.textContent.includes('背包没有足够的连续空格') && commits === 0, '满包提示原因');
        q('.mc-sheetclose').click(); await wait();

        // 3) 冲突失败提示
        mode = 'conflict';
        q('.mc-card.mc-stored').click(); await wait();
        qa('.mc-actionrow button').find((b) => b.textContent === '交换').click(); await wait();
        check(q('[role="alert"]')?.textContent.includes('目标格状态已变化') && commits === 0, '冲突提示原因');
        q('.mc-sheetclose').click(); await wait();

        // 4) 提交中防连点、旋转与后台恢复不触发双提交
        mode = 'normal';
        snapshot = { ...snapshot, inventory: 'missing', stored: [] };
        emit(); await wait();
        q('.mc-primary-btn').click(); await wait();
        q('.mc-bag-row').click(); await wait();
        qa('.mc-actionrow button').find((b) => b.textContent === '存入').click(); await wait();
        const confirmBtn = qa('.mc-actionrow button').find((b) => b.textContent.includes('确认存入'));
        const loadsBeforeCommit = loads;
        confirmBtn.click();
        confirmBtn.click();
        await wait();
        check(commits === 1 && q('.mc-notice').textContent.includes('保存中'), '连点仅触发一次提交并显示保存中');
        window.dispatchEvent(new Event('resize'));
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
        await wait();
        check(commits === 1 && loads === loadsBeforeCommit, '提交中旋转或切回前台不触发双提交或重读');

        // 5) 失败已恢复反馈
        snapshot = { ...snapshot, phase: 'ready', preview: undefined };
        resolveCommit({ status: 'restored', reason: '保存失败，已恢复到操作前状态' });
        await wait();
        check(q('[role="alert"]')?.textContent.includes('已恢复'), '显示失败已恢复状态');

        // 6) 锁定待处理态调用 recover()，且后台切回前台可取消过期预演并重查而不触发提交
        snapshot = { ...snapshot, phase: 'preview', preview: { id: 'tx-stale', move: { action: 'withdraw', key: '1:199' } } };
        emit(); await wait();
        const loadsBeforeVis = loads;
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
        await wait();
        check(cancels === 2 && loads === loadsBeforeVis + 1 && commits === 1, '后台恢复取消过期预演并重查，零额外提交');

        snapshot = { ...snapshot, phase: 'locked', inventory: 'unavailable', reason: '存在未决快照' };
        emit(); await wait();
        const recoverBtn = q('.mc-notice-action');
        check(recoverBtn && recoverBtn.textContent.includes('重新检查'), '锁定态显示重新检查');
        recoverBtn.click(); await wait();
        check(recovers === 1 && commits === 1, '重新检查调用 recover 且无额外提交');

        done('ok');
      })().catch((e) => done(String(e)));
    `,
    );
    expect(res).toBe('ok');
  },
  60000,
);
