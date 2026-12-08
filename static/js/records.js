(() => {
  const { $, esc, api, toast, icon, setCsrfToken } = window.CLAMS;
  const KEY = 'clams-record-history-v1';
  const DASHBOARD_KEY = 'clams-prototype-v1';

  const types = {
    asset: {
      fields: [
        ['Operation', 'operation', 'select', ['Add', 'Update']],
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Category', 'category', 'select', []],
        ['Brand', 'brand', 'text'],
        ['Model', 'model', 'text'],
        ['Serial Number', 'serialNumber', 'text'],
        ['Purchase Date', 'purchaseDate', 'date'],
        ['Purchase Cost', 'purchaseCost', 'number'],
        ['Location', 'location', 'select', []],
        ['Condition', 'condition', 'select', ['Good', 'Under Maintenance', 'Defective']],
        ['Status', 'status', 'select', ['Available', 'Assigned', 'Under Maintenance', 'Defective']],
        ['Description', 'description', 'textarea'],
      ],
    },
    assignment: {
      fields: [
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Recipient Name', 'recipient', 'text'],
        ['Recipient Type', 'recipientType', 'select', ['Laboratory Personnel', 'Instructor', 'Student']],
        ['Assignment Date', 'assignmentDate', 'date'],
        ['Expected Return Date', 'expectedReturnDate', 'date'],
        ['Assignment Notes', 'assignmentNotes', 'textarea'],
      ],
    },
    borrowing: {
      fields: [
        ['Borrower Name', 'borrower', 'text'],
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Borrow Date', 'borrowDate', 'date'],
        ['Expected Return Date', 'expectedReturnDate', 'date'],
        ['Actual Return Date', 'actualReturnDate', 'date'],
        ['Borrowing Status', 'borrowingStatus', 'select', ['Borrowed', 'Returned', 'Overdue']],
        ['Borrowing Notes', 'borrowingNotes', 'textarea'],
      ],
    },
    maintenance: {
      fields: [
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Problem Reported', 'problem', 'textarea'],
        ['Date Reported', 'dateReported', 'date'],
        ['Assigned Technician', 'technician', 'text'],
        ['Maintenance Status', 'maintenanceStatus', 'select', ['Pending', 'In Progress', 'Repaired', 'Unrepairable']],
        ['Repair Notes', 'repairNotes', 'textarea'],
      ],
    },
  };

  let rows = [];
  let isAdmin = false;

  async function loadRecords() {
    rows = await api('/api/record-history');
    renderHistory();
  }

  function fieldMarkup([label, name, kind, options]) {
    let input;
    if (kind === 'select') {
      const req = ['operation', 'category', 'location', 'condition', 'status', 'recipientType', 'borrowingStatus', 'maintenanceStatus'].includes(name);
      input = `<select name="${name}" ${req ? 'required' : ''}>${options
        .map((v, i) => `<option value="${esc(v)}" ${i === 0 ? 'selected' : ''}>${esc(v)}</option>`)
        .join('')}</select>`;
    } else if (kind === 'textarea') {
      input = `<textarea name="${name}" ${name === 'problem' ? 'required' : ''} placeholder="Enter ${label.toLowerCase()}"></textarea>`;
    } else {
      const req = ['assetTag', 'equipmentName', 'recipient', 'borrower', 'technician'].includes(name);
      const reqDate = ['purchaseDate', 'assignmentDate', 'borrowDate', 'dateReported'].includes(name);
      input = `<input name="${name}" type="${kind}" ${req || reqDate ? 'required' : ''} ${
        kind === 'number' ? 'min="0" step="0.01"' : ''
      } placeholder="${kind === 'date' ? '' : 'Enter ' + label.toLowerCase()}">`;
    }

    const full =
      kind === 'textarea' ||
      ['category', 'location', 'status', 'condition', 'maintenanceStatus', 'borrowingStatus'].includes(name);

    return `<div class="field ${full ? 'full' : ''}"><label>${label}${
      input.includes('required') ? ' <span class="required">*</span>' : ''
    }</label>${input}</div>`;
  }

  function renderFields() {
    const type = $('#recordType').value;
    $('#typeFields').innerHTML = `<div class="form-grid">${types[type].fields.map(fieldMarkup).join('')}</div>`;
  }

  function recordSummary(r) {
    const d = r.data || {};
    const pairs = {
      asset: [
        ['Operation', d.operation],
        ['Asset Tag', d.assetTag],
        ['Equipment', d.equipmentName],
        ['Category', d.category],
        ['Brand / Model', [d.brand, d.model].filter(Boolean).join(' ')],
        ['Serial', d.serialNumber],
        ['Location', d.location],
        ['Condition', d.condition],
        ['Status', d.status],
        ['Purchase', d.purchaseDate],
        ['Cost', d.purchaseCost],
        ['Description', d.description],
      ],
      assignment: [
        ['Asset Tag', d.assetTag],
        ['Equipment', d.equipmentName],
        ['Recipient', d.recipient],
        ['Type', d.recipientType],
        ['Assigned', d.assignmentDate],
        ['Expected return', d.expectedReturnDate],
        ['Notes', d.assignmentNotes],
      ],
      borrowing: [
        ['Borrower', d.borrower],
        ['Asset Tag', d.assetTag],
        ['Equipment', d.equipmentName],
        ['Borrowed', d.borrowDate],
        ['Expected return', d.expectedReturnDate],
        ['Actual return', d.actualReturnDate],
        ['Status', d.borrowingStatus],
        ['Notes', d.borrowingNotes],
      ],
      maintenance: [
        ['Asset Tag', d.assetTag],
        ['Equipment', d.equipmentName],
        ['Problem', d.problem],
        ['Reported', d.dateReported],
        ['Technician', d.technician],
        ['Status', d.maintenanceStatus],
        ['Repair notes', d.repairNotes],
      ],
    }[r.type] || [];

    return pairs
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}: ${v}`)
      .join(' \u00b7 ');
  }

  function renderHistory() {
    const filter = $('#typeFilter').value;
    const shown = rows.filter((r) => !filter || r.type === filter);
    $('#recordCount').textContent = `${rows.length} saved entr${rows.length === 1 ? 'y' : 'ies'} in shared database`;
    $('#historyRows').innerHTML = shown.length
      ? shown
          .map(
            (r) => `
          <tr>
            <td>${esc(new Date(r.createdAt).toLocaleString())}</td>
            <td><span class="type-tag">${esc(r.type)}</span></td>
            <td>${esc(recordSummary(r))}</td>
            <td class="reason-cell">${esc(r.reason)}</td>
            <td>${
              isAdmin
                ? `<button class="delete" data-delete="${esc(r.id)}" title="Archive this record" aria-label="Archive record">${icon('folder')}</button>`
                : ''
            }</td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="empty">No records yet. Submit a form to start the history.</td></tr>';
  }

  $('#recordType').onchange = renderFields;
  $('#typeFilter').onchange = renderHistory;
  $('#recordForm').onreset = () => setTimeout(renderFields, 0);

  $('#recordForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!e.currentTarget.reportValidity()) return;
    const values = Object.fromEntries(new FormData(e.currentTarget));
    const type = values.type;
    const reason = (values.reason || '').trim();
    delete values.type;
    delete values.reason;
    if (!reason) {
      $('#reason').focus();
      return;
    }

    const record = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      type,
      data: values,
      reason,
      createdAt: new Date().toISOString(),
    };

    try {
      await api('/api/record-history', 'POST', { ...record, apply: true });
      await loadRecords();
      e.currentTarget.reset();
      $('#recordType').value = type;
      renderFields();
      toast('Record saved to the shared database');
    } catch (error) {
      toast(error.message);
    }
  };

  $('#historyRows').onclick = async (e) => {
    const btn = e.target.closest('[data-delete]');
    if (!btn || !confirm('Archive this history record? The underlying asset and operational records are retained.')) return;
    try {
      await api(`/api/record-history/${encodeURIComponent(btn.dataset.delete)}`, 'DELETE');
      await loadRecords();
      toast('History record archived');
    } catch (error) {
      toast(error.message);
    }
  };

  $('#importLegacy').onclick = async () => {
    if (
      !confirm(
        "Import this browser's saved dashboard assets and Asset Records history into the shared database? Existing database rows are kept, matching asset tags are not overwritten, and browser storage remains untouched."
      )
    ) {
      return;
    }
    try {
      const local = JSON.parse(localStorage.getItem(KEY) || '[]');
      const dashboard = JSON.parse(localStorage.getItem(DASHBOARD_KEY) || 'null');
      const clean = Array.isArray(local)
        ? local.filter((r) => r && r.id && r.type && r.data && r.reason && r.createdAt && !String(r.id).startsWith('sample-'))
        : [];
      if (!clean.length && !dashboard) {
        toast('No saved browser data was found.');
        return;
      }
      if (clean.length > 500) {
        for (let i = 0; i < clean.length; i += 500) {
          await api('/api/record-history', 'POST', {
            records: clean.slice(i, i + 500),
            dashboard: i === 0 ? dashboard : null,
          });
        }
      } else {
        await api('/api/record-history', 'POST', { records: clean, dashboard });
      }
      await loadRecords();
      toast('Browser records imported. Original browser data was kept.');
    } catch (error) {
      toast(error.message);
    }
  };

  $('#exportRecords').onclick = () => {
    const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'clams-record-history.json';
    link.click();
    URL.revokeObjectURL(url);
    toast('Shared record history exported');
  };

  $('#printRecords').onclick = () => window.print();

  async function start() {
    try {
      const session = await api('/api/session');
      setCsrfToken(session.csrf);
      isAdmin = session.role === 'Administrator';
      const state = await api('/api/bootstrap');
      types.asset.fields.find((f) => f[1] === 'category')[3] = state.categories
        .filter((c) => c.active)
        .map((c) => c.name);
      types.asset.fields.find((f) => f[1] === 'location')[3] = state.locations.map((l) => l.name);
      await loadRecords();
      renderFields();
    } catch (error) {
      toast(error.message || 'Sign in to access shared records.');
    }
  }

  start();
})();
