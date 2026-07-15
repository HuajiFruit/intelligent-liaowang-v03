const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, verifyPassword } = require('./security');

const TOP_LEVEL_FUNCTIONS = [
  { icon: 'layout-dashboard', name: '运行总览', route: '/dashboard#overview', sort: 10, group: 'workspace' },
  { icon: 'message-square-text', name: '智能问数', route: '/dashboard#quickAsk', sort: 20, group: 'workspace' },
  { icon: 'radar', name: '数据瞭望', route: '/dashboard#watchtower', sort: 30, group: 'workspace' },
  { icon: 'database', name: '数据资产', route: '/dashboard#sources', sort: 40, group: 'workspace' },
  { icon: 'users', name: '用户管理', route: '/admin#users', sort: 50, group: 'management' },
  { icon: 'shield-check', name: '角色管理', route: '/admin#roles', sort: 60, group: 'management' },
  { icon: 'blocks', name: '功能管理', route: '/admin#functions', sort: 70, group: 'management' },
  { icon: 'panel-left', name: '菜单管理', route: '/admin#menus', sort: 80, group: 'management' },
  { icon: 'database-zap', name: '瞭源管理', route: '/admin#sources', sort: 90, group: 'management' },
  { icon: 'radar', name: '瞭望采集', route: '/admin#collections', sort: 100, group: 'management' },
  { icon: 'warehouse', name: '数据仓库', route: '/admin#warehouse', sort: 110, group: 'management' },
  { icon: 'brain-circuit', name: '模型引擎', route: '/admin#models', sort: 120, group: 'management' }
];

const CHILD_FUNCTIONS = [
  { parentRoute: '/admin#users', name: '用户列表', route: 'permission:user:list', sort: 10 },
  { parentRoute: '/admin#users', name: '新增用户', route: 'permission:user:create', sort: 20 },
  { parentRoute: '/admin#users', name: '编辑用户', route: 'permission:user:edit', sort: 30 },
  { parentRoute: '/admin#roles', name: '角色列表', route: 'permission:role:list', sort: 10 },
  { parentRoute: '/admin#roles', name: '角色权限', route: 'permission:role:permissions', sort: 20 },
  { parentRoute: '/admin#functions', name: '功能列表', route: 'permission:function:list', sort: 10 },
  { parentRoute: '/admin#menus', name: '菜单排序', route: 'permission:menu:sort', sort: 10 },
  { parentRoute: '/admin#sources', name: '瞭源查看', route: 'permission:source:view', sort: 10 },
  { parentRoute: '/admin#sources', name: '瞭源编辑', route: 'permission:source:edit', sort: 20 },
  { parentRoute: '/admin#collections', name: '采集查看', route: 'permission:collect:view', sort: 10 },
  { parentRoute: '/admin#collections', name: '采集编辑', route: 'permission:collect:edit', sort: 20 },
  { parentRoute: '/admin#collections', name: '采集执行', route: 'permission:collect:run', sort: 30 },
  { parentRoute: '/admin#warehouse', name: '仓库查看', route: 'permission:warehouse:view', sort: 10 },
  { parentRoute: '/admin#warehouse', name: '仓库编辑', route: 'permission:warehouse:edit', sort: 20 },
  { parentRoute: '/admin#models', name: '模型查看', route: 'permission:model:view', sort: 10 },
  { parentRoute: '/admin#models', name: '模型编辑', route: 'permission:model:edit', sort: 20 },
  { parentRoute: '/admin#models', name: '模型运维', route: 'permission:model:ops', sort: 30 }
];

const MANAGEMENT_ROUTES = new Set([
  '/admin#users',
  '/admin#roles',
  '/admin#functions',
  '/admin#menus',
  '/admin#sources',
  '/admin#collections',
  '/admin#warehouse',
  '/admin#models',
  '/admin#employees',
  '/admin#llm-engines',
  '/admin#outlook',
  '/admin#content-warehouse',
  '/admin#deep-collect'
]);

function createDatabase(dbPath, seedOptions = {}) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sys_role (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      role_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status INTEGER NOT NULL DEFAULT 1 CHECK(status IN (0, 1)),
      is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sys_user (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      nickname TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      role_id INTEGER NOT NULL,
      status INTEGER NOT NULL DEFAULT 1 CHECK(status IN (0, 1)),
      is_super INTEGER NOT NULL DEFAULT 0 CHECK(is_super IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(role_id) REFERENCES sys_role(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS sys_function (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER,
      icon TEXT NOT NULL DEFAULT 'circle',
      name TEXT NOT NULL,
      route TEXT UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 1 CHECK(status IN (0, 1)),
      function_group TEXT NOT NULL DEFAULT 'management',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(parent_id) REFERENCES sys_function(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sys_role_function (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role_id INTEGER NOT NULL,
      function_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(role_id) REFERENCES sys_role(id) ON DELETE CASCADE,
      FOREIGN KEY(function_id) REFERENCES sys_function(id) ON DELETE CASCADE,
      UNIQUE(role_id, function_id)
    );

    CREATE TABLE IF NOT EXISTS sys_menu (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      function_id INTEGER NOT NULL,
      role_id INTEGER NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(function_id) REFERENCES sys_function(id) ON DELETE CASCADE,
      FOREIGN KEY(role_id) REFERENCES sys_role(id) ON DELETE CASCADE,
      UNIQUE(role_id, function_id)
    );

    CREATE TABLE IF NOT EXISTS biz_source (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'db' CHECK(type IN ('db', 'api', 'file', 'stream')),
      endpoint TEXT NOT NULL DEFAULT '',
      auth_type TEXT NOT NULL DEFAULT 'none' CHECK(auth_type IN ('none', 'basic', 'token', 'oauth')),
      auth_config TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(auth_config) AND json_type(auth_config) = 'object'),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS biz_collection (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      source_id INTEGER,
      schedule_type TEXT NOT NULL DEFAULT 'manual' CHECK(schedule_type IN ('manual', 'cron', 'interval')),
      cron_expr TEXT NOT NULL DEFAULT '',
      interval_sec INTEGER NOT NULL DEFAULT 0 CHECK(interval_sec >= 0),
      target_table TEXT NOT NULL DEFAULT '',
      fields_schema TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(fields_schema) AND json_type(fields_schema) = 'array'),
      status TEXT NOT NULL DEFAULT 'paused' CHECK(status IN ('paused', 'running', 'error')),
      last_run_at TEXT,
      last_status TEXT CHECK(last_status IS NULL OR last_status IN ('success', 'failed')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(source_id) REFERENCES biz_source(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS biz_collection_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      collection_id INTEGER NOT NULL,
      started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL CHECK(status IN ('success', 'failed')),
      rows INTEGER NOT NULL DEFAULT 0 CHECK(rows >= 0),
      FOREIGN KEY(collection_id) REFERENCES biz_collection(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS biz_warehouse_dataset (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'internal' CHECK(source_type IN ('internal', 'derived', 'external')),
      storage TEXT NOT NULL DEFAULT 'database' CHECK(storage IN ('database', 'file', 'view')),
      schema_fields TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(schema_fields) AND json_type(schema_fields) = 'array'),
      row_count INTEGER NOT NULL DEFAULT 0 CHECK(row_count >= 0),
      size_mb REAL NOT NULL DEFAULT 0 CHECK(size_mb >= 0),
      owner TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive')),
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS biz_model (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      algo TEXT NOT NULL DEFAULT 'xgboost' CHECK(algo IN ('xgboost', 'lightgbm', 'transformer', 'custom')),
      version TEXT NOT NULL DEFAULT 'v0.1.0',
      source_dataset_id INTEGER,
      features TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(features) AND json_type(features) = 'array'),
      target TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'training', 'ready', 'serving', 'deprecated')),
      metrics TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metrics) AND json_type(metrics) = 'object'),
      trained_at TEXT,
      served_at TEXT,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(source_dataset_id) REFERENCES biz_warehouse_dataset(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_user_role ON sys_user(role_id);
    CREATE INDEX IF NOT EXISTS idx_function_parent ON sys_function(parent_id);
    CREATE INDEX IF NOT EXISTS idx_role_function_role ON sys_role_function(role_id);
    CREATE INDEX IF NOT EXISTS idx_menu_role_sort ON sys_menu(role_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_collection_source ON biz_collection(source_id);
    CREATE INDEX IF NOT EXISTS idx_collection_history_collection ON biz_collection_history(collection_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_model_dataset ON biz_model(source_dataset_id);
  `);

  seedDatabase(db, seedOptions);
  seedBusinessModules(db);

  function transaction(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function getUserById(id) {
    return db.prepare(`
      SELECT u.id, u.username, u.nickname, u.phone, u.email, u.role_id, u.status,
             u.is_super, u.created_at, u.updated_at, r.role_code, r.role_name,
             r.status AS role_status
      FROM sys_user u
      JOIN sys_role r ON r.id = u.role_id
      WHERE u.id = ? AND u.status = 1 AND r.status = 1
    `).get(id);
  }

  function authenticate(username, password) {
    const user = db.prepare(`
      SELECT u.*, r.role_code, r.role_name, r.status AS role_status
      FROM sys_user u
      JOIN sys_role r ON r.id = u.role_id
      WHERE u.username = ? COLLATE NOCASE AND u.status = 1 AND r.status = 1
    `).get(username);
    if (!user || !verifyPassword(password, user.password_hash)) return null;
    const { password_hash: ignored, ...safeUser } = user;
    return safeUser;
  }

  function hasPermission(user, route) {
    if (!user) return false;
    if (user.is_super === 1) return true;
    return Boolean(db.prepare(`
      SELECT 1
      FROM sys_role_function rf
      JOIN sys_function f ON f.id = rf.function_id
      LEFT JOIN sys_function parent ON parent.id = f.parent_id
      WHERE rf.role_id = ? AND f.route = ? AND f.status = 1
        AND (f.parent_id IS NULL OR parent.status = 1)
      LIMIT 1
    `).get(user.role_id, route));
  }

  function canAccessAdmin(user) {
    if (!user) return false;
    if (user.is_super === 1) return true;
    const rows = db.prepare(`
      SELECT f.route
      FROM sys_role_function rf
      JOIN sys_function f ON f.id = rf.function_id
      WHERE rf.role_id = ? AND f.parent_id IS NULL AND f.status = 1
    `).all(user.role_id);
    return rows.some((row) => MANAGEMENT_ROUTES.has(row.route));
  }

  function getNavigation(user) {
    if (!user) return [];
    const permissionClause = user.is_super === 1
      ? ''
      : 'AND EXISTS (SELECT 1 FROM sys_role_function rf WHERE rf.role_id = m.role_id AND rf.function_id = f.id)';
    return db.prepare(`
      SELECT f.id, f.icon, f.name, f.route, f.function_group AS group_name,
             m.id AS menu_id, m.sort_order
      FROM sys_menu m
      JOIN sys_function f ON f.id = m.function_id
      WHERE m.role_id = ? AND f.parent_id IS NULL AND f.status = 1 ${permissionClause}
      ORDER BY m.sort_order, f.sort_order, f.id
    `).all(user.role_id).map((item) => ({
      id: item.id,
      icon: item.icon,
      name: item.name,
      route: item.route,
      group: item.group_name,
      menuId: item.menu_id,
      sortOrder: item.sort_order
    }));
  }

  return {
    authenticate,
    canAccessAdmin,
    close: () => db.close(),
    db,
    getNavigation,
    getUserById,
    hasPermission,
    transaction
  };
}

function seedDatabase(db, options) {
  const alreadySeeded = db.prepare("SELECT value FROM app_meta WHERE key = 'seed_version'").get();
  if (alreadySeeded) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`
      INSERT OR IGNORE INTO sys_role (role_code, role_name, description, status, is_default)
      VALUES ('admin', '系统管理员', '后台管理与数据工作台管理员', 1, 1)
    `).run();
    db.prepare(`
      INSERT OR IGNORE INTO sys_role (role_code, role_name, description, status, is_default)
      VALUES ('user', '普通用户', '数据工作台普通用户', 1, 1)
    `).run();

    const adminRole = db.prepare("SELECT id FROM sys_role WHERE role_code = 'admin'").get();
    const userRole = db.prepare("SELECT id FROM sys_role WHERE role_code = 'user'").get();
    const adminUsername = options.adminUsername || 'admin';
    const adminPassword = options.adminPassword || 'admin123';

    db.prepare(`
      INSERT OR IGNORE INTO sys_user
        (username, password_hash, nickname, role_id, status, is_super)
      VALUES (?, ?, '超级管理员', ?, 1, 1)
    `).run(adminUsername, hashPassword(adminPassword), adminRole.id);

    const insertFunction = db.prepare(`
      INSERT OR IGNORE INTO sys_function
        (parent_id, icon, name, route, sort_order, status, function_group)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `);

    TOP_LEVEL_FUNCTIONS.forEach((item) => {
      insertFunction.run(null, item.icon, item.name, item.route, item.sort, item.group);
    });

    CHILD_FUNCTIONS.forEach((item) => {
      const parent = db.prepare('SELECT id FROM sys_function WHERE route = ?').get(item.parentRoute);
      insertFunction.run(parent.id, 'circle', item.name, item.route, item.sort, 'management');
    });

    const allFunctions = db.prepare('SELECT id FROM sys_function').all();
    const topFunctions = db.prepare('SELECT id, function_group FROM sys_function WHERE parent_id IS NULL ORDER BY sort_order').all();
    const bindFunction = db.prepare('INSERT OR IGNORE INTO sys_role_function (role_id, function_id) VALUES (?, ?)');
    const insertMenu = db.prepare('INSERT OR IGNORE INTO sys_menu (function_id, role_id, sort_order) VALUES (?, ?, ?)');

    allFunctions.forEach((item) => bindFunction.run(adminRole.id, item.id));
    topFunctions.forEach((item, index) => insertMenu.run(item.id, adminRole.id, (index + 1) * 10));

    topFunctions.filter((item) => item.function_group === 'workspace').forEach((item, index) => {
      bindFunction.run(userRole.id, item.id);
      insertMenu.run(item.id, userRole.id, (index + 1) * 10);
    });

    db.prepare("INSERT INTO app_meta (key, value) VALUES ('seed_version', '1')").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function seedBusinessModules(db) {
  const currentVersion = db.prepare("SELECT value FROM app_meta WHERE key = 'business_modules_version'").get();
  if (Number(currentVersion?.value || 0) >= 1) return;

  const businessRoutes = new Set([
    '/admin#sources',
    '/admin#collections',
    '/admin#warehouse',
    '/admin#models'
  ]);

  db.exec('BEGIN IMMEDIATE');
  try {
    const insertFunction = db.prepare(`
      INSERT OR IGNORE INTO sys_function
        (parent_id, icon, name, route, sort_order, status, function_group)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `);

    TOP_LEVEL_FUNCTIONS.filter((item) => businessRoutes.has(item.route)).forEach((item) => {
      insertFunction.run(null, item.icon, item.name, item.route, item.sort, item.group);
    });
    CHILD_FUNCTIONS.filter((item) => businessRoutes.has(item.parentRoute)).forEach((item) => {
      const parent = db.prepare('SELECT id FROM sys_function WHERE route = ?').get(item.parentRoute);
      if (parent) insertFunction.run(parent.id, 'circle', item.name, item.route, item.sort, 'management');
    });

    const adminRole = db.prepare("SELECT id FROM sys_role WHERE role_code = 'admin' COLLATE NOCASE").get();
    if (adminRole) {
      const businessFunctions = db.prepare(`
        SELECT child.id
        FROM sys_function child
        LEFT JOIN sys_function parent ON parent.id = child.parent_id
        WHERE child.route IN (${[...businessRoutes].map(() => '?').join(',')})
           OR parent.route IN (${[...businessRoutes].map(() => '?').join(',')})
      `).all(...businessRoutes, ...businessRoutes);
      const bindFunction = db.prepare('INSERT OR IGNORE INTO sys_role_function (role_id, function_id) VALUES (?, ?)');
      businessFunctions.forEach((item) => bindFunction.run(adminRole.id, item.id));

      const insertMenu = db.prepare('INSERT OR IGNORE INTO sys_menu (function_id, role_id, sort_order) VALUES (?, ?, ?)');
      TOP_LEVEL_FUNCTIONS.filter((item) => businessRoutes.has(item.route)).forEach((item) => {
        const functionItem = db.prepare('SELECT id FROM sys_function WHERE route = ?').get(item.route);
        if (functionItem) insertMenu.run(functionItem.id, adminRole.id, item.sort);
      });
    }

    const insertSource = db.prepare(`
      INSERT OR IGNORE INTO biz_source
        (code, name, type, endpoint, auth_type, auth_config, status, description, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertSource.run(
      'customer_db', '客户主库', 'db', 'mysql://10.0.1.8:3306/customer', 'basic',
      '{"user":"reader","password":"***"}', 'active',
      '客户中心 OLTP 主库，只读账号读取会员与订单基础表',
      '2026-01-02 10:00:00', '2026-01-02 10:00:00'
    );
    insertSource.run(
      'weather_api', '气象局开放API', 'api', 'https://api.weather.gov/v1/stations', 'token',
      '{"header":"X-API-Key","value":"***"}', 'active',
      '气象局对外开放数据接口，每小时拉取站点气象观测数据',
      '2026-01-03 11:20:00', '2026-01-03 11:20:00'
    );
    insertSource.run(
      'log_stream', '运维日志流', 'stream', 'kafka://10.0.2.5:9092/ops-logs', 'none',
      '{}', 'inactive', 'Kafka 运维日志主题，2026 Q2 起停止采集',
      '2026-01-05 09:12:00', '2026-02-08 14:00:00'
    );

    const customerSource = db.prepare("SELECT id FROM biz_source WHERE code = 'customer_db' COLLATE NOCASE").get();
    const weatherSource = db.prepare("SELECT id FROM biz_source WHERE code = 'weather_api' COLLATE NOCASE").get();
    const insertCollection = db.prepare(`
      INSERT OR IGNORE INTO biz_collection
        (code, name, source_id, schedule_type, cron_expr, interval_sec, target_table,
         fields_schema, status, last_run_at, last_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertCollection.run(
      'customer_sync', '客户主库日同步', customerSource?.id || null, 'cron', '0 2 * * *', 0,
      'dwd_customer_full',
      '[{"src":"cust_id","dst":"id"},{"src":"mobile","dst":"phone"},{"src":"reg_at","dst":"register_at"}]',
      'running', '2026-07-12 02:00:00', 'success', '2026-01-08 10:00:00', '2026-07-12 02:00:00'
    );
    insertCollection.run(
      'weather_hour', '气象数据时拉取', weatherSource?.id || null, 'interval', '', 3600,
      'ods_weather_station',
      '[{"src":"station_id","dst":"sid"},{"src":"temp","dst":"temperature"},{"src":"humidity","dst":"humidity"}]',
      'running', '2026-07-13 06:00:00', 'success', '2026-01-10 14:00:00', '2026-07-13 06:00:00'
    );

    const insertDataset = db.prepare(`
      INSERT OR IGNORE INTO biz_warehouse_dataset
        (code, name, source_type, storage, schema_fields, row_count, size_mb,
         owner, status, description, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertDataset.run(
      'dwd_customer_full', '客户事实宽表', 'internal', 'database',
      '[{"name":"id","type":"bigint"},{"name":"phone","type":"string"},{"name":"register_at","type":"datetime"}]',
      1842231, 524, '数据中台', 'active',
      '客户维度明细宽表，由 customer_sync 每日全量刷新',
      '2026-01-08 10:00:00', '2026-07-12 02:18:00'
    );
    insertDataset.run(
      'ods_weather_station', '气象站点原始表', 'external', 'database',
      '[{"name":"sid","type":"string"},{"name":"temperature","type":"double"},{"name":"humidity","type":"double"}]',
      89321, 38, '气象业务组', 'active',
      '气象局 API 拉取后落地的原始观测记录',
      '2026-01-10 14:00:00', '2026-07-13 06:01:00'
    );

    const customerDataset = db.prepare("SELECT id FROM biz_warehouse_dataset WHERE code = 'dwd_customer_full' COLLATE NOCASE").get();
    const weatherDataset = db.prepare("SELECT id FROM biz_warehouse_dataset WHERE code = 'ods_weather_station' COLLATE NOCASE").get();
    const insertModel = db.prepare(`
      INSERT OR IGNORE INTO biz_model
        (code, name, algo, version, source_dataset_id, features, target, status,
         metrics, trained_at, served_at, description, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertModel.run(
      'churn_xgb_v1', '客户流失预警 XGB v1', 'xgboost', 'v1.2.0', customerDataset?.id || null,
      '["register_age_days","order_count_30d","login_count_14d","complaint_count"]',
      'is_churn', 'serving', '{"auc":0.83,"lift":2.1}',
      '2026-06-20 18:00:00', '2026-07-01 10:00:00',
      '客户流失预警梯度提升模型，2026 Q2 已上线推理服务',
      '2026-06-20 18:00:00', '2026-07-01 10:00:00'
    );
    insertModel.run(
      'weather_lstm_v0', '气温预测 LSTM v0', 'transformer', 'v0.3.1', weatherDataset?.id || null,
      '["temp_lag_1h","temp_lag_2h","humidity"]', 'temp_next_1h', 'training', '{"rmse":1.94}',
      null, null, '基于 LSTM 的气温时序预测实验模型，目前在训练迭代中',
      '2026-01-15 10:00:00', '2026-01-15 10:00:00'
    );

    db.prepare(`
      INSERT INTO app_meta (key, value) VALUES ('business_modules_version', '1')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = {
  MANAGEMENT_ROUTES,
  createDatabase
};
