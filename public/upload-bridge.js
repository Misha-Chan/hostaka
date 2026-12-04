/*
 * Hostaka upload bridge client.
 *
 * All new image/video uploads go directly from the browser to the Panya
 * bridge. This bypasses Vercel's serverless request-body limit, which is why
 * the old base64 -> /api/upload path could not reliably handle 30MB media.
 *
 * Old ImgBB / Cloudinary URLs already stored in posts/profiles are never
 * touched by this file.
 */
(function () {
  'use strict';

  var DEFAULT_API_BASE = 'https://panya-api.panya-hostaka.workers.dev/panya/api';
  var DEFAULT_MAX_MB = 30;
  var configPromise = null;

  var MIME_EXT = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'image/tiff': 'tiff',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/ogg': 'ogv',
    'video/x-matroska': 'mkv',
    'video/x-msvideo': 'avi',
    'video/3gpp': '3gp',
    'video/3gpp2': '3g2',
    'video/x-m4v': 'm4v',
    'video/mpeg': 'mpeg',
    'video/x-flv': 'flv',
  };
  var KNOWN_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp|tiff?|heic|heif|ico|mp4|m4v|webm|mov|ogv|ogg|avi|mkv|3gp|3g2|mpeg|mpg|flv)$/i;

  function trimSlashes(value) {
    return String(value || '').replace(/\/+$/, '');
  }

  function normalizeBase(value) {
    return trimSlashes(value || DEFAULT_API_BASE) || DEFAULT_API_BASE;
  }

  function makeUploadError(data, status) {
    var message = (data && (data.error || data.message)) || 'Upload failed';
    var error = new Error(message);
    error.status = status || 0;
    error.code = (data && data.code) || '';
    error.data = data || null;
    return error;
  }

  function getConfig() {
    if (configPromise) return configPromise;

    configPromise = (function () {
      var fallback = {
        apiBase: DEFAULT_API_BASE,
        uploadUrl: DEFAULT_API_BASE + '/upload',
        maxUploadMb: DEFAULT_MAX_MB,
        maxUploadBytes: DEFAULT_MAX_MB * 1024 * 1024,
        accept: 'image/*,video/*',
      };

      return fetch('/api/upload/config', {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
        .then(function (response) {
          if (!response.ok) return fallback;
          return response.json();
        })
        .then(function (data) {
          if (!data || typeof data !== 'object') return fallback;
          var apiBase = normalizeBase(data.apiBase || data.api_base || fallback.apiBase);
          var maxMb = Number(data.maxUploadMb || data.max_upload_mb || fallback.maxUploadMb);
          if (!(maxMb > 0)) maxMb = DEFAULT_MAX_MB;
          return {
            apiBase: apiBase,
            uploadUrl: trimSlashes(data.uploadUrl || data.upload_url || (apiBase + '/upload')),
            maxUploadMb: maxMb,
            maxUploadBytes: Number(data.maxUploadBytes || data.max_upload_bytes || (maxMb * 1024 * 1024)),
            accept: data.accept || 'image/*,video/*',
          };
        })
        .catch(function () {
          return fallback;
        });
    })();

    return configPromise;
  }

  function extensionForMime(mime) {
    var clean = String(mime || '').toLowerCase().split(';')[0].trim();
    if (clean === 'image/jpg') clean = 'image/jpeg';
    return MIME_EXT[clean] || (clean.split('/')[1] || 'bin').replace(/[^a-z0-9]+/gi, '') || 'bin';
  }

  function fileNameFor(file, options) {
    var type = String((file && file.type) || 'application/octet-stream');
    var ext = extensionForMime(type);
    var name = String((options && options.filename) || (file && file.name) || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .trim();

    if (!name) {
      return 'upload-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    }
    if (!KNOWN_EXT_RE.test(name)) {
      if (/\.[^.\/]+$/.test(name)) name = name.replace(/\.[^.\/]+$/, '');
      name += '.' + ext;
    }
    return name;
  }

  function uploadWithXhr(url, formData, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.responseType = 'json';
      xhr.timeout = 180000;

      if (onProgress && xhr.upload) {
        xhr.upload.onprogress = function (event) {
          if (event.lengthComputable) {
            try { onProgress(Math.round((event.loaded / event.total) * 100)); } catch (e) {}
          }
        };
      }

      xhr.onload = function () {
        var data = xhr.response;
        if (!data) {
          try { data = JSON.parse(xhr.responseText || '{}'); } catch (e) { data = {}; }
        }
        if (xhr.status >= 200 && xhr.status < 300 && data && data.item) {
          resolve(data);
        } else {
          reject(makeUploadError(data, xhr.status));
        }
      };
      xhr.onerror = function () {
        reject(makeUploadError({ error: 'تعذر الاتصال بجسر الرفع' }, 0));
      };
      xhr.ontimeout = function () {
        reject(makeUploadError({ error: 'انتهت مهلة رفع الملف' }, 0));
      };
      xhr.onabort = function () {
        reject(makeUploadError({ error: 'تم إلغاء الرفع' }, 0));
      };

      xhr.send(formData);
    });
  }

  function uploadFile(file, options) {
    options = options || {};
    if (!file || typeof file.size !== 'number') {
      return Promise.reject(makeUploadError({ error: 'لم يتم اختيار ملف' }, 0));
    }

    return getConfig().then(function (config) {
      if (file.size > config.maxUploadBytes) {
        var sizeError = makeUploadError({
          error: 'حجم الملف يتجاوز ' + config.maxUploadMb + ' ميغابايت',
          code: 'FILE_TOO_LARGE',
        }, 413);
        sizeError.code = 'FILE_TOO_LARGE';
        throw sizeError;
      }

      var formData = new FormData();
      formData.append('file', file, fileNameFor(file, options));
      if (options.caption) {
        formData.append('caption', String(options.caption).slice(0, 500));
      }

      return uploadWithXhr(config.uploadUrl, formData, options.onProgress).then(function (data) {
        var item = data.item || {};
        var mediaPath = String(item.mediaPath || '');
        var url = '';
        if (/^https?:\/\//i.test(mediaPath)) {
          url = mediaPath;
        } else if (mediaPath) {
          url = config.apiBase + (mediaPath.charAt(0) === '/' ? mediaPath : '/' + mediaPath);
        }
        if (!url) {
          throw makeUploadError({ error: 'لم يُرجع جسر الرفع رابط الملف' }, 502);
        }
        return {
          url: url,
          item: item,
          warning: data.warning || null,
          config: config,
        };
      });
    });
  }

  function dataUrlToBlob(dataUrl) {
    var raw = String(dataUrl || '');
    var match = raw.match(/^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]*)$/i);
    if (!match) {
      throw makeUploadError({ error: 'صيغة الملف غير صالحة' }, 400);
    }
    var mime = (match[1] || 'image/jpeg').toLowerCase();
    var binary = atob(match[2].replace(/\s+/g, ''));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { blob: new Blob([bytes], { type: mime }), mime: mime };
  }

  function uploadDataUrl(dataUrl, options) {
    options = options || {};
    try {
      var converted = dataUrlToBlob(dataUrl);
      var ext = extensionForMime(converted.mime);
      var uploadOptions = {};
      for (var key in options) {
        if (Object.prototype.hasOwnProperty.call(options, key)) uploadOptions[key] = options[key];
      }
      uploadOptions.filename = options.filename || ('upload-' + Date.now() + '.' + ext);
      return uploadFile(converted.blob, uploadOptions);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  function mediaKind(file) {
    var mime = String((file && file.type) || '').toLowerCase();
    if (mime.indexOf('image/') === 0) return 'image';
    if (mime.indexOf('video/') === 0) return 'video';

    var name = String((file && file.name) || '').toLowerCase();
    if (/\.(jpe?g|png|gif|webp|avif|bmp|tiff?|heic|heif|ico)$/i.test(name)) return 'image';
    if (/\.(mp4|m4v|webm|mov|ogv|ogg|avi|mkv|3gp|3g2|mpeg|mpg|flv)$/i.test(name)) return 'video';
    return '';
  }

  window.HostakaUpload = {
    uploadFile: uploadFile,
    uploadDataUrl: uploadDataUrl,
    getConfig: getConfig,
    mediaKind: mediaKind,
    defaultApiBase: DEFAULT_API_BASE,
    defaultMaxMb: DEFAULT_MAX_MB,
  };
})();
