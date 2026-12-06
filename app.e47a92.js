// ═══════════════════════════════════════════════════════════
// MediHome — Family Health Companion
// ═══════════════════════════════════════════════════════════

let medicines = [];
let editingId = null;
// Remembers a "no, this is a different medicine" dismissal from the
// duplicate-medicine prompt below, keyed by the normalised name, so
// re-blurring the same field without changing it doesn't re-nag.
let _dupMedIgnoredKey = null;
let searchTimeout = null;
let activeFilter = 'all';   // 'all' | 'low' | 'expiring' | 'expired'
let sortOrder = 'expiry';   // 'expiry' | 'name' | 'quantity' | 'added'
let compactView = false;

// Dynamic lists — seeded from data, then user-editable via gear icons
let customCategories = [];
let customForms = [];
let customOwners = [];      // [{key, label, short}]
let customTypes = [];
let healthDiary = [];       // current branch's health diary entries
let currentHealthOwner = null; // which owner tab is selected in the Health Diary modal
let ownerProfiles = {};     // current branch's owner health profiles: { [ownerKey]: {weight,height,age,gender,image,updatedAt} }
let currentProfileOwner = null; // which owner tab is selected in the Owner Health Profile modal
let ownerProfileEditMode = false; // whether the profile's vitals fields (weight/height/DOB/gender/blood group) are currently editable
let _ownerProfileEditSnapshot = null; // { weight, height, dob, gender, bloodGroup } as they were right before Edit was pressed — restored on Cancel
const STICKY_NOTE_COLORS = ['yellow', 'pink', 'blue', 'green', 'purple'];
let _stickyNoteColor = STICKY_NOTE_COLORS[0]; // re-rolled each time the profile modal opens or the owner tab changes — see _rerollStickyNoteColor()
let quantityLog = [];       // current branch's log of add/delete/increase/decrease (last 20)
let trashedMedicines = []; // current branch's deleted medicines, auto-purged after 15 days
let editingHealthEntryId = null; // set while editing an existing entry
let devices = [];           // current branch's medical devices
let currentMgmtField = '';  // 'category' | 'owner' | 'form' | 'type' — which manage modal is open

// ── Custom Dialog System (replaces native prompt/confirm/alert) ───────────
// Promise-based, styled to match the app's modal system. Each opener resets
// every optional field so leftover state from a previous call (e.g. choices)
// never bleeds into the next one.
let _dlgResolve = null;

function _dlgReset() {
  document.getElementById('dlgMessage').classList.remove('hidden');
  document.getElementById('dlgFieldWrap').classList.add('hidden');
  document.getElementById('dlgChoices').classList.add('hidden');
  document.getElementById('dlgChoices').innerHTML = '';
  document.getElementById('dlgCancelBtn').classList.remove('hidden');
  document.getElementById('dlgCancelBtn').textContent = 'Cancel';
  const okBtn = document.getElementById('dlgOkBtn');
  okBtn.classList.remove('hidden', 'dlg-danger');
  okBtn.textContent = 'OK';
}

function _openDlgOverlay() {
  const ov = document.getElementById('dlgOverlay');
  ov.classList.remove('hidden');
  setTimeout(() => ov.classList.add('active'), 10);
  lockBodyScroll();
}
function _closeDlgOverlay() {
  const ov = document.getElementById('dlgOverlay');
  ov.classList.remove('active');
  setTimeout(() => ov.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}

// Called by the OK/Cancel/close buttons and by choice items (with the chosen
// value). `val` is `true` for a plain OK, a string for a chosen value, or
// `null`/`undefined` for cancel.
function _dlgResolveClick(val) {
  if (!_dlgResolve) return;
  const resolve = _dlgResolve;
  _dlgResolve = null;
  _closeDlgOverlay();
  resolve(val);
}

function customAlert(message, opts = {}) {
  return new Promise(resolve => {
    _dlgResolve = () => resolve(undefined);
    _dlgReset();
    document.getElementById('dlgTitle').textContent = opts.title || 'Notice';
    document.getElementById('dlgMessage').textContent = message;
    document.getElementById('dlgCancelBtn').classList.add('hidden');
    _openDlgOverlay();
  });
}

function customConfirm(message, opts = {}) {
  return new Promise(resolve => {
    _dlgResolve = (val) => resolve(!!val);
    _dlgReset();
    document.getElementById('dlgTitle').textContent = opts.title || 'Please Confirm';
    document.getElementById('dlgMessage').textContent = message;
    const okBtn = document.getElementById('dlgOkBtn');
    okBtn.textContent = opts.okLabel || (opts.danger ? 'Delete' : 'OK');
    okBtn.classList.toggle('dlg-danger', !!opts.danger);
    _openDlgOverlay();
    setTimeout(() => okBtn.focus(), 60);
  });
}

function customPrompt(message, defaultValue = '', opts = {}) {
  return new Promise(resolve => {
    _dlgResolve = (val) => {
      const inputEl = document.getElementById('dlgInput');
      const result = val === true ? inputEl.value : null;
      if (opts.type === 'password') inputEl.value = ''; // never leave a typed password sitting in the DOM
      resolve(result);
    };
    _dlgReset();
    document.getElementById('dlgTitle').textContent = opts.title || 'Enter Value';
    document.getElementById('dlgMessage').textContent = message || '';
    document.getElementById('dlgMessage').classList.toggle('hidden', !message);
    document.getElementById('dlgFieldWrap').classList.remove('hidden');
    const input = document.getElementById('dlgInput');
    input.type = opts.type || 'text';
    input.value = defaultValue || '';
    input.placeholder = opts.placeholder || '';
    input.autocomplete = opts.type === 'password' ? 'new-password' : ''; // stop password managers autofilling this check
    const promptOk = document.getElementById('dlgOkBtn');
    promptOk.textContent = opts.okLabel || 'OK';
    promptOk.classList.toggle('dlg-danger', !!opts.danger);
    _openDlgOverlay();
    setTimeout(() => { input.focus(); input.select(); }, 60);
  });
}

// Numbered/typed-answer prompt replaced with a tappable list of choices.
// `choices`: [{label, value}]. Resolves to the chosen value, or undefined if
// cancelled — matching the old promptMoveDestination() contract.
// Values are dispatched by index (not embedded in the onclick attribute) so
// labels/values containing quotes or apostrophes can never break the markup.
let _dlgChoiceValues = [];
function _dlgChoiceClick(i) {
  _dlgResolveClick(_dlgChoiceValues[i]);
}
function customChoice(message, choices, opts = {}) {
  return new Promise(resolve => {
    _dlgResolve = (val) => resolve(typeof val === 'string' ? val : undefined);
    _dlgReset();
    document.getElementById('dlgTitle').textContent = opts.title || 'Choose an Option';
    document.getElementById('dlgMessage').textContent = message || '';
    document.getElementById('dlgMessage').classList.toggle('hidden', !message);
    _dlgChoiceValues = choices.map(c => c.value);
    const choicesEl = document.getElementById('dlgChoices');
    choicesEl.classList.remove('hidden');
    choicesEl.innerHTML = choices.map((c, i) => `
      <button type="button" class="dlg-choice-item" onclick="_dlgChoiceClick(${i})">${escHtml(c.label)}</button>
    `).join('');
    document.getElementById('dlgOkBtn').classList.add('hidden'); // choices double as the OK action
    _openDlgOverlay();
  });
}

bindOverlayClose(document.getElementById('dlgOverlay'), () => _dlgResolveClick(null));

document.addEventListener('keydown', (e) => {
  const dlg = document.getElementById('dlgOverlay');
  if (dlg && dlg.classList.contains('active')) {
    if (e.key === 'Enter' && !document.getElementById('dlgOkBtn').classList.contains('hidden')) {
      e.preventDefault();
      _dlgResolveClick(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      _dlgResolveClick(null);
    }
  }
  const hf = document.getElementById('healthFormOverlay');
  if (hf && hf.classList.contains('active')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      _healthFormResolve(null);
    } else if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.id !== 'hfMedInput') {
      // hfMedInput has its own Enter behaviour (add medicine chip / pick a
      // suggestion) via _hfMedsKeydown — Enter there must not also save.
      e.preventDefault();
      _healthFormResolve(true);
    }
  }
  const df = document.getElementById('deviceFormOverlay');
  if (df && df.classList.contains('active')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      _deviceFormResolve(null);
    } else if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
      e.preventDefault();
      _deviceFormResolve(true);
    }
  }
  // Owner Health Profile — Enter saves the vitals form while it's in edit
  // mode (mirrors the Add/Edit Medicine modal's Enter-to-save).
  const op = document.getElementById('ownerProfileModal');
  if (op && op.classList.contains('active') && ownerProfileEditMode &&
      e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
    e.preventDefault();
    saveProfileEditMode();
  }
  // Profile Photo picker/cropper — Enter in the URL field loads it (same as
  // tapping "Load"); Enter elsewhere while the cropper's Save button is
  // showing saves the photo.
  const ae = document.getElementById('avatarEditOverlay');
  if (ae && ae.classList.contains('active') && e.key === 'Enter') {
    if (e.target.id === 'avUrlInput') {
      e.preventDefault();
      _avLoadUrl();
    } else if (e.target.tagName !== 'TEXTAREA') {
      const avSaveBtn = document.getElementById('avSaveBtn');
      if (avSaveBtn && !avSaveBtn.classList.contains('hidden')) {
        e.preventDefault();
        _avSaveCrop();
      }
    }
  }
});

// ── Health Diary Entry Form (replaces the 4 chained prompt() calls) ───────
let _hfResolve = null;
// Medicines on the form are now an ordered add/remove list (chips), each
// with its own M/A/E dose ticks — not a single comma-separated text field.
// Dose ticks are tracked per medicine (medName -> Set of 'morning'/etc), not
// one shared Set for the whole entry — so "took it in the morning" means a
// specific medicine was taken then, not that everything on the entry was.
let _hfMedList = [];   // ordered medicine names currently on this entry
let _hfDosesByMed = {};
// An entry with no medicines yet (issue-only, e.g. "Rest and hydration")
// falls back to one generic dose row, keyed by ''.
let _hfEditingIndex = null; // index of the chip whose name is being renamed inline, or null
let _hfDragIndex = null;    // index of the chip currently being drag-reordered, or null

// Native HTML5 drag only starts from the grip handle (draggable is toggled
// on mousedown/mouseup) so dragging a chip doesn't compete with tapping its
// buttons. If the mouse is released anywhere other than the handle's own
// mouseup (e.g. the drag ends outside the list), this cleans up the stray
// draggable attribute so the chip doesn't stay accidentally draggable.
document.addEventListener('mouseup', () => {
  document.querySelectorAll('.hf-med-chip[draggable="true"]').forEach(el => el.removeAttribute('draggable'));
});

function _hfRenderMedsList() {
  const listEl = document.getElementById('hfMedsList');
  const genericGroup = document.getElementById('hfGenericDoseGroup');

  if (!_hfMedList.length) {
    // No medicines added yet — there's nothing to mark as "taken", so hide
    // "Doses taken" entirely rather than showing a row with no medicine
    // attached to it. It reappears once a medicine chip exists, since each
    // chip carries its own M/A/E ticks right there.
    listEl.innerHTML = '';
    genericGroup.classList.add('hidden');
    if (!_hfDosesByMed['']) _hfDosesByMed[''] = new Set();
    return;
  }

  genericGroup.classList.add('hidden');
  const lastIndex = _hfMedList.length - 1;
  listEl.innerHTML = _hfMedList.map((med, i) => {
    const set = _hfDosesByMed[med] || new Set();
    const nameHtml = _hfEditingIndex === i
      ? `<input type="text" class="hf-med-chip-edit-input" id="hfMedEditInput${i}" value="${escHtml(med)}"
           onkeydown="_hfRenameKeydown(event, ${i})" onblur="_hfCommitEditMedicine(${i}, this.value)" />`
      : `<span class="hf-med-chip-name" onclick="_hfStartEditMedicine(${i})" title="Tap to rename">
           <i class="fa-solid fa-pills"></i><span class="hf-med-chip-text">${escHtml(med)}</span>
           <i class="fa-solid fa-pen hf-med-chip-edit-icon"></i>
         </span>`;
    return `
    <div class="hf-med-chip" data-index="${i}"
      ondragover="_hfChipDragOver(event)"
      ondrop="_hfChipDrop(event, ${i})"
      ondragstart="_hfChipDragStart(event, ${i})"
      ondragend="_hfChipDragEnd(event)">
      <span class="hf-med-drag-handle" title="Drag to reorder" onmousedown="_hfArmDrag(${i})">
        <i class="fa-solid fa-grip-vertical"></i>
      </span>
      ${nameHtml}
      <span class="hf-med-chip-ticks">${DOSE_TIME_ORDER.map(t => `
        <button type="button" class="dose-tick ${set.has(t) ? 'dose-tick-active' : ''}" title="${t.charAt(0).toUpperCase()}${t.slice(1)} — ${escHtml(med)}" onclick="_hfToggleDose(decodeURIComponent('${encodeURIComponent(med)}'),'${t}')">
          <i class="fa-solid ${DOSE_TIME_ICONS[t]}"></i>
        </button>`).join('')}</span>
      <span class="hf-med-chip-reorder-mobile">
        <button type="button" class="hf-med-chip-arrow" ${i === 0 ? 'disabled' : ''} onclick="_hfMoveMedicine(${i}, -1)" title="Move up" aria-label="Move up"><i class="fa-solid fa-chevron-up"></i></button>
        <button type="button" class="hf-med-chip-arrow" ${i === lastIndex ? 'disabled' : ''} onclick="_hfMoveMedicine(${i}, 1)" title="Move down" aria-label="Move down"><i class="fa-solid fa-chevron-down"></i></button>
      </span>
      <button type="button" class="hf-med-chip-remove" title="Remove ${escHtml(med)}" aria-label="Remove ${escHtml(med)}" onclick="_hfRemoveMedicine(decodeURIComponent('${encodeURIComponent(med)}'))">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>`;
  }).join('');
}

function _hfToggleDose(med, t) {
  if (!_hfDosesByMed[med]) _hfDosesByMed[med] = new Set();
  if (_hfDosesByMed[med].has(t)) _hfDosesByMed[med].delete(t); else _hfDosesByMed[med].add(t);
  _hfRenderMedsList();
}

// ── Reordering: drag-and-drop on desktop, up/down arrows on mobile ───────
// Both end up calling the same splice-based reorder, so which one the person
// used doesn't matter — the result (and what gets saved) is identical.
function _hfArmDrag(index) {
  const chip = document.querySelector(`.hf-med-chip[data-index="${index}"]`);
  if (chip) chip.setAttribute('draggable', 'true');
}
function _hfChipDragStart(event, index) {
  _hfEditingIndex = null;
  _hfDragIndex = index;
  event.dataTransfer.effectAllowed = 'move';
  // Firefox won't start a drag at all unless setData is called.
  event.dataTransfer.setData('text/plain', String(index));
  event.currentTarget.classList.add('hf-med-chip-dragging');
}
function _hfChipDragOver(event) {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
}
function _hfChipDrop(event, index) {
  event.preventDefault();
  event.stopPropagation();
  if (_hfDragIndex === null || _hfDragIndex === index) return;
  const [moved] = _hfMedList.splice(_hfDragIndex, 1);
  _hfMedList.splice(index, 0, moved);
  _hfDragIndex = null;
  _hfRenderMedsList();
}
function _hfChipDragEnd(event) {
  event.currentTarget.classList.remove('hf-med-chip-dragging');
  event.currentTarget.removeAttribute('draggable');
  _hfDragIndex = null;
}
function _hfMoveMedicine(index, dir) {
  const newIndex = index + dir;
  if (newIndex < 0 || newIndex >= _hfMedList.length) return;
  _hfEditingIndex = null;
  const [moved] = _hfMedList.splice(index, 1);
  _hfMedList.splice(newIndex, 0, moved);
  _hfRenderMedsList();
}

// ── Renaming a medicine already on the entry, any time before Save ───────
function _hfStartEditMedicine(index) {
  _hfEditingIndex = index;
  _hfRenderMedsList();
  const input = document.getElementById(`hfMedEditInput${index}`);
  if (input) { input.focus(); input.select(); }
}
function _hfRenameKeydown(event, index) {
  if (event.key === 'Enter') {
    event.preventDefault();
    _hfCommitEditMedicine(index, event.target.value);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    _hfEditingIndex = null;
    _hfRenderMedsList();
  }
}
function _hfCommitEditMedicine(index, rawValue) {
  // Enter already commits and clears _hfEditingIndex; the blur that follows
  // (moving focus away) would otherwise try to commit a second time against
  // a now-stale index — bail out if this edit session already ended.
  if (_hfEditingIndex !== index) return;
  const newName = (rawValue || '').trim();
  const oldName = _hfMedList[index];
  if (!newName) {
    // Blank isn't a valid medicine name — revert to what it was rather than
    // silently deleting the medicine out from under someone mid-edit.
    _hfEditingIndex = null;
    _hfRenderMedsList();
    return;
  }
  const isDuplicate = newName.toLowerCase() !== oldName.toLowerCase() &&
    _hfMedList.some((m, i) => i !== index && m.toLowerCase() === newName.toLowerCase());
  if (isDuplicate) {
    showToast(`"${newName}" is already on this entry.`, 'info');
    return; // stay in edit mode so the name can be fixed
  }
  _hfMedList[index] = newName;
  if (newName !== oldName) {
    _hfDosesByMed[newName] = _hfDosesByMed[oldName] || new Set();
    if (newName.toLowerCase() !== oldName.toLowerCase()) delete _hfDosesByMed[oldName];
  }
  _hfEditingIndex = null;
  _hfRenderMedsList();
}

// Adds a medicine chip (case-insensitive de-duped against what's already on
// the entry). Returns true if it was added, false if it was blank/duplicate.
function _hfAddMedicine(rawName) {
  const name = (rawName || '').trim();
  if (!name) return false;
  if (_hfMedList.some(m => m.toLowerCase() === name.toLowerCase())) {
    showToast(`"${name}" is already on this entry.`, 'info');
    return false;
  }
  _hfEditingIndex = null;
  _hfMedList.push(name);
  if (!_hfDosesByMed[name]) _hfDosesByMed[name] = new Set();
  _hfRenderMedsList();
  return true;
}
function _hfRemoveMedicine(name) {
  _hfEditingIndex = null;
  _hfMedList = _hfMedList.filter(m => m !== name);
  delete _hfDosesByMed[name];
  _hfRenderMedsList();
}
function _hfAddMedicineFromInput() {
  const input = document.getElementById('hfMedInput');
  if (_hfAddMedicine(input.value)) {
    input.value = '';
    const box = document.getElementById('hfMedsSuggest');
    box.classList.add('hidden');
    box.innerHTML = '';
    input.focus();
  }
}

// opts: {title, date, issue, meds, notes, doseLabel, dosesByMed}
// dosesByMed: { medName: ['morning', ...] } — pre-fills ticks per medicine.
// Resolves to {date, issue, meds, notes, dosesByMed} or null if cancelled.
function openHealthEntryForm(opts = {}) {
  return new Promise(resolve => {
    _hfResolve = resolve;
    document.getElementById('healthFormTitle').textContent = opts.title || 'Add Health Diary Entry';
    document.getElementById('hfDate').value = opts.date || '';
    document.getElementById('hfIssue').value = opts.issue || '';
    document.getElementById('hfMedInput').value = '';
    document.getElementById('hfNotes').value = opts.notes || '';
    document.getElementById('hfMedsSuggest').classList.add('hidden');
    document.getElementById('hfMedsSuggest').innerHTML = '';
    _hfMedicinePool = null; // rebuilt on next keystroke, picking up anything added since the form last opened
    _hfSuggestMatches = [];
    _hfSuggestActiveIndex = -1;
    document.getElementById('hfDoseLabel').textContent = opts.doseLabel || 'Doses taken';
    _hfMedList = (opts.meds || '').split(/[,;]/).map(s => s.trim()).filter(Boolean);
    _hfEditingIndex = null;
    _hfDragIndex = null;
    _hfDosesByMed = {};
    if (opts.dosesByMed) {
      Object.keys(opts.dosesByMed).forEach(med => { _hfDosesByMed[med] = new Set(opts.dosesByMed[med]); });
    }
    _hfRenderMedsList();
    document.getElementById('healthFormError').classList.add('hidden');
    const ov = document.getElementById('healthFormOverlay');
    ov.classList.remove('hidden');
    setTimeout(() => ov.classList.add('active'), 10);
    lockBodyScroll();
    setTimeout(() => document.getElementById('hfIssue').focus(), 60);
  });
}
function _closeHealthFormOverlay() {
  const ov = document.getElementById('healthFormOverlay');
  ov.classList.remove('active');
  setTimeout(() => ov.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
  // The suggestion box lives outside the modal (see index.html note), so it
  // won't auto-hide with the modal itself — close it explicitly here,
  // covering every close path (Save, Cancel, X, Escape, backdrop click).
  const box = document.getElementById('hfMedsSuggest');
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}

// ── "Medicines taken" autocomplete ─────────────────────────────────────
// Suggests from medicines already in inventory plus anything typed into
// past Health Diary entries, so it works even for things like home
// remedies that were never added as inventory items.
let _hfMedicinePool = null;
let _hfSuggestMatches = [];
let _hfSuggestActiveIndex = -1; // -1 = nothing highlighted yet

function _hfBuildMedicinePool() {
  const pool = new Set();
  // Names of medicines currently at 0 stock — tracked separately so a past
  // diary mention of the same name (logged back when it still had stock)
  // doesn't keep getting suggested either, once it's run out.
  const zeroStock = new Set();
  medicines.forEach(m => {
    if (!m.name) return;
    if (m.quantity > 0) pool.add(m.name.trim());
    else zeroStock.add(m.name.trim().toLowerCase());
  });
  // Deleted medicines are already gone from the array above by the time we
  // get here, so nothing further is needed to exclude those.
  healthDiary.forEach(e => {
    if (!e.medicines) return;
    e.medicines.split(/[,;]/).forEach(s => {
      const t = s.trim();
      if (t && !zeroStock.has(t.toLowerCase())) pool.add(t);
    });
  });
  return Array.from(pool);
}

function _hfPositionSuggestBox() {
  const input = document.getElementById('hfMedInput');
  const box = document.getElementById('hfMedsSuggest');
  const r = input.getBoundingClientRect();
  box.style.left = r.left + 'px';
  box.style.top = (r.bottom + 4) + 'px';
  box.style.width = r.width + 'px';
}

function _hfMedsInput() {
  const input = document.getElementById('hfMedInput');
  const box = document.getElementById('hfMedsSuggest');
  const val = input.value.trim();
  if (!val) { box.classList.add('hidden'); box.innerHTML = ''; return; }

  if (!_hfMedicinePool) _hfMedicinePool = _hfBuildMedicinePool();
  const lower = val.toLowerCase();
  const matches = _hfMedicinePool
    // Skip medicines already added as a chip — no point suggesting a duplicate.
    .filter(name => name.toLowerCase().includes(lower) && !_hfMedList.some(m => m.toLowerCase() === name.toLowerCase()))
    .sort((a, b) => {
      const aStarts = a.toLowerCase().startsWith(lower) ? 0 : 1;
      const bStarts = b.toLowerCase().startsWith(lower) ? 0 : 1;
      return aStarts !== bStarts ? aStarts - bStarts : a.localeCompare(b);
    })
    .slice(0, 5);

  if (!matches.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  _hfSuggestMatches = matches;
  _hfSuggestActiveIndex = -1;
  _hfRenderSuggestBox();
  _hfPositionSuggestBox();
  box.classList.remove('hidden');
}

function _hfRenderSuggestBox() {
  const box = document.getElementById('hfMedsSuggest');
  box.innerHTML = _hfSuggestMatches.map((name, i) =>
    `<button type="button" id="hfSuggestItem${i}" class="hf-suggest-item ${i === _hfSuggestActiveIndex ? 'hf-suggest-active' : ''}" onmousedown="event.preventDefault(); _hfPickSuggestion(${i})">${escHtml(name)}</button>`
  ).join('');
}

// Arrow keys (and Tab) move the highlight through the suggestions; Enter
// confirms the highlighted pick (or, with no dropdown open, adds whatever
// was typed as a new chip — free-form entries like home remedies still
// work); Escape closes the dropdown. Tab intentionally does NOT pick on its
// own — only Enter commits — so repeated Tabs let you cycle through every
// match before choosing one, instead of always locking in the first result.
// A comma or semicolon is also a quick "commit this medicine" shortcut, for
// anyone used to the old comma-separated typing habit.
function _hfMedsKeydown(event) {
  const box = document.getElementById('hfMedsSuggest');
  const hasSuggestions = !!(box && !box.classList.contains('hidden') && _hfSuggestMatches.length);

  if (event.key === 'ArrowDown' && hasSuggestions) {
    event.preventDefault();
    _hfSuggestActiveIndex = (_hfSuggestActiveIndex + 1) % _hfSuggestMatches.length;
    _hfRenderSuggestBox();
    document.getElementById(`hfSuggestItem${_hfSuggestActiveIndex}`)?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'ArrowUp' && hasSuggestions) {
    event.preventDefault();
    _hfSuggestActiveIndex = _hfSuggestActiveIndex <= 0 ? _hfSuggestMatches.length - 1 : _hfSuggestActiveIndex - 1;
    _hfRenderSuggestBox();
    document.getElementById(`hfSuggestItem${_hfSuggestActiveIndex}`)?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Tab' && hasSuggestions) {
    // Tab moves the highlight to the next suggestion (like Down) instead
    // of picking one — so repeatedly pressing Tab cycles through all the
    // matches to preview each, rather than immediately committing to the
    // first match and leaving no way to reach the second or third.
    // Enter is what actually confirms the highlighted pick.
    event.preventDefault();
    _hfSuggestActiveIndex = (_hfSuggestActiveIndex + 1) % _hfSuggestMatches.length;
    _hfRenderSuggestBox();
    document.getElementById(`hfSuggestItem${_hfSuggestActiveIndex}`)?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (hasSuggestions) {
      const pick = _hfSuggestActiveIndex >= 0 ? _hfSuggestActiveIndex : 0;
      _hfPickSuggestion(pick);
    } else {
      _hfAddMedicineFromInput();
    }
  } else if (event.key === 'Escape') {
    if (hasSuggestions) box.classList.add('hidden');
  } else if (event.key === ',' || event.key === ';') {
    event.preventDefault();
    _hfAddMedicineFromInput();
  }
}

function _hfPickSuggestion(i) {
  const name = _hfSuggestMatches[i];
  if (!name) return;
  _hfAddMedicine(name);
  const input = document.getElementById('hfMedInput');
  input.value = '';
  document.getElementById('hfMedsSuggest').classList.add('hidden');
  input.focus();
}

document.addEventListener('click', (e) => {
  const box = document.getElementById('hfMedsSuggest');
  const input = document.getElementById('hfMedInput');
  if (box && !box.classList.contains('hidden') && e.target !== input && !box.contains(e.target)) {
    box.classList.add('hidden');
  }
});
// Keep the suggestion box glued to the input if the modal (or page) scrolls
// or the viewport resizes while it's open — it's fixed-positioned so it can
// escape the modal's own overflow clipping, but that means it won't move
// with the input automatically.
window.addEventListener('scroll', () => {
  const box = document.getElementById('hfMedsSuggest');
  if (box && !box.classList.contains('hidden')) _hfPositionSuggestBox();
}, true);
window.addEventListener('resize', () => {
  const box = document.getElementById('hfMedsSuggest');
  if (box && !box.classList.contains('hidden')) _hfPositionSuggestBox();
});
function _healthFormResolve(save) {
  if (!_hfResolve) return;
  if (save) {
    // Anything still typed in the medicine box but not yet added as a chip
    // shouldn't be silently lost on Save — commit it now, same as pressing
    // Enter or a comma would have.
    const pendingMed = document.getElementById('hfMedInput').value.trim();
    if (pendingMed) _hfAddMedicine(pendingMed);
    const issue = document.getElementById('hfIssue').value.trim();
    const meds = _hfMedList.join(', ');
    if (!issue && !meds) {
      const err = document.getElementById('healthFormError');
      err.textContent = 'Please fill in either a health update or a medicine taken.';
      err.classList.remove('hidden');
      document.getElementById('hfIssue').focus();
      return; // keep the form open so the person can fix it
    }
  }
  const resolve = _hfResolve;
  _hfResolve = null;
  // A blank "issue" (medicine-only entry, e.g. a general wellness supplement
  // with no specific problem behind it) still needs a non-empty headline —
  // every other part of the app (diary list, PDF export, AI assistant
  // context, severity scoring) reads entry.issue as the entry's display
  // label. Falling back to "General / Preventive" keeps all of that working
  // without forcing the person to invent a fake "issue" just to save.
  const issueVal = document.getElementById('hfIssue').value.trim();
  const medRows = _hfMedList.length ? _hfMedList : [''];
  const result = save ? {
    date: document.getElementById('hfDate').value,
    issue: issueVal || 'General / Preventive',
    meds: _hfMedList.join(', '),
    notes: document.getElementById('hfNotes').value.trim(),
    dosesByMed: medRows.reduce((out, med) => {
      const set = _hfDosesByMed[med] || new Set();
      out[med] = DOSE_TIME_ORDER.filter(t => set.has(t));
      return out;
    }, {})
  } : null;
  _closeHealthFormOverlay();
  resolve(result);
}
bindOverlayClose(document.getElementById('healthFormOverlay'), () => _healthFormResolve(null));

// ── Branches ("houses") ─────────────────────────────────────
// Each branch is a fully independent set of medicines/categories/forms/owners/types.
// `medicines`/`customCategories`/etc. above always mirror the *active* branch —
// every other function in this file keeps working unmodified.
let branches = {};            // { branchId: { name, medicines, categories, forms, owners, types } }
let branchOrder = [];         // display order of branch IDs
let activeBranchId = null;    // branch currently loaded into medicines/customX
let defaultBranchId = null;   // branch that auto-loads on every refresh
let _branchInitialized = false; // true once the first real page load has run
let _welcomePopupShownThisSession = false; // shows once per real page load, not on every background sync
let _welcomeAttentionItems = [];
let _welcomeOwnerItems = [];
let lastBackupAt = null; // ms timestamp of the last JSON backup download (stored in the cloud so every device agrees)

// Units that are countable → auto low-stock
const COUNTABLE_UNITS = [
  'tablets','tablet','capsules','capsule',
  'pieces','piece',
  'pouches','pouch','sachets','sachet',
  'lozenges','lozenge','candy','candies',
  'strips','strip',
  'doses','dose','puffs','puff',
  'bandages','bandage','rolls','roll'
];
// Thresholds for auto low-stock by unit type
const LOW_THRESHOLDS = {
  tablets:5, tablet:5, capsules:5, capsule:5,
  pieces:3, piece:3,
  pouches:2, pouch:2, sachets:2, sachet:2,
  lozenges:3, lozenge:3, candy:3, candies:3,
  strips:1, strip:1,
  doses:5, dose:5, puffs:5, puff:5,
  bandages:3, bandage:3, rolls:3, roll:3
};

// Fallback defaults used only if a deleted category/form/owner/type needs somewhere to land
const FALLBACK_CATEGORY = 'Debility & Wellness';
const FALLBACK_FORM = 'Edible Drops';
const FALLBACK_OWNER = 'shared';
const FALLBACK_TYPE = 'homeopathic';

const DEFAULT_OWNERS = [
  { key:'shared', label:"👨‍👩‍👧 Family — Shared by All", short:'👨‍👩‍👧 Family' },
  { key:'babita', label:"👩 Mumma's Medicines",            short:'👩 Mumma'  },
  { key:'shivam', label:"👦 Shivam's Medicines",            short:'👦 Shivam' }
];
const DEFAULT_CATEGORIES = [
  'Fever, Cold & Cough Care','Mouth Ulcer Care','Pain Relief & Injury Care',
  'Digestion, Gut Health & Hydration','Allergies & Infections',"Uterus & Women's Health",
  'Eye Care','Jaw Pain Care','Hair & Nail Health','Cold & Cough Care',
  'Gut & Appetite Care','Hair Care','Debility & Wellness'
];
const DEFAULT_FORMS = [
  'Eye Drops','Drops','Edible Drops','Tablets','Chewable Tablets','Cream','Ointment',
  'Gel/Liquid','Tonic','Bandage','Rehydration Pouch','Candy/Lozenges','Hair Oil',
];
const DEFAULT_TYPES = ['homeopathic','allopathic','ayurvedic'];

// ── Init ─────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  initScrollFeatures();
  setHeaderHeightVar();
  initImageDropZone();
  // Restore persisted compact view and sort order
  if (localStorage.getItem('compactView') === 'true') {
    compactView = true;
    document.body.classList.add('compact-view');
  }
  const savedSort = localStorage.getItem('sortOrder');
  if (savedSort) {
    sortOrder = savedSort;
  }
  updateSortLabel();
  initAuthGate(); // shows login screen if signed out; calls loadData() once signed in
});

// Keep stats bar exactly flush under the header at all times
function setHeaderHeightVar() {
  const h = document.querySelector('.site-header');
  const s = document.querySelector('.stats-bar');
  if (!h) return;
  const update = () => {
    document.documentElement.style.setProperty('--header-h', h.offsetHeight + 'px');
    if (s) document.documentElement.style.setProperty('--stats-h', s.offsetHeight + 'px');
  };
  update();
  new ResizeObserver(update).observe(h);
  if (s) new ResizeObserver(update).observe(s);
  window.addEventListener('resize', update, { passive: true });
}

// ── Authentication ───────────────────────────────────────
let _dataLoadedOnce = false;

function initAuthGate() {
  window._fbAuth.onChange((user) => {
    const loginScreen = document.getElementById('loginScreen');
    const submitBtn = document.getElementById('loginSubmitBtn');
    if (user) {
      if (loginScreen) loginScreen.classList.add('hidden');
      document.body.classList.remove('login-locked');
      if (submitBtn) submitBtn.classList.remove('btn-loading');
      if (!_dataLoadedOnce) {
        _dataLoadedOnce = true;
        loadData(); // Firebase listener triggers renderAll() when data arrives
      }
    } else {
      _dataLoadedOnce = false;
      medicines = [];
      const list = document.getElementById('medicineList');
      if (list) list.innerHTML = '';
      if (loginScreen) loginScreen.classList.remove('hidden');
      document.body.classList.add('login-locked');
      const passEl = document.getElementById('loginPassword');
      if (passEl) passEl.value = '';
    }
  });
}

function handleLogin(e) {
  e.preventDefault();
  const emailEl = document.getElementById('loginEmail');
  const passEl = document.getElementById('loginPassword');
  const rememberEl = document.getElementById('loginRemember');
  const errorEl = document.getElementById('loginError');
  const btn = document.getElementById('loginSubmitBtn');
  const email = (emailEl.value || '').trim();
  const password = passEl.value || '';

  if (!email || !password) {
    showLoginError('Please enter both email and password.');
    return;
  }

  errorEl.classList.add('hidden');
  btn.disabled = true;
  btn.classList.add('btn-loading');

  window._fbAuth
    .login(email, password, rememberEl.checked)
    .catch((err) => {
      console.error('Login failed:', err);
      showLoginError(friendlyAuthError(err));
      btn.disabled = false;
      btn.classList.remove('btn-loading');
    });
  // On success, initAuthGate()'s onChange listener takes over (hides screen, loads data).
}

function showLoginError(msg) {
  const errorEl = document.getElementById('loginError');
  if (!errorEl) return;
  errorEl.textContent = msg || 'Could not sign in. Please try again.';
  errorEl.classList.remove('hidden');
}

function friendlyAuthError(err) {
  const code = err && err.code;
  const map = {
    'auth/invalid-email': 'That email address looks invalid.',
    'auth/user-not-found': 'Incorrect email or password.',
    'auth/wrong-password': 'Incorrect email or password.',
    'auth/invalid-credential': 'Incorrect email or password.',
    'auth/invalid-login-credentials': 'Incorrect email or password.',
    'auth/too-many-requests': 'Too many attempts. Please wait and try again.',
    'auth/network-request-failed': 'Network error — check your connection.',
  };
  return (code && map[code]) || 'Could not sign in. Please try again.';
}

async function confirmLogout() {
  if (await customConfirm('Log out of MediHome on this device?', { title: 'Log Out' })) logout();
}

function logout() {
  window._fbAuth.logout();
}

function loadData() {
  // Show loading state
  document.getElementById('medicineList').innerHTML =
    '<div class="empty-state"><div class="loading-spinner" role="status" aria-label="Loading"></div><p>Loading from cloud…</p></div>';

  window._fbListen(data => {
    let needsMigrationSave = false;
    lastBackupAt = (data && !Array.isArray(data) && Number(data.lastBackupAt)) || null;

    if (data && data.branches && typeof data.branches === 'object' && Object.keys(data.branches).length) {
      // Current shape: multiple branches
      branches = data.branches;
      branchOrder = (data.branchOrder && data.branchOrder.length)
        ? data.branchOrder.filter(id => branches[id])
        : Object.keys(branches);
      // Include any branch present in `branches` but missing from the order list
      const missingFromOrder = Object.keys(branches).filter(id => !branchOrder.includes(id));
      if (missingFromOrder.length) { branchOrder.push(...missingFromOrder); needsMigrationSave = true; }
      if (!data.defaultBranchId || !branches[data.defaultBranchId]) needsMigrationSave = true;
      defaultBranchId = (data.defaultBranchId && branches[data.defaultBranchId]) ? data.defaultBranchId : branchOrder[0];
    } else if (data && data.medicines && Array.isArray(data.medicines)) {
      // Pre-branches shape: { medicines:[...], categories:[...], forms:[...], owners:[...] }
      // Migrate the existing data into a single "Home" branch so nothing is lost.
      const id = 'home';
      branches = { [id]: {
        name: 'Home',
        medicines: data.medicines,
        categories: (data.categories && data.categories.length) ? data.categories : DEFAULT_CATEGORIES.slice(),
        forms:      (data.forms && data.forms.length) ? data.forms : DEFAULT_FORMS.slice(),
        owners:     (data.owners && data.owners.length) ? data.owners : DEFAULT_OWNERS.slice(),
        types:      (data.types && data.types.length) ? data.types : DEFAULT_TYPES.slice()
      }};
      branchOrder = [id];
      defaultBranchId = id;
      needsMigrationSave = true;
    } else if (data && Array.isArray(data) && data.length > 0) {
      // Legacy shape: plain array of medicines (old saves)
      const id = 'home';
      branches = { [id]: {
        name: 'Home', medicines: data,
        categories: DEFAULT_CATEGORIES.slice(), forms: DEFAULT_FORMS.slice(),
        owners: DEFAULT_OWNERS.slice(), types: DEFAULT_TYPES.slice()
      }};
      branchOrder = [id];
      defaultBranchId = id;
      needsMigrationSave = true;
    } else {
      // First time ever — seed with defaults
      const id = 'home';
      branches = { [id]: {
        name: 'Home', medicines: JSON.parse(JSON.stringify(MEDICINE_DB)),
        categories: DEFAULT_CATEGORIES.slice(), forms: DEFAULT_FORMS.slice(),
        owners: DEFAULT_OWNERS.slice(), types: DEFAULT_TYPES.slice()
      }};
      branchOrder = [id];
      defaultBranchId = id;
      needsMigrationSave = true;
    }

    // Only jump to the default/home branch on the very FIRST load of this
    // session (a real page refresh). This same listener re-fires on every
    // subsequent save too (since saving writes back to this same data), and
    // if we reset activeBranchId every time, saving a medicine while working
    // on a non-default branch would silently yank you back to the default
    // branch mid-edit. Refresh = reset to default; saving = stay put.
    if (!_branchInitialized) {
      activeBranchId = defaultBranchId;
      _branchInitialized = true;
    } else if (!branches[activeBranchId]) {
      // Edge case: the branch we were on got deleted from elsewhere — fall
      // back to default rather than pointing at a branch that no longer exists.
      activeBranchId = defaultBranchId;
    }
    loadActiveBranchIntoState();
    // Only write back when the shape actually needed migrating/seeding —
    // avoids an unnecessary save (and possible listener feedback loop) on every normal load.
    if (needsMigrationSave) saveAllBranches();
  });
}

// Copies the active branch's data into the working variables that the rest
// of the app reads/writes (medicines, customCategories, etc.), then re-renders.
function loadActiveBranchIntoState() {
  const b = branches[activeBranchId];
  if (!b) return;
  medicines        = b.medicines || [];
  customCategories = (b.categories && b.categories.length) ? b.categories : DEFAULT_CATEGORIES.slice();
  customForms      = (b.forms && b.forms.length) ? b.forms : DEFAULT_FORMS.slice();
  customOwners     = (b.owners && b.owners.length) ? b.owners : DEFAULT_OWNERS.slice();
  customTypes      = (b.types && b.types.length) ? b.types : DEFAULT_TYPES.slice();
  healthDiary      = b.healthDiary || [];
  ownerProfiles    = b.ownerProfiles || {};
  quantityLog      = b.quantityLog || [];
  trashedMedicines = b.trashedMedicines || [];
  devices          = b.devices || [];
  if (purgeExpiredTrash()) saveData(); // drop anything past 15 days as soon as this branch's data loads
  // Only clear the selected tab if it's genuinely no longer valid (e.g. we
  // just switched branches, or that owner was deleted) — NOT on every sync,
  // since this same function re-runs after every save (including our own),
  // and blindly nulling it out here left the modal one refresh away from
  // going blank right after adding/editing an entry.
  if (currentHealthOwner && !(b.owners || []).some(o => o.key === currentHealthOwner)) {
    currentHealthOwner = null;
  }
  if (currentProfileOwner && !(b.owners || []).some(o => o.key === currentProfileOwner)) {
    currentProfileOwner = null;
  }

  reconcileDynamicLists();
  backfillSerialIds();
  populateAllDropdowns();
  renderOwnerNavChips();
  renderAll();
  updateStats();
  updateMenuBranchLabel();
  maybeShowWelcomePopup();
  updateNotificationBadge();

  // Keep the Health Diary modal in sync with the authoritative data too,
  // if it happens to be open.
  const healthModal = document.getElementById('healthDiaryModal');
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthOwnerTabs();
    renderHealthDiaryList();
  }
  const profileModal = document.getElementById('ownerProfileModal');
  if (profileModal && !profileModal.classList.contains('hidden')) {
    renderProfileOwnerTabs();
    renderOwnerProfileContent();
  }
  const qtyModal = document.getElementById('quantityLogModal');
  if (qtyModal && !qtyModal.classList.contains('hidden')) renderQuantityLogList();
  const trashModal = document.getElementById('trashBinModal');
  if (trashModal && !trashModal.classList.contains('hidden')) renderTrashBinList();
  const devicesModal = document.getElementById('devicesModal');
  if (devicesModal && !devicesModal.classList.contains('hidden')) renderDevicesList();
}

// Serial ID helpers — user-assignable medicine numbers (separate from internal m.id)
function nextAvailableSerialId() {
  const used = new Set(medicines.map(m => Number(m.serialId)).filter(n => !isNaN(n)));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}
function backfillSerialIds() {
  medicines.forEach((m, idx) => {
    if (m.serialId === undefined || m.serialId === null || m.serialId === '') {
      m.serialId = idx + 1;
    }
  });
}

// Live validation for the ID field: blocks Save (and shows an inline error)
// while a duplicate is entered, instead of silently reassigning a different ID.
function validateSerialIdField() {
  const input = document.getElementById('medSerialId');
  const errorEl = document.getElementById('medSerialIdError');
  const saveBtn = document.getElementById('saveBtn');
  const val = input.value.trim();

  let isDupe = false;
  if (val !== '') {
    const num = parseInt(val, 10);
    isDupe = !isNaN(num) && medicines.some(m => m.serialId === num && m.id !== editingId);
  }

  if (isDupe) {
    errorEl.textContent = `ID ${val} is already in use — choose another or clear the field for auto-assign.`;
    errorEl.classList.remove('hidden');
    input.classList.add('input-error');
    saveBtn.disabled = true;
  } else {
    errorEl.classList.add('hidden');
    input.classList.remove('input-error');
    saveBtn.disabled = false;
  }
  return !isDupe;
}

// Make sure every category/form/owner actually used by a medicine exists in its list
function reconcileDynamicLists() {
  const catSet = new Set(customCategories);
  const formSet = new Set(customForms);
  const typeSet = new Set(customTypes);
  const ownerKeys = new Set(customOwners.map(o => o.key));

  medicines.forEach(m => {
    if (m.category && !catSet.has(m.category)) { catSet.add(m.category); customCategories.push(m.category); }
    if (m.form && !formSet.has(m.form)) { formSet.add(m.form); customForms.push(m.form); }
    if (m.type && !typeSet.has(m.type)) { typeSet.add(m.type); customTypes.push(m.type); }
    if (m.owner && !ownerKeys.has(m.owner)) {
      ownerKeys.add(m.owner);
      customOwners.push({ key: m.owner, label: m.owner.charAt(0).toUpperCase() + m.owner.slice(1) + "'s Medicines", short: m.owner.charAt(0).toUpperCase() + m.owner.slice(1) });
    }
  });
}

function saveData() {
  if (!activeBranchId || !branches[activeBranchId]) return;
  branches[activeBranchId].medicines   = medicines;
  branches[activeBranchId].categories  = customCategories;
  branches[activeBranchId].forms       = customForms;
  branches[activeBranchId].owners      = customOwners;
  branches[activeBranchId].types       = customTypes;
  branches[activeBranchId].healthDiary = healthDiary;
  branches[activeBranchId].ownerProfiles = ownerProfiles;
  branches[activeBranchId].quantityLog = quantityLog;
  branches[activeBranchId].trashedMedicines = trashedMedicines;
  branches[activeBranchId].devices = devices;
  saveAllBranches();
}

function saveAllBranches() {
  const payload = { branches, branchOrder, defaultBranchId };
  if (lastBackupAt) payload.lastBackupAt = lastBackupAt; // Firebase rejects undefined, so only include when set
  window._fbSet(payload).catch(err => {
    showToast('Cloud save failed — check connection.', 'error');
    console.error(err);
  });
}

// ── Manual Backup: Export / Import full database as JSON ──────
// Export downloads everything currently in the cloud (all branches, all
// owners' medicines, health diary, owner profiles, quantity log) as a single
// .json file. Import reads that file back and overwrites the cloud data,
// then lets the existing realtime listener (loadData → onValue) pick it up
// and re-render the app automatically — no page reload needed.

function exportBackupJSON() {
  try {
    // Sync the branch currently on screen into `branches` first, so the
    // export reflects anything not yet auto-saved (mirrors saveData()'s
    // sync step, but stays local — this never writes to the cloud).
    if (activeBranchId && branches[activeBranchId]) {
      branches[activeBranchId].medicines     = medicines;
      branches[activeBranchId].categories    = customCategories;
      branches[activeBranchId].forms         = customForms;
      branches[activeBranchId].owners        = customOwners;
      branches[activeBranchId].types         = customTypes;
      branches[activeBranchId].healthDiary   = healthDiary;
      branches[activeBranchId].ownerProfiles = ownerProfiles;
      branches[activeBranchId].quantityLog   = quantityLog;
      branches[activeBranchId].trashedMedicines = trashedMedicines;
      branches[activeBranchId].devices       = devices;
    }

    const payload = {
      __medihomeBackup: true,
      version: 1,
      exportedAt: new Date().toISOString(),
      data: { branches, branchOrder, defaultBranchId }
    };

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;

    const a = document.createElement('a');
    a.href = url;
    a.download = `medihome-backup-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    // Remember when this happened (drives the "backup is old" notification).
    lastBackupAt = Date.now();
    saveAllBranches();
    updateNotificationBadge();

    showToast('Backup downloaded ✓', 'success');
  } catch (err) {
    console.error('Export backup failed:', err);
    showToast('Could not export backup. Please try again.', 'error');
  }
}

function triggerBackupImport() {
  const input = document.getElementById('backupImportFile');
  if (input) { input.value = ''; input.click(); }
}

async function handleBackupImportFile(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = ''; // allow re-selecting the same file again later

  if (!file) return;

  if (!/\.json$/i.test(file.name)) {
    showToast('Please choose a .json backup file.', 'error');
    return;
  }

  let parsed;
  try {
    const text = await file.text();
    parsed = JSON.parse(text);
  } catch (err) {
    console.error('Backup parse failed:', err);
    showToast('That file is not valid JSON.', 'error');
    return;
  }

  // Accept either a full wrapper produced by Export Backup above
  // ({ __medihomeBackup: true, data: {...} }), or a raw payload copied
  // straight out of the Firebase console (e.g. { branches, branchOrder,
  // defaultBranchId }, or an older pre-branches / plain-array shape).
  const restored = (parsed && parsed.__medihomeBackup && parsed.data) ? parsed.data : parsed;

  const looksLikeBranches = !!(restored && restored.branches && typeof restored.branches === 'object' && Object.keys(restored.branches).length > 0);
  const looksPreBranches  = !!(restored && Array.isArray(restored.medicines));
  const looksLegacyArray  = Array.isArray(restored);

  if (!looksLikeBranches && !looksPreBranches && !looksLegacyArray) {
    showToast("This file doesn't look like a MediHome backup.", 'error');
    return;
  }

  const ok = await customConfirm(
    'This will REPLACE all current data in the cloud with the contents of this backup file. This cannot be undone. Continue?',
    { title: 'Restore Backup', okLabel: 'Restore', danger: true }
  );
  if (!ok) return;

  try {
    // Write it exactly as-is — loadData()'s existing migration logic
    // (branches / pre-branches / legacy-array / empty) already normalizes
    // every one of these shapes the moment the realtime listener re-fires,
    // so nothing needs to be reshaped by hand here.
    // Keep the current "last backup downloaded" date — a restore file doesn't carry it.
    const toWrite = (lastBackupAt && restored && !Array.isArray(restored) && !restored.lastBackupAt) ? { ...restored, lastBackupAt } : restored;
    await window._fbSet(toWrite);
    showToast('Backup restored ✓', 'success');
  } catch (err) {
    console.error('Restore backup failed:', err);
    showToast('Could not restore backup — check connection.', 'error');
  }
}

function friendlyReauthError(err) {
  const code = err && err.code;
  const map = {
    'auth/wrong-password': 'Incorrect password — nothing was deleted.',
    'auth/invalid-credential': 'Incorrect password — nothing was deleted.',
    'auth/invalid-login-credentials': 'Incorrect password — nothing was deleted.',
    'auth/too-many-requests': 'Too many attempts. Please wait and try again.',
    'auth/network-request-failed': 'Network error — check your connection.',
  };
  return (code && map[code]) || 'Could not verify your password — nothing was deleted.';
}

// Emptying the database is irreversible, so it asks for the same password used
// to log in. The check is done by Firebase (re-authentication of the signed-in
// account), never by comparing against anything stored in the app.
async function resetToDefault() {
  const pwd = await customPrompt(
    'This empties the entire medicine database — all medicines will be deleted and it cannot be undone. Enter your login password to continue.',
    '',
    { title: 'Empty Database', type: 'password', placeholder: 'Login password', okLabel: 'Empty Database', danger: true }
  );
  if (pwd === null) return; // cancelled
  if (!pwd) { showToast('Enter your password to continue.', 'error'); return; }
  try {
    await window._fbAuth.reauth(pwd);
  } catch (err) {
    console.error('Password check failed:', err);
    showToast(friendlyReauthError(err), 'error');
    return;
  }
  medicines = [];
  saveData();
  populateAllDropdowns();
  renderOwnerNavChips();
  renderAll();
  showToast('Database emptied.', 'info');
}

// ── Auto low-stock logic ──────────────────────────────────
function isCountableUnit(unit) {
  return COUNTABLE_UNITS.includes((unit || '').toLowerCase().trim());
}
function autoIsLow(m) {
  if (!isCountableUnit(m.quantityUnit)) return false; // bottles/tubes: manual only
  const threshold = LOW_THRESHOLDS[(m.quantityUnit || '').toLowerCase().trim()] || 3;
  return m.quantity <= threshold;
}
function effectiveLowStock(m) {
  if (isCountableUnit(m.quantityUnit)) return autoIsLow(m) || m.quantity === 0 || dropTrackIsLow(m); // dropTrackIsLow only when forced
  return m.lowStock || m.quantity === 0 || dropTrackIsLow(m);
}

// ── Auto low-stock for bottles / drops (usage counted from the Health Diary) ──
// A bottle can't be counted like tablets, so instead the medicine records how
// long one bottle lasts (days x doses/day). Every M/A/E tick logged for that
// medicine in the Health Diary since the bottle was started uses up one dose,
// so a medicine prescribed for the evening only is counted as 1 dose a day,
// not 3. m.dropTrack = { days, perDay, startDate, startQty }:
//   remaining doses = startQty x (days x perDay) - doses ticked since startDate
// startQty moves with quantity +/- (see rebaseDropTrack), so buying a spare
// bottle adds a full bottle of doses and using one up removes it.
function normMedName(s) {
  return (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}
function getDropTrackUsage(m) {
  const t = m && m.dropTrack;
  // Countable units (tablets…) have their own auto threshold; diary tracking
  // only applies to them when "Track via Health Diary" was ticked (t.force).
  if (!t || (isCountableUnit(m.quantityUnit) && !t.force)) return null;
  const days = Number(t.days), perDay = Number(t.perDay);
  if (!(days > 0) || !(perDay > 0)) return null;
  const total = days * perDay;
  const key = normMedName(m.name);
  // A shared medicine is used by anyone; an owned one only by its owner.
  // One tick per owner+day+slot, so the same dose logged on two entries
  // (e.g. duplicate problems) is not counted twice.
  const seen = new Set();
  healthDiary.forEach(e => {
    if (m.owner !== 'shared' && e.owner !== m.owner) return;
    getEntryMedicineList(e).forEach(entryMed => {
      if (normMedName(entryMed) !== key) return;
      const dates = e.doseLog && typeof e.doseLog === 'object' ? Object.keys(e.doseLog) : [e.date];
      dates.forEach(d => {
        if (t.startDate && d < t.startDate) return;
        getDoseTimesForDay(e, d, entryMed).forEach(slot => seen.add(`${e.owner}|${d}|${slot}`));
      });
    });
  });
  const used = seen.size;
  const startQty = t.startQty != null ? Number(t.startQty) : (m.quantity || 0);
  let remaining = startQty * total - used;
  remaining = Math.max(0, Math.min(remaining, (m.quantity || 0) * total));
  const daysLeft = Math.ceil(remaining / perDay);
  // Flag low with a few days to spare (~15% of a bottle, between 1 and 3 days).
  const warnDays = Math.min(3, Math.max(1, Math.round(days * 0.15)));
  return { total, used, remaining, daysLeft, perDay, low: (m.quantity || 0) > 0 && remaining <= warnDays * perDay };
}
function dropTrackIsLow(m) {
  const u = getDropTrackUsage(m);
  return !!(u && u.low);
}
// Keeps the tracked bottle count in step when quantity is changed by hand.
function rebaseDropTrack(m, oldQty, newQty) {
  const t = m.dropTrack;
  if (!t) return null;
  if (newQty <= 0) return t; // finished — quantity 0 already reads as Finished
  if (!(oldQty > 0)) return { ...t, startDate: getTodayLocalStr(), startQty: newQty }; // restocked from empty: fresh bottle
  return { ...t, startQty: Math.max(0, (t.startQty != null ? Number(t.startQty) : oldQty) + (newQty - oldQty)) };
}
// "3 bottle left" for normal medicines, "≈ 2 days left" for tracked ones.
function stockLeftText(m) {
  const u = getDropTrackUsage(m);
  if (u) return `≈ ${u.daysLeft} day${u.daysLeft === 1 ? '' : 's'} left`;
  return `${m.quantity} ${m.quantityUnit} left`;
}
function setDropTrackFields(t) {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('medTrackDays', t && t.days ? t.days : '');
  set('medTrackPerDay', t && t.perDay ? t.perDay : '');
  set('medTrackStart', t && t.startDate ? t.startDate : '');
  const force = document.getElementById('medTrackForce');
  if (force) force.checked = !!(t && t.force);
}

// ── Render ────────────────────────────────────────────────
function renderAll() {
  // Never called while search is active — search has its own render path
  if (searchMode) return;
  const base = getFilteredMedicines();
  renderReorderAlert(base);
  renderOwnerHealthCarousel();
  renderMedicineList(base);
  updateStats();
}

function getFilteredMedicines() {
  if (activeFilter === 'all') return medicines;
  if (activeFilter === 'low')      return medicines.filter(m => effectiveLowStock(m));
  if (activeFilter === 'expiring') return medicines.filter(m => isExpiringSoonMed(m.expiryDate) && !isExpiredMed(m.expiryDate));
  if (activeFilter === 'expired')  return medicines.filter(m => isExpiredMed(m.expiryDate));
  return medicines;
}

function setFilter(type, btn) {
  // Clicking the already-active chip again clears the filter back to 'all'
  if (type !== 'all' && activeFilter === type) {
    type = 'all';
    btn = document.querySelector('.stat-chip.total');
  }
  activeFilter = type;
  // Update active chip UI
  document.querySelectorAll('.stat-chip').forEach(c => c.classList.remove('active'));
  if (btn) btn.classList.add('active');

  // Update filter label bar
  const bar = document.getElementById('activeFilterBar');
  const label = document.getElementById('activeFilterLabel');
  const iconEl = document.getElementById('activeFilterIcon');
  if (type === 'all') {
    bar.classList.add('hidden');
  } else {
    const labels = {
      low:      { icon: 'fa-triangle-exclamation', text: 'Showing: Low Stock / Finished' },
      expiring: { icon: 'fa-hourglass-half',        text: 'Showing: Expiring Within 6 Months' },
      expired:  { icon: 'fa-ban',                   text: 'Showing: Expired Medicines' }
    };
    const cfg = labels[type];
    if (cfg) {
      label.textContent = cfg.text;
      if (iconEl) iconEl.className = `fa-solid ${cfg.icon}`;
    } else {
      label.textContent = '';
    }
    bar.classList.remove('hidden');
  }

  // Clear search when filter changes
  clearSearchState();
  renderAll();
}

function renderReorderAlert(list) {
  const lowItems = list.filter(m => effectiveLowStock(m));
  const container = document.getElementById('reorderSection');
  if (lowItems.length === 0) { container.classList.add('hidden'); return; }
  container.classList.remove('hidden');
  document.getElementById('reorderCount').textContent = lowItems.length;
  document.getElementById('reorderGrid').innerHTML = lowItems.map(m => `
    <div class="reorder-card" onclick="scrollToMedicine('${m.id}')">
      <div class="reorder-icon">${getFormIcon(m.form)}</div>
      <div class="reorder-info">
        <div class="reorder-name">${m.name}</div>
        <div class="reorder-meta">
          ${ownerLabel(m.owner)} · ${m.quantity === 0 ? '<span class="badge-critical">Finished</span>' : stockLeftText(m)}
        </div>
      </div>
    </div>`).join('');
}

// ── Welcome / Attention Needed popup ─────────────────────────
// A quick-glance notification of anything that needs acting on right now —
// expired medicines (dispose), 0-stock/low-stock medicines (reorder), medicines
// expiring within 6 months (reorder ahead of time), plus per-owner missed doses
// and ongoing health issues from the Health Diary — surfaced once
// per real page load instead of relying on someone to notice the persistent
// "Reorder Needed" section or scroll through the full list.
function buildAttentionList() {
  const items = [];
  const seen = new Set();
  const add = (m, reason) => { if (seen.has(m.id)) return; seen.add(m.id); items.push({ m, reason }); };
  // Priority order — each medicine appears once, tagged with its single
  // most urgent reason: expired (dispose now) > out of stock (can't take
  // it at all) > low stock (reorder soon) > expiring soon (reorder ahead).
  // An expired medicine with zero stock left is just a placeholder kept to save
  // re-entering its details on reorder — nothing to dispose, so it falls through
  // to "out of stock" (reorder) below instead of being told to dispose.
  medicines.forEach(m => { if (isExpiredMed(m.expiryDate) && m.quantity !== 0) add(m, 'expired'); });
  medicines.forEach(m => { if (m.quantity === 0) add(m, 'finished'); });
  medicines.forEach(m => { if (effectiveLowStock(m) && m.quantity > 0) add(m, 'low'); });
  medicines.forEach(m => { if (isExpiringSoonMed(m.expiryDate) && !isExpiredMed(m.expiryDate)) add(m, 'expiring'); });
  return items;
}

const ATTENTION_REASON_CONFIG = {
  expired:  { label: 'Expired — dispose', icon: 'fa-ban',                cls: 'attn-expired' },
  finished: { label: 'Out of stock',      icon: 'fa-box',                cls: 'attn-critical' },
  low:      { label: 'Running low',       icon: 'fa-triangle-exclamation', cls: 'attn-low' },
  expiring: { label: 'Expiring soon',     icon: 'fa-hourglass-half',     cls: 'attn-expiring' }
};

// The popup lists every flagged medicine at once, grouped by category (no
// preview cap / "+N more"). Order: expired, low stock (which also holds
// out-of-stock medicines, tagged "finished"), then expiring soon.
const WELCOME_POPUP_GROUPS = [
  { reasons: ['expired'],             label: 'Expired',      icon: 'fa-ban',                  cls: 'attn-expired' },
  { reasons: ['finished', 'low'],     label: 'Low quantity', icon: 'fa-triangle-exclamation', cls: 'attn-low' },
  { reasons: ['expiring'],            label: 'Expiring',     icon: 'fa-hourglass-half',       cls: 'attn-expiring' }
];

// Per-owner health alerts for the popup, from the Health Diary: doses that
// were missed today and ongoing (uncured) health issues. Only owners who
// actually have something are returned, so an all-clear owner never shows.
function buildOwnerAttentionList() {
  const out = [];
  const todayStr = getTodayLocalStr();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  customOwners.filter(o => o.key !== 'shared').forEach(o => {
    const active = getActiveHealthEntries(o.key);
    if (!active.length) return;

    // Missed doses, grouped per medicine: { name, slots: ['morning', ...] }
    const byMed = new Map();
    computePendingDoses(o.key, active).forEach(({ name, slot }) => {
      if (!byMed.has(name)) byMed.set(name, []);
      byMed.get(name).push(slot);
    });
    const missed = Array.from(byMed, ([name, slots]) => ({
      name,
      slots: DOSE_TIME_ORDER.filter(t => slots.includes(t))
    }));

    // Ongoing issues. "General / Preventive" isn't a real problem (e.g. a
    // daily vitamin), so it never counts as a health issue needing attention.
    const issues = [];
    const seenIssues = new Set();
    active.forEach(e => {
      const name = (e.issue || '').trim();
      const k = name.toLowerCase();
      if (!name || k === 'general / preventive' || seenIssues.has(k)) return;
      seenIssues.add(k);
      const dates = getCheckInDates(e);
      const last = dates[dates.length - 1] || e.lastActiveDate || e.date || '';
      const parts = [];
      if ((e.checkInCount || 1) > 1) parts.push(`Day ${e.checkInCount}`);
      const lm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(last);
      if (lm && last !== todayStr) {
        const gap = Math.round((today - new Date(+lm[1], +lm[2] - 1, +lm[3])) / 86400000);
        if (gap >= 3) parts.push(`no update in ${gap} days`);
      }
      issues.push({ name, detail: parts.join(' · ') });
    });

    if (missed.length || issues.length) out.push({ key: o.key, label: o.short || o.key, missed, issues });
  });
  return out;
}

function maybeShowWelcomePopup() {
  if (_welcomePopupShownThisSession) return;
  _welcomePopupShownThisSession = true;
  const items = buildAttentionList();
  const ownerItems = buildOwnerAttentionList();
  if (!items.length && !ownerItems.length) return; // nothing wrong — don't interrupt with an empty/all-clear popup
  _welcomeAttentionItems = items;
  _welcomeOwnerItems = ownerItems;
  renderWelcomePopup(items, ownerItems);
  // A brief delay so the popup arrives like a notification landing a beat
  // after the homepage has settled, rather than flashing in instantly
  // before the person has even seen the page.
  setTimeout(() => {
    const overlay = document.getElementById('welcomePopupOverlay');
    if (!overlay || !overlay.classList.contains('hidden')) return; // already shown/dismissed — ignore
    overlay.classList.remove('hidden');
    setTimeout(() => overlay.classList.add('active'), 10);
    lockBodyScroll();
  }, 500);
}

// Boxes in the popup are collapsible (smooth height animation via CSS).
// Flip to true to have them all open when the popup appears. (Owner cards
// additionally open on their own whenever they have a missed dose.)
const WELCOME_POPUP_START_EXPANDED = false;
function toggleWelcomeBox(btn) {
  const box = btn.closest('.welcome-popup-box');
  if (!box) return;
  const open = box.classList.toggle('open');
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  // Once it has finished opening, make sure the whole box is in view.
  if (open) setTimeout(() => box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 260);
}

function renderWelcomePopup(items, ownerItems) {
  ownerItems = ownerItems || [];
  const expiredCount  = items.filter(x => x.reason === 'expired').length;
  const reorderCount  = items.filter(x => x.reason === 'finished' || x.reason === 'low').length;
  const expiringCount = items.filter(x => x.reason === 'expiring').length;
  const subParts = [];
  if (expiredCount)  subParts.push(`${expiredCount} to dispose`);
  if (reorderCount)  subParts.push(`${reorderCount} to reorder`);
  if (expiringCount) subParts.push(`${expiringCount} expiring soon`);
  if (ownerItems.length) subParts.push(`${ownerItems.length} health alert${ownerItems.length > 1 ? 's' : ''}`);
  document.getElementById('welcomePopupSub').textContent = subParts.join(' · ');

  // "View All" jumps to the medicine filters, so it only makes sense when
  // there are flagged medicines — owner-only popups hide it.
  const viewAllBtn = document.querySelector('#welcomePopupOverlay .btn-save');
  if (viewAllBtn) viewAllBtn.style.display = items.length ? '' : 'none';

  const slotName = s => s.charAt(0).toUpperCase() + s.slice(1);
  const startOpen = WELCOME_POPUP_START_EXPANDED ? ' open' : '';
  let html = '';

  if (items.length) {
    if (ownerItems.length) html += `<div class="welcome-popup-section-title"><i class="fa-solid fa-pills"></i> Medicines</div>`;
    html += WELCOME_POPUP_GROUPS.map(g => {
      const rows = items.filter(x => g.reasons.includes(x.reason));
      if (!rows.length) return '';
      const chips = rows.map(({ m, reason }) => {
        let detail;
        if (reason === 'expired' || reason === 'expiring') detail = formatExpiry(m.expiryDate).replace(/^Expired /, '').replace(/^Exp: /, '');
        else detail = m.quantity === 0 ? 'finished' : stockLeftText(m);
        return `<button type="button" class="welcome-popup-chip" title="${escHtml(ownerLabel(m.owner))}" onclick="dismissWelcomePopup(); scrollToMedicine('${m.id}');">${escHtml(m.name)}<span class="welcome-popup-chip-detail">${escHtml(detail)}</span></button>`;
      }).join('');
      return `
    <div class="welcome-popup-group welcome-popup-box${startOpen}">
      <button type="button" class="welcome-popup-box-head" aria-expanded="${WELCOME_POPUP_START_EXPANDED}" onclick="toggleWelcomeBox(this)">
        <span class="welcome-popup-item-badge ${g.cls}"><i class="fa-solid ${g.icon}"></i> ${g.label}</span>
        <span class="welcome-popup-group-count">${rows.length}</span>
        <i class="fa-solid fa-chevron-down welcome-popup-chevron"></i>
      </button>
      <div class="welcome-popup-collapse"><div class="welcome-popup-collapse-inner"><div class="welcome-popup-collapse-pad">
        <div class="welcome-popup-chips">${chips}</div>
      </div></div></div>
    </div>`;
    }).join('');
  }

  // Owner part — omitted entirely (no heading, no empty box) when no owner
  // has a missed dose or an ongoing health issue.
  if (ownerItems.length) {
    html += `<div class="welcome-popup-section-title"><i class="fa-solid fa-heart-pulse"></i> Family health</div>`;
    html += ownerItems.map(o => {
      // Open by default only when there's a missed dose (time-sensitive);
      // an owner with just an ongoing health issue stays collapsed.
      const ownerOpen = WELCOME_POPUP_START_EXPANDED || o.missed.length > 0;
      const summary = [];
      if (o.missed.length) summary.push(`${o.missed.length} missed dose${o.missed.length > 1 ? 's' : ''}`);
      if (o.issues.length) summary.push(`${o.issues.length} health issue${o.issues.length > 1 ? 's' : ''}`);
      return `
    <div class="welcome-popup-owner welcome-popup-box${ownerOpen ? ' open' : ''}">
      <button type="button" class="welcome-popup-box-head" aria-expanded="${ownerOpen}" onclick="toggleWelcomeBox(this)">
        <span class="welcome-popup-owner-name">${escHtml(o.label)}</span>
        <span class="welcome-popup-group-count">${summary.join(' · ')}</span>
        <i class="fa-solid fa-chevron-down welcome-popup-chevron"></i>
      </button>
      <div class="welcome-popup-collapse"><div class="welcome-popup-collapse-inner"><div class="welcome-popup-collapse-pad welcome-popup-owner-body">
      ${o.missed.length ? `<div class="welcome-popup-owner-line">
        <span class="welcome-popup-item-badge attn-low"><i class="fa-solid fa-capsules"></i> Missed dose</span>
        <span class="welcome-popup-owner-text">${o.missed.map(x => `${escHtml(x.name)} <span class="welcome-popup-chip-detail">(${x.slots.map(slotName).join(', ')})</span>`).join(', ')}</span>
      </div>` : ''}
      ${o.issues.length ? `<div class="welcome-popup-owner-line">
        <span class="welcome-popup-item-badge attn-expiring"><i class="fa-solid fa-notes-medical"></i> Health issue</span>
        <span class="welcome-popup-owner-text">${o.issues.map(x => `${escHtml(x.name)}${x.detail ? ` <span class="welcome-popup-chip-detail">(${escHtml(x.detail)})</span>` : ''}`).join(', ')}</span>
      </div>` : ''}
      <button type="button" class="welcome-popup-owner-open" onclick="openHealthDiaryFromWelcome('${o.key}')">Open Health Diary <i class="fa-solid fa-arrow-right"></i></button>
      </div></div></div>
    </div>`;
    }).join('');
  }

  const listEl = document.getElementById('welcomePopupList');
  listEl.innerHTML = html;
  listEl.scrollTop = 0;
}

// Tapping an owner's alert opens the Health Diary on that owner's tab.
function openHealthDiaryFromWelcome(key) {
  dismissWelcomePopup();
  currentHealthOwner = key;
  openHealthDiary();
}

// ── Notifications ─────────────────────────────────────────────
// Three kinds, all computed live from the data (nothing is stored per
// notification): missed doses, a JSON backup that hasn't been downloaded for
// more than NOTIF_BACKUP_DAYS, and owners whose weight hasn't been entered for
// more than NOTIF_WEIGHT_DAYS (or was never recorded).
// "Clear" hides what is currently showing, on this device only (localStorage):
//  - missed doses come back only if a *different* dose gets missed (their id
//    includes the day and the exact doses),
//  - backup / weight reminders come back after NOTIF_REPEAT_MS if still due.
const NOTIF_BACKUP_DAYS = 15;
const NOTIF_WEIGHT_DAYS = 30;
const NOTIF_REPEAT_MS = 24 * 60 * 60 * 1000;
const NOTIF_DISMISS_KEY = 'medihomeDismissedNotifs';
let _notifDismissed = (function () {
  try { return JSON.parse(localStorage.getItem(NOTIF_DISMISS_KEY)) || {}; } catch (e) { return {}; }
})();
let _notifCurrent = [];     // visible notifications, in the order shown (for the action buttons)
let _prevNotifCount = 0;

function _saveNotifDismissed() {
  try { localStorage.setItem(NOTIF_DISMISS_KEY, JSON.stringify(_notifDismissed)); } catch (e) { /* storage blocked — dismissals just won't persist */ }
}

function buildNotifications() {
  const out = [];
  if (!_branchInitialized) return out; // data hasn't arrived yet — don't claim anything is overdue
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const slotName = s => s.charAt(0).toUpperCase() + s.slice(1);
  const fmtDate = ts => new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

  // 1. Missed doses (same rule as the welcome popup and the homepage reminder)
  const today = getTodayLocalStr();
  buildOwnerAttentionList().forEach(o => {
    if (!o.missed.length) return;
    out.push({
      id: `dose|${o.key}|${today}|${o.missed.map(x => x.name + ':' + x.slots.join('')).join(';')}`,
      icon: 'fa-capsules', cls: 'notif-dose',
      title: `${o.label} missed a dose`,
      text: o.missed.map(x => `${x.name} (${x.slots.map(slotName).join(', ')})`).join(', '),
      snoozeMs: null,
      action: { label: 'Open Health Diary', run: () => { currentHealthOwner = o.key; openHealthDiary(); } }
    });
  });

  // 2. Backup not downloaded for more than 15 days (or never)
  if (!lastBackupAt) {
    out.push({
      id: 'backup|never', icon: 'fa-cloud-arrow-down', cls: 'notif-backup',
      title: 'No backup downloaded yet',
      text: 'Download a JSON backup so your data is safe if anything ever goes wrong.',
      snoozeMs: NOTIF_REPEAT_MS,
      action: { label: 'Download backup', run: () => exportBackupJSON() }
    });
  } else if (now - lastBackupAt > NOTIF_BACKUP_DAYS * dayMs) {
    const days = Math.floor((now - lastBackupAt) / dayMs);
    out.push({
      id: `backup|${lastBackupAt}`, icon: 'fa-cloud-arrow-down', cls: 'notif-backup',
      title: `Backup is ${days} days old`,
      text: `Last downloaded on ${fmtDate(lastBackupAt)}. Download a fresh one to keep your data safe.`,
      snoozeMs: NOTIF_REPEAT_MS,
      action: { label: 'Download backup', run: () => exportBackupJSON() }
    });
  }

  // 3. Owners whose weight hasn't been updated (or was never recorded)
  customOwners.filter(o => o.key !== 'shared').forEach(o => {
    const p = ownerProfiles[o.key] || {};
    const hasWeight = p.weight !== null && p.weight !== undefined && p.weight !== '';
    // Profiles saved before weight tracking existed have no weightUpdatedAt;
    // their last profile edit is the best available stand-in.
    const ts = p.weightUpdatedAt || (hasWeight ? p.updatedAt : null);
    const name = o.short || o.key;
    const action = { label: 'Open Health Profile', run: () => { currentProfileOwner = o.key; openOwnerProfile(); } };
    if (!hasWeight) {
      out.push({
        id: `weight|${o.key}|none`, icon: 'fa-weight-scale', cls: 'notif-weight',
        title: `${name}'s weight isn't recorded`,
        text: 'Measure and add the weight in the Health Profile.',
        snoozeMs: NOTIF_REPEAT_MS, action
      });
    } else if (!ts) {
      out.push({
        id: `weight|${o.key}|unknown`, icon: 'fa-weight-scale', cls: 'notif-weight',
        title: `${name}'s weight needs an update`,
        text: `Weight is ${p.weight} kg but there is no record of when it was measured. Measure again and update it.`,
        snoozeMs: NOTIF_REPEAT_MS, action
      });
    } else if (now - ts > NOTIF_WEIGHT_DAYS * dayMs) {
      const days = Math.floor((now - ts) / dayMs);
      out.push({
        id: `weight|${o.key}|${ts}`, icon: 'fa-weight-scale', cls: 'notif-weight',
        title: `${name}'s weight not updated in ${days} days`,
        text: `Last recorded ${p.weight} kg on ${fmtDate(ts)}. Measure again and update it.`,
        snoozeMs: NOTIF_REPEAT_MS, action
      });
    }
  });

  return out;
}

function getVisibleNotifications() {
  const now = Date.now();
  return buildNotifications().filter(n => {
    const t = _notifDismissed[n.id];
    if (!t) return true;
    return !!(n.snoozeMs && now - t >= n.snoozeMs); // snooze over — show again
  });
}

function updateNotificationBadge() {
  _notifCurrent = getVisibleNotifications();
  const count = _notifCurrent.length;
  const badge = document.getElementById('notifBadge');
  const btn = document.getElementById('notifBtn');
  if (badge) {
    badge.textContent = count > 9 ? '9+' : String(count);
    badge.classList.toggle('hidden', count === 0);
  }
  if (btn) {
    btn.classList.toggle('has-alerts', count > 0);
    if (count > _prevNotifCount) { // something new arrived — ring once
      btn.classList.remove('notif-ring');
      void btn.offsetWidth; // restart the animation
      btn.classList.add('notif-ring');
      setTimeout(() => btn.classList.remove('notif-ring'), 1000);
    }
  }
  _prevNotifCount = count;
  const modal = document.getElementById('notificationsModal');
  if (modal && !modal.classList.contains('hidden')) renderNotificationsList();
}

function renderNotificationsList() {
  const container = document.getElementById('notifListContainer');
  const clearBtn = document.getElementById('notifClearBtn');
  if (!container) return;
  if (clearBtn) clearBtn.disabled = !_notifCurrent.length;
  if (!_notifCurrent.length) {
    container.innerHTML = `<div class="notif-empty"><i class="fa-solid fa-circle-check"></i><p>You're all caught up — no notifications.</p></div>`;
    return;
  }
  container.innerHTML = _notifCurrent.map((n, i) => `
    <div class="mgmt-item health-entry notif-item ${n.cls}">
      <span class="notif-icon"><i class="fa-solid ${n.icon}"></i></span>
      <span class="notif-body">
        <span class="notif-title">${escHtml(n.title)}</span>
        <span class="notif-text">${escHtml(n.text)}</span>
        ${n.action ? `<button type="button" class="notif-action" onclick="runNotifAction(${i})">${escHtml(n.action.label)} <i class="fa-solid fa-arrow-right"></i></button>` : ''}
      </span>
    </div>
  `).join('');
}

function runNotifAction(i) {
  const n = _notifCurrent[i];
  if (!n || !n.action) return;
  // The notifications modal deliberately stays open underneath: the target
  // modal opens on top of it, and the list refreshes itself (via
  // updateNotificationBadge after every data change) so resolved items drop
  // out by the time you close back to it.
  n.action.run();
}

function clearNotifications() {
  if (!_notifCurrent.length) return;
  const now = Date.now();
  _notifCurrent.forEach(n => { _notifDismissed[n.id] = now; });
  Object.keys(_notifDismissed).forEach(k => { if (now - _notifDismissed[k] > 45 * 24 * 60 * 60 * 1000) delete _notifDismissed[k]; });
  _saveNotifDismissed();
  updateNotificationBadge();
  showToast('Notifications cleared', 'success');
}

function openNotifications() {
  const modal = document.getElementById('notificationsModal');
  if (!modal || !modal.classList.contains('hidden')) return;
  _notifCurrent = getVisibleNotifications();
  renderNotificationsList();
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeNotifications() {
  const modal = document.getElementById('notificationsModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}
bindOverlayClose(document.getElementById('notificationsModal'), closeNotifications);
// Dose slots roll over with the clock, so re-check every minute.
setInterval(updateNotificationBadge, 60 * 1000);

function dismissWelcomePopup() {
  const overlay = document.getElementById('welcomePopupOverlay');
  if (!overlay || overlay.classList.contains('hidden')) return; // already dismissed — ignore duplicate call
  overlay.classList.remove('active');
  setTimeout(() => overlay.classList.add('hidden'), 250); // matches the CSS transition duration
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}

// Jumps to whichever filter chip best matches what's in the popup — expired
// takes priority (most urgent), then low/finished stock, then expiring —
// and scrolls the filter bar into view so the full matching list is visible.
function viewAllAttentionItems() {
  const items = _welcomeAttentionItems || [];
  dismissWelcomePopup();
  let filterType = 'low';
  if (items.some(x => x.reason === 'expired')) filterType = 'expired';
  else if (items.some(x => x.reason === 'finished' || x.reason === 'low')) filterType = 'low';
  else filterType = 'expiring';
  const btn = document.querySelector(`.stat-chip[data-filter="${filterType}"]`);
  setFilter(filterType, btn);
  document.querySelector('.stats-bar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── Owner Health Carousel (homepage) ────────────────────────
// A slow auto-advancing strip of "family health at a glance" cards, one per
// non-shared owner — reuses the same BMI/score/advice engine as the full
// Owner Health Profile modal, so the numbers are always consistent between
// the two. Deliberately reads the AI-personalized cache opportunistically
// (if the person has already opened that owner's profile before) rather
// than triggering its own Gemini calls — this strip should never be the
// thing that fires a burst of API requests just from loading the homepage.
let ownerHealthSlideIndex = 0;
let ownerHealthTimer = null;
const OWNER_HEALTH_INTERVAL = 9000; // 8–10s, per spec

// Due-by hours (24h clock) for each dose slot — a slot only counts as
// "pending" once its time has been reached: morning 6:00 AM, afternoon
// 12:00 PM, evening 5:00 PM.
const DOSE_DUE_HOUR = { morning: 6, afternoon: 12, evening: 17 };

// Local YYYY-MM-DD for any timestamp/Date (toISOString() is UTC, which shifts
// the day in IST during the early morning hours).
function localDateStrOf(input) {
  const d = new Date(input);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Active (uncured, not-since-resolved) health diary entries for one owner.
// Shared by the homepage reminder and the welcome popup so both always agree
// on what counts as an ongoing problem.
function getActiveHealthEntries(key) {
  // A problem that has since been resolved must not keep generating reminders
  // from the doses taken while it was still active. Cured entries are already
  // skipped, but the same issue can also exist as a separate, still-uncured
  // entry (e.g. logged again on another day). So: for each issue, find the
  // latest day it was marked cured; any uncured entry of that same issue whose
  // last activity is on/before that day is treated as resolved too. An entry
  // logged AFTER the cure is a genuine recurrence and still counts.
  const issueKey = e => (e.issue || '').toLowerCase().trim();
  const resolvedOn = {};
  healthDiary.forEach(c => {
    if (c.owner !== key || !c.cured) return;
    const k = issueKey(c);
    if (!k) return;
    const d = c.curedAt ? localDateStrOf(c.curedAt) : (c.lastActiveDate || c.date || '');
    if (d && (!resolvedOn[k] || d > resolvedOn[k])) resolvedOn[k] = d;
  });

  return healthDiary.filter(e => {
    if (e.owner !== key || e.cured) return false;
    const k = issueKey(e);
    if (k && resolvedOn[k]) {
      const dates = getCheckInDates(e);
      const lastActivity = dates[dates.length - 1] || e.lastActiveDate || e.date || '';
      if (resolvedOn[k] >= lastActivity) return false; // issue resolved after this entry's last activity
    }
    return true;
  });
}

// Doses that are due by now (today's slot time has passed) and were taken in
// that slot yesterday, but aren't ticked yet today — as [{ name, slot }].
function computePendingDoses(key, active) {
  const now = new Date();
  const todayStr = getTodayLocalStr();
  const yesterdayStr = localDateStrOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const hour = now.getHours();
  const dueSlots = DOSE_TIME_ORDER.filter(t => hour >= DOSE_DUE_HOUR[t]);

  // Expected doses come ONLY from what was actually ticked yesterday, per
  // medicine, slot by slot:
  // - taken yesterday in the evening only -> exactly one evening dose is
  //   expected today (never M/A/E just because it's a medicine)
  // - not ticked yesterday (planned for later, casual / as-needed, or simply
  //   not scheduled) -> nothing is expected, so it never shows as pending
  // Each (medicine, slot) pair is counted once even if the same medicine
  // appears on more than one active entry.
  // A dose ticked today counts as taken no matter which of this owner's
  // entries it was ticked on. The same medicine can sit on two entries (e.g.
  // the same issue logged on different days); judging each entry on its own
  // used to flag yesterday's entry as "missed" even though today's dose was
  // ticked on the other one.
  const takenToday = new Set();
  healthDiary.filter(e => e.owner === key).forEach(e => {
    const byMed = getAllDoseTimesForDay(e, todayStr);
    Object.keys(byMed).forEach(med => {
      (byMed[med] || []).forEach(slot => takenToday.add(`${(med || e.issue || '').toLowerCase().trim()}|${slot}`));
    });
  });
  const pending = new Map();
  active.forEach(e => {
    const meds = getEntryMedicineList(e);
    const rows = meds.length ? meds : [''];
    rows.forEach(med => {
      const expectedSlots = getDoseTimesForDay(e, yesterdayStr, med);
      if (!expectedSlots.length) return;
      dueSlots.forEach(slot => {
        const k = `${(med || e.issue || '').toLowerCase().trim()}|${slot}`;
        if (expectedSlots.includes(slot) && !takenToday.has(k) && !pending.has(k)) {
          pending.set(k, { name: med || e.issue || 'Dose', slot });
        }
      });
    });
  });
  return Array.from(pending.values());
}

function computeOwnerHealthReminder(key) {
  const now = new Date();
  const active = getActiveHealthEntries(key);
  if (!active.length) return { text: 'No active health concerns', ok: true };

  const hour = now.getHours();
  const dueSlots = DOSE_TIME_ORDER.filter(t => hour >= DOSE_DUE_HOUR[t]);
  const missed = computePendingDoses(key, active).length;

  if (missed > 0) return { text: `${missed} dose${missed > 1 ? 's' : ''} pending today`, ok: false };
  if (!dueSlots.length) {
    // A "General / Preventive" entry has no real problem behind it (e.g. a
    // daily vitamin) — calling it an "ongoing issue" reads as alarming and
    // wrong. Only entries with an actual named issue earn that wording;
    // general/preventive-only owners get a plain dose-taking reminder.
    const hasRealIssue = active.some(e => (e.issue || '').trim().toLowerCase() !== 'general / preventive');
    if (!hasRealIssue) {
      return { text: active.length > 1 ? 'Take your doses for general/preventive purpose' : 'Take your dose for general/preventive purpose', ok: true };
    }
    return { text: `${active.length} ongoing issue${active.length > 1 ? 's' : ''} — check in later today`, ok: true };
  }
  return { text: 'All doses logged for today ✓', ok: true };
}

function ownerHealthSlideData(ownerCfg) {
  const key = ownerCfg.key;
  const p = ensureOwnerProfile(key);
  const bmi = computeBMI(p.weight, p.height);
  const cat = bmiCategory(bmi);

  const inputs = buildInsightsInputs(key);
  const hash = hashInsightsInputs(inputs);
  const cached = profileInsightsCache[key];
  const aiReady = !!(cached && cached.hash === hash && cached.status === 'ready' && cached.data);
  const aiLoading = !!(cached && cached.hash === hash && cached.status === 'loading');
  // Unlike before, the carousel now actively keeps the AI-refined score fresh
  // (same call the Owner Health Profile modal makes) instead of only reading
  // whatever happened to already be cached. ensureCarouselInsights() is a
  // no-op once ready/loading for the current inputs, so this doesn't refetch
  // on every render — only when the owner's inputs actually change.
  if (!aiReady && !aiLoading) ensureCarouselInsights(key);

  const score = aiReady ? cached.data.score : computeHealthScore(key, bmi);
  const advice = aiReady ? { do: cached.data.do } : (BMI_ADVICE[cat] || null);
  const recommendation = advice && advice.do && advice.do.length
    ? advice.do[0]
    : 'Add weight & height in the Health Profile for personalized tips.';

  const reminder = computeOwnerHealthReminder(key);
  const hasImage = !!p.image;

  return { key, ownerCfg, bmi, cat, score, aiReady, aiLoading, recommendation, reminder, hasImage, image: p.image };
}

// Hidden the moment the person types anything (≥1 character) into search —
// the carousel is a "glance" feature and shouldn't compete with search
// results for space — and restored the moment the box is emptied again.
// Kept as its own class (not the 'hidden' class renderOwnerHealthCarousel
// already uses for "no eligible owners") so the two hide-reasons never
// clobber each other: emptying the search box shouldn't resurrect a
// carousel that's legitimately empty of data, and vice versa.
function updateOwnerHealthSearchVisibility(query) {
  const section = document.getElementById('ownerHealthSection');
  if (!section) return;
  const hide = !!(query && query.trim().length > 0);
  section.classList.toggle('owner-health-search-hidden', hide);
  if (hide) {
    clearInterval(ownerHealthTimer);
  } else {
    const count = document.querySelectorAll('#ownerHealthTrack .owner-health-slide').length;
    startOwnerHealthAutoplay(count);
  }
}

function renderOwnerHealthCarousel() {
  const section = document.getElementById('ownerHealthSection');
  const track = document.getElementById('ownerHealthTrack');
  const dots = document.getElementById('ownerHealthDots');
  if (!section || !track || !dots) return;

  const searchInp = document.getElementById('searchInput');
  updateOwnerHealthSearchVisibility(searchInp ? searchInp.value : '');

  const eligibleOwners = customOwners.filter(o => o.key !== 'shared');
  if (!eligibleOwners.length) {
    section.classList.add('hidden');
    clearInterval(ownerHealthTimer);
    return;
  }
  section.classList.remove('hidden');

  const slides = eligibleOwners.map(ownerHealthSlideData);
  if (ownerHealthSlideIndex >= slides.length) ownerHealthSlideIndex = 0;

  track.innerHTML = slides.map((s, i) => `
    <div class="owner-health-slide ${i === ownerHealthSlideIndex ? 'active' : ''}" onclick="openOwnerHealthProfile('${s.key}')">
      <div class="owner-health-info">
        <div class="owner-health-name">${escHtml(s.ownerCfg.short)} <span class="owner-health-label">Health Snapshot</span></div>
        <div class="owner-health-block">
          <div class="owner-health-block-label"><i class="fa-solid fa-bell"></i> Reminder</div>
          <div class="owner-health-block-text ${s.reminder.ok ? 'owner-health-ok' : 'owner-health-warn'}">${escHtml(s.reminder.text)}</div>
        </div>
        <div class="owner-health-block">
          <div class="owner-health-block-label"><i class="fa-solid fa-hand-holding-heart"></i> Recommendation</div>
          <div class="owner-health-block-text">${escHtml(s.recommendation)}</div>
        </div>
      </div>
      <div class="owner-health-avatar-col">
        <div class="owner-health-ring" style="--score-pct:${s.score};--score-color:${scoreColor(s.score)}">
          <div class="owner-health-ring-inner">
            ${s.hasImage
              ? `<img class="owner-health-avatar-img" src="${escHtml(s.image)}" alt="" />`
              : `<span class="owner-health-avatar-placeholder"><i class="fa-solid fa-user"></i></span>`}
          </div>
          <span class="owner-health-score-badge" style="--score-color:${scoreColor(s.score)}" title="${s.aiReady ? 'Personalized from Health Diary' : s.aiLoading ? 'Refining…' : 'General guidance'}">${s.score}${s.aiReady ? ' <i class="fa-solid fa-wand-magic-sparkles owner-health-ai-icon"></i>' : s.aiLoading ? ' <i class="fa-solid fa-spinner fa-spin owner-health-ai-icon"></i>' : ''}</span>
        </div>
        <div class="owner-health-vitals">${s.bmi != null ? `BMI ${s.bmi.toFixed(1)} · ${escHtml(s.cat)}` : 'Add vitals'}</div>
      </div>
    </div>`).join('');

  dots.innerHTML = slides.length > 1
    ? slides.map((s, i) => `<button class="owner-health-dot ${i === ownerHealthSlideIndex ? 'active' : ''}" title="${escHtml(s.ownerCfg.short)}" onclick="goToOwnerHealthSlide(${i})"></button>`).join('')
    : '';

  const prevBtn = document.getElementById('ownerHealthPrev');
  const nextBtn = document.getElementById('ownerHealthNext');
  if (prevBtn) prevBtn.style.display = slides.length > 1 ? '' : 'none';
  if (nextBtn) nextBtn.style.display = slides.length > 1 ? '' : 'none';

  startOwnerHealthAutoplay(slides.length);
}

function startOwnerHealthAutoplay(count) {
  clearInterval(ownerHealthTimer);
  if (count > 1) {
    ownerHealthTimer = setInterval(nextOwnerHealthSlide, OWNER_HEALTH_INTERVAL);
  }
}

// Navigation (auto-advance, arrows, dots) only ever toggles the .active class
// on the slide/dot elements that are ALREADY in the DOM — it never rebuilds
// them. Rebuilding on every tick (like the old goToOwnerHealthSlide did) was
// why the fade never actually showed: a freshly-created element with
// .active already baked in has no "from" state, so the browser just paints
// the end result instantly instead of transitioning to it. Full re-renders
// (renderOwnerHealthCarousel) still happen when the underlying data changes,
// e.g. after saveData() — navigation alone stays cheap and animated.
function setOwnerHealthActiveIndex(idx) {
  const track = document.getElementById('ownerHealthTrack');
  const dotsWrap = document.getElementById('ownerHealthDots');
  if (!track) return;
  const slideEls = track.querySelectorAll('.owner-health-slide');
  if (!slideEls.length) return;
  ownerHealthSlideIndex = ((idx % slideEls.length) + slideEls.length) % slideEls.length;
  slideEls.forEach((el, i) => el.classList.toggle('active', i === ownerHealthSlideIndex));
  if (dotsWrap) {
    dotsWrap.querySelectorAll('.owner-health-dot').forEach((el, i) => el.classList.toggle('active', i === ownerHealthSlideIndex));
  }
  startOwnerHealthAutoplay(slideEls.length); // manual interaction resets the auto-advance timer too
}

function goToOwnerHealthSlide(idx) { setOwnerHealthActiveIndex(idx); }
function nextOwnerHealthSlide() { setOwnerHealthActiveIndex(ownerHealthSlideIndex + 1); }
function prevOwnerHealthSlide() { setOwnerHealthActiveIndex(ownerHealthSlideIndex - 1); }

// Tapping a slide opens that owner's full Health Profile — same modal the
// homepage's "Owner Health Profile" entry point already uses.
function openOwnerHealthProfile(key) {
  currentProfileOwner = key;
  openOwnerProfile();
}

// Swipe navigation for the carousel — bound once, directly to #ownerHealthTrack.
// That element itself is never recreated (renderOwnerHealthCarousel only
// replaces its innerHTML on data changes), so a single binding at startup
// keeps working across every re-render without needing to be re-attached.
let _ohTouchStartX = 0;
let _ohTouchStartY = 0;
let _ohSwiped = false;
function initOwnerHealthSwipe() {
  const track = document.getElementById('ownerHealthTrack');
  if (!track) return;
  track.addEventListener('touchstart', e => {
    if (!e.touches || e.touches.length !== 1) return;
    _ohTouchStartX = e.touches[0].clientX;
    _ohTouchStartY = e.touches[0].clientY;
    _ohSwiped = false;
  }, { passive: true });
  track.addEventListener('touchmove', e => {
    if (!e.touches || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - _ohTouchStartX;
    const dy = e.touches[0].clientY - _ohTouchStartY;
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) _ohSwiped = true;
  }, { passive: true });
  track.addEventListener('touchend', e => {
    const touch = e.changedTouches && e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - _ohTouchStartX;
    const dy = touch.clientY - _ohTouchStartY;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) {
      _ohSwiped = true;
      if (dx < 0) nextOwnerHealthSlide(); else prevOwnerHealthSlide();
    }
  }, { passive: true });
  // A swipe still ends in a "touchend" on whichever slide sits under the
  // finger, and browsers follow that with a synthetic "click" — without
  // this, every swipe would also fire the slide's onclick and pop open
  // that owner's profile modal right after navigating.
  track.addEventListener('click', e => {
    if (_ohSwiped) { e.stopPropagation(); e.preventDefault(); _ohSwiped = false; }
  }, true);
}

function sortMeds(arr) {
  const copy = arr.slice();
  if (sortOrder === 'name') {
    copy.sort((a, b) => a.name.localeCompare(b.name));
  } else if (sortOrder === 'quantity') {
    copy.sort((a, b) => b.quantity - a.quantity); // High → Low
  } else if (sortOrder === 'added') {
    // higher index in original medicines array = added later
    copy.sort((a, b) => medicines.indexOf(b) - medicines.indexOf(a));
  } else {
    // default: expiry
    copy.sort((a, b) => {
      if (!a.expiryDate && !b.expiryDate) return 0;
      if (!a.expiryDate) return 1; if (!b.expiryDate) return -1;
      return new Date(a.expiryDate) - new Date(b.expiryDate);
    });
  }
  return copy;
}

function renderMedicineList(list) {
  const container = document.getElementById('medicineList');
  const ownerOrder = customOwners.map(o => o.key);
  const groups = {};

  ownerOrder.forEach(owner => {
    const ownerMeds = list.filter(m => m.owner === owner);
    if (!ownerMeds.length) return;
    const catMap = {};
    ownerMeds.forEach(m => {
      if (!catMap[m.category]) catMap[m.category] = [];
      catMap[m.category].push(m);
    });
    Object.keys(catMap).forEach(cat => {
      catMap[cat] = sortMeds(catMap[cat]);
    });
    const ownerCfg = customOwners.find(o => o.key === owner);
    groups[owner] = { name: ownerCfg ? ownerCfg.label : owner, categories: catMap };
  });

  if (!list.length) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon"><i class="fa-solid fa-magnifying-glass"></i></div><p>No medicines found. Try different keywords.</p></div>`;
    return;
  }

  container.innerHTML = ownerOrder.map(owner => {
    if (!groups[owner]) return '';
    const g = groups[owner];
    return `
      <div class="owner-section" id="owner-${owner}">
        <div class="owner-header">
          <h2 class="owner-title">${g.name}</h2>
          <span class="owner-count">${list.filter(m=>m.owner===owner).length} medicines</span>
        </div>
        ${Object.entries(g.categories).map(([cat,meds]) => `
          <div class="category-group">
            <div class="category-label">${getCategoryIcon(cat)}${cat}</div>
            <div class="medicine-grid">${meds.map(m => renderMedicineCard(m, m.serialId != null ? m.serialId : (medicines.indexOf(m) + 1))).join('')}</div>
          </div>`).join('')}
      </div>`;
  }).join('');
  initCardRevealObserver();
}

// Scroll-triggered "lift in" effect for medicine cards — replays every time
// a card enters/leaves the viewport, matching BC's section/faculty-card
// reveal style (40px offset, 0.6s ease, threshold 0.2). The 0.6s timing is
// applied only for the moment of the reveal itself (via inline style) and
// released right after, so it never slows down the existing hover-lift,
// which keeps using its normal fast var(--transition) speed.
let cardRevealObserver = null;
function initCardRevealObserver() {
  if (!('IntersectionObserver' in window)) return;
  if (cardRevealObserver) cardRevealObserver.disconnect();
  cardRevealObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      const el = entry.target;
      el.style.transitionDuration = '0.6s';
      el.classList.toggle('scroll-in', entry.isIntersecting);
      clearTimeout(el._revealTimer);
      el._revealTimer = setTimeout(() => { el.style.transitionDuration = ''; }, 650);
    });
  }, { threshold: 0.15 });
  document.querySelectorAll('.medicine-card, .owner-header, .category-label').forEach(card => {
    card.classList.add('scroll-reveal');
    cardRevealObserver.observe(card);
  });
}

function renderMedicineCard(m, serialNum) {
  const isLow = effectiveLowStock(m);
  const drop = getDropTrackUsage(m);
  const isExpired = isExpiredMed(m.expiryDate);
  const isExpiringSoon = isExpiringSoonMed(m.expiryDate);
  const serial = serialNum ? `<span class="card-serial">#${String(serialNum).padStart(2,'0')}</span>` : '';

  const classes = ['medicine-card'];
  if (isLow) classes.push('card-low-stock');
  if (isExpired) classes.push('card-expired');
  else if (isExpiringSoon) {
    // Graduated expiry intensity
    const daysLeft = m.expiryDate ? Math.ceil((new Date(m.expiryDate) - new Date()) / 86400000) : 999;
    if (daysLeft <= 30)       classes.push('expiry-critical');
    else if (daysLeft <= 90)  classes.push('expiry-urgent');
    else                      classes.push('expiry-soon');
  }
  if (m.image) classes.push('has-image');
  if (bulkSelected.has(m.id)) classes.push('bulk-selected');

  const imageHtml = m.image
    ? `<div class="card-image-wrap" onclick="openImgViewer('${escHtml(m.image)}','${escHtml(m.name)}')" style="cursor:pointer;" title="Click to view image"><img src="${escHtml(m.image)}" alt="${escHtml(m.name)}" onerror="this.parentElement.style.display='none'" /></div>`
    : '';

  // Compact view inline meta
  const compactExpiryClass = isExpired ? 'is-expired' : isExpiringSoon ? 'is-expiring' : '';
  const compactExpiryText = m.expiryDate
    ? (isExpired ? `Exp'd ${new Date(m.expiryDate).toLocaleDateString('en-IN',{month:'short',year:'numeric'})}` : `Exp: ${new Date(m.expiryDate).toLocaleDateString('en-IN',{month:'short',year:'numeric'})}`)
    : 'No expiry';

  const formInfo = splitFormIcon(m.form);

  return `
    <div class="${classes.join(' ')}" id="med-${m.id}" data-id="${m.id}" onclick="handleCardBulkClick(event, '${m.id}')">
      <input type="checkbox" class="card-bulk-check" ${bulkSelected.has(m.id)?'checked':''} onclick="toggleBulkSelect('${m.id}')" />
      ${imageHtml}
      <div class="card-top">
        <div class="card-form-icon">${formInfo.icon}</div>
        <div class="card-badges">
          <span class="badge ${typeBadgeClass(m.type)}"${typeBadgeStyle(m.type)}>${formatTypeLabel(m.type)}</span>
          ${m.frequentlyUsed?'<span class="badge badge-freq"><i class="fa-solid fa-star"></i> Frequent</span>':''}
          ${isLow?'<span class="badge badge-low"><i class="fa-solid fa-triangle-exclamation"></i> Low Stock</span>':''}
          ${isExpired?'<span class="badge badge-expired">Expired</span>':''}
          ${!isExpired&&isExpiringSoon?'<span class="badge badge-expiring">Exp. Soon</span>':''}
        </div>
        <div class="card-actions">
          ${serial}
          <button class="btn-icon" onclick="openEdit('${m.id}')" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="btn-icon btn-delete" onclick="deleteMedicine('${m.id}')" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
      <div class="card-body">
        <h3 class="card-name">${m.name}</h3>
        <p class="card-desc">${m.description}</p>
        ${m.notes?`<p class="card-notes"><i class="fa-solid fa-lightbulb"></i> ${m.notes}</p>`:''}
        <div class="card-meta">
          <span class="meta-item ${isLow?'meta-low':''}"><i class="fa-solid fa-box"></i> ${m.quantity===0?'<strong>Finished</strong>':`${m.quantity} ${m.quantityUnit}`}</span>
          ${drop && m.quantity>0 ? `<span class="meta-item ${drop.low?'meta-low':''}" title="Estimated from doses ticked in the Health Diary"><i class="fa-solid fa-hourglass-half"></i> ≈ ${drop.daysLeft} day${drop.daysLeft===1?'':'s'} left</span>` : ''}
          <span class="meta-item ${isExpired?'meta-expired':isExpiringSoon?'meta-expiring':''}"><i class="fa-solid fa-calendar"></i> ${formatExpiry(m.expiryDate)}</span>
          <span class="meta-item">${formInfo.icon}${formInfo.text}</span>
        </div>
      </div>
      <div class="compact-row-meta">
        <span class="compact-qty">${m.quantity === 0 ? 'Finished' : `${m.quantity} ${m.quantityUnit}`}</span>
        <span class="compact-expiry ${compactExpiryClass}">${compactExpiryText}</span>
        <span class="compact-actions">
          <button class="btn-icon" onclick="openEdit('${m.id}')" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="btn-icon btn-delete" onclick="deleteMedicine('${m.id}')" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </span>
      </div>
      <div class="card-qty-row">
        <button class="qty-btn qty-finish" onclick="markFinished('${m.id}')" title="Mark as finished" ${m.quantity===0?'disabled':''}><i class="fa-solid fa-flag-checkered"></i></button>
        <button class="qty-btn qty-minus" onclick="adjustQuantity('${m.id}',-1)" title="Decrease quantity" ${m.quantity===0?'disabled':''}>−</button>
        <span class="qty-display">${m.quantity} <span class="qty-unit">${m.quantityUnit}</span></span>
        <button class="qty-btn qty-plus" onclick="adjustQuantity('${m.id}',1)" title="Increase quantity">+</button>
      </div>
    </div>`;
}

// ── Owner nav chips (rendered dynamically so add/remove owner reflects instantly) ──
function renderOwnerNavChips() {
  // Fill menu owner chips
  const menuContainer = document.getElementById('menuOwnerChips');
  if (menuContainer) {
    menuContainer.innerHTML = customOwners.map(o => `
      <button class="owner-chip${o.key === _activeOwnerKey ? ' active' : ''}" data-owner="${escHtml(o.key)}" onclick="scrollToOwner('${o.key}');closeAppMenu()">${o.short}</button>
    `).join('');
  }
  // Legacy: also fill old ownerNavChips if it still exists
  const container = document.getElementById('ownerNavChips');
  if (container) {
    container.innerHTML = customOwners.map(o => `
      <button class="owner-chip${o.key === _activeOwnerKey ? ' active' : ''}" data-owner="${escHtml(o.key)}" onclick="scrollToOwner('${o.key}')">${o.short}</button>
    `).join('');
  }
  scheduleOwnerSpy(); // chips were rebuilt — make sure the right one is lit
}

// ── Owner scroll nav ──────────────────────────────────────
function scrollToOwner(owner) {
  // Light the tapped chip straight away and keep it lit while the page glides
  // there (see the scroll-spy below) — otherwise it would flash through every
  // owner's chip on the way. Only for owners that actually have medicines.
  if (medicines.some(m => m.owner === owner)) {
    _ownerSpyLockKey = owner;
    _activeOwnerKey = owner;
    applyActiveOwnerChip();
  }
  // Always reset filter to 'all' first so the section exists
  if (activeFilter !== 'all') {
    setFilter('all', document.querySelector('.stat-chip.total'));
    setTimeout(() => _doScrollToOwner(owner), 120);
  } else {
    _doScrollToOwner(owner);
  }
}
function _doScrollToOwner(owner) {
  const el = document.getElementById(`owner-${owner}`);
  if (el) scrollCardIntoView(el, 'smooth', 10);
}

// ── Owner chip scroll-spy ─────────────────────────────────
// The owner chip whose section is currently at the top of the list is
// highlighted (same look as the active filter chip). Works on whatever
// sections are on screen, so it also follows filters and search results.
let _activeOwnerKey = null;   // owner whose chip is lit
let _ownerSpyLockKey = null;  // set by a chip tap; held until the user scrolls by hand
let _ownerSpyRaf = 0;

function computeActiveOwner() {
  const sections = Array.from(document.querySelectorAll('#medicineList .owner-section'));
  if (!sections.length) return null;
  const keyOf = s => s.id.replace(/^owner-/, '');
  if (_ownerSpyLockKey && sections.some(s => keyOf(s) === _ownerSpyLockKey)) return _ownerSpyLockKey;

  // At the very bottom the last section may be too short to ever reach the
  // top of the screen, so it takes over once you hit the end of the page.
  const atBottom = window.scrollY > 0 &&
    window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
  if (atBottom) return keyOf(sections[sections.length - 1]);

  // Otherwise: the last section whose top has reached just below the sticky
  // header + stats bar (a little slack so one that's about to arrive counts).
  const header   = document.querySelector('.site-header');
  const statsBar = document.querySelector('.stats-bar');
  const refLine  = (header ? header.offsetHeight : 0) + (statsBar ? statsBar.offsetHeight : 0) + 60;
  let current = sections[0];
  for (const s of sections) {
    if (s.getBoundingClientRect().top <= refLine) current = s; else break;
  }
  return keyOf(current);
}

function applyActiveOwnerChip() {
  document.querySelectorAll('.owner-chip[data-owner]').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.owner === _activeOwnerKey);
  });
}

function updateActiveOwnerChip() {
  _ownerSpyRaf = 0;
  const key = computeActiveOwner();
  if (key !== _activeOwnerKey) {
    _activeOwnerKey = key;
    applyActiveOwnerChip();
  }
}

function scheduleOwnerSpy() {
  if (!_ownerSpyRaf) _ownerSpyRaf = requestAnimationFrame(updateActiveOwnerChip);
}

function initOwnerScrollSpy() {
  window.addEventListener('scroll', scheduleOwnerSpy, { passive: true });
  window.addEventListener('resize', scheduleOwnerSpy, { passive: true });
  // Any hand-driven scroll (wheel, touch, keys, dragging the scrollbar) ends
  // the "just tapped a chip" hold, so the highlight follows the page again.
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(ev => {
    window.addEventListener(ev, () => {
      if (_ownerSpyLockKey) { _ownerSpyLockKey = null; scheduleOwnerSpy(); }
    }, { passive: true });
  });
  // Sections are rebuilt on every render, filter change and search.
  const list = document.getElementById('medicineList');
  if (list) new MutationObserver(scheduleOwnerSpy).observe(list, { childList: true });
  scheduleOwnerSpy();
}

// ── Search ───────────────────────────────────────────────────
let searchMode = false;
let searchResults = [];   // ordered array of matching medicine objects
let searchIndex  = -1;

function bindEvents() {
  const inp = document.getElementById('searchInput');
  initOwnerHealthSwipe();

  // Enter in modal fields → save medicine (except textarea which needs Enter for newlines)
  document.getElementById('modal').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    if (e.target.tagName === 'TEXTAREA') return; // let textarea use Enter normally
    e.preventDefault();
    saveMedicine();
  });

  // Live duplicate-ID check as the user types
  document.getElementById('medSerialId').addEventListener('input', validateSerialIdField);

  // Duplicate-medicine nudge: catches "I already have this one" as soon as
  // name + owner are both known, before the rest of the form gets filled
  // in by hand — see checkDuplicateMedicineOnAdd().
  document.getElementById('medName').addEventListener('blur', checkDuplicateMedicineOnAdd);
  // The slim hint under the name field updates live while typing and when
  // the owner changes (owner only affects which same-named medicine is
  // shown first) — it never opens the popup by itself.
  document.getElementById('medName').addEventListener('input', updateDuplicateHint);
  document.getElementById('medOwner').addEventListener('change', updateDuplicateHint);

  // Live filter as user types
  inp.addEventListener('input', () => {
    // Hide/show the Family Health carousel immediately (not debounced) so it
    // gets out of the way the instant typing starts, well before the 250ms
    // search itself runs — search results should have the full screen.
    updateOwnerHealthSearchVisibility(inp.value);
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(runSearch, 250);
  });

  // Enter → navigate through results one by one, wrap around, never go to non-matches
  inp.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (!searchResults.length) return;
    searchIndex = (searchIndex + 1) % searchResults.length;   // wraps back to 0 at end
    highlightResult(searchIndex);
  });

  document.getElementById('clearSearch').addEventListener('click', clearSearch);

  // Clear the red "required field" highlight the moment the user fixes it.
  // medSerialId is excluded — it has its own dedicated duplicate-ID live check.
  function clearFieldError(e) {
    if (e.target.id === 'medSerialId') return;
    if (e.target.classList && e.target.classList.contains('input-error')) {
      e.target.classList.remove('input-error');
    }
  }
  document.getElementById('modal').addEventListener('input', clearFieldError);
  document.getElementById('modal').addEventListener('change', clearFieldError);

  // Enter to send in the assistant panel
  const assistantInput = document.getElementById('assistantInput');
  if (assistantInput) {
    assistantInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); sendAssistantMessage(); }
    });
  }
}

// Fuzzy: every char of needle appears in name in order (name only, min 3 chars)
function fuzzyName(needle, name) {
  if (needle.length < 3) return false;  // too short = too many false positives
  let h = 0;
  for (let n = 0; n < needle.length; n++) {
    h = name.indexOf(needle[n], h);
    if (h === -1) return false;
    h++;
  }
  return true;
}

// Returns true if medicine matches ALL words in the query
function medicineMatches(med, query) {
  const name = (med.name || '').toLowerCase();
  const ownerCfg = customOwners.find(o => o.key === med.owner);
  const hay  = [
    med.name,
    med.description,
    med.category,
    med.notes || '',
    med.form,
    med.type,
    ownerRaw(med.owner),
    ownerCfg ? ownerCfg.short : '',           // e.g. "Papa Ji" — the short chip name, in case it isn't a literal substring of the full label
    med.frequentlyUsed ? 'frequently used frequent' : ''  // lets "frequent" find frequently-used medicines
  ].join(' ').toLowerCase();

  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);

  // Serial number search: e.g. "#01", "01", "#1", "1"
  const serialNum = med.serialId != null ? med.serialId : (medicines.indexOf(med) + 1);
  const serialStr = String(serialNum).padStart(2, '0');
  const serialFull = `#${serialStr}`;
  const queryClean = query.trim().replace(/^#/, '');

  // If query looks like a serial number (all digits, optionally prefixed with #)
  if (/^#?\d+$/.test(query.trim())) {
    const queryNum = parseInt(queryClean, 10);
    return serialNum === queryNum;
  }

  // Every word must match — AND logic
  return words.every(word =>
    hay.includes(word) ||      // exact substring anywhere in all fields
    fuzzyName(word, name)      // fuzzy only against medicine name, min 3 chars
  );
}

function runSearch() {
  const query = document.getElementById('searchInput').value.trim();
  const clearBtn = document.getElementById('clearSearch');

  if (!query) {
    clearSearch();
    return;
  }

  clearBtn.classList.remove('hidden');
  searchMode = true;
  searchIndex = -1;
  updateOwnerHealthSearchVisibility(query); // belt-and-suspenders: also enforced here, not just on keystroke

  // Filter to only matching medicines (preserve original medicines array order)
  searchResults = medicines.filter(m => medicineMatches(m, query));

  // Render only the matches — non-matching cards never enter the DOM
  renderMatchList(searchResults);
  renderReorderAlert(searchResults);
  updateStats();
}

// Render only the given list of medicines, grouped by owner → category
function renderMatchList(list) {
  const container = document.getElementById('medicineList');

  if (!list.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon"><i class="fa-solid fa-magnifying-glass"></i></div>
        <p>No available medicines match your search.</p>
        <p class="empty-sub">Try symptoms, name, or keywords.</p>
      </div>`;
    return;
  }

  const ownerOrder = customOwners.map(o => o.key);
  let html = '';

  ownerOrder.forEach(owner => {
    const ownerMeds = list.filter(m => m.owner === owner);
    if (!ownerMeds.length) return;

    const ownerCfg = customOwners.find(o => o.key === owner);
    const ownerName = ownerCfg ? ownerCfg.label : owner;

    // Group by category
    const catMap = {};
    ownerMeds.forEach(m => {
      if (!catMap[m.category]) catMap[m.category] = [];
      catMap[m.category].push(m);
    });

    let catsHtml = '';
    Object.entries(catMap).forEach(([cat, meds]) => {
      catsHtml += `
        <div class="category-group">
          <div class="category-label">${getCategoryIcon(cat)}${cat}</div>
          <div class="medicine-grid">
            ${meds.map(m => renderMedicineCard(m, m.serialId != null ? m.serialId : (medicines.indexOf(m) + 1))).join('')}
          </div>
        </div>`;
    });

    html += `
      <div class="owner-section" id="owner-${owner}">
        <div class="owner-header">
          <h2 class="owner-title">${ownerName}</h2>
          <span class="owner-count">${ownerMeds.length} result${ownerMeds.length !== 1 ? 's' : ''}</span>
        </div>
        ${catsHtml}
      </div>`;
  });

  container.innerHTML = html;
  initCardRevealObserver();
}

// Scroll to and highlight a specific search result by index
function highlightResult(idx) {
  const med = searchResults[idx];
  if (!med) return;

  // Remove previous highlights
  document.querySelectorAll('.medicine-card').forEach(el =>
    el.classList.remove('highlight-pulse', 'highlight-active')
  );

  const el = document.getElementById('med-' + med.id);
  if (el) {
    scrollCardIntoView(el);
    el.classList.add('highlight-pulse', 'highlight-active');
    setTimeout(() => el.classList.remove('highlight-pulse', 'highlight-active'), 2800);
  }

  showToast(`${idx + 1} of ${searchResults.length}: ${med.name}`, 'info');
}

function clearSearch() {
  searchMode   = false;
  searchResults = [];
  searchIndex  = -1;
  const inp = document.getElementById('searchInput');
  if (inp) inp.value = '';
  document.getElementById('clearSearch').classList.add('hidden');
  renderAll();
}

function clearSearchState() {
  // Legacy alias used by setFilter — just calls clearSearch
  clearSearch();
}

function scrollCardIntoView(el, behavior = 'smooth', gapOverride = null) {
  // rAF ensures we measure after any pending DOM paint (e.g. right after renderAll).
  // Deterministic manual scroll (rather than native scrollIntoView) avoids a
  // browser quirk where smooth scrollIntoView can overshoot past sticky ancestors.
  requestAnimationFrame(() => {
    const header   = document.querySelector('.site-header');
    const statsBar = document.querySelector('.stats-bar');
    // --scroll-gap is a CSS var (see style.css) so desktop and mobile can be
    // tuned independently — the mobile stats bar wraps to two rows and is
    // already taller, so it needs a smaller extra gap than desktop.
    let gap = gapOverride;
    if (gap == null) {
      const gapVar = getComputedStyle(document.documentElement).getPropertyValue('--scroll-gap');
      gap = parseFloat(gapVar) || 24;
    }
    // Note: the bulk-selection bar is fixed to the BOTTOM of the screen, so it
    // never covers the top of a card and must not factor into this offset.
    const offsetTop = (header   ? header.offsetHeight  : 0) +
                      (statsBar ? statsBar.offsetHeight : 0) + gap;
    const rect = el.getBoundingClientRect();
    const absoluteTop = rect.top + window.scrollY;
    window.scrollTo({ top: absoluteTop - offsetTop, behavior });
  });
}

function scrollToMedicine(id) {
  if (searchMode) {
    clearSearch();
    setTimeout(() => _doScrollToMed(id), 120);
  } else {
    _doScrollToMed(id);
  }
}

function _doScrollToMed(id) {
  // Clear any leftover highlight from a previous jump so rapid clicks
  // (e.g. tapping through several reorder cards) don't leave more than one
  // card outlined at once.
  document.querySelectorAll('.medicine-card').forEach(el =>
    el.classList.remove('highlight-pulse', 'highlight-active')
  );
  const el = document.getElementById(`med-${id}`);
  if (!el) return;
  scrollCardIntoView(el);
  // The outline appears right away as a "heading there" cue while the page
  // is still smooth-scrolling. The glow *pulse*, though, is held until the
  // card has actually arrived in view — reorder/welcome-popup jumps can
  // land anywhere in a long, grouped list, so starting the pulse
  // immediately (as soon as scrolling begins) meant most or all of its
  // 1.4s animation played out off-screen and was never actually seen by
  // the time the scroll settled. An IntersectionObserver fires once the
  // card crosses into view (instantly if it's already visible), and the
  // timeout is just a safety net in case it never crosses the threshold
  // (e.g. it's shorter than the viewport near the very bottom of the page).
  el.classList.add('highlight-active');
  let pulseFired = false;
  const firePulse = () => {
    if (pulseFired) return;
    pulseFired = true;
    el.classList.add('highlight-pulse');
    setTimeout(() => el.classList.remove('highlight-pulse', 'highlight-active'), 2800);
  };
  const io = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting) { io.disconnect(); firePulse(); }
  }, { threshold: 0.6 });
  io.observe(el);
  setTimeout(() => { io.disconnect(); firePulse(); }, 900);
}

// ── Scroll features ───────────────────────────────────────
function initScrollFeatures() {
  const btn = document.getElementById('goTopBtn');
  window.addEventListener('scroll', () => {
    btn.classList.toggle('visible', window.scrollY > 320);
  }, { passive:true });
  btn.addEventListener('click', () => window.scrollTo({ top:0, behavior:'smooth' }));
  initOwnerScrollSpy();
}

// ── Medicine Timer ──────────────────────────────────────────
let _timerRunning = false;
let _timerRemainingMs = 0;
let _timerEndAt = null;
let _timerInterval = null;
let _timerHoldTimeout = null;
let _timerHoldInterval = null;
let _timerAlarmActive = false;
let _timerAlarmInterval = null;
let _timerAudioCtx = null;

function _timerPad2(n) { return String(n).padStart(2, '0'); }

function toggleTimerPanel() {
  const panel = document.getElementById('timerPanel');
  if (!panel) return;
  if (panel.classList.contains('hidden')) {
    _openTimerPanel();
  } else {
    _closeTimerPanel();
  }
}
function _openTimerPanel() {
  const panel = document.getElementById('timerPanel');
  const btn = document.getElementById('timerBtn');
  if (!panel) return;
  panel.classList.remove('hidden');
  if (btn) btn.classList.add('panel-open');
}
function _closeTimerPanel() {
  const panel = document.getElementById('timerPanel');
  const btn = document.getElementById('timerBtn');
  if (!panel) return;
  panel.classList.add('hidden');
  if (btn) btn.classList.remove('panel-open');
}
// Click anywhere outside the panel/button closes it — the countdown itself
// keeps running untouched since it's driven by _timerEndAt, not panel state.
document.addEventListener('click', (e) => {
  const panel = document.getElementById('timerPanel');
  const btn = document.getElementById('timerBtn');
  if (!panel || panel.classList.contains('hidden')) return;
  if (panel.contains(e.target) || (btn && btn.contains(e.target))) return;
  _closeTimerPanel();
});

function _timerReadInputs() {
  const minEl = document.getElementById('timerMinInput');
  const secEl = document.getElementById('timerSecInput');
  let min = parseInt(minEl.value, 10); if (isNaN(min)) min = 0;
  let sec = parseInt(secEl.value, 10); if (isNaN(sec)) sec = 0;
  min = Math.max(0, Math.min(59, min));
  sec = Math.max(0, Math.min(59, sec));
  return { min, sec };
}

function _timerWriteInputs(min, sec) {
  document.getElementById('timerMinInput').value = _timerPad2(min);
  document.getElementById('timerSecInput').value = _timerPad2(sec);
}

function _timerSetControlsDisabled(disabled) {
  document.querySelectorAll('.timer-arrow, .timer-preset-chip').forEach(b => b.disabled = disabled);
  document.getElementById('timerMinInput').disabled = disabled;
  document.getElementById('timerSecInput').disabled = disabled;
}

function bumpTimerUnit(unit, delta) {
  if (_timerRunning) return;
  const { min, sec } = _timerReadInputs();
  if (unit === 'min') {
    let m = (min + delta + 60) % 60;
    _timerWriteInputs(m, sec);
  } else {
    let s = (sec + delta + 60) % 60;
    _timerWriteInputs(min, s);
  }
}

function startTimerHold(unit, delta) {
  if (_timerRunning) return;
  stopTimerHold();
  bumpTimerUnit(unit, delta);
  _timerHoldTimeout = setTimeout(() => {
    _timerHoldInterval = setInterval(() => bumpTimerUnit(unit, delta), 90);
  }, 420);
}
function stopTimerHold() {
  clearTimeout(_timerHoldTimeout);
  clearInterval(_timerHoldInterval);
  _timerHoldTimeout = null;
  _timerHoldInterval = null;
}

function setTimerPreset(minutesVal) {
  if (_timerRunning) return;
  _timerWriteInputs(Math.min(59, minutesVal), 0);
}

function _timerEnsureAudioCtx() {
  if (!_timerAudioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    _timerAudioCtx = new Ctx();
  }
  if (_timerAudioCtx.state === 'suspended') _timerAudioCtx.resume();
  return _timerAudioCtx;
}

function _timerBeepOnce() {
  const ctx = _timerEnsureAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  [880, 1108].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const start = now + i * 0.18;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.35, start + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.3);
  });
}

function toggleTimerStartPause() {
  if (_timerAlarmActive) return;
  const icon = document.getElementById('timerStartPauseIcon');
  const label = document.getElementById('timerStartPauseLabel');

  if (!_timerRunning) {
    _timerEnsureAudioCtx(); // warm up audio on this user gesture
    if (_timerRemainingMs <= 0) {
      const { min, sec } = _timerReadInputs();
      let totalSec = min * 60 + sec;
      if (totalSec <= 0) {
        showToast("Set a time between 00:01 and 59:59", 'error');
        return;
      }
      totalSec = Math.min(totalSec, 3599);
      _timerRemainingMs = totalSec * 1000;
    }
    _timerEndAt = Date.now() + _timerRemainingMs;
    _timerRunning = true;
    _timerSetControlsDisabled(true);
    icon.className = 'fa-solid fa-pause';
    label.textContent = 'Pause';
    _timerInterval = setInterval(_timerTick, 250);
    _timerTick();
  } else {
    _timerRunning = false;
    clearInterval(_timerInterval);
    _timerRemainingMs = Math.max(0, _timerEndAt - Date.now());
    _timerSetControlsDisabled(false);
    icon.className = 'fa-solid fa-play';
    label.textContent = 'Resume';
  }
}

function _timerTick() {
  if (!_timerRunning) return;
  const remaining = _timerEndAt - Date.now();
  if (remaining <= 0) {
    clearInterval(_timerInterval);
    _timerRunning = false;
    _timerRemainingMs = 0;
    _timerUpdateDisplay(0);
    _timerTriggerAlarm();
    return;
  }
  _timerUpdateDisplay(remaining);
}

function _timerUpdateDisplay(ms) {
  const totalSec = Math.ceil(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  _timerWriteInputs(min, sec);

  const badge = document.getElementById('timerBadge');
  if (_timerRunning) {
    badge.textContent = `${_timerPad2(min)}:${_timerPad2(sec)}`;
    badge.classList.remove('hidden');
  } else if (!_timerAlarmActive) {
    badge.classList.add('hidden');
  }
}

function _timerTriggerAlarm() {
  _timerAlarmActive = true;
  document.getElementById('timerActionsRow').classList.add('hidden');
  document.getElementById('timerAlarmRow').classList.remove('hidden');
  _openTimerPanel();
  document.getElementById('timerPanel').classList.add('ringing');
  document.getElementById('timerBtn').classList.add('ringing');
  const badge = document.getElementById('timerBadge');
  badge.textContent = '⏰';
  badge.classList.remove('hidden');

  if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]);

  _timerBeepOnce();
  _timerAlarmInterval = setInterval(_timerBeepOnce, 1200);
}

function stopTimerAlarm() {
  _timerAlarmActive = false;
  clearInterval(_timerAlarmInterval);
  _timerAlarmInterval = null;
  document.getElementById('timerPanel').classList.remove('ringing');
  document.getElementById('timerBtn').classList.remove('ringing');
  document.getElementById('timerAlarmRow').classList.add('hidden');
  document.getElementById('timerActionsRow').classList.remove('hidden');
  resetTimer();
}

function resetTimer() {
  clearInterval(_timerInterval);
  _timerRunning = false;
  _timerRemainingMs = 0;
  _timerEndAt = null;
  _timerSetControlsDisabled(false);
  _timerWriteInputs(0, 0);
  document.getElementById('timerStartPauseIcon').className = 'fa-solid fa-play';
  document.getElementById('timerStartPauseLabel').textContent = 'Start';
  document.getElementById('timerBadge').classList.add('hidden');
}

function initTimerWidget() {
  const minInput = document.getElementById('timerMinInput');
  const secInput = document.getElementById('timerSecInput');
  if (!minInput || !secInput) return;

  // Arrow buttons: mousedown/touchstart = single step, press-and-hold = repeat (like phone pickers)
  document.querySelectorAll('.timer-arrow').forEach(btn => {
    const unit = btn.dataset.unit, dir = parseInt(btn.dataset.dir, 10);
    btn.addEventListener('mousedown', () => startTimerHold(unit, dir));
    btn.addEventListener('mouseup', stopTimerHold);
    btn.addEventListener('mouseleave', stopTimerHold);
    btn.addEventListener('touchstart', (e) => { e.preventDefault(); startTimerHold(unit, dir); }, { passive: false });
    btn.addEventListener('touchend', stopTimerHold);
  });

  // Scroll wheel over minutes/seconds — scrollable like a phone picker
  minInput.addEventListener('wheel', (e) => {
    e.preventDefault();
    bumpTimerUnit('min', e.deltaY < 0 ? 1 : -1);
  }, { passive: false });
  secInput.addEventListener('wheel', (e) => {
    e.preventDefault();
    bumpTimerUnit('sec', e.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  // Direct typing — sanitize to digits, clamp 0-59
  [minInput, secInput].forEach(input => {
    input.addEventListener('input', () => {
      let v = input.value.replace(/\D/g, '').slice(0, 2);
      input.value = v;
    });
    input.addEventListener('blur', () => {
      let v = parseInt(input.value, 10); if (isNaN(v)) v = 0;
      v = Math.max(0, Math.min(59, v));
      input.value = _timerPad2(v);
    });
  });
}
document.addEventListener('DOMContentLoaded', initTimerWidget);

// ── Modal open/close with body-scroll lock ────────────────
// Reference-counted so that closing one modal never unlocks the body
// while another modal (e.g. Add/Edit opened underneath Manage) is still open.
// Every open/close below is guarded by the modal's own hidden-state so a
// double-tap or a stray duplicate call can never lock/unlock more than once
// per real open/close — that mismatch was what let the counter drift and
// leave the body permanently scroll-locked ("frozen") after repeated use.
let openModalCount = 0;
function lockBodyScroll() {
  openModalCount++;
  document.body.classList.add('modal-open');
}
function unlockBodyScroll() {
  openModalCount = Math.max(0, openModalCount - 1);
  if (openModalCount === 0) document.body.classList.remove('modal-open');
}
// Self-healing safety net: if nothing is actually visible anymore but the
// counter thinks otherwise (or vice versa), reconcile so scroll never gets
// stuck locked (or unlocked while a modal is genuinely open).
function reconcileBodyScrollLock() {
  const anyOpen = ['modal', 'mgmtModal', 'imgViewerModal', 'branchModal', 'healthDiaryModal', 'ownerProfileModal', 'quantityLogModal', 'trashBinModal', 'devicesModal', 'notificationsModal', 'dlgOverlay', 'healthFormOverlay', 'deviceFormOverlay', 'welcomePopupOverlay'].some(id => {
    const el = document.getElementById(id);
    return el && !el.classList.contains('hidden');
  });
  if (!anyOpen && openModalCount !== 0) {
    openModalCount = 0;
    document.body.classList.remove('modal-open');
  } else if (anyOpen && openModalCount === 0) {
    openModalCount = 1;
    document.body.classList.add('modal-open');
  }
}

// Every modal reopens at the top. The overlays are only hidden (never
// rebuilt), so a scroll container inside one (.mgmt-modal-body, .modal-body,
// lists, the box itself) would otherwise keep whatever scroll position it had
// when it was last closed. Watching the 'hidden' class in one place covers
// every modal, present and future, without touching each open function.
const MODAL_OVERLAY_IDS = ['modal', 'mgmtModal', 'imgViewerModal', 'branchModal', 'healthDiaryModal', 'ownerProfileModal', 'quantityLogModal', 'trashBinModal', 'devicesModal', 'notificationsModal', 'dlgOverlay', 'healthFormOverlay', 'deviceFormOverlay', 'avatarEditOverlay', 'welcomePopupOverlay'];
function resetModalScrollToTop(overlay) {
  if (!overlay) return;
  overlay.scrollTop = 0;
  overlay.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0; });
}
(function watchModalsForScrollReset() {
  const obs = new MutationObserver(muts => {
    muts.forEach(m => {
      const el = m.target;
      const wasHidden = (m.oldValue || '').split(/\s+/).includes('hidden');
      if (wasHidden && !el.classList.contains('hidden')) resetModalScrollToTop(el);
    });
  });
  MODAL_OVERLAY_IDS.forEach(id => {
    const el = document.getElementById(id);
    if (el) obs.observe(el, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  });
})();

function openModal() {
  const modal = document.getElementById('modal');
  if (!modal.classList.contains('hidden')) return; // already open — ignore duplicate call
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeModal() {
  const modal = document.getElementById('modal');
  if (modal.classList.contains('hidden')) return; // already closed — ignore duplicate call
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  editingId = null;
  setTimeout(reconcileBodyScrollLock, 300);
}
// Close-on-outside-click, but ignore text-selection drags: only close if
// BOTH the mousedown and the click landed directly on the backdrop itself,
// not if the drag started inside the modal box and was released outside.
function bindOverlayClose(overlayEl, closeFn) {
  if (!overlayEl) return;
  let downOnOverlay = false;
  overlayEl.addEventListener('mousedown', e => { downOnOverlay = (e.target === overlayEl); });
  overlayEl.addEventListener('click', e => {
    if (downOnOverlay && e.target === overlayEl) closeFn();
  });
}
bindOverlayClose(document.getElementById('modal'), closeModal);
bindOverlayClose(document.getElementById('mgmtModal'), closeMgmtModal);

function openImgViewer(src, name) {
  const modal = document.getElementById('imgViewerModal');
  if (!modal.classList.contains('hidden')) return; // already open — ignore duplicate call
  document.getElementById('imgViewerImg').src = src;
  document.getElementById('imgViewerTitle').textContent = name || 'Medicine Image';
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeImgViewer() {
  const modal = document.getElementById('imgViewerModal');
  if (modal.classList.contains('hidden')) return; // already closed — ignore duplicate call
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}

bindOverlayClose(document.getElementById('imgViewerModal'), closeImgViewer);

// ── Category custom input ─────────────────────────────────
function onCategoryChange() {
  const sel = document.getElementById('medCategory');
  const custom = document.getElementById('medCategoryCustom');
  if (sel.value === '__new__') {
    custom.classList.remove('hidden');
    custom.focus();
  } else {
    custom.classList.add('hidden');
    custom.value = '';
  }
}

// ── Form custom input (mirrors category's "create new…" pattern) ─
function onFormSelectChange() {
  const sel = document.getElementById('medFormField');
  const custom = document.getElementById('medFormCustom');
  if (!custom) { syncLowStockUI(); return; }
  if (sel.value === '__new__') {
    custom.classList.remove('hidden');
    custom.focus();
  } else {
    custom.classList.add('hidden');
    custom.value = '';
  }
  syncLowStockUI();
}

// ── Form — low stock logic based on unit type ─────────────
function onQuantityChange() { syncLowStockUI(); }

function syncLowStockUI() {
  const unit = document.getElementById('medQuantityUnit').value.trim().toLowerCase();
  const qty  = parseFloat(document.getElementById('medQuantity').value);
  const lowRow   = document.getElementById('lowStockRow');
  const autoLabel = document.getElementById('autoLowLabel');
  const autoLabelText = document.getElementById('autoLowLabelText');

  if (isCountableUnit(unit)) {
    // Auto mode: hide checkbox, show auto label if below threshold
    lowRow.classList.add('hidden');
    const threshold = LOW_THRESHOLDS[unit] || 3;
    if (!isNaN(qty) && qty <= threshold) {
      if (autoLabelText) autoLabelText.textContent = `Auto low-stock (${qty} ${unit} ≤ ${threshold} threshold)`;
      autoLabel.classList.remove('hidden');
    } else {
      autoLabel.classList.add('hidden');
    }
  } else {
    // Manual mode: show checkbox
    lowRow.classList.remove('hidden');
    autoLabel.classList.add('hidden');
  }
  // Diary-based tracking: hidden by default, shown for non-countable units
  // (bottle, ml, tube…) or whenever "Track via Health Diary" is ticked.
  const trackRow = document.getElementById('dropTrackRow');
  if (trackRow) {
    // The stylesheet has no global .hidden rule (each element gets its own), so
    // toggle display directly as well as the class.
    const show = dropTrackSectionVisible(unit);
    trackRow.classList.toggle('hidden', !show);
    trackRow.style.display = show ? '' : 'none';
  }
}
function dropTrackSectionVisible(unit) {
  const force = document.getElementById('medTrackForce');
  if (force && force.checked) return true;
  return !!unit && !isCountableUnit(unit);
}

// ── Dropdown population (category / owner / form) ─────────
function populateAllDropdowns() {
  populateCategoryDropdown();
  populateOwnerDropdown();
  populateFormDropdown();
  populateTypeDropdown();
}

function populateTypeDropdown(selected) {
  const sel = document.getElementById('medType');
  if (!sel) return;
  const prev = selected !== undefined ? selected : sel.value;
  const sortedTypes = customTypes.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  sel.innerHTML = sortedTypes.map(t => `<option value="${escHtml(t)}">${escHtml(formatTypeLabel(t))}</option>`).join('');
  if (prev && customTypes.includes(prev)) sel.value = prev;
}

function populateCategoryDropdown(selected) {
  const sel = document.getElementById('medCategory');
  if (!sel) return;
  const prev = selected !== undefined ? selected : sel.value;
  const sortedCategories = customCategories.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  sel.innerHTML = '<option value="">— Select category —</option>' +
    sortedCategories.map(c => `<option value="${escHtml(c)}">${getCategoryIcon(c)}${escHtml(c)}</option>`).join('');
  if (prev && customCategories.includes(prev)) sel.value = prev;
}

function populateOwnerDropdown(selected) {
  const sel = document.getElementById('medOwner');
  if (!sel) return;
  const prev = selected !== undefined ? selected : sel.value;
  sel.innerHTML = customOwners.map(o => `<option value="${escHtml(o.key)}">${escHtml(o.short)}</option>`).join('');
  if (prev && customOwners.some(o => o.key === prev)) sel.value = prev;
}

function populateFormDropdown(selected) {
  const sel = document.getElementById('medFormField');
  if (!sel) return;
  const prev = selected !== undefined ? selected : sel.value;
  const sortedForms = customForms.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  sel.innerHTML = '<option value="">— Select form —</option>' +
    sortedForms.map(f => `<option value="${escHtml(f)}">${getFormIcon(f)}${escHtml(f)}</option>`).join('');
  if (prev && customForms.includes(prev)) sel.value = prev;
}

// ── Medicine Image handling ───────────────────────────────
let _activeImgTab = 'upload'; // 'upload' | 'url'

function switchImgTab(tab) {
  _activeImgTab = tab;
  document.getElementById('imgTabUpload').classList.toggle('active', tab === 'upload');
  document.getElementById('imgTabUrl').classList.toggle('active', tab === 'url');
  document.getElementById('imgPanelUpload').classList.toggle('hidden', tab !== 'upload');
  document.getElementById('imgPanelUrl').classList.toggle('hidden', tab !== 'url');
}

function handleImageFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 1.2 * 1024 * 1024) { showToast('Image too large (max 1 MB).', 'error'); return; }
  const reader = new FileReader();
  reader.onload = e => {
    const data = e.target.result;
    document.getElementById('medImageData').value = data;
    const preview = document.getElementById('imgPreviewUpload');
    preview.src = data;
    preview.classList.remove('hidden');
    document.getElementById('imgDropContent').style.display = 'none';
    document.getElementById('imgClearUpload').classList.remove('hidden');
  };
  reader.readAsDataURL(file);
}

function handleImageUrl() {
  const url = document.getElementById('medImageUrl').value.trim();
  const preview = document.getElementById('imgPreviewUrl');
  const clearBtn = document.getElementById('imgClearUrl');
  if (url) {
    preview.src = url;
    preview.classList.remove('hidden');
    clearBtn.classList.remove('hidden');
    document.getElementById('medImageData').value = url;
    preview.onerror = () => { preview.classList.add('hidden'); };
    preview.onload = () => { preview.classList.remove('hidden'); };
  } else {
    clearImageUrl();
  }
}

function clearImage() {
  document.getElementById('medImageFile').value = '';
  document.getElementById('medImageData').value = '';
  const preview = document.getElementById('imgPreviewUpload');
  preview.src = '';
  preview.classList.add('hidden');
  document.getElementById('imgDropContent').style.display = '';
  document.getElementById('imgClearUpload').classList.add('hidden');
}

function clearImageUrl() {
  document.getElementById('medImageUrl').value = '';
  document.getElementById('medImageData').value = '';
  const preview = document.getElementById('imgPreviewUrl');
  preview.src = '';
  preview.classList.add('hidden');
  document.getElementById('imgClearUrl').classList.add('hidden');
}

function resetImageFields() {
  clearImage();
  clearImageUrl();
  switchImgTab('upload');
}

function initImageDropZone() {
  const zone = document.getElementById('imgDropZone');
  if (!zone) return;
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
      const fakeEvt = { target: { files: [file] } };
      handleImageFile(fakeEvt);
    }
  });
}

// ── Add medicine ──────────────────────────────────────────
function openAdd() {
  editingId = null;
  _dupMedIgnoredKey = null;
  document.getElementById('modalTitle').textContent = 'Add Medicine';
  document.getElementById('medId').value = '';
  document.getElementById('medSerialId').value = '';
  document.getElementById('medSerialIdError').classList.add('hidden');
  document.getElementById('medSerialId').classList.remove('input-error');
  document.getElementById('saveBtn').disabled = false;
  document.getElementById('medName').value = '';
  updateDuplicateHint();
  document.getElementById('medDesc').value = '';
  populateTypeDropdown('');
  document.getElementById('medType').value = customTypes[0] || FALLBACK_TYPE;

  populateFormDropdown('');
  document.getElementById('medFormField').value = '';
  const formCustom = document.getElementById('medFormCustom');
  if (formCustom) { formCustom.value = ''; formCustom.classList.add('hidden'); }

  document.getElementById('medQuantity').value = '';
  document.getElementById('medQuantityUnit').value = '';
  document.getElementById('medExpiry').value = '';

  populateCategoryDropdown('');
  document.getElementById('medCategory').value = '';
  document.getElementById('medCategoryCustom').value = '';
  document.getElementById('medCategoryCustom').classList.add('hidden');

  populateOwnerDropdown('shared');
  document.getElementById('medOwner').value = customOwners.some(o=>o.key==='shared') ? 'shared' : (customOwners[0] ? customOwners[0].key : '');

  document.getElementById('medFrequent').checked = false;
  document.getElementById('medLowStock').checked = false;
  setDropTrackFields(null);
  document.getElementById('medNotes').value = '';
  document.getElementById('lowStockRow').classList.remove('hidden');
  document.getElementById('autoLowLabel').classList.add('hidden');
  syncLowStockUI(); // hides the diary auto low-stock section until a drops/bottle form is chosen
  resetImageFields();
  openModal();
}

// ── Edit medicine ─────────────────────────────────────────
function openEdit(id) {
  if (window.mhHideTooltip) window.mhHideTooltip(); // dismiss the "Edit" hint from the button that opened this
  const m = medicines.find(x => x.id === id);
  if (!m) return;
  editingId = id;
  document.getElementById('modalTitle').textContent = 'Edit Medicine';
  document.getElementById('medId').value = m.id;
  document.getElementById('medSerialId').value = (m.serialId != null) ? m.serialId : '';
  document.getElementById('medSerialIdError').classList.add('hidden');
  document.getElementById('medSerialId').classList.remove('input-error');
  document.getElementById('saveBtn').disabled = false;
  document.getElementById('medName').value = m.name;
  updateDuplicateHint(); // editing — hides the hint
  document.getElementById('medDesc').value = m.description;
  populateTypeDropdown(m.type);

  // Form: known option or custom text (same pattern as category)
  populateFormDropdown();
  const formSel = document.getElementById('medFormField');
  const formCustom = document.getElementById('medFormCustom');
  if (formCustom) {
    if (customForms.includes(m.form)) {
      formSel.value = m.form;
      formCustom.classList.add('hidden');
      formCustom.value = '';
    } else {
      formSel.value = '__new__';
      formCustom.classList.remove('hidden');
      formCustom.value = m.form;
    }
  } else {
    formSel.value = m.form;
  }

  document.getElementById('medQuantity').value = m.quantity;
  document.getElementById('medQuantityUnit').value = m.quantityUnit;
  document.getElementById('medExpiry').value = m.expiryDate ? m.expiryDate.slice(0, 7) : '';

  // Handle category: check if it's a known option or a custom one
  populateCategoryDropdown();
  const catSel = document.getElementById('medCategory');
  const customInp = document.getElementById('medCategoryCustom');
  if (customCategories.includes(m.category)) {
    catSel.value = m.category;
    customInp.classList.add('hidden');
    customInp.value = '';
  } else {
    catSel.value = '__new__';
    customInp.classList.remove('hidden');
    customInp.value = m.category;
  }

  populateOwnerDropdown(m.owner);
  document.getElementById('medOwner').value = m.owner;
  document.getElementById('medFrequent').checked = m.frequentlyUsed;
  document.getElementById('medLowStock').checked = m.lowStock;
  setDropTrackFields(m.dropTrack);
  document.getElementById('medNotes').value = m.notes || '';
  syncLowStockUI();

  // Load image
  resetImageFields();
  if (m.image) {
    document.getElementById('medImageData').value = m.image;
    if (m.image.startsWith('data:')) {
      // base64 upload
      switchImgTab('upload');
      const preview = document.getElementById('imgPreviewUpload');
      preview.src = m.image;
      preview.classList.remove('hidden');
      document.getElementById('imgDropContent').style.display = 'none';
      document.getElementById('imgClearUpload').classList.remove('hidden');
    } else {
      // URL
      switchImgTab('url');
      document.getElementById('medImageUrl').value = m.image;
      const preview = document.getElementById('imgPreviewUrl');
      preview.src = m.image;
      preview.classList.remove('hidden');
      document.getElementById('imgClearUrl').classList.remove('hidden');
    }
  }

  openModal();
}

document.getElementById('saveBtn').addEventListener('click', saveMedicine);

// Marks (or clears) the red required-field highlight on a form field
// Keeps Health Diary entries in sync when a medicine's name is changed from
// the main "Edit Medicine" form — otherwise a diary entry logged against the
// old name would silently stop matching the (now renamed) medicine record.
// Health Diary's own per-entry rename (the pencil on each chip) only ever
// touches that one entry; this is the other direction — one rename here
// updates every entry that mentions the medicine.
function renameMedicineInHealthDiaryEntries(oldName, newName) {
  const oldLower = (oldName || '').trim().toLowerCase();
  const newTrimmed = (newName || '').trim();
  if (!oldLower || !newTrimmed || oldLower === newTrimmed.toLowerCase()) return;
  let touched = false;

  healthDiary.forEach(entry => {
    const medsList = getEntryMedicineList(entry);
    const idx = medsList.findIndex(m => m.toLowerCase() === oldLower);
    if (idx === -1) return;
    // Preserve every other medicine and their order — only this one's name changes.
    medsList[idx] = newTrimmed;
    // Rare edge case: if the entry already had another medicine with this
    // exact name (case-insensitive), collapse the now-duplicate text rather
    // than showing the same name twice — the doseLog merge just below
    // already combines their tick sets, so nothing is lost.
    const seen = new Set();
    const dedupedList = medsList.filter(m => {
      const key = m.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    entry.medicines = dedupedList.join(', ');

    // doseLog is keyed by medicine name per day — carry each day's ticks
    // over to the new key. If the new name happens to already exist on the
    // same day (renaming effectively merges it with another medicine
    // already on the entry), combine the two tick sets instead of one
    // silently overwriting the other.
    if (entry.doseLog && typeof entry.doseLog === 'object') {
      Object.keys(entry.doseLog).forEach(date => {
        const dayLog = entry.doseLog[date];
        if (!dayLog || typeof dayLog !== 'object' || Array.isArray(dayLog)) return; // legacy flat array — nothing keyed by name
        const key = Object.keys(dayLog).find(k => k.toLowerCase() === oldLower);
        if (key === undefined) return;
        const oldTimes = dayLog[key] || [];
        delete dayLog[key];
        const merged = new Set([...(dayLog[newTrimmed] || []), ...oldTimes]);
        if (merged.size) dayLog[newTrimmed] = Array.from(merged); else delete dayLog[newTrimmed];
      });
    }
    touched = true;
  });

  if (touched) {
    // Health Diary might already be open showing the old name — refresh it
    // in place instead of waiting for it to be reopened.
    renderHealthDiaryList();
  }
}

function highlightInvalidField(id, isInvalid) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle('input-error', !!isInvalid);
}

// Fires on medName blur while adding a brand-new medicine (never while
// editing one — that can't create a duplicate of itself). Only an EXACT
// match (after normalising case, spaces and punctuation) opens the popup;
// merely similar names only get the quiet hint strip.
function checkDuplicateMedicineOnAdd() {
  if (editingId) return;
  const name = document.getElementById('medName').value.trim();
  if (!name) return;
  const key = dupNameKey(name);
  const found = findDuplicateMedicine(name);
  updateDuplicateHint();
  if (_dupMedIgnoredKey === key) return; // already said "this is different" for this exact name
  if (!found || found.kind !== 'exact') return;
  promptDuplicateMedicine(found.existing, key);
}

// Lowercase, strip everything except letters and digits — so "Vicks-Inhaler",
// "vicks inhaler" and "VICKSINHALER" all normalise to the same string.
function dupNameKey(s) {
  return (s || '').toString().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

// True when a and b (already normalised) differ by exactly one inserted,
// deleted, substituted or adjacent-swapped letter.
function oneLetterApart(a, b) {
  if (a === b) return false;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;                       // substitution
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swap
  }
  const [lo, sh] = la > lb ? [a, b] : [b, a];
  return lo.slice(i + 1) === sh.slice(i);                                      // insertion/deletion
}

// "Similar" = one letter off, with strict guards against false alarms:
// both names at least 6 characters, and the digits must be identical
// (R37 vs R95, "(2)" vs "(3)" are different medicines, never "similar").
function isSimilarMedName(a, b) {
  if (a.length < 6 || b.length < 6) return false;
  if (a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return false;
  return oneLetterApart(a, b);
}

// Same-name lookup shared by the popup and the hint strip. Returns
// { existing, extra, kind } or null. kind is 'exact' (same name after
// normalising) or 'similar' (one letter off). Exact beats similar; within
// a kind, the medicine for the owner currently picked in the form is
// preferred. extra = how many more medicines match the same way.
function findDuplicateMedicine(name) {
  const key = dupNameKey(name);
  if (!key) return null;
  const owner = document.getElementById('medOwner').value;
  const pick = (list, kind) => {
    if (!list.length) return null;
    return { existing: list.find(m => m.owner === owner) || list[0], extra: list.length - 1, kind };
  };
  const exact = medicines.filter(m => dupNameKey(m.name) === key);
  if (exact.length) return pick(exact, 'exact');
  return pick(medicines.filter(m => isSimilarMedName(dupNameKey(m.name), key)), 'similar');
}

// Slim tappable strip under the name field: shown while the typed name
// matches (or is similar to) an existing medicine, even after the popup
// was dismissed, so the options can always be reopened. Hidden while editing.
function updateDuplicateHint() {
  const el = document.getElementById('medDupHint');
  if (!el) return;
  const found = editingId ? null : findDuplicateMedicine(document.getElementById('medName').value);
  if (!found) {
    el.classList.add('hidden');
    el.classList.remove('similar');
    el.innerHTML = '';
    return;
  }
  const { existing, extra, kind } = found;
  const expiryText = existing.expiryDate ? formatExpiry(existing.expiryDate) : 'no expiry set';
  const more = extra > 0 ? ` · +${extra} more` : '';
  const lead = kind === 'exact' ? 'Already in inventory' : 'Similar to';
  el.classList.toggle('similar', kind === 'similar');
  el.innerHTML =
    '<i class="fa-solid fa-circle-info"></i>' +
    `<span class="dup-hint-text">${lead}: ${escHtml(existing.name)} · ${escHtml(ownerLabel(existing.owner))} · ${escHtml(expiryText)}${more}</span>` +
    '<span class="dup-hint-cta">Options</span>';
  el.classList.remove('hidden');
}

// Tapping the hint strip reopens the popup, regardless of any earlier
// dismissal.
function reopenDuplicatePrompt() {
  if (editingId) return;
  const name = document.getElementById('medName').value.trim();
  const found = findDuplicateMedicine(name);
  if (!found) { updateDuplicateHint(); return; }
  promptDuplicateMedicine(found.existing, dupNameKey(name), found.kind === 'similar');
}

async function promptDuplicateMedicine(existing, key, similar = false) {
  const stockText = existing.quantity === 0 ? 'Finished' : `${existing.quantity} ${existing.quantityUnit} left`;
  const expiryText = existing.expiryDate ? formatExpiry(existing.expiryDate) : 'no expiry set';
  const choice = await customChoice(
    similar
      ? `You have a similar medicine, "${existing.name}", for ${ownerLabel(existing.owner)} — ${stockText}, ${expiryText}. What's this new one?`
      : `You already have "${existing.name}" for ${ownerLabel(existing.owner)} — ${stockText}, ${expiryText}. What's this new one?`,
    [
      { label: 'Same batch — top up this stock', value: 'topup' },
      { label: 'New batch — copy its details', value: 'prefill' },
      { label: 'No, this is a different medicine', value: 'ignore' },
    ],
    { title: similar ? 'Similar medicine found' : 'Already have this medicine?' }
  );
  if (choice === 'topup') {
    // Hands off to the existing record's own Edit form rather than trying
    // to merge quantities blindly — quantity/expiry this early in the Add
    // form are usually still blank anyway, so there's nothing reliable to
    // add together yet. Deliberately NOT calling closeModal() first — the
    // modal is already open, and closeModal()'s 250ms delayed hide would
    // race with openEdit()'s own openModal() call (which no-ops if the
    // modal isn't already marked hidden), causing it to just close instead
    // of switching to Edit mode. openEdit() simply repopulates the same
    // open modal's fields in place.
    openEdit(existing.id);
    setTimeout(() => {
      const qtyField = document.getElementById('medQuantity');
      if (qtyField) { qtyField.focus(); qtyField.select(); }
    }, 60);
  } else if (choice === 'prefill') {
    prefillFromExistingMedicine(existing);
  } else {
    // 'ignore', or dismissed via backdrop/X — don't ask again for this
    // exact name unless it changes.
    _dupMedIgnoredKey = key;
  }
}

// "New batch" choice: copies everything about the existing medicine except
// quantity, expiry and serial ID — the fields that genuinely differ per
// physical bottle — so a fresh bottle with a different expiry doesn't mean
// retyping description, type, form, category, unit and notes from scratch.
// Mirrors openEdit()'s field population, minus editingId (this stays a
// brand-new Add).
function prefillFromExistingMedicine(existing) {
  document.getElementById('medDesc').value = existing.description || '';
  populateTypeDropdown(existing.type);
  document.getElementById('medType').value = existing.type;

  populateFormDropdown();
  const formSel = document.getElementById('medFormField');
  const formCustom = document.getElementById('medFormCustom');
  if (formCustom) {
    if (customForms.includes(existing.form)) {
      formSel.value = existing.form;
      formCustom.classList.add('hidden');
      formCustom.value = '';
    } else {
      formSel.value = '__new__';
      formCustom.classList.remove('hidden');
      formCustom.value = existing.form;
    }
  } else {
    formSel.value = existing.form;
  }

  populateCategoryDropdown();
  const catSel = document.getElementById('medCategory');
  const catCustom = document.getElementById('medCategoryCustom');
  if (customCategories.includes(existing.category)) {
    catSel.value = existing.category;
    catCustom.classList.add('hidden');
    catCustom.value = '';
  } else {
    catSel.value = '__new__';
    catCustom.classList.remove('hidden');
    catCustom.value = existing.category;
  }

  // Owner is left as whatever was chosen in the Add form — the existing
  // medicine may belong to someone else.
  document.getElementById('medQuantityUnit').value = existing.quantityUnit || '';
  document.getElementById('medFrequent').checked = existing.frequentlyUsed;
  document.getElementById('medLowStock').checked = existing.lowStock;
  // A copied medicine is usually a new bottle: keep the schedule, start fresh
  setDropTrackFields(existing.dropTrack ? { ...existing.dropTrack, startDate: '' } : null);
  document.getElementById('medNotes').value = existing.notes || '';
  syncLowStockUI();

  // Image carries over too — almost always the same product photo.
  resetImageFields();
  if (existing.image) {
    document.getElementById('medImageData').value = existing.image;
    if (existing.image.startsWith('data:')) {
      switchImgTab('upload');
      const preview = document.getElementById('imgPreviewUpload');
      preview.src = existing.image;
      preview.classList.remove('hidden');
      document.getElementById('imgDropContent').style.display = 'none';
      document.getElementById('imgClearUpload').classList.remove('hidden');
    } else {
      switchImgTab('url');
      document.getElementById('medImageUrl').value = existing.image;
      const preview = document.getElementById('imgPreviewUrl');
      preview.src = existing.image;
      preview.classList.remove('hidden');
      document.getElementById('imgClearUrl').classList.remove('hidden');
    }
  }

  // Quantity and expiry are deliberately left blank — that's the whole
  // point of a new batch — with focus handed to quantity so typing the
  // new bottle's amount is the very next thing that happens.
  document.getElementById('medQuantity').value = '';
  document.getElementById('medExpiry').value = '';
  showToast(`Copied details from your existing "${existing.name}" — just add the new quantity & expiry.`, 'info');
  setTimeout(() => {
    const qtyField = document.getElementById('medQuantity');
    if (qtyField) qtyField.focus();
  }, 60);
}

function saveMedicine() {
  const name         = document.getElementById('medName').value.trim();
  const desc         = document.getElementById('medDesc').value.trim();
  const type         = document.getElementById('medType').value;
  const quantity     = parseFloat(document.getElementById('medQuantity').value);
  const quantityUnit = document.getElementById('medQuantityUnit').value.trim();
  const expiryDate   = document.getElementById('medExpiry').value || null;
  const owner        = document.getElementById('medOwner').value;
  const frequentlyUsed = document.getElementById('medFrequent').checked;
  const notes        = document.getElementById('medNotes').value.trim();
  const image        = document.getElementById('medImageData').value.trim() || null;

  // Resolve form: dropdown value or custom text input
  const formSelVal = document.getElementById('medFormField').value.trim();
  const formCustomEl = document.getElementById('medFormCustom');
  const formCustomVal = formCustomEl ? formCustomEl.value.trim() : '';
  const form = formSelVal === '__new__' ? formCustomVal : formSelVal;

  // Resolve category: dropdown value or custom text input
  const catSel = document.getElementById('medCategory').value.trim();
  const catCustom = document.getElementById('medCategoryCustom').value.trim();
  const category = catSel === '__new__' ? catCustom : catSel;

  // Low stock: auto for countables, manual checkbox for others
  const lowStock = isCountableUnit(quantityUnit)
    ? autoIsLow({ quantity, quantityUnit })
    : document.getElementById('medLowStock').checked;

  if (!name || !desc || !form || isNaN(quantity) || !quantityUnit || !category) {
    showToast('Please fill all required fields.', 'error');
    highlightInvalidField('medName', !name);
    highlightInvalidField('medDesc', !desc);
    highlightInvalidField(formSelVal === '__new__' ? 'medFormCustom' : 'medFormField', !form);
    highlightInvalidField('medQuantity', isNaN(quantity));
    highlightInvalidField('medQuantityUnit', !quantityUnit);
    highlightInvalidField(catSel === '__new__' ? 'medCategoryCustom' : 'medCategory', !category);
    return;
  }

  // Diary-based low-stock tracking (bottles/drops only). Both fields or none.
  let dropTrack = null;
  const forceTrack = document.getElementById('medTrackForce').checked;
  if (!isCountableUnit(quantityUnit) || forceTrack) {
    const tDays   = parseFloat(document.getElementById('medTrackDays').value);
    const tPerDay = parseFloat(document.getElementById('medTrackPerDay').value);
    const anyTrack = !isNaN(tDays) || !isNaN(tPerDay);
    if (anyTrack && !(tDays > 0 && tPerDay > 0)) {
      showToast('For auto low-stock, fill both "Lasts (days)" and "Doses / day" — or clear both.', 'error');
      highlightInvalidField('medTrackDays', !(tDays > 0));
      highlightInvalidField('medTrackPerDay', !(tPerDay > 0));
      return;
    }
    if (anyTrack) {
      dropTrack = { days: tDays, perDay: tPerDay, force: forceTrack, startDate: document.getElementById('medTrackStart').value || getTodayLocalStr(), startQty: quantity };
    }
  }

  // Serial ID: user-entered value always wins; otherwise auto-assign the
  // next available number (or keep the existing one when editing). A
  // duplicate ID blocks saving entirely — it's never silently swapped,
  // since these IDs commonly match a physical label on the medicine box.
  const serialInput = document.getElementById('medSerialId').value.trim();
  let serialId = serialInput !== '' ? parseInt(serialInput, 10) : NaN;
  if (isNaN(serialId)) {
    const existing = editingId ? medicines.find(x => x.id === editingId) : null;
    serialId = (existing && existing.serialId != null) ? existing.serialId : nextAvailableSerialId();
  } else if (!validateSerialIdField()) {
    document.getElementById('medSerialId').focus();
    return;
  }

  if (catSel === '__new__' && !catCustom) {
    showToast('Please type a category name.', 'error');
    highlightInvalidField('medCategoryCustom', true);
    return;
  }
  if (formSelVal === '__new__' && !formCustomVal) {
    showToast('Please type a form name.', 'error');
    highlightInvalidField('medFormCustom', true);
    return;
  }

  // If it's a new custom category/form, add it to the lists for future use
  if (catSel === '__new__' && catCustom && !customCategories.includes(catCustom)) {
    customCategories.push(catCustom);
  }
  if (formSelVal === '__new__' && formCustomVal && !customForms.includes(formCustomVal)) {
    customForms.push(formCustomVal);
  }

  if (editingId) {
    pushUndo(`Edited "${name}"`);
    const idx = medicines.findIndex(m => m.id === editingId);
    if (idx !== -1) {
      const oldQty = medicines[idx].quantity;
      const oldUnit = medicines[idx].quantityUnit;
      const oldName = medicines[idx].name;
      // Same bottle (start date unchanged): keep its progress and just follow
      // any quantity change; a new start date or newly-enabled tracking begins fresh.
      const prevTrack = medicines[idx].dropTrack;
      if (dropTrack && prevTrack && prevTrack.startDate === dropTrack.startDate) {
        dropTrack = rebaseDropTrack({ dropTrack: { ...prevTrack, days: dropTrack.days, perDay: dropTrack.perDay, force: dropTrack.force } }, oldQty, quantity);
      }
      medicines[idx] = { ...medicines[idx], name, description:desc, type, form, quantity, quantityUnit, expiryDate, category, owner, frequentlyUsed, lowStock, notes, image, serialId, dropTrack };
      // The quantity field in this form doubles as a manual stock update, so
      // treat a changed value the same as the quick +/- adjuster does —
      // otherwise edits like "1 → 2" never show up in the Quantity Log.
      if (quantity !== oldQty) {
        const detail = quantityUnit === oldUnit
          ? `${oldQty} → ${quantity} ${quantityUnit}`
          : `${oldQty} ${oldUnit} → ${quantity} ${quantityUnit}`;
        logQuantityChange(quantity > oldQty ? 'increased' : 'decreased', name, detail);
      }
      if (name !== oldName) {
        renameMedicineInHealthDiaryEntries(oldName, name);
      }
    }
    showUndoToast(`"${name}" updated — tap Undo within 6s`, 'fa-pen');
  } else {
    medicines.push({ id:'m'+Date.now(), name, description:desc, type, form, quantity, quantityUnit, expiryDate, category, owner, frequentlyUsed, lowStock, notes, image, serialId, dropTrack });
    logQuantityChange('added', name, `${quantity} ${quantityUnit}`);
    showToast('Medicine added ✓', 'success');
  }

  saveData(); closeModal();
  exitBulkMode();
  populateAllDropdowns();
  renderOwnerNavChips();
  if (searchMode) {
    runSearch();
  } else {
    renderAll();
  }
}

async function deleteMedicine(id) {
  const m = medicines.find(x => x.id === id);
  if (!m || !(await customConfirm(`Delete "${m.name}"?`, { title: 'Delete Medicine', danger: true }))) return;
  pushUndo(`Deleted "${m.name}"`);
  logQuantityChange('deleted', m.name, `${m.quantity} ${m.quantityUnit}`);
  medicines = medicines.filter(x => x.id !== id);
  trashedMedicines.push({ ...m, deletedAt: Date.now() });
  purgeExpiredTrash();
  saveData();
  exitBulkMode();
  searchMode = false;
  renderAll();
  showUndoToast(`"${m.name}" deleted — tap Undo within 6s`, 'fa-trash');
}

// ── Quick quantity adjust ─────────────────────────────────
function adjustQuantity(id, delta) {
  const idx = medicines.findIndex(m => m.id === id);
  if (idx === -1) return;
  const m = medicines[idx];
  const newQty = Math.max(0, (m.quantity || 0) + delta);
  // Recalculate lowStock for countable units
  const lowStock = isCountableUnit(m.quantityUnit)
    ? autoIsLow({ quantity: newQty, quantityUnit: m.quantityUnit })
    : m.lowStock;
  const oldQty = m.quantity || 0;
  // Only touch dropTrack when the medicine has one: Firebase's set() rejects
  // undefined values, so never write `dropTrack: undefined` into the data.
  medicines[idx] = { ...m, quantity: newQty, lowStock, ...(m.dropTrack ? { dropTrack: rebaseDropTrack(m, oldQty, newQty) } : {}) };
  logQuantityChange(delta > 0 ? 'increased' : 'decreased', m.name, `${oldQty} → ${newQty} ${m.quantityUnit}`);
  saveData();
  // Partial re-render: just replace this card's HTML in place
  const el = document.getElementById(`med-${id}`);
  if (el) {
    const serialNum = medicines[idx].serialId != null ? medicines[idx].serialId : (medicines.indexOf(medicines[idx]) + 1);
    const newHtml = renderMedicineCard(medicines[idx], serialNum);
    const tmp = document.createElement('div');
    tmp.innerHTML = newHtml;
    el.replaceWith(tmp.firstElementChild);
  }
  // Refresh reorder section and stats without touching medicine list
  const base = searchMode ? searchResults : getFilteredMedicines();
  renderReorderAlert(base);
  updateStats();
  showToast(delta > 0 ? `+1 → ${newQty} ${m.quantityUnit}` : (newQty === 0 ? `${m.name} finished` : `-1 → ${newQty} ${m.quantityUnit}`), 'info');
}

// Quick action: jump straight to 0 instead of tapping "−" repeatedly.
function markFinished(id) {
  const m = medicines.find(x => x.id === id);
  if (!m || m.quantity === 0) return;
  adjustQuantity(id, -m.quantity);
}

// ═══════════════════════════════════════════════════════════
// Manage modal — Add / Edit / Delete for Categories, Owners, Forms
// ═══════════════════════════════════════════════════════════
function manageField(fieldType) {
  currentMgmtField = fieldType;
  mgmtSelectMode = false;
  mgmtSelected.clear();
  const selBtn = document.getElementById('mgmtSelectBtn');
  const selBar = document.getElementById('mgmtSelectBar');
  if (selBtn) selBtn.textContent = 'Select';
  if (selBar) selBar.classList.add('hidden');
  const titleEl = document.getElementById('mgmtModalTitle');
  const titles = { category:'Manage Categories', owner:'Manage Owners', form:'Manage Forms', type:'Manage Types' };
  if (titleEl) titleEl.textContent = titles[fieldType] || 'Manage Items';
  const inp = document.getElementById('mgmtSearchInput');
  if (inp) inp.value = '';
  document.querySelectorAll('#mgmtTabs .mgmt-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.field === fieldType);
  });
  renderMgmtList();
  // Switching tabs inside an already-open modal must land at the top of the
  // new tab, not wherever the previous tab was scrolled to.
  resetModalScrollToTop(document.getElementById('mgmtModal'));
  const modal = document.getElementById('mgmtModal');
  if (modal && modal.classList.contains('hidden')) {
    modal.classList.remove('hidden');
    setTimeout(() => modal.classList.add('active'), 10);
    lockBodyScroll();
  }
}

function closeMgmtModal() {
  const modal = document.getElementById('mgmtModal');
  if (!modal || modal.classList.contains('hidden')) return; // already closed — ignore duplicate call
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  // Refresh the underlying add/edit form dropdowns to reflect any changes made
  populateAllDropdowns();
  if (bulkMode) populateBulkDropdowns(); // keep the bulk-bar selects in sync too
  renderOwnerNavChips();
  renderAll();
  setTimeout(reconcileBodyScrollLock, 300);
}

// Lightweight fuzzy match: true if every typed character appears in order
// somewhere in the text (not necessarily contiguous). Empty query matches all.
function fuzzyMatch(query, text) {
  query = (query || '').toLowerCase().trim();
  if (!query) return true;
  text = (text || '').toLowerCase();
  return text.includes(query);
}

function filterMgmtList() { renderMgmtList(); }

let mgmtSelectMode = false;
let mgmtSelected = new Set();

function toggleMgmtSelectMode() {
  mgmtSelectMode = !mgmtSelectMode;
  mgmtSelected.clear();
  renderMgmtList();
  const btn = document.getElementById('mgmtSelectBtn');
  const bar = document.getElementById('mgmtSelectBar');
  if (btn) btn.textContent = mgmtSelectMode ? 'Cancel' : 'Select';
  if (bar) bar.classList.toggle('hidden', !mgmtSelectMode);
}

function toggleMgmtItemSelect(idx) {
  if (mgmtSelected.has(idx)) mgmtSelected.delete(idx);
  else mgmtSelected.add(idx);
  renderMgmtList();
}

// Indices currently visible under the active field tab + search query —
// mirrors the per-field filtering renderMgmtList does below, so Select All
// only selects what's actually on screen.
function getVisibleMgmtIndices() {
  const searchEl = document.getElementById('mgmtSearchInput');
  const query = searchEl ? searchEl.value : '';
  if (currentMgmtField === 'category') {
    return customCategories.map((c, idx) => idx).filter(idx => fuzzyMatch(query, sortKey(customCategories[idx])));
  } else if (currentMgmtField === 'owner') {
    return customOwners.map((o, idx) => idx).filter(idx => fuzzyMatch(query, customOwners[idx].short));
  } else if (currentMgmtField === 'form') {
    return customForms.map((f, idx) => idx).filter(idx => fuzzyMatch(query, sortKey(customForms[idx])));
  } else if (currentMgmtField === 'type') {
    return customTypes.map((t, idx) => idx).filter(idx => fuzzyMatch(query, formatTypeLabel(customTypes[idx])));
  }
  return [];
}

// Selects/deselects everything currently visible — toggles to "deselect
// all" once everything visible is already selected.
function toggleMgmtSelectAll() {
  const visible = getVisibleMgmtIndices();
  if (!visible.length) return;
  const allSelected = visible.every(idx => mgmtSelected.has(idx));
  visible.forEach(idx => allSelected ? mgmtSelected.delete(idx) : mgmtSelected.add(idx));
  renderMgmtList();
}

function deleteSelectedMgmtItems() {
  if (!mgmtSelected.size) { showToast('No items selected.', 'error'); return; }
  // Snapshot identifiers first — indices shift as items are deleted one by one
  const identifiers = Array.from(mgmtSelected).map(idx => {
    if (currentMgmtField === 'category') return customCategories[idx];
    if (currentMgmtField === 'form') return customForms[idx];
    if (currentMgmtField === 'type') return customTypes[idx];
    if (currentMgmtField === 'owner') return customOwners[idx] ? customOwners[idx].key : null;
    return null;
  }).filter(v => v != null);

  identifiers.forEach(val => {
    let idx = -1;
    if (currentMgmtField === 'category') idx = customCategories.indexOf(val);
    else if (currentMgmtField === 'form') idx = customForms.indexOf(val);
    else if (currentMgmtField === 'type') idx = customTypes.indexOf(val);
    else if (currentMgmtField === 'owner') idx = customOwners.findIndex(o => o.key === val);
    if (idx !== -1) deleteMgmtItem(idx); // reuses existing confirm/move-destination/undo logic per item
  });

  mgmtSelectMode = false;
  mgmtSelected.clear();
  const btn = document.getElementById('mgmtSelectBtn');
  const bar = document.getElementById('mgmtSelectBar');
  if (btn) btn.textContent = 'Select';
  if (bar) bar.classList.add('hidden');
  renderMgmtList();
}

function renderMgmtList() {
  const container = document.getElementById('mgmtListContainer');
  if (!container) return;
  const searchEl = document.getElementById('mgmtSearchInput');
  const query = searchEl ? searchEl.value : '';
  let listHtml = '';

  const clearBtn = document.getElementById('mgmtSearchClear');
  if (clearBtn) clearBtn.classList.toggle('hidden', !query);

  const selectAllLabel = document.getElementById('mgmtSelectAllLabel');
  if (selectAllLabel) {
    const visible = getVisibleMgmtIndices();
    const allSelected = visible.length > 0 && visible.every(idx => mgmtSelected.has(idx));
    const label = allSelected ? 'Deselect all' : 'Select all';
    selectAllLabel.textContent = label;
    const selectAllBtn = selectAllLabel.closest('button');
    if (selectAllBtn) selectAllBtn.title = label;
  }

  const chk = idx => mgmtSelectMode
    ? `<input type="checkbox" class="qty-log-check" ${mgmtSelected.has(idx) ? 'checked' : ''} onclick="event.stopPropagation(); toggleMgmtItemSelect(${idx})" />`
    : '';
  const rowCls = idx => `mgmt-item ${mgmtSelectMode ? 'qty-log-selectable' : ''} ${mgmtSelected.has(idx) ? 'qty-log-selected' : ''}`;
  const rowClick = idx => mgmtSelectMode ? `onclick="toggleMgmtItemSelect(${idx})"` : '';

  if (currentMgmtField === 'category') {
    const catOrder = customCategories.map((c, idx) => idx)
      .filter(idx => fuzzyMatch(query, sortKey(customCategories[idx])))
      .sort((a, b) => sortKey(customCategories[a]).localeCompare(sortKey(customCategories[b])));
    listHtml = catOrder.map(idx => { const c = customCategories[idx]; return `
      <div class="${rowCls(idx)}" ${rowClick(idx)}>
        ${chk(idx)}
        <span>${getCategoryIcon(c)}${escHtml(c)}</span>
        ${!mgmtSelectMode ? `<div class="mgmt-actions">
          <button class="mgmt-btn" onclick="editMgmtItem(${idx})" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="mgmt-btn" onclick="deleteMgmtItem(${idx})" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>` : ''}
      </div>`; }).join('');
  } else if (currentMgmtField === 'owner') {
    listHtml = customOwners.map((o, idx) => ({ o, idx })).filter(({ o }) => fuzzyMatch(query, o.short)).map(({ o, idx }) => `
      <div class="${rowCls(idx)}" ${rowClick(idx)}>
        ${chk(idx)}
        <span>${escHtml(o.label)}</span>
        ${!mgmtSelectMode ? `<div class="mgmt-actions">
          <button class="mgmt-btn" onclick="editMgmtItem(${idx})" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="mgmt-btn" onclick="deleteMgmtItem(${idx})" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>` : ''}
      </div>`).join('');
  } else if (currentMgmtField === 'form') {
    const formOrder = customForms.map((f, idx) => idx)
      .filter(idx => fuzzyMatch(query, sortKey(customForms[idx])))
      .sort((a, b) => sortKey(customForms[a]).localeCompare(sortKey(customForms[b])));
    listHtml = formOrder.map(idx => { const f = customForms[idx]; return `
      <div class="${rowCls(idx)}" ${rowClick(idx)}>
        ${chk(idx)}
        <span>${getFormIcon(f)}${escHtml(f)}</span>
        ${!mgmtSelectMode ? `<div class="mgmt-actions">
          <button class="mgmt-btn" onclick="editMgmtItem(${idx})" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="mgmt-btn" onclick="deleteMgmtItem(${idx})" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>` : ''}
      </div>`; }).join('');
  } else if (currentMgmtField === 'type') {
    const typeOrder = customTypes.map((t, idx) => idx)
      .filter(idx => fuzzyMatch(query, formatTypeLabel(customTypes[idx])))
      .sort((a, b) => sortKey(customTypes[a]).localeCompare(sortKey(customTypes[b])));
    listHtml = typeOrder.map(idx => { const t = customTypes[idx]; return `
      <div class="${rowCls(idx)}" ${rowClick(idx)}>
        ${chk(idx)}
        <span>${escHtml(formatTypeLabel(t))}</span>
        ${!mgmtSelectMode ? `<div class="mgmt-actions">
          <button class="mgmt-btn" onclick="editMgmtItem(${idx})" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="mgmt-btn" onclick="deleteMgmtItem(${idx})" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>` : ''}
      </div>`; }).join('');
  }

  container.innerHTML = listHtml || `<p style="font-size:0.8rem;color:var(--text-muted, #888);">No entries found.</p>`;
}

async function promptAddMgmtItem() {
  const labels = { category:'category', form:'form', type:'type', owner:'owner' };
  const val = await customPrompt(`Add new ${labels[currentMgmtField] || 'entry'}:`, '', { title: 'Add Entry' });
  if (val === null) return; // cancelled
  addMgmtValue(val.trim());
}

function addMgmtValue(val) {
  if (!val) return;

  if (currentMgmtField === 'category') {
    if (customCategories.includes(val)) return showToast('Category already exists.', 'error');
    customCategories.push(val);
  } else if (currentMgmtField === 'form') {
    if (customForms.includes(val)) return showToast('Form already exists.', 'error');
    customForms.push(val);
  } else if (currentMgmtField === 'owner') {
    const key = val.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '');
    if (!key || customOwners.some(o => o.key === key)) return showToast('Owner already exists or name invalid.', 'error');
    customOwners.push({ key, label: `${val}'s Medicines`, short: val });
  } else if (currentMgmtField === 'type') {
    if (customTypes.includes(val)) return showToast('Type already exists.', 'error');
    customTypes.push(val);
  }

  pushUndo(`Added "${val}" to ${currentMgmtField}`);
  saveData();
  renderMgmtList();
  showUndoToast(`"${val}" added — tap Undo within 6s`, 'fa-check');
}

async function editMgmtItem(idx) {
  let current;
  if (currentMgmtField === 'category') current = customCategories[idx];
  else if (currentMgmtField === 'form') current = customForms[idx];
  else if (currentMgmtField === 'type') current = customTypes[idx];
  else if (currentMgmtField === 'owner') current = customOwners[idx].label;
  else return;

  // Prefill with the icon shown for this item (if any) so preset emojis
  // become part of the editable text too, not just custom ones.
  let promptDefault = current;
  if (currentMgmtField === 'category') promptDefault = `${getCategoryIcon(current)}${current}`;
  else if (currentMgmtField === 'form') promptDefault = `${getFormIcon(current)}${current}`;

  const newVal = await customPrompt('Edit value:', promptDefault, { title: 'Edit Entry' });
  if (newVal === null) return; // cancelled
  const updated = newVal.trim();
  if (!updated) { showToast('Value cannot be empty.', 'error'); return; }

  if (currentMgmtField === 'category') {
    const oldVal = customCategories[idx];
    if (oldVal === updated) return;
    customCategories[idx] = updated;
    medicines.forEach(m => { if (m.category === oldVal) m.category = updated; });
  } else if (currentMgmtField === 'form') {
    const oldVal = customForms[idx];
    if (oldVal === updated) return;
    customForms[idx] = updated;
    medicines.forEach(m => { if (m.form === oldVal) m.form = updated; });
  } else if (currentMgmtField === 'owner') {
    // The whole line (e.g. "Family — Shared by All") is now editable as one
    // piece; the compact "short" used in chips/dropdowns is derived from it.
    customOwners[idx] = { ...customOwners[idx], label: updated, short: deriveOwnerShort(updated) };
    // Note: owner key itself stays the same to avoid breaking saved medicine.owner references.
  } else if (currentMgmtField === 'type') {
    const oldVal = customTypes[idx];
    if (oldVal === updated) return;
    customTypes[idx] = updated;
    medicines.forEach(m => { if (m.type === oldVal) m.type = updated; });
  }

  pushUndo(`Edited ${currentMgmtField} "${current}" → "${updated}"`);
  saveData();
  renderMgmtList();
  showUndoToast(`"${updated}" saved — tap Undo within 6s`, 'fa-pen');
}

// When deleting a category/form/type/owner that's in use, ask the user where
// the affected medicines should move instead of silently picking a fallback.
// choices: array of {label, value}. Returns the chosen value, or undefined if
// the user cancelled or entered something that didn't match any option.
async function promptMoveDestination(count, itemType, removedLabel, choices) {
  const msg = `${count} medicine${count === 1 ? '' : 's'} ${count === 1 ? 'is' : 'are'} currently in "${removedLabel}".\n` +
    `Which ${itemType} would you like to move ${count === 1 ? 'it' : 'them'} to?`;
  return await customChoice(msg, choices, { title: 'Move Medicines' });
}

async function deleteMgmtItem(idx) {
  if (currentMgmtField === 'category') {
    if (customCategories.length <= 1) { showToast('At least one category must remain.', 'error'); return; }
    const removed = customCategories[idx];
    const affected = medicines.filter(m => m.category === removed);
    const remaining = customCategories.filter((c, i) => i !== idx);
    let dest = FALLBACK_CATEGORY;
    if (affected.length) {
      dest = await promptMoveDestination(affected.length, 'category', removed, remaining.map(c => ({ label: c, value: c })));
      if (dest === undefined) { showToast('Deletion cancelled.', 'error'); return; }
    } else if (!(await customConfirm(`Delete category "${removed}"? No medicines are using it.`, { title: 'Delete Category', danger: true }))) return;
    customCategories.splice(idx, 1);
    medicines.forEach(m => { if (m.category === removed) m.category = dest; });
  } else if (currentMgmtField === 'form') {
    if (customForms.length <= 1) { showToast('At least one form must remain.', 'error'); return; }
    const removed = customForms[idx];
    const affected = medicines.filter(m => m.form === removed);
    const remaining = customForms.filter((f, i) => i !== idx);
    let dest = FALLBACK_FORM;
    if (affected.length) {
      dest = await promptMoveDestination(affected.length, 'form', removed, remaining.map(f => ({ label: f, value: f })));
      if (dest === undefined) { showToast('Deletion cancelled.', 'error'); return; }
    } else if (!(await customConfirm(`Delete form "${removed}"? No medicines are using it.`, { title: 'Delete Form', danger: true }))) return;
    customForms.splice(idx, 1);
    medicines.forEach(m => { if (m.form === removed) m.form = dest; });
  } else if (currentMgmtField === 'owner') {
    if (customOwners.length <= 1) { showToast('At least one owner must remain.', 'error'); return; }
    const removed = customOwners[idx];
    const affected = medicines.filter(m => m.owner === removed.key);
    const remaining = customOwners.filter((o, i) => i !== idx);
    let dest = customOwners.some(o => o.key === FALLBACK_OWNER) ? FALLBACK_OWNER : remaining[0].key;
    if (affected.length) {
      dest = await promptMoveDestination(affected.length, 'owner', removed.short, remaining.map(o => ({ label: o.short, value: o.key })));
      if (dest === undefined) { showToast('Deletion cancelled.', 'error'); return; }
    } else if (!(await customConfirm(`Delete owner "${removed.short}"? No medicines are assigned to them.`, { title: 'Delete Owner', danger: true }))) return;
    customOwners.splice(idx, 1);
    medicines.forEach(m => { if (m.owner === removed.key) m.owner = dest; });
    delete ownerProfiles[removed.key]; // that owner's health profile no longer applies
    delete profileInsightsCache[removed.key];
  } else if (currentMgmtField === 'type') {
    if (customTypes.length <= 1) { showToast('At least one type must remain.', 'error'); return; }
    const removed = customTypes[idx];
    const affected = medicines.filter(m => m.type === removed);
    const remaining = customTypes.filter((t, i) => i !== idx);
    let dest = FALLBACK_TYPE;
    if (affected.length) {
      dest = await promptMoveDestination(affected.length, 'type', formatTypeLabel(removed), remaining.map(t => ({ label: formatTypeLabel(t), value: t })));
      if (dest === undefined) { showToast('Deletion cancelled.', 'error'); return; }
    } else if (!(await customConfirm(`Delete type "${formatTypeLabel(removed)}"? No medicines are using it.`, { title: 'Delete Type', danger: true }))) return;
    customTypes.splice(idx, 1);
    medicines.forEach(m => { if (m.type === removed) m.type = dest; });
  }

  pushUndo(`Deleted ${currentMgmtField}`);
  saveData();
  renderMgmtList();
  showUndoToast(`Deleted — tap Undo within 6s`, 'fa-trash');
}

// ── Devices ────────────────────────────────────────────────
// Per-branch list of the medical devices/equipment available at that branch
// (e.g. BP monitor, nebulizer, glucometer). Each entry: {id, name, description,
// image, working, createdAt}. Modeled on the Health Diary modal (search,
// select/delete, per-entry edit) and the medicine form's image upload widget.

function openDevicesModal() {
  const modal = document.getElementById('devicesModal');
  if (!modal || !modal.classList.contains('hidden')) return;
  const search = document.getElementById('deviceSearchInput');
  if (search) search.value = '';
  deviceSelectMode = false;
  deviceSelected.clear();
  const dsBtn = document.getElementById('deviceSelectBtn');
  const dsBar = document.getElementById('deviceSelectBar');
  if (dsBtn) dsBtn.textContent = 'Select';
  if (dsBar) dsBar.classList.add('hidden');
  renderDevicesList();
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeDevicesModal() {
  const modal = document.getElementById('devicesModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}
bindOverlayClose(document.getElementById('devicesModal'), closeDevicesModal);

function getFilteredDevices(query) {
  let entries = devices.slice();
  if (query) {
    entries = entries.filter(d =>
      (d.name || '').toLowerCase().includes(query) ||
      (d.description || '').toLowerCase().includes(query)
    );
  }
  return entries.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function renderDevicesList() {
  const container = document.getElementById('devicesListContainer');
  if (!container) return;
  const clearBtn = document.getElementById('deviceSearchClear');
  if (clearBtn) clearBtn.classList.toggle('hidden', !document.getElementById('deviceSearchInput')?.value);

  const query = (document.getElementById('deviceSearchInput')?.value || '').toLowerCase().trim();
  const entries = getFilteredDevices(query);

  const selectAllLabel = document.getElementById('deviceSelectAllLabel');
  if (selectAllLabel) {
    const allSelected = entries.length > 0 && entries.every(d => deviceSelected.has(d.id));
    const label = allSelected ? 'Deselect all' : 'Select all';
    selectAllLabel.textContent = label;
    const selectAllBtn = selectAllLabel.closest('button');
    if (selectAllBtn) selectAllBtn.title = label;
  }

  if (!entries.length) {
    container.innerHTML = `<p class="branch-modal-hint">${query ? 'No matching devices.' : 'No devices added yet.'}</p>`;
    return;
  }

  container.innerHTML = entries.map(d => {
    const isWorking = d.working !== false;
    return `
    <div class="mgmt-item device-entry ${deviceSelectMode ? 'qty-log-selectable' : ''} ${deviceSelected.has(d.id) ? 'qty-log-selected' : ''}" ${deviceSelectMode ? `onclick="toggleDeviceSelect('${d.id}')"` : ''}>
      ${deviceSelectMode ? `<input type="checkbox" class="qty-log-check" ${deviceSelected.has(d.id) ? 'checked' : ''} onclick="event.stopPropagation(); toggleDeviceSelect('${d.id}')" />` : ''}
      <div class="device-entry-thumb${d.image ? ' device-entry-thumb-has-img' : ''}" ${d.image ? `onclick="event.stopPropagation(); openImgViewer('${escHtml(d.image)}','${escHtml(d.name)}')"` : ''} title="${d.image ? 'Click to view image' : ''}">
        ${d.image ? `<img src="${escHtml(d.image)}" alt="${escHtml(d.name)}" onerror="this.parentElement.classList.add('device-entry-thumb-broken'); this.remove();" />` : `<i class="fa-solid fa-kit-medical"></i>`}
      </div>
      <span class="device-entry-body">
        <span class="device-entry-name">${escHtml(d.name)}</span>
        ${d.description ? `<span class="device-entry-desc">${escHtml(d.description)}</span>` : ''}
      </span>
      ${!deviceSelectMode ? `
        <button class="mgmt-btn device-toggle-btn ${isWorking ? 'device-working' : 'device-not-working'}" onclick="event.stopPropagation(); toggleDeviceWorking('${d.id}')" title="${isWorking ? 'Working — tap to mark not working' : 'Not working — tap to mark working'}">
          <i class="fa-solid ${isWorking ? 'fa-check' : 'fa-xmark'}"></i>
        </button>
        <div class="mgmt-actions">
          <button class="mgmt-btn" onclick="editDevice('${d.id}')" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="mgmt-btn" onclick="deleteDevice('${d.id}')" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>` : ''}
    </div>
  `;
  }).join('');
}

// ── Device Entry Form (Add/Edit) — promise-based, mirrors openHealthEntryForm ──
let _devFormResolve = null;

// opts: {title, name, description, image, working}
// Resolves to {name, description, image, working} or null if cancelled.
function openDeviceForm(opts = {}) {
  return new Promise(resolve => {
    _devFormResolve = resolve;
    document.getElementById('deviceFormTitle').textContent = opts.title || 'Add Device';
    document.getElementById('devName').value = opts.name || '';
    document.getElementById('devDesc').value = opts.description || '';
    document.getElementById('devWorking').checked = opts.working !== false;
    resetDeviceImageFields();
    if (opts.image) {
      // Route the existing image through whichever tab (upload vs URL) fits —
      // a remote URL stays editable as a URL, anything else (data URL) shows
      // as an uploaded-file preview.
      if (/^https?:\/\//i.test(opts.image)) {
        switchDevImgTab('url');
        document.getElementById('devImageUrl').value = opts.image;
        handleDeviceImageUrl();
      } else {
        document.getElementById('devImageData').value = opts.image;
        const preview = document.getElementById('devImgPreviewUpload');
        preview.src = opts.image;
        preview.classList.remove('hidden');
        document.getElementById('devImgDropContent').style.display = 'none';
        document.getElementById('devImgClearUpload').classList.remove('hidden');
      }
    }
    document.getElementById('deviceFormError').classList.add('hidden');
    const ov = document.getElementById('deviceFormOverlay');
    ov.classList.remove('hidden');
    setTimeout(() => ov.classList.add('active'), 10);
    lockBodyScroll();
    setTimeout(() => document.getElementById('devName').focus(), 60);
  });
}
function _closeDeviceFormOverlay() {
  const ov = document.getElementById('deviceFormOverlay');
  ov.classList.remove('active');
  setTimeout(() => ov.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}
function _deviceFormResolve(save) {
  if (!_devFormResolve) return;
  if (save) {
    const name = document.getElementById('devName').value.trim();
    if (!name) {
      const err = document.getElementById('deviceFormError');
      err.textContent = 'Please enter a device name.';
      err.classList.remove('hidden');
      document.getElementById('devName').focus();
      return; // keep the form open so the person can fix it
    }
  }
  const resolve = _devFormResolve;
  _devFormResolve = null;
  const result = save ? {
    name: document.getElementById('devName').value.trim(),
    description: document.getElementById('devDesc').value.trim(),
    image: document.getElementById('devImageData').value || '',
    working: document.getElementById('devWorking').checked
  } : null;
  _closeDeviceFormOverlay();
  resolve(result);
}
bindOverlayClose(document.getElementById('deviceFormOverlay'), () => _deviceFormResolve(null));

// ── Device image upload (upload file / URL tabs) — mirrors the medicine
// image widget (handleImageFile/handleImageUrl/etc.) but scoped to its own
// element IDs so both forms can hold independent state.
let _activeDevImgTab = 'upload';
function switchDevImgTab(tab) {
  _activeDevImgTab = tab;
  document.getElementById('devImgTabUpload').classList.toggle('active', tab === 'upload');
  document.getElementById('devImgTabUrl').classList.toggle('active', tab === 'url');
  document.getElementById('devImgPanelUpload').classList.toggle('hidden', tab !== 'upload');
  document.getElementById('devImgPanelUrl').classList.toggle('hidden', tab !== 'url');
}
function handleDeviceImageFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 1.2 * 1024 * 1024) { showToast('Image too large (max 1 MB).', 'error'); return; }
  const reader = new FileReader();
  reader.onload = e => {
    const data = e.target.result;
    document.getElementById('devImageData').value = data;
    const preview = document.getElementById('devImgPreviewUpload');
    preview.src = data;
    preview.classList.remove('hidden');
    document.getElementById('devImgDropContent').style.display = 'none';
    document.getElementById('devImgClearUpload').classList.remove('hidden');
  };
  reader.readAsDataURL(file);
}
function handleDeviceImageUrl() {
  const url = document.getElementById('devImageUrl').value.trim();
  const preview = document.getElementById('devImgPreviewUrl');
  const clearBtn = document.getElementById('devImgClearUrl');
  if (url) {
    preview.src = url;
    preview.classList.remove('hidden');
    clearBtn.classList.remove('hidden');
    document.getElementById('devImageData').value = url;
    preview.onerror = () => { preview.classList.add('hidden'); };
    preview.onload = () => { preview.classList.remove('hidden'); };
  } else {
    clearDeviceImageUrl();
  }
}
function clearDeviceImage() {
  document.getElementById('devImageFile').value = '';
  document.getElementById('devImageData').value = '';
  const preview = document.getElementById('devImgPreviewUpload');
  preview.src = '';
  preview.classList.add('hidden');
  document.getElementById('devImgDropContent').style.display = '';
  document.getElementById('devImgClearUpload').classList.add('hidden');
}
function clearDeviceImageUrl() {
  document.getElementById('devImageUrl').value = '';
  document.getElementById('devImageData').value = '';
  const preview = document.getElementById('devImgPreviewUrl');
  preview.src = '';
  preview.classList.add('hidden');
  document.getElementById('devImgClearUrl').classList.add('hidden');
}
function resetDeviceImageFields() {
  clearDeviceImage();
  clearDeviceImageUrl();
  switchDevImgTab('upload');
}
function initDeviceImageDropZone() {
  const zone = document.getElementById('devImgDropZone');
  if (!zone) return;
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
      const fakeEvt = { target: { files: [file] } };
      handleDeviceImageFile(fakeEvt);
    }
  });
}
document.addEventListener('DOMContentLoaded', initDeviceImageDropZone);

// ── Device CRUD ──────────────────────────────────────────────
async function promptAddDevice() {
  const result = await openDeviceForm({ title: 'Add Device' });
  if (!result) return;

  const device = {
    id: 'dv' + Date.now(),
    name: result.name,
    description: result.description,
    image: result.image,
    working: result.working,
    createdAt: Date.now()
  };
  devices.push(device);
  saveData();
  renderDevicesList();
  showToast('Device added.', 'success');
}

async function editDevice(id) {
  const device = devices.find(d => d.id === id);
  if (!device) return;

  const result = await openDeviceForm({
    title: 'Edit Device',
    name: device.name,
    description: device.description,
    image: device.image,
    working: device.working
  });
  if (!result) return;

  device.name = result.name;
  device.description = result.description;
  device.image = result.image;
  device.working = result.working;
  saveData();
  renderDevicesList();
  showToast('Device updated.', 'success');
}

function toggleDeviceWorking(id) {
  const device = devices.find(d => d.id === id);
  if (!device) return;
  device.working = !(device.working !== false);
  saveData();
  renderDevicesList();
  showToast(device.working ? `Marked "${device.name}" as working ✓` : `Marked "${device.name}" as not working`, 'success');
}

let deviceSelectMode = false;
let deviceSelected = new Set();

function toggleDeviceSelectMode() {
  deviceSelectMode = !deviceSelectMode;
  deviceSelected.clear();
  renderDevicesList();
  const btn = document.getElementById('deviceSelectBtn');
  const bar = document.getElementById('deviceSelectBar');
  if (btn) btn.textContent = deviceSelectMode ? 'Cancel' : 'Select';
  if (bar) bar.classList.toggle('hidden', !deviceSelectMode);
}

function toggleDeviceSelect(id) {
  if (deviceSelected.has(id)) deviceSelected.delete(id);
  else deviceSelected.add(id);
  renderDevicesList();
}

function toggleDeviceSelectAll() {
  const query = (document.getElementById('deviceSearchInput')?.value || '').toLowerCase().trim();
  const visible = getFilteredDevices(query);
  if (!visible.length) return;
  const allSelected = visible.every(d => deviceSelected.has(d.id));
  visible.forEach(d => allSelected ? deviceSelected.delete(d.id) : deviceSelected.add(d.id));
  renderDevicesList();
}

async function deleteSelectedDevices() {
  if (!deviceSelected.size) { showToast('No devices selected.', 'error'); return; }
  const count = deviceSelected.size;
  if (!(await customConfirm(`Delete ${count} selected device${count > 1 ? 's' : ''}?`, { title: 'Delete Devices', danger: true }))) return;
  pushUndo(`Deleted ${count} device${count > 1 ? 's' : ''}`);
  devices = devices.filter(d => !deviceSelected.has(d.id));
  saveData();
  deviceSelectMode = false;
  deviceSelected.clear();
  const btn = document.getElementById('deviceSelectBtn');
  const bar = document.getElementById('deviceSelectBar');
  if (btn) btn.textContent = 'Select';
  if (bar) bar.classList.add('hidden');
  renderDevicesList();
  showUndoToast(`Deleted ${count} device${count > 1 ? 's' : ''} — tap Undo within 6s`, 'fa-trash');
}

async function deleteDevice(id) {
  const device = devices.find(d => d.id === id);
  if (!device) return;
  if (!(await customConfirm(`Delete "${device.name}"?`, { title: 'Delete Device', danger: true }))) return;
  pushUndo('Deleted device');
  devices = devices.filter(d => d.id !== id);
  saveData();
  renderDevicesList();
  showUndoToast('Device deleted — tap Undo within 6s', 'fa-trash');
}

// ── Branches ("houses") ─────────────────────────────────────
// Each branch is a fully independent medicine list + owner/category/type/form
// set. `medicines`/`customCategories`/etc. always mirror whichever branch is
// active, so every other function in this file works unmodified regardless
// of how many branches exist.
function slugifyBranchId(name) {
  const base = name.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '') || 'branch';
  let id = base, n = 2;
  while (branches[id]) id = `${base}-${n++}`;
  return id;
}

function updateMenuBranchLabel() {
  const label = document.getElementById('menuBranchLabel');
  const b = branches[activeBranchId];
  if (label) label.textContent = b ? b.name : 'Branch';
}

function openBranchModal() {
  renderBranchList();
  const modal = document.getElementById('branchModal');
  if (modal && modal.classList.contains('hidden')) {
    modal.classList.remove('hidden');
    setTimeout(() => modal.classList.add('active'), 10);
    lockBodyScroll();
  }
}
function closeBranchModal() {
  const modal = document.getElementById('branchModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}
bindOverlayClose(document.getElementById('branchModal'), closeBranchModal);

// ── Health Diary ─────────────────────────────────────────────
// Per-branch log of health updates and medicines taken, grouped by owner
// (excluding the "shared by all" owner — this is per-person by design).
function openHealthDiary() {
  const modal = document.getElementById('healthDiaryModal');
  if (!modal || !modal.classList.contains('hidden')) return;
  const search = document.getElementById('healthSearchInput');
  if (search) search.value = '';
  healthSelectMode = false;
  healthSelected.clear();
  const hsBtn = document.getElementById('healthSelectBtn');
  const hsBar = document.getElementById('healthSelectBar');
  if (hsBtn) hsBtn.textContent = 'Select';
  if (hsBar) hsBar.classList.add('hidden');
  const eligibleOwners = customOwners.filter(o => o.key !== 'shared');
  if (!currentHealthOwner || !eligibleOwners.some(o => o.key === currentHealthOwner)) {
    currentHealthOwner = eligibleOwners.length ? eligibleOwners[0].key : null;
  }
  renderHealthOwnerTabs();
  renderHealthDiaryList();
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeHealthDiary() {
  const modal = document.getElementById('healthDiaryModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
  // Dose ticks may have changed how much of a tracked bottle is left
  if (medicines.some(m => m.dropTrack)) {
    setTimeout(() => { if (searchMode) runSearch(); else renderAll(); }, 280);
  }
}
bindOverlayClose(document.getElementById('healthDiaryModal'), closeHealthDiary);

// ── Owner Health Profile ──────────────────────────────────────
// Per-branch, per-owner health profile (excluding the "shared by all" owner —
// like the Health Diary, this is per-person by design). Combines a simple
// editable form (photo, weight/height/age/gender) with data pulled live from
// the Health Diary to show recent updates, medicines taken, BMI, tailored
// advice, and an overall score — all dynamic, nothing hard-coded per owner.
function openOwnerProfile() {
  const modal = document.getElementById('ownerProfileModal');
  if (!modal || !modal.classList.contains('hidden')) return;
  ownerProfileEditMode = false;
  _ownerProfileEditSnapshot = null;
  _rerollStickyNoteColor();
  const eligibleOwners = customOwners.filter(o => o.key !== 'shared');
  if (!currentProfileOwner || !eligibleOwners.some(o => o.key === currentProfileOwner)) {
    currentProfileOwner = eligibleOwners.length ? eligibleOwners[0].key : null;
  }
  renderProfileOwnerTabs();
  renderOwnerProfileContent();
  _setProfileEditButtonsVisibility();
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeOwnerProfile() {
  const modal = document.getElementById('ownerProfileModal');
  if (!modal || modal.classList.contains('hidden')) return;
  _discardProfileEditIfActive();
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}
bindOverlayClose(document.getElementById('ownerProfileModal'), closeOwnerProfile);
bindOverlayClose(document.getElementById('avatarEditOverlay'), closeAvatarEditModal);

// Jump from a profile's "Recent Health Updates" straight into the full
// Health Diary for that same owner — opens on top, profile stays open behind.
function openHealthDiaryForProfileOwner() {
  if (currentProfileOwner) currentHealthOwner = currentProfileOwner;
  openHealthDiary();
}

function renderProfileOwnerTabs() {
  const container = document.getElementById('profileOwnerTabs');
  if (!container) return;
  const eligibleOwners = customOwners.filter(o => o.key !== 'shared');
  if (!eligibleOwners.length) {
    container.innerHTML = '<p class="branch-modal-hint">Add an owner first (via Manage) to build a health profile.</p>';
    return;
  }
  container.innerHTML = eligibleOwners.map(o => `
    <button class="mgmt-tab-btn ${o.key === currentProfileOwner ? 'active' : ''}" onclick="selectProfileOwnerTab('${o.key}')">${escHtml(o.short)}</button>
  `).join('');
}
function selectProfileOwnerTab(key) {
  _discardProfileEditIfActive();
  currentProfileOwner = key;
  _rerollStickyNoteColor();
  renderProfileOwnerTabs();
  renderOwnerProfileContent();
  resetModalScrollToTop(document.getElementById('ownerProfileModal')); // new owner's tab opens at its top
}

// Lazily creates (without saving) a blank profile record the first time an
// owner's tab is viewed, so the form always has something to read/write.
// Picks a new sticky-note color, always different from whatever it currently
// is, so opening the modal or switching owner tabs visibly changes it rather
// than occasionally landing on the same one by chance.
function _rerollStickyNoteColor() {
  const options = STICKY_NOTE_COLORS.filter(c => c !== _stickyNoteColor);
  _stickyNoteColor = options[Math.floor(Math.random() * options.length)];
}
function _stickyNoteColorClass() {
  return `profile-sticky-note--${_stickyNoteColor}`;
}

function ensureOwnerProfile(key) {
  if (!ownerProfiles[key]) {
    ownerProfiles[key] = { weight: null, weightUpdatedAt: null, height: null, dob: null, gender: '', bloodGroup: '', image: null, notes: '', updatedAt: null };
  }
  if (ownerProfiles[key].notes === undefined) ownerProfiles[key].notes = ''; // backfill for profiles saved before Quick Notes existed
  if (ownerProfiles[key].bloodGroup === undefined) ownerProfiles[key].bloodGroup = ''; // backfill for profiles saved before Blood Group existed
  if (ownerProfiles[key].weightUpdatedAt === undefined) ownerProfiles[key].weightUpdatedAt = null; // backfill for profiles saved before weight-update tracking
  return ownerProfiles[key];
}

// Age is derived from DOB on every read instead of being stored directly, so
// it's always accurate rather than going stale the way a typed-in number would.
function calculateAge(dobStr) {
  if (!dobStr) return null;
  const dob = new Date(dobStr + 'T00:00:00');
  if (isNaN(dob)) return null;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
  return age >= 0 ? age : null;
}

function renderOwnerProfileContent() {
  const container = document.getElementById('profileContent');
  if (!container) return;
  // Every save (including the Quick Notes autosave) round-trips through
  // Firebase, and the realtime listener echoes it back into this same
  // render path even when it's just our own write coming back. The
  // innerHTML swap below discards and recreates every field, so that echo
  // was silently stealing focus mid-sentence a moment or two after typing
  // paused — not the sticky note's tilt animation, which never touches
  // focus. Whatever's already typed is already held in memory (oninput
  // writes straight into the profile object before any save happens), so
  // skipping this redraw while a field here is focused loses nothing.
  if (container.contains(document.activeElement)) return;
  if (!currentProfileOwner) { container.innerHTML = ''; return; }

  const key = currentProfileOwner;
  const ownerCfg = customOwners.find(o => o.key === key);
  const p = ensureOwnerProfile(key);
  const hasImage = !!p.image;

  // Outside edit mode the photo is view-only (opens the same lightbox as a
  // medicine image); editing/uploading is only reachable via the pencil
  // badge, which itself only renders while ownerProfileEditMode is true.
  const avatarOwnerName = ownerCfg ? ownerCfg.short : key;
  const avatarTitle = ownerProfileEditMode
    ? (hasImage ? 'Edit photo' : 'Add photo')
    : (hasImage ? 'Click to view photo' : 'No photo yet');
  const avatarClickAttr = ownerProfileEditMode
    ? `onclick="openAvatarEditModal()"`
    : hasImage
      ? `onclick="openImgViewer('${escHtml(p.image)}','${escHtml(avatarOwnerName)} Photo')"`
      : '';

  container.innerHTML = `
    <div class="profile-header">
      <div class="profile-avatar-col">
        <div class="profile-avatar-wrap">
          <button type="button" class="profile-avatar-btn ${!ownerProfileEditMode && !hasImage ? 'profile-avatar-btn-inert' : ''}" ${avatarClickAttr} title="${avatarTitle}" aria-label="${avatarTitle}">
            <img id="profileAvatarImg" class="profile-avatar-img ${hasImage ? '' : 'hidden'}"${hasImage ? ` src="${escHtml(p.image)}"` : ''} alt="" />
            <span class="profile-avatar-placeholder ${hasImage ? 'hidden' : ''}" id="profileAvatarPlaceholder"><i class="fa-solid fa-user"></i></span>
          </button>
          <button type="button" class="profile-avatar-edit-badge ${ownerProfileEditMode ? '' : 'hidden'}" onclick="openAvatarEditModal()" title="${hasImage ? 'Edit photo' : 'Add photo'}" aria-label="${hasImage ? 'Edit photo' : 'Add photo'}"><i class="fa-solid fa-pencil"></i></button>
        </div>
      </div>
      <div class="profile-name-col">
        <div class="profile-name-row">
          <h4 class="profile-owner-name">${escHtml(ownerCfg ? ownerCfg.short : key)}</h4>
          <button class="mgmt-btn ${ownerProfileEditMode ? '' : 'hidden'}" onclick="editProfileOwnerName()" title="Edit name"><i class="fa-solid fa-pen"></i></button>
        </div>
        <p class="branch-modal-hint">${p.updatedAt ? 'Last updated ' + formatHealthDate(new Date(p.updatedAt).toISOString().slice(0, 10)) : 'Fill in the details below to build this health profile.'}</p>
      </div>
    </div>

    <div class="form-grid profile-vitals-grid">
      <div class="form-group">
        <label class="form-label" for="profileWeight">Weight (kg)</label>
        <input class="form-input" type="text" inputmode="decimal" id="profileWeight" placeholder="e.g. 62.5" value="${p.weight ?? ''}" oninput="handleProfileVitalInput('weight', this.value)" ${ownerProfileEditMode ? '' : 'disabled'} />
      </div>
      <div class="form-group">
        <label class="form-label" for="profileHeight">Height (cm)</label>
        <input class="form-input" type="text" inputmode="decimal" id="profileHeight" placeholder="e.g. 165.1" value="${p.height ?? ''}" oninput="handleProfileVitalInput('height', this.value)" ${ownerProfileEditMode ? '' : 'disabled'} />
      </div>
      <div class="form-group">
        <label class="form-label" for="profileDob">Date of Birth</label>
        <input class="form-input" type="date" id="profileDob" value="${p.dob || ''}" oninput="handleProfileVitalInput('dob', this.value)" ${ownerProfileEditMode ? '' : 'disabled'} />
        <span class="profile-age-hint" id="profileAgeHint">${p.dob ? `Age: ${calculateAge(p.dob)} years` : ''}</span>
      </div>
      <div class="form-group">
        <label class="form-label" for="profileGender">Gender</label>
        <select class="form-select" id="profileGender" onchange="handleProfileVitalInput('gender', this.value)" ${ownerProfileEditMode ? '' : 'disabled'}>
          <option value="" ${!p.gender ? 'selected' : ''}>— Select —</option>
          <option value="female" ${p.gender === 'female' ? 'selected' : ''}>Female</option>
          <option value="male" ${p.gender === 'male' ? 'selected' : ''}>Male</option>
          <option value="other" ${p.gender === 'other' ? 'selected' : ''}>Other</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label" for="profileBloodGroup">Blood Group</label>
        <select class="form-select" id="profileBloodGroup" onchange="handleProfileVitalInput('bloodGroup', this.value)" ${ownerProfileEditMode ? '' : 'disabled'}>
          <option value="" ${!p.bloodGroup ? 'selected' : ''}>— Select —</option>
          <option value="A+" ${p.bloodGroup === 'A+' ? 'selected' : ''}>A+</option>
          <option value="A-" ${p.bloodGroup === 'A-' ? 'selected' : ''}>A-</option>
          <option value="B+" ${p.bloodGroup === 'B+' ? 'selected' : ''}>B+</option>
          <option value="B-" ${p.bloodGroup === 'B-' ? 'selected' : ''}>B-</option>
          <option value="AB+" ${p.bloodGroup === 'AB+' ? 'selected' : ''}>AB+</option>
          <option value="AB-" ${p.bloodGroup === 'AB-' ? 'selected' : ''}>AB-</option>
          <option value="O+" ${p.bloodGroup === 'O+' ? 'selected' : ''}>O+</option>
          <option value="O-" ${p.bloodGroup === 'O-' ? 'selected' : ''}>O-</option>
        </select>
      </div>
    </div>

    <div class="profile-sticky-note ${_stickyNoteColorClass()}">
      <div class="profile-sticky-note-header"><i class="fa-solid fa-thumbtack"></i> Quick Notes</div>
      <textarea class="profile-sticky-note-textarea" id="profileNotes" placeholder="Doctor's number, insurance ID, allergies, anything worth keeping handy..." oninput="autoResizeStickyNote(this); handleProfileNotesInput(this.value)">${escHtml(p.notes || '')}</textarea>
    </div>

    <div id="profileMetricsContainer"></div>
  `;

  updateProfileMetricsDisplay();
  autoResizeStickyNote(document.getElementById('profileNotes'));
}

// Grows/shrinks the Quick Notes textarea to exactly fit its content - no
// drag handle, no leftover blank space below short notes. Resetting height
// to 'auto' first (rather than just reading scrollHeight) is what lets it
// shrink back down too, not just grow.
function autoResizeStickyNote(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

// Only re-renders the read-only metrics block (BMI / score / advice / recent
// data) — never the form fields themselves — so typing in weight/height/age
// never loses input focus or cursor position.
function updateProfileMetricsDisplay() {
  const container = document.getElementById('profileMetricsContainer');
  if (!container || !currentProfileOwner) return;
  const key = currentProfileOwner;
  const p = ensureOwnerProfile(key);
  const bmi = computeBMI(p.weight, p.height);
  const cat = bmiCategory(bmi);

  const recentAll = healthDiary.filter(e => e.owner === key).slice().sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  }).slice(0, 8);
  // Split so the glanceable part of the card is "what still needs attention" —
  // resolved issues are tucked into a collapsed summary rather than taking up
  // the same visual weight as something still ongoing.
  const activeEntries = recentAll.filter(e => !e.cured).slice(0, 5);
  const curedEntries = recentAll.filter(e => e.cured);

  const recentMeds = summarizeRecentMedicines(key);

  // Prefer the Gemini-generated score/advice (reasons over the owner's real
  // Health Diary text, so a pimple doesn't get penalized like a fever) when
  // it's ready and still matches the current inputs; otherwise fall back
  // instantly to the local BMI-only heuristic so the section is never blank,
  // and kick off/refresh the AI request in the background.
  const inputs = buildInsightsInputs(key);
  const hash = hashInsightsInputs(inputs);
  const cached = profileInsightsCache[key];
  const aiReady = !!(cached && cached.hash === hash && cached.status === 'ready' && cached.data);
  const aiLoading = !!(cached && cached.hash === hash && cached.status === 'loading');

  const score = aiReady ? cached.data.score : computeHealthScore(key, bmi);
  const advice = aiReady
    ? { do: cached.data.do, avoid: cached.data.avoid, yoga: cached.data.yoga }
    : (BMI_ADVICE[cat] || null);
  const scoreNote = aiReady && cached.data.note ? cached.data.note : scoreLabel(score);
  scheduleProfileInsightsFetch(key);

  container.innerHTML = `
    <div class="profile-section">
      <h5 class="profile-section-title"><i class="fa-solid fa-weight-scale"></i> BMI</h5>
      ${bmi == null
        ? `<p class="branch-modal-hint">Add weight and height above to calculate BMI.</p>`
        : `<div class="bmi-row">
            <div class="bmi-stat"><span class="bmi-stat-label">Actual BMI</span><span class="bmi-stat-value">${bmi.toFixed(1)}</span></div>
            <div class="bmi-stat"><span class="bmi-stat-label">Suggested BMI</span><span class="bmi-stat-value">18.5 – 24.9</span></div>
            <span class="bmi-badge ${bmiCategoryClass(cat)}">${cat}</span>
          </div>`}
    </div>

    <div class="profile-section">
      <h5 class="profile-section-title"><i class="fa-solid fa-gauge-high"></i> Health Score</h5>
      <div class="score-row">
        <div class="score-ring" style="--score-pct:${score};--score-color:${scoreColor(score)}"><span>${score}</span></div>
        <p class="branch-modal-hint">${escHtml(scoreNote)}</p>
      </div>
      <p class="profile-insights-tag">${aiReady ? '<i class="fa-solid fa-wand-magic-sparkles"></i> Personalized from your Health Diary' : aiLoading ? '<i class="fa-solid fa-spinner fa-spin"></i> Refining this with your Health Diary…' : '<i class="fa-solid fa-circle-info"></i> General guidance — add a weight & height for a fuller picture'}</p>
    </div>

    ${advice ? `
    <div class="profile-section">
      <h5 class="profile-section-title"><i class="fa-solid fa-hand-holding-heart"></i> Recommendations</h5>
      <div class="advice-grid">
        <div class="advice-col"><h6><i class="fa-solid fa-circle-check"></i> Do</h6><ul>${advice.do.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul></div>
        <div class="advice-col"><h6><i class="fa-solid fa-circle-xmark"></i> Avoid</h6><ul>${advice.avoid.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul></div>
        <div class="advice-col"><h6><i class="fa-solid fa-person-praying"></i> Yoga / Exercise</h6><ul>${advice.yoga.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul></div>
      </div>
      <p class="profile-insights-disclaimer">General wellness suggestions, not medical advice — consult a doctor for anything specific or concerning.</p>
    </div>` : ''}

    <div class="profile-section">
      <div class="profile-section-title-row">
        <h5 class="profile-section-title"><i class="fa-solid fa-book-medical"></i> Recent Health Updates</h5>
        <button class="profile-section-link-btn" onclick="openHealthDiaryForProfileOwner()"><i class="fa-solid fa-arrow-up-right-from-square"></i> Open Health Diary</button>
      </div>
      ${activeEntries.length
        ? `<div class="profile-update-list">${activeEntries.map(e => `
            <div class="profile-update-row">
              <span class="profile-update-date">${escHtml(formatHealthDate(e.date))}</span>
              <span class="profile-update-issue">${escHtml(e.issue)}${(e.checkInCount || 1) > 1 ? ` <span class="profile-update-daycount">· Day ${e.checkInCount}</span>` : ''}</span>
            </div>`).join('')}</div>`
        : `<p class="branch-modal-hint">${curedEntries.length ? 'No active issues right now — nice!' : 'No health diary entries yet for this owner.'}</p>`}
      ${curedEntries.length ? `
        <details class="profile-cured-details">
          <summary><i class="fa-solid fa-circle-check"></i> ${curedEntries.length} resolved recently</summary>
          <div class="profile-update-list profile-update-list-cured">${curedEntries.map(e => `
            <div class="profile-update-row profile-update-row-cured">
              <span class="profile-update-date">${escHtml(formatHealthDate(e.date))}</span>
              <span class="profile-update-issue">${escHtml(e.issue)}</span>
            </div>`).join('')}</div>
        </details>` : ''}
    </div>

    <div class="profile-section">
      <h5 class="profile-section-title"><i class="fa-solid fa-pills"></i> Medicines Taken Recently</h5>
      ${recentMeds.length ? `<div class="profile-med-chips">${recentMeds.map(([name, count]) => `<span class="profile-med-chip">${escHtml(name)} <b>×${count}</b></span>`).join('')}</div>` : `<p class="branch-modal-hint">No medicines logged in the Health Diary yet.</p>`}
    </div>
  `;
}

// ── AI-personalized insights (Gemini) ───────────────────────
// The local computeHealthScore()/BMI_ADVICE below remain as the instant,
// offline-safe fallback (first paint, or if the API/network is unavailable).
// When available, Gemini reasons over the owner's actual Health Diary text —
// far better than a fixed keyword list at telling "dandruff" apart from a
// genuinely serious, recurring problem — and its result takes over.
let profileInsightsCache = {}; // ownerKey -> { hash, data, status: 'loading'|'ready'|'error' }
let _insightsFetchTimer = null;

function buildInsightsInputs(key) {
  const p = ensureOwnerProfile(key);
  const entries = healthDiary.filter(e => e.owner === key).slice().sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  }).slice(0, 12).map(e => ({ date: e.date, issue: e.issue, medicines: e.medicines || '', notes: e.notes || '', cured: !!e.cured, daysTracked: e.checkInCount || 1, lastActive: e.lastActiveDate || e.date }));
  return { weight: p.weight, height: p.height, age: calculateAge(p.dob), gender: p.gender, entries };
}
function hashInsightsInputs(inputs) {
  return JSON.stringify(inputs);
}

function scheduleProfileInsightsFetch(key) {
  clearTimeout(_insightsFetchTimer);
  _insightsFetchTimer = setTimeout(() => fetchProfileInsights(key), 900);
}

async function fetchProfileInsights(key, opts) {
  opts = opts || {};
  // Modal-triggered fetches (scheduleProfileInsightsFetch) bail out if the
  // person switched owner tabs before the debounce fired — there's no
  // "current tab" for a carousel-triggered fetch to go stale against, so
  // fromCarousel calls skip that check.
  if (!key || (!opts.fromCarousel && key !== currentProfileOwner)) return;
  const inputs = buildInsightsInputs(key);
  if (!inputs.weight || !inputs.height) return; // not enough to reason about yet — the local BMI hint already covers this
  const hash = hashInsightsInputs(inputs);
  const cached = profileInsightsCache[key];
  if (cached && cached.hash === hash && (cached.status === 'ready' || cached.status === 'loading')) return; // nothing changed / already in flight

  profileInsightsCache[key] = { hash, data: null, status: 'loading' };
  if (key === currentProfileOwner) updateProfileMetricsDisplay();
  if (opts.fromCarousel) renderOwnerHealthCarousel();

  try {
    const resp = await fetch('/api/profile-insights', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(inputs)
    });
    if (!resp.ok) throw new Error('bad status ' + resp.status);
    const data = await resp.json();
    if (!data || typeof data.score !== 'number') throw new Error('bad payload');
    profileInsightsCache[key] = { hash, data, status: 'ready' };
  } catch (err) {
    // Silent fallback — the local heuristic is already on screen, no need
    // to interrupt the person with an error for a "nice to have" upgrade.
    profileInsightsCache[key] = { hash, data: null, status: 'error' };
  }
  if (key === currentProfileOwner) updateProfileMetricsDisplay();
  if (opts.fromCarousel) renderOwnerHealthCarousel();
}

// Kicks off (or silently no-ops on) the same Gemini-backed refinement the
// Owner Health Profile modal uses, so the homepage carousel's score matches
// exactly instead of trailing behind on the local BMI-only heuristic.
function ensureCarouselInsights(key) {
  fetchProfileInsights(key, { fromCarousel: true });
}

// ── BMI / score / advice engine ─────────────────────────────
function computeBMI(weightKg, heightCm) {
  if (!weightKg || !heightCm) return null;
  const h = heightCm / 100;
  if (h <= 0) return null;
  const bmi = weightKg / (h * h);
  return isFinite(bmi) ? bmi : null;
}
function bmiCategory(bmi) {
  if (bmi == null) return null;
  if (bmi < 18.5) return 'Underweight';
  if (bmi < 25) return 'Normal';
  if (bmi < 30) return 'Overweight';
  return 'Obese';
}
function bmiCategoryClass(cat) {
  return { Underweight: 'bmi-badge-under', Normal: 'bmi-badge-normal', Overweight: 'bmi-badge-over', Obese: 'bmi-badge-obese' }[cat] || '';
}
const BMI_ADVICE = {
  Underweight: {
    do: ['Eat calorie-dense, nutritious meals more frequently', 'Add protein-rich foods like milk, paneer & nuts', 'Light strength-focused exercise to build muscle'],
    avoid: ['Skipping meals', 'Excess tea/coffee right before meals (reduces appetite)'],
    yoga: ['Vajrasana after meals', 'Bhujangasana (Cobra Pose)', 'Simple Pranayama to improve appetite']
  },
  Normal: {
    do: ['Maintain a balanced diet with fruits & vegetables', 'Stay active with regular walks or light exercise', 'Get 7–8 hours of sleep'],
    avoid: ['Excess processed or sugary foods', 'Long sedentary periods without a break'],
    yoga: ['Surya Namaskar (Sun Salutation)', 'Tadasana (Mountain Pose)', 'Anulom Vilom Pranayama']
  },
  Overweight: {
    do: ['Increase daily physical activity (30+ min walk)', 'Prefer home-cooked, fiber-rich meals', 'Watch portion sizes at meals'],
    avoid: ['Fried and sugary snacks', 'Late-night eating'],
    yoga: ['Surya Namaskar (Sun Salutation)', 'Trikonasana (Triangle Pose)', 'Kapalbhati Pranayama']
  },
  Obese: {
    do: ['Consult a doctor for a personalised plan', 'Start with low-impact activity like walking', 'Increase fiber intake and cut refined carbs'],
    avoid: ['Sugary drinks and fried foods', 'Prolonged inactivity'],
    yoga: ['Gentle walking-based warm-ups', 'Setu Bandhasana (Bridge Pose), if comfortable', 'Slow, deep breathing / Pranayama']
  }
};
// Keyword-based severity classification for Health Diary entries — deliberately
// simple/lightweight rather than a full medical NLP model, but enough to stop
// a stray pimple or dandruff note from dragging the score down as hard as a
// fever or infection would.
const MINOR_ISSUE_KEYWORDS = [
  'pimple', 'acne', 'dandruff', 'dry skin', 'rash', 'itch', 'itching',
  'blister', 'chapped', 'sunburn', 'scrape', 'minor cut', 'mild headache',
  'mild cold', 'hiccup', 'bad breath', 'dry lips', 'hair fall'
];
const SEVERE_ISSUE_KEYWORDS = [
  'fever', 'high fever', 'infection', 'severe', 'chronic', 'fracture',
  'injury', 'accident', 'surgery', 'hospital', 'vomit', 'diarrhea',
  'breathless', 'chest pain', 'blood pressure', 'diabetes', 'asthma',
  'dengue', 'malaria', 'typhoid', 'covid', 'pneumonia', 'seizure', 'ulcer'
];
function issueSeverityWeight(issueText) {
  const t = (issueText || '').toLowerCase();
  if (t === 'general / preventive') return 1; // medicine-only entry, no actual issue — shouldn't weigh on the score like a real problem would
  if (SEVERE_ISSUE_KEYWORDS.some(k => t.includes(k))) return 10;
  if (MINOR_ISSUE_KEYWORDS.some(k => t.includes(k))) return 3;
  return 6; // unclassified — treated as moderate by default
}
// Overall wellbeing score out of 100 — half from how close the actual BMI is
// to the healthy midpoint, half from recent Health Diary activity. The diary
// half weighs each recent entry by severity (a pimple costs far less than a
// fever) and adds an extra penalty when the same issue keeps recurring,
// since a persistent problem deserves more attention than an isolated one.
// Neutral defaults are used for whichever half has no data yet, so the score
// never falsely reads as "great" just because nothing has been filled in.
function computeHealthScore(ownerKey, bmi) {
  let bmiScore = 25;
  if (bmi != null) {
    const deviation = Math.abs(bmi - 21.7); // midpoint of the 18.5–24.9 healthy range
    bmiScore = Math.max(0, 50 - deviation * 4);
  }
  const entries = healthDiary.filter(e => e.owner === ownerKey);
  let diaryScore = 25;
  if (entries.length) {
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const recent = entries.filter(e => {
      const t = e.createdAt || new Date(e.date + 'T00:00:00').getTime();
      return t >= thirtyDaysAgo && !e.cured; // resolved issues no longer count against the score
    });
    // A single ongoing issue is tracked as ONE entry with a check-in count
    // (see checkInHealthEntry), not a duplicate entry per day — so a longer-
    // running issue nudges the penalty up gently per entry, rather than the
    // old approach of multiplying penalty for every repeated diary entry
    // (which unfairly punished faithfully logging the same ongoing thing).
    let penalty = recent.reduce((sum, e) => {
      const days = Math.max(1, e.checkInCount || 1);
      const durationBump = Math.min(8, Math.max(0, days - 3) * 1.2);
      return sum + issueSeverityWeight(e.issue) + durationBump;
    }, 0);
    diaryScore = Math.max(0, 50 - penalty);
  }
  return Math.round(Math.min(100, Math.max(0, bmiScore + diaryScore)));
}
function scoreColor(score) {
  if (score >= 70) return 'var(--green-600)';
  if (score >= 40) return 'var(--amber-500)';
  return 'var(--red-500)';
}
function scoreLabel(score) {
  if (score >= 80) return 'Excellent — keep up the great habits!';
  if (score >= 60) return 'Good — a few small improvements can help.';
  if (score >= 40) return 'Fair — some areas could use attention.';
  return 'Needs attention — consider consulting a doctor.';
}
// Tallies medicine names mentioned across this owner's Health Diary entries,
// most-frequent first — a lightweight "what have they actually been taking" view.
function summarizeRecentMedicines(ownerKey) {
  const entries = healthDiary.filter(e => e.owner === ownerKey && e.medicines && e.medicines.trim());
  if (!entries.length) return [];
  const stats = {}; // med -> { count, lastDate }
  entries.forEach(e => {
    e.medicines.split(/[,;]/).map(s => s.trim()).filter(Boolean).forEach(med => {
      const s = stats[med] || (stats[med] = { count: 0, lastDate: '' });
      s.count++;
      if (e.date > s.lastDate) s.lastDate = e.date;
    });
  });
  // Most recently taken first; ties broken by how often it's come up.
  return Object.entries(stats)
    .sort((a, b) => {
      if (a[1].lastDate !== b[1].lastDate) return a[1].lastDate < b[1].lastDate ? 1 : -1;
      return b[1].count - a[1].count;
    })
    .slice(0, 6)
    .map(([name, s]) => [name, s.count]);
}

// ── Profile form field handlers ─────────────────────────────
let _profileSaveTimer = null;

// Shows/hides the header's Edit vs. Save+Cancel buttons to match the current
// edit-mode state. These buttons live in the modal's static header markup
// (outside #profileContent), so renderOwnerProfileContent()'s innerHTML swap
// never touches them — this is the one spot that keeps them in sync.
function _setProfileEditButtonsVisibility() {
  const saveBar = document.getElementById('profileSaveBar');
  const toggleBtn = document.getElementById('profileEditCancelBtn');
  if (saveBar) saveBar.classList.toggle('hidden', !ownerProfileEditMode);
  if (toggleBtn) {
    toggleBtn.classList.toggle('is-editing', ownerProfileEditMode);
    toggleBtn.title = ownerProfileEditMode ? 'Discard changes' : 'Edit profile';
  }
}

// Single Edit/Cancel button's onclick — routes to whichever action matches
// its current label, since it's no longer two separate buttons.
function toggleProfileEditCancel() {
  if (ownerProfileEditMode) cancelProfileEditMode();
  else enterProfileEditMode();
}

function enterProfileEditMode() {
  const key = currentProfileOwner;
  if (!key) return;
  const p = ensureOwnerProfile(key);
  // Only the five form fields are snapshotted — the profile photo has its
  // own self-contained edit dialog with its own Save/Cancel, and stays that
  // way regardless of this Edit mode, so it's deliberately not included here.
  _ownerProfileEditSnapshot = { weight: p.weight, weightUpdatedAt: p.weightUpdatedAt ?? null, height: p.height, dob: p.dob, gender: p.gender, bloodGroup: p.bloodGroup };
  ownerProfileEditMode = true;
  renderOwnerProfileContent();
  _setProfileEditButtonsVisibility();
}

function saveProfileEditMode() {
  const key = currentProfileOwner;
  if (!key) return;
  clearTimeout(_profileSaveTimer);
  ownerProfileEditMode = false;
  _ownerProfileEditSnapshot = null;
  ensureOwnerProfile(key).updatedAt = Date.now();
  saveData();
  renderOwnerProfileContent();
  _setProfileEditButtonsVisibility();
  showToast('Profile saved ✓', 'success');
}

// Reverts weight/height/dob/gender to how they were right before Edit was
// pressed. Shared by the explicit Cancel button and by switching owner tabs
// or closing the modal mid-edit, so an unsaved change never silently lingers
// or bleeds onto the wrong owner.
function _discardProfileEditIfActive() {
  if (!ownerProfileEditMode) return;
  clearTimeout(_profileSaveTimer);
  const key = currentProfileOwner;
  if (key && _ownerProfileEditSnapshot) {
    Object.assign(ensureOwnerProfile(key), _ownerProfileEditSnapshot);
    saveData();
  }
  ownerProfileEditMode = false;
  _ownerProfileEditSnapshot = null;
}

function cancelProfileEditMode() {
  _discardProfileEditIfActive();
  renderOwnerProfileContent();
  _setProfileEditButtonsVisibility();
}

function handleProfileVitalInput(field, value) {
  const key = currentProfileOwner;
  if (!key) return;
  const p = ensureOwnerProfile(key);
  if (field === 'gender' || field === 'bloodGroup') {
    p[field] = value;
  } else if (field === 'dob') {
    p.dob = value || null;
    const hint = document.getElementById('profileAgeHint');
    if (hint) hint.textContent = p.dob ? `Age: ${calculateAge(p.dob)} years` : '';
  } else {
    // weight / height — parseFloat tolerates a trailing "." while still
    // typing (e.g. "62.") without flashing NaN, and works reliably even on
    // keyboards where type="number" doesn't surface a decimal key.
    const num = value.trim() === '' ? null : parseFloat(value);
    p[field] = (num === null || isNaN(num)) ? null : num;
    // Remember when the weight itself was last entered — drives the "weight not
    // updated" notification (p.updatedAt also moves for notes/photo/height edits).
    if (field === 'weight') p.weightUpdatedAt = p.weight == null ? null : Date.now();
  }
  p.updatedAt = Date.now();
  updateProfileMetricsDisplay();
  clearTimeout(_profileSaveTimer);
  _profileSaveTimer = setTimeout(saveData, 600);
}

// Deliberately NOT gated by ownerProfileEditMode — a sticky note is meant to
// be jotted on and saved instantly, the way a real one works, not locked
// behind an Edit button first. Unlike the vitals fields it doesn't feed any
// calculation, so there's nothing at risk from an accidental mid-scroll edit.
function handleProfileNotesInput(value) {
  const key = currentProfileOwner;
  if (!key) return;
  const p = ensureOwnerProfile(key);
  p.notes = value;
  p.updatedAt = Date.now();
  clearTimeout(_profileSaveTimer);
  _profileSaveTimer = setTimeout(saveData, 600);
}

async function editProfileOwnerName() {
  const key = currentProfileOwner;
  if (!key || !ownerProfileEditMode) return;
  const idx = customOwners.findIndex(o => o.key === key);
  if (idx === -1) return;
  const current = customOwners[idx];
  const newVal = await customPrompt('Edit owner name:', current.short, { title: 'Edit Owner Name' });
  if (newVal === null) return;
  const updated = newVal.trim();
  if (!updated || updated === current.short) return;
  // Preserve whatever suffix pattern the full label already used (e.g. "'s
  // Medicines" or " — Shared by All") by swapping just the short portion,
  // rather than dragging that suffix into the edit prompt itself.
  const newLabel = current.label.includes(current.short)
    ? current.label.replace(current.short, updated)
    : `${updated}'s Medicines`;
  customOwners[idx] = { ...current, label: newLabel, short: updated };
  pushUndo(`Edited owner "${current.short}" → "${updated}"`);
  saveData();
  populateAllDropdowns();
  renderOwnerNavChips();
  renderProfileOwnerTabs();
  renderOwnerProfileContent();
  showUndoToast(`"${updated}" saved — tap Undo within 6s`, 'fa-pen');
}

// ── Profile picture: pick (upload/URL) → square crop with zoom ──────────
// clearProfileImage() is the only piece of the old flow kept as-is — the
// rest (direct file input, inline URL box, drag-drop straight onto the
// avatar) is replaced by the openAvatarEditModal() flow below, which adds
// cropping to both fresh uploads and re-editing an already-saved photo.
function clearProfileImage() {
  const key = currentProfileOwner;
  if (!key) return;
  const p = ensureOwnerProfile(key);
  p.image = null;
  p.updatedAt = Date.now();
  saveData();
  renderOwnerProfileContent();
}

function _avRemovePhoto() {
  pushUndo('Removed profile photo');
  clearProfileImage();
  closeAvatarEditModal();
  showUndoToast('Profile photo removed — tap Undo within 6s', 'fa-image');
}

// Internal cropper state — one instance reused across opens (image ref is
// cleared on close so a stale/large image isn't held in memory between uses).
let _avCrop = {
  img: null, scale: 1, minScale: 1, maxScale: 1,
  offsetX: 0, offsetY: 0, isUrl: false, originalSrc: null,
  dragging: false, lastX: 0, lastY: 0, bound: false
};
const AV_CROP_SIZE = 280;   // on-screen crop viewport, in CSS px (canvas is drawn 1:1 at this size)
const AV_OUTPUT_SIZE = 480; // exported square photo resolution

function openAvatarEditModal() {
  if (window.mhHideTooltip) window.mhHideTooltip(); // dismiss the "Edit photo"/"Add photo" hint from whatever triggered this
  const key = currentProfileOwner;
  if (!key) return;
  const overlay = document.getElementById('avatarEditOverlay');
  if (!overlay) return;
  const p = ensureOwnerProfile(key);

  _avResetPickerStep();
  overlay.classList.remove('hidden');
  setTimeout(() => overlay.classList.add('active'), 10);
  lockBodyScroll();
  _avInitDropZone();

  // Editing an already-saved photo jumps straight into the cropper instead
  // of the picker — the person can re-crop/re-zoom what's already there,
  // or tap "Choose a different photo" to go back to upload/URL.
  if (p.image) {
    _avLoadImageSrc(p.image, { isUrl: /^https?:\/\//i.test(p.image), originalSrc: p.image, isExisting: true });
  }
}

function closeAvatarEditModal() {
  const overlay = document.getElementById('avatarEditOverlay');
  if (!overlay || overlay.classList.contains('hidden')) return;
  overlay.classList.remove('active');
  setTimeout(() => overlay.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
  _avCrop.img = null; // don't hold onto a possibly-large image between opens
}

function _avResetPickerStep() {
  document.getElementById('avPickerStep').classList.remove('hidden');
  document.getElementById('avCropStep').classList.add('hidden');
  document.getElementById('avSaveBtn').classList.add('hidden');
  document.getElementById('avPickerError').classList.add('hidden');
  document.getElementById('avRemoveBtn').classList.add('hidden');
  document.getElementById('avUrlInput').value = '';
  document.getElementById('avFileInput').value = '';
}

function _avBackToPicker() {
  _avResetPickerStep();
  _avCrop.img = null;
}

function _avShowPickerError(msg) {
  const err = document.getElementById('avPickerError');
  err.textContent = msg;
  err.classList.remove('hidden');
}

function _avHandleFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) { _avShowPickerError('Image too large (max 8 MB).'); return; }
  const reader = new FileReader();
  reader.onload = e => _avLoadImageSrc(e.target.result, { isUrl: false });
  reader.onerror = () => _avShowPickerError("Couldn't read that file — try a different image.");
  reader.readAsDataURL(file);
}

function _avLoadUrl() {
  const url = document.getElementById('avUrlInput').value.trim();
  if (!url) { _avShowPickerError('Paste an image URL first.'); return; }
  _avLoadImageSrc(url, { isUrl: true, originalSrc: url });
}

// Loads any source (data URL or remote URL) into an Image, then hands off
// to the cropper once it's actually decoded and its natural size is known.
// Remote URLs get a CORS attempt so they *can* be cropped — most images
// without permissive CORS headers will still load and display fine, they
// just can't be read back out of a canvas; that's handled as a graceful
// fallback at save time rather than blocked here.
function _avLoadImageSrc(src, opts) {
  const img = new Image();
  if (opts.isUrl) img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (!img.naturalWidth || !img.naturalHeight) { _avShowPickerError("Couldn't load that image — try a different one."); return; }
    _avCrop.isUrl = opts.isUrl;
    _avCrop.originalSrc = opts.originalSrc || src;
    _avInitCropper(img, !!opts.isExisting);
  };
  img.onerror = () => _avShowPickerError(opts.isUrl ? "Couldn't load that URL — check it points directly to an image." : "Couldn't load that image.");
  img.src = src;
}

function _avInitCropper(img, isExisting) {
  _avCrop.img = img;
  const size = AV_CROP_SIZE;
  // cover-fit: whichever dimension is relatively smaller sets the scale
  // needed so the image fully fills the square viewport with no gaps.
  const minScale = size / Math.min(img.naturalWidth, img.naturalHeight);
  _avCrop.minScale = minScale;
  _avCrop.maxScale = minScale * 4;
  _avCrop.scale = minScale;
  _avCrop.offsetX = (size - img.naturalWidth * minScale) / 2;
  _avCrop.offsetY = (size - img.naturalHeight * minScale) / 2;

  document.getElementById('avPickerStep').classList.add('hidden');
  document.getElementById('avCropStep').classList.remove('hidden');
  document.getElementById('avSaveBtn').classList.remove('hidden');
  // "Remove photo" only makes sense when there's actually a saved photo to
  // remove — not while just previewing a freshly-picked replacement that
  // hasn't been saved yet (Cancel already covers backing out of that).
  document.getElementById('avRemoveBtn').classList.toggle('hidden', !isExisting);
  document.getElementById('avZoomSlider').value = 0;

  _avBindCropperEvents();
  _avDraw();
}

function _avClampOffsets() {
  const { img, scale } = _avCrop;
  const size = AV_CROP_SIZE;
  const minX = Math.min(0, size - img.naturalWidth * scale);
  const minY = Math.min(0, size - img.naturalHeight * scale);
  _avCrop.offsetX = Math.min(0, Math.max(minX, _avCrop.offsetX));
  _avCrop.offsetY = Math.min(0, Math.max(minY, _avCrop.offsetY));
}

function _avDraw() {
  const canvas = document.getElementById('avCropCanvas');
  if (!canvas || !_avCrop.img) return;
  const ctx = canvas.getContext('2d');
  const size = AV_CROP_SIZE;
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(
    _avCrop.img,
    _avCrop.offsetX, _avCrop.offsetY,
    _avCrop.img.naturalWidth * _avCrop.scale, _avCrop.img.naturalHeight * _avCrop.scale
  );
}

// Zoom slider (0–100) maps linearly onto [minScale, maxScale], keeping
// whatever point is currently centered in the viewport visually anchored
// rather than jumping toward a corner as the scale changes.
function _avOnZoom(val) {
  if (!_avCrop.img) return;
  const size = AV_CROP_SIZE;
  const centerImgX = (size / 2 - _avCrop.offsetX) / _avCrop.scale;
  const centerImgY = (size / 2 - _avCrop.offsetY) / _avCrop.scale;
  _avCrop.scale = _avCrop.minScale + (_avCrop.maxScale - _avCrop.minScale) * (val / 100);
  _avCrop.offsetX = size / 2 - centerImgX * _avCrop.scale;
  _avCrop.offsetY = size / 2 - centerImgY * _avCrop.scale;
  _avClampOffsets();
  _avDraw();
}

// Bound once per modal-open cycle via a "bound" flag on the state object —
// the canvas element itself is static markup (never recreated), so without
// the flag every open would stack another set of duplicate listeners.
function _avBindCropperEvents() {
  if (_avCrop.bound) return;
  _avCrop.bound = true;
  const canvas = document.getElementById('avCropCanvas');

  const start = (x, y) => { _avCrop.dragging = true; _avCrop.lastX = x; _avCrop.lastY = y; };
  const move = (x, y) => {
    if (!_avCrop.dragging || !_avCrop.img) return;
    _avCrop.offsetX += x - _avCrop.lastX;
    _avCrop.offsetY += y - _avCrop.lastY;
    _avCrop.lastX = x; _avCrop.lastY = y;
    _avClampOffsets();
    _avDraw();
  };
  const end = () => { _avCrop.dragging = false; };

  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); start(e.clientX, e.clientY); });
  canvas.addEventListener('pointermove', e => move(e.clientX, e.clientY));
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', end);

  // Scroll-wheel zoom, nudging the same slider so both input paths stay in sync.
  canvas.addEventListener('wheel', e => {
    if (!_avCrop.img) return;
    e.preventDefault();
    const slider = document.getElementById('avZoomSlider');
    const next = Math.min(100, Math.max(0, Number(slider.value) - Math.sign(e.deltaY) * 4));
    slider.value = next;
    _avOnZoom(next);
  }, { passive: false });
}

function _avInitDropZone() {
  const zone = document.getElementById('avDropZone');
  if (!zone || zone.dataset.bound) return;
  zone.dataset.bound = '1';
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) _avHandleFile({ target: { files: [file] } });
  });
}

function _avSaveCrop() {
  const key = currentProfileOwner;
  if (!key || !_avCrop.img) return;
  const hadPhoto = !!ensureOwnerProfile(key).image;
  const undoMsg = hadPhoto ? 'Updated profile photo' : 'Added profile photo';
  const canvas = document.createElement('canvas');
  canvas.width = AV_OUTPUT_SIZE;
  canvas.height = AV_OUTPUT_SIZE;
  const ctx = canvas.getContext('2d');
  const factor = AV_OUTPUT_SIZE / AV_CROP_SIZE;
  ctx.drawImage(
    _avCrop.img,
    _avCrop.offsetX * factor, _avCrop.offsetY * factor,
    _avCrop.img.naturalWidth * _avCrop.scale * factor, _avCrop.img.naturalHeight * _avCrop.scale * factor
  );

  let dataUrl;
  try {
    dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    // If it's still large (rare — only very high-res source images), retry
    // once at lower quality rather than silently bloating localStorage.
    if (dataUrl.length > 1_400_000) dataUrl = canvas.toDataURL('image/jpeg', 0.7);
  } catch (err) {
    // A remote URL without permissive CORS headers taints the canvas —
    // it displayed and could be panned/zoomed fine, but can't be read back
    // out as pixel data. Rather than block the person entirely, fall back
    // to saving the original URL uncropped, exactly like the old flow did.
    if (_avCrop.isUrl && _avCrop.originalSrc) {
      pushUndo(undoMsg);
      const p = ensureOwnerProfile(key);
      p.image = _avCrop.originalSrc;
      p.updatedAt = Date.now();
      saveData();
      renderOwnerProfileContent();
      closeAvatarEditModal();
      showUndoToast("This image's source doesn't allow cropping — saved uncropped instead. Tap Undo within 6s", 'fa-image');
      return;
    }
    showToast('Something went wrong saving that photo.', 'error');
    return;
  }

  pushUndo(undoMsg);
  const p = ensureOwnerProfile(key);
  p.image = dataUrl;
  p.updatedAt = Date.now();
  saveData();
  renderOwnerProfileContent();
  closeAvatarEditModal();
  showUndoToast(`${undoMsg} — tap Undo within 6s`, 'fa-image');
}

// ── Quantity Log ─────────────────────────────────────────────
// Read-only per-branch log of add/delete/increase/decrease actions,
// capped at the last 20 (see logQuantityChange).
function openQuantityLog() {
  const modal = document.getElementById('quantityLogModal');
  if (!modal || !modal.classList.contains('hidden')) return;
  const search = document.getElementById('quantityLogSearchInput');
  if (search) search.value = '';
  qtyLogSelectMode = false;
  qtyLogSelected.clear();
  const qBtn = document.getElementById('qtyLogSelectBtn');
  const qBar = document.getElementById('qtyLogSelectBar');
  if (qBtn) qBtn.textContent = 'Select';
  if (qBar) qBar.classList.add('hidden');
  renderQuantityLogList();
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeQuantityLog() {
  const modal = document.getElementById('quantityLogModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}
bindOverlayClose(document.getElementById('quantityLogModal'), closeQuantityLog);

const QTY_LOG_ICONS = { added: 'fa-plus', deleted: 'fa-trash', increased: 'fa-arrow-up', decreased: 'fa-arrow-down' };
const QTY_LOG_LABELS = { added: 'Added', deleted: 'Deleted', increased: 'Increased', decreased: 'Decreased' };

let qtyLogSelectMode = false;
let qtyLogSelected = new Set();
let _qtyLogUndoData = null;

function toggleQtyLogSelectMode() {
  qtyLogSelectMode = !qtyLogSelectMode;
  qtyLogSelected.clear();
  renderQuantityLogList();
  const btn = document.getElementById('qtyLogSelectBtn');
  const bar = document.getElementById('qtyLogSelectBar');
  if (btn) btn.textContent = qtyLogSelectMode ? 'Cancel' : 'Select';
  if (bar) bar.classList.toggle('hidden', !qtyLogSelectMode);
}

function toggleQtyLogEntrySelect(id) {
  if (qtyLogSelected.has(id)) qtyLogSelected.delete(id);
  else qtyLogSelected.add(id);
  renderQuantityLogList();
}

// Shared "cross" clear button for modal search bars, mirroring the main
// page's #clearSearch — clears the input, refocuses it, and re-runs
// whichever render function drives that modal's list (which also takes
// care of re-hiding the button itself, since it re-reads the now-empty
// query).
function clearModalSearch(inputId, renderFn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  inp.value = '';
  inp.focus();
  if (typeof renderFn === 'function') renderFn();
}

function getFilteredQtyLog(query) {
  let entries = quantityLog.slice().reverse(); // newest first
  if (query) {
    entries = entries.filter(e =>
      (e.medName || '').toLowerCase().includes(query) ||
      (e.action || '').toLowerCase().includes(query) ||
      (e.detail || '').toLowerCase().includes(query)
    );
  }
  return entries;
}

// Selects/deselects everything currently visible under the active search —
// toggles to "deselect all" once everything visible is already selected.
function toggleQtyLogSelectAll() {
  const query = (document.getElementById('quantityLogSearchInput')?.value || '').toLowerCase().trim();
  const visible = getFilteredQtyLog(query);
  if (!visible.length) return;
  const allSelected = visible.every(e => qtyLogSelected.has(e.id));
  visible.forEach(e => allSelected ? qtyLogSelected.delete(e.id) : qtyLogSelected.add(e.id));
  renderQuantityLogList();
}

async function deleteSelectedQtyLogEntries() {
  if (!qtyLogSelected.size) { showToast('No entries selected.', 'error'); return; }
  const count = qtyLogSelected.size;
  if (!(await customConfirm(`Delete ${count} selected log entr${count > 1 ? 'ies' : 'y'}?`, { title: 'Delete Entries', danger: true }))) return;
  _qtyLogUndoData = quantityLog.filter(e => qtyLogSelected.has(e.id));
  quantityLog = quantityLog.filter(e => !qtyLogSelected.has(e.id));
  saveData();
  qtyLogSelectMode = false;
  qtyLogSelected.clear();
  const btn = document.getElementById('qtyLogSelectBtn');
  const bar = document.getElementById('qtyLogSelectBar');
  if (btn) btn.textContent = 'Select';
  if (bar) bar.classList.add('hidden');
  renderQuantityLogList();
  showUndoToast(`Deleted ${count} log entr${count > 1 ? 'ies' : 'y'}`, 'fa-trash');
}

function renderQuantityLogList() {
  const container = document.getElementById('quantityLogListContainer');
  if (!container) return;
  const query = (document.getElementById('quantityLogSearchInput')?.value || '').toLowerCase().trim();
  const entries = getFilteredQtyLog(query);

  const clearBtn = document.getElementById('quantityLogSearchClear');
  if (clearBtn) clearBtn.classList.toggle('hidden', !query);

  const selectAllLabel = document.getElementById('qtyLogSelectAllLabel');
  if (selectAllLabel) {
    const allSelected = entries.length > 0 && entries.every(e => qtyLogSelected.has(e.id));
    const label = allSelected ? 'Deselect all' : 'Select all';
    selectAllLabel.textContent = label;
    const selectAllBtn = selectAllLabel.closest('button');
    if (selectAllBtn) selectAllBtn.title = label;
  }

  if (!entries.length) {
    container.innerHTML = `<p class="branch-modal-hint">${query ? 'No matching log entries.' : 'No quantity changes logged yet.'}</p>`;
    return;
  }
  container.innerHTML = entries.map(e => `
    <div class="mgmt-item health-entry ${qtyLogSelectMode ? 'qty-log-selectable' : ''} ${qtyLogSelected.has(e.id) ? 'qty-log-selected' : ''}" ${qtyLogSelectMode ? `onclick="toggleQtyLogEntrySelect('${e.id}')"` : ''}>
      ${qtyLogSelectMode ? `<input type="checkbox" class="qty-log-check" ${qtyLogSelected.has(e.id) ? 'checked' : ''} onclick="event.stopPropagation(); toggleQtyLogEntrySelect('${e.id}')" />` : ''}
      <span class="health-entry-body">
        <span class="health-entry-date"><i class="fa-solid ${QTY_LOG_ICONS[e.action] || 'fa-circle'}"></i> ${QTY_LOG_LABELS[e.action] || e.action} — ${escHtml(formatQtyLogTime(e.ts))}</span>
        <span class="health-entry-issue">${escHtml(e.medName)}</span>
        ${e.detail ? `<span class="health-entry-meds">${escHtml(e.detail)}</span>` : ''}
      </span>
    </div>
  `).join('');
}

function formatQtyLogTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', ' +
    d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

// ── Trash Bin ─────────────────────────────────────────────────
// Deleted medicines land here (in addition to the existing 6-second Undo
// toast) with a 15-day grace period before being purged for good. Selection
// mode reuses the same .qty-log-selectable/.qty-log-check pattern as the
// management modal and Quantity Log, per request - plus a "Select all"
// toggle that only that modal's own selection mode has right now.
function openTrashBin() {
  const modal = document.getElementById('trashBinModal');
  if (!modal || !modal.classList.contains('hidden')) return;
  if (purgeExpiredTrash()) saveData(); // don't show anything that's already past its 15 days
  const search = document.getElementById('trashBinSearchInput');
  if (search) search.value = '';
  trashSelectMode = false;
  trashSelected.clear();
  const btn = document.getElementById('trashSelectBtn');
  const bar = document.getElementById('trashSelectBar');
  if (btn) btn.textContent = 'Select';
  if (bar) bar.classList.add('hidden');
  renderTrashBinList();
  modal.classList.remove('hidden');
  setTimeout(() => modal.classList.add('active'), 10);
  lockBodyScroll();
}
function closeTrashBin() {
  const modal = document.getElementById('trashBinModal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.remove('active');
  setTimeout(() => modal.classList.add('hidden'), 250);
  unlockBodyScroll();
  setTimeout(reconcileBodyScrollLock, 300);
}
bindOverlayClose(document.getElementById('trashBinModal'), closeTrashBin);

let trashSelectMode = false;
let trashSelected = new Set();

// Removes anything past its 15-day grace period. Returns true if it removed
// something, so callers know whether a saveData() is actually needed.
function purgeExpiredTrash() {
  const cutoff = Date.now() - 15 * 24 * 60 * 60 * 1000;
  const before = trashedMedicines.length;
  trashedMedicines = trashedMedicines.filter(m => (m.deletedAt || 0) >= cutoff);
  return trashedMedicines.length !== before;
}

function getFilteredTrash(query) {
  let entries = trashedMedicines.slice().reverse(); // most recently deleted first
  if (query) {
    entries = entries.filter(m =>
      (m.name || '').toLowerCase().includes(query) ||
      (m.owner || '').toLowerCase().includes(query) ||
      (m.category || '').toLowerCase().includes(query)
    );
  }
  return entries;
}

function toggleTrashSelectMode() {
  trashSelectMode = !trashSelectMode;
  trashSelected.clear();
  renderTrashBinList();
  const btn = document.getElementById('trashSelectBtn');
  const bar = document.getElementById('trashSelectBar');
  if (btn) btn.textContent = trashSelectMode ? 'Cancel' : 'Select';
  if (bar) bar.classList.toggle('hidden', !trashSelectMode);
}

function toggleTrashItemSelect(id) {
  if (trashSelected.has(id)) trashSelected.delete(id);
  else trashSelected.add(id);
  renderTrashBinList();
}

// Selects/deselects everything currently visible under the active search —
// toggles to "deselect all" once everything visible is already selected.
function toggleTrashSelectAll() {
  const query = (document.getElementById('trashBinSearchInput')?.value || '').toLowerCase().trim();
  const visible = getFilteredTrash(query);
  if (!visible.length) return;
  const allSelected = visible.every(m => trashSelected.has(m.id));
  visible.forEach(m => allSelected ? trashSelected.delete(m.id) : trashSelected.add(m.id));
  renderTrashBinList();
}

function restoreTrashItem(id) {
  const idx = trashedMedicines.findIndex(m => m.id === id);
  if (idx === -1) return;
  const item = trashedMedicines[idx];
  trashedMedicines.splice(idx, 1);
  const restored = { ...item };
  delete restored.deletedAt;
  delete restored.serialId; // avoid colliding with an ID reused since this was deleted — backfillSerialIds() assigns a fresh one on the next sync
  medicines.push(restored);
  saveData();
  renderTrashBinList();
  renderAll();
  populateAllDropdowns();
  renderOwnerNavChips();
  showToast(`"${item.name}" restored.`);
}

async function deleteTrashItemPermanently(id) {
  const item = trashedMedicines.find(m => m.id === id);
  if (!item) return;
  if (!(await customConfirm(`Permanently delete "${item.name}"? This cannot be undone.`, { title: 'Delete Forever', danger: true }))) return;
  trashedMedicines = trashedMedicines.filter(m => m.id !== id);
  saveData();
  renderTrashBinList();
  showToast(`"${item.name}" permanently deleted.`);
}

function restoreSelectedTrashItems() {
  if (!trashSelected.size) { showToast('No items selected.', 'error'); return; }
  const ids = Array.from(trashSelected);
  const count = ids.length;
  ids.forEach(id => {
    const idx = trashedMedicines.findIndex(m => m.id === id);
    if (idx === -1) return;
    const item = trashedMedicines[idx];
    trashedMedicines.splice(idx, 1);
    const restored = { ...item };
    delete restored.deletedAt;
    delete restored.serialId;
    medicines.push(restored);
  });
  saveData();
  trashSelectMode = false;
  trashSelected.clear();
  const btn = document.getElementById('trashSelectBtn');
  const bar = document.getElementById('trashSelectBar');
  if (btn) btn.textContent = 'Select';
  if (bar) bar.classList.add('hidden');
  renderTrashBinList();
  renderAll();
  populateAllDropdowns();
  renderOwnerNavChips();
  showToast(`Restored ${count} medicine${count > 1 ? 's' : ''}.`);
}

async function deleteSelectedTrashItemsPermanently() {
  if (!trashSelected.size) { showToast('No items selected.', 'error'); return; }
  const count = trashSelected.size;
  if (!(await customConfirm(`Permanently delete ${count} selected medicine${count > 1 ? 's' : ''}? This cannot be undone.`, { title: 'Delete Forever', danger: true }))) return;
  trashedMedicines = trashedMedicines.filter(m => !trashSelected.has(m.id));
  saveData();
  trashSelectMode = false;
  trashSelected.clear();
  const btn = document.getElementById('trashSelectBtn');
  const bar = document.getElementById('trashSelectBar');
  if (btn) btn.textContent = 'Select';
  if (bar) bar.classList.add('hidden');
  renderTrashBinList();
  showToast(`Permanently deleted ${count} medicine${count > 1 ? 's' : ''}.`);
}

function renderTrashBinList() {
  const container = document.getElementById('trashBinListContainer');
  if (!container) return;
  const query = (document.getElementById('trashBinSearchInput')?.value || '').toLowerCase().trim();
  const entries = getFilteredTrash(query);

  const clearBtn = document.getElementById('trashBinSearchClear');
  if (clearBtn) clearBtn.classList.toggle('hidden', !query);

  const selectAllLabel = document.getElementById('trashSelectAllLabel');
  if (selectAllLabel) {
    const allSelected = entries.length > 0 && entries.every(m => trashSelected.has(m.id));
    const label = allSelected ? 'Deselect all' : 'Select all';
    selectAllLabel.textContent = label;
    const selectAllBtn = selectAllLabel.closest('button');
    if (selectAllBtn) selectAllBtn.title = label;
  }

  if (!entries.length) {
    container.innerHTML = `<p class="branch-modal-hint">${query ? 'No matching trashed medicines.' : 'Trash is empty.'}</p>`;
    return;
  }
  container.innerHTML = entries.map(m => {
    const daysLeft = Math.max(0, 15 - Math.floor((Date.now() - (m.deletedAt || 0)) / 86400000));
    return `
    <div class="mgmt-item health-entry ${trashSelectMode ? 'qty-log-selectable' : ''} ${trashSelected.has(m.id) ? 'qty-log-selected' : ''}" ${trashSelectMode ? `onclick="toggleTrashItemSelect('${m.id}')"` : ''}>
      ${trashSelectMode ? `<input type="checkbox" class="qty-log-check" ${trashSelected.has(m.id) ? 'checked' : ''} onclick="event.stopPropagation(); toggleTrashItemSelect('${m.id}')" />` : ''}
      <span class="health-entry-body">
        <span class="health-entry-date"><i class="fa-solid fa-trash"></i> Deleted ${escHtml(formatQtyLogTime(m.deletedAt))} — ${daysLeft} day${daysLeft === 1 ? '' : 's'} left</span>
        <span class="health-entry-issue">${escHtml(m.name)}</span>
        <span class="health-entry-meds">${escHtml(`${m.quantity} ${m.quantityUnit}`)}</span>
      </span>
      ${!trashSelectMode ? `<div class="mgmt-actions">
        <button class="btn-icon" onclick="event.stopPropagation(); restoreTrashItem('${m.id}')" title="Restore"><i class="fa-solid fa-rotate-left"></i></button>
        <button class="btn-icon btn-delete" onclick="event.stopPropagation(); deleteTrashItemPermanently('${m.id}')" title="Delete forever"><i class="fa-solid fa-trash"></i></button>
      </div>` : ''}
    </div>
  `;
  }).join('');
}

function renderHealthOwnerTabs() {
  const container = document.getElementById('healthOwnerTabs');
  if (!container) return;
  const eligibleOwners = customOwners.filter(o => o.key !== 'shared');
  if (!eligibleOwners.length) {
    container.innerHTML = '<p class="branch-modal-hint">Add an owner first (via Manage) to start a health diary.</p>';
    return;
  }
  container.innerHTML = eligibleOwners.map(o => `
    <button class="mgmt-tab-btn ${o.key === currentHealthOwner ? 'active' : ''}" onclick="selectHealthOwnerTab('${o.key}')">${escHtml(o.short)}</button>
  `).join('');
}
function selectHealthOwnerTab(key) {
  currentHealthOwner = key;
  const search = document.getElementById('healthSearchInput');
  if (search) search.value = '';
  renderHealthOwnerTabs();
  renderHealthDiaryList();
  resetModalScrollToTop(document.getElementById('healthDiaryModal')); // new owner's tab opens at its top
}

function getFilteredHealthEntries(query) {
  let entries = healthDiary.filter(e => e.owner === currentHealthOwner);
  if (query) {
    entries = entries.filter(e =>
      (e.issue || '').toLowerCase().includes(query) ||
      (e.medicines || '').toLowerCase().includes(query) ||
      (e.date || '').includes(query)
    );
  }
  // Uncured entries first, cured entries after. Within each group: newest
  // first, with same-date entries keeping their most-recently-added first.
  return entries.slice().sort((a, b) => {
    if (!!a.cured !== !!b.cured) return a.cured ? 1 : -1;
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

function renderHealthDiaryList() {
  const container = document.getElementById('healthDiaryListContainer');
  if (!container) return;
  const clearBtn = document.getElementById('healthSearchClear');
  if (clearBtn) clearBtn.classList.toggle('hidden', !document.getElementById('healthSearchInput')?.value);
  if (!currentHealthOwner) { container.innerHTML = ''; return; }

  const query = (document.getElementById('healthSearchInput')?.value || '').toLowerCase().trim();
  const entries = getFilteredHealthEntries(query);

  const selectAllLabel = document.getElementById('healthSelectAllLabel');
  if (selectAllLabel) {
    const allSelected = entries.length > 0 && entries.every(e => healthSelected.has(e.id));
    const label = allSelected ? 'Deselect all' : 'Select all';
    selectAllLabel.textContent = label;
    const selectAllBtn = selectAllLabel.closest('button');
    if (selectAllBtn) selectAllBtn.title = label;
  }

  if (!entries.length) {
    container.innerHTML = `<p class="branch-modal-hint">${query ? 'No matching entries.' : 'No health diary entries yet.'}</p>`;
    return;
  }

  const todayStr = getTodayLocalStr();

  container.innerHTML = entries.map(e => {
    const daysTracked = e.checkInCount || 1;
    const checkedInToday = (e.lastActiveDate || e.date) === todayStr;
    // Every medicine on the entry gets its own full-width row — pill icon +
    // name on the left, that medicine's M/A/E ticks pinned to the right —
    // so 1 medicine and several medicines read the same way. An issue-only
    // entry (no medicines at all) has nothing to weave ticks into and keeps
    // the old generic below-the-fold renderDoseTicks() row instead.
    const medsList = getEntryMedicineList(e);
    return `
    <div class="mgmt-item health-entry health-diary-entry ${healthSelectMode ? 'qty-log-selectable' : ''} ${healthSelected.has(e.id) ? 'qty-log-selected' : ''} ${e.cured ? 'health-entry-cured' : ''}" ${healthSelectMode ? `onclick="toggleHealthEntrySelect('${e.id}')"` : ''}>
            <div class="health-entry-top ${!healthSelectMode ? 'health-entry-top-actions' : ''}">
        ${healthSelectMode ? `<input type="checkbox" class="qty-log-check" ${healthSelected.has(e.id) ? 'checked' : ''} onclick="event.stopPropagation(); toggleHealthEntrySelect('${e.id}')" />` : ''}
        <span class="health-entry-body">
          <span class="health-entry-date">
            <i class="fa-solid fa-calendar-day"></i> ${escHtml(formatHealthDate(e.date))}
            ${!e.cured && daysTracked > 1 ? `<span class="health-entry-day-count">· Day ${daysTracked}</span>` : ''}
          </span>
          <span class="health-entry-issue-row">
            <span class="health-entry-issue">${escHtml(e.issue)}</span>
            ${e.cured ? `<span class="health-entry-cured-badge"><i class="fa-solid fa-circle-check"></i> Cured${daysTracked > 1 ? ` · ${daysTracked}d` : ''}</span>` : ''}
          </span>
          ${medsList.length ? `<span class="health-entry-meds-list">${medsList.map(med => `
            <span class="health-entry-med-row">
              <span class="health-entry-med-name"><i class="fa-solid fa-pills"></i><span class="health-entry-meds-text">${escHtml(med)}</span></span>
              ${renderDoseTicksInline(e, med)}
            </span>`).join('')}</span>` : ''}
          ${e.notes ? `<span class="health-entry-notes"><i class="fa-solid fa-note-sticky"></i><span class="health-entry-notes-text">${escHtml(e.notes)}</span></span>` : ''}
        </span>
        ${!healthSelectMode ? `<div class="mgmt-actions">
          ${!e.cured ? `<button class="mgmt-btn ${checkedInToday ? 'mgmt-btn-checkin-done' : ''}" onclick="checkInHealthEntry('${e.id}')" title="${checkedInToday ? "Checked in today — tap to undo" : 'Still happening today — check in instead of a new entry'}"><i class="fa-solid ${checkedInToday ? 'fa-calendar-check' : 'fa-calendar-plus'}"></i></button>` : ''}
          <button class="mgmt-btn ${e.cured ? 'mgmt-btn-cured-active' : ''}" onclick="toggleHealthEntryCured('${e.id}')" title="${e.cured ? 'Mark as still active' : 'Mark as cured'}"><i class="fa-solid ${e.cured ? 'fa-rotate-left' : 'fa-check'}"></i></button>
          <button class="mgmt-btn" onclick="editHealthEntry('${e.id}')" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button class="mgmt-btn" onclick="deleteHealthEntry('${e.id}')" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>` : ''}
      </div>
      ${!medsList.length ? renderDoseTicks(e) : ''}
    </div>
  `;
  }).join('');
}

// `new Date().toISOString()` is UTC, not the device's local calendar day —
// in IST (UTC+5:30) that means anywhere from midnight to 5:30am, "today"
// per that method is still yesterday, so a Health Diary entry checked in
// yesterday evening (local) would still compare equal to "today" during
// that early-morning window and look already checked in. This builds the
// date string from the local Y/M/D fields instead, so it always matches
// the calendar day the device is actually showing.
function getTodayLocalStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatHealthDate(d) {
  if (!d) return 'No date';
  const dt = new Date(d + 'T00:00:00');
  if (isNaN(dt)) return d;
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Dose-time tracking: which part(s) of the day medicines were taken.
const DOSE_TIME_ORDER = ['morning', 'afternoon', 'evening'];
const DOSE_TIME_ICONS = { morning: 'fa-sun', afternoon: 'fa-cloud-sun', evening: 'fa-moon' };
const DOSE_TIME_LETTER = { morning: 'M', afternoon: 'A', evening: 'E' };

function parseDoseTimes(input) {
  const map = { m: 'morning', a: 'afternoon', e: 'evening' };
  const picked = new Set();
  // Accepts any mix/order/case and any (or no) separators: "M,A,E", "m a e",
  // "M/A/E", "mae" all work — we just pull out every M/A/E letter present.
  (input || '').toUpperCase().replace(/[^MAE]/g, '').split('').forEach(ch => {
    const key = map[ch.toLowerCase()];
    if (key) picked.add(key);
  });
  return DOSE_TIME_ORDER.filter(t => picked.has(t));
}

function doseTimesToLetters(arr) {
  return (arr || []).map(t => DOSE_TIME_LETTER[t]).join(', ');
}

// Which medicines this entry lists, in order — used to give each one its
// own dose-tick row. An issue-only entry (no medicines typed) has none, and
// is represented by the '' key throughout (one generic row).
function getEntryMedicineList(entry) {
  return (entry.medicines || '').split(/[,;]/).map(s => s.trim()).filter(Boolean);
}

// Doses are tracked per calendar day AND per medicine:
// doseLog: { 'YYYY-MM-DD': { [medicineName]: ['morning',...] } }
// so an ongoing entry gets a fresh, empty set of M/A/E ticks per medicine
// each time it's checked in for a new day, and different medicines on the
// same entry no longer share one tick.
// Legacy data falls back transparently: entries from before per-medicine
// tracking existed have doseLog[date] as a flat array (applies to every
// medicine on the entry equally), and entries from before doseLog existed
// at all only have a single flat `doseTimes` array for their one date.
function getDoseTimesForDay(entry, dateStr, medName) {
  const med = medName || '';
  const dayLog = entry.doseLog && typeof entry.doseLog === 'object' ? entry.doseLog[dateStr] : undefined;
  if (Array.isArray(dayLog)) return dayLog; // legacy flat log for this day
  if (dayLog && typeof dayLog === 'object') return dayLog[med] || [];
  if (!entry.doseLog && dateStr === entry.date) return entry.doseTimes || []; // pre-doseLog legacy
  return [];
}
// Every medicine's doses for one day, normalized to { medName: [...] } —
// used where all medicines on an entry need to be summarized together
// (reminders, merge tool, PDF/AI summaries) rather than one at a time.
function getAllDoseTimesForDay(entry, dateStr) {
  const meds = getEntryMedicineList(entry);
  const rows = meds.length ? meds : [''];
  const dayLog = entry.doseLog && typeof entry.doseLog === 'object' ? entry.doseLog[dateStr] : undefined;
  if (Array.isArray(dayLog)) {
    const out = {};
    rows.forEach(m => { out[m] = dayLog; });
    return out;
  }
  if (dayLog && typeof dayLog === 'object') return dayLog;
  if (!entry.doseLog && dateStr === entry.date && entry.doseTimes && entry.doseTimes.length) {
    const out = {};
    rows.forEach(m => { out[m] = entry.doseTimes; });
    return out;
  }
  return {};
}
function setDoseTimesForDay(entry, dateStr, medName, times) {
  const med = medName || '';
  if (!entry.doseLog || typeof entry.doseLog !== 'object') {
    entry.doseLog = {};
    if (entry.doseTimes && entry.doseTimes.length) entry.doseLog[entry.date] = entry.doseTimes;
    delete entry.doseTimes;
  }
  let dayLog = entry.doseLog[dateStr];
  if (Array.isArray(dayLog)) {
    // First per-medicine edit on a day that still has the old flat log —
    // carry those ticks forward onto every medicine so nothing already
    // logged silently disappears.
    const migrated = {};
    const meds = getEntryMedicineList(entry);
    (meds.length ? meds : ['']).forEach(m => { migrated[m] = dayLog.slice(); });
    dayLog = migrated;
  }
  dayLog = (dayLog && typeof dayLog === 'object') ? dayLog : {};
  if (times && times.length) dayLog[med] = times; else delete dayLog[med];
  const hasAny = Object.keys(dayLog).some(k => dayLog[k] && dayLog[k].length);
  if (hasAny) entry.doseLog[dateStr] = dayLog; else delete entry.doseLog[dateStr];
}
// Every day this entry has dose data for, most recent first.
function allDoseDays(entry) {
  if (entry.doseLog && typeof entry.doseLog === 'object') {
    return Object.keys(entry.doseLog).filter(d => {
      const v = entry.doseLog[d];
      if (Array.isArray(v)) return v.length > 0;
      if (v && typeof v === 'object') return Object.values(v).some(arr => arr && arr.length);
      return false;
    }).sort().reverse();
  }
  return (entry.doseTimes && entry.doseTimes.length) ? [entry.date] : [];
}
// One day's ticks as text, broken out per medicine when there's more than
// one ("Paracetamol: M, E; Vitamin C: M") or just the plain letters for a
// single medicine / issue-only entry ("M, E").
function doseTimesToLettersForDay(entry, dateStr) {
  const dayMeds = getAllDoseTimesForDay(entry, dateStr);
  const meds = Object.keys(dayMeds).filter(m => dayMeds[m] && dayMeds[m].length);
  if (!meds.length) return '';
  if (meds.length === 1) return doseTimesToLetters(dayMeds[meds[0]]);
  return meds.map(m => `${m || 'General'}: ${doseTimesToLetters(dayMeds[m])}`).join('; ');
}
// Compact text summary across all logged days — a single day just shows its
// letters, a multi-day entry breaks it out per date so history isn't
// silently collapsed into one ambiguous list.
function doseSummaryText(entry) {
  const days = allDoseDays(entry);
  if (!days.length) return '';
  if (days.length === 1) return doseTimesToLettersForDay(entry, days[0]);
  return days.map(d => `${formatHealthDate(d)}: ${doseTimesToLettersForDay(entry, d)}`).join('; ');
}

// Shared by the below-the-fold row (renderDoseTicks) and the inline,
// woven-into-the-medicine-line version (renderDoseTicksInline) so both
// stay in sync.
function buildDoseTicksHtml(entry, med, activeDay) {
  const set = new Set(getDoseTimesForDay(entry, activeDay, med));
  return DOSE_TIME_ORDER.map(t => `
    <button type="button" class="dose-tick ${set.has(t) ? 'dose-tick-active' : ''}" title="${t.charAt(0).toUpperCase()}${t.slice(1)}${med ? ` — ${escHtml(med)}` : ''}${activeDay !== entry.date ? ` (${formatHealthDate(activeDay)})` : ''}" onclick="event.stopPropagation(); toggleDoseTime('${entry.id}','${t}','${activeDay}', decodeURIComponent('${encodeURIComponent(med)}'))">
      <i class="fa-solid ${DOSE_TIME_ICONS[t]}"></i>
    </button>`).join('');
}

function renderDoseTicks(entry) {
  const activeDay = entry.lastActiveDate || entry.date;
  const meds = getEntryMedicineList(entry);
  const rows = meds.length ? meds : [''];

  if (rows.length <= 1) {
    // No medicine text to weave the ticks into (issue-only entry) — keep
    // them as their own row, right-aligned at the bottom of the card.
    return `<span class="health-dose-row">${buildDoseTicksHtml(entry, rows[0], activeDay)}</span>`;
  }
  // Multiple medicines on one entry — each gets its own labeled row so a
  // tick means "this medicine, this slot", not every medicine on the entry
  // at once. Flows in normal layout below the card's content rather than
  // the single-row's absolute-positioned corner spot, since several stacked
  // rows would otherwise overlap the text above them.
  return `<div class="health-dose-meds">${rows.map(med => `
    <div class="health-dose-med-row">
      <span class="health-dose-med-label">${escHtml(med)}</span>
      <span class="health-dose-row">${buildDoseTicksHtml(entry, med, activeDay)}</span>
    </div>`).join('')}</div>`;
}

// Single-medicine entries: the ticks live on the same line as the name
// (inside .health-entry-meds-line) so the name wraps around them instead
// of leaving blank space above a separate row. flex-shrink:0 + the parent
// line's flex-end alignment keep them pinned to the bottom-right corner of
// that line no matter how many lines the name wraps onto.
function renderDoseTicksInline(entry, med) {
  const activeDay = entry.lastActiveDate || entry.date;
  return `<span class="health-dose-row-inline">${buildDoseTicksHtml(entry, med, activeDay)}</span>`;
}

function toggleDoseTime(id, time, dateStr, medName) {
  const entry = healthDiary.find(e => e.id === id);
  if (!entry) return;
  const day = dateStr || entry.lastActiveDate || entry.date;
  const med = medName || '';
  const current = new Set(getDoseTimesForDay(entry, day, med));
  if (current.has(time)) current.delete(time); else current.add(time);
  setDoseTimesForDay(entry, day, med, DOSE_TIME_ORDER.filter(t => current.has(t)));
  saveData();
  renderHealthDiaryList();
}

// Marking a problem as cured tells the health score, recommendations, and
// assistant that it's resolved — it stops counting against the score and
// stops reading like an ongoing issue in the AI-personalized advice.
function toggleHealthEntryCured(id) {
  const entry = healthDiary.find(e => e.id === id);
  if (!entry) return;
  entry.cured = !entry.cured;
  entry.curedAt = entry.cured ? Date.now() : null;
  saveData();
  renderHealthDiaryList();
  showToast(entry.cured ? `Marked "${entry.issue}" as cured ✓` : `Marked "${entry.issue}" as active again`, 'success');
}

// The set of days this entry has been checked in on, oldest first. Kept as
// real dates (not just a count) so an accidental tap — or a genuine "actually
// it's fine now" — can be undone precisely instead of just guessing back one.
// Falls back to reconstructing from date/lastActiveDate for entries created
// before this existed.
function getCheckInDates(entry) {
  if (Array.isArray(entry.checkInDates) && entry.checkInDates.length) {
    return entry.checkInDates.slice().sort();
  }
  const set = new Set([entry.date]);
  if (entry.lastActiveDate) set.add(entry.lastActiveDate);
  return Array.from(set).sort();
}

// "Still happening today" check-in for an ongoing issue — bumps this SAME
// entry's last-active date and day count instead of creating a duplicate
// entry per day. Keeps the diary clean, and lets the score/AI recommendations
// treat it as one persisting issue with a duration rather than a fresh
// problem appearing daily (which used to tank the score unfairly).
// Tapping it again on a day already checked in undoes that day's check-in.
function checkInHealthEntry(id) {
  const entry = healthDiary.find(e => e.id === id);
  if (!entry || entry.cured) return;
  const todayStr = getTodayLocalStr();
  const dates = getCheckInDates(entry);
  const todayIdx = dates.indexOf(todayStr);

  if (todayIdx !== -1) {
    // Already checked in today — tapping again undoes it, unless it's the
    // entry's only/starting date (that's what Delete is for).
    if (dates.length === 1) {
      showToast("This is the entry's starting date — delete the entry to remove it.", 'info');
      return;
    }
    dates.splice(todayIdx, 1);
    if (entry.doseLog) delete entry.doseLog[todayStr]; // no longer a tracked day, drop its dose data too
    entry.checkInDates = dates;
    entry.lastActiveDate = dates[dates.length - 1];
    entry.checkInCount = dates.length;
    saveData();
    renderHealthDiaryList();
    showToast(`Undid today's check-in for "${entry.issue}" — Day ${entry.checkInCount}`, 'info');
    return;
  }

  dates.push(todayStr);
  dates.sort();
  entry.checkInDates = dates;
  entry.lastActiveDate = todayStr;
  entry.checkInCount = dates.length;
  saveData();
  renderHealthDiaryList();
  showToast(`"${entry.issue}" checked in — Day ${entry.checkInCount}`, 'success');
}

// ── Merge duplicate entries ─────────────────────────────────
// Catches the "logged the same thing again every day before check-ins
// existed" pattern: groups this owner's not-cured entries by matching issue
// text, then clusters same-text entries that sit within MAX_GAP_DAYS of each
// other (so an unrelated pimple 3 months later isn't wrongly folded in).
// Each qualifying cluster can be collapsed into one entry with the union of
// every date logged, merged per-day dose history, and deduped medicines.
const MERGE_MAX_GAP_DAYS = 14;

function findHealthEntryMergeGroups(ownerKey) {
  const byIssue = {};
  healthDiary
    .filter(e => e.owner === ownerKey && !e.cured)
    .forEach(e => {
      const key = (e.issue || '').toLowerCase().trim();
      if (!key) return;
      (byIssue[key] = byIssue[key] || []).push(e);
    });

  const groups = [];
  Object.values(byIssue).forEach(list => {
    if (list.length < 2) return;
    const sorted = list.slice().sort((a, b) => (a.date < b.date ? -1 : 1));
    let cluster = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const prevTime = new Date(cluster[cluster.length - 1].date + 'T00:00:00').getTime();
      const curTime = new Date(sorted[i].date + 'T00:00:00').getTime();
      const gapDays = (curTime - prevTime) / (24 * 60 * 60 * 1000);
      if (gapDays <= MERGE_MAX_GAP_DAYS) {
        cluster.push(sorted[i]);
      } else {
        if (cluster.length >= 2) groups.push(cluster);
        cluster = [sorted[i]];
      }
    }
    if (cluster.length >= 2) groups.push(cluster);
  });
  return groups;
}

async function mergeDuplicateHealthEntries() {
  if (!currentHealthOwner) { showToast('Select an owner first.', 'error'); return; }
  const groups = findHealthEntryMergeGroups(currentHealthOwner);
  if (!groups.length) {
    showToast('No duplicate entries found to merge for this owner.', 'info');
    return;
  }

  const totalDupes = groups.reduce((sum, g) => sum + g.length - 1, 0);
  const preview = groups.map(g => {
    const sorted = g.slice().sort((a, b) => (a.date < b.date ? -1 : 1));
    return `• "${sorted[0].issue}" — ${sorted.length} entries (${sorted.map(e => formatHealthDate(e.date)).join(', ')})`;
  }).join('\n');

  const ok = await customConfirm(
    `Found ${groups.length} group${groups.length > 1 ? 's' : ''} to merge:\n\n${preview}\n\n` +
    `Each group becomes one entry (earliest date kept, correct Day count) with dose history and medicines combined. ` +
    `${totalDupes} duplicate ${totalDupes > 1 ? 'entries' : 'entry'} will be deleted — this can't be undone. Merge now?`,
    { title: 'Merge Duplicate Entries', danger: true, okLabel: 'Merge' }
  );
  if (!ok) return;

  groups.forEach(group => {
    const sorted = group.slice().sort((a, b) => (a.date < b.date ? -1 : 1));
    const base = sorted[0];
    const rest = sorted.slice(1);

    // Union of every date logged or checked-in across the whole group.
    const dateSet = new Set();
    sorted.forEach(e => getCheckInDates(e).forEach(d => dateSet.add(d)));
    const mergedDates = Array.from(dateSet).sort();

    // Merge each entry's dose history onto its own specific date, per medicine.
    const mergedDoseLog = {};
    sorted.forEach(e => {
      getCheckInDates(e).forEach(d => {
        const dayMeds = getAllDoseTimesForDay(e, d);
        Object.keys(dayMeds).forEach(med => {
          const times = dayMeds[med];
          if (!times || !times.length) return;
          if (!mergedDoseLog[d]) mergedDoseLog[d] = {};
          mergedDoseLog[d][med] = times;
        });
      });
    });

    // Dedupe medicine mentions across the group, preserving first-seen order.
    const mergedMeds = [];
    sorted.forEach(e => {
      (e.medicines || '').split(/[,;]/).map(s => s.trim()).filter(Boolean).forEach(m => {
        if (!mergedMeds.some(x => x.toLowerCase() === m.toLowerCase())) mergedMeds.push(m);
      });
    });

    base.checkInDates = mergedDates;
    base.checkInCount = mergedDates.length;
    base.lastActiveDate = mergedDates[mergedDates.length - 1];
    base.doseLog = mergedDoseLog;
    delete base.doseTimes;
    base.medicines = mergedMeds.join(', ');

    const restIds = new Set(rest.map(e => e.id));
    healthDiary = healthDiary.filter(e => !restIds.has(e.id));
  });

  saveData();
  renderHealthDiaryList();
  showToast(`Merged ${groups.length} group${groups.length > 1 ? 's' : ''} — removed ${totalDupes} duplicate ${totalDupes > 1 ? 'entries' : 'entry'}.`, 'success');
}

async function promptAddHealthEntry() {
  if (!currentHealthOwner) { showToast('Add an owner first via Manage.', 'error'); return; }
  const today = getTodayLocalStr();
  const result = await openHealthEntryForm({ title: 'Add Health Diary Entry', date: today });
  if (!result) return;

  const entryDate = result.date || today;
  const entry = {
    id: 'h' + Date.now(),
    owner: currentHealthOwner,
    date: entryDate,
    issue: result.issue,
    medicines: result.meds,
    notes: result.notes || '',
    doseLog: {},
    cured: false,
    lastActiveDate: entryDate, // bumped by "check in" instead of creating a new entry each day
    checkInDates: [entryDate],
    checkInCount: 1,
    createdAt: Date.now()
  };
  Object.keys(result.dosesByMed || {}).forEach(med => {
    setDoseTimesForDay(entry, entryDate, med, result.dosesByMed[med]);
  });
  healthDiary.push(entry);
  saveData();
  renderHealthDiaryList();
  showToast('Health diary entry added.', 'success');
}

async function editHealthEntry(id) {
  const entry = healthDiary.find(e => e.id === id);
  if (!entry) return;

  const activeDay = entry.lastActiveDate || entry.date;
  const meds = getEntryMedicineList(entry);
  const rows = meds.length ? meds : [''];
  const dosesByMed = {};
  rows.forEach(med => { dosesByMed[med] = getDoseTimesForDay(entry, activeDay, med); });

  const result = await openHealthEntryForm({
    title: 'Edit Health Diary Entry',
    date: entry.date,
    issue: entry.issue,
    meds: entry.medicines || '',
    notes: entry.notes || '',
    doseLabel: `Doses taken on ${formatHealthDate(activeDay)}`,
    dosesByMed
  });
  if (!result) return;

  entry.date = result.date || entry.date;
  entry.issue = result.issue;
  entry.medicines = result.meds;
  entry.notes = result.notes || '';
  // Replace this day's ticks wholesale with what the form now says — handles
  // a medicine being renamed/removed cleanly instead of leaving an orphaned
  // entry behind in doseLog under its old name.
  if (entry.doseLog) delete entry.doseLog[activeDay];
  Object.keys(result.dosesByMed || {}).forEach(med => {
    setDoseTimesForDay(entry, activeDay, med, result.dosesByMed[med]);
  });
  saveData();
  renderHealthDiaryList();
  showToast('Health diary entry updated.', 'success');
}

let healthSelectMode = false;
let healthSelected = new Set();

function toggleHealthSelectMode() {
  healthSelectMode = !healthSelectMode;
  healthSelected.clear();
  renderHealthDiaryList();
  const btn = document.getElementById('healthSelectBtn');
  const bar = document.getElementById('healthSelectBar');
  if (btn) btn.textContent = healthSelectMode ? 'Cancel' : 'Select';
  if (bar) bar.classList.toggle('hidden', !healthSelectMode);
}

function toggleHealthEntrySelect(id) {
  if (healthSelected.has(id)) healthSelected.delete(id);
  else healthSelected.add(id);
  renderHealthDiaryList();
}

// Selects/deselects everything currently visible — toggles to "deselect
// all" once everything visible is already selected.
function toggleHealthSelectAll() {
  const query = (document.getElementById('healthSearchInput')?.value || '').toLowerCase().trim();
  const visible = getFilteredHealthEntries(query);
  if (!visible.length) return;
  const allSelected = visible.every(e => healthSelected.has(e.id));
  visible.forEach(e => allSelected ? healthSelected.delete(e.id) : healthSelected.add(e.id));
  renderHealthDiaryList();
}

async function deleteSelectedHealthEntries() {
  if (!healthSelected.size) { showToast('No entries selected.', 'error'); return; }
  const count = healthSelected.size;
  if (!(await customConfirm(`Delete ${count} selected health diary entr${count > 1 ? 'ies' : 'y'}?`, { title: 'Delete Entries', danger: true }))) return;
  pushUndo(`Deleted ${count} health diary entr${count > 1 ? 'ies' : 'y'}`);
  healthDiary = healthDiary.filter(e => !healthSelected.has(e.id));
  saveData();
  healthSelectMode = false;
  healthSelected.clear();
  const btn = document.getElementById('healthSelectBtn');
  const bar = document.getElementById('healthSelectBar');
  if (btn) btn.textContent = 'Select';
  if (bar) bar.classList.add('hidden');
  renderHealthDiaryList();
  showUndoToast(`Deleted ${count} entr${count > 1 ? 'ies' : 'y'} — tap Undo within 6s`, 'fa-trash');
}

async function deleteHealthEntry(id) {
  const entry = healthDiary.find(e => e.id === id);
  if (!entry) return;
  if (!(await customConfirm('Delete this health diary entry?', { title: 'Delete Entry', danger: true }))) return;
  pushUndo('Deleted health diary entry');
  healthDiary = healthDiary.filter(e => e.id !== id);
  saveData();
  renderHealthDiaryList();
  showUndoToast('Health diary entry deleted — tap Undo within 6s', 'fa-trash');
}

function renderBranchList() {
  const container = document.getElementById('branchListContainer');
  if (!container) return;
  container.innerHTML = branchOrder.map(id => {
    const b = branches[id];
    if (!b) return '';
    const isActive  = id === activeBranchId;
    const isDefault = id === defaultBranchId;
    return `
      <div class="mgmt-item branch-item ${isActive ? 'branch-item-active' : ''}" onclick="switchBranch('${id}')" title="Switch to this branch">
        <span class="branch-item-name">
          <i class="fa-solid fa-house"></i> ${escHtml(b.name)}
          ${isActive ? '<span class="branch-badge branch-badge-current">Current</span>' : ''}
          ${isDefault ? '<span class="branch-badge branch-badge-default"><i class="fa-solid fa-star"></i> Default</span>' : ''}
        </span>
        <div class="mgmt-actions">
          ${!isDefault ? `<button class="mgmt-btn" onclick="event.stopPropagation(); setDefaultBranch('${id}')" title="Set as default (opens on refresh)"><i class="fa-regular fa-star"></i></button>` : ''}
          <button class="mgmt-btn" onclick="event.stopPropagation(); promptRenameBranch('${id}')" title="Rename"><i class="fa-solid fa-pen"></i></button>
          <button class="mgmt-btn" onclick="event.stopPropagation(); deleteBranch('${id}')" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>`;
  }).join('');
}

function switchBranch(id) {
  if (!branches[id] || id === activeBranchId) { closeBranchModal(); return; }
  // Make sure nothing from the branch we're leaving is lost in memory.
  saveData();
  // A pending undo snapshot belongs to the branch we're leaving — committing
  // it after switching would silently overwrite the new branch's data.
  _undoStack = null;
  clearTimeout(_undoTimer);
  hideUndoToast();
  activeBranchId = id;
  loadActiveBranchIntoState();
  closeBranchModal();
  showToast(`Switched to "${branches[id].name}"`, 'info');
}

async function promptAddBranch() {
  const name = await customPrompt("Name this branch (e.g. a family member's house):", '', { title: 'Add Branch' });
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) return;

  const id = slugifyBranchId(trimmed);
  // Brand-new branch: blank medicine list, sensible fresh defaults for the
  // rest so the Add Medicine form is immediately usable without importing
  // anything from other branches.
  branches[id] = {
    name: trimmed,
    medicines: [],
    categories: DEFAULT_CATEGORIES.slice(),
    forms: DEFAULT_FORMS.slice(),
    owners: [{ key: 'shared', label: '👨‍👩‍👧 Family — Shared by All', short: '👨‍👩‍👧 Family' }],
    types: DEFAULT_TYPES.slice(),
    healthDiary: [],
    ownerProfiles: {},
    quantityLog: [],
    devices: []
  };
  branchOrder.push(id);
  saveAllBranches();
  renderBranchList();
  showToast(`Branch "${trimmed}" created.`, 'success');
}

async function promptRenameBranch(id) {
  const b = branches[id];
  if (!b) return;
  const name = await customPrompt('Rename branch:', b.name, { title: 'Rename Branch' });
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) { showToast('Name cannot be empty.', 'error'); return; }
  b.name = trimmed;
  saveAllBranches();
  renderBranchList();
  if (id === activeBranchId) updateMenuBranchLabel();
  showToast('Branch renamed.', 'success');
}

function setDefaultBranch(id) {
  if (!branches[id]) return;
  defaultBranchId = id;
  saveAllBranches();
  renderBranchList();
  showToast(`"${branches[id].name}" will now open by default on refresh.`, 'success');
}

async function deleteBranch(id) {
  const b = branches[id];
  if (!b) return;
  if (branchOrder.length <= 1) { showToast('At least one branch must remain.', 'error'); return; }
  const count = (b.medicines || []).length;
  const warning = count
    ? `Delete branch "${b.name}"? This will permanently delete all ${count} medicine${count === 1 ? '' : 's'} in it. This cannot be undone.`
    : `Delete branch "${b.name}"?`;
  if (!(await customConfirm(warning, { title: 'Delete Branch', danger: true }))) return;

  delete branches[id];
  branchOrder = branchOrder.filter(x => x !== id);
  if (defaultBranchId === id) defaultBranchId = branchOrder[0];

  if (activeBranchId === id) {
    _undoStack = null;
    clearTimeout(_undoTimer);
    hideUndoToast();
    activeBranchId = defaultBranchId;
    loadActiveBranchIntoState();
  }
  saveAllBranches();
  renderBranchList();
  showToast('Branch deleted.', 'info');
}

// ── Stats ─────────────────────────────────────────────────
function updateStats() {
  document.getElementById('statTotal').textContent    = medicines.length;
  document.getElementById('statLow').textContent      = medicines.filter(m => effectiveLowStock(m)).length;
  document.getElementById('statExpiring').textContent = medicines.filter(m => isExpiringSoonMed(m.expiryDate) && !isExpiredMed(m.expiryDate)).length;
  document.getElementById('statExpired').textContent  = medicines.filter(m => isExpiredMed(m.expiryDate)).length;
}

// ── Helpers ───────────────────────────────────────────────
function isExpiredMed(d) { return d ? new Date(d) < new Date() : false; }
function isExpiringSoonMed(d) {
  if (!d) return false;
  const dt = new Date(d), now = new Date(), six = new Date();
  six.setMonth(six.getMonth() + 6);
  return dt >= now && dt <= six;
}
function formatExpiry(d) {
  if (!d) return 'Expiry Not Available';
  const dt = new Date(d);
  return isExpiredMed(d)
    ? `Expired ${dt.toLocaleDateString('en-IN',{month:'short',year:'numeric'})}`
    : `Exp: ${dt.toLocaleDateString('en-IN',{month:'short',year:'numeric'})}`;
}
function ownerLabel(o) {
  const cfg = customOwners.find(x => x.key === o);
  return cfg ? cfg.short : o;
}
function ownerRaw(o) {
  const cfg = customOwners.find(x => x.key === o);
  return cfg ? cfg.label : o;
}
// Derives the compact "short" display (used in chips/dropdowns) from a full,
// user-edited owner label like "👨‍👩‍👧 Family — Shared by All" or "Mumma's Medicines".
function deriveOwnerShort(label) {
  if (label.includes(' — ')) return label.split(' — ')[0].trim();
  if (label.endsWith("'s Medicines")) return label.slice(0, -("'s Medicines".length)).trim();
  return label.trim();
}
function escHtml(s)    { return (s || '').toString().replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function logQuantityChange(action, medName, detail) {
  quantityLog.push({ id: 'q' + Date.now() + Math.random().toString(36).slice(2,6), ts: Date.now(), action, medName, detail: detail || '' });
  const sixMonthsAgo = Date.now() - (183 * 24 * 60 * 60 * 1000);
  quantityLog = quantityLog.filter(e => e.ts >= sixMonthsAgo);
}

// Some category/form names have a user-typed emoji baked into the start of
// the string (e.g. "🍎 Skin Care"). Emoji sort before/after letters by
// codepoint, which breaks plain A-Z ordering — so sort by the text with any
// leading emoji/symbols stripped, not the raw string.
function sortKey(s) { return (s || '').toString().replace(/^[^\p{L}\p{N}]+/u, '').trim().toLowerCase(); }

function formatTypeLabel(t) {
  if (!t) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}
function typeBadgeClass(type) {
  const known = ['homeopathic', 'allopathic', 'ayurvedic'];
  if (known.includes(type)) return `badge-${type}`;
  // Custom types (e.g. "First Aid/Medical Supplies") may contain spaces/slashes
  // which break unquoted class names — slugify for a valid class.
  const slug = String(type).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `badge-type-custom badge-${slug}`;
}
// Deterministic "random" color per custom type name, so each new type reads
// distinctly instead of all sharing one flat gray. Built-in types are untouched.
const CUSTOM_BADGE_PALETTE = [
  { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' }, // blue
  { bg: '#FDF2F8', color: '#BE185D', border: '#FBCFE8' }, // pink
  { bg: '#FFF7ED', color: '#C2410C', border: '#FED7AA' }, // orange
  { bg: '#FEFCE8', color: '#854D0E', border: '#FEF08A' }, // yellow
  { bg: '#EEF2FF', color: '#4338CA', border: '#C7D2FE' }, // indigo
  { bg: '#FFF1F2', color: '#BE123C', border: '#FECDD3' }, // rose
  { bg: '#ECFEFF', color: '#0E7490', border: '#A5F3FC' }, // cyan
  { bg: '#F7FEE7', color: '#3F6212', border: '#D9F99D' }, // lime
];
function typeBadgeStyle(type) {
  const known = ['homeopathic', 'allopathic', 'ayurvedic'];
  if (known.includes(type)) return '';
  let hash = 0;
  const s = String(type);
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0;
  const c = CUSTOM_BADGE_PALETTE[Math.abs(hash) % CUSTOM_BADGE_PALETTE.length];
  return ` style="background:${c.bg};color:${c.color};border:1px solid ${c.border};"`;
}
function getCategoryIcon(cat) {
  const m = {'Fever, Cold & Cough Care':'🌡️','Mouth Ulcer Care':'🦷','Pain Relief & Injury Care':'🤕','Digestion, Gut Health & Hydration':'🤢','Allergies & Infections':'🛡️',"Uterus & Women's Health":'🩺','Eye Care':'👁️','Jaw Pain Care':'🦴','Hair & Nail Health':'💇‍♀️','Cold & Cough Care':'🌡️','Gut & Appetite Care':'🤢','Hair Care':'💇‍♂️','Debility & Wellness':'💪'};
  // No default folder icon — if the category isn't a known preset, assume any
  // emoji the user typed is already part of the name itself.
  return m[cat] ? m[cat] + ' ' : '';
}
function getFormIcon(form) {
  if (!form) return '💊 ';
  const f = form.toLowerCase();
  if (f.includes('drop')) return '💧 ';
  if (f.includes('tablet')||f.includes('chewy')||f.includes('candy')||f.includes('lozenge')) return '🔵 ';
  if (f.includes('cream')||f.includes('ointment')||f.includes('gel')) return '🧴 ';
  if (f.includes('tonic')) return '🍶 ';
  if (f.includes('bandage')) return '🩹 ';
  if (f.includes('pouch')) return '🧃 ';
  if (f.includes('oil')) return '🫙 ';
  // No keyword match — fall through to splitFormIcon's emoji extraction / fallback.
  return '';
}

// Separates a form label into {icon, text}. If the stored name already has
// an emoji typed at the start (custom forms), that emoji becomes the icon
// and is stripped from the text so it isn't shown twice. Otherwise falls
// back to the keyword-matched icon above, or a generic pill if neither
// applies — so every form (present or future) always shows an icon
// consistently in every spot on the card, dropdown, and manage list.
function splitFormIcon(form) {
  form = form || '';
  const m = form.match(/^(\p{Extended_Pictographic}(?:\uFE0F|\u200d\p{Extended_Pictographic})*)\s*/u);
  if (m) return { icon: m[1] + ' ', text: form.slice(m[0].length) };
  const kw = getFormIcon(form);
  return { icon: kw || '💊 ', text: form };
}

// ── Toast ─────────────────────────────────────────────────
let _toastTimer = null;
function showToast(msg, type='success') {
  const t = document.getElementById('toast');
  const msgEl = document.getElementById('toastMsg');
  const iconEl = document.getElementById('toastIcon');
  const cleanMsg = msg.replace(/\s*✓\s*$/, '');
  if (msgEl) msgEl.textContent = cleanMsg;
  const icons = { success: 'fa-check', error: 'fa-triangle-exclamation', info: 'fa-circle-info' };
  if (iconEl) iconEl.className = `fa-solid ${icons[type] || icons.success}`;
  t.className = `toast toast-${type} show`;
  // Without clearing the prior timer, a toast shown moments before this one
  // could still have its own "hide after 4s" timeout pending — it would fire
  // on schedule and yank `show` off THIS toast early, sometimes almost
  // immediately. Clearing it means every toast always gets its own full 4s.
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}

// ── Undo System ───────────────────────────────────────────
let _undoStack = null;   // { snapshot: {medicines,categories,forms,owners}, msg }
let _undoTimer = null;
const UNDO_DELAY = 6000; // 6 seconds to undo

function pushUndo(msg) {
  // Save a deep clone of current state BEFORE the action is committed
  _undoStack = {
    msg,
    snapshot: JSON.parse(JSON.stringify({
      medicines,
      categories: customCategories,
      forms: customForms,
      owners: customOwners,
      types: customTypes,
      healthDiary,
      ownerProfiles,
      devices
    }))
  };
}

let _undoCountdownInterval = null;

function showUndoToast(msg, iconClass = 'fa-pen') {
  const toast = document.getElementById('undoToast');
  const msgEl = document.getElementById('undoToastMsg');
  const iconEl = document.getElementById('undoToastIcon');
  const cdEl  = document.getElementById('undoCountdown');
  // Strip old "within Xs" suffix so msg stays clean
  const cleanMsg = msg.replace(/\s*—?\s*tap Undo within \ds/i, '');
  if (msgEl) msgEl.textContent = cleanMsg;
  if (iconEl) iconEl.className = `fa-solid ${iconClass}`;
  toast.classList.remove('hidden');
  toast.classList.add('show');

  // Clear any existing timers
  clearTimeout(_undoTimer);
  clearInterval(_undoCountdownInterval);

  let remaining = Math.round(UNDO_DELAY / 1000);
  if (cdEl) cdEl.textContent = remaining;

  _undoCountdownInterval = setInterval(() => {
    remaining--;
    if (cdEl) cdEl.textContent = remaining > 0 ? remaining : '';
    if (remaining <= 0) clearInterval(_undoCountdownInterval);
  }, 1000);

  _undoTimer = setTimeout(() => {
    _undoStack = null;
    clearInterval(_undoCountdownInterval);
    hideUndoToast();
  }, UNDO_DELAY);
}

function hideUndoToast() {
  const toast = document.getElementById('undoToast');
  toast.classList.remove('show');
  clearInterval(_undoCountdownInterval);
  setTimeout(() => toast.classList.add('hidden'), 400);
}

function commitUndo() {
  if (_qtyLogUndoData) {
    quantityLog = quantityLog.concat(_qtyLogUndoData).sort((a, b) => a.ts - b.ts);
    _qtyLogUndoData = null;
    clearTimeout(_undoTimer);
    clearInterval(_undoCountdownInterval);
    hideUndoToast();
    saveData();
    renderQuantityLogList();
    return;
  }
  if (!_undoStack) return;
  const s = _undoStack.snapshot;
  medicines        = s.medicines;
  customCategories = s.categories;
  customForms      = s.forms;
  customOwners     = s.owners;
  customTypes      = s.types || customTypes;
  healthDiary      = s.healthDiary || healthDiary;
  ownerProfiles    = s.ownerProfiles || ownerProfiles;
  devices          = s.devices || devices;
  _undoStack = null;
  clearTimeout(_undoTimer);
  clearInterval(_undoCountdownInterval);
  hideUndoToast();
  saveData();
  populateAllDropdowns();
  renderOwnerNavChips();
  renderAll();
  const healthModal = document.getElementById('healthDiaryModal');
  if (healthModal && !healthModal.classList.contains('hidden')) renderHealthDiaryList();
  const profileModal = document.getElementById('ownerProfileModal');
  if (profileModal && !profileModal.classList.contains('hidden')) renderOwnerProfileContent();
  const devicesModal = document.getElementById('devicesModal');
  if (devicesModal && !devicesModal.classList.contains('hidden')) renderDevicesList();
  renderOwnerHealthCarousel();
  showToast('Undone ✓', 'success');
}

// ── Bulk Mode ─────────────────────────────────────────────
let bulkMode = false;
let bulkSelected = new Set();

function exitBulkMode() {
  if (!bulkMode) return;
  bulkMode = false;
  bulkSelected.clear();
  document.body.classList.remove('bulk-mode');
  document.getElementById('bulkActionBar').classList.add('hidden');
  document.documentElement.style.removeProperty('--bulk-bar-h');
  const legacyBtn = document.getElementById('bulkToggleBtn');
  if (legacyBtn) legacyBtn.classList.remove('active');
  updateMenuBulkLabel();
}

function toggleBulkMode() {
  if (bulkMode) { exitBulkMode(); renderAll(); return; }
  bulkMode = true;
  bulkSelected.clear();
  document.body.classList.add('bulk-mode');
  document.getElementById('bulkActionBar').classList.remove('hidden');
  const legacyBtn = document.getElementById('bulkToggleBtn');
  if (legacyBtn) legacyBtn.classList.add('active');
  populateBulkDropdowns();
  updateBulkCount();
  updateMenuBulkLabel();
  closeAppMenu();
  renderAll();
  updateBulkBarHeightVar();
}

// Keeps the share/go-top buttons floating just above the bulk bar, whatever
// its actual rendered height is (it varies between 1-row desktop and
// 2-row mobile layouts).
function updateBulkBarHeightVar() {
  requestAnimationFrame(() => {
    const bar = document.getElementById('bulkActionBar');
    if (bar && !bar.classList.contains('hidden')) {
      document.documentElement.style.setProperty('--bulk-bar-h', bar.offsetHeight + 'px');
    }
  });
}
window.addEventListener('resize', () => { if (bulkMode) updateBulkBarHeightVar(); });

function populateBulkDropdowns() {
  const ownerSel = document.getElementById('bulkOwnerSel');
  const catSel   = document.getElementById('bulkCatSel');
  const prevOwner = ownerSel.value;
  const prevCat   = catSel.value;
  ownerSel.innerHTML = '<option value="">Change Owner</option>' +
    customOwners.map(o => `<option value="${escHtml(o.key)}">${escHtml(o.short)}</option>`).join('');
  const sortedCategories = customCategories.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  catSel.innerHTML = '<option value="">Change Category…</option>' +
    sortedCategories.map(c => `<option value="${escHtml(c)}">${getCategoryIcon(c)}${escHtml(c)}</option>`).join('');
  if (prevOwner && customOwners.some(o => o.key === prevOwner)) ownerSel.value = prevOwner;
  if (prevCat && customCategories.includes(prevCat)) catSel.value = prevCat;
  ownerSel.onchange = () => { if (ownerSel.value) bulkChangeOwner(ownerSel.value); ownerSel.value=''; };
  catSel.onchange   = () => { if (catSel.value)   bulkChangeCategory(catSel.value); catSel.value=''; };
}

// Clicking anywhere on a card in bulk mode toggles selection, except on
// controls that must keep working independently: quantity buttons
// (finish/-/+), edit/delete, and the checkbox itself (which already
// toggles selection via its own onclick — avoid double-firing).
function handleCardBulkClick(e, id) {
  if (!bulkMode) return;
  if (e.target.closest('.qty-btn, .btn-icon, .card-bulk-check, .card-image-wrap')) return;
  toggleBulkSelect(id);
}

function toggleBulkSelect(id) {
  if (bulkSelected.has(id)) bulkSelected.delete(id);
  else bulkSelected.add(id);
  updateBulkCount();
  const card = document.getElementById('med-' + id);
  if (card) {
    card.classList.toggle('bulk-selected', bulkSelected.has(id));
    const cb = card.querySelector('.card-bulk-check');
    if (cb) cb.checked = bulkSelected.has(id);
  }
  // Manually deselecting the last remaining item exits selection mode —
  // "Deselect All" stays in bulk mode on purpose, since that's more often
  // used to reset a selection mid-workflow than to abandon it.
  if (bulkMode && bulkSelected.size === 0) {
    exitBulkMode();
    renderAll();
  }
}

function updateBulkCount() {
  document.getElementById('bulkCount').textContent = `${bulkSelected.size} selected`;
}

function bulkSelectAll() {
  const visible = [...document.querySelectorAll('.medicine-card[data-id]')];
  visible.forEach(el => {
    bulkSelected.add(el.dataset.id);
    el.classList.add('bulk-selected');
    const cb = el.querySelector('.card-bulk-check');
    if (cb) cb.checked = true;
  });
  updateBulkCount();
}

function bulkDeselectAll() {
  bulkSelected.clear();
  document.querySelectorAll('.medicine-card').forEach(el => {
    el.classList.remove('bulk-selected');
    const cb = el.querySelector('.card-bulk-check');
    if (cb) cb.checked = false;
  });
  updateBulkCount();
}

async function bulkDelete() {
  if (!bulkSelected.size) { showToast('No medicines selected.', 'error'); return; }
  if (!(await customConfirm(`Delete ${bulkSelected.size} selected medicine(s)? This can be undone via the Undo button.`, { title: 'Delete Medicines', danger: true }))) return;
  pushUndo(`Deleted ${bulkSelected.size} medicine(s)`);
  const deletedAt = Date.now();
  medicines.forEach(m => {
    if (bulkSelected.has(m.id)) {
      logQuantityChange('deleted', m.name, `${m.quantity} ${m.quantityUnit}`);
      trashedMedicines.push({ ...m, deletedAt });
    }
  });
  medicines = medicines.filter(m => !bulkSelected.has(m.id));
  purgeExpiredTrash();
  saveData();
  searchMode = false;
  exitBulkMode();
  renderAll();
  showUndoToast(`Deleted — tap Undo within 6s`, 'fa-trash');
}

function bulkChangeOwner(ownerKey) {
  if (!bulkSelected.size) { showToast('No medicines selected.', 'error'); return; }
  pushUndo(`Changed owner for ${bulkSelected.size} medicine(s)`);
  medicines.forEach(m => { if (bulkSelected.has(m.id)) m.owner = ownerKey; });
  saveData();
  const ownerName = (customOwners.find(o => o.key === ownerKey) || {}).short || ownerKey;
  exitBulkMode();
  renderAll();
  showUndoToast(`Owner changed to ${ownerName}`, 'fa-pen');
}

function bulkChangeCategory(cat) {
  if (!bulkSelected.size) { showToast('No medicines selected.', 'error'); return; }
  pushUndo(`Changed category for ${bulkSelected.size} medicine(s)`);
  medicines.forEach(m => { if (bulkSelected.has(m.id)) m.category = cat; });
  saveData();
  exitBulkMode();
  renderAll();
  showUndoToast(`Category changed to ${cat}`, 'fa-pen');
}

// Ctrl+P / Cmd+P triggers the same custom export
window.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) {
    e.preventDefault();
    exportToPDF();
  }
});

// ── Export to PDF ─────────────────────────────────────────
// Pure jsPDF vector drawing (doc.rect + doc.text), same technique as
// Babita Classes' result.js — no html2canvas, no window.print(). Both of
// those depend on the mobile browser/webview's own rendering engine, which
// is exactly what was producing inconsistent results across phones.
// doc.save() always triggers a genuine file download, identically on
// desktop and mobile.
function stripEmoji(str) {
  // jsPDF's built-in fonts (Times/Helvetica/Courier) can't render emoji —
  // they show as blank boxes or broken glyphs — so every label is plain text.
  return String(str)
    .replace(/[\u{1F000}-\u{1FFFF}\u{2190}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function exportToPDF() {
  try {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      showToast('The PDF tool did not load — check your connection and try again.', 'error');
      return;
    }
    const { jsPDF } = window.jspdf;
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateSlash   = `${pad(now.getDate())}-${pad(now.getMonth()+1)}-${now.getFullYear()}`;
    const timeColon   = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const timeForName = timeColon.replace(/:/g, '-');
    const fileName    = `MediHome Stock ${dateSlash} ${timeForName}`;

    // Build grouped, sequentially-numbered entries (owner → category → medicines)
    const ownerOrder = customOwners.map(o => o.key);
    let counter = 0;
    const entries = [];
    ownerOrder.forEach(owner => {
      const ownerMeds = medicines.filter(m => m.owner === owner);
      if (!ownerMeds.length) return;
      const ownerCfg = customOwners.find(o => o.key === owner);
      entries.push({ type: 'owner', text: stripEmoji(ownerCfg ? ownerCfg.label : owner) });
      const catMap = {};
      ownerMeds.forEach(m => { (catMap[m.category] = catMap[m.category] || []).push(m); });
      Object.keys(catMap).forEach(cat => {
        entries.push({ type: 'cat', text: stripEmoji(getCategoryIcon(cat) + cat) });
        sortMeds(catMap[cat]).forEach(m => {
          counter++;
          const exp = m.expiryDate
            ? new Date(m.expiryDate).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
            : '—';
          entries.push({
            type: 'item',
            id: (m.serialId != null ? m.serialId : counter),
            name: stripEmoji(m.name),
            qty: stripEmoji(`${m.quantity} ${m.quantityUnit}`),
            expiry: exp,
            expired: isExpiredMed(m.expiryDate)
          });
        });
      });
    });

    // Split into two side-by-side columns by index — same as before —
    // so the whole inventory fits on one page.
    const splitAt = Math.ceil(entries.length / 2) || 1;
    const col1 = entries.slice(0, splitAt);
    const col2 = entries.slice(splitAt);
    const rowCount = Math.max(col1.length, col2.length, 1);

    // Font/row size tiers so larger inventories still fit one A4 page.
    const fontSize  = entries.length > 55 ? 8   : entries.length > 35 ? 9   : 10;
    const rowHeight = entries.length > 55 ? 5.5 : entries.length > 35 ? 6.2 : 7;

    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageW = 210, pageH = 297;
    const MARGIN = 3;   // thin outer margin, per request
    const PAD = 4;      // inner breathing room between the border and the content
    const contentX = MARGIN + PAD;
    const contentW = pageW - 2 * contentX;
    const FONT = 'times';

    // Outer border frame (thin, 3mm from the page edge)
    doc.setDrawColor(0);
    doc.setLineWidth(0.3);
    doc.rect(MARGIN, MARGIN, pageW - 2 * MARGIN, pageH - 2 * MARGIN);

    // Title + meta
    let y = contentX + 3;
    doc.setFont(FONT, 'bold');
    doc.setFontSize(fontSize + 8);
    const branchName = (branches[activeBranchId] && branches[activeBranchId].name) ? branches[activeBranchId].name : '';
    const titleText = branchName
      ? `MediHome - Family Health Companion (${branchName})`
      : 'MediHome - Family Health Companion';
    doc.text(titleText, pageW / 2, y, { align: 'center' });
    y += fontSize * 0.5 + 3;

    doc.setFont(FONT, 'normal');
    doc.setFontSize(fontSize - 1);
    doc.text(
      `Downloaded from https://medihomeapp.vercel.app/index.html on ${dateSlash} ${timeColon}`,
      pageW / 2, y, { align: 'center' }
    );
    y += 5;

    // Two column-groups: ID | Name | Quantity | Expiry, side by side
    const half = contentW / 2;
    const idW = 8, qtyW = 19, expW = 19;
    const nameW = half - idW - qtyW - expW;
    const groups = [
      { id: contentX,               name: contentX + idW,               qty: contentX + idW + nameW,               expiry: contentX + idW + nameW + qtyW },
      { id: contentX + half,        name: contentX + half + idW,        qty: contentX + half + idW + nameW,        expiry: contentX + half + idW + nameW + qtyW }
    ];

    function drawHeaderRow(rowY) {
      doc.setFont(FONT, 'bold');
      doc.setFontSize(fontSize);
      groups.forEach(g => {
        doc.setFillColor(232, 232, 232);
        doc.rect(g.id, rowY, idW, rowHeight, 'FD');
        doc.rect(g.name, rowY, nameW, rowHeight, 'FD');
        doc.rect(g.qty, rowY, qtyW, rowHeight, 'FD');
        doc.rect(g.expiry, rowY, expW, rowHeight, 'FD');
        doc.text('ID', g.id + idW / 2, rowY + rowHeight / 2 + fontSize * 0.15, { align: 'center' });
        doc.text('Name', g.name + nameW / 2, rowY + rowHeight / 2 + fontSize * 0.15, { align: 'center' });
        doc.text('Quantity', g.qty + qtyW / 2, rowY + rowHeight / 2 + fontSize * 0.15, { align: 'center' });
        doc.text('Expiry', g.expiry + expW / 2, rowY + rowHeight / 2 + fontSize * 0.15, { align: 'center' });
      });
    }

    function drawCell(g, e, rowY) {
      if (!e) {
        doc.setDrawColor(0);
        doc.rect(g.id, rowY, idW, rowHeight);
        doc.rect(g.name, rowY, nameW, rowHeight);
        doc.rect(g.qty, rowY, qtyW, rowHeight);
        doc.rect(g.expiry, rowY, expW, rowHeight);
        return;
      }
      const groupW = idW + nameW + qtyW + expW;
      if (e.type === 'owner' || e.type === 'cat') {
        doc.setFillColor(e.type === 'owner' ? 208 : 238, e.type === 'owner' ? 208 : 238, e.type === 'owner' ? 208 : 238);
        doc.rect(g.id, rowY, groupW, rowHeight, 'FD');
        doc.setFont(FONT, 'bold');
        doc.setFontSize(fontSize);
        doc.text(e.text, g.id + groupW / 2, rowY + rowHeight / 2 + fontSize * 0.15, { align: 'center', maxWidth: groupW - 4 });
        return;
      }
      doc.setDrawColor(0);
      doc.rect(g.id, rowY, idW, rowHeight);
      doc.rect(g.name, rowY, nameW, rowHeight);
      doc.rect(g.qty, rowY, qtyW, rowHeight);
      doc.rect(g.expiry, rowY, expW, rowHeight);

      const textY = rowY + rowHeight / 2 + fontSize * 0.15;
      doc.setFont(FONT, 'normal'); doc.setFontSize(fontSize);
      doc.text(String(e.id).padStart(2, '0'), g.id + idW / 2, textY, { align: 'center' });
      doc.text(e.name, g.name + 1.5, textY, { maxWidth: nameW - 3 });
      doc.text(e.qty, g.qty + 1.5, textY, { maxWidth: qtyW - 3 });

      doc.setFont(FONT, e.expired ? 'bold' : 'normal');
      doc.text(e.expiry, g.expiry + 1.5, textY, { maxWidth: expW - 3 });
      if (e.expired) {
        const tw = Math.min(doc.getTextWidth(e.expiry), expW - 3);
        doc.setLineWidth(0.2);
        doc.line(g.expiry + 1.5, textY + 0.6, g.expiry + 1.5 + tw, textY + 0.6);
      }
    }

    drawHeaderRow(y);
    y += rowHeight;

    if (!entries.length) {
      doc.setFont(FONT, 'normal');
      doc.setFontSize(fontSize);
      doc.text('No medicines yet.', pageW / 2, y + 10, { align: 'center' });
    }

    for (let i = 0; i < rowCount; i++) {
      drawCell(groups[0], col1[i], y);
      drawCell(groups[1], col2[i], y);
      y += rowHeight;
    }

    doc.save(fileName + '.pdf');
  } catch (err) {
    console.error('Export PDF failed:', err);
    showToast('Could not export PDF. Please try again.', 'error');
  }
}

// Short "13 Sep" form (no year) used only in the PDF's per-medicine dose
// history, where the entry's own date column already anchors the year.
function _pdfShortDate(d) {
  const dt = new Date(d + 'T00:00:00');
  return isNaN(dt) ? d : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// Medicines column for the PDF: one medicine per line (with that medicine's
// own M/A/E letters right next to it) instead of a single comma-joined line
// — a multi-medicine entry read as one run-on line was easy to misread as
// which dose went with which medicine.
function _pdfMedsText(e) {
  const medsList = getEntryMedicineList(e);
  if (!medsList.length) return stripEmoji(e.medicines || '—');

  const days = allDoseDays(e);
  if (days.length <= 1) {
    // Single tracked day (the common case) — each medicine gets its own
    // line, with its own letters right there, e.g. "Vitamin D3 — M".
    const day = days[0] || e.lastActiveDate || e.date;
    return medsList.map(med => {
      const letters = doseTimesToLetters(getDoseTimesForDay(e, day, med));
      return stripEmoji(med) + (letters ? ` — ${letters}` : '');
    }).join('\n');
  }
  // Multiple tracked days (an ongoing/checked-in entry) — grouped per
  // medicine, not per date: each medicine gets its own block with its
  // full chronological history on the line right underneath it, e.g.
  //   Apis Mellifica
  //     13 Sep: M; 12 Sep: M, A, E; 11 Sep: M, A, E
  //   Belladona 200
  //     12 Sep: M, A, E; 11 Sep: M, A, E
  // The old format listed every date first with all medicines crammed
  // into it, so reading one medicine's own history meant hunting through
  // every date group for its name. Days where a medicine has no ticks are
  // skipped for that medicine's line rather than shown as empty.
  return medsList.map(med => {
    const history = days
      .map(d => {
        const letters = doseTimesToLetters(getDoseTimesForDay(e, d, med));
        return letters ? `${_pdfShortDate(d)}: ${letters}` : null;
      })
      .filter(Boolean)
      .join('; ');
    return stripEmoji(med) + (history ? `\n   ${history}` : '');
  }).join('\n\n');
}

function exportHealthDiaryPDF() {
  try {
    if (!currentHealthOwner) { showToast('Select an owner first.', 'error'); return; }
    if (!window.jspdf || !window.jspdf.jsPDF) {
      showToast('The PDF tool did not load — check your connection and try again.', 'error');
      return;
    }
    const { jsPDF } = window.jspdf;
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateSlash   = `${pad(now.getDate())}-${pad(now.getMonth()+1)}-${now.getFullYear()}`;
    const timeColon   = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const timeForName = timeColon.replace(/:/g, '-');
    const ownerCfg = customOwners.find(o => o.key === currentHealthOwner);
    const ownerLabel = stripEmoji(ownerCfg ? ownerCfg.label : currentHealthOwner);
    const fileName = `MediHome Health Diary - ${ownerLabel} ${dateSlash} ${timeForName}`;

    const entries = healthDiary
      .filter(e => e.owner === currentHealthOwner)
      .slice()
      .sort((a, b) => a.date < b.date ? 1 : -1)
      .map(e => ({
        date: formatHealthDate(e.date),
        issue: stripEmoji(e.issue),
        meds: _pdfMedsText(e)
      }));

    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageW = 210, pageH = 297;
    const MARGIN = 3;
    const PAD = 4;
    const contentX = MARGIN + PAD;
    const contentW = pageW - 2 * contentX;
    const FONT = 'times';
    const fontSize = entries.length > 30 ? 9 : 10;
    const rowHeight = entries.length > 30 ? 6.5 : 8;

    // Drawn once up front and again after every addPage() below - the
    // border only ever got drawn on page 1 before, so any entry list long
    // enough to spill onto a second/third page left those continuation
    // pages borderless.
    function drawPageBorder() {
      doc.setDrawColor(0);
      doc.setLineWidth(0.3);
      doc.rect(MARGIN, MARGIN, pageW - 2 * MARGIN, pageH - 2 * MARGIN);
    }
    drawPageBorder();

    let y = contentX + 3;
    doc.setFont(FONT, 'bold');
    doc.setFontSize(fontSize + 8);
    doc.text(`MediHome - Health Diary (${ownerLabel})`, pageW / 2, y, { align: 'center' });
    y += fontSize * 0.5 + 3;

    doc.setFont(FONT, 'normal');
    doc.setFontSize(fontSize - 1);
    doc.text(
      `Downloaded from https://medihomeapp.vercel.app/index.html on ${dateSlash} ${timeColon}`,
      pageW / 2, y, { align: 'center' }
    );
    y += 5;

    const dateW = 26, issueW = contentW * 0.42;
    const medsW = contentW - dateW - issueW;
    const cols = { date: contentX, issue: contentX + dateW, meds: contentX + dateW + issueW };

    function drawHeaderRow(rowY) {
      doc.setFont(FONT, 'bold'); doc.setFontSize(fontSize);
      doc.setFillColor(232, 232, 232);
      doc.rect(cols.date, rowY, dateW, rowHeight, 'FD');
      doc.rect(cols.issue, rowY, issueW, rowHeight, 'FD');
      doc.rect(cols.meds, rowY, medsW, rowHeight, 'FD');
      const ty = rowY + rowHeight / 2 + fontSize * 0.15;
      doc.text('Date', cols.date + dateW / 2, ty, { align: 'center' });
      doc.text('Issue / Update', cols.issue + issueW / 2, ty, { align: 'center' });
      doc.text('Medicines', cols.meds + medsW / 2, ty, { align: 'center' });
    }

    drawHeaderRow(y);
    y += rowHeight;

    if (!entries.length) {
      doc.setFont(FONT, 'normal'); doc.setFontSize(fontSize);
      doc.text('No health diary entries yet.', pageW / 2, y + 10, { align: 'center' });
    }

    entries.forEach(e => {
      doc.setFont(FONT, 'normal'); doc.setFontSize(fontSize);
      // Wrap each cell's text ourselves first so we know exactly how tall
      // this row needs to be — a fixed row height meant multi-line medicine
      // summaries (e.g. a merged ongoing entry's per-day dose breakdown)
      // would silently overflow into the row below instead of the row
      // growing to fit.
      const dateLines = doc.splitTextToSize(e.date, dateW - 3);
      const issueLines = doc.splitTextToSize(e.issue, issueW - 3);
      const medsLines = doc.splitTextToSize(e.meds, medsW - 3);
      const lineCount = Math.max(dateLines.length, issueLines.length, medsLines.length, 1);
      const linePitch = fontSize * 0.352778 * 1.15; // pt → mm, at jsPDF's default 1.15 line-height factor
      const blockHeight = lineCount * linePitch;
      const thisRowHeight = Math.max(rowHeight, blockHeight + 3);

      if (y + thisRowHeight > pageH - MARGIN - PAD) {
        doc.addPage();
        drawPageBorder();
        y = contentX + 3;
        drawHeaderRow(y);
        y += rowHeight;
      }
      doc.setDrawColor(0);
      doc.rect(cols.date, y, dateW, thisRowHeight);
      doc.rect(cols.issue, y, issueW, thisRowHeight);
      doc.rect(cols.meds, y, medsW, thisRowHeight);
      const firstBaselineY = y + (thisRowHeight - blockHeight) / 2 + fontSize * 0.352778 * 0.75;
      doc.setFont(FONT, 'normal'); doc.setFontSize(fontSize);
      doc.text(dateLines, cols.date + 1.5, firstBaselineY);
      doc.text(issueLines, cols.issue + 1.5, firstBaselineY);
      doc.text(medsLines, cols.meds + 1.5, firstBaselineY);
      y += thisRowHeight;
    });

    doc.save(fileName + '.pdf');
  } catch (err) {
    console.error('Export Health Diary PDF failed:', err);
    showToast('Could not export PDF. Please try again.', 'error');
  }
}

// ── Quantity Log PDF ──────────────────────────────────────────
// Same structure/border-per-page pattern as exportHealthDiaryPDF() above -
// a flat log table rather than a diary, but the pagination handling is
// identical.
function exportQuantityLogPDF() {
  try {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      showToast('The PDF tool did not load — check your connection and try again.', 'error');
      return;
    }
    const { jsPDF } = window.jspdf;
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateSlash   = `${pad(now.getDate())}-${pad(now.getMonth()+1)}-${now.getFullYear()}`;
    const timeColon   = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const timeForName = timeColon.replace(/:/g, '-');
    const branchName = (branches[activeBranchId] && branches[activeBranchId].name) ? branches[activeBranchId].name : '';
    const fileName = `MediHome Quantity Log${branchName ? ' - ' + stripEmoji(branchName) : ''} ${dateSlash} ${timeForName}`;

    const entries = quantityLog
      .slice()
      .reverse() // newest first, same order as the modal's own list
      .map(e => ({
        when: formatQtyLogTime(e.ts),
        action: QTY_LOG_LABELS[e.action] || e.action,
        medName: stripEmoji(e.medName || ''),
        detail: stripEmoji(e.detail || ''),
        detailRaw: e.detail || '' // kept unstripped: stripEmoji() removes the "→" in "4 → 3 pieces"
      }));

    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageW = 210, pageH = 297;
    const MARGIN = 3;
    const PAD = 4;
    const contentX = MARGIN + PAD;
    const contentW = pageW - 2 * contentX;
    const FONT = 'times';
    const fontSize = entries.length > 30 ? 9 : 10;
    const rowHeight = entries.length > 30 ? 6.5 : 8;

    function drawPageBorder() {
      doc.setDrawColor(0);
      doc.setLineWidth(0.3);
      doc.rect(MARGIN, MARGIN, pageW - 2 * MARGIN, pageH - 2 * MARGIN);
    }
    drawPageBorder();

    let y = contentX + 3;
    doc.setFont(FONT, 'bold');
    doc.setFontSize(fontSize + 8);
    doc.text(
      branchName ? `MediHome - Quantity Log (${stripEmoji(branchName)})` : 'MediHome - Quantity Log',
      pageW / 2, y, { align: 'center' }
    );
    y += fontSize * 0.5 + 3;

    doc.setFont(FONT, 'normal');
    doc.setFontSize(fontSize - 1);
    doc.text(
      `Downloaded from https://medihomeapp.vercel.app/index.html on ${dateSlash} ${timeColon}`,
      pageW / 2, y, { align: 'center' }
    );
    y += 5;

    const whenW = 34, actionW = 26;
    const medW = contentW * 0.32;
    const detailW = contentW - whenW - actionW - medW;
    const cols = { when: contentX, action: contentX + whenW, med: contentX + whenW + actionW, detail: contentX + whenW + actionW + medW };

    function drawHeaderRow(rowY) {
      doc.setFont(FONT, 'bold'); doc.setFontSize(fontSize);
      doc.setFillColor(232, 232, 232);
      doc.rect(cols.when, rowY, whenW, rowHeight, 'FD');
      doc.rect(cols.action, rowY, actionW, rowHeight, 'FD');
      doc.rect(cols.med, rowY, medW, rowHeight, 'FD');
      doc.rect(cols.detail, rowY, detailW, rowHeight, 'FD');
      const ty = rowY + rowHeight / 2 + fontSize * 0.15;
      doc.text('Date / Time', cols.when + whenW / 2, ty, { align: 'center' });
      doc.text('Action', cols.action + actionW / 2, ty, { align: 'center' });
      doc.text('Medicine', cols.med + medW / 2, ty, { align: 'center' });
      doc.text('Detail', cols.detail + detailW / 2, ty, { align: 'center' });
    }

    drawHeaderRow(y);
    y += rowHeight;

    if (!entries.length) {
      doc.setFont(FONT, 'normal'); doc.setFontSize(fontSize);
      doc.text('No quantity changes logged yet.', pageW / 2, y + 10, { align: 'center' });
    }

    // jsPDF's built-in Times font has no "→" glyph, so "4 → 3 pieces" is laid
    // out as text / drawn arrow / text. The arrow is a small vector line with a
    // filled head, which renders identically on every device.
    const ARROW_W = 6; // mm, including a little breathing room either side
    function layoutDetail(raw, maxW) {
      const parts = String(raw).split('→').map(p => stripEmoji(p));
      if (parts.length < 2) {
        return doc.splitTextToSize(stripEmoji(raw) || '—', maxW).map(str => [{ t: 'text', str }]);
      }
      const single = [];
      parts.forEach((p, i) => { if (i) single.push({ t: 'arrow' }); if (p) single.push({ t: 'text', str: p }); });
      const totalW = parts.reduce((w, p) => w + doc.getTextWidth(p), 0) + (parts.length - 1) * ARROW_W;
      if (totalW <= maxW) return [single];
      // too wide for one line: one segment per line, arrow leading each continuation
      return parts.map((p, i) => i ? [{ t: 'arrow' }, ...(p ? [{ t: 'text', str: p }] : [])] : [{ t: 'text', str: p }]);
    }
    function drawDetailLayout(layout, x0, baseY, pitch) {
      layout.forEach((line, li) => {
        const by = baseY + li * pitch;
        let x = x0;
        line.forEach(it => {
          if (it.t === 'text') {
            doc.text(it.str, x, by);
            x += doc.getTextWidth(it.str);
          } else {
            const midY = by - fontSize * 0.352778 * 0.3; // roughly the x-height centre
            const x1 = x + 1.2, x2 = x + ARROW_W - 1.2, head = 1.3, halfH = 0.85;
            doc.setDrawColor(0); doc.setFillColor(0); doc.setLineWidth(0.25);
            doc.line(x1, midY, x2 - head, midY);
            doc.triangle(x2, midY, x2 - head, midY - halfH, x2 - head, midY + halfH, 'F');
            doc.setLineWidth(0.3); // back to the cell-border width
            x += ARROW_W;
          }
        });
      });
    }

    entries.forEach(e => {
      doc.setFont(FONT, 'normal'); doc.setFontSize(fontSize);
      const whenLines = doc.splitTextToSize(e.when, whenW - 3);
      const actionLines = doc.splitTextToSize(e.action, actionW - 3);
      const medLines = doc.splitTextToSize(e.medName, medW - 3);
      const detailLayout = layoutDetail(e.detailRaw, detailW - 3);
      const lineCount = Math.max(whenLines.length, actionLines.length, medLines.length, detailLayout.length, 1);
      const linePitch = fontSize * 0.352778 * 1.15;
      const blockHeight = lineCount * linePitch;
      const thisRowHeight = Math.max(rowHeight, blockHeight + 3);

      if (y + thisRowHeight > pageH - MARGIN - PAD) {
        doc.addPage();
        drawPageBorder();
        y = contentX + 3;
        drawHeaderRow(y);
        y += rowHeight;
      }
      doc.setDrawColor(0);
      doc.rect(cols.when, y, whenW, thisRowHeight);
      doc.rect(cols.action, y, actionW, thisRowHeight);
      doc.rect(cols.med, y, medW, thisRowHeight);
      doc.rect(cols.detail, y, detailW, thisRowHeight);
      const firstBaselineY = y + (thisRowHeight - blockHeight) / 2 + fontSize * 0.352778 * 0.75;
      doc.text(whenLines, cols.when + 1.5, firstBaselineY);
      doc.text(actionLines, cols.action + 1.5, firstBaselineY);
      doc.text(medLines, cols.med + 1.5, firstBaselineY);
      drawDetailLayout(detailLayout, cols.detail + 1.5, firstBaselineY, linePitch);
      y += thisRowHeight;
    });

    doc.save(fileName + '.pdf');
  } catch (err) {
    console.error('Export Quantity Log PDF failed:', err);
    showToast('Could not export PDF. Please try again.', 'error');
  }
}

// ── Owner Health Profile PDF ─────────────────────────────────
// Score color as RGB (jsPDF wants numeric triplets, not the CSS vars
// scoreColor() returns elsewhere) — same 70/40 thresholds as everywhere else.
function _pdfScoreRGB(score) {
  if (score >= 70) return [22, 163, 74];   // green
  if (score >= 40) return [217, 119, 6];   // amber
  return [220, 38, 38];                    // red
}

// Loads a profile photo (data URL or remote URL) into a square JPEG data
// URL sized for the PDF. Resolves null — draws a "No Photo" placeholder
// instead — if there's no photo, the image fails to decode, a remote URL
// without permissive CORS headers taints the canvas and can't be read back
// out, or it just never finishes loading (some remote hosts silently hang
// instead of firing onerror) within a few seconds.
function _pdfLoadSquareImage(src) {
  return new Promise(resolve => {
    if (!src) { resolve(null); return; }
    let done = false;
    const finish = (val) => { if (!done) { done = true; resolve(val); } };
    const timeout = setTimeout(() => finish(null), 6000);
    const img = new Image();
    if (/^https?:\/\//i.test(src)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      clearTimeout(timeout);
      try {
        const size = Math.min(img.naturalWidth, img.naturalHeight);
        if (!size) { finish(null); return; }
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, (img.naturalWidth - size) / 2, (img.naturalHeight - size) / 2, size, size, 0, 0, size, size);
        finish(canvas.toDataURL('image/jpeg', 0.9));
      } catch (err) {
        finish(null);
      }
    };
    img.onerror = () => { clearTimeout(timeout); finish(null); };
    img.src = src;
  });
}

async function exportOwnerHealthProfilePDF() {
  try {
    if (!currentProfileOwner) { showToast('Select an owner first.', 'error'); return; }
    if (!window.jspdf || !window.jspdf.jsPDF) {
      showToast('The PDF tool did not load — check your connection and try again.', 'error');
      return;
    }
    const { jsPDF } = window.jspdf;
    const key = currentProfileOwner;
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const dateSlash   = `${pad(now.getDate())}-${pad(now.getMonth()+1)}-${now.getFullYear()}`;
    const timeColon   = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const timeForName = timeColon.replace(/:/g, '-');
    const ownerCfg = customOwners.find(o => o.key === key);
    const ownerLabel = stripEmoji(ownerCfg ? ownerCfg.short : key);
    const fileName = `MediHome Health Profile - ${ownerLabel} ${dateSlash} ${timeForName}`;

    const p = ensureOwnerProfile(key);
    const bmi = computeBMI(p.weight, p.height);
    const cat = bmiCategory(bmi);
    const age = calculateAge(p.dob);

    // Prefer the AI-refined score/advice if it's already ready in cache for
    // this owner (same one the profile modal & carousel show) — otherwise
    // fall back to the local heuristic rather than triggering a fresh
    // Gemini call just to build a PDF.
    const inputs = buildInsightsInputs(key);
    const hash = hashInsightsInputs(inputs);
    const cached = profileInsightsCache[key];
    const aiReady = !!(cached && cached.hash === hash && cached.status === 'ready' && cached.data);
    const score = aiReady ? cached.data.score : computeHealthScore(key, bmi);
    const advice = aiReady ? { do: cached.data.do, avoid: cached.data.avoid, yoga: cached.data.yoga } : (BMI_ADVICE[cat] || null);
    const scoreNote = aiReady && cached.data.note ? cached.data.note : scoreLabel(score);

    // Last 30 days, active AND cured — the point of a report is to show the
    // month's history, not just what's still ongoing.
    const cutoffStr = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const monthEntries = healthDiary.filter(e => e.owner === key && (e.lastActiveDate || e.date) >= cutoffStr)
      .slice()
      .sort((a, b) => {
        const da = a.lastActiveDate || a.date, db = b.lastActiveDate || b.date;
        if (da !== db) return da < db ? 1 : -1;
        return (b.createdAt || 0) - (a.createdAt || 0);
      });

    // Medicine tally over the same 30-day window — counts real dose ticks
    // (M/A/E), not just "1 per entry", so a medicine taken 3x/day for a
    // week shows as ~21, not 1. Only days within the window count, and only
    // while the problem was actually being tracked (a cured entry's ticks
    // naturally stop the day it's marked cured, since no more get added).
    const medStats = {};
    monthEntries.forEach(e => {
      const meds = getEntryMedicineList(e);
      allDoseDays(e).filter(d => d >= cutoffStr).forEach(d => {
        const dayMeds = getAllDoseTimesForDay(e, d);
        meds.forEach(med => {
          const times = dayMeds[med] || [];
          if (!times.length) return;
          const s = medStats[med] || (medStats[med] = { count: 0, lastDate: '' });
          s.count += times.length;
          if (d > s.lastDate) s.lastDate = d;
        });
      });
    });
    const monthMeds = Object.entries(medStats).sort((a, b) => {
      if (a[1].lastDate !== b[1].lastDate) return a[1].lastDate < b[1].lastDate ? 1 : -1;
      return b[1].count - a[1].count;
    }).map(([name, s]) => [name, s.count, s.lastDate]);

    // Both tables share one font/row-height tier, picked from how much has
    // to fit — keeps a busy month on one page instead of always using the
    // roomy default size. (Pagination still kicks in as a safety net below
    // if an unusually packed month doesn't fit even at the smallest tier.)
    const totalRows = monthEntries.length + monthMeds.length;
    let tblFs, tblRowH;
    if (totalRows <= 10)      { tblFs = 8.5; tblRowH = 6.2; }
    else if (totalRows <= 18) { tblFs = 7.5; tblRowH = 5.4; }
    else if (totalRows <= 26) { tblFs = 7;   tblRowH = 4.8; }
    else                      { tblFs = 6.5; tblRowH = 4.3; }

    const photoDataUrl = await _pdfLoadSquareImage(p.image);

    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const pageW = 210, pageH = 297;
    const MARGIN = 3, PAD = 4;
    const contentX = MARGIN + PAD;
    const contentW = pageW - 2 * contentX;
    const FONT = 'times';

    // Drawn once up front and again after every addPage() below - see the
    // same fix/comment in exportHealthDiaryPDF() above. This report has
    // three separate page-break points (health-updates table, the section
    // break before the medicines-taken table, and that table's own
    // overflow), and none of them redrew the border before this fix.
    function drawPageBorder() {
      doc.setDrawColor(0);
      doc.setLineWidth(0.3);
      doc.rect(MARGIN, MARGIN, pageW - 2 * MARGIN, pageH - 2 * MARGIN);
    }
    drawPageBorder();

    let y = contentX + 3;
    doc.setFont(FONT, 'bold');
    doc.setFontSize(18);
    const branchName = (branches[activeBranchId] && branches[activeBranchId].name) ? branches[activeBranchId].name : '';
    doc.text(branchName ? `MediHome - Owner Health Profile (${branchName})` : 'MediHome - Owner Health Profile', pageW / 2, y, { align: 'center' });
    y += 7;

    doc.setFont(FONT, 'normal');
    doc.setFontSize(9);
    doc.text(`Downloaded from https://medihomeapp.vercel.app/index.html on ${dateSlash} ${timeColon}`, pageW / 2, y, { align: 'center' });
    y += 6;
    doc.setDrawColor(0);
    doc.setLineWidth(0.2);
    doc.line(contentX, y, contentX + contentW, y);
    y += 7;

    // ── Photo + name + vitals ──
    const photoSize = 30;
    const photoX = contentX, photoY = y;
    let photoEmbedded = false;
    if (photoDataUrl) {
      try {
        doc.addImage(photoDataUrl, 'JPEG', photoX, photoY, photoSize, photoSize, undefined, 'FAST');
        doc.setDrawColor(0);
        doc.setLineWidth(0.3);
        doc.rect(photoX, photoY, photoSize, photoSize);
        photoEmbedded = true;
      } catch (err) {
        // Embedding failed for some reason specific to this image (bad
        // encoding, unsupported color profile, etc.) — fall through to the
        // placeholder below rather than losing the whole report over it.
        console.error('Embedding profile photo in PDF failed:', err);
      }
    }
    if (!photoEmbedded) {
      doc.setDrawColor(160);
      doc.setLineWidth(0.3);
      doc.rect(photoX, photoY, photoSize, photoSize);
      doc.setFont(FONT, 'normal');
      doc.setFontSize(8);
      doc.setTextColor(150);
      doc.text('No Photo', photoX + photoSize / 2, photoY + photoSize / 2, { align: 'center' });
      doc.setTextColor(0);
    }

    const infoX = photoX + photoSize + 6;
    const infoW = contentW - photoSize - 6;
    let infoY = photoY + 6;
    doc.setFont(FONT, 'bold');
    doc.setFontSize(16);
    doc.setTextColor(0);
    doc.text(ownerLabel, infoX, infoY);
    infoY += 6.5;

    doc.setFont(FONT, 'normal');
    doc.setFontSize(10);
    const metaBits = [];
    if (age != null) metaBits.push(`${age} yrs`);
    if (p.gender) metaBits.push(p.gender.charAt(0).toUpperCase() + p.gender.slice(1));
    if (p.bloodGroup) metaBits.push(p.bloodGroup);
    if (p.weight) metaBits.push(`${p.weight} kg`);
    if (p.height) metaBits.push(`${p.height} cm`);
    if (bmi != null) metaBits.push(`BMI ${bmi.toFixed(1)} (${cat})`);
    doc.text(metaBits.length ? metaBits.join('   |   ') : 'No vitals recorded yet', infoX, infoY, { maxWidth: infoW });
    infoY += 8;

    // Health score badge — small filled circle with the number, next to a note
    const scoreRGB = _pdfScoreRGB(score);
    doc.setFillColor(scoreRGB[0], scoreRGB[1], scoreRGB[2]);
    doc.circle(infoX + 5.5, infoY + 3.5, 5.5, 'F');
    doc.setFont(FONT, 'bold');
    doc.setFontSize(11);
    doc.setTextColor(255, 255, 255);
    doc.text(String(score), infoX + 5.5, infoY + 4.8, { align: 'center' });
    doc.setTextColor(0);
    doc.setFont(FONT, 'normal');
    doc.setFontSize(8.5);
    doc.text(stripEmoji(scoreNote), infoX + 14, infoY + 4.5, { maxWidth: infoW - 14 });
    infoY += 12;

    y = Math.max(photoY + photoSize, infoY) + 5;
    doc.setDrawColor(210);
    doc.setLineWidth(0.15);
    doc.line(contentX, y, contentX + contentW, y);
    y += 6;

    // ── Recommendations (Do / Avoid / Yoga), three columns ──
    if (advice) {
      doc.setFont(FONT, 'bold');
      doc.setFontSize(12);
      doc.setTextColor(0);
      doc.text('Recommendations', contentX, y);
      y += 5;

      const gap = 5;
      const colW = (contentW - gap * 2) / 3;
      const cols = [
        { title: 'Do', items: advice.do || [] },
        { title: 'Avoid', items: advice.avoid || [] },
        { title: 'Yoga / Exercise', items: advice.yoga || [] }
      ];
      const colStartY = y;
      let maxColHeight = 0;
      cols.forEach((col, i) => {
        const colX = contentX + i * (colW + gap);
        let cy = colStartY;
        doc.setFont(FONT, 'bold');
        doc.setFontSize(9.5);
        doc.text(stripEmoji(col.title), colX, cy);
        cy += 4.2;
        doc.setFont(FONT, 'normal');
        doc.setFontSize(8.5);
        col.items.forEach(item => {
          const lines = doc.splitTextToSize('- ' + stripEmoji(item), colW);
          doc.text(lines, colX, cy);
          cy += lines.length * 3.6;
        });
        maxColHeight = Math.max(maxColHeight, cy - colStartY);
      });
      y = colStartY + maxColHeight + 4;
      doc.setFont(FONT, 'italic');
      doc.setFontSize(7.5);
      doc.setTextColor(120);
      doc.text('General wellness suggestions, not medical advice - consult a doctor for anything specific or concerning.', contentX, y);
      doc.setTextColor(0);
      y += 7;
      doc.setDrawColor(210);
      doc.line(contentX, y, contentX + contentW, y);
      y += 6;
    }

    // ── Recent Health Updates table (last 30 days, active + cured) ──
    doc.setFont(FONT, 'bold');
    doc.setFontSize(12);
    doc.setTextColor(0);
    doc.text('Health Updates - Last 30 Days', contentX, y);
    y += 5;

    if (!monthEntries.length) {
      doc.setFont(FONT, 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(100);
      doc.text('No health diary entries in the last 30 days.', contentX, y);
      doc.setTextColor(0);
      y += 7;
    } else {
      const dateW = 22, issueW = contentW * 0.34;
      const medsW = contentW - dateW - issueW;
      const tcols = { date: contentX, issue: contentX + dateW, meds: contentX + dateW + issueW };
      const rowH = tblRowH, fs = tblFs;

      function drawHealthHdr(rowY) {
        doc.setFont(FONT, 'bold'); doc.setFontSize(fs);
        doc.setFillColor(232, 232, 232);
        doc.setDrawColor(0);
        doc.rect(tcols.date, rowY, dateW, rowH, 'FD');
        doc.rect(tcols.issue, rowY, issueW, rowH, 'FD');
        doc.rect(tcols.meds, rowY, medsW, rowH, 'FD');
        const ty = rowY + rowH / 2 + fs * 0.15;
        doc.text('Date', tcols.date + dateW / 2, ty, { align: 'center' });
        doc.text('Issue / Update', tcols.issue + issueW / 2, ty, { align: 'center' });
        doc.text('Medicines', tcols.meds + medsW / 2, ty, { align: 'center' });
      }
      drawHealthHdr(y);
      y += rowH;

      monthEntries.forEach(e => {
        doc.setFont(FONT, 'normal'); doc.setFontSize(fs);
        const issueText = stripEmoji(e.issue) + (e.cured ? ' (Cured)' : ((e.checkInCount || 1) > 1 ? ` (Day ${e.checkInCount})` : ''));
        const medsText = _pdfMedsText(e);
        const dateLines = doc.splitTextToSize(formatHealthDate(e.date), dateW - 3);
        const issueLines = doc.splitTextToSize(issueText, issueW - 3);
        const medsLines = doc.splitTextToSize(medsText, medsW - 3);
        const lineCount = Math.max(dateLines.length, issueLines.length, medsLines.length, 1);
        const linePitch = fs * 0.352778 * 1.15;
        const blockHeight = lineCount * linePitch;
        const thisRowH = Math.max(rowH, blockHeight + 2.5);

        if (y + thisRowH > pageH - MARGIN - PAD) {
          doc.addPage();
          drawPageBorder();
          y = contentX + 3;
          drawHealthHdr(y);
          y += rowH;
        }
        doc.setDrawColor(0);
        doc.rect(tcols.date, y, dateW, thisRowH);
        doc.rect(tcols.issue, y, issueW, thisRowH);
        doc.rect(tcols.meds, y, medsW, thisRowH);
        const baseY = y + (thisRowH - blockHeight) / 2 + fs * 0.352778 * 0.75;
        doc.text(dateLines, tcols.date + 1.5, baseY);
        doc.text(issueLines, tcols.issue + 1.5, baseY);
        doc.text(medsLines, tcols.meds + 1.5, baseY);
        y += thisRowH;
      });
      y += 6;
    }

    // ── Medicines Taken table (last 30 days) ──
    if (y > pageH - MARGIN - PAD - 20) { doc.addPage(); drawPageBorder(); y = contentX + 3; }
    doc.setDrawColor(210);
    doc.line(contentX, y, contentX + contentW, y);
    y += 6;
    doc.setFont(FONT, 'bold');
    doc.setFontSize(12);
    doc.setTextColor(0);
    doc.text('Medicines Taken - Last 30 Days', contentX, y);
    y += 5;

    if (!monthMeds.length) {
      doc.setFont(FONT, 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(100);
      doc.text('No medicines logged in the Health Diary yet.', contentX, y);
      doc.setTextColor(0);
    } else {
      const medNameW = contentW * 0.55, timesW = contentW * 0.2;
      const lastW = contentW - medNameW - timesW;
      const mcols = { med: contentX, times: contentX + medNameW, last: contentX + medNameW + timesW };
      const rowH = tblRowH, fs = tblFs;

      function drawMedHdr(rowY) {
        doc.setFont(FONT, 'bold'); doc.setFontSize(fs);
        doc.setFillColor(232, 232, 232);
        doc.setDrawColor(0);
        doc.rect(mcols.med, rowY, medNameW, rowH, 'FD');
        doc.rect(mcols.times, rowY, timesW, rowH, 'FD');
        doc.rect(mcols.last, rowY, lastW, rowH, 'FD');
        const ty = rowY + rowH / 2 + fs * 0.15;
        doc.text('Medicine', mcols.med + medNameW / 2, ty, { align: 'center' });
        doc.text('Times Taken', mcols.times + timesW / 2, ty, { align: 'center' });
        doc.text('Last Taken', mcols.last + lastW / 2, ty, { align: 'center' });
      }
      drawMedHdr(y);
      y += rowH;

      monthMeds.forEach(([name, count, lastDate]) => {
        doc.setFont(FONT, 'normal'); doc.setFontSize(fs);
        const nameLines = doc.splitTextToSize(stripEmoji(name), medNameW - 3);
        const lineCount = Math.max(nameLines.length, 1);
        const linePitch = fs * 0.352778 * 1.15;
        const blockHeight = lineCount * linePitch;
        const thisRowH = Math.max(rowH, blockHeight + 2.5);

        if (y + thisRowH > pageH - MARGIN - PAD) {
          doc.addPage();
          drawPageBorder();
          y = contentX + 3;
          drawMedHdr(y);
          y += rowH;
        }
        doc.setDrawColor(0);
        doc.rect(mcols.med, y, medNameW, thisRowH);
        doc.rect(mcols.times, y, timesW, thisRowH);
        doc.rect(mcols.last, y, lastW, thisRowH);
        const baseY = y + (thisRowH - blockHeight) / 2 + fs * 0.352778 * 0.75;
        const midY = y + thisRowH / 2 + fs * 0.15;
        doc.text(nameLines, mcols.med + 1.5, baseY);
        doc.text(String(count), mcols.times + timesW / 2, midY, { align: 'center' });
        doc.text(formatHealthDate(lastDate), mcols.last + lastW / 2, midY, { align: 'center' });
        y += thisRowH;
      });
    }

    doc.save(fileName + '.pdf');
  } catch (err) {
    console.error('Export Owner Health Profile PDF failed:', err);
    const reason = (err && err.message) ? err.message : 'unknown error';
    showToast(`Could not export PDF (${reason}). Please try again.`, 'error');
  }
}


// Share button logic
const shareBtn = document.getElementById("shareBtn");

if (shareBtn) {
  shareBtn.addEventListener("click", async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: document.title,
          text: "Check out MediHome website.",
          url: window.location.href
        });
      } catch (err) {
        console.error("Share failed:", err);
      }
    } else {
      // Fallback if Web Share API not supported
      customAlert("Sharing not supported on this browser.", { title: "Share" });
    }
  });
}

// ── Compact View Toggle ───────────────────────────────────
function toggleCompactView() {
  compactView = !compactView;
  document.body.classList.toggle('compact-view', compactView);
  localStorage.setItem('compactView', compactView);
  updateMenuViewLabel();
}
function updateMenuViewLabel() {
  const icon = document.getElementById('menuViewIcon');
  const label = document.getElementById('menuViewLabel');
  if (icon) icon.className = compactView ? 'fa-solid fa-address-card' : 'fa-solid fa-list';
  if (label) label.textContent = compactView ? 'Card View' : 'Compact View';
}

// ── Sort Order ────────────────────────────────────────────
function setSortOrder(val) {
  sortOrder = val;
  localStorage.setItem('sortOrder', val);
  updateSortLabel();
  renderAll();
}

// ── Sort options now live inline inside the "View" menu flyout;
// updateSortLabel just highlights whichever option matches sortOrder. ──
function updateSortLabel() {
  document.querySelectorAll('.menu-flyout-option[data-sort]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.sort === sortOrder);
  });
}
function selectSortOption(val) {
  setSortOrder(val);
  closeMenuFlyout('view');
}

// ── Menu category flyouts (View / Data / Records) ───────────
// Generic version of what used to be the one-off sort dropdown: each
// flyout button toggles its own panel, and opening one closes the others.
const MENU_FLYOUTS = ['view', 'data', 'records'];
function menuFlyoutPanel(name) {
  const cap = name.charAt(0).toUpperCase() + name.slice(1);
  return document.getElementById(`menu${cap}FlyoutPanel`);
}
function toggleMenuFlyout(name) {
  const panel = menuFlyoutPanel(name);
  if (!panel) return;
  const willOpen = panel.classList.contains('hidden');
  closeAllMenuFlyouts();
  if (willOpen) panel.classList.remove('hidden');
}
function closeMenuFlyout(name) {
  const panel = menuFlyoutPanel(name);
  if (panel) panel.classList.add('hidden');
}
function closeAllMenuFlyouts() {
  MENU_FLYOUTS.forEach(closeMenuFlyout);
}
document.addEventListener('click', e => {
  document.querySelectorAll('.menu-flyout-wrap').forEach(wrap => {
    if (!wrap.contains(e.target)) {
      const panel = wrap.querySelector('.menu-flyout-panel');
      if (panel) panel.classList.add('hidden');
    }
  });
});

function toggleTheme() {
  const root = document.documentElement;
  const isDark = root.getAttribute('data-theme') === 'dark';
  const next = isDark ? 'light' : 'dark';

  const applyTheme = () => {
    root.setAttribute('data-theme', next);
    localStorage.setItem('theme', next);
    updateMenuThemeLabel();
    // legacy hidden btn
    const btn = document.getElementById('themeToggleBtn');
    if (btn) btn.textContent = isDark ? '🌙' : '☀️';
  };

  // Where supported, the browser crossfades the whole screen as one
  // GPU-composited snapshot — smooth with no per-element cost. Where it
  // isn't, this just applies instantly: identical to how the toggle behaved
  // before any of this smoothing was attempted, so there's no regression.
  if (document.startViewTransition) {
    document.startViewTransition(applyTheme);
  } else {
    applyTheme();
  }
}
function updateMenuThemeLabel() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const icon = document.getElementById('menuThemeIcon');
  const label = document.getElementById('menuThemeLabel');
  if (icon) icon.className = isDark ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
  if (label) label.textContent = isDark ? 'Light Mode' : 'Dark Mode';
}

// ── App Menu ─────────────────────────────────────────────
function toggleAppMenu() {
  const menu = document.getElementById('appMenu');
  const btn  = document.getElementById('menuToggleBtn');
  const isOpen = !menu.classList.contains('hidden');
  if (isOpen) {
    menu.classList.remove('menu-expanded'); // clip immediately so closing also animates cleanly
    menu.classList.add('hidden');
    btn.classList.remove('active');
    closeAllMenuFlyouts();
  } else {
    menu.classList.remove('hidden');
    btn.classList.add('active');
    updateMenuThemeLabel();
    updateMenuBulkLabel();
    updateMenuViewLabel();
    updateSortLabel();
    updateMenuBranchLabel();
    // Wait for the max-height reveal to finish before allowing overflow —
    // this is what makes the buttons fade in progressively with the drawer
    // instead of popping in fully rendered before the drawer catches up.
    menu.addEventListener('transitionend', function onEnd(e) {
      if (e.propertyName !== 'max-height') return;
      menu.removeEventListener('transitionend', onEnd);
      if (!menu.classList.contains('hidden')) menu.classList.add('menu-expanded');
    });
  }
}
function closeAppMenu() {
  const menu = document.getElementById('appMenu');
  const btn  = document.getElementById('menuToggleBtn');
  closeAllMenuFlyouts();
  if (menu) { menu.classList.add('hidden'); menu.classList.remove('menu-expanded'); }
  if (btn) btn.classList.remove('active');
}
function updateMenuBulkLabel() {
  const icon = document.getElementById('menuBulkIcon');
  const label = document.getElementById('menuBulkLabel');
  if (icon) icon.className = bulkMode ? 'fa-solid fa-xmark' : 'fa-solid fa-square-check';
  if (label) label.textContent = bulkMode ? 'Exit Select' : 'Select';
}
(function initTheme() {
  const saved = localStorage.getItem('theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('themeToggleBtn');
    if (btn) btn.textContent = saved === 'dark' ? '☀️' : '🌙';
    updateMenuThemeLabel();
    // Close menu when clicking outside
    document.addEventListener('click', e => {
      const menu = document.getElementById('appMenu');
      const toggle = document.getElementById('menuToggleBtn');
      if (menu && !menu.contains(e.target) && toggle && !toggle.contains(e.target)) {
        closeAppMenu();
      }
    });
    // Close the assistant panel when clicking outside it
    document.addEventListener('click', e => {
      const panel = document.getElementById('assistantPanel');
      const btn = document.getElementById('assistantBtn');
      if (!panel || panel.classList.contains('hidden')) return;
      if (!panel.contains(e.target) && btn && !btn.contains(e.target)) {
        panel.classList.add('hidden');
        btn.classList.remove('hidden');
        startAssistantHints();
        stopAssistantSpeech();
      }
    });
  });
})();

// ── Offline detection ─────────────────────────────────────
window.addEventListener('offline', () => {
  showToast('No internet connection — changes won\'t sync.', 'error');
});
window.addEventListener('online', () => {
  showToast('Back online — syncing data.', 'success');
});

// ── Assistant (local only — free, no API, no network call) ────
// Answers using the medicines/owners already loaded in the browser, reusing
// the same helpers the rest of the app uses (effectiveLowStock, isExpiredMed,
// medicineMatches, etc.) so its answers always match what's on screen.
// ── Assistant hint bubble ───────────────────────────────────
// Rotates small nudge messages above the assistant button while its panel
// is closed; stops the moment the panel opens, resumes when it closes again.
const ASSISTANT_HINTS = [
  'Need something? Ask here.',
  'Try: "what\'s expiring soon?"',
  'Ask about any medicine.',
  'Curious what\'s low on stock?',
  'I can look things up for you.'
];
let _hintIndex = 0;
let _hintTimer = null;
let _hintCycleActive = false;

function showNextHint() {
  const panel = document.getElementById('assistantPanel');
  if (panel && !panel.classList.contains('hidden')) return; // paused while panel is open
  const hintEl = document.getElementById('assistantHint');
  if (!hintEl) return;

  hintEl.textContent = ASSISTANT_HINTS[_hintIndex % ASSISTANT_HINTS.length];
  _hintIndex++;
  hintEl.classList.remove('hidden');
  hintEl.classList.remove('show');
  void hintEl.offsetHeight; // force reflow so the browser paints the "before" state first
  requestAnimationFrame(() => hintEl.classList.add('show'));

  _hintTimer = setTimeout(() => {
    hintEl.classList.remove('show');
    setTimeout(() => hintEl.classList.add('hidden'), 400); // matches CSS fade duration
    _hintTimer = setTimeout(showNextHint, 3000);
  }, 4000);
}

function startAssistantHints() {
  if (_hintCycleActive) return;
  _hintCycleActive = true;
  clearTimeout(_hintTimer);
  _hintTimer = setTimeout(showNextHint, 2000);
}
function stopAssistantHints() {
  _hintCycleActive = false;
  clearTimeout(_hintTimer);
  const hintEl = document.getElementById('assistantHint');
  if (hintEl) { hintEl.classList.remove('show'); hintEl.classList.add('hidden'); }
}

function toggleAssistant() {
  const panel = document.getElementById('assistantPanel');
  const btn = document.getElementById('assistantBtn');
  if (!panel) return;
  panel.classList.toggle('hidden');
  if (btn) btn.classList.toggle('hidden', !panel.classList.contains('hidden'));
  if (!panel.classList.contains('hidden')) {
    stopAssistantHints();
    const input = document.getElementById('assistantInput');
    if (input) input.focus();
  } else {
    startAssistantHints();
    stopAssistantSpeech();
  }
}

document.addEventListener('DOMContentLoaded', startAssistantHints);

function appendAssistantMessage(text, sender, isLoading = false) {
  const container = document.getElementById('assistantMessages');
  if (!container) return null;
  const el = document.createElement('div');
  el.className = `assistant-msg assistant-msg-${sender}${isLoading ? ' assistant-msg-loading' : ''}`;
  if (sender === 'bot' && !isLoading) {
    el.innerHTML = _formatAssistantReplyHtml(text);
  } else {
    el.textContent = text;
  }
  container.appendChild(el);
  container.scrollTop = container.scrollHeight;
  if (sender === 'bot' && !isLoading) {
    const plain = _stripAssistantReplyMarkdown(text);
    _lastReplyPlainText = plain; // kept independent of active playback state, for Replay
    speakAssistantReply(plain);
  }
  return el;
}

// escHtml first so nothing in the reply can inject real markup, THEN add our
// own tags for **bold**/*emphasis* — done per line (not on the whole reply
// at once), because a "*" that starts one bullet could otherwise pair up
// with the "*" that starts the NEXT bullet and swallow everything between
// them into one giant emphasis span.
function _formatAssistantInline(escapedLine) {
  return escapedLine
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<span class="assistant-emphasis">$1</span>');
}

// The reply arrives as plain text with real newlines between points, but
// HTML collapses those to a single space unless converted explicitly — that
// plus no list handling at all is what left "* " sitting in the text as a
// literal asterisk instead of becoming a bullet. This turns lines that
// start with "* " or "- " into a real <ul>, and every other non-blank line
// into its own paragraph, so line breaks are preserved either way.
function _formatAssistantReplyHtml(text) {
  const lines = escHtml(text).split('\n');
  let html = '';
  let inList = false;
  lines.forEach(line => {
    const bullet = /^\s*[*-]\s+(.*)$/.exec(line);
    if (bullet && bullet[1].trim()) {
      if (!inList) { html += '<ul class="assistant-list">'; inList = true; }
      html += `<li>${_formatAssistantInline(bullet[1])}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      if (line.trim()) html += `<p>${_formatAssistantInline(line)}</p>`;
    }
  });
  if (inList) html += '</ul>';
  return html;
}

// Plain-text version for the "Replay"/text-to-speech reading of the reply —
// strips the same markers/emphasis asterisks so the voice never reads them
// aloud as "asterisk" or "dash".
function _stripAssistantReplyMarkdown(text) {
  return text
    .split('\n')
    .map(line => line.replace(/^\s*[*-]\s+/, ''))
    .join('\n')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1');
}

// ── Voice input (speech-to-text) ────────────────────────────
// Native Web Speech API — no key, no cost, no backend involved. Support
// varies by browser, so the mic button only appears when it's available.
const _SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
let _recognizer = null;
let _micListening = false;

function initAssistantVoice() {
  const micBtn = document.getElementById('assistantMicBtn');
  if (!micBtn) return;
  if (!_SpeechRecognitionCtor) return; // not supported here — stay hidden

  micBtn.classList.remove('hidden');
  _recognizer = new _SpeechRecognitionCtor();
  _recognizer.continuous = false;
  _recognizer.interimResults = false;
  _recognizer.lang = 'en-US';

  _recognizer.onresult = (e) => {
    const transcript = e.results[0][0].transcript;
    const input = document.getElementById('assistantInput');
    if (input) input.value = transcript;
    sendAssistantMessage();
  };
  _recognizer.onerror = () => setMicListening(false);
  _recognizer.onend = () => setMicListening(false);
}

function setMicListening(on) {
  _micListening = on;
  const micBtn = document.getElementById('assistantMicBtn');
  if (micBtn) micBtn.classList.toggle('listening', on);
}

function toggleAssistantMic() {
  if (!_recognizer) return;
  if (_micListening) {
    _recognizer.stop();
    setMicListening(false);
  } else {
    stopAssistantSpeech(); // don't listen while it's still talking
    try {
      _recognizer.start();
      setMicListening(true);
    } catch (_) { /* already started — ignore */ }
  }
}

// ── Voice output (text-to-speech) ───────────────────────────
// Native speechSynthesis.pause()/resume() is unreliable across browsers —
// resume() in particular is known to silently fail on mobile Chrome/Safari
// after a pause, and both pause/resume can lag noticeably on desktop.
// Instead: "pause" fully cancels (reliable everywhere, instant) while
// tracking how far we got; "resume" starts a fresh utterance from that
// tracked position rather than truly resuming. Position is tracked two ways:
// word-boundary events (precise, but mobile often never fires them) AND a
// time-elapsed estimate (works everywhere, used as a fallback/floor).
const SPEECH_CHARS_PER_SEC = 15; // rough average speaking rate at normal pace
let _speechFullText = '';
let _speechCharIndex = 0;
let _speechPaused = false;
let _speechStartTime = 0;
let _speechStartIndex = 0;
let _speechGeneration = 0; // bumped on every deliberate interruption/new utterance,
                            // so late-firing events from an abandoned utterance are ignored
let _currentUtterance = null; // detached (handlers nulled) whenever we cancel deliberately
let _lastReplyPlainText = ''; // persists across stop/close, unlike the vars above

function replayLastAssistantReply() {
  if (!_lastReplyPlainText) return;
  speakAssistantReply(_lastReplyPlainText); // resets all playback state, same as any new reply
}

// Strip an outgoing utterance's own handlers before we cancel it. Some mobile
// TTS engines fire onend/onerror several seconds late after cancel() — the
// generation check below already guards against that, but nulling the
// handlers directly means a late native callback has nothing to call at all,
// which is the more bulletproof of the two safeguards.
function _detachCurrentUtterance() {
  if (_currentUtterance) {
    _currentUtterance.onstart = null;
    _currentUtterance.onend = null;
    _currentUtterance.onerror = null;
    _currentUtterance.onboundary = null;
    _currentUtterance = null;
  }
}

function speakAssistantReply(text) {
  if (!('speechSynthesis' in window)) return; // not supported — silently skip
  _speechGeneration++; // invalidate whatever utterance was previously in flight
  _detachCurrentUtterance();
  speechSynthesis.cancel(); // don't overlap with a previous reply still speaking
  _speechFullText = text;
  _speechCharIndex = 0;
  _speechPaused = false;
  _speakFrom(0);
}

function _speakFrom(charIndex) {
  const remaining = _speechFullText.slice(charIndex);
  if (!remaining) { setSpeechToggle(false); return; }
  const myGen = ++_speechGeneration; // this utterance's own identity
  const utterance = new SpeechSynthesisUtterance(remaining);
  _currentUtterance = utterance;
  utterance.lang = 'en-US';
  utterance.onboundary = (e) => {
    if (myGen !== _speechGeneration) return; // a later utterance has since taken over
    _speechCharIndex = charIndex + e.charIndex;
  };
  utterance.onstart = () => {
    if (myGen !== _speechGeneration) return;
    _speechStartTime = Date.now();
    _speechStartIndex = charIndex;
    setSpeechToggle(true, false);
    setReplayVisible(false); // pause/play takes over while actively reading
  };
  utterance.onend = () => {
    if (myGen !== _speechGeneration) return; // stale — cancel() likely triggered this late
    if (!_speechPaused) { setSpeechToggle(false); setReplayVisible(true); } // finished naturally
  };
  utterance.onerror = () => {
    if (myGen !== _speechGeneration) return;
    if (!_speechPaused) setSpeechToggle(false);
  };
  speechSynthesis.speak(utterance);
}

function setSpeechToggle(visible, paused = false) {
  const btn = document.getElementById('assistantSpeechToggle');
  if (!btn) return;
  btn.classList.toggle('hidden', !visible);
  const icon = btn.querySelector('i');
  if (icon) icon.className = paused ? 'fa-solid fa-play' : 'fa-solid fa-pause';
  btn.setAttribute('aria-label', paused ? 'Resume reading' : 'Pause reading');
}

function setReplayVisible(visible) {
  const btn = document.getElementById('assistantReplayBtn');
  if (btn) btn.classList.toggle('hidden', !visible);
}

function toggleAssistantSpeech() {
  if (!('speechSynthesis' in window)) return;
  if (!_speechPaused) {
    // Estimate progress from elapsed time as a floor — onboundary alone
    // isn't enough since mobile browsers frequently never fire it, which
    // was leaving _speechCharIndex stuck at 0 and restarting from the top.
    const elapsedSec = (Date.now() - _speechStartTime) / 1000;
    const estimatedIndex = _speechStartIndex + Math.floor(elapsedSec * SPEECH_CHARS_PER_SEC);
    _speechCharIndex = Math.max(_speechCharIndex, estimatedIndex);
    _speechPaused = true;
    _speechGeneration++; // invalidate the utterance we're about to cancel
    _detachCurrentUtterance();
    speechSynthesis.cancel(); // instant and reliable, unlike pause()
    setSpeechToggle(true, true); // must be the LAST step — nothing above can override it
  } else {
    _speechPaused = false;
    _speakFrom(_speechCharIndex); // fresh utterance from where we left off
  }
}

function stopAssistantSpeech() {
  _speechGeneration++; // invalidate any utterance still in flight
  _detachCurrentUtterance();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  _speechPaused = false;
  _speechFullText = '';
  _speechCharIndex = 0;
  setSpeechToggle(false);
  setReplayVisible(false);
}

document.addEventListener('DOMContentLoaded', initAssistantVoice);

function _assistantListNames(list, limit = 8) {
  const names = list.slice(0, limit).map(m => m.name);
  const extra = list.length - names.length;
  return names.join(', ') + (extra > 0 ? `, and ${extra} more` : '');
}

function localAssistantAnswer(rawQuery) {
  const q = rawQuery.toLowerCase().trim();
  const branchName = (branches[activeBranchId] && branches[activeBranchId].name) || 'this branch';

  // Branches
  if (/\bbranch(es)?\b/.test(q)) {
    const names = branchOrder.map(id => {
      const b = branches[id];
      if (!b) return '';
      const tag = id === activeBranchId ? ' (current)' : (id === defaultBranchId ? ' (default)' : '');
      return `${b.name}${tag}`;
    }).filter(Boolean);
    return names.length ? `You have ${names.length} branch${names.length === 1 ? '' : 'es'}: ${names.join(', ')}.` : 'No branches found.';
  }

  // Manage-modal lists
  if (/\bcategories\b/.test(q)) {
    return customCategories.length ? `Categories in "${branchName}": ${customCategories.join(', ')}.` : `No categories set up in "${branchName}" yet.`;
  }
  if (/\btypes\b/.test(q)) {
    return customTypes.length ? `Types in "${branchName}": ${customTypes.join(', ')}.` : `No types set up in "${branchName}" yet.`;
  }
  if (/\bforms\b/.test(q)) {
    return customForms.length ? `Forms in "${branchName}": ${customForms.join(', ')}.` : `No forms set up in "${branchName}" yet.`;
  }
  if (/\bowners\b/.test(q)) {
    const names = customOwners.map(o => o.short).join(', ');
    return names ? `Owners in "${branchName}": ${names}.` : `No owners set up in "${branchName}" yet.`;
  }

  // Health Diary
  if (/\bhealth\b|\bdiary\b|\bsymptom/.test(q)) {
    if (!healthDiary.length) return `No health diary entries recorded in "${branchName}" yet.`;
    let entries = healthDiary;
    let ownerMatch = null;
    for (const o of customOwners) {
      const candidates = [o.short, o.label]
        .filter(Boolean).map(s => s.replace(/[^\w\s]/g, '').trim().toLowerCase()).filter(Boolean);
      if (candidates.some(name => name && q.includes(name))) { ownerMatch = o; break; }
    }
    if (ownerMatch) entries = entries.filter(e => e.owner === ownerMatch.key);
    entries = entries.slice().sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 5);
    if (!entries.length) return ownerMatch ? `No health diary entries for ${ownerMatch.short} yet.` : `No health diary entries recorded in "${branchName}" yet.`;
    const lines = entries.map(e => {
      const oCfg = customOwners.find(o => o.key === e.owner);
      const oName = oCfg ? oCfg.short : e.owner;
      return `${e.date} (${oName}): ${e.issue}${e.medicines ? ` — took ${e.medicines}` : ''}${doseSummaryText(e) ? ` [${doseSummaryText(e)}]` : ''}`;
    });
    return `Recent health diary entries: ${lines.join('; ')}.`;
  }

  // Quantity Log
  if (/\bquantity log\b|\brecent (change|addition|deletion)/.test(q)) {
    if (!quantityLog.length) return `No quantity changes logged yet in "${branchName}".`;
    const lines = quantityLog.slice().reverse().slice(0, 5).map(e =>
      `${e.action} ${e.medName}${e.detail ? ` (${e.detail})` : ''} on ${formatQtyLogTime(e.ts)}`
    );
    return `Recent quantity log: ${lines.join('; ')}.`;
  }

  // Total count
  if (/\b(how many|total|count)\b.*\b(medicine|medicines|meds|items)\b/.test(q) ||
      /^(medicines|meds)\s*(count|total)?$/.test(q)) {
    return `You have ${medicines.length} medicine${medicines.length === 1 ? '' : 's'} recorded in "${branchName}".`;
  }

  // Expired (check before the more general "expiry" pattern below)
  if (/\bexpired\b/.test(q)) {
    const list = medicines.filter(m => isExpiredMed(m.expiryDate));
    if (!list.length) return `Nothing is expired right now in "${branchName}" — good news!`;
    return `${list.length} expired medicine${list.length === 1 ? '' : 's'}: ${_assistantListNames(list)}.`;
  }

  // Expiring soon
  if (/\bexpir(ing|es|y)\b/.test(q)) {
    const list = medicines.filter(m => isExpiringSoonMed(m.expiryDate));
    if (!list.length) return `Nothing is expiring within the next 6 months in "${branchName}".`;
    return `${list.length} medicine${list.length === 1 ? '' : 's'} expiring within 6 months: ${_assistantListNames(list)}.`;
  }

  // Low stock / finished / reorder
  if (/\b(low stock|running low|reorder|out of stock|finished)\b/.test(q)) {
    const list = medicines.filter(effectiveLowStock);
    if (!list.length) return `Nothing is low on stock in "${branchName}" right now.`;
    return `${list.length} medicine${list.length === 1 ? '' : 's'} low on stock or finished: ${_assistantListNames(list)}.`;
  }

  // Frequently used
  if (/\bfrequent(ly)?\b/.test(q)) {
    const list = medicines.filter(m => m.frequentlyUsed);
    if (!list.length) return `No medicines are marked as frequently used in "${branchName}" yet.`;
    return `${list.length} frequently used medicine${list.length === 1 ? '' : 's'}: ${_assistantListNames(list)}.`;
  }

  // Owner-specific — "what does mumma have", "papa ji's medicines", etc.
  for (const o of customOwners) {
    const candidates = [o.short, o.label]
      .filter(Boolean)
      .map(s => s.replace(/[^\w\s]/g, '').trim().toLowerCase())
      .filter(Boolean);
    if (candidates.some(name => name && q.includes(name))) {
      const list = medicines.filter(m => m.owner === o.key);
      if (!list.length) return `No medicines are recorded for ${o.short} yet.`;
      return `${o.short} has ${list.length} medicine${list.length === 1 ? '' : 's'}: ${_assistantListNames(list)}.`;
    }
  }

  // Fall back to the same matching logic the search bar uses — covers
  // medicine names, categories, types, forms, and notes.
  const matches = medicines.filter(m => medicineMatches(m, rawQuery));
  if (matches.length === 1) {
    const m = matches[0];
    const qty = m.quantity === 0 ? 'Finished' : `${m.quantity} ${m.quantityUnit}`;
    return `${m.name} — ${qty}, owner: ${ownerLabel(m.owner)}, ${formatExpiry(m.expiryDate)}.` +
      (m.notes ? ` Note: ${m.notes}` : '');
  }
  if (matches.length > 1) {
    return `Found ${matches.length} matching medicines: ${_assistantListNames(matches, 10)}.`;
  }

  return `I couldn't find anything for that. Try "what's expiring soon", "low stock", "frequently used", an owner's name, or a medicine name.`;
}

// Concise plain-text summary of the current branch's inventory, sent along
// with each question so the model can answer about your actual data.
function buildInventoryContext() {
  const branchName = (branches[activeBranchId] && branches[activeBranchId].name) || 'Unknown';
  const parts = [`Today's date: ${new Date().toISOString().slice(0, 10)}`];

  // Branches
  const branchLines = branchOrder.map(id => {
    const b = branches[id];
    if (!b) return '';
    const tags = [id === activeBranchId ? 'current' : '', id === defaultBranchId ? 'default' : '']
      .filter(Boolean).join(', ');
    return `- ${b.name}${tags ? ` (${tags})` : ''}`;
  }).filter(Boolean);
  parts.push(`Branches:\n${branchLines.join('\n')}`);

  // Owners / categories / types / forms (Manage modal lists) for the active branch
  const ownerNames = customOwners.map(o => o.short).join(', ') || 'none';
  parts.push(
    `Active branch: ${branchName}\n` +
    `Owners: ${ownerNames}\n` +
    `Categories: ${customCategories.join(', ') || 'none'}\n` +
    `Types: ${customTypes.join(', ') || 'none'}\n` +
    `Forms: ${customForms.join(', ') || 'none'}`
  );

  // Owner Health Profiles (vitals/BMI/score) — placed just before the Health
  // Diary detail below, since the diary is what that score/BMI are derived from
  const profileOwners = customOwners.filter(o => o.key !== 'shared');
  if (!profileOwners.length) {
    parts.push('Owner Health Profiles: no owners yet.');
  } else {
    const profileLines = profileOwners.map(o => {
      const p = ownerProfiles[o.key];
      if (!p || (p.weight == null && p.height == null && !p.dob && !p.gender)) {
        return `- ${o.short}: profile not filled in yet.`;
      }
      const bmi = computeBMI(p.weight, p.height);
      const cat = bmiCategory(bmi);
      const age = calculateAge(p.dob);
      // Prefer the AI-personalized score already computed for the Owner
      // Health Profile modal if it's fresh; otherwise fall back to the same
      // instant local estimate the modal itself shows before that loads.
      const cachedInsight = profileInsightsCache[o.key];
      const score = (cachedInsight && cachedInsight.status === 'ready' && cachedInsight.data)
        ? cachedInsight.data.score
        : computeHealthScore(o.key, bmi);
      return `- ${o.short}: ${p.weight != null ? p.weight + ' kg' : 'weight not set'}, ` +
        `${p.height != null ? p.height + ' cm' : 'height not set'}` +
        `${age != null ? `, ${age}y old` : ''}${p.gender ? `, ${p.gender}` : ''}` +
        `${bmi != null ? `, BMI ${bmi.toFixed(1)} (${cat})` : ''}, health score ${score}/100`;
    });
    parts.push(`Owner Health Profiles:\n${profileLines.join('\n')}`);
  }

  // Health Diary (placed before Medicines since that list can get long)
  if (!healthDiary.length) {
    parts.push('Health Diary: no entries yet.');
  } else {
    const entries = healthDiary.slice().sort((a, b) => (a.date < b.date ? 1 : -1));
    const diaryLines = entries.map(e => {
      const ownerCfg = customOwners.find(o => o.key === e.owner);
      const ownerName = ownerCfg ? ownerCfg.short : e.owner;
      return `- ${e.date} | ${ownerName} | ${e.issue}${e.cured ? ` [RESOLVED/CURED${(e.checkInCount || 1) > 1 ? ` after ${e.checkInCount} days` : ''}]` : ((e.checkInCount || 1) > 1 ? ` [ongoing, day ${e.checkInCount}]` : '')}${e.medicines ? ` | took: ${e.medicines}` : ''}${doseSummaryText(e) ? ` | doses: ${doseSummaryText(e)}` : ''}`;
    });
    parts.push(`Health Diary (${entries.length} entries):\n${diaryLines.join('\n')}`);
  }

  // Quantity Log (last 20 add/delete/increase/decrease actions)
  if (!quantityLog.length) {
    parts.push('Quantity Log: no changes logged yet.');
  } else {
    const logLines = quantityLog.slice().reverse().map(e =>
      `- ${formatQtyLogTime(e.ts)} | ${e.action} | ${e.medName}${e.detail ? ` | ${e.detail}` : ''}`
    );
    parts.push(`Quantity Log (last ${logLines.length} changes):\n${logLines.join('\n')}`);
  }

  // Medicines
  if (!medicines.length) {
    parts.push('Medicines: none recorded yet.');
  } else {
    const lines = medicines.map(m => {
      const ownerCfg = customOwners.find(o => o.key === m.owner);
      const ownerName = ownerCfg ? ownerCfg.short : m.owner;
      const qty = m.quantity === 0 ? 'FINISHED' : `${m.quantity} ${m.quantityUnit}`;
      const exp = m.expiryDate || 'no expiry set';
      return `- #${String(m.serialId || '').padStart(2, '0')} ${m.name} | ${m.category} | ${m.type} | ${m.form} | ${qty} | owner: ${ownerName} | expiry: ${exp}${m.frequentlyUsed ? ' | frequently used' : ''}`;
    });
    parts.push(`Medicines (${medicines.length} total):\n${lines.join('\n')}`);
  }

  return parts.join('\n\n');
}

let _assistantBusy = false;
async function sendAssistantMessage() {
  if (_assistantBusy) return;
  const input = document.getElementById('assistantInput');
  if (!input) return;
  const msg = input.value.trim();
  if (!msg) return;
  input.value = '';
  appendAssistantMessage(msg, 'user');
  const loadingEl = appendAssistantMessage('Thinking…', 'bot', true);
  _assistantBusy = true;

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg, context: buildInventoryContext() })
    });
    let data = {};
    try { data = await res.json(); } catch (_) { /* non-JSON error page */ }
    if (loadingEl) loadingEl.remove();
    if (!res.ok) {
      // Fall back to local rule-based matching so a down/unconfigured API
      // doesn't leave the assistant completely useless.
      appendAssistantMessage(localAssistantAnswer(msg), 'bot');
      return;
    }
    appendAssistantMessage(data.reply || "Sorry, I couldn't generate a response.", 'bot');
  } catch (err) {
    if (loadingEl) loadingEl.remove();
    appendAssistantMessage(localAssistantAnswer(msg), 'bot');
    console.error('Assistant API error:', err);
  } finally {
    _assistantBusy = false;
  }
}
/* ── Global custom tooltip system: replaces native title= tooltips ── */
(function () {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return; // desktop/mouse only

  var tipEl = null, showTimer = null, currentTarget = null, suppressUntil = 0, mouseDownAt = 0;

  function ensureTip() {
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.className = 'mh-tooltip';
      tipEl.setAttribute('role', 'tooltip');
      document.body.appendChild(tipEl);
      // Self-correct if the box's true rendered size settles later than our
      // one-time measurement - e.g. the web font hasn't finished loading on
      // the very first tooltip shown after page load, so that first
      // measurement is based on a fallback font's (narrower) width; the box
      // then silently resizes once the real font swaps in a moment later,
      // and without this the arrow position (computed from the earlier,
      // now-stale width) is left pointing at the wrong spot - matching
      // exactly why this only ever showed up on the very first hover, never
      // the second.
      if (window.ResizeObserver) {
        new ResizeObserver(function () {
          if (currentTarget && tipEl.classList.contains('mh-tooltip-visible')) {
            positionTip(currentTarget);
          }
        }).observe(tipEl);
      }
    }
    return tipEl;
  }

  function positionTip(target) {
    var tip = ensureTip();
    var rect = target.getBoundingClientRect();
    var tipRect = tip.getBoundingClientRect();
    var top = rect.top - tipRect.height - 8, below = false;
    if (top < 8) { top = rect.bottom + 8; below = true; }

    var targetCenter = rect.left + rect.width / 2;
    var minCenter = tipRect.width / 2 + 8;
    var maxCenter = window.innerWidth - tipRect.width / 2 - 8;
    var left = Math.min(Math.max(targetCenter, minCenter), maxCenter);

    // Keep the arrow pointing at the real trigger even when the box itself
    // had to be nudged away from center to stay on-screen (long labels
    // near the viewport edge, e.g. "Ask MediHome Assistant").
    var visualLeftEdge = left - tipRect.width / 2;
    var arrowLeft = targetCenter - visualLeftEdge;
    arrowLeft = Math.min(Math.max(arrowLeft, 12), tipRect.width - 12);

    tip.style.top = top + 'px';
    tip.style.left = left + 'px';
    tip.style.setProperty('--arrow-left', arrowLeft + 'px');
    tip.classList.toggle('mh-tooltip-below', below);
  }

  function showTip(target, text) {
    var tip = ensureTip();
    tip.textContent = text;
    tip.classList.remove('mh-tooltip-visible');
    // Positioned once, inside the rAF, after the browser has laid out the
    // new text width - not before. An earlier version also positioned
    // synchronously right after setting the text (i.e. before that layout
    // was settled), then corrected it a frame later once the real width
    // was known - two different arrow positions computed a frame apart,
    // which is what showed up as the arrow visibly snapping left/right.
    requestAnimationFrame(function () {
      positionTip(target);
      tip.classList.add('mh-tooltip-visible');
    });
  }

  function hideTip() {
    if (tipEl) tipEl.classList.remove('mh-tooltip-visible');
    clearTimeout(showTimer);
    // Restore title so the element is still hoverable next time. The normal
    // mouseout/focusout path already does this; forced hides (click, tab
    // switch, window blur) bypass that path, so it needs doing here too -
    // otherwise a static element that never re-renders loses its tooltip
    // for good after the first click.
    if (currentTarget && currentTarget.dataset.mhTooltip) {
      currentTarget.setAttribute('title', currentTarget.dataset.mhTooltip);
    }
    currentTarget = null;
  }

  function onEnter(target, delay) {
    if (!target || target === currentTarget) return;
    // Browsers often re-fire mouseover on the element already under a
    // stationary cursor when the tab/window regains focus (recomputing
    // hover state), not just on real pointer movement. Without this, that
    // synthetic re-hover schedules the tooltip right back up a moment
    // after switching back to the tab, which reads as it never having
    // been dismissed. Ignored for a brief window after refocus; a real
    // mouse movement after that window still shows it normally.
    if (Date.now() < suppressUntil) return;
    var text = target.getAttribute('title');
    if (!text) return;
    target.dataset.mhTooltip = text;
    target.removeAttribute('title'); // suppress native tooltip
    currentTarget = target;
    clearTimeout(showTimer);
    showTimer = setTimeout(function () { showTip(target, text); }, delay);
  }

  document.addEventListener('mouseover', function (e) {
    onEnter(e.target.closest('[title]'), 350);
  });
  document.addEventListener('focusin', function (e) {
    // A click focuses its target too (in most browsers), which fired this
    // exact same handler a second time right alongside the click's own
    // hideTip() - two independent single-computation show cycles landing
    // a moment apart, which still looked like one double-adjustment even
    // after the earlier fix removed the duplicate positioning inside a
    // single show. The instant (0-delay) show here is only meant for
    // keyboard Tab navigation, so skip it when focus just happened because
    // of a mouse click - hover already covers the mouse case.
    if (Date.now() - mouseDownAt < 400) return;
    onEnter(e.target.closest('[title]'), 0);
  });

  document.addEventListener('mouseout', function (e) {
    var target = e.target.closest('[data-mh-tooltip]');
    if (!target) return;
    if (e.relatedTarget && target.contains(e.relatedTarget)) return;
    target.setAttribute('title', target.dataset.mhTooltip); // restore for resilience
    hideTip();
  });
  document.addEventListener('focusout', function (e) {
    var target = e.target.closest('[data-mh-tooltip]');
    if (target) { target.setAttribute('title', target.dataset.mhTooltip); hideTip(); }
  });

  document.addEventListener('scroll', function () {
    if (currentTarget && tipEl && tipEl.classList.contains('mh-tooltip-visible')) positionTip(currentTarget);
  }, true);
  window.addEventListener('resize', hideTip);

  // A click usually triggers a modal/action rather than moving the mouse
  // off the trigger, so no mouseout fires and the tooltip is left stuck
  // visible underneath whatever just opened. Same for switching browser
  // tabs or windows away and back — no mouse movement happens either, so
  // without this the same stale tooltip just resurfaces once the tab is
  // visible again, looking like a fresh bug rather than a leftover one.
  // mousedown fires before the button's own onclick runs, so the tooltip
  // is gone before any modal-opening code executes - click is kept too as
  // a belt-and-braces second pass for input types mousedown doesn't cover
  // (e.g. keyboard-activated buttons, which dispatch click directly).
  document.addEventListener('mousedown', function () {
    mouseDownAt = Date.now();
    hideTip();
  }, true);
  document.addEventListener('click', hideTip, true);
  document.addEventListener('visibilitychange', function () {
    hideTip();
    if (!document.hidden) suppressUntil = Date.now() + 400;
  });
  window.addEventListener('blur', hideTip);
  window.addEventListener('focus', function () {
    suppressUntil = Date.now() + 400;
  });

  // Exposed so modal-opening functions can force-dismiss the tooltip
  // directly and deterministically, rather than relying on generic
  // click/focus/visibility listeners to catch every timing edge case.
  window.mhHideTooltip = hideTip;
})();
