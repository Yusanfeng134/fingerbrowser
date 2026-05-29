# 浏览器环境支持从代理池选择代理 — Design

**Status:** Approved
**Date:** 2026-05-29
**Scope:** Renderer-only UI addition; reuses existing backend API
**Affected files:** `src/renderer/src/App.tsx`, `src/renderer/src/styles.css`

---

## Summary

Add a "从代理池加载" quick-pick row at the top of the proxy-settings card
inside the browser-environment detail drawer. Selecting an entry and
clicking [应用] calls the existing server-side
`window.fingerBrowser.proxyPool.applyToProfile({entryId, profileId, matchTimezone})`
API and reloads the profile. For unsaved (new) profiles, auto-save first so
the apply has a `profileId` to target. One-time copy semantics — no
persistent reference between profile and pool entry.

## Goal & Non-Goals

### Goal

Let operators apply a proxy from the proxy pool to a single profile from
inside the environment detail form, the same way batch operations
already allow it for multiple profiles. This eliminates the friction of
copy-pasting host/port/user/pass into manual fields and ensures the
proxy's encrypted password is correctly applied via the server.

### Non-Goals

- **No persistent binding** — profile does not store a `proxyPoolEntryId`
  reference; updates to the pool entry will not propagate to applied
  profiles. (Brainstorming Q1 decision.)
- **No schema or backend changes** — `ProxyConfig`, `ProxyPoolEntry`,
  and the SQLite schema are untouched. We reuse `applyToProfile` IPC.
- **No batch operation changes** — batch flow already has the same
  capability (`profileBatchDraft.proxyPoolEntryId` + `handleBatchApplyProxy`).
- **No pool rotation / scheduling** — single-shot apply only.
- **No "current proxy came from pool entry X" indicator** — would imply
  a binding model we explicitly rejected.

## UX

### Placement

Top of the existing 代理设置 card inside the profile detail drawer.
New row sits above the `启用代理` toggle.

```
┌─ 代理设置 ──────────────────────────────────────────────┐
│ 从代理池加载  [选择代理 ▾]  ☑同步时区  [应用]            │  ← new
│ ──────────────────────────────────────────────────────  │
│ ☑ 启用代理                                                │  ← existing
│ 类型 [http ▾]                                             │
│ Host  [_______]                                           │
│ Port  [_]   用户 [_]   密码 [_]                          │
│ Bypass [_______]                                          │
└─────────────────────────────────────────────────────────┘
```

### Element-by-element decisions

| Element | Decision | Rationale |
|---------|----------|-----------|
| Pool selector | Native `<select>` with placeholder `选择代理 ▾`, lists pool entries by `name` | N ≤ ~50 in practice; native select gets free keyboard nav |
| Pool selector empty state | When `proxyPoolEntries.length === 0`, show single disabled option `代理池为空 · 前往配置` + a small link next to selector that navigates to proxies workspace | Avoids dead-end for new users |
| Apply button | Standalone `[应用]` button (not select `onChange`) | Two-step prevents accidental application when scrolling through options |
| Match-timezone checkbox | Default **checked** | Timezone consistency with proxy is the core anti-detection strategy for an enterprise fingerprint browser; opt-out is rare |
| Bad-status entry | Pool entries with `lastTestStatus: 'failed'` get a ⚠️ suffix in their option label; still selectable | User awareness without blocking flow |

### User flows

1. **Existing profile, pool has entries**
   - User opens profile in drawer → scrolls to 代理设置 → picks entry → clicks 应用
   - Notice: `已从「{entry.name}」加载代理 {host}:{port}`
   - Form fields auto-populate with new values; password stays write-only (empty)

2. **New (unsaved) profile**
   - User opens new-profile form → fills name/group → picks entry → clicks 应用
   - Backend auto-saves the draft first (`profiles.create(draftToCreateInput(draft))`)
   - Then calls `applyToProfile` with the new id
   - Form refreshes with applied values
   - One click for user; two RPCs under the hood

3. **Pool is empty**
   - Selector shows disabled `代理池为空 · 前往配置`
   - Adjacent link → `setActiveNavKey('proxies')`

## Implementation

### Renderer state additions

Two new local states scoped to the detail drawer (not part of `DraftState`):

```ts
const [draftProxyPoolEntryId, setDraftProxyPoolEntryId] = useState('');
const [draftProxyMatchTimezone, setDraftProxyMatchTimezone] = useState(true);
```

These reset to `('', true)` when the selected profile changes.

### New handler

```ts
const handleApplyProxyPoolToDraft = (): void => {
  if (!draftProxyPoolEntryId) {
    setNotice('请选择代理池条目');
    return;
  }
  void run('从代理池加载代理', async () => {
    let profileId = draft.id;

    // Auto-save unsaved drafts first so applyToProfile has a target id.
    if (!profileId) {
      const created = await window.fingerBrowser.profiles.create(
        draftToCreateInput(draft)
      );
      profileId = created.id;
      setSelectedId(profileId);
    }

    await window.fingerBrowser.proxyPool.applyToProfile({
      entryId: draftProxyPoolEntryId,
      profileId,
      matchTimezone: draftProxyMatchTimezone
    });

    // Mirror handleBatchApplyProxy's refresh pattern (App.tsx:1393).
    // loadProfiles() reloads the profiles array; the useEffect at
    // App.tsx:~L928 then re-derives selectedProfile and rebuilds the
    // draft via setDraft(profileToDraft(selectedProfile)), so we do
    // NOT need a separate profiles.get call (that API does not exist).
    await loadProfiles();
    await loadProxyRuntimeStatus(profileId);
    await loadAudits(profileId);

    const entry = proxyPoolEntries.find((e) => e.id === draftProxyPoolEntryId);
    return entry
      ? `已从「${entry.name}」加载代理 ${entry.host}:${entry.port}`
      : undefined;
  });
};
```

Helper assumptions (verified against code):
- `profileToDraft(profile)` is defined at `App.tsx:413` and is already
  used by the selected-profile effect, the duplicate-profile flow, and
  the template-create flow.
- `loadProfiles()`, `loadProxyRuntimeStatus(id)`, `loadAudits(id)` are
  established refresh helpers used by `handleBatchApplyProxy`
  (`App.tsx:1393-1395`).
- The detail-form draft refresh is triggered by the effect at
  `App.tsx:~L928` that watches `selectedProfile` (derived from
  `profiles.find`) and calls `setDraft(profileToDraft(selectedProfile))`.

### JSX insertion

Insert `<div className="proxy-pool-quickpick">…</div>` immediately before
the existing `启用代理` toggle inside the proxy-settings section of the
detail drawer.

```tsx
<div className="proxy-pool-quickpick">
  <label>
    <span>从代理池加载</span>
    <select
      aria-label="从代理池选择代理"
      value={draftProxyPoolEntryId}
      onChange={(event) => setDraftProxyPoolEntryId(event.target.value)}
      disabled={proxyPoolEntries.length === 0 || busy}
    >
      <option value="">
        {proxyPoolEntries.length === 0 ? '代理池为空' : '选择代理'}
      </option>
      {proxyPoolEntries.map((entry) => (
        <option key={entry.id} value={entry.id}>
          {entry.name} · {entry.host}:{entry.port}
          {entry.lastTestStatus === 'failed' ? ' ⚠️' : ''}
        </option>
      ))}
    </select>
  </label>
  <label className="proxy-pool-quickpick-match">
    <input
      type="checkbox"
      checked={draftProxyMatchTimezone}
      onChange={(event) => setDraftProxyMatchTimezone(event.target.checked)}
    />
    同步时区
  </label>
  {proxyPoolEntries.length === 0 ? (
    <button
      type="button"
      className="secondary-button"
      onClick={() => setActiveNavKey('proxies')}
    >
      前往配置
    </button>
  ) : (
    <button
      type="button"
      className="primary-button"
      onClick={handleApplyProxyPoolToDraft}
      disabled={!draftProxyPoolEntryId || busy}
    >
      应用
    </button>
  )}
</div>
```

### CSS additions (token-based)

```css
.proxy-pool-quickpick {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  padding: var(--space-3);
  border: 1px dashed var(--color-border-default);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
}

.proxy-pool-quickpick > label {
  display: grid;
  gap: 4px;
  flex: 1 1 200px;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.proxy-pool-quickpick-match {
  flex: 0 0 auto !important;
  flex-direction: row !important;
  align-items: center;
  display: flex !important;
  gap: var(--space-1);
  padding-bottom: var(--space-1);
}

.proxy-pool-quickpick select {
  height: 32px;
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border-default);
  border-radius: var(--radius-md);
  background: var(--color-bg-elevated);
  font-size: var(--font-size-sm);
}
```

## Edge Cases

| Scenario | Behavior |
|----------|----------|
| Pool has 0 entries | Selector disabled, label `代理池为空`; primary button replaced by `[前往配置]` that navigates to proxies workspace |
| Selected entry has `lastTestStatus: 'failed'` | Option label suffixed with ⚠️; apply still allowed; no extra blocking dialog (user awareness only) |
| `applyToProfile` rejects (server error) | `run()` framework catches → shows error in notice; form values unchanged |
| Auto-save of new profile fails | Caught by same `run()` → error notice → `applyToProfile` not invoked → form keeps current values |
| User has existing proxy and applies a new entry | New entry's values overwrite (this is the user's intent) |
| User edits proxy fields after applying | Decoupled from pool (one-time copy semantics) — manual edits stick |
| User changes `selectedId` while quickpick row has stale entryId | `useEffect` resets `draftProxyPoolEntryId` to `''` when `selectedId` changes |
| Apply succeeds for new profile auto-saved with empty proxy | Profile-list re-renders to show the new row; drawer stays open on it |

## A11y

- Selector: native `<select>` with `aria-label="从代理池选择代理"`
- Match-timezone checkbox: `<input type="checkbox">` wrapped in `<label>` (implicit association)
- Apply button: `disabled` state controlled by `!draftProxyPoolEntryId || busy`
- Empty-state replacement button (`前往配置`) is a real `<button>`, keyboard reachable
- The whole quickpick row is inside the existing form, picked up by normal Tab order; no focus-trap concerns

## Test Plan

Manual verification (no automated tests planned — pattern matches existing
batch-apply flow which is also covered manually):

- [ ] **Existing profile + apply**: drawer open on saved profile → pick entry → 应用 → notice fires → host/port/scheme/username/bypass fields populate; password field empty (write-only)
- [ ] **New profile + apply**: 新建环境 → fill name + group → pick entry → 应用 → profile appears in list → drawer reflects auto-saved id; proxy fields populated; notice shows entry name
- [ ] **No selection**: click 应用 with default `(选择代理)` → notice `请选择代理池条目`; no RPC fired
- [ ] **Empty pool**: with 0 pool entries, selector shows `代理池为空`; 应用 button replaced with 前往配置; clicking navigates to proxies workspace
- [ ] **Match timezone**: pick entry whose `timezone` differs from current → 应用 → profile timezone updated to entry.timezone; uncheck → not updated
- [ ] **Bad-status entry**: entry with `lastTestStatus: 'failed'` shows ⚠️ in option; selectable; applies
- [ ] **Backend error**: simulate (e.g., by deleting entry between selection and click) → notice shows error string; form values unchanged
- [ ] **Profile switch resets selector**: select entry A in profile P1, switch to profile P2 in list → selector back to `选择代理` placeholder, match-timezone back to default
- [ ] **Launch after apply**: 应用 → 启动 Chromium → verify launched Chromium uses applied proxy (DevTools or proxy-test page)

## Out of Scope (YAGNI)

- "Unbind proxy" button — existing flow (uncheck 启用代理, then save) already does this
- Show "当前代理来自池条目 X" tag — implies binding model that was explicitly rejected
- Pool entry search/filter dropdown — N<50 is fine for native select
- Auto-apply when proxy pool is updated — explicitly out of scope (one-time copy)
- Multi-entry rotation per profile — different feature, separate spec

## References

- Backend API: `src/main/ipc.ts:400` — `proxyPool.applyToProfile` handler
- Existing batch flow: `src/renderer/src/App.tsx:1375` — `handleBatchApplyProxy`
- DraftState shape: `src/renderer/src/App.tsx:122` — proxy* fields
- Pool entry type: `src/shared/types.ts:150` — `ProxyPoolEntry`
- Brainstorming session: Q1 chose "一次性复制" (one-time copy) over persistent binding
