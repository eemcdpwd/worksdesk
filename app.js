(() => {
  'use strict';
  const seed = JSON.parse(JSON.stringify(window.INITIAL_DATA || {}));
  seed.works = seed.works || [];
  seed.schemes = seed.schemes || [];
  const initial = {works: seed.works.slice(), schemes: seed.schemes.slice()};
  let processBills = [];
  let supabase = null;
  let currentUser = null;
  let worksFromCloud = false, schemesFromCloud = false;
  // Editing is only safe once the records come from the database (not the fallback file).
  const canEditWorks = () => worksFromCloud || seed.works.length === 0;
  const canEditSchemes = () => schemesFromCloud || seed.schemes.length === 0;

  const $ = id => document.getElementById(id);
  const has = v => !(v === null || v === undefined || v === '' || !Number.isFinite(Number(v)));
  const num = v => has(v) ? Number(v) : 0;
  const inr = new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR', maximumFractionDigits: 0});
  const money = v => has(v) ? inr.format(Number(v)) : '—';
  const short = v => {
    if (!has(v)) return '—';
    const n = Number(v), a = Math.abs(n);
    if (a >= 1e7) return '₹' + (n / 1e7).toFixed(2) + ' Cr';
    if (a >= 1e5) return '₹' + (n / 1e5).toFixed(2) + ' L';
    return money(n);
  };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const key = s => String(s || 'received').toLowerCase().replace(/\s+/g, '-');
  const sum = (arr, f) => arr.reduce((a, x) => a + num(x[f]), 0);
  const fmtDate = d => { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : (d ? String(d) : '—'); };
  const fmtStamp = d => { try { return new Date(d).toLocaleString('en-IN', {dateStyle: 'medium', timeStyle: 'short'}); } catch (e) { return String(d); } };
  const shortDiv = d => String(d || '').replace('Agartala Sub-Division-', 'SD-');
  const STAGES = ['Received', 'Under Scrutiny', 'Passed', 'Payment Released', 'Returned'];
  const DEFAULT_DIVISIONS = ['Agartala Sub-Division-III (AGMC & GBPH)', 'Agartala Sub-Division-I (IGM & Others)'];
  const ordinal = n => { const v = n % 100; if (v >= 11 && v <= 13) return n + 'th'; return n + (['th', 'st', 'nd', 'rd'][n % 10] || 'th'); };
  const raSorted = o => Object.entries(o || {}).sort((a, b) => { const x = parseInt(a[0], 10), y = parseInt(b[0], 10); return (isNaN(x) ? 1e9 : x) - (isNaN(y) ? 1e9 : y); });
  const numOrNull = v => { v = String(v ?? '').trim(); return v === '' ? null : Number(v); };
  const textOrNull = v => { v = String(v ?? '').trim(); return v === '' ? null : v; };
  const auditText = (at, by) => at ? `Last edited ${fmtStamp(at)}${by ? ' by ' + by : ''}.` : '';

  /* ---------- navigation & global clicks ---------- */
  const VIEWS = ['overview', 'regular', 'schemes', 'process'];
  function showView(name) {
    if (!VIEWS.includes(name)) name = 'overview';
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === name));
    document.querySelectorAll('.tab').forEach(t => {
      const on = t.dataset.view === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-current', on ? 'page' : 'false');
    });
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', e => {
    const t = e.target;
    const tab = t.closest('.tab'); if (tab) { showView(tab.dataset.view); return; }
    const go = t.closest('[data-goto]'); if (go) { showView(go.dataset.goto); return; }
    const cl = t.closest('[data-close]'); if (cl) { closeM(cl.dataset.close); return; }
    const act = t.closest('[data-action]');
    if (act) {
      if (act.dataset.action === 'add-bill') openBill();
      if (act.dataset.action === 'add-work') openWork();
      if (act.dataset.action === 'add-scheme') openScheme();
      return;
    }
    const ew = t.closest('.edit-work'); if (ew) { openWork(ew.dataset.id); return; }
    const es = t.closest('.edit-scheme'); if (es) { openScheme(es.dataset.id); return; }
    const eb = t.closest('.edit-bill'); if (eb) { openBill(eb.dataset.id); return; }
  });

  /* ---------- toast & modal helpers ---------- */
  let toastTimer;
  function toast(msg, kind) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (kind === 'error' ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), kind === 'error' ? 6000 : 3500);
  }
  const openM = id => $(id).classList.add('show');
  const closeM = id => $(id).classList.remove('show');
  const anyModalOpen = () => !!document.querySelector('.modal-backdrop.show');
  document.addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.modal-backdrop.show').forEach(m => m.classList.remove('show')); });

  function guard(kind) {
    if (!currentUser || !supabase) return false;
    const blocked = (kind === 'works' && !canEditWorks()) || (kind === 'schemes' && !canEditSchemes());
    if (blocked) { toast('Editing is switched off until the data is in Supabase. Run the setup SQL, then reload.', 'error'); return false; }
    return true;
  }
  // Supabase silently updates 0 rows when a policy blocks the change; treat that as a failure.
  function checkWrite(r) {
    if (r.error) throw r.error;
    if (Array.isArray(r.data) && r.data.length === 0) throw new Error('The database did not accept this change. Run the latest setup SQL in Supabase to allow editing.');
    return r;
  }
  async function resolveDivisionId(name) {
    let {data: div, error} = await supabase.from('divisions').select('id').eq('division_name', name).maybeSingle();
    if (error) throw error;
    if (!div) { const r = await supabase.from('divisions').insert({division_name: name}).select('id').single(); if (r.error) throw r.error; div = r.data; }
    return div.id;
  }

  /* ---------- filter options ---------- */
  const divisions = () => {
    const d = [...new Set(initial.works.map(w => w.division).filter(Boolean))];
    return d.length ? d : DEFAULT_DIVISIONS;
  };
  function fillSelect(sel, items, allLabel) {
    const cur = sel.value;
    sel.innerHTML = (allLabel ? `<option value="all">${esc(allLabel)}</option>` : '') + items.map(i => `<option>${esc(i)}</option>`).join('');
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
  }
  const fillList = (id, items) => { $(id).innerHTML = items.map(i => `<option value="${esc(i)}"></option>`).join(''); };
  function populateFilters() {
    const divs = divisions();
    const types = [...new Set(initial.works.map(w => w.billType).filter(Boolean))].sort();
    fillSelect($('divisionFilter'), divs, 'All divisions');
    fillSelect($('workDivision'), divs, 'All divisions');
    fillSelect($('workStatus'), types, 'All bill types');
    fillSelect($('workContractor'), [...new Set(initial.works.map(w => w.contractor).filter(Boolean))].sort((a, b) => a.localeCompare(b)), 'All contractors');
    fillList('workNames', initial.works.map(w => w.workName).filter(Boolean));
    fillList('billTypes', types);
    fillList('schemeNames', [...new Set(['PM-DevINE', 'CSR', ...initial.schemes.map(s => s.scheme).filter(Boolean)])]);
  }

  /* ---------- overview ---------- */
  function renderOverview() {
    const d = $('divisionFilter').value;
    const arr = initial.works.filter(w => d === 'all' || w.division === d);
    const bill = sum(arr, 'billValue'), paid = sum(arr, 'paid'), bal = sum(arr, 'remaining');
    $('totalWorks').textContent = arr.length;
    $('billValue').textContent = short(bill);
    $('paymentMade').textContent = short(paid);
    $('balancePay').textContent = short(bal);
    const pct = bill > 0 ? Math.min(100, Math.max(0, paid / bill * 100)) : 0;
    $('posPaid').style.width = pct + '%';
    $('posDue').style.width = (bill > 0 ? 100 - pct : 0) + '%';
    $('posNote').textContent = bill > 0
      ? `${pct.toFixed(1)}% of the up-to-date bill value has been paid. Balance is as recorded in the register.`
      : 'No bill values are recorded for this selection.';

    $('divisionRows').innerHTML = divisions().map(name => {
      const a = initial.works.filter(w => w.division === name);
      const b = sum(a, 'billValue'), p = sum(a, 'paid'), r = sum(a, 'remaining');
      const pc = b > 0 ? Math.min(100, p / b * 100) : 0;
      return `<div class="div-row"><div class="div-name">${esc(name)}</div>
        <div class="bar-track" aria-hidden="true"><span class="seg paid" style="width:${pc}%"></span><span class="seg due" style="width:${b > 0 ? 100 - pc : 0}%"></span></div>
        <div class="div-figs"><span>Billed <b>${short(b)}</b></span><span>Paid <b>${short(p)}</b></span><span>Balance <b>${short(r)}</b></span><span>${a.length} works</span></div></div>`;
    }).join('') || '<p class="empty">No works loaded.</p>';

    $('pipeline').innerHTML = processBills.length
      ? `<ul class="stages">${STAGES.map(s => {
          const a = processBills.filter(b => b.status === s);
          return `<li><span class="dot st-${key(s)}"></span><span>${esc(s)}</span><span class="stage-n">${a.length}</span><span class="stage-amt">${a.length ? short(sum(a, 'amount')) : ''}</span></li>`;
        }).join('')}</ul>`
      : '<div class="empty"><p>No bills are being tracked yet.</p><button class="btn" data-action="add-bill" type="button">Add the first bill</button></div>';

    const top = [...arr].filter(w => num(w.remaining) > 0).sort((a, b) => num(b.remaining) - num(a.remaining)).slice(0, 8);
    $('topBalances').innerHTML = top.length
      ? top.map(w => `<tr><td><div class="work-name">${esc(w.workName)}</div></td><td>${esc(w.contractor || '—')}</td><td class="num due">${money(w.remaining)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="empty-table">No pending balances in this selection.</td></tr>';

    $('schemeMini').innerHTML = initial.schemes.map(s =>
      `<div class="mini-row"><div><b>${esc(s.scheme)} · ${esc(s.agreementLabel)}</b><br><span>${esc(s.contractor || 'Agency not specified')}</span></div><div class="num"><b>${short(s.totalPaid)}</b><br><span>paid</span></div></div>`
    ).join('') || '<p class="empty">No scheme agreements loaded.</p>';

    $('processCount').textContent = processBills.length;
  }

  /* ---------- regular works ---------- */
  const SORTS = {
    'tender-desc': (a, b) => num(b.w.tenderValue) - num(a.w.tenderValue),
    'tender-asc': (a, b) => num(a.w.tenderValue) - num(b.w.tenderValue),
    'bill-desc': (a, b) => num(b.w.billValue) - num(a.w.billValue),
    'paid-desc': (a, b) => num(b.w.paid) - num(a.w.paid),
    'balance-desc': (a, b) => num(b.w.remaining) - num(a.w.remaining),
    'contractor-asc': (a, b) => String(a.w.contractor || '').localeCompare(String(b.w.contractor || ''))
  };
  function renderWorkRows() {
    const q = $('workSearch').value.toLowerCase().trim();
    const div = $('workDivision').value, typ = $('workStatus').value, con = $('workContractor').value;
    const min = $('workMinAmount').value, max = $('workMaxAmount').value;
    let rows = initial.works.map((w, i) => ({w, i})).filter(({w}) => {
      const blob = [w.workName, w.contractor, w.tenderValue, w.billValue, w.paid, w.remaining, w.billType, w.division, w.agreementNo, w.id].join(' ').toLowerCase();
      const amt = has(w.billValue) ? Number(w.billValue) : num(w.tenderValue);
      return (!q || blob.includes(q)) && (div === 'all' || w.division === div) && (typ === 'all' || w.billType === typ) &&
        (con === 'all' || w.contractor === con) && (min === '' || amt >= Number(min)) && (max === '' || amt <= Number(max));
    });
    const sorter = SORTS[$('workSort').value];
    if (sorter) rows.sort(sorter);
    const arr = rows.map(r => r.w);
    const editable = canEditWorks();
    $('workResultCount').textContent = `${arr.length} of ${initial.works.length} records`;
    $('workSub').textContent = `Search, filter and edit all ${initial.works.length} work records`;
    $('workRows').innerHTML = arr.length ? arr.map(w => {
      const meta = [w.id, w.agreementNo, w.receivedDate ? 'Bill received ' + fmtDate(w.receivedDate) : ''].filter(Boolean).map(esc).join(' · ');
      const due = num(w.remaining) > 0;
      return `<tr><td><div class="work-name">${esc(w.workName)}</div><div class="work-meta">${meta}</div></td>
        <td><span class="pill" title="${esc(w.division)}">${esc(shortDiv(w.division))}</span></td>
        <td>${esc(w.contractor || '—')}</td>
        <td class="num">${money(w.tenderValue)}</td><td class="num">${money(w.billValue)}</td>
        <td>${esc(w.billType || '—')}</td>
        <td class="num">${money(w.paid)}</td>
        <td class="num ${due ? 'due' : 'settled'}">${money(w.remaining)}</td>
        <td class="actions">${editable && w.dbId ? `<button class="edit edit-work" data-id="${esc(w.dbId)}" type="button">Edit</button>` : ''}</td></tr>`;
    }).join('') : '<tr><td colspan="9" class="empty-table">No records match. Try a broader search or clear the filters.</td></tr>';
    $('workTotals').innerHTML = arr.length
      ? `<tr><td colspan="3">Total of ${arr.length} record${arr.length === 1 ? '' : 's'}</td><td class="num">${money(sum(arr, 'tenderValue'))}</td><td class="num">${money(sum(arr, 'billValue'))}</td><td></td><td class="num">${money(sum(arr, 'paid'))}</td><td class="num">${money(sum(arr, 'remaining'))}</td><td></td></tr>`
      : '';
  }
  $('clearWorkFilters').addEventListener('click', () => {
    $('workSearch').value = ''; $('workDivision').value = 'all'; $('workStatus').value = 'all'; $('workContractor').value = 'all';
    $('workMinAmount').value = ''; $('workMaxAmount').value = ''; $('workSort').value = 'default';
    renderWorkRows();
  });

  /* ---------- schemes ---------- */
  function renderSchemes() {
    const S = initial.schemes, editable = canEditSchemes();
    $('schemeSummary').innerHTML =
      `<div class="pos-cell"><span class="pos-label">Agreements</span><strong>${S.length}</strong></div>
       <div class="pos-cell"><span class="pos-label">Total paid</span><strong class="c-paid">${short(sum(S, 'totalPaid'))}</strong></div>
       <div class="pos-cell"><span class="pos-label">Pending bill amount</span><strong class="c-due">${short(sum(S, 'pendingBillAmount'))}</strong></div>`;
    $('schemeList').innerHTML = S.map((s, i) => {
      const ra = raSorted(s.raBills);
      const recorded = ra.filter(([, v]) => has(v) && Number(v) !== 0).length;
      return `<article class="agreement">
        <div class="agreement-head"><div><span class="pill">${esc(s.scheme)} · ${esc(s.agreementLabel)}</span>
          <h2>${esc(s.workName || 'Work description not recorded')}</h2>
          <p class="agreement-meta">${esc(s.contractor || 'Agency not specified')} · ${esc(s.agreementNo || 'Agreement number not recorded')}</p></div>
          ${editable && s.dbId ? `<button class="btn small edit-scheme" data-id="${esc(s.dbId)}" type="button">Edit</button>` : ''}</div>
        <dl class="facts">
          <div class="fact"><dt>Agreement value</dt><dd>${money(s.agreementValue)}</dd></div>
          <div class="fact"><dt>Tender value</dt><dd>${money(s.tenderValue)}</dd></div>
          <div class="fact"><dt>Total paid</dt><dd>${money(s.totalPaid)}</dd></div>
          <div class="fact"><dt>Pending bill amount</dt><dd>${money(s.pendingBillAmount)}</dd></div>
          <div class="fact"><dt>Mobilisation advance released</dt><dd>${money(num(s.advance1) + num(s.advance2))}</dd></div>
          <div class="fact"><dt>Advance recovered</dt><dd>${money(s.advanceRecovered)}</dd></div>
          <div class="fact"><dt>Pending bill no(s).</dt><dd>${esc(s.pendingBillNos ?? '—')}</dd></div>
          <div class="fact"><dt>Present status</dt><dd>${esc(s.status || '—')}</dd></div>
        </dl>
        <details class="ra"${i === 0 ? ' open' : ''}><summary>RA bills (${recorded} recorded)</summary>
          <div class="ra-grid">${ra.map(([k, v]) => `<div><span>${esc(k)}</span><b>${has(v) ? money(v) : '—'}</b></div>`).join('')}</div></details>
      </article>`;
    }).join('') || '<div class="panel"><p class="empty">No scheme agreements loaded.</p></div>';
  }

  /* ---------- in-process bills ---------- */
  function renderProcess() {
    const q = $('processSearch').value.toLowerCase().trim(), f = $('processFilter').value;
    const arr = processBills.filter(b => (f === 'all' || b.status === f) &&
      (!q || [b.workName, b.contractor, b.billNo, b.division, b.pendingWith, b.remarks, b.amount].join(' ').toLowerCase().includes(q)));
    $('pTotal').textContent = processBills.length;
    $('pAmount').textContent = short(sum(processBills, 'amount'));
    $('pPassed').textContent = processBills.filter(b => ['Passed', 'Payment Released'].includes(b.status)).length;
    $('pReturned').textContent = processBills.filter(b => b.status === 'Returned').length;
    $('processCount').textContent = processBills.length;
    $('processRows').innerHTML = arr.map(b => `<tr>
      <td><div class="work-name">${esc(b.billNo || 'Bill')}</div><div class="work-meta">${esc(b.workName)}</div></td>
      <td><span class="pill" title="${esc(b.division)}">${esc(shortDiv(b.division) || '—')}</span></td>
      <td>${esc(b.contractor || '—')}</td><td>${fmtDate(b.receivedDate)}</td>
      <td class="num">${money(b.amount)}</td>
      <td><select class="status-select st-${key(b.status)}" data-id="${esc(b.id)}" aria-label="Status">${STAGES.map(s => `<option${b.status === s ? ' selected' : ''}>${s}</option>`).join('')}</select></td>
      <td>${esc(b.pendingWith || '—')}</td><td>${esc(b.remarks || '—')}</td>
      <td class="actions"><button class="edit edit-bill" data-id="${esc(b.id)}" type="button">Edit</button><button class="remove delete-bill" data-id="${esc(b.id)}" type="button">Remove</button></td></tr>`).join('');
    $('processEmpty').style.display = arr.length ? 'none' : 'block';
    $('processEmpty').textContent = processBills.length ? 'No bills match this search.' : 'No bills yet. Use “Add in-process bill” when a bill is received.';
  }

  /* ---------- bill form (add + edit) ---------- */
  function openBill(id) {
    if (!guard('works')) return;
    const f = $('billForm'); f.reset();
    $('formMessage').textContent = '';
    fillSelect($('billDivision'), [...divisions(), 'Other Division']);
    const b = id ? processBills.find(x => String(x.id) === String(id)) : null;
    const edit = !!b;
    f.elements.billId.value = edit ? b.id : '';
    $('modalTitle').textContent = edit ? 'Edit bill' : 'Add in-process bill';
    $('modalSub').textContent = edit ? 'Change the bill details. The work itself is edited in Regular works.' : 'Enter the bill details and where it is now.';
    f.elements.workName.readOnly = edit; f.elements.contractor.readOnly = edit; f.elements.division.disabled = edit;
    if (edit) {
      f.elements.workName.value = b.workName; f.elements.contractor.value = b.contractor || '';
      if (![...f.elements.division.options].some(o => o.value === b.division)) f.elements.division.add(new Option(b.division || 'Unassigned', b.division || ''), 0);
      f.elements.division.value = b.division;
      f.elements.billNo.value = b.billNo || ''; f.elements.amount.value = b.amount ?? '';
      f.elements.receivedDate.value = b.receivedDate || ''; f.elements.status.value = b.status || 'Received';
      f.elements.pendingWith.value = b.pendingWith || ''; f.elements.remarks.value = b.remarks || '';
    }
    $('billAudit').textContent = edit ? auditText(b.updatedAt, b.updatedBy) : '';
    openM('billModal');
    setTimeout(() => (edit ? f.elements.billNo : f.elements.workName).focus(), 0);
  }
  // choosing an existing work name fills its division and contractor
  $('billForm').elements.workName.addEventListener('change', e => {
    const f = $('billForm'); if (f.elements.billId.value) return;
    const w = initial.works.find(x => x.workName === e.target.value);
    if (!w) return;
    if ([...f.elements.division.options].some(o => o.value === w.division)) f.elements.division.value = w.division;
    if (!f.elements.contractor.value) f.elements.contractor.value = w.contractor || '';
  });
  $('billForm').addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!supabase || !currentUser) { $('formMessage').textContent = 'Please sign in first.'; return; }
    const fd = new FormData(form), g = n => String(fd.get(n) ?? '').trim();
    const btn = $('saveBill');
    btn.disabled = true; btn.textContent = 'Saving…'; $('formMessage').textContent = '';
    try {
      const fields = {bill_number: textOrNull(g('billNo')), bill_amount: Number(g('amount')), received_date: g('receivedDate'), status: g('status'), current_stage: g('status'), pending_with: textOrNull(g('pendingWith')), remarks: textOrNull(g('remarks'))};
      if (g('billId')) {
        checkWrite(await supabase.from('bills').update(fields).eq('id', g('billId')).select('id'));
      } else {
        const divId = await resolveDivisionId(g('division'));
        let {data: work, error: we} = await supabase.from('works').select('id').eq('work_name', g('workName')).eq('division_id', divId).maybeSingle();
        if (we) throw we;
        if (!work) { const r = await supabase.from('works').insert({division_id: divId, work_name: g('workName'), agency_name: textOrNull(g('contractor'))}).select('id').single(); if (r.error) throw r.error; work = r.data; }
        const r = await supabase.from('bills').insert({work_id: work.id, bill_type: null, ...fields}).select('id').single();
        if (r.error) throw r.error;
      }
      const wasEdit = !!g('billId');
      form.reset(); closeM('billModal');
      await refresh(); toast(wasEdit ? 'Bill updated' : 'Bill saved');
    } catch (err) {
      $('formMessage').textContent = 'Could not save the bill: ' + (err.message || 'Unknown error');
    } finally { btn.disabled = false; btn.textContent = 'Save bill'; }
  });

  /* ---------- work form (add + edit + delete) ---------- */
  function workDivisionOptions(selected) {
    const sel = $('workFormDivision');
    const divs = divisions();
    if (selected && !divs.includes(selected)) divs.unshift(selected);
    sel.innerHTML = divs.map(d => `<option>${esc(d)}</option>`).join('') + '<option value="__new">＋ New division…</option>';
    if (selected) sel.value = selected;
    $('newDivisionWrap').hidden = sel.value !== '__new';
  }
  $('workFormDivision').addEventListener('change', e => {
    $('newDivisionWrap').hidden = e.target.value !== '__new';
    if (e.target.value === '__new') $('workForm').elements.newDivision.focus();
  });
  $('calcBalance').addEventListener('click', () => {
    const f = $('workForm');
    f.elements.remaining.value = (num(f.elements.billValue.value) - num(f.elements.paid.value)).toFixed(2).replace(/\.00$/, '');
  });
  function openWork(id) {
    if (!guard('works')) return;
    const f = $('workForm'); f.reset();
    $('workMessage').textContent = '';
    const w = id ? initial.works.find(x => String(x.dbId) === String(id)) : null;
    workDivisionOptions(w ? w.division : '');
    f.elements.dbId.value = w ? w.dbId : '';
    $('workModalTitle').textContent = w ? 'Edit work' : 'Add work';
    $('deleteWork').hidden = !w;
    if (w) {
      f.elements.workName.value = w.workName || ''; f.elements.contractor.value = w.contractor || '';
      f.elements.agreementNo.value = w.agreementNo || ''; f.elements.tenderValue.value = w.tenderValue ?? '';
      f.elements.billValue.value = w.billValue ?? ''; f.elements.billType.value = w.billType || '';
      f.elements.receivedDate.value = w.receivedDate || ''; f.elements.paid.value = w.paid ?? '';
      f.elements.remaining.value = w.remaining ?? '';
    }
    $('workAudit').textContent = w ? (auditText(w.updatedAt, w.updatedBy) || 'Not edited on the website yet.') : '';
    openM('workModal');
    setTimeout(() => f.elements.workName.focus(), 0);
  }
  $('workForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.currentTarget, fd = new FormData(f), g = n => String(fd.get(n) ?? '').trim();
    const btn = $('saveWork');
    let divName = g('division'); if (divName === '__new') divName = g('newDivision');
    if (!divName) { $('workMessage').textContent = 'Enter the division name.'; return; }
    btn.disabled = true; btn.textContent = 'Saving…'; $('workMessage').textContent = '';
    try {
      const row = {
        division_id: await resolveDivisionId(divName), work_name: g('workName'), agency_name: textOrNull(g('contractor')),
        agreement_number: textOrNull(g('agreementNo')), tender_value: numOrNull(g('tenderValue')),
        upto_date_bill_value: numOrNull(g('billValue')), latest_bill_type: textOrNull(g('billType')),
        latest_bill_received_date: g('receivedDate') || null, payment_till_now: numOrNull(g('paid')),
        remaining_to_be_paid: numOrNull(g('remaining'))
      };
      const id = g('dbId');
      if (id) checkWrite(await supabase.from('works').update(row).eq('id', id).select('id'));
      else { const r = await supabase.from('works').insert(row).select('id').single(); if (r.error) throw r.error; }
      closeM('workModal'); await refresh(); toast(id ? 'Work updated' : 'Work added');
    } catch (err) {
      $('workMessage').textContent = 'Could not save the work: ' + (err.message || 'Unknown error');
    } finally { btn.disabled = false; btn.textContent = 'Save work'; }
  });
  $('deleteWork').addEventListener('click', async () => {
    const id = $('workForm').elements.dbId.value; if (!id) return;
    const linked = processBills.filter(b => String(b.workId) === String(id)).length;
    if (!confirm('Delete this work from the register?' + (linked ? `\n\nIts ${linked} in-process bill${linked === 1 ? '' : 's'} will also be deleted.` : '') + '\n\nThis cannot be undone.')) return;
    try {
      let r = await supabase.from('works').delete().eq('id', id).select('id');
      if (r.error && r.error.code === '23503' && linked) {
        await supabase.from('bills').delete().eq('work_id', id);
        r = await supabase.from('works').delete().eq('id', id).select('id');
      }
      checkWrite(r);
      closeM('workModal'); await refresh(); toast('Work deleted');
    } catch (err) { $('workMessage').textContent = 'Could not delete: ' + (err.message || 'Unknown error'); }
  });

  /* ---------- scheme form (add + edit + delete) ---------- */
  function addRaRow(label, amount) {
    const row = document.createElement('div'); row.className = 'ra-edit-row';
    const l = document.createElement('input'); l.className = 'ra-label'; l.placeholder = 'e.g. 11th RA Bill'; l.setAttribute('aria-label', 'RA bill name'); l.value = label || '';
    const a = document.createElement('input'); a.className = 'ra-amount'; a.type = 'number'; a.step = '0.01'; a.placeholder = 'Amount ₹'; a.setAttribute('aria-label', 'RA bill amount'); a.value = (amount === null || amount === undefined) ? '' : amount;
    const r = document.createElement('button'); r.type = 'button'; r.className = 'remove ra-remove'; r.textContent = 'Remove';
    r.addEventListener('click', () => row.remove());
    row.append(l, a, r); $('raEdit').appendChild(row);
    return row;
  }
  $('addRaRow').addEventListener('click', () => {
    const labels = [...document.querySelectorAll('#raEdit .ra-label')].map(i => parseInt(i.value, 10)).filter(n => !isNaN(n));
    const next = labels.length ? Math.max(...labels) + 1 : 1;
    addRaRow(`${ordinal(next)} RA Bill`, '').querySelector('.ra-amount').focus();
  });
  function openScheme(id) {
    if (!guard('schemes')) return;
    const f = $('schemeForm'); f.reset(); $('raEdit').innerHTML = ''; $('schemeMessage').textContent = '';
    const s = id ? initial.schemes.find(x => String(x.dbId) === String(id)) : null;
    f.elements.dbId.value = s ? s.dbId : '';
    $('schemeModalTitle').textContent = s ? 'Edit agreement' : 'Add agreement';
    $('deleteScheme').hidden = !s;
    if (s) {
      const m = {scheme: 'scheme', agreementLabel: 'agreementLabel', workName: 'workName', contractor: 'contractor', agreementNo: 'agreementNo', agreementValue: 'agreementValue', tenderValue: 'tenderValue', advance1: 'advance1', advance2: 'advance2', advanceRecovered: 'advanceRecovered', totalPaid: 'totalPaid', pendingBillNos: 'pendingBillNos', pendingBillAmount: 'pendingBillAmount', balanceAmount: 'balanceAmount', status: 'status'};
      Object.keys(m).forEach(k => { f.elements[k].value = s[m[k]] ?? ''; });
      raSorted(s.raBills).forEach(([k, v]) => addRaRow(k, v));
    } else addRaRow('1st RA Bill', '');
    $('schemeAudit').textContent = s ? (auditText(s.updatedAt, s.updatedBy) || 'Not edited on the website yet.') : '';
    openM('schemeModal');
    setTimeout(() => f.elements.scheme.focus(), 0);
  }
  $('schemeForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.currentTarget, fd = new FormData(f), g = n => String(fd.get(n) ?? '').trim();
    const btn = $('saveScheme');
    const ra = {};
    for (const row of document.querySelectorAll('#raEdit .ra-edit-row')) {
      const label = row.querySelector('.ra-label').value.trim(); if (!label) continue;
      if (label in ra) { $('schemeMessage').textContent = `RA bill “${label}” is listed twice.`; return; }
      ra[label] = numOrNull(row.querySelector('.ra-amount').value);
    }
    btn.disabled = true; btn.textContent = 'Saving…'; $('schemeMessage').textContent = '';
    try {
      const row = {
        scheme: g('scheme'), agreement_label: textOrNull(g('agreementLabel')), agreement_number: textOrNull(g('agreementNo')),
        work_name: g('workName'), agency_name: textOrNull(g('contractor')), agreement_value: numOrNull(g('agreementValue')),
        tender_value: numOrNull(g('tenderValue')), advance1: numOrNull(g('advance1')), advance2: numOrNull(g('advance2')),
        advance_recovered: numOrNull(g('advanceRecovered')), total_paid: numOrNull(g('totalPaid')),
        pending_bill_numbers: textOrNull(g('pendingBillNos')), pending_bill_amount: numOrNull(g('pendingBillAmount')),
        balance_amount: numOrNull(g('balanceAmount')), status: textOrNull(g('status')), ra_bills: ra
      };
      const id = g('dbId');
      if (id) checkWrite(await supabase.from('schemes').update(row).eq('id', id).select('id'));
      else { const r = await supabase.from('schemes').insert(row).select('id').single(); if (r.error) throw r.error; }
      closeM('schemeModal'); await refresh(); toast(id ? 'Agreement updated' : 'Agreement added');
    } catch (err) {
      $('schemeMessage').textContent = 'Could not save the agreement: ' + (err.message || 'Unknown error');
    } finally { btn.disabled = false; btn.textContent = 'Save agreement'; }
  });
  $('deleteScheme').addEventListener('click', async () => {
    const id = $('schemeForm').elements.dbId.value; if (!id) return;
    if (!confirm('Delete this agreement and all its RA bill figures?\n\nThis cannot be undone.')) return;
    try {
      checkWrite(await supabase.from('schemes').delete().eq('id', id).select('id'));
      closeM('schemeModal'); await refresh(); toast('Agreement deleted');
    } catch (err) { $('schemeMessage').textContent = 'Could not delete: ' + (err.message || 'Unknown error'); }
  });

  /* ---------- inline status change and bill removal ---------- */
  $('processRows').addEventListener('change', async e => {
    const s = e.target.closest('.status-select'); if (!s) return;
    try {
      checkWrite(await supabase.from('bills').update({status: s.value, current_stage: s.value}).eq('id', s.dataset.id).select('id'));
      toast('Status updated');
    } catch (err) { toast('Could not update status: ' + (err.message || err), 'error'); }
    await refresh();
  });
  $('processRows').addEventListener('click', async e => {
    const b = e.target.closest('.delete-bill'); if (!b) return;
    if (!confirm('Remove this bill entry from the shared register?')) return;
    try {
      checkWrite(await supabase.from('bills').delete().eq('id', b.dataset.id).select('id'));
      toast('Bill removed');
    } catch (err) { toast('Could not remove: ' + (err.message || err), 'error'); }
    await refresh();
  });

  $('divisionFilter').addEventListener('change', renderOverview);
  ['workSearch', 'workDivision', 'workStatus', 'workContractor', 'workMinAmount', 'workMaxAmount', 'workSort'].forEach(id => $(id).addEventListener('input', renderWorkRows));
  ['processSearch', 'processFilter'].forEach(id => $(id).addEventListener('input', renderProcess));

  /* ---------- Supabase ---------- */
  async function loadCloudData() {
    const wr = await supabase.from('works').select('*, divisions(division_name)').order('id');
    if (wr.error) throw wr.error;
    worksFromCloud = !!(wr.data && wr.data.length);
    initial.works = worksFromCloud
      ? wr.data.map(w => ({dbId: w.id, id: w.source_record_id || String(w.id), division: w.divisions?.division_name || 'Unassigned', workName: w.work_name, contractor: w.agency_name, tenderValue: w.tender_value, billValue: w.upto_date_bill_value, billType: w.latest_bill_type, receivedDate: w.latest_bill_received_date, paid: w.payment_till_now, remaining: w.remaining_to_be_paid, agreementNo: w.agreement_number || '', updatedAt: w.updated_at, updatedBy: w.updated_by}))
      : seed.works.slice();
    const sr = await supabase.from('schemes').select('*').order('id');
    if (sr.error) throw sr.error;
    schemesFromCloud = !!(sr.data && sr.data.length);
    initial.schemes = schemesFromCloud
      ? sr.data.map(s => ({dbId: s.id, id: s.source_record_id, scheme: s.scheme, agreementLabel: s.agreement_label, agreementNo: s.agreement_number, workName: s.work_name, contractor: s.agency_name, agreementValue: s.agreement_value, tenderValue: s.tender_value, advance1: s.advance1, advance2: s.advance2, raBills: s.ra_bills || {}, totalPaid: s.total_paid, pendingBillNos: s.pending_bill_numbers, pendingBillAmount: s.pending_bill_amount, balanceAmount: s.balance_amount, status: s.status, advanceRecovered: s.advance_recovered, source: s.source, updatedAt: s.updated_at, updatedBy: s.updated_by}))
      : seed.schemes.slice();
    const br = await supabase.from('bills').select('*, works(work_name,agency_name,divisions(division_name))').order('created_at', {ascending: false});
    if (br.error) throw br.error;
    processBills = (br.data || []).map(b => ({id: String(b.id), workId: b.work_id, billNo: b.bill_number, workName: b.works?.work_name || '', division: b.works?.divisions?.division_name || '', contractor: b.works?.agency_name || '', receivedDate: b.received_date, amount: b.bill_amount, status: b.status, pendingWith: b.pending_with, remarks: b.remarks, updatedAt: b.updated_at, updatedBy: b.updated_by}));
  }

  function renderAll() { populateFilters(); renderOverview(); renderWorkRows(); renderSchemes(); renderProcess(); }

  async function refresh() {
    try {
      await loadCloudData();
      const off = !canEditWorks() || !canEditSchemes();
      $('dataBanner').hidden = !off;
      if (off) $('dataBannerText').textContent = 'The database has no ' + [!canEditWorks() && 'works', !canEditSchemes() && 'scheme agreements'].filter(Boolean).join(' or ') + ' yet, so the imported file is shown and editing is switched off. Run the setup SQL in Supabase, then try again.';
    } catch (err) {
      $('dataBanner').hidden = false;
      $('dataBannerText').textContent = 'The database could not be read: ' + (err.message || err) + (initial.works.length ? '. Showing the imported file instead.' : '.');
    }
    renderAll();
  }
  $('retryLoad').addEventListener('click', refresh);

  // keep every user's screen current without stealing focus from someone typing
  const idle = () => currentUser && !document.hidden && !anyModalOpen() && !document.activeElement?.matches?.('input,select,textarea');
  setInterval(() => { if (idle()) refresh(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (idle()) refresh(); });

  const lock = on => document.body.classList.toggle('locked', on);
  async function enterApp(session) {
    currentUser = session?.user || null;
    if (!currentUser) { lock(true); return; }
    lock(false);
    $('userEmail').textContent = currentUser.email || '';
    await refresh();
  }

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!supabase) return;
    const btn = $('loginSubmit');
    btn.disabled = true;
    $('loginMessage').textContent = 'Signing in…';
    const d = Object.fromEntries(new FormData(e.currentTarget).entries());
    const {data, error} = await supabase.auth.signInWithPassword({email: d.email, password: d.password});
    btn.disabled = false;
    if (error) { $('loginMessage').textContent = error.message; return; }
    $('loginMessage').textContent = '';
    await enterApp(data.session);
  });
  $('signOutBtn').addEventListener('click', async () => {
    if (supabase) await supabase.auth.signOut();
    currentUser = null; showView('overview'); lock(true);
  });

  if (window.supabase && window.WORKSDESK_SUPABASE_URL && window.WORKSDESK_SUPABASE_ANON_KEY) {
    supabase = window.supabase.createClient(window.WORKSDESK_SUPABASE_URL, window.WORKSDESK_SUPABASE_ANON_KEY);
    supabase.auth.getSession().then(({data}) => enterApp(data.session));
    supabase.auth.onAuthStateChange((_event, session) => { if (!session) { currentUser = null; lock(true); } });
  } else {
    $('loginMessage').textContent = 'Supabase configuration is missing.';
  }
})();
