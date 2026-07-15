const MODULES = {
  users: { title: '用户管理', description: '管理系统用户、角色归属与启用状态' },
  roles: { title: '角色管理', description: '维护角色资料并绑定可访问的功能' },
  functions: { title: '功能管理', description: '维护一级与二级功能、路由和排序' },
  menus: { title: '菜单管理', description: '按角色配置可见菜单并调整展示顺序' },
  sources: { title: '瞭源管理', description: '维护数据库、API、文件和流式数据接入' },
  collections: { title: '瞭望采集', description: '配置采集任务、调度方式与执行记录' },
  warehouse: { title: '数据仓库', description: '管理数据集规模、存储方式与字段结构' },
  models: { title: '模型引擎', description: '维护模型版本、训练数据与服务状态' }
};

const MODULE_VIEW_CAPABILITIES = {
  sources: 'sourceView',
  collections: 'collectView',
  warehouse: 'warehouseView',
  models: 'modelView'
};

const ICON_OPTIONS = [
  'circle', 'layout-dashboard', 'message-square-text', 'radar', 'database',
  'users', 'user-round', 'shield-check', 'blocks', 'panel-left', 'settings',
  'chart-line', 'file-text', 'list-checks', 'activity', 'bell', 'server',
  'workflow', 'warehouse', 'brain-circuit'
];

const state = {
  csrfToken: '',
  user: null,
  navigation: [],
  activeModule: '',
  entitySubmit: null,
  permissionRoleId: null,
  confirmResolve: null,
  toastTimer: null,
  users: { page: 1, keyword: '', data: null },
  roles: { page: 1, keyword: '', data: null },
  functions: { page: 1, keyword: '', data: null },
  menus: { roleId: null, data: null, order: [] },
  sources: { page: 1, pageSize: 20, keyword: '', data: null },
  collections: { page: 1, pageSize: 20, keyword: '', data: null },
  warehouse: { page: 1, pageSize: 20, keyword: '', data: null },
  models: { page: 1, pageSize: 20, keyword: '', data: null }
};

const moduleContent = document.getElementById('moduleContent');
const entityDialog = document.getElementById('entityDialog');
const entityForm = document.getElementById('entityForm');
const permissionDialog = document.getElementById('permissionDialog');
const detailDialog = document.getElementById('detailDialog');
const confirmDialog = document.getElementById('confirmDialog');

lucide.createIcons();

async function request(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  const requestOptions = { ...options, method, headers };

  if (options.body !== undefined && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    requestOptions.body = JSON.stringify(options.body);
  }
  if (!['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = state.csrfToken;

  const response = await fetch(url, requestOptions);
  const data = await response.json().catch(() => ({ success: false, message: '服务器返回了无法识别的响应' }));
  if (response.status === 401) {
    window.location.href = '/login';
    throw new Error('登录状态已失效');
  }
  if (!response.ok || data.success === false) throw new Error(data.message || '操作失败');
  return data;
}

async function initialize() {
  try {
    const csrf = await fetch('/api/csrf').then((response) => response.json());
    state.csrfToken = csrf.token;

    const [user, navigation, overview] = await Promise.all([
      request('/api/user'),
      request('/api/navigation'),
      request('/api/admin/overview')
    ]);
    if (!user.loggedIn) {
      window.location.href = '/login';
      return;
    }

    state.user = user;
    state.navigation = navigation.items;
    renderUser(user);
    renderNavigation();
    renderSummary(overview.counts);
    bindGlobalEvents();

    const requestedModule = window.location.hash.slice(1);
    const initialModule = MODULES[requestedModule] && canViewModule(requestedModule)
      ? requestedModule
      : firstManagementModule();
    if (!initialModule) throw new Error('当前角色没有可见的管理菜单');
    if (window.location.hash !== `#${initialModule}`) history.replaceState(null, '', `#${initialModule}`);
    await loadModule(initialModule);
  } catch (error) {
    moduleContent.innerHTML = errorState(error.message);
    lucide.createIcons();
  }
}

function bindGlobalEvents() {
  window.addEventListener('hashchange', () => {
    const requestedModule = window.location.hash.slice(1);
    const moduleName = MODULES[requestedModule] && canViewModule(requestedModule)
      ? requestedModule
      : firstManagementModule();
    if (!moduleName) return;
    if (requestedModule !== moduleName) history.replaceState(null, '', `#${moduleName}`);
    if (moduleName !== state.activeModule) loadModule(moduleName);
  });

  document.getElementById('mobileMenu').addEventListener('click', () => setSidebar(true));
  document.getElementById('sidebarOverlay').addEventListener('click', () => setSidebar(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setSidebar(false);
  });

  document.getElementById('refreshButton').addEventListener('click', () => loadModule(state.activeModule));
  document.getElementById('logoutButton').addEventListener('click', async () => {
    try {
      await request('/api/logout', { method: 'POST' });
      window.location.href = '/login';
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  document.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => document.getElementById(button.dataset.closeDialog).close());
  });

  entityForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!state.entitySubmit) return;
    const submitButton = document.getElementById('entitySubmitButton');
    submitButton.disabled = true;
    try {
      await state.entitySubmit(Object.fromEntries(new FormData(entityForm).entries()));
      entityDialog.close();
      await refreshAfterMutation();
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      submitButton.disabled = false;
    }
  });

  moduleContent.addEventListener('submit', (event) => {
    const form = event.target.closest('[data-search-form]');
    if (!form) return;
    event.preventDefault();
    const keyword = new FormData(form).get('keyword') || '';
    state[state.activeModule].keyword = String(keyword).trim();
    state[state.activeModule].page = 1;
    loadModule(state.activeModule);
  });

  moduleContent.addEventListener('click', (event) => {
    const actionElement = event.target.closest('[data-action]');
    if (!actionElement) return;
    handleModuleAction(actionElement).catch((error) => showToast(error.message, 'error'));
  });

  detailDialog.addEventListener('click', (event) => {
    const actionElement = event.target.closest('[data-action]');
    if (!actionElement) return;
    handleModuleAction(actionElement).catch((error) => showToast(error.message, 'error'));
  });

  moduleContent.addEventListener('change', (event) => {
    if (event.target.matches('[data-menu-role]')) {
      state.menus.roleId = Number(event.target.value);
      loadMenus();
    }
    if (event.target.matches('[data-menu-check]')) updateMenuSelection(event.target);
  });

  document.getElementById('permissionSaveButton').addEventListener('click', savePermissions);
  document.querySelector('.permission-tools').addEventListener('click', handlePermissionTool);
  document.getElementById('permissionTree').addEventListener('change', handlePermissionChange);
  document.getElementById('permissionTree').addEventListener('click', handleTreeToggle);

  document.getElementById('confirmCancelButton').addEventListener('click', () => resolveConfirmation(false));
  document.getElementById('confirmAcceptButton').addEventListener('click', () => resolveConfirmation(true));
  confirmDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    resolveConfirmation(false);
  });
}

function renderUser(user) {
  const initial = (user.nickname || user.username || 'A').charAt(0).toUpperCase();
  document.getElementById('sidebarUsername').textContent = user.nickname || user.username;
  document.getElementById('sidebarRole').textContent = user.roleName;
  document.getElementById('sidebarAvatar').textContent = initial;
  document.getElementById('topbarAvatar').textContent = initial;
}

function renderNavigation() {
  const groups = [
    { key: 'workspace', label: '数据工作台' },
    { key: 'management', label: '系统管理' }
  ];
  const html = groups.map((group) => {
    const items = state.navigation.filter((item) => {
      const moduleName = moduleFromRoute(item.route);
      return item.group === group.key && (!moduleName || canViewModule(moduleName));
    });
    if (items.length === 0) return '';
    return `<span class="nav-label">${group.label}</span>${items.map((item) => {
      const moduleName = moduleFromRoute(item.route);
      const current = moduleName && moduleName === state.activeModule ? ' current' : '';
      return `<a class="nav-link${current}" href="${escapeHtml(item.route)}"${moduleName ? ` data-admin-module="${moduleName}"` : ''}>
        <i data-lucide="${escapeHtml(item.icon || 'circle')}" class="icon" aria-hidden="true"></i>
        <span>${escapeHtml(item.name)}</span>
      </a>`;
    }).join('')}`;
  }).join('');
  const advancedLink = state.user?.canAccessAdmin ? `<span class="nav-label">智能运营</span><a class="nav-link" href="/admin/advanced">
    <i data-lucide="sparkles" class="icon" aria-hidden="true"></i>
    <span>智能运营管理台</span>
  </a>` : '';
  document.getElementById('sidebarNav').innerHTML = (html + advancedLink) || '<div class="nav-loading">暂无可见菜单</div>';
  document.querySelectorAll('[data-admin-module]').forEach((link) => {
    link.addEventListener('click', () => setSidebar(false));
  });
  lucide.createIcons();
}

function renderSummary(counts) {
  document.getElementById('summaryUsers').textContent = counts.activeUsers;
  document.getElementById('summaryRoles').textContent = counts.roles;
  document.getElementById('summaryFunctions').textContent = counts.functions;
  document.getElementById('summaryMenus').textContent = counts.menus;
  document.getElementById('summarySources').textContent = counts.sources ?? counts.sourceCount ?? 0;
  document.getElementById('summaryCollections').textContent = counts.collections ?? counts.collectionCount ?? 0;
  document.getElementById('summaryDatasets').textContent = counts.datasets ?? counts.warehouse ?? counts.datasetCount ?? 0;
  document.getElementById('summaryModels').textContent = counts.models ?? counts.modelCount ?? 0;
}

async function refreshSummary() {
  const overview = await request('/api/admin/overview');
  renderSummary(overview.counts);
}

function firstManagementModule() {
  const item = state.navigation.find((entry) => {
    const moduleName = moduleFromRoute(entry.route);
    return entry.group === 'management' && moduleName && canViewModule(moduleName);
  });
  return item ? moduleFromRoute(item.route) : null;
}

function can(capability) {
  return Boolean(state.user?.isSuper || state.user?.capabilities?.[capability]);
}

function canViewModule(moduleName) {
  const capability = MODULE_VIEW_CAPABILITIES[moduleName];
  return !capability || can(capability);
}

function moduleFromRoute(route) {
  if (!route || !route.startsWith('/admin#')) return null;
  const name = route.split('#')[1];
  return MODULES[name] ? name : null;
}

async function loadModule(moduleName) {
  if (!MODULES[moduleName] || !canViewModule(moduleName)) return;
  state.activeModule = moduleName;
  document.getElementById('pageHeading').textContent = MODULES[moduleName].title;
  document.getElementById('pageDescription').textContent = MODULES[moduleName].description;
  moduleContent.innerHTML = loadingState();
  renderNavigation();

  try {
    if (moduleName === 'users') await loadUsers();
    if (moduleName === 'roles') await loadRoles();
    if (moduleName === 'functions') await loadFunctions();
    if (moduleName === 'menus') await loadMenus();
    if (moduleName === 'sources') await loadSources();
    if (moduleName === 'collections') await loadCollections();
    if (moduleName === 'warehouse') await loadWarehouse();
    if (moduleName === 'models') await loadModels();
  } catch (error) {
    moduleContent.innerHTML = errorState(error.message);
    lucide.createIcons();
  }
}

async function loadUsers() {
  const params = new URLSearchParams({
    page: state.users.page,
    keyword: state.users.keyword
  });
  const data = await request(`/api/admin/users?${params}`);
  state.users.data = data;
  moduleContent.innerHTML = `
    ${moduleHeader('用户列表', `共 ${data.pagination.total} 个用户`, 'add-user', 'user-plus', '新增用户')}
    ${searchToolbar('搜索用户名、昵称或手机号', state.users.keyword)}
    <div class="table-wrap">
      <table class="admin-table">
        <thead><tr><th>用户</th><th>联系方式</th><th>角色</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
        <tbody>${data.items.length ? data.items.map(userRow).join('') : emptyRow(6, '暂无用户')}</tbody>
      </table>
    </div>
    ${pagination(data.pagination)}
  `;
  lucide.createIcons();
}

function userRow(user) {
  const actions = user.isSuper ? '<span class="record-badge default"><i data-lucide="lock-keyhole" class="icon icon-sm"></i>受保护</span>' : `
    <div class="row-actions">
      ${actionButton('edit-user', user.id, 'pencil', '编辑用户')}
      ${actionButton('toggle-user', user.id, user.status ? 'user-x' : 'user-check', user.status ? '禁用用户' : '启用用户', 'warning')}
      ${actionButton('delete-user', user.id, 'trash-2', '删除用户', 'danger')}
    </div>`;
  return `<tr>
    <td><div class="cell-primary">${escapeHtml(user.nickname || user.username)}</div><div class="cell-secondary">@${escapeHtml(user.username)} · ID ${user.id}</div></td>
    <td><div>${escapeHtml(user.phone || '-')}</div><div class="cell-secondary">${escapeHtml(user.email || '-')}</div></td>
    <td><span class="record-badge">${escapeHtml(user.roleName)}</span></td>
    <td>${statusBadge(user.status, '启用', '禁用')}</td>
    <td>${escapeHtml(formatDate(user.createdAt))}</td>
    <td>${actions}</td>
  </tr>`;
}

async function openUserDialog(id = null) {
  const data = state.users.data;
  const user = id ? (await request(`/api/admin/users/${id}`)).user : null;
  const roles = data.roles.filter((role) => role.status === 1 || role.id === user?.roleId);
  openEntityDialog({
    title: user ? '编辑用户' : '新增用户',
    description: user ? '更新用户资料与所属角色。' : '创建一个可登录系统的新用户。',
    body: `<div class="form-grid">
      <div class="form-field"><label for="userUsername">用户名<span>*</span></label><input class="form-input" id="userUsername" name="username" value="${escapeHtml(user?.username || '')}" ${user ? 'readonly' : 'required'} maxlength="50"></div>
      ${user ? '' : '<div class="form-field"><label for="userPassword">初始密码<span>*</span></label><input class="form-input" id="userPassword" name="password" type="password" minlength="6" maxlength="128" required autocomplete="new-password"><p class="form-hint">至少 6 位字符</p></div>'}
      <div class="form-field"><label for="userNickname">昵称</label><input class="form-input" id="userNickname" name="nickname" value="${escapeHtml(user?.nickname || '')}" maxlength="50"></div>
      <div class="form-field"><label for="userRole">角色<span>*</span></label><select class="form-select" id="userRole" name="roleId" required>${roles.map((role) => `<option value="${role.id}" ${role.id === user?.roleId ? 'selected' : ''}>${escapeHtml(role.roleName)}${role.status ? '' : '（已禁用）'}</option>`).join('')}</select></div>
      <div class="form-field"><label for="userPhone">手机号</label><input class="form-input" id="userPhone" name="phone" value="${escapeHtml(user?.phone || '')}" maxlength="20"></div>
      <div class="form-field"><label for="userEmail">邮箱</label><input class="form-input" id="userEmail" name="email" type="email" value="${escapeHtml(user?.email || '')}" maxlength="100"></div>
    </div>`,
    onSubmit: async (values) => {
      const body = { ...values, roleId: Number(values.roleId) };
      const result = user
        ? await request(`/api/admin/users/${id}`, { method: 'PATCH', body })
        : await request('/api/admin/users', { method: 'POST', body });
      showToast(result.message);
    }
  });
}

async function loadRoles() {
  const params = new URLSearchParams({ page: state.roles.page, keyword: state.roles.keyword });
  const data = await request(`/api/admin/roles?${params}`);
  state.roles.data = data;
  moduleContent.innerHTML = `
    ${moduleHeader('角色列表', `共 ${data.pagination.total} 个角色`, 'add-role', 'shield-plus', '新增角色')}
    ${searchToolbar('搜索角色名称或编码', state.roles.keyword)}
    <div class="table-wrap">
      <table class="admin-table">
        <thead><tr><th>角色</th><th>描述</th><th>用户</th><th>功能</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${data.items.length ? data.items.map(roleRow).join('') : emptyRow(6, '暂无角色')}</tbody>
      </table>
    </div>
    ${pagination(data.pagination)}
  `;
  lucide.createIcons();
}

function roleRow(role) {
  const protectedActions = role.isDefault ? '' : `
    ${actionButton('edit-role', role.id, 'pencil', '编辑角色')}
    ${actionButton('toggle-role', role.id, role.status ? 'pause' : 'play', role.status ? '禁用角色' : '启用角色', 'warning')}
    ${actionButton('delete-role', role.id, 'trash-2', '删除角色', 'danger')}`;
  return `<tr>
    <td><div class="cell-primary">${escapeHtml(role.roleName)} ${role.isDefault ? '<span class="record-badge default">默认</span>' : ''}</div><div class="cell-secondary code-value">${escapeHtml(role.roleCode)}</div></td>
    <td>${escapeHtml(role.description || '-')}</td>
    <td>${role.userCount}</td>
    <td>${role.functionCount}</td>
    <td>${statusBadge(role.status, '启用', '禁用')}</td>
    <td><div class="row-actions">${actionButton('bind-role', role.id, 'list-checks', '绑定功能')}${protectedActions}</div></td>
  </tr>`;
}

async function openRoleDialog(id = null) {
  const role = id ? (await request(`/api/admin/roles/${id}`)).role : null;
  openEntityDialog({
    title: role ? '编辑角色' : '新增角色',
    description: role ? '更新角色名称与说明。' : '创建角色后可继续绑定功能和配置菜单。',
    body: `<div class="form-grid">
      <div class="form-field"><label for="roleCode">角色编码<span>*</span></label><input class="form-input" id="roleCode" name="roleCode" value="${escapeHtml(role?.roleCode || '')}" ${role ? 'readonly' : 'required'} maxlength="50" placeholder="例如 analyst"></div>
      <div class="form-field"><label for="roleName">角色名称<span>*</span></label><input class="form-input" id="roleName" name="roleName" value="${escapeHtml(role?.roleName || '')}" required maxlength="100"></div>
      <div class="form-field full"><label for="roleDescription">角色描述</label><textarea class="form-textarea" id="roleDescription" name="description" maxlength="255">${escapeHtml(role?.description || '')}</textarea></div>
    </div>`,
    onSubmit: async (values) => {
      const result = role
        ? await request(`/api/admin/roles/${id}`, { method: 'PATCH', body: values })
        : await request('/api/admin/roles', { method: 'POST', body: values });
      showToast(result.message);
    }
  });
}

async function openPermissionDialog(roleId) {
  const [treeData, bindingData, roleData] = await Promise.all([
    request('/api/admin/functions/tree'),
    request(`/api/admin/roles/${roleId}/functions`),
    request(`/api/admin/roles/${roleId}`)
  ]);
  state.permissionRoleId = roleId;
  const selected = new Set(bindingData.functionIds);
  document.getElementById('permissionDialogTitle').textContent = `绑定功能 · ${roleData.role.roleName}`;
  document.getElementById('permissionTree').innerHTML = treeData.tree.length ? treeData.tree.map((root) => permissionNode(root, selected)).join('') : '<div class="empty-inline">暂无功能可绑定</div>';
  permissionDialog.showModal();
  lucide.createIcons();
}

function permissionNode(root, selected) {
  const children = root.children || [];
  return `<div class="tree-node" data-tree-root="${root.id}">
    <div class="tree-row">
      <button class="tree-toggle" type="button" data-tree-toggle="${root.id}" aria-label="展开或收起 ${escapeHtml(root.name)}"><i data-lucide="chevron-down" class="icon icon-sm"></i></button>
      <input class="tree-check" type="checkbox" value="${root.id}" data-permission-check data-parent-check="${root.id}" ${selected.has(root.id) ? 'checked' : ''} ${root.status ? '' : 'disabled'}>
      <span class="function-icon"><i data-lucide="${escapeHtml(root.icon || 'circle')}" class="icon icon-sm"></i></span>
      <label class="tree-label"><strong>${escapeHtml(root.name)}${root.status ? '' : '（已禁用）'}</strong><span>${escapeHtml(root.route || '-')}</span></label>
    </div>
    <div class="tree-children" data-tree-children="${root.id}">${children.map((child) => `<div class="tree-row child">
      <input class="tree-check" type="checkbox" value="${child.id}" data-permission-check data-child-of="${root.id}" ${selected.has(child.id) ? 'checked' : ''} ${child.status ? '' : 'disabled'}>
      <span class="function-icon"><i data-lucide="${escapeHtml(child.icon || 'circle')}" class="icon icon-sm"></i></span>
      <label class="tree-label"><strong>${escapeHtml(child.name)}${child.status ? '' : '（已禁用）'}</strong><span>${escapeHtml(child.route || '-')}</span></label>
    </div>`).join('')}</div>
  </div>`;
}

async function savePermissions() {
  const button = document.getElementById('permissionSaveButton');
  button.disabled = true;
  try {
    const functionIds = [...document.querySelectorAll('[data-permission-check]:checked')].map((checkbox) => Number(checkbox.value));
    const result = await request(`/api/admin/roles/${state.permissionRoleId}/functions`, {
      method: 'PUT',
      body: { functionIds }
    });
    permissionDialog.close();
    showToast(result.message);
    await refreshAfterMutation();
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function loadFunctions() {
  const params = new URLSearchParams({ page: state.functions.page, keyword: state.functions.keyword });
  const data = await request(`/api/admin/functions?${params}`);
  state.functions.data = data;
  moduleContent.innerHTML = `
    <div class="module-header"><div><h2>功能列表</h2><p>共 ${data.pagination.total} 个一级或二级功能</p></div></div>
    <div class="module-toolbar">
      ${searchForm('搜索功能名称', state.functions.keyword)}
      <div class="toolbar-actions">
        <button class="button button-secondary button-compact" type="button" data-action="add-child-function"><i data-lucide="git-branch-plus" class="icon icon-sm"></i>新增二级功能</button>
        <button class="button button-compact" type="button" data-action="add-root-function"><i data-lucide="plus" class="icon icon-sm"></i>新增一级功能</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="admin-table">
        <thead><tr><th>功能</th><th>路由</th><th>层级</th><th>排序</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${data.items.length ? data.items.map(functionRow).join('') : emptyRow(6, '暂无功能')}</tbody>
      </table>
    </div>
    ${pagination(data.pagination)}
  `;
  lucide.createIcons();
}

function functionRow(item) {
  return `<tr>
    <td><div class="function-name ${item.parentId ? 'child' : ''}"><span class="function-icon"><i data-lucide="${escapeHtml(item.icon || 'circle')}" class="icon icon-sm"></i></span><div><div class="cell-primary">${escapeHtml(item.name)}</div>${item.parentName ? `<div class="cell-secondary">父级：${escapeHtml(item.parentName)}</div>` : ''}</div></div></td>
    <td><span class="code-value">${escapeHtml(item.route || '-')}</span></td>
    <td><span class="record-badge ${item.parentId ? 'default' : ''}">${item.parentId ? '二级' : '一级'}</span></td>
    <td>${item.sortOrder}</td>
    <td>${statusBadge(item.status, '启用', '禁用')}</td>
    <td><div class="row-actions">
      ${actionButton('edit-function', item.id, 'pencil', '编辑功能')}
      ${actionButton('toggle-function', item.id, item.status ? 'pause' : 'play', item.status ? '禁用功能' : '启用功能', 'warning')}
      ${actionButton('delete-function', item.id, 'trash-2', '删除功能', 'danger')}
    </div></td>
  </tr>`;
}

async function openFunctionDialog(id = null, defaultParentId = 0) {
  const treeData = await request('/api/admin/functions/tree');
  const item = id ? (await request(`/api/admin/functions/${id}`)).function : null;
  const parentId = item?.parentId || defaultParentId || 0;
  const roots = treeData.tree.filter((root) => root.id !== id);
  if (!item && defaultParentId && roots.length === 0) throw new Error('请先创建一级功能');
  openEntityDialog({
    title: item ? '编辑功能' : (defaultParentId ? '新增二级功能' : '新增一级功能'),
    description: '系统支持一级与二级功能，路由在全局范围内不可重复。',
    body: `<div class="form-grid">
      <div class="form-field"><label for="functionParent">父级功能</label><select class="form-select" id="functionParent" name="parentId"><option value="0">一级功能</option>${roots.map((root) => `<option value="${root.id}" ${root.id === parentId ? 'selected' : ''}>${escapeHtml(root.name)}</option>`).join('')}</select></div>
      <div class="form-field"><label for="functionIcon">图标</label><select class="form-select" id="functionIcon" name="icon">${ICON_OPTIONS.map((icon) => `<option value="${icon}" ${icon === (item?.icon || 'circle') ? 'selected' : ''}>${icon}</option>`).join('')}</select></div>
      <div class="form-field"><label for="functionName">功能名称<span>*</span></label><input class="form-input" id="functionName" name="name" value="${escapeHtml(item?.name || '')}" required maxlength="100"></div>
      <div class="form-field"><label for="functionSort">排序</label><input class="form-input" id="functionSort" name="sortOrder" type="number" min="0" max="9999" value="${item?.sortOrder ?? 0}"></div>
      <div class="form-field full"><label for="functionRoute">路由或权限标识</label><input class="form-input" id="functionRoute" name="route" value="${escapeHtml(item?.route || '')}" maxlength="255" placeholder="/admin#module 或 permission:module:action"></div>
      <div class="form-field"><label for="functionGroup">导航分组</label><select class="form-select" id="functionGroup" name="functionGroup"><option value="management" ${(item?.functionGroup || 'management') === 'management' ? 'selected' : ''}>系统管理</option><option value="workspace" ${item?.functionGroup === 'workspace' ? 'selected' : ''}>数据工作台</option></select></div>
    </div>`,
    onSubmit: async (values) => {
      const body = { ...values, parentId: Number(values.parentId), sortOrder: Number(values.sortOrder) };
      const result = item
        ? await request(`/api/admin/functions/${id}`, { method: 'PATCH', body })
        : await request('/api/admin/functions', { method: 'POST', body });
      showToast(result.message);
    }
  });
}

async function loadMenus() {
  const query = state.menus.roleId ? `?roleId=${state.menus.roleId}` : '';
  const data = await request(`/api/admin/menus${query}`);
  state.menus.data = data;
  state.menus.roleId = data.roleId;
  state.menus.order = [...data.selectedIds];
  moduleContent.innerHTML = `
    <div class="module-header"><div><h2>角色菜单配置</h2><p>菜单只能从角色已授权的一级功能中选择</p></div></div>
    <div class="menu-role-bar">
      <div class="menu-role-field"><label for="menuRoleSelect">选择角色</label><select class="form-select" id="menuRoleSelect" data-menu-role>${data.roles.map((role) => `<option value="${role.id}" ${role.id === data.roleId ? 'selected' : ''}>${escapeHtml(role.roleName)}${role.status ? '' : '（已禁用）'}</option>`).join('')}</select></div>
      <button class="button button-compact" type="button" data-action="save-menus"><i data-lucide="save" class="icon icon-sm"></i>保存菜单</button>
    </div>
    <div class="menu-config-grid">
      <section class="menu-config-section"><h3>可见菜单</h3><p>勾选菜单项；未授权或已禁用的功能不可选择。</p><div class="menu-check-list">${data.functions.map(menuCheckItem).join('') || '<div class="empty-inline">暂无一级功能</div>'}</div></section>
      <section class="menu-config-section"><h3>菜单预览与排序</h3><p>使用上下箭头调整显示顺序，保存后立即生效。</p><div class="menu-preview-list" id="menuPreviewList"></div></section>
    </div>
  `;
  renderMenuPreview();
  lucide.createIcons();
}

function menuCheckItem(item) {
  const disabled = !item.permitted || !item.status;
  const badge = !item.status ? '<span class="record-badge inactive">已禁用</span>' : (!item.permitted ? '<span class="record-badge warning">未授权</span>' : '');
  return `<label class="menu-check-item ${disabled ? 'disabled' : ''}">
    <input type="checkbox" value="${item.id}" data-menu-check ${state.menus.order.includes(item.id) ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
    <span class="menu-item-icon"><i data-lucide="${escapeHtml(item.icon || 'circle')}" class="icon icon-sm"></i></span>
    <span class="menu-item-copy"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.route || '-')}</span></span>
    ${badge}
  </label>`;
}

function updateMenuSelection(checkbox) {
  const id = Number(checkbox.value);
  if (checkbox.checked && !state.menus.order.includes(id)) state.menus.order.push(id);
  if (!checkbox.checked) state.menus.order = state.menus.order.filter((item) => item !== id);
  renderMenuPreview();
}

function renderMenuPreview() {
  const container = document.getElementById('menuPreviewList');
  if (!container || !state.menus.data) return;
  if (state.menus.order.length === 0) {
    container.innerHTML = '<div class="empty-inline">当前角色没有可见菜单</div>';
    return;
  }
  const byId = new Map(state.menus.data.functions.map((item) => [item.id, item]));
  container.innerHTML = state.menus.order.map((id, index) => {
    const item = byId.get(id);
    if (!item) return '';
    return `<div class="menu-preview-item">
      <span class="code-value">${String(index + 1).padStart(2, '0')}</span>
      <span class="menu-item-icon"><i data-lucide="${escapeHtml(item.icon || 'circle')}" class="icon icon-sm"></i></span>
      <span class="menu-item-copy"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.functionGroup === 'workspace' ? '数据工作台' : '系统管理')}</span></span>
      <span class="menu-order-actions">
        <button type="button" data-action="move-menu" data-id="${id}" data-direction="up" ${index === 0 ? 'disabled' : ''} aria-label="上移 ${escapeHtml(item.name)}"><i data-lucide="arrow-up" class="icon icon-sm"></i></button>
        <button type="button" data-action="move-menu" data-id="${id}" data-direction="down" ${index === state.menus.order.length - 1 ? 'disabled' : ''} aria-label="下移 ${escapeHtml(item.name)}"><i data-lucide="arrow-down" class="icon icon-sm"></i></button>
      </span>
    </div>`;
  }).join('');
  lucide.createIcons();
}

async function loadSources() {
  const params = businessListParams('sources');
  const data = await request(`/api/admin/sources?${params}`);
  state.sources.data = data;
  moduleContent.innerHTML = `
    ${moduleHeader('瞭源列表', `共 ${data.pagination.total} 个数据接入`, 'add-source', 'database', '新增瞭源', can('sourceEdit'))}
    ${searchToolbar('搜索瞭源编号或名称', state.sources.keyword)}
    <div class="table-wrap">
      <table class="admin-table business-table">
        <thead><tr><th>瞭源</th><th>类型</th><th>Endpoint</th><th>认证</th><th>采集任务</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead>
        <tbody>${data.items.length ? data.items.map(sourceRow).join('') : emptyRow(8, '暂无瞭源')}</tbody>
      </table>
    </div>
    ${pagination(data.pagination)}
  `;
  lucide.createIcons();
}

function sourceRow(source) {
  return `<tr>
    <td><div class="cell-primary">${escapeHtml(source.name)}</div><div class="cell-secondary code-value">${escapeHtml(source.code)}</div></td>
    <td><span class="record-badge default">${escapeHtml(sourceTypeLabel(source.type))}</span></td>
    <td><div class="endpoint-value" title="${escapeHtml(source.endpoint || '-')}">${escapeHtml(source.endpoint || '-')}</div></td>
    <td>${escapeHtml(authTypeLabel(source.authType))}</td>
    <td>${formatNumber(source.collectionCount || 0)}</td>
    <td>${binaryStatusBadge(source.status)}</td>
    <td>${escapeHtml(formatDate(source.updatedAt))}</td>
    <td><div class="row-actions">
      ${actionButton('view-source', source.id, 'eye', '查看瞭源')}
      ${can('sourceEdit') ? `${actionButton('edit-source', source.id, 'pencil', '编辑瞭源')}${actionButton('delete-source', source.id, 'trash-2', '删除瞭源', 'danger')}` : ''}
    </div></td>
  </tr>`;
}

async function openSourceDialog(id = null) {
  if (detailDialog.open) detailDialog.close();
  const source = id ? (await request(`/api/admin/sources/${id}`)).source : null;
  openEntityDialog({
    title: source ? '编辑瞭源' : '新增瞭源',
    description: source ? '更新接入地址、认证配置与运行状态。' : '登记数据库、API、文件或流式数据入口。',
    wide: true,
    body: `<div class="form-grid">
      <div class="form-field"><label for="sourceCode">瞭源编号<span>*</span></label><input class="form-input" id="sourceCode" name="code" value="${escapeHtml(source?.code || '')}" required maxlength="80" placeholder="例如 customer_db"></div>
      <div class="form-field"><label for="sourceName">瞭源名称<span>*</span></label><input class="form-input" id="sourceName" name="name" value="${escapeHtml(source?.name || '')}" required maxlength="100"></div>
      <div class="form-field"><label for="sourceType">接入类型<span>*</span></label><select class="form-select" id="sourceType" name="type" required>${selectOptions([
        ['db', '数据库'], ['api', 'API'], ['file', '文件'], ['stream', '数据流']
      ], source?.type || 'db')}</select></div>
      <div class="form-field"><label for="sourceAuthType">认证方式<span>*</span></label><select class="form-select" id="sourceAuthType" name="authType" required>${selectOptions([
        ['none', '无认证'], ['basic', 'Basic'], ['token', 'Token'], ['oauth', 'OAuth']
      ], source?.authType || 'none')}</select></div>
      <div class="form-field full"><label for="sourceEndpoint">Endpoint</label><input class="form-input" id="sourceEndpoint" name="endpoint" value="${escapeHtml(source?.endpoint || '')}" maxlength="500" placeholder="mysql://host:3306/database 或 https://api.example.com"></div>
      <div class="form-field full"><label for="sourceAuthConfig">认证配置（JSON）</label><textarea class="form-textarea code-value" id="sourceAuthConfig" name="authConfig" rows="5" spellcheck="false">${escapeHtml(formatJsonInput(source?.authConfig, {}))}</textarea><p class="form-hint">敏感字段由服务端保存；列表不会展开显示配置内容。</p></div>
      <div class="form-field"><label for="sourceStatus">状态</label><select class="form-select" id="sourceStatus" name="status">${selectOptions([[1, '启用'], [0, '禁用']], Number(source?.status ?? 1))}</select></div>
      <div class="form-field full"><label for="sourceDescription">描述</label><textarea class="form-textarea" id="sourceDescription" name="description" maxlength="1000">${escapeHtml(source?.description || '')}</textarea></div>
    </div>`,
    onSubmit: async (values) => {
      const body = {
        ...values,
        status: Number(values.status),
        authConfig: parseJsonField(values.authConfig, 'object', '认证配置')
      };
      const result = source
        ? await request(`/api/admin/sources/${id}`, { method: 'PATCH', body })
        : await request('/api/admin/sources', { method: 'POST', body });
      showToast(result.message);
    }
  });
}

async function openSourceDetail(id) {
  const data = await request(`/api/admin/sources/${id}`);
  const source = data.source;
  const collections = data.collections || [];
  openDetailDialog({
    title: '瞭源详情',
    description: '接入配置与关联采集任务',
    body: `
      ${detailOverview(source.name, `${source.code} · ${sourceTypeLabel(source.type)}`, source.description, binaryStatusBadge(source.status))}
      <div class="detail-kv-grid">
        ${detailKv('Endpoint', source.endpoint || '-')}
        ${detailKv('认证方式', authTypeLabel(source.authType))}
        ${detailKv('关联任务', `${collections.length} 个`)}
        ${detailKv('创建时间', formatDateTime(source.createdAt))}
        ${detailKv('更新时间', formatDateTime(source.updatedAt))}
        ${detailKv('瞭源 ID', source.id)}
      </div>
      ${detailSection('认证配置', '仅供当前管理操作核对', source.authConfigRestricted || !can('sourceEdit')
        ? '<div class="detail-empty">需要瞭源编辑权限查看</div>'
        : `<pre class="detail-code-block">${escapeHtml(formatJsonInput(source.authConfig, {}))}</pre>`)}
      ${detailSection('关联采集任务', '使用该瞭源的数据采集配置', collections.length ? `<div class="detail-table-wrap"><table class="detail-table"><thead><tr><th>任务</th><th>调度</th><th>目标表</th><th>状态</th>${can('collectView') ? '<th>操作</th>' : ''}</tr></thead><tbody>${collections.map((item) => `<tr>
        <td><div class="cell-primary">${escapeHtml(item.name)}</div><div class="cell-secondary code-value">${escapeHtml(item.code)}</div></td>
        <td>${escapeHtml(collectionSchedule(item))}</td>
        <td><span class="code-value">${escapeHtml(item.targetTable || '-')}</span></td>
        <td>${collectionStatusBadge(item.status)}</td>
        ${can('collectView') ? `<td>${actionButton('view-collection', item.id, 'eye', '查看采集任务')}</td>` : ''}
      </tr>`).join('')}</tbody></table></div>` : '<div class="detail-empty">当前瞭源尚未关联采集任务</div>')}
    `,
    actions: can('sourceEdit') ? `<button class="button button-secondary" type="button" data-action="edit-source" data-id="${source.id}"><i data-lucide="pencil" class="icon icon-sm"></i>编辑瞭源</button>` : ''
  });
}

async function loadCollections() {
  const params = businessListParams('collections');
  const data = await request(`/api/admin/collections?${params}`);
  state.collections.data = data;
  moduleContent.innerHTML = `
    ${moduleHeader('采集任务', `共 ${data.pagination.total} 个任务`, 'add-collection', 'radar', '新增任务', can('collectEdit'))}
    ${searchToolbar('搜索任务编号或名称', state.collections.keyword)}
    <div class="table-wrap">
      <table class="admin-table business-table">
        <thead><tr><th>任务</th><th>瞭源</th><th>调度方式</th><th>目标表</th><th>最近运行</th><th>状态</th><th>历史</th><th>操作</th></tr></thead>
        <tbody>${data.items.length ? data.items.map(collectionRow).join('') : emptyRow(8, '暂无采集任务')}</tbody>
      </table>
    </div>
    ${pagination(data.pagination)}
  `;
  lucide.createIcons();
}

function collectionRow(collection) {
  return `<tr>
    <td><div class="cell-primary">${escapeHtml(collection.name)}</div><div class="cell-secondary code-value">${escapeHtml(collection.code)}</div></td>
    <td>${escapeHtml(collection.sourceName || '-')}</td>
    <td>${escapeHtml(collectionSchedule(collection))}</td>
    <td><span class="code-value">${escapeHtml(collection.targetTable || '-')}</span></td>
    <td><div>${escapeHtml(formatDateTime(collection.lastRunAt))}</div><div class="cell-secondary">${runStatusText(collection.lastStatus)}</div></td>
    <td>${collectionStatusBadge(collection.status)}</td>
    <td>${formatNumber(collection.historyCount || 0)}</td>
    <td><div class="row-actions">
      ${actionButton('view-collection', collection.id, 'eye', '查看任务')}
      ${can('collectRun') ? actionButton('run-collection', collection.id, 'play', '立即执行') : ''}
      ${can('collectEdit') ? `${actionButton('edit-collection', collection.id, 'pencil', '编辑任务')}${actionButton('delete-collection', collection.id, 'trash-2', '删除任务', 'danger')}` : ''}
    </div></td>
  </tr>`;
}

async function openCollectionDialog(id = null) {
  if (detailDialog.open) detailDialog.close();
  const [detail, sourceData] = await Promise.all([
    id ? request(`/api/admin/collections/${id}`) : Promise.resolve(null),
    request('/api/admin/collections/options')
  ]);
  const collection = detail?.collection || null;
  const sources = [...(sourceData.sources || sourceData.items || [])];
  openEntityDialog({
    title: collection ? '编辑采集任务' : '新增采集任务',
    description: collection ? '调整数据来源、调度策略和字段映射。' : '创建一个手动或自动执行的数据采集任务。',
    wide: true,
    body: `<div class="form-grid">
      <div class="form-field"><label for="collectionCode">任务编号<span>*</span></label><input class="form-input" id="collectionCode" name="code" value="${escapeHtml(collection?.code || '')}" required maxlength="80" placeholder="例如 customer_sync"></div>
      <div class="form-field"><label for="collectionName">任务名称<span>*</span></label><input class="form-input" id="collectionName" name="name" value="${escapeHtml(collection?.name || '')}" required maxlength="100"></div>
      <div class="form-field"><label for="collectionSource">瞭源</label><select class="form-select" id="collectionSource" name="sourceId"><option value="">暂不关联瞭源</option>${sources.map((source) => `<option value="${source.id}" ${source.id === collection?.sourceId ? 'selected' : ''}>${escapeHtml(source.name)} · ${escapeHtml(source.code)}${Number(source.status) === 1 ? '' : '（已禁用）'}</option>`).join('')}</select></div>
      <div class="form-field"><label for="collectionSchedule">调度方式<span>*</span></label><select class="form-select" id="collectionSchedule" name="scheduleType" required>${selectOptions([
        ['manual', '手动执行'], ['cron', 'Cron 定时'], ['interval', '固定周期']
      ], collection?.scheduleType || 'manual')}</select></div>
      <div class="form-field" data-schedule-field="cron"><label for="collectionCron">Cron 表达式<span>*</span></label><input class="form-input" id="collectionCron" name="cronExpr" value="${escapeHtml(collection?.cronExpr || '')}" maxlength="100" placeholder="0 2 * * *"></div>
      <div class="form-field" data-schedule-field="interval"><label for="collectionInterval">周期秒数<span>*</span></label><input class="form-input" id="collectionInterval" name="intervalSec" type="number" min="1" value="${collection?.intervalSec || 3600}"></div>
      <div class="form-field"><label for="collectionTarget">目标表</label><input class="form-input" id="collectionTarget" name="targetTable" value="${escapeHtml(collection?.targetTable || '')}" maxlength="128" placeholder="例如 dwd_customer_full"></div>
      <div class="form-field"><label for="collectionStatus">状态</label><select class="form-select" id="collectionStatus" name="status">${selectOptions([
        ['paused', '已暂停'], ['running', '运行中'], ['error', '异常']
      ], collection?.status || 'paused')}</select></div>
      <div class="form-field full"><label for="collectionFields">字段映射（JSON 数组）</label><textarea class="form-textarea code-value" id="collectionFields" name="fieldsSchema" rows="7" spellcheck="false">${escapeHtml(formatJsonInput(collection?.fieldsSchema, []))}</textarea><p class="form-hint">每项可使用 src / dst 描述来源字段和目标字段。</p></div>
    </div>`,
    onSubmit: async (values) => {
      const body = {
        ...values,
        sourceId: values.sourceId ? Number(values.sourceId) : null,
        intervalSec: Number(values.intervalSec || 0),
        fieldsSchema: parseJsonField(values.fieldsSchema, 'array', '字段映射')
      };
      const result = collection
        ? await request(`/api/admin/collections/${id}`, { method: 'PATCH', body })
        : await request('/api/admin/collections', { method: 'POST', body });
      showToast(result.message);
    }
  });
  const scheduleSelect = document.getElementById('collectionSchedule');
  const updateScheduleFields = () => {
    entityForm.querySelectorAll('[data-schedule-field]').forEach((field) => {
      const active = field.dataset.scheduleField === scheduleSelect.value;
      field.hidden = !active;
      field.querySelector('input').required = active;
    });
  };
  scheduleSelect.addEventListener('change', updateScheduleFields);
  updateScheduleFields();
}

async function openCollectionDetail(id) {
  const [data, historyData] = await Promise.all([
    request(`/api/admin/collections/${id}`),
    request(`/api/admin/collections/${id}/history?page=1&pageSize=20`)
  ]);
  const collection = data.collection;
  const source = data.source;
  const history = historyData.items || data.history || [];
  const mappings = Array.isArray(collection.fieldsSchema) ? collection.fieldsSchema : [];
  openDetailDialog({
    title: '采集任务详情',
    description: '调度配置、字段映射与最近执行结果',
    body: `
      ${detailOverview(collection.name, `${collection.code} · ${collectionSchedule(collection)}`, '', collectionStatusBadge(collection.status))}
      <div class="detail-kv-grid">
        ${detailKv('关联瞭源', source ? `${source.name} · ${source.code}` : '-')}
        ${detailKv('目标表', collection.targetTable || '-', true)}
        ${detailKv('调度方式', collectionSchedule(collection))}
        ${detailKv('最近运行', formatDateTime(collection.lastRunAt))}
        ${detailKv('最近结果', runStatusText(collection.lastStatus))}
        ${detailKv('历史次数', `${historyData.pagination?.total ?? collection.historyCount ?? history.length} 次`)}
      </div>
      ${detailSection('字段映射', '来源字段到目标字段的转换关系', mappings.length ? `<div class="detail-table-wrap"><table class="detail-table"><thead><tr><th>来源字段</th><th>目标字段</th><th>配置</th></tr></thead><tbody>${mappings.map((mapping) => `<tr>
        <td><span class="code-value">${escapeHtml(mapping.src ?? mapping.source ?? '-')}</span></td>
        <td><span class="code-value">${escapeHtml(mapping.dst ?? mapping.target ?? '-')}</span></td>
        <td><span class="cell-secondary">${escapeHtml(mapping.type || mapping.transform || '-')}</span></td>
      </tr>`).join('')}</tbody></table></div>` : '<div class="detail-empty">暂无字段映射</div>')}
      ${detailSection('执行历史', `最近 ${history.length} 条记录`, history.length ? `<div class="detail-table-wrap"><table class="detail-table"><thead><tr><th>开始时间</th><th>状态</th><th>处理行数</th><th>耗时</th></tr></thead><tbody>${history.map((run) => `<tr>
        <td>${escapeHtml(formatDateTime(run.startedAt || run.createdAt))}</td>
        <td>${runStatusBadge(run.status)}</td>
        <td>${formatNumber(run.rows ?? run.rowCount ?? 0)}</td>
        <td>${escapeHtml(formatDuration(run.durationMs ?? run.duration))}</td>
      </tr>`).join('')}</tbody></table></div>` : '<div class="detail-empty">该任务尚无执行记录</div>')}
    `,
    actions: `${can('collectEdit') ? `<button class="button button-secondary" type="button" data-action="edit-collection" data-id="${collection.id}"><i data-lucide="pencil" class="icon icon-sm"></i>编辑任务</button>` : ''}
      ${can('collectRun') ? `<button class="button" type="button" data-action="run-collection" data-id="${collection.id}"><i data-lucide="play" class="icon icon-sm"></i>立即执行</button>` : ''}`
  });
}

async function runCollection(id) {
  if (!await confirmAction('确认立即执行该采集任务吗？系统会记录本次执行结果。')) return;
  const result = await request(`/api/admin/collections/${id}/run`, { method: 'POST', body: {} });
  showToast(result.message);
  await Promise.all([refreshSummary(), loadModule(state.activeModule)]);
  await openCollectionDetail(id);
}

async function loadWarehouse() {
  const params = businessListParams('warehouse');
  const data = await request(`/api/admin/warehouse?${params}`);
  state.warehouse.data = data;
  moduleContent.innerHTML = `
    ${moduleHeader('数据集列表', `共 ${data.pagination.total} 个数据集`, 'add-dataset', 'warehouse', '新增数据集', can('warehouseEdit'))}
    ${searchToolbar('搜索数据集编号或名称', state.warehouse.keyword)}
    <div class="table-wrap">
      <table class="admin-table business-table">
        <thead><tr><th>数据集</th><th>来源</th><th>存储</th><th>数据规模</th><th>负责人</th><th>模型</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${data.items.length ? data.items.map(datasetRow).join('') : emptyRow(8, '暂无数据集')}</tbody>
      </table>
    </div>
    ${pagination(data.pagination)}
  `;
  lucide.createIcons();
}

function datasetRow(dataset) {
  return `<tr>
    <td><div class="cell-primary">${escapeHtml(dataset.name)}</div><div class="cell-secondary code-value">${escapeHtml(dataset.code)}</div></td>
    <td>${escapeHtml(datasetSourceTypeLabel(dataset.sourceType))}</td>
    <td><span class="record-badge default">${escapeHtml(storageLabel(dataset.storage))}</span></td>
    <td><div>${formatNumber(dataset.rowCount || 0)} 行</div><div class="cell-secondary">${formatSize(dataset.sizeMb)}</div></td>
    <td>${escapeHtml(dataset.owner || '-')}</td>
    <td>${formatNumber(dataset.modelCount || 0)}</td>
    <td>${binaryStatusBadge(dataset.status)}</td>
    <td><div class="row-actions">
      ${actionButton('view-dataset', dataset.id, 'eye', '查看数据集')}
      ${can('warehouseEdit') ? `${actionButton('edit-dataset', dataset.id, 'pencil', '编辑数据集')}${actionButton('delete-dataset', dataset.id, 'trash-2', '删除数据集', 'danger')}` : ''}
    </div></td>
  </tr>`;
}

async function openDatasetDialog(id = null) {
  if (detailDialog.open) detailDialog.close();
  const dataset = id ? (await request(`/api/admin/warehouse/${id}`)).dataset : null;
  openEntityDialog({
    title: dataset ? '编辑数据集' : '新增数据集',
    description: dataset ? '更新数据集规模、存储位置和字段定义。' : '登记可供分析和模型使用的数据资产。',
    wide: true,
    body: `<div class="form-grid">
      <div class="form-field"><label for="datasetCode">数据集编号<span>*</span></label><input class="form-input" id="datasetCode" name="code" value="${escapeHtml(dataset?.code || '')}" required maxlength="80" placeholder="例如 dwd_customer_full"></div>
      <div class="form-field"><label for="datasetName">数据集名称<span>*</span></label><input class="form-input" id="datasetName" name="name" value="${escapeHtml(dataset?.name || '')}" required maxlength="100"></div>
      <div class="form-field"><label for="datasetSourceType">来源类型<span>*</span></label><select class="form-select" id="datasetSourceType" name="sourceType" required>${selectOptions([
        ['internal', '内部数据'], ['derived', '派生数据'], ['external', '外部数据']
      ], dataset?.sourceType || 'internal')}</select></div>
      <div class="form-field"><label for="datasetStorage">存储方式<span>*</span></label><select class="form-select" id="datasetStorage" name="storage" required>${selectOptions([
        ['database', '数据库'], ['file', '文件'], ['view', '视图']
      ], dataset?.storage || 'database')}</select></div>
      <div class="form-field"><label for="datasetRows">行数</label><input class="form-input" id="datasetRows" name="rowCount" type="number" min="0" step="1" value="${dataset?.rowCount ?? 0}"></div>
      <div class="form-field"><label for="datasetSize">大小（MB）</label><input class="form-input" id="datasetSize" name="sizeMb" type="number" min="0" step="0.01" value="${dataset?.sizeMb ?? 0}"></div>
      <div class="form-field"><label for="datasetOwner">负责人</label><input class="form-input" id="datasetOwner" name="owner" value="${escapeHtml(dataset?.owner || '')}" maxlength="100"></div>
      <div class="form-field"><label for="datasetStatus">状态</label><select class="form-select" id="datasetStatus" name="status">${selectOptions([[1, '启用'], [0, '禁用']], Number(dataset?.status ?? 1))}</select></div>
      <div class="form-field full"><label for="datasetSchema">字段定义（JSON 数组）</label><textarea class="form-textarea code-value" id="datasetSchema" name="schemaFields" rows="8" spellcheck="false">${escapeHtml(formatJsonInput(dataset?.schemaFields, []))}</textarea><p class="form-hint">每个字段至少包含 name 和 type。</p></div>
      <div class="form-field full"><label for="datasetDescription">描述</label><textarea class="form-textarea" id="datasetDescription" name="description" maxlength="1000">${escapeHtml(dataset?.description || '')}</textarea></div>
    </div>`,
    onSubmit: async (values) => {
      const body = {
        ...values,
        rowCount: Number(values.rowCount || 0),
        sizeMb: Number(values.sizeMb || 0),
        status: Number(values.status),
        schemaFields: parseJsonField(values.schemaFields, 'array', '字段定义')
      };
      const result = dataset
        ? await request(`/api/admin/warehouse/${id}`, { method: 'PATCH', body })
        : await request('/api/admin/warehouse', { method: 'POST', body });
      showToast(result.message);
    }
  });
}

async function openDatasetDetail(id) {
  const data = await request(`/api/admin/warehouse/${id}`);
  const dataset = data.dataset;
  const models = data.models || [];
  const fields = Array.isArray(dataset.schemaFields) ? dataset.schemaFields : [];
  openDetailDialog({
    title: '数据集详情',
    description: '存储信息、字段结构与关联模型',
    body: `
      ${detailOverview(dataset.name, `${dataset.code} · ${storageLabel(dataset.storage)}`, dataset.description, binaryStatusBadge(dataset.status))}
      <div class="detail-kv-grid">
        ${detailKv('来源类型', datasetSourceTypeLabel(dataset.sourceType))}
        ${detailKv('数据规模', `${formatNumber(dataset.rowCount || 0)} 行`)}
        ${detailKv('存储大小', formatSize(dataset.sizeMb))}
        ${detailKv('负责人', dataset.owner || '-')}
        ${detailKv('关联模型', `${models.length} 个`)}
        ${detailKv('更新时间', formatDateTime(dataset.updatedAt))}
      </div>
      ${detailSection('字段定义', `共 ${fields.length} 个字段`, fields.length ? `<div class="detail-table-wrap"><table class="detail-table"><thead><tr><th>字段名</th><th>类型</th><th>可空</th><th>说明</th></tr></thead><tbody>${fields.map((field) => `<tr>
        <td><span class="code-value">${escapeHtml(field.name || '-')}</span></td>
        <td>${escapeHtml(field.type || '-')}</td>
        <td>${field.nullable === undefined ? '-' : (field.nullable ? '是' : '否')}</td>
        <td>${escapeHtml(field.description || field.comment || '-')}</td>
      </tr>`).join('')}</tbody></table></div>` : '<div class="detail-empty">暂无字段定义</div>')}
      ${detailSection('关联模型', '使用该数据集进行训练的模型', models.length ? `<div class="detail-table-wrap"><table class="detail-table"><thead><tr><th>模型</th><th>算法</th><th>版本</th><th>状态</th>${can('modelView') ? '<th>操作</th>' : ''}</tr></thead><tbody>${models.map((model) => `<tr>
        <td><div class="cell-primary">${escapeHtml(model.name)}</div><div class="cell-secondary code-value">${escapeHtml(model.code)}</div></td>
        <td>${escapeHtml(model.algo || '-')}</td>
        <td><span class="code-value">${escapeHtml(model.version || '-')}</span></td>
        <td>${modelStatusBadge(model.status)}</td>
        ${can('modelView') ? `<td>${actionButton('view-model', model.id, 'eye', '查看模型')}</td>` : ''}
      </tr>`).join('')}</tbody></table></div>` : '<div class="detail-empty">当前数据集尚未关联模型</div>')}
    `,
    actions: can('warehouseEdit') ? `<button class="button button-secondary" type="button" data-action="edit-dataset" data-id="${dataset.id}"><i data-lucide="pencil" class="icon icon-sm"></i>编辑数据集</button>` : ''
  });
}

async function loadModels() {
  const params = businessListParams('models');
  const data = await request(`/api/admin/models?${params}`);
  state.models.data = data;
  moduleContent.innerHTML = `
    ${moduleHeader('模型列表', `共 ${data.pagination.total} 个模型`, 'add-model', 'brain-circuit', '新增模型', can('modelEdit'))}
    ${searchToolbar('搜索模型编号或名称', state.models.keyword)}
    <div class="table-wrap">
      <table class="admin-table business-table">
        <thead><tr><th>模型</th><th>算法</th><th>训练数据集</th><th>目标字段</th><th>评估指标</th><th>训练时间</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${data.items.length ? data.items.map(modelRow).join('') : emptyRow(8, '暂无模型')}</tbody>
      </table>
    </div>
    ${pagination(data.pagination)}
  `;
  lucide.createIcons();
}

function modelRow(model) {
  return `<tr>
    <td><div class="cell-primary">${escapeHtml(model.name)}</div><div class="cell-secondary code-value">${escapeHtml(model.code)} · ${escapeHtml(model.version || '-')}</div></td>
    <td><span class="record-badge default">${escapeHtml(model.algo || '-')}</span></td>
    <td>${escapeHtml(model.datasetName || '-')}</td>
    <td><span class="code-value">${escapeHtml(model.target || '-')}</span></td>
    <td>${metricsInline(model.metrics)}</td>
    <td>${escapeHtml(formatDate(model.trainedAt))}</td>
    <td>${modelStatusBadge(model.status)}</td>
    <td><div class="row-actions">
      ${actionButton('view-model', model.id, 'eye', '查看模型')}
      ${can('modelEdit') ? `${actionButton('edit-model', model.id, 'pencil', '编辑模型')}${actionButton('delete-model', model.id, 'trash-2', '删除模型', 'danger')}` : ''}
    </div></td>
  </tr>`;
}

async function openModelDialog(id = null) {
  if (detailDialog.open) detailDialog.close();
  const [detail, datasetData] = await Promise.all([
    id ? request(`/api/admin/models/${id}`) : Promise.resolve(null),
    request('/api/admin/models/options')
  ]);
  const model = detail?.model || null;
  const datasets = [...(datasetData.datasets || datasetData.items || [])];
  openEntityDialog({
    title: model ? '编辑模型' : '新增模型',
    description: model ? '更新模型版本、训练字段和评估指标。' : '登记一个可训练和发布的分析模型。',
    wide: true,
    body: `<div class="form-grid">
      <div class="form-field"><label for="modelCode">模型编号<span>*</span></label><input class="form-input" id="modelCode" name="code" value="${escapeHtml(model?.code || '')}" required maxlength="80" placeholder="例如 churn_xgb_v1"></div>
      <div class="form-field"><label for="modelName">模型名称<span>*</span></label><input class="form-input" id="modelName" name="name" value="${escapeHtml(model?.name || '')}" required maxlength="100"></div>
      <div class="form-field"><label for="modelAlgo">算法<span>*</span></label><select class="form-select" id="modelAlgo" name="algo" required>${selectOptions([
        ['xgboost', 'XGBoost'], ['lightgbm', 'LightGBM'], ['transformer', 'Transformer'], ['custom', '自定义']
      ], model?.algo || 'xgboost')}</select></div>
      <div class="form-field"><label for="modelVersion">版本<span>*</span></label><input class="form-input" id="modelVersion" name="version" value="${escapeHtml(model?.version || 'v0.1.0')}" required maxlength="40"></div>
      <div class="form-field"><label for="modelDataset">训练数据集</label><select class="form-select" id="modelDataset" name="sourceDatasetId"><option value="">暂不关联数据集</option>${datasets.map((dataset) => `<option value="${dataset.id}" ${dataset.id === model?.sourceDatasetId ? 'selected' : ''}>${escapeHtml(dataset.name)} · ${escapeHtml(dataset.code)}${Number(dataset.status) === 1 ? '' : '（已禁用）'}</option>`).join('')}</select></div>
      <div class="form-field"><label for="modelStatus">状态</label><select class="form-select" id="modelStatus" name="status" ${can('modelOps') ? '' : 'disabled'}>${selectOptions([
        ['draft', '草稿'], ['training', '训练中'], ['ready', '就绪'], ['serving', '服务中'], ['deprecated', '已下线']
      ], model?.status || 'draft')}</select></div>
      <div class="form-field"><label for="modelTarget">目标字段</label><input class="form-input" id="modelTarget" name="target" value="${escapeHtml(model?.target || '')}" maxlength="128" placeholder="例如 is_churn"></div>
      <div class="form-field full"><label for="modelFeatures">特征字段（JSON 数组）</label><textarea class="form-textarea code-value" id="modelFeatures" name="features" rows="6" spellcheck="false">${escapeHtml(formatJsonInput(model?.features, []))}</textarea></div>
      <div class="form-field full"><label for="modelMetrics">评估指标（JSON 对象）</label><textarea class="form-textarea code-value" id="modelMetrics" name="metrics" rows="5" spellcheck="false">${escapeHtml(formatJsonInput(model?.metrics, {}))}</textarea></div>
      <div class="form-field full"><label for="modelDescription">描述</label><textarea class="form-textarea" id="modelDescription" name="description" maxlength="1000">${escapeHtml(model?.description || '')}</textarea></div>
    </div>`,
    onSubmit: async (values) => {
      const body = {
        ...values,
        sourceDatasetId: values.sourceDatasetId ? Number(values.sourceDatasetId) : null,
        features: parseJsonField(values.features, 'array', '特征字段'),
        metrics: parseJsonField(values.metrics, 'object', '评估指标')
      };
      const result = model
        ? await request(`/api/admin/models/${id}`, { method: 'PATCH', body })
        : await request('/api/admin/models', { method: 'POST', body });
      showToast(result.message);
    }
  });
}

async function openModelDetail(id) {
  const data = await request(`/api/admin/models/${id}`);
  const model = data.model;
  const dataset = data.dataset;
  const features = Array.isArray(model.features) ? model.features : [];
  const metrics = model.metrics && typeof model.metrics === 'object' && !Array.isArray(model.metrics) ? model.metrics : {};
  const metricEntries = Object.entries(metrics);
  openDetailDialog({
    title: '模型详情',
    description: '训练配置、评估指标与推理服务状态',
    body: `
      ${detailOverview(model.name, `${model.code} · ${model.algo} ${model.version}`, model.description, modelStatusBadge(model.status))}
      <div class="detail-kv-grid">
        ${detailKv('训练数据集', dataset ? `${dataset.name} · ${dataset.code}` : '-')}
        ${detailKv('目标字段', model.target || '-')}
        ${detailKv('算法', model.algo || '-')}
        ${detailKv('训练时间', formatDateTime(model.trainedAt))}
        ${detailKv('上线时间', formatDateTime(model.servedAt))}
        ${detailKv('更新时间', formatDateTime(model.updatedAt))}
      </div>
      ${detailSection('评估指标', '当前版本的模型效果', metricEntries.length ? `<div class="detail-metrics">${metricEntries.map(([key, value]) => `<div class="detail-metric"><span>${escapeHtml(key)}</span><strong>${escapeHtml(formatMetricValue(value))}</strong></div>`).join('')}</div>` : '<div class="detail-empty">暂无评估指标</div>')}
      ${detailSection('特征字段', `共 ${features.length} 个输入特征`, features.length ? `<div class="detail-chip-list">${features.map((feature) => `<span class="detail-chip">${escapeHtml(typeof feature === 'object' ? feature.name || JSON.stringify(feature) : feature)}</span>`).join('')}</div>` : '<div class="detail-empty">暂无特征字段</div>')}
    `,
    actions: modelDetailActions(model)
  });
}

function modelDetailActions(model) {
  const actions = [];
  if (can('modelEdit')) actions.push(`<button class="button button-secondary" type="button" data-action="edit-model" data-id="${model.id}"><i data-lucide="pencil" class="icon icon-sm"></i>编辑模型</button>`);
  if (can('modelOps') && model.status !== 'training') actions.push(`<button class="button button-secondary" type="button" data-action="transition-model" data-transition="train" data-id="${model.id}"><i data-lucide="zap" class="icon icon-sm"></i>启动训练</button>`);
  if (can('modelOps') && model.status !== 'serving') actions.push(`<button class="button" type="button" data-action="transition-model" data-transition="serve" data-id="${model.id}"><i data-lucide="rocket" class="icon icon-sm"></i>上线推理</button>`);
  if (can('modelOps') && model.status !== 'deprecated') actions.push(`<button class="button button-danger" type="button" data-action="transition-model" data-transition="deprecate" data-id="${model.id}"><i data-lucide="power-off" class="icon icon-sm"></i>下线</button>`);
  return actions.join('');
}

async function transitionModel(id, action) {
  const labels = { train: '启动模型训练', serve: '上线模型推理服务', deprecate: '下线该模型' };
  if (!await confirmAction(`确认${labels[action] || '切换模型状态'}吗？`)) return;
  const result = await request(`/api/admin/models/${id}/transition`, { method: 'POST', body: { action } });
  showToast(result.message);
  await Promise.all([refreshSummary(), loadModule(state.activeModule)]);
  await openModelDetail(id);
}

async function handleModuleAction(element) {
  const action = element.dataset.action;
  const id = Number(element.dataset.id);
  if (action === 'page') {
    state[state.activeModule].page = Number(element.dataset.page);
    await loadModule(state.activeModule);
    return;
  }
  if (action === 'reset-search') {
    state[state.activeModule].keyword = '';
    state[state.activeModule].page = 1;
    await loadModule(state.activeModule);
    return;
  }

  if (action === 'add-user') return openUserDialog();
  if (action === 'edit-user') return openUserDialog(id);
  if (action === 'toggle-user') return toggleEntity(`/api/admin/users/${id}/status`, 'PATCH');
  if (action === 'delete-user') return deleteEntity(`/api/admin/users/${id}`, '确定删除该用户吗？删除后该账号将无法登录。');

  if (action === 'add-role') return openRoleDialog();
  if (action === 'edit-role') return openRoleDialog(id);
  if (action === 'bind-role') return openPermissionDialog(id);
  if (action === 'toggle-role') return toggleEntity(`/api/admin/roles/${id}/status`, 'PATCH');
  if (action === 'delete-role') return deleteEntity(`/api/admin/roles/${id}`, '确定删除该角色吗？已分配用户的角色无法删除。');

  if (action === 'add-root-function') return openFunctionDialog();
  if (action === 'add-child-function') {
    const tree = (await request('/api/admin/functions/tree')).tree;
    if (!tree.length) throw new Error('请先创建一级功能');
    return openFunctionDialog(null, tree[0].id);
  }
  if (action === 'edit-function') return openFunctionDialog(id);
  if (action === 'toggle-function') return toggleEntity(`/api/admin/functions/${id}/status`, 'PATCH');
  if (action === 'delete-function') return deleteEntity(`/api/admin/functions/${id}`, '确定删除该功能吗？子功能、角色绑定和菜单配置也会一并删除。');

  if (action === 'add-source') return openSourceDialog();
  if (action === 'view-source') return openSourceDetail(id);
  if (action === 'edit-source') return openSourceDialog(id);
  if (action === 'delete-source') return deleteEntity(`/api/admin/sources/${id}`, '确定删除该瞭源吗？有关联采集任务时无法删除。');

  if (action === 'add-collection') return openCollectionDialog();
  if (action === 'view-collection') return openCollectionDetail(id);
  if (action === 'edit-collection') return openCollectionDialog(id);
  if (action === 'run-collection') return runCollection(id);
  if (action === 'delete-collection') return deleteEntity(`/api/admin/collections/${id}`, '确定删除该采集任务吗？执行历史也会一并删除。');

  if (action === 'add-dataset') return openDatasetDialog();
  if (action === 'view-dataset') return openDatasetDetail(id);
  if (action === 'edit-dataset') return openDatasetDialog(id);
  if (action === 'delete-dataset') return deleteEntity(`/api/admin/warehouse/${id}`, '确定删除该数据集吗？有关联模型时无法删除。');

  if (action === 'add-model') return openModelDialog();
  if (action === 'view-model') return openModelDetail(id);
  if (action === 'edit-model') return openModelDialog(id);
  if (action === 'delete-model') return deleteEntity(`/api/admin/models/${id}`, '确定删除该模型吗？删除后无法恢复。');
  if (action === 'transition-model') return transitionModel(id, element.dataset.transition);

  if (action === 'save-menus') {
    const result = await request(`/api/admin/menus/${state.menus.roleId}`, { method: 'PUT', body: { functionIds: state.menus.order } });
    showToast(result.message);
    await refreshNavigation();
    await refreshAfterMutation();
    return;
  }
  if (action === 'move-menu') {
    const index = state.menus.order.indexOf(id);
    const target = element.dataset.direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= state.menus.order.length) return;
    [state.menus.order[index], state.menus.order[target]] = [state.menus.order[target], state.menus.order[index]];
    renderMenuPreview();
  }
}

async function toggleEntity(url, method) {
  const result = await request(url, { method, body: {} });
  showToast(result.message);
  await refreshAfterMutation();
}

async function deleteEntity(url, message) {
  if (!await confirmAction(message)) return;
  if (detailDialog.open) detailDialog.close();
  const result = await request(url, { method: 'DELETE' });
  showToast(result.message);
  await refreshAfterMutation();
}

function handlePermissionChange(event) {
  const checkbox = event.target.closest('[data-permission-check]');
  if (!checkbox) return;
  if (checkbox.dataset.parentCheck) {
    document.querySelectorAll(`[data-child-of="${checkbox.dataset.parentCheck}"]:not(:disabled)`).forEach((child) => {
      child.checked = checkbox.checked;
    });
  }
  if (checkbox.dataset.childOf) {
    const parent = document.querySelector(`[data-parent-check="${checkbox.dataset.childOf}"]`);
    const children = [...document.querySelectorAll(`[data-child-of="${checkbox.dataset.childOf}"]:not(:disabled)`)]
    parent.checked = children.some((child) => child.checked);
    parent.indeterminate = parent.checked && !children.every((child) => child.checked);
  }
}

function handleTreeToggle(event) {
  const button = event.target.closest('[data-tree-toggle]');
  if (!button) return;
  document.querySelector(`[data-tree-children="${button.dataset.treeToggle}"]`)?.classList.toggle('collapsed');
}

function handlePermissionTool(event) {
  const button = event.target.closest('[data-permission-action]');
  if (!button) return;
  const action = button.dataset.permissionAction;
  if (action === 'select-all' || action === 'clear') {
    document.querySelectorAll('[data-permission-check]:not(:disabled)').forEach((checkbox) => {
      checkbox.checked = action === 'select-all';
      checkbox.indeterminate = false;
    });
  }
  if (action === 'expand' || action === 'collapse') {
    document.querySelectorAll('.tree-children').forEach((children) => {
      children.classList.toggle('collapsed', action === 'collapse');
    });
  }
}

function openEntityDialog({ title, description, body, onSubmit, wide = false }) {
  entityForm.reset();
  entityDialog.classList.toggle('dialog-large', wide);
  document.getElementById('entityDialogTitle').textContent = title;
  document.getElementById('entityDialogDescription').textContent = description;
  document.getElementById('entityDialogBody').innerHTML = body;
  state.entitySubmit = onSubmit;
  entityDialog.showModal();
  lucide.createIcons();
  entityDialog.querySelector('input:not([readonly]), select, textarea')?.focus();
}

function openDetailDialog({ title, description, body, actions = '' }) {
  document.getElementById('detailDialogTitle').textContent = title;
  document.getElementById('detailDialogDescription').textContent = description;
  document.getElementById('detailDialogBody').innerHTML = body;
  document.getElementById('detailDialogActions').innerHTML = actions;
  if (!detailDialog.open) detailDialog.showModal();
  lucide.createIcons();
}

function confirmAction(message) {
  document.getElementById('confirmDialogMessage').textContent = message;
  confirmDialog.showModal();
  return new Promise((resolve) => {
    state.confirmResolve = resolve;
  });
}

function resolveConfirmation(result) {
  confirmDialog.close();
  if (state.confirmResolve) state.confirmResolve(result);
  state.confirmResolve = null;
}

async function refreshAfterMutation() {
  await Promise.all([refreshSummary(), loadModule(state.activeModule)]);
}

async function refreshNavigation() {
  const navigation = await request('/api/navigation');
  state.navigation = navigation.items;
  renderNavigation();
}

function setSidebar(open) {
  document.getElementById('sidebar').classList.toggle('open', open);
  document.getElementById('sidebarOverlay').classList.toggle('visible', open);
  document.getElementById('mobileMenu').setAttribute('aria-expanded', String(open));
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  const icon = document.getElementById('toastIcon');
  document.getElementById('toastText').textContent = message;
  icon.setAttribute('data-lucide', type === 'error' ? 'circle-alert' : 'circle-check');
  toast.classList.toggle('error', type === 'error');
  toast.classList.add('visible');
  lucide.createIcons();
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('visible'), 3000);
}

function businessListParams(moduleName) {
  const moduleState = state[moduleName];
  return new URLSearchParams({
    page: moduleState.page,
    pageSize: moduleState.pageSize,
    keyword: moduleState.keyword
  });
}

function selectOptions(options, selectedValue) {
  return options.map(([value, label]) => `<option value="${escapeHtml(value)}" ${String(value) === String(selectedValue) ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
}

function parseJsonField(value, expectedType, label) {
  const text = String(value || '').trim();
  const fallback = expectedType === 'array' ? [] : {};
  if (!text) return fallback;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${label}不是有效的 JSON`);
  }
  if (expectedType === 'array' && !Array.isArray(parsed)) throw new Error(`${label}必须是 JSON 数组`);
  if (expectedType === 'object' && (!parsed || Array.isArray(parsed) || typeof parsed !== 'object')) throw new Error(`${label}必须是 JSON 对象`);
  return parsed;
}

function formatJsonInput(value, fallback) {
  let parsed = value ?? fallback;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return parsed;
    }
  }
  return JSON.stringify(parsed ?? fallback, null, 2);
}

function sourceTypeLabel(value) {
  return ({ db: '数据库', api: 'API', file: '文件', stream: '数据流' })[value] || value || '-';
}

function authTypeLabel(value) {
  return ({ none: '无认证', basic: 'Basic', token: 'Token', oauth: 'OAuth' })[value] || value || '-';
}

function binaryStatusBadge(value) {
  const active = value === true || Number(value) === 1 || value === 'active';
  return statusBadge(active, '启用', '禁用');
}

function collectionSchedule(collection) {
  if (collection.scheduleType === 'cron') return collection.cronExpr ? `Cron · ${collection.cronExpr}` : 'Cron 定时';
  if (collection.scheduleType === 'interval') return `每 ${formatNumber(collection.intervalSec || 0)} 秒`;
  return '手动执行';
}

function collectionStatusBadge(value) {
  const states = {
    paused: ['已暂停', 'default'],
    running: ['运行中', ''],
    error: ['异常', 'danger']
  };
  const [label, tone] = states[value] || [value || '未知', 'inactive'];
  return `<span class="record-badge ${tone}"><span class="status-dot"></span>${escapeHtml(label)}</span>`;
}

function runStatusText(value) {
  return ({ success: '执行成功', failed: '执行失败', error: '执行失败', running: '执行中' })[value] || '尚未执行';
}

function runStatusBadge(value) {
  const states = {
    success: ['成功', ''],
    failed: ['失败', 'danger'],
    error: ['失败', 'danger'],
    running: ['执行中', 'warning']
  };
  const [label, tone] = states[value] || [value || '未知', 'default'];
  return `<span class="record-badge ${tone}"><span class="status-dot"></span>${escapeHtml(label)}</span>`;
}

function datasetSourceTypeLabel(value) {
  return ({ internal: '内部', derived: '派生', external: '外部' })[value] || value || '-';
}

function storageLabel(value) {
  return ({ database: '数据库', file: '文件', view: '视图' })[value] || value || '-';
}

function modelStatusBadge(value) {
  const states = {
    draft: ['草稿', 'default'],
    training: ['训练中', 'warning'],
    ready: ['就绪', 'default'],
    serving: ['服务中', ''],
    deprecated: ['已下线', 'danger']
  };
  const [label, tone] = states[value] || [value || '未知', 'inactive'];
  return `<span class="record-badge ${tone}"><span class="status-dot"></span>${escapeHtml(label)}</span>`;
}

function metricsInline(metrics) {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return '-';
  const entries = Object.entries(metrics).slice(0, 2);
  if (!entries.length) return '-';
  return entries.map(([key, value]) => `<div class="cell-secondary"><span class="code-value">${escapeHtml(key)}</span> ${escapeHtml(formatMetricValue(value))}</div>`).join('');
}

function formatMetricValue(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(Math.min(4, decimalPlaces(value)));
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value ?? '-');
}

function decimalPlaces(value) {
  const text = String(value);
  return text.includes('.') ? text.split('.')[1].length : 0;
}

function detailOverview(title, meta, description, badge) {
  return `<div class="detail-overview">
    <div><div class="detail-record-title">${escapeHtml(title)}</div><div class="detail-record-meta"><span>${escapeHtml(meta)}</span></div>${description ? `<p class="detail-description">${escapeHtml(description)}</p>` : ''}</div>
    <div>${badge}</div>
  </div>`;
}

function detailKv(label, value, code = false) {
  return `<div class="detail-kv-item"><span class="detail-kv-label">${escapeHtml(label)}</span><span class="detail-kv-value ${code ? 'code-value' : ''}">${escapeHtml(value)}</span></div>`;
}

function detailSection(title, subtitle, content) {
  return `<section class="detail-section"><div class="detail-section-heading"><div><h3>${escapeHtml(title)}</h3><p>${escapeHtml(subtitle)}</p></div></div>${content}</section>`;
}

function formatNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? new Intl.NumberFormat('zh-CN').format(number) : '0';
}

function formatSize(value) {
  const size = Number(value || 0);
  if (!Number.isFinite(size)) return '-';
  if (size >= 1024) return `${(size / 1024).toFixed(2)} GB`;
  return `${size.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} MB`;
}

function formatDateTime(value) {
  if (!value) return '-';
  const normalized = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
}

function formatDuration(value) {
  if (value === undefined || value === null || value === '') return '-';
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  if (number >= 1000) return `${(number / 1000).toFixed(2)} 秒`;
  return `${number} 毫秒`;
}

function moduleHeader(title, subtitle, action, icon, label, showAction = true) {
  const actionButtonHtml = showAction
    ? `<button class="button button-compact" type="button" data-action="${action}"><i data-lucide="${icon}" class="icon icon-sm"></i>${escapeHtml(label)}</button>`
    : '';
  return `<div class="module-header"><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div>${actionButtonHtml}</div>`;
}

function searchToolbar(placeholder, keyword) {
  return `<div class="module-toolbar">${searchForm(placeholder, keyword)}<div class="toolbar-actions"></div></div>`;
}

function searchForm(placeholder, keyword) {
  return `<form class="toolbar-search" data-search-form><div class="search-shell"><i data-lucide="search" class="icon icon-sm"></i><input class="search-input" name="keyword" value="${escapeHtml(keyword)}" placeholder="${escapeHtml(placeholder)}"></div><button class="button button-secondary button-compact" type="submit">搜索</button><button class="button button-secondary button-compact" type="button" data-action="reset-search">重置</button></form>`;
}

function statusBadge(status, activeText, inactiveText) {
  return `<span class="record-badge ${status ? '' : 'inactive'}"><span class="status-dot"></span>${status ? activeText : inactiveText}</span>`;
}

function actionButton(action, id, icon, label, variant = '') {
  return `<button class="table-action ${variant}" type="button" data-action="${action}" data-id="${id}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"><i data-lucide="${icon}" class="icon icon-sm" aria-hidden="true"></i></button>`;
}

function pagination(data) {
  if (!data || data.totalPages <= 1) return `<div class="pagination-bar"><span class="pagination-meta">共 ${data?.total || 0} 条</span></div>`;
  const pages = [];
  const start = Math.max(1, data.page - 2);
  const end = Math.min(data.totalPages, data.page + 2);
  for (let page = start; page <= end; page += 1) pages.push(page);
  return `<div class="pagination-bar"><span class="pagination-meta">第 ${data.page} / ${data.totalPages} 页 · 共 ${data.total} 条</span><div class="pagination-controls">
    <button class="page-button" type="button" data-action="page" data-page="${data.page - 1}" ${data.page <= 1 ? 'disabled' : ''} aria-label="上一页"><i data-lucide="chevron-left" class="icon icon-sm"></i></button>
    ${pages.map((page) => `<button class="page-button ${page === data.page ? 'current' : ''}" type="button" data-action="page" data-page="${page}">${page}</button>`).join('')}
    <button class="page-button" type="button" data-action="page" data-page="${data.page + 1}" ${data.page >= data.totalPages ? 'disabled' : ''} aria-label="下一页"><i data-lucide="chevron-right" class="icon icon-sm"></i></button>
  </div></div>`;
}

function emptyRow(columns, message) {
  return `<tr><td colspan="${columns}" class="empty-state">${escapeHtml(message)}</td></tr>`;
}

function loadingState() {
  return '<div class="module-loading"><i data-lucide="loader-circle" class="icon spin" aria-hidden="true"></i><span>正在加载管理数据</span></div>';
}

function errorState(message) {
  return `<div class="module-loading"><i data-lucide="circle-alert" class="icon" aria-hidden="true"></i><span>${escapeHtml(message)}</span></div>`;
}

function formatDate(value) {
  if (!value) return '-';
  const normalized = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[character]);
}

initialize();
