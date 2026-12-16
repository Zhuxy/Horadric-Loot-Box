import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ArtIndex } from '../src/art';
import { itemBytes, parseItemBytes } from '../src/core/item';
import type { ChronicleState } from '../src/state/chronicle';
import { Store } from '../src/state/store';
import type { Platform } from '../src/platform/types';
import { ChronicleView, filterChronicle, type Filters } from '../src/ui/ChronicleView';
import { StoreContext } from '../src/ui/context';

const item = parseItemBytes(new Uint8Array(readFileSync('tests/fixtures/d2r-items/unique/0009_8rx_Demon_Machine.d2i')), 99);
const filters: Filters = { kind: 1, category: '', tier: '', query: '', status: 'all' };
const loaded: ChronicleState = {
  phase: 'ready', inventory: 'loaded', stored: [{ key: '1:199', item }],
  backpack: [{ item, index: 2, key: '1:199' }], character: { id: 'A', name: '甲' },
  history: 'unknown', canWrite: false, reason: '尚无已验证的游戏配对样本，此平台未开放编年史写入',
};

function render(state: ChronicleState, art?: ArtIndex) {
  const store = new Store({ id: 'tauri' } as Platform);
  store.art = art;
  store.folder = '合成工作区';
  vi.spyOn(store.chronicle, 'getSnapshot').mockReturnValue(state);
  const commit = vi.spyOn(store.chronicle, 'commit');
  const html = renderToStaticMarkup(createElement(StoreContext.Provider, { value: store },
    createElement(ChronicleView, { onClose: vi.fn() })));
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
  expect(set.visible.every(r => r.key.startsWith('0:'))).toBe(true);
});

it('只读详情、背包和未知历史，不提供可点击的写控件', () => {
  const html = render(loaded);
  expect(html).toContain('尚无已验证的游戏配对样本');
  expect(html).toContain('未存 · 发现状态未知');
  expect(html).toContain('甲 背包');
  expect(html).toContain('仓库已有同款');
  expect(html).not.toMatch(/未发现|发现过|已收录|收录总数/);
  for (const action of ['存入', '取出', '交换']) expect(html).toMatch(new RegExp('<button disabled[^>]*>' + action + '</button>'));
});

it('区分缺失、空库、读取失败，未知库存不产生未存数量', () => {
  const blank = { ...loaded, stored: [], backpack: [], character: undefined };
  expect(render({ ...blank, inventory: 'missing' })).toContain('尚未建立仓库');
  expect(render(blank)).toContain('仓库为空');
  const error: ChronicleState = { ...blank, phase: 'locked', inventory: 'unavailable', reason: '权限不足' };
  const html = render(error);
  expect(html).toContain('库存不可用 · 权限不足');
  expect(html).toContain('未存 —');
  expect(html).not.toContain('未存 · 发现状态未知');
  expect(filterChronicle(error, filters).stored).toBeNull();
});

it('使用导入索引，缺图或失败时回退已有图形', () => {
  const art = new ArtIndex({ kind: 'folder', path: 'synthetic', sprites: ['weapon/test'],
    uniques_json: JSON.stringify({ 'Demon Machine': 'test' }) }, key => 'hlbart://local/' + key);
  expect(render(loaded, art)).toContain('hlbart://local/weapon/test');
  art.failedImages.add('hlbart://local/weapon/test');
  const fallback = render(loaded, art);
  expect(fallback).not.toContain('<img');
  expect(fallback).toContain('<svg');
  expect(render(loaded)).toContain('<svg');
});

// 在 macOS 的非持久化 WebKit 中挂载真实面板，不打开应用工作区。
it.skipIf(process.platform !== 'darwin')('面板入口、切换角色、取消与键盘焦点，禁用操作零提交', async () => {
  const { buildSync } = await import('esbuild');
  const { execFileSync } = await import('node:child_process');
  const bundle = buildSync({
    bundle: true, write: false, outdir: 'memory', minify: true, jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.MODE': '"production"', 'import.meta.env.BASE_URL': '"/"' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import {StoreContext} from './src/ui/context';
      import {Store} from './src/state/store';
      import {Pane} from './src/ui/Pane';
      import {parseItemBytes} from './src/core/item';
      const store = new Store({id:'tauri'});
      store.folder = '合成工作区';
      const item = parseItemBytes(Uint8Array.from(${JSON.stringify(Array.from(itemBytes(item)))}),99);
      for (const name of ['甲','乙']) store.docs.set(name, {id:name,name,doc:{kind:'character',name,hardcore:false,gameVersion:2}});
      let commits = 0;
      let snapshot = store.chronicle.getSnapshot();
      const listeners = new Set();
      const api = {
        getSnapshot: () => snapshot,
        subscribe: fn => {listeners.add(fn); return () => listeners.delete(fn)},
        commit: () => { commits++ },
        load: async ({characterId:id}) => {
          snapshot = {...snapshot,phase:'ready',inventory:'loaded',character:{id,name:id},
            stored: id === '甲' ? [{key:'1:199',item}] : [],
            backpack:id === '甲' ? [{index:0,item}] : []};
          listeners.forEach(fn => fn());
        }
      };
      const context = {...store,chronicle:api};
      createRoot(document.getElementById('root')).render(<StoreContext.Provider value={context}><Pane pane={0}/></StoreContext.Provider>);
      const q = sel => document.querySelector(sel);
      const wait = () => new Promise(done => setTimeout(done,50));
      const check = (condition, msg) => { if (!condition) throw Error(msg) };
      (async () => {
        await wait();
        const opener = q('.chronicle-open');
        opener.focus(); opener.click(); await wait();
        check(q('dialog[open]') && document.activeElement === q('.cv input'), '搜索初始焦点');
        check(q('.cv-bag').textContent.includes('甲') && q('.cv-stored'), '初始角色');
        check(q('.cv').scrollWidth <= q('.cv').clientWidth, '面板横向溢出');
        q('.cv-counts button:nth-child(2)').click(); await wait();
        check(document.querySelectorAll('.cv-card').length === 1, '存着筛选');
        q('.cv-counts button:first-child').click(); await wait();
        const first = q('.cv-card');
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
        await wait();
        check(document.activeElement === first.nextElementSibling, '方向键导航');
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'f',metaKey:true,bubbles:true}));
        const input = q('.cv input');
        check(document.activeElement === input, '快捷键搜索');
        const setQuery = value => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
          input.dispatchEvent(new Event('input',{bubbles:true}));
        };
        setQuery('Demon Machine'); await wait();
        check(document.querySelectorAll('.cv-card').length === 1, '名称搜索');
        q('.cv-stored').click(); await wait();
        check(q('.cv-detail').textContent.includes('实物属性'), '库存详情');
        q('.cv-bag button').click(); await wait();
        check(q('.cv-detail').textContent.includes('背包实物'), '背包详情');
        const actions = [...document.querySelectorAll('.cv-actions button')];
        check(actions.length === 3 && actions.every(b => b.disabled), '只读按钮');
        actions.forEach(b => b.click());
        setQuery(''); await wait();
        const select = q('.cv-header select');
        select.value='乙'; select.dispatchEvent(new Event('change',{bubbles:true})); await wait();
        check(q('.cv-bag').textContent.includes('乙') && !q('.cv-stored') && !q('.cv-bag button'), '角色切换');
        q('.cv-filters button:nth-child(2)').click(); await wait();
        check(q('.cv-list h3')?.textContent.includes('件'), '套组');
        q('.cv').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); await wait();
        check(!q('.cv') && !commits, '取消或只读失败');
        check(document.activeElement === opener, '关闭后焦点');
        done('ok');
      })().catch(e => done(String(e)));
    ` },
  });
  const js = bundle.outputFiles.find(f => f.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find(f => f.path.endsWith('.css'))!.text;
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
    config.userContentController.add(Result(), name: "result")
    let view = WKWebView(frame: NSRect(x:0,y:0,width:1152,height:780), configuration:config)
    let html = String(data:FileHandle.standardInput.readDataToEndOfFile(), encoding:.utf8)!
    view.loadHTMLString(html, baseURL:nil)
    DispatchQueue.main.asyncAfter(deadline:.now()+12) { print("timeout"); exit(1) }
    RunLoop.main.run()
  `;
  const html = '<!doctype html><meta charset="utf-8"><style>' + css + '</style><div id="root"></div>' +
    '<script>function done(x){window.webkit.messageHandlers.result.postMessage(x)} window.onerror=msg=>done(msg);</script>' +
    '<script>' + js.replace(/<\/script/gi, '<\\/script') + '</script>';
  const result = execFileSync('/usr/bin/swift', ['-e', swift], { input: html, encoding: 'utf8', timeout: 45000 });
  expect(result.trim()).toBe('ok');
}, 60000);
