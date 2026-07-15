const express = require('express');
const session = require('express-session');
const crypto = require('node:crypto');
const path = require('path');
const { createDatabase, MANAGEMENT_ROUTES } = require('./database');
const { createCsrfToken, hashPassword } = require('./security');
const { registerAdvancedFeatureRoutes } = require('./advanced_features');

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createApp(options = {}) {
  const projectRoot = path.resolve(__dirname, '..');
  const publicDir = path.join(projectRoot, 'public');
  const dbPath = options.dbPath || process.env.DB_PATH || path.join(projectRoot, 'data', 'permissions.db');
  const database = createDatabase(dbPath, {
    adminUsername: process.env.DEMO_USERNAME || 'admin',
    adminPassword: process.env.DEMO_PASSWORD || 'admin123'
  });
  const { db } = database;
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(session({
    secret: options.sessionSecret || process.env.SESSION_SECRET || EPHEMERAL_SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: options.secureCookies ?? (process.env.NODE_ENV === 'production'),
      maxAge: 24 * 60 * 60 * 1000
    }
  }));

  app.use((req, res, next) => {
    if (!req.session.csrfToken) req.session.csrfToken = createCsrfToken();
    req.currentUser = req.session.userId ? database.getUserById(req.session.userId) : null;
    if (req.session.userId && !req.currentUser) delete req.session.userId;
    next();
  });

  function route(handler) {
    return (req, res, next) => {
      try {
        const result = handler(req, res, next);
        if (result && typeof result.catch === 'function') result.catch(next);
      } catch (error) {
        next(error);
      }
    };
  }

  function requireCsrf(req, res, next) {
    const token = req.get('x-csrf-token');
    if (!token || token !== req.session.csrfToken) {
      return res.status(403).json({ success: false, message: '请求校验失败，请刷新页面后重试' });
    }
    next();
  }

  function requirePageAuth(req, res, next) {
    if (req.currentUser) return next();
    return res.redirect('/login');
  }

  function requireAdminPage(req, res, next) {
    if (!req.currentUser) return res.redirect('/login');
    if (!database.canAccessAdmin(req.currentUser)) {
      return res.status(403).send('无权访问系统管理');
    }
    return next();
  }

  function requireAdvancedPage(req, res, next) {
    if (!req.currentUser) return res.redirect('/login');
    if (Number(req.currentUser.is_super) === 1) return next();
    const advancedPermissions = ['/admin#employees', '/admin#llm-engines', '/admin#outlook', '/admin#content-warehouse', '/admin#deep-collect'];
    if (advancedPermissions.some((permission) => database.hasPermission(req.currentUser, permission))) return next();
    return res.status(403).send('无权访问智能运营管理台');
  }

  function requireApiAuth(req, res, next) {
    if (req.currentUser) return next();
    return res.status(401).json({ success: false, message: '登录状态已失效' });
  }

  function requireAdminAccess(req, res, next) {
    if (!req.currentUser) return res.status(401).json({ success: false, message: '登录状态已失效' });
    if (!database.canAccessAdmin(req.currentUser)) {
      return res.status(403).json({ success: false, message: '无权访问系统管理' });
    }
    return next();
  }

  function requirePermission(permission) {
    return (req, res, next) => {
      if (!req.currentUser) return res.status(401).json({ success: false, message: '登录状态已失效' });
      if (!database.hasPermission(req.currentUser, permission)) {
        return res.status(403).json({ success: false, message: '当前角色没有此模块权限' });
      }
      return next();
    };
  }

  app.get('/', (req, res) => {
    res.redirect(req.currentUser ? '/chat' : '/login');
  });

  app.get('/login', (req, res) => {
    if (req.currentUser) return res.redirect('/chat');
    return res.sendFile(path.join(publicDir, 'login.html'));
  });

  // 用户侧智能问数新增页面。保留既有 /dashboard 作为运行总览，避免破坏已有工作流。
  app.get('/register', (req, res) => {
    if (req.currentUser) return res.redirect('/chat');
    return res.sendFile(path.join(publicDir, 'register.html'));
  });
  app.get(['/chat', '/index'], requirePageAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'chat.html'));
  });
  app.get(['/chat.html', '/index.html'], requirePageAuth, (req, res) => res.redirect('/chat'));
  app.get(['/history', '/history.html'], requirePageAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'history.html'));
  });
  app.get(['/report', '/report.html'], requirePageAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'report.html'));
  });
  app.get(['/employee', '/employee.html'], requirePageAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'employee.html'));
  });

  app.get('/dashboard', requirePageAuth, (req, res) => {
    res.sendFile(path.join(publicDir, 'dashboard.html'));
  });

  app.get('/dashboard.html', requirePageAuth, (req, res) => res.redirect('/dashboard'));

  app.get('/admin', requireAdminPage, (req, res) => {
    res.sendFile(path.join(publicDir, 'admin.html'));
  });
  app.get('/admin.html', requireAdminPage, (req, res) => res.redirect('/admin'));
  app.get(['/admin/advanced', '/admin/advanced.html'], requireAdvancedPage, (req, res) => {
    res.sendFile(path.join(publicDir, 'advanced-admin.html'));
  });
  app.get(['/admin/dashboard', '/admin/dashboard.html'], requireAdvancedPage, (req, res) => {
    res.sendFile(path.join(publicDir, 'big-screen.html'));
  });
  app.get(['/admin/sentiment', '/admin/sentiment.html'], requireAdvancedPage, (req, res) => {
    res.sendFile(path.join(publicDir, 'sentiment-screen.html'));
  });
  app.get(['/advanced-admin', '/advanced-admin.html'], requireAdvancedPage, (req, res) => {
    res.redirect('/admin/advanced');
  });
  app.get(['/big-screen', '/big-screen.html'], requireAdvancedPage, (req, res) => {
    res.sendFile(path.join(publicDir, 'big-screen.html'));
  });
  app.get(['/sentiment-screen', '/sentiment-screen.html'], requireAdvancedPage, (req, res) => {
    res.sendFile(path.join(publicDir, 'sentiment-screen.html'));
  });
  app.get('/admin/login', (req, res) => res.redirect(req.currentUser ? '/admin' : '/login'));
  app.get([
    '/admin/model', '/admin/employees', '/admin/outlook', '/admin/outlook/sources', '/admin/outlook/collect',
    '/admin/data/warehouse', '/admin/data', '/admin/collect'
  ], requireAdvancedPage, (req, res) => {
    const advancedSections = {
      '/admin/model': 'models',
      '/admin/employees': 'employees',
      '/admin/outlook': 'outlook',
      '/admin/outlook/sources': 'outlook',
      '/admin/outlook/collect': 'outlook',
      '/admin/data/warehouse': 'warehouse',
      '/admin/data': 'warehouse',
      '/admin/collect': 'deep'
    };
    res.redirect(`/admin/advanced#${advancedSections[req.path] || 'models'}`);
  });
  app.get([
    '/admin/user', '/admin/role', '/admin/function', '/admin/menu',
    '/admin/sources', '/admin/collections', '/admin/warehouse', '/admin/models'
  ], requireAdminPage, (req, res) => {
    const sectionMap = {
      '/admin/user': 'users',
      '/admin/role': 'roles',
      '/admin/function': 'functions',
      '/admin/menu': 'menus',
      '/admin/sources': 'sources',
      '/admin/collections': 'collections',
      '/admin/warehouse': 'warehouse',
      '/admin/models': 'models'
    };
    res.redirect(`/admin#${sectionMap[req.path]}`);
  });

  app.get('/vendor/lucide.js', (req, res) => {
    res.sendFile(path.join(projectRoot, 'node_modules', 'lucide', 'dist', 'umd', 'lucide.js'));
  });
  app.get('/vendor/chart.js', (req, res) => {
    res.sendFile(path.join(projectRoot, 'node_modules', 'chart.js', 'dist', 'chart.umd.js'));
  });

  app.get('/favicon.ico', (req, res) => {
    res.status(204).end();
  });

  app.get('/api/csrf', (req, res) => {
    res.json({ success: true, token: req.session.csrfToken });
  });

  app.post('/api/login', requireCsrf, route((req, res, next) => {
    const username = cleanText(req.body.username, 50);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!username || !password) throw new ApiError(400, '请输入用户名和密码');

    const user = database.authenticate(username, password);
    if (!user) throw new ApiError(401, '账号或密码错误，或账号已被禁用');

    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.userId = user.id;
      req.session.csrfToken = createCsrfToken();
      return res.json({ success: true, message: '登录成功' });
    });
  }));

  app.post(['/api/logout', '/logout', '/admin/logout'], requireCsrf, (req, res, next) => {
    req.session.destroy((error) => {
      if (error) return next(error);
      res.clearCookie('connect.sid');
      return res.json({ success: true });
    });
  });

  app.get('/api/user', (req, res) => {
    if (!req.currentUser) return res.json({ loggedIn: false });
    return res.json({
      loggedIn: true,
      id: req.currentUser.id,
      username: req.currentUser.username,
      nickname: req.currentUser.nickname,
      roleCode: req.currentUser.role_code,
      roleName: req.currentUser.role_name,
      isSuper: req.currentUser.is_super === 1,
      canAccessAdmin: database.canAccessAdmin(req.currentUser),
      capabilities: {
        sourceView: database.hasPermission(req.currentUser, 'permission:source:view'),
        sourceEdit: database.hasPermission(req.currentUser, 'permission:source:edit'),
        collectView: database.hasPermission(req.currentUser, 'permission:collect:view'),
        collectEdit: database.hasPermission(req.currentUser, 'permission:collect:edit'),
        collectRun: database.hasPermission(req.currentUser, 'permission:collect:run'),
        warehouseView: database.hasPermission(req.currentUser, 'permission:warehouse:view'),
        warehouseEdit: database.hasPermission(req.currentUser, 'permission:warehouse:edit'),
        modelView: database.hasPermission(req.currentUser, 'permission:model:view'),
        modelEdit: database.hasPermission(req.currentUser, 'permission:model:edit'),
        modelOps: database.hasPermission(req.currentUser, 'permission:model:ops')
      }
    });
  });

  app.get('/api/navigation', requireApiAuth, route((req, res) => {
    res.json({ success: true, items: database.getNavigation(req.currentUser) });
  }));

  app.get('/api/stats', requireApiAuth, (req, res) => {
    res.json(getDashboardStats());
  });

  app.get('/api/report/summary', requireApiAuth, route((req, res) => {
    const userId = req.currentUser.id;
    const conversations = db.prepare(`
      SELECT COUNT(*) AS count
      FROM conversations
      WHERE user_id = ?
        AND date(created_at, 'localtime') >= date('now', 'localtime', '-6 days')
    `).get(userId).count;
    const conversationTrend = db.prepare(`
      SELECT date(created_at, 'localtime') AS date, COUNT(*) AS count
      FROM conversations
      WHERE user_id = ?
        AND date(created_at, 'localtime') >= date('now', 'localtime', '-6 days')
      GROUP BY date(created_at, 'localtime')
      ORDER BY date(created_at, 'localtime')
    `).all(userId);
    const activeEmployees = db.prepare("SELECT COUNT(*) AS count FROM digital_employees WHERE status = 'active'").get().count;
    const warehouseTotal = db.prepare('SELECT COUNT(*) AS count FROM content_warehouse').get().count;
    const outlookItems = db.prepare('SELECT COUNT(*) AS count FROM outlook_items').get().count;
    const deepCompleted = db.prepare('SELECT COUNT(*) AS count FROM content_warehouse WHERE deep_collected = 1').get().count;
    const activeModels = db.prepare("SELECT COUNT(*) AS count FROM llm_engines WHERE status = 'active'").get().count;
    const keywordCount = db.prepare("SELECT COUNT(DISTINCT keyword) AS count FROM content_warehouse WHERE keyword <> ''").get().count;
    res.json({
      success: true,
      data: {
        conversations7d: Number(conversations || 0),
        conversationTrend: conversationTrend.map((item) => ({ date: item.date, count: Number(item.count || 0) })),
        activeEmployees: Number(activeEmployees || 0),
        activeModels: Number(activeModels || 0),
        warehouseTotal: Number(warehouseTotal || 0),
        outlookItems: Number(outlookItems || 0),
        deepCompleted: Number(deepCompleted || 0),
        keywordCount: Number(keywordCount || 0)
      }
    });
  }));

  app.get('/api/admin/overview', requireAdminAccess, route((req, res) => {
    const activeUsers = db.prepare('SELECT COUNT(*) AS count FROM sys_user WHERE status = 1').get().count;
    const roles = db.prepare('SELECT COUNT(*) AS count FROM sys_role').get().count;
    const functions = db.prepare('SELECT COUNT(*) AS count FROM sys_function WHERE status = 1').get().count;
    const menus = db.prepare('SELECT COUNT(*) AS count FROM sys_menu').get().count;
    const sources = db.prepare('SELECT COUNT(*) AS count FROM biz_source').get().count;
    const collections = db.prepare('SELECT COUNT(*) AS count FROM biz_collection').get().count;
    const datasets = db.prepare('SELECT COUNT(*) AS count FROM biz_warehouse_dataset').get().count;
    const models = db.prepare('SELECT COUNT(*) AS count FROM biz_model').get().count;
    res.json({ success: true, counts: { activeUsers, roles, functions, menus, sources, collections, datasets, models } });
  }));

  // User management
  app.get('/api/admin/users', requirePermission('/admin#users'), route((req, res) => {
    const { page, pageSize, offset } = getPagination(req.query);
    const keyword = cleanText(req.query.keyword, 80);
    const like = `%${keyword}%`;
    const where = keyword ? 'WHERE u.username LIKE ? OR u.nickname LIKE ? OR u.phone LIKE ?' : '';
    const params = keyword ? [like, like, like] : [];
    const total = db.prepare(`SELECT COUNT(*) AS count FROM sys_user u ${where}`).get(...params).count;
    const items = db.prepare(`
      SELECT u.id, u.username, u.nickname, u.phone, u.email, u.role_id AS roleId,
             u.status, u.is_super AS isSuper, u.created_at AS createdAt,
             r.role_code AS roleCode, r.role_name AS roleName
      FROM sys_user u
      JOIN sys_role r ON r.id = u.role_id
      ${where}
      ORDER BY u.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset);
    const roles = db.prepare(`
      SELECT id, role_code AS roleCode, role_name AS roleName, status
      FROM sys_role ORDER BY is_default DESC, id
    `).all();
    res.json({ success: true, items, roles, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/users/:id', requirePermission('/admin#users'), route((req, res) => {
    const id = positiveInteger(req.params.id, '用户ID');
    const user = db.prepare(`
      SELECT id, username, nickname, phone, email, role_id AS roleId,
             status, is_super AS isSuper, created_at AS createdAt
      FROM sys_user WHERE id = ?
    `).get(id);
    if (!user) throw new ApiError(404, '用户不存在');
    res.json({ success: true, user });
  }));

  app.post('/api/admin/users', requirePermission('/admin#users'), requireCsrf, route((req, res) => {
    const username = cleanText(req.body.username, 50);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const profile = validateUserProfile(req.body);
    if (!/^[\p{L}\p{N}_-]{2,50}$/u.test(username)) {
      throw new ApiError(422, '用户名需为 2-50 位字母、数字、汉字、下划线或短横线');
    }
    if (password.length < 6 || password.length > 128) throw new ApiError(422, '密码长度需为 6-128 位');
    ensureActiveRole(db, profile.roleId);
    if (db.prepare('SELECT 1 FROM sys_user WHERE username = ? COLLATE NOCASE').get(username)) {
      throw new ApiError(409, '用户名已存在');
    }
    const result = db.prepare(`
      INSERT INTO sys_user (username, password_hash, nickname, phone, email, role_id, status, is_super)
      VALUES (?, ?, ?, ?, ?, ?, 1, 0)
    `).run(username, hashPassword(password), profile.nickname, profile.phone, profile.email, profile.roleId);
    res.status(201).json({ success: true, message: '用户创建成功', id: Number(result.lastInsertRowid) });
  }));

  app.patch('/api/admin/users/:id', requirePermission('/admin#users'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '用户ID');
    const existing = db.prepare('SELECT id, is_super AS isSuper FROM sys_user WHERE id = ?').get(id);
    if (!existing) throw new ApiError(404, '用户不存在');
    if (existing.isSuper === 1) throw new ApiError(403, '超级管理员资料不允许修改');
    const profile = validateUserProfile(req.body);
    ensureActiveRole(db, profile.roleId);
    db.prepare(`
      UPDATE sys_user
      SET nickname = ?, phone = ?, email = ?, role_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(profile.nickname, profile.phone, profile.email, profile.roleId, id);
    res.json({ success: true, message: '用户更新成功' });
  }));

  app.patch('/api/admin/users/:id/status', requirePermission('/admin#users'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '用户ID');
    const existing = db.prepare('SELECT id, status, is_super AS isSuper FROM sys_user WHERE id = ?').get(id);
    if (!existing) throw new ApiError(404, '用户不存在');
    if (existing.isSuper === 1) throw new ApiError(403, '超级管理员不能被禁用');
    const nextStatus = req.body.status === undefined ? (existing.status === 1 ? 0 : 1) : binaryStatus(req.body.status);
    db.prepare('UPDATE sys_user SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextStatus, id);
    res.json({ success: true, message: nextStatus ? '用户已启用' : '用户已禁用', status: nextStatus });
  }));

  app.delete('/api/admin/users/:id', requirePermission('/admin#users'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '用户ID');
    const existing = db.prepare('SELECT id, is_super AS isSuper FROM sys_user WHERE id = ?').get(id);
    if (!existing) throw new ApiError(404, '用户不存在');
    if (existing.isSuper === 1) throw new ApiError(403, '超级管理员不能被删除');
    db.prepare('DELETE FROM sys_user WHERE id = ?').run(id);
    res.json({ success: true, message: '用户删除成功' });
  }));

  // Role management
  app.get('/api/admin/roles', requirePermission('/admin#roles'), route((req, res) => {
    const { page, pageSize, offset } = getPagination(req.query);
    const keyword = cleanText(req.query.keyword, 80);
    const like = `%${keyword}%`;
    const where = keyword ? 'WHERE r.role_code LIKE ? OR r.role_name LIKE ?' : '';
    const params = keyword ? [like, like] : [];
    const total = db.prepare(`SELECT COUNT(*) AS count FROM sys_role r ${where}`).get(...params).count;
    const items = db.prepare(`
      SELECT r.id, r.role_code AS roleCode, r.role_name AS roleName, r.description,
             r.status, r.is_default AS isDefault, r.created_at AS createdAt,
             COUNT(DISTINCT u.id) AS userCount,
             COUNT(DISTINCT rf.function_id) AS functionCount
      FROM sys_role r
      LEFT JOIN sys_user u ON u.role_id = r.id
      LEFT JOIN sys_role_function rf ON rf.role_id = r.id
      ${where}
      GROUP BY r.id
      ORDER BY r.is_default DESC, r.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset);
    res.json({ success: true, items, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/roles/:id', requirePermission('/admin#roles'), route((req, res) => {
    const id = positiveInteger(req.params.id, '角色ID');
    const roleItem = db.prepare(`
      SELECT id, role_code AS roleCode, role_name AS roleName, description,
             status, is_default AS isDefault
      FROM sys_role WHERE id = ?
    `).get(id);
    if (!roleItem) throw new ApiError(404, '角色不存在');
    res.json({ success: true, role: roleItem });
  }));

  app.post('/api/admin/roles', requirePermission('/admin#roles'), requireCsrf, route((req, res) => {
    const roleCode = cleanText(req.body.roleCode, 50);
    const roleName = cleanText(req.body.roleName, 100);
    const description = cleanText(req.body.description, 255);
    if (!/^[a-z][a-z0-9_-]{1,49}$/i.test(roleCode)) throw new ApiError(422, '角色编码格式不正确');
    if (!roleName) throw new ApiError(422, '请输入角色名称');
    if (db.prepare('SELECT 1 FROM sys_role WHERE role_code = ? COLLATE NOCASE').get(roleCode)) {
      throw new ApiError(409, '角色编码已存在');
    }
    const result = db.prepare(`
      INSERT INTO sys_role (role_code, role_name, description, status, is_default)
      VALUES (?, ?, ?, 1, 0)
    `).run(roleCode, roleName, description);
    res.status(201).json({ success: true, message: '角色创建成功', id: Number(result.lastInsertRowid) });
  }));

  app.patch('/api/admin/roles/:id', requirePermission('/admin#roles'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '角色ID');
    const existing = getRole(db, id);
    if (existing.isDefault === 1) throw new ApiError(403, '默认角色不允许修改');
    const roleName = cleanText(req.body.roleName, 100);
    const description = cleanText(req.body.description, 255);
    if (!roleName) throw new ApiError(422, '请输入角色名称');
    db.prepare(`
      UPDATE sys_role SET role_name = ?, description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(roleName, description, id);
    res.json({ success: true, message: '角色更新成功' });
  }));

  app.patch('/api/admin/roles/:id/status', requirePermission('/admin#roles'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '角色ID');
    const existing = getRole(db, id);
    if (existing.isDefault === 1) throw new ApiError(403, '默认角色状态不允许修改');
    const nextStatus = req.body.status === undefined ? (existing.status === 1 ? 0 : 1) : binaryStatus(req.body.status);
    db.prepare('UPDATE sys_role SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextStatus, id);
    res.json({ success: true, message: nextStatus ? '角色已启用' : '角色已禁用', status: nextStatus });
  }));

  app.delete('/api/admin/roles/:id', requirePermission('/admin#roles'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '角色ID');
    const existing = getRole(db, id);
    if (existing.isDefault === 1) throw new ApiError(403, '默认角色不允许删除');
    const userCount = db.prepare('SELECT COUNT(*) AS count FROM sys_user WHERE role_id = ?').get(id).count;
    if (userCount > 0) throw new ApiError(409, '该角色仍有用户，请先调整用户角色');
    db.prepare('DELETE FROM sys_role WHERE id = ?').run(id);
    res.json({ success: true, message: '角色删除成功' });
  }));

  app.get('/api/admin/roles/:id/functions', requirePermission('/admin#roles'), route((req, res) => {
    const id = positiveInteger(req.params.id, '角色ID');
    getRole(db, id);
    const functionIds = db.prepare('SELECT function_id AS functionId FROM sys_role_function WHERE role_id = ?').all(id)
      .map((item) => item.functionId);
    res.json({ success: true, functionIds });
  }));

  app.put('/api/admin/roles/:id/functions', requirePermission('/admin#roles'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '角色ID');
    getRole(db, id);
    const requestedIds = integerArray(req.body.functionIds);
    const validIds = expandAndValidateFunctionIds(db, requestedIds);
    database.transaction(() => {
      db.prepare('DELETE FROM sys_role_function WHERE role_id = ?').run(id);
      const insert = db.prepare('INSERT INTO sys_role_function (role_id, function_id) VALUES (?, ?)');
      validIds.forEach((functionId) => insert.run(id, functionId));
      db.prepare(`
        DELETE FROM sys_menu
        WHERE role_id = ? AND function_id NOT IN (
          SELECT function_id FROM sys_role_function WHERE role_id = ?
        )
      `).run(id, id);
    });
    res.json({ success: true, message: '角色功能已更新', functionIds: validIds });
  }));

  // Function management
  app.get('/api/admin/functions/tree', requirePermission('/admin#functions'), route((req, res) => {
    res.json({ success: true, tree: buildFunctionTree(db) });
  }));

  app.get('/api/admin/functions', requirePermission('/admin#functions'), route((req, res) => {
    const { page, pageSize, offset } = getPagination(req.query);
    const keyword = cleanText(req.query.keyword, 80);
    const like = `%${keyword}%`;
    const where = keyword ? 'WHERE f.name LIKE ?' : '';
    const params = keyword ? [like] : [];
    const total = db.prepare(`SELECT COUNT(*) AS count FROM sys_function f ${where}`).get(...params).count;
    const items = db.prepare(`
      SELECT f.id, f.parent_id AS parentId, p.name AS parentName, f.icon, f.name,
             f.route, f.sort_order AS sortOrder, f.status,
             f.function_group AS functionGroup, f.created_at AS createdAt
      FROM sys_function f
      LEFT JOIN sys_function p ON p.id = f.parent_id
      ${where}
      ORDER BY COALESCE(p.sort_order, f.sort_order),
               CASE WHEN f.parent_id IS NULL THEN 0 ELSE 1 END,
               f.sort_order, f.id
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset);
    res.json({ success: true, items, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/functions/:id', requirePermission('/admin#functions'), route((req, res) => {
    const id = positiveInteger(req.params.id, '功能ID');
    const functionItem = getFunction(db, id);
    res.json({ success: true, function: functionItem });
  }));

  app.post('/api/admin/functions', requirePermission('/admin#functions'), requireCsrf, route((req, res) => {
    const input = validateFunctionInput(db, req.body, null);
    ensureUniqueRoute(db, input.route, null);
    const result = db.prepare(`
      INSERT INTO sys_function
        (parent_id, icon, name, route, sort_order, status, function_group)
      VALUES (?, ?, ?, ?, ?, 1, ?)
    `).run(input.parentId, input.icon, input.name, input.route, input.sortOrder, input.functionGroup);
    res.status(201).json({ success: true, message: '功能创建成功', id: Number(result.lastInsertRowid) });
  }));

  app.patch('/api/admin/functions/:id', requirePermission('/admin#functions'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '功能ID');
    const existing = getFunction(db, id);
    const input = validateFunctionInput(db, req.body, id);
    if (input.parentId && existing.parentId === null) {
      const childCount = db.prepare('SELECT COUNT(*) AS count FROM sys_function WHERE parent_id = ?').get(id).count;
      if (childCount > 0) throw new ApiError(422, '包含子功能的一级功能不能改为二级功能');
    }
    ensureUniqueRoute(db, input.route, id);
    db.prepare(`
      UPDATE sys_function
      SET parent_id = ?, icon = ?, name = ?, route = ?, sort_order = ?,
          function_group = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(input.parentId, input.icon, input.name, input.route, input.sortOrder, input.functionGroup, id);
    res.json({ success: true, message: '功能更新成功' });
  }));

  app.patch('/api/admin/functions/:id/status', requirePermission('/admin#functions'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '功能ID');
    const existing = getFunction(db, id);
    const nextStatus = req.body.status === undefined ? (existing.status === 1 ? 0 : 1) : binaryStatus(req.body.status);
    database.transaction(() => {
      db.prepare('UPDATE sys_function SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextStatus, id);
      if (nextStatus === 0) {
        db.prepare('DELETE FROM sys_menu WHERE function_id = ?').run(id);
      }
    });
    res.json({ success: true, message: nextStatus ? '功能已启用' : '功能已禁用', status: nextStatus });
  }));

  app.delete('/api/admin/functions/:id', requirePermission('/admin#functions'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '功能ID');
    getFunction(db, id);
    db.prepare('DELETE FROM sys_function WHERE id = ?').run(id);
    res.json({ success: true, message: '功能及关联配置已删除' });
  }));

  // Menu management
  app.get('/api/admin/menus', requirePermission('/admin#menus'), route((req, res) => {
    const roles = db.prepare(`
      SELECT id, role_code AS roleCode, role_name AS roleName, status
      FROM sys_role ORDER BY is_default DESC, id
    `).all();
    const roleId = req.query.roleId ? positiveInteger(req.query.roleId, '角色ID') : roles[0]?.id;
    if (!roleId) throw new ApiError(404, '暂无可配置角色');
    getRole(db, roleId);
    const functions = db.prepare(`
      SELECT f.id, f.icon, f.name, f.route, f.status,
             f.function_group AS functionGroup,
             CASE WHEN rf.id IS NULL THEN 0 ELSE 1 END AS permitted,
             m.id AS menuId, m.sort_order AS menuSort
      FROM sys_function f
      LEFT JOIN sys_role_function rf ON rf.function_id = f.id AND rf.role_id = ?
      LEFT JOIN sys_menu m ON m.function_id = f.id AND m.role_id = ?
      WHERE f.parent_id IS NULL
      ORDER BY CASE WHEN m.id IS NULL THEN 1 ELSE 0 END, m.sort_order, f.sort_order
    `).all(roleId, roleId);
    const selectedIds = functions.filter((item) => item.menuId).map((item) => item.id);
    res.json({
      success: true,
      roleId,
      roles,
      functions,
      selectedIds,
      preview: buildMenuPreview(db, roleId)
    });
  }));

  app.put('/api/admin/menus/:roleId', requirePermission('/admin#menus'), requireCsrf, route((req, res) => {
    const roleId = positiveInteger(req.params.roleId, '角色ID');
    getRole(db, roleId);
    const functionIds = integerArray(req.body.functionIds);
    const uniqueIds = [...new Set(functionIds)];
    validateMenuFunctions(db, roleId, uniqueIds);
    database.transaction(() => {
      db.prepare('DELETE FROM sys_menu WHERE role_id = ?').run(roleId);
      const insert = db.prepare('INSERT INTO sys_menu (function_id, role_id, sort_order) VALUES (?, ?, ?)');
      uniqueIds.forEach((functionId, index) => insert.run(functionId, roleId, (index + 1) * 10));
    });
    res.json({ success: true, message: '角色菜单已保存', preview: buildMenuPreview(db, roleId) });
  }));

  app.put('/api/admin/menus/:roleId/order', requirePermission('/admin#menus'), requireCsrf, route((req, res) => {
    const roleId = positiveInteger(req.params.roleId, '角色ID');
    getRole(db, roleId);
    const menuIds = integerArray(req.body.menuIds);
    const current = db.prepare('SELECT id FROM sys_menu WHERE role_id = ? ORDER BY sort_order, id').all(roleId).map((item) => item.id);
    if (menuIds.length !== current.length || menuIds.some((id) => !current.includes(id))) {
      throw new ApiError(422, '菜单排序数据不完整');
    }
    database.transaction(() => {
      const update = db.prepare('UPDATE sys_menu SET sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND role_id = ?');
      menuIds.forEach((menuId, index) => update.run((index + 1) * 10, menuId, roleId));
    });
    res.json({ success: true, message: '菜单排序已更新' });
  }));

  app.get('/api/admin/menus/:roleId/preview', requirePermission('/admin#menus'), route((req, res) => {
    const roleId = positiveInteger(req.params.roleId, '角色ID');
    getRole(db, roleId);
    res.json({ success: true, menuTree: buildMenuPreview(db, roleId) });
  }));

  // Source management
  app.get('/api/admin/sources', requirePermission('permission:source:view'), route((req, res) => {
    const { page, pageSize, offset } = getPagination(req.query);
    const keyword = cleanText(req.query.keyword ?? req.query.search, 80);
    const like = `%${keyword}%`;
    const where = keyword ? 'WHERE s.code LIKE ? OR s.name LIKE ?' : '';
    const params = keyword ? [like, like] : [];
    const total = db.prepare(`SELECT COUNT(*) AS count FROM biz_source s ${where}`).get(...params).count;
    const items = db.prepare(`
      SELECT s.*,
             (SELECT COUNT(*) FROM biz_collection c WHERE c.source_id = s.id) AS collection_count
      FROM biz_source s
      ${where}
      ORDER BY s.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset).map(sourceListRecord);
    res.json({ success: true, items, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/sources/:id', requirePermission('permission:source:view'), route((req, res) => {
    const id = positiveInteger(req.params.id, '瞭源ID');
    const source = getSource(db, id);
    if (!database.hasPermission(req.currentUser, 'permission:source:edit')) {
      source.authConfig = null;
      source.authConfigRestricted = true;
    }
    const collections = db.prepare(`
      SELECT c.id, c.code, c.name, c.schedule_type AS scheduleType,
             c.cron_expr AS cronExpr, c.interval_sec AS intervalSec,
             c.target_table AS targetTable, c.status
      FROM biz_collection c
      WHERE c.source_id = ?
      ORDER BY c.id DESC
    `).all(id);
    res.json({ success: true, source, collections });
  }));

  app.post('/api/admin/sources', requirePermission('permission:source:edit'), requireCsrf, route((req, res) => {
    const input = validateSourceInput(req.body);
    ensureUniqueBusinessCode(db, 'biz_source', input.code, null, '瞭源');
    const result = db.prepare(`
      INSERT INTO biz_source
        (code, name, type, endpoint, auth_type, auth_config, status, description)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.code, input.name, input.type, input.endpoint, input.authType,
      input.authConfig, input.status, input.description
    );
    const source = getSource(db, Number(result.lastInsertRowid));
    res.status(201).json({ success: true, message: '瞭源创建成功', id: source.id, source });
  }));

  app.patch('/api/admin/sources/:id', requirePermission('permission:source:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '瞭源ID');
    const existing = getSource(db, id);
    const input = validateSourceInput(req.body, existing);
    ensureUniqueBusinessCode(db, 'biz_source', input.code, id, '瞭源');
    db.prepare(`
      UPDATE biz_source
      SET code = ?, name = ?, type = ?, endpoint = ?, auth_type = ?, auth_config = ?,
          status = ?, description = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      input.code, input.name, input.type, input.endpoint, input.authType,
      input.authConfig, input.status, input.description, id
    );
    res.json({ success: true, message: '瞭源更新成功', source: getSource(db, id) });
  }));

  app.delete('/api/admin/sources/:id', requirePermission('permission:source:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '瞭源ID');
    getSource(db, id);
    const collectionCount = db.prepare('SELECT COUNT(*) AS count FROM biz_collection WHERE source_id = ?').get(id).count;
    if (collectionCount > 0) throw new ApiError(409, '该瞭源仍有关联采集任务，请先调整或删除采集任务');
    db.prepare('DELETE FROM biz_source WHERE id = ?').run(id);
    res.json({ success: true, message: '瞭源删除成功' });
  }));

  // Collection management
  app.get('/api/admin/collections', requirePermission('permission:collect:view'), route((req, res) => {
    const { page, pageSize, offset } = getPagination(req.query);
    const keyword = cleanText(req.query.keyword ?? req.query.search, 80);
    const like = `%${keyword}%`;
    const where = keyword ? 'WHERE c.code LIKE ? OR c.name LIKE ?' : '';
    const params = keyword ? [like, like] : [];
    const total = db.prepare(`SELECT COUNT(*) AS count FROM biz_collection c ${where}`).get(...params).count;
    const items = db.prepare(`
      SELECT c.*, s.name AS source_name,
             (SELECT COUNT(*) FROM biz_collection_history h WHERE h.collection_id = c.id) AS history_count
      FROM biz_collection c
      LEFT JOIN biz_source s ON s.id = c.source_id
      ${where}
      ORDER BY c.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset).map(collectionRecord);
    res.json({ success: true, items, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/collections/options', requirePermission('permission:collect:edit'), route((req, res) => {
    const items = db.prepare(`
      SELECT id, code, name, CASE status WHEN 'active' THEN 1 ELSE 0 END AS status
      FROM biz_source
      ORDER BY status DESC, name COLLATE NOCASE, id
    `).all();
    res.json({ success: true, items });
  }));

  app.get('/api/admin/collections/:id/history', requirePermission('permission:collect:view'), route((req, res) => {
    const id = positiveInteger(req.params.id, '采集任务ID');
    const collection = getCollection(db, id);
    const { page, pageSize, offset } = getPagination(req.query);
    const total = db.prepare('SELECT COUNT(*) AS count FROM biz_collection_history WHERE collection_id = ?').get(id).count;
    const items = db.prepare(`
      SELECT id, collection_id AS collectionId, started_at AS startedAt, status, rows
      FROM biz_collection_history
      WHERE collection_id = ?
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `).all(id, pageSize, offset);
    res.json({ success: true, collection, items, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/collections/:id', requirePermission('permission:collect:view'), route((req, res) => {
    const id = positiveInteger(req.params.id, '采集任务ID');
    const collection = getCollection(db, id);
    const source = collection.sourceId ? db.prepare(`
      SELECT id, code, name, CASE status WHEN 'active' THEN 1 ELSE 0 END AS status
      FROM biz_source WHERE id = ?
    `).get(collection.sourceId) : null;
    const history = db.prepare(`
      SELECT id, collection_id AS collectionId, started_at AS startedAt, status, rows
      FROM biz_collection_history
      WHERE collection_id = ?
      ORDER BY id DESC
      LIMIT 20
    `).all(id);
    res.json({ success: true, collection, source, history });
  }));

  app.post('/api/admin/collections', requirePermission('permission:collect:edit'), requireCsrf, route((req, res) => {
    const input = validateCollectionInput(db, req.body);
    ensureUniqueBusinessCode(db, 'biz_collection', input.code, null, '采集任务');
    const result = db.prepare(`
      INSERT INTO biz_collection
        (code, name, source_id, schedule_type, cron_expr, interval_sec,
         target_table, fields_schema, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.code, input.name, input.sourceId, input.scheduleType, input.cronExpr,
      input.intervalSec, input.targetTable, input.fieldsSchema, input.status
    );
    const collection = getCollection(db, Number(result.lastInsertRowid));
    res.status(201).json({ success: true, message: '采集任务创建成功', id: collection.id, collection });
  }));

  app.patch('/api/admin/collections/:id', requirePermission('permission:collect:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '采集任务ID');
    const existing = getCollection(db, id);
    const input = validateCollectionInput(db, req.body, existing);
    ensureUniqueBusinessCode(db, 'biz_collection', input.code, id, '采集任务');
    db.prepare(`
      UPDATE biz_collection
      SET code = ?, name = ?, source_id = ?, schedule_type = ?, cron_expr = ?,
          interval_sec = ?, target_table = ?, fields_schema = ?, status = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      input.code, input.name, input.sourceId, input.scheduleType, input.cronExpr,
      input.intervalSec, input.targetTable, input.fieldsSchema, input.status, id
    );
    res.json({ success: true, message: '采集任务更新成功', collection: getCollection(db, id) });
  }));

  app.delete('/api/admin/collections/:id', requirePermission('permission:collect:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '采集任务ID');
    getCollection(db, id);
    db.prepare('DELETE FROM biz_collection WHERE id = ?').run(id);
    res.json({ success: true, message: '采集任务及执行历史已删除' });
  }));

  app.post('/api/admin/collections/:id/run', requirePermission('permission:collect:run'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '采集任务ID');
    getCollection(db, id);
    const run = database.transaction(() => {
      const result = db.prepare(`
        INSERT INTO biz_collection_history (collection_id, status, rows)
        VALUES (?, 'success', 0)
      `).run(id);
      const history = db.prepare(`
        SELECT id, collection_id AS collectionId, started_at AS startedAt, status, rows
        FROM biz_collection_history WHERE id = ?
      `).get(Number(result.lastInsertRowid));
      db.prepare(`
        UPDATE biz_collection
        SET last_run_at = ?, last_status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(history.startedAt, history.status, id);
      return history;
    });
    res.json({ success: true, message: '采集任务执行成功', run, collection: getCollection(db, id) });
  }));

  // Warehouse management
  app.get('/api/admin/warehouse', requirePermission('permission:warehouse:view'), route((req, res) => {
    const { page, pageSize, offset } = getPagination(req.query);
    const keyword = cleanText(req.query.keyword ?? req.query.search, 80);
    const like = `%${keyword}%`;
    const where = keyword ? 'WHERE d.code LIKE ? OR d.name LIKE ?' : '';
    const params = keyword ? [like, like] : [];
    const total = db.prepare(`SELECT COUNT(*) AS count FROM biz_warehouse_dataset d ${where}`).get(...params).count;
    const items = db.prepare(`
      SELECT d.*,
             (SELECT COUNT(*) FROM biz_model m WHERE m.source_dataset_id = d.id) AS model_count
      FROM biz_warehouse_dataset d
      ${where}
      ORDER BY d.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset).map(datasetRecord);
    res.json({ success: true, items, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/warehouse/:id', requirePermission('permission:warehouse:view'), route((req, res) => {
    const id = positiveInteger(req.params.id, '数据集ID');
    const dataset = getDataset(db, id);
    const models = db.prepare(`
      SELECT id, code, name, algo, version, status
      FROM biz_model m
      WHERE m.source_dataset_id = ?
      ORDER BY m.id DESC
    `).all(id);
    res.json({ success: true, dataset, models });
  }));

  app.post('/api/admin/warehouse', requirePermission('permission:warehouse:edit'), requireCsrf, route((req, res) => {
    const input = validateDatasetInput(req.body);
    ensureUniqueBusinessCode(db, 'biz_warehouse_dataset', input.code, null, '数据集');
    const result = db.prepare(`
      INSERT INTO biz_warehouse_dataset
        (code, name, source_type, storage, schema_fields, row_count, size_mb,
         owner, status, description)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.code, input.name, input.sourceType, input.storage, input.schemaFields,
      input.rowCount, input.sizeMb, input.owner, input.status, input.description
    );
    const dataset = getDataset(db, Number(result.lastInsertRowid));
    res.status(201).json({ success: true, message: '数据集创建成功', id: dataset.id, dataset });
  }));

  app.patch('/api/admin/warehouse/:id', requirePermission('permission:warehouse:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '数据集ID');
    const existing = getDataset(db, id);
    const input = validateDatasetInput(req.body, existing);
    ensureUniqueBusinessCode(db, 'biz_warehouse_dataset', input.code, id, '数据集');
    db.prepare(`
      UPDATE biz_warehouse_dataset
      SET code = ?, name = ?, source_type = ?, storage = ?, schema_fields = ?,
          row_count = ?, size_mb = ?, owner = ?, status = ?, description = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      input.code, input.name, input.sourceType, input.storage, input.schemaFields,
      input.rowCount, input.sizeMb, input.owner, input.status, input.description, id
    );
    res.json({ success: true, message: '数据集更新成功', dataset: getDataset(db, id) });
  }));

  app.delete('/api/admin/warehouse/:id', requirePermission('permission:warehouse:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '数据集ID');
    getDataset(db, id);
    const modelCount = db.prepare('SELECT COUNT(*) AS count FROM biz_model WHERE source_dataset_id = ?').get(id).count;
    if (modelCount > 0) throw new ApiError(409, '该数据集仍有关联模型，请先调整或删除模型');
    db.prepare('DELETE FROM biz_warehouse_dataset WHERE id = ?').run(id);
    res.json({ success: true, message: '数据集删除成功' });
  }));

  // Model management
  app.get('/api/admin/models', requirePermission('permission:model:view'), route((req, res) => {
    const { page, pageSize, offset } = getPagination(req.query);
    const keyword = cleanText(req.query.keyword ?? req.query.search, 80);
    const like = `%${keyword}%`;
    const where = keyword ? 'WHERE m.code LIKE ? OR m.name LIKE ?' : '';
    const params = keyword ? [like, like] : [];
    const total = db.prepare(`SELECT COUNT(*) AS count FROM biz_model m ${where}`).get(...params).count;
    const items = db.prepare(`
      SELECT m.*, d.name AS dataset_name
      FROM biz_model m
      LEFT JOIN biz_warehouse_dataset d ON d.id = m.source_dataset_id
      ${where}
      ORDER BY m.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset).map(modelRecord);
    res.json({ success: true, items, pagination: pageResult(page, pageSize, total) });
  }));

  app.get('/api/admin/models/options', requirePermission('permission:model:edit'), route((req, res) => {
    const items = db.prepare(`
      SELECT id, code, name, CASE status WHEN 'active' THEN 1 ELSE 0 END AS status
      FROM biz_warehouse_dataset
      ORDER BY status DESC, name COLLATE NOCASE, id
    `).all();
    res.json({ success: true, items });
  }));

  app.get('/api/admin/models/:id', requirePermission('permission:model:view'), route((req, res) => {
    const id = positiveInteger(req.params.id, '模型ID');
    const model = getModel(db, id);
    const dataset = model.sourceDatasetId ? db.prepare(`
      SELECT id, code, name, CASE status WHEN 'active' THEN 1 ELSE 0 END AS status
      FROM biz_warehouse_dataset WHERE id = ?
    `).get(model.sourceDatasetId) : null;
    res.json({ success: true, model, dataset });
  }));

  app.post('/api/admin/models', requirePermission('permission:model:edit'), requireCsrf, route((req, res) => {
    const input = validateModelInput(db, req.body);
    if (input.status !== 'draft' && !database.hasPermission(req.currentUser, 'permission:model:ops')) {
      throw new ApiError(403, '创建非草稿模型需要模型运维权限');
    }
    ensureUniqueBusinessCode(db, 'biz_model', input.code, null, '模型');
    const modelId = database.transaction(() => {
      const result = db.prepare(`
        INSERT INTO biz_model
          (code, name, algo, version, source_dataset_id, features, target,
           status, metrics, description)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
      `).run(
        input.code, input.name, input.algo, input.version, input.sourceDatasetId,
        input.features, input.target, input.metrics, input.description
      );
      const id = Number(result.lastInsertRowid);
      applyModelStatus(db, id, input.status);
      return id;
    });
    const model = getModel(db, modelId);
    res.status(201).json({ success: true, message: '模型创建成功', id: model.id, model });
  }));

  app.patch('/api/admin/models/:id', requirePermission('permission:model:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '模型ID');
    const existing = getModel(db, id);
    const input = validateModelInput(db, req.body, existing);
    if (input.status !== existing.status && !database.hasPermission(req.currentUser, 'permission:model:ops')) {
      throw new ApiError(403, '修改模型状态需要模型运维权限');
    }
    ensureUniqueBusinessCode(db, 'biz_model', input.code, id, '模型');
    database.transaction(() => {
      db.prepare(`
        UPDATE biz_model
        SET code = ?, name = ?, algo = ?, version = ?, source_dataset_id = ?,
            features = ?, target = ?, metrics = ?, description = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        input.code, input.name, input.algo, input.version, input.sourceDatasetId,
        input.features, input.target, input.metrics, input.description, id
      );
      if (input.status !== existing.status) applyModelStatus(db, id, input.status);
    });
    res.json({ success: true, message: '模型更新成功', model: getModel(db, id) });
  }));

  app.delete('/api/admin/models/:id', requirePermission('permission:model:edit'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '模型ID');
    getModel(db, id);
    db.prepare('DELETE FROM biz_model WHERE id = ?').run(id);
    res.json({ success: true, message: '模型删除成功' });
  }));

  app.post('/api/admin/models/:id/transition', requirePermission('permission:model:ops'), requireCsrf, route((req, res) => {
    const id = positiveInteger(req.params.id, '模型ID');
    getModel(db, id);
    const action = cleanText(req.body.action, 20);
    const transitions = {
      train: { status: 'training', message: '模型训练已启动' },
      serve: { status: 'serving', message: '模型已上线服务' },
      deprecate: { status: 'deprecated', message: '模型已下线' }
    };
    const transition = transitions[action];
    if (!transition) throw new ApiError(422, '模型操作必须是 train、serve 或 deprecate');
    applyModelStatus(db, id, transition.status);
    res.json({ success: true, message: transition.message, model: getModel(db, id) });
  }));

  // v0.2–v0.3 advanced capabilities are registered as an additive module so
  // the original RBAC/data-workbench API remains fully backward compatible.
  const advancedFeatures = registerAdvancedFeatureRoutes(app, {
    db,
    database,
    projectRoot,
    advancedDataRoot: options.advancedDataRoot || process.env.ADVANCED_DATA_ROOT || path.join(projectRoot, 'data', 'dgUser'),
    ApiError,
    route,
    requireCsrf,
    requirePageAuth,
    requireAdminAccess,
    requirePermission,
    hashPassword
  });
  const closeDatabase = database.close.bind(database);
  database.close = () => {
    if (advancedFeatures && typeof advancedFeatures.close === 'function') advancedFeatures.close();
    closeDatabase();
  };

  app.use(express.static(publicDir, { index: false }));

  app.use('/api', (req, res) => {
    res.status(404).json({ success: false, message: '接口不存在' });
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error instanceof ApiError ? error.status : 500;
    if (status === 500) console.error(error);
    return res.status(status).json({
      success: false,
      message: status === 500 ? '服务器处理请求时发生错误' : error.message
    });
  });

  return { app, database };
}

function cleanText(value, maxLength) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLength);
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new ApiError(400, `${label}不正确`);
  return number;
}

function binaryStatus(value) {
  const number = Number(value);
  if (number !== 0 && number !== 1) throw new ApiError(422, '状态值不正确');
  return number;
}

function integerArray(value) {
  if (!Array.isArray(value)) throw new ApiError(422, '请选择有效项目');
  return value.map((item) => positiveInteger(item, '项目ID'));
}

function getPagination(query) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 20));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function pageResult(page, pageSize, total) {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

function inputValue(body, names, fallback) {
  const source = body && typeof body === 'object' ? body : {};
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(source, name)) return source[name];
  }
  return fallback;
}

function requiredBusinessText(value, label, maxLength) {
  const text = businessText(value, label, maxLength);
  if (!text) throw new ApiError(422, `请输入${label}`);
  return text;
}

function businessText(value, label, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ApiError(422, `${label}必须是文本`);
  const text = value.trim();
  if (text.length > maxLength) throw new ApiError(422, `${label}不能超过 ${maxLength} 个字符`);
  return text;
}

function enumValue(value, allowed, label, fallback) {
  const normalized = cleanText(value === undefined ? fallback : value, 50).toLowerCase();
  if (!allowed.includes(normalized)) throw new ApiError(422, `${label}不正确`);
  return normalized;
}

function businessCode(value, label) {
  const code = requiredBusinessText(value, `${label}编号`, 80);
  if (!/^[a-z][a-z0-9_-]{1,79}$/i.test(code)) {
    throw new ApiError(422, `${label}编号需以字母开头，并仅包含字母、数字、下划线或短横线`);
  }
  return code;
}

function normalizeActiveStatus(value, fallback = 'active') {
  if (value === 1 || value === '1' || value === true) return 'active';
  if (value === 0 || value === '0' || value === false) return 'inactive';
  return enumValue(value, ['active', 'inactive'], '状态', fallback);
}

function normalizeJson(value, label, expectedType, fallback) {
  let parsed = value;
  if (parsed === undefined || parsed === null || parsed === '') parsed = fallback;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      throw new ApiError(422, `${label}必须是有效 JSON`);
    }
  }
  const isExpected = expectedType === 'array'
    ? Array.isArray(parsed)
    : parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  if (!isExpected) throw new ApiError(422, `${label}必须是 JSON ${expectedType === 'array' ? '数组' : '对象'}`);
  assertFiniteJson(parsed, label);
  return JSON.stringify(parsed);
}

function assertFiniteJson(value, label) {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new ApiError(422, `${label}包含无效数字`);
  if (!value || typeof value !== 'object') return;
  Object.values(value).forEach((item) => assertFiniteJson(item, label));
}

function parseStoredJson(value, fallback) {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return fallback;
  }
}

function optionalReferenceId(value, label) {
  if (value === undefined || value === null || value === '' || Number(value) === 0) return null;
  return positiveInteger(value, label);
}

function nonNegativeInteger(value, label, fallback = 0) {
  const number = value === undefined || value === null || value === '' ? Number(fallback) : Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new ApiError(422, `${label}必须是非负整数`);
  return number;
}

function nonNegativeNumber(value, label, fallback = 0) {
  const number = value === undefined || value === null || value === '' ? Number(fallback) : Number(value);
  if (!Number.isFinite(number) || number < 0) throw new ApiError(422, `${label}必须是非负数字`);
  return number;
}

function ensureUniqueBusinessCode(db, table, code, currentId, label) {
  const allowedTables = new Set(['biz_source', 'biz_collection', 'biz_warehouse_dataset', 'biz_model']);
  if (!allowedTables.has(table)) throw new Error('Unsupported business table');
  const existing = currentId
    ? db.prepare(`SELECT id FROM ${table} WHERE code = ? COLLATE NOCASE AND id <> ?`).get(code, currentId)
    : db.prepare(`SELECT id FROM ${table} WHERE code = ? COLLATE NOCASE`).get(code);
  if (existing) throw new ApiError(409, `${label}编号已存在`);
}

function ensureBusinessReference(db, table, id, label) {
  const allowedTables = new Set(['biz_source', 'biz_warehouse_dataset']);
  if (!allowedTables.has(table)) throw new Error('Unsupported business reference');
  if (id && !db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(id)) {
    throw new ApiError(422, `${label}不存在`);
  }
}

function applyModelStatus(db, id, status) {
  if (status === 'training') {
    db.prepare(`
      UPDATE biz_model
      SET status = 'training', trained_at = COALESCE(trained_at, CURRENT_TIMESTAMP),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(id);
    return;
  }
  if (status === 'serving') {
    db.prepare(`
      UPDATE biz_model
      SET status = 'serving', served_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(id);
    return;
  }
  if (!['draft', 'ready', 'deprecated'].includes(status)) throw new Error('Unsupported model status');
  db.prepare(`
    UPDATE biz_model SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(status, id);
}

function validateSourceInput(body, existing = {}) {
  const code = businessCode(inputValue(body, ['code'], existing.code), '瞭源');
  const name = requiredBusinessText(inputValue(body, ['name'], existing.name), '瞭源名称', 100);
  const type = enumValue(inputValue(body, ['type'], existing.type), ['db', 'api', 'file', 'stream'], '瞭源类型', 'db');
  const endpoint = businessText(inputValue(body, ['endpoint'], existing.endpoint), 'Endpoint', 500);
  const authType = enumValue(
    inputValue(body, ['authType', 'auth_type'], existing.authType),
    ['none', 'basic', 'token', 'oauth'],
    '认证方式',
    'none'
  );
  const authConfig = normalizeJson(
    inputValue(body, ['authConfig', 'auth_config'], existing.authConfig),
    '认证配置',
    'object',
    {}
  );
  const status = normalizeActiveStatus(inputValue(body, ['status'], existing.status), 'active');
  const description = businessText(inputValue(body, ['description', 'desc'], existing.description), '瞭源描述', 1000);
  return { code, name, type, endpoint, authType, authConfig, status, description };
}

function validateCollectionInput(db, body, existing = {}) {
  const code = businessCode(inputValue(body, ['code'], existing.code), '采集任务');
  const name = requiredBusinessText(inputValue(body, ['name'], existing.name), '采集任务名称', 100);
  const sourceId = optionalReferenceId(
    inputValue(body, ['sourceId', 'source_id'], existing.sourceId),
    '瞭源ID'
  );
  ensureBusinessReference(db, 'biz_source', sourceId, '所选瞭源');
  const scheduleType = enumValue(
    inputValue(body, ['scheduleType', 'schedule_type'], existing.scheduleType),
    ['manual', 'cron', 'interval'],
    '调度方式',
    'manual'
  );
  const cronExpr = businessText(inputValue(body, ['cronExpr', 'cron_expr'], existing.cronExpr), 'Cron 表达式', 100);
  const intervalSec = nonNegativeInteger(
    inputValue(body, ['intervalSec', 'interval_sec'], existing.intervalSec),
    '周期秒数',
    0
  );
  if (scheduleType === 'cron' && !cronExpr) throw new ApiError(422, 'Cron 调度必须填写表达式');
  if (scheduleType === 'interval' && intervalSec < 1) throw new ApiError(422, '周期调度秒数必须大于 0');
  const targetTable = businessText(inputValue(body, ['targetTable', 'target_table'], existing.targetTable), '目标表', 128);
  if (targetTable && !/^[a-z_][a-z0-9_.-]*$/i.test(targetTable)) throw new ApiError(422, '目标表名称格式不正确');
  const rawFieldsSchema = inputValue(body, ['fieldsSchema', 'fields_schema'], existing.fieldsSchema);
  const fieldsSchema = normalizeJson(rawFieldsSchema, '字段映射', 'array', []);
  const mappings = JSON.parse(fieldsSchema).map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(422, '字段映射每一项都必须是对象');
    }
    const src = requiredBusinessText(item.src, '来源字段 src', 128);
    const dst = requiredBusinessText(item.dst, '目标字段 dst', 128);
    return { ...item, src, dst };
  });
  const status = enumValue(
    inputValue(body, ['status'], existing.status),
    ['paused', 'running', 'error'],
    '采集状态',
    'paused'
  );
  return {
    code,
    name,
    sourceId,
    scheduleType,
    cronExpr,
    intervalSec,
    targetTable,
    fieldsSchema: JSON.stringify(mappings),
    status
  };
}

function validateDatasetInput(body, existing = {}) {
  const code = businessCode(inputValue(body, ['code'], existing.code), '数据集');
  const name = requiredBusinessText(inputValue(body, ['name'], existing.name), '数据集名称', 100);
  const sourceType = enumValue(
    inputValue(body, ['sourceType', 'source_type'], existing.sourceType),
    ['internal', 'derived', 'external'],
    '来源类型',
    'internal'
  );
  const storage = enumValue(
    inputValue(body, ['storage'], existing.storage),
    ['database', 'file', 'view'],
    '存储方式',
    'database'
  );
  const schemaFields = normalizeJson(
    inputValue(body, ['schemaFields', 'schema_fields'], existing.schemaFields),
    '字段定义',
    'array',
    []
  );
  const normalizedSchemaFields = JSON.parse(schemaFields).map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(422, '字段定义每一项都必须是对象');
    }
    const name = requiredBusinessText(item.name, '字段名称 name', 128);
    const type = requiredBusinessText(item.type, '字段类型 type', 80);
    return { ...item, name, type };
  });
  const rowCount = nonNegativeInteger(
    inputValue(body, ['rowCount', 'row_count'], existing.rowCount),
    '数据行数',
    0
  );
  const sizeMb = nonNegativeNumber(inputValue(body, ['sizeMb', 'size_mb'], existing.sizeMb), '数据大小', 0);
  const owner = businessText(inputValue(body, ['owner'], existing.owner), '负责人', 100);
  const status = normalizeActiveStatus(inputValue(body, ['status'], existing.status), 'active');
  const description = businessText(inputValue(body, ['description', 'desc'], existing.description), '数据集描述', 1000);
  return {
    code,
    name,
    sourceType,
    storage,
    schemaFields: JSON.stringify(normalizedSchemaFields),
    rowCount,
    sizeMb,
    owner,
    status,
    description
  };
}

function validateModelInput(db, body, existing = {}) {
  const code = businessCode(inputValue(body, ['code'], existing.code), '模型');
  const name = requiredBusinessText(inputValue(body, ['name'], existing.name), '模型名称', 100);
  const algo = enumValue(
    inputValue(body, ['algo'], existing.algo),
    ['xgboost', 'lightgbm', 'transformer', 'custom'],
    '模型算法',
    'xgboost'
  );
  const version = businessText(inputValue(body, ['version'], existing.version), '模型版本', 40) || 'v0.1.0';
  const sourceDatasetId = optionalReferenceId(
    inputValue(body, ['sourceDatasetId', 'source_dataset_id'], existing.sourceDatasetId),
    '数据集ID'
  );
  ensureBusinessReference(db, 'biz_warehouse_dataset', sourceDatasetId, '所选数据集');
  const features = normalizeJson(inputValue(body, ['features'], existing.features), '特征字段', 'array', []);
  const normalizedFeatures = JSON.parse(features).map((item) => {
    return requiredBusinessText(item, '特征字段', 128);
  });
  const target = businessText(inputValue(body, ['target'], existing.target), '目标字段', 128);
  const status = enumValue(
    inputValue(body, ['status'], existing.status),
    ['draft', 'training', 'ready', 'serving', 'deprecated'],
    '模型状态',
    'draft'
  );
  const metrics = normalizeJson(inputValue(body, ['metrics'], existing.metrics), '评估指标', 'object', {});
  const description = businessText(inputValue(body, ['description', 'desc'], existing.description), '模型描述', 1000);
  return {
    code,
    name,
    algo,
    version,
    sourceDatasetId,
    features: JSON.stringify(normalizedFeatures),
    target,
    status,
    metrics,
    description
  };
}

function sourceRecord(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    endpoint: row.endpoint,
    authType: row.auth_type,
    authConfig: parseStoredJson(row.auth_config, {}),
    status: row.status === 'active' ? 1 : 0,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    collectionCount: Number(row.collection_count || 0)
  };
}

function sourceListRecord(row) {
  const { authConfig: ignored, ...record } = sourceRecord(row);
  return record;
}

function collectionRecord(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    sourceId: row.source_id,
    sourceName: row.source_name || null,
    scheduleType: row.schedule_type,
    cronExpr: row.cron_expr,
    intervalSec: row.interval_sec,
    targetTable: row.target_table,
    fieldsSchema: parseStoredJson(row.fields_schema, []),
    status: row.status,
    lastRunAt: row.last_run_at,
    lastStatus: row.last_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    historyCount: Number(row.history_count || 0)
  };
}

function datasetRecord(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    sourceType: row.source_type,
    storage: row.storage,
    schemaFields: parseStoredJson(row.schema_fields, []),
    rowCount: row.row_count,
    sizeMb: row.size_mb,
    owner: row.owner,
    status: row.status === 'active' ? 1 : 0,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    modelCount: Number(row.model_count || 0)
  };
}

function modelRecord(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    algo: row.algo,
    version: row.version,
    sourceDatasetId: row.source_dataset_id,
    datasetName: row.dataset_name || null,
    features: parseStoredJson(row.features, []),
    target: row.target,
    status: row.status,
    metrics: parseStoredJson(row.metrics, {}),
    trainedAt: row.trained_at,
    servedAt: row.served_at,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function getSource(db, id) {
  const row = db.prepare(`
    SELECT s.*,
           (SELECT COUNT(*) FROM biz_collection c WHERE c.source_id = s.id) AS collection_count
    FROM biz_source s WHERE s.id = ?
  `).get(id);
  if (!row) throw new ApiError(404, '瞭源不存在');
  return sourceRecord(row);
}

function getCollection(db, id) {
  const row = db.prepare(`
    SELECT c.*, s.name AS source_name,
           (SELECT COUNT(*) FROM biz_collection_history h WHERE h.collection_id = c.id) AS history_count
    FROM biz_collection c
    LEFT JOIN biz_source s ON s.id = c.source_id
    WHERE c.id = ?
  `).get(id);
  if (!row) throw new ApiError(404, '采集任务不存在');
  return collectionRecord(row);
}

function getDataset(db, id) {
  const row = db.prepare(`
    SELECT d.*,
           (SELECT COUNT(*) FROM biz_model m WHERE m.source_dataset_id = d.id) AS model_count
    FROM biz_warehouse_dataset d WHERE d.id = ?
  `).get(id);
  if (!row) throw new ApiError(404, '数据集不存在');
  return datasetRecord(row);
}

function getModel(db, id) {
  const row = db.prepare(`
    SELECT m.*, d.name AS dataset_name
    FROM biz_model m
    LEFT JOIN biz_warehouse_dataset d ON d.id = m.source_dataset_id
    WHERE m.id = ?
  `).get(id);
  if (!row) throw new ApiError(404, '模型不存在');
  return modelRecord(row);
}

function validateUserProfile(body) {
  const nickname = cleanText(body.nickname, 50);
  const phone = cleanText(body.phone, 20);
  const email = cleanText(body.email, 100);
  const roleId = positiveInteger(body.roleId, '角色ID');
  if (phone && !/^[+\d][\d\s-]{5,19}$/.test(phone)) throw new ApiError(422, '手机号格式不正确');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(422, '邮箱格式不正确');
  return { nickname, phone, email, roleId };
}

function ensureActiveRole(db, roleId) {
  const role = db.prepare('SELECT id, status FROM sys_role WHERE id = ?').get(roleId);
  if (!role) throw new ApiError(422, '所选角色不存在');
  if (role.status !== 1) throw new ApiError(422, '不能分配已禁用的角色');
}

function getRole(db, id) {
  const role = db.prepare(`
    SELECT id, role_code AS roleCode, role_name AS roleName, description,
           status, is_default AS isDefault
    FROM sys_role WHERE id = ?
  `).get(id);
  if (!role) throw new ApiError(404, '角色不存在');
  return role;
}

function getFunction(db, id) {
  const functionItem = db.prepare(`
    SELECT id, parent_id AS parentId, icon, name, route,
           sort_order AS sortOrder, status, function_group AS functionGroup
    FROM sys_function WHERE id = ?
  `).get(id);
  if (!functionItem) throw new ApiError(404, '功能不存在');
  return functionItem;
}

function validateFunctionInput(db, body, currentId) {
  const rawParentId = Number(body.parentId || 0);
  const parentId = rawParentId > 0 ? positiveInteger(rawParentId, '父级功能') : null;
  if (parentId && currentId && parentId === currentId) throw new ApiError(422, '功能不能作为自己的父级');
  if (parentId) {
    const parent = db.prepare('SELECT id, parent_id AS parentId FROM sys_function WHERE id = ?').get(parentId);
    if (!parent) throw new ApiError(422, '父级功能不存在');
    if (parent.parentId !== null) throw new ApiError(422, '系统仅支持一级和二级功能');
  }
  const icon = cleanText(body.icon, 50) || 'circle';
  const name = cleanText(body.name, 100);
  const route = cleanText(body.route, 255) || null;
  const sortOrder = Number.parseInt(body.sortOrder, 10) || 0;
  const functionGroup = parentId ? 'management' : (body.functionGroup === 'workspace' ? 'workspace' : 'management');
  if (!name) throw new ApiError(422, '请输入功能名称');
  if (!/^[a-z0-9-]+$/i.test(icon)) throw new ApiError(422, '图标名称格式不正确');
  if (route && !/^(\/[a-z0-9_./?=&-]*(#[a-z0-9_-]+)?|permission:[a-z0-9:_-]+)$/i.test(route)) {
    throw new ApiError(422, '路由需为站内路径或 permission: 权限标识');
  }
  if (!Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) throw new ApiError(422, '排序值需为 0-9999');
  return { parentId, icon, name, route, sortOrder, functionGroup };
}

function ensureUniqueRoute(db, route, currentId) {
  if (!route) return;
  const existing = currentId
    ? db.prepare('SELECT id FROM sys_function WHERE route = ? AND id <> ?').get(route, currentId)
    : db.prepare('SELECT id FROM sys_function WHERE route = ?').get(route);
  if (existing) throw new ApiError(409, '功能路由已存在');
}

function buildFunctionTree(db) {
  const rows = db.prepare(`
    SELECT id, parent_id AS parentId, icon, name, route,
           sort_order AS sortOrder, status, function_group AS functionGroup
    FROM sys_function ORDER BY sort_order, id
  `).all().map((item) => ({ ...item, children: [] }));
  const byId = new Map(rows.map((item) => [item.id, item]));
  const roots = [];
  rows.forEach((item) => {
    if (item.parentId && byId.has(item.parentId)) byId.get(item.parentId).children.push(item);
    else roots.push(item);
  });
  return roots;
}

function expandAndValidateFunctionIds(db, requestedIds) {
  const permissionDependencies = new Map([
    ['permission:source:edit', 'permission:source:view'],
    ['permission:collect:edit', 'permission:collect:view'],
    ['permission:collect:run', 'permission:collect:view'],
    ['permission:warehouse:edit', 'permission:warehouse:view'],
    ['permission:model:edit', 'permission:model:view'],
    ['permission:model:ops', 'permission:model:view']
  ]);
  const uniqueIds = [...new Set(requestedIds)];
  if (uniqueIds.length === 0) return [];
  const placeholders = uniqueIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id, parent_id AS parentId, route, status
    FROM sys_function WHERE id IN (${placeholders})
  `).all(...uniqueIds);
  if (rows.length !== uniqueIds.length) throw new ApiError(422, '包含不存在的功能');
  if (rows.some((item) => item.status !== 1)) throw new ApiError(422, '禁用的功能不能绑定');

  const dependencyRoutes = [...new Set(rows.map((item) => permissionDependencies.get(item.route)).filter(Boolean))];
  let dependencyRows = [];
  if (dependencyRoutes.length > 0) {
    const dependencyPlaceholders = dependencyRoutes.map(() => '?').join(',');
    dependencyRows = db.prepare(`
      SELECT id, parent_id AS parentId, route, status
      FROM sys_function WHERE route IN (${dependencyPlaceholders})
    `).all(...dependencyRoutes);
    if (dependencyRows.length !== dependencyRoutes.length) throw new ApiError(422, '业务查看权限依赖不存在');
    if (dependencyRows.some((item) => item.status !== 1)) throw new ApiError(422, '禁用的依赖功能不能绑定');
  }

  const expanded = new Set(uniqueIds);
  const expandedRows = [...rows, ...dependencyRows];
  dependencyRows.forEach((item) => expanded.add(item.id));
  const parentIds = [...new Set(expandedRows.map((item) => item.parentId).filter(Boolean))];
  if (parentIds.length > 0) {
    const parentPlaceholders = parentIds.map(() => '?').join(',');
    const parents = db.prepare(`
      SELECT id, status FROM sys_function WHERE id IN (${parentPlaceholders})
    `).all(...parentIds);
    if (parents.length !== parentIds.length || parents.some((item) => item.status !== 1)) {
      throw new ApiError(422, '禁用或不存在的父功能不能绑定');
    }
    parents.forEach((item) => expanded.add(item.id));
  }
  expandedRows.forEach((item) => {
    if (item.parentId) expanded.add(item.parentId);
  });
  return [...expanded];
}

function validateMenuFunctions(db, roleId, functionIds) {
  if (functionIds.length === 0) return;
  const placeholders = functionIds.map(() => '?').join(',');
  const validCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM sys_function f
    JOIN sys_role_function rf ON rf.function_id = f.id AND rf.role_id = ?
    WHERE f.id IN (${placeholders}) AND f.parent_id IS NULL AND f.status = 1
  `).get(roleId, ...functionIds).count;
  if (validCount !== functionIds.length) throw new ApiError(422, '菜单只能包含该角色已授权且已启用的一级功能');
}

function buildMenuPreview(db, roleId) {
  const parents = db.prepare(`
    SELECT f.id, f.icon, f.name, f.route, m.id AS menuId, m.sort_order AS sortOrder
    FROM sys_menu m
    JOIN sys_function f ON f.id = m.function_id
    WHERE m.role_id = ? AND f.parent_id IS NULL AND f.status = 1
    ORDER BY m.sort_order, f.sort_order
  `).all(roleId);
  const childQuery = db.prepare(`
    SELECT f.id, f.icon, f.name, f.route, f.sort_order AS sortOrder
    FROM sys_function f
    JOIN sys_role_function rf ON rf.function_id = f.id AND rf.role_id = ?
    WHERE f.parent_id = ? AND f.status = 1
    ORDER BY f.sort_order, f.id
  `);
  return parents.map((parent) => ({ ...parent, children: childQuery.all(roleId, parent.id) }));
}

function getDashboardStats() {
  return {
    metrics: [
      { displayValue: '18', label: '接入数据源', meta: '17 正常 · 1 关注', icon: 'database', change: '+2 本月', tone: 'green' },
      { displayValue: '326', label: '今日问数', meta: '316 次成功回答', icon: 'message-square-text', change: '+18.6%', tone: 'blue' },
      { displayValue: '42', label: '自动洞察', meta: '3 项需要关注', icon: 'telescope', change: '+7 今日', tone: 'amber' },
      { displayValue: '96.8%', label: '问数成功率', meta: '近 30 天平均', icon: 'badge-check', change: '+1.4pp', tone: 'green' }
    ],
    trends: {
      week: { labels: ['07/07', '07/08', '07/09', '07/10', '07/11', '07/12', '07/13'], requests: [178, 216, 204, 268, 251, 292, 326], answers: [169, 205, 198, 257, 241, 281, 316] },
      month: { labels: ['06/16', '06/20', '06/24', '06/28', '07/02', '07/06', '07/10', '07/13'], requests: [122, 148, 171, 183, 214, 236, 268, 326], answers: [113, 139, 162, 176, 205, 227, 257, 316] }
    },
    sourceHealth: {
      total: 18, healthy: 17, warning: 1, error: 0, rate: 94.4,
      sources: [
        { name: '核心经营库', status: 'healthy', latency: '26 ms' },
        { name: '客户行为仓', status: 'healthy', latency: '41 ms' },
        { name: '区域经营库', status: 'warning', latency: '2.4 min' },
        { name: '指标中心', status: 'healthy', latency: '18 ms' }
      ]
    },
    recentQueries: [
      { question: '今天各数据域的问数成功率分别是多少？', owner: 'admin', dataset: '运行指标', status: 'completed', duration: '2.1s', time: '10:42' },
      { question: '近七天高频问题主要集中在哪些主题？', owner: '数据组', dataset: '问数日志', status: 'completed', duration: '3.4s', time: '10:18' },
      { question: '区域经营库同步延迟从什么时候开始升高？', owner: 'admin', dataset: '数据资产', status: 'reviewing', duration: '--', time: '09:56' },
      { question: '本月新增指标的使用情况如何？', owner: '产品组', dataset: '指标中心', status: 'completed', duration: '1.8s', time: '09:31' },
      { question: '昨晚批处理任务失败原因是什么？', owner: '运维组', dataset: '任务日志', status: 'failed', duration: '5.0s', time: '08:47' }
    ],
    insights: [
      { type: 'warning', title: '区域经营库同步延迟高于阈值', meta: '持续 18 分钟 · 2 分钟前' },
      { type: 'success', title: '今日问数成功率提升 2.3%', meta: '较昨日同期 · 12 分钟前' },
      { type: 'info', title: '“数据源健康”成为高频主题', meta: '近 2 小时出现 28 次 · 31 分钟前' },
      { type: 'success', title: '指标中心巡检已完成', meta: '128 项指标通过校验 · 1 小时前' }
    ]
  };
}

module.exports = {
  ApiError,
  createApp
};
