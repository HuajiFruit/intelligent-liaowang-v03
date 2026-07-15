(() => {
  'use strict';

  const $ = (selector, parent = document) => parent.querySelector(selector);
  const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
  const byId = (value) => String(value ?? '');
  const initialWelcome = $('#welcomePanel')?.cloneNode(true);

  const elements = {
    sidebar: $('#chatSidebar'),
    backdrop: $('#sidebarBackdrop'),
    sidebarCollapse: $('#sidebarCollapse'),
    mobileMenu: $('#mobileMenuButton'),
    newConversation: $('#newConversationButton'),
    refreshConversations: $('#refreshConversationsButton'),
    conversationList: $('#conversationList'),
    messageList: $('#messageList'),
    scrollArea: $('#chatScrollArea'),
    modelSelect: $('#modelSelect'),
    conversationHeading: $('#conversationHeading'),
    conversationHint: $('#conversationHint'),
    moreButton: $('#moreActionsButton'),
    moreMenu: $('#moreActionsMenu'),
    chatForm: $('#chatForm'),
    input: $('#messageInput'),
    sendButton: $('#sendButton'),
    stopButton: $('#stopButton'),
    employeePopover: $('#employeePopover'),
    commandPopover: $('#commandPopover'),
    employeeChip: $('#employeeChip'),
    employeeChipName: $('#employeeChipName'),
    clearEmployee: $('#clearEmployeeButton'),
    renameDialog: $('#renameDialog'),
    renameForm: $('#renameForm'),
    renameInput: $('#renameInput'),
    deleteDialog: $('#deleteDialog'),
    deleteForm: $('#deleteForm'),
    toast: $('#chatToast'),
    toastText: $('#chatToastText'),
    logout: $('#logoutButton'),
    accountName: $('#accountName'),
    accountRole: $('#accountRole'),
    accountAvatar: $('#accountAvatar')
  };

  const state = {
    csrfToken: '',
    models: [],
    employees: [],
    conversations: [],
    activeConversationId: null,
    selectedModelId: null,
    selectedEmployee: null,
    activeAssistant: null,
    activeContextConversationId: null,
    isStreaming: false,
    abortController: null,
    toastTimer: null,
    selectedSuggestion: 0
  };

  const quickCommands = [
    { command: '帮助', label: '使用帮助', description: '了解智能问数与数字员工用法', icon: 'circle-help', run: () => setInputValue('我可以如何使用智能问数和数字员工？') },
    { command: '报表', label: '生成报告', description: '生成本周业务数据报告', icon: 'file-chart-column', run: () => setInputValue('请生成本周业务数据报告，包含关键指标、趋势与建议。') },
    { command: '清空', label: '新建对话', description: '开始一段新的对话', icon: 'square-pen', run: () => createNewConversation() },
    { command: '历史', label: '查看历史', description: '查看全部已保存对话', icon: 'history', run: () => { window.location.href = '/history'; } },
    { command: '员工', label: '数字员工', description: '浏览可调用的专业助手', icon: 'bot', run: () => { window.location.href = '/employee'; } }
  ];

  function createElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(name, className = '') {
    const node = document.createElement('i');
    node.setAttribute('data-lucide', name);
    if (className) node.className = className;
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons({ attrs: { 'stroke-width': 1.8 } });
    }
  }

  function pick(object, ...keys) {
    if (!object || typeof object !== 'object') return undefined;
    for (const key of keys) {
      if (object[key] !== undefined && object[key] !== null) return object[key];
    }
    return undefined;
  }

  function collectionFrom(payload) {
    if (Array.isArray(payload)) return payload;
    const data = pick(payload, 'data', 'items', 'rows', 'conversations', 'messages');
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
      const nested = pick(data, 'items', 'rows', 'data');
      if (Array.isArray(nested)) return nested;
    }
    return [];
  }

  function responseMessage(payload, fallback = '请求未完成，请稍后再试。') {
    return pick(payload, 'message', 'msg', 'error', 'detail') || fallback;
  }

  async function request(url, options = {}) {
    const headers = new Headers(options.headers || {});
    headers.set('Accept', 'application/json, text/plain, */*');
    const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch (_) {
        payload = { message: text };
      }
    }
    if (!response.ok) {
      if (response.status === 401) {
        window.location.assign('/login');
      }
      const error = new Error(responseMessage(payload, `请求失败（${response.status}）`));
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload || { success: true };
  }

  async function ensureCsrf(force = false) {
    if (state.csrfToken && !force) return state.csrfToken;
    const payload = await request('/api/csrf');
    const nested = payload?.data || {};
    state.csrfToken = pick(payload, 'token', 'csrfToken', 'csrf_token') || pick(nested, 'token', 'csrfToken', 'csrf_token') || '';
    return state.csrfToken;
  }

  async function postJson(url, body) {
    const send = async () => {
      await ensureCsrf();
      return request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': state.csrfToken
        },
        body: JSON.stringify(body)
      });
    };
    try {
      return await send();
    } catch (error) {
      if (error.status !== 403) throw error;
      await ensureCsrf(true);
      return send();
    }
  }

  function showToast(message, type = 'success') {
    if (!elements.toast || !elements.toastText) return;
    elements.toastText.textContent = message;
    elements.toast.classList.toggle('error', type === 'error');
    elements.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => { elements.toast.hidden = true; }, 3000);
  }

  function formatTime(value, options = {}) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
    const showDate = options.date || date.toDateString() !== new Date().toDateString();
    return new Intl.DateTimeFormat('zh-CN', {
      month: showDate ? '2-digit' : undefined,
      day: showDate ? '2-digit' : undefined,
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  }

  function scrollToBottom(smooth = false) {
    requestAnimationFrame(() => {
      elements.scrollArea?.scrollTo({ top: elements.scrollArea.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    });
  }

  function autoResizeInput() {
    const input = elements.input;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(Math.max(input.scrollHeight, 40), 180)}px`;
  }

  function updateSendState() {
    if (!elements.sendButton || !elements.input) return;
    elements.sendButton.disabled = state.isStreaming || !elements.input.value.trim();
  }

  function setInputValue(value, focus = true) {
    elements.input.value = value;
    autoResizeInput();
    updateSendState();
    hideSuggestionMenus();
    if (focus) elements.input.focus();
  }

  function hideSuggestionMenus() {
    elements.employeePopover.hidden = true;
    elements.commandPopover.hidden = true;
    state.selectedSuggestion = 0;
  }

  function setSidebar(open) {
    elements.sidebar.classList.toggle('open', open);
    elements.backdrop.hidden = !open;
    requestAnimationFrame(() => elements.backdrop.classList.toggle('visible', open));
    elements.mobileMenu?.setAttribute('aria-expanded', String(open));
  }

  function activeConversation() {
    return state.conversations.find((entry) => byId(entry.id) === byId(state.activeConversationId));
  }

  function updateConversationTitle() {
    const conversation = activeConversation();
    const title = pick(conversation, 'title') || '智能问数';
    elements.conversationHeading.textContent = title;
    elements.conversationHint.innerHTML = '';
    const dot = createElement('span', 'online-dot');
    elements.conversationHint.append(dot, document.createTextNode(state.selectedEmployee ? `正在使用 @${state.selectedEmployee.name}` : '数据与智能体服务已就绪'));
  }

  async function loadCurrentUser() {
    try {
      const user = await request('/api/user');
      if (user && user.loggedIn === false) {
        window.location.assign('/login');
        return;
      }
      const username = pick(user, 'nickname', 'username', 'name') || '当前用户';
      elements.accountName.textContent = username;
      elements.accountRole.textContent = pick(user, 'roleName', 'role_name') || '用户工作台';
      elements.accountAvatar.textContent = String(username).trim().charAt(0).toUpperCase() || 'U';
    } catch (_) {
      elements.accountName.textContent = '当前用户';
    }
  }

  async function loadModels() {
    try {
      const payload = await request('/api/chat/models');
      state.models = collectionFrom(payload);
      const defaultId = pick(payload, 'defaultId', 'default_id') ?? pick(payload?.data, 'defaultId', 'default_id');
      const queryId = new URLSearchParams(window.location.search).get('model');
      const defaultModel = state.models.find((model) => Boolean(pick(model, 'isDefault', 'is_default'))) || state.models[0];
      const selected = state.models.find((model) => byId(model.id) === byId(queryId || defaultId)) || defaultModel;
      state.selectedModelId = selected ? pick(selected, 'id') : null;
      renderModels();
    } catch (error) {
      elements.modelSelect.replaceChildren(new Option('暂无可用模型', ''));
      elements.modelSelect.disabled = true;
      showToast('模型列表加载失败，仍可尝试使用默认服务。', 'error');
    }
  }

  function renderModels() {
    elements.modelSelect.replaceChildren();
    if (!state.models.length) {
      elements.modelSelect.append(new Option('暂无可用模型', ''));
      elements.modelSelect.disabled = true;
      return;
    }
    state.models.forEach((model) => {
      const id = pick(model, 'id');
      const name = pick(model, 'name', 'modelName', 'model_name') || `模型 ${id}`;
      const provider = pick(model, 'provider');
      const option = new Option(provider ? `${name} · ${provider}` : name, id);
      option.selected = byId(id) === byId(state.selectedModelId);
      elements.modelSelect.append(option);
    });
    elements.modelSelect.disabled = false;
  }

  async function loadEmployees() {
    try {
      const payload = await request('/api/chat/employees');
      state.employees = collectionFrom(payload);
      applyEmployeeFromQuery();
    } catch (error) {
      state.employees = [];
    }
  }

  function applyEmployeeFromQuery() {
    const employeeName = new URLSearchParams(window.location.search).get('employee');
    if (!employeeName || !state.employees.length) return;
    const employee = state.employees.find((entry) => String(pick(entry, 'name')).toLowerCase() === employeeName.toLowerCase());
    if (!employee) return;
    selectEmployee(employee, { insert: false });
    setInputValue(`@${pick(employee, 'name')} `, false);
  }

  async function loadConversations({ quiet = false } = {}) {
    if (!quiet) {
      elements.conversationList.replaceChildren(createLoading('正在加载对话'));
    }
    try {
      const payload = await request('/api/chat/conversations?page=1&limit=100');
      state.conversations = collectionFrom(payload).sort((left, right) => {
        const leftTime = new Date(pick(left, 'updatedAt', 'updated_at', 'createdAt', 'created_at') || 0).getTime();
        const rightTime = new Date(pick(right, 'updatedAt', 'updated_at', 'createdAt', 'created_at') || 0).getTime();
        return rightTime - leftTime;
      });
      renderConversations();
      return state.conversations;
    } catch (error) {
      state.conversations = [];
      elements.conversationList.replaceChildren(createElement('div', 'conversation-empty', '暂时无法加载对话记录'));
      if (!quiet) showToast('对话记录加载失败，请稍后刷新。', 'error');
      return [];
    }
  }

  function createLoading(text) {
    const node = createElement('div', 'conversation-loading');
    node.append(createElement('span', 'loading-dot'), createElement('span', '', text));
    return node;
  }

  function renderConversations() {
    elements.conversationList.replaceChildren();
    if (!state.conversations.length) {
      elements.conversationList.append(createElement('div', 'conversation-empty', '还没有保存的对话'));
      return;
    }
    state.conversations.forEach((conversation) => {
      const id = pick(conversation, 'id');
      const row = createElement('div', 'conversation-item');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-label', `打开对话：${pick(conversation, 'title') || '新对话'}`);
      if (byId(id) === byId(state.activeConversationId)) row.classList.add('active');
      const title = createElement('div', 'conversation-item-title', pick(conversation, 'title') || '新对话');
      const more = createElement('button', 'conversation-item-more');
      more.type = 'button';
      more.setAttribute('aria-label', '对话操作');
      more.append(icon('ellipsis'));
      row.append(title, more);
      row.addEventListener('click', () => openConversation(id));
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openConversation(id);
        }
      });
      more.addEventListener('click', (event) => {
        event.stopPropagation();
        showConversationContextMenu(conversation, event.currentTarget);
      });
      elements.conversationList.append(row);
    });
    refreshIcons();
  }

  function closeContextMenu() {
    $('.conversation-context-menu')?.remove();
    state.activeContextConversationId = null;
  }

  function showConversationContextMenu(conversation, trigger) {
    closeContextMenu();
    state.activeContextConversationId = pick(conversation, 'id');
    const menu = createElement('div', 'conversation-context-menu');
    const rename = createElement('button');
    rename.type = 'button';
    rename.append(icon('pencil-line'), document.createTextNode('重命名'));
    rename.addEventListener('click', () => { closeContextMenu(); openRenameDialog(pick(conversation, 'id')); });
    const remove = createElement('button', 'danger');
    remove.type = 'button';
    remove.append(icon('trash-2'), document.createTextNode('删除'));
    remove.addEventListener('click', () => { closeContextMenu(); openDeleteDialog(pick(conversation, 'id')); });
    menu.append(rename, remove);
    document.body.append(menu);
    const box = trigger.getBoundingClientRect();
    const width = menu.getBoundingClientRect().width;
    menu.style.top = `${Math.min(window.innerHeight - 84, box.bottom + 3)}px`;
    menu.style.left = `${Math.max(8, box.right - width)}px`;
    refreshIcons();
  }

  function renderWelcome() {
    elements.messageList.replaceChildren();
    if (initialWelcome) elements.messageList.append(initialWelcome.cloneNode(true));
    else elements.messageList.append(createElement('div', 'empty-page-state', '从一个问题开始新的对话'));
    scrollToBottom();
  }

  function normalizeRole(role) {
    return ['assistant', 'ai', 'bot', 'system'].includes(String(role).toLowerCase()) ? 'assistant' : 'user';
  }

  function appendMessage(message, options = {}) {
    $('#welcomePanel', elements.messageList)?.remove();
    const role = normalizeRole(pick(message, 'role') || options.role);
    const article = createElement('article', `chat-message ${role}`);
    const avatar = createElement('span', 'message-avatar');
    if (role === 'assistant') avatar.append(icon('bot'));
    else avatar.textContent = (elements.accountAvatar.textContent || '我').slice(0, 1);

    const body = createElement('div', 'message-body');
    const meta = createElement('div', 'message-meta');
    meta.append(createElement('strong', '', role === 'assistant' ? (options.agentName ? `@${options.agentName}` : '瞭望助手') : '我'));
    const time = pick(message, 'createdAt', 'created_at');
    if (time) meta.append(createElement('span', '', formatTime(time)));

    const bubble = createElement('div', 'message-bubble');
    const content = pick(message, 'content', 'text') || '';
    const text = createElement('div', 'message-text', content);
    bubble.append(text);
    if (options.thinking) {
      const thinking = createElement('div', 'message-thinking');
      const dots = createElement('span', 'typing-dots');
      dots.append(createElement('i'), createElement('i'), createElement('i'));
      thinking.append(dots, createElement('span', 'thinking-label', options.thinking));
      bubble.append(thinking);
    }
    body.append(meta, bubble);
    article.append(avatar, body);
    elements.messageList.append(article);
    refreshIcons();
    scrollToBottom();
    return { article, bubble, text, body, role };
  }

  function renderMessages(messages) {
    elements.messageList.replaceChildren();
    if (!messages.length) {
      renderWelcome();
      return;
    }
    messages.forEach((message) => appendMessage(message));
    scrollToBottom();
  }

  function removeThinking(target) {
    $('.message-thinking', target?.bubble)?.remove();
  }

  function appendAssistantText(target, text) {
    if (!target || text === undefined || text === null) return;
    removeThinking(target);
    target.text.textContent += String(text);
    scrollToBottom();
  }

  function appendAssistantError(target, text) {
    if (!target) return;
    removeThinking(target);
    const error = createElement('div', 'message-error', text || '生成时出现问题，请稍后再试。');
    target.bubble.append(error);
    scrollToBottom();
  }

  function valueToText(value) {
    if (value === undefined || value === null) return '—';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
    try { return JSON.stringify(value); } catch (_) { return String(value); }
  }

  function findPayloadData(payload) {
    if (payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) return payload.data;
    return payload || {};
  }

  function appendStructuredCard(target, payload, kind = 'card') {
    if (!target) return;
    removeThinking(target);
    if (typeof payload === 'string' || typeof payload === 'number') {
      appendAssistantText(target, payload);
      return;
    }
    const data = findPayloadData(payload);
    const card = createElement('section', 'structured-card');
    const header = createElement('div', 'structured-card-header');
    header.append(icon(kind === 'chart' ? 'chart-no-axes-combined' : kind === 'table' ? 'table-properties' : 'sparkles'));
    const heading = createElement('div');
    const title = pick(data, 'title', 'name', 'label') || (kind === 'table' ? '查询结果' : kind === 'chart' ? '数据图表' : '结构化结果');
    heading.append(createElement('strong', '', title));
    const source = pick(data, 'source', 'subtitle', 'description');
    if (source) heading.append(createElement('small', '', source));
    header.append(heading);
    card.append(header);

    const summary = pick(data, 'summary', 'content', 'message', 'answer');
    if (summary && typeof summary !== 'object') card.append(createElement('div', 'result-summary', summary));

    const fields = Array.isArray(data.fields) ? data.fields : Array.isArray(data.metrics) ? data.metrics : [];
    if (fields.length) {
      const fieldGrid = createElement('div', 'result-fields');
      fields.slice(0, 16).forEach((field) => {
        const item = createElement('div', 'result-field');
        const label = typeof field === 'object' ? pick(field, 'label', 'name', 'key') : '指标';
        const value = typeof field === 'object' ? pick(field, 'value', 'displayValue', 'count') : field;
        item.append(createElement('span', '', label || '指标'), createElement('strong', '', valueToText(value)));
        fieldGrid.append(item);
      });
      card.append(fieldGrid);
    }

    const tableData = extractTableData(data);
    if (tableData) card.append(createTable(tableData));

    const chartData = extractChartData(data);
    if (chartData) card.append(createChart(chartData));

    const footer = pick(data, 'footer', 'note');
    if (footer) card.append(createElement('div', 'structured-card-footer', footer));
    target.bubble.append(card);
    refreshIcons();
    scrollToBottom();
  }

  function extractTableData(data) {
    const table = data.table && typeof data.table === 'object' ? data.table : data;
    const rows = pick(table, 'rows', 'items', 'records');
    const columns = pick(table, 'columns', 'headers');
    if (!Array.isArray(rows) || !rows.length) return null;
    const resolvedColumns = Array.isArray(columns) && columns.length ? columns : Object.keys(rows[0] || {}).slice(0, 8);
    if (!resolvedColumns.length) return null;
    return { columns: resolvedColumns, rows: rows.slice(0, 50) };
  }

  function createTable({ columns, rows }) {
    const wrap = createElement('div', 'result-table-wrap');
    const table = createElement('table', 'result-table');
    const thead = createElement('thead');
    const headingRow = createElement('tr');
    const keys = columns.map((column) => typeof column === 'object' ? pick(column, 'key', 'field', 'name', 'label') : column);
    columns.forEach((column) => headingRow.append(createElement('th', '', typeof column === 'object' ? pick(column, 'label', 'name', 'key') : column)));
    thead.append(headingRow);
    const tbody = createElement('tbody');
    rows.forEach((row) => {
      const tr = createElement('tr');
      keys.forEach((key) => {
        const value = Array.isArray(row) ? row[keys.indexOf(key)] : row?.[key];
        tr.append(createElement('td', '', valueToText(value)));
      });
      tbody.append(tr);
    });
    table.append(thead, tbody);
    wrap.append(table);
    return wrap;
  }

  function extractChartData(data) {
    const candidate = data.chart || data.chartData || data.visualization || (data.labels && (data.datasets || data.series) ? data : null);
    if (!candidate || typeof candidate !== 'object') return null;
    const labels = candidate.labels || data.labels;
    const datasets = candidate.datasets || candidate.series || data.datasets || data.series;
    if (!Array.isArray(labels) || !Array.isArray(datasets)) return null;
    return { ...candidate, labels, datasets };
  }

  function createChart(data) {
    const wrap = createElement('div', 'result-chart-wrap');
    const canvas = createElement('canvas');
    wrap.append(canvas);
    if (!window.Chart) {
      wrap.append(createElement('p', 'result-summary', '图表组件暂未加载。'));
      return wrap;
    }
    const palette = ['#176b55', '#2675b7', '#c7851b', '#8659b9', '#c65d65'];
    const datasets = data.datasets.map((item, index) => ({
      label: pick(item, 'label', 'name') || `系列 ${index + 1}`,
      data: pick(item, 'data', 'values') || [],
      borderColor: pick(item, 'borderColor', 'color') || palette[index % palette.length],
      backgroundColor: pick(item, 'backgroundColor') || `${palette[index % palette.length]}33`,
      borderWidth: 2,
      tension: .32,
      fill: data.type === 'line' || data.chartType === 'line' ? Boolean(item.fill) : true,
      borderRadius: 5,
      maxBarThickness: 36
    }));
    try {
      // Chart is intentionally sourced from the local /vendor/chart.js route.
      new window.Chart(canvas, {
        type: data.type || data.chartType || 'bar',
        data: { labels: data.labels, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { intersect: false, mode: 'index' },
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 9, usePointStyle: true, font: { size: 10 } } } },
          scales: { x: { grid: { display: false }, ticks: { font: { size: 10 }, color: '#748b82' } }, y: { beginAtZero: true, grid: { color: '#edf2ef' }, ticks: { font: { size: 10 }, color: '#748b82' } } }
        }
      });
    } catch (_) {
      wrap.append(createElement('p', 'result-summary', '图表数据格式暂不支持展示。'));
    }
    return wrap;
  }

  async function openConversation(id) {
    if (!id || state.isStreaming) {
      if (state.isStreaming) showToast('请等待当前回答结束后再切换对话。', 'error');
      return;
    }
    closeContextMenu();
    setSidebar(false);
    state.activeConversationId = id;
    const conversation = activeConversation();
    const modelId = pick(conversation, 'modelId', 'model_id');
    if (modelId !== undefined && state.models.some((model) => byId(model.id) === byId(modelId))) {
      state.selectedModelId = modelId;
      renderModels();
    }
    updateConversationTitle();
    renderConversations();
    elements.messageList.replaceChildren(createElement('div', 'empty-page-state', '正在加载消息…'));
    try {
      const payload = await request(`/api/chat/messages?conversation_id=${encodeURIComponent(id)}&conversationId=${encodeURIComponent(id)}`);
      renderMessages(collectionFrom(payload));
      const url = new URL(window.location.href);
      url.searchParams.set('conversation', id);
      window.history.replaceState({}, '', url);
    } catch (error) {
      renderWelcome();
      showToast('消息加载失败，请稍后再试。', 'error');
    }
  }

  async function createConversation() {
    if (state.isStreaming) return null;
    try {
      const payload = await postJson('/api/chat/conversations', {
        action: 'create',
        title: '新对话',
        model_id: state.selectedModelId,
        modelId: state.selectedModelId
      });
      const id = pick(payload, 'id', 'conversationId', 'conversation_id') ?? pick(payload?.data, 'id', 'conversationId', 'conversation_id');
      if (!id) throw new Error(responseMessage(payload, '创建对话失败'));
      const conversation = {
        id,
        title: '新对话',
        modelId: state.selectedModelId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      state.conversations = [conversation, ...state.conversations.filter((entry) => byId(entry.id) !== byId(id))];
      state.activeConversationId = id;
      renderConversations();
      renderWelcome();
      updateConversationTitle();
      const url = new URL(window.location.href);
      url.searchParams.set('conversation', id);
      url.searchParams.delete('employee');
      window.history.replaceState({}, '', url);
      return id;
    } catch (error) {
      showToast(error.message || '新建对话失败。', 'error');
      return null;
    }
  }

  async function createNewConversation() {
    clearEmployee();
    await createConversation();
    setSidebar(false);
  }

  function showRenameDialog(id = state.activeConversationId) {
    const conversation = state.conversations.find((entry) => byId(entry.id) === byId(id));
    if (!conversation) {
      showToast('请先新建或选择一段对话。', 'error');
      return;
    }
    state.activeContextConversationId = id;
    elements.renameInput.value = pick(conversation, 'title') || '新对话';
    if (typeof elements.renameDialog.showModal === 'function') {
      elements.renameDialog.showModal();
      window.setTimeout(() => elements.renameInput.select(), 0);
    }
  }

  async function renameConversation() {
    const id = state.activeContextConversationId || state.activeConversationId;
    const title = elements.renameInput.value.trim();
    if (!id || !title) return;
    try {
      await postJson('/api/chat/conversations', { action: 'rename', id, title });
      const conversation = state.conversations.find((entry) => byId(entry.id) === byId(id));
      if (conversation) conversation.title = title;
      renderConversations();
      updateConversationTitle();
      elements.renameDialog.close();
      showToast('对话名称已更新。');
    } catch (error) {
      showToast(error.message || '重命名失败。', 'error');
    }
  }

  function showDeleteDialog(id = state.activeConversationId) {
    if (!id) {
      showToast('没有可删除的对话。', 'error');
      return;
    }
    state.activeContextConversationId = id;
    if (typeof elements.deleteDialog.showModal === 'function') elements.deleteDialog.showModal();
  }

  async function deleteConversation() {
    const id = state.activeContextConversationId || state.activeConversationId;
    if (!id) return;
    try {
      await postJson('/api/chat/conversations', { action: 'delete', id });
      state.conversations = state.conversations.filter((entry) => byId(entry.id) !== byId(id));
      if (byId(state.activeConversationId) === byId(id)) {
        state.activeConversationId = null;
        state.selectedEmployee = null;
        updateEmployeeChip();
        renderWelcome();
      }
      state.activeContextConversationId = null;
      renderConversations();
      updateConversationTitle();
      elements.deleteDialog.close();
      const url = new URL(window.location.href);
      url.searchParams.delete('conversation');
      window.history.replaceState({}, '', url);
      showToast('对话已删除。');
    } catch (error) {
      showToast(error.message || '删除失败。', 'error');
    }
  }

  function updateEmployeeChip() {
    const employee = state.selectedEmployee;
    elements.employeeChip.hidden = !employee;
    if (employee) elements.employeeChipName.textContent = `@${pick(employee, 'name')}`;
    updateConversationTitle();
  }

  function resolveEmployeeFromInput(message) {
    const employeeName = message.match(/(?:^|\s)@([^\s@]+)/)?.[1];
    if (!employeeName) return state.selectedEmployee;
    return state.employees.find((employee) => String(pick(employee, 'name')).toLowerCase() === employeeName.toLowerCase()) || state.selectedEmployee;
  }

  function selectEmployee(employee, { insert = true } = {}) {
    state.selectedEmployee = employee;
    updateEmployeeChip();
    if (insert) {
      const input = elements.input;
      const cursor = input.selectionStart || input.value.length;
      const before = input.value.slice(0, cursor);
      const after = input.value.slice(cursor);
      const name = pick(employee, 'name');
      const matched = before.match(/(^|\s)@[^\s@]*$/);
      input.value = matched ? `${before.slice(0, matched.index)}${matched[1]}@${name} ${after}` : `${before}${before && !/\s$/.test(before) ? ' ' : ''}@${name} ${after}`;
      const nextCursor = (matched ? before.slice(0, matched.index).length + matched[1].length : before.length + (before && !/\s$/.test(before) ? 1 : 0)) + name.length + 2;
      input.setSelectionRange(nextCursor, nextCursor);
      autoResizeInput();
      updateSendState();
      input.focus();
    }
    hideSuggestionMenus();
  }

  function clearEmployee() {
    state.selectedEmployee = null;
    updateEmployeeChip();
  }

  function showEmployeeSuggestions(query = '') {
    const keyword = query.toLowerCase();
    const employees = state.employees.filter((employee) => {
      const searchable = `${pick(employee, 'name') || ''} ${pick(employee, 'description') || ''}`.toLowerCase();
      return searchable.includes(keyword);
    }).slice(0, 7);
    elements.employeePopover.replaceChildren();
    elements.commandPopover.hidden = true;
    if (!employees.length) {
      elements.employeePopover.append(createElement('div', 'popover-head', '没有找到可用数字员工'));
    } else {
      elements.employeePopover.append(createElement('div', 'popover-head', '选择数字员工'));
      employees.forEach((employee, index) => {
        const option = createElement('button', `popover-option${index === state.selectedSuggestion ? ' selected' : ''}`);
        option.type = 'button';
        option.dataset.suggestionType = 'employee';
        option.dataset.suggestionIndex = String(index);
        const marker = createElement('span', 'popover-option-icon');
        marker.append(icon(pick(employee, 'employeeType', 'employee_type') === 'api' ? 'radio-tower' : 'bot'));
        const copy = createElement('span', 'popover-option-copy');
        copy.append(createElement('strong', '', `@${pick(employee, 'name')}`), createElement('small', '', pick(employee, 'description') || '专业数字员工'));
        option.append(marker, copy);
        option.addEventListener('click', () => selectEmployee(employee));
        elements.employeePopover.append(option);
      });
    }
    elements.employeePopover.hidden = false;
    refreshIcons();
  }

  function showCommandSuggestions(query = '') {
    const keyword = query.toLowerCase();
    const commands = quickCommands.filter((command) => `${command.command} ${command.label} ${command.description}`.toLowerCase().includes(keyword));
    elements.commandPopover.replaceChildren();
    elements.employeePopover.hidden = true;
    if (!commands.length) {
      elements.commandPopover.append(createElement('div', 'popover-head', '没有匹配的快捷功能'));
    } else {
      elements.commandPopover.append(createElement('div', 'popover-head', '快捷功能'));
      commands.forEach((command, index) => {
        const option = createElement('button', `popover-option${index === state.selectedSuggestion ? ' selected' : ''}`);
        option.type = 'button';
        option.dataset.suggestionType = 'command';
        option.dataset.suggestionIndex = String(index);
        const marker = createElement('span', 'popover-option-icon');
        marker.append(icon(command.icon));
        const copy = createElement('span', 'popover-option-copy');
        copy.append(createElement('strong', '', `/${command.command} · ${command.label}`), createElement('small', '', command.description));
        option.append(marker, copy, createElement('span', 'popover-option-shortcut', '/'));
        option.addEventListener('click', () => runCommand(command));
        elements.commandPopover.append(option);
      });
    }
    elements.commandPopover.hidden = false;
    refreshIcons();
  }

  function runCommand(command) {
    const input = elements.input;
    input.value = input.value.replace(/(^|\s)\/[^\s/]*$/, '$1').trimStart();
    autoResizeInput();
    hideSuggestionMenus();
    command.run();
  }

  function handleSuggestionTrigger() {
    const input = elements.input;
    const before = input.value.slice(0, input.selectionStart || input.value.length);
    const employeeMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
    const commandMatch = before.match(/(?:^|\s)\/([^\s/]*)$/);
    state.selectedSuggestion = 0;
    if (employeeMatch) showEmployeeSuggestions(employeeMatch[1]);
    else if (commandMatch) showCommandSuggestions(commandMatch[1]);
    else hideSuggestionMenus();
  }

  function chooseKeyboardSuggestion() {
    const popover = !elements.employeePopover.hidden ? elements.employeePopover : !elements.commandPopover.hidden ? elements.commandPopover : null;
    if (!popover) return false;
    const options = $$('.popover-option', popover);
    options[state.selectedSuggestion]?.click();
    return true;
  }

  function moveKeyboardSuggestion(direction) {
    const popover = !elements.employeePopover.hidden ? elements.employeePopover : !elements.commandPopover.hidden ? elements.commandPopover : null;
    if (!popover) return false;
    const options = $$('.popover-option', popover);
    if (!options.length) return true;
    state.selectedSuggestion = (state.selectedSuggestion + direction + options.length) % options.length;
    options.forEach((option, index) => option.classList.toggle('selected', index === state.selectedSuggestion));
    return true;
  }

  function setStreaming(isStreaming) {
    state.isStreaming = isStreaming;
    elements.stopButton.hidden = !isStreaming;
    elements.input.disabled = isStreaming;
    elements.modelSelect.disabled = isStreaming || !state.models.length;
    elements.newConversation.disabled = isStreaming;
    updateSendState();
  }

  async function ensureActiveConversation() {
    if (state.activeConversationId) return state.activeConversationId;
    return createConversation();
  }

  async function sendMessage() {
    const message = elements.input.value.trim();
    if (!message || state.isStreaming) return;
    const conversationId = await ensureActiveConversation();
    if (!conversationId) return;
    const employee = resolveEmployeeFromInput(message);
    appendMessage({ role: 'user', content: message, createdAt: new Date().toISOString() });
    elements.input.value = '';
    autoResizeInput();
    hideSuggestionMenus();
    state.activeAssistant = appendMessage({ role: 'assistant', content: '' }, { thinking: '正在分析问题…', agentName: employee && pick(employee, 'name') });
    setStreaming(true);

    const body = {
      message,
      conversation_id: conversationId,
      conversationId,
      model_id: state.selectedModelId,
      modelId: state.selectedModelId,
      employee_name: employee ? pick(employee, 'name') : undefined,
      employeeName: employee ? pick(employee, 'name') : undefined,
      employee_id: employee ? pick(employee, 'id') : undefined,
      employeeId: employee ? pick(employee, 'id') : undefined
    };
    Object.keys(body).forEach((key) => body[key] === undefined && delete body[key]);

    let complete = false;
    try {
      await ensureCsrf();
      state.abortController = new AbortController();
      const response = await fetch('/api/chat/stream', {
        method: 'POST',
        credentials: 'same-origin',
        signal: state.abortController.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'x-csrf-token': state.csrfToken },
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const text = await response.text();
        let detail = text;
        try { detail = responseMessage(JSON.parse(text), text); } catch (_) { /* Use plain response text. */ }
        const error = new Error(detail || `请求失败（${response.status}）`);
        error.status = response.status;
        throw error;
      }
      if (!response.body) throw new Error('浏览器不支持流式响应。');
      await consumeSseStream(response.body);
      complete = true;
    } catch (error) {
      if (error.name === 'AbortError') {
        appendAssistantError(state.activeAssistant, '已停止生成。');
      } else {
        appendAssistantError(state.activeAssistant, error.message || '对话服务暂时不可用。');
      }
    } finally {
      removeThinking(state.activeAssistant);
      if (complete && !state.activeAssistant.text.textContent && !$('.structured-card', state.activeAssistant.bubble)) {
        appendAssistantError(state.activeAssistant, '本次回答未返回可展示的内容。');
      }
      state.abortController = null;
      state.activeAssistant = null;
      setStreaming(false);
      await loadConversations({ quiet: true });
      updateConversationTitle();
    }
  }

  async function consumeSseStream(stream) {
    const reader = stream.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      frames.forEach(processSseFrame);
      if (done) break;
    }
    if (buffer.trim()) processSseFrame(buffer);
  }

  function processSseFrame(frame) {
    const rawData = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (!rawData || rawData === '[DONE]') return;
    let event;
    try { event = JSON.parse(rawData); } catch (_) { event = { type: 'content', content: rawData }; }
    handleSseEvent(event || {});
  }

  function handleSseEvent(event) {
    const type = String(pick(event, 'type', 'event') || 'content').toLowerCase();
    const target = state.activeAssistant;
    if (!target) return;
    if (type === 'meta') {
      const id = pick(event, 'conversationId', 'conversation_id', 'id');
      if (id && byId(id) !== byId(state.activeConversationId)) {
        state.activeConversationId = id;
        if (!state.conversations.some((entry) => byId(entry.id) === byId(id))) state.conversations.unshift({ id, title: '新对话', updatedAt: new Date().toISOString() });
        renderConversations();
      }
      const employeeName = pick(event, 'employeeName', 'employee_name');
      if (employeeName && !state.selectedEmployee) {
        state.selectedEmployee = state.employees.find((employee) => String(pick(employee, 'name')) === String(employeeName)) || { name: employeeName };
        updateEmployeeChip();
      }
      return;
    }
    if (type === 'thinking') {
      const label = $('.thinking-label', target.bubble);
      if (label) label.textContent = pick(event, 'content', 'message') || '正在思考…';
      return;
    }
    if (type === 'content' || type === 'delta' || type === 'text') {
      appendAssistantText(target, pick(event, 'content', 'text', 'delta') || '');
      return;
    }
    if (type === 'card') {
      appendStructuredCard(target, pick(event, 'data', 'content') || event, 'card');
      return;
    }
    if (type === 'table' || type === 'result' || type === 'data') {
      appendStructuredCard(target, pick(event, 'data', 'result', 'content') || event, type === 'table' ? 'table' : 'card');
      return;
    }
    if (type === 'chart') {
      appendStructuredCard(target, pick(event, 'data', 'chart', 'content') || event, 'chart');
      return;
    }
    if (type === 'error') {
      appendAssistantError(target, pick(event, 'content', 'message', 'error') || '生成时发生错误。');
      return;
    }
    if (type === 'done') {
      removeThinking(target);
      const tokens = pick(event, 'tokens', 'tokenCount', 'token_count');
      const responseTime = pick(event, 'responseTime', 'response_time', 'duration');
      if (tokens !== undefined || responseTime !== undefined) {
        const footer = createElement('div', 'message-footer');
        if (tokens !== undefined) {
          const token = createElement('span', 'token-stat');
          token.append(icon('scan-text'), document.createTextNode(`${tokens} tokens`));
          footer.append(token);
        }
        if (responseTime !== undefined) footer.append(createElement('span', '', `${responseTime}s`));
        target.bubble.append(footer);
        refreshIcons();
      }
      return;
    }
    appendAssistantText(target, pick(event, 'content', 'message') || '');
  }

  function stopStreaming() {
    state.abortController?.abort();
  }

  function clearCurrentView() {
    if (state.isStreaming) return;
    state.activeConversationId = null;
    state.selectedEmployee = null;
    updateEmployeeChip();
    renderConversations();
    renderWelcome();
    const url = new URL(window.location.href);
    url.searchParams.delete('conversation');
    window.history.replaceState({}, '', url);
  }

  async function logout() {
    try {
      await postJson('/api/logout', {});
    } catch (_) {
      // The client still leaves a stale local session safely.
    }
    window.location.assign('/login');
  }

  function bindEvents() {
    elements.mobileMenu.addEventListener('click', () => setSidebar(true));
    elements.sidebarCollapse.addEventListener('click', () => setSidebar(false));
    elements.backdrop.addEventListener('click', () => setSidebar(false));
    elements.newConversation.addEventListener('click', createNewConversation);
    elements.refreshConversations.addEventListener('click', () => loadConversations());
    elements.modelSelect.addEventListener('change', () => { state.selectedModelId = elements.modelSelect.value || null; });
    elements.moreButton.addEventListener('click', (event) => { event.stopPropagation(); elements.moreMenu.hidden = !elements.moreMenu.hidden; refreshIcons(); });
    elements.moreMenu.addEventListener('click', (event) => {
      const action = event.target.closest('button')?.dataset.action;
      if (!action) return;
      elements.moreMenu.hidden = true;
      if (action === 'rename') showRenameDialog();
      if (action === 'delete') showDeleteDialog();
      if (action === 'clear') clearCurrentView();
    });
    elements.chatForm.addEventListener('submit', (event) => { event.preventDefault(); sendMessage(); });
    elements.input.addEventListener('input', () => { autoResizeInput(); updateSendState(); handleSuggestionTrigger(); });
    elements.input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && moveKeyboardSuggestion(1)) { event.preventDefault(); return; }
      if (event.key === 'ArrowUp' && moveKeyboardSuggestion(-1)) { event.preventDefault(); return; }
      if (event.key === 'Escape') { hideSuggestionMenus(); return; }
      if (event.key === 'Enter' && !event.shiftKey) {
        if (chooseKeyboardSuggestion()) { event.preventDefault(); return; }
        event.preventDefault();
        sendMessage();
      }
    });
    elements.stopButton.addEventListener('click', stopStreaming);
    elements.clearEmployee.addEventListener('click', clearEmployee);
    elements.messageList.addEventListener('click', (event) => {
      const prompt = event.target.closest('[data-prompt]');
      if (prompt) setInputValue(prompt.dataset.prompt);
    });
    elements.renameForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (event.submitter?.value === 'cancel') { elements.renameDialog.close(); return; }
      renameConversation();
    });
    elements.deleteForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (event.submitter?.value === 'cancel') { elements.deleteDialog.close(); return; }
      deleteConversation();
    });
    elements.logout.addEventListener('click', logout);
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.chat-topbar-actions')) elements.moreMenu.hidden = true;
      if (!event.target.closest('.conversation-context-menu') && !event.target.closest('.conversation-item-more')) closeContextMenu();
      if (!event.target.closest('.composer-popover') && !event.target.closest('.composer-input-wrap')) hideSuggestionMenus();
    });
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        createNewConversation();
      }
      if (event.key === 'Escape') setSidebar(false);
    });
  }

  async function initialize() {
    refreshIcons();
    bindEvents();
    autoResizeInput();
    updateSendState();
    await Promise.allSettled([ensureCsrf(), loadCurrentUser(), loadModels(), loadEmployees(), loadConversations({ quiet: false })]);
    const params = new URLSearchParams(window.location.search);
    const conversationId = params.get('conversation');
    if (conversationId && state.conversations.some((conversation) => byId(conversation.id) === byId(conversationId))) {
      await openConversation(conversationId);
    } else {
      renderWelcome();
      updateConversationTitle();
    }
  }

  initialize();
})();
