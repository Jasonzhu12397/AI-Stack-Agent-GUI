function request(path, options = {}) {
  const app = getApp();
  const baseUrl = (app.globalData.baseUrl || '').replace(/\/$/, '');
  const token = app.globalData.token;
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`,
      method: options.method || 'GET',
      data: options.body,
      timeout: 30000,
      header: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.header || {})
      },
      success(res) {
        const body = res.data || {};
        if (res.statusCode >= 200 && res.statusCode < 300 && !body.error) {
          resolve(body);
          return;
        }
        const err = body.error || {};
        reject({
          code: err.code || `HTTP_${res.statusCode}`,
          message: err.message || '请求失败',
          status: res.statusCode
        });
      },
      fail(err) {
        reject({ code: 'NETWORK_ERROR', message: err.errMsg || '网络错误', status: 0 });
      }
    });
  });
}

function requireLogin() {
  const app = getApp();
  if (app.isLoggedIn()) return true;
  wx.navigateTo({ url: '/pages/login/index' });
  return false;
}

module.exports = { request, requireLogin };
