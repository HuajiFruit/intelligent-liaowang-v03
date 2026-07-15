'use strict';

/*
 * Advanced v0.2-v0.3 features live in this module so the original
 * permission/workbench implementation can stay small.  The module deliberately
 * uses only node built-ins and node:sqlite, which keeps the demo usable in an
 * offline classroom environment.
 */

const { URL } = require('node:url');
const { TextDecoder } = require('node:util');
const dns = require('node:dns').promises;
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { hashPassword } = require('./security');

const DEFAULT_MODEL_NAME = '本地预览模型';
const DEFAULT_SYSTEM_PROMPT = '你是瞭望与问数系统的智能助手。请使用简洁、准确的中文回答，并在不确定时明确说明。';
const SENSITIVE_FIELD = /(api[-_]?key|authorization|token|password|secret|cookie|credential)/i;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REMOTE_REDIRECTS = 5;

function migrateAdvancedFeatures(db) {
  if (!db || typeof db.exec !== 'function') throw new TypeError('migrateAdvancedFeatures requires a SQLite database');

  db.exec([
    'PRAGMA foreign_keys = ON;',
    'CREATE TABLE IF NOT EXISTS llm_engines (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  name TEXT NOT NULL UNIQUE COLLATE NOCASE,',
    "  provider TEXT NOT NULL DEFAULT '',",
    "  api_base TEXT NOT NULL DEFAULT '',",
    "  api_key TEXT NOT NULL DEFAULT '',",
    "  model_name TEXT NOT NULL DEFAULT '',",
    "  category TEXT NOT NULL DEFAULT 'text',",
    "  system_prompt TEXT NOT NULL DEFAULT '',",
    '  temperature REAL NOT NULL DEFAULT 0.7,',
    '  top_p REAL NOT NULL DEFAULT 1.0,',
    '  max_tokens INTEGER NOT NULL DEFAULT 2048,',
    '  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),',
    "  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),",
    '  total_tokens INTEGER NOT NULL DEFAULT 0 CHECK(total_tokens >= 0),',
    '  today_tokens INTEGER NOT NULL DEFAULT 0 CHECK(today_tokens >= 0),',
    "  today_token_date TEXT NOT NULL DEFAULT '',",
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP',
    ');',
    'CREATE TABLE IF NOT EXISTS digital_employees (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  name TEXT NOT NULL UNIQUE COLLATE NOCASE,',
    "  description TEXT NOT NULL DEFAULT '',",
    "  employee_type TEXT NOT NULL DEFAULT 'llm' CHECK(employee_type IN ('llm', 'api')),",
    "  icon TEXT NOT NULL DEFAULT 'users',",
    "  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),",
    '  model_id INTEGER,',
    "  system_prompt TEXT NOT NULL DEFAULT '',",
    "  skill_config TEXT NOT NULL DEFAULT '{}',",
    "  crawl_config TEXT NOT NULL DEFAULT '{}',",
    "  api_url TEXT NOT NULL DEFAULT '',",
    "  api_method TEXT NOT NULL DEFAULT 'GET' CHECK(api_method IN ('GET', 'POST')),",
    "  api_headers TEXT NOT NULL DEFAULT '{}',",
    "  api_params TEXT NOT NULL DEFAULT '{}',",
    "  response_template TEXT NOT NULL DEFAULT '{}',",
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  FOREIGN KEY(model_id) REFERENCES llm_engines(id) ON DELETE SET NULL',
    ');',
    'CREATE TABLE IF NOT EXISTS outlook_sources (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  name TEXT NOT NULL UNIQUE COLLATE NOCASE,',
    "  description TEXT NOT NULL DEFAULT '',",
    '  url_template TEXT NOT NULL,',
    "  method TEXT NOT NULL DEFAULT 'GET' CHECK(method IN ('GET', 'POST')),",
    "  headers TEXT NOT NULL DEFAULT '{}',",
    "  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),",
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP',
    ');',
    'CREATE TABLE IF NOT EXISTS outlook_items (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  source_id INTEGER,',
    "  title TEXT NOT NULL DEFAULT '',",
    "  url TEXT NOT NULL DEFAULT '',",
    "  source TEXT NOT NULL DEFAULT '',",
    "  source_name TEXT NOT NULL DEFAULT '',",
    "  published_at TEXT NOT NULL DEFAULT '',",
    "  summary TEXT NOT NULL DEFAULT '',",
    "  keyword TEXT NOT NULL DEFAULT '',",
    "  raw_data TEXT NOT NULL DEFAULT '{}',",
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  FOREIGN KEY(source_id) REFERENCES outlook_sources(id) ON DELETE SET NULL,',
    '  UNIQUE(source_id, url)',
    ');',
    'CREATE TABLE IF NOT EXISTS content_warehouse (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  outlook_item_id INTEGER,',
    "  title TEXT NOT NULL DEFAULT '',",
    "  url TEXT NOT NULL DEFAULT '',",
    "  source TEXT NOT NULL DEFAULT '',",
    "  source_name TEXT NOT NULL DEFAULT '',",
    "  time TEXT NOT NULL DEFAULT '',",
    "  brief TEXT NOT NULL DEFAULT '',",
    "  keyword TEXT NOT NULL DEFAULT '',",
    '  deep_collected INTEGER NOT NULL DEFAULT 0 CHECK(deep_collected IN (0, 1)),',
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  FOREIGN KEY(outlook_item_id) REFERENCES outlook_items(id) ON DELETE SET NULL',
    ');',
    'CREATE TABLE IF NOT EXISTS deep_collect_tasks (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  warehouse_item_id INTEGER NOT NULL,',
    '  employee_id INTEGER,',
    "  employee_name TEXT NOT NULL DEFAULT '',",
    "  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'completed', 'failed')),",
    '  progress INTEGER NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 100),',
    "  steps_log TEXT NOT NULL DEFAULT '[]',",
    "  result_data TEXT NOT NULL DEFAULT '{}',",
    "  error_msg TEXT NOT NULL DEFAULT '',",
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  FOREIGN KEY(warehouse_item_id) REFERENCES content_warehouse(id) ON DELETE CASCADE,',
    '  FOREIGN KEY(employee_id) REFERENCES digital_employees(id) ON DELETE SET NULL',
    ');',
    'CREATE TABLE IF NOT EXISTS conversations (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  user_id INTEGER NOT NULL,',
    "  title TEXT NOT NULL DEFAULT '新对话',",
    '  model_id INTEGER,',
    '  employee_id INTEGER,',
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  FOREIGN KEY(model_id) REFERENCES llm_engines(id) ON DELETE SET NULL,',
    '  FOREIGN KEY(employee_id) REFERENCES digital_employees(id) ON DELETE SET NULL',
    ');',
    'CREATE TABLE IF NOT EXISTS messages (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  conversation_id INTEGER NOT NULL,',
    "  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),",
    '  content TEXT NOT NULL,',
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_llm_engines_status ON llm_engines(status, is_default);',
    'CREATE INDEX IF NOT EXISTS idx_employees_status ON digital_employees(status, employee_type);',
    'CREATE INDEX IF NOT EXISTS idx_outlook_items_keyword ON outlook_items(keyword, created_at DESC);',
    'CREATE INDEX IF NOT EXISTS idx_content_warehouse_keyword ON content_warehouse(keyword, created_at DESC);',
    'CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);',
    'CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, id);'
  ].join('\n'));

  migrateAdvancedSchemaCompatibility(db);
  safeExec(db, 'CREATE INDEX IF NOT EXISTS idx_deep_collect_warehouse ON deep_collect_tasks(warehouse_item_id, id DESC)');

  // Compatibility names make it possible to import data from the reference
  // Python project without maintaining two independent stores.
  safeExec(db, 'CREATE VIEW IF NOT EXISTS model_engines AS SELECT * FROM llm_engines');
  safeExec(db, 'CREATE VIEW IF NOT EXISTS employees AS SELECT * FROM digital_employees');
  safeExec(db, 'CREATE VIEW IF NOT EXISTS data_warehouse AS SELECT * FROM content_warehouse');

  transaction(db, function () {
    const hasEngine = db.prepare('SELECT id FROM llm_engines LIMIT 1').get();
    if (!hasEngine) {
      db.prepare([
        'INSERT INTO llm_engines',
        '(name, provider, api_base, api_key, model_name, category, system_prompt, is_default, status)',
        'VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)'
      ].join(' ')).run(
        DEFAULT_MODEL_NAME,
        'Local Preview',
        '',
        '',
        'local-preview',
        'text',
        DEFAULT_SYSTEM_PROMPT,
        'active'
      );
    }

    const defaultEngine = db.prepare("SELECT id FROM llm_engines WHERE is_default = 1 AND status = 'active' LIMIT 1").get();
    if (!defaultEngine) {
      const first = db.prepare("SELECT id FROM llm_engines WHERE status = 'active' ORDER BY id LIMIT 1").get();
      if (first) db.prepare('UPDATE llm_engines SET is_default = 1 WHERE id = ?').run(first.id);
    }

    const insertEmployee = db.prepare([
      'INSERT OR IGNORE INTO digital_employees',
      '(name, description, employee_type, icon, system_prompt, api_url, api_method, api_headers, api_params, response_template)',
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ].join(' '));
    insertEmployee.run('新闻速递员', '聚合热点新闻，提供分类浏览和关键词检索', 'llm', 'newspaper', '你是新闻聚合助手，请按主题、时间和来源清晰归纳新闻。', '', 'GET', '{}', '{}', '{}');
    insertEmployee.run('智能问答助手', '基于大语言模型的通用问答服务', 'llm', 'sparkles', DEFAULT_SYSTEM_PROMPT, '', 'GET', '{}', '{}', '{}');
    insertEmployee.run('数据采集专员', '执行数据仓库深度采集任务', 'llm', 'radar', '你是数据采集专员。请提炼文章主题、关键事实、实体、情感和标签，输出结构化而简洁的中文结论。', '', 'GET', '{}', '{}', '{}');
    insertEmployee.run('天气播报员', '提供实时天气查询与预报服务（网页查询，非 AI 模拟）', 'api', 'cloud-sun', '', 'https://wttr.in/{city}?format=j1', 'GET', '{"User-Agent":"Mozilla/5.0"}', '{}', '{"type":"card","title":"天气查询结果","source":"wttr.in","fields":["current_condition"]}');
    insertEmployee.run('IP 定位查询', '通过 API 查询 IP 地址的地理位置信息', 'api', 'map-pin', '', 'https://httpbin.org/ip', 'GET', '{}', '{}', '{"type":"card","title":"IP 定位结果","fields":["origin"]}');
    insertEmployee.run('音乐', '根据场景、心情和偏好推荐音乐', 'llm', 'music-2', '你是音乐推荐助手，请根据用户的场景、情绪和风格偏好给出清晰的歌曲或歌单建议。', '', 'GET', '{}', '{}', '{}');
    insertEmployee.run('电影', '按类型、年份、评分和观影场景推荐电影', 'llm', 'clapperboard', '你是电影推荐助手，请结合类型、年份、评分和观影场景给出有理由的推荐。', '', 'GET', '{}', '{}', '{}');
    insertEmployee.run('川哥', '数据分析、文档生成和信息查询的一站式助手', 'llm', 'sparkles', '你是川哥，一位可靠、直接的综合智能助手，擅长数据分析、文档生成和信息查询。', '', 'GET', '{}', '{}', '{}');

    db.prepare([
      'INSERT OR IGNORE INTO outlook_sources',
      '(name, description, url_template, method, headers, status)',
      'VALUES (?, ?, ?, ?, ?, ?)'
    ].join(' ')).run(
      'Google News',
      'Google News RSS 搜索结果采集，支持关键词搜索',
      'https://news.google.com/rss/search?q={keyword}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans',
      'GET',
      '{"User-Agent":"Mozilla/5.0"}',
      'active'
    );
  });

  resetDailyTokenCounters(db);

  seedAdvancedPermissions(db);
}

function migrateAdvancedSchemaCompatibility(db) {
  ensureTableColumn(db, 'llm_engines', 'today_token_date', "TEXT NOT NULL DEFAULT ''");
  migrateLegacyWarehouseRows(db);

  const columns = tableColumnSet(db, 'deep_collect_tasks');
  if (!columns.size) return;

  if (columns.has('dw_id') && !columns.has('warehouse_item_id')) {
    const legacyTable = nextAvailableTableName(db, 'deep_collect_tasks_legacy_v03');
    db.exec('ALTER TABLE "deep_collect_tasks" RENAME TO ' + quoteIdentifier(legacyTable));
    createDeepCollectTasksTable(db);
    copyLegacyDeepCollectRows(db, legacyTable);
    return;
  }

  ensureTableColumn(db, 'deep_collect_tasks', 'warehouse_item_id', 'INTEGER');
  ensureTableColumn(db, 'deep_collect_tasks', 'employee_id', 'INTEGER');
  ensureTableColumn(db, 'deep_collect_tasks', 'employee_name', "TEXT NOT NULL DEFAULT ''");
  ensureTableColumn(db, 'deep_collect_tasks', 'status', "TEXT NOT NULL DEFAULT 'pending'");
  ensureTableColumn(db, 'deep_collect_tasks', 'progress', 'INTEGER NOT NULL DEFAULT 0');
  ensureTableColumn(db, 'deep_collect_tasks', 'steps_log', "TEXT NOT NULL DEFAULT '[]'");
  ensureTableColumn(db, 'deep_collect_tasks', 'result_data', "TEXT NOT NULL DEFAULT '{}'");
  ensureTableColumn(db, 'deep_collect_tasks', 'error_msg', "TEXT NOT NULL DEFAULT ''");
  ensureTableColumn(db, 'deep_collect_tasks', 'created_at', "TEXT NOT NULL DEFAULT ''");
  ensureTableColumn(db, 'deep_collect_tasks', 'updated_at', "TEXT NOT NULL DEFAULT ''");
  db.prepare("UPDATE deep_collect_tasks SET created_at = CURRENT_TIMESTAMP WHERE created_at = '' OR created_at IS NULL").run();
  db.prepare("UPDATE deep_collect_tasks SET updated_at = created_at WHERE updated_at = '' OR updated_at IS NULL").run();
}

function createDeepCollectTasksTable(db) {
  db.exec([
    'CREATE TABLE IF NOT EXISTS deep_collect_tasks (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  warehouse_item_id INTEGER NOT NULL,',
    '  employee_id INTEGER,',
    "  employee_name TEXT NOT NULL DEFAULT '',",
    "  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'completed', 'failed')),",
    '  progress INTEGER NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 100),',
    "  steps_log TEXT NOT NULL DEFAULT '[]',",
    "  result_data TEXT NOT NULL DEFAULT '{}',",
    "  error_msg TEXT NOT NULL DEFAULT '',",
    '  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,',
    '  FOREIGN KEY(warehouse_item_id) REFERENCES content_warehouse(id) ON DELETE CASCADE,',
    '  FOREIGN KEY(employee_id) REFERENCES digital_employees(id) ON DELETE SET NULL',
    ');'
  ].join('\n'));
}

function migrateLegacyWarehouseRows(db) {
  const object = db.prepare("SELECT type FROM sqlite_master WHERE name = 'data_warehouse' LIMIT 1").get();
  if (!object || object.type !== 'table') return;
  const columns = tableColumnSet(db, 'data_warehouse');
  if (!columns.has('id') || !columns.has('title') || !columns.has('keyword')) return;
  const value = function (name, fallback) { return columns.has(name) ? quoteIdentifier(name) : fallback; };
  db.exec([
    'INSERT OR IGNORE INTO content_warehouse',
    '(id, outlook_item_id, title, url, source, source_name, time, brief, keyword, deep_collected, created_at, updated_at)',
    'SELECT id, NULL, title, ' + value('url', "''") + ', ' + value('source', "''") + ', ' + value('source_name', "''") + ',',
    value('time', "''") + ', ' + value('brief', "''") + ', keyword, ' + value('deep_collected', '0') + ',',
    value('created_at', 'CURRENT_TIMESTAMP') + ', ' + value('updated_at', value('created_at', 'CURRENT_TIMESTAMP')),
    'FROM data_warehouse'
  ].join(' '));
}

function copyLegacyDeepCollectRows(db, legacyTable) {
  const columns = tableColumnSet(db, legacyTable);
  const warehouseColumn = columns.has('dw_id') ? 'dw_id' : (columns.has('warehouse_item_id') ? 'warehouse_item_id' : 'id');
  const tableName = quoteIdentifier(legacyTable);
  const column = function (name, fallback) { return columns.has(name) ? quoteIdentifier(name) : fallback; };

  db.exec([
    'INSERT OR IGNORE INTO content_warehouse (id, title, keyword, created_at, updated_at)',
    "SELECT DISTINCT " + quoteIdentifier(warehouseColumn) + ", 'Legacy warehouse item #' || " + quoteIdentifier(warehouseColumn) + ", 'legacy', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP",
    'FROM ' + tableName + ' WHERE ' + quoteIdentifier(warehouseColumn) + ' IS NOT NULL'
  ].join(' '));

  db.exec([
    'INSERT OR IGNORE INTO deep_collect_tasks',
    '(id, warehouse_item_id, employee_id, employee_name, status, progress, steps_log, result_data, error_msg, created_at, updated_at)',
    'SELECT ' + column('id', 'NULL') + ', ' + quoteIdentifier(warehouseColumn) + ', NULL, ' + column('employee_name', "''") + ',',
    "CASE WHEN " + column('status', "'pending'") + " IN ('pending','running','completed','failed') THEN " + column('status', "'pending'") + " ELSE 'failed' END,",
    'MIN(100, MAX(0, COALESCE(' + column('progress', '0') + ', 0))),',
    "CASE WHEN json_valid(" + column('steps_log', "'[]'") + ") THEN " + column('steps_log', "'[]'") + " ELSE '[]' END,",
    "CASE WHEN json_valid(" + column('result_data', "'{}'") + ") AND json_type(" + column('result_data', "'{}'") + ") = 'object' THEN " + column('result_data', "'{}'") + " ELSE json_object('raw_output', COALESCE(" + column('result_data', "''") + ", '')) END,",
    column('error_msg', "''") + ', ' + column('created_at', 'CURRENT_TIMESTAMP') + ', ' + column('updated_at', column('created_at', 'CURRENT_TIMESTAMP')),
    'FROM ' + tableName + ' WHERE ' + quoteIdentifier(warehouseColumn) + ' IS NOT NULL'
  ].join(' '));
}

function tableColumnSet(db, tableName) {
  const object = db.prepare('SELECT type FROM sqlite_master WHERE name = ? LIMIT 1').get(tableName);
  if (!object || object.type !== 'table') return new Set();
  return new Set(db.prepare('PRAGMA table_info(' + quoteIdentifier(tableName) + ')').all().map(function (row) { return row.name; }));
}

function ensureTableColumn(db, tableName, columnName, definition) {
  const columns = tableColumnSet(db, tableName);
  if (!columns.size || columns.has(columnName)) return;
  db.exec('ALTER TABLE ' + quoteIdentifier(tableName) + ' ADD COLUMN ' + quoteIdentifier(columnName) + ' ' + definition);
}

function nextAvailableTableName(db, baseName) {
  let name = baseName;
  let suffix = 1;
  while (db.prepare("SELECT 1 FROM sqlite_master WHERE name = ? LIMIT 1").get(name)) {
    name = baseName + '_' + suffix;
    suffix += 1;
  }
  return name;
}

function quoteIdentifier(value) {
  const identifier = String(value || '');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) throw new Error('Invalid SQLite identifier');
  return '"' + identifier + '"';
}

function currentLocalDateKey(date) {
  const value = date instanceof Date ? date : new Date();
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function resetDailyTokenCounters(db) {
  const today = currentLocalDateKey();
  db.prepare([
    'UPDATE llm_engines SET today_tokens = 0, today_token_date = ?, updated_at = CURRENT_TIMESTAMP',
    "WHERE COALESCE(today_token_date, '') <> ?"
  ].join(' ')).run(today, today);
  return today;
}

function safeExec(db, sql) {
  try {
    db.exec(sql);
  } catch (error) {
    // A compatibility view may collide with a legacy imported table.  The
    // feature tables above remain authoritative in that case.
    if (!/already exists/i.test(String(error && error.message))) throw error;
  }
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function seedAdvancedPermissions(db) {
  // The legacy tests (and existing role customisation) intentionally keep the
  // original navigation tree stable. Permission roots are always available for
  // role assignment; only visible menu entries are controlled by the opt-in.
  const hasFunctions = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sys_function'").get());
  if (!hasFunctions) return;

  const functions = [
    ['users', '数字员工', '/admin#employees', 125],
    ['brain-circuit', '模型引擎（LLM）', '/admin#llm-engines', 126],
    ['radar', '瞭望源管理', '/admin#outlook', 127],
    ['warehouse', '内容仓库', '/admin#content-warehouse', 128],
    ['scan-search', '深度采集', '/admin#deep-collect', 129]
  ];
  const insertFunction = db.prepare([
    'INSERT OR IGNORE INTO sys_function',
    '(parent_id, icon, name, route, sort_order, status, function_group)',
    "VALUES (NULL, ?, ?, ?, ?, 1, 'management')"
  ].join(' '));
  functions.forEach(function (item) {
    insertFunction.run(item[0], item[1], item[2], item[3]);
  });

  const admin = db.prepare("SELECT id FROM sys_role WHERE role_code = 'admin' COLLATE NOCASE LIMIT 1").get();
  if (!admin) return;
  const bind = db.prepare('INSERT OR IGNORE INTO sys_role_function (role_id, function_id) VALUES (?, ?)');
  const includeMenus = process.env.ENABLE_ADVANCED_NAVIGATION === '1';
  const menu = includeMenus
    ? db.prepare('INSERT OR IGNORE INTO sys_menu (function_id, role_id, sort_order) VALUES (?, ?, ?)')
    : null;
  functions.forEach(function (item) {
    const feature = db.prepare('SELECT id FROM sys_function WHERE route = ?').get(item[2]);
    if (feature) {
      bind.run(admin.id, feature.id);
      if (menu) menu.run(feature.id, admin.id, item[3]);
    }
  });
}

function asText(value, maxLength) {
  if (value === undefined || value === null) return '';
  const text = String(value).replace(/\u0000/g, '').trim();
  return Number.isFinite(maxLength) ? text.slice(0, maxLength) : text;
}

function pick(body) {
  const keys = Array.prototype.slice.call(arguments, 1);
  for (const key of keys) {
    if (body && Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined) return body[key];
  }
  return undefined;
}

function positiveId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function boundedNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function pageInfo(query, defaultLimit, maxLimit) {
  const page = boundedInteger(pick(query, 'page', 'current'), 1, 1, 1000000);
  const pageSize = boundedInteger(pick(query, 'pageSize', 'page_size', 'limit'), defaultLimit, 1, maxLimit);
  return { page: page, pageSize: pageSize, offset: (page - 1) * pageSize };
}

function jsonObject(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback || {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : (fallback || {});
  } catch (_) {
    return fallback || {};
  }
}

function jsonArray(value, fallback) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return fallback || [];
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed : (fallback || []);
  } catch (_) {
    return fallback || [];
  }
}

function stableJson(value) {
  return JSON.stringify(value === undefined ? {} : value);
}

function redact(value, keyHint) {
  if (keyHint && SENSITIVE_FIELD.test(keyHint)) return '***';
  if (Array.isArray(value)) return value.map(function (item) { return redact(item, ''); });
  if (!value || typeof value !== 'object') return value;
  const clean = {};
  Object.keys(value).forEach(function (key) {
    clean[key] = redact(value[key], key);
  });
  return clean;
}

function restoreMaskedSecrets(value, existing) {
  if (value === '***' || value === '••••') return existing === undefined ? '' : existing;
  if (Array.isArray(value)) {
    const previous = Array.isArray(existing) ? existing : [];
    return value.map(function (item, index) { return restoreMaskedSecrets(item, previous[index]); });
  }
  if (!value || typeof value !== 'object') return value;
  const previous = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const restored = {};
  Object.keys(value).forEach(function (key) {
    restored[key] = restoreMaskedSecrets(value[key], previous[key]);
  });
  return restored;
}

function safeEngine(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    provider: row.provider || '',
    apiBase: row.api_base || '',
    api_base: row.api_base || '',
    modelName: row.model_name || '',
    model_name: row.model_name || '',
    category: row.category || 'text',
    systemPrompt: row.system_prompt || '',
    system_prompt: row.system_prompt || '',
    temperature: Number(row.temperature),
    topP: Number(row.top_p),
    top_p: Number(row.top_p),
    maxTokens: Number(row.max_tokens),
    max_tokens: Number(row.max_tokens),
    isDefault: Number(row.is_default) === 1,
    is_default: Number(row.is_default),
    status: row.status,
    totalTokens: Number(row.total_tokens || 0),
    total_tokens: Number(row.total_tokens || 0),
    todayTokens: Number(row.today_tokens || 0),
    today_tokens: Number(row.today_tokens || 0),
    todayTokenDate: row.today_token_date || '',
    today_token_date: row.today_token_date || '',
    apiKeyConfigured: Boolean(row.api_key),
    api_key_configured: Boolean(row.api_key),
    createdAt: row.created_at,
    created_at: row.created_at,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

function safeEmployee(row) {
  if (!row) return null;
  const headers = redact(jsonObject(row.api_headers, {}));
  const params = redact(jsonObject(row.api_params, {}));
  const skill = jsonObject(row.skill_config, {});
  const crawl = jsonObject(row.crawl_config, {});
  const responseTemplate = redact(jsonObject(row.response_template, {}));
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    employeeType: row.employee_type || 'llm',
    employee_type: row.employee_type || 'llm',
    icon: row.icon || 'users',
    status: row.status,
    modelId: row.model_id || null,
    model_id: row.model_id || null,
    modelName: row.model_name || '',
    model_name: row.model_name || '',
    modelEngineName: row.model_engine_name || '',
    model_engine_name: row.model_engine_name || '',
    systemPrompt: row.system_prompt || '',
    system_prompt: row.system_prompt || '',
    skillConfig: skill,
    skill_config: stableJson(skill),
    crawlConfig: crawl,
    crawl4ai_config: stableJson(crawl),
    apiUrl: row.api_url || '',
    api_url: row.api_url || '',
    apiMethod: row.api_method || 'GET',
    api_method: row.api_method || 'GET',
    apiHeaders: headers,
    api_headers: stableJson(headers),
    apiParams: params,
    api_params: stableJson(params),
    responseTemplate: responseTemplate,
    response_template: stableJson(responseTemplate),
    createdAt: row.created_at,
    created_at: row.created_at,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

function safeSource(row) {
  if (!row) return null;
  const headers = redact(jsonObject(row.headers, {}));
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    urlTemplate: row.url_template,
    url_template: row.url_template,
    method: row.method,
    headers: headers,
    headersJson: stableJson(headers),
    status: row.status,
    createdAt: row.created_at,
    created_at: row.created_at,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

function safeWarehouseItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    outlookItemId: row.outlook_item_id || null,
    outlook_item_id: row.outlook_item_id || null,
    title: row.title || '',
    url: row.url || '',
    source: row.source || '',
    sourceName: row.source_name || '',
    source_name: row.source_name || '',
    time: row.time || '',
    brief: row.brief || '',
    summary: row.brief || '',
    keyword: row.keyword || '',
    deepCollected: Number(row.deep_collected || 0) === 1,
    deep_collected: Number(row.deep_collected || 0),
    createdAt: row.created_at,
    created_at: row.created_at,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

function safeTask(row) {
  if (!row) return null;
  const steps = jsonArray(row.steps_log, []);
  const result = jsonObject(row.result_data, {});
  return {
    id: row.id,
    warehouseItemId: row.warehouse_item_id,
    warehouse_item_id: row.warehouse_item_id,
    dwId: row.warehouse_item_id,
    dw_id: row.warehouse_item_id,
    employeeId: row.employee_id || null,
    employee_id: row.employee_id || null,
    employeeName: row.employee_name || '',
    employee_name: row.employee_name || '',
    status: row.status,
    progress: Number(row.progress || 0),
    steps: steps,
    stepsLog: steps,
    steps_log: stableJson(steps),
    result: result,
    resultData: result,
    result_data: stableJson(result),
    error: row.error_msg || '',
    errorMsg: row.error_msg || '',
    error_msg: row.error_msg || '',
    createdAt: row.created_at,
    created_at: row.created_at,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

function safeConversation(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    user_id: row.user_id,
    title: row.title,
    modelId: row.model_id || null,
    model_id: row.model_id || null,
    employeeId: row.employee_id || null,
    employee_id: row.employee_id || null,
    createdAt: row.created_at,
    created_at: row.created_at,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

function safeMessage(row) {
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    conversation_id: row.conversation_id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
    created_at: row.created_at
  };
}

function getError(context, status, message) {
  if (context && typeof context.ApiError === 'function') return new context.ApiError(status, message);
  const error = new Error(message);
  error.status = status;
  return error;
}

function ok(res, payload) {
  return res.json(Object.assign({ success: true, code: 0 }, payload || {}));
}

function fail(res, status, message, details) {
  return res.status(status || 400).json(Object.assign({ success: false, code: 1, message: message, msg: message }, details || {}));
}

function paginationPayload(page, pageSize, total) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return {
    page: page,
    pageSize: pageSize,
    page_size: pageSize,
    total: total,
    count: total,
    totalPages: totalPages,
    total_pages: totalPages
  };
}

function resolveCurrentUserId(req) {
  const id = req && req.currentUser && positiveId(req.currentUser.id);
  return id;
}

function registerMany(app, method, paths, middlewares) {
  const unique = Array.from(new Set(paths));
  unique.forEach(function (path) {
    app[method].apply(app, [path].concat(middlewares));
  });
}

function sseStart(res) {
  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
}

function sseWrite(res, data, eventName) {
  if (res.writableEnded || res.destroyed) return false;
  if (eventName) res.write('event: ' + eventName + '\n');
  res.write('data: ' + JSON.stringify(data) + '\n\n');
  return true;
}

function sseDone(res) {
  if (!res.writableEnded && !res.destroyed) res.end();
}

function responseAbortController(req, res) {
  const controller = new AbortController();
  const abort = function () {
    if (!controller.signal.aborted) controller.abort(new Error('客户端已断开连接'));
  };
  if (req && typeof req.once === 'function') req.once('aborted', abort);
  if (res && typeof res.once === 'function') res.once('close', abort);
  return {
    signal: controller.signal,
    dispose: function () {
      if (req && typeof req.removeListener === 'function') req.removeListener('aborted', abort);
      if (res && typeof res.removeListener === 'function') res.removeListener('close', abort);
    }
  };
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}

function getEngine(db, id) {
  return db.prepare('SELECT * FROM llm_engines WHERE id = ?').get(id);
}

function getEmployee(db, id) {
  return db.prepare([
    'SELECT e.*, m.name AS model_engine_name, m.model_name',
    'FROM digital_employees e LEFT JOIN llm_engines m ON m.id = e.model_id',
    'WHERE e.id = ?'
  ].join(' ')).get(id);
}

function getSource(db, id) {
  return db.prepare('SELECT * FROM outlook_sources WHERE id = ?').get(id);
}

function getWarehouseItem(db, id) {
  return db.prepare('SELECT * FROM content_warehouse WHERE id = ?').get(id);
}

function getTask(db, id) {
  return db.prepare('SELECT * FROM deep_collect_tasks WHERE id = ?').get(id);
}

function getConversation(db, id, userId) {
  if (!id || !userId) return null;
  return db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(id, userId);
}

function registerAdvancedFeatureRoutes(app, context) {
  if (!app || typeof app.get !== 'function') throw new TypeError('registerAdvancedFeatureRoutes requires an Express application');
  const ctx = context || {};
  const db = ctx.db || (ctx.database && ctx.database.db);
  if (!db) throw new TypeError('registerAdvancedFeatureRoutes requires context.db');
  migrateAdvancedFeatures(db);

  const route = typeof ctx.route === 'function' ? ctx.route : function (handler) {
    return function (req, res, next) {
      try {
        const result = handler(req, res, next);
        if (result && typeof result.catch === 'function') result.catch(next);
      } catch (error) {
        next(error);
      }
    };
  };
  const requireCsrf = typeof ctx.requireCsrf === 'function' ? ctx.requireCsrf : function (_req, _res, next) { next(); };
  const requireAdmin = typeof ctx.requireAdminAccess === 'function' ? ctx.requireAdminAccess : function (req, res, next) {
    if (req.currentUser) return next();
    return fail(res, 401, '登录状态已失效');
  };
  const requireUser = function (req, res, next) {
    if (req.currentUser) return next();
    return fail(res, 401, '登录状态已失效');
  };
  const runtime = {
    db: db,
    ctx: ctx,
    backgroundTasks: new Map()
  };

  function admin(handler, csrf, permission) {
    const stack = [requireAdmin];
    if (permission) {
      stack.push(function (req, res, next) {
        if (req.currentUser && Number(req.currentUser.is_super) === 1) return next();
        if (ctx.database && typeof ctx.database.hasPermission === 'function' && ctx.database.hasPermission(req.currentUser, permission)) return next();
        return fail(res, 403, '当前角色没有此高级模块权限');
      });
    }
    if (csrf) stack.push(requireCsrf);
    stack.push(route(handler));
    return stack;
  }

  function adminFor(permission) {
    return function (handler, csrf) { return admin(handler, csrf, permission); };
  }

  function user(handler, csrf) {
    const stack = [requireUser];
    if (csrf) stack.push(requireCsrf);
    stack.push(route(handler));
    return stack;
  }

  const modelPaths = [
    '/api/admin/advanced/models',
    '/api/admin/llm-engines',
    '/api/admin/llm_engines',
    '/api/admin/model-engines',
    '/api/admin/model_engines',
    '/admin/api/model',
    '/admin/api/models',
    '/api/admin/model'
  ];
  const modelItemPaths = modelPaths.map(function (path) { return path + '/:id'; });
  const modelChatPaths = [
    '/api/admin/advanced/models/chat',
    '/api/admin/llm-engines/chat',
    '/api/admin/llm-engines/stream',
    '/admin/api/model/chat',
    '/api/admin/model/chat'
  ];
  const modelResetPaths = [
    '/api/admin/advanced/models/token-reset',
    '/api/admin/llm-engines/token-reset',
    '/api/admin/llm-engines/tokens/reset',
    '/admin/api/model/token-reset',
    '/api/admin/model/token-reset'
  ];
  const modelAdmin = adminFor('/admin#llm-engines');
  const employeeAdmin = adminFor('/admin#employees');

  registerMany(app, 'get', modelPaths, modelAdmin(function (req, res) {
    resetDailyTokenCounters(db);
    const paging = pageInfo(req.query, 6, 100);
    const keyword = asText(pick(req.query, 'keyword', 'q', 'search'), 120);
    const category = asText(pick(req.query, 'category'), 40);
    const status = asText(pick(req.query, 'status'), 20);
    const params = [];
    const clauses = [];
    if (keyword) {
      const needle = '%' + escapeLike(keyword) + '%';
      clauses.push("(name LIKE ? ESCAPE '\\\\' OR provider LIKE ? ESCAPE '\\\\' OR model_name LIKE ? ESCAPE '\\\\')");
      params.push(needle, needle, needle);
    }
    if (category) {
      clauses.push('category = ?');
      params.push(category);
    }
    if (status) {
      if (!['active', 'disabled'].includes(status)) throw getError(ctx, 422, '模型状态无效');
      clauses.push('status = ?');
      params.push(status);
    }
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    const total = db.prepare('SELECT COUNT(*) AS count FROM llm_engines' + where).get.apply(db.prepare('SELECT COUNT(*) AS count FROM llm_engines' + where), params).count;
    const listSql = 'SELECT * FROM llm_engines' + where + ' ORDER BY is_default DESC, id DESC LIMIT ? OFFSET ?';
    const items = db.prepare(listSql).all.apply(db.prepare(listSql), params.concat([paging.pageSize, paging.offset])).map(safeEngine);
    const stats = db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN is_default = 1 THEN 1 ELSE 0 END) AS default_count, SUM(CASE WHEN api_key <> '' THEN 1 ELSE 0 END) AS with_key, COALESCE(SUM(today_tokens), 0) AS today_tokens FROM llm_engines").get();
    ok(res, {
      items: items,
      data: items,
      engines: items,
      stats: {
        total: Number(stats.total || 0),
        active: Number(stats.active || 0),
        defaultCount: Number(stats.default_count || 0),
        default_count: Number(stats.default_count || 0),
        withKey: Number(stats.with_key || 0),
        with_key: Number(stats.with_key || 0),
        todayTokens: Number(stats.today_tokens || 0),
        today_tokens: Number(stats.today_tokens || 0)
      },
      pagination: paginationPayload(paging.page, paging.pageSize, Number(total || 0)),
      count: Number(total || 0)
    });
  }, false));

  registerMany(app, 'get', modelItemPaths, modelAdmin(function (req, res) {
    const id = requireId(req.params.id, ctx, '模型 ID');
    const engine = getEngine(db, id);
    if (!engine) throw getError(ctx, 404, '模型不存在');
    ok(res, { item: safeEngine(engine), data: safeEngine(engine), engine: safeEngine(engine), model: safeEngine(engine) });
  }, false));

  registerMany(app, 'post', modelPaths, modelAdmin(function (req, res) {
    const body = req.body || {};
    const action = asText(pick(body, 'action', 'operation'), 40).toLowerCase();
    if (action === 'test' || action === 'test_connection' || action === 'connection_test') {
      const id = requireId(pick(body, 'id', 'modelId', 'model_id'), ctx, '模型 ID');
      return testEngineConnection(runtime, id).then(function (result) {
        ok(res, Object.assign({ message: result.message, msg: result.message }, result));
      });
    }
    if (action === 'set_default' || action === 'default') {
      const id = requireId(pick(body, 'id', 'modelId', 'model_id'), ctx, '模型 ID');
      return setDefaultEngine(db, ctx, id, res);
    }
    if (action === 'token_reset' || action === 'reset_tokens' || action === 'reset') {
      db.prepare('UPDATE llm_engines SET today_tokens = 0, today_token_date = ?, updated_at = CURRENT_TIMESTAMP').run(currentLocalDateKey());
      return ok(res, { message: '今日 Token 统计已重置', msg: '今日 Token 统计已重置' });
    }
    if (action === 'toggle' || action === 'status') {
      const id = requireId(pick(body, 'id', 'modelId', 'model_id'), ctx, '模型 ID');
      return updateEngineStatus(db, ctx, id, pick(body, 'status', 'enabled'), res);
    }
    if (action === 'delete' || action === 'remove') {
      const id = requireId(pick(body, 'id', 'modelId', 'model_id'), ctx, '模型 ID');
      return deleteEngine(db, ctx, id, res);
    }

    const explicitId = positiveId(pick(body, 'id', 'modelId', 'model_id'));
    if (action === 'edit' || action === 'update' || explicitId) {
      if (!explicitId) throw getError(ctx, 422, '缺少模型 ID');
      return saveEngine(db, ctx, body, explicitId, res);
    }
    return saveEngine(db, ctx, body, null, res);
  }, true));

  registerMany(app, 'patch', modelItemPaths, modelAdmin(function (req, res) {
    return saveEngine(db, ctx, req.body || {}, requireId(req.params.id, ctx, '模型 ID'), res);
  }, true));
  registerMany(app, 'delete', modelItemPaths, modelAdmin(function (req, res) {
    return deleteEngine(db, ctx, requireId(req.params.id, ctx, '模型 ID'), res);
  }, true));
  registerMany(app, 'post', modelItemPaths.map(function (path) { return path + '/default'; }), modelAdmin(function (req, res) {
    return setDefaultEngine(db, ctx, requireId(req.params.id, ctx, '模型 ID'), res);
  }, true));
  registerMany(app, 'post', modelItemPaths.map(function (path) { return path + '/test'; }), modelAdmin(function (req, res) {
    return testEngineConnection(runtime, requireId(req.params.id, ctx, '模型 ID')).then(function (result) {
      ok(res, Object.assign({ message: result.message, msg: result.message }, result));
    });
  }, true));
  registerMany(app, 'post', modelItemPaths.map(function (path) { return path + '/chat'; }), modelAdmin(function (req, res) {
    const body = Object.assign({}, req.body || {}, { modelId: req.params.id });
    req.body = body;
    return streamModelChat(runtime, req, res, false);
  }, true));
  registerMany(app, 'post', modelResetPaths, modelAdmin(function (_req, res) {
    db.prepare('UPDATE llm_engines SET today_tokens = 0, today_token_date = ?, updated_at = CURRENT_TIMESTAMP').run(currentLocalDateKey());
    ok(res, { message: '今日 Token 统计已重置', msg: '今日 Token 统计已重置' });
  }, true));
  registerMany(app, 'post', modelChatPaths, modelAdmin(function (req, res) {
    return streamModelChat(runtime, req, res, false);
  }, true));

  const employeePaths = [
    '/api/admin/advanced/employees',
    '/api/admin/employees',
    '/api/admin/digital-employees',
    '/api/admin/digital_employees',
    '/admin/api/employees'
  ];
  const employeeItemPaths = employeePaths.map(function (path) { return path + '/:id'; });
  registerMany(app, 'get', employeePaths, employeeAdmin(function (req, res) {
    const paging = pageInfo(req.query, 20, 100);
    const keyword = asText(pick(req.query, 'keyword', 'q', 'search'), 120);
    const employeeType = asText(pick(req.query, 'employeeType', 'employee_type', 'type'), 20);
    const clauses = [];
    const params = [];
    if (keyword) {
      const needle = '%' + escapeLike(keyword) + '%';
      clauses.push("(e.name LIKE ? ESCAPE '\\\\' OR e.description LIKE ? ESCAPE '\\\\')");
      params.push(needle, needle);
    }
    if (employeeType) {
      if (!['llm', 'api'].includes(employeeType)) throw getError(ctx, 422, '员工类型无效');
      clauses.push('e.employee_type = ?');
      params.push(employeeType);
    }
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    const countSql = 'SELECT COUNT(*) AS count FROM digital_employees e' + where;
    const total = db.prepare(countSql).get.apply(db.prepare(countSql), params).count;
    const sql = [
      'SELECT e.*, m.name AS model_engine_name, m.model_name',
      'FROM digital_employees e LEFT JOIN llm_engines m ON m.id = e.model_id',
      where,
      'ORDER BY e.id ASC LIMIT ? OFFSET ?'
    ].join(' ');
    const items = db.prepare(sql).all.apply(db.prepare(sql), params.concat([paging.pageSize, paging.offset])).map(safeEmployee);
    ok(res, { items: items, data: items, employees: items, count: Number(total || 0), pagination: paginationPayload(paging.page, paging.pageSize, Number(total || 0)) });
  }, false));
  registerMany(app, 'get', employeeItemPaths, employeeAdmin(function (req, res) {
    const employee = getEmployee(db, requireId(req.params.id, ctx, '员工 ID'));
    if (!employee) throw getError(ctx, 404, '员工不存在');
    ok(res, { item: safeEmployee(employee), data: safeEmployee(employee), employee: safeEmployee(employee) });
  }, false));
  registerMany(app, 'post', employeePaths, employeeAdmin(function (req, res) {
    const body = req.body || {};
    const action = asText(pick(body, 'action', 'operation'), 40).toLowerCase();
    if (action === 'test') {
      const id = requireId(pick(body, 'id', 'employeeId', 'employee_id'), ctx, '员工 ID');
      return testEmployee(runtime, id, pick(body, 'params', 'input', 'query') || {}).then(function (result) {
        ok(res, { data: result, result: result });
      });
    }
    if (action === 'toggle' || action === 'status') {
      return updateEmployeeStatus(db, ctx, requireId(pick(body, 'id', 'employeeId', 'employee_id'), ctx, '员工 ID'), pick(body, 'status', 'enabled'), res);
    }
    if (action === 'delete' || action === 'remove') {
      return deleteEmployee(db, ctx, requireId(pick(body, 'id', 'employeeId', 'employee_id'), ctx, '员工 ID'), res);
    }
    const id = positiveId(pick(body, 'id', 'employeeId', 'employee_id'));
    return saveEmployee(db, ctx, body, (action === 'edit' || action === 'update' || id) ? id : null, res);
  }, true));
  registerMany(app, 'patch', employeeItemPaths, employeeAdmin(function (req, res) {
    return saveEmployee(db, ctx, req.body || {}, requireId(req.params.id, ctx, '员工 ID'), res);
  }, true));
  registerMany(app, 'delete', employeeItemPaths, employeeAdmin(function (req, res) {
    return deleteEmployee(db, ctx, requireId(req.params.id, ctx, '员工 ID'), res);
  }, true));
  registerMany(app, 'post', employeeItemPaths.map(function (path) { return path + '/test'; }), employeeAdmin(function (req, res) {
    return testEmployee(runtime, requireId(req.params.id, ctx, '员工 ID'), pick(req.body || {}, 'params', 'input', 'query') || {}).then(function (result) {
      ok(res, { data: result, result: result });
    });
  }, true));

  registerMany(app, 'post', [
    '/api/admin/advanced/employees/upload-md',
    '/api/admin/employees/upload-md',
    '/admin/api/employees/upload-md'
  ], employeeAdmin(function (req, res) {
    return uploadEmployeeMarkdown(runtime, req, res);
  }, true));

  registerOutlookRoutes(app, runtime, adminFor('/admin#outlook'));
  registerWarehouseRoutes(app, runtime, adminFor('/admin#content-warehouse'));
  registerDeepCollectRoutes(app, runtime, adminFor('/admin#deep-collect'));
  registerChatRoutes(app, runtime, user);
  registerRegistrationRoute(app, db, ctx, route, requireCsrf);

  return {
    db: db,
    close: function () {
      runtime.backgroundTasks.forEach(function (timer) { clearTimeout(timer); });
      runtime.backgroundTasks.clear();
    }
  };
}

function registerRegistrationRoute(app, db, context, route, requireCsrf) {
  app.post('/api/register', requireCsrf, route(function (req, res) {
    const body = req.body || {};
    const username = asText(pick(body, 'username'), 50);
    const password = typeof body.password === 'string' ? body.password : '';
    const confirm = typeof pick(body, 'confirmPassword', 'confirm_password') === 'string'
      ? pick(body, 'confirmPassword', 'confirm_password')
      : '';
    if (!/^[\p{L}\p{N}_-]{2,50}$/u.test(username)) throw getError(context, 422, '用户名需为 2-50 位字母、数字、汉字、下划线或短横线');
    if (password.length < 6 || password.length > 128) throw getError(context, 422, '密码长度需为 6-128 位');
    if (password !== confirm) throw getError(context, 422, '两次输入的密码不一致');
    if (db.prepare('SELECT id FROM sys_user WHERE username = ? COLLATE NOCASE').get(username)) throw getError(context, 409, '用户名已存在');
    const role = db.prepare("SELECT id FROM sys_role WHERE role_code = 'user' COLLATE NOCASE AND status = 1 LIMIT 1").get()
      || db.prepare('SELECT id FROM sys_role WHERE status = 1 ORDER BY is_default DESC, id LIMIT 1').get();
    if (!role) throw getError(context, 500, '默认用户角色不可用');
    const result = db.prepare([
      'INSERT INTO sys_user (username, password_hash, nickname, role_id, status, is_super)',
      'VALUES (?, ?, ?, ?, 1, 0)'
    ].join(' ')).run(username, hashPassword(password), username, role.id);
    const id = Number(result.lastInsertRowid);
    return res.status(201).json({ success: true, code: 0, message: '注册成功，请登录', msg: '注册成功，请登录', id: id });
  }));
}

function requireId(value, context, label) {
  const id = positiveId(value);
  if (!id) throw getError(context, 422, (label || 'ID') + '无效');
  return id;
}

function strictObject(value, fieldName, context) {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch (_) {
    // fall through to a useful validation error
  }
  throw getError(context, 422, (fieldName || '配置') + '必须是 JSON 对象');
}

function normalizeEngineInput(body, existing, context) {
  const name = asText(pick(body, 'name'), 100) || (existing && existing.name) || '';
  const modelName = asText(pick(body, 'modelName', 'model_name'), 160) || (existing && existing.model_name) || '';
  if (!name) throw getError(context, 422, '模型名称不能为空');
  if (!modelName) throw getError(context, 422, '模型标识不能为空');
  const category = asText(pick(body, 'category'), 32) || (existing && existing.category) || 'text';
  const allowedCategory = ['text', 'image', 'audio', 'video', 'multimodal', 'embedding'];
  if (!allowedCategory.includes(category)) throw getError(context, 422, '模型分类无效');
  const suppliedKey = pick(body, 'apiKey', 'api_key');
  const apiKey = suppliedKey === undefined || (existing && suppliedKey === '') || suppliedKey === '***' || suppliedKey === '••••'
    ? (existing ? existing.api_key : '')
    : asText(suppliedKey, 2000);
  const apiBase = asText(pick(body, 'apiBase', 'api_base'), 500) || (existing && existing.api_base) || '';
  if (apiBase && !isAllowedRemoteUrl(apiBase)) throw getError(context, 422, 'API Base 必须是可访问的公网 HTTP(S) 地址');
  return {
    name: name,
    provider: asText(pick(body, 'provider'), 100) || (existing && existing.provider) || '',
    apiBase: apiBase,
    apiKey: apiKey,
    modelName: modelName,
    category: category,
    systemPrompt: asText(pick(body, 'systemPrompt', 'system_prompt'), 12000) || (existing && existing.system_prompt) || '',
    temperature: boundedNumber(pick(body, 'temperature'), existing ? existing.temperature : 0.7, 0, 2),
    topP: boundedNumber(pick(body, 'topP', 'top_p'), existing ? existing.top_p : 1, 0, 1),
    maxTokens: boundedInteger(pick(body, 'maxTokens', 'max_tokens'), existing ? existing.max_tokens : 2048, 1, 32768),
    status: normalizeStatus(pick(body, 'status', 'enabled'), existing ? existing.status : 'active')
  };
}

function normalizeStatus(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback || 'active';
  if (value === true || value === 1 || value === '1' || value === 'active' || value === 'enabled') return 'active';
  if (value === false || value === 0 || value === '0' || value === 'disabled' || value === 'inactive') return 'disabled';
  return '';
}

function saveEngine(db, context, body, id, res) {
  const existing = id ? getEngine(db, id) : null;
  if (id && !existing) throw getError(context, 404, '模型不存在');
  const input = normalizeEngineInput(body, existing, context);
  const duplicate = id
    ? db.prepare('SELECT id FROM llm_engines WHERE name = ? COLLATE NOCASE AND id <> ?').get(input.name, id)
    : db.prepare('SELECT id FROM llm_engines WHERE name = ? COLLATE NOCASE').get(input.name);
  if (duplicate) throw getError(context, 409, '模型名称已存在');

  if (id) {
    db.prepare([
      'UPDATE llm_engines SET name = ?, provider = ?, api_base = ?, api_key = ?, model_name = ?, category = ?,',
      'system_prompt = ?, temperature = ?, top_p = ?, max_tokens = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ].join(' ')).run(input.name, input.provider, input.apiBase, input.apiKey, input.modelName, input.category, input.systemPrompt, input.temperature, input.topP, input.maxTokens, input.status, id);
    const item = safeEngine(getEngine(db, id));
    return ok(res, { message: '模型已更新', msg: '模型已更新', id: id, item: item, data: item });
  }
  const result = db.prepare([
    'INSERT INTO llm_engines (name, provider, api_base, api_key, model_name, category, system_prompt, temperature, top_p, max_tokens, status)',
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ].join(' ')).run(input.name, input.provider, input.apiBase, input.apiKey, input.modelName, input.category, input.systemPrompt, input.temperature, input.topP, input.maxTokens, input.status);
  const createdId = Number(result.lastInsertRowid);
  const item = safeEngine(getEngine(db, createdId));
  return res.status(201).json({ success: true, code: 0, message: '模型已创建', msg: '模型已创建', id: createdId, item: item, data: item });
}

function updateEngineStatus(db, context, id, requested, res) {
  const engine = getEngine(db, id);
  if (!engine) throw getError(context, 404, '模型不存在');
  const status = normalizeStatus(requested, engine.status);
  if (!status) throw getError(context, 422, '状态值无效');
  if (status === 'disabled' && Number(engine.is_default) === 1) {
    const replacement = db.prepare("SELECT id FROM llm_engines WHERE status = 'active' AND id <> ? ORDER BY id LIMIT 1").get(id);
    if (replacement) {
      transaction(db, function () {
        db.prepare('UPDATE llm_engines SET is_default = 0 WHERE id = ?').run(id);
        db.prepare('UPDATE llm_engines SET is_default = 1 WHERE id = ?').run(replacement.id);
        db.prepare("UPDATE llm_engines SET status = 'disabled', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
      });
    } else {
      throw getError(context, 422, '至少需要保留一个可用默认模型');
    }
  } else {
    db.prepare('UPDATE llm_engines SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, id);
  }
  const item = safeEngine(getEngine(db, id));
  return ok(res, { message: '模型状态已更新', msg: '模型状态已更新', item: item, data: item });
}

function setDefaultEngine(db, context, id, res) {
  const engine = getEngine(db, id);
  if (!engine) throw getError(context, 404, '模型不存在');
  if (engine.status !== 'active') throw getError(context, 422, '不能将已禁用模型设为默认');
  transaction(db, function () {
    db.prepare('UPDATE llm_engines SET is_default = 0, updated_at = CURRENT_TIMESTAMP').run();
    db.prepare('UPDATE llm_engines SET is_default = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
  });
  const item = safeEngine(getEngine(db, id));
  const warning = engine.api_key ? '' : '该模型未配置 API Key，将以本地预览模式运行';
  return ok(res, { message: warning || '已设为默认模型', msg: warning || '已设为默认模型', warning: warning, item: item, data: item });
}

function deleteEngine(db, context, id, res) {
  const engine = getEngine(db, id);
  if (!engine) throw getError(context, 404, '模型不存在');
  const count = db.prepare('SELECT COUNT(*) AS count FROM llm_engines').get().count;
  if (Number(count) <= 1) throw getError(context, 422, '至少需保留一个模型');
  transaction(db, function () {
    db.prepare('UPDATE digital_employees SET model_id = NULL WHERE model_id = ?').run(id);
    db.prepare('UPDATE conversations SET model_id = NULL WHERE model_id = ?').run(id);
    db.prepare('DELETE FROM llm_engines WHERE id = ?').run(id);
    if (Number(engine.is_default) === 1) {
      const replacement = db.prepare("SELECT id FROM llm_engines WHERE status = 'active' ORDER BY id LIMIT 1").get();
      if (replacement) db.prepare('UPDATE llm_engines SET is_default = 1 WHERE id = ?').run(replacement.id);
    }
  });
  return ok(res, { message: '模型已删除', msg: '模型已删除' });
}

async function testEngineConnection(runtime, id) {
  const engine = getEngine(runtime.db, id);
  if (!engine) throw getError(runtime.ctx, 404, '模型不存在');
  if (!engine.api_key) {
    return {
      available: false,
      success: true,
      mock: true,
      keyConfigured: false,
      key_configured: false,
      models: [engine.model_name || 'local-preview'],
      message: '未配置 API Key，已验证本地预览模式'
    };
  }
  const endpoint = makeApiEndpoint(engine.api_base, 'models');
  try {
    const response = await safeFetch(endpoint, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + engine.api_key }
    }, 12000);
    const raw = await response.text();
    if (!response.ok) {
      return {
        available: false,
        mock: false,
        keyConfigured: true,
        key_configured: true,
        models: [],
        message: '连接失败：HTTP ' + response.status + ' ' + truncate(raw, 220)
      };
    }
    const payload = jsonObject(raw, {});
    const models = Array.isArray(payload.data)
      ? payload.data.slice(0, 30).map(function (item) { return typeof item === 'string' ? item : item.id; }).filter(Boolean)
      : [engine.model_name].filter(Boolean);
    return {
      available: true,
      mock: false,
      keyConfigured: true,
      key_configured: true,
      models: models,
      message: '连接成功'
    };
  } catch (error) {
    return {
      available: false,
      mock: false,
      keyConfigured: true,
      key_configured: true,
      models: [],
      message: '连接失败：' + truncate(error && error.message, 220)
    };
  }
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function isAllowedRemoteUrl(value) {
  if (!isHttpUrl(value)) return false;
  try {
    const parsed = new URL(String(value));
    if (process.env.ADVANCED_FEATURES_ALLOW_PRIVATE_URLS === '1') return true;
    return !isPrivateHostname(parsed.hostname);
  } catch (_) {
    return false;
  }
}

function isPrivateHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!normalized) return true;
  if (normalized === 'localhost' || normalized.endsWith('.localhost') || normalized.endsWith('.local') || normalized.endsWith('.internal')) return true;
  const family = net.isIP(normalized);
  if (family === 4) return isPrivateIpv4(normalized);
  if (family === 6) return isPrivateIpv6(normalized);
  return false;
}

function isPrivateIpv4(address) {
  const octets = String(address).split('.').map(Number);
  if (octets.length !== 4 || octets.some(function (part) { return !Number.isInteger(part) || part < 0 || part > 255; })) return true;
  const first = octets[0];
  const second = octets[1];
  if (first === 0 || first === 10 || first === 127 || first >= 224) return true;
  if (first === 100 && second >= 64 && second <= 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && (second === 0 || second === 168)) return true;
  if (first === 198 && (second === 18 || second === 19)) return true;
  if (first === 192 && second === 0 && octets[2] === 2) return true;
  if (first === 198 && second === 51 && octets[2] === 100) return true;
  if (first === 203 && second === 0 && octets[2] === 113) return true;
  return false;
}

function isPrivateIpv6(address) {
  const bytes = ipv6Bytes(address);
  if (!bytes) return true;
  const allZero = bytes.every(function (part) { return part === 0; });
  const loopback = bytes.slice(0, 15).every(function (part) { return part === 0; }) && bytes[15] === 1;
  if (allZero || loopback) return true;
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xff) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  const mapped = bytes.slice(0, 10).every(function (part) { return part === 0; }) && bytes[10] === 0xff && bytes[11] === 0xff;
  const compatible = bytes.slice(0, 12).every(function (part) { return part === 0; });
  if (mapped || compatible) return isPrivateIpv4(bytes.slice(12).join('.'));
  return false;
}

function ipv6Bytes(address) {
  let source = String(address || '').toLowerCase().split('%')[0];
  if (source.includes('.')) {
    const lastColon = source.lastIndexOf(':');
    const ipv4 = source.slice(lastColon + 1);
    if (net.isIP(ipv4) !== 4) return null;
    const parts = ipv4.split('.').map(Number);
    source = source.slice(0, lastColon) + ':' + ((parts[0] << 8) | parts[1]).toString(16) + ':' + ((parts[2] << 8) | parts[3]).toString(16);
  }
  const halves = source.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = left.concat(new Array(halves.length === 2 ? missing : 0).fill('0'), right);
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const value = Number.parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes;
}

async function assertRemoteUrlSafe(value) {
  if (!isAllowedRemoteUrl(value)) throw new Error('禁止访问本地、私网或非 HTTP(S) 地址');
  if (process.env.ADVANCED_FEATURES_ALLOW_PRIVATE_URLS === '1') return;
  const parsed = new URL(String(value));
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(hostname)) return;
  const addresses = await lookupHostAddresses(hostname);
  if (!addresses.length || addresses.some(function (item) { return isPrivateHostname(item.address); })) {
    throw new Error('目标域名解析到了本地或私网地址');
  }
}

async function lookupHostAddresses(hostname) {
  let timer;
  try {
    return await Promise.race([
      dns.lookup(hostname, { all: true, verbatim: true }),
      new Promise(function (_resolve, reject) {
        timer = setTimeout(function () { reject(new Error('DNS 解析超时')); }, 3000);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function makeApiEndpoint(apiBase, suffix) {
  let base = asText(apiBase, 500).replace(/\/+$/, '');
  if (!base) throw new Error('未配置 API Base');
  if (/\/v1$/i.test(base)) return base + '/' + suffix;
  if (/\/chat\/completions$/i.test(base) && suffix === 'chat/completions') return base;
  if (/\/models$/i.test(base) && suffix === 'models') return base;
  return base + '/v1/' + suffix;
}

async function safeFetch(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(new Error('请求超时')); }, timeoutMs || 10000);
  const sourceOptions = Object.assign({}, options || {});
  const externalSignal = sourceOptions.signal;
  delete sourceOptions.signal;
  const abortFromExternal = function () {
    if (!controller.signal.aborted) controller.abort(externalSignal && externalSignal.reason ? externalSignal.reason : new Error('请求已取消'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) abortFromExternal();
    else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
  }
  try {
    let currentUrl = String(url);
    let requestOptions = Object.assign({}, sourceOptions);
    for (let redirectCount = 0; redirectCount <= MAX_REMOTE_REDIRECTS; redirectCount += 1) {
      await assertRemoteUrlSafe(currentUrl);
      const response = await fetch(currentUrl, Object.assign({}, requestOptions, { signal: controller.signal, redirect: 'manual' }));
      const location = response.headers.get('location');
      if (!REDIRECT_STATUS.has(response.status) || !location) return response;
      if (redirectCount === MAX_REMOTE_REDIRECTS) {
        if (response.body) await response.body.cancel().catch(function () {});
        throw new Error('远程地址重定向次数过多');
      }
      if (response.body) await response.body.cancel().catch(function () {});
      currentUrl = new URL(location, currentUrl).toString();
      const method = String(requestOptions.method || 'GET').toUpperCase();
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        const headers = Object.assign({}, requestOptions.headers || {});
        Object.keys(headers).forEach(function (key) {
          if (/^(content-type|content-length)$/i.test(key)) delete headers[key];
        });
        requestOptions = Object.assign({}, requestOptions, { method: 'GET', headers: headers });
        delete requestOptions.body;
      }
    }
    throw new Error('远程请求失败');
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', abortFromExternal);
  }
}

function truncate(value, length) {
  const text = value === undefined || value === null ? '' : String(value);
  return text.length > (length || 300) ? text.slice(0, length || 300) + '…' : text;
}

function normalizeUserInput(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    return Object.entries(value).map(function (entry) { return entry[0] + ': ' + entry[1]; }).join('\n');
  }
  return '';
}

async function streamModelChat(runtime, req, res, persistOptions) {
  const body = req.body || {};
  const message = asText(pick(body, 'message', 'content', 'prompt'), 24000);
  if (!message) throw getError(runtime.ctx, 422, '消息不能为空');
  const modelId = requireId(pick(body, 'modelId', 'model_id', 'id'), runtime.ctx, '模型 ID');
  const engine = getEngine(runtime.db, modelId);
  if (!engine || engine.status !== 'active') throw getError(runtime.ctx, 422, '模型不可用');
  const responseAbort = responseAbortController(req, res);
  sseStart(res);
  sseWrite(res, { type: 'thinking', content: '思考中…' });
  let fullReply = '';
  try {
    fullReply = await streamEngineReply(runtime, engine, message, {
      systemPrompt: pick(body, 'systemPrompt', 'system_prompt'),
      temperature: pick(body, 'temperature'),
      topP: pick(body, 'topP', 'top_p'),
      maxTokens: pick(body, 'maxTokens', 'max_tokens'),
      signal: responseAbort.signal,
      onChunk: function (chunk) {
        sseWrite(res, { type: 'content', content: chunk });
      },
      onDone: function (meta) {
        sseWrite(res, {
          type: 'done',
          tokens: meta.tokens,
          responseTime: meta.responseTime,
          response_time: meta.responseTime,
          mock: Boolean(meta.mock),
          fallback: Boolean(meta.fallback)
        });
      }
    });
  } catch (error) {
    if (!responseAbort.signal.aborted) sseWrite(res, { type: 'error', content: '对话异常：' + truncate(error && error.message, 300) });
  }
  if (persistOptions && persistOptions.conversationId && fullReply) {
    addMessage(runtime.db, persistOptions.conversationId, 'assistant', fullReply);
  }
  sseDone(res);
  responseAbort.dispose();
}

async function streamEngineReply(runtime, engine, message, options) {
  const opts = options || {};
  const start = Date.now();
  const systemPrompt = asText(opts.systemPrompt, 12000) || engine.system_prompt || '';
  const temperature = boundedNumber(opts.temperature, engine.temperature, 0, 2);
  const topP = boundedNumber(opts.topP, engine.top_p, 0, 1);
  const maxTokens = boundedInteger(opts.maxTokens, engine.max_tokens, 1, 32768);
  let output = '';
  const emit = function (chunk) {
    if (!chunk) return;
    output += chunk;
    if (typeof opts.onChunk === 'function') opts.onChunk(chunk);
  };

  if (!engine.api_key || !engine.api_base) {
    const preview = buildMockChatReply(engine, message, systemPrompt);
    emit(preview);
    if (typeof opts.onDone === 'function') opts.onDone({ tokens: 0, responseTime: elapsedSeconds(start), mock: true });
    return output;
  }

  try {
    const endpoint = makeApiEndpoint(engine.api_base, 'chat/completions');
    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    if (Array.isArray(opts.history)) {
      opts.history.slice(-12).forEach(function (item) {
        if (item && ['user', 'assistant', 'system'].includes(item.role) && item.content) {
          messages.push({ role: item.role, content: truncate(item.content, 8000) });
        }
      });
    }
    messages.push({ role: 'user', content: message });
    const response = await safeFetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + engine.api_key,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json'
      },
      body: JSON.stringify({
        model: engine.model_name,
        messages: messages,
        stream: true,
        temperature: temperature,
        top_p: topP,
        max_tokens: maxTokens,
        stream_options: { include_usage: true }
      }),
      signal: opts.signal
    }, 45000);
    if (!response.ok) {
      const detail = await response.text();
      throw new Error('模型服务返回 HTTP ' + response.status + '：' + truncate(detail, 280));
    }
    const contentType = response.headers.get('content-type') || '';
    let tokens = 0;
    if (contentType.includes('text/event-stream') && response.body) {
      tokens = await readOpenAiSse(response.body, emit);
    } else {
      const payload = jsonObject(await response.text(), {});
      const direct = payload.choices && payload.choices[0] && payload.choices[0].message
        ? payload.choices[0].message.content
        : (payload.output_text || payload.content || '');
      emit(typeof direct === 'string' ? direct : JSON.stringify(direct));
      tokens = Number(payload.usage && payload.usage.total_tokens) || approximateTokens(output);
    }
    if (!output) throw new Error('模型未返回内容');
    recordEngineTokens(runtime.db, engine.id, tokens || approximateTokens(output));
    if (typeof opts.onDone === 'function') opts.onDone({ tokens: tokens || approximateTokens(output), responseTime: elapsedSeconds(start), mock: false });
  } catch (error) {
    if (opts.signal && opts.signal.aborted) throw error;
    // A usable local preview is preferable to an opaque failure in the demo.
    const preview = buildMockChatReply(engine, message, systemPrompt, error);
    emit(preview);
    if (typeof opts.onDone === 'function') opts.onDone({ tokens: 0, responseTime: elapsedSeconds(start), mock: true, fallback: true });
  }
  return output;
}

async function readOpenAiSse(body, emit) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let tokens = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      buffer += decoder.decode(part.value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      blocks.forEach(function (block) {
        block.split(/\r?\n/).forEach(function (line) {
          if (!line.startsWith('data:')) return;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') return;
          let payload;
          try {
            payload = JSON.parse(raw);
          } catch (_) {
            return;
          }
          const choice = payload.choices && payload.choices[0];
          const content = choice && choice.delta ? choice.delta.content : '';
          if (content) emit(content);
          if (payload.usage && payload.usage.total_tokens) tokens = Number(payload.usage.total_tokens);
        });
      });
    }
    if (buffer.trim().startsWith('data:')) {
      const raw = buffer.trim().slice(5).trim();
      if (raw && raw !== '[DONE]') {
        try {
          const payload = JSON.parse(raw);
          const choice = payload.choices && payload.choices[0];
          const content = choice && choice.delta ? choice.delta.content : '';
          if (content) emit(content);
          if (payload.usage && payload.usage.total_tokens) tokens = Number(payload.usage.total_tokens);
        } catch (_) {
          // An incomplete final chunk can safely be ignored.
        }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch (_) { /* no-op */ }
  }
  return tokens;
}

function elapsedSeconds(start) {
  return Math.max(0, Math.round((Date.now() - start) / 10) / 100);
}

function approximateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 3.5));
}

function recordEngineTokens(db, engineId, tokens) {
  const safeTokens = boundedInteger(tokens, 0, 0, 100000000);
  if (!engineId || !safeTokens) return;
  const today = currentLocalDateKey();
  db.prepare([
    'UPDATE llm_engines SET total_tokens = total_tokens + ?,',
    'today_tokens = CASE WHEN today_token_date = ? THEN today_tokens + ? ELSE ? END,',
    'today_token_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ].join(' ')).run(safeTokens, today, safeTokens, safeTokens, today, engineId);
}

function buildMockChatReply(engine, message, systemPrompt, fallbackError) {
  const header = fallbackError
    ? '【本地预览】远程模型暂不可用，已切换到离线演示回复。'
    : '【本地预览】模型「' + (engine.name || DEFAULT_MODEL_NAME) + '」尚未配置 API Key。';
  const focus = inferFocus(message);
  const promptHint = systemPrompt ? '\n\n已应用系统提示词：' + truncate(systemPrompt, 90) : '';
  return header + '\n\n' +
    '我已收到你的问题：' + message + '\n\n' +
    '建议分析方向：\n' +
    '1. 先确认数据范围、时间口径和关键指标；\n' +
    '2. 围绕“' + focus + '”汇总趋势、异常和可执行结论；\n' +
    '3. 如需真实模型回答，请在模型引擎中配置兼容 OpenAI 的 API Base 与 API Key。' +
    promptHint;
}

function inferFocus(text) {
  const cleaned = asText(text, 100).replace(/^@\S+\s*/, '');
  const pieces = cleaned.split(/[，。！？?！\s]/).filter(function (part) { return part.length >= 2; });
  return pieces[0] || '当前问题';
}

function normalizeEmployeeInput(body, existing, context) {
  const name = asText(pick(body, 'name'), 100) || (existing && existing.name) || '';
  if (!name) throw getError(context, 422, '员工名称不能为空');
  const employeeType = asText(pick(body, 'employeeType', 'employee_type', 'type'), 20) || (existing && existing.employee_type) || 'llm';
  if (!['llm', 'api'].includes(employeeType)) throw getError(context, 422, '员工类型必须为 llm 或 api');
  const modelInput = pick(body, 'modelId', 'model_id');
  const modelId = modelInput === undefined ? (existing && existing.model_id) : (positiveId(modelInput) || null);
  const apiUrl = asText(pick(body, 'apiUrl', 'api_url'), 1000) || (existing && existing.api_url) || '';
  const apiMethod = (asText(pick(body, 'apiMethod', 'api_method'), 10) || (existing && existing.api_method) || 'GET').toUpperCase();
  if (employeeType === 'api' && !apiUrl) throw getError(context, 422, 'API 型员工必须配置 API URL');
  if (apiUrl && !isAllowedRemoteUrl(apiUrl)) throw getError(context, 422, 'API URL 必须是可访问的公网 HTTP(S) 地址');
  if (!['GET', 'POST'].includes(apiMethod)) throw getError(context, 422, 'API 方法仅支持 GET 或 POST');
  const headersValue = pick(body, 'apiHeaders', 'api_headers');
  const paramsValue = pick(body, 'apiParams', 'api_params');
  const templateValue = pick(body, 'responseTemplate', 'response_template');
  const skillValue = pick(body, 'skillConfig', 'skill_config');
  const crawlValue = pick(body, 'crawlConfig', 'crawl4ai_config', 'crawl_config');
  return {
    name: name,
    description: asText(pick(body, 'description'), 2000) || (existing && existing.description) || '',
    employeeType: employeeType,
    icon: asText(pick(body, 'icon'), 80) || (existing && existing.icon) || 'users',
    status: normalizeStatus(pick(body, 'status', 'enabled'), existing ? existing.status : 'active'),
    modelId: employeeType === 'llm' ? modelId : null,
    systemPrompt: employeeType === 'llm'
      ? (asText(pick(body, 'systemPrompt', 'system_prompt'), 12000) || (existing && existing.system_prompt) || '')
      : '',
    skillConfig: strictObject(skillValue === undefined ? (existing && existing.skill_config) : skillValue, '技能配置', context),
    crawlConfig: strictObject(crawlValue === undefined ? (existing && existing.crawl_config) : crawlValue, '抓取配置', context),
    apiUrl: employeeType === 'api' ? apiUrl : '',
    apiMethod: apiMethod,
    apiHeaders: restoreMaskedSecrets(
      strictObject(headersValue === undefined ? (existing && existing.api_headers) : headersValue, 'API Headers', context),
      jsonObject(existing && existing.api_headers, {})
    ),
    apiParams: restoreMaskedSecrets(
      strictObject(paramsValue === undefined ? (existing && existing.api_params) : paramsValue, 'API Params', context),
      jsonObject(existing && existing.api_params, {})
    ),
    responseTemplate: restoreMaskedSecrets(
      strictObject(templateValue === undefined ? (existing && existing.response_template) : templateValue, '响应模板', context),
      jsonObject(existing && existing.response_template, {})
    )
  };
}

function saveEmployee(db, context, body, id, res) {
  const existing = id ? getEmployee(db, id) : null;
  if (id && !existing) throw getError(context, 404, '员工不存在');
  const input = normalizeEmployeeInput(body, existing, context);
  if (!input.status) throw getError(context, 422, '状态值无效');
  if (input.modelId && !getEngine(db, input.modelId)) throw getError(context, 422, '所选模型不存在');
  const duplicate = id
    ? db.prepare('SELECT id FROM digital_employees WHERE name = ? COLLATE NOCASE AND id <> ?').get(input.name, id)
    : db.prepare('SELECT id FROM digital_employees WHERE name = ? COLLATE NOCASE').get(input.name);
  if (duplicate) throw getError(context, 409, '员工名称已存在');
  const values = [
    input.name, input.description, input.employeeType, input.icon, input.status, input.modelId,
    input.systemPrompt, stableJson(input.skillConfig), stableJson(input.crawlConfig), input.apiUrl,
    input.apiMethod, stableJson(input.apiHeaders), stableJson(input.apiParams), stableJson(input.responseTemplate)
  ];
  if (id) {
    db.prepare([
      'UPDATE digital_employees SET name = ?, description = ?, employee_type = ?, icon = ?, status = ?, model_id = ?,',
      'system_prompt = ?, skill_config = ?, crawl_config = ?, api_url = ?, api_method = ?, api_headers = ?, api_params = ?, response_template = ?,',
      'updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ].join(' ')).run.apply(db.prepare([
      'UPDATE digital_employees SET name = ?, description = ?, employee_type = ?, icon = ?, status = ?, model_id = ?,',
      'system_prompt = ?, skill_config = ?, crawl_config = ?, api_url = ?, api_method = ?, api_headers = ?, api_params = ?, response_template = ?,',
      'updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ].join(' ')), values.concat([id]));
    const item = safeEmployee(getEmployee(db, id));
    return ok(res, { message: '员工已更新', msg: '员工已更新', id: id, item: item, data: item });
  }
  const insertSql = [
    'INSERT INTO digital_employees',
    '(name, description, employee_type, icon, status, model_id, system_prompt, skill_config, crawl_config, api_url, api_method, api_headers, api_params, response_template)',
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ].join(' ');
  const result = db.prepare(insertSql).run.apply(db.prepare(insertSql), values);
  const createdId = Number(result.lastInsertRowid);
  const item = safeEmployee(getEmployee(db, createdId));
  return res.status(201).json({ success: true, code: 0, message: '员工已创建', msg: '员工已创建', id: createdId, item: item, data: item });
}

function updateEmployeeStatus(db, context, id, requested, res) {
  const employee = getEmployee(db, id);
  if (!employee) throw getError(context, 404, '员工不存在');
  const status = normalizeStatus(requested, employee.status);
  if (!status) throw getError(context, 422, '状态值无效');
  db.prepare('UPDATE digital_employees SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, id);
  const item = safeEmployee(getEmployee(db, id));
  return ok(res, { message: '员工状态已更新', msg: '员工状态已更新', item: item, data: item });
}

function deleteEmployee(db, context, id, res) {
  const employee = getEmployee(db, id);
  if (!employee) throw getError(context, 404, '员工不存在');
  transaction(db, function () {
    db.prepare('UPDATE conversations SET employee_id = NULL WHERE employee_id = ?').run(id);
    db.prepare('UPDATE deep_collect_tasks SET employee_id = NULL WHERE employee_id = ?').run(id);
    db.prepare('DELETE FROM digital_employees WHERE id = ?').run(id);
  });
  return ok(res, { message: '员工已删除', msg: '员工已删除' });
}

async function uploadEmployeeMarkdown(runtime, req, res) {
  const contentType = String(req.headers['content-type'] || '');
  let employeeName = '';
  let files = [];

  if (contentType.includes('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
    if (!boundaryMatch) throw getError(runtime.ctx, 400, '上传请求缺少 multipart boundary');
    const raw = await readRequestBuffer(req, 2 * 1024 * 1024);
    const parts = parseMultipartMarkdown(raw, boundaryMatch[1] || boundaryMatch[2]);
    const namePart = parts.find(function (part) { return part.name === 'employee_name' || part.name === 'employeeName'; });
    employeeName = namePart ? asText(namePart.content, 100) : '';
    files = parts.filter(function (part) { return part.filename; }).map(function (part) {
      return { name: part.filename, content: part.content };
    });
  } else {
    const body = req.body || {};
    employeeName = asText(pick(body, 'employeeName', 'employee_name', 'name'), 100);
    files = Array.isArray(body.files) ? body.files.map(function (file) {
      return { name: asText(pick(file, 'name', 'filename'), 200), content: String(pick(file, 'content', 'text') || '') };
    }) : [];
  }

  if (!employeeName) throw getError(runtime.ctx, 422, '请先输入员工名称');
  const markdownFiles = files.filter(function (file) { return /\.md$/i.test(file.name || ''); }).slice(0, 10);
  if (!markdownFiles.length) throw getError(runtime.ctx, 422, '请上传至少一个 .md 文件');

  const safeEmployeeName = sanitizeFileSegment(employeeName, 'employee');
  const projectRoot = runtime.ctx.projectRoot || path.resolve(__dirname, '..');
  const root = path.resolve(runtime.ctx.advancedDataRoot || path.join(projectRoot, 'data', 'dgUser'));
  const directory = path.resolve(root, safeEmployeeName);
  if (directory !== root && !directory.startsWith(root + path.sep)) throw getError(runtime.ctx, 422, '员工目录名称无效');
  fs.mkdirSync(directory, { recursive: true });

  const saved = [];
  const contents = [];
  markdownFiles.forEach(function (file) {
    const filename = sanitizeFileSegment(path.basename(file.name), 'prompt.md');
    const finalName = /\.md$/i.test(filename) ? filename : filename + '.md';
    const content = String(file.content || '').slice(0, 512 * 1024);
    fs.writeFileSync(path.join(directory, finalName), content, 'utf8');
    saved.push(finalName);
    contents.push({ filename: finalName, content: content });
  });

  return ok(res, {
    message: '成功上传 ' + saved.length + ' 个 Markdown 文件',
    msg: '成功上传 ' + saved.length + ' 个 Markdown 文件',
    files: saved,
    contents: contents,
    directory: directory,
    data: { files: saved, contents: contents, directory: directory }
  });
}

async function readRequestBuffer(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('上传文件总大小不能超过 2 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseMultipartMarkdown(buffer, boundary) {
  const marker = '--' + String(boundary || '').trim();
  return buffer.toString('utf8').split(marker).map(function (part) {
    const normalized = part.replace(/^\r?\n|\r?\n--\r?\n?$/g, '');
    const splitAt = normalized.indexOf('\r\n\r\n');
    if (splitAt < 0) return null;
    const headers = normalized.slice(0, splitAt);
    const disposition = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i);
    if (!disposition) return null;
    const name = disposition[1].match(/name="([^"]+)"/i);
    const filename = disposition[1].match(/filename="([^"]*)"/i);
    return {
      name: name ? name[1] : '',
      filename: filename ? filename[1] : '',
      content: normalized.slice(splitAt + 4).replace(/\r\n$/, '')
    };
  }).filter(Boolean);
}

function sanitizeFileSegment(value, fallback) {
  const clean = String(value || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+|\.+$/g, '').trim();
  return clean.slice(0, 100) || fallback;
}

async function testEmployee(runtime, employeeId, input) {
  const employee = getEmployee(runtime.db, employeeId);
  if (!employee) throw getError(runtime.ctx, 404, '员工不存在');
  const params = normalizeTestParams(input);
  if (employee.employee_type === 'api') return testApiEmployee(employee, params);
  return testLlmEmployee(runtime, employee, params);
}

function normalizeTestParams(input) {
  if (typeof input === 'string') return { query: asText(input, 10000) };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const normalized = {};
  Object.keys(input).slice(0, 40).forEach(function (key) {
    normalized[asText(key, 80)] = asText(input[key], 3000);
  });
  return normalized;
}

async function testLlmEmployee(runtime, employee, params) {
  let engine = employee.model_id ? getEngine(runtime.db, employee.model_id) : null;
  if (!engine || engine.status !== 'active') {
    engine = runtime.db.prepare("SELECT * FROM llm_engines WHERE status = 'active' AND is_default = 1 LIMIT 1").get()
      || runtime.db.prepare("SELECT * FROM llm_engines WHERE status = 'active' ORDER BY id LIMIT 1").get();
  }
  if (!engine) throw getError(runtime.ctx, 422, '没有可用的模型引擎');
  const paramText = Object.entries(params).filter(function (item) { return item[1]; })
    .map(function (item) { return item[0] + ': ' + item[1]; }).join('\n') || '请提供你的专业分析';
  const systemPrompt = employee.system_prompt || engine.system_prompt || DEFAULT_SYSTEM_PROMPT;
  const userPrompt = '请根据以下查询提供详细信息：\n' + paramText;
  const request = {
    systemPrompt: systemPrompt,
    system_prompt: systemPrompt,
    userPrompt: userPrompt,
    user_prompt: userPrompt,
    model: engine.model_name,
    provider: engine.name,
    temperature: Number(engine.temperature),
    maxTokens: Number(engine.max_tokens),
    max_tokens: Number(engine.max_tokens)
  };
  let rawText = '';
  let mock = !engine.api_key || !engine.api_base;
  let error = false;
  try {
    rawText = await streamEngineReply(runtime, engine, userPrompt, { systemPrompt: systemPrompt });
  } catch (exception) {
    rawText = 'API 调用失败：' + truncate(exception && exception.message, 500);
    error = true;
  }
  const response = {
    rawText: rawText,
    raw_text: rawText,
    tokens: mock ? 0 : approximateTokens(rawText),
    mock: mock,
    error: error
  };
  return {
    employee: { id: employee.id, name: employee.name, type: 'llm', employeeType: 'llm' },
    request: request,
    response: response
  };
}

async function testApiEmployee(employee, params) {
  const prepared = prepareEmployeeApiRequest(employee, params);
  const safeRequest = {
    url: prepared.url,
    method: prepared.method,
    headers: redact(prepared.headers),
    params: redact(prepared.params)
  };
  try {
    if (!isAllowedRemoteUrl(prepared.url)) {
      throw new Error('演示环境禁止访问本地或非 HTTP 地址');
    }
    const options = {
      method: prepared.method,
      headers: prepared.headers
    };
    if (prepared.method === 'POST') {
      options.headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers);
      options.body = JSON.stringify(prepared.params);
    } else {
      const url = new URL(prepared.url);
      Object.entries(prepared.params).forEach(function (entry) {
        if (entry[1] !== undefined && entry[1] !== null) url.searchParams.set(entry[0], String(entry[1]));
      });
      prepared.url = url.toString();
      safeRequest.url = prepared.url;
    }
    const response = await safeFetch(prepared.url, options, 20000);
    const rawBody = truncate(await response.text(), 5000);
    return {
      employee: { id: employee.id, name: employee.name, type: 'api', employeeType: 'api' },
      request: safeRequest,
      response: {
        statusCode: response.status,
        status_code: response.status,
        rawBody: rawBody,
        raw_body: rawBody,
        mock: false
      }
    };
  } catch (error) {
    const rawBody = '本地模拟响应：' + buildApiMockResponse(employee, params) + '\n\n请求未完成：' + truncate(error && error.message, 260);
    return {
      employee: { id: employee.id, name: employee.name, type: 'api', employeeType: 'api' },
      request: safeRequest,
      response: {
        statusCode: 0,
        status_code: 0,
        rawBody: rawBody,
        raw_body: rawBody,
        mock: true,
        error: true
      }
    };
  }
}

function prepareEmployeeApiRequest(employee, params) {
  const values = Object.assign({}, params);
  const query = asText(values.query || values.keyword || values.city || '', 400);
  const city = extractCity(query || '北京');
  values.city = values.city || city;
  values.keyword = values.keyword || query;
  const applyValues = function (value) {
    if (typeof value !== 'string') return value;
    return value.replace(/\{([a-zA-Z0-9_-]+)\}/g, function (_all, key) {
      return values[key] === undefined || values[key] === null ? '' : encodeURIComponent(String(values[key]));
    });
  };
  const headers = jsonObject(employee.api_headers, {});
  const rawParams = jsonObject(employee.api_params, {});
  const paramsOut = {};
  Object.keys(rawParams).forEach(function (key) { paramsOut[key] = applyValues(rawParams[key]); });
  return {
    url: applyValues(employee.api_url || ''),
    method: (employee.api_method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET',
    headers: Object.keys(headers).reduce(function (acc, key) {
      acc[key] = applyValues(headers[key]);
      return acc;
    }, {}),
    params: paramsOut
  };
}

function extractCity(text) {
  const cities = ['北京', '上海', '广州', '深圳', '成都', '杭州', '武汉', '南京', '西安', '重庆', '天津', '苏州', '长沙', '郑州', '青岛', '厦门', '香港', '澳门', 'Tokyo', 'London', 'New York', 'Paris', 'Berlin', 'Sydney'];
  const source = String(text || '');
  const known = cities.find(function (city) { return source.includes(city); });
  if (known) return known;
  const matched = source.match(/([\u4e00-\u9fa5]{2,8})市/);
  return matched ? matched[1] : '北京';
}

function buildApiMockResponse(employee, params) {
  if ((employee.api_url || '').includes('wttr.in') || employee.name.includes('天气')) {
    const city = extractCity(params.city || params.query || '');
    return city + '：晴间多云，温度 24°C，湿度 56%，东南风 3 级（本地模拟，非实时数据）';
  }
  return '已根据请求参数生成模拟 API 结果：' + JSON.stringify(redact(params));
}

function registerOutlookRoutes(app, runtime, admin) {
  const db = runtime.db;
  const ctx = runtime.ctx;
  const sourcePaths = [
    '/api/admin/advanced/outlook/sources',
    '/api/admin/outlook/sources',
    '/admin/api/outlook/sources',
    '/api/admin/advanced/sources'
  ];
  const sourceItemPaths = sourcePaths.map(function (path) { return path + '/:id'; });
  const collectPaths = [
    '/api/admin/advanced/outlook/collect',
    '/api/admin/outlook/collect',
    '/admin/api/outlook/collect',
    '/admin/api/outlook-collect'
  ];
  const savePaths = [
    '/api/admin/advanced/outlook/save',
    '/api/admin/outlook/save',
    '/admin/api/outlook/save'
  ];

  registerMany(app, 'get', sourcePaths, admin(function (req, res) {
    const paging = pageInfo(req.query, 20, 100);
    const keyword = asText(pick(req.query, 'keyword', 'q', 'search'), 120);
    const activeOnly = String(pick(req.query, 'activeOnly', 'active_only') || '') === '1';
    const clauses = [];
    const params = [];
    if (keyword) {
      clauses.push("(name LIKE ? ESCAPE '\\\\' OR description LIKE ? ESCAPE '\\\\')");
      const needle = '%' + escapeLike(keyword) + '%';
      params.push(needle, needle);
    }
    if (activeOnly) clauses.push("status = 'active'");
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    const countSql = 'SELECT COUNT(*) AS count FROM outlook_sources' + where;
    const total = db.prepare(countSql).get.apply(db.prepare(countSql), params).count;
    const sql = 'SELECT * FROM outlook_sources' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?';
    const items = db.prepare(sql).all.apply(db.prepare(sql), params.concat([paging.pageSize, paging.offset])).map(safeSource);
    ok(res, { items: items, data: items, sources: items, count: Number(total || 0), pagination: paginationPayload(paging.page, paging.pageSize, Number(total || 0)) });
  }, false));
  registerMany(app, 'get', sourceItemPaths, admin(function (req, res) {
    const item = getSource(db, requireId(req.params.id, ctx, '瞭望源 ID'));
    if (!item) throw getError(ctx, 404, '瞭望源不存在');
    const safe = safeSource(item);
    ok(res, { item: safe, data: safe, source: safe });
  }, false));
  registerMany(app, 'post', sourcePaths, admin(function (req, res) {
    const body = req.body || {};
    const action = asText(pick(body, 'action', 'operation'), 40).toLowerCase();
    if (action === 'delete' || action === 'remove') {
      return deleteOutlookSource(db, ctx, requireId(pick(body, 'id', 'sourceId', 'source_id'), ctx, '瞭望源 ID'), res);
    }
    if (action === 'toggle' || action === 'status') {
      return updateOutlookSourceStatus(db, ctx, requireId(pick(body, 'id', 'sourceId', 'source_id'), ctx, '瞭望源 ID'), pick(body, 'status', 'enabled'), res);
    }
    const id = positiveId(pick(body, 'id', 'sourceId', 'source_id'));
    return saveOutlookSource(db, ctx, body, (action === 'edit' || action === 'update' || id) ? id : null, res);
  }, true));
  registerMany(app, 'patch', sourceItemPaths, admin(function (req, res) {
    return saveOutlookSource(db, ctx, req.body || {}, requireId(req.params.id, ctx, '瞭望源 ID'), res);
  }, true));
  registerMany(app, 'delete', sourceItemPaths, admin(function (req, res) {
    return deleteOutlookSource(db, ctx, requireId(req.params.id, ctx, '瞭望源 ID'), res);
  }, true));

  registerMany(app, 'post', collectPaths, admin(function (req, res) {
    const body = req.body || {};
    const action = asText(pick(body, 'action', 'operation'), 40).toLowerCase();
    if (action === 'batch_save' || action === 'save') {
      return saveOutlookResults(db, ctx, body, res);
    }
    return collectOutlook(runtime, body).then(function (result) {
      ok(res, { data: result, result: result, items: result.items, count: result.items.length });
    });
  }, true));
  registerMany(app, 'post', savePaths, admin(function (req, res) {
    return saveOutlookResults(db, ctx, req.body || {}, res);
  }, true));
}

function normalizeSourceInput(body, existing, context) {
  const name = asText(pick(body, 'name'), 120) || (existing && existing.name) || '';
  const urlTemplate = asText(pick(body, 'urlTemplate', 'url_template', 'url'), 2000) || (existing && existing.url_template) || '';
  if (!name) throw getError(context, 422, '瞭望源名称不能为空');
  if (!urlTemplate) throw getError(context, 422, 'URL 模板不能为空');
  if (!isAllowedRemoteUrl(urlTemplate.replace(/\{[a-zA-Z0-9_-]+\}/g, 'example'))) throw getError(context, 422, 'URL 模板必须是可访问的公网 HTTP(S) 地址');
  const method = (asText(pick(body, 'method'), 10) || (existing && existing.method) || 'GET').toUpperCase();
  if (!['GET', 'POST'].includes(method)) throw getError(context, 422, '请求方法仅支持 GET 或 POST');
  const headersRaw = pick(body, 'headers');
  return {
    name: name,
    description: asText(pick(body, 'description'), 2000) || (existing && existing.description) || '',
    urlTemplate: urlTemplate,
    method: method,
    headers: restoreMaskedSecrets(
      strictObject(headersRaw === undefined ? (existing && existing.headers) : headersRaw, 'Headers', context),
      jsonObject(existing && existing.headers, {})
    ),
    status: normalizeStatus(pick(body, 'status', 'enabled'), existing ? existing.status : 'active')
  };
}

function saveOutlookSource(db, context, body, id, res) {
  const existing = id ? getSource(db, id) : null;
  if (id && !existing) throw getError(context, 404, '瞭望源不存在');
  const input = normalizeSourceInput(body, existing, context);
  if (!input.status) throw getError(context, 422, '状态值无效');
  const duplicate = id
    ? db.prepare('SELECT id FROM outlook_sources WHERE name = ? COLLATE NOCASE AND id <> ?').get(input.name, id)
    : db.prepare('SELECT id FROM outlook_sources WHERE name = ? COLLATE NOCASE').get(input.name);
  if (duplicate) throw getError(context, 409, '瞭望源名称已存在');
  if (id) {
    db.prepare([
      'UPDATE outlook_sources SET name = ?, description = ?, url_template = ?, method = ?, headers = ?, status = ?,',
      'updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ].join(' ')).run(input.name, input.description, input.urlTemplate, input.method, stableJson(input.headers), input.status, id);
    const item = safeSource(getSource(db, id));
    return ok(res, { message: '瞭望源已更新', msg: '瞭望源已更新', id: id, item: item, data: item });
  }
  const result = db.prepare([
    'INSERT INTO outlook_sources (name, description, url_template, method, headers, status)',
    'VALUES (?, ?, ?, ?, ?, ?)'
  ].join(' ')).run(input.name, input.description, input.urlTemplate, input.method, stableJson(input.headers), input.status);
  const createdId = Number(result.lastInsertRowid);
  const item = safeSource(getSource(db, createdId));
  return res.status(201).json({ success: true, code: 0, message: '瞭望源已创建', msg: '瞭望源已创建', id: createdId, item: item, data: item });
}

function updateOutlookSourceStatus(db, context, id, requested, res) {
  const source = getSource(db, id);
  if (!source) throw getError(context, 404, '瞭望源不存在');
  const status = normalizeStatus(requested, source.status);
  if (!status) throw getError(context, 422, '状态值无效');
  db.prepare('UPDATE outlook_sources SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, id);
  const item = safeSource(getSource(db, id));
  return ok(res, { message: '瞭望源状态已更新', msg: '瞭望源状态已更新', item: item, data: item });
}

function deleteOutlookSource(db, context, id, res) {
  const source = getSource(db, id);
  if (!source) throw getError(context, 404, '瞭望源不存在');
  db.prepare('DELETE FROM outlook_sources WHERE id = ?').run(id);
  return ok(res, { message: '瞭望源已删除', msg: '瞭望源已删除' });
}

async function collectOutlook(runtime, body) {
  const keyword = asText(pick(body, 'keyword', 'q', 'query'), 300);
  if (!keyword) throw getError(runtime.ctx, 422, '请输入搜索关键词');
  const rawIds = pick(body, 'sourceIds', 'source_ids', 'sources');
  const sourceIds = Array.isArray(rawIds) ? rawIds.map(positiveId).filter(Boolean) : (positiveId(rawIds) ? [positiveId(rawIds)] : []);
  if (!sourceIds.length) throw getError(runtime.ctx, 422, '请选择至少一个瞭望源');
  if (sourceIds.length > 12) throw getError(runtime.ctx, 422, '一次最多选择 12 个瞭望源');
  const page = boundedInteger(pick(body, 'page'), 1, 1, 1000);
  const pageSize = boundedInteger(pick(body, 'pageSize', 'page_size', 'limit'), 12, 1, 30);
  const placeholders = sourceIds.map(function () { return '?'; }).join(',');
  const query = "SELECT * FROM outlook_sources WHERE status = 'active' AND id IN (" + placeholders + ')';
  const sources = runtime.db.prepare(query).all.apply(runtime.db.prepare(query), sourceIds);
  if (!sources.length) throw getError(runtime.ctx, 422, '没有可用的瞭望源');
  const settled = await Promise.all(sources.map(function (source) {
    return fetchOutlookSource(runtime, source, keyword, page, pageSize);
  }));
  const items = settled.flat().slice(0, pageSize).map(function (item) { return persistOutlookItem(runtime.db, item); });
  return {
    keyword: keyword,
    page: page,
    pageSize: pageSize,
    page_size: pageSize,
    items: items,
    total: items.length,
    sourceCount: sources.length,
    source_count: sources.length
  };
}

async function fetchOutlookSource(runtime, source, keyword, page, pageSize) {
  const template = source.url_template || '';
  const url = template.replace(/\{keyword\}/g, encodeURIComponent(keyword)).replace(/\{page\}/g, String(page));
  try {
    if (!isAllowedRemoteUrl(url)) throw new Error('演示环境未启用该远程地址');
    const response = await safeFetch(url, {
      method: source.method || 'GET',
      headers: jsonObject(source.headers, {})
    }, 12000);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const content = await response.text();
    const parsed = parseOutlookPayload(content, source, keyword, pageSize);
    if (parsed.length) return parsed;
    throw new Error('未解析到内容');
  } catch (_) {
    return buildMockOutlookItems(source, keyword, pageSize);
  }
}

function parseOutlookPayload(content, source, keyword, limit) {
  const text = String(content || '');
  const results = [];
  const itemMatches = text.match(/<item[\s\S]*?<\/item>/gi) || [];
  itemMatches.slice(0, limit).forEach(function (block, index) {
    const title = decodeHtml(extractXmlTag(block, 'title')) || keyword + ' 资讯 ' + (index + 1);
    const url = decodeHtml(extractXmlTag(block, 'link')) || '';
    const summary = stripHtml(decodeHtml(extractXmlTag(block, 'description') || extractXmlTag(block, 'content:encoded'))).slice(0, 1000);
    const published = decodeHtml(extractXmlTag(block, 'pubDate') || extractXmlTag(block, 'published'));
    results.push(makeOutlookItem(source, keyword, title, url, summary, published, { parser: 'rss' }));
  });
  if (results.length) return results;

  const anchors = Array.from(text.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi));
  anchors.slice(0, limit).forEach(function (match, index) {
    const title = stripHtml(match[2]).replace(/\s+/g, ' ').trim();
    if (title.length < 6) return;
    const url = decodeHtml(match[1]);
    results.push(makeOutlookItem(source, keyword, title, url, '', '', { parser: 'html', index: index }));
  });
  return results;
}

function makeOutlookItem(source, keyword, title, url, summary, publishedAt, raw) {
  return {
    sourceId: source.id,
    source_id: source.id,
    title: asText(title, 500),
    url: asText(url, 2000),
    source: source.name,
    sourceName: source.name,
    source_name: source.name,
    time: asText(publishedAt, 120),
    publishedAt: asText(publishedAt, 120),
    published_at: asText(publishedAt, 120),
    brief: asText(summary, 2000),
    summary: asText(summary, 2000),
    keyword: keyword,
    rawData: raw || {},
    raw_data: raw || {}
  };
}

function buildMockOutlookItems(source, keyword, limit) {
  const suffixes = [
    '政策与行业动态速览',
    '市场变化与重点事件跟踪',
    '相关企业最新公开信息',
    '专家观点与数据解读',
    '风险提示和后续观察方向',
    '热点话题讨论摘要'
  ];
  return suffixes.slice(0, Math.min(limit, suffixes.length)).map(function (suffix, index) {
    const title = keyword + '：' + suffix;
    const brief = '这是来自「' + source.name + '」的本地演示采集结果，用于在未配置外部网络时展示瞭望、入库和深度采集流程。';
    return makeOutlookItem(source, keyword, title, '', brief, new Date(Date.now() - index * 3600000).toISOString(), { mock: true, rank: index + 1 });
  });
}

function persistOutlookItem(db, item) {
  const url = item.url || 'mock://' + item.sourceId + '/' + encodeURIComponent(item.keyword + '/' + item.title);
  db.prepare([
    'INSERT INTO outlook_items (source_id, title, url, source, source_name, published_at, summary, keyword, raw_data)',
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    'ON CONFLICT(source_id, url) DO UPDATE SET title = excluded.title, source = excluded.source, source_name = excluded.source_name,',
    'published_at = excluded.published_at, summary = excluded.summary, keyword = excluded.keyword, raw_data = excluded.raw_data, updated_at = CURRENT_TIMESTAMP'
  ].join(' ')).run(item.sourceId || null, item.title, url, item.source, item.sourceName, item.publishedAt || item.time || '', item.summary || item.brief || '', item.keyword, stableJson(item.rawData || {}));
  const stored = db.prepare('SELECT * FROM outlook_items WHERE source_id IS ? AND url = ?').get(item.sourceId || null, url);
  return {
    id: stored.id,
    outlookItemId: stored.id,
    outlook_item_id: stored.id,
    sourceId: stored.source_id,
    source_id: stored.source_id,
    title: stored.title,
    url: stored.url.startsWith('mock://') ? '' : stored.url,
    source: stored.source,
    sourceName: stored.source_name,
    source_name: stored.source_name,
    time: stored.published_at,
    publishedAt: stored.published_at,
    published_at: stored.published_at,
    brief: stored.summary,
    summary: stored.summary,
    keyword: stored.keyword,
    rawData: jsonObject(stored.raw_data, {}),
    raw_data: jsonObject(stored.raw_data, {})
  };
}

function extractXmlTag(xml, tag) {
  const escaped = String(tag).replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');
  const match = String(xml).match(new RegExp('<' + escaped + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + escaped + '>', 'i'));
  return match ? match[1].replace(/^<!\[CDATA\[|\]\]>$/g, '') : '';
}

function stripHtml(text) {
  return String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function decodeHtml(text) {
  return String(text || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, function (_all, code) { return String.fromCodePoint(Number(code)); });
}

function saveOutlookResults(db, context, body, res) {
  const rawItems = pick(body, 'items', 'data', 'results');
  const items = Array.isArray(rawItems) ? rawItems : [];
  const keyword = asText(pick(body, 'keyword', 'q', 'query'), 300);
  if (!items.length) throw getError(context, 422, '没有可保存的数据');
  if (!keyword) throw getError(context, 422, '关键词不能为空');
  let count = 0;
  const ids = [];
  transaction(db, function () {
    const insert = db.prepare([
      'INSERT INTO content_warehouse (outlook_item_id, title, url, source, source_name, time, brief, keyword)',
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ].join(' '));
    items.slice(0, 100).forEach(function (raw) {
      const outlookItemId = positiveId(pick(raw, 'outlookItemId', 'outlook_item_id')) || null;
      let original = null;
      if (outlookItemId) original = db.prepare('SELECT * FROM outlook_items WHERE id = ?').get(outlookItemId);
      const title = asText(pick(raw, 'title'), 500) || (original && original.title) || '';
      if (!title) return;
      const result = insert.run(
        outlookItemId,
        title,
        asText(pick(raw, 'url'), 2000) || (original && original.url) || '',
        asText(pick(raw, 'source'), 200) || (original && original.source) || '',
        asText(pick(raw, 'sourceName', 'source_name'), 200) || (original && original.source_name) || '',
        asText(pick(raw, 'time', 'publishedAt', 'published_at'), 120) || (original && original.published_at) || '',
        asText(pick(raw, 'brief', 'summary'), 4000) || (original && original.summary) || '',
        keyword
      );
      ids.push(Number(result.lastInsertRowid));
      count += 1;
    });
  });
  return ok(res, { message: '成功保存 ' + count + ' 条数据', msg: '成功保存 ' + count + ' 条数据', count: count, ids: ids });
}

function registerWarehouseRoutes(app, runtime, admin) {
  const db = runtime.db;
  const ctx = runtime.ctx;
  const paths = [
    '/api/admin/advanced/warehouse',
    '/api/admin/content-warehouse',
    '/api/admin/content_warehouse',
    '/api/admin/data/warehouse',
    '/admin/api/data/warehouse'
  ];
  const itemPaths = paths.map(function (path) { return path + '/:id'; });
  registerMany(app, 'get', paths, admin(function (req, res) {
    const paging = pageInfo(req.query, 20, 100);
    const keyword = asText(pick(req.query, 'keyword', 'q', 'search'), 300);
    const clauses = [];
    const params = [];
    if (keyword) {
      const needle = '%' + escapeLike(keyword) + '%';
      clauses.push("(title LIKE ? ESCAPE '\\\\' OR keyword LIKE ? ESCAPE '\\\\' OR source_name LIKE ? ESCAPE '\\\\')");
      params.push(needle, needle, needle);
    }
    const deep = pick(req.query, 'deepCollected', 'deep_collected');
    if (deep !== undefined && deep !== '') {
      const bit = normalizeBoolean(deep);
      if (bit === null) throw getError(ctx, 422, '深度采集筛选值无效');
      clauses.push('deep_collected = ?');
      params.push(bit ? 1 : 0);
    }
    const where = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    const countSql = 'SELECT COUNT(*) AS count FROM content_warehouse' + where;
    const total = db.prepare(countSql).get.apply(db.prepare(countSql), params).count;
    const sql = 'SELECT * FROM content_warehouse' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?';
    const items = db.prepare(sql).all.apply(db.prepare(sql), params.concat([paging.pageSize, paging.offset])).map(safeWarehouseItem);
    ok(res, { items: items, data: items, count: Number(total || 0), pagination: paginationPayload(paging.page, paging.pageSize, Number(total || 0)) });
  }, false));
  registerMany(app, 'get', itemPaths, admin(function (req, res) {
    const raw = getWarehouseItem(db, requireId(req.params.id, ctx, '数据 ID'));
    if (!raw) throw getError(ctx, 404, '数据不存在');
    const latest = db.prepare("SELECT * FROM deep_collect_tasks WHERE warehouse_item_id = ? ORDER BY id DESC LIMIT 1").get(raw.id);
    const item = safeWarehouseItem(raw);
    ok(res, { item: item, data: item, latestTask: safeTask(latest), latest_task: safeTask(latest) });
  }, false));
  registerMany(app, 'post', paths, admin(function (req, res) {
    const body = req.body || {};
    const action = asText(pick(body, 'action', 'operation'), 40).toLowerCase();
    if (action === 'batch_save' || action === 'save') return saveOutlookResults(db, ctx, body, res);
    if (action === 'delete' || action === 'remove') return deleteWarehouseItem(db, ctx, requireId(pick(body, 'id', 'warehouseItemId', 'warehouse_item_id'), ctx, '数据 ID'), res);
    if (action === 'view' || action === 'get') {
      const raw = getWarehouseItem(db, requireId(pick(body, 'id', 'warehouseItemId', 'warehouse_item_id'), ctx, '数据 ID'));
      if (!raw) throw getError(ctx, 404, '数据不存在');
      const item = safeWarehouseItem(raw);
      return ok(res, { item: item, data: item });
    }
    if (!action || action === 'add' || action === 'create') return createWarehouseItem(db, ctx, body, res);
    throw getError(ctx, 422, '未知操作');
  }, true));
  registerMany(app, 'patch', itemPaths, admin(function (req, res) {
    return updateWarehouseItem(db, ctx, requireId(req.params.id, ctx, '数据 ID'), req.body || {}, res);
  }, true));
  registerMany(app, 'delete', itemPaths, admin(function (req, res) {
    return deleteWarehouseItem(db, ctx, requireId(req.params.id, ctx, '数据 ID'), res);
  }, true));

  const visualPaths = ['/api/admin/advanced/visual-data', '/api/admin/visual-data'];
  registerMany(app, 'get', visualPaths, admin(function (_req, res) {
    const total = Number(db.prepare('SELECT COUNT(*) AS count FROM content_warehouse').get().count || 0);
    const deep = Number(db.prepare('SELECT COUNT(*) AS count FROM content_warehouse WHERE deep_collected = 1').get().count || 0);
    const bySource = db.prepare([
      "SELECT COALESCE(NULLIF(source_name, ''), '未标注来源') AS name, COUNT(*) AS value",
      'FROM content_warehouse GROUP BY source_name ORDER BY value DESC, name LIMIT 8'
    ].join(' ')).all();
    const recent = db.prepare([
      "SELECT substr(created_at, 1, 10) AS date, COUNT(*) AS value",
      'FROM content_warehouse GROUP BY substr(created_at, 1, 10) ORDER BY date DESC LIMIT 14'
    ].join(' ')).all().reverse();
    ok(res, {
      data: {
        total: total,
        deepCollected: deep,
        deep_collected: deep,
        sourceDistribution: bySource,
        source_distribution: bySource,
        trend: recent
      }
    });
  }, false));
  const sentimentPaths = ['/api/admin/advanced/sentiment-data', '/api/admin/sentiment-data'];
  registerMany(app, 'get', sentimentPaths, admin(function (_req, res) {
    const rows = db.prepare('SELECT title, brief, keyword FROM content_warehouse ORDER BY id DESC LIMIT 200').all();
    const buckets = { positive: 0, neutral: 0, negative: 0 };
    rows.forEach(function (row) {
      buckets[classifySentiment([row.title, row.brief, row.keyword].join(' ')).sentiment] += 1;
    });
    const data = [
      { name: '正向', value: buckets.positive },
      { name: '中性', value: buckets.neutral },
      { name: '负向', value: buckets.negative }
    ];
    ok(res, { data: { total: rows.length, sentiment: data, items: data } });
  }, false));
}

function normalizeBoolean(value) {
  if (value === true || value === 1 || value === '1' || value === 'true') return true;
  if (value === false || value === 0 || value === '0' || value === 'false') return false;
  return null;
}

function createWarehouseItem(db, context, body, res) {
  const title = asText(pick(body, 'title'), 500);
  const keyword = asText(pick(body, 'keyword', 'q'), 300);
  if (!title || !keyword) throw getError(context, 422, '标题和关键词不能为空');
  const result = db.prepare([
    'INSERT INTO content_warehouse (outlook_item_id, title, url, source, source_name, time, brief, keyword)',
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ].join(' ')).run(
    positiveId(pick(body, 'outlookItemId', 'outlook_item_id')) || null,
    title,
    asText(pick(body, 'url'), 2000),
    asText(pick(body, 'source'), 200),
    asText(pick(body, 'sourceName', 'source_name'), 200),
    asText(pick(body, 'time'), 120),
    asText(pick(body, 'brief', 'summary'), 4000),
    keyword
  );
  const id = Number(result.lastInsertRowid);
  const item = safeWarehouseItem(getWarehouseItem(db, id));
  return res.status(201).json({ success: true, code: 0, message: '数据已入库', msg: '数据已入库', id: id, item: item, data: item });
}

function updateWarehouseItem(db, context, id, body, res) {
  const existing = getWarehouseItem(db, id);
  if (!existing) throw getError(context, 404, '数据不存在');
  const title = asText(pick(body, 'title'), 500) || existing.title;
  const keyword = asText(pick(body, 'keyword', 'q'), 300) || existing.keyword;
  db.prepare([
    'UPDATE content_warehouse SET title = ?, url = ?, source = ?, source_name = ?, time = ?, brief = ?, keyword = ?,',
    'updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ].join(' ')).run(
    title,
    pick(body, 'url') === undefined ? existing.url : asText(body.url, 2000),
    pick(body, 'source') === undefined ? existing.source : asText(body.source, 200),
    pick(body, 'sourceName', 'source_name') === undefined ? existing.source_name : asText(pick(body, 'sourceName', 'source_name'), 200),
    pick(body, 'time') === undefined ? existing.time : asText(body.time, 120),
    pick(body, 'brief', 'summary') === undefined ? existing.brief : asText(pick(body, 'brief', 'summary'), 4000),
    keyword,
    id
  );
  const item = safeWarehouseItem(getWarehouseItem(db, id));
  return ok(res, { message: '数据已更新', msg: '数据已更新', item: item, data: item });
}

function deleteWarehouseItem(db, context, id, res) {
  const existing = getWarehouseItem(db, id);
  if (!existing) throw getError(context, 404, '数据不存在');
  db.prepare('DELETE FROM content_warehouse WHERE id = ?').run(id);
  return ok(res, { message: '数据已删除', msg: '数据已删除' });
}

function registerDeepCollectRoutes(app, runtime, admin) {
  const db = runtime.db;
  const ctx = runtime.ctx;
  const paths = [
    '/api/admin/advanced/deep-collect',
    '/api/admin/deep-collect',
    '/admin/api/deep-collect'
  ];
  const itemPaths = paths.map(function (path) { return path + '/:taskId'; });
  const streamPaths = [
    '/api/admin/advanced/deep-collect/stream',
    '/api/admin/deep-collect/stream',
    '/admin/api/deep-collect/stream'
  ];
  const employeesPaths = [
    '/api/admin/advanced/deep-collect/employees',
    '/api/admin/deep-collect/employees',
    '/admin/api/deep-collect/employees'
  ];

  registerMany(app, 'get', paths, admin(function (req, res) {
    const taskId = positiveId(pick(req.query, 'taskId', 'task_id', 'id'));
    if (taskId) {
      const task = getTask(db, taskId);
      if (!task) throw getError(ctx, 404, '采集任务不存在');
      return ok(res, { item: safeTask(task), data: safeTask(task), task: safeTask(task) });
    }
    const warehouseId = positiveId(pick(req.query, 'warehouseItemId', 'warehouse_item_id', 'dwId', 'dw_id'));
    const paging = pageInfo(req.query, 20, 100);
    const params = [];
    let where = '';
    if (warehouseId) {
      where = ' WHERE warehouse_item_id = ?';
      params.push(warehouseId);
    }
    const countSql = 'SELECT COUNT(*) AS count FROM deep_collect_tasks' + where;
    const total = db.prepare(countSql).get.apply(db.prepare(countSql), params).count;
    const sql = 'SELECT * FROM deep_collect_tasks' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?';
    const items = db.prepare(sql).all.apply(db.prepare(sql), params.concat([paging.pageSize, paging.offset])).map(safeTask);
    return ok(res, { items: items, data: items, tasks: items, count: Number(total || 0), pagination: paginationPayload(paging.page, paging.pageSize, Number(total || 0)) });
  }, false));
  // Register this literal path before /:taskId so Express does not interpret
  // "employees" as a numeric task identifier.
  registerMany(app, 'get', employeesPaths, admin(function (_req, res) {
    const rows = db.prepare([
      'SELECT e.*, m.name AS model_engine_name, m.model_name',
      "FROM digital_employees e LEFT JOIN llm_engines m ON m.id = e.model_id WHERE e.status = 'active' ORDER BY e.id ASC"
    ].join(' ')).all();
    const items = rows.map(safeEmployee);
    ok(res, { items: items, data: items, employees: items, count: items.length });
  }, false));
  registerMany(app, 'get', streamPaths, admin(function (req, res) {
    const id = requireId(pick(req.query, 'taskId', 'task_id', 'id'), ctx, '任务 ID');
    if (!getTask(db, id)) throw getError(ctx, 404, '采集任务不存在');
    return streamDeepTask(req, res, runtime, id);
  }, false));
  registerMany(app, 'get', itemPaths, admin(function (req, res) {
    const task = getTask(db, requireId(req.params.taskId, ctx, '任务 ID'));
    if (!task) throw getError(ctx, 404, '采集任务不存在');
    const safe = safeTask(task);
    ok(res, { item: safe, data: safe, task: safe });
  }, false));
  registerMany(app, 'post', paths, admin(function (req, res) {
    const body = req.body || {};
    const action = asText(pick(body, 'action', 'operation'), 40).toLowerCase();
    if (action === 'get' || action === 'status' || action === 'view') {
      const id = requireId(pick(body, 'taskId', 'task_id', 'id'), ctx, '任务 ID');
      const task = getTask(db, id);
      if (!task) throw getError(ctx, 404, '采集任务不存在');
      return ok(res, { item: safeTask(task), data: safeTask(task), task: safeTask(task) });
    }
    const tasks = startDeepCollectTasks(runtime, body);
    const taskIds = tasks.map(function (task) { return task.id; });
    return res.status(202).json({
      success: true,
      code: 0,
      message: '深度采集任务已启动',
      msg: '深度采集任务已启动',
      taskId: tasks[0].id,
      task_id: tasks[0].id,
      taskIds: taskIds,
      task_ids: taskIds,
      ids: taskIds,
      tasks: tasks,
      data: tasks
    });
  }, true));
  registerMany(app, 'post', streamPaths, admin(function (req, res) {
    const tasks = startDeepCollectTasks(runtime, req.body || {});
    return streamDeepTask(req, res, runtime, tasks[0].id);
  }, true));
}

function startDeepCollectTasks(runtime, body) {
  const ids = deepWarehouseIds(body);
  if (!ids.length) throw getError(runtime.ctx, 422, '请选择需要深度采集的数据');
  if (ids.length > 30) throw getError(runtime.ctx, 422, '一次最多采集 30 条数据');
  const employeeId = positiveId(pick(body, 'employeeId', 'employee_id'));
  let employee = employeeId ? getEmployee(runtime.db, employeeId) : null;
  if (employeeId && (!employee || employee.status !== 'active')) throw getError(runtime.ctx, 422, '所选员工不可用');
  if (!employee) {
    employee = runtime.db.prepare("SELECT * FROM digital_employees WHERE status = 'active' AND name = '数据采集专员' LIMIT 1").get()
      || runtime.db.prepare("SELECT * FROM digital_employees WHERE status = 'active' AND employee_type = 'llm' ORDER BY id LIMIT 1").get()
      || runtime.db.prepare("SELECT * FROM digital_employees WHERE status = 'active' ORDER BY id LIMIT 1").get();
  }
  const created = [];
  transaction(runtime.db, function () {
    const insert = runtime.db.prepare([
      'INSERT INTO deep_collect_tasks (warehouse_item_id, employee_id, employee_name, status, progress, steps_log, result_data)',
      "VALUES (?, ?, ?, 'pending', 0, '[]', '{}')"
    ].join(' '));
    ids.forEach(function (warehouseId) {
      const item = getWarehouseItem(runtime.db, warehouseId);
      if (!item) throw getError(runtime.ctx, 404, '数据不存在：' + warehouseId);
      const result = insert.run(warehouseId, employee ? employee.id : null, employee ? employee.name : '');
      created.push(safeTask(getTask(runtime.db, Number(result.lastInsertRowid))));
    });
  });
  created.forEach(function (task) {
    scheduleDeepTask(runtime, task.id);
  });
  return created;
}

function deepWarehouseIds(body) {
  const candidate = pick(body, 'warehouseItemIds', 'warehouse_item_ids', 'dwIds', 'dw_ids', 'ids', 'items');
  if (Array.isArray(candidate)) {
    return Array.from(new Set(candidate.map(function (item) {
      if (item && typeof item === 'object') return positiveId(pick(item, 'id', 'warehouseItemId', 'warehouse_item_id', 'dwId', 'dw_id'));
      return positiveId(item);
    }).filter(Boolean)));
  }
  const one = positiveId(pick(body, 'warehouseItemId', 'warehouse_item_id', 'dwId', 'dw_id', 'id'));
  return one ? [one] : [];
}

function scheduleDeepTask(runtime, taskId) {
  if (runtime.backgroundTasks.has(taskId)) return;
  const job = setTimeout(function () {
    runDeepCollectTask(runtime, taskId).catch(function (error) {
      const task = getTask(runtime.db, taskId);
      if (task) {
        updateDeepTask(runtime.db, taskId, 'failed', task.progress || 0, task.steps_log, task.result_data, truncate(error && error.message, 800), {
          stage: 'failed',
          message: '任务异常：' + truncate(error && error.message, 300)
        });
      }
    }).finally(function () {
      runtime.backgroundTasks.delete(taskId);
    });
  }, 15);
  runtime.backgroundTasks.set(taskId, job);
}

async function runDeepCollectTask(runtime, taskId) {
  const db = runtime.db;
  let task = getTask(db, taskId);
  if (!task || !['pending', 'running'].includes(task.status)) return;
  updateDeepTask(db, taskId, 'running', 5, task.steps_log, task.result_data, '', {
    stage: 'dispatch',
    message: '已调度数字员工，准备执行深度采集'
  });
  await tick();
  task = getTask(db, taskId);
  const item = getWarehouseItem(db, task.warehouse_item_id);
  if (!item) throw new Error('关联的数据仓库记录已不存在');
  const employee = task.employee_id ? getEmployee(db, task.employee_id) : null;
  updateDeepTask(db, taskId, 'running', 18, task.steps_log, task.result_data, '', {
    stage: 'prepare',
    message: employee ? '正在调用员工「' + employee.name + '」并构建分析提示词' : '正在构建本地分析提示词'
  });
  await tick();
  let pageContent = '';
  if (item.url && isAllowedRemoteUrl(item.url)) {
    updateDeepTask(db, taskId, 'running', 35, getTask(db, taskId).steps_log, task.result_data, '', {
      stage: 'crawl',
      message: '正在抓取网页正文（网络不可用时自动降级为元数据分析）'
    });
    pageContent = await fetchPageText(item.url).catch(function () { return ''; });
  } else {
    updateDeepTask(db, taskId, 'running', 35, getTask(db, taskId).steps_log, task.result_data, '', {
      stage: 'crawl',
      message: '未提供可访问网页，使用标题、摘要和关键词进行分析'
    });
  }
  await tick();
  updateDeepTask(db, taskId, 'running', 58, getTask(db, taskId).steps_log, task.result_data, '', {
    stage: 'analyze',
    message: '正在提取主题、关键事实、实体、情感与标签'
  });
  const analysis = await buildDeepAnalysis(runtime, item, employee, pageContent);
  await tick();
  updateDeepTask(db, taskId, 'running', 84, getTask(db, taskId).steps_log, task.result_data, '', {
    stage: 'parse',
    message: '已完成结构化结果解析，正在写入内容仓库'
  });
  db.prepare("UPDATE content_warehouse SET deep_collected = 1, time = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(item.id);
  updateDeepTask(db, taskId, 'completed', 100, getTask(db, taskId).steps_log, stableJson(analysis), '', {
    stage: 'completed',
    message: '深度采集完成，结果已保存'
  });
}

function tick() {
  return new Promise(function (resolve) { setTimeout(resolve, 20); });
}

function updateDeepTask(db, taskId, status, progress, previousSteps, resultData, errorMessage, step) {
  const steps = jsonArray(previousSteps, []);
  if (step) {
    const last = steps[steps.length - 1];
    if (!last || last.stage !== step.stage || last.message !== step.message) {
      steps.push({
        time: new Date().toISOString(),
        stage: step.stage,
        message: step.message,
        progress: progress
      });
    }
  }
  db.prepare([
    'UPDATE deep_collect_tasks SET status = ?, progress = ?, steps_log = ?, result_data = ?, error_msg = ?,',
    'updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ].join(' ')).run(status, boundedInteger(progress, 0, 0, 100), stableJson(steps), resultData || '{}', errorMessage || '', taskId);
}

async function fetchPageText(url) {
  const response = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 12000);
  if (!response.ok) throw new Error('网页抓取返回 HTTP ' + response.status);
  const html = await response.text();
  return stripHtml(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')).slice(0, 18000);
}

async function buildDeepAnalysis(runtime, item, employee, pageContent) {
  const corpus = [item.title, item.brief, item.keyword, pageContent].filter(Boolean).join('\n');
  const base = buildNlpAnalysis(item, corpus);
  base.employee = employee ? { id: employee.id, name: employee.name, type: employee.employee_type } : null;
  base.crawled = Boolean(pageContent);
  base.contentLength = pageContent.length;
  base.content_length = pageContent.length;

  // The real model call is optional.  The deterministic NLP result is retained
  // if the model is unavailable or returns non-JSON, so downstream rendering
  // never breaks in an offline demo.
  if (employee && employee.employee_type === 'llm') {
    const engine = employee.model_id ? getEngine(runtime.db, employee.model_id) :
      runtime.db.prepare("SELECT * FROM llm_engines WHERE is_default = 1 AND status = 'active' LIMIT 1").get();
    if (engine && engine.api_key && engine.api_base) {
      let responseText = '';
      await streamEngineReply(runtime, engine, [
        '请为以下内容生成简短中文分析，包含主题、关键事实、实体、情感、标签。',
        '标题：' + item.title,
        '摘要：' + item.brief,
        '正文：' + truncate(pageContent, 6000)
      ].join('\n'), {
        systemPrompt: employee.system_prompt || DEFAULT_SYSTEM_PROMPT,
        onChunk: function (chunk) { responseText += chunk; }
      });
      if (responseText) base.modelSummary = truncate(responseText, 8000);
    }
  }
  return base;
}

function buildNlpAnalysis(item, corpus) {
  const text = String(corpus || '');
  const sentences = text.split(/[。！？!?\n]+/).map(function (part) { return part.trim(); }).filter(function (part) { return part.length >= 8; });
  const entities = extractEntities(text);
  const tags = extractTags(text, item.keyword);
  const sentiment = classifySentiment(text);
  const keyPoints = sentences.slice(0, 5);
  if (!keyPoints.length) keyPoints.push(item.title || '未提取到可分析内容');
  return {
    topic: item.title || item.keyword || '内容深度分析',
    keyPoints: keyPoints,
    key_points: keyPoints,
    entities: entities,
    sentiment: sentiment.sentiment,
    sentimentLabel: sentiment.label,
    sentiment_label: sentiment.label,
    sentimentScore: sentiment.score,
    sentiment_score: sentiment.score,
    tags: tags,
    summary: truncate(sentences.join('。') || item.brief || item.title, 1400),
    analyzedAt: new Date().toISOString(),
    analyzed_at: new Date().toISOString()
  };
}

function extractEntities(text) {
  const candidates = [];
  const orgs = String(text).match(/[\u4e00-\u9fa5A-Za-z0-9·]{2,24}(?:公司|集团|银行|大学|研究院|委员会|政府|部门|科技|平台)/g) || [];
  const places = String(text).match(/(?:北京|上海|广州|深圳|杭州|成都|武汉|南京|重庆|中国|美国|欧洲|亚洲|[\u4e00-\u9fa5]{2,8}(?:省|市|区))/g) || [];
  candidates.push.apply(candidates, orgs.concat(places));
  return Array.from(new Set(candidates.map(function (item) { return item.trim(); }).filter(function (item) { return item.length >= 2; }))).slice(0, 12);
}

function extractTags(text, keyword) {
  const dictionary = {
    '人工智能': ['人工智能', 'AI', '大模型', '算法', '模型'],
    '数据': ['数据', '指标', '数据库', '分析', '采集'],
    '经济': ['经济', '市场', '增长', '投资', '营收', '融资'],
    '政策': ['政策', '监管', '政府', '条例', '规划'],
    '风险': ['风险', '危机', '下滑', '投诉', '警告', '失败'],
    '科技': ['科技', '芯片', '软件', '互联网', '平台'],
    '民生': ['教育', '医疗', '就业', '天气', '交通']
  };
  const source = String(text || '');
  const tags = Object.keys(dictionary).filter(function (tag) {
    return dictionary[tag].some(function (word) { return source.toLowerCase().includes(String(word).toLowerCase()); });
  });
  if (keyword) tags.unshift(asText(keyword, 30));
  return Array.from(new Set(tags)).slice(0, 8);
}

function classifySentiment(text) {
  const source = String(text || '').toLowerCase();
  const positive = ['增长', '提升', '成功', '利好', '创新', '改善', '突破', '满意', '稳定', '支持', 'positive', 'success'];
  const negative = ['下降', '下滑', '风险', '失败', '危机', '投诉', '损失', '警告', '问题', '事故', 'negative', 'failure'];
  const score = positive.reduce(function (count, word) { return count + (source.includes(word) ? 1 : 0); }, 0) -
    negative.reduce(function (count, word) { return count + (source.includes(word) ? 1 : 0); }, 0);
  if (score > 0) return { sentiment: 'positive', label: '正向', score: score };
  if (score < 0) return { sentiment: 'negative', label: '负向', score: score };
  return { sentiment: 'neutral', label: '中性', score: 0 };
}

function streamDeepTask(req, res, runtime, taskId) {
  sseStart(res);
  sseWrite(res, { type: 'meta', taskId: taskId, task_id: taskId });
  let lastSignature = '';
  let emittedStepCount = 0;
  let emittedTokens = false;
  let timer = null;
  let closed = false;
  const finish = function () {
    if (timer) clearInterval(timer);
    if (!closed) {
      closed = true;
      sseDone(res);
    }
  };
  const publish = function () {
    const task = getTask(runtime.db, taskId);
    if (!task) {
      sseWrite(res, { type: 'error', content: '采集任务不存在' });
      return finish();
    }
    const safe = safeTask(task);
    const signature = safe.status + ':' + safe.progress + ':' + safe.steps.length + ':' + safe.error;
    if (signature !== lastSignature) {
      lastSignature = signature;
      sseWrite(res, { type: 'progress', task: safe, data: safe, progress: safe.progress, status: safe.status });
      safe.steps.slice(emittedStepCount).forEach(function (step) {
        sseWrite(res, { type: 'step', content: step, data: step, step: step, taskId: taskId, task_id: taskId });
      });
      emittedStepCount = safe.steps.length;
    }
    if (safe.status === 'completed') {
      if (!emittedTokens) {
        emittedTokens = true;
        sseWrite(res, { type: 'token', content: JSON.stringify(safe.result, null, 2), taskId: taskId, task_id: taskId });
      }
      sseWrite(res, { type: 'result', content: safe.result, data: safe.result, result: safe.result, taskId: taskId, task_id: taskId });
      sseWrite(res, { type: 'done', content: { result: safe.result, taskId: taskId }, result: safe.result, taskId: taskId, task_id: taskId });
      return finish();
    }
    if (safe.status === 'failed') {
      sseWrite(res, { type: 'error', content: safe.error || '深度采集失败', task: safe });
      return finish();
    }
    return undefined;
  };
  publish();
  if (!closed) timer = setInterval(publish, 450);
  req.on('close', finish);
  res.on('close', finish);
  return new Promise(function (resolve) {
    const watch = setInterval(function () {
      if (closed) {
        clearInterval(watch);
        resolve();
      }
    }, 100);
  });
}

function registerChatRoutes(app, runtime, user) {
  const db = runtime.db;
  const ctx = runtime.ctx;
  const employeesPaths = ['/api/chat/employees', '/api/chat/employee-list'];
  const modelsPaths = ['/api/chat/models', '/api/chat/model-list'];
  const conversationsPaths = ['/api/chat/conversations', '/api/chat/history'];
  const conversationItemPaths = ['/api/chat/conversations/:id'];
  const messagesPaths = ['/api/chat/messages'];
  const streamPaths = ['/api/chat/stream'];

  registerMany(app, 'get', employeesPaths, user(function (req, res) {
    const requestedType = asText(pick(req.query, 'employeeType', 'employee_type', 'type'), 20);
    const params = [];
    let where = " WHERE e.status = 'active'";
    if (requestedType) {
      if (!['llm', 'api'].includes(requestedType)) throw getError(ctx, 422, '员工类型无效');
      where += ' AND e.employee_type = ?';
      params.push(requestedType);
    }
    const sql = [
      'SELECT e.*, m.name AS model_engine_name, m.model_name',
      'FROM digital_employees e LEFT JOIN llm_engines m ON m.id = e.model_id',
      where,
      'ORDER BY e.id ASC'
    ].join(' ');
    const rows = db.prepare(sql).all.apply(db.prepare(sql), params);
    const items = rows.map(function (row) {
      const safe = safeEmployee(row);
      return {
        id: safe.id,
        name: safe.name,
        description: safe.description,
        employeeType: safe.employeeType,
        employee_type: safe.employee_type,
        icon: safe.icon,
        modelId: safe.modelId,
        model_id: safe.model_id,
        modelName: safe.modelName,
        model_name: safe.model_name
      };
    });
    ok(res, { items: items, data: items, employees: items, count: items.length });
  }, false));

  registerMany(app, 'get', modelsPaths, user(function (_req, res) {
    const rows = db.prepare("SELECT * FROM llm_engines WHERE status = 'active' ORDER BY is_default DESC, id ASC").all();
    const items = rows.map(function (row) {
      const safe = safeEngine(row);
      return {
        id: safe.id,
        name: safe.name,
        provider: safe.provider,
        modelName: safe.modelName,
        model_name: safe.model_name,
        isDefault: safe.isDefault,
        is_default: safe.is_default,
        category: safe.category
      };
    });
    const defaultModel = rows.find(function (row) { return Number(row.is_default) === 1; }) || null;
    ok(res, {
      items: items,
      data: items,
      models: items,
      defaultId: defaultModel ? defaultModel.id : null,
      default_id: defaultModel ? defaultModel.id : null
    });
  }, false));

  registerMany(app, 'get', conversationsPaths, user(function (req, res) {
    const userId = resolveCurrentUserId(req);
    const paging = pageInfo(req.query, 50, 100);
    const count = db.prepare('SELECT COUNT(*) AS count FROM conversations WHERE user_id = ?').get(userId).count;
    const rows = db.prepare([
      'SELECT * FROM conversations WHERE user_id = ? ORDER BY datetime(updated_at) DESC, id DESC LIMIT ? OFFSET ?'
    ].join(' ')).all(userId, paging.pageSize, paging.offset);
    const items = rows.map(safeConversation);
    ok(res, { items: items, data: items, conversations: items, count: Number(count || 0), pagination: paginationPayload(paging.page, paging.pageSize, Number(count || 0)) });
  }, false));

  registerMany(app, 'post', conversationsPaths, user(function (req, res) {
    const body = req.body || {};
    const action = asText(pick(body, 'action', 'operation'), 40).toLowerCase() || 'create';
    const userId = resolveCurrentUserId(req);
    if (action === 'delete' || action === 'remove') {
      return deleteConversation(db, ctx, userId, requireId(pick(body, 'id', 'conversationId', 'conversation_id'), ctx, '对话 ID'), res);
    }
    if (action === 'rename' || action === 'update') {
      return renameConversation(db, ctx, userId, requireId(pick(body, 'id', 'conversationId', 'conversation_id'), ctx, '对话 ID'), asText(pick(body, 'title'), 120), res);
    }
    const modelId = positiveId(pick(body, 'modelId', 'model_id')) || null;
    if (modelId && !getEngine(db, modelId)) throw getError(ctx, 422, '模型不存在');
    const title = asText(pick(body, 'title'), 120) || '新对话';
    const result = db.prepare('INSERT INTO conversations (user_id, title, model_id) VALUES (?, ?, ?)').run(userId, title, modelId);
    const id = Number(result.lastInsertRowid);
    const item = safeConversation(getConversation(db, id, userId));
    return res.status(201).json({ success: true, code: 0, message: '对话已创建', msg: '对话已创建', id: id, conversationId: id, conversation_id: id, item: item, data: item });
  }, true));
  registerMany(app, 'patch', conversationItemPaths, user(function (req, res) {
    return renameConversation(db, ctx, resolveCurrentUserId(req), requireId(req.params.id, ctx, '对话 ID'), asText(pick(req.body || {}, 'title'), 120), res);
  }, true));
  registerMany(app, 'delete', conversationItemPaths, user(function (req, res) {
    return deleteConversation(db, ctx, resolveCurrentUserId(req), requireId(req.params.id, ctx, '对话 ID'), res);
  }, true));

  registerMany(app, 'get', messagesPaths, user(function (req, res) {
    const userId = resolveCurrentUserId(req);
    const conversationId = requireId(pick(req.query, 'conversationId', 'conversation_id', 'id'), ctx, '对话 ID');
    const conversation = getConversation(db, conversationId, userId);
    if (!conversation) throw getError(ctx, 404, '对话不存在或无权访问');
    const items = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC').all(conversationId).map(safeMessage);
    ok(res, { items: items, data: items, messages: items, conversation: safeConversation(conversation) });
  }, false));

  registerMany(app, 'post', streamPaths, user(function (req, res) {
    return streamUserChat(runtime, req, res);
  }, true));
}

function deleteConversation(db, context, userId, conversationId, res) {
  const conversation = getConversation(db, conversationId, userId);
  if (!conversation) throw getError(context, 404, '对话不存在或无权访问');
  db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(conversationId, userId);
  return ok(res, { message: '对话已删除', msg: '对话已删除' });
}

function renameConversation(db, context, userId, conversationId, title, res) {
  if (!title) throw getError(context, 422, '对话标题不能为空');
  const conversation = getConversation(db, conversationId, userId);
  if (!conversation) throw getError(context, 404, '对话不存在或无权访问');
  db.prepare('UPDATE conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(title, conversationId);
  const item = safeConversation(getConversation(db, conversationId, userId));
  return ok(res, { message: '对话已重命名', msg: '对话已重命名', item: item, data: item });
}

function addMessage(db, conversationId, role, content) {
  db.prepare('INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)').run(conversationId, role, asText(content, 60000));
  db.prepare('UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(conversationId);
}

async function streamUserChat(runtime, req, res) {
  const db = runtime.db;
  const ctx = runtime.ctx;
  const body = req.body || {};
  const userId = resolveCurrentUserId(req);
  let message = asText(pick(body, 'message', 'content', 'prompt'), 24000);
  if (!message) throw getError(ctx, 422, '消息不能为空');
  let employee = resolveChatEmployee(db, body, message);
  const parsedMention = parseEmployeeMention(db, message);
  if (!employee && parsedMention.employee) employee = parsedMention.employee;
  if (parsedMention.employee) message = parsedMention.message || message;
  if (employee && employee.status !== 'active') employee = null;

  let explicitModelId = positiveId(pick(body, 'modelId', 'model_id'));
  if (explicitModelId && !getEngine(db, explicitModelId)) throw getError(ctx, 422, '模型不存在');
  let resolvedModel = null;
  if (employee && employee.employee_type === 'llm' && employee.model_id) {
    const preferred = getEngine(db, employee.model_id);
    if (preferred && preferred.status === 'active') resolvedModel = preferred;
  }
  if (!resolvedModel && explicitModelId) {
    const selected = getEngine(db, explicitModelId);
    if (selected && selected.status === 'active') resolvedModel = selected;
  }
  if (!resolvedModel && (!employee || employee.employee_type !== 'api')) {
    resolvedModel = db.prepare("SELECT * FROM llm_engines WHERE status = 'active' AND is_default = 1 LIMIT 1").get()
      || db.prepare("SELECT * FROM llm_engines WHERE status = 'active' ORDER BY id LIMIT 1").get();
  }

  const requestedConversationId = positiveId(pick(body, 'conversationId', 'conversation_id'));
  let conversation = requestedConversationId ? getConversation(db, requestedConversationId, userId) : null;
  if (requestedConversationId && !conversation) throw getError(ctx, 403, '无权访问该对话');
  if (!conversation) {
    const title = employee ? '@' + employee.name + ' 对话' : '新对话';
    const result = db.prepare('INSERT INTO conversations (user_id, title, model_id, employee_id) VALUES (?, ?, ?, ?)').run(
      userId,
      title,
      resolvedModel ? resolvedModel.id : explicitModelId || null,
      employee ? employee.id : null
    );
    conversation = getConversation(db, Number(result.lastInsertRowid), userId);
  } else {
    db.prepare('UPDATE conversations SET model_id = ?, employee_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
      resolvedModel ? resolvedModel.id : explicitModelId || null,
      employee ? employee.id : conversation.employee_id || null,
      conversation.id
    );
    conversation = getConversation(db, conversation.id, userId);
  }
  const history = db.prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 12').all(conversation.id).reverse();
  addMessage(db, conversation.id, 'user', message);
  const firstMessage = Number(db.prepare("SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ? AND role = 'user'").get(conversation.id).count) === 1;

  const responseAbort = responseAbortController(req, res);
  sseStart(res);
  sseWrite(res, {
    type: 'meta',
    conversationId: conversation.id,
    conversation_id: conversation.id,
    employeeId: employee ? employee.id : null,
    employee_id: employee ? employee.id : null,
    employeeName: employee ? employee.name : '',
    employee_name: employee ? employee.name : '',
    modelId: resolvedModel ? resolvedModel.id : null,
    model_id: resolvedModel ? resolvedModel.id : null
  });
  sseWrite(res, { type: 'thinking', content: employee ? '正在调用 ' + employee.name + '…' : '思考中…' });

  let reply = '';
  try {
    const dataResult = employee ? null : buildLocalDataResponse(db, message);
    if (dataResult) {
      reply = dataResult.summary;
      sseWrite(res, { type: 'chart', data: dataResult });
      sseWrite(res, { type: 'done', tokens: 0, responseTime: 0, response_time: 0, localData: true, local_data: true });
    } else if (employee && employee.employee_type === 'api') {
      const result = await callApiEmployeeForChat(employee, message);
      if (result.card) sseWrite(res, { type: 'card', data: result.card });
      if (result.content) {
        reply = result.content;
        sseWrite(res, { type: 'content', content: result.content });
      }
      sseWrite(res, { type: 'done', tokens: 0, responseTime: result.responseTime, response_time: result.responseTime, mock: result.mock });
    } else if (!resolvedModel) {
      const errorMessage = '没有可用的模型，请先在管理端配置模型引擎';
      reply = errorMessage;
      sseWrite(res, { type: 'error', content: errorMessage });
    } else {
      reply = await streamEngineReply(runtime, resolvedModel, message, {
        systemPrompt: employee && employee.system_prompt ? employee.system_prompt : undefined,
        history: history,
        signal: responseAbort.signal,
        onChunk: function (chunk) {
          sseWrite(res, { type: 'content', content: chunk });
        },
        onDone: function (meta) {
          sseWrite(res, {
            type: 'done',
            tokens: meta.tokens,
            responseTime: meta.responseTime,
            response_time: meta.responseTime,
            mock: Boolean(meta.mock),
            fallback: Boolean(meta.fallback)
          });
        }
      });
    }
  } catch (error) {
    if (!responseAbort.signal.aborted) {
      const messageText = '对话异常：' + truncate(error && error.message, 300);
      reply = messageText;
      sseWrite(res, { type: 'error', content: messageText });
    }
  }

  if (reply) {
    addMessage(db, conversation.id, 'assistant', reply);
    if (firstMessage) {
      const baseTitle = truncate(message.replace(/\s+/g, ' '), 30);
      const title = (employee ? '@' + employee.name + ': ' : '') + baseTitle + (message.length > 30 ? '…' : '');
      db.prepare('UPDATE conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(title, conversation.id);
    }
  }
  sseDone(res);
  responseAbort.dispose();
}

function buildLocalDataResponse(db, message) {
  const text = String(message || '').trim();
  const queryWords = ['数据', '统计', '分析', '报表', '图表', '多少', '趋势', '来源', '关键词', '深度', '概览', '分布', '排名', '对比', '关系', '采集情况'];
  if (!queryWords.some(function (word) { return text.includes(word); })) return null;
  const actionWords = ['加入', '添加', '保存', '存入', '导入', '修改', '删除', '更新', '上传', '执行采集', '开始采集'];
  const strongQueryWords = ['统计', '分析', '多少', '趋势', '分布', '排名', '图表', '报表', '概览', '对比', '关系'];
  if (actionWords.some(function (word) { return text.includes(word); }) && !strongQueryWords.some(function (word) { return text.includes(word); })) return null;

  if (['关系', '关联', '图谱', '网络', '联系'].some(function (word) { return text.includes(word); })) {
    return analyzeWarehouseRelations(db);
  }
  if (['深度采集', '深度', '采集任务', 'AI分析'].some(function (word) { return text.includes(word); })) {
    return analyzeDeepCollection(db);
  }
  if (['关键词', '标签', '主题', '热词'].some(function (word) { return text.includes(word); })) {
    return analyzeWarehouseKeywords(db, extractLimit(text, 10));
  }
  if (['趋势', '走势', '变化', '最近', '每天', '每日', '随时间', '本周', '本月'].some(function (word) { return text.includes(word); })) {
    return analyzeWarehouseTrend(db, extractDays(text, 7));
  }
  if (['来源', '出处', '从哪', '采集源'].some(function (word) { return text.includes(word); })) {
    return analyzeWarehouseSources(db, extractLimit(text, 10));
  }
  return analyzeWarehouseOverview(db);
}

function extractLimit(text, fallback) {
  const matched = String(text).match(/(?:前|top\s*)?(\d+)\s*(?:条|个|项|名)?/i);
  return boundedInteger(matched ? matched[1] : fallback, fallback, 1, 30);
}

function extractDays(text, fallback) {
  const matched = String(text).match(/最近\s*(\d+)\s*天/);
  if (matched) return boundedInteger(matched[1], fallback, 1, 90);
  if (String(text).includes('本月')) return 30;
  return fallback;
}

function analyzeWarehouseOverview(db) {
  const total = Number(db.prepare('SELECT COUNT(*) AS count FROM content_warehouse').get().count || 0);
  const deep = Number(db.prepare('SELECT COUNT(*) AS count FROM content_warehouse WHERE deep_collected = 1').get().count || 0);
  const today = Number(db.prepare("SELECT COUNT(*) AS count FROM content_warehouse WHERE date(created_at) = date('now')").get().count || 0);
  const sources = Number(db.prepare("SELECT COUNT(DISTINCT source_name) AS count FROM content_warehouse WHERE source_name <> ''").get().count || 0);
  const keywords = Number(db.prepare("SELECT COUNT(DISTINCT keyword) AS count FROM content_warehouse WHERE keyword <> ''").get().count || 0);
  const rows = [
    { 指标: '数据总量', 数值: total + ' 条' },
    { 指标: '今日新增', 数值: today + ' 条' },
    { 指标: '数据来源', 数值: sources + ' 个' },
    { 指标: '关键词', 数值: keywords + ' 个' },
    { 指标: '已深度采集', 数值: deep + ' 条' }
  ];
  return dataResult(
    '内容仓库概览',
    '内容仓库共收录 ' + total + ' 条数据，来自 ' + sources + ' 个来源，其中 ' + deep + ' 条已完成深度采集，今日新增 ' + today + ' 条。',
    ['指标', '数值'],
    rows,
    'doughnut',
    ['已深度采集', '待深度采集'],
    [deep, Math.max(0, total - deep)],
    '数据量'
  );
}

function analyzeWarehouseSources(db, limit) {
  const items = db.prepare([
    "SELECT COALESCE(NULLIF(source_name, ''), '未标注来源') AS name, COUNT(*) AS count",
    'FROM content_warehouse GROUP BY source_name ORDER BY count DESC LIMIT ?'
  ].join(' ')).all(limit);
  const total = items.reduce(function (sum, item) { return sum + Number(item.count || 0); }, 0);
  const rows = items.map(function (item) {
    const count = Number(item.count || 0);
    return { 来源: item.name, 数量: count, 占比: total ? (count * 100 / total).toFixed(1) + '%' : '0%' };
  });
  return dataResult('数据来源分析', items.length ? '共识别 ' + items.length + ' 个来源，数据量最高的是「' + items[0].name + '」。' : '暂无来源数据。', ['来源', '数量', '占比'], rows, 'bar', items.map(function (item) { return item.name; }), items.map(function (item) { return Number(item.count || 0); }), '数据量');
}

function analyzeWarehouseTrend(db, days) {
  const items = db.prepare([
    "SELECT date(created_at) AS date, COUNT(*) AS count FROM content_warehouse",
    "WHERE created_at >= datetime('now', ?)",
    'GROUP BY date(created_at) ORDER BY date(created_at)'
  ].join(' ')).all('-' + days + ' days');
  const total = items.reduce(function (sum, item) { return sum + Number(item.count || 0); }, 0);
  const rows = items.map(function (item) { return { 日期: item.date, 采集量: Number(item.count || 0) }; });
  return dataResult('时间趋势分析', '最近 ' + days + ' 天共采集 ' + total + ' 条数据，日均 ' + (items.length ? (total / items.length).toFixed(1) : '0') + ' 条。', ['日期', '采集量'], rows, 'line', items.map(function (item) { return item.date; }), items.map(function (item) { return Number(item.count || 0); }), '采集量');
}

function analyzeWarehouseKeywords(db, limit) {
  const items = db.prepare("SELECT keyword AS name, COUNT(*) AS count FROM content_warehouse WHERE keyword <> '' GROUP BY keyword ORDER BY count DESC LIMIT ?").all(limit);
  const rows = items.map(function (item) { return { 关键词: item.name, 出现次数: Number(item.count || 0) }; });
  return dataResult('热门关键词分析', items.length ? '最热门关键词是「' + items[0].name + '」，共出现 ' + items[0].count + ' 次。' : '暂无关键词数据。', ['关键词', '出现次数'], rows, 'bar', items.map(function (item) { return item.name; }), items.map(function (item) { return Number(item.count || 0); }), '出现次数');
}

function analyzeDeepCollection(db) {
  const total = Number(db.prepare('SELECT COUNT(*) AS count FROM content_warehouse').get().count || 0);
  const done = Number(db.prepare('SELECT COUNT(*) AS count FROM content_warehouse WHERE deep_collected = 1').get().count || 0);
  const statuses = db.prepare('SELECT status AS name, COUNT(*) AS count FROM deep_collect_tasks GROUP BY status ORDER BY count DESC').all();
  const labels = statuses.length ? statuses.map(function (item) { return deepStatusLabel(item.name); }) : ['暂无任务'];
  const values = statuses.length ? statuses.map(function (item) { return Number(item.count || 0); }) : [0];
  const rows = [
    { 指标: '深度采集覆盖率', 数值: (total ? (done * 100 / total).toFixed(1) : '0') + '%' },
    { 指标: '已采集数据', 数值: done + ' / ' + total + ' 条' }
  ].concat(statuses.map(function (item) { return { 指标: deepStatusLabel(item.name), 数值: item.count + ' 个任务' }; }));
  return dataResult('深度采集分析', '深度采集已覆盖 ' + done + ' / ' + total + ' 条数据，共执行 ' + values.reduce(function (sum, value) { return sum + value; }, 0) + ' 个任务。', ['指标', '数值'], rows, 'bar', labels, values, '任务数');
}

function analyzeWarehouseRelations(db) {
  const items = db.prepare([
    "SELECT COALESCE(NULLIF(source_name, ''), '未标注来源') AS source, keyword, COUNT(*) AS count",
    "FROM content_warehouse WHERE keyword <> '' GROUP BY source_name, keyword ORDER BY count DESC LIMIT 20"
  ].join(' ')).all();
  const rows = items.map(function (item) { return { 数据来源: item.source, 关联关键词: item.keyword, 共现次数: Number(item.count || 0) }; });
  return dataResult('来源与关键词关系', items.length ? '发现 ' + items.length + ' 组来源与关键词关联关系。' : '暂无可分析的关联数据。', ['数据来源', '关联关键词', '共现次数'], rows, 'bar', items.slice(0, 10).map(function (item) { return item.source + ' / ' + item.keyword; }), items.slice(0, 10).map(function (item) { return Number(item.count || 0); }), '共现次数');
}

function deepStatusLabel(status) {
  return ({ pending: '等待中', running: '进行中', completed: '已完成', failed: '失败' })[status] || status;
}

function dataResult(title, summary, columns, rows, chartType, labels, values, datasetLabel) {
  return {
    title: title,
    summary: summary,
    columns: columns,
    rows: rows,
    chart: {
      type: chartType,
      labels: labels,
      datasets: [{ label: datasetLabel, data: values }]
    }
  };
}

function resolveChatEmployee(db, body, message) {
  const employeeId = positiveId(pick(body, 'employeeId', 'employee_id'));
  if (employeeId) return getEmployee(db, employeeId);
  const name = asText(pick(body, 'employeeName', 'employee_name'), 100);
  if (name) return findActiveEmployeeByName(db, name);
  const mention = parseEmployeeMention(db, message);
  return mention.employee;
}

function parseEmployeeMention(db, message) {
  const match = String(message || '').match(/^@([^\s@]{1,100})(?:\s+|$)/);
  if (!match) return { employee: null, message: message };
  const employee = findActiveEmployeeByName(db, match[1]);
  return {
    employee: employee || null,
    message: employee ? String(message).slice(match[0].length).trim() : message
  };
}

function findActiveEmployeeByName(db, name) {
  const normalized = asText(name, 100);
  if (!normalized) return null;
  const exact = db.prepare("SELECT * FROM digital_employees WHERE name = ? COLLATE NOCASE AND status = 'active' LIMIT 1").get(normalized);
  if (exact) return exact;
  return db.prepare("SELECT * FROM digital_employees WHERE name LIKE ? ESCAPE '\\' AND status = 'active' ORDER BY length(name), id LIMIT 1")
    .get(escapeLike(normalized) + '%') || null;
}

async function callApiEmployeeForChat(employee, message) {
  const started = Date.now();
  const prepared = prepareEmployeeApiRequest(employee, { query: message, keyword: message, city: extractCity(message) });
  try {
    if (!isAllowedRemoteUrl(prepared.url)) throw new Error('演示环境未启用该远程地址');
    const options = { method: prepared.method, headers: prepared.headers };
    let target = prepared.url;
    if (prepared.method === 'POST') {
      options.headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers);
      options.body = JSON.stringify(prepared.params);
    } else {
      const parsed = new URL(target);
      Object.entries(prepared.params).forEach(function (entry) { parsed.searchParams.set(entry[0], String(entry[1])); });
      target = parsed.toString();
    }
    const response = await safeFetch(target, options, 20000);
    const raw = await response.text();
    if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + truncate(raw, 200));
    let payload;
    try { payload = JSON.parse(raw); } catch (_) { payload = null; }
    const formatted = formatApiChatResult(employee, payload, raw, extractCity(message));
    return {
      content: formatted.content,
      card: formatted.card,
      responseTime: elapsedSeconds(started),
      mock: false
    };
  } catch (_) {
    const content = buildApiMockResponse(employee, { query: message, city: extractCity(message) });
    return {
      content: content,
      card: null,
      responseTime: elapsedSeconds(started),
      mock: true
    };
  }
}

function formatApiChatResult(employee, payload, raw, city) {
  const template = jsonObject(employee.response_template, {});
  const isCard = template.type === 'card';
  if (payload && Array.isArray(payload.current_condition) && payload.current_condition[0]) {
    const condition = payload.current_condition[0];
    const description = condition.weatherDesc && condition.weatherDesc[0] ? condition.weatherDesc[0].value : '未知';
    const fields = [
      { label: '天气状况', value: description },
      { label: '当前温度', value: String(condition.temp_C || '?') + '°C' },
      { label: '体感温度', value: String(condition.FeelsLikeC || '?') + '°C' },
      { label: '湿度', value: String(condition.humidity || '?') + '%' },
      { label: '风速', value: String(condition.windspeedKmph || '?') + ' km/h' },
      { label: '能见度', value: String(condition.visibility || '?') + ' km' }
    ];
    const card = {
      title: city + ' ' + (template.title || '天气查询结果'),
      source: template.source || 'wttr.in',
      fields: fields,
      footer: '数据来源：wttr.in（实时网页查询，非 AI 模拟）'
    };
    const content = '🌤 **' + card.title + '**\n\n' + fields.map(function (field) { return field.label + '：' + field.value; }).join('\n') + '\n\n' + card.footer;
    return { content: content, card: isCard ? card : null };
  }
  if (payload && typeof payload === 'object') {
    const fields = [];
    const requestedFields = Array.isArray(template.fields) ? template.fields : Object.keys(payload).slice(0, 5);
    requestedFields.forEach(function (key) {
      if (payload[key] !== undefined) fields.push({ label: key, value: truncate(typeof payload[key] === 'string' ? payload[key] : JSON.stringify(payload[key]), 300) });
    });
    const card = { title: template.title || employee.name + ' 查询结果', source: template.source || '', fields: fields, footer: '' };
    const content = '📋 **' + card.title + '**\n\n' + fields.map(function (field) { return field.label + '：' + field.value; }).join('\n');
    return { content: content, card: isCard ? card : null };
  }
  return { content: '查询结果：\n' + truncate(raw, 3000), card: null };
}

module.exports = {
  migrateAdvancedFeatures: migrateAdvancedFeatures,
  registerAdvancedFeatureRoutes: registerAdvancedFeatureRoutes
};
