import { useState } from 'react';
import type { D2Character } from '../../src/core/d2s';
import { deploymentBlocker, groupAffixes, monsterArtKey, monsterName, petStats, samePet, type PetEntry } from '../../src/core/petGallery';
import { useStore } from '../../src/ui/context';
import { MobileStore } from './mobileStore';
import { Sheet } from './parts';
import './petGallery.css';

function Portrait({ row, small = false }: { row: number; small?: boolean }) {
  const store = useStore();
  const key = monsterArtKey(row);
  const url = key && store.art?.sprites.has(key) ? store.platform.art?.url(key) : undefined;
  const [failed, setFailed] = useState<string>();
  const show = url && failed !== url;
  return <>
    <span className={`pet-stage${small ? ' pet-small' : ''}`} aria-hidden="true">
      {show ? <img src={url} alt="" onError={() => setFailed(url)} /> : <span>{monsterName(row)}</span>}
    </span>
    {!small && <small>{show ? '动态全身像 · 经典精灵图' : '暂无全身像 · 名称占位'}</small>}
  </>;
}

function Affixes({ ids, payload }: { ids: number[]; payload: Uint8Array }) {
  const { own, granted } = groupAffixes(ids);
  const aura = petStats(payload).aura;
  const grantedLabels = granted.map(l => l === '光环强化' && aura ? `光环强化 · ${aura.name} Lv${aura.level}` : l);
  return <div className="pet-affixes">
    {[own, grantedLabels].map((group, i) => <div key={i}>
      <small>{i ? '技能赠送' : '自带词缀'}</small>
      {group.length ? group.map((label, index) => <span key={index}>{label}</span>) : '无'}
    </div>)}
  </div>;
}

function StatLine({ payload }: { payload: Uint8Array }) {
  const st = petStats(payload);
  return <p className="pet-stats">生命上限 <strong>{st.maxLife.toLocaleString('zh-CN')}</strong>
    {st.baseDmg && <> · 基础伤害 <strong>{st.baseDmg[0]}–{st.baseDmg[1]}</strong></>}</p>;
}

function summary(e: PetEntry) {
  const aura = petStats(e.payload).aura;
  const own = groupAffixes(e.affixes).own;
  return [aura && `${aura.name} Lv${aura.level}`, ...own].filter(Boolean).join(' · ') || '无自带词缀';
}

export function PetGallery({ ch, docId }: { ch: D2Character; docId: string }) {
  const store = useStore();
  const [selected, select] = useState<PetEntry>();
  const [step, setStep] = useState<'details' | 'delete' | 'replace'>('details');
  if (!(store instanceof MobileStore)) return <div className="m-emptybox">陈列室未就绪</div>;
  const warlock = ch.classId === 7 && ch.gameVersion === 3;
  const pet = warlock && ch.follower?.status === 'bound' ? ch.follower : undefined;
  const block = store.galleryBlocker;
  const item = selected && store.gallery.includes(selected) ? selected : undefined;
  const reason = deploymentBlocker(ch, item) || block;
  const close = () => { select(undefined); setStep('details'); };
  const deploy = (replace?: 'keep' | 'discard') => {
    if (item && store.changePet(docId, { type: 'deploy', entry: item, replace })) close();
  };
  return <>
    <div className="m-scroll pet-page">
      {pet ? <section className="pet-card">
        <Portrait row={pet.monsterRow} />
        <h3>{monsterName(pet.monsterRow)}</h3>
        <p>{ch.name} 当前绑定的恶魔</p>
        <StatLine payload={pet.payload} />
        <Affixes ids={pet.affixes} payload={pet.payload} />
        <button disabled={!!block} onClick={() => store.changePet(docId, { type: 'collect' })}>收藏到陈列室</button>
      </section> : <div className="m-emptybox" aria-disabled="true">
        {!warlock ? '只有术士能绑定恶魔，可浏览下方陈列室。' : ch.follower?.status === 'empty'
          ? '尚未绑定恶魔，可从陈列室部署或在游戏中绑定。' : ch.follower?.status === 'invalid' ? ch.follower.reason : '无法读取绑定恶魔数据'}
      </div>}
      <div className="pet-heading"><strong>陈列室</strong>
        <small>账号共享 · 收藏副本 {store.galleryError ? '' : `· ${store.gallery.length} 只`}</small>
      </div>
      {block && <p role="status">{block}</p>}
      {!store.galleryError && !store.gallery.length && <div className="m-emptybox">陈列室还是空的<br />收藏不会改变角色当前的绑定。</div>}
      <div className="pet-grid">
        {store.gallery.map(e => <button key={e.uid} aria-current={!!pet && samePet(pet.payload, e.payload)}
          onClick={() => { select(e); setStep('details'); }}>
          <Portrait row={e.monsterRow} small />
          <strong>{monsterName(e.monsterRow)}</strong>
          <small>{summary(e)}</small>
        </button>)}
      </div>
    </div>
    {item && <div className="pet-overlay"><Sheet open onClose={close}>
      <div className="pet-detail">
        {step === 'details' ? <>
          <Portrait row={item.monsterRow} />
          <h3>{monsterName(item.monsterRow)}</h3>
          <p>收藏来源 {item.sourceCharacter} · {new Date(item.collectedAt).toLocaleDateString('zh-CN')}</p>
          <StatLine payload={item.payload} />
          <Affixes ids={item.affixes} payload={item.payload} />
          <div className="m-sheet-btns">
            <button className="m-primary" disabled={!!reason} onClick={() => pet ? setStep('replace') : deploy()}>部署到 {ch.name}</button>
            <button className="m-danger" disabled={!!block} onClick={() => setStep('delete')}>删除收藏</button>
          </div>
          <p role="status">{reason || '部署将写入角色存档，游戏内效果待真机验证。'}</p>
        </> : step === 'delete' ? <>
          <h3>删除收藏「{monsterName(item.monsterRow)}」？</h3>
          <p>只删除陈列室里的副本，角色身上的恶魔不受影响。</p>
          <div className="m-sheet-btns">
            <button onClick={() => setStep('details')}>取消</button>
            <button className="m-danger" disabled={!!block} onClick={() => {
              if (store.changePet(docId, { type: 'delete', entry: item, confirmed: true })) close();
            }}>确认删除</button>
          </div>
        </> : <>
          <h3>替换 {ch.name} 当前绑定的「{pet && monsterName(pet.monsterRow)}」？</h3>
          {reason && <p role="status">{reason}</p>}
          <p>部署「{monsterName(item.monsterRow)}」不会消耗收藏。直接部署将覆盖当前绑定。</p>
          <div className="m-sheet-btns">
            <button className="m-primary m-wide" disabled={!!reason} onClick={() => deploy('keep')}>先收藏当前宠物再部署</button>
            <button disabled={!!reason} onClick={() => deploy('discard')}>直接部署</button>
            <button onClick={close}>取消</button>
          </div>
        </>}
      </div>
    </Sheet></div>}
  </>;
}
