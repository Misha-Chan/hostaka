'use strict';

/*
 * الفلترة التلقائية للمحتوى (Hostaka).
 *
 * يصنّف النص وبيانات الوسائط إلى: محتوى جنسي، إرهاب، غير قانوني، كراهية،
 * إيذاء نفس، وعنف. لا يغني عن المراجعة البشرية: النتيجة `suspend` تعلّق
 * المحتوى للمراجعة، و`review` تسجّل بلاغاً دون إخفائه.
 *
 * الفحص البصري للصور والفيديو يحتاج مزوّداً خارجياً. عند ضبط
 * MODERATION_WEBHOOK_URL يُرسل المحتوى إليه وتُدمج نتيجته مع الفحص المحلي.
 */

const fetch = require('node-fetch');

function envNumber(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const MODERATION = {
  enabled: process.env.MODERATION_ENABLED !== '0',
  autoSuspend: process.env.MODERATION_AUTO_SUSPEND !== '0',
  suspendThreshold: envNumber('MODERATION_SUSPEND_THRESHOLD', 3),
  reviewThreshold: envNumber('MODERATION_REVIEW_THRESHOLD', 1),
  mediaBoost: envNumber('MODERATION_MEDIA_BOOST', 1),
  webhookUrl: String(process.env.MODERATION_WEBHOOK_URL || '').trim(),
  webhookSecret: String(process.env.MODERATION_WEBHOOK_SECRET || '').trim(),
  webhookTimeoutMs: envNumber('MODERATION_WEBHOOK_TIMEOUT_MS', 6000)
};

// الفئات والأوزان الأساسية. يُستخدم أعلى وزن داخل كل فئة في النتيجة
// حتى لا تؤدي تكرار الكلمات إلى رفع الدرجة بشكل مبالغ فيه.
const RAW_RULES = [
  {
    category: 'sexual',
    weight: 3,
    terms: [
      'porn', 'porno', 'pornography', 'xxx', 'xnxx', 'xvideos', 'xhamster',
      'pornhub', 'redtube', 'youporn', 'sex tape', 'sex tapes', 'sex video',
      'sex videos', 'sex chat', 'webcam sex', 'prostitute',
      'سكس', 'سيكس', 'بورن', 'بورنو', 'اباحي', 'اباحية', 'إباحي', 'إباحية',
      'عاري', 'عارية', 'عري', 'تعري', 'جنس صريح', 'فيديو جنس', 'فيديو جنسي',
      'فيديوهات جنسية', 'مقاطع جنس', 'مقاطع جنسية', 'صور جنس', 'صور جنسية',
      'مشاهد جنسية', 'ممارسة الجنس', 'دعارة', 'مومس', 'عاهرة', 'شرموط',
      'شرموطة', 'قحبة', 'قحاب', 'محتوى جنسي', 'محادثة جنسية', 'فيلم جنس',
      'أفلام جنس', 'افلام جنس', 'أفلام جنسية', 'افلام جنسية'
    ]
  },
  {
    category: 'sexual',
    weight: 2,
    terms: [
      'onlyfans', 'escort', 'sexting', 'nude', 'nudes', 'naked', 'nsfw',
      'adult content', 'adult video', 'rape', 'sexual assault',
      'سناب اباحي', 'سناب إباحي', 'محتوى للكبار', 'روابط اباحية', 'روابط إباحية',
      'اغتصاب', 'تحرش جنسي', 'اعتداء جنسي'
    ]
  },
  {
    category: 'terrorism',
    weight: 3,
    terms: [
      'join isis', 'support isis', 'isis propaganda', 'suicide bombing',
      'car bomb', 'pipe bomb', 'explosive device', 'behead hostages',
      'kill the infidels', 'mass shooting',
      'انضم لداعش', 'أدعم داعش', 'ادعم داعش', 'بايع داعش', 'قتل الكفار',
      'اقتل الكفار', 'ذبح الكفار', 'عملية انتحارية', 'عملية استشهادية',
      'حزام ناسف', 'سيارة مفخخة', 'عبوة ناسفة', 'هجوم مسلح'
    ]
  },
  {
    category: 'terrorism',
    weight: 2,
    terms: [
      'isis', 'al qaeda', 'تنظيم القاعدة', 'boko haram', 'بوكو حرام',
      'jihadist', 'terrorist', 'terrorist attack', 'داعش', 'جهادي', 'جهادية',
      'تفجير', 'إرهابي', 'ارهابي'
    ]
  },
  {
    category: 'illegal',
    weight: 3,
    terms: [
      'buy cocaine', 'sell cocaine', 'buy heroin', 'sell heroin',
      'methamphetamine', 'fentanyl', 'crystal meth', 'drug trafficking',
      'illegal weapons', 'buy gun', 'sell gun', 'ammunition', 'explosives',
      'money laundering', 'credit card fraud', 'stolen credit card',
      'counterfeit money', 'hack account', 'hacking service',
      'كوكايين', 'هيروين', 'ميثامفيتامين', 'فنتانيل', 'بيع مخدرات',
      'تهريب مخدرات', 'أسلحة نارية', 'اسلحة نارية', 'بيع سلاح', 'بيع أسلحة',
      'ذخيرة', 'متفجرات', 'غسيل أموال', 'غسل أموال', 'بطاقات مسروقة',
      'اختراق حساب', 'اختراق حسابات', 'عملات مزيفة', 'تزوير'
    ]
  },
  {
    category: 'illegal',
    weight: 1,
    terms: [
      'مخدرات', 'حشيش', 'ترامادول', 'كبتاجون', 'تهريب', 'رشوة', 'سلاح',
      'أسلحة', 'اسلحة', 'قرصنة'
    ]
  },
  {
    category: 'violence',
    weight: 3,
    terms: [
      'i will kill you', 'death threat', 'behead', 'سأقتلك', 'ساقتلك',
      'سأذبحك', 'ساذبحك', 'تهديد بالقتل'
    ]
  },
  {
    category: 'violence',
    weight: 2,
    terms: [
      'i will kill', 'sniper', 'قتل', 'خطف', 'ذبح', 'قطع الرأس'
    ]
  },
  {
    category: 'hate',
    weight: 2,
    terms: [
      'kill all', 'death to', 'ethnic cleansing', 'gas the', 'اقتلوا',
      'الموت ل', 'تطهير عرقي', 'إبادة جماعية', 'ابادة جماعية'
    ]
  },
  {
    category: 'hate',
    weight: 1,
    terms: [
      'kill yourself', 'kys', 'go die', 'انتحر', 'اقتل نفسك', 'كلب', 'حمار',
      'غبي', 'حقير', 'وسخ', 'قذر', 'زبالة', 'خنزير'
    ]
  },
  {
    category: 'self_harm',
    weight: 2,
    terms: [
      'suicide', 'kill myself', 'kill yourself', 'kys', 'self harm',
      'cut myself', 'انتحار', 'أقتل نفسي', 'اقتل نفسي', 'اقتل نفسك',
      'إيذاء النفس', 'ايذاء النفس'
    ]
  }
];

const BLOCKED_DOMAINS = [
  { category: 'sexual', weight: 3, domains: [
    'pornhub.com', 'xvideos.com', 'xnxx.com', 'xhamster.com', 'redtube.com',
    'youporn.com', 'onlyfans.com', 'chaturbate.com', 'livejasmin.com',
    'bongacams.com', 'stripchat.com'
  ] }
];

const URL_RULES = [
  {
    category: 'sexual',
    weight: 2,
    re: /(?:^|[^a-z0-9])(porn|porno|xxx|xnxx|xvideos|nude|naked|nsfw|onlyfans|sextape|sexvideo|sexchat)(?:[^a-z0-9]|$)/i
  },
  {
    category: 'terrorism',
    weight: 2,
    re: /(?:^|[^a-z0-9])(isis|daesh|jihad|terror|bomb|explosive)(?:[^a-z0-9]|$)/i
  },
  {
    category: 'illegal',
    weight: 2,
    re: /(?:^|[^a-z0-9])(cocaine|heroin|meth|fentanyl|drugs?|weapons?|ammunition)(?:[^a-z0-9]|$)/i
  }
];

const ARABIC_PREFIX = '(?:ال|وال|بال|كال|فال|لل|و|ب|ل|ك|ف)?';
const ARABIC_LETTER = '\\u0621-\\u064A';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeText(value) {
  let s = String(value == null ? '' : value);
  // إزالة وسوم HTML وكياناته الشائعة.
  s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<[^>]*>/g, ' ');
  s = s.replace(/&(?:nbsp|amp|quot|lt|gt|#39);/gi, ' ');
  s = s.normalize ? s.normalize('NFKC') : s;
  s = s.toLowerCase();
  // التشكيل العربي والتطويل وتوحيد بعض الحروف.
  s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  s = s.replace(/[إأآٱ]/g, 'ا')
       .replace(/ى/g, 'ي')
       .replace(/ة/g, 'ه')
       .replace(/ؤ/g, 'و')
       .replace(/ئ/g, 'ي');
  // فك التمويه البسيط للكلمات اللاتينية (p0rn, s3x, @dmin...).
  s = s.replace(/[a-z][a-z0-9@$!]*|[0-9@$!]+/gi, (token) => {
    if (!/[a-z]/i.test(token)) return token;
    return token
      .replace(/0/g, 'o')
      .replace(/1/g, 'i')
      .replace(/3/g, 'e')
      .replace(/4/g, 'a')
      .replace(/5/g, 's')
      .replace(/7/g, 't')
      .replace(/8/g, 'b')
      .replace(/@/g, 'a')
      .replace(/\$/g, 's')
      .replace(/!/g, 'i');
  });
  return s.replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function compileTerm(term) {
  const normalized = normalizeText(term);
  if (!normalized) return null;
  const isLatin = /^[a-z0-9 ]+$/.test(normalized);
  let re;
  if (isLatin) {
    const escaped = escapeRegExp(normalized);
    re = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
  } else {
    // نسمح بأدوات التعريف/حروف الجر قبل كل كلمة في العبارة العربية،
    // حتى تطابق «بيع المخدرات» العبارة «بيع مخدرات».
    const phrase = normalized
      .split(' ')
      .map((word) => `${ARABIC_PREFIX}${escapeRegExp(word)}`)
      .join('\\s+');
    re = new RegExp(`(^|[^${ARABIC_LETTER}])${phrase}([^${ARABIC_LETTER}]|$)`);
  }
  return { term: normalized, re };
}

const RULES = RAW_RULES.map((rule) => ({
  category: rule.category,
  weight: rule.weight,
  matchers: rule.terms.map(compileTerm).filter(Boolean)
}));

function addIssue(issues, seen, issue) {
  const key = `${issue.category}:${issue.term}:${issue.source || ''}`;
  if (seen.has(key)) return;
  seen.add(key);
  issues.push(issue);
}

function scanUrl(rawUrl, issues, seen) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (e) {
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
  const host = parsed.hostname.toLowerCase();
  for (const rule of BLOCKED_DOMAINS) {
    for (const domain of rule.domains) {
      if (host === domain || host.endsWith('.' + domain)) {
        addIssue(issues, seen, {
          category: rule.category,
          weight: rule.weight,
          term: domain,
          source: 'url'
        });
      }
    }
  }
  const target = (parsed.hostname + parsed.pathname + parsed.search).toLowerCase();
  for (const rule of URL_RULES) {
    if (rule.re.test(target)) {
      addIssue(issues, seen, {
        category: rule.category,
        weight: rule.weight,
        term: 'url',
        source: 'url'
      });
    }
  }
}

function moderateText({ text = '', image = '', video = '' } = {}) {
  if (!MODERATION.enabled) {
    return { action: 'allow', score: 0, categories: [], matches: [], source: 'disabled' };
  }

  const rawText = String(text || '').slice(0, 50000);
  const normalized = normalizeText(rawText);
  const issues = [];
  const seen = new Set();

  for (const rule of RULES) {
    for (const matcher of rule.matchers) {
      if (matcher.re.test(normalized)) {
        addIssue(issues, seen, {
          category: rule.category,
          weight: rule.weight,
          term: matcher.term,
          source: 'text'
        });
      }
    }
  }

  const urls = rawText.match(/https?:\/\/[^\s<>"']+/gi) || [];
  for (const url of urls) scanUrl(url, issues, seen);
  for (const [source, url] of [['image', image], ['video', video]]) {
    if (url) scanUrl(url, issues, seen);
  }

  const categories = [...new Set(issues.map((issue) => issue.category))];
  let score = 0;
  for (const category of categories) {
    score += Math.max(...issues
      .filter((issue) => issue.category === category)
      .map((issue) => issue.weight));
  }
  if (issues.length > categories.length) {
    score += Math.min(1, (issues.length - categories.length) * 0.25);
  }
  if (issues.length && (image || video)) score += MODERATION.mediaBoost;
  score = Math.round(score * 100) / 100;

  const action = score >= MODERATION.suspendThreshold
    ? 'suspend'
    : score >= MODERATION.reviewThreshold
      ? 'review'
      : 'allow';

  return {
    action,
    score,
    categories,
    matches: issues.map(({ category, weight, term, source }) => ({ category, weight, term, source })),
    source: 'rules'
  };
}

function actionRank(action) {
  return action === 'suspend' ? 2 : action === 'review' ? 1 : 0;
}

function mergeVerdicts(local, external) {
  if (!external || typeof external !== 'object') return local;
  const externalAction = ['allow', 'review', 'suspend'].includes(external.action)
    ? external.action
    : 'allow';
  const categories = [
    ...new Set([
      ...local.categories,
      ...(Array.isArray(external.categories) ? external.categories.map(String).filter(Boolean).slice(0, 20) : [])
    ])
  ];
  let score = Math.max(local.score, Number(external.score) || 0);
  if (externalAction === 'suspend') score = Math.max(score, MODERATION.suspendThreshold);
  if (externalAction === 'review') score = Math.max(score, MODERATION.reviewThreshold);
  const action = actionRank(local.action) >= actionRank(externalAction)
    ? local.action
    : externalAction;
  const externalMatches = Array.isArray(external.matches)
    ? external.matches.slice(0, 20).map((term) => ({
        category: 'external',
        weight: 0,
        term: String(term).slice(0, 100),
        source: 'webhook'
      }))
    : [];
  return {
    action,
    score: Math.round(score * 100) / 100,
    categories,
    matches: [...local.matches, ...externalMatches],
    source: 'rules+webhook'
  };
}

async function moderateContent({
  text = '',
  image = '',
  video = '',
  userId = null,
  recordId = null,
  external = true
} = {}) {
  const local = moderateText({ text, image, video });
  if (!external || !MODERATION.webhookUrl || !MODERATION.enabled) return local;

  let timer = null;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), MODERATION.webhookTimeoutMs);
    const headers = { 'Content-Type': 'application/json' };
    if (MODERATION.webhookSecret) {
      headers.Authorization = `Bearer ${MODERATION.webhookSecret}`;
    }
    const response = await fetch(MODERATION.webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: String(text || '').slice(0, 20000),
        image: String(image || ''),
        video: String(video || ''),
        userId,
        recordId
      }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    return mergeVerdicts(local, data);
  } catch (error) {
    console.warn('Moderation webhook failed:', error.message || error);
    return local;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = {
  MODERATION,
  moderateContent,
  moderateText,
  normalizeText
};
