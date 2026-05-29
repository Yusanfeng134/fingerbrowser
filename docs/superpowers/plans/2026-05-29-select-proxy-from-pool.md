# Select Proxy From Pool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "从代理池加载" quickpick row at the top of the environment detail drawer's proxy section so operators can apply a proxy-pool entry to a single profile in one click instead of copy-pasting fields.

**Architecture:** Pure renderer addition. Two new local state values (selected entry id + match-timezone toggle) and one handler that calls the existing server-side `window.fingerBrowser.proxyPool.applyToProfile` API. For unsaved profiles the handler first calls `profiles.create` to obtain an id. Post-apply refresh mirrors the proven `handleBatchApplyProxy` pattern. No schema or backend changes.

**Tech Stack:** React 18, TypeScript, lucide-react icons, native `<select>`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-05-29-select-proxy-from-pool-design.md`

---

## File Structure

| File | Change |
|------|--------|
| `src/renderer/src/App.tsx` | Add 2 local state declarations; add 1 reset `useEffect`; add 1 handler function; insert ~28-line JSX block in the detail-drawer proxy section |
| `src/renderer/src/styles.css` | Append `.proxy-pool-quickpick` family of CSS rules (~40 lines, token-based) |

## Important Spec Correction

The spec's UX mockup shows a `☑ 启用代理` toggle above the proxy fields. The current renderer **does not have such a toggle** — `draft.proxyEnabled` is derived implicitly from `Boolean(profile.proxy)` ([App.tsx:421](src/renderer/src/App.tsx#L421)) and the save logic enables the proxy whenever `draft.proxyHost` is non-empty. The quickpick will therefore be inserted **immediately after the `<div className="form-title">代理配置</div>` block** at the very top of the proxy `form-section` (App.tsx around line 4454), not "above the enable toggle". Spec intent unchanged.

## Insertion Anchors (find these unique strings, line numbers may drift)

| Purpose | Anchor (search text) |
|---------|----------------------|
| State decls | After existing detail-drawer state, near `const [profileTemplates, setProfileTemplates] = useState<ProfileTemplate[]>([]);` |
| Reset useEffect | After other selectedId-dependent effects; search for an existing effect with `selectedId` in deps |
| Handler insertion | After `handleStopProfileRow` function (added in Day 1 PR), before `handleArchiveProfile` |
| JSX insertion | Inside the second `<section className="form-section">` containing `代理配置`, between the closing `</div>` of `form-title` and the first `<div className="inline-grid">` |
| CSS insertion | After the `.env-summary-bar` family added in Phase C, before the dead `.profile-ops-summary` block |

---

## Task 1: Add quickpick state + selection-reset effect

**Files:**
- Modify: `src/renderer/src/App.tsx` (state declarations + useEffect)

- [ ] **Step 1: Locate insertion point for state**

Run: `grep -n "const \[profileTemplates, setProfileTemplates\] = useState" src/renderer/src/App.tsx`

Expected: one line number, e.g. `505:  const [profileTemplates, ...`. Use the line **immediately after** as your insertion point.

- [ ] **Step 2: Add the two new state declarations**

Insert these two lines on a new line immediately after the `profileTemplates` declaration:

```tsx
  const [draftProxyPoolEntryId, setDraftProxyPoolEntryId] = useState('');
  const [draftProxyMatchTimezone, setDraftProxyMatchTimezone] = useState(true);
```

- [ ] **Step 3: Locate insertion point for the reset effect**

Run: `grep -n "if (selectedProfile) {" src/renderer/src/App.tsx | head -3`

Expected: at least one match, e.g. `927:    if (selectedProfile) {`. Find the surrounding `useEffect(() => { ... }, [selectedProfile, ...])` block — this is the effect that reacts to the active profile changing.

- [ ] **Step 4: Add a small companion useEffect for resetting the quickpick selection**

Add this **new** useEffect immediately after the existing `selectedProfile` effect (do not modify the existing one):

```tsx
  // Reset proxy-pool quickpick whenever the selected profile changes so
  // a stale selection from profile A is not carried over to profile B.
  useEffect(() => {
    setDraftProxyPoolEntryId('');
    setDraftProxyMatchTimezone(true);
  }, [selectedId]);
```

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`

Expected: PASS (no new errors). If `useEffect` is not imported, add it to the React import at the top of the file.

---

## Task 2: Add `handleApplyProxyPoolToDraft` handler

**Files:**
- Modify: `src/renderer/src/App.tsx` (insert handler function)

- [ ] **Step 1: Locate insertion point**

Run: `grep -n "const handleStopProfileRow" src/renderer/src/App.tsx`

Expected: one match (from the Day 1 PR commit e487969). Locate the closing `};` of that function — your insertion goes on the next line.

- [ ] **Step 2: Insert the handler**

Add this complete function immediately after the closing `};` of `handleStopProfileRow`:

```tsx
  // Apply a proxy-pool entry to the currently-edited profile. For an
  // unsaved (new) profile, auto-save it first so applyToProfile has a
  // target id. Mirrors the post-apply refresh pattern used by
  // handleBatchApplyProxy at App.tsx:1393-1395.
  const handleApplyProxyPoolToDraft = (): void => {
    if (!draftProxyPoolEntryId) {
      setNotice('请选择代理池条目');
      return;
    }
    void run('从代理池加载代理', async () => {
      let profileId = draft.id;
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
      // Reload profiles; the existing selectedProfile useEffect will
      // re-derive the draft via setDraft(profileToDraft(selectedProfile)).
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

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`

Expected: PASS. If any symbol is reported missing (e.g. `proxyPoolEntries`), it is in scope — re-check the insertion location is inside the App component.

---

## Task 3: Insert quickpick JSX in the detail drawer's proxy section

**Files:**
- Modify: `src/renderer/src/App.tsx` (insert JSX block)

- [ ] **Step 1: Find the exact insertion point**

Run:

```bash
grep -n "代理配置" src/renderer/src/App.tsx
```

Expected: two matches. The one inside the env detail drawer is the SECOND match (around line 4453). The first match (around 4020) is the proxy-pool entry edit form — do NOT touch it.

The structure around the env-drawer match is:

```tsx
            <section className="form-section">
              <div className="form-title">
                <Wifi size={17} />
                代理配置
              </div>
              <div className="inline-grid">       ← insert ABOVE this line
                <label>
                  代理协议
```

- [ ] **Step 2: Insert the quickpick JSX**

Insert this block on a new line immediately before the `<div className="inline-grid">` that starts the proxy field grid (the one inside the env-drawer form-section, not the proxy-pool one):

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

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`

Expected: PASS.

- [ ] **Step 4: Lint**

Run: `npm run lint`

Expected: PASS with 0 warnings (`--max-warnings=0` is enforced per `package.json`).

---

## Task 4: Add `.proxy-pool-quickpick` CSS

**Files:**
- Modify: `src/renderer/src/styles.css` (append rules in the env-summary-bar neighbourhood)

- [ ] **Step 1: Locate insertion point**

Run:

```bash
grep -n "^/\* TODO(cleanup): the .profile-ops-summary" src/renderer/src/styles.css
```

Expected: one match (the cleanup-marker comment added in Phase C). Insert your new CSS **before** this comment line.

- [ ] **Step 2: Insert the CSS block**

Insert this complete block immediately before the `/* TODO(cleanup): ... */` comment:

```css
/* --- proxy-pool-quickpick: select an entry from the proxy pool and    --- */
/* --- apply it to the current profile in the env detail drawer.        --- */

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
  flex: 1 1 160px;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
}

.proxy-pool-quickpick > label.proxy-pool-quickpick-match {
  display: flex;
  flex-direction: row;
  align-items: center;
  flex: 0 0 auto;
  gap: var(--space-1);
  padding-bottom: 6px;
  color: var(--color-text-secondary);
  font-weight: var(--font-weight-medium);
}

.proxy-pool-quickpick select {
  height: 32px;
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border-default);
  border-radius: var(--radius-md);
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
}

.proxy-pool-quickpick select:disabled {
  color: var(--color-text-muted);
  background: var(--color-bg-sunken);
}

.proxy-pool-quickpick .primary-button,
.proxy-pool-quickpick .secondary-button {
  flex: 0 0 auto;
  align-self: flex-end;
}
```

- [ ] **Step 3: Verify CSS brace balance + token references resolve**

Run:

```bash
o=$(grep -o "{" src/renderer/src/styles.css | wc -l | tr -d ' ')
c=$(grep -o "}" src/renderer/src/styles.css | wc -l | tr -d ' ')
echo "{ = $o    } = $c    $([[ $o == $c ]] && echo OK || echo MISMATCH)"
```

Expected: braces balanced.

```bash
# Check all var(--token) refs in styles.css resolve to defs in tokens.css
grep -oE "var\(--[a-z0-9-]+\)" src/renderer/src/styles.css | sed -E 's/var\((--[a-z0-9-]+)\)/\1/' | sort -u > /tmp/refs.txt
grep -oE "^\s*--[a-z0-9-]+:" src/renderer/src/tokens.css | sed -E 's/^[[:space:]]*//; s/:$//' | sort -u > /tmp/defs.txt
comm -23 /tmp/refs.txt /tmp/defs.txt
rm /tmp/refs.txt /tmp/defs.txt
```

Expected: empty output (no unresolved refs).

---

## Task 5: Verify end-to-end + commit

**Files:**
- None (verification + git only)

- [ ] **Step 1: Full pre-commit sanity**

Run all three checks in one go:

```bash
npm run typecheck && npm run lint
```

Expected: both PASS. If lint fails on `--max-warnings=0`, fix the lint issue inline.

- [ ] **Step 2 (optional but recommended): Test suite**

Run: `npm test`

Expected: existing tests pass; no new tests added (per spec: manual verification only). Skip if `node_modules` not warmed up and time-budget pressing.

- [ ] **Step 3: Manual smoke (if dev environment is up)**

If a dev environment is available, run `npm run dev` and walk through the spec's Test Plan checklist:

- 既有 profile + apply: drawer 内选 entry → 应用 → 通知出现 → 字段被填
- 新 profile + apply: 新建环境 → 填名/分组 → 选 entry → 应用 → 列表多一行 + drawer 字段被填
- 未选条目就点应用: 通知 `请选择代理池条目`
- 代理池 0 条目: select 显示 `代理池为空`，按钮变 `[前往配置]`
- 切换 selected 环境: quickpick 重置回 `选择代理` + `同步时区` 默认勾选

If dev env not available, skip — pattern matches existing batch-apply flow.

- [ ] **Step 4: Stage + commit**

```bash
git add src/renderer/src/App.tsx src/renderer/src/styles.css
git status
```

Expected: only those two files modified, no stray changes.

```bash
git commit -m "$(cat <<'EOF'
feat(profiles): pick proxy from pool in env detail form

Adds a "从代理池加载" quickpick row at the top of the env detail
drawer's proxy section. Operators can select a proxy-pool entry from
a native dropdown, optionally keep the matchTimezone default, and
apply with one click.

Reuses the existing server-side proxyPool.applyToProfile IPC (already
used by batch operations); no schema or backend changes. One-time
copy semantics — no persistent profile→entry binding.

Behavior:
- Existing profile: applyToProfile directly
- New unsaved profile: profiles.create first to get an id, then apply
- 0 pool entries: dropdown shows "代理池为空"; apply button becomes
  [前往配置] which navigates to the proxies workspace
- Failed-test entries show ⚠️ in the option label but remain selectable
- Switching selected profile resets quickpick selection

Spec:  docs/superpowers/specs/2026-05-29-select-proxy-from-pool-design.md
Plan:  docs/superpowers/plans/2026-05-29-select-proxy-from-pool.md

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 5: Confirm**

Run: `git log --oneline -5`

Expected: top entry is the new commit; previous 5 commits are the design-token, a11y, Day 1 UX polish, Phase C, and spec commits.

---

## Done

When all 5 tasks check out, the feature is shipped. Push and PR (or fold into the existing open PR for the env-page UX series).

## Self-Review Notes (for plan author)

**Spec coverage check:**
- ✅ Storage model (one-time copy) — Task 2 handler uses `applyToProfile` directly with no reference storage
- ✅ UX placement — Task 3 inserts above the proxy fields (corrected from spec mockup)
- ✅ Auto-save for new profile — Task 2 handler `if (!profileId) profiles.create(...)`
- ✅ Match-timezone default checked — Task 1 `useState(true)`
- ✅ Empty pool state — Task 3 conditional dropdown content + button swap
- ✅ Failed-status ⚠️ — Task 3 option label suffix
- ✅ Selection reset on profile switch — Task 1 reset useEffect
- ✅ Post-apply refresh — Task 2 mirrors `handleBatchApplyProxy:1393`
- ✅ A11y — Task 3 has aria-label, semantic labels, native button
- ✅ CSS uses tokens — Task 4 every value is `var(--...)`
- ✅ Out-of-scope items confirmed not included (no unbind button, no binding indicator, no entry search)

**Placeholder scan:** no TBD / TODO / "implement appropriate" in any task. All code blocks are complete.

**Type consistency:** `draftProxyPoolEntryId` (string), `draftProxyMatchTimezone` (boolean), `handleApplyProxyPoolToDraft` — names match across tasks.
