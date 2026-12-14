import React, { useEffect, useState } from 'react';
import type { UserPersona, UserPersonaChange, UserPersonaLibrary } from '../core/types';

export interface PersonaSnapshot extends UserPersonaLibrary {
  revision: string;
  legacyUserName?: string;
}

interface Props {
  open: boolean;
  pending: boolean;
  refresh: number;
  request: (change?: UserPersonaChange, revision?: string) => Promise<PersonaSnapshot>;
}

export function UserPersonas({ open, pending, refresh, request }: Props) {
  const [shelf, setShelf] = useState<PersonaSnapshot>();
  const [draft, setDraft] = useState<UserPersona | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  // Preserve an unfinished draft across tab switches. Never replace its revision
  // with a newer one until it is saved or discarded.
  useEffect(() => {
    if (!open || draft || busy) return;
    let cancelled = false;
    setShelf(undefined);
    request().then(next => {
      if (!cancelled) { setShelf(next); setError(''); }
    }).catch(err => {
      if (!cancelled) setError(err.message);
    });
    return () => { cancelled = true; };
  }, [open, reload, refresh, request]);

  if (!open) return null;
  function edit(persona: UserPersona | null) {
    setDraft(persona);
    setConfirmDelete(false);
    setError('');
    if (!persona) setReload(n => n + 1);
  }
  async function submit(change: UserPersonaChange) {
    if (!shelf || busy || pending) return;
    setBusy(true);
    setError('');
    try {
      setShelf(await request(change, shelf.revision));
      setDraft(null);
      setConfirmDelete(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  const locked = busy || pending;
  return (
    <section className="main-scroll persona-panel" aria-label="玩家人设">
      <div className="row">
        <strong>{draft ? (draft.id ? '编辑人设' : '新建人设') : '玩家人设'}</strong>
        {!draft && shelf && <button className="btn btn-primary" disabled={busy}
          onClick={() => edit({ id: '', name: '', description: '' })}>+ 新建</button>}
      </div>
      {pending && <div className="muted">当前楼层正在生成，完成后可保存或切换。</div>}
      {error && <div className="row" role="alert">
        <span>{error}</span>
        {draft ? <button className="btn" type="button" onClick={() => edit(null)}>放弃编辑并刷新</button> :
          <button className="btn" type="button" onClick={() => setReload(n => n + 1)}>刷新</button>}
      </div>}
      {!shelf && !error && <div className="muted">正在读取人设…</div>}
      {shelf && (draft ? (
        <form className="persona-editor" onSubmit={event => {
          event.preventDefault();
          if (!draft.name.trim() || confirmDelete) return;
          const fields = { name: draft.name, description: draft.description };
          void submit(draft.id ? { type: 'edit', id: draft.id, ...fields } : { type: 'create', ...fields });
        }}>
          <label>玩家称呼 <code>{'{{user}}'}</code>
            <input className="input" required disabled={busy} autoFocus value={draft.name}
              onChange={e => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label>人设描述 <code>{'{{persona}}'}</code>
            <textarea className="textarea" disabled={busy} value={draft.description}
              placeholder="身份、经历、性格，以及你想让故事知道的事。"
              onChange={e => setDraft({ ...draft, description: e.target.value })} />
          </label>
          <div className="persona-actions">
            <button className="btn btn-primary" disabled={locked || !draft.name.trim() || confirmDelete} type="submit">
              {draft.id ? '保存' : '创建并使用'}
            </button>
            <button className="btn" type="button" disabled={busy} onClick={() => edit(null)}>取消</button>
            {draft.id && draft.id !== shelf.activeId && !confirmDelete &&
              <button className="btn btn-danger" type="button" disabled={locked}
                onClick={() => setConfirmDelete(true)}>删除</button>}
          </div>
          {confirmDelete && <div className="persona-actions" role="alert">
            <span>删除这份人设？已写入的楼层会保留。</span>
            <button className="btn btn-danger" disabled={locked} type="button"
              onClick={() => void submit({ type: 'delete', id: draft.id })}>确认删除</button>
            <button className="btn" type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>保留</button>
          </div>}
        </form>
      ) : (
        <>
          <div className="persona-help">所有角色卡共用当前玩家。切换后从下一轮生效，不改写已有楼层。</div>
          <ul className="persona-list">
            {shelf.profiles.map(profile => {
              const active = profile.id === shelf.activeId;
              return (
                <li key={profile.id} aria-current={active}>
                  <div className="row">
                    <strong>{profile.name}</strong>
                    <div className="persona-actions">
                      {active ? <span>使用中</span> :
                        <button className="btn" disabled={locked}
                          onClick={() => void submit({ type: 'activate', id: profile.id })}>使用</button>}
                      <button className="btn" disabled={busy} onClick={() => edit(profile)}>编辑</button>
                    </div>
                  </div>
                  <p>{profile.description || '还没有填写人设描述'}</p>
                </li>
              );
            })}
          </ul>
        </>
      ))}
    </section>
  );
}
