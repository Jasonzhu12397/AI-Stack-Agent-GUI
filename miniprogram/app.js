App({
  globalData: {
    baseUrl: 'https://www.metal3.top/api/v1',
    token: '',
    principal: null,
    openid: '',
    expiresAt: ''
  },
  onLaunch() {
    this.globalData.baseUrl = wx.getStorageSync('nova_base_url') || this.globalData.baseUrl;
    this.globalData.token = wx.getStorageSync('nova_token') || '';
    this.globalData.principal = wx.getStorageSync('nova_principal') || null;
    this.globalData.openid = wx.getStorageSync('nova_openid') || '';
    this.globalData.expiresAt = wx.getStorageSync('nova_expires_at') || '';
  },
  setSession(session) {
    this.globalData.token = session.token || '';
    this.globalData.principal = session.principal || null;
    this.globalData.expiresAt = session.expires_at || '';
    this.globalData.openid = session.openid || this.globalData.openid || '';
    wx.setStorageSync('nova_token', this.globalData.token);
    wx.setStorageSync('nova_principal', this.globalData.principal);
    wx.setStorageSync('nova_expires_at', this.globalData.expiresAt);
    if (this.globalData.openid) wx.setStorageSync('nova_openid', this.globalData.openid);
  },
  clearSession() {
    this.globalData.token = '';
    this.globalData.principal = null;
    this.globalData.expiresAt = '';
    this.globalData.openid = '';
    wx.removeStorageSync('nova_token');
    wx.removeStorageSync('nova_principal');
    wx.removeStorageSync('nova_expires_at');
    wx.removeStorageSync('nova_openid');
  },
  isLoggedIn() {
    return Boolean(this.globalData.token);
  }
});
