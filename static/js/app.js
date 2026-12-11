(() => {
  const { $, esc, api, toast, icon, qrSvg, setCsrfToken, getCsrfToken } = window.CLAMS;
  const LEGACY_HISTORY_KEY = 'clams-record-history-v1';
  const LEGACY_DASHBOARD_KEY = 'clams-prototype-v1';

  let currentUser = null;
  let state = null;
  let recordHistory = [];
  let page = 'dashboard';

  // Per-view filter state
  let inventoryQuery = '';
  let inventoryCategory = '';
  let inventoryStatus = '';
  let borrowedFilter = '';
  let activityQuery = '';
  let activityActionFilter = '';
  let recordsFilter = '';
  let recordsQuery = '';
  let userQuery = '';
  let userRoleFilter = '';
  let currentRecordType = 'asset';

  const navGroups = [
    {
      label: 'Overview',
      items: [['dashboard', 'Dashboard', 'house']],
    },
    {
      label: 'Inventory',
      items: [
        ['inventory', 'Asset Inventory', 'boxes'],
        ['categories', 'Categories', 'layers'],
        ['locations', 'Locations', 'pin'],
      ],
    },
    {
      label: 'Operations',
      items: [
        ['assignment', 'Asset Assignment', 'swap'],
        ['borrowed', 'Borrowed Equipment', 'hand'],
        ['maintenance', 'Maintenance', 'wrench'],
      ],
    },
    {
      label: 'Insights & Audit',
      items: [
        ['reports', 'Reports', 'chart'],
        ['activity', 'Activity Log', 'clock'],
        ['records', 'Asset Records', 'filePlus'],
      ],
    },
    {
      label: 'Administration',
      items: [['users', 'User Management', 'users']],
    },
  ];
  const pages = navGroups.flatMap((g) => g.items);

  const canWrite = () =>
    currentUser && ['Administrator', 'Laboratory Technician'].includes(currentUser.role);

  const canAssign = () =>
    currentUser && ['Administrator', 'Laboratory Technician', 'Instructor'].includes(currentUser.role);

  const isAdmin = () => currentUser && currentUser.role === 'Administrator';

  const isBasicUser = () => currentUser && currentUser.role === 'User';

  const canReportMaintenance = () =>
    currentUser && ['Administrator', 'Laboratory Technician', 'Instructor', 'User'].includes(currentUser.role);

  const canForwardMaintenance = () =>
    currentUser && ['Administrator', 'Instructor'].includes(currentUser.role);

  function visibleNavGroups() {
    if (isBasicUser()) {
      return [
        { label: 'Overview', items: [['dashboard', 'Dashboard', 'house']] },
        {
          label: 'Lab Equipment',
          items: [
            ['inventory', 'Asset Inventory', 'boxes'],
            ['borrowed', 'Borrowed Equipment', 'hand'],
            ['maintenance', 'Report & Maintenance', 'wrench'],
          ],
        },
        { label: 'Account', items: [['account', 'My Account', 'users']] },
      ];
    }
    if (currentUser && currentUser.role === 'Instructor') {
      return [
        { label: 'Overview', items: [['dashboard', 'Dashboard', 'house']] },
        {
          label: 'Inventory',
          items: [
            ['inventory', 'Asset Inventory', 'boxes'],
            ['categories', 'Categories', 'layers'],
            ['locations', 'Locations', 'pin'],
          ],
        },
        {
          label: 'Operations',
          items: [
            ['assignment', 'Asset Assignment', 'swap'],
            ['borrowed', 'Borrowed Equipment', 'hand'],
            ['maintenance', 'Maintenance', 'wrench'],
          ],
        },
        { label: 'Insights', items: [['reports', 'Reports', 'chart']] },
        { label: 'Account', items: [['account', 'My Account', 'users']] },
      ];
    }
    return navGroups.map((group) =>
      group.label === 'Administration' && !isAdmin()
        ? { label: 'Account', items: [['account', 'My Account', 'users']] }
        : group
    );
  }

  function renderNav() {
    const groups = visibleNavGroups();
    $('#nav').innerHTML = groups
      .map(
        (group) => `
      <div class="nav-group">
        <div class="nav-label">${esc(group.label)}</div>
        ${group.items
          .map(
            ([key, label, iconName]) =>
              `<button data-page="${key}" class="${key === page ? 'active' : ''}">${icon(iconName)}${label}</button>`
          )
          .join('')}
      </div>`
      )
      .join('');
  }

  const todayIso = () => new Date().toISOString().slice(0, 10);

  function renderSkeleton() {
    $('#content').innerHTML = `
      <div class="skeleton-grid">
        <div class="skeleton-card"></div>
        <div class="skeleton-card"></div>
        <div class="skeleton-card"></div>
        <div class="skeleton-card"></div>
        <div class="skeleton-card"></div>
      </div>
      <div class="dashboard-grid">
        <div class="skeleton-panel"></div>
        <div class="skeleton-panel"></div>
      </div>`;
  }

  function showError(message) {
    $('#content').innerHTML = `
      <section class="panel">
        <div class="panel-title">Dashboard data unavailable</div>
        <div class="panel-sub">${esc(message)}</div>
        <button class="btn btn-primary" data-page="records" style="margin-top:16px">
          Open Asset Records
        </button>
      </section>`;
  }

  function pageHead(title, subtitle, action = '') {
    return `
      <div class="page-head view-enter">
        <div>
          <h1>${esc(title)}</h1>
          <p>${esc(subtitle)}</p>
        </div>
        ${action}
      </div>`;
  }

  function badge(value) {
    const cls = /available|good|active|returned|completed/i.test(value)
      ? 'green'
      : /maintenance|inspection|repair|pending/i.test(value)
        ? 'orange'
        : /defective|overdue|unrepairable|inactive/i.test(value)
          ? 'red'
          : 'blue';
    return `<span class="tag tag-${cls}">${esc(value)}</span>`;
  }

  function emptyRow(colspan, message, ctaHtml = '') {
    return `<tr><td colspan="${colspan}" class="empty"><div class="empty-state">${icon('folder')}<span>${esc(message)}</span>${ctaHtml}</div></td></tr>`;
  }

  function assignmentStatusLabel(item) {
    if (item.returned_at) return 'Returned';
    if (item.expected_return && item.expected_return < todayIso()) return 'Overdue';
    return 'Active';
  }

  function animateCounters() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    document.querySelectorAll('[data-count]').forEach((el) => {
      const target = Number(el.dataset.count) || 0;
      const suffix = el.dataset.suffix || '';
      const start = performance.now();
      const duration = 360;
      function frame(now) {
        const progress = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        el.textContent = `${Math.round(target * eased)}${suffix}`;
        if (progress < 1) requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  }

  function downloadCsv(filename, headers, rows) {
    const escapeCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${filename}`);
  }

  function renderDashboard(data, history) {
    const assets = data.assets;
    const categories = data.categories;
    const locations = data.locations;
    const count = (status) => assets.filter((asset) => asset.status === status).length;
    const total = assets.length;
    const available = count('Available');
    const assigned = count('Assigned');
    const maintenance = count('Under Maintenance');
    const defective = count('Defective');
    const goodPct = total ? Math.round(((total - defective) / total) * 100) : 0;

    const cards = [
      ['Total assets', total, 'boxes', 'Active inventory'],
      ['Available', available, 'checkCircle', 'Ready for assignment'],
      ['Assigned', assigned, 'swap', 'Currently in use'],
      ['Under maintenance', maintenance, 'wrench', 'Service in progress'],
      ['Defective', defective, 'alert', 'Needs attention'],
    ];

    const colors = ['#3e6edb', '#60a6dc', '#7d76cf', '#51b89a', '#f0ae52', '#eb7779', '#b7c3d2'];
    const groups = categories.map((category) => ({
      name: category.name,
      count: assets.filter((asset) => asset.category === category.name).length,
    }));
    const categoryTotal = groups.reduce((sum, item) => sum + item.count, 0);

    let angle = 0;
    const segments = groups
      .map((item, index) => {
        const from = angle;
        angle += categoryTotal ? (item.count / categoryTotal) * 100 : 0;
        return `${colors[index % colors.length]} ${from}% ${angle}%`;
      })
      .join(', ');

    const recentActivities = history
      .slice(0, 5)
      .map((record) => {
        const d = record.data || {};
        const tag = d.assetTag || d.tag || '\u2014';
        const name = d.equipmentName || assets.find((asset) => asset.tag === tag)?.name || 'Equipment';
        const actions = {
          asset: d.operation === 'Update' ? 'Asset updated' : 'Asset added',
          assignment: 'Equipment assigned',
          borrowing: d.borrowingStatus === 'Returned' ? 'Equipment returned' : 'Equipment borrowed',
          maintenance: 'Maintenance reported',
        };
        const person =
          record.type === 'assignment'
            ? d.recipient
            : record.type === 'borrowing'
              ? d.borrower
              : record.type === 'maintenance'
                ? d.technician
                : 'Asset Records';
        return {
          tag,
          name,
          activity: actions[record.type] || record.type,
          date: (record.createdAt || '').slice(0, 10),
          person: person || 'Asset Records',
        };
      })
      .map(
        (item) => `
        <tr>
          <td><b>${esc(item.tag)}</b></td>
          <td>${esc(item.name)}</td>
          <td>${esc(item.activity)}</td>
          <td>${esc(item.date)}</td>
          <td>${esc(item.person)}</td>
        </tr>`
      )
      .join('');

    const locationsHtml = locations
      .map((location) => {
        const totalAtLocation = assets.filter((asset) => asset.location === location.name).length;
        return `
          <div class="lab-row">
            <span class="lab-icon">${icon('pin')}</span>
            <div class="lab-info">
              <b>${esc(location.name)}</b>
              <small>${totalAtLocation} asset${totalAtLocation === 1 ? '' : 's'}</small>
            </div>
            <span class="lab-count">${totalAtLocation}</span>
          </div>`;
      })
      .join('');

    const quickActions = canWrite()
      ? `<div class="toolbar">
           <button class="btn" data-action="add-asset">${icon('plus')} Add asset</button>
           <button class="btn" data-page="assignment">${icon('swap')} Assign</button>
           <button class="btn" data-action="add-maintenance">${icon('wrench')} Maintenance</button>
           <button class="btn btn-primary" data-page="records">${icon('filePlus')} Asset Records</button>
         </div>`
      : canAssign()
        ? `<div class="toolbar">
             <button class="btn" data-page="assignment">${icon('swap')} Assign Equipment</button>
             <button class="btn btn-primary" data-action="add-maintenance">${icon('wrench')} Report Issue</button>
           </div>`
        : `<div class="toolbar">
             <button class="btn btn-primary" data-action="add-maintenance">${icon('wrench')} Report Defective / Issue</button>
           </div>`;

    $('#content').innerHTML = `
      <div class="page-head view-enter">
        <div>
          <h1>Dashboard</h1>
          <p>Read-only overview calculated from Asset Records.</p>
        </div>
        ${quickActions}
      </div>
      <section class="stats">
        ${cards
          .map(
            (card, index) => `
          <article class="stat">
            <div class="stat-top">
              <span class="stat-label">${card[0]}</span>
              <span class="stat-icon" style="${
                index === 3
                  ? 'background:var(--orange-bg);color:var(--orange)'
                  : index === 4
                    ? 'background:var(--red-bg);color:var(--red)'
                    : ''
              }">${icon(card[2])}</span>
            </div>
            <div class="stat-value" data-count="${card[1]}">${card[1]}</div>
            <div class="stat-foot">${card[3]}</div>
          </article>`
          )
          .join('')}
      </section>
      <div class="dashboard-grid">
        <section class="panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Asset Distribution</div>
              <div class="panel-sub">Equipment by category</div>
            </div>
          </div>
          <div class="chart-wrap">
            <div class="donut" style="background:conic-gradient(${categoryTotal ? segments : '#e8edf2 0% 100%'})">
              <div class="donut-label">
                <b data-count="${total}">${total}</b>
                <span>Total assets</span>
              </div>
            </div>
            <div class="legend">
              ${
                groups
                  .map(
                    (group, index) => `
                <div class="legend-row">
                  <span class="legend-dot" style="background:${colors[index % colors.length]}"></span>
                  ${esc(group.name)}
                  <b style="margin-left:auto;color:#27374b">${group.count}</b>
                </div>`
                  )
                  .join('') || '<span class="muted">No categories recorded.</span>'
              }
            </div>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Equipment Condition</div>
              <div class="panel-sub">Current operational status</div>
            </div>
          </div>
          <div class="condition-kpi">
            <b data-count="${goodPct}" data-suffix="%">${goodPct}%</b><span>in good standing</span>
          </div>
          <div class="barlist">
            ${[
              ['Good condition', assets.filter((asset) => asset.condition === 'Good').length, ''],
              ['Under maintenance', maintenance, 'maintenance'],
              ['Defective', defective, 'defective'],
            ]
              .map(
                (item) => `
              <div>
                <div class="bar-label"><span>${item[0]}</span><b>${item[1]}</b></div>
                <div class="bar ${item[2]}"><span style="width:${total ? Math.max(item[1] ? 2 : 0, (item[1] / total) * 100) : 0}%"></span></div>
              </div>`
              )
              .join('')}
          </div>
        </section>
      </div>
      <div class="wide-grid">
        <section class="panel table-panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Recent Activities</div>
              <div class="panel-sub">Latest updates from Asset Records</div>
            </div>
            <a class="panel-action" href="#records" data-page="records">View records ${icon('arrowRight')}</a>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Asset ID</th>
                  <th>Equipment Name</th>
                  <th>Activity</th>
                  <th>Date</th>
                  <th>Responsible Person</th>
                </tr>
              </thead>
              <tbody>${recentActivities || emptyRow(5, 'No recent activity yet.')}</tbody>
            </table>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Laboratory Overview</div>
              <div class="panel-sub">Asset count by location</div>
            </div>
            <a class="panel-action" href="#records" data-page="records">View records</a>
          </div>
          <div class="lab-list">${locationsHtml || '<div class="muted">No locations recorded.</div>'}</div>
        </section>
      </div>`;

    animateCounters();
  }

  function assetsTableRows(rows) {
    if (rows.length) {
      return rows
        .map(
          (asset) => `
        <tr>
          <td><b>${esc(asset.tag)}</b></td>
          <td>${esc(asset.name)}</td>
          <td>${esc(asset.category)}</td>
          <td>${esc(asset.brand || '')} ${esc(asset.model || '')}</td>
          <td>${esc(asset.serial || '')}</td>
          <td>${esc(asset.location)}</td>
          <td>${badge(asset.condition)}</td>
          <td>${badge(asset.status)}</td>
          <td>
            <div class="action-group">
              <button class="btn btn-sm btn-icon" data-action="view-asset" data-id="${asset.id}" title="View details & timeline" aria-label="View details">${icon('eye')}</button>
              <button class="btn btn-sm btn-icon" data-action="label-asset" data-id="${asset.id}" title="Printable QR label" aria-label="Printable QR label">${icon('qr')}</button>
              ${canReportMaintenance() ? `<button class="btn btn-sm btn-icon" data-action="report-asset-issue" data-id="${asset.id}" title="Report defective / issue" aria-label="Report issue">${icon('wrench')}</button>` : ''}
              ${canWrite() ? `<button class="btn btn-sm btn-icon" data-action="edit-asset" data-id="${asset.id}" title="Edit asset" aria-label="Edit asset">${icon('edit')}</button>` : ''}
              ${isAdmin() ? `<button class="btn btn-sm btn-icon btn-danger" data-action="archive-asset" data-id="${asset.id}" title="Archive asset" aria-label="Archive asset">${icon('archive')}</button>` : ''}
            </div>
          </td>
        </tr>`
        )
        .join('');
    }
    const cta = canWrite()
      ? '<button class="btn btn-sm btn-primary" data-action="add-asset">Add your first asset</button>'
      : '';
    return emptyRow(9, 'No matching assets recorded.', cta);
  }

  function filteredAssets() {
    const q = inventoryQuery.trim().toLowerCase();
    return state.assets.filter((asset) => {
      if (inventoryCategory && asset.category !== inventoryCategory) return false;
      if (inventoryStatus && asset.status !== inventoryStatus) return false;
      if (!q) return true;
      return [asset.tag, asset.name, asset.category, asset.brand, asset.model, asset.serial, asset.location, asset.status]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }

  function inventoryView() {
    const total = state.assets.length;
    const available = state.assets.filter((a) => a.status === 'Available').length;
    const assigned = state.assets.filter((a) => a.status === 'Assigned').length;
    const service = state.assets.filter((a) => ['Under Maintenance', 'Defective'].includes(a.status)).length;
    const rows = filteredAssets();

    const toolbar = `
      <div class="toolbar">
        <input id="inventorySearch" type="search" placeholder="Search tag, name, location..." value="${esc(inventoryQuery)}">
        <select id="inventoryCategoryFilter" aria-label="Filter by category">
          <option value="">All categories</option>
          ${state.categories.map((c) => `<option value="${esc(c.name)}" ${inventoryCategory === c.name ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
        <select id="inventoryStatusFilter" aria-label="Filter by status">
          <option value="">All statuses</option>
          ${['Available', 'Assigned', 'Under Maintenance', 'Defective']
            .map((s) => `<option value="${s}" ${inventoryStatus === s ? 'selected' : ''}>${s}</option>`)
            .join('')}
        </select>
        <button class="btn btn-icon" data-action="export-inventory-csv" title="Export CSV" aria-label="Export CSV">${icon('download')}</button>
        ${canWrite() ? `<button class="btn btn-primary btn-icon" data-action="add-asset" title="Add asset" aria-label="Add asset">${icon('plus')}</button>` : ''}
      </div>`;

    const cards = [
      ['Total assets', total, 'boxes', 'Active inventory', ''],
      ['Available', available, 'checkCircle', 'Ready to deploy', 'background:var(--green-bg);color:var(--green)'],
      ['Assigned', assigned, 'swap', 'Currently in use', ''],
      ['Needs service', service, 'wrench', 'Maintenance / defective', 'background:var(--orange-bg);color:var(--orange)'],
    ];

    return `
      ${pageHead('Asset Inventory', 'Assets currently stored in SQLite.', toolbar)}
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon" style="${style}">${icon(ic)}</span></div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${foot}</div>
          </article>`
          )
          .join('')}
      </section>
      <section class="panel table-panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">Equipment records</div>
            <div class="panel-sub" id="inventoryCount">${rows.length} of ${total} active assets</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Asset Tag</th>
                <th>Name</th>
                <th>Category</th>
                <th>Brand / Model</th>
                <th>Serial</th>
                <th>Location</th>
                <th>Condition</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="inventoryBody">${assetsTableRows(rows)}</tbody>
          </table>
        </div>
      </section>`;
  }

  function categoriesView() {
    const total = state.categories.length;
    const active = state.categories.filter((c) => c.active).length;
    const archived = total - active;
    const totalAssets = state.assets.length;
    const actionBtn = isAdmin() ? `<button class="btn btn-primary btn-icon" data-action="add-category" title="Add category" aria-label="Add category">${icon('plus')}</button>` : '';
    const cta = isAdmin() ? '<button class="btn btn-sm btn-primary" data-action="add-category">Add category</button>' : '';

    const cards = [
      ['Total categories', total, 'layers', 'Configured groups', ''],
      ['Active', active, 'checkCircle', 'Available in forms', 'background:var(--green-bg);color:var(--green)'],
      ['Archived', archived, 'archive', 'Hidden from new entries', 'background:var(--orange-bg);color:var(--orange)'],
      ['Total assets', totalAssets, 'boxes', 'Across all categories', ''],
    ];

    return `
      ${pageHead('Categories', 'Categories used by asset records.', actionBtn)}
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon" style="${style}">${icon(ic)}</span></div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${foot}</div>
          </article>`
          )
          .join('')}
      </section>
      <div class="wide-grid">
        <section class="panel table-panel">
          <div class="panel-head">
            <div><div class="panel-title">Category Directory</div><div class="panel-sub">${total} categories</div></div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Name</th><th>Assets</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                ${
                  state.categories
                    .map(
                      (category) => `
                  <tr>
                    <td><b>${esc(category.name)}</b></td>
                    <td>${state.assets.filter((asset) => asset.category === category.name).length}</td>
                    <td>${badge(category.active ? 'Active' : 'Archived')}</td>
                    <td>
                      <div class="action-group">
                        ${isAdmin() ? `<button class="btn btn-sm btn-icon" data-action="edit-category" data-id="${category.id}" title="Edit category" aria-label="Edit category">${icon('edit')}</button>` : ''}
                        ${
                          isAdmin()
                            ? `<button class="btn btn-sm btn-icon ${category.active ? 'btn-danger' : ''}" data-action="toggle-category" data-id="${category.id}" title="${category.active ? 'Archive category' : 'Activate category'}" aria-label="${category.active ? 'Archive category' : 'Activate category'}">${icon(category.active ? 'archive' : 'checkCircle')}</button>`
                            : ''
                        }
                      </div>
                    </td>
                  </tr>`
                    )
                    .join('') || emptyRow(4, 'No categories yet.', cta)
                }
              </tbody>
            </table>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div><div class="panel-title">Asset Count by Category</div><div class="panel-sub">Share of inventory</div></div>
          </div>
          <div class="barlist">
            ${state.categories
              .map((cat) => {
                const cnt = state.assets.filter((a) => a.category === cat.name).length;
                return `
                  <div>
                    <div class="bar-label"><span>${esc(cat.name)}</span><b>${cnt}</b></div>
                    <div class="bar blue"><span style="width:${totalAssets ? Math.max(cnt ? 4 : 0, (cnt / totalAssets) * 100) : 0}%"></span></div>
                  </div>`;
              })
              .join('') || '<div class="muted">No categories yet.</div>'}
          </div>
        </section>
      </div>`;
  }

  function locationsView() {
    const total = state.locations.length;
    const totalAssets = state.assets.length;
    const counts = state.locations.map((l) => ({
      ...l,
      count: state.assets.filter((a) => a.location === l.name).length,
    }));
    const populated = counts.filter((l) => l.count > 0).length;
    const topLoc = counts.slice().sort((a, b) => b.count - a.count)[0];
    const actionBtn = isAdmin() ? `<button class="btn btn-primary btn-icon" data-action="add-location" title="Add location" aria-label="Add location">${icon('plus')}</button>` : '';
    const cta = isAdmin() ? '<button class="btn btn-sm btn-primary" data-action="add-location">Add location</button>' : '';

    const cards = [
      ['Total locations', total, 'pin', 'Registered labs & rooms', ''],
      ['Active labs', populated, 'checkCircle', 'Containing 1+ assets', 'background:var(--green-bg);color:var(--green)'],
      ['Placed assets', totalAssets, 'boxes', 'Assigned to locations', ''],
      ['Top lab count', topLoc ? topLoc.count : 0, 'chart', topLoc ? topLoc.name : 'No locations', 'background:var(--orange-bg);color:var(--orange)'],
    ];

    return `
      ${pageHead('Locations', 'Registered laboratories and asset placement.', actionBtn)}
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon" style="${style}">${icon(ic)}</span></div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${esc(foot)}</div>
          </article>`
          )
          .join('')}
      </section>
      <div class="wide-grid">
        <section class="panel table-panel">
          <div class="panel-head">
            <div><div class="panel-title">Laboratory Directory</div><div class="panel-sub">${total} locations</div></div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Name</th><th>Description</th><th>Assets</th><th>Actions</th></tr>
              </thead>
              <tbody>
                ${
                  counts
                    .map(
                      (location) => `
                  <tr>
                    <td><b>${esc(location.name)}</b></td>
                    <td>${esc(location.description || '\u2014')}</td>
                    <td><b>${location.count}</b></td>
                    <td>
                      <div class="action-group">
                        ${isAdmin() ? `<button class="btn btn-sm btn-icon" data-action="edit-location" data-id="${location.id}" title="Edit location" aria-label="Edit location">${icon('edit')}</button>` : ''}
                        ${isAdmin() ? `<button class="btn btn-sm btn-icon btn-danger" data-action="delete-location" data-id="${location.id}" title="Delete location" aria-label="Delete location">${icon('trash')}</button>` : ''}
                      </div>
                    </td>
                  </tr>`
                    )
                    .join('') || emptyRow(4, 'No locations yet.', cta)
                }
              </tbody>
            </table>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div><div class="panel-title">Space Utilization</div><div class="panel-sub">Assets per laboratory</div></div>
          </div>
          <div class="barlist">
            ${counts
              .map(
                (loc) => `
              <div>
                <div class="bar-label"><span>${esc(loc.name)}</span><b>${loc.count}</b></div>
                <div class="bar"><span style="width:${totalAssets ? Math.max(loc.count ? 4 : 0, (loc.count / totalAssets) * 100) : 0}%"></span></div>
              </div>`
              )
              .join('') || '<div class="muted">No locations yet.</div>'}
          </div>
        </section>
      </div>`;
  }

  function assignmentTable(rows = state.assignments, title = 'Assignment history') {
    return `
      <section class="panel table-panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">${esc(title)}</div>
            <div class="panel-sub">${rows.length} records</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Asset</th>
                <th>Recipient</th>
                <th>Role</th>
                <th>Assigned</th>
                <th>Expected return</th>
                <th>Returned</th>
                <th>Remarks</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${
                rows
                  .map((item) => {
                    const statusLabel = assignmentStatusLabel(item);
                    return `
                <tr>
                  <td><b>${esc(item.tag)}</b></td>
                  <td>${esc(item.recipient)}</td>
                  <td>${esc(item.role)}</td>
                  <td>${esc(item.assigned_at)}</td>
                  <td>${esc(item.expected_return || '\u2014')}</td>
                  <td>${esc(item.returned_at || '\u2014')}</td>
                  <td>${esc(item.remarks || '')}</td>
                  <td>${badge(statusLabel)}</td>
                  <td>${!item.returned_at && canAssign() ? `<button class="btn btn-sm btn-icon" data-action="return-assignment" data-id="${item.id}" title="Mark as returned" aria-label="Mark as returned">${icon('checkCircle')}</button>` : ''}</td>
                </tr>`;
                  })
                  .join('') || emptyRow(9, 'No matching assignment records.')
              }
            </tbody>
          </table>
        </div>
      </section>`;
  }

  function assignmentStatsHtml() {
    const total = state.assignments.length;
    const active = state.assignments.filter((i) => assignmentStatusLabel(i) === 'Active').length;
    const overdue = state.assignments.filter((i) => assignmentStatusLabel(i) === 'Overdue').length;
    const returned = state.assignments.filter((i) => assignmentStatusLabel(i) === 'Returned').length;
    const cards = [
      ['Total records', total, 'swap', 'Assignment & loan log', ''],
      ['Active', active, 'hand', 'Currently checked out', ''],
      ['Overdue', overdue, 'alert', 'Past expected return', 'background:var(--red-bg);color:var(--red)'],
      ['Returned', returned, 'checkCircle', 'Completed & returned', 'background:var(--green-bg);color:var(--green)'],
    ];
    return `
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon" style="${style}">${icon(ic)}</span></div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${foot}</div>
          </article>`
          )
          .join('')}
      </section>`;
  }

  function assignmentView() {
    const formSection = canAssign()
      ? `
      <section class="panel" style="margin-bottom:17px">
        <div class="panel-title">New assignment</div>
        <form id="assignmentForm">
          <div class="form-grid" style="margin-top:14px">
            <div class="field">
              <label>Available equipment</label>
              <select name="asset_id" required>
                ${
                  state.assets.filter((asset) => asset.status === 'Available' && asset.condition === 'Good').length
                    ? state.assets
                        .filter((asset) => asset.status === 'Available' && asset.condition === 'Good')
                        .map((asset) => `<option value="${asset.id}">${esc(asset.tag)} \u2014 ${esc(asset.name)}</option>`)
                        .join('')
                    : '<option value="" disabled selected>No available assets</option>'
                }
              </select>
            </div>
            <div class="field">
              <label>Recipient</label>
              <input name="recipient" required>
            </div>
            <div class="field">
              <label>Role</label>
              <select name="role">
                <option>Laboratory Personnel</option>
                <option>Instructor</option>
                <option>Student</option>
              </select>
            </div>
            <div class="field">
              <label>Assignment date</label>
              <input name="assigned_at" type="date" required value="${todayIso()}">
            </div>
            <div class="field">
              <label>Expected return</label>
              <input name="expected_return" type="date">
            </div>
            <div class="field full">
              <label>Remarks</label>
              <textarea name="remarks"></textarea>
            </div>
          </div>
          <button class="btn btn-primary">${icon('checkCircle')} Confirm assignment</button>
        </form>
      </section>`
      : '';

    return `${pageHead('Asset Assignment', 'Assign available equipment and preserve return history.')}${assignmentStatsHtml()}<div class="assign-grid">${formSection}${assignmentTable()}</div>`;
  }

  function borrowedView() {
    const filtered = state.assignments.filter((item) => {
      if (!borrowedFilter) return true;
      return assignmentStatusLabel(item) === borrowedFilter;
    });
    const toolbar = `
      <div class="toolbar">
        <select id="borrowedStatusFilter" aria-label="Filter borrowed equipment">
          <option value="">All statuses</option>
          ${['Active', 'Overdue', 'Returned']
            .map((s) => `<option value="${s}" ${borrowedFilter === s ? 'selected' : ''}>${s}</option>`)
            .join('')}
        </select>
        <button class="btn btn-icon" data-action="export-assignments-csv" title="Export CSV" aria-label="Export CSV">${icon('download')}</button>
        ${canAssign() ? `<button class="btn btn-primary btn-icon" data-page="assignment" title="New Assignment" aria-label="New Assignment">${icon('plus')}</button>` : ''}
      </div>`;
    return `${pageHead('Borrowed Equipment', 'Track active, overdue, and returned equipment loans.', toolbar)}${assignmentStatsHtml()}${assignmentTable(filtered, 'Borrowed equipment log')}`;
  }

  function maintenanceView() {
    const total = state.maintenance.length;
    const openCount = state.maintenance.filter((m) => ['Reported', 'Under Inspection', 'Under Repair'].includes(m.status)).length;
    const completed = state.maintenance.filter((m) => m.status === 'Completed').length;
    const unrepairable = state.maintenance.filter((m) => m.status === 'Unrepairable').length;

    const toolbar = `
      <div class="toolbar">
        <button class="btn btn-icon" data-action="export-maintenance-csv" title="Export Maintenance CSV" aria-label="Export Maintenance CSV">${icon('download')}</button>
        ${canReportMaintenance() ? `<button class="btn btn-primary btn-icon" data-action="add-maintenance" title="Report maintenance" aria-label="Report maintenance">${icon('plus')}</button>` : ''}
      </div>`;
    const cta = canReportMaintenance() ? '<button class="btn btn-sm btn-primary" data-action="add-maintenance">Report maintenance</button>' : '';

    const cards = [
      ['Total tickets', total, 'wrench', 'All maintenance logs', ''],
      ['In progress', openCount, 'clock', 'Reported / under repair', 'background:var(--orange-bg);color:var(--orange)'],
      ['Completed', completed, 'checkCircle', 'Restored to service', 'background:var(--green-bg);color:var(--green)'],
      ['Unrepairable', unrepairable, 'alert', 'Marked defective', 'background:var(--red-bg);color:var(--red)'],
    ];

    const userReportPanel = isBasicUser()
      ? `
      <section class="panel" style="margin-bottom:17px">
        <div class="panel-head">
          <div>
            <div class="panel-title">Report a Problem</div>
            <div class="panel-sub">Submit a defective item or maintenance issue for instructors, technicians, and admins.</div>
          </div>
        </div>
        <form id="userReportForm">
          <div class="form-grid">
            <div class="field">
              <label>Equipment / Asset</label>
              <select name="asset_id" required>
                ${
                  state.assets.length
                    ? state.assets.map((a) => `<option value="${a.id}">${esc(a.tag)} \u2014 ${esc(a.name)} (${esc(a.location)})</option>`).join('')
                    : '<option value="" disabled selected>No assets available</option>'
                }
              </select>
            </div>
            <div class="field">
              <label>Issue Type</label>
              <select name="severity" required>
                <option value="Defective">Defective / Broken</option>
                <option value="Under Maintenance">Needs Maintenance</option>
              </select>
            </div>
            <div class="field">
              <label>Date Reported</label>
              <input name="reported_at" type="date" required value="${todayIso()}">
            </div>
            <div class="field">
              <label>Location / Room Notes</label>
              <input name="actions" placeholder="Optional extra details">
            </div>
            <div class="field full">
              <label>Problem Description</label>
              <textarea name="problem" required placeholder="Describe what is defective or not working"></textarea>
            </div>
          </div>
          <button class="btn btn-primary" type="submit">${icon('wrench')} Submit Problem Report</button>
        </form>
      </section>`
      : '';

    return `
      ${pageHead(isBasicUser() ? 'Report & Maintenance' : 'Maintenance', isBasicUser() ? 'Report defective equipment and track repair status.' : 'Service history for active and archived assets.', toolbar)}
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon" style="${style}">${icon(ic)}</span></div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${foot}</div>
          </article>`
          )
          .join('')}
      </section>
      ${userReportPanel}
      <div class="wide-grid">
        <section class="panel table-panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Maintenance history</div>
              <div class="panel-sub">${total} records</div>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Problem</th>
                  <th>Reported By</th>
                  <th>Reported</th>
                  <th>Technician</th>
                  <th>Status</th>
                  <th>Notes</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${
                  state.maintenance
                    .map(
                      (item) => `
                  <tr>
                    <td><b>${esc(item.tag)}</b></td>
                    <td>${esc(item.problem)}</td>
                    <td>
                      <span class="actor-cell">
                        <span class="mini-avatar">${esc(userInitials(item.reporter_name || 'Sys'))}</span>
                        <span>${esc(item.reporter_name || 'System')}</span>
                      </span>
                    </td>
                    <td>${esc(item.reported_at)}</td>
                    <td>${esc(item.technician)}</td>
                    <td>${badge(item.status)}</td>
                    <td>${esc(item.actions || '\u2014')}</td>
                    <td>
                      <div class="action-group">
                        ${
                          item.status === 'Reported' && canForwardMaintenance()
                            ? `<button class="btn btn-sm btn-icon" data-action="forward-maintenance" data-id="${item.id}" title="Pass to Technician" aria-label="Pass to Technician">${icon('arrowRight')}</button>`
                            : ''
                        }
                        ${
                          !['Completed', 'Unrepairable'].includes(item.status) && canWrite()
                            ? `<button class="btn btn-sm btn-icon" data-action="update-maintenance" data-id="${item.id}" title="Update status & notes" aria-label="Update maintenance">${icon('edit')}</button>`
                            : ''
                        }
                      </div>
                    </td>
                  </tr>`
                    )
                    .join('') || emptyRow(8, 'No maintenance records yet.', cta)
                }
              </tbody>
            </table>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div><div class="panel-title">Ticket Status Breakdown</div><div class="panel-sub">Repair pipeline</div></div>
          </div>
          <div class="barlist">
            <div>
              <div class="bar-label"><span>Open / In Progress</span><b>${openCount}</b></div>
              <div class="bar maintenance"><span style="width:${total ? Math.max(openCount ? 4 : 0, (openCount / total) * 100) : 0}%"></span></div>
            </div>
            <div>
              <div class="bar-label"><span>Completed</span><b>${completed}</b></div>
              <div class="bar"><span style="width:${total ? Math.max(completed ? 4 : 0, (completed / total) * 100) : 0}%"></span></div>
            </div>
            <div>
              <div class="bar-label"><span>Unrepairable</span><b>${unrepairable}</b></div>
              <div class="bar defective"><span style="width:${total ? Math.max(unrepairable ? 4 : 0, (unrepairable / total) * 100) : 0}%"></span></div>
            </div>
          </div>
        </section>
      </div>`;
  }

  function reportsView() {
    const total = state.assets.length;
    const available = state.assets.filter((a) => a.status === 'Available').length;
    const assigned = state.assets.filter((a) => a.status === 'Assigned').length;
    const maintenance = state.assets.filter((a) => a.status === 'Under Maintenance').length;
    const defective = state.assets.filter((a) => a.status === 'Defective').length;
    const totalValue = state.assets.reduce((sum, a) => sum + (Number(a.cost) || 0), 0);

    const colors = ['#3e6edb', '#60a6dc', '#7d76cf', '#51b89a', '#f0ae52', '#eb7779', '#b7c3d2'];
    const byCategory = state.categories.map((category) => ({
      name: category.name,
      count: state.assets.filter((asset) => asset.category === category.name).length,
    }));
    const catTotal = byCategory.reduce((s, c) => s + c.count, 0);
    let angle = 0;
    const segments = byCategory
      .map((item, idx) => {
        const from = angle;
        angle += catTotal ? (item.count / catTotal) * 100 : 0;
        return `${colors[idx % colors.length]} ${from}% ${angle}%`;
      })
      .join(', ');

    const byLocation = state.locations.map((loc) => ({
      name: loc.name,
      count: state.assets.filter((asset) => asset.location === loc.name).length,
    }));

    const actions = `
      <div class="toolbar">
        <button class="btn" data-action="export-inventory-csv">${icon('download')} Export CSV</button>
        <button class="btn btn-primary" data-action="print-page">${icon('print')} Print</button>
      </div>`;

    const cards = [
      ['Total assets', total, 'boxes', `Value: ${totalValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, ''],
      ['Available', available, 'checkCircle', 'Ready for use', 'background:var(--green-bg);color:var(--green)'],
      ['Assigned', assigned, 'swap', 'Currently deployed', ''],
      ['Maintenance', maintenance, 'wrench', 'Under service', 'background:var(--orange-bg);color:var(--orange)'],
      ['Defective', defective, 'alert', 'Needs replacement', 'background:var(--red-bg);color:var(--red)'],
    ];

    return `
      ${pageHead('Reports', 'Inventory analytics and counts from the shared database.', actions)}
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top">
              <span class="stat-label">${label}</span>
              <span class="stat-icon" style="${style}">${icon(ic)}</span>
            </div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${foot}</div>
          </article>`
          )
          .join('')}
      </section>
      <div class="dashboard-grid">
        <section class="panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Category Breakdown</div>
              <div class="panel-sub">Share of active inventory</div>
            </div>
          </div>
          <div class="chart-wrap">
            <div class="donut" style="background:conic-gradient(${catTotal ? segments : '#e8edf2 0% 100%'})">
              <div class="donut-label">
                <b data-count="${total}">${total}</b>
                <span>Total assets</span>
              </div>
            </div>
            <div class="legend">
              ${byCategory
                .map(
                  (g, i) => `
                <div class="legend-row">
                  <span class="legend-dot" style="background:${colors[i % colors.length]}"></span>
                  ${esc(g.name)}
                  <b style="margin-left:auto;color:#27374b">${g.count} (${total ? Math.round((g.count / total) * 100) : 0}%)</b>
                </div>`
                )
                .join('')}
            </div>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Location Utilization</div>
              <div class="panel-sub">Assets distributed across laboratories</div>
            </div>
          </div>
          <div class="barlist">
            ${byLocation
              .map(
                (loc) => `
              <div>
                <div class="bar-label"><span>${esc(loc.name)}</span><b>${loc.count}</b></div>
                <div class="bar blue"><span style="width:${total ? Math.max(loc.count ? 3 : 0, (loc.count / total) * 100) : 0}%"></span></div>
              </div>`
              )
              .join('') || '<div class="muted">No locations recorded.</div>'}
          </div>
        </section>
      </div>
      <div class="dashboard-grid">
        <section class="panel table-panel">
          <div class="panel-title" style="margin-bottom:10px">Equipment by category</div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Category</th><th>Assets</th><th>Share</th></tr></thead>
              <tbody>${byCategory.map((x) => `<tr><td>${esc(x.name)}</td><td><b>${x.count}</b></td><td>${total ? Math.round((x.count / total) * 100) : 0}%</td></tr>`).join('')}</tbody>
            </table>
          </div>
        </section>
        <section class="panel table-panel">
          <div class="panel-title" style="margin-bottom:10px">Equipment by location</div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Location</th><th>Assets</th><th>Share</th></tr></thead>
              <tbody>${byLocation.map((x) => `<tr><td>${esc(x.name)}</td><td><b>${x.count}</b></td><td>${total ? Math.round((x.count / total) * 100) : 0}%</td></tr>`).join('')}</tbody>
            </table>
          </div>
        </section>
      </div>`;
  }

  function actionBadge(action) {
    const a = String(action || '');
    const cls = /created|added|login/i.test(a)
      ? 'green'
      : /updated|changed|maintenance/i.test(a)
        ? 'orange'
        : /archived|deleted|logout/i.test(a)
          ? 'red'
          : 'blue';
    return `<span class="tag tag-${cls}">${esc(a)}</span>`;
  }

  function filteredActivity() {
    const q = activityQuery.trim().toLowerCase();
    return state.activity.filter((item) => {
      if (activityActionFilter && !String(item.action || '').toLowerCase().includes(activityActionFilter)) {
        return false;
      }
      if (!q) return true;
      return [item.created_at, item.display_name, item.action, item.tag, item.description]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }

  function activityRowsHtml(rows) {
    return (
      rows
        .map(
          (item) => `
      <tr>
        <td>${esc(item.created_at)}</td>
        <td>
          <span class="actor-cell">
            <span class="mini-avatar">${esc(userInitials(item.display_name || 'Sys'))}</span>
            <span>${esc(item.display_name || 'System')}</span>
          </span>
        </td>
        <td>${actionBadge(item.action)}</td>
        <td>${item.tag ? `<b>${esc(item.tag)}</b>` : '\u2014'}</td>
        <td>${esc(item.description)}</td>
      </tr>`
        )
        .join('') || emptyRow(5, 'No matching activity.')
    );
  }

  function activityView() {
    const total = state.activity.length;
    const authEvents = state.activity.filter((a) => /login|logout|password/i.test(a.action)).length;
    const assetEvents = state.activity.filter((a) => /asset|equipment|maintenance/i.test(a.action)).length;
    const uniqueActors = new Set(state.activity.map((a) => a.display_name || 'System')).size;
    const rows = filteredActivity();

    const toolbar = `
      <div class="toolbar">
        <input id="activitySearch" type="search" placeholder="Filter user, action, asset..." value="${esc(activityQuery)}">
        <select id="activityActionFilter" aria-label="Filter by action type">
          <option value="">All actions</option>
          ${[
            ['login', 'Logins'],
            ['asset', 'Assets'],
            ['equipment', 'Assignments'],
            ['maintenance', 'Maintenance'],
            ['user', 'Users'],
          ]
            .map(([val, label]) => `<option value="${val}" ${activityActionFilter === val ? 'selected' : ''}>${label}</option>`)
            .join('')}
        </select>
        <button class="btn btn-icon" data-action="export-activity-csv" title="Export Activity CSV" aria-label="Export Activity CSV">${icon('download')}</button>
      </div>`;

    const cards = [
      ['Total events', total, 'clock', 'Recorded audit logs', ''],
      ['Auth & security', authEvents, 'shield', 'Logins, logouts, passwords', 'background:var(--green-bg);color:var(--green)'],
      ['Asset & ops', assetEvents, 'boxes', 'Inventory, loans, repairs', 'background:var(--orange-bg);color:var(--orange)'],
      ['Active actors', uniqueActors, 'users', 'Distinct users logged', ''],
    ];

    return `
      ${pageHead('Activity Log', 'Audit trail and operational events stored in SQLite.', toolbar)}
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top">
              <span class="stat-label">${label}</span>
              <span class="stat-icon" style="${style}">${icon(ic)}</span>
            </div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${foot}</div>
          </article>`
          )
          .join('')}
      </section>
      <section class="panel table-panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">Audit Stream</div>
            <div class="panel-sub" id="activityCount">${rows.length} of ${total} events</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Date and time</th><th>User</th><th>Action</th><th>Asset</th><th>Description</th></tr>
            </thead>
            <tbody id="activityBody">${activityRowsHtml(rows)}</tbody>
          </table>
        </div>
      </section>`;
  }

  function userInitials(name) {
    return String(name || '?')
      .split(/\s+/)
      .filter(Boolean)
      .map((x) => x[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?';
  }

  function userAvatarClass(role) {
    if (role === 'Laboratory Technician') return 'role-tech';
    if (role === 'Instructor') return 'role-inst';
    if (role === 'User') return 'role-user';
    return '';
  }

  function roleBadge(role) {
    const cls =
      role === 'Administrator'
        ? 'blue'
        : role === 'Laboratory Technician'
          ? 'green'
          : role === 'Instructor'
            ? 'orange'
            : 'blue';
    return `<span class="tag tag-${cls}">${esc(role)}</span>`;
  }

  function filteredUsers() {
    const q = userQuery.trim().toLowerCase();
    return state.users.filter((u) => {
      if (userRoleFilter && u.role !== userRoleFilter) return false;
      if (!q) return true;
      return [u.display_name, u.username, u.role].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }

  function usersRowsHtml(rows) {
    const colCount = 4;
    return (
      rows
        .map((u) => {
          const isSelf = currentUser && u.id === currentUser.id;
          const profileBtn = `<button class="btn btn-sm btn-icon" data-action="view-user" data-id="${u.id}" title="View profile & activity" aria-label="View profile">${icon('eye')}</button>`;
          const selfPwBtn = isSelf
            ? `<button class="btn btn-sm btn-icon" data-action="change-password" title="Change my password" aria-label="Change my password">${icon('key')}</button>`
            : '';
          const adminBtns = isAdmin()
            ? `
              <button class="btn btn-sm btn-icon" data-action="edit-user" data-id="${u.id}" title="Edit user" aria-label="Edit user">${icon('edit')}</button>
              ${!isSelf ? `<button class="btn btn-sm btn-icon" data-action="reset-user-password" data-id="${u.id}" title="Reset password" aria-label="Reset password">${icon('key')}</button>` : ''}
              ${
                !isSelf
                  ? `<button class="btn btn-sm btn-icon ${u.active ? 'btn-danger' : ''}" data-action="toggle-user-active" data-id="${u.id}" title="${u.active ? 'Deactivate user' : 'Activate user'}" aria-label="${u.active ? 'Deactivate user' : 'Activate user'}">${icon(u.active ? 'userX' : 'userCheck')}</button>`
                  : ''
              }`
            : '';

          return `
        <tr>
          <td>
            <div class="user-cell">
              <span class="user-avatar ${userAvatarClass(u.role)}">${esc(userInitials(u.display_name))}</span>
              <div class="user-meta">
                <b>${esc(u.display_name)}${isSelf ? '<span class="you-pill">You</span>' : ''}</b>
                <small>@${esc(u.username)}</small>
              </div>
            </div>
          </td>
          <td>${roleBadge(u.role)}</td>
          <td>${badge(u.active ? 'Active' : 'Inactive')}</td>
          <td>
            <div class="action-group">
              ${profileBtn}
              ${selfPwBtn}
              ${adminBtns}
            </div>
          </td>
        </tr>`;
        })
        .join('') || emptyRow(colCount, 'No matching user accounts.')
    );
  }

  function usersView() {
    const total = state.users.length;
    const activeCount = state.users.filter((u) => u.active).length;
    const adminCount = state.users.filter((u) => u.role === 'Administrator').length;
    const techCount = state.users.filter((u) => u.role === 'Laboratory Technician').length;
    const instCount = state.users.filter((u) => u.role === 'Instructor').length;
    const userCount = state.users.filter((u) => u.role === 'User').length;
    const staffCount = techCount + instCount + userCount;
    const rows = filteredUsers();

    const actionBtn = `
      <div class="toolbar">
        <input id="userSearch" type="search" placeholder="Search name or username..." value="${esc(userQuery)}">
        <select id="userRoleFilter" aria-label="Filter by role">
          <option value="">All roles</option>
          ${['Administrator', 'Laboratory Technician', 'Instructor', 'User']
            .map((r) => `<option value="${r}" ${userRoleFilter === r ? 'selected' : ''}>${r}</option>`)
            .join('')}
        </select>
        <button class="btn btn-icon" data-action="change-password" title="Change my password" aria-label="Change my password">${icon('key')}</button>
        ${isAdmin() ? `<button class="btn btn-icon" data-action="export-users-csv" title="Export users CSV" aria-label="Export users CSV">${icon('download')}</button>` : ''}
        ${isAdmin() ? `<button class="btn btn-primary btn-icon" data-action="add-user" title="Add user" aria-label="Add user">${icon('plus')}</button>` : ''}
      </div>`;

    return `
      ${pageHead('User Management', 'Accounts, roles, and access control.', actionBtn)}
      <section class="stats">
        <article class="stat">
          <div class="stat-top"><span class="stat-label">Total accounts</span><span class="stat-icon">${icon('users')}</span></div>
          <div class="stat-value" data-count="${total}">${total}</div>
          <div class="stat-foot">Registered users</div>
        </article>
        <article class="stat">
          <div class="stat-top"><span class="stat-label">Active</span><span class="stat-icon" style="background:var(--green-bg);color:var(--green)">${icon('checkCircle')}</span></div>
          <div class="stat-value" data-count="${activeCount}">${activeCount}</div>
          <div class="stat-foot">Enabled for sign-in</div>
        </article>
        <article class="stat">
          <div class="stat-top"><span class="stat-label">Administrators</span><span class="stat-icon">${icon('shield')}</span></div>
          <div class="stat-value" data-count="${adminCount}">${adminCount}</div>
          <div class="stat-foot">Full system access</div>
        </article>
        <article class="stat">
          <div class="stat-top"><span class="stat-label">Techs &amp; Instructors</span><span class="stat-icon" style="background:var(--orange-bg);color:var(--orange)">${icon('key')}</span></div>
          <div class="stat-value" data-count="${staffCount}">${staffCount}</div>
          <div class="stat-foot">Lab operations &amp; view</div>
        </article>
      </section>
      <div class="wide-grid">
        <section class="panel table-panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Directory</div>
              <div class="panel-sub" id="usersCount">${rows.length} of ${total} accounts</div>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>User</th><th>Role</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody id="usersBody">${usersRowsHtml(rows)}</tbody>
            </table>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">Role Distribution</div>
              <div class="panel-sub">Access levels across accounts</div>
            </div>
          </div>
          <div class="barlist">
            <div>
              <div class="bar-label"><span>Administrators</span><b>${adminCount}</b></div>
              <div class="bar blue"><span style="width:${total ? Math.max(adminCount ? 4 : 0, (adminCount / total) * 100) : 0}%"></span></div>
            </div>
            <div>
              <div class="bar-label"><span>Laboratory Technicians</span><b>${techCount}</b></div>
              <div class="bar"><span style="width:${total ? Math.max(techCount ? 4 : 0, (techCount / total) * 100) : 0}%"></span></div>
            </div>
            <div>
              <div class="bar-label"><span>Instructors</span><b>${instCount}</b></div>
              <div class="bar maintenance"><span style="width:${total ? Math.max(instCount ? 4 : 0, (instCount / total) * 100) : 0}%"></span></div>
            </div>
            <div>
              <div class="bar-label"><span>Users</span><b>${userCount}</b></div>
              <div class="bar blue"><span style="width:${total ? Math.max(userCount ? 4 : 0, (userCount / total) * 100) : 0}%"></span></div>
            </div>
          </div>
        </section>
      </div>`;
  }

  function accountView() {
    const me = state.users.find((u) => currentUser && u.id === currentUser.id) || {
      display_name: currentUser?.name || 'User',
      username: currentUser?.username || '',
      role: currentUser?.role || 'User',
      active: 1,
    };
    const roleDesc = {
      Administrator: 'Full access to inventory, operations, audit logs, and user administration.',
      'Laboratory Technician': 'Operational access to assets, assignments, borrowing, and maintenance.',
      Instructor: 'Assign/return equipment, report issues, and forward reports to technicians.',
      User: 'Standard user access: browse lab equipment, check loans, report maintenance issues, and manage your profile.',
    }[me.role] || '';
    const actions = `
      <div class="toolbar">
        <button class="btn" data-action="edit-profile">${icon('edit')} Edit profile</button>
        <button class="btn btn-primary" data-action="change-password">${icon('key')} Change password</button>
      </div>`;

    return `
      ${pageHead('My Account', 'Your profile, role permissions, and recent activity.', actions)}
      <section class="panel" style="margin-bottom:17px">
        <div class="modal-user-banner" style="margin-bottom:0">
          <span class="user-avatar ${userAvatarClass(me.role)}">${esc(userInitials(me.display_name))}</span>
          <div style="flex:1">
            <h3>${esc(me.display_name)} <span class="you-pill">You</span></h3>
            <p>@${esc(me.username)} \u00b7 ${esc(roleDesc)}</p>
          </div>
          <div class="action-group">${roleBadge(me.role)} ${badge(me.active ? 'Active' : 'Inactive')}</div>
        </div>
      </section>
      <section class="panel table-panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">My Recent Activity</div>
            <div class="panel-sub">${state.activity.length} recorded events</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Date and time</th><th>Action</th><th>Asset</th><th>Description</th></tr>
            </thead>
            <tbody>
              ${
                state.activity
                  .slice(0, 20)
                  .map(
                    (item) => `
                <tr>
                  <td>${esc(item.created_at)}</td>
                  <td>${actionBadge(item.action)}</td>
                  <td>${item.tag ? `<b>${esc(item.tag)}</b>` : '\u2014'}</td>
                  <td>${esc(item.description)}</td>
                </tr>`
                  )
                  .join('') || emptyRow(4, 'No activity recorded for your account yet.')
              }
            </tbody>
          </table>
        </div>
      </section>`;
  }

  function recordTypeSchema() {
    const activeCategories = state.categories.filter((c) => c.active).map((c) => c.name);
    const locationNames = state.locations.map((l) => l.name);
    return {
      asset: [
        ['Operation', 'operation', 'select', ['Add', 'Update']],
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Category', 'category', 'select', activeCategories],
        ['Brand', 'brand', 'text'],
        ['Model', 'model', 'text'],
        ['Serial Number', 'serialNumber', 'text'],
        ['Purchase Date', 'purchaseDate', 'date'],
        ['Purchase Cost', 'purchaseCost', 'number'],
        ['Location', 'location', 'select', locationNames],
        ['Condition', 'condition', 'select', ['Good', 'Under Maintenance', 'Defective']],
        ['Status', 'status', 'select', ['Available', 'Assigned', 'Under Maintenance', 'Defective']],
        ['Description', 'description', 'textarea'],
      ],
      assignment: [
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Recipient Name', 'recipient', 'text'],
        ['Recipient Type', 'recipientType', 'select', ['Laboratory Personnel', 'Instructor', 'Student']],
        ['Assignment Date', 'assignmentDate', 'date'],
        ['Expected Return Date', 'expectedReturnDate', 'date'],
        ['Assignment Notes', 'assignmentNotes', 'textarea'],
      ],
      borrowing: [
        ['Borrower Name', 'borrower', 'text'],
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Borrow Date', 'borrowDate', 'date'],
        ['Expected Return Date', 'expectedReturnDate', 'date'],
        ['Actual Return Date', 'actualReturnDate', 'date'],
        ['Borrowing Status', 'borrowingStatus', 'select', ['Borrowed', 'Returned', 'Overdue']],
        ['Borrowing Notes', 'borrowingNotes', 'textarea'],
      ],
      maintenance: [
        ['Asset Tag', 'assetTag', 'text'],
        ['Equipment Name', 'equipmentName', 'text'],
        ['Problem Reported', 'problem', 'textarea'],
        ['Date Reported', 'dateReported', 'date'],
        ['Assigned Technician', 'technician', 'text'],
        ['Maintenance Status', 'maintenanceStatus', 'select', ['Pending', 'In Progress', 'Repaired', 'Unrepairable']],
        ['Repair Notes', 'repairNotes', 'textarea'],
      ],
    };
  }

  function recordFieldMarkup([label, name, kind, options]) {
    let input;
    if (kind === 'select') {
      const req = ['operation', 'category', 'location', 'condition', 'status', 'recipientType', 'borrowingStatus', 'maintenanceStatus'].includes(name);
      input = `<select name="${name}" ${req ? 'required' : ''}>${(options || [])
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
    return `<div class="field ${full ? 'full' : ''}"><label>${label}</label>${input}</div>`;
  }

  function recordSummary(r) {
    const d = r.data || {};
    const pairs = {
      asset: [
        ['Operation', d.operation],
        ['Asset Tag', d.assetTag],
        ['Equipment', d.equipmentName],
        ['Category', d.category],
        ['Location', d.location],
        ['Status', d.status],
      ],
      assignment: [
        ['Asset Tag', d.assetTag],
        ['Recipient', d.recipient],
        ['Assigned', d.assignmentDate],
      ],
      borrowing: [
        ['Borrower', d.borrower],
        ['Asset Tag', d.assetTag],
        ['Borrowed', d.borrowDate],
        ['Status', d.borrowingStatus],
      ],
      maintenance: [
        ['Asset Tag', d.assetTag],
        ['Problem', d.problem],
        ['Technician', d.technician],
        ['Status', d.maintenanceStatus],
      ],
    }[r.type] || [];
    return pairs.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(' \u00b7 ');
  }

  function recordTypeBadge(type) {
    const cls = type === 'asset' ? 'blue' : type === 'assignment' ? 'green' : type === 'borrowing' ? 'orange' : 'red';
    return `<span class="tag tag-${cls}">${esc(type)}</span>`;
  }

  function filteredRecords() {
    const q = recordsQuery.trim().toLowerCase();
    return recordHistory.filter((r) => {
      if (recordsFilter && r.type !== recordsFilter) return false;
      if (!q) return true;
      return [r.type, r.reason, r.createdAt, recordSummary(r), JSON.stringify(r.data || {})]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });
  }

  function recordsRowsHtml(shown) {
    return (
      shown
        .map(
          (r) => `
        <tr>
          <td>${esc(new Date(r.createdAt).toLocaleString())}</td>
          <td>${recordTypeBadge(r.type)}</td>
          <td>${esc(recordSummary(r))}</td>
          <td>${esc(r.reason)}</td>
          <td>
            <div class="action-group">
              <button class="btn btn-sm btn-icon" data-action="view-record" data-record-id="${esc(r.id)}" title="View full record" aria-label="View full record">${icon('eye')}</button>
              ${
                isAdmin()
                  ? `<button class="btn btn-sm btn-icon btn-danger" data-action="archive-record" data-record-id="${esc(r.id)}" title="Archive record" aria-label="Archive record">${icon('archive')}</button>`
                  : ''
              }
            </div>
          </td>
        </tr>`
        )
        .join('') || emptyRow(5, 'No matching records. Submit an entry or adjust filters.')
    );
  }

  function recordsView() {
    const schema = recordTypeSchema();
    const fields = schema[currentRecordType] || schema.asset;
    const total = recordHistory.length;
    const assetCnt = recordHistory.filter((r) => r.type === 'asset').length;
    const assignCnt = recordHistory.filter((r) => r.type === 'assignment').length;
    const borrowCnt = recordHistory.filter((r) => r.type === 'borrowing').length;
    const maintCnt = recordHistory.filter((r) => r.type === 'maintenance').length;
    const shown = filteredRecords();

    const actions = `
      <div class="toolbar">
        <input id="recordsSearch" type="search" placeholder="Search tag, reason, details..." value="${esc(recordsQuery)}">
        <select id="recordsTypeFilter" aria-label="Filter record history">
          <option value="">All types</option>
          ${['asset', 'assignment', 'borrowing', 'maintenance']
            .map((t) => `<option value="${t}" ${recordsFilter === t ? 'selected' : ''}>${t}</option>`)
            .join('')}
        </select>
        ${canWrite() ? `<button class="btn btn-icon" data-action="import-legacy" title="Import browser data" aria-label="Import browser data">${icon('upload')}</button>` : ''}
        <button class="btn btn-icon" data-action="export-records-json" title="Export JSON" aria-label="Export JSON">${icon('download')}</button>
        <button class="btn btn-icon" data-action="print-page" title="Print" aria-label="Print">${icon('print')}</button>
      </div>`;

    const cards = [
      ['Total entries', total, 'filePlus', 'Immutable audit log', ''],
      ['Asset updates', assetCnt, 'boxes', 'Additions & edits', 'background:var(--green-bg);color:var(--green)'],
      ['Loans & assigns', assignCnt + borrowCnt, 'swap', 'Equipment handoffs', ''],
      ['Maintenance', maintCnt, 'wrench', 'Service reports logged', 'background:var(--orange-bg);color:var(--orange)'],
    ];

    const typeTabs = [
      ['asset', 'Asset (Add / Update)', 'boxes'],
      ['assignment', 'Assignment', 'swap'],
      ['borrowing', 'Borrowing', 'hand'],
      ['maintenance', 'Maintenance', 'wrench'],
    ];

    const formPanel = canWrite()
      ? `
      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">New Record Entry</div>
            <div class="panel-sub">Commits operational changes and audit history together in SQLite.</div>
          </div>
        </div>
        <div class="record-pills" role="tablist" aria-label="Record type">
          ${typeTabs
            .map(
              ([val, label, ic]) =>
                `<button type="button" role="tab" aria-selected="${currentRecordType === val}" class="record-pill ${currentRecordType === val ? 'active' : ''}" data-action="select-record-type" data-type="${val}">${icon(ic)}${label}</button>`
            )
            .join('')}
        </div>
        <form id="sidebarRecordForm">
          <input type="hidden" id="sidebarRecordType" name="type" value="${esc(currentRecordType)}">
          <div class="form-grid" id="sidebarRecordFields">${fields.map(recordFieldMarkup).join('')}</div>
          <div class="field full" style="margin-bottom:14px">
            <label for="sidebarRecordReason">Reason / Remarks</label>
            <input id="sidebarRecordReason" name="reason" required maxlength="500" placeholder="Reason for this record">
          </div>
          <button class="btn btn-primary" type="submit">${icon('save')} Save Record</button>
        </form>
      </section>`
      : `<section class="panel"><div class="panel-title">Read-Only Access</div><div class="panel-sub">Only Administrators and Laboratory Technicians can submit new Asset Records.</div></section>`;

    const breakdownPanel = `
      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">Record Breakdown</div>
            <div class="panel-sub">Entries by transaction type</div>
          </div>
        </div>
        <div class="barlist">
          <div>
            <div class="bar-label"><span>Assets</span><b>${assetCnt}</b></div>
            <div class="bar blue"><span style="width:${total ? Math.max(assetCnt ? 4 : 0, (assetCnt / total) * 100) : 0}%"></span></div>
          </div>
          <div>
            <div class="bar-label"><span>Assignments</span><b>${assignCnt}</b></div>
            <div class="bar"><span style="width:${total ? Math.max(assignCnt ? 4 : 0, (assignCnt / total) * 100) : 0}%"></span></div>
          </div>
          <div>
            <div class="bar-label"><span>Borrowing</span><b>${borrowCnt}</b></div>
            <div class="bar maintenance"><span style="width:${total ? Math.max(borrowCnt ? 4 : 0, (borrowCnt / total) * 100) : 0}%"></span></div>
          </div>
          <div>
            <div class="bar-label"><span>Maintenance</span><b>${maintCnt}</b></div>
            <div class="bar defective"><span style="width:${total ? Math.max(maintCnt ? 4 : 0, (maintCnt / total) * 100) : 0}%"></span></div>
          </div>
        </div>
      </section>`;

    return `
      ${pageHead('Asset Records', 'Shared audit log and operational entry history.', actions)}
      <section class="stats">
        ${cards
          .map(
            ([label, val, ic, foot, style]) => `
          <article class="stat">
            <div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon" style="${style}">${icon(ic)}</span></div>
            <div class="stat-value" data-count="${val}">${val}</div>
            <div class="stat-foot">${foot}</div>
          </article>`
          )
          .join('')}
      </section>
      <div class="wide-grid" style="margin-bottom:17px">
        ${formPanel}
        ${breakdownPanel}
      </div>
      <section class="panel table-panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">Record History</div>
            <div class="panel-sub" id="recordsCount">${shown.length} of ${total} saved entries</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Timestamp</th><th>Type</th><th>Details</th><th>Reason</th><th>Actions</th></tr>
            </thead>
            <tbody id="recordsBody">${recordsRowsHtml(shown)}</tbody>
          </table>
        </div>
      </section>`;
  }

  function renderCurrent() {
    if ($('#topTitle')) {
      $('#topTitle').textContent = (pages.find((item) => item[0] === page) || [null, 'Dashboard'])[1];
    }
    document.querySelectorAll('#nav [data-page]').forEach((item) => {
      item.classList.toggle('active', item.dataset.page === page);
    });
    if (page === 'dashboard') return renderDashboard(state, recordHistory);
    const views = {
      inventory: inventoryView,
      categories: categoriesView,
      locations: locationsView,
      assignment: assignmentView,
      borrowed: borrowedView,
      maintenance: maintenanceView,
      reports: reportsView,
      activity: activityView,
      users: usersView,
      account: accountView,
      records: recordsView,
    };
    if (!views[page]) return renderDashboard(state, recordHistory);
    $('#content').innerHTML = views[page]();
    animateCounters();
  }

  function openModal(title, body, submit = 'Save', opts = {}) {
    const iconName = opts.icon || 'boxes';
    const subtitle = opts.sub ? `<div class="modal-sub">${esc(opts.sub)}</div>` : '';
    const footerSubmit = submit ? `<button class="btn btn-primary" id="modalSubmit">${esc(submit)}</button>` : '';
    $('#modal').innerHTML = `
      <div class="modal-head">
        <div class="modal-title-wrap">
          <span class="modal-icon">${icon(iconName)}</span>
          <div>
            <h2>${esc(title)}</h2>
            ${subtitle}
          </div>
        </div>
        <button class="close-btn" data-action="close-modal" aria-label="Close modal">${icon('close')}</button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot">
        <button class="btn" data-action="close-modal">Close</button>
        ${footerSubmit}
      </div>`;
    $('#modalBackdrop').classList.add('open');
    const firstField = $('#modal input:not([disabled]), #modal select, #modal textarea');
    if (firstField) firstField.focus();
  }

  function closeModal() {
    document.body.classList.remove('printing-label');
    $('#modalBackdrop').classList.remove('open');
  }

  function openConfirmModal({ title, sub = 'Please confirm this action', message, confirmText = 'Confirm', danger = false, onConfirm }) {
    openModal(
      title,
      `<div class="modal-section"><p style="margin:0;line-height:1.55">${esc(message)}</p></div>`,
      confirmText,
      { icon: danger ? 'alert' : 'info', sub }
    );
    const submitBtn = $('#modalSubmit');
    if (submitBtn) {
      if (danger) submitBtn.className = 'btn btn-danger';
      submitBtn.onclick = async () => {
        submitBtn.disabled = true;
        try {
          await onConfirm();
          closeModal();
        } catch (error) {
          submitBtn.disabled = false;
          toast(error.message);
        }
      };
    }
  }

  function openAssetDetails(id) {
    const asset = state.assets.find((item) => item.id === id);
    if (!asset) return;
    const assetAssignments = state.assignments.filter((a) => a.asset_id === id);
    const assetMaintenance = state.maintenance.filter((m) => m.asset_id === id);

    const timeline = [
      ...assetAssignments.map((a) => ({
        date: a.assigned_at,
        kind: 'Assignment',
        text: `Assigned to ${a.recipient} (${a.role})${a.returned_at ? ` \u2014 Returned ${a.returned_at}` : ' \u2014 Active'}`,
      })),
      ...assetMaintenance.map((m) => ({
        date: m.reported_at,
        kind: `Maintenance (${m.status})`,
        text: `${m.problem} \u2014 Tech: ${m.technician}${m.actions ? ` (${m.actions})` : ''}`,
      })),
    ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

    openModal(
      `${asset.tag} \u2014 ${asset.name}`,
      `
      <div class="modal-user-banner">
        <span class="modal-icon">${icon('boxes')}</span>
        <div style="flex:1">
          <h3>${esc(asset.name)}</h3>
          <p>${esc(asset.category)} \u00b7 ${esc(asset.location)}</p>
        </div>
        <div class="action-group">${badge(asset.condition)} ${badge(asset.status)}</div>
      </div>
      <div class="modal-section">
        <div class="modal-section-title">Hardware Specifications</div>
        <div class="detail-grid" style="margin-bottom:0">
          <div class="detail-item"><small>Asset Tag</small><b>${esc(asset.tag)}</b></div>
          <div class="detail-item"><small>Brand / Model</small><b>${esc(`${asset.brand || ''} ${asset.model || ''}`.trim() || '\u2014')}</b></div>
          <div class="detail-item"><small>Serial Number</small><b>${esc(asset.serial || '\u2014')}</b></div>
          <div class="detail-item"><small>Purchase Date</small><b>${esc(asset.purchase_date || '\u2014')}</b></div>
          <div class="detail-item"><small>Purchase Cost</small><b>${Number(asset.cost || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}</b></div>
          <div class="detail-item"><small>Description</small><b>${esc(asset.description || '\u2014')}</b></div>
        </div>
      </div>
      <div class="modal-section">
        <div class="modal-section-title">Assignment &amp; Maintenance Timeline</div>
        ${
          timeline.length
            ? `<div style="display:flex;flex-direction:column;gap:8px">${timeline
                .map(
                  (t) => `<div class="timeline-item"><b>${esc(t.date)} \u00b7 ${esc(t.kind)}</b><div class="muted">${esc(t.text)}</div></div>`
                )
                .join('')}</div>`
            : '<div class="muted">No assignment or maintenance history for this asset yet.</div>'
        }
      </div>`,
      canWrite() ? 'Edit asset' : '',
      { icon: 'info', sub: 'Asset overview & operational history' }
    );
    if (canWrite() && $('#modalSubmit')) {
      $('#modalSubmit').onclick = () => openAssetForm(id);
    }
  }

  function openAssetLabel(id) {
    const asset = state.assets.find((item) => item.id === id);
    if (!asset) return;
    openModal(
      `Printable Asset Label`,
      `
      <div class="modal-section">
        <div class="modal-section-title">Tag Preview</div>
        <div class="label-card">
          <div>${qrSvg(asset.tag, 120)}</div>
          <div class="label-meta">
            <h3>${esc(asset.tag)}</h3>
            <p><b>${esc(asset.name)}</b></p>
            <p>${esc(asset.category)} \u00b7 ${esc(asset.location)}</p>
            <p>S/N: ${esc(asset.serial || 'N/A')}</p>
          </div>
        </div>
      </div>`,
      'Print Label',
      { icon: 'qr', sub: `${asset.tag} \u2014 ${asset.name}` }
    );
    $('#modalSubmit').onclick = () => {
      document.body.classList.add('printing-label');
      window.print();
    };
  }

  function openAssetForm(id) {
    const asset = id
      ? state.assets.find((item) => item.id === id)
      : {
          tag: '',
          name: '',
          category: state.categories.find((c) => c.active)?.name || '',
          brand: '',
          model: '',
          serial: '',
          purchase_date: '',
          cost: '',
          location: state.locations[0]?.name || '',
          condition: 'Good',
          status: 'Available',
          description: '',
        };
    if (!asset) return;

    openModal(
      id ? 'Edit asset' : 'Add asset',
      `<form id="assetForm">
        <div class="modal-section">
          <div class="modal-section-title">Hardware Identification</div>
          <div class="form-grid">
            ${[
              ['Asset tag', 'tag', 'text'],
              ['Name', 'name', 'text'],
              ['Brand', 'brand', 'text'],
              ['Model', 'model', 'text'],
              ['Serial', 'serial', 'text'],
              ['Purchase date', 'purchase_date', 'date'],
            ]
              .map(
                ([label, key, type]) => `
              <div class="field">
                <label>${label}</label>
                <input name="${key}" type="${type}" value="${esc(asset[key])}" ${['tag', 'name'].includes(key) ? 'required' : ''}>
              </div>`
              )
              .join('')}
          </div>
        </div>
        <div class="modal-section">
          <div class="modal-section-title">Classification &amp; Placement</div>
          <div class="form-grid">
            <div class="field">
              <label>Category</label>
              <select name="category">
                ${state.categories
                  .filter((c) => c.active)
                  .map((c) => `<option ${asset.category === c.name ? 'selected' : ''}>${esc(c.name)}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label>Location</label>
              <select name="location">
                ${state.locations
                  .map((l) => `<option ${asset.location === l.name ? 'selected' : ''}>${esc(l.name)}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label>Cost</label>
              <input name="cost" type="number" min="0" step="0.01" value="${esc(asset.cost)}">
            </div>
            <div class="field">
              <label>Condition</label>
              <select name="condition">
                ${['Good', 'Under Maintenance', 'Defective']
                  .map((v) => `<option ${asset.condition === v ? 'selected' : ''}>${v}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field full">
              <label>Status</label>
              <select name="status">
                ${['Available', 'Assigned', 'Under Maintenance', 'Defective']
                  .map((v) => `<option ${asset.status === v ? 'selected' : ''}>${v}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field full">
              <label>Description</label>
              <textarea name="description">${esc(asset.description || '')}</textarea>
            </div>
          </div>
        </div>
      </form>`,
      id ? 'Save changes' : 'Create asset',
      { icon: 'boxes', sub: id ? `Updating ${asset.tag}` : 'Register new laboratory hardware' }
    );

    $('#modalSubmit').onclick = async () => {
      const form = $('#assetForm');
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form));
      data.cost = Number(data.cost) || 0;
      try {
        await api(id ? `/api/assets/${id}` : '/api/assets', id ? 'PUT' : 'POST', data);
        await refreshAndRender();
        closeModal();
        toast('Asset saved');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openCategoryForm(id) {
    const item = id ? state.categories.find((c) => c.id === id) : { name: '' };
    if (!item) return;
    openModal(
      id ? 'Edit category' : 'Add category',
      `<form id="simpleForm">
        <div class="modal-section">
          <div class="modal-section-title">Category Details</div>
          <div class="field">
            <label>Category name</label>
            <input name="name" required maxlength="80" value="${esc(item.name)}" placeholder="e.g. Oscilloscopes">
          </div>
        </div>
      </form>`,
      id ? 'Save changes' : 'Create category',
      { icon: 'layers', sub: 'Equipment classification group' }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#simpleForm');
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form));
      if (id) data.active = !!item.active;
      try {
        await api(id ? `/api/categories/${id}` : '/api/categories', id ? 'PUT' : 'POST', data);
        await refreshAndRender();
        closeModal();
        toast('Category saved');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openLocationForm(id) {
    const item = id ? state.locations.find((l) => l.id === id) : { name: '', description: '' };
    if (!item) return;
    openModal(
      id ? 'Edit location' : 'Add location',
      `<form id="simpleForm">
        <div class="modal-section">
          <div class="modal-section-title">Laboratory / Room Details</div>
          <div class="field" style="margin-bottom:12px">
            <label>Name</label>
            <input name="name" required maxlength="100" value="${esc(item.name)}" placeholder="e.g. Computer Laboratory 3">
          </div>
          <div class="field">
            <label>Description</label>
            <textarea name="description" placeholder="Building, floor, or room notes">${esc(item.description || '')}</textarea>
          </div>
        </div>
      </form>`,
      id ? 'Save changes' : 'Create location',
      { icon: 'pin', sub: 'Registered laboratory space' }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#simpleForm');
      if (!form.reportValidity()) return;
      try {
        await api(id ? `/api/locations/${id}` : '/api/locations', id ? 'PUT' : 'POST', Object.fromEntries(new FormData(form)));
        await refreshAndRender();
        closeModal();
        toast('Location saved');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openMaintenanceForm(preselectedAssetId = null) {
    openModal(
      isBasicUser() ? 'Report Defective / Issue' : 'Report maintenance',
      `<form id="simpleForm">
        <div class="modal-section">
          <div class="modal-section-title">Equipment &amp; Issue</div>
          <div class="form-grid">
            <div class="field">
              <label>Asset</label>
              <select name="asset_id" required>
                ${
                  state.assets.length
                    ? state.assets.map((a) => `<option value="${a.id}" ${preselectedAssetId === a.id ? 'selected' : ''}>${esc(a.tag)} \u2014 ${esc(a.name)}</option>`).join('')
                    : '<option value="" disabled selected>No assets available</option>'
                }
              </select>
            </div>
            <div class="field">
              <label>Issue Type</label>
              <select name="severity" required>
                <option value="Defective">Defective / Broken</option>
                <option value="Under Maintenance">Needs Maintenance</option>
              </select>
            </div>
            <div class="field full">
              <label>Problem</label>
              <textarea name="problem" required placeholder="Describe the hardware fault or issue"></textarea>
            </div>
          </div>
        </div>
        <div class="modal-section">
          <div class="modal-section-title">Report Details</div>
          <div class="form-grid">
            <div class="field">
              <label>Date reported</label>
              <input name="reported_at" type="date" required value="${todayIso()}">
            </div>
            <div class="field">
              <label>Technician (optional)</label>
              <input name="technician" placeholder="Unassigned">
            </div>
            <div class="field full">
              <label>Additional notes</label>
              <textarea name="actions" placeholder="Optional details or room location"></textarea>
            </div>
          </div>
        </div>
      </form>`,
      'Submit report',
      { icon: 'wrench', sub: 'Notify administrators, technicians, and instructors' }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#simpleForm');
      if (!form.reportValidity()) return;
      try {
        await api('/api/maintenance', 'POST', Object.fromEntries(new FormData(form)));
        await refreshAndRender();
        closeModal();
        toast('Issue reported');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openForwardMaintenanceForm(id) {
    const item = state.maintenance.find((m) => m.id === id);
    if (!item) return;
    const techs = state.users.filter((u) => u.role === 'Laboratory Technician' && u.active);
    const techField = techs.length
      ? `<select name="technician" required>
           ${techs.map((t) => `<option value="${esc(t.display_name)}">${esc(t.display_name)} (@${esc(t.username)})</option>`).join('')}
         </select>`
      : `<input name="technician" required placeholder="Enter technician name">`;

    openModal(
      'Pass Report to Technician',
      `
      <div class="modal-user-banner">
        <span class="modal-icon" style="background:var(--orange-bg);color:var(--orange)">${icon('wrench')}</span>
        <div style="flex:1">
          <h3>${esc(item.tag)} \u2014 ${esc(item.asset_name || 'Equipment')}</h3>
          <p>${esc(item.problem)}</p>
        </div>
        ${badge(item.status)}
      </div>
      <form id="forwardForm">
        <div class="modal-section">
          <div class="modal-section-title">Assign Technician</div>
          <div class="field" style="margin-bottom:12px">
            <label>Laboratory Technician</label>
            ${techField}
          </div>
          <div class="field">
            <label>Forwarding Notes (optional)</label>
            <textarea name="notes" placeholder="Instructions or priority notes for the technician"></textarea>
          </div>
        </div>
      </form>`,
      'Pass to Technician',
      { icon: 'arrowRight', sub: `Reported by ${item.reporter_name || 'User'} on ${item.reported_at}` }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#forwardForm');
      if (!form.reportValidity()) return;
      try {
        await api(`/api/maintenance/${id}/forward`, 'POST', Object.fromEntries(new FormData(form)));
        await refreshAndRender();
        closeModal();
        toast('Report passed to technician');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openMaintenanceUpdateForm(id) {
    const item = state.maintenance.find((m) => m.id === id);
    if (!item) return;
    openModal(
      `Update maintenance`,
      `
      <div class="modal-user-banner">
        <span class="modal-icon" style="background:var(--orange-bg);color:var(--orange)">${icon('wrench')}</span>
        <div style="flex:1">
          <h3>${esc(item.tag)}</h3>
          <p>${esc(item.problem)}</p>
        </div>
        ${badge(item.status)}
      </div>
      <form id="simpleForm">
        <div class="modal-section">
          <div class="modal-section-title">Service Progress</div>
          <div class="field" style="margin-bottom:12px">
            <label>New Status</label>
            <select name="status" required>
              ${['Reported', 'Under Inspection', 'Under Repair', 'Completed', 'Unrepairable']
                .map((s) => `<option ${item.status === s ? 'selected' : ''}>${s}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>Repair actions / notes</label>
            <textarea name="actions" placeholder="Parts replaced, diagnostics, or resolution">${esc(item.actions || '')}</textarea>
          </div>
        </div>
      </form>`,
      'Update ticket',
      { icon: 'wrench', sub: `Reported ${item.reported_at} · Tech: ${item.technician}` }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#simpleForm');
      if (!form.reportValidity()) return;
      try {
        await api(`/api/maintenance/${id}`, 'PUT', Object.fromEntries(new FormData(form)));
        await refreshAndRender();
        closeModal();
        toast('Maintenance updated');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openUserDetails(id) {
    const u = state.users.find((item) => item.id === id);
    if (!u) return;
    const isSelf = currentUser && u.id === currentUser.id;
    const userLogs = state.activity.filter((a) => a.user_id === id).slice(0, 6);
    const roleDescriptions = {
      Administrator: 'Full access: manage assets, categories, locations, users, and archive records.',
      'Laboratory Technician': 'Operational access: add/edit assets, assign equipment, and log maintenance.',
      Instructor: 'Read-only access: view inventory, reports, and equipment availability.',
    };

    openModal(
      'User Profile',
      `
      <div class="modal-user-banner">
        <span class="user-avatar ${userAvatarClass(u.role)}">${esc(userInitials(u.display_name))}</span>
        <div style="flex:1">
          <h3>${esc(u.display_name)} ${isSelf ? '<span class="you-pill">You</span>' : ''}</h3>
          <p>@${esc(u.username)}</p>
        </div>
        <div class="action-group">
          ${roleBadge(u.role)}
          ${badge(u.active ? 'Active' : 'Inactive')}
        </div>
      </div>
      <div class="modal-section">
        <div class="modal-section-title">Permissions</div>
        <p class="muted" style="margin:0">${esc(roleDescriptions[u.role] || '')}</p>
      </div>
      <div class="modal-section">
        <div class="modal-section-title">Recent Activity</div>
        ${
          userLogs.length
            ? `<div style="display:flex;flex-direction:column;gap:8px">${userLogs
                .map(
                  (log) => `<div class="timeline-item"><b>${esc(log.created_at)} \u00b7 ${esc(log.action)}</b><div class="muted">${esc(log.description)}</div></div>`
                )
                .join('')}</div>`
            : '<div class="muted">No recent activity recorded for this account.</div>'
        }
      </div>`,
      isAdmin() ? 'Edit user' : '',
      { icon: 'users', sub: 'Account overview & recent audit trail' }
    );
    if (isAdmin() && $('#modalSubmit')) {
      $('#modalSubmit').onclick = () => openUserForm(id);
    }
  }

  function openResetUserPasswordForm(id) {
    const u = state.users.find((item) => item.id === id);
    if (!u) return;
    openModal(
      `Reset Password`,
      `
      <div class="modal-user-banner">
        <span class="user-avatar ${userAvatarClass(u.role)}">${esc(userInitials(u.display_name))}</span>
        <div style="flex:1">
          <h3>${esc(u.display_name)}</h3>
          <p>@${esc(u.username)} \u00b7 ${esc(u.role)}</p>
        </div>
      </div>
      <form id="resetPwForm">
        <div class="modal-section">
          <div class="modal-section-title">New Credentials</div>
          <div class="field">
            <label>New password (min 8 characters)</label>
            <input name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="Enter at least 8 characters">
          </div>
        </div>
      </form>`,
      'Reset password',
      { icon: 'key', sub: `Set a new password for ${u.display_name}` }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#resetPwForm');
      if (!form.reportValidity()) return;
      const { password } = Object.fromEntries(new FormData(form));
      try {
        await api(`/api/users/${id}`, 'PUT', {
          display_name: u.display_name,
          role: u.role,
          active: !!u.active,
          password,
        });
        closeModal();
        toast(`Password reset for ${u.display_name}`);
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openUserForm(id) {
    const existing = id ? state.users.find((u) => u.id === id) : null;
    if (id && !existing) return;
    const item = existing || { username: '', display_name: '', role: 'Laboratory Technician', active: 1 };
    const isSelf = existing && currentUser && existing.id === currentUser.id;
    const roleHints = {
      Administrator: 'Full control over inventory, users, and archives.',
      'Laboratory Technician': 'Can create/update assets, assignments, and maintenance.',
      Instructor: 'Can assign/return equipment, report issues, and forward reports to technicians.',
      User: 'Can browse equipment, view loans, report maintenance, and manage own profile.',
    };

    const banner = existing
      ? `
      <div class="modal-user-banner">
        <span class="user-avatar ${userAvatarClass(item.role)}" id="modalUserAvatar">${esc(userInitials(item.display_name))}</span>
        <div style="flex:1">
          <h3 id="modalUserHeading">${esc(item.display_name)} ${isSelf ? '<span class="you-pill">You</span>' : ''}</h3>
          <p>@${esc(item.username)}</p>
        </div>
        <div id="modalUserBadges" class="action-group">${roleBadge(item.role)} ${badge(item.active ? 'Active' : 'Inactive')}</div>
      </div>`
      : '';

    openModal(
      id ? 'Edit user' : 'Add user',
      `${banner}
      <form id="userForm">
        <div class="modal-section">
          <div class="modal-section-title">Account Identity</div>
          <div class="form-grid">
            <div class="field">
              <label>Username</label>
              <input name="username" required maxlength="80" value="${esc(item.username)}">
            </div>
            <div class="field">
              <label>Display name</label>
              <input name="display_name" required maxlength="120" value="${esc(item.display_name)}">
            </div>
          </div>
        </div>
        <div class="modal-section">
          <div class="modal-section-title">Access &amp; Security</div>
          <div class="form-grid">
            <div class="field">
              <label>Role</label>
              <select name="role" id="userModalRole">
                ${['Administrator', 'Laboratory Technician', 'Instructor', 'User']
                  .map((r) => `<option ${item.role === r ? 'selected' : ''}>${r}</option>`)
                  .join('')}
              </select>
              <div class="role-hint" id="userRoleHint">${esc(roleHints[item.role] || '')}</div>
            </div>
            ${
              id
                ? `<div class="field">
                     <label>Status</label>
                     <select name="active" ${isSelf ? 'disabled' : ''}>
                       <option value="1" ${item.active ? 'selected' : ''}>Active</option>
                       <option value="0" ${!item.active ? 'selected' : ''}>Inactive</option>
                     </select>
                   </div>`
                : ''
            }
            <div class="field full">
              <label>${id ? 'New password (leave blank to keep current)' : 'Password (min 8 characters)'}</label>
              <input name="password" type="password" minlength="8" ${id ? '' : 'required'} autocomplete="new-password">
            </div>
          </div>
        </div>
      </form>`,
      id ? 'Save changes' : 'Create user',
      { icon: 'users', sub: id ? `Editing @${item.username}` : 'Create a new laboratory account' }
    );

    const roleSelect = $('#userModalRole');
    if (roleSelect) {
      roleSelect.onchange = () => {
        const hint = $('#userRoleHint');
        if (hint) hint.textContent = roleHints[roleSelect.value] || '';
      };
    }

    $('#modalSubmit').onclick = async () => {
      const form = $('#userForm');
      if (!form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form));
      if (id) data.active = isSelf ? true : data.active === '1';
      try {
        await api(id ? `/api/users/${id}` : '/api/users', id ? 'PUT' : 'POST', data);
        await refreshAndRender();
        closeModal();
        toast(id ? 'User updated' : 'User created');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openEditProfileForm() {
    openModal(
      'Edit my profile',
      `<form id="profileForm">
        <div class="modal-section">
          <div class="modal-section-title">Account &amp; Display Details</div>
          <div class="form-grid">
            <div class="field">
              <label>Username</label>
              <input name="username" required maxlength="80" value="${esc(currentUser?.username || '')}">
            </div>
            <div class="field">
              <label>Display name</label>
              <input name="display_name" required maxlength="120" value="${esc(currentUser?.name || '')}">
            </div>
          </div>
        </div>
      </form>`,
      'Save profile',
      { icon: 'users', sub: `@${currentUser?.username || ''}` }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#profileForm');
      if (!form.reportValidity()) return;
      try {
        const res = await api('/api/profile', 'POST', Object.fromEntries(new FormData(form)));
        currentUser.username = res.username || currentUser.username;
        currentUser.name = res.display_name;
        $('#accountName').textContent = res.display_name;
        $('#avatar').textContent = userInitials(res.display_name);
        await refreshAndRender();
        closeModal();
        toast('Profile updated');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  function openChangePasswordForm() {
    openModal(
      'Change my password',
      `<form id="pwForm">
        <div class="modal-section">
          <div class="modal-section-title">Verify &amp; Update</div>
          <div class="field" style="margin-bottom:12px">
            <label>Current password</label>
            <input name="current_password" type="password" required autocomplete="current-password">
          </div>
          <div class="field">
            <label>New password (min 8 characters)</label>
            <input name="new_password" type="password" required minlength="8" autocomplete="new-password">
          </div>
        </div>
      </form>`,
      'Update password',
      { icon: 'key', sub: 'Keep your account secure' }
    );
    $('#modalSubmit').onclick = async () => {
      const form = $('#pwForm');
      if (!form.reportValidity()) return;
      try {
        await api('/api/change-password', 'POST', Object.fromEntries(new FormData(form)));
        closeModal();
        toast('Password updated');
      } catch (error) {
        toast(error.message);
      }
    };
  }

  async function loadData() {
    [state, recordHistory] = await Promise.all([api('/api/bootstrap'), api('/api/record-history')]);
  }

  async function refreshAndRender() {
    await loadData();
    renderCurrent();
  }

  async function handleClick(event) {
    const nav = event.target.closest('[data-page]');
    if (nav) {
      event.preventDefault();
      page = nav.dataset.page;
      document.querySelector('.sidebar').classList.remove('open');
      if ($('#sidebarBackdrop')) $('#sidebarBackdrop').classList.remove('open');
      renderCurrent();
      return;
    }

    const action = event.target.closest('[data-action]');
    if (!action) return;
    const id = Number(action.dataset.id);

    try {
      switch (action.dataset.action) {
        case 'close-modal':
          closeModal();
          return;
        case 'print-page':
          window.print();
          return;
        case 'view-asset':
          openAssetDetails(id);
          return;
        case 'label-asset':
          openAssetLabel(id);
          return;
        case 'add-asset':
          openAssetForm();
          return;
        case 'edit-asset':
          openAssetForm(id);
          return;
        case 'archive-asset':
          openConfirmModal({
            title: 'Archive asset',
            message: 'Archive this asset? Its assignment and maintenance history will be retained.',
            confirmText: 'Archive',
            danger: true,
            onConfirm: async () => {
              await api(`/api/assets/${id}`, 'DELETE');
              await refreshAndRender();
              toast('Asset archived');
            },
          });
          return;
        case 'export-inventory-csv':
          downloadCsv(
            'clams-inventory.csv',
            ['Tag', 'Name', 'Category', 'Brand', 'Model', 'Serial', 'Location', 'Condition', 'Status'],
            filteredAssets().map((a) => [a.tag, a.name, a.category, a.brand, a.model, a.serial, a.location, a.condition, a.status])
          );
          return;
        case 'add-category':
          openCategoryForm();
          return;
        case 'edit-category':
          openCategoryForm(id);
          return;
        case 'toggle-category': {
          const item = state.categories.find((c) => c.id === id);
          if (item) {
            if (item.active) await api(`/api/categories/${id}`, 'DELETE');
            else await api(`/api/categories/${id}`, 'PUT', { name: item.name, active: true });
            await refreshAndRender();
          }
          return;
        }
        case 'add-location':
          openLocationForm();
          return;
        case 'edit-location':
          openLocationForm(id);
          return;
        case 'delete-location':
          openConfirmModal({
            title: 'Delete location',
            message: 'Delete this location? This cannot be undone if no assets reference it.',
            confirmText: 'Delete',
            danger: true,
            onConfirm: async () => {
              await api(`/api/locations/${id}`, 'DELETE');
              await refreshAndRender();
              toast('Location deleted');
            },
          });
          return;
        case 'return-assignment':
          await api(`/api/assignments/${id}/return`, 'POST', { returned_at: todayIso() });
          await refreshAndRender();
          toast('Equipment returned');
          return;
        case 'add-maintenance':
          openMaintenanceForm();
          return;
        case 'report-asset-issue':
          openMaintenanceForm(id);
          return;
        case 'update-maintenance':
          openMaintenanceUpdateForm(id);
          return;
        case 'forward-maintenance':
          openForwardMaintenanceForm(id);
          return;
        case 'view-user':
          openUserDetails(id);
          return;
        case 'add-user':
          openUserForm();
          return;
        case 'edit-user':
          openUserForm(id);
          return;
        case 'reset-user-password':
          openResetUserPasswordForm(id);
          return;
        case 'export-users-csv':
          downloadCsv(
            'clams-users.csv',
            ['Display Name', 'Username', 'Role', 'Status'],
            filteredUsers().map((u) => [u.display_name, u.username, u.role, u.active ? 'Active' : 'Inactive'])
          );
          return;
        case 'export-activity-csv':
          downloadCsv(
            'clams-activity.csv',
            ['Timestamp', 'User', 'Action', 'Asset Tag', 'Description'],
            filteredActivity().map((a) => [a.created_at, a.display_name || 'System', a.action, a.tag || '', a.description])
          );
          return;
        case 'export-assignments-csv':
          downloadCsv(
            'clams-assignments.csv',
            ['Asset Tag', 'Recipient', 'Role', 'Assigned', 'Expected Return', 'Returned', 'Status', 'Remarks'],
            state.assignments.map((i) => [i.tag, i.recipient, i.role, i.assigned_at, i.expected_return || '', i.returned_at || '', assignmentStatusLabel(i), i.remarks || ''])
          );
          return;
        case 'export-maintenance-csv':
          downloadCsv(
            'clams-maintenance.csv',
            ['Asset Tag', 'Problem', 'Reported', 'Technician', 'Status', 'Completed', 'Notes'],
            state.maintenance.map((m) => [m.tag, m.problem, m.reported_at, m.technician, m.status, m.completed_at || '', m.actions || ''])
          );
          return;
        case 'toggle-user-active': {
          const targetUser = state.users.find((u) => u.id === id);
          if (!targetUser) return;
          const nextActive = !targetUser.active;
          const label = nextActive ? 'activate' : 'deactivate';
          openConfirmModal({
            title: `${nextActive ? 'Activate' : 'Deactivate'} user`,
            message: `Are you sure you want to ${label} ${targetUser.display_name} (@${targetUser.username})?`,
            confirmText: nextActive ? 'Activate' : 'Deactivate',
            danger: !nextActive,
            onConfirm: async () => {
              await api(`/api/users/${id}`, 'PUT', {
                display_name: targetUser.display_name,
                role: targetUser.role,
                active: nextActive,
              });
              await refreshAndRender();
              toast(`User ${nextActive ? 'activated' : 'deactivated'}`);
            },
          });
          return;
        }
        case 'change-password':
          openChangePasswordForm();
          return;
        case 'edit-profile':
          openEditProfileForm();
          return;
        case 'select-record-type':
          currentRecordType = action.dataset.type || 'asset';
          renderCurrent();
          return;
        case 'view-record': {
          const rec = recordHistory.find((r) => r.id === action.dataset.recordId);
          if (!rec) return;
          const entries = Object.entries(rec.data || {}).filter(([, v]) => String(v ?? '').trim() !== '');
          openModal(
            `Record Details`,
            `
            <div class="modal-section">
              <div class="modal-section-title">Transaction Metadata</div>
              <div class="detail-grid" style="margin-bottom:0">
                <div class="detail-item"><small>Record ID</small><b>${esc(rec.id)}</b></div>
                <div class="detail-item"><small>Timestamp</small><b>${esc(new Date(rec.createdAt).toLocaleString())}</b></div>
                <div class="detail-item"><small>Type</small><div>${recordTypeBadge(rec.type)}</div></div>
                <div class="detail-item"><small>Reason</small><b>${esc(rec.reason)}</b></div>
              </div>
            </div>
            <div class="modal-section">
              <div class="modal-section-title">Submitted Payload</div>
              <div class="detail-grid" style="margin-bottom:0">
                ${entries.map(([k, v]) => `<div class="detail-item"><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}
              </div>
            </div>`,
            '',
            { icon: 'filePlus', sub: `${rec.type.toUpperCase()} audit entry` }
          );
          return;
        }
        case 'archive-record': {
          const recordId = action.dataset.recordId;
          if (!recordId) return;
          openConfirmModal({
            title: 'Archive history record',
            message: 'Archive this history record? The underlying asset and operational records are retained.',
            confirmText: 'Archive',
            danger: true,
            onConfirm: async () => {
              await api(`/api/record-history/${encodeURIComponent(recordId)}`, 'DELETE');
              await refreshAndRender();
              toast('History record archived');
            },
          });
          return;
        }
        case 'export-records-json': {
          const blob = new Blob([JSON.stringify(recordHistory, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = 'clams-record-history.json';
          link.click();
          URL.revokeObjectURL(url);
          toast('Shared record history exported');
          return;
        }
        case 'import-legacy': {
          openConfirmModal({
            title: 'Import browser data',
            message: "Import this browser's saved dashboard assets and Asset Records history into SQLite? Existing rows are kept and browser storage stays untouched.",
            confirmText: 'Import data',
            onConfirm: async () => {
              const local = JSON.parse(localStorage.getItem(LEGACY_HISTORY_KEY) || '[]');
              const dashboard = JSON.parse(localStorage.getItem(LEGACY_DASHBOARD_KEY) || 'null');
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
              await refreshAndRender();
              toast('Browser records imported.');
            },
          });
          return;
        }
      }
    } catch (error) {
      toast(error.message);
    }
  }

  async function handleSubmit(event) {
    if (event.target.id === 'userReportForm') {
      event.preventDefault();
      if (!event.target.reportValidity()) return;
      try {
        await api('/api/maintenance', 'POST', Object.fromEntries(new FormData(event.target)));
        await refreshAndRender();
        toast('Problem report submitted');
      } catch (error) {
        toast(error.message);
      }
      return;
    }
    if (event.target.id === 'assignmentForm') {
      event.preventDefault();
      try {
        await api('/api/assignments', 'POST', Object.fromEntries(new FormData(event.target)));
        await refreshAndRender();
        toast('Assignment saved');
      } catch (error) {
        toast(error.message);
      }
      return;
    }

    if (event.target.id === 'sidebarRecordForm') {
      event.preventDefault();
      if (!event.target.reportValidity()) return;
      const values = Object.fromEntries(new FormData(event.target));
      const type = values.type;
      const reason = (values.reason || '').trim();
      delete values.type;
      delete values.reason;
      const record = {
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        type,
        data: values,
        reason,
        createdAt: new Date().toISOString(),
      };
      try {
        await api('/api/record-history', 'POST', { ...record, apply: true });
        await refreshAndRender();
        toast('Record saved to shared database');
      } catch (error) {
        toast(error.message);
      }
    }
  }

  function handleInput(event) {
    if (event.target.id === 'inventorySearch') {
      inventoryQuery = event.target.value;
      const rows = filteredAssets();
      const body = $('#inventoryBody');
      if (body) body.innerHTML = assetsTableRows(rows);
      const countEl = $('#inventoryCount');
      if (countEl) countEl.textContent = `${rows.length} of ${state.assets.length} active assets`;
    } else if (event.target.id === 'activitySearch') {
      activityQuery = event.target.value;
      const rows = filteredActivity();
      const body = $('#activityBody');
      if (body) body.innerHTML = activityRowsHtml(rows);
      const countEl = $('#activityCount');
      if (countEl) countEl.textContent = `${rows.length} of ${state.activity.length} events`;
    } else if (event.target.id === 'recordsSearch') {
      recordsQuery = event.target.value;
      const rows = filteredRecords();
      const body = $('#recordsBody');
      if (body) body.innerHTML = recordsRowsHtml(rows);
      const countEl = $('#recordsCount');
      if (countEl) countEl.textContent = `${rows.length} of ${recordHistory.length} saved entries`;
    } else if (event.target.id === 'userSearch') {
      userQuery = event.target.value;
      const rows = filteredUsers();
      const body = $('#usersBody');
      if (body) body.innerHTML = usersRowsHtml(rows);
      const countEl = $('#usersCount');
      if (countEl) countEl.textContent = `${rows.length} of ${state.users.length} accounts`;
    }
  }

  function handleChange(event) {
    if (event.target.id === 'inventoryCategoryFilter') {
      inventoryCategory = event.target.value;
      renderCurrent();
    } else if (event.target.id === 'inventoryStatusFilter') {
      inventoryStatus = event.target.value;
      renderCurrent();
    } else if (event.target.id === 'borrowedStatusFilter') {
      borrowedFilter = event.target.value;
      renderCurrent();
    } else if (event.target.id === 'recordsTypeFilter') {
      recordsFilter = event.target.value;
      renderCurrent();
    } else if (event.target.id === 'userRoleFilter') {
      userRoleFilter = event.target.value;
      renderCurrent();
    } else if (event.target.id === 'activityActionFilter') {
      activityActionFilter = event.target.value;
      renderCurrent();
    } else if (event.target.id === 'sidebarRecordType') {
      currentRecordType = event.target.value;
      const schema = recordTypeSchema();
      const container = $('#sidebarRecordFields');
      if (container) container.innerHTML = (schema[currentRecordType] || schema.asset).map(recordFieldMarkup).join('');
    }
  }

  async function init() {
    if ($('#today')) {
      $('#today').textContent = new Intl.DateTimeFormat('en', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }).format(new Date());
    }

    const toggleDrawer = (open) => {
      const sb = document.querySelector('.sidebar');
      const bd = $('#sidebarBackdrop');
      const shouldOpen = open === undefined ? !sb.classList.contains('open') : open;
      sb.classList.toggle('open', shouldOpen);
      if (bd) bd.classList.toggle('open', shouldOpen);
    };

    if ($('#mobileMenu')) {
      $('#mobileMenu').onclick = () => toggleDrawer();
    }
    if ($('#sidebarBackdrop')) {
      $('#sidebarBackdrop').onclick = () => toggleDrawer(false);
    }

    renderNav();

    window.addEventListener('afterprint', () => document.body.classList.remove('printing-label'));

    document.addEventListener('click', handleClick);
    document.addEventListener('submit', handleSubmit);
    document.addEventListener('input', handleInput);
    document.addEventListener('change', handleChange);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('#modalBackdrop').classList.contains('open')) {
        closeModal();
      }
    });

    $('#modalBackdrop').onclick = (event) => {
      if (event.target.id === 'modalBackdrop') closeModal();
    };
    const changePwBtn = $('#changePasswordBtn');
    if (changePwBtn) changePwBtn.onclick = openChangePasswordForm;

    $('#logoutBtn').onclick = async () => {
      try {
        await api('/api/logout', 'PATCH');
      } finally {
        location.href = '/auth.html';
      }
    };

    renderSkeleton();

    try {
      const session = await api('/api/session');
      currentUser = session;
      setCsrfToken(session.csrf);
      renderNav();
      $('#accountName').textContent = session.name;
      $('#accountRole').textContent = session.role;
      $('#avatar').textContent = session.name
        .split(/\s+/)
        .map((x) => x[0])
        .slice(0, 2)
        .join('')
        .toUpperCase();
      await loadData();
      renderCurrent();
    } catch (error) {
      if (error.message === 'Authentication required') {
        location.href = '/auth.html';
        return;
      }
      showError(error.message || 'Could not load shared records.');
    }
  }

  window.addEventListener('pageshow', () => {
    if (getCsrfToken()) refreshAndRender().catch(() => {});
  });

  init();
})();
