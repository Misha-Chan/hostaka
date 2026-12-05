const { createClient } = require('@libsql/client');
const { getRanking } = require('./ranking');

if (!global._tursoClient) {
  global._tursoClient = createClient({
    url:       process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}
const db = global._tursoClient;

// libSQL يعيد كائن الصف، وإذا تكرر اسم عمود (مثل r.* + alias) فإنه يحتفظ
// بأول قيمة فقط. لذلك أسماء الأعمدة "الحية" في الاستعلامات تُسمّى live_*
// ثم تُدمج هنا في الحقول القديمة، حتى لا تطغى القيمة المخزّنة وقت النشر
// (r.user_avatar / rc.avatar ...) على صورة/اسم المستخدم الحالي.
function normalizeRow(row) {
  const o = Object.fromEntries(Object.entries(row));
  const live = {
    live_user_avatar: 'user_avatar',
    live_avatar: 'avatar',
    live_display_name: 'display_name',
    live_username: 'username',
    live_actor_avatar: 'actor_avatar',
    live_actor_name: 'actor_name',
    live_from_avatar: 'from_avatar',
    live_from_name: 'from_name',
  };
  for (const [alias, target] of Object.entries(live)) {
    if (Object.prototype.hasOwnProperty.call(o, alias)) {
      o[target] = o[alias] != null ? o[alias] : (o[target] || '');
      delete o[alias];
    }
  }
  return o;
}
function rows(r)  { return r.rows.map(normalizeRow); }
function first(r) { const row = r.rows[0]; return row ? normalizeRow(row) : null; }

async function initDB() {
  await db.executeMultiple(`
    CREATE TABLE IF NOT EXISTS users (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      username     TEXT NOT NULL UNIQUE,
      email        TEXT NOT NULL UNIQUE,
      password     TEXT NOT NULL,
      role         TEXT NOT NULL DEFAULT 'user',
      avatar       TEXT DEFAULT '',
      bio          TEXT DEFAULT '',
      game_id      TEXT DEFAULT '',
      display_name TEXT DEFAULT '',
      cover        TEXT DEFAULT '',
      cover_type   TEXT DEFAULT 'image',
      verified     INTEGER DEFAULT 0,
      suspended       INTEGER DEFAULT 0,
      suspend_reason  TEXT DEFAULT '',
      last_seen    TEXT DEFAULT (datetime('now')),
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS records (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER REFERENCES users(id),
      page_id     INTEGER DEFAULT NULL REFERENCES pages(id),
      publisher   TEXT NOT NULL,
      user_role   TEXT NOT NULL DEFAULT 'Member',
      user_avatar TEXT DEFAULT '',
      content     TEXT NOT NULL,
      image       TEXT DEFAULT '',
      video       TEXT DEFAULT '',
      edited      INTEGER DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS record_reactions (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji     TEXT NOT NULL DEFAULT 'like',
      UNIQUE(record_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS record_comments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id    INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username     TEXT NOT NULL,
      display_name TEXT DEFAULT '',
      avatar       TEXT DEFAULT '',
      user_role    TEXT DEFAULT 'Member',
      content      TEXT NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      from_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_name  TEXT NOT NULL,
      to_name    TEXT NOT NULL,
      content    TEXT NOT NULL,
      image      TEXT DEFAULT '',
      read       INTEGER NOT NULL DEFAULT 0,
      edited     INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS message_reactions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji      TEXT NOT NULL DEFAULT 'heart',
      UNIQUE(message_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS groups (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      description TEXT DEFAULT '',
      avatar      TEXT DEFAULT '',
      theme       TEXT DEFAULT 'default',
      background  TEXT DEFAULT 'default',
      created_by  INTEGER NOT NULL REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS group_members (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id  INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      nickname  TEXT DEFAULT '',
      role      TEXT NOT NULL DEFAULT 'member',
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(group_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS group_messages (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id    INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_name   TEXT NOT NULL,
      from_avatar TEXT DEFAULT '',
      content     TEXT NOT NULL,
      image       TEXT DEFAULT '',
      edited      INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS group_message_reactions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji      TEXT NOT NULL DEFAULT 'heart',
      UNIQUE(message_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS verify_requests (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username   TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id)
    );

    -- ===== جدول المتابعات =====
    CREATE TABLE IF NOT EXISTS follows (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      followed_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(follower_id, followed_id)
    );

    -- ===== جدول الصفحات/القنوات التابعة لحساب =====
    CREATE TABLE IF NOT EXISTS pages (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username    TEXT NOT NULL UNIQUE,
      name        TEXT NOT NULL,
      avatar      TEXT DEFAULT '',
      cover       TEXT DEFAULT '',
      bio         TEXT DEFAULT '',
      category    TEXT DEFAULT '',
      verified    INTEGER DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_pages_owner ON pages(owner_id);

    -- ===== جدول متابعي الصفحات =====
    CREATE TABLE IF NOT EXISTS page_follows (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id    INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(page_id, user_id)
    );

    -- ===== جدول محادثات Shizi AI =====
    CREATE TABLE IF NOT EXISTS shizi_messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role       TEXT NOT NULL DEFAULT 'user',
      content    TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ===== جدول الإشعارات =====
    CREATE TABLE IF NOT EXISTS notifications (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type         TEXT NOT NULL,
      actor_id     INTEGER REFERENCES users(id),
      actor_name   TEXT DEFAULT '',
      actor_avatar TEXT DEFAULT '',
      record_id    INTEGER,
      comment_id   INTEGER,
      content      TEXT DEFAULT '',
      link         TEXT DEFAULT '',
      read         INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);

    -- ===== جدول الحظر بين المستخدمين =====
    CREATE TABLE IF NOT EXISTS blocks (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, blocked_id)
    );

    -- ===== جدول البلاغات وطلبات الدعم =====
    CREATE TABLE IF NOT EXISTS reports (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reporter_name      TEXT DEFAULT '',
      type               TEXT NOT NULL DEFAULT 'general', -- post | comment | message | user | general
      target_id          INTEGER,
      target_owner_id    INTEGER,
      target_owner_name  TEXT DEFAULT '',
      subject            TEXT DEFAULT '',
      reason             TEXT DEFAULT '',
      status             TEXT NOT NULL DEFAULT 'pending', -- pending | resolved | dismissed
      admin_reply        TEXT DEFAULT '',
      created_at         TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC);

    -- ===== جدول طلبات التسجيل المعلّقة (بانتظار تأكيد كود البريد) =====
    CREATE TABLE IF NOT EXISTS pending_registrations (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      email        TEXT NOT NULL UNIQUE,
      username     TEXT NOT NULL,
      password     TEXT NOT NULL,
      code         TEXT NOT NULL,
      attempts     INTEGER NOT NULL DEFAULT 0,
      expires_at   TEXT NOT NULL,
      last_sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ===== جدول طلبات استعادة كلمة المرور (كود عبر البريد) =====
    CREATE TABLE IF NOT EXISTS password_resets (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      email        TEXT NOT NULL UNIQUE,
      code         TEXT NOT NULL,
      attempts     INTEGER NOT NULL DEFAULT 0,
      expires_at   TEXT NOT NULL,
      last_sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- ===== جدول القصص (Stories) =====
    CREATE TABLE IF NOT EXISTS stories (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      media      TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'image',
      caption    TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at);
    CREATE INDEX IF NOT EXISTS idx_stories_user ON stories(user_id, created_at DESC);

    -- ===== جدول مشاهدات القصص =====
    CREATE TABLE IF NOT EXISTS story_views (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      story_id   INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      viewed_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(story_id, user_id)
    );

    -- ===== جدول طلبات تعديل الحساب (يوزر نيم/بريد/كلمة مرور/حذف) بانتظار تأكيد كود البريد =====
    CREATE TABLE IF NOT EXISTS account_changes (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose      TEXT NOT NULL,
      payload      TEXT NOT NULL DEFAULT '',
      target_email TEXT NOT NULL DEFAULT '',
      code         TEXT NOT NULL,
      attempts     INTEGER NOT NULL DEFAULT 0,
      expires_at   TEXT NOT NULL,
      last_sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, purpose)
    );
    -- ===== جدول تطبيقات هوستاكا (Hostaka Apps) — apps.hostaka.fun =====
    CREATE TABLE IF NOT EXISTS apps (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      token           TEXT NOT NULL UNIQUE,
      publisher_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      publisher_name  TEXT NOT NULL DEFAULT '',
      name            TEXT NOT NULL,
      description     TEXT NOT NULL DEFAULT '',
      category        TEXT NOT NULL DEFAULT '',
      icon            TEXT NOT NULL DEFAULT '',
      screenshots     TEXT NOT NULL DEFAULT '[]',
      download_url    TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'pending',
      warning         TEXT NOT NULL DEFAULT '',
      downloads_count INTEGER NOT NULL DEFAULT 0,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_apps_status ON apps(status);
    CREATE INDEX IF NOT EXISTS idx_apps_category ON apps(category);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_apps_token ON apps(token);

    -- ===== جدول تقييمات التطبيقات (نجوم + نص) =====
    CREATE TABLE IF NOT EXISTS app_reviews (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      app_id     INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      username   TEXT NOT NULL DEFAULT '',
      rating     INTEGER NOT NULL DEFAULT 5,
      comment    TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(app_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_app_reviews_app ON app_reviews(app_id);

    -- ===== جدول منشورات wiki.hostaka.fun (Hostaka Wiki) =====
    -- منشور أصلي (parent_id فاضي) ينشئ/ينضم لامتداد (extension) موجود؛
    -- تعليق/رد (parent_id معبّى) يشاور لأي منشور آخر (أصلي أو تعليق ثاني)
    -- بنفس الجدول، وياخذ توكن ورابط مستقل مثل أي منشور تماماً.
    CREATE TABLE IF NOT EXISTS wiki_posts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      token      TEXT NOT NULL UNIQUE,
      extension  TEXT NOT NULL DEFAULT '',
      parent_id  INTEGER REFERENCES wiki_posts(id) ON DELETE CASCADE,
      author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title      TEXT NOT NULL DEFAULT '',
      body       TEXT NOT NULL DEFAULT '',
      image      TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_posts_extension ON wiki_posts(extension);
    CREATE INDEX IF NOT EXISTS idx_wiki_posts_parent ON wiki_posts(parent_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_wiki_posts_token ON wiki_posts(token);

    -- ===== جدول أخبار/تحديثات console.hostaka.fun =====
    -- منشورات رسمية ينشرها admin من لوحة الإدارة (زر "نشر" بمنتصف
    -- لوحة التحكم)، وتظهر بشكل طبيعي بالصفحة الرئيسية التعريفية
    -- لـ console.hostaka.fun. صورة مرفقة اختيارية فقط (نفس مسار
    -- الرفع العام /api/upload المستخدم ببقية المنصة).
    CREATE TABLE IF NOT EXISTS news_posts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title      TEXT NOT NULL DEFAULT '',
      body       TEXT NOT NULL DEFAULT '',
      image      TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_news_posts_created ON news_posts(created_at);
  `);

  // Migrations — إضافة أعمدة مفقودة
  const migrations = [
    "ALTER TABLE users ADD COLUMN avatar       TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN bio          TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN game_id      TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN display_name TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN cover        TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN cover_type   TEXT DEFAULT 'image'",
    "ALTER TABLE users ADD COLUMN verified     INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN suspended      INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN suspend_reason TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 1",
    "ALTER TABLE records ADD COLUMN user_id     INTEGER",
    "ALTER TABLE records ADD COLUMN user_role   TEXT DEFAULT 'Member'",
    "ALTER TABLE records ADD COLUMN user_avatar TEXT DEFAULT ''",
    "ALTER TABLE records ADD COLUMN image       TEXT DEFAULT ''",
    "ALTER TABLE records ADD COLUMN video       TEXT DEFAULT ''",  // ✅ عمود الفيديو
    "ALTER TABLE records ADD COLUMN is_reel     INTEGER DEFAULT 0",   // ✅ هل الفيديو ريلز (عمودي)
    "ALTER TABLE records ADD COLUMN video_width  INTEGER DEFAULT 0",  // ✅ عرض الفيديو بالبكسل
    "ALTER TABLE records ADD COLUMN video_height INTEGER DEFAULT 0",  // ✅ ارتفاع الفيديو بالبكسل
    "ALTER TABLE records ADD COLUMN edited      INTEGER DEFAULT 0",  // ✅ تعديل المنشور
    "ALTER TABLE records ADD COLUMN page_id     INTEGER DEFAULT NULL",  // ✅ نشر باسم صفحة/قناة
    "ALTER TABLE records ADD COLUMN suspended      INTEGER DEFAULT 0",  // ✅ تعليق المنشور من قبل مشرف/أدمن (يختفي من الفيد، رجوعه ممكن)
    "ALTER TABLE records ADD COLUMN suspend_reason TEXT DEFAULT ''",
    "ALTER TABLE users   ADD COLUMN last_seen   TEXT DEFAULT ''",  // ✅ آخر ظهور (تُملأ لاحقاً بقيمة حقيقية)
    "ALTER TABLE messages ADD COLUMN edited     INTEGER NOT NULL DEFAULT 0",  // ✅ تعديل الرسالة
    "ALTER TABLE group_messages ADD COLUMN edited INTEGER NOT NULL DEFAULT 0",  // ✅ تعديل رسالة المجموعة
    "ALTER TABLE record_comments ADD COLUMN display_name TEXT DEFAULT ''",
    "ALTER TABLE record_comments ADD COLUMN avatar       TEXT DEFAULT ''",
    "ALTER TABLE record_comments ADD COLUMN user_role    TEXT DEFAULT 'Member'",
    "ALTER TABLE messages ADD COLUMN image TEXT DEFAULT ''",
    "ALTER TABLE groups ADD COLUMN background TEXT DEFAULT 'default'",
    "CREATE TABLE IF NOT EXISTS verify_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, username TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id))",
    "CREATE TABLE IF NOT EXISTS message_reactions (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id INTEGER NOT NULL, user_id INTEGER NOT NULL, emoji TEXT NOT NULL DEFAULT 'heart', UNIQUE(message_id, user_id))",
    "CREATE TABLE IF NOT EXISTS shizi_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'user', content TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE TABLE IF NOT EXISTS pending_registrations (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, username TEXT NOT NULL, password TEXT NOT NULL, code TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, last_sent_at TEXT NOT NULL DEFAULT (datetime('now')), created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE TABLE IF NOT EXISTS password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, code TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, last_sent_at TEXT NOT NULL DEFAULT (datetime('now')), created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE TABLE IF NOT EXISTS stories (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, media TEXT NOT NULL, media_type TEXT NOT NULL DEFAULT 'image', caption TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), expires_at TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at)",
    "CREATE INDEX IF NOT EXISTS idx_stories_user ON stories(user_id, created_at DESC)",
    "CREATE TABLE IF NOT EXISTS story_views (id INTEGER PRIMARY KEY AUTOINCREMENT, story_id INTEGER NOT NULL, user_id INTEGER NOT NULL, viewed_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(story_id, user_id))",
    "CREATE TABLE IF NOT EXISTS pages (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, avatar TEXT DEFAULT '', cover TEXT DEFAULT '', bio TEXT DEFAULT '', category TEXT DEFAULT '', verified INTEGER DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE INDEX IF NOT EXISTS idx_pages_owner ON pages(owner_id)",
    "CREATE TABLE IF NOT EXISTS page_follows (id INTEGER PRIMARY KEY AUTOINCREMENT, page_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(page_id, user_id))",
    "ALTER TABLE users ADD COLUMN birth_date TEXT DEFAULT ''",  // ✅ تاريخ الميلاد — صفحة إدارة الحساب
    "ALTER TABLE users ADD COLUMN totp_secret TEXT DEFAULT ''",         // ✅ سر المصادقة الثنائية (TOTP)
    "ALTER TABLE users ADD COLUMN totp_enabled INTEGER DEFAULT 0",      // ✅ هل المصادقة الثنائية مفعّلة
    "ALTER TABLE users ADD COLUMN totp_backup_codes TEXT DEFAULT ''",   // ✅ أكواد الاسترجاع الاحتياطية (JSON، مشفّرة bcrypt)
    "CREATE TABLE IF NOT EXISTS account_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, purpose TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '', target_email TEXT NOT NULL DEFAULT '', code TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, last_sent_at TEXT NOT NULL DEFAULT (datetime('now')), created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id, purpose))",
    "CREATE TABLE IF NOT EXISTS saved_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, record_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id, record_id))",  // ✅ حفظ المنشورات/الريلز
    "CREATE INDEX IF NOT EXISTS idx_saved_posts_user ON saved_posts(user_id, created_at DESC)",
    // فهارس إضافية لخوارزمية الترتيب: عدّ التفاعلات/التعليقات/الحفظ لكل منشور
    // وتصفية البلاغات والحظر بكفاءة أثناء بناء قائمة المرشحين.
    "CREATE INDEX IF NOT EXISTS idx_record_comments_record ON record_comments(record_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_saved_posts_record ON saved_posts(record_id)",
    "CREATE INDEX IF NOT EXISTS idx_reports_target ON reports(type, target_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_records_created ON records(created_at)",
    "CREATE INDEX IF NOT EXISTS idx_records_reel_created ON records(is_reel, created_at)",
    "ALTER TABLE records ADD COLUMN pinned INTEGER DEFAULT 0",       // ✅ تثبيت المنشور في الملف الشخصي
    "ALTER TABLE records ADD COLUMN pinned_at TEXT DEFAULT ''",
    "CREATE TABLE IF NOT EXISTS user_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, jti TEXT NOT NULL UNIQUE, username TEXT DEFAULT '', device TEXT DEFAULT '', browser TEXT DEFAULT '', os TEXT DEFAULT '', ip TEXT DEFAULT '', location TEXT DEFAULT '', user_agent TEXT DEFAULT '', created_at TEXT DEFAULT '', last_active TEXT DEFAULT '', revoked INTEGER DEFAULT 0)",  // ✅ إدارة الجلسات/الأجهزة (جدول جديد كلياً لتفادي تعارض جدول sessions القديم غير المعروف البنية)
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id, revoked)",
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_jti ON user_sessions(jti)",
    // ✅ خصوصية الحساب: عام/خاص + من يقدر يراسلني + حقول تعريفية إضافية
    "ALTER TABLE users ADD COLUMN is_private INTEGER DEFAULT 0",
    "ALTER TABLE users ADD COLUMN message_privacy TEXT DEFAULT 'everyone'",
    "ALTER TABLE users ADD COLUMN country TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN favorite_song TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN school TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN certificates TEXT DEFAULT ''",
    "CREATE TABLE IF NOT EXISTS close_friends (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, friend_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id, friend_id))",
    "CREATE INDEX IF NOT EXISTS idx_close_friends_user ON close_friends(user_id)",
    "CREATE TABLE IF NOT EXISTS security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type TEXT NOT NULL, description TEXT DEFAULT '', ip TEXT DEFAULT '', device TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')))",  // ✅ تنبيهات الأمان
    "ALTER TABLE security_events ADD COLUMN type TEXT DEFAULT ''",
    "ALTER TABLE security_events ADD COLUMN description TEXT DEFAULT ''",
    "ALTER TABLE security_events ADD COLUMN ip TEXT DEFAULT ''",
    "ALTER TABLE security_events ADD COLUMN device TEXT DEFAULT ''",
    "ALTER TABLE security_events ADD COLUMN created_at TEXT DEFAULT ''",
    "CREATE INDEX IF NOT EXISTS idx_security_events_user ON security_events(user_id, created_at DESC)",
    "ALTER TABLE records ADD COLUMN privacy TEXT DEFAULT 'public'",       // public | private | draft
    "ALTER TABLE records ADD COLUMN scheduled_at TEXT DEFAULT NULL",      // نشر مجدوَل بوقت لاحق
    "ALTER TABLE record_comments ADD COLUMN parent_id INTEGER DEFAULT NULL", // الرد على تعليق
    "ALTER TABLE messages ADD COLUMN reply_to INTEGER DEFAULT NULL",         // الرد على رسالة (دردشة خاصة)
    "ALTER TABLE group_messages ADD COLUMN reply_to INTEGER DEFAULT NULL",  // الرد على رسالة (مجموعة)

    // ✅ تحديث الرسائل: مؤشرات القراءة + الكنى + مؤشر الكتابة + حذف/وسائط المحادثة
    "ALTER TABLE messages ADD COLUMN read_at TEXT DEFAULT NULL",             // وقت قراءة الرسالة (لمؤشر القراءة)
    "ALTER TABLE users ADD COLUMN read_receipts INTEGER DEFAULT 1",         // تفعيل/تعطيل مؤشر القراءة
    "CREATE TABLE IF NOT EXISTS dm_nicknames (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL, target_id INTEGER NOT NULL, nickname TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(owner_id, target_id))",
    "ALTER TABLE group_members ADD COLUMN last_read_message_id INTEGER DEFAULT 0", // آخر رسالة قرأها العضو في المجموعة
    "CREATE TABLE IF NOT EXISTS typing_status (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_key TEXT NOT NULL, user_id INTEGER NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(chat_key, user_id))",
    "CREATE INDEX IF NOT EXISTS idx_typing_chat ON typing_status(chat_key)",
    // ✅ مجموعات الحفظ الخاصة (مثل "ماينكرافت"، "ذكاء اصطناعي" ...)
    "CREATE TABLE IF NOT EXISTS save_collections (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE INDEX IF NOT EXISTS idx_save_collections_user ON save_collections(user_id, created_at DESC)",
    "ALTER TABLE saved_posts ADD COLUMN collection_id INTEGER DEFAULT NULL",
    "CREATE INDEX IF NOT EXISTS idx_saved_posts_collection ON saved_posts(user_id, collection_id)",
    // ✅ لوحة الإدارة — تحليلات الزيارات + سجلات الأخطاء (مثل Vercel Logs)
    "CREATE TABLE IF NOT EXISTS page_views (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT, session_id TEXT, user_id INTEGER, referrer TEXT, user_agent TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE INDEX IF NOT EXISTS idx_page_views_created ON page_views(created_at)",
    "CREATE INDEX IF NOT EXISTS idx_page_views_session ON page_views(session_id, created_at)",
    "CREATE TABLE IF NOT EXISTS visitor_heartbeats (session_id TEXT PRIMARY KEY, path TEXT, last_seen TEXT NOT NULL DEFAULT (datetime('now')), first_seen TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE INDEX IF NOT EXISTS idx_heartbeats_last_seen ON visitor_heartbeats(last_seen)",
    "CREATE TABLE IF NOT EXISTS server_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, level TEXT NOT NULL DEFAULT 'error', message TEXT, meta TEXT, path TEXT, method TEXT, status_code INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
    "CREATE INDEX IF NOT EXISTS idx_server_logs_created ON server_logs(created_at)",
    // ✅ التشفير من طرف لطرف (E2E) لرسائل الدردشة الفردية
    "ALTER TABLE users ADD COLUMN public_key TEXT DEFAULT ''",       // مفتاح ECDH العام للمستخدم (raw، Base64)
    "ALTER TABLE messages ADD COLUMN iv TEXT DEFAULT ''",            // متجه التهيئة (IV) الخاص بتشفير AES-GCM لكل رسالة
    "ALTER TABLE messages ADD COLUMN encrypted INTEGER DEFAULT 0",   // 1 إذا كان content مشفّراً من طرف لطرف
    // ✅ نسخة احتياطية لمفتاح التشفير الخاص، مغلّفة برمز PIN مكون من 6 أرقام.
    // تحل مشكلة فقدان فك تشفير الرسائل القديمة عند تغيّر الجلسة/الجهاز/النطاق
    // الفرعي: بدل ما كل origin يولّد مفتاح خاص جديد (ويكسر التوافق مع اللي قبله)،
    // أي origin/جهاز جديد يسترجع نفس المفتاح الأصلي عبر فك تغليف هذه النسخة
    // بالرمز. السيرفر لا يخزّن الـ PIN نفسه ولا المفتاح بصيغة قابلة للقراءة —
    // فقط: salt عشوائي، iv، النص المشفّر (wrapped_key)، وverifier (بصمة أحادية
    // الاتجاه تسمح للسيرفر يتحقق من صحة المحاولة قبل ما يرجّع wrapped_key).
    "CREATE TABLE IF NOT EXISTS key_backups (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, salt TEXT NOT NULL, iv TEXT NOT NULL, wrapped_key TEXT NOT NULL, verifier TEXT NOT NULL, iterations INTEGER NOT NULL DEFAULT 600000, failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TEXT DEFAULT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))",
    // ✅ الثيم المختار (نظام "الثيمات" — 20 نمط صناعي معرّفة في public/theme.css
    // كـ [data-theme="id"]). يُحفظ هنا فقط لمزامنة الاختيار بين الأجهزة؛
    // التطبيق الفعلي يبقى فوري من localStorage عبر public/themes.js.
    "ALTER TABLE users ADD COLUMN theme TEXT DEFAULT 'brass'",
  ];
  for (const sql of migrations) {
    try { await db.execute(sql); } catch(e) { /* column/table already exists */ }
  }
  // تعبئة قيمة أولية لآخر ظهور لأي مستخدم لم يُحدَّث عموده بعد (بعد إضافة العمود لأول مرة)
  try { await db.execute("UPDATE users SET last_seen = datetime('now') WHERE last_seen IS NULL OR last_seen = ''"); } catch(e) {}

  // ✅ إصلاح المنشورات القديمة (من قبل إضافة عمود records.user_id): كانت
  // تُخزَّن باسم/صورة صاحبها وقت النشر فقط (بلا ربط user_id)، فيفشل الـ JOIN
  // الحي بجدول users ويستمر عرضها بالاسم/الصورة/الرابط القديم حتى لو غيّرها
  // المستخدم لاحقاً. هنا نربط user_id لأي منشور قديم لسه بلا ربط (best-effort:
  // أولاً بمطابقة اسم المستخدم الحالي (فريد)، ثم بالاسم المعروض إن لم نجد)
  // — تنفَّذ مرة كل إقلاع، بس ما تُغيّر شي بعد أول تشغيل ناجح لأنها تستهدف فقط
  // الصفوف اللي مازالت user_id فيها NULL.
  try {
    await db.execute(`
      UPDATE records SET user_id = (SELECT id FROM users WHERE users.username = records.publisher LIMIT 1)
      WHERE user_id IS NULL AND EXISTS (SELECT 1 FROM users WHERE users.username = records.publisher)
    `);
    await db.execute(`
      UPDATE records SET user_id = (SELECT id FROM users WHERE users.display_name = records.publisher LIMIT 1)
      WHERE user_id IS NULL AND EXISTS (SELECT 1 FROM users WHERE users.display_name = records.publisher)
    `);
    // محاولة أوسع (غير حساسة لحالة الأحرف ومع تجاهل الفراغات الزائدة) لأي
    // منشورات لسه بلا ربط — تغطي حالات مثل اختلاف بسيط بالأحرف الكبيرة/الصغيرة
    await db.execute(`
      UPDATE records SET user_id = (
        SELECT id FROM users WHERE TRIM(LOWER(users.username)) = TRIM(LOWER(records.publisher)) LIMIT 1
      )
      WHERE user_id IS NULL AND EXISTS (
        SELECT 1 FROM users WHERE TRIM(LOWER(users.username)) = TRIM(LOWER(records.publisher))
      )
    `);
    await db.execute(`
      UPDATE records SET user_id = (
        SELECT id FROM users WHERE TRIM(LOWER(users.display_name)) = TRIM(LOWER(records.publisher)) LIMIT 1
      )
      WHERE user_id IS NULL AND EXISTS (
        SELECT 1 FROM users WHERE TRIM(LOWER(users.display_name)) = TRIM(LOWER(records.publisher))
      )
    `);
  } catch(e) { /* الأعمدة/الجدول غير موجودة بعد على تركيبات قديمة جداً */ }

  // Admin — Hostaka
  // لا يوجد إنشاء تلقائي لحساب الأدمن إطلاقاً (ولا بيانات افتراضية). حساب
  // الأدمن يُسجَّل يدوياً في قاعدة البيانات، وهذا أكثر أماناً: لا أسرار مكتوبة
  // في الكود ولا حقن تلقائي لحساب بصلاحيات عليا عند أي إقلاع/نشر جديد.

  console.log('✅ Hostaka DB ready');
}

// ──────────────────────────────────────────────────────────────
//  QUERIES
// ──────────────────────────────────────────────────────────────

// SELECT مشترك لمنشورات wiki.hostaka.fun — يجيب معلومات الناشر (بما فيها
// الدور، لعرض شارة admin)، وعدد التعليقات، واسم المستخدم اللي يتّم "تاغه"
// بـ @ لو المنشور نفسه تعليق/رد (يعني صاحب المنشور الأب اللي رد عليه)
const WIKI_POST_SELECT = `
  SELECT wp.*,
         u.username as author_username, u.display_name as author_display_name,
         COALESCE(u.avatar,'') as author_avatar, u.role as author_role,
         (SELECT COUNT(*) FROM wiki_posts c WHERE c.parent_id = wp.id) as comments_count,
         pu.username as mentioned_username
  FROM wiki_posts wp
  JOIN users u ON u.id = wp.author_id
  LEFT JOIN wiki_posts pp ON pp.id = wp.parent_id
  LEFT JOIN users pu ON pu.id = pp.author_id
`;

// SELECT مشترك لأخبار/تحديثات console — يجيب معلومات الناشر (اسم العرض +
// الصورة) عشان تُعرض بشكل طبيعي بالصفحة الرئيسية وبلوحة الإدارة معاً.
const NEWS_POST_SELECT = `
  SELECT np.*,
         u.username as author_username, u.display_name as author_display_name,
         COALESCE(u.avatar,'') as author_avatar
  FROM news_posts np
  JOIN users u ON u.id = np.author_id
`;

// صورة/اسم الناشر "الحالي" للمنشور. المنشورات القديمة كانت تحفظ نسخة وقت
// النشر (r.user_avatar / r.publisher)، فنفضّل بيانات المستخدم/الصفحة الحية،
// ونرجع للنسخة القديمة فقط لو ما فيه مستخدم/صفحة مرتبطة. الأسماء live_*
// عمداً حتى لا تتعارض مع r.* (انظر normalizeRow).
const LIVE_POST_AVATAR = `CASE
  WHEN r.page_id IS NOT NULL AND p.id IS NOT NULL THEN COALESCE(p.avatar,'')
  WHEN u.id IS NOT NULL THEN COALESCE(u.avatar,'')
  ELSE COALESCE(r.user_avatar,'')
END`;
const LIVE_POST_NAME = `CASE
  WHEN r.page_id IS NOT NULL AND p.id IS NOT NULL THEN COALESCE(p.name, r.publisher, '')
  ELSE COALESCE(u.display_name, u.username, r.publisher, '')
END`;
const LIVE_POST_VERIFIED = `CASE
  WHEN r.page_id IS NOT NULL AND p.id IS NOT NULL THEN COALESCE(p.verified, 0)
  ELSE COALESCE(u.verified, 0)
END`;
const LIVE_COMMENT_AVATAR = `CASE
  WHEN u.id IS NOT NULL THEN COALESCE(u.avatar,'')
  ELSE COALESCE(rc.avatar,'')
END`;
const LIVE_COMMENT_NAME = `CASE
  WHEN u.id IS NOT NULL THEN COALESCE(u.display_name,'')
  ELSE COALESCE(rc.display_name,'')
END`;

// Keep rank_score and the public counters for observability, but never leak
// moderation data (pending_reports) or SQL-only author keys to clients.
function stripRankingInternals(row) {
  const {
    pending_reports,
    author_key,
    author_user_id,
    author_created_at,
    has_media,
    base_score,
    author_rank,
    global_rank,
    ...rest
  } = row;
  return rest;
}

// Build the shared list query for the home feed and reels.
//
// sort:
//   "for_you" (default) -> x-algorithm-inspired weighted score
//   "latest"            -> chronological fallback (also used for search)
//
// Search and hashtag requests intentionally default to latest so an old viral
// post does not bury a direct match. Callers can still force sort=for_you.
function buildRecordsQuery({ viewerId = 0, limit = 0, offset = 0, search = '', sort = '', reelsOnly = false, seed = 0, kind = '' }) {
  const viewer = Number(viewerId) || 0;
  const w = getRanking(reelsOnly ? 'reel' : 'post');
  // A positive seed adds a small deterministic jitter so a fresh feed load can
  // vary its order. The client reuses the same seed while paginating, keeping
  // page boundaries stable. seed=0 keeps the original deterministic order.
  const safeSeed = Math.max(0, Math.min(Math.floor(Number(seed) || 0), 2147483647));
  const requestedSort = String(sort || '').trim().toLowerCase();
  const effectiveSort = requestedSort === 'latest' || requestedSort === 'for_you'
    ? requestedSort
    : (search ? 'latest' : 'for_you');

  // Order matters: f, pf, sp, close_friends, own posts, blocks x2, viewer report.
  const args = [viewer, viewer, viewer, viewer, viewer, viewer, viewer, viewer];

  let whereSql = `
    WHERE (r.scheduled_at IS NULL OR r.scheduled_at = '' OR r.scheduled_at <= datetime('now'))
      AND COALESCE(r.suspended,0) = 0
      AND (
        COALESCE(r.privacy,'public') = 'public'
        OR (r.privacy = 'close_friends' AND EXISTS (SELECT 1 FROM close_friends cf WHERE cf.user_id = COALESCE(r.user_id, u.id) AND cf.friend_id = ?))
      )
      AND (
        COALESCE(r.user_id, u.id) = ?
        OR COALESCE(u.is_private,0) = 0
        OR f.follower_id IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM blocks b
        WHERE (b.user_id = ? AND b.blocked_id = COALESCE(r.user_id, u.id))
           OR (b.user_id = COALESCE(r.user_id, u.id) AND b.blocked_id = ?)
      )
      AND NOT EXISTS (
        SELECT 1 FROM reports rep
        WHERE rep.type = 'post' AND rep.target_id = r.id
          AND rep.reporter_id = ? AND rep.status <> 'dismissed'
      )`;

  if (reelsOnly) {
    whereSql += `\n      AND r.video IS NOT NULL AND r.video <> '' AND r.is_reel = 1`;
  }

  // فلاتر البحث بالنوع (صور / فيديوهات / ريلز)
  if (kind === 'image') {
    whereSql += `\n      AND r.image IS NOT NULL AND r.image <> ''`;
  } else if (kind === 'video') {
    whereSql += `\n      AND r.video IS NOT NULL AND r.video <> '' AND COALESCE(r.is_reel, 0) = 0`;
  } else if (kind === 'reel') {
    whereSql += `\n      AND r.video IS NOT NULL AND r.video <> '' AND r.is_reel = 1`;
  }

  if (search) {
    // بحث بالمحتوى واسم الناشر واسم الصفحة (الهروب بـ ! عشان % و _ ما تتحول لـ wildcard)
    const like = '%' + String(search).toLowerCase().replace(/[!%_]/g, m => '!' + m) + '%';
    whereSql += `\n      AND (LOWER(r.content) LIKE ? ESCAPE '!' OR LOWER(COALESCE(u.username, r.publisher, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(u.display_name, '')) LIKE ? ESCAPE '!' OR LOWER(COALESCE(p.name, '')) LIKE ? ESCAPE '!')`;
    args.push(like, like, like, like);
  }

  const baseCte = `
    WITH base AS (
      SELECT r.*,
             ${LIVE_POST_AVATAR} as live_user_avatar,
             ${LIVE_POST_NAME} as publisher_name,
             COALESCE(u.username, '') as publisher_username,
             ${LIVE_POST_VERIFIED} as publisher_verified,
             p.username as page_username,
             COALESCE(r.user_id, u.id) as author_user_id,
             CASE WHEN f.follower_id IS NOT NULL THEN 1 ELSE 0 END as is_followed_author,
             CASE WHEN pf.id IS NOT NULL THEN 1 ELSE 0 END as is_followed_page,
             CASE WHEN sp.id IS NOT NULL THEN 1 ELSE 0 END as is_saved,
             (SELECT COUNT(*) FROM record_reactions rr WHERE rr.record_id = r.id) as reaction_count,
             (SELECT COUNT(DISTINCT rc.user_id) FROM record_comments rc WHERE rc.record_id = r.id) as comment_count,
             (SELECT COUNT(*) FROM saved_posts sv WHERE sv.record_id = r.id) as save_count,
             COALESCE(CASE WHEN r.page_id IS NOT NULL AND p.id IS NOT NULL THEN p.created_at ELSE u.created_at END, r.created_at) as author_created_at,
             (SELECT COUNT(*) FROM reports rep2 WHERE rep2.type = 'post' AND rep2.target_id = r.id AND rep2.status = 'pending') as pending_reports,
             CASE WHEN (r.image IS NOT NULL AND r.image <> '') OR (r.video IS NOT NULL AND r.video <> '') THEN 1 ELSE 0 END as has_media
      FROM records r
      LEFT JOIN users u ON (u.id = r.user_id) OR (r.user_id IS NULL AND TRIM(LOWER(u.username)) = TRIM(LOWER(r.publisher)))
      LEFT JOIN pages p ON p.id = r.page_id
      LEFT JOIN follows f ON f.follower_id = ? AND f.followed_id = COALESCE(r.user_id, u.id)
      LEFT JOIN page_follows pf ON pf.page_id = r.page_id AND pf.user_id = ?
      LEFT JOIN saved_posts sp ON sp.record_id = r.id AND sp.user_id = ?
      ${whereSql}
    )`;

  if (effectiveSort === 'latest') {
    let sql = `${baseCte}
      SELECT * FROM base
      ORDER BY created_at DESC, id DESC`;
    if (limit) {
      sql += ' LIMIT ? OFFSET ?';
      args.push(limit, offset || 0);
    }
    return { sql, args };
  }

  // Score = (saturated engagement + recency) × network × new-author × reports × media.
  // Then apply repeated-author decay, matching x-algorithm's author diversity step.
  const engagement = `(${w.reactionWeight} * reaction_count + ${w.commentWeight} * comment_count + ${w.saveWeight} * save_count)`;
  const saturatedEngagement = `(${engagement} / (${engagement} + ${w.engagementSaturation}))`;
  const freshness = `(1.0 / (1.0 + (MAX(0.0, (julianday('now') - julianday(created_at)) * 24.0) / ${w.halfLifeHours})))`;
  const quality = `((${saturatedEngagement} * ${w.engagementShare}) + (${freshness} * ${w.freshnessShare}))`;
  const network = `CASE
      WHEN is_followed_author = 1 THEN ${w.followedAuthorBoost}
      WHEN is_followed_page = 1 THEN ${w.followedPageBoost}
      ELSE ${w.outOfNetworkDiscount}
    END`;
  const newAuthor = `CASE WHEN author_created_at >= datetime('now', '-${w.newAuthorDays} days') THEN ${w.newAuthorBoost} ELSE 1.0 END`;
  const reportPenalty = `CASE WHEN pending_reports > 0 THEN ${w.pendingReportPenalty} ELSE 1.0 END`;
  const media = `CASE WHEN has_media = 1 THEN ${w.mediaBoost} ELSE 1.0 END`;
  const baseScore = `(${quality} * ${network} * ${newAuthor} * ${reportPenalty} * ${media})`;
  const authorKey = `CASE
      WHEN page_id IS NOT NULL THEN 'p:' || page_id
      WHEN author_user_id IS NOT NULL THEN 'u:' || author_user_id
      ELSE 'n:' || LOWER(publisher)
    END`;
  const diversity = `CASE
      WHEN author_rank <= 0 THEN 1.0
      WHEN author_rank = 1 THEN ${w.diversityDecay}
      WHEN author_rank = 2 THEN ${w.diversityDecay * w.diversityDecay}
      ELSE ${w.diversityFloor}
    END`;
  // Deterministic pseudo-random multiplier in [1 - jitter/2, 1 + jitter/2].
  // It depends only on the record id and the client's seed, so the same seed
  // produces the same order for every page request in one feed session.
  const refreshJitter = safeSeed > 0
    ? ` * (1.0 + (((ABS(ranked.id * (${safeSeed} % 997 + 1) + ${safeSeed}) % 1000) / 1000.0) - 0.5) * ${w.refreshJitter})`
    : '';
  const rotationSize = Math.max(0, Math.floor(Number(w.rotationSize) || 0));
  const rotationEnabled = safeSeed > 0 && rotationSize > 0;
  const rotationFlag = rotationEnabled ? '1' : '0';
  const rotationHash = `ABS(ordered.id * (${safeSeed} % 997 + 1) + ${safeSeed}) % 1000`;

  let sql = `${baseCte},
    candidates AS (
      SELECT base.*,
             ${baseScore} AS base_score,
             ${authorKey} AS author_key
      FROM base
    ),
    ranked AS (
      SELECT candidates.*,
             ROW_NUMBER() OVER (PARTITION BY author_key ORDER BY base_score DESC, id DESC) - 1 AS author_rank
      FROM candidates
    ),
    scored AS (
      SELECT ranked.*,
             ranked.base_score * ${diversity}${refreshJitter} AS rank_score
      FROM ranked
    ),
    ordered AS (
      SELECT scored.*,
             ROW_NUMBER() OVER (ORDER BY rank_score DESC, created_at DESC, id DESC) AS global_rank
      FROM scored
    )
    SELECT ordered.*
    FROM ordered
    ORDER BY
      CASE WHEN ${rotationFlag} = 1 AND global_rank <= ${rotationSize} THEN 0 ELSE 1 END,
      CASE WHEN ${rotationFlag} = 1 AND global_rank <= ${rotationSize} THEN ${rotationHash} ELSE 0 END,
      rank_score DESC, ordered.created_at DESC, ordered.id DESC`;
  if (limit) {
    sql += ' LIMIT ? OFFSET ?';
    args.push(limit, offset || 0);
  }
  return { sql, args };
}

const q = {
  // ── Users ──
  getUserByEmail:   (email)    => db.execute({ sql:'SELECT * FROM users WHERE email=?', args:[email] }).then(first),
  getUserById:      (id)       => db.execute({ sql:'SELECT id,username,email,role,avatar,bio,game_id,display_name,cover,cover_type,verified,suspended,suspend_reason,birth_date,totp_enabled,is_private,message_privacy,country,favorite_song,school,certificates,last_seen,read_receipts,theme,created_at FROM users WHERE id=?', args:[id] }).then(first),
  getUserByIdFull:  (id)       => db.execute({ sql:'SELECT * FROM users WHERE id=?', args:[id] }).then(first),
  touchLastSeen: (id) => db.execute({ sql:"UPDATE users SET last_seen=datetime('now') WHERE id=?", args:[id] }).catch(()=>{}),
  getUserStatus: async (username) => {
    const u = await db.execute({ sql:'SELECT id, last_seen FROM users WHERE username=?', args:[username] }).then(first);
    if (!u) return null;
    return u;
  },
  getPublicProfile: (username, viewerId = null) => {
    return db.execute({ 
      sql: `
        SELECT 
          u.id, u.username, u.display_name, u.avatar, u.bio, u.game_id, u.role, u.verified, u.cover, u.cover_type, u.created_at,
          u.is_private, u.message_privacy, u.country, u.favorite_song, u.school, u.certificates, u.read_receipts,
          (SELECT COUNT(*) FROM follows WHERE followed_id = u.id) AS followers_count,
          (SELECT COUNT(*) FROM follows WHERE follower_id = u.id) AS following_count,
          EXISTS (SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = u.id) AS is_following
        FROM users u
        WHERE u.username = ?
      `,
      args: [viewerId || 0, username]
    }).then(first);
  },
  createUser:       (username,email,password) => db.execute({ sql:'INSERT INTO users (username,email,password) VALUES (?,?,?)', args:[username,email,password] }),
  createVerifiedUser: (username,email,password) => db.execute({ sql:'INSERT INTO users (username,email,password,email_verified) VALUES (?,?,?,1)', args:[username,email,password] }),
  getUserByUsername: (username) => db.execute({ sql:'SELECT * FROM users WHERE username=?', args:[username] }).then(first),
  setUserPublicKey: (userId, publicKey) => db.execute({ sql:'UPDATE users SET public_key=? WHERE id=?', args:[publicKey, userId] }),

  // ===== نسخة PIN الاحتياطية لمفتاح التشفير (E2E) =====
  getKeyBackup: (userId) => db.execute({
    sql: 'SELECT * FROM key_backups WHERE user_id=?', args: [userId]
  }).then(first),
  upsertKeyBackup: (userId, { salt, iv, wrappedKey, verifier, iterations }) => db.execute({
    sql: `INSERT INTO key_backups (user_id, salt, iv, wrapped_key, verifier, iterations, failed_attempts, locked_until, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 0, NULL, datetime('now'))
          ON CONFLICT(user_id) DO UPDATE SET
            salt=excluded.salt, iv=excluded.iv, wrapped_key=excluded.wrapped_key,
            verifier=excluded.verifier, iterations=excluded.iterations,
            failed_attempts=0, locked_until=NULL, updated_at=datetime('now')`,
    args: [userId, salt, iv, wrappedKey, verifier, iterations]
  }),
  deleteKeyBackup: (userId) => db.execute({ sql: 'DELETE FROM key_backups WHERE user_id=?', args: [userId] }),
  incrementKeyBackupFailedAttempts: (userId) => db.execute({
    sql: `UPDATE key_backups SET failed_attempts = failed_attempts + 1, updated_at = datetime('now') WHERE user_id=?`,
    args: [userId]
  }),
  lockKeyBackup: (userId, lockedUntilIso) => db.execute({
    sql: `UPDATE key_backups SET locked_until=?, updated_at=datetime('now') WHERE user_id=?`,
    args: [lockedUntilIso, userId]
  }),
  resetKeyBackupFailedAttempts: (userId) => db.execute({
    sql: `UPDATE key_backups SET failed_attempts=0, locked_until=NULL, updated_at=datetime('now') WHERE user_id=?`,
    args: [userId]
  }),
  updateUserPasswordByEmail: (email, passwordHash) => db.execute({ sql:'UPDATE users SET password=? WHERE email=?', args:[passwordHash, email] }),
  updateProfile:    (display_name,bio,game_id,avatar,cover,id,country,favorite_song,school,certificates,cover_type) => db.execute({ sql:'UPDATE users SET display_name=?,bio=?,game_id=?,avatar=?,cover=?,cover_type=?,country=?,favorite_song=?,school=?,certificates=? WHERE id=?', args:[display_name,bio,game_id,avatar,cover,cover_type||'image',country||'',favorite_song||'',school||'',certificates||'',id] }),
  updatePrivacy:        (id, isPrivate) => db.execute({ sql:'UPDATE users SET is_private=? WHERE id=?', args:[isPrivate?1:0, id] }),
  updateMessagePrivacy: (id, pref) => db.execute({ sql:'UPDATE users SET message_privacy=? WHERE id=?', args:[pref, id] }),

  // ===== الثيمات (20 نمط صناعي، انظر public/theme.css و public/themes.js) =====
  getUserTheme: (id) => db.execute({ sql:'SELECT theme FROM users WHERE id=?', args:[id] }).then(r => (first(r) || {}).theme || 'brass'),
  updateTheme:  (id, theme) => db.execute({ sql:'UPDATE users SET theme=? WHERE id=?', args:[theme, id] }),

  // ── الأصدقاء المقربون ──
  getCloseFriends:    (userId) => db.execute({ sql:`SELECT u.id,u.username,u.display_name,u.avatar,u.verified FROM close_friends cf JOIN users u ON u.id=cf.friend_id WHERE cf.user_id=? ORDER BY cf.created_at DESC`, args:[userId] }).then(rows),
  isCloseFriend:      (userId, friendId) => db.execute({ sql:'SELECT 1 FROM close_friends WHERE user_id=? AND friend_id=?', args:[userId, friendId] }).then(first).then(r => !!r),
  addCloseFriend:     (userId, friendId) => db.execute({ sql:'INSERT OR IGNORE INTO close_friends (user_id, friend_id) VALUES (?,?)', args:[userId, friendId] }),
  removeCloseFriend:  (userId, friendId) => db.execute({ sql:'DELETE FROM close_friends WHERE user_id=? AND friend_id=?', args:[userId, friendId] }),
  updateUsername:      (id, username) => db.execute({ sql:'UPDATE users SET username=? WHERE id=?', args:[username, id] }),
  updateEmail:          (id, email)    => db.execute({ sql:'UPDATE users SET email=? WHERE id=?', args:[email, id] }),
  updateUserPassword:   (id, passwordHash) => db.execute({ sql:'UPDATE users SET password=? WHERE id=?', args:[passwordHash, id] }),
  updateBirthDate:      (id, birth_date) => db.execute({ sql:'UPDATE users SET birth_date=? WHERE id=?', args:[birth_date||'', id] }),

  // ── مصادقة ثنائية (2FA/TOTP) ──
  setTotpSecretPending: (id, secret) => db.execute({ sql:'UPDATE users SET totp_secret=?, totp_enabled=0 WHERE id=?', args:[secret, id] }),
  enableTotp:           (id, backupCodesJson) => db.execute({ sql:'UPDATE users SET totp_enabled=1, totp_backup_codes=? WHERE id=?', args:[backupCodesJson, id] }),
  disableTotp:          (id) => db.execute({ sql:"UPDATE users SET totp_enabled=0, totp_secret='', totp_backup_codes='' WHERE id=?", args:[id] }),
  updateTotpBackupCodes: (id, json) => db.execute({ sql:'UPDATE users SET totp_backup_codes=? WHERE id=?', args:[json, id] }),

  // ── الجلسات/الأجهزة ──
  createSession: (userId, jti, device, browser, os, ip, location, userAgent, username) => db.execute({
    sql:`INSERT INTO user_sessions (user_id, jti, device, browser, os, ip, location, user_agent, username, created_at, last_active) VALUES (?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))`,
    args:[userId, jti, device||'', browser||'', os||'', ip||'', location||'', userAgent||'', username||'']
  }),
  getSessionByJti: (jti) => db.execute({ sql:'SELECT * FROM user_sessions WHERE jti=?', args:[jti] }).then(first),
  touchSession: (jti) => db.execute({ sql:"UPDATE user_sessions SET last_active=datetime('now') WHERE jti=?", args:[jti] }),
  getUserSessions: (userId) => db.execute({ sql:'SELECT * FROM user_sessions WHERE user_id=? AND revoked=0 ORDER BY last_active DESC', args:[userId] }).then(rows),
  revokeSession: (userId, sessionId) => db.execute({ sql:'UPDATE user_sessions SET revoked=1 WHERE id=? AND user_id=?', args:[sessionId, userId] }),
  revokeSessionByJti: (jti) => db.execute({ sql:'UPDATE user_sessions SET revoked=1 WHERE jti=?', args:[jti] }),
  revokeAllSessions: (userId, exceptJti) => db.execute({ sql:'UPDATE user_sessions SET revoked=1 WHERE user_id=? AND jti!=?', args:[userId, exceptJti||''] }),

  // ── تنبيهات الأمان ──
  logSecurityEvent: (userId, type, description, ip, device) => db.execute({
    sql:`INSERT INTO security_events (user_id, type, description, ip, device) VALUES (?,?,?,?,?)`,
    args:[userId, type, description||'', ip||'', device||'']
  }),
  getSecurityEvents: (userId, limit=30) => db.execute({ sql:'SELECT * FROM security_events WHERE user_id=? ORDER BY created_at DESC LIMIT ?', args:[userId, limit] }).then(rows),

  // ── Account Changes (تعديل يوزر نيم/بريد/كلمة مرور/حذف حساب بتأكيد كود بريد) ──
  getAccountChange: (userId, purpose) => db.execute({ sql:'SELECT * FROM account_changes WHERE user_id=? AND purpose=?', args:[userId, purpose] }).then(first),
  upsertAccountChange: (userId, purpose, payload, targetEmail, code, expiresAt) => db.execute({
    sql: `INSERT INTO account_changes (user_id,purpose,payload,target_email,code,attempts,expires_at,last_sent_at)
          VALUES (?,?,?,?,?,0,?,datetime('now'))
          ON CONFLICT(user_id,purpose) DO UPDATE SET
            payload=excluded.payload,
            target_email=excluded.target_email,
            code=excluded.code,
            attempts=0,
            expires_at=excluded.expires_at,
            last_sent_at=datetime('now')`,
    args: [userId, purpose, payload, targetEmail, code, expiresAt]
  }),
  bumpAccountChangeCode: (userId, purpose, code, expiresAt) => db.execute({
    sql: `UPDATE account_changes SET code=?, attempts=0, expires_at=?, last_sent_at=datetime('now') WHERE user_id=? AND purpose=?`,
    args: [code, expiresAt, userId, purpose]
  }),
  incrementAccountChangeAttempts: (userId, purpose) => db.execute({ sql:'UPDATE account_changes SET attempts=attempts+1 WHERE user_id=? AND purpose=?', args:[userId, purpose] }),
  deleteAccountChange: (userId, purpose) => db.execute({ sql:'DELETE FROM account_changes WHERE user_id=? AND purpose=?', args:[userId, purpose] }),
  listUsers:        () => db.execute('SELECT id,username,email,role,avatar,display_name,verified,suspended,suspend_reason,totp_enabled,created_at FROM users ORDER BY created_at DESC').then(rows),
  listPublicUsers:  () => db.execute('SELECT id,username,display_name,avatar,role,verified FROM users ORDER BY username ASC').then(rows),
  // للـ sitemap.xml: فقط الحسابات العامة (غير الخاصة وغير الموقوفة)، بحدّ أقصى معقول
  listPublicUsernames: () => db.execute(
    "SELECT username, created_at FROM users WHERE COALESCE(is_private,0)=0 AND COALESCE(suspended,0)=0 ORDER BY created_at DESC LIMIT 2000"
  ).then(rows),
  listAllPages: () => db.execute(
    "SELECT username, created_at FROM pages ORDER BY created_at DESC LIMIT 2000"
  ).then(rows),
  listPublicPostIds: () => db.execute(
    `SELECT r.id, r.created_at FROM records r
     LEFT JOIN users u ON u.id = r.user_id
     WHERE COALESCE(r.privacy,'public')='public'
       AND COALESCE(r.suspended,0)=0
       AND (r.scheduled_at IS NULL OR r.scheduled_at='' OR r.scheduled_at <= datetime('now'))
       AND (r.page_id IS NOT NULL OR u.id IS NULL OR COALESCE(u.is_private,0)=0)
     ORDER BY r.created_at DESC LIMIT 3000`
  ).then(rows),
  deleteUser:       (id) => db.execute({ sql:"DELETE FROM users WHERE id=? AND role!='admin'", args:[id] }),
  updateUserRole:   (role,id) => db.execute({ sql:'UPDATE users SET role=? WHERE id=?', args:[role,id] }),
  // بحث الحسابات: يرجّع حتى limit+1 صف (للمعرفة إذا في صفحة تالية)
  searchUsers: (q, limit, offset) => {
    const esc = String(q).replace(/[\\%_]/g, c => '\\' + c);
    const lim = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 50);
    const off = Math.max(parseInt(offset, 10) || 0, 0);
    return db.execute({
      sql: `SELECT id,username,display_name,avatar,role,verified,is_private,bio
            FROM users
            WHERE COALESCE(suspended,0) = 0
              AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
            ORDER BY CASE WHEN LOWER(username) = LOWER(?) THEN 0 ELSE 1 END,
                     verified DESC, LOWER(username) ASC
            LIMIT ? OFFSET ?`,
      args: ['%' + esc + '%', '%' + esc + '%', String(q), lim, off]
    }).then(rows);
  },
  // بحث الصفحات/القنوات بالاسم أو المعرّف (يستخدمه بحث المنصة)
  searchPages: (q, limit, offset) => {
    const esc = String(q).replace(/[\\%_]/g, c => '\\' + c);
    const lim = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 50);
    const off = Math.max(parseInt(offset, 10) || 0, 0);
    return db.execute({
      sql: `SELECT p.id, p.username, p.name, p.avatar, p.bio, p.category, p.verified,
                   (SELECT COUNT(*) FROM page_follows pf WHERE pf.page_id = p.id) AS followers_count,
                   (SELECT COUNT(*) FROM records rc WHERE rc.page_id = p.id AND COALESCE(rc.suspended,0) = 0) AS posts_count
            FROM pages p
            JOIN users o ON o.id = p.owner_id
            WHERE COALESCE(o.suspended,0) = 0
              AND (p.name LIKE ? ESCAPE '\\' OR p.username LIKE ? ESCAPE '\\')
            ORDER BY CASE WHEN LOWER(p.username) = LOWER(?) OR LOWER(p.name) = LOWER(?) THEN 0 ELSE 1 END,
                     p.verified DESC, (SELECT COUNT(*) FROM page_follows pf2 WHERE pf2.page_id = p.id) DESC, LOWER(p.name) ASC
            LIMIT ? OFFSET ?`,
      args: ['%' + esc + '%', '%' + esc + '%', String(q), String(q), lim, off]
    }).then(rows);
  },
  suspendUser:      (id,reason) => db.execute({ sql:"UPDATE users SET suspended=1,suspend_reason=? WHERE id=? AND role!='admin'", args:[reason||'',id] }),
  unsuspendUser:    (id) => db.execute({ sql:"UPDATE users SET suspended=0,suspend_reason='' WHERE id=?", args:[id] }),
  suspendRecord:    (id,reason) => db.execute({ sql:"UPDATE records SET suspended=1,suspend_reason=? WHERE id=?", args:[reason||'',id] }),
  unsuspendRecord:  (id) => db.execute({ sql:"UPDATE records SET suspended=0,suspend_reason='' WHERE id=?", args:[id] }),

  // ── Records ──
  listRecords: (viewerId, limit, offset, search, sort, seed, kind) => {
    const { sql, args } = buildRecordsQuery({ viewerId, limit, offset, search, sort, seed, kind });
    return db.execute({ sql, args }).then(rows).then(rs => rs.map(stripRankingInternals));
  },
  // فحص المحتوى القديم تلقائياً دفعةً دفعة (يستخدمه مسار إدارة الفلترة).
  listRecordsForModerationScan: (limit, offset) => db.execute({
    sql: `SELECT id,user_id,publisher,content,image,video,is_reel,created_at
          FROM records
          WHERE COALESCE(suspended,0)=0
          ORDER BY id DESC
          LIMIT ? OFFSET ?`,
    args: [limit || 100, offset || 0]
  }).then(rows),
  // نسخة إدارية من listRecords: تشمل المنشورات المعلَّقة (suspended) وما
  // تطبّق فلترة الخصوصية العادية، عشان المشرف/الأدمن يشوف كل شي وقادر
  // يعلّق/يرجّع أي منشور من لوحة console
  listRecordsForAdmin: () => db.execute({ sql: `
    SELECT r.*,
           ${LIVE_POST_AVATAR} as live_user_avatar,
           ${LIVE_POST_NAME} as publisher_name,
           COALESCE(u.username, '') as publisher_username,
           p.username as page_username,
           ${LIVE_POST_VERIFIED} as publisher_verified
    FROM records r
    LEFT JOIN users u ON (u.id = r.user_id) OR (r.user_id IS NULL AND TRIM(LOWER(u.username)) = TRIM(LOWER(r.publisher)))
    LEFT JOIN pages p ON p.id = r.page_id
    ORDER BY r.created_at DESC
  `, args: [] }).then(rows),
  getRecordById: (id) => db.execute({ sql: `
    SELECT r.*,
           ${LIVE_POST_AVATAR} as live_user_avatar,
           ${LIVE_POST_NAME} as publisher_name,
           COALESCE(u.username, '') as publisher_username,
           ${LIVE_POST_VERIFIED} as publisher_verified,
           p.username as page_username
    FROM records r
    LEFT JOIN users u ON (u.id = r.user_id) OR (r.user_id IS NULL AND TRIM(LOWER(u.username)) = TRIM(LOWER(r.publisher)))
    LEFT JOIN pages p ON p.id = r.page_id
    WHERE r.id = ?
  `, args: [id] }).then(first),
  createRecord: async (user_id, publisher, user_role, user_avatar, content, image, video, isReel, videoWidth, videoHeight, pageId, privacy, scheduledAt) => {
    // video/is_reel/video_width/video_height/page_id/privacy/scheduled_at معاملات جديدة (اختيارية)
    try {
      return await db.execute({
        sql: 'INSERT INTO records (user_id,publisher,user_role,user_avatar,content,image,video,is_reel,video_width,video_height,page_id,privacy,scheduled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        args: [user_id, publisher, user_role, user_avatar, content, image || '', video || '', isReel ? 1 : 0, videoWidth || 0, videoHeight || 0, pageId || null, privacy || 'public', scheduledAt || null]
      });
    } catch(e) {
      // إذا فشل (مثلاً لعدم وجود أعمدة الريلز/الصفحات في الإصدارات القديمة)، نعيد المحاولة بالمخطط القديم
      console.warn('⚠️ Reel/page/privacy columns missing, falling back to older schema');
      try {
        return await db.execute({
          sql: 'INSERT INTO records (user_id,publisher,user_role,user_avatar,content,image,video) VALUES (?,?,?,?,?,?,?)',
          args: [user_id, publisher, user_role, user_avatar, content, image || '', video || '']
        });
      } catch(e2) {
        return await db.execute({
          sql: 'INSERT INTO records (publisher,content,image) VALUES (?,?,?)',
          args: [publisher, content, image || '']
        });
      }
    }
  },
  updateRecord: (id, content, image) => db.execute({
    sql: 'UPDATE records SET content=?, image=?, edited=1 WHERE id=?',
    args: [content || '', image || '', id]
  }),
  updateRecordPrivacy: (id, privacy, scheduledAt) => db.execute({
    sql: 'UPDATE records SET privacy=?, scheduled_at=? WHERE id=?',
    args: [privacy || 'public', scheduledAt || null, id]
  }),
  deleteRecord: (id) => db.execute({ sql:'DELETE FROM records WHERE id=?', args:[id] }),
  getRecord:    (id) => db.execute({ sql:'SELECT * FROM records WHERE id=?', args:[id] }).then(first),
  getUserPosts: (uid, viewerId) => (Number(viewerId) === Number(uid)
    ? db.execute({ sql:`SELECT r.*, CASE WHEN sp.id IS NOT NULL THEN 1 ELSE 0 END as is_saved
        FROM records r LEFT JOIN saved_posts sp ON sp.record_id = r.id AND sp.user_id = ?
        WHERE r.user_id=? ORDER BY COALESCE(r.pinned,0) DESC, r.created_at DESC`, args:[viewerId||0, uid] }).then(rows)
    : db.execute({ sql:`SELECT r.*, CASE WHEN sp.id IS NOT NULL THEN 1 ELSE 0 END as is_saved
        FROM records r LEFT JOIN saved_posts sp ON sp.record_id = r.id AND sp.user_id = ?
        WHERE r.user_id=?
        AND COALESCE(r.suspended,0)=0
        AND (r.scheduled_at IS NULL OR r.scheduled_at = '' OR r.scheduled_at <= datetime('now'))
        AND (
          COALESCE(r.privacy,'public') = 'public'
          OR (r.privacy = 'close_friends' AND EXISTS (SELECT 1 FROM close_friends cf WHERE cf.user_id = r.user_id AND cf.friend_id = ?))
        )
        ORDER BY COALESCE(r.pinned,0) DESC, r.created_at DESC`, args:[viewerId||0, uid, viewerId||0] }).then(rows)),

  // ── تثبيت المنشور في الملف الشخصي (منشور واحد فقط في كل مرة) ──
  pinPost: async (userId, recordId) => {
    await db.execute({ sql:"UPDATE records SET pinned=0, pinned_at='' WHERE user_id=? AND pinned=1", args:[userId] });
    await db.execute({ sql:"UPDATE records SET pinned=1, pinned_at=datetime('now') WHERE id=? AND user_id=?", args:[recordId, userId] });
  },
  unpinPost: (userId, recordId) => db.execute({ sql:"UPDATE records SET pinned=0, pinned_at='' WHERE id=? AND user_id=?", args:[recordId, userId] }),

  // ── حفظ المنشورات/الريلز ──
  isPostSaved: (userId, recordId) => db.execute({ sql:'SELECT id FROM saved_posts WHERE user_id=? AND record_id=?', args:[userId, recordId] }).then(r => !!first(r)),
  savePost:    (userId, recordId, collectionId) => db.execute({ sql:'INSERT OR IGNORE INTO saved_posts (user_id, record_id, collection_id) VALUES (?,?,?)', args:[userId, recordId, collectionId || null] }),
  unsavePost:  (userId, recordId) => db.execute({ sql:'DELETE FROM saved_posts WHERE user_id=? AND record_id=?', args:[userId, recordId] }),
  getSavedPosts: (userId, collectionId) => {
    let sql = `
    SELECT r.*,
           ${LIVE_POST_AVATAR} as live_user_avatar,
           ${LIVE_POST_NAME} as publisher_name,
           COALESCE(u.username, '') as publisher_username,
           ${LIVE_POST_VERIFIED} as publisher_verified,
           p.username as page_username,
           1 as is_saved,
           sp.collection_id as collection_id,
           sp.created_at as saved_at
    FROM saved_posts sp
    JOIN records r ON r.id = sp.record_id
    LEFT JOIN users u ON (u.id = r.user_id) OR (r.user_id IS NULL AND TRIM(LOWER(u.username)) = TRIM(LOWER(r.publisher)))
    LEFT JOIN pages p ON p.id = r.page_id
    WHERE sp.user_id = ?
      AND COALESCE(r.suspended,0)=0
      AND (
        r.user_id = ?
        OR (
          COALESCE(r.suspended,0)=0
          AND (r.scheduled_at IS NULL OR TRIM(r.scheduled_at)='' OR datetime(r.scheduled_at) <= datetime('now'))
          AND (
            (
              COALESCE(r.privacy,'public')='public'
              AND (
                r.page_id IS NOT NULL
                OR COALESCE(u.is_private,0)=0
                OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=? AND f.followed_id=r.user_id)
              )
            )
            OR (
              r.privacy='close_friends'
              AND EXISTS (SELECT 1 FROM close_friends cf WHERE cf.user_id=r.user_id AND cf.friend_id=?)
            )
          )
        )
      )`;
    const args = [userId, userId, userId, userId];
    if (collectionId === 'uncategorized') {
      sql += ' AND sp.collection_id IS NULL';
    } else if (collectionId) {
      sql += ' AND sp.collection_id = ?';
      args.push(collectionId);
    }
    sql += ' ORDER BY sp.created_at DESC';
    return db.execute({ sql, args }).then(rows);
  },

  // ── Reels (فيديوهات عمودية) ──
  listReels: (viewerId, sort, seed) => {
    const { sql, args } = buildRecordsQuery({ viewerId, sort, reelsOnly: true, seed });
    return db.execute({ sql, args }).then(rows).then(rs => rs.map(stripRankingInternals));
  },

  // ── Hostaka Video (فيديوهات أفقية/عادية بطريقة يوتيوب) ──
  listVideos: (viewerId) => db.execute({ sql: `
    SELECT r.*,
           ${LIVE_POST_AVATAR} as live_user_avatar,
           ${LIVE_POST_NAME} as publisher_name,
           COALESCE(u.username, '') as publisher_username,
           ${LIVE_POST_VERIFIED} as publisher_verified,
           p.username as page_username,
           CASE WHEN f.follower_id IS NOT NULL THEN 1 ELSE 0 END as is_followed_author,
           CASE WHEN sp.id IS NOT NULL THEN 1 ELSE 0 END as is_saved
    FROM records r
    LEFT JOIN users u ON (u.id = r.user_id) OR (r.user_id IS NULL AND TRIM(LOWER(u.username)) = TRIM(LOWER(r.publisher)))
    LEFT JOIN pages p ON p.id = r.page_id
    LEFT JOIN follows f ON f.follower_id = ? AND f.followed_id = r.user_id
    LEFT JOIN saved_posts sp ON sp.record_id = r.id AND sp.user_id = ?
    WHERE r.video IS NOT NULL AND r.video != '' AND COALESCE(r.is_reel,0) = 0
      AND COALESCE(r.suspended,0) = 0
      AND COALESCE(r.privacy,'public') = 'public'
      AND (r.scheduled_at IS NULL OR r.scheduled_at = '' OR r.scheduled_at <= datetime('now'))
    ORDER BY r.created_at DESC
  `, args: [viewerId || 0, viewerId || 0] }).then(rows),

  // ── مجموعات الحفظ الخاصة (Save Collections) ──
  listSaveCollections: (userId) => db.execute({ sql: `
    SELECT sc.*, COUNT(sp.id) as items_count
    FROM save_collections sc
    LEFT JOIN saved_posts sp ON sp.collection_id = sc.id AND sp.user_id = sc.user_id
    WHERE sc.user_id = ?
    GROUP BY sc.id
    ORDER BY sc.created_at DESC
  `, args: [userId] }).then(rows),
  createSaveCollection: (userId, name) => db.execute({
    sql: 'INSERT INTO save_collections (user_id, name) VALUES (?,?)',
    args: [userId, name]
  }),
  getSaveCollection: (userId, id) => db.execute({ sql:'SELECT * FROM save_collections WHERE id=? AND user_id=?', args:[id, userId] }).then(first),
  deleteSaveCollection: async (userId, id) => {
    await db.execute({ sql:'UPDATE saved_posts SET collection_id=NULL WHERE collection_id=? AND user_id=?', args:[id, userId] });
    return db.execute({ sql:'DELETE FROM save_collections WHERE id=? AND user_id=?', args:[id, userId] });
  },
  renameSaveCollection: (userId, id, name) => db.execute({
    sql: 'UPDATE save_collections SET name=? WHERE id=? AND user_id=?',
    args: [name, id, userId]
  }),
  setSavedPostCollection: (userId, recordId, collectionId) => db.execute({
    sql: 'UPDATE saved_posts SET collection_id=? WHERE user_id=? AND record_id=?',
    args: [collectionId || null, userId, recordId]
  }),

  // ── Reactions ──
  getAllReactions:      () => db.execute('SELECT record_id,emoji,COUNT(*) as count FROM record_reactions GROUP BY record_id,emoji').then(rows),
  getReactions:        (rid) => db.execute({ sql:'SELECT emoji,COUNT(*) as count FROM record_reactions WHERE record_id=? GROUP BY emoji', args:[rid] }).then(rows),
  // نسخ محدودة بقائمة منشورات (للتحميل التدريجي — بدل جلب كل تفاعلات/تعليقات الموقع)
  getReactionsForRecords: (ids) => ids.length ? db.execute({ sql:`SELECT record_id,emoji,COUNT(*) as count FROM record_reactions WHERE record_id IN (${ids.map(()=>'?').join(',')}) GROUP BY record_id,emoji`, args: ids }).then(rows) : Promise.resolve([]),
  getUserReactionsForRecords: (uid, ids) => ids.length ? db.execute({ sql:`SELECT record_id,emoji FROM record_reactions WHERE user_id=? AND record_id IN (${ids.map(()=>'?').join(',')})`, args: [uid, ...ids] }).then(rows) : Promise.resolve([]),
  getCommentsForRecords: (ids) => ids.length ? db.execute({ sql:`
    SELECT rc.*, ${LIVE_COMMENT_AVATAR} as live_avatar, ${LIVE_COMMENT_NAME} as live_display_name,
           COALESCE(u.username, rc.username, '') as live_username
    FROM record_comments rc LEFT JOIN users u ON u.id=rc.user_id
    WHERE rc.record_id IN (${ids.map(()=>'?').join(',')})
    ORDER BY rc.record_id ASC, rc.created_at ASC
  `, args: ids }).then(rows) : Promise.resolve([]),
  getUserAllReactions: (uid) => db.execute({ sql:'SELECT record_id,emoji FROM record_reactions WHERE user_id=?', args:[uid] }).then(rows),
  getUserReaction:     (rid,uid) => db.execute({ sql:'SELECT emoji FROM record_reactions WHERE record_id=? AND user_id=?', args:[rid,uid] }).then(first),
  addReaction:         (rid,uid,emoji) => db.execute({ sql:'INSERT OR REPLACE INTO record_reactions (record_id,user_id,emoji) VALUES (?,?,?)', args:[rid,uid,emoji] }),
  removeReaction:      (rid,uid) => db.execute({ sql:'DELETE FROM record_reactions WHERE record_id=? AND user_id=?', args:[rid,uid] }),

  // ── Comments ──
  getAllComments: () => db.execute(`
    SELECT rc.*, ${LIVE_COMMENT_AVATAR} as live_avatar, ${LIVE_COMMENT_NAME} as live_display_name,
           COALESCE(u.username, rc.username, '') as live_username
    FROM record_comments rc LEFT JOIN users u ON u.id=rc.user_id
    ORDER BY rc.record_id ASC, rc.created_at ASC
  `).then(rows),
  getComments: (rid) => db.execute({ sql: `
    SELECT rc.*, ${LIVE_COMMENT_AVATAR} as live_avatar, ${LIVE_COMMENT_NAME} as live_display_name,
           COALESCE(u.username, rc.username, '') as live_username
    FROM record_comments rc LEFT JOIN users u ON u.id=rc.user_id
    WHERE rc.record_id=? ORDER BY rc.created_at ASC
  `, args:[rid] }).then(rows),
  addComment: async (rid,uid,username,display_name,avatar,user_role,content,parentId) => {
    try {
      return await db.execute({ sql:'INSERT INTO record_comments (record_id,user_id,username,display_name,avatar,user_role,content,parent_id) VALUES (?,?,?,?,?,?,?,?)', args:[rid,uid,username,display_name,avatar,user_role,content,parentId||null] });
    } catch(e) {
      return await db.execute({ sql:'INSERT INTO record_comments (record_id,user_id,username,content) VALUES (?,?,?,?)', args:[rid,uid,username,content] });
    }
  },
  deleteComment: (id,uid,role) => role==='admin'
    ? db.execute({ sql:'DELETE FROM record_comments WHERE id=?', args:[id] })
    : db.execute({ sql:'DELETE FROM record_comments WHERE id=? AND user_id=?', args:[id,uid] }),

  // ── Messages ──
  getConversations: (uid) => db.execute({ sql:`
    SELECT m.*,u1.avatar as from_avatar,u2.avatar as to_avatar
    FROM messages m JOIN users u1 ON u1.id=m.from_id JOIN users u2 ON u2.id=m.to_id
    WHERE m.id IN (SELECT MAX(id) FROM messages WHERE from_id=? OR to_id=? GROUP BY CASE WHEN from_id=? THEN to_id ELSE from_id END)
    ORDER BY m.created_at DESC`, args:[uid,uid,uid] }).then(rows),
  getMessages:  (uid,oid) => db.execute({ sql:'SELECT m.*,u.avatar as from_avatar FROM messages m JOIN users u ON u.id=m.from_id WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?) ORDER BY created_at ASC', args:[uid,oid,oid,uid] }).then(rows),
  sendMessage:  (fid,tid,fn,tn,content,image,replyTo,iv,encrypted) => db.execute({ sql:'INSERT INTO messages (from_id,to_id,from_name,to_name,content,image,reply_to,iv,encrypted) VALUES (?,?,?,?,?,?,?,?,?)', args:[fid,tid,fn,tn,content,image||'',replyTo||null,iv||'',encrypted?1:0] }),
  getMessage:   (id) => db.execute({ sql:'SELECT * FROM messages WHERE id=?', args:[id] }).then(first),
  updateMessage:(id,content,iv) => db.execute({ sql:'UPDATE messages SET content=?, iv=?, edited=1 WHERE id=?', args:[content,iv||'',id] }),
  deleteMessage:(id) => db.execute({ sql:'DELETE FROM messages WHERE id=?', args:[id] }),
  markRead:     (fid,tid) => db.execute({ sql:"UPDATE messages SET read=1, read_at=datetime('now') WHERE from_id=? AND to_id=? AND read=0", args:[fid,tid] }),
  unreadCount:  (uid) => db.execute({ sql:'SELECT COUNT(*) as count FROM messages WHERE to_id=? AND read=0', args:[uid] }).then(first),
  deleteConversation: (uid,oid) => db.execute({ sql:'DELETE FROM messages WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?)', args:[uid,oid,oid,uid] }),
  getConversationMedia: (uid,oid) => db.execute({ sql:"SELECT id,from_id,image,created_at FROM messages WHERE ((from_id=? AND to_id=?) OR (from_id=? AND to_id=?)) AND image IS NOT NULL AND image!='' ORDER BY created_at DESC", args:[uid,oid,oid,uid] }).then(rows),

  // ── الكنى في المحادثات الخاصة ──
  getDmNickname:  (ownerId,targetId) => db.execute({ sql:'SELECT nickname FROM dm_nicknames WHERE owner_id=? AND target_id=?', args:[ownerId,targetId] }).then(first),
  setDmNickname:  (ownerId,targetId,nickname) => db.execute({ sql:'INSERT INTO dm_nicknames (owner_id,target_id,nickname) VALUES (?,?,?) ON CONFLICT(owner_id,target_id) DO UPDATE SET nickname=excluded.nickname', args:[ownerId,targetId,nickname||''] }),
  getDmNicknamesFor: (ownerId) => db.execute({ sql:'SELECT target_id,nickname FROM dm_nicknames WHERE owner_id=?', args:[ownerId] }).then(rows),

  // ── إعدادات مؤشر القراءة ──
  setReadReceipts: (uid,enabled) => db.execute({ sql:'UPDATE users SET read_receipts=? WHERE id=?', args:[enabled?1:0,uid] }),

  // ── مؤشر الكتابة "يكتب..." ──
  setTyping:    (chatKey,uid) => db.execute({ sql:"INSERT INTO typing_status (chat_key,user_id,updated_at) VALUES (?,?,datetime('now')) ON CONFLICT(chat_key,user_id) DO UPDATE SET updated_at=datetime('now')", args:[chatKey,uid] }),
  clearTyping:  (chatKey,uid) => db.execute({ sql:'DELETE FROM typing_status WHERE chat_key=? AND user_id=?', args:[chatKey,uid] }),
  getTypingUsers: (chatKey,excludeUid) => db.execute({ sql:"SELECT ts.user_id,u.username,u.display_name FROM typing_status ts JOIN users u ON u.id=ts.user_id WHERE ts.chat_key=? AND ts.user_id!=? AND ts.updated_at > datetime('now','-6 seconds')", args:[chatKey,excludeUid] }).then(rows),

  // ── Message Reactions ──
  getMsgReactions:    (mid) => db.execute({ sql:'SELECT emoji,COUNT(*) as count FROM message_reactions WHERE message_id=? GROUP BY emoji', args:[mid] }).then(rows),
  getUserMsgReaction: (mid,uid) => db.execute({ sql:'SELECT emoji FROM message_reactions WHERE message_id=? AND user_id=?', args:[mid,uid] }).then(first),
  addMsgReaction:     (mid,uid,emoji) => db.execute({ sql:'INSERT OR REPLACE INTO message_reactions (message_id,user_id,emoji) VALUES (?,?,?)', args:[mid,uid,emoji] }),
  removeMsgReaction:  (mid,uid) => db.execute({ sql:'DELETE FROM message_reactions WHERE message_id=? AND user_id=?', args:[mid,uid] }),

  // ── Groups ──
  createGroup:       (name,desc,avatar,theme,background,by) => db.execute({ sql:'INSERT INTO groups (name,description,avatar,theme,background,created_by) VALUES (?,?,?,?,?,?)', args:[name,desc,avatar,theme,background,by] }),
  getGroup:          (id) => db.execute({ sql:'SELECT * FROM groups WHERE id=?', args:[id] }).then(first),
  updateGroup:       (id,name,desc,avatar,theme,background) => db.execute({ sql:'UPDATE groups SET name=?,description=?,avatar=?,theme=?,background=? WHERE id=?', args:[name,desc,avatar,theme,background,id] }),
  deleteGroup:       (id) => db.execute({ sql:'DELETE FROM groups WHERE id=?', args:[id] }),
  getUserGroups:     (uid) => db.execute({ sql:'SELECT g.*,gm.role as my_role,gm.nickname FROM groups g JOIN group_members gm ON gm.group_id=g.id WHERE gm.user_id=? ORDER BY g.created_at DESC', args:[uid] }).then(rows),
  getGroupMembers:   (gid) => db.execute({ sql:'SELECT gm.*,u.username,u.display_name,u.avatar,u.verified FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=? ORDER BY gm.role DESC,gm.joined_at ASC', args:[gid] }).then(rows),
  addGroupMember:    (gid,uid,role) => db.execute({ sql:'INSERT OR IGNORE INTO group_members (group_id,user_id,role) VALUES (?,?,?)', args:[gid,uid,role||'member'] }),
  removeGroupMember: (gid,uid) => db.execute({ sql:'DELETE FROM group_members WHERE group_id=? AND user_id=?', args:[gid,uid] }),
  updateMemberRole:  (gid,uid,role) => db.execute({ sql:'UPDATE group_members SET role=? WHERE group_id=? AND user_id=?', args:[role,gid,uid] }),
  updateMemberNick:  (gid,uid,nick) => db.execute({ sql:'UPDATE group_members SET nickname=? WHERE group_id=? AND user_id=?', args:[nick,gid,uid] }),
  isMember:          (gid,uid) => db.execute({ sql:'SELECT role FROM group_members WHERE group_id=? AND user_id=?', args:[gid,uid] }).then(first),
  getGroupMedia:     (gid) => db.execute({ sql:"SELECT id,user_id,image,created_at,from_name FROM group_messages WHERE group_id=? AND image IS NOT NULL AND image!='' ORDER BY created_at DESC", args:[gid] }).then(rows),
  markGroupRead:     (gid,uid,msgId) => db.execute({ sql:'UPDATE group_members SET last_read_message_id=? WHERE group_id=? AND user_id=? AND last_read_message_id<?', args:[msgId,gid,uid,msgId] }),

  // ── Group Messages ──
  getGroupMessages:       (gid) => db.execute({ sql:`
    SELECT gm.*,
           COALESCE(u.avatar, gm.from_avatar, '') as live_from_avatar,
           COALESCE(NULLIF(u.display_name,''), u.username, gm.from_name, '') as live_from_name
    FROM group_messages gm
    LEFT JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id=? ORDER BY gm.created_at ASC
  `, args:[gid] }).then(rows),
  sendGroupMessage:       (gid,uid,fn,fa,content,image,replyTo) => db.execute({ sql:'INSERT INTO group_messages (group_id,user_id,from_name,from_avatar,content,image,reply_to) VALUES (?,?,?,?,?,?,?)', args:[gid,uid,fn,fa,content,image||'',replyTo||null] }),
  getGroupMessage:        (id) => db.execute({ sql:'SELECT * FROM group_messages WHERE id=?', args:[id] }).then(first),
  updateGroupMessage:     (id,content) => db.execute({ sql:'UPDATE group_messages SET content=?, edited=1 WHERE id=?', args:[content,id] }),
  deleteGroupMessage:     (id) => db.execute({ sql:'DELETE FROM group_messages WHERE id=?', args:[id] }),
  getGroupMsgReactions:   (mid) => db.execute({ sql:'SELECT emoji,COUNT(*) as count FROM group_message_reactions WHERE message_id=? GROUP BY emoji', args:[mid] }).then(rows),
  getUserGroupMsgReaction:(mid,uid) => db.execute({ sql:'SELECT emoji FROM group_message_reactions WHERE message_id=? AND user_id=?', args:[mid,uid] }).then(first),
  addGroupMsgReaction:    (mid,uid,emoji) => db.execute({ sql:'INSERT OR REPLACE INTO group_message_reactions (message_id,user_id,emoji) VALUES (?,?,?)', args:[mid,uid,emoji] }),
  removeGroupMsgReaction: (mid,uid) => db.execute({ sql:'DELETE FROM group_message_reactions WHERE message_id=? AND user_id=?', args:[mid,uid] }),

  // ── Verify ──
  requestVerify:       (uid,username) => db.execute({ sql:"INSERT OR REPLACE INTO verify_requests (user_id,username,status) VALUES (?,?,'pending')", args:[uid,username] }),
  getVerifyRequests:   () => db.execute("SELECT vr.*,u.avatar,u.display_name FROM verify_requests vr JOIN users u ON u.id=vr.user_id WHERE vr.status='pending' ORDER BY vr.created_at DESC").then(rows),
  updateVerify:        (uid,status) => db.execute({ sql:'UPDATE verify_requests SET status=? WHERE user_id=?', args:[status,uid] }),
  setVerified:         (uid,val) => db.execute({ sql:'UPDATE users SET verified=? WHERE id=?', args:[val,uid] }),
  getUserVerifyStatus: (uid) => db.execute({ sql:'SELECT status FROM verify_requests WHERE user_id=?', args:[uid] }).then(first),

  // ── Follows ──
  followUser:       (followerId, followedId) => db.execute({ sql:'INSERT OR IGNORE INTO follows (follower_id, followed_id) VALUES (?,?)', args:[followerId, followedId] }),
  unfollowUser:     (followerId, followedId) => db.execute({ sql:'DELETE FROM follows WHERE follower_id=? AND followed_id=?', args:[followerId, followedId] }),
  isFollowing:      (followerId, followedId) => db.execute({ sql:'SELECT 1 FROM follows WHERE follower_id=? AND followed_id=?', args:[followerId, followedId] }).then(first).then(r => !!r),
  countFollowers:   (userId) => db.execute({ sql:'SELECT COUNT(*) as count FROM follows WHERE followed_id=?', args:[userId] }).then(first).then(r => r ? r.count : 0),
  countFollowing:   (userId) => db.execute({ sql:'SELECT COUNT(*) as count FROM follows WHERE follower_id=?', args:[userId] }).then(first).then(r => r ? r.count : 0),
  getFollowers:     (userId) => db.execute({ sql:`
    SELECT u.id, u.username, u.display_name, u.avatar, u.verified
    FROM follows f JOIN users u ON u.id = f.follower_id
    WHERE f.followed_id = ?
    ORDER BY f.created_at DESC
  `, args:[userId] }).then(rows),
  getFollowing:     (userId) => db.execute({ sql:`
    SELECT u.id, u.username, u.display_name, u.avatar, u.verified
    FROM follows f JOIN users u ON u.id = f.followed_id
    WHERE f.follower_id = ?
    ORDER BY f.created_at DESC
  `, args:[userId] }).then(rows),

  // ── Notifications ──
  getUserIdByUsername: (username) => db.execute({ sql:'SELECT id FROM users WHERE username=?', args:[username] }).then(first).then(r => r ? r.id : null),
  listAllUserIds:      () => db.execute('SELECT id FROM users').then(rows).then(rs => rs.map(r => r.id)),
  createNotification:  (user_id, type, actor_id, actor_name, actor_avatar, record_id, comment_id, content, link) => db.execute({
    sql: 'INSERT INTO notifications (user_id,type,actor_id,actor_name,actor_avatar,record_id,comment_id,content,link) VALUES (?,?,?,?,?,?,?,?,?)',
    args: [user_id, type, actor_id||null, actor_name||'', actor_avatar||'', record_id||null, comment_id||null, content||'', link||'']
  }),
  createNotificationsBulk: async (userIds, type, actor_id, actor_name, actor_avatar, content, link) => {
    for (const uid of userIds) {
      await db.execute({
        sql: 'INSERT INTO notifications (user_id,type,actor_id,actor_name,actor_avatar,content,link) VALUES (?,?,?,?,?,?,?)',
        args: [uid, type, actor_id||null, actor_name||'', actor_avatar||'', content||'', link||'']
      });
    }
  },
  getNotifications:    (uid, limit=50) => db.execute({ sql:`
    SELECT n.*,
           COALESCE(a.avatar, n.actor_avatar, '') as live_actor_avatar,
           COALESCE(NULLIF(a.display_name,''), a.username, n.actor_name, '') as live_actor_name
    FROM notifications n
    LEFT JOIN users a ON a.id = n.actor_id
    WHERE n.user_id=? ORDER BY n.created_at DESC LIMIT ?
  `, args:[uid, limit] }).then(rows),
  getUnreadNotifCount: (uid) => db.execute({ sql:'SELECT COUNT(*) as count FROM notifications WHERE user_id=? AND read=0', args:[uid] }).then(first),
  markNotifRead:       (id,uid) => db.execute({ sql:'UPDATE notifications SET read=1 WHERE id=? AND user_id=?', args:[id,uid] }),
  markAllNotifRead:    (uid) => db.execute({ sql:'UPDATE notifications SET read=1 WHERE user_id=?', args:[uid] }),
  deleteNotification:  (id,uid) => db.execute({ sql:'DELETE FROM notifications WHERE id=? AND user_id=?', args:[id,uid] }),

  // ── Shizi AI ──
  getShiziMessages:   (uid) => db.execute({ sql:'SELECT id,role,content,created_at FROM shizi_messages WHERE user_id=? ORDER BY created_at ASC', args:[uid] }).then(rows),
  addShiziMessage:    (uid,role,content) => db.execute({ sql:'INSERT INTO shizi_messages (user_id,role,content) VALUES (?,?,?)', args:[uid,role,content] }),
  clearShiziMessages: (uid) => db.execute({ sql:'DELETE FROM shizi_messages WHERE user_id=?', args:[uid] }),
  countShiziUserMessagesLast24h: (uid) => db.execute({ sql:"SELECT COUNT(*) as cnt FROM shizi_messages WHERE user_id=? AND role='user' AND created_at >= datetime('now','-1 day')", args:[uid] }).then(first).then(r => r ? Number(r.cnt) : 0),

  // ── Blocks ──
  blockUser:      (uid, blockedId) => db.execute({ sql:'INSERT OR IGNORE INTO blocks (user_id,blocked_id) VALUES (?,?)', args:[uid, blockedId] }),
  unblockUser:    (uid, blockedId) => db.execute({ sql:'DELETE FROM blocks WHERE user_id=? AND blocked_id=?', args:[uid, blockedId] }),
  isBlocked:      (uid, blockedId) => db.execute({ sql:'SELECT 1 FROM blocks WHERE user_id=? AND blocked_id=?', args:[uid, blockedId] }).then(first).then(r => !!r),
  isBlockedEitherWay: async (a, b) => {
    const r = await db.execute({ sql:'SELECT 1 FROM blocks WHERE (user_id=? AND blocked_id=?) OR (user_id=? AND blocked_id=?)', args:[a,b,b,a] }).then(first);
    return !!r;
  },
  getBlockedUsers: (uid) => db.execute({ sql:`
    SELECT u.id, u.username, u.display_name, u.avatar
    FROM blocks b JOIN users u ON u.id = b.blocked_id
    WHERE b.user_id = ? ORDER BY b.created_at DESC
  `, args:[uid] }).then(rows),

  // ── Reports (بلاغات وطلبات دعم) ──
  createReport: (reporter_id, reporter_name, type, target_id, target_owner_id, target_owner_name, subject, reason) => db.execute({
    sql: 'INSERT INTO reports (reporter_id,reporter_name,type,target_id,target_owner_id,target_owner_name,subject,reason) VALUES (?,?,?,?,?,?,?,?)',
    args: [reporter_id||null, reporter_name||'', type||'general', target_id||null, target_owner_id||null, target_owner_name||'', subject||'', reason||'']
  }),
  hasPendingAutoReport: (type, targetId) => db.execute({
    sql: "SELECT id FROM reports WHERE type=? AND target_id=? AND reporter_name='AutoMod' AND status='pending' ORDER BY id DESC LIMIT 1",
    args: [type || 'post', String(targetId)]
  }).then(first),
  getReportsByStatus: (status) => status
    ? db.execute({ sql:'SELECT * FROM reports WHERE status=? ORDER BY created_at DESC', args:[status] }).then(rows)
    : db.execute('SELECT * FROM reports ORDER BY created_at DESC').then(rows),
  getReportById:    (id) => db.execute({ sql:'SELECT * FROM reports WHERE id=?', args:[id] }).then(first),
  getReportsByUser: (uid) => db.execute({ sql:'SELECT * FROM reports WHERE reporter_id=? ORDER BY created_at DESC', args:[uid] }).then(rows),
  updateReport:     (id, status, admin_reply) => db.execute({ sql:"UPDATE reports SET status=?, admin_reply=?, updated_at=datetime('now') WHERE id=?", args:[status, admin_reply||'', id] }),
  countPendingReports: () => db.execute("SELECT COUNT(*) as count FROM reports WHERE status='pending'").then(first).then(r => r ? r.count : 0),

  // ── Pending Registrations (تأكيد البريد عبر كود) ──
  getPendingRegistrationByEmail: (email) => db.execute({ sql:'SELECT * FROM pending_registrations WHERE email=?', args:[email] }).then(first),
  upsertPendingRegistration: (email, username, password, code, expiresAt) => db.execute({
    sql: `INSERT INTO pending_registrations (email,username,password,code,attempts,expires_at,last_sent_at)
          VALUES (?,?,?,?,0,?,datetime('now'))
          ON CONFLICT(email) DO UPDATE SET
            username=excluded.username,
            password=excluded.password,
            code=excluded.code,
            attempts=0,
            expires_at=excluded.expires_at,
            last_sent_at=datetime('now')`,
    args: [email, username, password, code, expiresAt]
  }),
  bumpPendingRegistrationCode: (email, code, expiresAt) => db.execute({
    sql: `UPDATE pending_registrations SET code=?, attempts=0, expires_at=?, last_sent_at=datetime('now') WHERE email=?`,
    args: [code, expiresAt, email]
  }),
  incrementPendingRegistrationAttempts: (email) => db.execute({ sql:'UPDATE pending_registrations SET attempts=attempts+1 WHERE email=?', args:[email] }),
  deletePendingRegistration: (email) => db.execute({ sql:'DELETE FROM pending_registrations WHERE email=?', args:[email] }),

  // ── Password Resets (نسيت كلمة المرور) ──
  getPasswordResetByEmail: (email) => db.execute({ sql:'SELECT * FROM password_resets WHERE email=?', args:[email] }).then(first),
  upsertPasswordReset: (email, code, expiresAt) => db.execute({
    sql: `INSERT INTO password_resets (email,code,attempts,expires_at,last_sent_at)
          VALUES (?,?,0,?,datetime('now'))
          ON CONFLICT(email) DO UPDATE SET
            code=excluded.code,
            attempts=0,
            expires_at=excluded.expires_at,
            last_sent_at=datetime('now')`,
    args: [email, code, expiresAt]
  }),
  incrementPasswordResetAttempts: (email) => db.execute({ sql:'UPDATE password_resets SET attempts=attempts+1 WHERE email=?', args:[email] }),
  deletePasswordReset: (email) => db.execute({ sql:'DELETE FROM password_resets WHERE email=?', args:[email] }),

  // ── Stories (القصص - تختفي بعد 24 ساعة) ──
  deleteExpiredStories: () => db.execute("DELETE FROM stories WHERE expires_at <= datetime('now')"),
  createStory: (user_id, media, media_type, caption) => db.execute({
    sql: `INSERT INTO stories (user_id, media, media_type, caption, expires_at)
          VALUES (?,?,?,?, datetime('now','+24 hours'))`,
    args: [user_id, media, media_type || 'image', caption || '']
  }),
  listActiveStories: (viewerId) => db.execute({
    sql: `
      SELECT s.id, s.user_id, s.media, s.media_type, s.caption, s.created_at, s.expires_at,
             u.username, u.display_name, u.avatar, u.verified,
             CASE WHEN sv.id IS NULL THEN 0 ELSE 1 END as viewed
      FROM stories s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN story_views sv ON sv.story_id = s.id AND sv.user_id = ?
      WHERE s.expires_at > datetime('now')
        AND (
          COALESCE(u.is_private,0)=0
          OR u.id = ?
          OR EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=? AND f.followed_id=u.id)
        )
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
          WHERE (b.user_id=? AND b.blocked_id=s.user_id)
             OR (b.user_id=s.user_id AND b.blocked_id=?)
        )
      ORDER BY s.user_id, s.created_at ASC
    `,
    args: [viewerId || 0, viewerId || 0, viewerId || 0, viewerId || 0, viewerId || 0]
  }).then(rows),
  getStory: (id) => db.execute({ sql:'SELECT * FROM stories WHERE id=?', args:[id] }).then(first),
  deleteStory: (id) => db.execute({ sql:'DELETE FROM stories WHERE id=?', args:[id] }),
  markStoryViewed: (story_id, user_id) => db.execute({
    sql: 'INSERT INTO story_views (story_id,user_id) VALUES (?,?) ON CONFLICT(story_id,user_id) DO NOTHING',
    args: [story_id, user_id]
  }),

  // ── Pages (صفحات/قنوات تابعة لحساب) ──
  createPage: (owner_id, username, name, avatar, bio, category) => db.execute({
    sql: 'INSERT INTO pages (owner_id, username, name, avatar, bio, category) VALUES (?,?,?,?,?,?)',
    args: [owner_id, username, name, avatar || '', bio || '', category || '']
  }),
  getPageByUsername: (username) => db.execute({ sql:'SELECT * FROM pages WHERE username=?', args:[username] }).then(first),
  getPageById:       (id)       => db.execute({ sql:'SELECT * FROM pages WHERE id=?', args:[id] }).then(first),
  getPagesByOwner:   (owner_id) => db.execute({ sql:'SELECT * FROM pages WHERE owner_id=? ORDER BY created_at DESC', args:[owner_id] }).then(rows),
  updatePage: (id, name, avatar, cover, bio, category) => db.execute({
    sql: 'UPDATE pages SET name=?, avatar=?, cover=?, bio=?, category=? WHERE id=?',
    args: [name, avatar || '', cover || '', bio || '', category || '', id]
  }),
  deletePage: (id) => db.execute({ sql:'DELETE FROM pages WHERE id=?', args:[id] }),
  getPagePosts: (page_id, includeAll = false) => db.execute({
    sql: `SELECT * FROM records
          WHERE page_id=?
            AND (?=1 OR (
              COALESCE(privacy,'public')='public'
              AND COALESCE(suspended,0)=0
              AND (scheduled_at IS NULL OR TRIM(scheduled_at)='' OR datetime(scheduled_at) <= datetime('now'))
            ))
          ORDER BY created_at DESC`,
    args: [page_id, includeAll ? 1 : 0]
  }).then(rows),
  followPage:   (page_id, user_id) => db.execute({
    sql: 'INSERT INTO page_follows (page_id,user_id) VALUES (?,?) ON CONFLICT(page_id,user_id) DO NOTHING',
    args: [page_id, user_id]
  }),
  unfollowPage: (page_id, user_id) => db.execute({ sql:'DELETE FROM page_follows WHERE page_id=? AND user_id=?', args:[page_id, user_id] }),
  isFollowingPage: (page_id, user_id) => db.execute({ sql:'SELECT id FROM page_follows WHERE page_id=? AND user_id=?', args:[page_id, user_id] }).then(first),
  getPageFollowerCount: (page_id) => db.execute({ sql:'SELECT COUNT(*) as c FROM page_follows WHERE page_id=?', args:[page_id] }).then(first).then(r => r?.c || 0),

  // ============================================================
  // لوحة الإدارة — تحليلات الزيارات (Analytics)
  // ============================================================
  trackPageView: (path, sessionId, userId, referrer, userAgent) => db.execute({
    sql: 'INSERT INTO page_views (path, session_id, user_id, referrer, user_agent) VALUES (?,?,?,?,?)',
    args: [path || '/', sessionId || null, userId || null, referrer || '', userAgent || '']
  }),
  heartbeatPing: (sessionId, path) => db.execute({
    sql: `INSERT INTO visitor_heartbeats (session_id, path, last_seen, first_seen) VALUES (?,?,datetime('now'),datetime('now'))
          ON CONFLICT(session_id) DO UPDATE SET last_seen=datetime('now'), path=excluded.path`,
    args: [sessionId, path || '/']
  }),
  getActiveNowCount: (thresholdSeconds) => db.execute({
    sql: `SELECT COUNT(*) as c FROM visitor_heartbeats WHERE last_seen >= datetime('now', ?)`,
    args: [`-${thresholdSeconds || 120} seconds`]
  }).then(first).then(r => r?.c || 0),

  getAnalyticsOverview: async () => {
    const [
      viewsToday, views7d, views30d,
      uniqueToday, unique7d,
      sessions7dTotal, sessions7dSingle,
      topPages, dailySeries, newSignupsToday, activeNow, topReferrers
    ] = await Promise.all([
      db.execute(`SELECT COUNT(*) as c FROM page_views WHERE date(created_at)=date('now')`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT COUNT(*) as c FROM page_views WHERE created_at >= datetime('now','-7 days')`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT COUNT(*) as c FROM page_views WHERE created_at >= datetime('now','-30 days')`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT COUNT(DISTINCT session_id) as c FROM page_views WHERE date(created_at)=date('now')`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT COUNT(DISTINCT session_id) as c FROM page_views WHERE created_at >= datetime('now','-7 days')`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT COUNT(*) as c FROM (SELECT session_id FROM page_views WHERE created_at >= datetime('now','-7 days') GROUP BY session_id)`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT COUNT(*) as c FROM (SELECT session_id FROM page_views WHERE created_at >= datetime('now','-7 days') GROUP BY session_id HAVING COUNT(*)=1)`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT path, COUNT(*) as c FROM page_views WHERE created_at >= datetime('now','-7 days') GROUP BY path ORDER BY c DESC LIMIT 8`).then(rows),
      db.execute(`SELECT date(created_at) as d, COUNT(*) as c FROM page_views WHERE created_at >= datetime('now','-14 days') GROUP BY date(created_at) ORDER BY d ASC`).then(rows),
      db.execute(`SELECT COUNT(*) as c FROM users WHERE date(created_at)=date('now')`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT COUNT(*) as c FROM visitor_heartbeats WHERE last_seen >= datetime('now','-120 seconds')`).then(first).then(r=>r?.c||0),
      db.execute(`SELECT CASE WHEN referrer IS NULL OR referrer='' THEN 'مباشر' ELSE referrer END as ref, COUNT(*) as c FROM page_views WHERE created_at >= datetime('now','-7 days') GROUP BY ref ORDER BY c DESC LIMIT 6`).then(rows),
    ]);
    const bounceRate7d = sessions7dTotal ? Math.round((sessions7dSingle / sessions7dTotal) * 1000) / 10 : 0;
    return {
      viewsToday, views7d, views30d,
      uniqueToday, unique7d,
      sessions7d: sessions7dTotal, bounceRate7d,
      topPages, dailySeries, newSignupsToday, activeNow, topReferrers,
    };
  },

  // ============================================================
  // لوحة الإدارة — سجلات الأخطاء (مثل Vercel Logs)
  // ============================================================
  insertServerLog: (level, message, meta, path, method, statusCode) => db.execute({
    sql: 'INSERT INTO server_logs (level, message, meta, path, method, status_code) VALUES (?,?,?,?,?,?)',
    args: [level || 'error', String(message||'').slice(0, 3000), meta ? String(meta).slice(0, 4000) : null, path || null, method || null, statusCode || null]
  }),
  getServerLogs: (level, limit) => {
    let sql = 'SELECT * FROM server_logs';
    const args = [];
    if (level) { sql += ' WHERE level=?'; args.push(level); }
    sql += ' ORDER BY created_at DESC LIMIT ?';
    args.push(limit || 100);
    return db.execute({ sql, args }).then(rows);
  },
  clearServerLogs: () => db.execute('DELETE FROM server_logs'),
  pruneAnalyticsData: () => Promise.all([
    db.execute(`DELETE FROM page_views WHERE created_at < datetime('now','-60 days')`),
    db.execute(`DELETE FROM visitor_heartbeats WHERE last_seen < datetime('now','-1 day')`),
    db.execute(`DELETE FROM server_logs WHERE created_at < datetime('now','-30 days')`),
  ]),

  // ============================================================
  // apps.hostaka.fun — تطبيقات هوستاكا (Hostaka Apps)
  // ============================================================
  createApp: (a) => db.execute({
    sql: `INSERT INTO apps (token,publisher_id,publisher_name,name,description,category,icon,screenshots,download_url,status)
          VALUES (?,?,?,?,?,?,?,?,?,'pending')`,
    args: [a.token, a.publisher_id, a.publisher_name, a.name, a.description, a.category, a.icon, JSON.stringify(a.screenshots || []), a.download_url]
  }),
  // التطبيقات المعتمدة فقط (للعرض العام بتطبيقات هوستاكا (Hostaka Apps))
  listApprovedApps: () => db.execute({
    sql: `SELECT a.*, (SELECT COUNT(*) FROM app_reviews r WHERE r.app_id = a.id) as reviews_count,
                 (SELECT AVG(rating) FROM app_reviews r WHERE r.app_id = a.id) as avg_rating
          FROM apps a WHERE a.status = 'approved' ORDER BY a.created_at DESC`,
    args: []
  }).then(rows),
  // كل التطبيقات (لوحة المراجعة بـ console — كل الحالات)
  listAllAppsForAdmin: () => db.execute({
    sql: `SELECT a.*, (SELECT COUNT(*) FROM app_reviews r WHERE r.app_id = a.id) as reviews_count,
                 (SELECT AVG(rating) FROM app_reviews r WHERE r.app_id = a.id) as avg_rating
          FROM apps a ORDER BY
            CASE a.status WHEN 'pending' THEN 0 ELSE 1 END, a.created_at DESC`,
    args: []
  }).then(rows),
  getAppByToken: (token) => db.execute({
    sql: `SELECT a.*, (SELECT COUNT(*) FROM app_reviews r WHERE r.app_id = a.id) as reviews_count,
                 (SELECT AVG(rating) FROM app_reviews r WHERE r.app_id = a.id) as avg_rating
          FROM apps a WHERE a.token = ?`,
    args: [token]
  }).then(r => rows(r)[0] || null),
  getAppById: (id) => db.execute({ sql: 'SELECT * FROM apps WHERE id = ?', args: [id] }).then(r => rows(r)[0] || null),
  setAppStatus: (id, status) => db.execute({ sql: "UPDATE apps SET status=? WHERE id=?", args: [status, id] }),
  setAppWarning: (id, warning) => db.execute({ sql: "UPDATE apps SET warning=? WHERE id=?", args: [warning || '', id] }),
  incrementAppDownloads: (id) => db.execute({ sql: 'UPDATE apps SET downloads_count = downloads_count + 1 WHERE id = ?', args: [id] }),
  deleteApp: (id) => db.execute({ sql: 'DELETE FROM apps WHERE id = ?', args: [id] }),

  listAppReviews: (appId) => db.execute({
    sql: `SELECT r.*, COALESCE(u.avatar,'') as user_avatar FROM app_reviews r
          LEFT JOIN users u ON u.id = r.user_id
          WHERE r.app_id = ? ORDER BY r.created_at DESC`,
    args: [appId]
  }).then(rows),
  upsertAppReview: (appId, userId, username, rating, comment) => db.execute({
    sql: `INSERT INTO app_reviews (app_id,user_id,username,rating,comment) VALUES (?,?,?,?,?)
          ON CONFLICT(app_id,user_id) DO UPDATE SET rating=excluded.rating, comment=excluded.comment, created_at=datetime('now')`,
    args: [appId, userId, username, rating, comment || '']
  }),

  // ============================================================
  // wiki.hostaka.fun — Hostaka Wiki
  // ============================================================
  createWikiPost: (p) => db.execute({
    sql: `INSERT INTO wiki_posts (token,extension,parent_id,author_id,title,body,image)
          VALUES (?,?,?,?,?,?,?)`,
    args: [p.token, p.extension, p.parent_id || null, p.author_id, p.title || '', p.body || '', p.image || '']
  }),
  getWikiPostById: (id) => db.execute({ sql: 'SELECT * FROM wiki_posts WHERE id = ?', args: [id] }).then(r => rows(r)[0] || null),
  getWikiPostByToken: (token) => db.execute({
    sql: `${WIKI_POST_SELECT} WHERE wp.token = ?`,
    args: [token]
  }).then(r => rows(r)[0] || null),
  listWikiPostsByExtension: (extension) => db.execute({
    sql: `${WIKI_POST_SELECT} WHERE wp.extension = ? AND wp.parent_id IS NULL ORDER BY wp.created_at DESC`,
    args: [extension]
  }).then(rows),
  listWikiComments: (parentId) => db.execute({
    sql: `${WIKI_POST_SELECT} WHERE wp.parent_id = ? ORDER BY wp.created_at ASC`,
    args: [parentId]
  }).then(rows),
  searchWikiExtensions: (search) => db.execute({
    sql: `SELECT extension, COUNT(*) as posts_count, MAX(created_at) as last_activity
          FROM wiki_posts WHERE parent_id IS NULL AND (? = '' OR extension LIKE ?)
          GROUP BY extension ORDER BY last_activity DESC LIMIT 50`,
    args: [search || '', '%' + (search || '') + '%']
  }).then(rows),
  updateWikiPost: (id, { title, body, image }) => db.execute({
    sql: `UPDATE wiki_posts SET title=?, body=?, image=?, updated_at=datetime('now') WHERE id=?`,
    args: [title || '', body || '', image || '', id]
  }),
  deleteWikiPost: (id) => db.execute({ sql: 'DELETE FROM wiki_posts WHERE id = ?', args: [id] }),
  listAllWikiPostsForAdmin: (search) => db.execute({
    sql: `${WIKI_POST_SELECT}
          WHERE (? = '' OR wp.extension LIKE ? OR wp.title LIKE ? OR wp.body LIKE ? OR u.username LIKE ?)
          ORDER BY wp.created_at DESC LIMIT 200`,
    args: (() => { const s = '%' + (search || '') + '%'; return [search || '', s, s, s, s]; })()
  }).then(rows),

  // ============================================================
  // console.hostaka.fun — أخبار وتحديثات
  // ============================================================
  createNewsPost: (p) => db.execute({
    sql: `INSERT INTO news_posts (author_id,title,body,image) VALUES (?,?,?,?)`,
    args: [p.author_id, p.title || '', p.body || '', p.image || '']
  }),
  listNewsPosts: () => db.execute({
    sql: `${NEWS_POST_SELECT} ORDER BY np.created_at DESC LIMIT 100`,
    args: []
  }).then(rows),
  getNewsPostById: (id) => db.execute({
    sql: `${NEWS_POST_SELECT} WHERE np.id = ?`, args: [id]
  }).then(r => rows(r)[0] || null),
  deleteNewsPost: (id) => db.execute({ sql: 'DELETE FROM news_posts WHERE id = ?', args: [id] }),
};

module.exports = { db, q, initDB };
